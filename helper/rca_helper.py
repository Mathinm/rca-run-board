#!/usr/bin/env python3
"""RCA Run Board - local helper.

Runs on each team member's laptop (inside WSL) and lets the RCA Run Board app
start SREGym / STRATUS / verifier runs with a click.

Safety model
  * listens on 127.0.0.1 only (nobody else on the network can reach it)
  * accepts browser requests only from the app's own origin (CORS allow-list)
  * every request needs the secret key stored in ~/.rca-helper/key
  * only actions listed in actions.json can run; parameters are validated
  * one job at a time per laptop; extra clicks are queued (FIFO)

Start it with:  bash ~/rca-run-board/helper/start_helper.sh
"""
from __future__ import annotations

import asyncio
import json
import os
import re
import secrets
import shlex
import signal
import subprocess
import sys
import threading
import time
import uuid
from collections import deque
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

VERSION = "0.1.0"
HERE = Path(__file__).resolve().parent
STATE_DIR = Path(os.environ.get("RCA_HELPER_HOME", Path.home() / ".rca-helper"))
LOG_DIR = STATE_DIR / "logs"
KEY_FILE = STATE_DIR / "key"
CONFIG_FILE = STATE_DIR / "config.json"
ACTIONS_FILE = Path(os.environ.get("RCA_ACTIONS_FILE", HERE / "actions.json"))
HOST, PORT = "127.0.0.1", int(os.environ.get("RCA_HELPER_PORT", "8765"))
ALLOWED_ORIGINS = {
    "https://mathinm.github.io",
    "http://localhost:8080", "http://127.0.0.1:8080",  # local testing of the app
}
STOP_GRACE_S = 10
MAX_LOG_LINES = 5000


# ---------------------------------------------------------------- setup ----
def ensure_state() -> tuple[str, dict]:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    LOG_DIR.mkdir(exist_ok=True)
    os.chmod(STATE_DIR, 0o700)
    if not KEY_FILE.exists():
        KEY_FILE.write_text(secrets.token_urlsafe(24))
        os.chmod(KEY_FILE, 0o600)
    key = KEY_FILE.read_text().strip()
    cfg = {"member": os.environ.get("USER", "me"), "repo_dir": str(HERE.parent),
           "cleanup_namespaces": "hotel-reservation social-network", "auto_push": True}
    if CONFIG_FILE.exists():
        cfg.update(json.loads(CONFIG_FILE.read_text()))
    else:
        CONFIG_FILE.write_text(json.dumps(cfg, indent=2))
    return key, cfg


KEY, CFG = ensure_state()
CATALOG = json.loads(ACTIONS_FILE.read_text())
INCIDENTS = {i["key"]: i for i in CATALOG["incidents"]}


def configured(action: dict) -> bool:
    return not any("TODO" in s["cmd"] for s in action["steps"])


# ----------------------------------------------------------------- jobs ----
class Job:
    def __init__(self, action_id: str, params: dict, source: str):
        self.id = time.strftime("%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:4]
        self.action_id = action_id
        self.action = CATALOG["actions"][action_id]
        self.params = params
        self.source = source
        self.status = "queued"          # queued | running | done | failed | stopped
        self.step = -1
        self.created = time.time()
        self.started: float | None = None
        self.ended: float | None = None
        self.exit_code: int | None = None
        self.lines: deque[str] = deque(maxlen=MAX_LOG_LINES)
        self.seq = 0                     # total lines ever written (for streaming)
        self.proc: subprocess.Popen | None = None
        self.stop_requested = False
        self.cond = threading.Condition()
        self.logfile = LOG_DIR / f"{self.id}.log"

    def log(self, text: str) -> None:
        with self.cond:
            for ln in text.rstrip("\n").split("\n"):
                self.lines.append(ln)
                self.seq += 1
            with self.logfile.open("a") as f:
                f.write(text if text.endswith("\n") else text + "\n")
            self.cond.notify_all()

    def public(self) -> dict:
        inc = INCIDENTS.get(self.params.get("incident", ""))
        return {
            "id": self.id, "action": self.action_id, "label": self.action["label"],
            "params": self.params, "incident": inc, "status": self.status,
            "step": self.step, "steps": [s["name"] for s in self.action["steps"]],
            "created": self.created, "started": self.started, "ended": self.ended,
            "exit_code": self.exit_code, "member": CFG["member"], "lines": self.seq,
        }


JOBS: dict[str, Job] = {}
QUEUE: deque[Job] = deque()
QLOCK = threading.Condition()
CURRENT: Job | None = None


def render_cmd(cmd: str, job: Job) -> str:
    inc = INCIDENTS.get(job.params.get("incident", ""), {})
    values = {
        "problem_id": inc.get("problem_id", ""), "incident_key": inc.get("key", ""),
        "app": inc.get("app", ""), "delay": str(job.params.get("delay", "")),
        "job_id": job.id, "member": CFG["member"],
    }
    return re.sub(r"\{(\w+)\}", lambda m: shlex.quote(values.get(m.group(1), m.group(0))), cmd)


def step_env(job: Job) -> dict:
    env = os.environ.copy()
    inc = INCIDENTS.get(job.params.get("incident", ""), {})
    env.update({
        "RCA_JOB_ID": job.id, "RCA_MEMBER": CFG["member"], "RCA_ACTION": job.action_id,
        "RCA_RUN_TYPE": job.action.get("run_type", ""), "RCA_INCIDENT": inc.get("key", ""),
        "RCA_PROBLEM_ID": inc.get("problem_id", ""), "RCA_APP": inc.get("app", ""),
        "RCA_DELAY": str(job.params.get("delay", "")), "RCA_REPO_DIR": CFG["repo_dir"],
        "RCA_CLEANUP_NAMESPACES": CFG["cleanup_namespaces"], "PYTHONUNBUFFERED": "1",
        "RCA_JOB_STARTED": str(job.started or ""), "RCA_AUTO_PUSH": "1" if CFG.get("auto_push", True) else "0",
    })
    return env


def run_job(job: Job) -> None:
    job.status, job.started = "running", time.time()
    job.log(f"▶ {job.action['label']}  ·  job {job.id}  ·  on {CFG['member']}'s laptop")
    rc = 0
    for i, step in enumerate(job.action["steps"]):
        if job.stop_requested:
            break
        job.step = i
        cmd = step["cmd"]
        if cmd == "collect":
            cmd = f"{shlex.quote(sys.executable)} {shlex.quote(str(HERE / 'collect_runs.py'))}"
        cmd = render_cmd(cmd, job)
        job.log(f"\n── step {i + 1}/{len(job.action['steps'])}: {step['name']}")
        job.log(f"$ {cmd}")
        try:
            job.proc = subprocess.Popen(
                ["bash", "-c", cmd], stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                env=step_env(job), cwd=str(Path.home()), text=True, bufsize=1,
                start_new_session=True,  # own process group so Stop kills everything
            )
            assert job.proc.stdout
            for line in job.proc.stdout:
                job.log(line)
            rc = job.proc.wait()
        except Exception as e:  # noqa: BLE001
            job.log(f"helper error: {e}")
            rc = 1
        finally:
            job.proc = None
        if rc != 0:
            job.log(f"✖ step failed (exit code {rc})")
            break
    job.exit_code = rc
    job.ended = time.time()
    job.status = "stopped" if job.stop_requested else ("done" if rc == 0 else "failed")
    job.log(f"\n■ {job.status.upper()} in {int(job.ended - job.started)}s")
    with job.cond:
        job.cond.notify_all()


def worker() -> None:
    global CURRENT
    while True:
        with QLOCK:
            while not QUEUE:
                QLOCK.wait()
            job = QUEUE.popleft()
            CURRENT = job
        try:
            run_job(job)
        finally:
            CURRENT = None


threading.Thread(target=worker, daemon=True).start()


def stop_job(job: Job) -> None:
    job.stop_requested = True
    if job.status == "queued":
        with QLOCK:
            if job in QUEUE:
                QUEUE.remove(job)
        job.status, job.ended = "stopped", time.time()
        job.log("■ removed from queue")
        return
    p = job.proc
    if p and p.poll() is None:
        job.log("■ stop requested - sending SIGTERM to the run")
        try:
            os.killpg(p.pid, signal.SIGTERM)
        except ProcessLookupError:
            return

        def hard_kill() -> None:
            time.sleep(STOP_GRACE_S)
            if p.poll() is None:
                job.log("■ still running - sending SIGKILL")
                try:
                    os.killpg(p.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
        threading.Thread(target=hard_kill, daemon=True).start()


# ------------------------------------------------------------------ api ----
app = FastAPI(title="RCA Run Board helper", version=VERSION, docs_url=None, redoc_url=None)


@app.middleware("http")
async def guard(request: Request, call_next):
    origin = request.headers.get("origin")
    if origin and origin not in ALLOWED_ORIGINS:
        return JSONResponse({"error": "origin not allowed"}, status_code=403)
    cors = {}
    if origin:
        cors = {"Access-Control-Allow-Origin": origin, "Vary": "Origin",
                "Access-Control-Allow-Headers": "content-type, x-rca-key",
                "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
                "Access-Control-Allow-Private-Network": "true", "Access-Control-Max-Age": "600"}
    if request.method == "OPTIONS":
        return Response(status_code=204, headers=cors)
    if not secrets.compare_digest(request.headers.get("x-rca-key", ""), KEY):
        return JSONResponse({"error": "bad or missing key"}, status_code=401, headers=cors)
    resp = await call_next(request)
    for k, v in cors.items():
        resp.headers[k] = v
    return resp


@app.get("/health")
def health():
    return {"ok": True, "version": VERSION, "member": CFG["member"],
            "busy": CURRENT is not None, "current": CURRENT.id if CURRENT else None,
            "queued": len(QUEUE)}


@app.get("/catalog")
def catalog():
    acts = {k: {"label": a["label"], "group": a["group"], "params": a["params"],
                "steps": [s["name"] for s in a["steps"]], "ready": configured(a)}
            for k, a in CATALOG["actions"].items()}
    return {"incidents": CATALOG["incidents"], "actions": acts}


def validate(action_id: str, params: dict) -> dict:
    action = CATALOG["actions"].get(action_id)
    if not action:
        raise HTTPException(400, f"unknown action {action_id!r}")
    if not configured(action):
        raise HTTPException(409, "this action is not configured on this laptop yet (actions.json has a TODO)")
    clean: dict[str, Any] = {}
    for name, spec in action["params"].items():
        v = params.get(name)
        if spec == "incident":
            if v not in INCIDENTS:
                raise HTTPException(400, f"pick a valid incident for {name}")
            clean[name] = v
        elif isinstance(spec, dict) and spec.get("type") == "int":
            try:
                v = int(v if v not in (None, "") else spec["default"])
            except (TypeError, ValueError):
                raise HTTPException(400, f"{name} must be a whole number")
            if not spec["min"] <= v <= spec["max"]:
                raise HTTPException(400, f"{name} must be between {spec['min']} and {spec['max']}")
            clean[name] = v
    extra = set(params) - set(action["params"])
    if extra:
        raise HTTPException(400, f"unexpected parameters: {', '.join(sorted(extra))}")
    return clean


@app.post("/jobs")
async def create_job(request: Request):
    body = await request.json()
    params = validate(str(body.get("action", "")), dict(body.get("params") or {}))
    job = Job(body["action"], params, source=request.headers.get("origin", "local"))
    JOBS[job.id] = job
    with QLOCK:
        QUEUE.append(job)
        position = len(QUEUE) - 1 + (1 if CURRENT is not None else 0)
        QLOCK.notify()
    job.log(f"queued ({position} ahead)" if position > 0 else "starting")
    return {"job": job.public(), "position": position}


@app.get("/jobs")
def list_jobs():
    jobs = sorted(JOBS.values(), key=lambda j: j.created, reverse=True)[:50]
    return {"jobs": [j.public() for j in jobs]}


@app.post("/jobs/{job_id}/stop")
def stop(job_id: str):
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "no such job")
    if job.status in ("done", "failed", "stopped"):
        return {"job": job.public()}
    stop_job(job)
    return {"job": job.public()}


@app.get("/jobs/{job_id}/stream")
async def stream(job_id: str, since: int = 0):
    """Newline-delimited JSON: {"seq":n,"line":...} then {"job":{...}} status updates."""
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "no such job")

    def snapshot(after: int) -> tuple[list[tuple[int, str]], int]:
        with job.cond:
            total = job.seq
            buf = list(job.lines)
        first = total - len(buf) + 1
        start = max(after + 1, first)
        return [(n, buf[n - first]) for n in range(start, total + 1)], total

    async def gen():
        seen, last_status, beat = since, None, 0.0
        while True:
            out, seen_now = snapshot(seen)
            for n, ln in out:
                yield json.dumps({"seq": n, "line": ln}) + "\n"
            seen = seen_now
            if job.status != last_status or time.time() - beat > 5:
                last_status, beat = job.status, time.time()
                yield json.dumps({"job": job.public()}) + "\n"
            if job.status in ("done", "failed", "stopped") and seen >= job.seq:
                return
            await asyncio.sleep(0.4)

    return StreamingResponse(gen(), media_type="application/x-ndjson",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


if __name__ == "__main__":
    import uvicorn
    print("\n  RCA Run Board helper", VERSION)
    print(f"  member   : {CFG['member']}   (edit {CONFIG_FILE} to change)")
    print(f"  address  : http://{HOST}:{PORT}")
    print(f"  key      : {KEY}")
    print("  -> paste the address and key into the app: Settings > Run Lab helper\n")
    uvicorn.run(app, host=HOST, port=PORT, log_level="warning")

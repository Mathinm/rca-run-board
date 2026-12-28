#!/usr/bin/env python3
"""Collector: turn one finished Run Lab job into a run record and push it.

Called by the helper as the last step of every run action. It reads the job
details from RCA_* environment variables, appends one JSON line to
runs/<member>.jsonl in the repo, then commits and pushes so the whole team's
board updates.

Result parsing (judge score, verifier decision, claim counts, diagnosis) is
done by enrich(); it is filled in once we have looked at the real output files
on a team laptop.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import subprocess
import sys
from pathlib import Path

E = os.environ


def enrich(rec: dict) -> dict:
    """Fill judge/verifier fields from SREGym + verifier output files.

    TODO (next step): read stratus_ALL_results.csv and ~/verifier_results*/
    for this job's incident and fill judge_correct, judge_score,
    verifier_decision, claims, diagnosis.
    """
    return rec


def main() -> int:
    repo = Path(E.get("RCA_REPO_DIR", Path(__file__).resolve().parent.parent))
    member = E.get("RCA_MEMBER", "me").strip().lower()
    started = float(E.get("RCA_JOB_STARTED") or 0) or dt.datetime.now().timestamp()
    run_type = E.get("RCA_RUN_TYPE", "baseline")
    rec = {
        "run_id": f"{member}-{E.get('RCA_JOB_ID', '')}",
        "member": member,
        "date": dt.datetime.fromtimestamp(started).astimezone().isoformat(timespec="seconds"),
        "incident_key": E.get("RCA_INCIDENT", ""),
        "problem_id": E.get("RCA_PROBLEM_ID", ""),
        "app": E.get("RCA_APP", ""),
        "run_type": run_type,
        "agent": "stratus",
        "agent_model": E.get("RCA_AGENT_MODEL", "gemini-3.5-flash-lite"),
        "judge_model": E.get("RCA_JUDGE_MODEL", "gemini-3.5-flash"),
        "judge_correct": None, "judge_score": None,
        "verifier_decision": None, "claims": None,
        "verify_delay_s": int(E["RCA_DELAY"]) if E.get("RCA_DELAY", "").isdigit() else None,
        "feedback_used": run_type == "feedback",
        "diagnosis": "", "notes": "started from Run Lab",
    }
    rec = enrich(rec)

    out = repo / "runs" / f"{member}.jsonl"
    out.parent.mkdir(parents=True, exist_ok=True)

    def git(*args: str, check: bool = True) -> subprocess.CompletedProcess:
        return subprocess.run(["git", "-C", str(repo), *args], text=True, capture_output=True, check=check)

    push = E.get("RCA_AUTO_PUSH", "1") == "1"
    if push:
        r = git("pull", "--rebase", "--autostash", "-q", check=False)
        if r.returncode:
            print("warning: git pull failed:", r.stderr.strip())
    with out.open("a") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")
    print(f"wrote 1 record to {out}")
    if not push:
        print("auto-push is off; not pushing")
        return 0
    git("add", str(out))
    msg = f"run: {member} {run_type} {rec['incident_key']} ({rec['run_id']})"
    r = git("commit", "-q", "-m", msg, check=False)
    if r.returncode:
        print("nothing to commit:", (r.stdout + r.stderr).strip())
        return 0
    for attempt in range(3):
        r = git("push", "-q", check=False)
        if r.returncode == 0:
            print("pushed to GitHub - press Fetch latest in the app")
            return 0
        print(f"push failed (attempt {attempt + 1}): {r.stderr.strip()}")
        git("pull", "--rebase", "-q", check=False)
    return 1


if __name__ == "__main__":
    sys.exit(main())

/* RCA Run Board — Feature 2: Run Lab (start SREGym runs from the app via the local helper) */
(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } }
  };
  let hcfg = Object.assign({ url: "http://127.0.0.1:8765", key: "" }, store.get("rcarb.helper", {}));

  const DESC = {
    baseline: "STRATUS diagnoses the injected fault on its own; the judge scores it.",
    verifier: "Inject the fault, run the agent, then check each claim against live cluster evidence.",
    feedback: "Re-run the agent with the verifier's feedback for this incident."
  };

  let state = { online: false, health: null, catalog: null, jobs: [], err: "" };
  let runType = "baseline";
  let selected = store.get("rcarb.labSel", null);
  let streamCtl = null;
  let streamFor = null;
  let loadedFor = null;
  let pollTimer = null;
  let tick = null;

  // ---------- helper API ----------
  async function api(path, opts = {}) {
    if (!hcfg.key) throw new Error("no key");
    const res = await fetch(hcfg.url.replace(/\/$/, "") + path, {
      ...opts, headers: { "x-rca-key": hcfg.key, ...(opts.body ? { "content-type": "application/json" } : {}) }
    });
    if (!res.ok) {
      let msg = `${res.status}`;
      try { const j = await res.json(); msg = j.detail || j.error || msg; } catch { /* not json */ }
      throw new Error(msg);
    }
    return res;
  }
  const getJSON = async (p) => (await api(p)).json();

  async function refresh() {
    try {
      const [h, j] = await Promise.all([getJSON("/health"), getJSON("/jobs")]);
      if (!state.catalog) state.catalog = await getJSON("/catalog");
      state = { ...state, online: true, health: h, jobs: j.jobs, err: "" };
    } catch (e) {
      state = { ...state, online: false, health: null, err: hcfg.key ? String(e.message || e) : "no key" };
    }
    render();
    if (selected && state.online && loadedFor !== selected && state.jobs.some((x) => x.id === selected)) openJob(selected);
  }

  // ---------- render ----------
  function pill(status) {
    const m = { queued: "mute", running: "info", done: "ok", failed: "bad", stopped: "warn" };
    return `<span class="pill ${m[status] || "mute"}">${esc(status)}</span>`;
  }
  const fmtT = (t) => (t ? new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");
  const dur = (a, b) => { if (!a) return ""; const s = Math.max(0, Math.round((b || Date.now() / 1000) - a)); return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`; };

  function render() {
    const dot = $("#labDot");
    dot.className = "dot" + (state.online ? (state.health.busy ? " busy" : " on") : "");
    dot.title = state.online ? (state.health.busy ? "Helper busy" : "Helper connected") : "Helper not connected";

    const c = $("#connCard");
    if (state.online) {
      const h = state.health;
      c.innerHTML = `<div class="conn"><span class="dot big ${h.busy ? "busy" : "on"}"></span><div>
        <h3>Connected · ${esc(h.member)}'s laptop</h3>
        <div class="hint">${h.busy ? "Running a job" : "Idle"} · ${h.queued} queued · helper v${esc(h.version)} · ${esc(hcfg.url)}</div></div></div>`;
    } else {
      const why = state.err === "no key" ? "Add the helper key in Settings." :
        /401/.test(state.err) || /key/.test(state.err) ? "The key doesn't match. Copy it again from the helper's terminal." :
        "The helper isn't running on this laptop (or the address is wrong).";
      c.innerHTML = `<div class="conn"><span class="dot big"></span><div>
        <h3>Helper not connected</h3><div class="hint">${esc(why)}</div>
        <ol class="setup">
          <li>In WSL: <code>bash ~/rca-run-board/helper/start_helper.sh</code></li>
          <li>Copy the <b>key</b> it prints.</li>
          <li><a href="#" id="openSet">Open Settings</a> → paste it under <b>Run Lab helper</b>.</li>
        </ol></div></div>`;
      $("#openSet").onclick = (e) => { e.preventDefault(); $("#settingsBtn").click(); };
    }

    // run form
    const cat = state.catalog;
    const ready = (id) => state.online && cat && cat.actions[id] && cat.actions[id].ready;
    document.querySelectorAll("[data-act]").forEach((b) => (b.disabled = !ready(b.dataset.act)));
    $("#runDesc").textContent = DESC[runType];
    $("#delayFld").hidden = runType !== "verifier";
    const r = ready(runType);
    $("#runBtn").disabled = !r;
    $("#runReady").textContent = !state.online ? "" : r ? "" : "not set up on this laptop yet";
    fillIncidents();

    const busy = state.online && state.health.busy;
    $("#runBtn").textContent = busy ? "Add to queue" : "Run";
    $("#queueInfo").textContent = state.online ? (busy ? `1 running · ${state.health.queued} queued` : "idle") : "";

    // jobs
    const list = $("#jobList");
    if (!state.online) list.innerHTML = `<div class="muted">Connect the helper to see jobs.</div>`;
    else if (!state.jobs.length) list.innerHTML = `<div class="muted">No jobs yet. Start one above.</div>`;
    else list.innerHTML = state.jobs.map((j) => `
      <div class="job ${j.id === selected ? "sel" : ""}" data-id="${esc(j.id)}">
        <b>${esc(j.incident ? `${j.incident.key} · ` : "")}${esc(j.label)}</b>${pill(j.status)}
        <small>${esc(fmtT(j.created))}${j.params.delay != null ? ` · delay ${esc(j.params.delay)}s` : ""}</small>
        <small>${esc(j.started ? dur(j.started, j.ended) : "waiting")}</small>
      </div>`).join("");

    const cur = state.jobs.find((j) => j.id === selected);
    if (cur) renderHead(cur);
  }

  let incKey = "";
  function fillIncidents() {
    const cat = state.catalog;
    const incs = cat ? cat.incidents : [];
    const apps = [...new Set(incs.map((i) => i.app))];
    const appSel = $("#runApp");
    const curApp = appSel.value || store.get("rcarb.labApp", apps[0] || "");
    const sig = apps.join("|") + "#" + incs.length;
    if (appSel.dataset.sig !== sig) {
      appSel.innerHTML = apps.map((a) => `<option ${a === curApp ? "selected" : ""}>${esc(a)}</option>`).join("") || `<option>—</option>`;
      appSel.dataset.sig = sig;
    }
    const list = incs.filter((i) => i.app === appSel.value);
    const incSel = $("#runInc");
    const want = incSel.value || incKey || store.get("rcarb.labInc", "");
    const sig2 = appSel.value + list.length;
    if (incSel.dataset.sig !== sig2) {
      incSel.innerHTML = list.map((i) => `<option value="${esc(i.key)}" ${i.key === want ? "selected" : ""}>${esc(i.key)} · ${esc(i.problem_id.replace(/_(hotel_reservation|social_network)$/, "").replace(/_/g, " "))}</option>`).join("") || `<option>—</option>`;
      incSel.dataset.sig = sig2;
    }
  }

  function renderHead(j) {
    $("#cKicker").textContent = `Job ${j.id} · ${j.member}'s laptop`;
    $("#cTitle").textContent = (j.incident ? `${j.incident.key} · ` : "") + j.label;
    $("#cStatus").innerHTML = pill(j.status);
    $("#cTime").textContent = j.started ? dur(j.started, j.ended) : "";
    $("#stopBtn").hidden = !(j.status === "running" || j.status === "queued");
    $("#stopBtn").textContent = j.status === "queued" ? "Remove from queue" : "Stop";
    $("#cSteps").innerHTML = j.steps.map((s, i) => {
      let cls = "";
      if (j.status === "done" || i < j.step) cls = "done";
      else if (i === j.step) cls = j.status === "running" ? "now" : j.status === "failed" || j.status === "stopped" ? "fail" : "";
      return `<li class="${cls}">${i + 1}. ${esc(s)}</li>`;
    }).join("");
  }

  // ---------- console streaming ----------
  function lineClass(l) {
    if (l.startsWith("── step")) return "l-step";
    if (l.startsWith("$ ")) return "l-cmd";
    if (/^■ DONE/.test(l)) return "l-ok";
    if (/^(✖|■ FAILED|■ STOPPED)|error|Traceback/i.test(l)) return "l-err";
    return "";
  }
  async function openJob(id) {
    selected = id; store.set("rcarb.labSel", id);
    if (streamCtl) streamCtl.abort();
    streamFor = id; loadedFor = id;
    const con = $("#console");
    con.innerHTML = "";
    const j = state.jobs.find((x) => x.id === id);
    if (j) renderHead(j);
    document.querySelectorAll(".job").forEach((el) => el.classList.toggle("sel", el.dataset.id === id));
    const ctl = new AbortController(); streamCtl = ctl;
    try {
      const res = await api(`/jobs/${encodeURIComponent(id)}/stream?since=0`, { signal: ctl.signal });
      const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        const frag = document.createDocumentFragment();
        while ((nl = buf.indexOf("\n")) >= 0) {
          const raw = buf.slice(0, nl); buf = buf.slice(nl + 1);
          if (!raw) continue;
          const msg = JSON.parse(raw);
          if (msg.line !== undefined) {
            const span = document.createElement("span");
            const cls = lineClass(msg.line); if (cls) span.className = cls;
            span.textContent = msg.line + "\n"; frag.appendChild(span);
          } else if (msg.job) {
            const k = state.jobs.findIndex((x) => x.id === msg.job.id);
            if (k >= 0) state.jobs[k] = msg.job; else state.jobs.unshift(msg.job);
            if (selected === msg.job.id) renderHead(msg.job);
          }
        }
        con.appendChild(frag);
        if ($("#autoScroll").checked) con.scrollTop = con.scrollHeight;
      }
    } catch (e) {
      if (e.name !== "AbortError") { loadedFor = null; con.insertAdjacentText("beforeend", `\n[stream closed: ${e.message}]\n`); }
    }
    if (streamFor === id) { streamFor = null; refresh(); }
  }

  // ---------- actions ----------
  async function start(action, params) {
    $("#runMsg").textContent = "";
    try {
      const r = await (await api("/jobs", { method: "POST", body: JSON.stringify({ action, params }) })).json();
      $("#runMsg").textContent = r.position > 0 ? `Queued · ${r.position} ahead` : "Started";
      await refresh();
      openJob(r.job.id);
    } catch (e) { $("#runMsg").textContent = "Couldn't start: " + e.message; }
  }

  document.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", () => {
    if (b.dataset.confirm && !b.classList.contains("armed")) {
      b.dataset.label = b.dataset.label || b.textContent;
      b.classList.add("armed"); b.textContent = "Click again to confirm";
      setTimeout(() => { if (b.classList.contains("armed")) { b.classList.remove("armed"); b.textContent = b.dataset.label; } }, 4000);
      return;
    }
    if (b.dataset.confirm) { b.classList.remove("armed"); b.textContent = b.dataset.label || "Fix problems"; }
    start(b.dataset.act, {});
  }));
  $("#runType").addEventListener("click", (e) => {
    const t = e.target.closest("button"); if (!t) return;
    runType = t.dataset.t;
    document.querySelectorAll("#runType button").forEach((x) => x.classList.toggle("on", x === t));
    render();
  });
  $("#runApp").addEventListener("change", () => { store.set("rcarb.labApp", $("#runApp").value); $("#runInc").dataset.sig = ""; fillIncidents(); });
  $("#runInc").addEventListener("change", () => { incKey = $("#runInc").value; store.set("rcarb.labInc", incKey); });
  $("#runBtn").addEventListener("click", () => {
    const params = { incident: $("#runInc").value };
    if (runType === "verifier") params.delay = Number($("#runDelay").value || 180);
    start(runType, params);
  });
  $("#jobList").addEventListener("click", (e) => { const el = e.target.closest(".job"); if (el) openJob(el.dataset.id); });
  $("#stopBtn").addEventListener("click", async () => {
    if (!selected) return;
    try { await api(`/jobs/${encodeURIComponent(selected)}/stop`, { method: "POST" }); } catch (e) { alertLine("Stop failed: " + e.message); }
    refresh();
  });
  function alertLine(t) { $("#console").insertAdjacentText("beforeend", `\n[${t}]\n`); }

  // ---------- tabs ----------
  function show(view) {
    document.querySelectorAll(".tab").forEach((t) => { const on = t.dataset.view === view; t.classList.toggle("active", on); t.setAttribute("aria-selected", on); });
    $("#view-board").hidden = view !== "board";
    $("#view-lab").hidden = view !== "lab";
    $("#demoBanner").style.display = view === "lab" ? "none" : "";
    store.set("rcarb.view", view);
    clearInterval(pollTimer);
    pollTimer = setInterval(refresh, view === "lab" ? 3000 : 15000);
    refresh();
  }
  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => show(t.dataset.view)));
  clearInterval(tick); tick = setInterval(() => { const j = state.jobs.find((x) => x.id === selected); if (j && j.status === "running") $("#cTime").textContent = dur(j.started, null); }, 1000);

  // ---------- settings (helper fields) ----------
  $("#settingsBtn").addEventListener("click", () => {
    const f = $("#settingsForm"); f.elements.helperUrl.value = hcfg.url; f.elements.helperKey.value = hcfg.key;
  });
  $("#settings").addEventListener("close", () => {
    if ($("#settings").returnValue !== "save") return;
    const f = $("#settingsForm");
    hcfg = { url: f.elements.helperUrl.value.trim() || "http://127.0.0.1:8765", key: f.elements.helperKey.value.trim() };
    store.set("rcarb.helper", hcfg); state.catalog = null; refresh();
  });

  show(store.get("rcarb.view", "board"));
})();

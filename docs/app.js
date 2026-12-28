/* RCA Run Board — Feature 1: runs dashboard */
(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } }
  };

  const DEFAULTS = { repo: "Mathinm/rca-run-board", branch: "main", folder: "runs", members: "mathin, pandu, snehitha, parinitha" };
  let cfg = Object.assign({}, DEFAULTS, store.get("rcarb.cfg", {}));
  let cache = store.get("rcarb.cache", null); // {runs, fetchedAt, errors}
  let runs = [];
  let usingDemo = false;
  let sort = { key: "date", dir: -1 };
  let activeId = null;

  const COLORS = ["#2b5fd9", "#6d4fd6", "#0e7c86", "#c2410c", "#14804a", "#a16207"];
  const memberColor = (m) => { const list = members(); const i = Math.max(0, list.indexOf(m)); return COLORS[i % COLORS.length]; };
  const members = () => cfg.members.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");

  // ---------- normalise ----------
  function norm(r) {
    const o = Object.assign({}, r);
    o.member = (o.member || "unknown").toLowerCase();
    o.run_type = (o.run_type || "baseline").toLowerCase();
    o.date = o.date || null;
    o._t = o.date ? Date.parse(o.date) : 0;
    o.judge_correct = o.judge_correct === true ? true : o.judge_correct === false ? false : null;
    o.judge_score = typeof o.judge_score === "number" ? o.judge_score : null;
    o.verifier_decision = o.verifier_decision ? String(o.verifier_decision).toUpperCase() : null;
    o.feedback_used = !!o.feedback_used;
    o.incident_key = o.incident_key || "";
    return o;
  }

  // ---------- columns ----------
  const verdictText = (r) => r.judge_correct === true ? "Correct" : r.judge_correct === false ? "Wrong" : "No verdict";
  const COLS = [
    { key: "incident", label: "Incident", val: (r) => r.problem_id || "", html: (r) => `<div class="inc">${esc(r.incident_key ? r.incident_key + " · " : "")}${esc(short(r.problem_id))}<small>${esc(r.run_id)}</small></div>` },
    { key: "date", label: "Date", val: (r) => r._t, html: (r) => r._t ? `<span title="${esc(r.date)}">${fmtDate(r._t)}</span>` : "—" },
    { key: "member", label: "Run by", val: (r) => r.member, html: (r) => `<span class="avatar" style="background:${memberColor(r.member)}">${esc(r.member[0]?.toUpperCase() || "?")}</span>${esc(cap(r.member))}` },
    { key: "app", label: "App", val: (r) => r.app || "", html: (r) => r.app ? `<span class="pill ${r.app.startsWith("Hotel") ? "teal" : "violet"}">${esc(r.app)}</span>` : "—" },
    { key: "run_type", label: "Run type", val: (r) => r.run_type, html: (r) => `<span class="pill ${({ baseline: "mute", verifier: "info", feedback: "violet" })[r.run_type] || "mute"}">${esc(cap(r.run_type))}</span>` },
    { key: "judge", label: "Judge verdict", val: (r) => r.judge_correct === null ? -1 : +r.judge_correct, html: (r) => `<span class="pill ${r.judge_correct === true ? "ok" : r.judge_correct === false ? "bad" : "warn"}">${verdictText(r)}</span>` },
    { key: "judge_score", label: "Score", val: (r) => r.judge_score ?? -1, html: (r) => r.judge_score === null ? "—" : `<span class="score"><span class="mini"><span style="width:${r.judge_score}%;background:${r.judge_score >= 80 ? "var(--ok)" : r.judge_score >= 40 ? "var(--warn)" : "var(--bad)"}"></span></span>${r.judge_score}</span>` },
    { key: "verifier_decision", label: "Verifier", val: (r) => r.verifier_decision || "", html: (r) => r.verifier_decision ? `<span class="pill ${r.verifier_decision === "ACCEPT" ? "ok" : "bad"}">${esc(r.verifier_decision)}</span>${agreeMark(r)}` : `<span class="pill mute">n/a</span>` },
    { key: "claims", label: "Claims S/C/U", val: (r) => r.claims ? r.claims.C * 100 + r.claims.S : -1, html: (r) => r.claims ? `<span class="claims"><b class="s">${r.claims.S}</b><b class="c">${r.claims.C}</b><b class="u">${r.claims.U}</b></span>` : "—" },
    { key: "verify_delay_s", label: "Verified after", val: (r) => r.verify_delay_s ?? -1, html: (r) => r.verify_delay_s == null ? "—" : `${r.verify_delay_s}s` },
    { key: "feedback_used", label: "Feedback", val: (r) => +r.feedback_used, html: (r) => r.feedback_used ? `<span class="pill violet">Yes</span>` : `<span class="pill mute">No</span>` },
    { key: "agent_model", label: "Agent / model", val: (r) => (r.agent || "") + (r.agent_model || ""), html: (r) => `<span class="mono">${esc(r.agent || "")}${r.agent_model ? " · " + esc(r.agent_model) : ""}</span>` },
    { key: "judge_model", label: "Judge model", val: (r) => r.judge_model || "", html: (r) => `<span class="mono">${esc(r.judge_model || "—")}</span>` },
    { key: "diagnosis", label: "Diagnosis", val: (r) => r.diagnosis || "", html: (r) => `<div class="cell-diag" title="${esc(r.diagnosis)}">${esc(r.diagnosis || "—")}</div>` },
    { key: "notes", label: "Notes", val: (r) => r.notes || "", html: (r) => `<div class="cell-notes" title="${esc(r.notes)}">${esc(r.notes || "—")}</div>` }
  ];
  function agreeMark(r) {
    if (r.run_type !== "verifier" || r.judge_correct === null || !r.verifier_decision) return "";
    const agree = (r.verifier_decision === "ACCEPT") === r.judge_correct;
    return ` <span title="${agree ? "Agrees with judge" : "Disagrees with judge"}" style="color:var(--${agree ? "ok" : "bad"});font-weight:700">${agree ? "✓" : "✗"}</span>`;
  }
  const short = (p) => (p || "").replace(/_(hotel_reservation|social_network)$/, "").replace(/_/g, " ");
  const fmtDate = (t) => new Date(t).toLocaleString(undefined, { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

  // ---------- filters ----------
  const FILTERS = [
    { key: "member", label: "Run by", opts: () => uniq(runs.map((r) => r.member)).map((m) => [m, cap(m)]) },
    { key: "app", label: "App", opts: () => uniq(runs.map((r) => r.app).filter(Boolean)).map((a) => [a, a]) },
    { key: "run_type", label: "Run type", opts: () => uniq(runs.map((r) => r.run_type)).map((t) => [t, cap(t)]) },
    { key: "judge", label: "Judge verdict", opts: () => [["true", "Correct"], ["false", "Wrong"], ["null", "No verdict"]] },
    { key: "verifier_decision", label: "Verifier decision", opts: () => [["ACCEPT", "ACCEPT"], ["REJECT", "REJECT"], ["none", "n/a"]] },
    { key: "agreement", label: "Verifier vs judge", opts: () => [["agree", "Agrees"], ["disagree", "Disagrees"]] },
    { key: "feedback_used", label: "Feedback", opts: () => [["true", "Used"], ["false", "Not used"]] },
    { key: "agent_model", label: "Agent model", opts: () => uniq(runs.map((r) => r.agent_model).filter(Boolean)).map((m) => [m, m]) },
    { key: "judge_model", label: "Judge model", opts: () => uniq(runs.map((r) => r.judge_model).filter(Boolean)).map((m) => [m, m]) },
    { key: "incident_key", label: "Incident", opts: () => uniq(runs.map((r) => r.incident_key).filter(Boolean)).sort().map((k) => [k, k]) },
    { key: "from", label: "From date", date: true },
    { key: "to", label: "To date", date: true }
  ];
  const uniq = (a) => [...new Set(a)];
  let fstate = store.get("rcarb.filters", {});

  function buildFilters() {
    $("#filterGrid").innerHTML = FILTERS.map((f) => f.date
      ? `<label class="fld"><span>${f.label}</span><input type="date" data-f="${f.key}" value="${esc(fstate[f.key] || "")}"></label>`
      : `<label class="fld"><span>${f.label}</span><select data-f="${f.key}"><option value="">All</option>${f.opts().map(([v, l]) => `<option value="${esc(v)}"${fstate[f.key] === v ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></label>`
    ).join("");
    $("#q").value = fstate.q || "";
  }
  function passes(r) {
    const f = fstate;
    if (f.member && r.member !== f.member) return false;
    if (f.app && r.app !== f.app) return false;
    if (f.run_type && r.run_type !== f.run_type) return false;
    if (f.judge && String(r.judge_correct) !== f.judge) return false;
    if (f.verifier_decision) { if (f.verifier_decision === "none" ? r.verifier_decision : r.verifier_decision !== f.verifier_decision) return false; }
    if (f.agreement) {
      if (r.run_type !== "verifier" || r.judge_correct === null || !r.verifier_decision) return false;
      const agree = (r.verifier_decision === "ACCEPT") === r.judge_correct;
      if ((f.agreement === "agree") !== agree) return false;
    }
    if (f.feedback_used && String(r.feedback_used) !== f.feedback_used) return false;
    if (f.agent_model && r.agent_model !== f.agent_model) return false;
    if (f.judge_model && r.judge_model !== f.judge_model) return false;
    if (f.incident_key && r.incident_key !== f.incident_key) return false;
    if (f.from && r._t && r._t < Date.parse(f.from)) return false;
    if (f.to && r._t && r._t > Date.parse(f.to) + 86399999) return false;
    if (f.q) {
      const hay = [r.run_id, r.problem_id, r.incident_key, r.app, r.member, r.diagnosis, r.notes, r.agent_model, r.judge_model].join(" ").toLowerCase();
      if (!f.q.toLowerCase().split(/\s+/).every((w) => hay.includes(w))) return false;
    }
    return true;
  }

  // ---------- KPIs ----------
  function pct(n, d) { return d ? Math.round((100 * n) / d) : null; }
  function kpiCard(label, value, sub, barPct) {
    return `<div class="kpi"><div class="kpi-label">${label}</div><div class="kpi-value">${value}</div><div class="kpi-sub">${sub}</div>${barPct == null ? "" : `<div class="bar"><span style="width:${barPct}%"></span></div>`}</div>`;
  }
  function renderKpis(list) {
    const base = list.filter((r) => r.run_type === "baseline" && r.judge_correct !== null);
    const baseOk = base.filter((r) => r.judge_correct).length;
    const ver = list.filter((r) => r.run_type === "verifier" && r.judge_correct !== null && r.verifier_decision);
    const verWrong = ver.filter((r) => !r.judge_correct), caught = verWrong.filter((r) => r.verifier_decision === "REJECT").length;
    const verRight = ver.filter((r) => r.judge_correct), falseAlarms = verRight.filter((r) => r.verifier_decision === "REJECT").length;
    const fb = list.filter((r) => r.run_type === "feedback" && r.judge_correct !== null), fbOk = fb.filter((r) => r.judge_correct).length;
    const byMember = members().map((m) => [m, list.filter((r) => r.member === m).length]);
    const others = list.filter((r) => !members().includes(r.member)).length;
    if (others) byMember.push(["other", others]);
    const maxM = Math.max(1, ...byMember.map(([, n]) => n));
    const show = (p) => (p == null ? "—" : p + "%");
    $("#kpis").innerHTML =
      `<div class="kpi"><div class="kpi-label">Runs</div><div class="kpi-value">${list.length}</div>
        <div class="people">${byMember.map(([m, n]) => `<div class="person"><span>${esc(cap(m))}</span><span class="track"><span style="width:${(100 * n) / maxM}%;background:${memberColor(m)}"></span></span><b>${n}</b></div>`).join("")}</div></div>` +
      kpiCard("Baseline agent accuracy", show(pct(baseOk, base.length)), `${baseOk} of ${base.length} judged correct`, pct(baseOk, base.length)) +
      kpiCard("Verifier catch rate", show(pct(caught, verWrong.length)), `${caught} of ${verWrong.length} wrong diagnoses rejected`, pct(caught, verWrong.length)) +
      kpiCard("Verifier false alarms", show(pct(falseAlarms, verRight.length)), `${falseAlarms} of ${verRight.length} correct diagnoses rejected`, pct(falseAlarms, verRight.length)) +
      kpiCard("Fixed with feedback", show(pct(fbOk, fb.length)), `${fbOk} of ${fb.length} feedback re-runs correct`, pct(fbOk, fb.length));
  }

  // ---------- table ----------
  function renderHead() {
    $("#headRow").innerHTML = COLS.map((c) => `<th data-k="${c.key}" class="${sort.key === c.key ? "sorted" : ""}">${c.label}<span class="arr">${sort.key === c.key ? (sort.dir > 0 ? "▲" : "▼") : "↕"}</span></th>`).join("");
  }
  function render() {
    const list = runs.filter(passes);
    const col = COLS.find((c) => c.key === sort.key) || COLS[1];
    list.sort((a, b) => { const x = col.val(a), y = col.val(b); return (x > y ? 1 : x < y ? -1 : 0) * sort.dir; });
    renderHead();
    $("#tbody").innerHTML = list.map((r) => `<tr data-id="${esc(r.run_id)}" class="${r.run_id === activeId ? "active" : ""}">${COLS.map((c) => `<td>${c.html(r)}</td>`).join("")}</tr>`).join("");
    $("#empty").hidden = list.length > 0;
    $("#countLabel").textContent = `Showing ${list.length} of ${runs.length} runs`;
    renderKpis(list);
  }

  // ---------- drawer (detail; full version is Feature 2) ----------
  function openDrawer(id) {
    const r = runs.find((x) => x.run_id === id); if (!r) return;
    activeId = id; render();
    $("#dKicker").textContent = `${cap(r.run_type)} run · ${cap(r.member)} · ${r._t ? fmtDate(r._t) : "no date"}`;
    $("#dTitle").textContent = `${r.incident_key ? r.incident_key + " · " : ""}${r.problem_id || r.run_id}`;
    const row = (k, v) => `<dt>${k}</dt><dd>${v}</dd>`;
    $("#dBody").innerHTML =
      `<dl class="kv">${row("Run ID", `<span class="mono">${esc(r.run_id)}</span>`)}${row("App", esc(r.app || "—"))}
        ${row("Judge verdict", COLS[5].html(r))}${row("Judge score", COLS[6].html(r))}
        ${row("Verifier", COLS[7].html(r))}${row("Claims S/C/U", COLS[8].html(r))}
        ${row("Verified after", COLS[9].html(r))}${row("Feedback used", COLS[10].html(r))}
        ${row("Agent / model", COLS[11].html(r))}${row("Judge model", COLS[12].html(r))}</dl>
       <div class="section-title">Agent's diagnosis</div><div class="quote">${esc(r.diagnosis || "Not recorded for this run.")}</div>
       <div class="section-title">Notes</div><div class="quote">${esc(r.notes || "—")}</div>
       <div class="section-title">Claims, evidence and feedback</div>
       <div class="soon">The full incident view (every claim with its verdict and evidence, the anomalies, and the feedback sent to the agent) comes in Feature 2.</div>`;
    $("#drawer").classList.add("open"); $("#scrim").classList.add("open"); $("#drawer").setAttribute("aria-hidden", "false");
  }
  function closeDrawer() { activeId = null; $("#drawer").classList.remove("open"); $("#scrim").classList.remove("open"); $("#drawer").setAttribute("aria-hidden", "true"); render(); }

  // ---------- data ----------
  function setRuns(list, demo) {
    const seen = new Map();
    list.map(norm).forEach((r, i) => { r.run_id = r.run_id || `run-${i}`; seen.set(r.run_id, r); });
    runs = [...seen.values()]; usingDemo = demo;
    $("#demoBanner").hidden = !demo;
    buildFilters(); render();
  }
  function relTime(t) {
    const s = Math.round((Date.now() - t) / 1000);
    if (s < 60) return "just now"; if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`; return fmtDate(t);
  }
  function showStatus() {
    if (!cache) { $("#fetchStatus").textContent = usingDemo ? "Demo data" : "Not fetched yet"; return; }
    const err = cache.errors?.length ? ` · ${cache.errors.length} issue(s)` : "";
    $("#fetchStatus").textContent = `Updated ${relTime(cache.fetchedAt)}${err}`;
    $("#fetchStatus").title = cache.errors?.join("\n") || "";
  }
  async function fetchMember(m) {
    const path = `${cfg.folder.replace(/^\/|\/$/g, "")}/${m}.jsonl`;
    const api = `https://api.github.com/repos/${cfg.repo}/contents/${path}?ref=${encodeURIComponent(cfg.branch)}`;
    let res = await fetch(api, { headers: { Accept: "application/vnd.github.raw" }, cache: "no-store" });
    if (res.status === 403 || res.status === 429) { // API rate limit: fall back to raw CDN
      res = await fetch(`https://raw.githubusercontent.com/${cfg.repo}/${cfg.branch}/${path}?t=${Date.now()}`, { cache: "no-store" });
    }
    if (res.status === 404) return { m, rows: [], missing: true };
    if (!res.ok) throw new Error(`${m}: HTTP ${res.status}`);
    const text = await res.text();
    const rows = []; let bad = 0;
    text.split(/\r?\n/).forEach((line) => { if (!line.trim()) return; try { const o = JSON.parse(line); o.member = o.member || m; rows.push(o); } catch { bad++; } });
    return { m, rows, bad };
  }
  async function fetchLatest() {
    if (!cfg.repo) { openSettings(); return; }
    const btn = $("#fetchBtn"); btn.classList.add("loading"); btn.disabled = true; $("#fetchStatus").textContent = "Fetching…";
    const errors = []; let all = [];
    const results = await Promise.allSettled(members().map(fetchMember));
    results.forEach((r, i) => {
      if (r.status === "rejected") errors.push(String(r.reason.message || r.reason));
      else { all = all.concat(r.value.rows); if (r.value.missing) errors.push(`${members()[i]}: no runs file yet`); if (r.value.bad) errors.push(`${members()[i]}: ${r.value.bad} unreadable line(s)`); }
    });
    btn.classList.remove("loading"); btn.disabled = false;
    if (!all.length && errors.length === members().length && results.every((r) => r.status === "rejected")) {
      $("#fetchStatus").textContent = "Fetch failed"; $("#fetchStatus").title = errors.join("\n"); return;
    }
    if (!all.length) { // repo reachable but nobody has pushed runs yet → keep demo data
      setRuns(window.DEMO_RUNS || [], true);
      $("#fetchStatus").textContent = "No runs pushed yet · showing demo"; $("#fetchStatus").title = errors.join("\n"); return;
    }
    cache = { runs: all, fetchedAt: Date.now(), errors };
    store.set("rcarb.cache", cache);
    setRuns(all, false); showStatus();
  }

  // ---------- settings ----------
  function openSettings() {
    const f = $("#settingsForm");
    ["repo", "branch", "folder", "members"].forEach((k) => (f.elements[k].value = cfg[k] || ""));
    $("#settings").showModal();
  }
  $("#settings").addEventListener("close", () => {
    if ($("#settings").returnValue !== "save") return;
    const f = $("#settingsForm");
    cfg = { repo: f.elements.repo.value.trim(), branch: f.elements.branch.value.trim() || "main", folder: f.elements.folder.value.trim() || "runs", members: f.elements.members.value.trim() || DEFAULTS.members };
    store.set("rcarb.cfg", cfg); $("#repoLabel").textContent = cfg.repo || "Verified Diagnosis & Gated Mitigation";
    fetchLatest();
  });

  // ---------- theme ----------
  function applyTheme(t) { if (t) document.documentElement.setAttribute("data-theme", t); else document.documentElement.removeAttribute("data-theme"); }
  applyTheme(store.get("rcarb.theme", null));
  $("#themeBtn").addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    const next = cur === "dark" ? "light" : "dark"; applyTheme(next); store.set("rcarb.theme", next);
  });

  // ---------- events ----------
  $("#fetchBtn").addEventListener("click", fetchLatest);
  $("#settingsBtn").addEventListener("click", openSettings);
  $("#filterGrid").addEventListener("change", (e) => { const k = e.target.dataset.f; if (!k) return; fstate[k] = e.target.value; store.set("rcarb.filters", fstate); render(); });
  $("#q").addEventListener("input", (e) => { fstate.q = e.target.value; store.set("rcarb.filters", fstate); render(); });
  $("#clearBtn").addEventListener("click", () => { fstate = {}; store.set("rcarb.filters", fstate); buildFilters(); render(); });
  $("#headRow").addEventListener("click", (e) => { const th = e.target.closest("th"); if (!th) return; const k = th.dataset.k; sort = { key: k, dir: sort.key === k ? -sort.dir : (k === "date" ? -1 : 1) }; render(); });
  $("#tbody").addEventListener("click", (e) => { const tr = e.target.closest("tr"); if (tr) openDrawer(tr.dataset.id); });
  $("#dClose").addEventListener("click", closeDrawer); $("#scrim").addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && activeId) closeDrawer(); });
  setInterval(showStatus, 30000);

  // ---------- start ----------
  $("#repoLabel").textContent = cfg.repo || "Verified Diagnosis & Gated Mitigation";
  if (cache && cache.runs?.length) setRuns(cache.runs, false); else setRuns(window.DEMO_RUNS || [], true);
  showStatus();
  if (cfg.repo) fetchLatest(); // auto-refresh on open

  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) navigator.serviceWorker.register("sw.js").catch(() => {});
})();

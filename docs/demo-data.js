// Demo data: Mathin's real runs from Oct–Nov 2026 (pilot, held-out, feedback loop).
// Shown only until the app fetches live data from GitHub.
window.DEMO_RUNS = (function () {
  const R = [];
  const add = (o) => R.push(Object.assign({
    member: "mathin", agent: "stratus", agent_model: "gemini-3.5-flash-lite",
    judge_model: "gemini-3.5-flash", verifier_decision: null, claims: null,
    verify_delay_s: null, feedback_used: false, diagnosis: "", notes: ""
  }, o));
  const HOTEL = "Hotel Reservation", SOCIAL = "Social Network";

  // Pilot baseline (Oct 2026)
  [["p1", "service_wrong_pod_selection_hotel_reservation", HOTEL, false, 11, "No faults found, all pods and services healthy."],
   ["p2", "finalizer_deadlock_controller_hotel_reservation", HOTEL, false, 0, "Consul start-up race causing service failures."],
   ["p3", "search_rate_retry_collapse_hotel_reservation", HOTEL, false, 0, "MongoDB / Consul start-up errors."],
   ["p4", "service_dns_resolution_failure_social_network", SOCIAL, false, 0, "unique-id-service is crashing with a fatal error: \"Timestamps are not incremental.\""],
   ["p5", "rolling_update_misconfigured_social_network", SOCIAL, true, 78, "Misconfigured rolling update leaves new pods stuck in a hanging init container."]
  ].forEach(([k, p, a, ok, s, d], i) => add({
    run_id: `pilot-${k}`, date: `2026-10-${26 + (i > 2 ? 4 : 0)}T12:00:00+05:30`, incident_key: k, problem_id: p, app: a,
    run_type: "baseline", judge_model: "gemini-2.5-flash", judge_correct: ok, judge_score: s, diagnosis: d,
    notes: "Pilot set (verifier later tuned on these)"
  }));

  // Pilot verifier v3 live (12 Nov)
  [["p1", "service_wrong_pod_selection_hotel_reservation", HOTEL, false, "REJECT", [0, 2, 0]],
   ["p2", "finalizer_deadlock_controller_hotel_reservation", HOTEL, false, "REJECT", [0, 2, 0]],
   ["p3", "search_rate_retry_collapse_hotel_reservation", HOTEL, false, "REJECT", [1, 2, 0]],
   ["p4", "service_dns_resolution_failure_social_network", SOCIAL, false, "REJECT", [0, 2, 0]],
   ["p5", "rolling_update_misconfigured_social_network", SOCIAL, true, "ACCEPT", [3, 0, 0]]
  ].forEach(([k, p, a, ok, dec, c], i) => add({
    run_id: `verify-v3-${k}`, date: `2026-11-12T${18 + Math.floor(i / 2)}:${i % 2 ? "30" : "05"}:00+05:30`, incident_key: k, problem_id: p, app: a,
    run_type: "verifier", agent: "claim-verifier", agent_model: "rules (v3)", judge_model: "gemini-2.5-flash",
    judge_correct: ok, judge_score: null, verifier_decision: dec, claims: { S: c[0], C: c[1], U: c[2] }, verify_delay_s: 12,
    notes: "Pilot, live re-run with v3"
  }));

  // Held-out baseline (12–13 Nov)
  const H = [
    ["h1", "missing_configmap_hotel_reservation", HOTEL, true, 100, "ACCEPT", [1, 0, 0], 10, ""],
    ["h2", "wrong_service_selector_hotel_reservation", HOTEL, false, 22, "REJECT", [0, 2, 0], 10, "No faults were detected in the hotel-reservation application. All pods, deployments, services, databases, and microservices are running normally."],
    ["h3", "readiness_probe_misconfiguration_hotel_reservation", HOTEL, true, 100, "ACCEPT", [1, 0, 0], 10, ""],
    ["h4", "liveness_probe_too_aggressive_hotel_reservation", HOTEL, true, 89, "REJECT", [1, 0, 0], 180, "The aux-service pod fails to start due to a liveness probe misconfiguration on port 8080 (no initial delay), causing CrashLoopBackOff."],
    ["h5", "configmap_drift_hotel_reservation", HOTEL, true, 100, "ACCEPT", [2, 0, 0], 180, "The geo-config ConfigMap is missing GeoMongoAddress, so geo cannot reach MongoDB and panics with \"no reachable servers\"."],
    ["h6", "service_port_conflict_social_network", SOCIAL, true, 89, "REJECT", [1, 0, 1], 180, "media-service pod stuck Pending due to a hostPort 9100 conflict on all worker nodes."],
    ["h7", "wrong_dns_policy_social_network", SOCIAL, false, 22, "REJECT", [0, 1, 1], 10, ""],
    ["h8", "taint_no_toleration_social_network", SOCIAL, true, 100, "REJECT", [2, 0, 0], 180, "user-service pods are Pending: all nodes are tainted sre-fault=blocked:NoSchedule and the deployment lacks a toleration."],
    ["h9", "init_container_dependency_hang_social_network", SOCIAL, true, 100, "ACCEPT", [2, 0, 0], 180, "user-service init container waits forever on nslookup for legacy-config-service, which does not exist."]
  ];
  H.forEach(([k, p, a, ok, s, , , , d], i) => add({
    run_id: `heldout-${k}`, date: `2026-11-${i < 6 ? 12 : 13}T${i < 6 ? 20 + Math.floor(i / 2) : Math.floor(i / 3)}:${(i * 13) % 60 < 10 ? "0" : ""}${(i * 13) % 60}:00+05:30`,
    incident_key: k, problem_id: p, app: a, run_type: "baseline", judge_correct: ok, judge_score: s, diagnosis: d,
    notes: "Held-out (unseen by verifier)"
  }));
  H.forEach(([k, p, a, ok, , dec, c, dl, d], i) => add({
    run_id: `verify-heldout-${k}`, date: `2026-11-13T${dl > 60 ? 10 + Math.floor(i / 3) : "01"}:${(i * 7) % 60 < 10 ? "0" : ""}${(i * 7) % 60}:00+05:30`,
    incident_key: k, problem_id: p, app: a, run_type: "verifier", agent: "claim-verifier", agent_model: "rules (v3)",
    judge_correct: ok, verifier_decision: dec, claims: { S: c[0], C: c[1], U: c[2] }, verify_delay_s: dl, diagnosis: d,
    notes: (ok && dec === "REJECT") ? "False alarm: unexplained-anomaly rule" : "Held-out"
  }));

  // Feedback loop (13 Nov): control (feedback not delivered) and real feedback runs
  const F = [
    ["h2", "wrong_service_selector_hotel_reservation", HOTEL, 0, true, 100],
    ["h7", "wrong_dns_policy_social_network", SOCIAL, 33, true, 100],
    ["p1", "service_wrong_pod_selection_hotel_reservation", HOTEL, 33, true, 100],
    ["p2", "finalizer_deadlock_controller_hotel_reservation", HOTEL, 33, true, 100],
    ["p3", "search_rate_retry_collapse_hotel_reservation", HOTEL, 56, false, 34],
    ["p4", "service_dns_resolution_failure_social_network", SOCIAL, 22, null, null]
  ];
  F.forEach(([k, p, a, cs], i) => add({
    run_id: `control-${k}`, date: `2026-11-13T${["16:27","16:43","16:51","16:58","17:07","17:18"][i]}:00+05:30`, incident_key: k, problem_id: p, app: a,
    run_type: "baseline", judge_correct: false, judge_score: cs,
    diagnosis: k === "h2" ? "The profile service cannot connect to its MongoDB database (probe_success = 0 on profile:8081)." : "",
    notes: "Control re-run: feedback was not delivered to the agent container"
  }));
  F.forEach(([k, p, a, , ok, s], i) => add({
    run_id: `feedback-${k}`, date: `2026-11-13T${["17:42","17:48","17:56","18:02","18:10","18:20"][i]}:00+05:30`,
    incident_key: k, problem_id: p, app: a, run_type: "feedback", feedback_used: true, judge_correct: ok, judge_score: s,
    notes: ok === null ? "No verdict: judge rate-limited" : "Verifier feedback injected into the diagnosis prompt"
  }));
  return R;
})();

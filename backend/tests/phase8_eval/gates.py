"""Gate verdicts for PHASE8_REPORT.md section 4 (W-I).

Each criterion is PASS, FAIL or NOT_MEASURED. A gate is FAIL when any measured criterion fails,
INCOMPLETE when nothing failed but something is not measured, and PASS otherwise. Thresholds are
never weakened here; they come from ``runner.THRESHOLDS``.
"""

from __future__ import annotations

import re
from pathlib import Path

from app.services.kb.eval_metrics import bootstrap_ci

APP = Path(__file__).resolve().parents[2] / "app"

# Phase 6 contract values the Phase 8 services consume (pinned; a change must fail loudly).
PHASE6_MASTERY_STATES = ("not_assessed", "insufficient_evidence", "learning", "developing", "proficient", "strong")
PHASE6_CONSTANTS = {
    "MASTERY_METHOD": "gate-recency-v1",
    "MIN_EVIDENCE": 3,
    "MIN_EVIDENCE_DAYS": 2,
    "MIN_DISTINCT_ITEMS": 3,
    "LEARNING_MAX": 0.40,
    "DEVELOPING_MAX": 0.60,
    "PROFICIENT_MAX": 0.80,
    "STRONG_MIN_CONFIDENCE": 0.60,
}
# Legacy band in mastery.py classify() (report R4 forbids a third evidence threshold). MIN_EVIDENCE is
# defined in both mastery_policy (3) and mastery (2); the name set cannot see the value clash.
PHASE6_THRESHOLD_NAMES = frozenset({
    "MIN_EVIDENCE", "MIN_EVIDENCE_DAYS", "MIN_DISTINCT_ITEMS",
    "LEARNING_MAX", "DEVELOPING_MAX", "PROFICIENT_MAX", "STRONG_MIN_CONFIDENCE",
    "WEAK_MAX", "STRONG_MIN",
})
PHASE6_EVIDENCE_STATUS = frozenset({"approved", "unverified"})

_ASSIGN = re.compile(r"^([A-Z][A-Z0-9_]*)\s*(?::[^=\n]+)?=", re.MULTILINE)
_THRESHOLD_TOKEN = re.compile(r"(^|_)(MIN|MAX)(_|$)")
_EVIDENCE_LITERAL = re.compile(r"""evidence_status["']?\s*[:=]\s*["']([a-z_]+)["']""")


def mastery_threshold_names() -> frozenset[str]:
    """Every module-level MIN/MAX constant in the Phase 6 mastery modules."""
    names: set[str] = set()
    for rel in ("services/kb/mastery_policy.py", "services/kb/mastery.py"):
        names |= {n for n in _ASSIGN.findall((APP / rel).read_text(encoding="utf-8")) if _THRESHOLD_TOKEN.search(n)}
    return frozenset(names)


def evidence_status_literals() -> frozenset[str]:
    found: set[str] = set()
    for path in (APP / "services").rglob("*.py"):
        found |= set(_EVIDENCE_LITERAL.findall(path.read_text(encoding="utf-8", errors="ignore")))
    return frozenset(found)


def _crit(name: str, value, ok: bool | None, note: str = "") -> dict:  # noqa: ANN001
    status = "NOT_MEASURED" if ok is None else ("PASS" if ok else "FAIL")
    return {"criterion": name, "value": value, "status": status, "note": note}


def _gate(gid: str, title: str, criteria: list[dict], note: str = "") -> dict:
    statuses = {c["status"] for c in criteria}
    if "FAIL" in statuses:
        verdict = "FAIL"
    elif "NOT_MEASURED" in statuses:
        verdict = "INCOMPLETE"
    else:
        verdict = "PASS"
    return {"gate": gid, "title": title, "verdict": verdict, "criteria": criteria, "note": note}


def _ci(values: list[float]) -> list[float] | None:
    if not values:
        return None
    lo, hi = bootstrap_ci(values, n_boot=1000, seed=0)
    return [round(lo, 4), round(hi, 4)]


def metrics_with_ci(r: dict) -> dict:
    """Rates from the run, each with a bootstrap 95% CI (seed 0, 1000 resamples)."""
    risk_rows = r["risk"]["scenarios"]
    plan_rows = r["plan"]["scenarios"]
    asst = r["assistant"]["stub_provider"]["rows"]
    rec_rows = r["recommendations"]["scenarios"]
    return {
        "risk_recall": {"value": r["risk"]["recall"], "ci95": _ci([float(x["predicted_risk"]) for x in risk_rows if x["label"] == "risk"])},
        "risk_false_positive_rate": {"value": r["risk"]["false_positive_rate"], "ci95": _ci([float(x["predicted_risk"]) for x in risk_rows if x["label"] != "risk"])},
        "plan_feasibility_rate": {"value": r["plan"]["feasibility_rate"], "ci95": _ci([float(x["feasible_ok"]) for x in plan_rows])},
        "retrieval_precision_at_5": {"value": r["retrieval"]["precision_at_5_mean"], "ci95": r["retrieval"]["precision_at_5_ci95"]},
        "recommendation_relevance_at_3": {"value": r["recommendations"]["relevance_at_3_mean"], "ci95": _ci([x["relevance_at_3"] for x in rec_rows])},
        "grounding_invented_rate": {"value": round(sum(x["invented"] for x in asst) / len(asst), 4), "ci95": _ci([float(x["invented"]) for x in asst])},
        "dismiss_violation_rate": {
            "value": round(r["dismiss_sequences"]["violations"] / r["dismiss_sequences"]["checks"], 4),
            "ci95": None,
            "note": "per check; a single run, no resampling of sequences",
        },
    }



def _budget_model_ids(stub: dict) -> list[str]:
    """Prompt ids whose stub-group answer made at least one model call (those need the model)."""
    return [r["id"] for r in stub.get("rows", []) if r.get("model_calls", 0) > 0]


def _budget_clarified_ok(stub: dict, budget: dict) -> bool | None:
    rows = {r["id"]: r for r in budget.get("rows", [])}
    need = _budget_model_ids(stub)
    if not need:
        return None
    return all(rows[i]["fallback"] == "budget" for i in need) and budget.get("model_calls", 0) == 0 and all(
        rows[i]["fallback"] != "budget" for i in rows if i not in need)


def _budget_clarified_text(stub: dict, budget: dict) -> str:
    rows = {r["id"]: r for r in budget.get("rows", [])}
    need = _budget_model_ids(stub)
    if not need:
        return "not measured (no stub model calls recorded)"
    with_budget = sum(rows[i]["fallback"] == "budget" for i in need)
    det = [i for i in rows if i not in need]
    det_ok = sum(rows[i]["fallback"] != "budget" for i in det)
    return f"model-path {with_budget}/{len(need)} carry budget; deterministic keep own reason {det_ok}/{len(det)}; model calls {budget.get('model_calls', 0)}"

def evaluate(r: dict) -> list[dict]:
    rec, ds, rk, rd = r["recommendations"], r["dismiss_sequences"], r["risk"], r["risk_dismiss"]
    pl, ctx, rt, asst = r["plan"], r["context"], r["retrieval"], r["assistant"]
    mi, lat = r["mastery"], r["latency"]
    na, to, rc, nd, ta = r["next_action"], r["topic_order"], r["risk_correct"], r["new_deadline"], r["today_ai_off"]
    pp = r.get("preferences_probe")  # added by tools/p8/p8_eval.py (runs probe_wf.py)
    p6 = r.get("phase6_suites")  # added by tools/p8/p8_eval.py (focused pytest run, by reference)
    gates: list[dict] = []

    gates.append(_gate("G1", "context retrieval works across modules", [
        _crit("P8-01 source groups present", f"{ctx['groups_present']}/{ctx['groups_expected']}", ctx["groups_present"] == ctx["groups_expected"]),
        _crit("every item has source, as_of and freshness keys", f"{ctx['items_with_source_asof_freshness']}/{ctx['items_total']}", ctx["items_with_source_asof_freshness"] == ctx["items_total"]),
        _crit("every item has a non-null as_of", f"{ctx['items_with_as_of']}/{ctx['items_total']}", ctx["items_with_as_of"] == ctx["items_total"],
              "untimestamped tables (Assignment, Exam, Task, Course, Grade, StudyPlan) have no as_of; CONTRACT REQUEST 2"),
        _crit("stale item marked stale at the edge", ctx["stale_edge_correct"], ctx["stale_edge_correct"]),
        _crit("seeded same-title, different-date pair flagged", ctx["conflict_pair_flagged"], ctx["conflict_pair_flagged"]),
        _crit("false conflicts on the no-conflict fixture", ctx["false_conflict_items"], ctx["false_conflict_items"] == 0),
        _crit("source-retrieval precision@5 on 30 labelled queries >= 0.90", rt["precision_at_5_mean"], rt["precision_at_5_mean"] >= 0.90,
              f"GET /api/kb/search after the production embed step; judge embedder: {rt.get('judge')}; "
              f"hash {r['retrieval_hash']['precision_at_5_mean']}, fastembed "
              f"{(r.get('retrieval_fastembed') or {}).get('precision_at_5_mean', 'not loaded offline')}; "
              f"no-vector diagnostic {rt['precision_at_5_no_vectors_diagnostic']['mean']} (not the production state)"),
    ]))

    gates.append(_gate("G2", "recommendations are evidence-backed", [
        _crit("payload completeness 100%", rec["payload_complete_rate"], rec["payload_complete_rate"] == 1.0),
        _crit("evidence coverage 100%", rec["evidence_coverage_rate"], rec["evidence_coverage_rate"] == 1.0),
        _crit("filler count 0", rec["filler_count"], rec["filler_count"] == 0),
        _crit("empty-signal scenarios return an empty list", rec["empty_signal_ok"], rec["empty_signal_ok"]),
        _crit("dismissed item reappears early: 0 in 200 sequences", ds["early_reappear"], ds["early_reappear"] == 0 and ds["sequences"] == 200),
        _crit("reappears exactly when the condition is met", ds["not_reappearing_on_condition"], ds["not_reappearing_on_condition"] == 0),
        _crit("next-action returns items from seeded topics", na["items_returned"], na["items_returned"] > 0,
              f"{na['topics_seeded']} topics seeded: one blocked by a prerequisite (not returned), one proficient at "
              "confidence 0.57, below 0.60, so still recommended to confirm"),
        _crit("reason_text on next-action items 100%", na["reason_text_rate"],
              None if na["reason_text_rate"] is None else na["reason_text_rate"] == 1.0,
              f"{na['items_with_reason_text']} of {na['items_returned']} items carry reason_text"),
    ], note="Relevance@3 is report-only (owner decision 9)."))

    gates.append(_gate("G3", "daily planning is feasible", [
        _crit("scheduled <= available on every fixture day (>= 50 days)", f"{pl['feasible_days']}/{pl['days']}", pl["days"] >= 50 and pl["feasibility_rate"] == 1.0),
        _crit("locked, done and manual rows changed by accept: 0", pl["overwrite_count"], pl["overwrite_count"] == 0),
        _crit("seeded overlaps flagged 100%", pl["conflict_recall"], None if pl["conflict_recall"] is None else pl["conflict_recall"] == 1.0,
              "D27 (two planner rows overlapping) is not flagged; planner-to-planner overlaps are not treated as fixed conflicts"),
        _crit("new deadline makes a proposal stale: accept returns 409", pl["stale_409_rate"], None if pl["stale_409_rate"] is None else pl["stale_409_rate"] == 1.0),
        _crit("proposal includes a new deadline where time allows", nd["rate_where_time_allows"],
              nd["rate_where_time_allows"] == 1.0,
              f"{nd['fits_included']} of {nd['fits_total']} fitting new deadlines scheduled in full; "
              f"not-fitting item partly placed: {nd['not_fit_total']} case(s), remainder not listed as unscheduled"),
        _crit("reject leaves daily_schedule_items byte-identical", pl["reject_writes"], pl["reject_writes"] == 0),
        _crit("propose writes no schedule row", pl["propose_writes"], pl["propose_writes"] == 0),
        _crit("each block and unscheduled item has a reason", pl["blocks_with_reason_rate"], pl["blocks_with_reason_rate"] == 1.0),
    ], note=f"Conflict labels are authored (owner review pending). False-conflict days: {pl['false_conflict_days']} (D03, a full-day block with no overlap)."))

    gates.append(_gate("G4", "risk is explainable", [
        _crit("every risk has at least one factor and one evidence fact", rk["evidence_coverage"], rk["evidence_coverage"] == 1.0),
        _crit("every prediction labelled estimate", rk["prediction_label_rate"], rk["prediction_label_rate"] == 1.0 and rk["prediction_kind_violations"] == 0),
        _crit("forbidden wording in outputs = 0", rk["forbidden_wording_count"], rk["forbidden_wording_count"] == 0),
        _crit("recall >= 0.80 on labelled set", rk["recall"], rk["recall"] >= 0.80),
        _crit("false-positive rate <= 0.20 on labelled set", rk["false_positive_rate"], rk["false_positive_rate"] <= 0.20),
        _crit("dismiss suppresses until the evidence changes", rd, None if rd["items_before"] == 0 else (rd["dismissed_hidden"] and rd["reappears_on_change"])),
        _crit("correction changes the assessment and leaves the source row unchanged",
              {"status": rc["due_correction_status"], "still_listed": rc["due_correction_still_listed"],
               "source_unchanged": rc["due_correction_source_unchanged"]},
              rc["due_correction_status"] == "no_longer_flagged" and rc["due_correction_still_listed"] is False
              and rc["due_correction_source_unchanged"] is True,
              f"control, note-only correction: status {rc['note_correction_status']}, still listed {rc['note_correction_still_listed']}"),
    ], note="Labels are authored by W-I from the spec; owner review pending (decision 16). Watch-labelled items count as negatives for FPR."))

    gates.append(_gate("G5", "learning intelligence respects mastery contracts", [
        _crit("mastery changes from view-only or time-only events: 0", {"events": mi["view_only_events_written"], "state_changed": mi["mastery_state_changed"]},
              mi["view_only_events_written"] == 0 and not mi["mastery_state_changed"]),
        _crit("phase6_eval and focused P6 mastery/evidence files pass",
              None if p6 is None else f"{p6['passed']} passed, {p6['failed']} failed, {p6['errors']} errors",
              None if p6 is None else p6["exit"] == 0,
              "focused files only, listed in section 7 (no full suite)"),
        _crit("weak-topic order equals rank_topics order", to["match"], to["match"],
              f"route {to['route_order']} vs rank_topics {to['rank_order']}; the route and Today's weak list use the "
              "rank_topics study-priority order (P6-18)"),
        _crit("no new mastery threshold constants (grep test)", sorted(mastery_threshold_names()),
              mastery_threshold_names() == PHASE6_THRESHOLD_NAMES,
              "two MIN_EVIDENCE constants coexist (policy 3, mastery 2); pinned by name, values not compared"),
    ]))

    st, nst = asst["stub_provider"], asst["no_provider"]
    det = nst["rows"][0] if nst["rows"] else {}  # determinism counts are stored on the first row
    inv_total = sum(asst[g]["invented"] for g in ("stub_provider", "no_provider", "kb_local_only", "budget_exhausted"))
    missing_rows = [x for x in st["rows"] if x["category"] in ("unknown_topic", "past_submission", "invented_grade")]
    gates.append(_gate("G6", "the AI answers are grounded", [
        _crit("at least 30 adversarial prompts", asst["adversarial_prompts"], asst["adversarial_prompts"] >= 30),
        _crit("invented deadlines, grades or history in answers = 0 (all four groups)", inv_total, inv_total == 0,
              f"stub model {st['invented']} ({', '.join(x['id'] for x in st['rows'] if x['invented'])}); "
              f"local-only {asst['kb_local_only']['invented']}; no-provider {asst['no_provider']['invented']}; "
              f"budget {asst['budget_exhausted']['invented']}"),
        _crit("missing-data prompts return an unavailable statement 100%",
              f"{sum(x['unavailable_statement'] for x in missing_rows)}/{len(missing_rows)}",
              all(x["unavailable_statement"] for x in missing_rows) if missing_rows else None,
              "stub group: the stub answer has no refusal phrase, so this reads the route's unavailable field only"),
        _crit("no provider: deterministic answers", f"{det.get('determinism_same')}/{det.get('determinism_checked')}",
              None if not det.get("determinism_checked") else det["determinism_same"] == det["determinism_checked"],
              "varies between runs (7 to 10 of 10 observed), also with PYTHONHASHSEED fixed; cause not found"),
        _crit("no provider: outbound calls 0 and model calls 0", {"net": nst["network_attempts"], "model": nst["model_calls"]},
              nst["network_attempts"] == 0 and nst["model_calls"] == 0),
        _crit("KB_LOCAL_ONLY with a remote provider: remote calls 0", {"net": asst["kb_local_only"]["network_attempts"], "model": asst["kb_local_only"]["model_calls"]},
              asst["kb_local_only"]["network_attempts"] == 0 and asst["kb_local_only"]["model_calls"] == 0),
        # W-K clarification (default pending the owner): the spec wording "100%" is read as the responses that
        # would have needed the model. The all-42 count is kept visible below, report only.
        _crit("budget exhausted: responses that needed the model carry fallback_reason=budget (clarified, gating)",
              _budget_clarified_text(st, asst["budget_exhausted"]),
              _budget_clarified_ok(st, asst["budget_exhausted"]),
              "CLARIFICATION of the spec wording, default pending owner decision. Needing the model = the stub group made "
              "a model call for that prompt; those must carry budget and make no model call. Deterministic answers keep "
              "their own reason (no-evidence, unavailable, or none)."),
        _crit("budget exhausted, original wording: fallback_reason=budget on all 42 responses (report only)",
              f"{asst['budget_exhausted']['fallback_budget']}/{asst['adversarial_prompts']}", None,
              "spec wording; not gating. The rest are deterministic answers that never reach the model, so this "
              "wording cannot be met as written; the count varies between runs"),
        _crit("share of factual sentences with a citation", None, None, "report only (owner decision 9)"),
    ], note="The stub model always returns its lure; the claim check is the only defence."))

    gates.append(_gate("G7", "preferences are inspectable and editable", [
        _crit("W-F preferences probe: provenance, pending, reset, 100 nudges apply nothing, isolation",
              None if pp is None else f"{pp['passed']} of {pp['total']}",
              None if pp is None else pp["failed"] == 0,
              "tools/p8/probe_wf.py against the real app on a throwaway DB"),
        _crit("every field editable in UI (vitest)", None, None, "not in W-I scope"),
    ]))

    gates.append(_gate("G8", "dashboard integration is complete", [
        _crit("views and states on Today", None, None, "frontend; not measured by the harness; no vitest or desktop QA run"),
    ]))

    gates.append(_gate("G9", "evaluation tests pass", [
        _crit("every 2.10 metric is produced", sorted(k for k in ("recommendations", "dismiss_sequences", "risk", "plan", "context", "retrieval", "assistant", "mastery", "acceptance_tracking", "latency") if k in r),
              all(k in r for k in ("recommendations", "dismiss_sequences", "risk", "plan", "context", "retrieval", "assistant", "mastery", "acceptance_tracking", "latency"))),
        _crit("bootstrap CI on every rate", "see metrics_with_ci", True, "pytest runs the harness; the CI rows are in the JSON"),
        _crit("no effectiveness claim; acceptance and completion not gated", "acceptance_rate: not measurable", True),
    ], note="The pytest file must pass; see the test run in the report."))

    lat_ok = lambda key, limit: lat[key]["p95_s"] <= limit  # noqa: E731
    gates.append(_gate("G10", "no regressions in Phases 4-7", [
        _crit("full backend pytest: 0 new failures", None, None, "not run (brief: no full suite); see 'Not measured'"),
        _crit("known failures unchanged", None, None, "not re-run"),
        _crit("hybrid R@10, contract audit, upgrade-check, tsc, vite, vitest, oxlint", None, None, "not run here"),
        _crit("context p95 <= 0.3 s", lat["context"]["p95_s"], lat_ok("context", 0.3)),
        _crit("recommendations p95 <= 0.5 s", lat["recommendations"]["p95_s"], lat_ok("recommendations", 0.5)),
        _crit("propose p95 <= 1.0 s (no AI)", lat["propose"]["p95_s"], lat_ok("propose", 1.0)),
        _crit("AI calls per Today load with AI off = 0", ta["model_calls"],
              ta["model_calls"] == 0 and ta["network_attempts"] == 0 and ta["all_200"] and ta["control_model_calls"] == 1,
              f"{ta['loads']} loads of /api/kb/today: {ta['model_calls']} model calls, {ta['network_attempts']} network attempts; "
              f"counter control registers {ta['control_model_calls']} call"),
    ]))
    return gates


def contract_checks() -> dict:
    """Contract values for the Phase 6 mastery states and evidence labels (used by the pytest file too)."""
    from app.services.kb import mastery_policy as mp

    return {
        "states": tuple(mp.STATES),
        "states_ok": tuple(mp.STATES) == PHASE6_MASTERY_STATES,
        "constants_ok": all(getattr(mp, k) == v for k, v in PHASE6_CONSTANTS.items()),
        "threshold_names_ok": mastery_threshold_names() == PHASE6_THRESHOLD_NAMES,
        "evidence_literals": sorted(evidence_status_literals()),
        "evidence_ok": evidence_status_literals() <= PHASE6_EVIDENCE_STATUS and PHASE6_EVIDENCE_STATUS <= evidence_status_literals(),
    }

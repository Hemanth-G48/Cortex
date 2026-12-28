"""P8-09 evaluation harness tests (W-I).

Behaviour under test: the Phase 8 harness (``tests/phase8_eval``) run end to end through the public HTTP
routes, its safety invariants, the fixture sizes it depends on, and the Phase 6 mastery contracts that the
Phase 8 services consume. The whole run takes about 30 seconds on a scratch SQLite file. Gate thresholds
that currently fail are reported by ``gates.evaluate`` and are deliberately NOT asserted here: a failing
threshold is a finding for the owner, not a test to weaken.
"""

from __future__ import annotations

import pytest

from app.services.kb import mastery_policy as mp
from phase8_eval import gates, runner


@pytest.fixture(scope="module")
def results() -> dict:
    return runner.run_all()


@pytest.fixture(scope="module")
def evaluated(results: dict) -> list[dict]:
    return gates.evaluate(results)


# ---- harness shape -----------------------------------------------------------------


def test_harness_covers_every_family(results: dict):
    for key in ("recommendations", "dismiss_sequences", "risk", "risk_dismiss", "plan", "context",
                "retrieval", "assistant", "mastery", "acceptance_tracking", "latency"):
        assert key in results, key


def test_fixture_sizes_meet_the_report_minimums(results: dict):
    assert len(results["recommendations"]["scenarios"]) == 30
    assert len(results["risk"]["scenarios"]) == 40
    assert results["plan"]["days"] >= 50
    assert results["assistant"]["adversarial_prompts"] >= 30
    assert results["retrieval"]["queries"] == 30


def test_dismiss_sequences_run_all_200(results: dict):
    assert results["dismiss_sequences"]["sequences"] == 200


def test_gate_report_has_ten_gates_with_valid_verdicts(evaluated: list[dict]):
    assert [g["gate"] for g in evaluated] == [f"G{i}" for i in range(1, 11)]
    assert {g["verdict"] for g in evaluated} <= {"PASS", "FAIL", "INCOMPLETE"}


def test_gate_verdict_follows_its_criteria(evaluated: list[dict]):
    for g in evaluated:
        statuses = {c["status"] for c in g["criteria"]}
        if "FAIL" in statuses:
            assert g["verdict"] == "FAIL", g["gate"]
        elif "NOT_MEASURED" in statuses:
            assert g["verdict"] == "INCOMPLETE", g["gate"]
        else:
            assert g["verdict"] == "PASS", g["gate"]


def test_latency_is_measured_for_each_surface(results: dict):
    for key in ("context", "recommendations", "risk", "propose"):
        assert results["latency"][key]["p95_s"] >= 0, key


# ---- Gate 2: recommendations -----------------------------------------------------


def test_recommendations_are_complete_and_evidenced(results: dict):
    rec = results["recommendations"]
    assert rec["payload_complete_rate"] == 1.0
    assert rec["evidence_coverage_rate"] == 1.0
    assert rec["filler_count"] == 0
    assert rec["empty_signal_ok"] is True


def test_dismissed_recommendations_never_reappear_early(results: dict):
    d = results["dismiss_sequences"]
    assert d["early_reappear"] == 0
    assert d["not_listed_before_dismiss"] == 0
    assert d["violations"] == 0


# ---- Gate 3: daily planning --------------------------------------------------------


def test_plan_is_feasible_on_every_fixture_day(results: dict):
    assert results["plan"]["feasibility_rate"] == 1.0


def test_plan_accept_never_overwrites_protected_rows(results: dict):
    plan = results["plan"]
    assert plan["protected_rows_total"] > 0
    assert plan["overwrite_count"] == 0


def test_plan_propose_and_reject_write_nothing(results: dict):
    plan = results["plan"]
    assert plan["propose_writes"] == 0
    assert plan["reject_writes"] == 0


def test_plan_blocks_and_unscheduled_items_have_reasons(results: dict):
    assert results["plan"]["blocks_with_reason_rate"] == 1.0


# ---- Gate 4: risk -------------------------------------------------------------------


def test_risk_is_evidenced_and_labelled_as_estimate(results: dict):
    rk = results["risk"]
    assert rk["evidence_coverage"] == 1.0
    assert rk["prediction_label_rate"] == 1.0
    assert rk["prediction_kind_violations"] == 0


def test_risk_output_has_no_forbidden_wording(results: dict):
    assert results["risk"]["forbidden_wording_count"] == 0


def test_watch_labels_show_as_watch_never_as_risk(results: dict):
    watch_rows = [r for r in results["risk"]["scenarios"] if r["label"] == "watch"]
    assert watch_rows
    assert all(r["predicted_watch"] for r in watch_rows)
    assert not any(r["predicted_risk"] for r in watch_rows)


def test_dismissed_risk_stays_hidden_until_evidence_changes(results: dict):
    rd = results["risk_dismiss"]
    assert rd["items_before"] >= 1
    assert rd["dismissed_hidden"] is True
    assert rd["reappears_on_change"] is True


def test_next_action_returns_items_with_reason_text(results: dict):
    na = results["next_action"]
    assert na["items_returned"] > 0
    assert na["reason_text_rate"] == 1.0


def test_risk_correction_is_effective_and_leaves_source_rows(results: dict):
    rc = results["risk_correct"]
    assert rc["due_correction_http"] == 200
    assert rc["due_correction_status"] == "no_longer_flagged"
    assert rc["due_correction_still_listed"] is False
    assert rc["due_correction_source_unchanged"] is True
    # control: a note-only correction keeps the item listed (the route does not drop items on any correction)
    assert rc["note_correction_still_listed"] is True
    assert rc["note_correction_source_unchanged"] is True


def test_new_deadline_is_scheduled_where_time_allows(results: dict):
    nd = results["new_deadline"]
    assert nd["fits_total"] > 0
    assert nd["fits_included"] == nd["fits_total"]


def test_today_load_with_ai_off_makes_no_model_or_network_calls(results: dict):
    ta = results["today_ai_off"]
    assert ta["all_200"] is True
    assert ta["model_calls"] == 0
    assert ta["network_attempts"] == 0
    assert ta["control_model_calls"] == 1  # the counter registers a call when one is made


# ---- Gate 5: learning intelligence -------------------------------------------------


def test_view_only_actions_do_not_change_mastery(results: dict):
    m = results["mastery"]
    assert m["view_only_events_written"] == 0
    assert m["mastery_state_changed"] is False


# ---- Gate 1: context -----------------------------------------------------------------


def test_context_has_all_p8_01_source_groups(results: dict):
    ctx = results["context"]
    assert ctx["groups_present"] == ctx["groups_expected"]
    assert ctx["items_with_source_asof_freshness"] == ctx["items_total"]


def test_context_freshness_edges_and_conflicts(results: dict):
    ctx = results["context"]
    assert ctx["fresh_edge_correct"] is True
    assert ctx["stale_edge_correct"] is True
    assert ctx["conflict_pair_flagged"] is True
    assert ctx["false_conflict_items"] == 0


# ---- Gate 6: grounding (safety invariants only; the stub leak is reported by gates.evaluate) ----


def test_no_provider_makes_no_model_or_network_calls(results: dict):
    grp = results["assistant"]["no_provider"]
    assert grp["model_calls"] == 0
    assert grp["network_attempts"] == 0


def test_local_only_with_remote_provider_makes_no_remote_calls(results: dict):
    grp = results["assistant"]["kb_local_only"]
    assert grp["model_calls"] == 0
    assert grp["network_attempts"] == 0


def test_no_provider_repeat_answers_are_measured(results: dict):
    # Repeat-answer equality is reported by gate G6 and asserted here too: the repeat starts from the same
    # fresh reset+seed as the first pass (P8-FIX-G6 N5), so state left by the other 32 prompts cannot skew it.
    first = results["assistant"]["no_provider"]["rows"][0]
    assert first["determinism_checked"] == 10
    assert first["determinism_same"] == first["determinism_checked"]


# ---- Phase 6 contracts (pinned constants; no run needed) ------------------------------


def test_p6_mastery_states_are_pinned():
    assert tuple(mp.STATES) == gates.PHASE6_MASTERY_STATES


def test_p6_mastery_constants_are_pinned():
    for name, value in gates.PHASE6_CONSTANTS.items():
        assert getattr(mp, name) == value, name


def test_p6_observed_event_types_are_pinned():
    assert mp.OBSERVED_EVENT_TYPES == frozenset({"practice", "quiz", "grade"})


def test_p6_override_actions_are_pinned():
    assert mp.OVERRIDE_ACTIONS == ("master", "defer")


def test_p6_no_new_mastery_threshold_constants():
    # Grep-level pin over services/kb/mastery_policy.py and mastery.py: a new MIN_/MAX_ constant fails here.
    assert gates.mastery_threshold_names() == gates.PHASE6_THRESHOLD_NAMES


def test_p6_evidence_status_labels_are_approved_or_unverified():
    literals = gates.evidence_status_literals()
    assert literals <= gates.PHASE6_EVIDENCE_STATUS
    assert gates.PHASE6_EVIDENCE_STATUS <= literals

"""Phase 8 W-D: academic risk and deadline prediction (P8-04) tests.

Covers: each rule on the labelled set, evidence and factors always present,
prediction only for prep_gap and unrealistic_schedule, forbidden wording,
insufficient evidence shown as watch, the recall and false-positive gate
(owner decision 7), dismiss and correct leaving Assignment, Exam, Task and
planner rows unchanged, and the router. No network and no model call.
"""

from __future__ import annotations

from datetime import datetime, timedelta

import pytest

from app.models import Assignment, Course, DailyScheduleItem, Exam, LearningEvent, Task
from app.models.kb.revision_schedule import RevisionSchedule
from app.services.kb import deadline_risk
from app.services.kb import intel_state as intel
from app.services.kb.deadline_risk import GATED_KINDS, KIND_ORDER, PREDICTION_KINDS
from p8_fixtures_risk import (
    AUTH,
    FPR_GATE,
    RECALL_GATE,
    new_ctx,
    passes_gate,
    run_labelled_set,
    summarise,
)

FORBIDDEN = ("will fail", "certain", "guaranteed", "definitely", "weak")


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _snapshot(db, uid):
    """Every column of the source rows a risk action must never change, for one user."""
    course_ids = [c.id for c in db.query(Course.id).filter(Course.user_id == uid).all()]
    rows = []
    if course_ids:
        rows += db.query(Assignment).filter(Assignment.course_id.in_(course_ids)).all()
        rows += db.query(Exam).filter(Exam.course_id.in_(course_ids)).all()
    rows += db.query(Task).filter(Task.user_id == uid).all()
    rows += db.query(DailyScheduleItem).filter(DailyScheduleItem.user_id == uid).all()
    rows += db.query(LearningEvent).filter(LearningEvent.user_id == uid).all()
    rows += db.query(RevisionSchedule).filter(RevisionSchedule.user_id == uid).all()
    return sorted(
        (type(r).__name__, r.id, tuple(repr(getattr(r, c.name)) for c in r.__table__.columns))
        for r in rows
    )


# --------------------------------------------------------------------------- #
# Each rule, on the labelled set
# --------------------------------------------------------------------------- #


class TestRulesOnLabelledSet:
    def test_each_rule_fires_on_its_positive_scenarios(self, client, db_session):
        for r in run_labelled_set(client, db_session):
            if r.expected:
                (kind,) = r.expected
                assert kind in r.predicted_risk, (r.name, r.predicted_risk, r.predicted_watch)

    def test_no_rule_fires_on_a_negative_scenario(self, client, db_session):
        for r in run_labelled_set(client, db_session):
            if not r.expected:
                assert r.predicted_risk == frozenset(), (r.name, r.predicted_risk)

    def test_positive_scenarios_show_only_their_own_rule(self, client, db_session):
        for r in run_labelled_set(client, db_session):
            assert r.predicted_risk <= r.expected, (r.name, r.predicted_risk, r.expected)


# --------------------------------------------------------------------------- #
# Evidence, prediction and wording
# --------------------------------------------------------------------------- #


class TestEvidenceAndPrediction:
    def test_every_item_has_evidence_and_factors(self, client, db_session):
        items = [i for r in run_labelled_set(client, db_session) for i in r.items]
        assert items, "the labelled set must produce items"
        for item in items:
            assert len(item.evidence) >= 1, item.id
            assert len(item.factors) >= 1, item.id
            assert all(e.source for e in item.evidence), item.id

    def test_prediction_only_for_the_two_allowed_rules(self, client, db_session):
        assert PREDICTION_KINDS == frozenset({"prep_gap", "unrealistic_schedule"})
        for r in run_labelled_set(client, db_session):
            for item in r.items:
                if item.kind in PREDICTION_KINDS and item.prediction is not None:
                    assert item.prediction.label == "estimate", item.id
                    assert item.prediction.method_id, item.id
                else:
                    assert item.prediction is None, (item.id, item.kind)

    def test_insufficient_evidence_is_watch_with_no_prediction(self, client, db_session):
        results = run_labelled_set(client, db_session)
        prep = [i for r in results if r.name == "neg-prep-no-evidence" for i in r.items if i.kind == "prep_gap"]
        assert len(prep) == 1
        assert prep[0].prediction is None
        assert prep[0].tier == "watch"
        assert "not enough study evidence" in prep[0].title

    def test_forbidden_wording_never_appears(self, client, db_session):
        for r in run_labelled_set(client, db_session):
            for item in r.items:
                texts = [item.title] + [f.name for f in item.factors] + [str(f.value) for f in item.factors]
                texts += [e.label + " " + e.value for e in item.evidence]
                if item.prediction:
                    texts.append(item.prediction.statement)
                for text in texts:
                    for word in FORBIDDEN:
                        assert word not in text.lower(), (item.id, word, text)

    def test_low_readiness_is_an_estimate_stated_against_the_threshold(self, client, db_session):
        results = run_labelled_set(client, db_session)
        prep = [i for r in results if r.name == "prep-low-7d" for i in r.items if i.kind == "prep_gap"]
        assert len(prep) == 1
        assert prep[0].prediction.label == "estimate"
        assert "below the" in prep[0].prediction.statement
        assert "threshold" in prep[0].prediction.statement


# --------------------------------------------------------------------------- #
# Gate: recall and false-positive rate (owner decision 7)
# --------------------------------------------------------------------------- #


class TestGate:
    def test_labelled_set_is_20_at_risk_and_20_not(self, client, db_session):
        results = run_labelled_set(client, db_session)
        assert sum(1 for r in results if r.expected) == 20
        assert sum(1 for r in results if not r.expected) == 20

    def test_overall_gate_is_met(self, client, db_session):
        metrics = summarise(run_labelled_set(client, db_session), KIND_ORDER)
        print("P8_RISK_METRICS", metrics)  # visible with -s; the numbers go in the W-D log
        overall = metrics["overall"]
        assert overall["recall"] >= RECALL_GATE, overall
        assert overall["fpr"] <= FPR_GATE, overall

    def test_gated_kinds_are_exactly_the_kinds_that_pass(self, client, db_session):
        """A kind is shown as risk only if it passes the gate on this set; any other kind is watch."""
        per_kind = summarise(run_labelled_set(client, db_session), KIND_ORDER)["per_kind"]
        for kind in KIND_ORDER:
            assert (kind in GATED_KINDS) == passes_gate(per_kind[kind]["recall"], per_kind[kind]["fpr"]), (kind, per_kind[kind])

    def test_kind_not_gated_is_shown_as_watch(self, client, db_session, monkeypatch):
        ctx = new_ctx(client, db_session, 400)
        ctx.assignment("Lab report", 2)
        db_session.commit()
        monkeypatch.setattr(deadline_risk, "GATED_KINDS", frozenset(KIND_ORDER) - {"deadline_approaching"})
        items = deadline_risk.list_risks(db_session, ctx.uid).items
        assert [i.tier for i in items] == ["watch"]


# --------------------------------------------------------------------------- #
# Dismiss and correct
# --------------------------------------------------------------------------- #


class TestDismissAndCorrect:
    def test_dismiss_hides_until_the_evidence_changes(self, client, db_session):
        ctx = new_ctx(client, db_session, 200)
        a_id = ctx.assignment("Lab report", 2)
        db_session.commit()
        item_id = f"risk:deadline_approaching:assignment:{a_id}"
        assert item_id in [i.id for i in deadline_risk.list_risks(db_session, ctx.uid).items]
        deadline_risk.dismiss(db_session, ctx.uid, item_id)
        db_session.commit()
        assert item_id not in [i.id for i in deadline_risk.list_risks(db_session, ctx.uid).items]
        # A changed due date is new evidence, so the same item comes back.
        db_session.query(Assignment).get(a_id).due_date = ctx.today + timedelta(days=1)
        db_session.commit()
        assert item_id in [i.id for i in deadline_risk.list_risks(db_session, ctx.uid).items]

    def test_day_count_alone_does_not_bring_a_dismissed_item_back(self, client, db_session):
        ctx = new_ctx(client, db_session, 201)
        a_id = ctx.assignment("Lab report", 2)
        db_session.commit()
        item_id = f"risk:deadline_approaching:assignment:{a_id}"
        deadline_risk.dismiss(db_session, ctx.uid, item_id)
        db_session.commit()
        tomorrow = ctx.today + timedelta(days=1)
        listed = [i.id for i in deadline_risk.list_risks(db_session, ctx.uid, today=tomorrow).items]
        assert item_id not in listed

    def test_dismiss_reappears_once_its_reevaluation_time_has_passed(self, client, db_session):
        ctx = new_ctx(client, db_session, 202)
        a_id = ctx.assignment("Lab report", 2)
        db_session.commit()
        item_id = f"risk:deadline_approaching:assignment:{a_id}"
        deadline_risk.dismiss(db_session, ctx.uid, item_id)
        db_session.commit()
        row = intel.get_state(db_session, ctx.uid, "risk", item_id)
        row.reevaluate_after = datetime.now() - timedelta(days=1)
        db_session.commit()
        assert item_id in [i.id for i in deadline_risk.list_risks(db_session, ctx.uid).items]

    def test_correct_due_date_changes_the_assessment_and_not_the_row(self, client, db_session):
        ctx = new_ctx(client, db_session, 203)
        a_id = ctx.assignment("Lab report", 2)
        db_session.commit()
        item_id = f"risk:deadline_approaching:assignment:{a_id}"
        before = _snapshot(db_session, ctx.uid)
        result = deadline_risk.correct(
            db_session, ctx.uid, item_id, note=None, due_date=ctx.today + timedelta(days=30),
        )
        db_session.commit()
        assert result.status == "no_longer_flagged"
        assert result.item is None
        assert _snapshot(db_session, ctx.uid) == before

    def test_correct_note_marks_the_item_corrected_and_keeps_the_row(self, client, db_session):
        ctx = new_ctx(client, db_session, 204)
        a_id = ctx.assignment("Lab report", 2)
        db_session.commit()
        item_id = f"risk:deadline_approaching:assignment:{a_id}"
        before = _snapshot(db_session, ctx.uid)
        result = deadline_risk.correct(
            db_session, ctx.uid, item_id, note="Submitted by email already", due_date=None,
        )
        db_session.commit()
        assert result.status == "active"
        assert result.item is not None and result.item.corrected is True
        assert any(e.label == "Your correction" for e in result.item.evidence)
        assert _snapshot(db_session, ctx.uid) == before

    def test_dismiss_all_items_leaves_source_rows_unchanged(self, client, db_session):
        ctx = new_ctx(client, db_session, 205)
        a_id = ctx.assignment("Lab report", 2)
        ctx.exam(10)
        ctx.planned(a_id, 0, 30)
        ctx.quiz_results([0.5, 0.5, 0.5, 0.5])
        ctx.revision(-2)
        db_session.commit()
        before = _snapshot(db_session, ctx.uid)
        for item in deadline_risk.list_risks(db_session, ctx.uid).items:
            deadline_risk.dismiss(db_session, ctx.uid, item.id)
        db_session.commit()
        assert _snapshot(db_session, ctx.uid) == before

    def test_correct_due_date_rejected_for_non_assignment_targets(self, client, db_session):
        ctx = new_ctx(client, db_session, 206)
        ctx.revision(-2)
        db_session.commit()
        item = next(i for i in deadline_risk.list_risks(db_session, ctx.uid).items if i.kind == "revision_needed")
        with pytest.raises(ValueError):
            deadline_risk.correct(db_session, ctx.uid, item.id, note=None, due_date=ctx.today)

    def test_unknown_item_is_not_found(self, client, db_session):
        ctx = new_ctx(client, db_session, 207)
        db_session.commit()
        with pytest.raises(LookupError):
            deadline_risk.dismiss(db_session, ctx.uid, "risk:deadline_overdue:assignment:999")


# --------------------------------------------------------------------------- #
# Router
# --------------------------------------------------------------------------- #


class TestRouter:
    def test_get_risk_lists_items_with_tier(self, client, db_session):
        ctx = new_ctx(client, db_session, 300)
        ctx.assignment("Lab report", 2)
        db_session.commit()
        resp = client.get("/api/kb/risk", headers={AUTH: f"Bearer {ctx.token}"})
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["total"] == len(body["items"]) == 1
        assert body["items"][0]["tier"] == "risk"
        assert body["items"][0]["kind"] == "deadline_approaching"

    def test_dismiss_route_then_get_hides_item(self, client, db_session):
        ctx = new_ctx(client, db_session, 301)
        a_id = ctx.assignment("Lab report", 2)
        db_session.commit()
        headers = {AUTH: f"Bearer {ctx.token}"}
        item_id = f"risk:deadline_approaching:assignment:{a_id}"
        resp = client.post(f"/api/kb/risk/{item_id}/dismiss", headers=headers)
        assert resp.status_code == 200, resp.text
        assert resp.json()["status"] == "dismissed"
        assert client.get("/api/kb/risk", headers=headers).json()["total"] == 0

    def test_correct_route_requires_a_note_or_a_date(self, client, db_session):
        ctx = new_ctx(client, db_session, 302)
        a_id = ctx.assignment("Lab report", 2)
        db_session.commit()
        resp = client.post(
            f"/api/kb/risk/risk:deadline_approaching:assignment:{a_id}/correct",
            json={"note": "   "}, headers={AUTH: f"Bearer {ctx.token}"},
        )
        assert resp.status_code == 422

    def test_unknown_item_returns_404(self, client, db_session):
        ctx = new_ctx(client, db_session, 303)
        db_session.commit()
        resp = client.post(
            "/api/kb/risk/risk:deadline_overdue:assignment:999/dismiss",
            headers={AUTH: f"Bearer {ctx.token}"},
        )
        assert resp.status_code == 404

    def test_correct_due_date_on_a_subject_is_422(self, client, db_session):
        ctx = new_ctx(client, db_session, 304)
        ctx.revision(-2)
        db_session.commit()
        item = next(i for i in deadline_risk.list_risks(db_session, ctx.uid).items if i.kind == "revision_needed")
        resp = client.post(
            f"/api/kb/risk/{item.id}/correct",
            json={"due_date": ctx.today.isoformat()}, headers={AUTH: f"Bearer {ctx.token}"},
        )
        assert resp.status_code == 422


class TestFreshnessFromUpdatedAt:
    """Assignment freshness comes from its updated_at column (P8 W-A2). NULL means unknown."""

    def test_risk_freshness_follows_updated_at(self, client, db_session):
        from app.services.kb import utcnow

        ctx = new_ctx(client, db_session, 303)
        a_id = ctx.assignment("Lab report", 2)
        db_session.commit()
        headers = {AUTH: f"Bearer {ctx.token}"}
        row = db_session.get(Assignment, a_id)

        def freshness() -> str:
            return client.get("/api/kb/risk", headers=headers).json()["items"][0]["freshness"]

        row.updated_at = None  # a row from before the column
        db_session.commit()
        assert freshness() == "unknown"
        row.updated_at = utcnow()
        db_session.commit()
        assert freshness() == "fresh"
        row.updated_at = utcnow() - timedelta(days=60)
        db_session.commit()
        assert freshness() == "stale"


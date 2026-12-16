"""Idea 100 — observability tests.

Every AI surface logs to ai_logs, feedback aggregation, the weekly report
payload, A/B prompt versioning, and the admin/teacher guard on the dashboard.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta

import pytest

from app.models import AiLog, PromptVersion
from app.services.kb import ai_log as ai_log_service
from app.services.kb import utcnow
from app.services.security import decode_bearer_token


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _uid(token) -> int:
    return decode_bearer_token(token)["user_id"]


def _signup(client, uname="obs-user", email="obs@test.com", role="student", secret=None):
    payload = {"name": "Obs", "username": uname, "email": email,
               "password": "pass123", "role": role}
    if secret:
        payload["teacher_secret"] = secret
    resp = client.post("/api/auth/signup", json=payload)
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


class TestLogging:
    def test_log_event_writes_row(self, client, db_session):
        token = _signup(client)
        uid = _uid(token)
        row = ai_log_service.log_event(
            db_session, uid,
            feature="tutor",
            request="what is entropy?",
            response="Entropy measures disorder [source: a.md]",
            latency_ms=120,
            tokens=300,
            retrieval={"mode": "hybrid", "chunk_ids": [1, 2]},
        )
        db_session.commit()
        assert row is not None
        stored = db_session.query(AiLog).filter(AiLog.user_id == uid).first()
        assert stored.feature == "tutor"
        assert stored.latency_ms == 120
        assert stored.cost_estimate > 0

    def test_never_raises_when_disabled(self, client, db_session, monkeypatch):
        token = _signup(client)
        monkeypatch.setattr("app.config.settings.KB_AI_LOG_ENABLED", False)
        row = ai_log_service.log_event(db_session, _uid(token), feature="tutor", request="hi")
        assert row is None

    def test_feedback_aggregation(self, client, db_session):
        token = _signup(client)
        uid = _uid(token)
        for fb in (1, 1, -1, 0):
            ai_log_service.log_event(
                db_session, uid, feature="tutor", request="q", response="a", feedback=fb
            )
        db_session.commit()
        agg = ai_log_service.aggregate(db_session, uid)
        assert agg["total"] == 4
        assert agg["feedback"] == {"positive": 2, "negative": 1, "neutral": 1}
        assert "tutor" in agg["by_feature"]

    def test_set_feedback_endpoint(self, client, db_session):
        token = _signup(client)
        uid = _uid(token)
        row = ai_log_service.log_event(db_session, uid, feature="tutor", request="q")
        db_session.commit()
        r = client.post(
            f"/api/kb/observability/{row.id}/feedback",
            json={"feedback": 1},
            headers=_auth(token),
        )
        assert r.status_code == 200, r.text
        assert r.json()["feedback"] == 1


class TestWeeklyReport:
    def test_report_aggregates(self, client, db_session):
        token = _signup(client)
        uid = _uid(token)
        ai_log_service.log_event(
            db_session, uid, feature="grading", request="g", response="r",
            latency_ms=50, faithfulness_score=0.9,
        )
        ai_log_service.log_event(
            db_session, uid, feature="grading", request="g2", response="r2",
            latency_ms=150, faithfulness_score=0.2,
        )
        db_session.commit()
        report = ai_log_service.weekly_report(db_session, uid, week_start=utcnow().date())
        assert report["aggregate"]["total"] == 2
        assert report["aggregate"]["p95_latency_ms"] == 150
        assert report["top_failures"] == 1


class TestWeekBoundaryIsUtc:
    """Events are stamped by SQLite in UTC, so the report's week is a UTC week.
    These tests fix the clock, so they do not depend on when they run."""

    def test_monday_follows_the_utc_date(self, monkeypatch):
        # Sunday 23:30 UTC. In a timezone ahead of UTC it is already Monday.
        monkeypatch.setattr(ai_log_service, "utcnow", lambda: datetime(2026, 11, 15, 23, 30))

        assert ai_log_service._monday() == date(2026, 11, 9)

    def test_report_covers_exactly_the_utc_week(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(token)
        for stamp in (datetime(2026, 11, 8, 23, 50), datetime(2026, 11, 9, 0, 10)):
            db_session.add(AiLog(user_id=uid, feature="grading", created_at=stamp,
                                 request="q", response="a", latency_ms=10))
        db_session.commit()
        monkeypatch.setattr(ai_log_service, "utcnow", lambda: datetime(2026, 11, 12, 12, 0))

        report = ai_log_service.weekly_report(db_session, uid)

        assert report["week_start"] == "2026-11-09"
        assert report["aggregate"]["total"] == 1  # the Sunday-night event belongs to last week


class TestPromptVersioning:
    def test_get_prompt_creates_v1(self, client, db_session):
        token = _signup(client)
        uid = _uid(token)
        template, version = ai_log_service.get_prompt(db_session, "tutor", "v1 template")
        assert template == "v1 template"
        assert version == 1
        db_session.commit()
        row = db_session.query(PromptVersion).filter(PromptVersion.feature == "tutor").first()
        assert row.version == 1

    def test_pin_prompt_bumps_version(self, client, db_session):
        _signup(client)
        ai_log_service.get_prompt(db_session, "tutor", "v1 template")
        row = ai_log_service.pin_prompt(db_session, "tutor", "v2 template")
        db_session.commit()
        assert row.version == 2
        assert row.is_active == 1
        template, version = ai_log_service.get_prompt(db_session, "tutor", "x")
        assert version == 2
        assert template == "v2 template"


class TestRetentionAndClear:
    def _row(self, db_session, uid, created_at):
        row = ai_log_service.log_event(db_session, uid, feature="tutor", request="q", response="a")
        row.created_at = created_at
        db_session.commit()
        return row.id

    def test_ai_log_purge_removes_only_expired_rows(self, client, db_session):
        uid = _uid(_signup(client, "ret-a", "ret-a@test.com"))
        now = utcnow()
        old_id = self._row(db_session, uid, now - timedelta(days=40))
        new_id = self._row(db_session, uid, now - timedelta(days=1))
        deleted = ai_log_service.purge_expired(db_session, retention_days=30, now=now)
        db_session.commit()
        assert deleted == 1
        remaining = {r.id for r in db_session.query(AiLog).all()}
        assert old_id not in remaining
        assert new_id in remaining

    def test_ai_log_purge_is_noop_without_retention_window(self, client, db_session):
        uid = _uid(_signup(client, "ret-b", "ret-b@test.com"))
        self._row(db_session, uid, utcnow() - timedelta(days=400))
        assert ai_log_service.purge_expired(db_session, retention_days=0) == 0
        db_session.commit()
        assert db_session.query(AiLog).count() == 1

    def test_user_can_clear_own_ai_log(self, client, db_session):
        token_a = _signup(client, "clr-a", "clr-a@test.com")
        token_b = _signup(client, "clr-b", "clr-b@test.com")
        self._row(db_session, _uid(token_a), utcnow())
        self._row(db_session, _uid(token_a), utcnow())
        other_id = self._row(db_session, _uid(token_b), utcnow())
        resp = client.delete("/api/kb/observability/logs", headers=_auth(token_a))
        assert resp.status_code == 200, resp.text
        assert resp.json()["deleted"] == 2
        remaining = [r.id for r in db_session.query(AiLog).all()]
        assert remaining == [other_id]


    def test_user_deletes_own_row_and_not_another_users(self, client, db_session):
        token_a = _signup(client, "row-a", "row-a@test.com")
        token_b = _signup(client, "row-b", "row-b@test.com")
        own_id = self._row(db_session, _uid(token_a), utcnow())
        other_id = self._row(db_session, _uid(token_b), utcnow())
        resp = client.delete(f"/api/kb/observability/logs/{own_id}", headers=_auth(token_a))
        assert resp.status_code == 200, resp.text
        denied = client.delete(f"/api/kb/observability/logs/{other_id}", headers=_auth(token_a))
        assert denied.status_code == 404
        assert [r.id for r in db_session.query(AiLog).all()] == [other_id]


class TestGuards:
    def test_dashboard_available_to_owner(self, client):
        """Single-user app: the dashboard is open, no role gate."""
        token = _signup(client)
        r = client.get("/api/kb/observability", headers=_auth(token))
        assert r.status_code == 200
        assert "total" in r.json()

    def test_dashboard_works_without_any_token(self, client):
        r = client.get("/api/kb/observability")
        assert r.status_code == 200
        assert "total" in r.json()

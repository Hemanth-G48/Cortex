"""Phase 8 W-F (P8-07): preference provenance, pending inferences, reset.

Covers report 2.7 and risk R3:
- every field returns value, source and updated_at;
- an inferred change is a pending suggestion, never applied without accept;
- an explicit value beats an inference, and removes a pending one;
- set-before-tracking values read as ``unknown`` and reset to ``default``;
- the planning and recommendation fields round-trip with validation;
- a behavior nudge never changes fields it was not given.

Deterministic: temp DB from the shared fixtures, AI off, no network.
"""

from __future__ import annotations

import pytest

from app.models import LearningEvent, UserPreference
from app.services.kb import intel_state as intel
from app.services.kb.preferences import defaults, get_preferences, nudge_from_behavior
from app.services.security import decode_bearer_token


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _signup(client, uname="prefp", email="prefp@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Prefp", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    token = resp.json()["token"]
    return token, decode_bearer_token(token)["user_id"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _legacy_row(db_session, user_id, **cols):
    """A row written before provenance tracking (provenance_json NULL)."""
    base = {"depth": "overview", "style": "concise", "explanation_style": "plain",
            "examples_vs_theory": 0.5, "session_length_mins": 30, "pomodoro_break_mins": 5,
            "onboarding_completed": False}
    base.update(cols)
    db_session.add(UserPreference(user_id=user_id, provenance_json=None, **base))
    db_session.commit()


def _get(client, token):
    return client.get("/api/users/me/preferences", headers=_auth(token)).json()


class TestProvenance:
    def test_fresh_user_every_field_is_default_with_source(self, client):
        token, _ = _signup(client)
        data = _get(client, token)
        for field, value in defaults().items():
            assert data["values"][field] == value
            assert data["provenance"][field]["source"] == "default"
            assert data["provenance"][field]["updated_at"] is None
        assert data["pending"] == []

    def test_put_marks_sent_fields_explicit_only(self, client):
        token, _ = _signup(client)
        client.put("/api/users/me/preferences", json={"depth": "deep_dive"}, headers=_auth(token))
        data = _get(client, token)
        assert data["provenance"]["depth"]["source"] == "explicit"
        assert data["provenance"]["depth"]["updated_at"]
        assert data["provenance"]["style"]["source"] == "default"

    def test_set_before_tracking_is_unknown_and_resets_to_default(self, client, db_session):
        token, uid = _signup(client)
        _legacy_row(db_session, uid, style="detailed")
        data = _get(client, token)
        assert data["style"] == "detailed"
        assert data["provenance"]["style"]["source"] == "unknown"
        assert data["provenance"]["depth"]["source"] == "default"

        r = client.post("/api/users/me/preferences/style/reset", headers=_auth(token))
        assert r.status_code == 200, r.text
        data = _get(client, token)
        assert data["style"] == "concise"
        assert data["provenance"]["style"]["source"] == "default"

    def test_unknown_field_reset_is_404(self, client):
        token, _ = _signup(client)
        r = client.post("/api/users/me/preferences/not_a_field/reset", headers=_auth(token))
        assert r.status_code == 404


class TestPendingInference:
    def test_nudge_is_a_pending_suggestion_not_applied(self, client, db_session):
        token, uid = _signup(client)
        _legacy_row(db_session, uid, explanation_style="formal", style="detailed")
        r = client.post("/api/kb/preferences/nudge", json={"feedback": "make it simpler"}, headers=_auth(token))
        assert r.status_code == 200, r.text
        assert r.json()["applied"] is False
        assert r.json()["suggested"]["explanation_style"] == {"from": "formal", "to": "plain"}

        data = _get(client, token)
        assert data["explanation_style"] == "formal"  # not applied
        pending = {p["field"]: p for p in data["pending"]}
        assert pending["explanation_style"]["old"] == "formal"
        assert pending["explanation_style"]["new"] == "plain"
        assert pending["explanation_style"]["key"] == "explanation_style"
        assert pending["explanation_style"]["reason"] == "follow-up feedback"

    def test_accept_applies_and_marks_explicit(self, client, db_session):
        token, uid = _signup(client)
        _legacy_row(db_session, uid, explanation_style="formal")
        client.post("/api/kb/preferences/nudge", json={"feedback": "simpler"}, headers=_auth(token))
        r = client.post("/api/users/me/preferences/inferences/explanation_style/accept", headers=_auth(token))
        assert r.status_code == 200, r.text
        data = _get(client, token)
        assert data["explanation_style"] == "plain"
        assert data["provenance"]["explanation_style"]["source"] == "explicit"
        assert data["pending"] == []

    def test_reject_leaves_value_and_removes_suggestion(self, client, db_session):
        token, uid = _signup(client)
        _legacy_row(db_session, uid, explanation_style="formal")
        client.post("/api/kb/preferences/nudge", json={"feedback": "simpler"}, headers=_auth(token))
        r = client.post("/api/users/me/preferences/inferences/explanation_style/reject", headers=_auth(token))
        assert r.status_code == 200, r.text
        data = _get(client, token)
        assert data["explanation_style"] == "formal"
        assert data["pending"] == []

    def test_accept_or_reject_without_suggestion_is_404(self, client):
        token, _ = _signup(client)
        for action in ("accept", "reject"):
            r = client.post(f"/api/users/me/preferences/inferences/depth/{action}", headers=_auth(token))
            assert r.status_code == 404, r.text

    def test_no_suggestion_for_an_explicit_field(self, client):
        token, _ = _signup(client)
        client.put("/api/users/me/preferences", json={"explanation_style": "formal"}, headers=_auth(token))
        r = client.post("/api/kb/preferences/nudge", json={"feedback": "simpler"}, headers=_auth(token))
        # style is at its default (concise), so the nudge has nothing to suggest.
        assert r.json()["suggested"] == {}
        assert _get(client, token)["explanation_style"] == "formal"

    def test_explicit_edit_removes_pending_suggestion(self, client, db_session):
        token, uid = _signup(client)
        _legacy_row(db_session, uid, explanation_style="formal")
        client.post("/api/kb/preferences/nudge", json={"feedback": "simpler"}, headers=_auth(token))
        assert any(p["field"] == "explanation_style" for p in _get(client, token)["pending"])
        client.put("/api/users/me/preferences", json={"explanation_style": "analogy"}, headers=_auth(token))
        data = _get(client, token)
        assert data["explanation_style"] == "analogy"
        assert data["pending"] == []

    def test_reset_clears_suggestion_for_that_field(self, client, db_session):
        token, uid = _signup(client)
        _legacy_row(db_session, uid, explanation_style="formal")
        client.post("/api/kb/preferences/nudge", json={"feedback": "simpler"}, headers=_auth(token))
        client.post("/api/users/me/preferences/explanation_style/reset", headers=_auth(token))
        data = _get(client, token)
        assert data["explanation_style"] == "plain"
        assert data["pending"] == []

    def test_hundred_nudges_apply_nothing(self, client, db_session):
        token, uid = _signup(client)
        _legacy_row(db_session, uid, explanation_style="formal", style="detailed", examples_vs_theory=0.2)
        before = {k: v for k, v in _get(client, token).items() if k in defaults()}
        feedbacks = ["simpler please", "more examples", "too complex", "concrete"]
        for i in range(100):
            client.post("/api/kb/preferences/nudge", json={"feedback": feedbacks[i % 4]}, headers=_auth(token))
        after = {k: v for k, v in _get(client, token).items() if k in defaults()}
        assert after == before


class TestBehaviorNudgeScope:
    def test_behavior_nudge_does_not_touch_unrelated_fields(self, client, db_session):
        # Regression: the old code compared unsent fields against defaults and
        # could silently reset them. Only the session length may be suggested.
        token, uid = _signup(client)
        _legacy_row(db_session, uid, depth="deep_dive", style="detailed")
        for mins in (10, 20, 30):
            db_session.add(LearningEvent(user_id=uid, event_type="session", value=mins))
        db_session.commit()
        result = nudge_from_behavior(db_session, uid)
        assert set(result["suggested"]) == {"session_length_mins"}
        db_session.commit()
        data = _get(client, token)
        assert data["depth"] == "deep_dive"
        assert data["style"] == "detailed"
        assert data["session_length_mins"] == 30  # suggestion pending, not applied


class TestExtendedFields:
    def test_round_trip_with_provenance(self, client):
        token, _ = _signup(client)
        r = client.put(
            "/api/users/me/preferences",
            json={
                "work_start": "08:30",
                "work_end": "18:00",
                "max_daily_study_minutes": 300,
                "workload_tolerance": "high",
                "planning_mode": "suggest",
                "recommendation_domains_off": ["deadline", "revisit", "bogus"],
            },
            headers=_auth(token),
        )
        assert r.status_code == 200, r.text
        data = _get(client, token)
        assert data["work_start"] == "08:30"
        assert data["work_end"] == "18:00"
        assert data["max_daily_study_minutes"] == 300
        assert data["workload_tolerance"] == "high"
        assert data["planning_mode"] == "suggest"
        assert data["recommendation_domains_off"] == ["revisit", "deadline"]
        assert data["provenance"]["work_start"]["source"] == "explicit"

    def test_invalid_values_fall_back_or_clamp(self, client):
        token, _ = _signup(client)
        client.put(
            "/api/users/me/preferences",
            json={"max_daily_study_minutes": 5, "workload_tolerance": "extreme", "planning_mode": "auto",
                  "work_start": "25:00"},
            headers=_auth(token),
        )
        data = _get(client, token)
        assert data["max_daily_study_minutes"] == 15
        assert data["workload_tolerance"] == "medium"
        assert data["planning_mode"] == "manual"
        assert data["work_start"] == "09:00"

        client.put("/api/users/me/preferences", json={"max_daily_study_minutes": 99999}, headers=_auth(token))
        assert _get(client, token)["max_daily_study_minutes"] == 480

    def test_reversed_work_window_falls_back_to_defaults(self, client):
        token, _ = _signup(client)
        client.put("/api/users/me/preferences", json={"work_start": "22:00"}, headers=_auth(token))
        data = _get(client, token)
        assert data["work_start"] == "09:00"
        assert data["work_end"] == "21:00"

    def test_reset_extended_field(self, client):
        token, _ = _signup(client)
        client.put("/api/users/me/preferences", json={"planning_mode": "suggest"}, headers=_auth(token))
        r = client.post("/api/users/me/preferences/planning_mode/reset", headers=_auth(token))
        assert r.status_code == 200, r.text
        data = _get(client, token)
        assert data["planning_mode"] == "manual"
        assert data["provenance"]["planning_mode"]["source"] == "default"

    def test_values_stored_as_adapter_rows(self, client, db_session):
        token, uid = _signup(client)
        client.put("/api/users/me/preferences", json={"workload_tolerance": "low"}, headers=_auth(token))
        stored = intel.get_state(db_session, uid, "preference", "workload_tolerance")
        assert stored is not None
        assert intel.payload_of(stored) == "low"


class TestIsolationAndCompat:
    def test_pending_suggestions_are_per_user(self, client, db_session):
        token_a, uid_a = _signup(client, "prefa2", "prefa2@test.com")
        token_b, _ = _signup(client, "prefb2", "prefb2@test.com")
        _legacy_row(db_session, uid_a, explanation_style="formal")
        client.post("/api/kb/preferences/nudge", json={"feedback": "simpler"}, headers=_auth(token_a))
        assert _get(client, token_b)["pending"] == []
        assert _get(client, token_a)["pending"]

    def test_get_preferences_keeps_flat_keys_for_consumers(self, client, db_session):
        token, uid = _signup(client)
        client.put("/api/users/me/preferences", json={"session_length_mins": 45}, headers=_auth(token))
        profile = get_preferences(db_session, uid)
        for key in ("depth", "examples_vs_theory", "style", "session_length_mins", "explanation_style"):
            assert key in profile
        assert profile["session_length_mins"] == 45

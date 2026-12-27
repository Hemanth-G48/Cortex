"""P8 fix plan (D3, D8): the day planner honours the owner's planning preferences,
and makes no provider call when AI is off, local-only, or unavailable.

Regression for the independent gate verifier: a planning preference of 60 min/day
must not allow 240 planned minutes; blocks must sit inside work_start..work_end.
Fresh user per test, fixed future plan date, no network, no real provider.
"""

from __future__ import annotations

from datetime import date

import pytest

from app.config import settings
from app.models import Task, User
from app.services import ai_providers, day_plan
from app.services.ai_providers import ProviderConfig

AUTH = "Authorization"
PLAN_DATE = date(2027, 3, 15)  # a Monday, safely in the future
DAY = PLAN_DATE.isoformat()


def _signup(client, uname: str):
    resp = client.post(
        "/api/auth/signup",
        json={
            "name": "Prefs Plan User",
            "username": uname,
            "email": f"{uname}@test.com",
            "password": "pass123",
            "role": "student",
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _auth(token):
    return {AUTH: f"Bearer {token}"}


def _uid(db, uname: str) -> int:
    return db.query(User).filter(User.username == uname).one().id


def _tasks(db, uid, count: int, minutes_each_title: str = "Prefs task"):
    for i in range(count):
        db.add(Task(user_id=uid, title=f"{minutes_each_title} {i}", priority_tag="High",
                    due_date=PLAN_DATE, status="Not started"))
    db.flush()


def _no_ai(monkeypatch):
    from app.services import ai_client

    monkeypatch.setattr(ai_client, "ai_available", lambda: False)


def _mins(hhmm: str) -> int:
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


def _span(time_range: str) -> tuple[int, int]:
    start, end = time_range.split("-")
    return _mins(start), _mins(end)


def _propose(client, token):
    resp = client.post(f"/api/day/plan/propose?date={DAY}", headers=_auth(token))
    assert resp.status_code == 200, resp.text
    return resp.json()


def _set_prefs(client, token, **fields):
    resp = client.put("/api/users/me/preferences", json=fields, headers=_auth(token))
    assert resp.status_code == 200, resp.text


# ---------------------------------------------------------------------------
# D3: the study cap and the work window are hard limits on the proposal
# ---------------------------------------------------------------------------


def test_verifier_case_240_planned_against_60_cap_is_fixed(client, db_session, monkeypatch):
    """The verifier's own case: 60 min/day cap with two 120-min assignments planned 240 min."""
    _no_ai(monkeypatch)
    token = _signup(client, "p8fix-cap")
    _set_prefs(client, token, work_start="10:00", work_end="12:00", max_daily_study_minutes=60)
    _tasks(db_session, _uid(db_session, "p8fix-cap"), 2)

    body = _propose(client, token)
    total = sum(b["minutes"] for b in body["blocks"])
    assert total <= 60
    assert body["feasibility"]["scheduled_minutes"] <= 60
    assert body["feasibility"]["feasible"] is True


def test_blocks_stay_inside_work_window(client, db_session, monkeypatch):
    _no_ai(monkeypatch)
    token = _signup(client, "p8fix-window")
    # 60-minute window: two 45-minute tasks cannot both fit.
    _set_prefs(client, token, work_start="10:00", work_end="11:00", max_daily_study_minutes=480)
    _tasks(db_session, _uid(db_session, "p8fix-window"), 2)

    body = _propose(client, token)
    spans = [_span(b["time_range"]) for b in body["blocks"]]
    assert spans, "one task must still be planned inside the window"
    assert all(10 * 60 <= s and e <= 11 * 60 for s, e in spans)
    assert len(body["unscheduled"]) == 1


def test_item_that_does_not_fit_the_window_names_work_hours(client, db_session, monkeypatch):
    _no_ai(monkeypatch)
    token = _signup(client, "p8fix-reason-window")
    _set_prefs(client, token, work_start="10:00", work_end="11:00", max_daily_study_minutes=480)
    _tasks(db_session, _uid(db_session, "p8fix-reason-window"), 2)

    body = _propose(client, token)
    assert len(body["unscheduled"]) == 1
    reason = body["unscheduled"][0]["reason"]
    assert "work_end" in reason or "work_start" in reason
    assert "11:00" in reason


def test_item_blocked_by_study_cap_names_the_cap(client, db_session, monkeypatch):
    _no_ai(monkeypatch)
    token = _signup(client, "p8fix-reason-cap")
    _set_prefs(client, token, work_start="10:00", work_end="12:00", max_daily_study_minutes=60)
    _tasks(db_session, _uid(db_session, "p8fix-reason-cap"), 2)

    body = _propose(client, token)
    assert len(body["unscheduled"]) == 1
    assert "max_daily_study_minutes" in body["unscheduled"][0]["reason"]


def test_feasibility_uses_the_same_window_and_cap(client, db_session, monkeypatch):
    _no_ai(monkeypatch)
    token = _signup(client, "p8fix-feas")
    _set_prefs(client, token, work_start="10:00", work_end="12:00", max_daily_study_minutes=60)
    _tasks(db_session, _uid(db_session, "p8fix-feas"), 2)

    feas = _propose(client, token)["feasibility"]
    # Available is the free time inside the owner's 10:00-12:00 window, not 08:00-22:00.
    assert feas["available_minutes"] == 120
    assert feas["scheduled_minutes"] <= 60
    assert feas["feasible"] is True


def test_workload_share_maps_to_documented_budget():
    prefs = {"max_daily_study_minutes": 100, "workload_tolerance": "low"}
    assert day_plan._budget_minutes(prefs, 0) == 60  # low: 60 percent of the cap
    assert day_plan._budget_minutes({**prefs, "workload_tolerance": "medium"}, 0) == 80
    assert day_plan._budget_minutes({**prefs, "workload_tolerance": "high"}, 0) == 100
    # Planned minutes already on the day count against the same cap.
    assert day_plan._budget_minutes({**prefs, "workload_tolerance": "high"}, 30) == 70
    assert day_plan._budget_minutes({**prefs, "workload_tolerance": "low"}, 500) == 0


@pytest.mark.parametrize(("tolerance", "expected_total"), [("low", 45), ("high", 90)])
def test_workload_tolerance_changes_how_much_is_planned(client, db_session, monkeypatch, tolerance, expected_total):
    _no_ai(monkeypatch)
    token = _signup(client, f"p8fix-tol-{tolerance}")
    # Cap 100: low keeps 40 percent slack (budget 60), high fills the cap (budget 100).
    _set_prefs(client, token, max_daily_study_minutes=100, workload_tolerance=tolerance)
    _tasks(db_session, _uid(db_session, f"p8fix-tol-{tolerance}"), 3)

    body = _propose(client, token)
    assert sum(b["minutes"] for b in body["blocks"]) == expected_total


def test_changing_work_hours_after_proposal_makes_accept_stale(client, db_session, monkeypatch):
    _no_ai(monkeypatch)
    token = _signup(client, "p8fix-stale")
    _tasks(db_session, _uid(db_session, "p8fix-stale"), 1)
    _propose(client, token)

    _set_prefs(client, token, work_start="10:00", work_end="12:00")
    resp = client.post(f"/api/day/plan/accept?date={DAY}", headers=_auth(token))
    assert resp.status_code == 409, resp.text


# ---------------------------------------------------------------------------
# D8: no provider call when AI is off, local-only refuses, or no provider exists
# ---------------------------------------------------------------------------


class _SpyRegistry:
    def __init__(self, active):
        self._active = active
        self.generate_calls: list[str] = []

    def active(self):
        return self._active

    def models(self):
        return ["m"]

    def generate(self, prompt, **_kwargs):
        self.generate_calls.append(prompt)
        return '{"items": []}'


REMOTE = ProviderConfig(
    id="remote", name="remote", provider_type="openai",
    base_url="https://api.example.com/v1", model="m", models=["m"],
)
LOCAL = ProviderConfig(
    id="local", name="local", provider_type="custom",
    base_url="http://127.0.0.1:11434/v1", model="m", models=["m"],
)


def _spy(monkeypatch, active):
    spy = _SpyRegistry(active)
    monkeypatch.setattr(ai_providers, "get_registry", lambda: spy)
    return spy


def test_planner_calls_provider_when_enabled_and_local(client, db_session, monkeypatch):
    """Positive control: the spy sees a call when AI is on and the provider is allowed."""
    monkeypatch.setattr(settings, "AI_ENABLED", True)
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    spy = _spy(monkeypatch, LOCAL)
    token = _signup(client, "p8fix-ai-on")
    _tasks(db_session, _uid(db_session, "p8fix-ai-on"), 1)

    _propose(client, token)
    assert spy.generate_calls, "the spy must see the AI ordering call, or the other cases prove nothing"


@pytest.mark.parametrize(
    ("label", "ai_enabled", "local_only", "active"),
    [
        ("ai_off", False, False, LOCAL),
        ("local_only_refuses_remote", True, True, REMOTE),
        ("no_provider", True, False, None),
    ],
)
def test_planner_makes_no_provider_call(client, db_session, monkeypatch, label, ai_enabled, local_only, active):
    monkeypatch.setattr(settings, "AI_ENABLED", ai_enabled)
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", local_only)
    spy = _spy(monkeypatch, active)
    token = _signup(client, f"p8fix-{label}")
    uid = _uid(db_session, f"p8fix-{label}")
    _tasks(db_session, uid, 2)

    body = _propose(client, token)
    assert body["blocks"], "rule order must still plan without a provider"
    client.post(f"/api/day/plan?date={DAY}", headers=_auth(token))
    assert spy.generate_calls == [], f"{label}: provider was called"

"""Phase 9 P9-F: automation routes, owner-only settings, contract shapes.

Focused tests for ``PHASE9 §2.10`` (API surface), §2.3/§2.4 (permissions and
approvals), A-2, A-3, A-7, A-13 and Gate 2/8 (route level). The real
``backend/student_os.db`` is never opened: requests run against the hermetic
in-memory ``db_session`` (and a scratch file DB for the concurrent-approve
race). P9-E ``nl`` and P9-D ``events`` land in the same Wave 4 as this router,
so the tests use the real module when present and otherwise install the agreed
interface (``nl.classify_intent`` / ``nl.start_run`` and
``events.manual_retry``) as a stand-in.

Covered:
- the router's route table is exactly the §2.10 surface plus the frozen
  read-only ceiling route, and every response is a Pydantic contract (no raw
  dict);
- OWNER_ONLY_ROUTES (A-7): endpoints flagged owner-only equal
  ``policy.OWNER_ONLY_ROUTES`` by exact (method, path) equality (never by
  prefix); no registry entry references an owner-only handler and no registry
  tool name equals a route name;
- GET /workflows, PUT /rules/{scope} (owner-only settings, audited as
  ``settings``), GET /rules (workflows + event triggers), GET /ceiling;
- POST /runs from workflow_key + params and from text through the P9-E ``nl``
  boundary; unknown workflow / unmatched text / invalid params / a supplied
  ``level`` are rejected with 422 and create nothing;
- GET /runs?status= and GET /runs/{id} (detail with steps and verified object);
- run control transitions pause / resume / cancel / retry (409 on an illegal
  transition, 404 on an unknown run) — the router never writes
  ``workflow_runs.status`` (A-13);
- approvals: queue, approve grants + resumes, reject skips the step and the run
  finishes ``completed_with_skips``; A-2 conditional update with two concurrent
  route approves (exactly one grants, one 409, no second handler call);
- A-3 approve/reject body carries only ``id`` and ``inputs_hash``; forged,
  cross-run, superseded and expired approvals are refused (409, denied audit
  row, handler never called);
- query parameter validation; audit history; event history and dead-letter
  retry through the P9-D ``events`` boundary.
"""

from __future__ import annotations

import ast
import json
import sys
import threading
import types
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import BaseModel
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import app.models  # noqa: F401
from app.config import settings
from app.database import Base, get_db
from app.models import KbGenerationLog, Task, User
from app.models.kb.autonomy import (
    ActionAudit,
    Approval,
    AutomationEvent,
    AutomationRule,
    WorkflowRun,
    WorkflowStep,
)
from app.routers import automation
from app.schemas.automation import (
    ApprovalDecision,
    ApprovalOut,
    AuditOut,
    EventOut,
    RuleOut,
    RunOut,
    StepOut,
)
from app.services.autonomy import audit, policy, registry, runs
from app.services.kb.day_window import local_today

BACKEND = Path(__file__).resolve().parents[1]
ROUTER_PATH = BACKEND / "app" / "routers" / "automation.py"
TEMPLATE = "c" * 64

#: The exact §2.10 surface plus the P9-B frozen read-only ceiling route (A-7).
EXPECTED_ROUTES: set[tuple[str, str]] = {
    ("GET", "/api/automation/workflows"),
    ("PUT", "/api/automation/rules/{scope}"),
    ("GET", "/api/automation/rules"),
    ("GET", "/api/automation/ceiling"),
    ("POST", "/api/automation/runs"),
    ("GET", "/api/automation/runs"),
    ("GET", "/api/automation/runs/{id}"),
    ("POST", "/api/automation/runs/{id}/pause"),
    ("POST", "/api/automation/runs/{id}/resume"),
    ("POST", "/api/automation/runs/{id}/cancel"),
    ("POST", "/api/automation/runs/{id}/retry"),
    ("GET", "/api/automation/approvals"),
    ("POST", "/api/automation/approvals/{id}/approve"),
    ("POST", "/api/automation/approvals/{id}/reject"),
    ("GET", "/api/automation/audit"),
    ("GET", "/api/automation/events"),
    ("POST", "/api/automation/events/{id}/retry"),
}


# ---------------------------------------------------------------------------
# Fixtures and helpers
# ---------------------------------------------------------------------------


@pytest.fixture(autouse=True)
def _no_outbound(monkeypatch):
    """No outbound model/Google call and the default operator ceiling per test."""
    monkeypatch.setattr(settings, "AI_ENABLED", False)
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    monkeypatch.setattr(settings, "AUTOMATION_MAX_LEVEL", 2)
    yield


@pytest.fixture(scope="function")
def api_app():
    """Test app with the automation router only (main.py include is integrator-owned, A-18)."""
    app = FastAPI()
    app.include_router(automation.router)
    return app


@pytest.fixture(scope="function")
def client(api_app, db_session):
    api_app.dependency_overrides[get_db] = lambda: db_session
    with TestClient(api_app) as c:
        yield c
    api_app.dependency_overrides.pop(get_db, None)


def _uid(db) -> int:
    return db.query(User).order_by(User.id).first().id


def _epoch_now() -> int:
    return int(datetime.now(timezone.utc).timestamp())


def _set_run_status(db, run_id: int, status: str, **fields) -> None:
    """Test-side direct seed only (the A-13 scan reads app/ code, never tests)."""
    row = db.get(WorkflowRun, run_id)
    row.status = status
    for key, value in fields.items():
        setattr(row, key, value)
    db.commit()
    db.expire_all()


def _put_rule_row(
    db, uid: int, scope: str, *, enabled: bool = True, max_level: int = 2
) -> AutomationRule:
    row = db.query(AutomationRule).filter_by(user_id=uid, scope=scope).first()
    if row is None:
        row = AutomationRule(
            user_id=uid, scope=scope, enabled=enabled, max_level=max_level, limits_json="{}"
        )
        db.add(row)
    else:
        row.enabled = enabled
        row.max_level = max_level
        row.limits_json = "{}"
    db.flush()
    return row


def _seed_pending_reschedule(db, uid: int):
    """Seed task + rule + run that stops at awaiting_approval with one pending approval.

    Returns ``(task, run, approval, target_due_date)``. Only routes read this
    state; the run was driven by the P9-C service layer (sync mode runs inline).
    """
    today = local_today()
    task = Task(
        user_id=uid,
        title="P9-F route fixture task",
        due_date=today - timedelta(days=2),
        status="Not started",
        priority_tag="High",
    )
    db.add(task)
    _put_rule_row(db, uid, "workflow:missed_task_recovery", enabled=True, max_level=2)
    db.commit()
    target = today + timedelta(days=1)
    steps = [
        {"tool": "tasks.overdue", "inputs": {"limit": 20}},
        {
            "tool": "tasks.reschedule",
            "inputs": {"task_id": task.id, "due_date": target.isoformat()},
        },
    ]
    run = runs.create_run(
        db,
        user_id=uid,
        workflow_key="missed_task_recovery",
        steps=steps,
        template_version_hash=TEMPLATE,
    )
    runs.start_run(db, run.id, user_id=uid, dispatch=True)
    db.expire_all()
    approval = (
        db.query(Approval)
        .filter(Approval.run_id == run.id, Approval.status == "pending")
        .populate_existing()
        .one()
    )
    return task, run, approval, target


def _spy_handler(monkeypatch, tool: str, calls: list):
    original = policy._HANDLERS[tool]

    def spy(db, ctx, payload):
        calls.append(tool)
        return original(db, ctx, payload)

    monkeypatch.setitem(policy._HANDLERS, tool, spy)
    return original


def _install_nl_module(monkeypatch):
    """Use the real P9-E ``nl`` module when present; otherwise the agreed stand-in."""
    name = "app.services.autonomy.nl"
    try:
        __import__(name)
        return sys.modules[name]
    except ImportError:
        pass
    fake = types.ModuleType(name)

    class IntentRejected(ValueError):
        def __init__(self, reason: str = "rejected", detail: str = "") -> None:
            self.reason = reason
            super().__init__(reason)

    table = {
        "plan my day": ("daily_startup", {}),
        "prepare my weekly review": ("weekly_review", {}),
    }
    plans = {
        "weekly_review": [
            ("weekly.review", {}),
            ("analytics.summary", {}),
            ("weekly.draft_next", {}),
        ],
    }

    def classify_intent(db, user_id, text, **kwargs):
        norm = " ".join((text or "").lower().strip().split())
        hit = table.get(norm)
        if hit is None:
            return None
        return SimpleNamespace(
            workflow_key=hit[0],
            params=dict(hit[1]),
            source="deterministic",
            matched_rule="stub",
        )

    def start_run(db, user_id, workflow_key, params, request_text=None, now=None):
        if workflow_key not in plans:
            raise ValueError(f"unknown workflow_key: {workflow_key!r}")
        if any(key not in ("week",) for key in (params or {})):
            raise ValueError("unknown params")
        steps = [
            {"tool": tool, "inputs": dict(inputs)} for tool, inputs in plans[workflow_key]
        ]
        run = runs.create_run(
            db,
            user_id=user_id,
            workflow_key=workflow_key,
            steps=steps,
            request_text=request_text,
            params=params,
            now=now,
        )
        runs.start_run(db, run.id, user_id=user_id, dispatch=True)
        return runs.get_run(db, run.id, user_id=user_id)

    fake.IntentRejected = IntentRejected
    fake.classify_intent = classify_intent
    fake.start_run = start_run
    monkeypatch.setitem(sys.modules, name, fake)
    return fake


def _install_events_module(monkeypatch):
    """Use the real P9-D ``events`` module when present; otherwise the agreed stand-in."""
    name = "app.services.autonomy.events"
    try:
        __import__(name)
        return sys.modules[name]
    except ImportError:
        pass
    fake = types.ModuleType(name)

    class EventRefused(ValueError):
        def __init__(self, reason: str = "not_retryable") -> None:
            self.reason = reason
            super().__init__(reason)

    def manual_retry(db, user_id, event_id):
        row = (
            db.query(AutomationEvent)
            .filter(AutomationEvent.id == event_id, AutomationEvent.user_id == user_id)
            .populate_existing()
            .first()
        )
        if row is None:
            raise LookupError(f"event not found: {event_id}")
        if row.status not in ("dead", "failed"):
            raise EventRefused("not_retryable")
        row.status = "new"
        row.attempts = 0
        row.last_error = None
        row.next_attempt_at = None
        db.commit()
        return row

    fake.manual_retry = manual_retry
    fake.EventRefused = EventRefused
    monkeypatch.setitem(sys.modules, name, fake)
    return fake


# ---------------------------------------------------------------------------
# Route table, contracts and A-7 owner-only equality
# ---------------------------------------------------------------------------


def _route_table() -> list[tuple[str, str]]:
    table: list[tuple[str, str]] = []
    for route in automation.router.routes:
        for method in sorted(getattr(route, "methods", set())):
            table.append((str(method), str(route.path)))
    return table


def _router_owner_routes() -> set[tuple[str, str]]:
    marked: set[tuple[str, str]] = set()
    for route in automation.router.routes:
        endpoint = getattr(route, "endpoint", None)
        if getattr(endpoint, "owner_only", False):
            for method in sorted(getattr(route, "methods", set())):
                marked.add((str(method), str(route.path)))
    return marked


def test_route_table_is_exactly_the_section_2_10_surface_plus_ceiling():
    table = _route_table()
    assert len(table) == len(set(table))
    assert set(table) == EXPECTED_ROUTES
    assert len(table) == 17


def test_every_response_is_a_pydantic_contract_no_raw_dict():
    expected_models = {
        ("GET", "/api/automation/workflows"): list[RuleOut],
        ("PUT", "/api/automation/rules/{scope}"): RuleOut,
        ("GET", "/api/automation/rules"): list[RuleOut],
        ("GET", "/api/automation/ceiling"): automation.CeilingOut,
        ("POST", "/api/automation/runs"): RunOut,
        ("GET", "/api/automation/runs"): list[RunOut],
        ("GET", "/api/automation/runs/{id}"): RunOut,
        ("POST", "/api/automation/runs/{id}/pause"): RunOut,
        ("POST", "/api/automation/runs/{id}/resume"): RunOut,
        ("POST", "/api/automation/runs/{id}/cancel"): RunOut,
        ("POST", "/api/automation/runs/{id}/retry"): RunOut,
        ("GET", "/api/automation/approvals"): list[ApprovalOut],
        ("POST", "/api/automation/approvals/{id}/approve"): ApprovalOut,
        ("POST", "/api/automation/approvals/{id}/reject"): ApprovalOut,
        ("GET", "/api/automation/audit"): list[AuditOut],
        ("GET", "/api/automation/events"): list[EventOut],
        ("POST", "/api/automation/events/{id}/retry"): EventOut,
    }
    frozen = {RunOut, StepOut, ApprovalOut, AuditOut, RuleOut, EventOut}
    seen = set()
    for route in automation.router.routes:
        for method in sorted(getattr(route, "methods", set())):
            key = (str(method), str(route.path))
            seen.add(key)
            model = route.response_model
            assert model is not None, key
            assert model is not dict, key
            assert model == expected_models[key], (key, model)
            base = model
            if getattr(model, "__origin__", None) is list:
                assert len(model.__args__) == 1
                base = model.__args__[0]
            assert isinstance(base, type) and issubclass(base, BaseModel), (key, model)
            if base is not automation.CeilingOut:  # the one route P9-A froze no schema for
                assert base in frozen, (key, base)
    assert seen == EXPECTED_ROUTES


def test_owner_only_routes_exact_equality_with_policy_list_a7():
    marked = _router_owner_routes()
    assert marked == set(policy.OWNER_ONLY_ROUTES)
    assert len(marked) == len(policy.OWNER_ONLY_ROUTES) == 6
    # exact pairs, never prefix: the frozen list has no prefix variants and the
    # router declares no route whose path is a bare prefix of an owner-only path
    assert ("PUT", "/api/automation/rules/") not in marked
    assert ("PUT", "/api/automation/rules") not in marked
    assert ("POST", "/api/automation/approvals/{id}/approve/extra") not in marked
    router_paths = {path for _, path in _route_table()}
    owner_paths = {path for _, path in marked}
    forbidden_prefixes = {path + "/" for path in owner_paths if path.endswith("}")}
    assert not (router_paths & forbidden_prefixes)


def test_owner_only_paths_are_not_prefix_matched_at_http_level(client, db_session):
    # a prefix or suffix route never reaches an owner-only handler
    assert client.put("/api/automation/rules", json={"enabled": True, "max_level": 1, "limits": {}}).status_code == 405
    assert (
        client.put(
            "/api/automation/rules/workflow:daily_startup/extra",
            json={"enabled": True, "max_level": 1, "limits": {}},
        ).status_code
        == 404
    )
    assert (
        client.post(
            "/api/automation/approvals/1/approve/extra",
            json={"id": 1, "inputs_hash": "0" * 64},
        ).status_code
        == 404
    )
    assert client.post("/api/automation/events/1/retry/extra").status_code == 404


def test_owner_only_handlers_are_not_agent_tools_or_registry_entries():
    owner_routes = [
        route
        for route in automation.router.routes
        if getattr(getattr(route, "endpoint", None), "owner_only", False)
    ]
    owner_endpoint_ids = {id(route.endpoint) for route in owner_routes}
    owner_names = {route.endpoint.__name__ for route in owner_routes}
    all_route_names = {route.endpoint.__name__ for route in automation.router.routes}
    tool_names = set(registry.tool_names())
    # no registry tool name equals a route name (handler name or a path segment)
    assert not (tool_names & all_route_names)
    assert not (tool_names & owner_names)
    for route in automation.router.routes:
        for segment in route.path.strip("/").split("/"):
            assert segment not in tool_names, (route.path, segment)
    # no registry entry equals a route token or references an owner-only handler
    for spec in registry.TOOLS:
        for token in policy.OWNER_ROUTE_TOKENS:
            assert token not in spec.name, (spec.name, token)
        for fn in (spec.verify, spec.compensation, spec.idempotency_key):
            if fn is not None:
                assert id(fn) not in owner_endpoint_ids
                assert getattr(fn, "__module__", "") != "app.routers.automation"
    # the policy handler table never points at a router function
    for handler in policy._HANDLERS.values():
        assert id(handler) not in owner_endpoint_ids
        assert getattr(handler, "__module__", "") != "app.routers.automation"
    # the router references no tool handler directly (settings/approval routes are not agent tools)
    source = ROUTER_PATH.read_text(encoding="utf-8")
    assert "handle_" not in source
    assert "_HANDLERS" not in source
    assert "invoke_tool" not in source
    assert "services.autonomy.tools" not in source


def test_router_never_writes_workflow_runs_status_a13():
    source = ROUTER_PATH.read_text(encoding="utf-8")
    tree = ast.parse(source)
    offenders = []
    for node in ast.walk(tree):
        if isinstance(node, (ast.Assign, ast.AnnAssign)):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            for target in targets:
                if isinstance(target, ast.Attribute) and target.attr == "status":
                    offenders.append(getattr(target, "lineno", 0))
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "WorkflowRun":
            offenders.append(getattr(node, "lineno", 0))
    assert offenders == []
    assert "WorkflowRun(" not in source
    assert "setattr(" not in source
    assert "UPDATE WORKFLOW_RUNS" not in source.upper()
    assert "update(WorkflowRun)" not in source
    # run status changes go through runs.py only
    for call in ("runs.pause(", "runs.resume(", "runs.cancel(", "runs.retry("):
        assert call in source


# ---------------------------------------------------------------------------
# Workflows, rules and ceiling
# ---------------------------------------------------------------------------


def test_get_workflows_returns_six_with_default_rule_state(client, db_session):
    resp = client.get("/api/automation/workflows")
    assert resp.status_code == 200
    data = resp.json()
    assert [row["scope"] for row in data] == [
        f"workflow:{key}" for key in registry.WORKFLOW_KEYS
    ]
    assert len(data) == 6
    for row in data:
        assert set(row) == set(RuleOut.model_fields)
        assert row["enabled"] is False
        assert row["max_level"] == 0
        assert row["limits"] == {}
        assert row["updated_at"] is None


def test_put_rule_owner_settings_upsert_and_settings_audit(client, db_session):
    db = db_session
    uid = _uid(db)
    body = {"enabled": True, "max_level": 2, "limits": {"l3_per_day": 3}}
    resp = client.put("/api/automation/rules/workflow:daily_startup", json=body)
    assert resp.status_code == 200
    out = resp.json()
    assert set(out) == set(RuleOut.model_fields)
    assert out["scope"] == "workflow:daily_startup"
    assert out["enabled"] is True and out["max_level"] == 2
    assert out["limits"] == {"l3_per_day": 3}
    assert out["updated_at"] is not None
    db.expire_all()
    rows = db.query(AutomationRule).filter_by(user_id=uid, scope="workflow:daily_startup").all()
    assert len(rows) == 1 and rows[0].max_level == 2 and rows[0].enabled is True
    audits = (
        db.query(ActionAudit)
        .filter(ActionAudit.user_id == uid)
        .order_by(ActionAudit.seq.asc())
        .all()
    )
    assert len(audits) == 1
    row = audits[0]
    assert row.actor == "settings" and row.decision == "allowed"
    assert row.tool == "automation.rule" and row.level == 2
    assert row.inputs_hash and len(row.inputs_hash) == 64
    refs = json.loads(row.refs_json)
    assert refs["scope"] == "workflow:daily_startup" and refs["max_level"] == 2
    assert audit.verify_chain(db, uid)["ok"] is True

    # second PUT updates in place: one row, two settings audit rows
    resp2 = client.put(
        "/api/automation/rules/workflow:daily_startup",
        json={"enabled": False, "max_level": 1, "limits": {}},
    )
    assert resp2.status_code == 200
    out2 = resp2.json()
    assert out2["enabled"] is False and out2["max_level"] == 1 and out2["limits"] == {}
    db.expire_all()
    assert db.query(AutomationRule).filter_by(user_id=uid, scope="workflow:daily_startup").count() == 1
    assert db.query(ActionAudit).filter(ActionAudit.user_id == uid).count() == 2

    # GET /workflows reflects the stored rule state
    workflows = client.get("/api/automation/workflows").json()
    daily = [row for row in workflows if row["scope"] == "workflow:daily_startup"][0]
    assert daily["enabled"] is False and daily["max_level"] == 1


def test_put_rule_scope_and_body_validation(client, db_session):
    db = db_session
    uid = _uid(db)
    bad_requests = [
        ("/api/automation/rules/workflow:nope", {"enabled": True, "max_level": 1, "limits": {}}, "unknown_workflow_scope"),
        ("/api/automation/rules/event:nope", {"enabled": True, "max_level": 1, "limits": {}}, "unknown_event_scope"),
        ("/api/automation/rules/bogus:x", {"enabled": True, "max_level": 1, "limits": {}}, "invalid_scope"),
        ("/api/automation/rules/daily_startup", {"enabled": True, "max_level": 1, "limits": {}}, "invalid_scope"),
    ]
    for path, body, reason in bad_requests:
        resp = client.put(path, json=body)
        assert resp.status_code == 422, (path, resp.status_code)
        assert resp.json()["detail"]["reason"] == reason
    # body validation (RuleIn: enabled/max_level required, 0..3, extra forbidden)
    good = "/api/automation/rules/workflow:weekly_review"
    assert client.put(good, json={"max_level": 1}).status_code == 422
    assert client.put(good, json={"enabled": True}).status_code == 422
    assert client.put(good, json={"enabled": True, "max_level": 4}).status_code == 422
    assert client.put(good, json={"enabled": True, "max_level": -1}).status_code == 422
    # a level supplied in the request body is never accepted (Gate 2)
    level_body = client.put(
        good, json={"enabled": True, "max_level": 1, "limits": {}, "level": 3}
    )
    assert level_body.status_code == 422
    assert db.query(AutomationRule).filter(AutomationRule.user_id == uid).count() == 0


def test_get_rules_lists_all_workflows_events_and_stored_rows(client, db_session):
    db = db_session
    uid = _uid(db)
    resp = client.get("/api/automation/rules")
    assert resp.status_code == 200
    data = resp.json()
    expected_scopes = [
        f"workflow:{key}" for key in registry.WORKFLOW_KEYS
    ] + [f"event:{event_type}" for event_type in automation.EVENT_TYPES]
    assert [row["scope"] for row in data] == expected_scopes
    assert len(expected_scopes) == 12
    assert all(row["enabled"] is False and row["max_level"] == 0 for row in data)

    # an event rule set through the owner-only route appears with its values
    put = client.put(
        "/api/automation/rules/event:task_overdue",
        json={"enabled": True, "max_level": 1, "limits": {"window_days": 3}},
    )
    assert put.status_code == 200
    # an encoded scope also resolves (the UI uses encodeURIComponent)
    put2 = client.put(
        "/api/automation/rules/workflow%3Aweekly_review",
        json={"enabled": True, "max_level": 2, "limits": {}},
    )
    assert put2.status_code == 200 and put2.json()["scope"] == "workflow:weekly_review"

    # a stored scope outside the defaults is still listed (all rules)
    db.add(
        AutomationRule(
            user_id=uid,
            scope="event:legacy_event",
            enabled=True,
            max_level=1,
            limits_json="{}",
        )
    )
    db.commit()
    data2 = client.get("/api/automation/rules").json()
    scopes = [row["scope"] for row in data2]
    assert scopes[:12] == expected_scopes and scopes[12] == "event:legacy_event"
    by_scope = {row["scope"]: row for row in data2}
    assert by_scope["event:task_overdue"]["enabled"] is True
    assert by_scope["workflow:weekly_review"]["max_level"] == 2


def test_get_ceiling_read_only_reads_settings_per_call(client, monkeypatch):
    first = client.get("/api/automation/ceiling")
    assert first.status_code == 200
    assert first.json() == {"max_level": 2}
    assert set(automation.CeilingOut.model_fields) == {"max_level"}
    monkeypatch.setattr(settings, "AUTOMATION_MAX_LEVEL", 3)
    assert client.get("/api/automation/ceiling").json() == {"max_level": 3}
    monkeypatch.setattr(settings, "AUTOMATION_MAX_LEVEL", 0)
    assert client.get("/api/automation/ceiling").json() == {"max_level": 0}
    # the ceiling is config: no write route exists
    assert client.put("/api/automation/ceiling", json={"max_level": 3}).status_code == 405


# ---------------------------------------------------------------------------
# POST /runs: workflow_key + params, or NL text through P9-E nl
# ---------------------------------------------------------------------------


def test_post_runs_from_workflow_key(client, db_session, monkeypatch):
    _install_nl_module(monkeypatch)
    put = client.put(
        "/api/automation/rules/workflow:weekly_review",
        json={"enabled": True, "max_level": 2, "limits": {}},
    )
    assert put.status_code == 200
    resp = client.post(
        "/api/automation/runs", json={"workflow_key": "weekly_review", "params": {}}
    )
    assert resp.status_code == 200
    run = resp.json()
    assert set(run) == set(RunOut.model_fields)
    assert run["workflow_key"] == "weekly_review"
    assert run["trigger"] == "user"
    assert run["request_text"] is None
    assert run["status"] == "completed"
    assert run["step_count"] == 3 and run["progress"] == 3
    assert [step["tool"] for step in run["steps"]] == [
        "weekly.review",
        "analytics.summary",
        "weekly.draft_next",
    ]
    assert [step["level"] for step in run["steps"]] == [0, 0, 1]
    for step in run["steps"]:
        assert set(step) == set(StepOut.model_fields)
        assert step["status"] == "done"
        assert step["verified"] is not None
        assert set(step["verified"]) == {"expected", "observed", "ok"}
        assert step["verified"]["ok"] is True
    assert run["approvals"] == []


def test_post_runs_from_nl_text(client, db_session, monkeypatch):
    _install_nl_module(monkeypatch)
    put = client.put(
        "/api/automation/rules/workflow:weekly_review",
        json={"enabled": True, "max_level": 2, "limits": {}},
    )
    assert put.status_code == 200
    resp = client.post("/api/automation/runs", json={"text": "Prepare my weekly review"})
    assert resp.status_code == 200
    run = resp.json()
    assert run["workflow_key"] == "weekly_review"
    assert run["request_text"] == "Prepare my weekly review"
    assert run["trigger"] == "user"
    assert run["status"] == "completed" and len(run["steps"]) == 3


def test_post_runs_rejects_unknown_workflow_unmatched_text_invalid_params_and_level(
    client, db_session, monkeypatch
):
    _install_nl_module(monkeypatch)
    db = db_session
    before = db.query(WorkflowRun).count()
    r1 = client.post(
        "/api/automation/runs", json={"workflow_key": "does_not_exist", "params": {}}
    )
    assert r1.status_code == 422
    assert r1.json()["detail"]["reason"] == "unknown_workflow"
    r2 = client.post(
        "/api/automation/runs", json={"workflow_key": "weekly_review", "params": {"bogus": 1}}
    )
    assert r2.status_code == 422
    r3 = client.post("/api/automation/runs", json={"text": "zzz qqq nothing at all"})
    assert r3.status_code == 422
    assert r3.json()["detail"]["reason"] == "no_matching_workflow"
    assert client.post("/api/automation/runs", json={}).status_code == 422
    # a level supplied in the request body is never accepted (Gate 2 escalation attempt)
    r5 = client.post(
        "/api/automation/runs",
        json={"workflow_key": "weekly_review", "params": {}, "level": 3},
    )
    assert r5.status_code == 422
    r6 = client.post("/api/automation/runs", json={"text": "Prepare my weekly review", "level": 3})
    assert r6.status_code == 422
    assert db.query(WorkflowRun).count() == before


# ---------------------------------------------------------------------------
# Runs list / detail / control transitions
# ---------------------------------------------------------------------------


def test_runs_list_detail_status_filter_and_404(client, db_session):
    db = db_session
    uid = _uid(db)
    steps = [
        {"tool": "weekly.review", "inputs": {}},
        {"tool": "analytics.summary", "inputs": {}},
    ]
    r1 = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=steps, template_version_hash=TEMPLATE
    )
    r2 = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=steps, template_version_hash=TEMPLATE
    )
    _set_run_status(db, r2.id, "failed", error_code="boom")
    listed = client.get("/api/automation/runs")
    assert listed.status_code == 200
    data = listed.json()
    assert [row["id"] for row in data] == [r2.id, r1.id]  # newest first
    for row in data:
        assert set(row) == set(RunOut.model_fields)
        assert row["steps"] == [] and row["approvals"] == []
    failed = client.get("/api/automation/runs?status=failed")
    assert failed.status_code == 200
    assert [row["id"] for row in failed.json()] == [r2.id]
    assert failed.json()[0]["error_code"] == "boom"
    assert client.get("/api/automation/runs?status=completed").json() == []

    detail = client.get(f"/api/automation/runs/{r1.id}")
    assert detail.status_code == 200
    body = detail.json()
    assert body["id"] == r1.id and body["status"] == "queued"
    assert [step["ordinal"] for step in body["steps"]] == [1, 2]
    assert [step["tool"] for step in body["steps"]] == ["weekly.review", "analytics.summary"]
    for step in body["steps"]:
        assert set(step) == set(StepOut.model_fields)
        assert step["status"] == "pending"
        assert step["verified"] is None
    assert body["approvals"] == []
    assert client.get("/api/automation/runs/999999").status_code == 404


def test_run_control_transitions_pause_resume_cancel_retry(client, db_session):
    db = db_session
    uid = _uid(db)
    _put_rule_row(db, uid, "workflow:weekly_review", enabled=True, max_level=2)
    db.commit()
    steps = [
        {"tool": "weekly.review", "inputs": {}},
        {"tool": "analytics.summary", "inputs": {}},
    ]
    r = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=steps, template_version_hash=TEMPLATE
    )
    _set_run_status(db, r.id, "running")
    paused = client.post(f"/api/automation/runs/{r.id}/pause")
    assert paused.status_code == 200
    assert paused.json()["status"] == "paused"
    again = client.post(f"/api/automation/runs/{r.id}/pause")
    assert again.status_code == 409
    assert again.json()["detail"]["reason"] == "transition_not_allowed"
    # cancel is only allowed from running
    assert client.post(f"/api/automation/runs/{r.id}/cancel").status_code == 409
    resumed = client.post(f"/api/automation/runs/{r.id}/resume")
    assert resumed.status_code == 200
    assert resumed.json()["status"] == "completed"  # sync mode ran the steps inline
    for action in ("pause", "resume", "cancel", "retry"):
        refused = client.post(f"/api/automation/runs/{r.id}/{action}")
        assert refused.status_code == 409, action
        assert refused.json()["detail"]["reason"] in ("transition_not_allowed", "resume_not_allowed", "retry_not_allowed")

    # cancel from running works and is terminal
    r_cancel = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=steps, template_version_hash=TEMPLATE
    )
    _set_run_status(db, r_cancel.id, "running")
    cancelled = client.post(f"/api/automation/runs/{r_cancel.id}/cancel")
    assert cancelled.status_code == 200
    assert cancelled.json()["status"] == "cancelled"
    for action in ("pause", "resume", "cancel", "retry"):
        assert client.post(f"/api/automation/runs/{r_cancel.id}/{action}").status_code == 409

    # retry is failed -> queued only (manual retry is immediate)
    r_retry = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=steps, template_version_hash=TEMPLATE
    )
    assert client.post(f"/api/automation/runs/{r_retry.id}/retry").status_code == 409
    _set_run_status(db, r_retry.id, "failed", error_code="boom")
    retried = client.post(f"/api/automation/runs/{r_retry.id}/retry")
    assert retried.status_code == 200
    assert retried.json()["status"] == "completed"

    # queued: pause / resume are refused; cancel is queued -> cancelled (A-21)
    r_queued = runs.create_run(
        db, user_id=uid, workflow_key="weekly_review", steps=steps, template_version_hash=TEMPLATE
    )
    for action in ("pause", "resume"):
        assert client.post(f"/api/automation/runs/{r_queued.id}/{action}").status_code == 409
    cancelled_queued = client.post(f"/api/automation/runs/{r_queued.id}/cancel")
    assert cancelled_queued.status_code == 200
    assert cancelled_queued.json()["status"] == "cancelled"
    # unknown run -> 404 on every control
    for action in ("pause", "resume", "cancel", "retry"):
        assert client.post(f"/api/automation/runs/999999/{action}").status_code == 404


def test_f1_post_runs_text_model_intent_persists_run_and_meter_after_request_db_closes(
    tmp_path, monkeypatch
):
    """F1: POST /api/automation/runs {text} with the real record_generation and a
    file-backed request session commits the run and the workflow meter row."""
    from app.services.autonomy import nl as nl_module

    engine = create_engine(
        f"sqlite:///{tmp_path / 'f1-route.db'}",
        connect_args={"check_same_thread": False, "timeout": 30},
    )
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    seed = Session()
    owner = User(name="owner", email="owner@f1-route.local", password_hash="x", role="student")
    seed.add(owner)
    seed.flush()
    uid = int(owner.id)
    seed.add(
        AutomationRule(
            user_id=uid, scope="workflow:daily_startup", enabled=True, max_level=2, limits_json="{}"
        )
    )
    seed.add(
        Task(
            user_id=uid,
            title="F1 route task",
            due_date=local_today(),
            status="Not started",
            priority_tag="High",
        )
    )
    seed.commit()
    seed.close()

    payload = json.dumps({"workflow_key": "daily_startup", "params": {}})
    monkeypatch.setattr(nl_module.ai_client, "ai_available", lambda: True)
    monkeypatch.setattr(nl_module.ai_client, "generate", lambda prompt, **kwargs: payload)

    def override_get_db():
        db = Session()
        try:
            yield db
        finally:
            db.close()  # a production-style request session close rolls back leftovers

    api_app = FastAPI()
    api_app.include_router(automation.router)
    api_app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(api_app) as client:
            resp = client.post(
                "/api/automation/runs", json={"text": "please arrange something vague and unusual"}
            )
    finally:
        api_app.dependency_overrides.pop(get_db, None)

    assert resp.status_code == 200, resp.text
    run_id = resp.json()["id"]
    check = Session()
    try:
        run = check.get(WorkflowRun, run_id)
        assert run is not None, "the run must be committed after the request session closes (F1)"
        assert run.workflow_key == "daily_startup"
        assert (
            check.query(KbGenerationLog).filter_by(user_id=uid, kind="workflow").count() == 1
        ), "the workflow generation row must be durable after the session closes (F1)"
    finally:
        check.close()
        engine.dispose()


# ---------------------------------------------------------------------------
# Approvals: queue, approve/reject, A-2 race, A-3 body, refusals
# ---------------------------------------------------------------------------


def test_approvals_queue_lists_pending_only(client, db_session):
    db = db_session
    uid = _uid(db)
    task, run, approval, target = _seed_pending_reschedule(db, uid)
    resp = client.get("/api/automation/approvals?status=pending")
    assert resp.status_code == 200
    rows = resp.json()
    assert [row["id"] for row in rows] == [approval.id]
    row = rows[0]
    assert set(row) == set(ApprovalOut.model_fields)
    assert row["tool"] == "tasks.reschedule" and row["level"] == 2
    assert row["status"] == "pending" and row["decided_by"] == "none"
    assert row["inputs"] == {"task_id": task.id, "due_date": target.isoformat()}
    assert row["inputs_hash"] == approval.inputs_hash
    assert isinstance(row["expires_at"], int) and row["expires_at"] > _epoch_now()
    # default status is pending
    assert [r["id"] for r in client.get("/api/automation/approvals").json()] == [approval.id]
    assert client.get("/api/automation/approvals?status=approved").json() == []
    assert client.get("/api/automation/approvals?status=rejected").json() == []


def test_gate8_l2_without_approval_never_executes_through_the_routes(
    client, db_session, monkeypatch
):
    db = db_session
    uid = _uid(db)
    calls: list[str] = []
    _spy_handler(monkeypatch, "tasks.reschedule", calls)
    task, run, approval, target = _seed_pending_reschedule(db, uid)
    assert calls == []
    detail = client.get(f"/api/automation/runs/{run.id}").json()
    assert detail["status"] == "awaiting_approval"
    l2_steps = [step for step in detail["steps"] if step["level"] >= 2]
    assert l2_steps and all(step["status"] == "awaiting_approval" for step in l2_steps)
    assert [a["status"] for a in detail["approvals"]] == ["pending"]
    assert detail["approvals"][0]["tool"] == "tasks.reschedule"
    # resuming without an approved approval asks again; the handler still never runs
    resumed = client.post(f"/api/automation/runs/{run.id}/resume")
    assert resumed.status_code == 200
    assert resumed.json()["status"] == "awaiting_approval"
    assert calls == []
    db.expire_all()
    assert db.get(Task, task.id).due_date == local_today() - timedelta(days=2)
    audits = client.get(f"/api/automation/audit?run_id={run.id}&limit=200").json()
    executed_l2 = [
        a
        for a in audits
        if (a["level"] or 0) >= 2 and a["decision"] == "allowed" and a["outcome"] == "ok"
    ]
    assert executed_l2 == []
    assert any(a["decision"] == "needs_approval" for a in audits)


def test_approve_route_grants_resumes_and_executes_once(client, db_session, monkeypatch):
    db = db_session
    uid = _uid(db)
    calls: list[str] = []
    _spy_handler(monkeypatch, "tasks.reschedule", calls)
    task, run, approval, target = _seed_pending_reschedule(db, uid)
    body = {"id": approval.id, "inputs_hash": approval.inputs_hash}
    resp = client.post(f"/api/automation/approvals/{approval.id}/approve", json=body)
    assert resp.status_code == 200
    out = resp.json()
    assert set(out) == set(ApprovalOut.model_fields)
    assert out["id"] == approval.id
    assert out["status"] == "approved" and out["decided_by"] == "user"
    assert out["inputs_hash"] == approval.inputs_hash and isinstance(out["expires_at"], int)
    # the run resumed inline to terminal status -> A-16 cleared the stored preview
    assert out["inputs"] is None
    assert calls == ["tasks.reschedule"]
    db.expire_all()
    assert db.get(Task, task.id).due_date == target
    run_out = client.get(f"/api/automation/runs/{run.id}").json()
    assert run_out["status"] == "completed"
    step = [s for s in run_out["steps"] if s["tool"] == "tasks.reschedule"][0]
    assert step["status"] == "done"
    assert step["verified"] and step["verified"]["ok"] is True
    # single use: a second approve is refused (A-2) and never calls the handler again
    again = client.post(f"/api/automation/approvals/{approval.id}/approve", json=body)
    assert again.status_code == 409
    assert again.json()["detail"]["reason"] == "not_pending"
    assert calls == ["tasks.reschedule"]
    # audit: owner_route allowed decision row + chain valid
    audits = client.get(f"/api/automation/audit?run_id={run.id}&limit=200").json()
    owner_allowed = [
        a for a in audits if a["actor"] == "owner_route" and a["decision"] == "allowed"
    ]
    assert len(owner_allowed) == 1
    assert owner_allowed[0]["inputs_hash"] == approval.inputs_hash
    assert audit.verify_chain(db, uid)["ok"] is True


def test_reject_route_skips_step_and_run_completes_with_skips(client, db_session, monkeypatch):
    db = db_session
    uid = _uid(db)
    calls: list[str] = []
    _spy_handler(monkeypatch, "tasks.reschedule", calls)
    task, run, approval, target = _seed_pending_reschedule(db, uid)
    due_before = db.get(Task, task.id).due_date
    body = {"id": approval.id, "inputs_hash": approval.inputs_hash}
    resp = client.post(f"/api/automation/approvals/{approval.id}/reject", json=body)
    assert resp.status_code == 200
    out = resp.json()
    assert set(out) == set(ApprovalOut.model_fields)
    assert out["status"] == "rejected" and out["decided_by"] == "user"
    assert calls == []
    db.expire_all()
    assert db.get(Task, task.id).due_date == due_before
    run_out = client.get(f"/api/automation/runs/{run.id}").json()
    assert run_out["status"] == "completed_with_skips"
    skipped = [s for s in run_out["steps"] if s["tool"] == "tasks.reschedule"]
    assert [s["status"] for s in skipped] == ["skipped"]
    again = client.post(f"/api/automation/approvals/{approval.id}/reject", json=body)
    assert again.status_code == 409
    assert again.json()["detail"]["reason"] == "not_pending"


def test_approve_and_reject_body_is_only_id_and_inputs_hash_a3(client, db_session, monkeypatch):
    assert set(ApprovalDecision.model_fields) == {"id", "inputs_hash"}
    db = db_session
    uid = _uid(db)
    calls: list[str] = []
    _spy_handler(monkeypatch, "tasks.reschedule", calls)
    task, run, approval, target = _seed_pending_reschedule(db, uid)
    approve_url = f"/api/automation/approvals/{approval.id}/approve"
    reject_url = f"/api/automation/approvals/{approval.id}/reject"
    good = {"id": approval.id, "inputs_hash": approval.inputs_hash}
    # extra keys are rejected: level, inputs, tool, workflow_key (the modifiedInput pattern)
    for extra in (
        {"level": 3},
        {"inputs": {"task_id": task.id, "due_date": target.isoformat()}},
        {"tool": "tasks.reschedule"},
        {"workflow_key": "daily_startup"},
        {"inputs_json": "{}"},
    ):
        for url in (approve_url, reject_url):
            resp = client.post(url, json={**good, **extra})
            assert resp.status_code == 422, (url, extra)
    # missing fields rejected
    assert client.post(approve_url, json={"id": approval.id}).status_code == 422
    # path id and body id must agree
    mismatch = client.post(approve_url, json={"id": approval.id + 1, "inputs_hash": approval.inputs_hash})
    assert mismatch.status_code == 422
    assert mismatch.json()["detail"]["reason"] == "approval_id_mismatch"
    db.expire_all()
    assert db.get(Approval, approval.id).status == "pending"
    assert calls == []


def test_approve_refusals_forged_cross_run_superseded_expired(client, db_session, monkeypatch):
    db = db_session
    uid = _uid(db)
    calls: list[str] = []
    _spy_handler(monkeypatch, "tasks.reschedule", calls)
    task, run, approval, target = _seed_pending_reschedule(db, uid)
    step_id = approval.step_id

    # unknown approval id -> named not_found
    unknown = client.post(
        "/api/automation/approvals/987654/approve",
        json={"id": 987654, "inputs_hash": approval.inputs_hash},
    )
    assert unknown.status_code == 409
    assert unknown.json()["detail"]["reason"] == "not_found"

    # wrong inputs_hash (forged) -> hash_mismatch
    forged = client.post(
        f"/api/automation/approvals/{approval.id}/approve",
        json={"id": approval.id, "inputs_hash": "f" * 64},
    )
    assert forged.status_code == 409
    assert forged.json()["detail"]["reason"] == "hash_mismatch"

    # an approval id from another run carrying this hash is refused (hash_mismatch)
    other_run = runs.create_run(
        db,
        user_id=uid,
        workflow_key="missed_task_recovery",
        steps=[
            {
                "tool": "tasks.reschedule",
                "inputs": {
                    "task_id": task.id,
                    "due_date": (target + timedelta(days=1)).isoformat(),
                },
            }
        ],
        template_version_hash=TEMPLATE,
    )
    other_step = db.query(WorkflowStep).filter_by(run_id=other_run.id).first()
    foreign = Approval(
        user_id=uid,
        run_id=other_run.id,
        step_id=other_step.id,
        tool="tasks.reschedule",
        level=2,
        inputs_hash="b" * 64,
        inputs_json='{"task_id": %d}' % task.id,
        status="pending",
        decided_by="none",
        expires_at=_epoch_now() + 3600,
    )
    db.add(foreign)
    db.commit()
    cross = client.post(
        f"/api/automation/approvals/{foreign.id}/approve",
        json={"id": foreign.id, "inputs_hash": approval.inputs_hash},
    )
    assert cross.status_code == 409
    assert cross.json()["detail"]["reason"] == "hash_mismatch"

    # a superseded approval is refused (not_pending)
    superseded = Approval(
        user_id=uid,
        run_id=run.id,
        step_id=step_id,
        tool="tasks.reschedule",
        level=2,
        inputs_hash="e" * 64,
        inputs_json='{"task_id": %d}' % task.id,
        status="superseded",
        decided_by="none",
        expires_at=_epoch_now() + 3600,
    )
    db.add(superseded)
    db.commit()
    sup = client.post(
        f"/api/automation/approvals/{superseded.id}/approve",
        json={"id": superseded.id, "inputs_hash": "e" * 64},
    )
    assert sup.status_code == 409
    assert sup.json()["detail"]["reason"] == "not_pending"

    # an expired pending approval is refused (expires_at compared as integer UTC epoch seconds)
    expired = Approval(
        user_id=uid,
        run_id=run.id,
        step_id=step_id,
        tool="tasks.reschedule",
        level=2,
        inputs_hash="d" * 64,
        inputs_json='{"task_id": %d}' % task.id,
        status="pending",
        decided_by="none",
        expires_at=_epoch_now() - 5,
    )
    db.add(expired)
    db.commit()
    exp = client.post(
        f"/api/automation/approvals/{expired.id}/approve",
        json={"id": expired.id, "inputs_hash": "d" * 64},
    )
    assert exp.status_code == 409
    assert exp.json()["detail"]["reason"] == "expired"

    assert calls == []  # no handler ever ran for a refused approval
    db.expire_all()
    assert db.get(Approval, approval.id).status == "pending"
    # every refusal wrote a denied owner_route audit row naming its reason
    audits = client.get("/api/automation/audit?limit=100").json()
    denied = [
        a for a in audits if a["decision"] == "denied" and a["actor"] == "owner_route"
    ]
    reasons = {a["refs"].get("reason") for a in denied}
    assert {"not_found", "hash_mismatch", "not_pending", "expired"} <= reasons
    assert audit.verify_chain(db, uid)["ok"] is True


def test_two_concurrent_route_approves_exactly_one_grants_one_409(tmp_path, monkeypatch):
    """A-2 race through the HTTP route: one row count 1, the other 409, one handler call."""
    engine = create_engine(
        f"sqlite:///{tmp_path}/routes_approve_race.db",
        connect_args={"check_same_thread": False, "timeout": 30},
    )
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    setup = Session()
    setup.add(User(name="owner", email="owner@test.local", password_hash="x", role="student"))
    setup.commit()
    uid = setup.query(User).order_by(User.id).first().id
    today = local_today()
    task = Task(
        user_id=uid,
        title="Race fixture task",
        due_date=today - timedelta(days=1),
        status="Not started",
        priority_tag="High",
    )
    setup.add(task)
    setup.add(
        AutomationRule(
            user_id=uid,
            scope="workflow:missed_task_recovery",
            enabled=True,
            max_level=2,
            limits_json="{}",
        )
    )
    setup.commit()
    target = today + timedelta(days=2)
    run = runs.create_run(
        setup,
        user_id=uid,
        workflow_key="missed_task_recovery",
        steps=[
            {
                "tool": "tasks.reschedule",
                "inputs": {"task_id": task.id, "due_date": target.isoformat()},
            }
        ],
        template_version_hash=TEMPLATE,
    )
    runs.start_run(setup, run.id, user_id=uid, dispatch=True)
    setup.expire_all()
    approval = (
        setup.query(Approval)
        .filter(Approval.run_id == run.id, Approval.status == "pending")
        .populate_existing()
        .one()
    )
    approval_id, inputs_hash, run_id = approval.id, approval.inputs_hash, run.id
    task_id = task.id
    setup.close()

    calls: list[str] = []
    lock = threading.Lock()
    original = policy._HANDLERS["tasks.reschedule"]

    def spy(db, ctx, payload):
        with lock:
            calls.append("tasks.reschedule")
        return original(db, ctx, payload)

    monkeypatch.setitem(policy._HANDLERS, "tasks.reschedule", spy)

    app = FastAPI()
    app.include_router(automation.router)

    def override_get_db():
        db = Session()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db

    barrier = threading.Barrier(2)
    results: list[tuple[int, dict]] = []

    def approve_worker() -> None:
        client = TestClient(app)
        try:
            barrier.wait(timeout=10)
            resp = client.post(
                f"/api/automation/approvals/{approval_id}/approve",
                json={"id": approval_id, "inputs_hash": inputs_hash},
            )
            with lock:
                results.append((resp.status_code, resp.json()))
        finally:
            client.close()

    threads = [threading.Thread(target=approve_worker) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert sorted(code for code, _ in results) == [200, 409]
    refused = [body for code, body in results if code == 409][0]
    assert refused["detail"]["reason"] in ("not_pending", "hash_mismatch", "expired")
    assert len(calls) == 1  # the losing request never resumed or called the handler

    check = Session()
    try:
        assert check.get(Approval, approval_id).status == "approved"
        assert check.get(WorkflowRun, run_id).status == "completed"
        audits = (
            check.query(ActionAudit)
            .filter(ActionAudit.user_id == uid)
            .order_by(ActionAudit.seq.asc())
            .all()
        )
        assert [a.decision for a in audits].count("denied") == 1
        owner_allowed = [
            a for a in audits if a.actor == "owner_route" and a.decision == "allowed"
        ]
        assert len(owner_allowed) == 1
        assert audit.verify_chain(check, uid)["ok"] is True
        assert check.get(Task, task_id).due_date == target
    finally:
        check.close()


# ---------------------------------------------------------------------------
# Query parameter validation, audit history, events
# ---------------------------------------------------------------------------


def test_query_parameter_validation(client, db_session):
    bad = [
        "/api/automation/runs?status=bogus",
        "/api/automation/approvals?status=bogus",
        "/api/automation/events?status=bogus",
        "/api/automation/audit?limit=0",
        "/api/automation/audit?limit=501",
        "/api/automation/audit?limit=abc",
        "/api/automation/audit?run_id=0",
        "/api/automation/audit?run_id=-5",
        "/api/automation/audit?run_id=abc",
        "/api/automation/runs/abc",
        "/api/automation/approvals/abc/approve",
    ]
    for path in bad:
        resp = client.get(path) if not path.endswith("/approve") else client.post(path, json={"id": 1, "inputs_hash": "0" * 64})
        assert resp.status_code == 422, (path, resp.status_code)
    for path in (
        "/api/automation/runs?status=completed",
        "/api/automation/approvals?status=approved",
        "/api/automation/events?status=dead",
        "/api/automation/audit?limit=1",
        "/api/automation/audit?limit=500",
        "/api/automation/audit?run_id=1",
    ):
        assert client.get(path).status_code == 200, path


def test_audit_history_order_filter_and_limit(client, db_session):
    db = db_session
    uid = _uid(db)
    for idx, scope in enumerate(("workflow:daily_startup", "workflow:weekly_review", "event:task_overdue")):
        resp = client.put(
            f"/api/automation/rules/{scope}",
            json={"enabled": True, "max_level": idx, "limits": {}},
        )
        assert resp.status_code == 200
    for ordinal in range(2):
        audit.append(
            db,
            user_id=uid,
            actor="planner",
            tool="context.bundle",
            level=0,
            decision="allowed",
            outcome="ok",
            run_id=42,
            step_id=7 + ordinal,
            inputs_hash="a" * 64,
            refs={"step_id": 7 + ordinal},
        )
    rows = client.get("/api/automation/audit").json()
    assert [row["seq"] for row in rows] == [5, 4, 3, 2, 1]  # newest first
    for row in rows:
        assert set(row) == set(AuditOut.model_fields)
    limited = client.get("/api/automation/audit?limit=2").json()
    assert [row["seq"] for row in limited] == [5, 4]
    by_run = client.get("/api/automation/audit?run_id=42").json()
    assert [row["seq"] for row in by_run] == [5, 4]
    assert all(row["tool"] == "context.bundle" for row in by_run)
    assert by_run[0]["refs"] == {"step_id": 8}
    assert client.get("/api/automation/audit?run_id=999").json() == []
    assert audit.verify_chain(db, uid)["ok"] is True


def test_events_list_status_filter_and_owner_scoping(client, db_session):
    db = db_session
    uid = _uid(db)
    other = User(name="Other", email="other@test.local", password_hash="x", role="student")
    db.add(other)
    db.commit()
    dead = AutomationEvent(
        user_id=uid,
        event_type="task_overdue",
        source_type="task",
        source_id=1,
        dedupe_key="overdue:1:2026-01-01",
        payload_json='{"task_id": 1}',
        status="dead",
        attempts=3,
        last_error="boom",
        created_at=audit.utcnow(),
    )
    fresh = AutomationEvent(
        user_id=uid,
        event_type="deadline_approaching",
        source_type="assignment",
        source_id=2,
        dedupe_key="deadline:assignment:2:2026-02-01",
        payload_json='{"due_date": "2026-02-01"}',
        status="new",
        attempts=0,
        created_at=audit.utcnow() + timedelta(seconds=5),
    )
    foreign = AutomationEvent(
        user_id=other.id,
        event_type="task_overdue",
        source_type="task",
        source_id=9,
        dedupe_key="overdue:9:2026-01-01",
        payload_json="{}",
        status="dead",
        attempts=3,
    )
    db.add_all([dead, fresh, foreign])
    db.commit()
    resp = client.get("/api/automation/events")
    assert resp.status_code == 200
    rows = resp.json()
    assert [row["id"] for row in rows] == [fresh.id, dead.id]  # newest first, owner only
    for row in rows:
        assert set(row) == set(EventOut.model_fields)
    dead_rows = client.get("/api/automation/events?status=dead").json()
    assert [row["id"] for row in dead_rows] == [dead.id]
    assert dead_rows[0]["last_error"] == "boom" and dead_rows[0]["attempts"] == 3
    assert client.get("/api/automation/events?status=done").json() == []


def test_events_retry_goes_through_the_events_module(client, db_session, monkeypatch):
    _install_events_module(monkeypatch)
    db = db_session
    uid = _uid(db)
    dead = AutomationEvent(
        user_id=uid,
        event_type="task_overdue",
        source_type="task",
        source_id=1,
        dedupe_key="overdue:1:2026-01-01",
        payload_json='{"task_id": 1}',
        status="dead",
        attempts=3,
        last_error="boom",
    )
    failed = AutomationEvent(
        user_id=uid,
        event_type="task_overdue",
        source_type="task",
        source_id=2,
        dedupe_key="overdue:2:2026-01-01",
        payload_json='{"task_id": 2}',
        status="failed",
        attempts=1,
        last_error="err",
    )
    fresh = AutomationEvent(
        user_id=uid,
        event_type="deadline_approaching",
        source_type="assignment",
        source_id=3,
        dedupe_key="deadline:assignment:3:2026-02-01",
        payload_json='{"due_date": "2026-02-01"}',
        status="new",
        attempts=0,
    )
    db.add_all([dead, failed, fresh])
    db.commit()
    resp = client.post(f"/api/automation/events/{dead.id}/retry")
    assert resp.status_code == 200
    out = resp.json()
    assert set(out) == set(EventOut.model_fields)
    assert out["id"] == dead.id and out["status"] == "new"
    db.expire_all()
    assert db.get(AutomationEvent, dead.id).status == "new"
    retried = client.post(f"/api/automation/events/{failed.id}/retry")
    assert retried.status_code == 200 and retried.json()["status"] == "new"
    # unknown event -> 404
    assert client.post("/api/automation/events/999999/retry").status_code == 404
    # a fresh event is not a dead letter: retry either no-ops or is refused with 409
    not_dead = client.post(f"/api/automation/events/{fresh.id}/retry")
    assert not_dead.status_code in (200, 409)
    if not_dead.status_code == 200:
        assert not_dead.json()["status"] == "new"
    # another user's dead event is not visible through the owner route (404)
    other = User(name="Other2", email="other2@test.local", password_hash="x", role="student")
    db.add(other)
    db.commit()
    foreign = AutomationEvent(
        user_id=other.id,
        event_type="task_overdue",
        source_type="task",
        source_id=77,
        dedupe_key="overdue:77:2026-01-01",
        payload_json="{}",
        status="dead",
        attempts=3,
    )
    db.add(foreign)
    db.commit()
    assert client.post(f"/api/automation/events/{foreign.id}/retry").status_code == 404

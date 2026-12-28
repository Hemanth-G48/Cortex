"""Phase 9 P9-A: schema, contracts, config and shared budget kind.

Covers (PHASE9 §2.2, §2.10, §3.4 P9-A):
- the seven additive automation tables exist on a fresh database with the frozen
  columns, unique constraints, CHECK'd closed vocabularies and integer
  ``approvals.expires_at`` UTC epoch seconds;
- model import order: importing ``app.models`` (or the autonomy module) in a
  fresh interpreter registers all seven tables and ``create_all`` creates them;
- an old-schema database copy gains the seven tables additively, old tables and
  rows survive, and the boot order stays idempotent;
- the frozen Pydantic contracts (RunCreate, RunOut, StepOut with its status
  enum and ``verified`` ``{expected, observed, ok}`` object, ApprovalOut,
  AuditOut, RuleIn, RuleOut, EventOut, plus the A-3 ApprovalDecision body)
  match the model vocabularies, validate ORM rows and reject extra keys;
- config ``AUTOMATION_MAX_LEVEL`` (default 2, env-overridable), unchanged tick
  cadence, and the ``workflow`` budget kind.

Never touches backend/student_os.db: every database here is a temp file.
"""

from __future__ import annotations

import json
import os
import sqlite3
import subprocess
import sys
from datetime import datetime
from pathlib import Path

import pytest
from pydantic import ValidationError
from sqlalchemy import create_engine, inspect
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker

import app.models  # noqa: F401  (registers every model on Base.metadata)
from app import database
from app.config import Settings
from app.database import Base, migrate_schema
from app.models import (
    ActionAudit,
    Approval,
    AuditChainAnchor,
    AutomationEvent,
    AutomationRule,
    KbGenerationLog,
    WorkflowRun,
    WorkflowStep,
)
from app.models.kb import autonomy as m
from app.schemas import automation as s
from app.services.kb import budget

BACKEND = Path(__file__).resolve().parents[1]
LEGACY_FIXTURE = Path(__file__).parent / "fixtures" / "w4" / "legacy_schema_ec2be26.sql"

P9_TABLES = {
    "automation_rules",
    "workflow_runs",
    "workflow_steps",
    "approvals",
    "action_audit",
    "audit_chain_anchors",
    "automation_events",
}

EXPECTED_COLUMNS = {
    "automation_rules": {
        "id", "user_id", "scope", "enabled", "max_level", "limits_json", "updated_at",
    },
    "workflow_runs": {
        "id", "user_id", "workflow_key", "trigger", "request_text", "status",
        "params_json", "plan_json", "progress", "step_count", "tool_calls",
        "lease_owner", "lease_until", "error_code", "created_at", "updated_at",
    },
    "workflow_steps": {
        "id", "user_id", "run_id", "ordinal", "tool", "level", "inputs_json",
        "inputs_hash", "template_version_hash", "idempotency_key", "status",
        "result_json", "verified_json", "attempts", "started_at", "finished_at",
    },
    "approvals": {
        "id", "user_id", "run_id", "step_id", "tool", "level", "inputs_hash",
        "inputs_json", "status", "decided_at", "expires_at", "decided_by",
    },
    "action_audit": {
        "id", "user_id", "seq", "prev_hash", "hash", "run_id", "step_id", "tool",
        "level", "actor", "decision", "outcome", "inputs_hash", "refs_json",
        "created_at",
    },
    "audit_chain_anchors": {"id", "user_id", "seq", "hash", "created_at"},
    "automation_events": {
        "id", "user_id", "event_type", "source_type", "source_id", "dedupe_key",
        "payload_json", "status", "attempts", "next_attempt_at", "last_error",
        "created_at",
    },
}


@pytest.fixture
def fresh(tmp_path):
    eng = create_engine(f"sqlite:///{tmp_path / 'fresh.db'}")
    Base.metadata.create_all(bind=eng)
    yield eng, sessionmaker(bind=eng)
    eng.dispose()


# ---------------------------------------------------------------------------
# Row factories (valid unless overridden)
# ---------------------------------------------------------------------------


def _rule(**kw) -> AutomationRule:
    defaults = dict(user_id=1, scope="workflow:daily_startup", enabled=True, max_level=1)
    defaults.update(kw)
    return AutomationRule(**defaults)


def _run(**kw) -> WorkflowRun:
    defaults = dict(user_id=1, workflow_key="daily_startup", trigger="user", status="queued")
    defaults.update(kw)
    return WorkflowRun(**defaults)


def _step(**kw) -> WorkflowStep:
    defaults = dict(
        user_id=1, run_id=1, ordinal=1, tool="context.bundle", level=0,
        inputs_json="{}", inputs_hash="h" * 64, template_version_hash="t" * 64,
        idempotency_key="k" * 64,
    )
    defaults.update(kw)
    return WorkflowStep(**defaults)


def _approval(**kw) -> Approval:
    defaults = dict(
        user_id=1, run_id=1, step_id=1, tool="plan.apply_day", level=2,
        inputs_hash="h" * 64, expires_at=2_000_000_000, decided_by="none",
    )
    defaults.update(kw)
    return Approval(**defaults)


def _audit(**kw) -> ActionAudit:
    defaults = dict(
        user_id=1, seq=1, prev_hash="0" * 64, hash="a" * 64, tool="context.bundle",
        level=0, actor="planner", decision="allowed", outcome="ok", inputs_hash="h" * 64,
    )
    defaults.update(kw)
    return ActionAudit(**defaults)


def _event(**kw) -> AutomationEvent:
    defaults = dict(
        user_id=1, event_type="task_overdue", source_type="task", source_id=7,
        dedupe_key="overdue:7:2026-12-28",
    )
    defaults.update(kw)
    return AutomationEvent(**defaults)


# ---------------------------------------------------------------------------
# Fresh database: seven tables, columns, unique constraints, vocabularies
# ---------------------------------------------------------------------------


def test_fresh_db_creates_seven_autonomy_tables_with_frozen_columns(fresh):
    eng, _ = fresh
    insp = inspect(eng)
    names = set(insp.get_table_names())
    assert P9_TABLES <= names, sorted(P9_TABLES - names)
    for table, expected in EXPECTED_COLUMNS.items():
        got = {c["name"] for c in insp.get_columns(table)}
        assert got == expected, f"{table}: {sorted(got ^ expected)}"


def test_approvals_expires_at_is_integer_utc_epoch_seconds(fresh):
    eng, Session = fresh
    col = next(c for c in inspect(eng).get_columns("approvals") if c["name"] == "expires_at")
    assert str(col["type"]) == "INTEGER"
    assert col["nullable"] is False
    assert Approval.__table__.c.expires_at.type.python_type is int
    with Session() as sess:
        row = _approval(expires_at=1_797_000_000)
        sess.add(row)
        sess.commit()
        sess.refresh(row)
        assert row.expires_at == 1_797_000_000
        assert isinstance(row.expires_at, int)


def test_automation_rules_unique_user_scope(fresh):
    _, Session = fresh
    with Session() as sess:
        sess.add(_rule(user_id=1, scope="workflow:daily_startup"))
        sess.commit()
        sess.add(_rule(user_id=1, scope="workflow:daily_startup"))
        with pytest.raises(IntegrityError):
            sess.commit()
        sess.rollback()
        # Another user or another scope is allowed.
        sess.add(_rule(user_id=2, scope="workflow:daily_startup"))
        sess.add(_rule(user_id=1, scope="event:task_overdue"))
        sess.commit()
        assert sess.query(AutomationRule).count() == 3


def test_workflow_steps_idempotency_key_unique_per_user(fresh):
    _, Session = fresh
    with Session() as sess:
        sess.add(_step(user_id=1, idempotency_key="a" * 64))
        sess.commit()
        sess.add(_step(user_id=1, idempotency_key="a" * 64, ordinal=2))
        with pytest.raises(IntegrityError):
            sess.commit()
        sess.rollback()
        sess.add(_step(user_id=2, idempotency_key="a" * 64))
        sess.add(_step(user_id=1, idempotency_key="b" * 64))
        sess.commit()
        assert sess.query(WorkflowStep).count() == 3


def test_action_audit_seq_unique_per_user(fresh):
    _, Session = fresh
    with Session() as sess:
        sess.add(_audit(user_id=1, seq=1))
        sess.commit()
        sess.add(_audit(user_id=1, seq=1, hash="b" * 64))
        with pytest.raises(IntegrityError):
            sess.commit()
        sess.rollback()
        sess.add(_audit(user_id=2, seq=1, hash="c" * 64))
        sess.add(_audit(user_id=1, seq=2, hash="d" * 64))
        sess.commit()
        assert sess.query(ActionAudit).count() == 3


def test_automation_events_dedupe_key_unique_per_user(fresh):
    _, Session = fresh
    with Session() as sess:
        sess.add(_event(user_id=1, dedupe_key="deadline:assignment:3:2026-12-30"))
        sess.commit()
        sess.add(_event(user_id=1, dedupe_key="deadline:assignment:3:2026-12-30"))
        with pytest.raises(IntegrityError):
            sess.commit()
        sess.rollback()
        sess.add(_event(user_id=2, dedupe_key="deadline:assignment:3:2026-12-30"))
        sess.add(_event(user_id=1, dedupe_key="deadline:assignment:4:2026-12-30"))
        sess.commit()
        assert sess.query(AutomationEvent).count() == 3


def test_closed_status_vocabularies_match_phase9_report():
    assert m.RUN_TRIGGERS == ("user", "event", "schedule")
    assert m.RUN_STATUSES == (
        "queued", "planning", "awaiting_approval", "running", "paused", "verifying",
        "completed", "completed_with_skips", "failed", "cancelled", "interrupted",
    )
    assert m.STEP_STATUSES == (
        "pending", "awaiting_approval", "running", "done", "failed", "skipped", "compensated",
    )
    assert m.APPROVAL_STATUSES == (
        "pending", "approved", "rejected", "expired", "superseded",
    )
    assert m.DECIDED_BY_VALUES == ("user", "rule", "none")
    assert m.AUDIT_ACTORS == (
        "planner", "user", "event", "scheduler", "settings", "owner_route",
    )
    assert m.AUDIT_DECISIONS == ("allowed", "needs_approval", "denied", "invalid", "limit")
    assert m.AUDIT_OUTCOMES == ("ok", "failed", "skipped", "compensated")
    assert m.EVENT_STATUSES == ("new", "processing", "done", "failed", "dead")

    # The Pydantic enums mirror the model tuples (both layers stay closed).
    assert [e.value for e in s.RunTrigger] == list(m.RUN_TRIGGERS)
    assert [e.value for e in s.RunStatus] == list(m.RUN_STATUSES)
    assert [e.value for e in s.StepStatus] == list(m.STEP_STATUSES)
    assert [e.value for e in s.ApprovalStatus] == list(m.APPROVAL_STATUSES)
    assert [e.value for e in s.DecidedBy] == list(m.DECIDED_BY_VALUES)
    assert [e.value for e in s.AuditActor] == list(m.AUDIT_ACTORS)
    assert [e.value for e in s.AuditDecision] == list(m.AUDIT_DECISIONS)
    assert [e.value for e in s.AuditOutcome] == list(m.AUDIT_OUTCOMES)
    assert [e.value for e in s.EventStatus] == list(m.EVENT_STATUSES)


@pytest.mark.parametrize(
    "label, factory",
    [
        ("rule scope", lambda: _rule(scope="task:7")),
        ("rule max_level above 3", lambda: _rule(max_level=4)),
        ("rule max_level below 0", lambda: _rule(max_level=-1)),
        ("run trigger", lambda: _run(trigger="cron")),
        ("run status", lambda: _run(status="done")),
        ("run request_text on event run", lambda: _run(trigger="event", request_text="hi")),
        ("run request_text on schedule run", lambda: _run(trigger="schedule", request_text="hi")),
        ("step status", lambda: _step(status="queued")),
        ("step level above 3", lambda: _step(level=4)),
        ("step level below 0", lambda: _step(level=-1)),
        ("approval status", lambda: _approval(status="bogus")),
        ("approval decided_by", lambda: _approval(decided_by="robot")),
        ("approval level", lambda: _approval(level=9)),
        ("audit actor", lambda: _audit(actor="agent")),
        ("audit decision", lambda: _audit(decision="maybe")),
        ("audit outcome", lambda: _audit(outcome="weird")),
        ("event status", lambda: _event(status="retrying")),
    ],
)
def test_check_constraints_reject_invalid_vocabularies(fresh, label, factory):
    _, Session = fresh
    with Session() as sess:
        sess.add(factory())
        with pytest.raises(IntegrityError, match="CHECK constraint failed"):
            sess.commit()
        sess.rollback()


def test_valid_vocab_rows_and_nullable_outcome_commit(fresh):
    _, Session = fresh
    with Session() as sess:
        sess.add(_rule(scope="event:task_overdue", max_level=3))
        sess.add(_run(trigger="event", request_text=None))
        sess.add(_run(trigger="schedule"))
        sess.add(_run(trigger="user", request_text="Plan my day", status="running"))
        sess.add(_step(status="compensated", level=3))
        sess.add(_approval(status="approved", decided_by="user", decided_at=datetime(2026, 12, 28, 10, 0)))
        sess.add(_audit(decision="needs_approval", outcome=None, seq=1))
        sess.add(AuditChainAnchor(user_id=1, seq=1, hash="h" * 64))
        sess.add(_event(status="dead"))
        sess.commit()
        assert sess.query(WorkflowRun).count() == 3
        assert sess.query(ActionAudit).filter(ActionAudit.outcome.is_(None)).count() == 1


def test_approval_inputs_cleared_at_terminal_status_but_hash_kept(fresh):
    _, Session = fresh
    with Session() as sess:
        appr = _approval(
            status="approved", decided_by="user", decided_at=datetime(2026, 12, 28, 10, 0),
            inputs_json=json.dumps({"date": "2026-12-28"}), inputs_hash="a" * 64,
        )
        sess.add(appr)
        sess.commit()
        out = s.ApprovalOut.model_validate(appr)
        assert out.inputs == {"date": "2026-12-28"}
        assert out.inputs_hash == "a" * 64
        assert out.expires_at == 2_000_000_000
        # A-16: inputs_json -> NULL at terminal run status; inputs_hash is kept.
        appr.inputs_json = None
        sess.commit()
        sess.refresh(appr)
        cleared = s.ApprovalOut.model_validate(appr)
        assert cleared.inputs is None
        assert cleared.inputs_hash == "a" * 64


# ---------------------------------------------------------------------------
# Model import order (fresh interpreter)
# ---------------------------------------------------------------------------


def _run_in_fresh_python(code: str, tmp_path: Path) -> subprocess.CompletedProcess:
    env = os.environ.copy()
    env["PYTHONPATH"] = str(BACKEND) + os.pathsep + env.get("PYTHONPATH", "")
    env["DATABASE_URL"] = f"sqlite:///{tmp_path / 'import-order.db'}"
    env["KB_WATCH_ENABLED"] = "false"
    env["EMBEDDINGS_BACKEND"] = "hash"
    return subprocess.run(
        [sys.executable, "-c", code], cwd=str(tmp_path), env=env,
        capture_output=True, text=True, timeout=120,
    )


def test_model_import_order_via_models_package(tmp_path):
    code = """
import os, sqlite3
import app.models
from app.database import Base
from app.models import (
    AutomationRule, WorkflowRun, WorkflowStep, Approval, ActionAudit,
    AuditChainAnchor, AutomationEvent,
)
want = {
    "automation_rules", "workflow_runs", "workflow_steps", "approvals",
    "action_audit", "audit_chain_anchors", "automation_events",
}
assert want <= set(Base.metadata.tables), sorted(want - set(Base.metadata.tables))
for name in ("AutomationRule", "WorkflowRun", "WorkflowStep", "Approval",
             "ActionAudit", "AuditChainAnchor", "AutomationEvent"):
    assert name in app.models.__all__, name
from sqlalchemy import create_engine
eng = create_engine(os.environ["DATABASE_URL"])
Base.metadata.create_all(bind=eng)
path = os.environ["DATABASE_URL"].replace("sqlite:///", "")
con = sqlite3.connect(path)
got = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
con.close()
assert want <= got, sorted(want - got)
print("OK")
"""
    proc = _run_in_fresh_python(code, tmp_path)
    assert proc.returncode == 0, proc.stderr
    assert "OK" in proc.stdout


def test_model_import_order_autonomy_module_first(tmp_path):
    code = """
from app.models.kb.autonomy import (
    AutomationRule, WorkflowRun, WorkflowStep, Approval, ActionAudit,
    AuditChainAnchor, AutomationEvent,
)
import app.models  # noqa: F401  (the package import also succeeds after the module)
from app.database import Base
want = {
    "automation_rules", "workflow_runs", "workflow_steps", "approvals",
    "action_audit", "audit_chain_anchors", "automation_events",
}
assert want <= set(Base.metadata.tables), sorted(want - set(Base.metadata.tables))
assert "users" in Base.metadata.tables
print("OK")
"""
    proc = _run_in_fresh_python(code, tmp_path)
    assert proc.returncode == 0, proc.stderr
    assert "OK" in proc.stdout


# ---------------------------------------------------------------------------
# Old-schema DB copy gains the seven tables additively
# ---------------------------------------------------------------------------


def test_old_schema_copy_gains_seven_tables_additively(tmp_path, monkeypatch):
    old = tmp_path / "old_copy.db"
    raw = sqlite3.connect(old)
    try:
        raw.executescript(LEGACY_FIXTURE.read_text(encoding="utf-8"))
    finally:
        raw.close()

    before = sqlite3.connect(old)
    try:
        pre_tables = {
            r[0] for r in before.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
            )
        }
        pre_cols = {
            t: {r[1]: r[2] for r in before.execute(f'PRAGMA table_info("{t}")')}
            for t in pre_tables
        }
        pre_counts = {
            t: before.execute(f'SELECT COUNT(*) FROM "{t}"').fetchone()[0] for t in pre_tables
        }
    finally:
        before.close()
    assert not (P9_TABLES & pre_tables)

    eng = create_engine(f"sqlite:///{old}")
    monkeypatch.setattr(database, "engine", eng)
    Base.metadata.create_all(bind=eng)
    migrate_schema()
    Base.metadata.create_all(bind=eng)  # boot order stays idempotent

    after = sqlite3.connect(old)
    try:
        post_tables = {
            r[0] for r in after.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
            )
        }
        assert P9_TABLES <= post_tables
        assert pre_tables <= post_tables  # no old table removed or renamed
        for t in pre_tables:
            post_cols = {r[1]: r[2] for r in after.execute(f'PRAGMA table_info("{t}")')}
            for col, typ in pre_cols[t].items():
                assert post_cols.get(col) == typ, f"{t}.{col} removed or retyped"
            # No startup writer runs here: old row counts are unchanged.
            assert after.execute(f'SELECT COUNT(*) FROM "{t}"').fetchone()[0] == pre_counts[t]
        for t in P9_TABLES:
            cols = {r[1] for r in after.execute(f'PRAGMA table_info("{t}")')}
            assert cols == EXPECTED_COLUMNS[t], f"{t}: {sorted(cols ^ EXPECTED_COLUMNS[t])}"
        assert after.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    finally:
        after.close()
    eng.dispose()


# ---------------------------------------------------------------------------
# Frozen Pydantic contracts
# ---------------------------------------------------------------------------

FROZEN_FIELDS = {
    "RunCreate": {"workflow_key", "params", "text"},
    "RunOut": {
        "id", "user_id", "workflow_key", "trigger", "request_text", "status", "params",
        "plan", "progress", "step_count", "tool_calls", "lease_owner", "lease_until",
        "error_code", "created_at", "updated_at", "steps", "approvals",
    },
    "StepOut": {
        "id", "user_id", "run_id", "ordinal", "tool", "level", "inputs", "inputs_hash",
        "template_version_hash", "idempotency_key", "status", "result", "verified",
        "attempts", "started_at", "finished_at",
    },
    "ApprovalOut": {
        "id", "user_id", "run_id", "step_id", "tool", "level", "inputs_hash", "inputs",
        "status", "decided_at", "expires_at", "decided_by",
    },
    "AuditOut": {
        "id", "user_id", "seq", "prev_hash", "hash", "run_id", "step_id", "tool",
        "level", "actor", "decision", "outcome", "inputs_hash", "refs", "created_at",
    },
    "RuleIn": {"enabled", "max_level", "limits"},
    "RuleOut": {"scope", "enabled", "max_level", "limits", "updated_at"},
    "EventOut": {
        "id", "user_id", "event_type", "source_type", "source_id", "dedupe_key",
        "payload", "status", "attempts", "next_attempt_at", "last_error", "created_at",
    },
    "VerifiedOut": {"expected", "observed", "ok"},
    "ApprovalDecision": {"id", "inputs_hash"},
}


@pytest.mark.parametrize("name", sorted(FROZEN_FIELDS))
def test_contract_field_sets_are_frozen(name):
    model = getattr(s, name)
    assert set(model.model_fields) == FROZEN_FIELDS[name]


def test_step_out_status_enum_and_verified_object():
    step = s.StepOut(
        id=1, user_id=1, run_id=2, ordinal=1, tool="plan.apply_day", level=2,
        inputs={"date": "2026-12-28"}, inputs_hash="h" * 64,
        template_version_hash="t" * 64, idempotency_key="k" * 64, status="done",
        verified={"expected": {"rows": 2}, "observed": {"rows": 2}, "ok": True},
    )
    dumped = step.model_dump(mode="json")
    assert dumped["status"] == "done"
    assert dumped["verified"] == {"expected": {"rows": 2}, "observed": {"rows": 2}, "ok": True}
    assert set(dumped["verified"]) == {"expected", "observed", "ok"}
    assert dumped["inputs"] == {"date": "2026-12-28"}
    with pytest.raises(ValidationError):
        s.StepOut(
            id=1, user_id=1, run_id=2, ordinal=1, tool="x", level=0, inputs_hash="h",
            template_version_hash="t", idempotency_key="k", status="bogus",
        )
    with pytest.raises(ValidationError):
        s.StepOut(
            id=1, user_id=1, run_id=2, ordinal=1, tool="x", level=4, inputs_hash="h",
            template_version_hash="t", idempotency_key="k", status="done",
        )


def test_run_create_requires_a_source_and_rejects_level():
    direct = s.RunCreate(workflow_key="daily_startup")
    assert direct.params == {} and direct.text is None
    natural = s.RunCreate(text="Plan my day")
    assert natural.workflow_key is None
    with pytest.raises(ValidationError):
        s.RunCreate()
    with pytest.raises(ValidationError):
        s.RunCreate(text="   ")
    # Gate 2: a level (or any other extra key) is never accepted in the body.
    with pytest.raises(ValidationError):
        s.RunCreate(workflow_key="daily_startup", level=3)
    with pytest.raises(ValidationError):
        s.RunCreate(text="Plan my day", max_level=3)


def test_rule_in_bounds_and_extra_keys_rejected():
    rule = s.RuleIn(enabled=True, max_level=2)
    assert rule.limits == {}
    assert s.RuleIn(enabled=False, max_level=0, limits={"per_day": 3}).max_level == 0
    with pytest.raises(ValidationError):
        s.RuleIn(enabled=True, max_level=4)
    with pytest.raises(ValidationError):
        s.RuleIn(enabled=True, max_level=-1)
    with pytest.raises(ValidationError):
        s.RuleIn(max_level=2)  # enabled is required
    with pytest.raises(ValidationError):
        s.RuleIn(enabled=True, max_level=2, user_id=1)


def test_approval_decision_accepts_only_id_and_inputs_hash():
    ok = s.ApprovalDecision(id=5, inputs_hash="h" * 64)
    assert ok.id == 5 and ok.inputs_hash == "h" * 64
    with pytest.raises(ValidationError):
        s.ApprovalDecision(id=5, inputs_hash="h" * 64, inputs={"date": "2026-12-28"})
    with pytest.raises(ValidationError):
        s.ApprovalDecision(id=5)


def test_orm_rows_validate_into_out_contracts(fresh):
    _, Session = fresh
    with Session() as sess:
        run = _run(
            status="awaiting_approval", request_text="Plan my day",
            params_json=json.dumps({"date": "2026-12-28"}),
            plan_json=json.dumps([{"ordinal": 1, "tool": "context.bundle", "level": 0}]),
            progress=1, step_count=2, tool_calls=1, lease_owner="w1",
            lease_until=datetime(2026, 12, 28, 12, 0), error_code=None,
        )
        sess.add(run)
        sess.flush()
        step = _step(
            run_id=run.id, status="awaiting_approval", level=2, ordinal=2,
            tool="plan.apply_day",
            inputs_json=json.dumps({"date": "2026-12-28"}),
            result_json=json.dumps({"rows": 2}),
            verified_json=json.dumps(
                {"expected": {"rows": 2}, "observed": {"rows": 2}, "ok": True}
            ),
            attempts=1, started_at=datetime(2026, 12, 28, 10, 0),
            finished_at=datetime(2026, 12, 28, 10, 0, 5),
        )
        sess.add(step)
        sess.flush()
        approval = _approval(
            run_id=run.id, step_id=step.id, status="pending", decided_by="none",
            inputs_json=json.dumps({"date": "2026-12-28"}),
        )
        audit = _audit(
            run_id=run.id, step_id=step.id, decision="needs_approval", outcome=None,
            refs_json=json.dumps({"task_id": 7}),
        )
        event = _event(
            payload_json=json.dumps({"task_id": 7, "due_date": "2026-12-29"}),
            next_attempt_at=datetime(2026, 12, 28, 11, 0),
        )
        rule = _rule(
            enabled=True, max_level=1, limits_json=json.dumps({"per_day": 2}),
            updated_at=datetime(2026, 12, 28, 9, 0),
        )
        sess.add_all([approval, audit, event, rule])
        sess.commit()

        run_out = s.RunOut.model_validate(run)
        assert run_out.params == {"date": "2026-12-28"}
        assert run_out.plan == [{"ordinal": 1, "tool": "context.bundle", "level": 0}]
        assert run_out.trigger == s.RunTrigger.USER
        assert run_out.status == s.RunStatus.AWAITING_APPROVAL
        assert run_out.steps == [] and run_out.approvals == []
        assert run_out.request_text == "Plan my day"

        step_out = s.StepOut.model_validate(step)
        assert step_out.inputs == {"date": "2026-12-28"}
        assert step_out.result == {"rows": 2}
        assert step_out.verified is not None and step_out.verified.ok is True
        assert step_out.verified.expected == {"rows": 2}
        assert step_out.status == s.StepStatus.AWAITING_APPROVAL
        assert step_out.attempts == 1

        approval_out = s.ApprovalOut.model_validate(approval)
        assert approval_out.inputs == {"date": "2026-12-28"}
        assert approval_out.decided_by == s.DecidedBy.NONE
        assert approval_out.status == s.ApprovalStatus.PENDING

        audit_out = s.AuditOut.model_validate(audit)
        assert audit_out.refs == {"task_id": 7}
        assert audit_out.outcome is None
        assert audit_out.decision == s.AuditDecision.NEEDS_APPROVAL
        assert audit_out.actor == s.AuditActor.PLANNER

        event_out = s.EventOut.model_validate(event)
        assert event_out.payload == {"task_id": 7, "due_date": "2026-12-29"}
        assert event_out.status == s.EventStatus.NEW
        assert event_out.source_id == 7

        rule_out = s.RuleOut.model_validate(rule)
        assert rule_out.scope == "workflow:daily_startup"
        assert rule_out.limits == {"per_day": 2}
        assert rule_out.max_level == 1


# ---------------------------------------------------------------------------
# Config and shared budget kind
# ---------------------------------------------------------------------------


def test_phase9_settings_ceiling_and_tick_cadence(monkeypatch):
    monkeypatch.delenv("AUTOMATION_MAX_LEVEL", raising=False)
    defaults = Settings(_env_file=None)
    assert defaults.AUTOMATION_MAX_LEVEL == 2
    # A-15/decision 26: tick cadence stays at the existing 3600 s default.
    assert defaults.KB_AUTO_RUN_INTERVAL_SECONDS == 3600
    # A-6/decision 19: the operator ceiling is config or env, no UI write route.
    monkeypatch.setenv("AUTOMATION_MAX_LEVEL", "3")
    assert Settings(_env_file=None).AUTOMATION_MAX_LEVEL == 3


def test_workflow_budget_kind_added_without_changing_existing_kinds(db_session):
    assert "workflow" in budget.GEN_KINDS
    assert "workflow" not in budget.BACKGROUND_KINDS
    for kind in (
        "summary", "explain", "quiz", "plan", "tutor", "rerank", "chat",
        "index_concepts", "index_tags", "index_metadata",
    ):
        assert kind in budget.GEN_KINDS
    assert budget.GEN_KINDS.count("workflow") == 1
    before = budget.generation_budget(db_session, 1)["today"]
    budget.record_generation(db_session, 1, "workflow")
    db_session.commit()
    assert budget.generation_budget(db_session, 1)["today"] == before + 1
    row = db_session.query(KbGenerationLog).filter_by(user_id=1, kind="workflow").one()
    assert row.kind == "workflow"

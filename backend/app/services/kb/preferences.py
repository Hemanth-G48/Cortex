"""Phase 8 learning-preference profile (Idea 71, P8-07 provenance).

One ``UserPreference`` row per user (unique ``user_id``). The profile drives
prompt rendering across the tutor and explanations, and the planning and
recommendation fields read by W-C/W-E. Every write is validated/clamped, so no
arbitrary strings are stored.

Provenance (P8-07, report 2.7 and risk R3):
- Each field has a source in ``user_preferences.provenance_json``:
  ``explicit`` (the user set it), ``default`` (reset or never set), or
  ``unknown`` (a value stored before tracking that differs from the default;
  shown as "set before tracking").
- An inferred change is never stored as a value. ``infer_adjustment`` creates a
  ``pending`` ``intel_states`` row (kind ``preference_inference``, key = field)
  that the user must accept or reject. An explicit value always beats an
  inference, and it removes any pending suggestion for that field.

Storage: the six planning/recommendation fields (``work_start`` ...
``recommendation_domains_off``) have no ``user_preferences`` column yet
(CONTRACT REQUEST in the W-F log). Until W-A adds the columns they are stored as
``intel_states`` rows (kind ``preference``, key = field, payload = value). An
absent row means the default.
"""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from typing import Any

from sqlalchemy.orm import Session

from app.models import UserPreference
from app.services.kb import intel_state as intel
from app.services.kb import utcnow

VALID_DEPTH = ("overview", "deep_dive")
VALID_STYLE = ("concise", "detailed")
VALID_EXPLANATION_STYLE = ("plain", "analogy", "formal")
VALID_WORKLOAD = ("low", "medium", "high")
VALID_PLANNING_MODE = ("manual", "suggest")
# Recommendation domains from report 2.3 (``deadline`` is added by W-C).
RECOMMENDATION_DOMAINS = ("study", "revisit", "read", "practice", "deadline")

# Maximum reasonable session length (minutes) — beyond this clamps.
MAX_SESSION_MINS = 480
# Pomodoro break length ceiling (minutes).
MAX_BREAK_MINS = 60
MIN_DAILY_STUDY_MINS = 15
MAX_DAILY_STUDY_MINS = 480

_HHMM = re.compile(r"([01]\d|2[0-3]):[0-5]\d")

# Fields stored on user_preferences columns.
COLUMN_FIELDS = (
    "depth",
    "examples_vs_theory",
    "style",
    "session_length_mins",
    "pomodoro_break_mins",
    "explanation_style",
    "onboarding_completed",
)
# Fields stored as intel_states value rows until W-A adds columns.
EXTENDED_FIELDS = (
    "work_start",
    "work_end",
    "max_daily_study_minutes",
    "workload_tolerance",
    "planning_mode",
    "recommendation_domains_off",
)
# Only these can be suggested by inference (the Phase 8 nudges).
INFERABLE_FIELDS = ("depth", "examples_vs_theory", "style", "explanation_style", "session_length_mins")

VALUE_KIND = "preference"
INFERENCE_KIND = "preference_inference"


def defaults() -> dict:
    return {
        "depth": "overview",
        "examples_vs_theory": 0.5,
        "style": "concise",
        "session_length_mins": 30,
        "pomodoro_break_mins": 5,
        "explanation_style": "plain",
        "onboarding_completed": False,
        "work_start": "09:00",
        "work_end": "21:00",
        "max_daily_study_minutes": 240,
        "workload_tolerance": "medium",
        # manual: the planner only proposes, never silently rewrites the schedule.
        "planning_mode": "manual",
        "recommendation_domains_off": [],
    }


PREF_FIELDS = tuple(defaults().keys())


def _now_iso() -> str:
    return datetime.now(timezone.utc).replace(tzinfo=None).isoformat()


def _row(db: Session, user_id: int) -> UserPreference | None:
    return db.query(UserPreference).filter(UserPreference.user_id == user_id).first()


def _row_to_dict(row: UserPreference) -> dict:
    return {
        "depth": row.depth or "overview",
        "examples_vs_theory": round(row.examples_vs_theory if row.examples_vs_theory is not None else 0.5, 4),
        "style": row.style or "concise",
        "session_length_mins": row.session_length_mins or 30,
        "pomodoro_break_mins": row.pomodoro_break_mins or 5,
        "explanation_style": row.explanation_style or "plain",
        "onboarding_completed": bool(row.onboarding_completed),
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


def _values(db: Session, user_id: int) -> dict:
    """Current effective values: column fields, then adapter rows, then defaults."""
    row = _row(db, user_id)
    values = defaults()
    if row is not None:
        values.update(_row_to_dict(row))
    stored = {}
    for field in EXTENDED_FIELDS:
        found = intel.get_state(db, user_id, VALUE_KIND, field)
        if found is not None:
            stored[field] = intel.payload_of(found)
    # Sanitize together so the work-window pair is checked as a pair.
    clean = _sanitize(stored)
    values.update({field: clean[field] for field in stored})
    return values


def get_preferences(db: Session, user_id: int) -> dict:
    """Current effective profile, or defaults when the user hasn't set one (phrase 3)."""
    return _values(db, user_id)


def _sanitize(data: dict) -> dict:
    """Validate + clamp inbound fields; unknown values fall back to defaults."""
    out = defaults()
    if data.get("depth") in VALID_DEPTH:
        out["depth"] = data["depth"]
    if data.get("style") in VALID_STYLE:
        out["style"] = data["style"]
    if data.get("explanation_style") in VALID_EXPLANATION_STYLE:
        out["explanation_style"] = data["explanation_style"]
    evt = data.get("examples_vs_theory")
    if evt is not None:
        out["examples_vs_theory"] = max(0.0, min(1.0, float(evt)))
    mins = data.get("session_length_mins")
    if mins is not None:
        out["session_length_mins"] = max(1, min(MAX_SESSION_MINS, int(mins)))
    brk = data.get("pomodoro_break_mins")
    if brk is not None:
        out["pomodoro_break_mins"] = max(1, min(MAX_BREAK_MINS, int(brk)))
    ob = data.get("onboarding_completed")
    if ob is not None:
        out["onboarding_completed"] = bool(ob)
    if data.get("workload_tolerance") in VALID_WORKLOAD:
        out["workload_tolerance"] = data["workload_tolerance"]
    if data.get("planning_mode") in VALID_PLANNING_MODE:
        out["planning_mode"] = data["planning_mode"]
    mds = data.get("max_daily_study_minutes")
    if mds is not None:
        out["max_daily_study_minutes"] = max(MIN_DAILY_STUDY_MINS, min(MAX_DAILY_STUDY_MINS, int(mds)))
    start, end = data.get("work_start"), data.get("work_end")
    if isinstance(start, str) and _HHMM.fullmatch(start):
        out["work_start"] = start
    if isinstance(end, str) and _HHMM.fullmatch(end):
        out["work_end"] = end
    if out["work_start"] >= out["work_end"]:
        # An empty or reversed window is invalid; both fall back to the defaults.
        out["work_start"], out["work_end"] = defaults()["work_start"], defaults()["work_end"]
    domains = data.get("recommendation_domains_off")
    if isinstance(domains, (list, tuple)):
        wanted = {d for d in domains if d in RECOMMENDATION_DOMAINS}
        out["recommendation_domains_off"] = [d for d in RECOMMENDATION_DOMAINS if d in wanted]
    return out


def _provenance(row: UserPreference | None) -> dict:
    if row is None or not row.provenance_json:
        return {}
    return json.loads(row.provenance_json)


def _effective_source(field: str, value: Any, prov: dict) -> str:
    entry = prov.get(field)
    if entry:
        return entry["source"]
    return "default" if value == defaults()[field] else "unknown"


def _write_columns(db: Session, user_id: int, clean: dict) -> UserPreference:
    row = _row(db, user_id)
    if row is None:
        row = UserPreference(user_id=user_id)
        db.add(row)
    for field in COLUMN_FIELDS:
        setattr(row, field, clean[field])
    row.updated_at = utcnow()
    db.flush()
    return row


def _persist_extended(db: Session, user_id: int, clean: dict, current: dict, sent) -> None:
    """Store every adapter field that was sent or whose clean value changed.

    Storing a default value is fine: a row that holds the default reads the same
    as no row at all.
    """
    for field in EXTENDED_FIELDS:
        if field in sent or clean[field] != current[field]:
            intel.put_state(db, user_id, VALUE_KIND, field, status="active", payload=clean[field])


def _mark(db: Session, user_id: int, row: UserPreference, fields, source: str) -> None:
    """Record provenance for ``fields`` and drop any pending suggestion for them."""
    prov = _provenance(row)
    now = _now_iso()
    for field in fields:
        prov[field] = {"source": source, "updated_at": now}
        intel.delete_state(db, user_id, INFERENCE_KIND, field)
    row.provenance_json = json.dumps(prov, sort_keys=True)
    db.flush()


def _pending_view(db: Session, user_id: int) -> list[dict]:
    out = []
    for stored in intel.pending_rows(db, user_id, INFERENCE_KIND):
        p = intel.payload_of(stored)
        out.append(
            {
                "key": stored.item_key,
                "field": p["field"],
                "old": p["old"],
                "new": p["new"],
                "reason": p.get("reason", ""),
                "created_at": stored.created_at.isoformat() if stored.created_at else None,
            }
        )
    return out


def preference_view(db: Session, user_id: int) -> dict:
    """Flat values (existing clients) plus ``values``, ``provenance`` and ``pending``.

    ``provenance`` maps every field to ``{source, updated_at}``. ``pending`` lists
    the inferred suggestions waiting for accept or reject.
    """
    values = _values(db, user_id)
    prov = _provenance(_row(db, user_id))
    provenance = {}
    for field in PREF_FIELDS:
        entry = prov.get(field)
        provenance[field] = {
            "source": _effective_source(field, values[field], prov),
            "updated_at": entry.get("updated_at") if entry else None,
        }
    return {**values, "values": values, "provenance": provenance, "pending": _pending_view(db, user_id)}


def upsert_preferences(db: Session, user_id: int, data: dict) -> dict:
    """Explicit user edit (PUT semantics). Sent fields become ``explicit``.

    Partial payloads merge over the current profile, so a client can update one
    field without resetting the rest to defaults. Any pending suggestion for a
    sent field is removed, because the explicit value beats the inference.
    """
    current = _values(db, user_id)
    sent = {k: v for k, v in data.items() if k in PREF_FIELDS and v is not None}
    clean = _sanitize({**current, **sent})
    row = _write_columns(db, user_id, clean)
    _persist_extended(db, user_id, clean, current, sent)
    _mark(db, user_id, row, sent.keys(), "explicit")
    return preference_view(db, user_id)


def reset_field(db: Session, user_id: int, field: str) -> dict:
    """Restore one field to its default, with source ``default``. Clears its suggestion."""
    if field not in PREF_FIELDS:
        raise KeyError(field)
    current = _values(db, user_id)
    clean = _sanitize({**current, field: defaults()[field]})
    row = _write_columns(db, user_id, clean)
    _persist_extended(db, user_id, clean, current, [field])
    _mark(db, user_id, row, [field], "default")
    return preference_view(db, user_id)


def accept_inference(db: Session, user_id: int, key: str) -> dict:
    """Apply a pending suggestion. The field becomes ``explicit``. Raises LookupError if absent."""
    stored = intel.get_state(db, user_id, INFERENCE_KIND, key)
    if stored is None or stored.status != "pending":
        raise LookupError(key)
    p = intel.payload_of(stored)
    field = p["field"]
    row = _row(db, user_id)
    if _effective_source(field, _values(db, user_id)[field], _provenance(row)) == "explicit":
        # Defensive: an explicit value always beats a suggestion.
        intel.delete_state(db, user_id, INFERENCE_KIND, key)
        db.flush()
        return preference_view(db, user_id)
    return upsert_preferences(db, user_id, {field: p["new"]})


def reject_inference(db: Session, user_id: int, key: str) -> dict:
    """Drop a pending suggestion. The value is unchanged. Raises LookupError if absent."""
    if not intel.delete_state(db, user_id, INFERENCE_KIND, key):
        raise LookupError(key)
    db.flush()
    return preference_view(db, user_id)


def preferences_prompt(profile: dict | None) -> str:
    """Render the profile into a prompt snippet (phrase 5).

    Empty when the profile is unset/onboarding-incomplete, so the tutor and
    explanations degrade to their default style rather than reading noise.
    """
    if not profile or not profile.get("onboarding_completed"):
        return ""
    lines = [
        "Learning profile (adapt your style to this student):",
        f"- depth: {profile.get('depth', 'overview')}",
        f"- verbosity: {profile.get('style', 'concise')}",
        f"- explanation style: {profile.get('explanation_style', 'plain')}",
        f"- examples vs theory: {profile.get('examples_vs_theory', 0.5):.2f} "
        "(higher = more worked examples)",
        f"- preferred session length: {profile.get('session_length_mins', 30)} minutes",
    ]
    return "\n".join(lines)


def infer_adjustment(
    db: Session,
    user_id: int,
    *,
    depth: str | None = None,
    examples_vs_theory: float | None = None,
    style: str | None = None,
    explanation_style: str | None = None,
    session_length_mins: int | None = None,
    reason: str = "",
) -> dict:
    """Suggest an inferred preference change. It is never applied here.

    Only explicitly-passed signals are considered. A field that is already
    ``explicit`` is skipped. A suggestion is stored as a ``pending`` row that the
    user must accept. Returns ``{provenance: 'inferred', applied: False,
    suggested: {field: {from, to}}}``.
    """
    signals = {
        "depth": depth,
        "examples_vs_theory": examples_vs_theory,
        "style": style,
        "explanation_style": explanation_style,
        "session_length_mins": session_length_mins,
    }
    signals = {k: v for k, v in signals.items() if v is not None}
    suggested: dict = {}
    if not signals:
        return {"provenance": "inferred", "applied": False, "suggested": suggested}
    current = _values(db, user_id)
    prov = _provenance(_row(db, user_id))
    clean = _sanitize({**current, **signals})
    for field in signals:
        if clean[field] == current[field]:
            intel.delete_state(db, user_id, INFERENCE_KIND, field)  # stale suggestion
            continue
        if _effective_source(field, current[field], prov) == "explicit":
            continue
        suggested[field] = {"from": current[field], "to": clean[field]}
        intel.put_state(
            db,
            user_id,
            INFERENCE_KIND,
            field,
            status="pending",
            payload={"field": field, "old": current[field], "new": clean[field], "reason": reason},
        )
    db.flush()
    return {"provenance": "inferred", "applied": False, "suggested": suggested}


def nudge_for_feedback(db: Session, user_id: int, feedback: str) -> dict:
    """Implicit preference suggestion from follow-up feedback (phrase 25).

    "simpler"/"too complex"/"confusing" → plain register + concise verbosity;
    "more examples"/"concrete" → examples-vs-theory slider up. Both are
    suggestions only (pending until accepted). No-op when no signal matches.
    """
    f = (feedback or "").lower()
    if any(k in f for k in ("simpler", "too complex", "simplify", "confusing")):
        return infer_adjustment(
            db, user_id, explanation_style="plain", style="concise", reason="follow-up feedback"
        )
    if any(k in f for k in ("example", "examples", "concrete")):
        return infer_adjustment(db, user_id, examples_vs_theory=0.8, reason="follow-up feedback")
    return {"provenance": "inferred", "applied": False, "suggested": {}}


def nudge_from_behavior(db: Session, user_id: int, *, min_sessions: int = 3) -> dict:
    """Suggest a session length from recent study events (phrase 8).

    Averages the last ``min_sessions`` ``session``/``study`` events (minutes)
    and suggests ``session_length_mins`` toward it (clamped to a sane 5–240
    range). No-op when there isn't enough evidence.
    """
    from app.models import LearningEvent

    events = (
        db.query(LearningEvent)
        .filter(
            LearningEvent.user_id == user_id,
            LearningEvent.event_type.in_(("session", "study")),
        )
        .order_by(LearningEvent.created_at.desc())
        .limit(min_sessions)
        .all()
    )
    if len(events) < min_sessions:
        return {"provenance": "inferred", "applied": False, "suggested": {}}
    avg = sum(float(e.value or 0.0) for e in events) / len(events)
    target = max(5, min(240, round(avg)))
    return infer_adjustment(db, user_id, session_length_mins=target, reason="recent session length")

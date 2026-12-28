"""Tool adapters: learner states, study ranking, revision queue, study-plan proposal/accept, exam prep (PHASE9 §2.7).

Everything wraps the existing Phase 5/6/8 services (no second learner-state
engine, no new mastery threshold). The new pieces are ``plan.propose_study``
(a draft/proposal view over ``roadmap_schedule.build_schedule``) and
``exam.progress`` (a read-only composition of ``generate_exam_prep``,
``readiness_for_subject`` and the materialised task rows).
"""

from __future__ import annotations

import json
from datetime import date, datetime

from app.models import LearningPlan, SubjectProfile, Task, Topic
from app.services.autonomy.tools.common import verify_result
from app.services.kb import exam_readiness, intel_state, learner_state, plans, revision
from app.services.kb import roadmap_schedule, study_priority
from app.services.kb.day_window import local_today

#: Intel-state kind used when a first schedule is proposed without touching the plan row.
STUDY_PROPOSAL_KIND = "study_schedule_proposal"

#: Priority field -> the study_priority.score_topic need() scale (learning 1.0,
#: developing 0.6, proficient 0.3). No new weights or thresholds are introduced.
_PRIORITY_TO_STATE = {"High": "learning", "Medium": "developing", "Low": "proficient"}

DONE_STATUSES = ("Completed", "Done")


# ---------------------------------------------------------------------------
# study.rank_topics
# ---------------------------------------------------------------------------


def handle_study_rank_topics(db, ctx, payload) -> dict:
    """``study.rank_topics`` (L0) — ``study_priority.rank_topics`` over the given items.

    Topic items pass their learner-state fields straight through. Task items
    carry ``priority`` and ``due_date`` instead: importance from the priority
    field goes onto ``study_priority``'s existing need() scale and the deadline
    becomes ``exam_days`` (0 when the task is already overdue).
    """
    today = local_today()
    prepared: list[dict] = []
    meta: dict[str, dict] = {}
    for item in payload.items:
        data = item.model_dump(mode="json")
        meta.setdefault(data["key"], data)
        exam_days = data.get("exam_days")
        if data.get("due_date"):
            due = date.fromisoformat(str(data["due_date"]))
            exam_days = max(0, (due - today).days)
        state = data.get("state")
        confidence = float(data.get("confidence") or 0.0)
        if data.get("priority") is not None:
            state = _PRIORITY_TO_STATE.get(str(data["priority"]).strip().capitalize(), "developing")
            confidence = 1.0
        prepared.append(
            {
                "key": data["key"],
                "state": state,
                "confidence": confidence,
                "blocks": int(data.get("blocks") or 0),
                "unmet": int(data.get("unmet") or 0),
                "exam_days": exam_days,
                "review_priority": float(data.get("review_priority") or 0.0),
            }
        )
    ranked = study_priority.rank_topics(prepared)
    out = []
    for index, row in enumerate(ranked, start=1):
        original = meta.get(row["key"], {})
        out.append(
            {
                "rank": index,
                "key": row["key"],
                "score": row["score"],
                "reason": row["reason"],
                "state": row.get("state"),
                "exam_days": row.get("exam_days"),
                "priority": original.get("priority"),
                "due_date": original.get("due_date"),
            }
        )
    return {"date": today.isoformat(), "items": out}


def verify_study_rank_topics(db, ctx, payload, result) -> dict:
    rows = list((result or {}).get("items") or [])
    scores = [r.get("score") for r in rows]
    non_increasing = all(
        scores[i] >= scores[i + 1] for i in range(len(scores) - 1)
    )
    well_formed = all(isinstance(r.get("score"), (int, float)) and r.get("reason") is not None for r in rows)
    expected = {"input_items": len(payload.items), "ranked_items": len(rows), "non_increasing": True}
    observed = {
        "input_items": len(payload.items),
        "ranked_items": len(rows),
        "non_increasing": non_increasing,
    }
    ok = observed["input_items"] == observed["ranked_items"] and non_increasing and well_formed
    return verify_result(expected, observed, ok=ok)


# ---------------------------------------------------------------------------
# learner.states and revision.queue
# ---------------------------------------------------------------------------


def handle_learner_states(db, ctx, payload) -> dict:
    """``learner.states`` (L0) — ``learner_state.user_states`` (or one subject)."""
    if payload.subject_id is not None:
        states = learner_state.subject_states(db, ctx.user_id, payload.subject_id)
        return {"subject_id": payload.subject_id, "topics": states, "topic_count": len(states)}
    grouped = learner_state.user_states(db, ctx.user_id)
    subjects = {str(sid): rows for sid, rows in grouped.items()}
    topic_count = sum(len(rows) for rows in subjects.values())
    return {"subject_ids": sorted(grouped), "subjects": subjects, "topic_count": topic_count}


def verify_learner_states(db, ctx, payload, result) -> dict:
    query = db.query(Topic.id).filter(Topic.user_id == ctx.user_id)
    if payload.subject_id is not None:
        query = query.filter(Topic.subject_id == payload.subject_id)
    total = query.count()
    expected = {"topic_count": total, "subject_id": payload.subject_id}
    observed = {"topic_count": (result or {}).get("topic_count"), "subject_id": payload.subject_id}
    ok = observed == expected
    return verify_result(expected, observed, ok=ok)


def handle_revision_queue(db, ctx, payload) -> dict:
    """``revision.queue`` (L0) — the capped revision queue, read only."""
    on = payload.on or local_today()
    return revision.revision_queue(db, ctx.user_id, on=on)


def verify_revision_queue(db, ctx, payload, result) -> dict:
    on = payload.on or local_today()
    fresh = revision.revision_queue(db, ctx.user_id, on=on)
    expected = {
        "due": len(fresh.get("due") or []),
        "upcoming": len(fresh.get("upcoming") or []),
        "cap": fresh.get("cap"),
    }
    observed = {
        "due": len((result or {}).get("due") or []),
        "upcoming": len((result or {}).get("upcoming") or []),
        "cap": (result or {}).get("cap"),
    }
    ok = observed == expected
    return verify_result(expected, observed, ok=ok)


# ---------------------------------------------------------------------------
# plan.propose_study / plan.accept_study
# ---------------------------------------------------------------------------


def _plan_or_raise(db, user_id: int, plan_id: int) -> LearningPlan:
    plan = (
        db.query(LearningPlan)
        .filter(LearningPlan.id == plan_id, LearningPlan.user_id == user_id)
        .first()
    )
    if plan is None:
        raise LookupError(f"learning plan not found: {plan_id}")
    return plan


def _stored_schedule(plan: LearningPlan) -> dict | None:
    try:
        stored = json.loads(plan.schedule_json or "")
    except (ValueError, TypeError):
        return None
    return stored if isinstance(stored, dict) and isinstance(stored.get("days"), list) else None


def _schedule_kwargs(payload) -> dict:
    kwargs: dict = {"mode": payload.mode}
    if payload.daily_hours is not None:
        kwargs["daily_hours"] = payload.daily_hours
    if payload.modules_per_day is not None:
        kwargs["modules_per_day"] = payload.modules_per_day
    if payload.time_slots is not None:
        kwargs["time_slots"] = list(payload.time_slots)
    if payload.instruction is not None:
        kwargs["instruction"] = payload.instruction
    return kwargs


def _proposal_key(plan_id: int) -> str:
    return f"plan:{plan_id}"


def handle_plan_propose_study(db, ctx, payload) -> dict:
    """``plan.propose_study`` (L1) — a roadmap schedule proposal, draft data only.

    With a stored schedule, ``roadmap_schedule.build_schedule`` stores the
    rebuild under ``schedule_json["proposed"]`` and the stored schedule stays
    untouched (the service's own proposal rule of P6-21). Without a stored
    schedule, the same ``build_schedule`` is computed inside a rolled-back
    savepoint and the captured schedule is kept as an intel-state proposal so
    no schedule is applied before approval.
    """
    plan = _plan_or_raise(db, ctx.user_id, payload.plan_id)
    kwargs = _schedule_kwargs(payload)
    stored = _stored_schedule(plan)
    if stored is not None:
        schedule = roadmap_schedule.build_schedule(db, plan, **kwargs)
        proposal = schedule.get("proposed") if isinstance(schedule, dict) else None
        return {
            "plan_id": plan.id,
            "goal": plan.goal,
            "mode": payload.mode,
            "source": "roadmap_schedule_proposal",
            "proposal_stored": True,
            "has_changes": proposal is not None,
            "diff": (proposal or {}).get("diff"),
            "days": len((proposal or {}).get("days") or (stored.get("days") or [])),
            "fingerprint": (proposal or {}).get("fingerprint"),
        }
    savepoint = db.begin_nested()
    try:
        built = roadmap_schedule.build_schedule(db, plan, **kwargs)
    finally:
        if savepoint.is_active:
            savepoint.rollback()
    intel_state.put_state(
        db,
        ctx.user_id,
        STUDY_PROPOSAL_KIND,
        _proposal_key(plan.id),
        status="proposed",
        fingerprint=built.get("fingerprint"),
        payload={"schedule": built},
    )
    return {
        "plan_id": plan.id,
        "goal": plan.goal,
        "mode": payload.mode,
        "source": "intel_state_proposal",
        "proposal_stored": True,
        "has_changes": bool(built.get("days")),
        "days": len(built.get("days") or []),
        "fingerprint": built.get("fingerprint"),
    }


def verify_plan_propose_study(db, ctx, payload, result) -> dict:
    plan = _plan_or_raise(db, ctx.user_id, payload.plan_id)
    result = result or {}
    if result.get("source") == "roadmap_schedule_proposal":
        stored = _stored_schedule(plan) or {}
        has_proposed = isinstance(stored.get("proposed"), dict)
        expected = {"has_changes": bool(result.get("has_changes")), "proposal_present": bool(result.get("has_changes"))}
        observed = {"has_changes": has_proposed, "proposal_present": has_proposed}
        ok = observed == expected
        return verify_result(expected, observed, ok=ok)
    row = intel_state.get_state(db, ctx.user_id, STUDY_PROPOSAL_KIND, _proposal_key(plan.id))
    data = intel_state.payload_of(row) if row is not None else None
    days = len(((data or {}).get("schedule") or {}).get("days") or []) if isinstance(data, dict) else 0
    expected = {"status": "proposed", "days": result.get("days")}
    observed = {"status": row.status if row is not None else None, "days": days}
    return verify_result(expected, observed)


def handle_plan_accept_study(db, ctx, payload) -> dict:
    """``plan.accept_study`` (L2) — the existing ``roadmap_schedule.accept_proposal``."""
    plan = _plan_or_raise(db, ctx.user_id, payload.plan_id)
    snapshot = {"schedule_json": plan.schedule_json}
    stored = _stored_schedule(plan)
    if stored is None or not isinstance(stored.get("proposed"), dict):
        row = intel_state.get_state(db, ctx.user_id, STUDY_PROPOSAL_KIND, _proposal_key(plan.id))
        data = intel_state.payload_of(row) if row is not None else None
        if isinstance(data, dict) and isinstance(data.get("schedule"), dict):
            snapshot["intel_proposal"] = {
                "status": row.status,
                "fingerprint": row.fingerprint,
                "payload": data,
            }
            accepted = data["schedule"]
            plan.schedule_json = json.dumps(accepted)
            db.flush()
            intel_state.delete_state(db, ctx.user_id, STUDY_PROPOSAL_KIND, _proposal_key(plan.id))
            return {
                "plan_id": plan.id,
                "goal": plan.goal,
                "accepted_from": "intel_state_proposal",
                "days": len(accepted.get("days") or []),
                "tasks_scheduled": int((accepted.get("stats") or {}).get("tasks_scheduled") or 0),
                "_snapshot": snapshot,
            }
    accepted = roadmap_schedule.accept_proposal(db, plan)
    return {
        "plan_id": plan.id,
        "goal": plan.goal,
        "accepted_from": "roadmap_schedule_proposal",
        "days": len(accepted.get("days") or []),
        "tasks_scheduled": int((accepted.get("stats") or {}).get("tasks_scheduled") or 0),
        "_snapshot": snapshot,
    }


def verify_plan_accept_study(db, ctx, payload, result) -> dict:
    plan = _plan_or_raise(db, ctx.user_id, payload.plan_id)
    stored = _stored_schedule(plan)
    row = intel_state.get_state(db, ctx.user_id, STUDY_PROPOSAL_KIND, _proposal_key(plan.id))
    expected = {
        "has_schedule": True,
        "days": (result or {}).get("days"),
        "proposed_cleared": True,
        "intel_proposal_gone": True,
    }
    observed = {
        "has_schedule": stored is not None,
        "days": len((stored or {}).get("days") or []),
        "proposed_cleared": not isinstance((stored or {}).get("proposed"), dict),
        "intel_proposal_gone": row is None,
    }
    ok = observed == expected
    return verify_result(expected, observed, ok=ok)


def compensate_plan_accept_study(db, ctx, payload, result) -> dict:
    """Restore the plan's schedule JSON and any consumed intel-state proposal."""
    plan = _plan_or_raise(db, ctx.user_id, payload.plan_id)
    snap = (result or {}).get("_snapshot") or {}
    plan.schedule_json = snap.get("schedule_json")
    db.flush()
    restored_proposal = False
    intel = snap.get("intel_proposal")
    if isinstance(intel, dict) and isinstance(intel.get("payload"), dict):
        intel_state.put_state(
            db,
            ctx.user_id,
            STUDY_PROPOSAL_KIND,
            _proposal_key(plan.id),
            status=intel.get("status") or "proposed",
            fingerprint=intel.get("fingerprint"),
            payload=intel.get("payload"),
        )
        restored_proposal = True
    return {"plan_id": plan.id, "restored_schedule": True, "restored_intel_proposal": restored_proposal}


# ---------------------------------------------------------------------------
# Exam preparation
# ---------------------------------------------------------------------------


def _profile_for_subject(db, user_id: int, subject_id: int) -> SubjectProfile:
    profile = (
        db.query(SubjectProfile)
        .filter(
            SubjectProfile.user_id == user_id,
            SubjectProfile.curriculum_subject_id == subject_id,
            SubjectProfile.status == "confirmed",
        )
        .order_by(SubjectProfile.id.desc())
        .first()
    )
    if profile is None:
        raise LookupError(f"confirmed subject profile not found for subject: {subject_id}")
    return profile


def _exam_task_title(day: dict) -> str:
    """Same title ``plans.materialize_exam_tasks`` builds for one prep day."""
    topics = day.get("topics") or []
    return f"Exam prep ({topics[0] if topics else 'review'})"


def _exam_pairs(prep: dict) -> list[tuple[date, str]]:
    pairs = []
    for day in prep.get("daily_tasks") or []:
        try:
            due = datetime.strptime(str(day.get("date")), "%Y-%m-%d").date()
        except (ValueError, TypeError):
            continue
        pairs.append((due, _exam_task_title(day)))
    return pairs


def handle_exam_readiness(db, ctx, payload) -> dict:
    """``exam.readiness`` (L0) — ``exam_readiness.readiness_for_subject``."""
    return exam_readiness.readiness_for_subject(db, ctx.user_id, payload.subject_id)


def verify_exam_readiness(db, ctx, payload, result) -> dict:
    result = result or {}
    count = (
        db.query(Topic.id)
        .filter(Topic.user_id == ctx.user_id, Topic.subject_id == payload.subject_id)
        .count()
    )
    expected = {"subject_id": payload.subject_id, "topic_count": count}
    observed = {"subject_id": result.get("subject_id"), "topic_count": result.get("topic_count")}
    ok = observed == expected
    return verify_result(expected, observed, ok=ok)


def handle_exam_prep_draft(db, ctx, payload) -> dict:
    """``exam.prep_draft`` (L1) — ``plans.generate_exam_prep`` (returns draft data only)."""
    profile = _profile_for_subject(db, ctx.user_id, payload.subject_id)
    return plans.generate_exam_prep(db, ctx.user_id, profile, exam_id=payload.exam_id)


def verify_exam_prep_draft(db, ctx, payload, result) -> dict:
    result = result or {}
    days = list(result.get("daily_tasks") or [])
    date_ok = False
    try:
        date.fromisoformat(str(result.get("exam_date")))
        date_ok = True
    except (ValueError, TypeError):
        date_ok = False
    well_formed = all(isinstance(d.get("topics"), list) and d.get("date") for d in days)
    expected = {"exam_date_parsed": True, "days_well_formed": True, "days": len(days)}
    observed = {"exam_date_parsed": date_ok, "days_well_formed": well_formed, "days": len(days)}
    ok = date_ok and well_formed
    return verify_result(expected, observed, ok=ok)


def handle_exam_materialize_tasks(db, ctx, payload) -> dict:
    """``exam.materialize_tasks`` (L2) — ``plans.materialize_exam_tasks`` creates the task rows."""
    profile = _profile_for_subject(db, ctx.user_id, payload.subject_id)
    prep = plans.generate_exam_prep(db, ctx.user_id, profile, exam_id=payload.exam_id)
    pairs = _exam_pairs(prep)
    before: dict[tuple[date, str], int | None] = {}
    for due, title in pairs:
        row = (
            db.query(Task.id)
            .filter(Task.user_id == ctx.user_id, Task.due_date == due, Task.title == title)
            .first()
        )
        before[(due, title)] = row[0] if row else None
    created = plans.materialize_exam_tasks(db, ctx.user_id, profile, prep)
    db.flush()
    task_ids: list[int] = []
    created_ids: list[int] = []
    for due, title in pairs:
        row = (
            db.query(Task.id)
            .filter(Task.user_id == ctx.user_id, Task.due_date == due, Task.title == title)
            .order_by(Task.id.asc())
            .first()
        )
        if row is not None:
            task_ids.append(row[0])
            if before.get((due, title)) is None:
                created_ids.append(row[0])
    return {
        "subject_id": payload.subject_id,
        "exam_id": prep.get("exam_id"),
        "exam_title": prep.get("exam_title"),
        "exam_date": prep.get("exam_date"),
        "created": int(created),
        "task_ids": task_ids,
        "days": prep.get("daily_tasks") or [],
        "_snapshot": {
            "created_task_ids": created_ids,
            "pairs": [[due.isoformat(), title] for due, title in pairs],
        },
    }


def verify_exam_materialize_tasks(db, ctx, payload, result) -> dict:
    result = result or {}
    pairs = [tuple(p) for p in ((result.get("_snapshot") or {}).get("pairs") or [])]
    found = 0
    for due_s, title in pairs:
        due = date.fromisoformat(str(due_s))
        row = (
            db.query(Task.id)
            .filter(Task.user_id == ctx.user_id, Task.due_date == due, Task.title == title)
            .first()
        )
        if row is not None:
            found += 1
    expected = {"tasks_present": len(pairs), "pairs": len(pairs)}
    observed = {"tasks_present": found, "pairs": len(pairs)}
    ok = found == len(pairs) and len(pairs) == len(result.get("days") or [])
    return verify_result(expected, observed, ok=ok)


def compensate_exam_materialize_tasks(db, ctx, payload, result) -> dict:
    """Delete only the task rows this call created (pre-existing rows stay)."""
    created_ids = list(((result or {}).get("_snapshot") or {}).get("created_task_ids") or [])
    deleted: list[int] = []
    if created_ids:
        for row in (
            db.query(Task)
            .filter(Task.user_id == ctx.user_id, Task.id.in_(created_ids))
            .all()
        ):
            deleted.append(row.id)
            db.delete(row)
        db.flush()
    return {"deleted_task_ids": sorted(deleted)}


def handle_exam_progress(db, ctx, payload) -> dict:
    """``exam.progress`` (L0) — completion and gaps, re-read from task rows and readiness."""
    profile = _profile_for_subject(db, ctx.user_id, payload.subject_id)
    prep = plans.generate_exam_prep(db, ctx.user_id, profile, exam_id=payload.exam_id)
    readiness = exam_readiness.readiness_for_subject(db, ctx.user_id, payload.subject_id)
    days: list[dict] = []
    completed = 0
    for day in prep.get("daily_tasks") or []:
        due = datetime.strptime(str(day.get("date")), "%Y-%m-%d").date()
        title = _exam_task_title(day)
        row = (
            db.query(Task)
            .filter(Task.user_id == ctx.user_id, Task.due_date == due, Task.title == title)
            .order_by(Task.id.asc())
            .first()
        )
        done = bool(row is not None and (row.status or "").strip() in DONE_STATUSES)
        completed += 1 if done else 0
        days.append(
            {
                "date": due.isoformat(),
                "title": title,
                "topics": day.get("topics") or [],
                "task_id": row.id if row is not None else None,
                "status": row.status if row is not None else None,
                "completed": done,
            }
        )
    buckets = readiness.get("buckets") or {}
    gaps = {
        bucket: [t.get("topic_id") for t in buckets.get(bucket, [])]
        for bucket in ("weak", "insufficient_evidence", "prerequisite_gaps")
    }
    return {
        "subject_id": payload.subject_id,
        "exam_id": prep.get("exam_id"),
        "exam_date": prep.get("exam_date"),
        "days": days,
        "completed": completed,
        "total": len(days),
        "gaps": gaps,
        "readiness_confidence": readiness.get("confidence"),
        "data_limitations": readiness.get("data_limitations") or [],
    }


def verify_exam_progress(db, ctx, payload, result) -> dict:
    result = result or {}
    completed = 0
    total = 0
    for day in result.get("days") or []:
        total += 1
        try:
            due = date.fromisoformat(str(day.get("date")))
        except (ValueError, TypeError):
            continue
        row = (
            db.query(Task)
            .filter(Task.user_id == ctx.user_id, Task.due_date == due, Task.title == day.get("title"))
            .order_by(Task.id.asc())
            .first()
        )
        if row is not None and (row.status or "").strip() in DONE_STATUSES:
            completed += 1
    expected = {"completed": completed, "total": total}
    observed = {"completed": result.get("completed"), "total": result.get("total")}
    ok = observed == expected
    return verify_result(expected, observed, ok=ok)

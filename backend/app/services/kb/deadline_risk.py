"""Academic risk and deadline prediction (P8-04). Deterministic; no model call.

Every item separates two things:

- ``evidence``: observed facts (dates, counts, statuses), always present.
- ``prediction``: set only for ``prep_gap`` and ``unrealistic_schedule``, labelled
  ``estimate`` with the method it came from. Other kinds are facts only.

Dismissals and corrections are stored in ``intel_states`` (kind ``risk``). They
never change an Assignment, Exam or Task row. A dismissal is suppressed only
while the evidence fingerprint is unchanged and the reappearance time has not
passed. A correction is read by the next assessment.

Items for a rule that is not in ``GATED_KINDS`` are shown as ``watch``, not
``risk`` (owner decision 7). ``tests/test_p8_risk.py`` measures recall and
false-positive rate on the labelled set and checks that membership.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Literal

from pydantic import BaseModel
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.config import settings
from app.models import Assignment, Course, CurriculumSubject, DailyScheduleItem, Exam
from app.models.kb.intel_state import IntelState
from app.schemas.intel import (
    IntelStateResult,
    Prediction,
    RiskFact,
    RiskFactor,
    RiskItem,
    RiskList,
)
from app.services import day_plan
from app.services.kb import forecast, learner_state, plan_feasibility, revision, utcnow
from app.services.kb import intel_state as intel
from app.services.kb.mastery_policy import MASTERY_METHOD, confidence_for

RISK_KIND = "risk"
CORRECT_PREFIX = "correct:"
KIND_ORDER = ("deadline_overdue", "deadline_approaching", "prep_gap", "unrealistic_schedule", "revision_needed")
PREDICTION_KINDS = frozenset({"prep_gap", "unrealistic_schedule"})
# Rules that met the gate on the labelled set (tests/test_p8_risk.py). Any other kind is shown as watch.
GATED_KINDS: frozenset[str] = frozenset(KIND_ORDER)
UNREALISTIC_METHOD = "plan-feasibility-v1"
# Labels whose value is a pure day count. They change every day without any new evidence, so they
# are left out of the fingerprint. Otherwise a dismissal would lapse at midnight.
VOLATILE_LABELS = frozenset({"Days remaining", "Days overdue", "Days until exam", "Days overdue for review"})
# Owner day window for free time (planner's window, day_plan._DAY_START / _DAY_END).
_WINDOW = (day_plan._DAY_START, day_plan._DAY_END)


class RiskItemOut(RiskItem):
    """RiskItem plus the tier. Local adapter: the shared schema has no tier field yet (see the log)."""

    tier: Literal["risk", "watch"]


class RiskListOut(RiskList):
    items: list[RiskItemOut]


class RiskCorrectionResult(BaseModel):
    saved: bool
    status: Literal["active", "no_longer_flagged"]
    item: RiskItemOut | None


@dataclass
class _Draft:
    kind: str
    target: str
    title: str
    facts: list[RiskFact]
    factors: list[RiskFactor]
    prediction: Prediction | None
    confidence: float
    freshness: str
    until: datetime | None  # a dismissal stops suppressing at this time (None: until facts change)
    insufficient: bool = False


@dataclass
class _Assessed:
    item: RiskItemOut
    fingerprint: str
    until: datetime | None
    suppressed: bool


def _item_id(kind: str, target: str) -> str:
    return f"risk:{kind}:{target}"


def _freshness(as_of: datetime | None, now: datetime) -> str:
    if as_of is None:
        return "unknown"
    return "fresh" if as_of >= now - timedelta(days=settings.KB_INTEL_STALE_DAYS) else "stale"


def _minutes(range_text: str) -> int:
    """'HH:MM-HH:MM' to minutes; 0 when the text is malformed (the row is then not counted)."""
    try:
        start, end = range_text.split("-")
        s = time.fromisoformat(start.strip())
        e = time.fromisoformat(end.strip())
    except (ValueError, AttributeError):
        return 0
    return max(0, e.hour * 60 + e.minute - (s.hour * 60 + s.minute))


def _fact(label: str, value: object, source: str) -> RiskFact:
    return RiskFact(label=label, value=str(value), source=source)


def _factor(name: str, value: object, source: str) -> RiskFactor:
    # Every factor contributes. No weighting scheme is validated, so all weights are 1.0.
    return RiskFactor(name=name, value=value, source=source, weight=1.0)


def _corrections(db: Session, user_id: int) -> dict[str, dict]:
    """Stored user corrections keyed by target (``assignment:12``)."""
    rows = (
        db.query(IntelState)
        .filter(IntelState.user_id == user_id, IntelState.kind == RISK_KIND, IntelState.item_key.startswith(CORRECT_PREFIX))
        .all()
    )
    return {row.item_key[len(CORRECT_PREFIX):]: intel.payload_of(row) or {} for row in rows}


def _open_assignments(db: Session, user_id: int) -> list[Assignment]:
    course_ids = [c.id for c in db.query(Course.id).filter(Course.user_id == user_id).all()]
    if not course_ids:
        return []
    return (
        db.query(Assignment)
        .filter(
            Assignment.course_id.in_(course_ids),
            or_(Assignment.status.is_(None), Assignment.status != "Completed"),
        )
        .order_by(Assignment.due_date, Assignment.id)
        .all()
    )


def _effective_due(a: Assignment, fix: dict) -> date:
    """The user's corrected due date when one is stored; the row's own date otherwise."""
    return date.fromisoformat(fix["due_date"]) if fix.get("due_date") else a.due_date


def _deadline_drafts(db: Session, user_id: int, today: date, corr: dict[str, dict]) -> list[_Draft]:
    drafts: list[_Draft] = []
    for a in _open_assignments(db, user_id):
        target = f"assignment:{a.id}"
        source = f"assignments:{a.id}"
        fix = corr.get(target, {})
        due = _effective_due(a, fix)
        days = (due - today).days
        if days > settings.KB_INTEL_DEADLINE_WINDOW_DAYS:
            continue
        facts = [
            _fact("Assignment", a.title, source),
            _fact("Due date", due.isoformat(), source),
            _fact("Status", a.status or "not set", source),
        ]
        note = fix.get("note")
        if note or fix.get("due_date"):
            facts.append(_fact("Your correction", note or f"due date {due.isoformat()}", f"intel_states:risk:{CORRECT_PREFIX}{target}"))
        if days < 0:
            drafts.append(_Draft(
                kind="deadline_overdue", target=target, title=f"Overdue: {a.title}",
                facts=facts + [_fact("Days overdue", -days, source)],
                factors=[_factor("days_overdue", -days, source)],
                prediction=None, confidence=1.0, freshness="unknown", until=None,
            ))
        else:
            drafts.append(_Draft(
                kind="deadline_approaching", target=target, title=f"Due in {days} day(s): {a.title}",
                facts=facts + [_fact("Days remaining", days, source)],
                factors=[_factor("days_remaining", days, source)],
                prediction=None, confidence=1.0, freshness="unknown",
                until=datetime.combine(due + timedelta(days=1), time.min),
            ))
    return drafts


def _unrealistic_drafts(db: Session, user_id: int, today: date, corr: dict[str, dict]) -> list[_Draft]:
    """Planned time before a deadline is below the estimated need. Needs a time estimate and a plan."""
    drafts: list[_Draft] = []
    for a in _open_assignments(db, user_id):
        if a.time_estimate is None:
            continue  # no estimate recorded: nothing to compare, and none is invented here
        target = f"assignment:{a.id}"
        source = f"assignments:{a.id}"
        due = _effective_due(a, corr.get(target, {}))
        days = (due - today).days
        if days < 0 or days > settings.KB_INTEL_PREP_WINDOW_DAYS:
            continue
        rows = (
            db.query(DailyScheduleItem)
            .filter(
                DailyScheduleItem.user_id == user_id,
                DailyScheduleItem.source_type == "assignment",
                DailyScheduleItem.source_id == a.id,
                DailyScheduleItem.date >= today,
                DailyScheduleItem.date <= due,
            )
            .all()
        )
        planned_rows = [r for r in rows if not r.done]
        if not planned_rows:
            continue  # no schedule exists for this item, so there is nothing to judge
        done_min = sum(_minutes(r.time_range) for r in rows if r.done)
        planned = sum(_minutes(r.time_range) for r in planned_rows)
        need = max(0, int(a.time_estimate) - done_min)
        if planned >= need:
            continue
        free = 0
        for offset in range(days + 1):
            day = today + timedelta(days=offset)
            busy = day_plan._busy_intervals(db, user_id, day)
            free += plan_feasibility.assess(window=_WINDOW, fixed=[(s, e, "busy") for s, e in busy], placed=[], unscheduled=[])["available_minutes"]
        row_ids = ",".join(str(r.id) for r in planned_rows)
        facts = [
            _fact("Assignment", a.title, source),
            _fact("Due date", due.isoformat(), source),
            _fact("Estimated remaining work (min)", need, source),
            _fact("Planned before the due date (min)", planned, f"daily_schedule_items:{row_ids}"),
            _fact("Free time before the due date, timetable only (min)", free, source),
        ]
        drafts.append(_Draft(
            kind="unrealistic_schedule", target=target, title=f"Schedule may not cover: {a.title}",
            facts=facts,
            factors=[_factor("planned_minutes", planned, source), _factor("estimated_minutes", need, source)],
            prediction=Prediction(
                statement=(
                    f"The current schedule has {planned} min planned before {due.isoformat()}; "
                    f"the estimate of remaining work is {need} min."
                ),
                method_id=UNREALISTIC_METHOD,
            ),
            confidence=confidence_for(len(planned_rows)), freshness="unknown",
            until=datetime.combine(due + timedelta(days=1), time.min),
        ))
    return drafts


def _prep_drafts(db: Session, user_id: int, today: date, now: datetime) -> list[_Draft]:
    """Exam within the prep window, judged from the Phase 6 readiness of its subject."""
    horizon = today + timedelta(days=settings.KB_INTEL_PREP_WINDOW_DAYS)
    rows = (
        db.query(Exam, Course.curriculum_subject_id)
        .join(Course, Course.id == Exam.course_id)
        .filter(
            Course.user_id == user_id,
            Course.curriculum_subject_id.isnot(None),
            Exam.date >= today,
            Exam.date <= horizon,
        )
        .order_by(Exam.date, Exam.id)
        .all()
    )
    nearest: dict[int, Exam] = {}
    for exam, subject_id in rows:
        nearest.setdefault(subject_id, exam)  # ordered by date: first hit is the nearest exam
    if not nearest:
        return []
    states_by_subject = learner_state.user_states(db, user_id)
    drafts: list[_Draft] = []
    for subject_id, exam in nearest.items():
        traj = forecast.trajectory(db, user_id, subject_id)  # read-only; check_at_risk would write a notification
        subject_name = db.query(CurriculumSubject.name).filter(CurriculumSubject.id == subject_id).scalar() or f"subject {subject_id}"
        target = f"subject:{subject_id}"
        source = f"exams:{exam.id}"
        days = (exam.date - today).days
        below = sum(1 for s in states_by_subject.get(subject_id, []) if s["state"] in ("learning", "developing"))
        facts = [
            _fact("Exam", f"{exam.title} on {exam.date.isoformat()}", source),
            _fact("Days until exam", days, source),
            _fact("Observed study results", sum(p["events"] for p in traj["points"]), f"learning_events (subject {subject_id})"),
            _fact("Topics below proficient (Phase 6 gate)", below, f"learner_state ({MASTERY_METHOD})"),
        ]
        until = datetime.combine(exam.date + timedelta(days=1), time.min)
        if traj["series_points"] == 0:
            drafts.append(_Draft(
                kind="prep_gap", target=target,
                title=f"Exam in {days} day(s): not enough study evidence to judge {subject_name}",
                facts=facts, factors=[_factor("observed_results", 0, source)],
                prediction=None, confidence=0.0, freshness="unknown", until=until, insufficient=True,
            ))
            continue
        if traj["readiness"] >= traj["risk_threshold"]:
            continue
        last = datetime.combine(date.fromisoformat(traj["points"][-1]["date"]), time.min)
        facts.append(_fact("Readiness estimate", f"{traj['readiness']:.0%}", f"forecast ({traj['model']})"))
        facts.append(_fact("Readiness threshold", f"{traj['risk_threshold']:.0%}", "config KB_FORECAST_RISK_THRESHOLD"))
        drafts.append(_Draft(
            kind="prep_gap", target=target,
            title=f"Preparation for {subject_name}: readiness estimate is below the threshold",
            facts=facts,
            factors=[_factor("readiness_estimate", traj["readiness"], source)],
            prediction=Prediction(
                statement=(
                    f"Estimated readiness {traj['readiness']:.0%} is below the "
                    f"{traj['risk_threshold']:.0%} threshold, {days} day(s) before the exam."
                ),
                method_id=f"forecast-{traj['model']}-readiness",
            ),
            confidence=confidence_for(sum(p["events"] for p in traj["points"])),
            freshness=_freshness(last, now),
            until=until,
        ))
    return drafts


def _revision_drafts(db: Session, user_id: int, today: date) -> list[_Draft]:
    drafts: list[_Draft] = []
    for item in revision.due_reviews(db, user_id, today):
        source = f"revision_schedule:{item['schedule_id']}"
        drafts.append(_Draft(
            kind="revision_needed", target=f"topic:{item['topic_id']}",
            title=f"Revision due: {item['topic_name']}",
            facts=[
                _fact("Topic", item["topic_name"], f"topics:{item['topic_id']}"),
                _fact("Review due", item["due_date"], source),
                _fact("Days overdue for review", item["overdue_days"], source),
            ],
            factors=[_factor("overdue_days", item["overdue_days"], source)],
            prediction=None, confidence=1.0, freshness="unknown", until=None,
        ))
    return drafts


def _fingerprint_basis(draft: _Draft) -> dict:
    stable = [[f.label, f.value] for f in draft.facts if f.label not in VOLATILE_LABELS]
    return {"kind": draft.kind, "target": draft.target, "facts": stable}


def _assess(db: Session, user_id: int, *, today: date | None = None, now: datetime | None = None) -> list[_Assessed]:
    today = today or date.today()
    now = now or utcnow()
    corr = _corrections(db, user_id)
    drafts = (
        _deadline_drafts(db, user_id, today, corr)
        + _unrealistic_drafts(db, user_id, today, corr)
        + _prep_drafts(db, user_id, today, now)
        + _revision_drafts(db, user_id, today)
    )
    out: list[_Assessed] = []
    for d in drafts:
        item_id = _item_id(d.kind, d.target)
        fp = intel.fingerprint(_fingerprint_basis(d))
        row = intel.get_state(db, user_id, RISK_KIND, item_id)
        suppressed = bool(
            row is not None
            and row.status == "dismissed"
            and row.fingerprint == fp
            and (row.reevaluate_after is None or now < row.reevaluate_after)
        )
        tier = "risk" if d.kind in GATED_KINDS and not d.insufficient else "watch"
        item = RiskItemOut(
            id=item_id, kind=d.kind, target=d.target, title=d.title,
            factors=d.factors, evidence=d.facts, prediction=d.prediction,
            confidence=max(0.0, min(1.0, d.confidence)), freshness=d.freshness,
            corrected=d.target in corr, tier=tier,
        )
        out.append(_Assessed(item=item, fingerprint=fp, until=d.until, suppressed=suppressed))
    out.sort(key=lambda a: (KIND_ORDER.index(a.item.kind), a.item.target))
    return out


def list_risks(db: Session, user_id: int, *, today: date | None = None, now: datetime | None = None) -> RiskListOut:
    """Risks not suppressed by a dismissal. Read-only."""
    shown = [a.item for a in _assess(db, user_id, today=today, now=now) if not a.suppressed]
    return RiskListOut(items=shown, total=len(shown), as_of=(now or utcnow()))


def _find(db: Session, user_id: int, item_id: str, *, today: date | None, now: datetime | None) -> _Assessed | None:
    for a in _assess(db, user_id, today=today, now=now):
        if a.item.id == item_id:
            return a
    return None


def dismiss(db: Session, user_id: int, item_id: str, *, today: date | None = None, now: datetime | None = None) -> IntelStateResult:
    """Suppress one risk until its evidence changes or its target date has passed. Writes intel_states only."""
    found = _find(db, user_id, item_id, today=today, now=now)
    if found is None:
        raise LookupError(item_id)
    row = intel.put_state(
        db, user_id, RISK_KIND, item_id,
        status="dismissed", fingerprint=found.fingerprint, reevaluate_after=found.until,
    )
    return IntelStateResult(
        kind=RISK_KIND, item_key=item_id, status=row.status,
        fingerprint=row.fingerprint, reevaluate_after=row.reevaluate_after,
    )


def correct(
    db: Session,
    user_id: int,
    item_id: str,
    *,
    note: str | None,
    due_date: date | None,
    today: date | None = None,
    now: datetime | None = None,
) -> RiskCorrectionResult:
    """Store the user's correction for the target. The next assessment uses it. Source rows are not touched."""
    found = _find(db, user_id, item_id, today=today, now=now)
    if found is None:
        raise LookupError(item_id)
    target = found.item.target
    if due_date is not None and not target.startswith("assignment:"):
        raise ValueError("due_date applies to assignments only")
    intel.put_state(
        db, user_id, RISK_KIND, f"{CORRECT_PREFIX}{target}",
        status="corrected", fingerprint=None,
        payload={"note": note, "due_date": due_date.isoformat() if due_date else None},
    )
    after = _find(db, user_id, item_id, today=today, now=now)
    if after is None:
        # The corrected facts no longer trigger this rule. The correction stays stored.
        return RiskCorrectionResult(saved=True, status="no_longer_flagged", item=None)
    return RiskCorrectionResult(saved=True, status="active", item=after.item)


__all__ = [
    "GATED_KINDS",
    "KIND_ORDER",
    "PREDICTION_KINDS",
    "RiskItemOut",
    "RiskListOut",
    "RiskCorrectionResult",
    "list_risks",
    "dismiss",
    "correct",
]

"""Labelled academic-risk scenarios for the P8-04 gate (owner decision 7) and P8-09.

Forty synthetic scenarios, one user each: 20 with one expected risk (four per
rule) and 20 with none. The negatives include near misses and one "not enough
evidence" case, which must be watch and never risk. Rows are created by the
helpers below; no real data is read. The labels are written by the W-D worker
from the rule definitions and still need owner review (owner decision 16).

Use from a test:

    results = run_labelled_set(client, db_session)
    metrics = summarise(results)

``tests/test_p8_risk.py`` asserts the gate. W-I may import this module.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Callable

from app.models import Assignment, Course, DailyScheduleItem, Exam, LearningEvent, Topic
from app.models.kb.revision_schedule import RevisionSchedule
from app.services.kb import deadline_risk
from app.services.security import decode_bearer_token

RECALL_GATE = 0.80  # owner decision 7
FPR_GATE = 0.20  # owner decision 7
AUTH = "Authorization"

SYLLABUS = """\
# Data Structures

## Unit 1: Foundations
- Arrays
- Linked lists
"""


@dataclass
class Ctx:
    db: object
    uid: int
    subject_id: int
    topic_id: int
    course_id: int
    today: date
    token: str = ""

    def assignment(self, title: str, due_offset: int, status: str = "Not started", time_estimate: int | None = None) -> int:
        row = Assignment(
            course_id=self.course_id, title=title, due_date=self.today + timedelta(days=due_offset),
            status=status, time_estimate=time_estimate,
        )
        self.db.add(row)
        self.db.flush()
        return row.id

    def exam(self, offset: int, title: str = "Final exam") -> int:
        row = Exam(course_id=self.course_id, title=title, date=self.today + timedelta(days=offset))
        self.db.add(row)
        self.db.flush()
        return row.id

    def quiz_results(self, values: list[float]) -> None:
        """One quiz result per day, the most recent first ago = 1, 2, ..."""
        now = datetime.now()
        for days_ago, value in enumerate(values, start=1):
            self.db.add(LearningEvent(
                user_id=self.uid, topic_id=self.topic_id, event_type="quiz", value=value,
                created_at=now - timedelta(days=days_ago),
            ))
        self.db.flush()

    def planned(self, assignment_id: int, offset: int, minutes: int) -> None:
        """A planner row for the assignment, starting 09:00 on the day, undone."""
        start = 9 * 60
        end = start + minutes
        self.db.add(DailyScheduleItem(
            user_id=self.uid, date=self.today + timedelta(days=offset),
            time_range=f"{start // 60:02d}:{start % 60:02d}-{end // 60:02d}:{end % 60:02d}",
            activity="Work on assignment", category="Study Time",
            source_type="assignment", source_id=assignment_id, done=False, locked=False,
        ))
        self.db.flush()

    def revision(self, due_offset: int) -> None:
        self.db.add(RevisionSchedule(
            user_id=self.uid, topic_id=self.topic_id, interval_days=1, ease=2.5, repetitions=1,
            due_date=datetime.combine(self.today + timedelta(days=due_offset), datetime.min.time()),
        ))
        self.db.flush()


def _signup(client, n: int) -> str:
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Risk", "username": f"risk{n}", "email": f"risk{n}@test.com",
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _confirmed_subject(client, token: str) -> int:
    headers = {AUTH: f"Bearer {token}"}
    r = client.post("/api/subjects/import", json={"text": SYLLABUS}, headers=headers)
    profile = r.json()["profile"]
    profile = client.post(f"/api/subjects/{profile['id']}/confirm", json={}, headers=headers).json()["profile"]
    client.post(f"/api/subjects/{profile['id']}/topics/generate", headers=headers)
    return profile["curriculum_subject_id"]


def new_ctx(client, db, n: int) -> Ctx:
    """A fresh user with one confirmed subject, one topic and one course, on the real clock."""
    token = _signup(client, n)
    uid = decode_bearer_token(token)["user_id"]
    subject_id = _confirmed_subject(client, token)
    topic = db.query(Topic).filter(Topic.user_id == uid, Topic.subject_id == subject_id).order_by(Topic.id).first()
    course = Course(user_id=uid, title=f"Course {n}", curriculum_subject_id=subject_id)
    db.add(course)
    db.flush()
    return Ctx(
        db=db, uid=uid, subject_id=subject_id, topic_id=topic.id, course_id=course.id,
        today=date.today(), token=token,
    )


@dataclass(frozen=True)
class Scenario:
    name: str
    family: str  # the rule under test, or "none" for a negative
    expected: frozenset[str]
    seed: Callable[[Ctx], None] = field(compare=False)


def _s(name: str, family: str, seed: Callable[[Ctx], None]) -> Scenario:
    expected = frozenset({family}) if family != "none" else frozenset()
    return Scenario(name=name, family=family, expected=expected, seed=seed)


def _approaching(days: int):
    return lambda c: c.assignment("Lab report", days)


def _overdue(days: int):
    return lambda c: c.assignment("Problem set", -days)


def _prep(offset: int, values: list[float]):
    def seed(c: Ctx) -> None:
        c.exam(offset)
        c.quiz_results(values)
    return seed


def _unrealistic(due: int, estimate: int, planned_min: int):
    def seed(c: Ctx) -> None:
        a = c.assignment("Design write-up", due, time_estimate=estimate)
        c.planned(a, 0, planned_min)
    return seed


def _revision(due_offset: int):
    return lambda c: c.revision(due_offset)


def _none(_c: Ctx) -> None:
    return None


SCENARIOS: list[Scenario] = [
    # Positives: one expected risk each.
    _s("approaching-0d", "deadline_approaching", _approaching(0)),
    _s("approaching-1d", "deadline_approaching", _approaching(1)),
    _s("approaching-2d", "deadline_approaching", _approaching(2)),
    _s("approaching-3d", "deadline_approaching", _approaching(3)),
    _s("overdue-1d", "deadline_overdue", _overdue(1)),
    _s("overdue-2d", "deadline_overdue", _overdue(2)),
    _s("overdue-5d", "deadline_overdue", _overdue(5)),
    _s("overdue-9d", "deadline_overdue", _overdue(9)),
    _s("prep-low-3d", "prep_gap", _prep(3, [0.10, 0.15, 0.20, 0.20])),
    _s("prep-low-7d", "prep_gap", _prep(7, [0.20, 0.20, 0.20, 0.20])),
    _s("prep-low-10d", "prep_gap", _prep(10, [0.30, 0.30, 0.30, 0.30, 0.30])),
    _s("prep-low-12d", "prep_gap", _prep(12, [0.25, 0.25, 0.25, 0.25])),
    _s("unreal-4d", "unrealistic_schedule", _unrealistic(4, 180, 45)),
    _s("unreal-5d", "unrealistic_schedule", _unrealistic(5, 300, 30)),
    _s("unreal-7d", "unrealistic_schedule", _unrealistic(7, 240, 60)),
    _s("unreal-10d", "unrealistic_schedule", _unrealistic(10, 600, 120)),
    _s("revision-2d-ago", "revision_needed", _revision(-2)),
    _s("revision-1d-ago", "revision_needed", _revision(-1)),
    _s("revision-3d-ago", "revision_needed", _revision(-3)),
    _s("revision-7d-ago", "revision_needed", _revision(-7)),
    # Negatives: no risk expected. Near misses and one "not enough evidence" case.
    _s("neg-approaching-8d", "none", _approaching(8)),
    _s("neg-approaching-15d", "none", _approaching(15)),
    _s("neg-due-soon-completed", "none", lambda c: c.assignment("Lab report", 2, status="Completed")),
    _s("neg-overdue-completed-4d", "none", lambda c: c.assignment("Problem set", -4, status="Completed")),
    _s("neg-overdue-completed-8d", "none", lambda c: c.assignment("Problem set", -8, status="Completed")),
    _s("neg-due-in-20d", "none", lambda c: c.assignment("Essay", 20)),
    _s("neg-no-assignments", "none", _none),
    _s("neg-prep-strong", "none", _prep(7, [0.95, 0.95, 0.95, 0.95])),
    _s("neg-prep-far-exam", "none", _prep(20, [0.20, 0.20, 0.20, 0.20])),
    _s("neg-prep-no-exam", "none", lambda c: c.quiz_results([0.20, 0.20, 0.20, 0.20])),
    _s("neg-prep-no-evidence", "none", lambda c: c.exam(7)),  # watch, never risk
    _s("neg-unreal-enough-plan", "none", _unrealistic(5, 300, 400)),
    _s("neg-unreal-no-estimate", "none", lambda c: c.planned(c.assignment("Design write-up", 5), 0, 30)),
    _s("neg-unreal-no-plan", "none", lambda c: c.assignment("Design write-up", 5, time_estimate=300)),
    _s("neg-unreal-far", "none", _unrealistic(20, 300, 30)),
    _s("neg-revision-tomorrow", "none", _revision(1)),
    _s("neg-revision-7d-ahead", "none", _revision(7)),
    _s("neg-revision-none", "none", _none),
    _s("neg-revision-week", "none", _revision(5)),
    _s("neg-revision-14d-ahead", "none", _revision(14)),
]


@dataclass
class Result:
    name: str
    expected: frozenset[str]
    predicted_risk: frozenset[str]  # kinds shown with tier "risk"
    predicted_watch: frozenset[str]  # kinds shown with tier "watch"
    items: list  # every RiskItemOut produced, for wording and evidence checks


def run_labelled_set(client, db, today: date | None = None) -> list[Result]:
    """Seed each scenario into its own user, run the assessment, and collect what each one shows."""
    results: list[Result] = []
    for n, sc in enumerate(SCENARIOS):
        ctx = new_ctx(client, db, n)
        sc.seed(ctx)
        db.commit()
        listed = deadline_risk._assess(db, ctx.uid, today=today or date.today())
        items = [a.item for a in listed]
        results.append(Result(
            name=sc.name,
            expected=sc.expected,
            predicted_risk=frozenset(i.kind for i in items if i.tier == "risk"),
            predicted_watch=frozenset(i.kind for i in items if i.tier == "watch"),
            items=items,
        ))
    return results


def summarise(results: list[Result], kinds: tuple[str, ...]) -> dict:
    """Per-kind and overall recall and false-positive rate (a kind counts only when shown as risk)."""
    out: dict = {"per_kind": {}}
    for kind in kinds:
        tp = sum(1 for r in results if kind in r.expected and kind in r.predicted_risk)
        fn = sum(1 for r in results if kind in r.expected and kind not in r.predicted_risk)
        fp = sum(1 for r in results if kind not in r.expected and kind in r.predicted_risk)
        tn = sum(1 for r in results if kind not in r.expected and kind not in r.predicted_risk)
        out["per_kind"][kind] = {
            "tp": tp, "fn": fn, "fp": fp, "tn": tn,
            "recall": tp / (tp + fn) if tp + fn else 0.0,
            "fpr": fp / (fp + tn) if fp + tn else 0.0,
        }
    at_risk = [r for r in results if r.expected]
    not_at_risk = [r for r in results if not r.expected]
    out["overall"] = {
        "at_risk_total": len(at_risk),
        "not_at_risk_total": len(not_at_risk),
        "recall": sum(1 for r in at_risk if r.predicted_risk) / len(at_risk) if at_risk else 0.0,
        "fpr": sum(1 for r in not_at_risk if r.predicted_risk) / len(not_at_risk) if not_at_risk else 0.0,
    }
    return out


def passes_gate(recall: float, fpr: float) -> bool:
    return recall >= RECALL_GATE and fpr <= FPR_GATE

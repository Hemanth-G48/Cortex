"""Phase 6 P6-00 — seeded synthetic learner histories (mission 6.10).

Synthetic data only. The fixture user is ``SYNTHETIC_USER``; no real student
data is read, copied or referenced. Nothing here opens ``student_os.db``.

EXPECTED OUTCOMES ARE WRITTEN BEFORE ANY ENGINE CODE EXISTS.
``expected.json`` (the expected-outcome table) was derived from the spec, not
from program output, before the learner-state engine (P6-B onward) was written:
  - LEARNER_STATE_ARCHITECTURE.md §5 (estimator formula, proposed, unvalidated);
  - §5 state table and the D2 gates (n_raw >= 3, n_days >= 2; Learning < 0.40;
    Developing 0.40-0.60; Proficient 0.60-0.80; Strong >= 0.80 with confidence
    >= 0.60);
  - the source, difficulty and recency weights of §5 (mock/quiz 1.0, server
    practice 0.7, E 0.8 / M 1.0 / H 1.2, recency 0.5 ** (age_days / 60));
  - mission ground rule 3 (no time-based decay of mastery).
Where the owner has not decided (IMPLEMENTATION_PLAN.md §14), the recommended
default is applied and labelled "default applied by the orchestrator, owner not
yet decided". Expected values are not to be changed to match output. A mismatch
means the code is investigated.

Evidence model used by the generator (current schema only; no new columns):
  ``mock``             MockTestAttempt item. Answered correct/wrong, or unanswered
                       (answer null), which counts as wrong (H1). Weight 1.0.
  ``quiz``             LearningEvent ``quiz`` with value 1.0 / 0.0 per item. Weight 1.0.
  ``practice``         PracticeInteraction status ``answered`` (server graded). Weight 0.7.
  ``pending_practice`` PracticeInteraction status ``pending`` (served, never answered).
                       Writes no evidence (D6).
  revision grades      LearningEvent ``revision`` (value grade/5) plus RevisionSchedule.
                       Self-report: not observed evidence (D3).
  study minutes        LearningEvent ``study`` (value minutes). Activity only.
Exam dates and availability slots are scenario metadata (not stored rows) because
the P6-00 table list is LearningEvent, PracticeInteraction, RevisionSchedule and
MockTestAttempt.

Timestamps are explicit everywhere (no server defaults), so the same seed gives
byte-identical rows. Time of day comes from ``random.Random(f"{seed}:{scenario}")``;
ages in whole days from ``AS_OF`` do not depend on the seed.
"""

from __future__ import annotations

import hashlib
import json
import random
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Optional

AS_OF = date(2026, 12, 1)
SCAFFOLD_AT = datetime(2026, 12, 1, 8, 0)
DEFAULT_SEED = 6100

SYNTHETIC_USER = {
    "name": "Synthetic Learner",
    "username": "synthetic-learner",
    "email": "synthetic.learner@example.invalid",
}

# Insert order respects foreign keys.
TABLE_ORDER = (
    "institutions",
    "curriculum_courses",
    "curriculum_subjects",
    "users",
    "topics",
    "topic_dependencies",
    "practice_questions",
    "practice_interactions",
    "learning_events",
    "revision_schedule",
    "mock_tests",
    "mock_test_attempts",
)

OBSERVED_SOURCES = ("mock", "quiz", "practice")


@dataclass(frozen=True)
class Item:
    """One served item. ``age`` = whole days before AS_OF."""

    age: int
    source: str
    tier: Optional[str]
    correct: Optional[bool]  # None = unanswered (mock: wrong; pending_practice: no evidence)


@dataclass(frozen=True)
class Grade:
    age: int
    grade: int  # 1-5, self-rated revision


@dataclass(frozen=True)
class Minutes:
    age: int
    minutes: int


@dataclass(frozen=True)
class TopicSpec:
    key: str
    name: str
    items: tuple = ()
    grades: tuple = ()
    minutes: tuple = ()


@dataclass(frozen=True)
class Scenario:
    id: str
    title: str
    mission_item: str
    topics: tuple
    edges: tuple = ()  # (prereq_key, postreq_key)
    exam: Optional[dict] = None  # metadata only, not stored
    slots: tuple = ()  # explicit availability metadata, not stored


M = "M"

SCENARIOS: tuple = (
    Scenario(
        id="S01_cold_start",
        title="Cold start (no events)",
        mission_item="Cold start",
        topics=(TopicSpec("A", "Cold topic"),),
    ),
    Scenario(
        id="S02_sparse_evidence",
        title="Sparse evidence: one lucky success plus self-ratings",
        mission_item="Sparse evidence",
        topics=(
            TopicSpec(
                "A", "Sparse topic",
                items=(Item(2, "mock", M, True),),
                grades=(Grade(1, 4), Grade(3, 4), Grade(5, 5)),
            ),
        ),
    ),
    Scenario(
        id="S03_conflicting_results",
        title="Conflicting assessment results (alternating), one unanswered practice",
        mission_item="Conflicting assessment results",
        topics=(
            TopicSpec(
                "A", "Conflict topic",
                items=(
                    Item(24, "mock", M, True),
                    Item(18, "mock", M, False),
                    Item(12, "mock", M, True),
                    Item(6, "mock", M, False),
                    Item(3, "mock", M, True),
                    Item(1, "mock", M, False),
                    Item(4, "pending_practice", M, None),
                ),
            ),
        ),
    ),
    Scenario(
        id="S04_consistent_improvement",
        title="Consistent improvement, mixing quiz and practice evidence",
        mission_item="Consistent improvement",
        topics=(
            TopicSpec(
                "A", "Improving topic",
                items=(
                    Item(40, "mock", M, False),
                    Item(34, "mock", M, False),
                    Item(28, "quiz", M, True),
                    Item(22, "practice", M, True),
                    Item(15, "quiz", M, True),
                    Item(10, "mock", M, True),
                    Item(6, "practice", M, True),
                    Item(2, "quiz", M, True),
                ),
            ),
        ),
    ),
    Scenario(
        id="S05_performance_deterioration",
        title="Performance deterioration after an early run of successes",
        mission_item="Performance deterioration",
        topics=(
            TopicSpec(
                "A", "Declining topic",
                items=(
                    Item(60, "mock", M, True),
                    Item(50, "mock", M, True),
                    Item(40, "mock", M, True),
                    Item(30, "mock", M, True),
                    Item(24, "mock", M, False),
                    Item(18, "mock", M, False),
                    Item(12, "mock", M, False),
                    Item(8, "mock", M, False),
                    Item(5, "mock", M, False),
                    Item(3, "mock", M, False),
                    Item(1, "mock", M, None),  # unanswered mock item counts as wrong (H1)
                ),
            ),
        ),
    ),
    Scenario(
        id="S06_question_difficulty",
        title="Different question difficulty: E, H and mixed M topics",
        mission_item="Different question difficulty",
        topics=(
            TopicSpec(
                "E", "Easy-tier topic",
                items=(
                    Item(20, "mock", "E", True),
                    Item(14, "mock", "E", True),
                    Item(8, "mock", "E", False),
                    Item(3, "mock", "E", True),
                ),
            ),
            TopicSpec(
                "H", "Hard-tier topic",
                items=(
                    Item(16, "mock", "H", False),
                    Item(10, "mock", "H", False),
                    Item(5, "mock", "H", False),
                    Item(1, "mock", "H", False),
                ),
            ),
            TopicSpec(
                "M", "Medium-tier topic",
                items=(
                    Item(30, "mock", M, True),
                    Item(20, "mock", M, False),
                    Item(12, "mock", M, True),
                    Item(8, "mock", M, False),
                    Item(4, "mock", M, True),
                    Item(1, "mock", M, False),
                ),
            ),
        ),
    ),
    Scenario(
        id="S07_topic_dependencies",
        title="Topic dependency: prerequisite weak, dependent strong",
        mission_item="Topic dependencies",
        topics=(
            TopicSpec(
                "PRE", "Prerequisite topic",
                items=(Item(9, "mock", M, False), Item(6, "mock", M, False), Item(2, "mock", M, False)),
            ),
            TopicSpec(
                "DEP", "Dependent topic",
                items=(
                    Item(12, "mock", M, True), Item(9, "mock", M, True), Item(5, "mock", M, True),
                    Item(3, "mock", M, True), Item(1, "mock", M, True), Item(0, "mock", M, True),
                ),
            ),
        ),
        edges=(("PRE", "DEP"),),
    ),
    Scenario(
        id="S08_missed_study_sessions",
        title="Missed study sessions: last 90 days have no study time and no evidence",
        mission_item="Missed study sessions",
        topics=(
            TopicSpec(
                "A", "Gap topic",
                items=(
                    Item(130, "mock", M, True), Item(125, "mock", M, True),
                    Item(120, "mock", M, True), Item(115, "mock", M, True),
                    Item(110, "mock", M, True), Item(100, "mock", M, True),
                    Item(95, "mock", M, True), Item(90, "mock", M, True),
                ),
                minutes=(
                    Minutes(130, 30), Minutes(125, 30), Minutes(120, 30), Minutes(115, 30),
                    Minutes(110, 30), Minutes(105, 30), Minutes(100, 30), Minutes(95, 30),
                ),
            ),
        ),
    ),
    Scenario(
        id="S09_changing_exam_dates",
        title="Changing exam dates: exam moved from +40 to +12 days",
        mission_item="Changing exam dates",
        topics=(
            TopicSpec(
                "A", "Exam topic",
                items=(
                    Item(20, "mock", M, True), Item(14, "mock", M, True),
                    Item(8, "mock", M, True), Item(5, "mock", M, False),
                ),
            ),
        ),
        exam={"original_offset_days": 40, "moved_offset_days": 12},
    ),
    Scenario(
        id="S10_limited_availability",
        title="Limited availability: 20 minutes on each of four explicit slot days",
        mission_item="Limited availability",
        topics=(
            TopicSpec(
                "A", "Limited topic",
                items=(Item(30, "mock", M, True), Item(22, "mock", M, True), Item(12, "mock", M, True)),
            ),
        ),
        slots=(
            {"age": 1, "minutes": 20},
            {"age": 2, "minutes": 20},
            {"age": 3, "minutes": 20},
            {"age": 4, "minutes": 20},
        ),
    ),
    Scenario(
        id="S11_insufficient_history",
        title="Insufficient history: 3 items on one day; 2 items on 2 days",
        mission_item="Insufficient history",
        topics=(
            TopicSpec(
                "A", "One-day topic",
                items=(Item(1, "mock", M, True), Item(1, "mock", M, True), Item(1, "mock", M, True)),
            ),
            TopicSpec(
                "B", "Two-item topic",
                items=(Item(3, "mock", M, True), Item(1, "mock", M, True)),
            ),
        ),
    ),
)


@dataclass(frozen=True)
class History:
    scenario_id: str
    seed: int
    rows: tuple  # ((table_name, {column: value}), ...)

    def canonical(self) -> list:
        return [[table, _canon(row)] for table, row in self.rows]


def _canon(value):
    if isinstance(value, dict):
        return {k: _canon(v) for k, v in sorted(value.items())}
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, (list, tuple)):
        return [_canon(v) for v in value]
    return value


def digest(history: History) -> str:
    """SHA-256 over the canonical rows. Equal digests mean equal rows."""
    blob = json.dumps(history.canonical(), sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def scenario_by_id(scenario_id: str) -> Scenario:
    for s in SCENARIOS:
        if s.id == scenario_id:
            return s
    raise KeyError(scenario_id)


def observed_items(scenario: Scenario, topic_key: str) -> list:
    """Observed items for a topic: (age, source, tier, correct) with unanswered mock as False.

    Used by the harness to check expected counts (n_raw, n_days) against the
    generated history. Served-but-unanswered practice and self-ratings are excluded.
    """
    topic = next(t for t in scenario.topics if t.key == topic_key)
    out = []
    for it in topic.items:
        if it.source not in OBSERVED_SOURCES:
            continue
        correct = False if it.correct is None else it.correct
        out.append((it.age, it.source, it.tier, correct))
    return out


def build_history(scenario: Scenario, seed: int = DEFAULT_SEED) -> History:
    rng = random.Random(f"{seed}:{scenario.id}")
    counters = {t: 0 for t in TABLE_ORDER}
    rows: list = []

    def next_id(table: str) -> int:
        counters[table] += 1
        return counters[table]

    def at(age: int) -> datetime:
        return datetime.combine(AS_OF - timedelta(days=age), time(rng.randint(8, 21), rng.randint(0, 59)))

    # Scaffolding: one institution, programme, subject and the synthetic user.
    rows.append(("institutions", {
        "id": next_id("institutions"), "name": "Synthetic Institution", "short_name": "SYNTH",
        "description": None, "is_active": True, "created_at": SCAFFOLD_AT,
    }))
    rows.append(("curriculum_courses", {
        "id": next_id("curriculum_courses"), "institution_id": 1, "name": "Synthetic Programme",
        "code": "SYN-PROG", "description": None, "duration": 8, "is_active": True,
        "created_at": SCAFFOLD_AT,
    }))
    rows.append(("curriculum_subjects", {
        "id": next_id("curriculum_subjects"), "program_id": 1, "name": "Synthetic Subject",
        "code": "SYN-101", "semester": 1, "semester_label": None, "credits": 3,
        "description": None, "is_active": True, "created_at": SCAFFOLD_AT,
    }))
    rows.append(("users", {
        "id": next_id("users"), "name": SYNTHETIC_USER["name"], "username": SYNTHETIC_USER["username"],
        "email": SYNTHETIC_USER["email"], "role": "student", "created_at": SCAFFOLD_AT,
    }))

    topic_ids: dict = {}
    for spec in scenario.topics:
        tid = next_id("topics")
        topic_ids[spec.key] = tid
        rows.append(("topics", {
            "id": tid, "user_id": 1, "subject_id": 1, "unit_id": None,
            "name": spec.name, "normalized_name": spec.name.lower(), "status": "confirmed",
            "created_at": SCAFFOLD_AT,
        }))

    for pre, post in scenario.edges:
        rows.append(("topic_dependencies", {
            "id": next_id("topic_dependencies"), "user_id": 1, "subject_id": 1,
            "prereq_topic_id": topic_ids[pre], "postreq_topic_id": topic_ids[post],
            "weight": 1.0, "provenance": "manual", "created_at": SCAFFOLD_AT,
        }))

    has_mock = any(it.source == "mock" for spec in scenario.topics for it in spec.items)
    mock_attempts: dict = {}  # age -> {"at": datetime, "items": [...]}

    question_no = 0

    def new_question(topic_id: int, tier: Optional[str], topic_key: str) -> int:
        nonlocal question_no
        question_no += 1
        qid = next_id("practice_questions")
        text = f"Synthetic question {scenario.id}-{topic_key}-{question_no}"
        rows.append(("practice_questions", {
            "id": qid, "user_id": 1, "topic_id": topic_id, "question": text,
            "options": json.dumps(["opt-A", "opt-B", "opt-C", "opt-D"]), "answer": "opt-A",
            "explanation": None, "bloom_level": None, "difficulty": tier,
            "source_chunk_ids": None, "question_type": "choice", "accepted_answers_json": None,
            "generation_source": None, "status": "approved",
            "question_hash": hashlib.sha256(text.encode("utf-8")).hexdigest(),
            "created_at": SCAFFOLD_AT,
        }))
        return qid

    for spec in scenario.topics:
        tid = topic_ids[spec.key]
        for it in spec.items:
            if it.source == "quiz":
                t = at(it.age)
                rows.append(("learning_events", {
                    "id": next_id("learning_events"), "user_id": 1, "topic_id": tid,
                    "event_type": "quiz", "value": 1.0 if it.correct else 0.0, "created_at": t,
                }))
            elif it.source == "practice":
                qid = new_question(tid, it.tier, spec.key)
                t = at(it.age)
                rows.append(("practice_interactions", {
                    "id": next_id("practice_interactions"), "user_id": 1, "question_id": qid,
                    "topic_id": tid, "tier": it.tier, "status": "answered",
                    "submitted_answer": "opt-A" if it.correct else "opt-B", "is_correct": it.correct,
                    "verdict_source": "deterministic", "feedback": None, "idempotency_key": None,
                    "result_json": None, "created_at": t, "answered_at": t,
                }))
            elif it.source == "pending_practice":
                qid = new_question(tid, it.tier, spec.key)
                rows.append(("practice_interactions", {
                    "id": next_id("practice_interactions"), "user_id": 1, "question_id": qid,
                    "topic_id": tid, "tier": it.tier, "status": "pending",
                    "submitted_answer": None, "is_correct": None, "verdict_source": None,
                    "feedback": None, "idempotency_key": None, "result_json": None,
                    "created_at": at(it.age), "answered_at": None,
                }))
            elif it.source == "mock":
                qid = new_question(tid, it.tier, spec.key)
                group = mock_attempts.setdefault(it.age, {"at": at(it.age), "items": []})
                group["items"].append((qid, tid, it.tier, it.correct))
            else:
                raise ValueError(f"unknown source {it.source!r}")

        for g in spec.grades:
            t = at(g.age)
            rows.append(("learning_events", {
                "id": next_id("learning_events"), "user_id": 1, "topic_id": tid,
                "event_type": "revision", "value": g.grade / 5, "created_at": t,
            }))
        if spec.grades:
            last = min(spec.grades, key=lambda g: g.age)
            last_at = datetime.combine(AS_OF - timedelta(days=last.age), time(12, 0))
            rows.append(("revision_schedule", {
                "id": next_id("revision_schedule"), "user_id": 1, "topic_id": tid,
                "interval_days": 1, "ease": 2.5,
                "repetitions": sum(1 for g in spec.grades if g.grade >= 3),
                "due_date": last_at + timedelta(days=1), "last_reviewed_at": last_at,
                "stability": None, "difficulty": None, "state": None, "step": None,
                "desired_retention": 0.9, "strategy_preset": None, "interval_scale": 1.0,
            }))

        for m in spec.minutes:
            rows.append(("learning_events", {
                "id": next_id("learning_events"), "user_id": 1, "topic_id": tid,
                "event_type": "study", "value": float(m.minutes), "created_at": at(m.age),
            }))

    if has_mock:
        structure = {"questions": []}
        mock_id = next_id("mock_tests")
        for age in sorted(mock_attempts, reverse=True):
            for qid, tid, tier, _ in mock_attempts[age]["items"]:
                structure["questions"].append({"id": qid, "topic_id": tid, "tier": tier})
        rows.append(("mock_tests", {
            "id": mock_id, "user_id": 1, "subject_id": 1,
            "title": f"Synthetic mock: {scenario.title}",
            "structure_json": json.dumps(structure, sort_keys=True), "duration_mins": 60,
            "status": "completed", "created_at": SCAFFOLD_AT,
        }))
        for age in sorted(mock_attempts, reverse=True):
            group = mock_attempts[age]
            finished = group["at"]
            answers = {}
            per_topic: dict = {}
            score = 0
            for qid, tid, _tier, correct in group["items"]:
                answers[str(qid)] = None if correct is None else ("opt-A" if correct else "opt-B")
                stats = per_topic.setdefault(str(tid), {"correct": 0, "total": 0})
                stats["total"] += 1
                if correct:
                    stats["correct"] += 1
                    score += 1
            rows.append(("mock_test_attempts", {
                "id": next_id("mock_test_attempts"), "user_id": 1, "mock_test_id": mock_id,
                "started_at": finished - timedelta(minutes=30), "finished_at": finished,
                "answers": json.dumps(answers, sort_keys=True), "score": score,
                "total": len(group["items"]), "per_topic": json.dumps(per_topic, sort_keys=True),
                "created_at": finished,
            }))

    return History(scenario_id=scenario.id, seed=seed, rows=tuple(rows))


def build_all(seed: int = DEFAULT_SEED) -> list:
    return [build_history(s, seed) for s in SCENARIOS]


if __name__ == "__main__":  # manual check: print one digest per scenario
    for h in build_all():
        print(h.scenario_id, digest(h))

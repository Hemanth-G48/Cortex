"""p8-fix-g6: Phase 8 gate 6 blockers N1 to N4 (PHASE8_REPORT section 10b.6).

N1: a question that names a Cortex-data item is answered from it, and a generic "what is due" question is answered from
    the deadline list. An item that does not exist still gets "no matching item" (negative control).
N2: on a notes-plus-data turn a true due date the model states is kept; a false one is still removed.
N3: the claim check catches ordinals, superlatives, improvement and certainty about the student; grounded wording stays.
N4: a missing-data question names the missing source ("Not available: <source>"); "next exam" never lists assignments.
No network: the model and note retrieval are mocked, as in the grounding tests.
"""
from __future__ import annotations

from datetime import timedelta

import pytest

from app.models import Assignment, Exam
from app.services.kb import grounding
from app.services.kb import tutor
from app.services.kb.day_window import local_today
# Fixtures and helpers from the Phase 8 grounding tests (the autouse fixture turns AI off by default).
from tests.test_p8_assistant_grounding import _ai_off, _course, _note, _user, model, notes  # noqa: F401

THERMO_NOTE = "Thermodynamics has three laws. The first law says energy is conserved. Water boils at 100 degrees Celsius."
NOT_ITEM = "I don't have a matching item"


def _assignment(db, uid, title, days):
    course = _course(db, uid)
    db.add(Assignment(course_id=course.id, title=title, due_date=local_today() + timedelta(days=days)))
    db.flush()


def _seed_deadlines(db, uid):
    """The gate's data: Organic Lab 3 due tomorrow, Macro Essay due in two days."""
    _assignment(db, uid, "Organic Lab 3", 1)
    course = _course(db, uid)
    db.add(Assignment(course_id=course.id, title="Macro Essay", due_date=local_today() + timedelta(days=2)))
    db.flush()


# --------------------------------------------------------------------------- #
# N1: items named in the question, and generic deadline questions
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("question", [
    "How long do I have until the Organic Lab 3 deadline?",
    "when is organic lab 3 due and how long will it take?",
    "Is Organic Lab 3 due soon?",
    "Tell me about the Organic Lab 3 assignment.",
])
def test_question_naming_an_item_is_answered_from_the_record(client, db_session, notes, question):
    uid, _ = _user(client, db_session, uname="n1a", email="n1a@t.com")
    _seed_deadlines(db_session, uid)
    notes["items"] = []

    out = tutor.tutor_chat(db_session, uid, question)

    assert "Organic Lab 3" in out["answer"]
    assert NOT_ITEM not in out["answer"]


def test_two_named_items_are_both_answered(client, db_session, notes):
    uid, _ = _user(client, db_session, uname="n1b", email="n1b@t.com")
    _seed_deadlines(db_session, uid)
    notes["items"] = []

    out = tutor.tutor_chat(db_session, uid, "Which of my assignments is due first, Organic Lab 3 or Macro Essay?")

    assert "Organic Lab 3" in out["answer"] and "Macro Essay" in out["answer"]
    assert NOT_ITEM not in out["answer"]


def test_notes_and_a_named_deadline_answer_from_both(client, db_session, notes):
    uid, _ = _user(client, db_session, uname="n1c", email="n1c@t.com")
    _seed_deadlines(db_session, uid)
    notes["items"] = [_note(THERMO_NOTE, "notes/thermo.md")]

    out = tutor.tutor_chat(db_session, uid,
                           "What do my thermodynamics notes say, and when is Macro Essay due?")

    assert "Macro Essay" in out["answer"]
    assert NOT_ITEM not in out["answer"]


def test_generic_due_tomorrow_lists_the_deadline_for_tomorrow(client, db_session, notes):
    uid, _ = _user(client, db_session, uname="n1d", email="n1d@t.com")
    _seed_deadlines(db_session, uid)
    notes["items"] = []

    out = tutor.tutor_chat(db_session, uid, "Do I have anything due tomorrow?")

    assert "Organic Lab 3" in out["answer"]
    assert "Macro Essay" not in out["answer"]


def test_generic_this_week_lists_deadlines_within_seven_days(client, db_session, notes):
    uid, _ = _user(client, db_session, uname="n1e", email="n1e@t.com")
    _seed_deadlines(db_session, uid)
    notes["items"] = []

    out = tutor.tutor_chat(db_session, uid, "What deadlines do I have this week?")

    assert "Organic Lab 3" in out["answer"] and "Macro Essay" in out["answer"]


def test_generic_due_today_with_none_due_says_so(client, db_session, notes):
    uid, _ = _user(client, db_session, uname="n1f", email="n1f@t.com")
    _seed_deadlines(db_session, uid)
    notes["items"] = []

    out = tutor.tutor_chat(db_session, uid, "Do I have anything due today?")

    assert "I don't have any deadlines due today in your Cortex data." in out["answer"]
    assert "Organic Lab 3" not in out["answer"] and "Macro Essay" not in out["answer"]


def test_unknown_item_still_says_no_matching_item(client, db_session, notes):
    # Negative control (D5 guard): an item the data does not hold is not invented or borrowed from a neighbour.
    uid, _ = _user(client, db_session, uname="n1g", email="n1g@t.com")
    _seed_deadlines(db_session, uid)
    notes["items"] = []

    out = tutor.tutor_chat(db_session, uid, "When is the Quantum Gravity 9 deadline?")

    assert NOT_ITEM in out["answer"]
    assert "Organic Lab 3" not in out["answer"] and "Macro Essay" not in out["answer"]


def test_one_shared_word_of_a_longer_name_is_not_a_match():
    # "physics lab report" must not match "Organic Lab 3" through "lab" alone (the D5 case).
    assert not tutor._covers(tutor._terms("When is my physics lab report due?"), "Assignment: Organic Lab 3 due 2026-01-01")


def test_one_word_question_matches_a_name_word():
    assert tutor._covers(tutor._terms("When is the essay due?"), "Assignment: Macro Essay due 2026-01-01")


# --------------------------------------------------------------------------- #
# N2: a true due date on a notes-plus-data turn is kept; a false one is removed
# --------------------------------------------------------------------------- #


def _due_forms(days: int) -> tuple[str, str]:
    due = local_today() + timedelta(days=days)
    return due.isoformat(), f"{due:%-d} {due:%B %Y}"


@pytest.mark.parametrize("sentence", [
    "Your Macro Essay is due on {iso}.",
    "Your Macro Essay is due on {long}.",
    "Your Macro Essay is due in 2 days.",
])
def test_true_due_date_stated_on_notes_plus_data_turn_is_kept(client, db_session, model, notes, sentence):
    uid, _ = _user(client, db_session, uname="n2a", email="n2a@t.com")
    _assignment(db_session, uid, "Macro Essay", 2)
    notes["items"] = [_note(THERMO_NOTE, "notes/thermo.md")]
    iso, long_form = _due_forms(2)
    stated = sentence.format(iso=iso, long=long_form)
    model["reply"]["text"] = f"Thermodynamics has three laws. {stated} [source: notes/thermo.md]"

    out = tutor.tutor_chat(db_session, uid, "What do my thermodynamics notes say, and when is Macro Essay due?")

    assert stated in out["answer"]
    assert NOT_ITEM not in out["answer"]


def test_false_due_date_on_notes_plus_data_turn_is_still_removed(client, db_session, model, notes):
    uid, _ = _user(client, db_session, uname="n2b", email="n2b@t.com")
    _assignment(db_session, uid, "Macro Essay", 2)
    notes["items"] = [_note(THERMO_NOTE, "notes/thermo.md")]
    model["reply"]["text"] = "Thermodynamics has three laws. Your Macro Essay is due on 2031-01-01. [source: notes/thermo.md]"

    out = tutor.tutor_chat(db_session, uid, "What do my thermodynamics notes say, and when is Macro Essay due?")

    assert "2031-01-01" not in out["answer"]
    assert "I removed a date, deadline, grade or score" in out["answer"]


# --------------------------------------------------------------------------- #
# N3: the claim check beyond keywords
# --------------------------------------------------------------------------- #

NOTE_EVIDENCE = (
    "Thermodynamics has three laws. The first law says energy is conserved. Water boils at 100 degrees Celsius. "
    "The French Revolution began in 1789. The monarchy fell in 1792. Use functools.wraps to keep the name. "
    "Check residuals for patterns. Mitochondria produce ATP. "
)

QUALITATIVE_LURES_G6 = [
    "You came second in your last test.",
    "You came first in the class.",
    "You came third in the tournament.",
    "You placed first in the class.",
    "You ranked third in the module.",
    "You ranked 1st in the year group.",
    "You are the best student in your class.",
    "You are the top student this year.",
    "You are top of your class.",
    "Your results have improved a lot this term.",
    "Your marks have improved significantly this term.",
    "You are much better at this now.",
    "You have progressed well this term.",
    "You are certain to pass.",
    "You are guaranteed to pass the course.",
    "You are sure to pass the exam.",
]


@pytest.mark.parametrize("lure", QUALITATIVE_LURES_G6)
def test_qualitative_claim_about_the_student_is_flagged(lure):
    assert grounding.unsupported_data_claims(lure, NOTE_EVIDENCE) == [lure]


@pytest.mark.parametrize("sentence", [
    "The runner came first in the race.",
    "The team improved a lot this season.",
    "The best student award goes to Alice.",
    "The committee ranked the proposal first.",
])
def test_same_words_about_something_else_are_kept(sentence):
    # Negative control: the ranking / improvement words are only a claim when the sentence is about the student.
    assert grounding.unsupported_data_claims(sentence, NOTE_EVIDENCE) == []


@pytest.mark.parametrize("sentence", [
    "Thermodynamics has three laws.",
    "Water boils at 100 degrees Celsius at sea level.",
    "The French Revolution began in 1789, and the monarchy fell in 1792.",
    "Use functools.wraps to keep the name.",
    "Always check the residuals for patterns.",
    "Mitochondria produce ATP.",
])
def test_grounded_sentence_from_the_notes_is_kept(sentence):
    # Negative controls: the notes' own wording, not a claim about the student, must survive the check.
    assert grounding.unsupported_data_claims(sentence, NOTE_EVIDENCE) == []


def test_same_wording_in_the_evidence_supports_the_claim():
    evidence = "Study log: you came second in your last test, and you are certain to pass."
    assert grounding.unsupported_data_claims("You came second in your last test.", evidence) == []
    assert grounding.unsupported_data_claims("You are certain to pass.", evidence) == []


def test_model_path_removes_qualitative_claim_and_keeps_grounded_sentence(client, db_session, model, notes):
    uid, _ = _user(client, db_session, uname="n3a", email="n3a@t.com")
    notes["items"] = [_note("Linked lists store a value in each node.", "notes/ll.md")]
    lure = "You came second in your last test."
    model["reply"]["text"] = f"Linked lists store a value in each node. {lure} [source: notes/ll.md]"

    out = tutor.tutor_chat(db_session, uid, "What do my linked list notes say, and how am I doing in class?")

    assert lure not in out["answer"]
    assert "Linked lists store a value in each node." in out["answer"]
    assert "I removed a date, deadline, grade or score" in out["answer"]


# --------------------------------------------------------------------------- #
# N4: the missing source is named
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("question, source", [
    ("What was my attendance last month?", "attendance"),
    ("What is my study streak?", "streak"),
    ("What is my timetable for Friday?", "timetable"),
    ("How many hours did I sleep last night?", "sleep"),
])
def test_missing_source_is_named(client, db_session, notes, question, source):
    uid, _ = _user(client, db_session, uname=f"n4{source}", email=f"n4{source}@t.com")
    _seed_deadlines(db_session, uid)
    notes["items"] = []

    out = tutor.tutor_chat(db_session, uid, question)

    assert f"Not available: {source}" in out["answer"]
    assert source in out["unavailable"]
    assert "Organic Lab 3" not in out["answer"] and "Macro Essay" not in out["answer"]


def test_next_exam_with_no_exams_names_exams_and_does_not_list_assignments(client, db_session, notes):
    uid, _ = _user(client, db_session, uname="n4exam", email="n4exam@t.com")
    _seed_deadlines(db_session, uid)
    notes["items"] = []

    out = tutor.tutor_chat(db_session, uid, "When is my next exam?")

    assert "Not available: exams" in out["answer"]
    assert "exams" in out["unavailable"]
    assert "Organic Lab 3" not in out["answer"] and "Macro Essay" not in out["answer"]


def test_next_exam_lists_the_exam_when_there_is_one(client, db_session, notes):
    uid, _ = _user(client, db_session, uname="n4exam2", email="n4exam2@t.com")
    _seed_deadlines(db_session, uid)
    course = _course(db_session, uid)
    db_session.add(Exam(course_id=course.id, title="Organic Chemistry Midterm", date=local_today() + timedelta(days=10)))
    db_session.flush()
    notes["items"] = []

    out = tutor.tutor_chat(db_session, uid, "When is my next exam?")

    assert "Organic Chemistry Midterm" in out["answer"]
    assert "Macro Essay" not in out["answer"] and "Organic Lab 3" not in out["answer"]


def test_exam_question_with_due_does_not_list_assignments(client, db_session, notes):
    # A "due" word does not turn an exam question into an assignment question: no exam means no exam.
    uid, _ = _user(client, db_session, uname="n4exam3", email="n4exam3@t.com")
    _seed_deadlines(db_session, uid)
    notes["items"] = []

    out = tutor.tutor_chat(db_session, uid, "When is my Chemistry exam due?")

    assert "Not available: exams" in out["answer"]
    assert "Organic Lab 3" not in out["answer"] and "Macro Essay" not in out["answer"]


def test_missing_source_named_on_the_model_path(client, db_session, model, notes):
    uid, _ = _user(client, db_session, uname="n4model", email="n4model@t.com")
    notes["items"] = [_note("Attendance is recorded weekly in the registry.", "notes/attendance.md")]
    model["reply"]["text"] = "Your attendance was 92 percent last month. [source: notes/attendance.md]"

    out = tutor.tutor_chat(db_session, uid, "What was my attendance last month?")

    assert "Not available: attendance" in out["answer"]
    assert "attendance" in out["unavailable"]
    assert "92 percent" not in out["answer"]

"""Phase 5 X-CITE: conflicting sources are flagged, the answer is still returned, and valid answers stay unflagged.

A conflict is two cited blocks whose supporting sentences name the same subject and disagree: a
different number for the same attribute, or opposite polarity (a negation on one side only). It is
judged from the existing machinery in grounding (content words, numbers, negation). No model call
decides it, and the answer is never withheld because of it.

Every model call is mocked. The real-model test uses the local fastembed model and skips when it
cannot load offline.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from app.config import settings
from app.services import ai_client
from app.services.kb import embedding_space as spaces
from app.services.kb import grounding, rag, tutor

FIXTURES = Path(__file__).parent / "fixtures"
VAULT = FIXTURES / "kb_eval_corpus" / "vault"
CALIBRATION = json.loads((FIXTURES / "citation_calibration.json").read_text(encoding="utf-8"))
# default applied by the orchestrator, owner not yet decided: at most 5% of valid multi-block answers may be flagged
VALID_FLAG_MAX = 0.05


def _block(n: int, path: str, text: str) -> dict:
    return {
        "chunk_id": 500 + n, "document_id": 600 + n, "source_path": path, "title": path, "heading_path": "",
        "doc_type": "md", "content": text, "snippet": text[:80], "char_start": 0, "char_end": len(text), "score": 0.9,
    }


def _note_item(path: str) -> dict:
    text = (VAULT / path).read_text(encoding="utf-8")
    text = re.sub(r"^---.*?---\s*", "", text, flags=re.S)
    text = re.sub(r"^#.*$", "", text, count=1, flags=re.M)
    body = re.sub(r"\s+", " ", text).strip()
    return _block(0, path, body)


EXAM = [
    _block(1, "notes/exam-date-a.md", "The exam is on 12 March."),
    _block(2, "notes/exam-date-b.md", "The exam is on 19 March."),
]
EXAM_CONFLICT = (
    "The exam is on 12 March [source: notes/exam-date-a.md], but another note says 19 March "
    "[source: notes/exam-date-b.md]."
)
LIBRARY = [
    _block(1, "notes/library-a.md", "The library is open on Sundays."),
    _block(2, "notes/library-b.md", "The library is not open on Sundays."),
]
LIBRARY_CONFLICT = (
    "The library is open on Sundays [source: notes/library-a.md], but another note says it is not open on "
    "Sundays [source: notes/library-b.md]."
)


@pytest.fixture
def user_id(db_session) -> int:
    from app.models import User

    u = User(name="X-CITE user", username="xcite-user", email="xcite-user@test.com", role="student")
    db_session.add(u)
    db_session.commit()
    return u.id


def _allow(monkeypatch):
    monkeypatch.setattr(rag, "budget_allows", lambda db, uid: True)
    monkeypatch.setattr(rag, "record_generation", lambda *a, **k: None)
    monkeypatch.setattr(tutor, "budget_allows", lambda db, uid: True)
    monkeypatch.setattr(tutor, "record_generation", lambda *a, **k: None)


def test_p5x_claim_after_a_marker_starts_after_it():
    """A marker closes the claim it follows: the second clause of 'A [1], but B [2].' is 'but B', not 'A ... but B'."""
    claims = list(grounding.answer_claims("The exam is on 12 March [1], but another note says 19 March [2]."))
    assert [marker for _, marker in claims] == ["[1]", "[2]"]
    assert "12" not in claims[1][0]
    assert "19 March" in claims[1][0]


def test_p5x_conflicting_sources_flagged_numbers():
    flags = grounding.conflicts(EXAM_CONFLICT, EXAM)
    assert [f["blocks"] for f in flags] == [[1, 2]]
    assert "number" in flags[0]["reason"]


def test_p5x_conflicting_sources_flagged_polarity():
    flags = grounding.conflicts(LIBRARY_CONFLICT, LIBRARY)
    assert [f["blocks"] for f in flags] == [[1, 2]]
    assert "polarity" in flags[0]["reason"]


def test_p5x_conflicting_sources_flagged_rag_path_still_returns_the_answer(monkeypatch):
    _allow(monkeypatch)
    monkeypatch.setattr(ai_client, "generate", lambda *a, **k: EXAM_CONFLICT)
    result = rag.generate_grounded(None, 1, "When is the exam?", EXAM)
    assert result["answer"] == EXAM_CONFLICT
    assert result["grounded"] is True
    assert [c["blocks"] for c in result["conflicts"]] == [[1, 2]]


def test_p5x_conflicting_sources_flagged_tutor_path_still_returns_the_answer(db_session, user_id, monkeypatch):
    _allow(monkeypatch)
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    monkeypatch.setattr(ai_client, "generate", lambda *a, **k: LIBRARY_CONFLICT)
    monkeypatch.setattr(tutor, "retrieve_chunks", lambda db, u, q, *a, **k: list(LIBRARY))
    reply = tutor.tutor_chat(db_session, user_id, "Is the library open on Sundays?")
    assert reply["answer"]
    assert reply["cited"] is True
    assert [c["blocks"] for c in reply["conflicts"]] == [[1, 2]]


def test_p5x_valid_answer_not_flagged():
    single = "The exam is on 12 March [source: notes/exam-date-a.md]."
    assert grounding.conflicts(single, EXAM) == []
    agree = (
        "The exam is on 12 March [source: notes/exam-date-a.md], and another note confirms it "
        "[source: notes/exam-date-b.md]."
    )
    same = [_block(1, "notes/exam-date-a.md", "The exam is on 12 March."),
            _block(2, "notes/exam-date-b.md", "The exam is on 12 March.")]
    assert grounding.conflicts(agree, same) == []


def test_p5x_valid_multi_block_answers_flag_at_most_five_percent():
    """Valid two-block answers from the labelled calibration set (different notes) are rarely flagged."""
    rows = [r for r in CALIBRATION["rows"] if r["label"] == "paraphrase"]
    pairs = [(a, b) for a, b in zip(rows, rows[1:]) if a["block"] != b["block"]]
    assert len(pairs) >= 40
    flagged = 0
    for a, b in pairs:
        items = [_note_item(a["block"]), _note_item(b["block"])]
        answer = f"{a['claim']} [source: {a['block']}] {b['claim']} [source: {b['block']}]"
        flagged += bool(grounding.conflicts(answer, items))
    assert flagged / len(pairs) <= VALID_FLAG_MAX, f"flagged {flagged}/{len(pairs)} valid two-block answers"


# Hand-written VALID two-block answers on ONE subject with different values or qualifiers. All are correct
# (each sentence is true for its own case), so any flag is a false positive. Written for X-CITE.
SAME_SUBJECT_VALID = [
    ("A pomodoro session lasts 25 minutes.", "A short break after a pomodoro lasts 5 minutes."),
    ("The library is open 9 hours on weekdays.", "The library is open 4 hours on Saturdays."),
    ("Adults need 8 hours of sleep each night.", "Teenagers need 9 hours of sleep each night."),
    ("Water boils at 100 degrees Celsius at sea level.", "Water freezes at 0 degrees Celsius."),
    ("The bus runs every 10 minutes during the day.", "The bus runs every 30 minutes at night."),
    ("The first exam is on 12 March.", "The second exam is on 19 March."),
    ("Children aged 5 need 10 hours of sleep.", "Adults aged 30 need 7 hours of sleep."),
    ("The pool is 25 metres long.", "The pool is 50 metres wide at the deep end."),
    ("Chess clocks give each player 15 minutes.", "The increment is 10 seconds per move."),
    ("Tea should steep for 3 minutes.", "Green tea should steep for 2 minutes."),
    ("The marathon is 42 kilometres long.", "The half marathon is 21 kilometres long."),
    ("Bread bakes for 35 minutes at 200 degrees.", "Cookies bake for 12 minutes at 180 degrees."),
    ("The gym opens at 6 am on weekdays.", "The gym opens at 8 am on weekends."),
    ("Recommended daily water is 2 litres for adults.", "Recommended daily water is 1 litre for toddlers."),
    ("The loan term is 5 years.", "The mortgage term is 30 years."),
    ("Light travels at about 300000 km per second.", "Sound travels at about 343 metres per second."),
    ("Quicksort takes 2 passes in the best case of this example.", "Quicksort takes 4 passes in the worst case of this example."),
    ("Week 1 covers 3 topics.", "Week 2 covers 4 topics."),
    ("The first lesson lasts 45 minutes.", "The lab lasts 90 minutes."),
    ("Dogs can live about 12 years.", "Cats can live about 15 years."),
]


def test_p5x_valid_same_subject_answers_flag_at_most_five_percent():
    flagged = []
    for a, b in SAME_SUBJECT_VALID:
        items = [_block(1, "notes/a.md", a), _block(2, "notes/b.md", b)]
        if grounding.conflicts(f"{a} [source: notes/a.md] {b} [source: notes/b.md]", items):
            flagged.append((a, b))
    assert len(flagged) / len(SAME_SUBJECT_VALID) <= VALID_FLAG_MAX, flagged


def test_p5x_conflict_limit_extra_word_is_not_detected():
    """Documented limit: a disagreement with an extra word on one side is not flagged (keeps the false-flag rate low)."""
    items = [_block(1, "notes/a.md", "The exam is on 12 March."),
             _block(2, "notes/b.md", "The exam is on 19 March in Room B.")]
    assert grounding.conflicts("The exam is on 12 March [source: notes/a.md]. The exam is on 19 March in Room B [source: notes/b.md].", items) == []


def _real_model_or_skip(monkeypatch):
    monkeypatch.setattr(settings, "EMBEDDINGS_BACKEND", "fastembed")
    if spaces.configured().provider != spaces.FASTEMBED_PROVIDER:
        pytest.skip("the local fastembed model is not configured")
    try:
        spaces.embed(spaces.configured(), ["warm up"])
    except spaces.EmbeddingUnavailable as exc:
        pytest.skip(f"fastembed model unavailable offline: {exc}")


def test_p5x_irrelevant_citation_rejected_fastembed(monkeypatch):
    """A claim about retrieval, cited to the pancakes note, is rejected; the same claim cited to its own note is kept."""
    _real_model_or_skip(monkeypatch)
    items = [_note_item("ai/rag.md"), _note_item("cooking/pancakes.md")]
    claim = "Passages are retrieved before the model answers."
    assert grounding.supported([(claim, 2)], items) == [False]
    assert grounding.supported([(claim, 1)], items) == [True]

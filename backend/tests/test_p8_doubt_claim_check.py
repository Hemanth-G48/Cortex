"""Phase 8 W-J(4): the doubt path claim-checks model answers (P8-06, Gate 6).

Chat answers were already checked for invented dates, deadlines, grades and scores. A doubt answer from the
model now gets the same check. When it fails, the deterministic grounded answer is shown instead. A grounded
answer is kept, and the call is metered either way. Phase 5 citation behaviour and thresholds are unchanged.
"""
from __future__ import annotations

import pytest

from app.models import KbChunk, KbDocument
from app.services.kb import tutor as tutor_service
from app.services.security import decode_bearer_token

NOTE_TEXT = (
    "Photosynthesis converts light into chemical energy inside the chloroplast. "
    "Chlorophyll absorbs red and blue light during photosynthesis."
)
# Every word must occur in the note: FTS AND-joins the question's terms, so a word the note lacks retrieves nothing.
QUESTION = "photosynthesis converts light into chemical energy"


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _signup(client, uname="wj4-user", email="wj4@test.com") -> int:
    resp = client.post(
        "/api/auth/signup",
        json={"name": "WJ4", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return decode_bearer_token(resp.json()["token"])["user_id"]


def _seed_note(db, uid: int) -> None:
    doc = KbDocument(user_id=uid, title="Biology notes", content_hash=f"hash-{uid}", status="indexed")
    db.add(doc)
    db.flush()
    db.add(KbChunk(user_id=uid, document_id=doc.id, seq=0, content=NOTE_TEXT, token_estimate=len(NOTE_TEXT) // 4))
    db.commit()


def _model_answers(monkeypatch, text: str) -> None:
    monkeypatch.setattr(tutor_service, "_roll", lambda prompt, **kw: text)


def _ask(db, uid: int) -> dict:
    return tutor_service.tutor_doubt(db, uid, QUESTION)


def _fallback_text(db, uid: int) -> str:
    """The deterministic answer for the same question, with the model switched off."""
    return _ask_with_budget_off(db, uid)["answer"]


def _ask_with_budget_off(db, uid: int) -> dict:
    original = tutor_service.budget_allows
    tutor_service.budget_allows = lambda db_, user_id: False
    try:
        return tutor_service.tutor_doubt(db, uid, QUESTION)
    finally:
        tutor_service.budget_allows = original


class TestDoubtClaimCheck:
    def test_invented_deadline_falls_back_to_the_grounded_answer(self, client, db_session, monkeypatch):
        uid = _signup(client)
        _seed_note(db_session, uid)
        expected = _fallback_text(db_session, uid)
        _model_answers(monkeypatch, "Photosynthesis converts light into energy. Your essay is due on 3 January 2027.")

        result = _ask(db_session, uid)

        assert result["sources"], "the notes must be retrieved, or the check never ran"
        assert result["answer"] == expected
        assert "January 2027" not in result["answer"]
        assert result["ai_used"] is False

    def test_invented_grade_falls_back_to_the_grounded_answer(self, client, db_session, monkeypatch):
        uid = _signup(client, "wj4-grade", "wj4-grade@test.com")
        _seed_note(db_session, uid)
        expected = _fallback_text(db_session, uid)
        _model_answers(monkeypatch, "You scored 42 out of 100 on the last quiz, so review light reactions.")

        result = _ask(db_session, uid)

        assert result["sources"], "the notes must be retrieved, or the check never ran"
        assert result["answer"] == expected
        assert "42 out of 100" not in result["answer"]
        assert result["ai_used"] is False

    def test_grounded_model_answer_is_kept(self, client, db_session, monkeypatch):
        uid = _signup(client, "wj4-ok", "wj4-ok@test.com")
        _seed_note(db_session, uid)
        grounded = "Photosynthesis converts light into chemical energy inside the chloroplast."
        _model_answers(monkeypatch, grounded)

        result = _ask(db_session, uid)

        assert result["sources"], "the notes must be retrieved, or the check never ran"
        assert result["answer"] == grounded
        assert result["ai_used"] is True

    def test_a_number_the_prompt_contained_is_not_an_invention(self, client, db_session, monkeypatch):
        uid = _signup(client, "wj4-echo", "wj4-echo@test.com")
        # The question's words are AND-joined by FTS, so the note must contain all of them to be retrieved.
        _seed_note(db_session, uid)
        doc = KbDocument(user_id=uid, title="Essay note", content_hash=f"essay-{uid}", status="indexed")
        db_session.add(doc)
        db_session.flush()
        essay = "photosynthesis essay due 3 January 2027"
        db_session.add(KbChunk(user_id=uid, document_id=doc.id, seq=0, content=essay, token_estimate=8))
        db_session.commit()
        question = "photosynthesis essay due 3 January 2027"
        monkeypatch.setattr(tutor_service, "_roll", lambda prompt, **kw: "Your essay is due on 3 January 2027.")

        result = tutor_service.tutor_doubt(db_session, uid, question)

        assert result["answer"] == "Your essay is due on 3 January 2027."
        assert result["ai_used"] is True

    def test_rejected_answer_is_still_metered_once(self, client, db_session, monkeypatch):
        uid = _signup(client, "wj4-meter", "wj4-meter@test.com")
        _seed_note(db_session, uid)
        metered: list[str] = []
        monkeypatch.setattr(tutor_service, "record_generation", lambda db, user_id, kind: metered.append(kind))
        _model_answers(monkeypatch, "Your essay is due on 3 January 2027.")

        _ask(db_session, uid)

        assert metered == ["doubt"]

    def test_budget_exhausted_makes_no_model_call(self, client, db_session, monkeypatch):
        uid = _signup(client, "wj4-budget", "wj4-budget@test.com")
        _seed_note(db_session, uid)
        calls: list[str] = []
        monkeypatch.setattr(tutor_service, "budget_allows", lambda db_, user_id: False)
        monkeypatch.setattr(tutor_service, "_roll", lambda prompt, **kw: calls.append(prompt) or "x")

        result = _ask(db_session, uid)

        assert calls == []
        assert result["ai_used"] is False

    def test_fallback_is_deterministic(self, client, db_session, monkeypatch):
        uid = _signup(client, "wj4-det", "wj4-det@test.com")
        _seed_note(db_session, uid)
        _model_answers(monkeypatch, "Your essay is due on 3 January 2027.")
        first = _ask(db_session, uid)["answer"]
        second = _ask(db_session, uid)["answer"]
        assert first == second

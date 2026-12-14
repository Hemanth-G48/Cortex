"""Chat memory tests — cross-session topic recall for the AI chat.

Hermetic: ``ai_client`` is monkeypatched; no real model is ever called.
Covers the ``services/chat_memory`` contract (store / skip / dedupe / cap /
recall block / clear), prompt injection on both chat routes, the streaming
route's student-context prompt, and exclusion from consolidation.
"""
from __future__ import annotations

from datetime import date, timedelta

from app.models import Assignment, EpisodicMemory, User
from app.models.kb.episodic_memory import EPISODE_TYPES
from app.services import ai_client, chat_memory
from app.services.kb import memory_longterm


def _owner_id(db_session) -> int:
    return db_session.query(User).order_by(User.id).first().id


def _raw_chat_rows(db_session, user_id: int) -> list[EpisodicMemory]:
    return (
        db_session.query(EpisodicMemory)
        .filter(
            EpisodicMemory.user_id == user_id,
            EpisodicMemory.event_type == "chat",
        )
        .order_by(EpisodicMemory.created_at.desc(), EpisodicMemory.id.desc())
        .all()
    )


# --------------------------------------------------------------------------- #
# service: remember
# --------------------------------------------------------------------------- #


def test_remember_stores_collapsed_topic(db_session):
    uid = _owner_id(db_session)
    assert chat_memory.remember(db_session, uid, "  How   do I\nstudy   for exams?  ") is True
    rows = _raw_chat_rows(db_session, uid)
    assert len(rows) == 1
    assert rows[0].summary == "How do I study for exams?"
    assert rows[0].event_type == "chat"


def test_remember_caps_topic_at_160_chars(db_session):
    uid = _owner_id(db_session)
    assert chat_memory.remember(db_session, uid, "x" * 500) is True
    rows = _raw_chat_rows(db_session, uid)
    assert len(rows[0].summary) == 160


def test_short_message_is_skipped(db_session):
    uid = _owner_id(db_session)
    assert chat_memory.remember(db_session, uid, "hi") is False
    assert chat_memory.remember(db_session, uid, "   tiny   ") is False
    assert _raw_chat_rows(db_session, uid) == []


def test_identical_topic_replaces_older_row(db_session):
    uid = _owner_id(db_session)
    chat_memory.remember(db_session, uid, "Explain photosynthesis simply")
    chat_memory.remember(db_session, uid, "Unrelated follow-up topic here")
    chat_memory.remember(db_session, uid, "Explain   photosynthesis   simply")
    rows = _raw_chat_rows(db_session, uid)
    topics = [r.summary for r in rows]
    assert topics.count("Explain photosynthesis simply") == 1
    # The re-asked topic is now the newest.
    assert topics[0] == "Explain photosynthesis simply"
    assert len(rows) == 2


def test_rows_capped_at_30_newest_kept(db_session):
    uid = _owner_id(db_session)
    for i in range(35):
        assert chat_memory.remember(db_session, uid, f"Study topic number {i:02d} please")
    rows = _raw_chat_rows(db_session, uid)
    assert len(rows) == 30
    kept = {r.summary for r in rows}
    assert "Study topic number 34 please" in kept
    assert "Study topic number 05 please" in kept
    assert "Study topic number 04 please" not in kept
    assert "Study topic number 00 please" not in kept


# --------------------------------------------------------------------------- #
# service: recall
# --------------------------------------------------------------------------- #


def test_recall_block_format_and_newest_first(db_session):
    uid = _owner_id(db_session)
    chat_memory.remember(db_session, uid, "First earlier topic to recall")
    chat_memory.remember(db_session, uid, "Second earlier topic to recall")
    block = chat_memory.recall(db_session, uid, set())
    assert block.startswith("Earlier topics this student asked about:\n")
    assert "- First earlier topic to recall" in block
    assert "- Second earlier topic to recall" in block
    assert block.index("Second earlier topic") < block.index("First earlier topic")


def test_recall_empty_when_nothing_stored(db_session):
    uid = _owner_id(db_session)
    assert chat_memory.recall(db_session, uid, set()) == ""


def test_recall_skips_topics_already_in_history(db_session):
    uid = _owner_id(db_session)
    chat_memory.remember(db_session, uid, "Topic already in this history")
    chat_memory.remember(db_session, uid, "Topic only from earlier sessions")
    block = chat_memory.recall(db_session, uid, {"Topic already in this history"})
    assert "Topic already in this history" not in block
    assert "- Topic only from earlier sessions" in block


def test_recall_block_never_exceeds_800_chars(db_session):
    uid = _owner_id(db_session)
    for i in range(30):
        chat_memory.remember(db_session, uid, (f"Long topic {i:02d} " + "word " * 30).strip())
    block = chat_memory.recall(db_session, uid, set())
    assert block
    assert len(block) <= 800


def test_clear_removes_all_chat_rows(db_session):
    uid = _owner_id(db_session)
    chat_memory.remember(db_session, uid, "A topic worth remembering later")
    chat_memory.remember(db_session, uid, "Another topic worth remembering")
    assert chat_memory.clear(db_session, uid) == 2
    assert _raw_chat_rows(db_session, uid) == []
    assert chat_memory.recall(db_session, uid, set()) == ""


def test_list_topics_newest_first(db_session):
    uid = _owner_id(db_session)
    chat_memory.remember(db_session, uid, "First stored chat topic here")
    chat_memory.remember(db_session, uid, "Second stored chat topic here")
    topics = chat_memory.list_topics(db_session, uid)
    assert [t["topic"] for t in topics] == [
        "Second stored chat topic here",
        "First stored chat topic here",
    ]


def test_memory_failure_never_breaks_chat(db_session, monkeypatch):
    """remember/recall swallow errors internally (bad db state etc.)."""
    uid = _owner_id(db_session)
    monkeypatch.setattr(
        chat_memory, "_chat_rows", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom"))
    )
    assert chat_memory.remember(db_session, uid, "A perfectly valid long topic") is False
    assert chat_memory.recall(db_session, uid, set()) == ""


# --------------------------------------------------------------------------- #
# routes: prompt injection on both chat routes + memory endpoints
# --------------------------------------------------------------------------- #


def test_stream_prompt_contains_earlier_topic_with_empty_history(client, db_session, monkeypatch):
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    captured = {}

    def fake_stream(prompt, max_tokens=600, temperature=0.7, model=None, history=None):
        captured["prompt"] = prompt
        yield "ok"

    monkeypatch.setattr(ai_client, "generate_stream", fake_stream)
    uid = _owner_id(db_session)
    chat_memory.remember(db_session, uid, "Explain quadratic equations clearly")

    resp = client.post("/api/ai/chat/stream", json={"message": "What should I revise today?"})
    assert resp.status_code == 200
    assert "Explain quadratic equations clearly" in captured["prompt"]
    assert "Earlier topics this student asked about:" in captured["prompt"]


def test_non_stream_prompt_contains_earlier_topic_with_empty_history(client, db_session, monkeypatch):
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    captured = {}

    def fake_generate(prompt, max_tokens=600, temperature=0.7, model=None):
        captured["prompt"] = prompt
        return "sure"

    monkeypatch.setattr(ai_client, "generate", fake_generate)
    uid = _owner_id(db_session)
    chat_memory.remember(db_session, uid, "Help me understand cell biology")

    resp = client.post("/api/ai/chat", json={"message": "Give me a study tip please"})
    assert resp.status_code == 200
    assert "Help me understand cell biology" in captured["prompt"]


def test_current_message_not_repeated_in_recall_block(client, db_session, monkeypatch):
    """Recall runs before remember, so a first-time message is not echoed."""
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    captured = {}

    def fake_generate(prompt, max_tokens=600, temperature=0.7, model=None):
        captured["prompt"] = prompt
        return "reply"

    monkeypatch.setattr(ai_client, "generate", fake_generate)
    resp = client.post("/api/ai/chat", json={"message": "Brand new question about history"})
    assert resp.status_code == 200
    before = captured["prompt"]
    # The current message appears once (as the Student turn), not in a block.
    assert "Earlier topics this student asked about:" not in before
    assert before.count("Brand new question about history") == 1

    # A second, empty-history session now recalls the first topic.
    resp2 = client.post("/api/ai/chat", json={"message": "Follow-up question here now"})
    assert resp2.status_code == 200
    assert "Brand new question about history" in captured["prompt"]


def test_stream_prompt_contains_student_context(client, db_session, monkeypatch):
    """Step 1 regression: the stream route sends student data to the model."""
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    captured = {}

    def fake_stream(prompt, max_tokens=600, temperature=0.7, model=None, history=None):
        captured["prompt"] = prompt
        yield "ok"

    monkeypatch.setattr(ai_client, "generate_stream", fake_stream)
    db_session.add(
        Assignment(
            title="StreamContextProbeAssignment",
            due_date=date(2020, 1, 1),
            status="Not started",
        )
    )
    db_session.commit()

    resp = client.post(
        "/api/ai/chat/stream",
        json={
            "message": "What should I work on first?",
            "history": [{"role": "user", "content": "earlier-turn-text"}],
        },
    )
    assert resp.status_code == 200
    prompt = captured["prompt"]
    assert "StreamContextProbeAssignment" in prompt
    assert "What should I work on first?" in prompt
    assert "earlier-turn-text" in prompt


def test_chat_memory_endpoints_list_and_clear(client, db_session):
    uid = _owner_id(db_session)
    chat_memory.remember(db_session, uid, "Endpoint topic one to remember")
    chat_memory.remember(db_session, uid, "Endpoint topic two to remember")

    listed = client.get("/api/ai/chat/memory")
    assert listed.status_code == 200
    body = listed.json()
    assert body["count"] == 2
    assert body["topics"][0]["topic"] == "Endpoint topic two to remember"

    cleared = client.delete("/api/ai/chat/memory")
    assert cleared.status_code == 200
    assert cleared.json()["deleted"] == 2

    after = client.get("/api/ai/chat/memory")
    assert after.json()["count"] == 0
    assert _raw_chat_rows(db_session, uid) == []


def test_clearing_chat_clears_memory_via_route(client, db_session, monkeypatch):
    """After DELETE, the next prompt carries no earlier-topics block."""
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    captured = {}

    def fake_generate(prompt, max_tokens=600, temperature=0.7, model=None):
        captured["prompt"] = prompt
        return "reply"

    monkeypatch.setattr(ai_client, "generate", fake_generate)
    uid = _owner_id(db_session)
    chat_memory.remember(db_session, uid, "Topic that will be cleared soon")

    assert client.delete("/api/ai/chat/memory").status_code == 200
    resp = client.post("/api/ai/chat", json={"message": "A fresh question to ask now"})
    assert resp.status_code == 200
    assert "Topic that will be cleared soon" not in captured["prompt"]


# --------------------------------------------------------------------------- #
# consolidation must never fold chat topics
# --------------------------------------------------------------------------- #


def test_chat_rows_are_not_consolidated(db_session):
    uid = _owner_id(db_session)
    old = memory_longterm.utcnow() - timedelta(days=30)
    chat_row = EpisodicMemory(
        user_id=uid,
        event_type="chat",
        summary="An old chat topic that must survive consolidation",
        created_at=old,
    )
    study_row = EpisodicMemory(
        user_id=uid,
        event_type="study",
        summary="Studied Algebra (25 minutes)",
        created_at=old,
    )
    db_session.add_all([chat_row, study_row])
    db_session.commit()

    unconsolidated = memory_longterm._unconsolidated(db_session, uid, days=0)
    ids = {row.id for row in unconsolidated}
    assert chat_row.id not in ids
    assert study_row.id in ids
    assert "chat" in EPISODE_TYPES

"""Regression: the streaming chat route must send student context to the model.

``_chat_events`` builds ``context_prompt`` (assignments/deadlines) but used to
call ``ai_client.generate_stream(data.message, ...)``, so the model never saw
the student's data. The prompt must mirror the non-streaming route:
``f"{context_prompt}\\n{history_text}Student: {message}"``.
"""
from __future__ import annotations

from datetime import date, timedelta

from app.models import Assignment
from app.services import ai_client

ASSIGNMENT_TITLE = "ContextProbeAssignment"
STUDENT_MESSAGE = "What should I work on first?"


def test_chat_stream_prompt_contains_student_context(client, db_session, monkeypatch):
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    captured = {}

    def fake_stream(prompt, max_tokens=600, temperature=0.7, model=None, history=None):
        captured["prompt"] = prompt
        captured["history"] = history
        yield "ok"

    monkeypatch.setattr(ai_client, "generate_stream", fake_stream)

    # Earliest due date in the DB: the prompt lists only the 5 soonest
    # deadlines, and the seed data's 2026-03 dates would push this out.
    db_session.add(
        Assignment(
            title=ASSIGNMENT_TITLE,
            due_date=date(2020, 1, 1),
            status="Not started",
        )
    )
    db_session.commit()

    resp = client.post(
        "/api/ai/chat/stream",
        json={
            "message": STUDENT_MESSAGE,
            "history": [{"role": "user", "content": "earlier-turn-text"}],
        },
    )
    assert resp.status_code == 200
    prompt = captured["prompt"]
    # The assignment title lives only in context_prompt's deadline lines.
    assert ASSIGNMENT_TITLE in prompt
    assert STUDENT_MESSAGE in prompt
    # Trimmed history must also reach the model, flattened as in /chat.
    assert "earlier-turn-text" in prompt

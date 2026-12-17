"""Phase 5 W4-1: Tutor teaching modes (hint, check) and the prompt budget (W4-3).

The teaching checks are prompt-contract tests: they assert the instruction the model receives.
Whether a live model follows the instruction is NOT measured here (needs a model).
"""
from __future__ import annotations

import pytest


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _signup(client, uname="teach-user", email="teach@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Teach", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _scan_md(client, token, root, text):
    (root / "doc0.md").write_text(text)
    resp = client.post(
        "/api/kb/sources",
        json={"name": "Vault", "source_type": "vault_folder", "root_path": str(root)},
        headers=_auth(token),
    )
    assert resp.status_code == 201, resp.text
    scan = client.post(f"/api/kb/sources/{resp.json()['id']}/scan", headers=_auth(token))
    assert scan.status_code == 200, scan.text


def _capture_prompts(monkeypatch, answer="Gradient descent steps down the loss. [source: doc0.md]"):
    prompts: list[str] = []

    def fake_generate(prompt, **kwargs):
        prompts.append(prompt)
        return answer

    monkeypatch.setattr("app.services.ai_client.ai_available", lambda: True)
    monkeypatch.setattr("app.services.ai_client.generate", fake_generate)
    return prompts


class TestTeachingPromptContract:
    def test_hint_mode_withholds_full_answer_in_prompt_contract(self):
        from app.services.prompts import tutor_chat_prompt

        prompt = tutor_chat_prompt("what is gradient descent", "[1] [source: a.md] <passage>x</passage>", teaching="hint")
        assert "Teaching mode: HINT" in prompt
        assert "Do not give the full answer" in prompt
        assert "guiding question" in prompt

    def test_check_mode_ends_with_question(self):
        from app.services.prompts import tutor_chat_prompt

        prompt = tutor_chat_prompt("what is gradient descent", "[1] [source: a.md] <passage>x</passage>", teaching="check")
        assert "Teaching mode: CHECK" in prompt
        assert "finish with exactly one question" in prompt

    def test_chat_prompt_has_no_teaching_rule(self):
        from app.services.prompts import tutor_chat_prompt

        prompt = tutor_chat_prompt("q", "[1] [source: a.md] <passage>x</passage>")
        assert "Teaching mode" not in prompt


class TestTeachingModesEndToEnd:
    def test_hint_mode_sends_hint_rule_and_saves_mode(self, client, tmp_path, monkeypatch):
        token = _signup(client)
        _scan_md(client, token, tmp_path, "Gradient descent steps down the loss.")
        prompts = _capture_prompts(monkeypatch)

        r = client.post(
            "/api/kb/tutor/chat",
            json={"message": "gradient descent steps down the loss", "mode": "hint"},
            headers=_auth(token),
        )
        assert r.status_code == 200, r.text
        assert r.json()["mode"] == "hint"
        assert any("Teaching mode: HINT" in p for p in prompts)

    def test_check_mode_sends_check_rule(self, client, tmp_path, monkeypatch):
        token = _signup(client)
        _scan_md(client, token, tmp_path, "Gradient descent steps down the loss.")
        prompts = _capture_prompts(monkeypatch)

        r = client.post(
            "/api/kb/tutor/chat",
            json={"message": "gradient descent steps down the loss", "mode": "check"},
            headers=_auth(token),
        )
        assert r.status_code == 200, r.text
        assert r.json()["mode"] == "check"
        assert any("Teaching mode: CHECK" in p for p in prompts)

    def test_unknown_mode_is_rejected(self, client):
        token = _signup(client)
        r = client.post(
            "/api/kb/tutor/chat", json={"message": "x", "mode": "quiz_me"}, headers=_auth(token),
        )
        assert r.status_code == 422


def _passages(n: int, size: int = 1500) -> str:
    return "\n\n".join(f"[{i}] [source: n{i}.md] <passage>{'p' * size}</passage>" for i in range(1, n + 1))


class TestPromptBudget:
    """W4-3: the assembled tutor prompt has a character budget. Passages and the question are never trimmed;
    history is trimmed first (oldest lines), then learner context, then durable facts."""

    def test_prompt_respects_budget_with_long_inputs(self):
        from app.services import prompts

        context = _passages(6)
        history = "\n".join(f"user: line {i} " + "h" * 480 for i in range(20))
        prompt = prompts.tutor_chat_prompt(
            "m" * 4000, context, history=history,
            learner_context="Current learner context:\n" + "- l" * 1000,
            durable_facts="Durable facts:\n" + "- d" * 1000,
        )
        assert len(prompt) <= prompts.TUTOR_PROMPT_MAX_CHARS
        assert context in prompt
        assert prompt.endswith("Student question: " + "m" * 4000)

    def test_history_is_trimmed_before_learner_context(self):
        from app.services import prompts

        context = _passages(6)
        history = "\n".join(f"user: line {i} " + "h" * 480 for i in range(12))
        learner = "Current learner context:\nLEARNER-BLOCK" + "- l" * 500
        prompt = prompts.tutor_chat_prompt("short question", context, history=history, learner_context=learner)
        assert len(prompt) <= prompts.TUTOR_PROMPT_MAX_CHARS
        assert learner in prompt, "learner context must survive while history is trimmed"
        assert "line 11 " in prompt, "the newest history line is kept"
        assert "line 0 " not in prompt, "the oldest history line is trimmed first"

    def test_short_inputs_are_not_trimmed(self):
        from app.services import prompts

        history = "user: first\nassistant: second"
        prompt = prompts.tutor_chat_prompt("q", _passages(1), history=history, learner_context="LEARNER-BLOCK")
        assert history in prompt
        assert "LEARNER-BLOCK" in prompt

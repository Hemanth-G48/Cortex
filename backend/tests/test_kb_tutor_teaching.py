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

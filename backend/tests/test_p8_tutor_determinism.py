"""P8-09 variance guard: the no-provider tutor path gives the same answer for the same inputs.

Same notes, same questions, same clock: ten repeated passes must be byte-identical.
Runs with AI off (no model call, no network) so the deterministic fallback is what is tested.
"""

from __future__ import annotations

import pytest

QUESTIONS = [
    "What is linear regression?",
    "How does gradient descent work?",
    "Explain overfitting",
    "What is my deadline for the essay?",
]
NOTES = [
    "Linear regression predicts a continuous target from features.",
    "Gradient descent minimises a loss function by stepping against the gradient.",
    "Overfitting happens when a model memorises noise in the training data.",
]


@pytest.fixture(autouse=True)
def _no_provider(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)
    monkeypatch.setattr("app.services.ai_client.ai_available", lambda: False)


def test_no_provider_answers_repeat_ten_times_identically(client, tmp_path):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Det User", "username": "det-user", "email": "det@test.com", "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    headers = {"Authorization": f"Bearer {resp.json()['token']}"}
    for i, text in enumerate(NOTES):
        (tmp_path / f"doc{i}.md").write_text(text)
    src = client.post(
        "/api/kb/sources",
        json={"name": "Vault", "source_type": "vault_folder", "root_path": str(tmp_path)},
        headers=headers,
    ).json()
    assert client.post(f"/api/kb/sources/{src['id']}/scan", headers=headers).status_code == 200

    passes = []
    for _ in range(10):
        passes.append([
            client.post("/api/kb/tutor/chat", json={"message": q}, headers=headers).json()["answer"]
            for q in QUESTIONS
        ])
    assert all(run == passes[0] for run in passes), "no-provider answers changed between repeats"
    # The check is meaningful only if the notes were actually used.
    assert "[source:" in passes[0][0]

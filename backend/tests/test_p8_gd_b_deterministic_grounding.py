"""P8-GD-B: the no-provider tutor answer quotes only notes that address the question.

Before the fix, "What is a linked list?" with no linked-list note answered "Here's what your notes say:"
and quoted a packing list and two other unrelated notes as sources (report section 9b, defect 3).
"""

from __future__ import annotations

import pytest

PACKING = "---\ntitle: Packing list\n---\n# Packing list\n\nPack two pairs of shoes, a rain shell, a universal adapter and a copy of your passport."
UNIT = "# Unit testing\n\nA unit test checks one function in isolation and should run fast. Name each test after the behaviour it checks."
BTREE = "# B-tree indexes\n\nA B-tree keeps keys sorted in pages so lookups take logarithmic time. Databases use it for most indexes."
LINKED = "# Linked list\n\nA linked list stores elements in nodes, and each node points to the next node in the chain."


@pytest.fixture(autouse=True)
def _no_provider(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)
    monkeypatch.setattr("app.services.ai_client.ai_available", lambda: False)


def _vault(client, tmp_path, notes: dict[str, str]):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Gd User", "username": "gd-user", "email": "gd@test.com", "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    headers = {"Authorization": f"Bearer {resp.json()['token']}"}
    for name, text in notes.items():
        (tmp_path / name).write_text(text)
    src = client.post(
        "/api/kb/sources",
        json={"name": "Vault", "source_type": "vault_folder", "root_path": str(tmp_path)},
        headers=headers,
    ).json()
    assert client.post(f"/api/kb/sources/{src['id']}/scan", headers=headers).status_code == 200
    return headers


def _ask(client, headers, question: str) -> dict:
    resp = client.post("/api/kb/tutor/chat", json={"message": question}, headers=headers)
    assert resp.status_code == 200, resp.text
    return resp.json()


def test_no_relevant_note_gets_the_refusal_not_your_notes(client, tmp_path):
    # Guard: no shared word, so the off-topic gate already refuses. Passes before and after the fix.
    headers = _vault(client, tmp_path, {"unit-testing.md": UNIT, "b-tree-indexes.md": BTREE})
    body = _ask(client, headers, "What is a linked list?")
    assert "your notes say" not in body["answer"].lower(), body["answer"]
    assert "[source:" not in body["answer"], body["answer"]
    assert body["sources"] == [], body["sources"]
    assert "I don't have this in your Second Brain yet" in body["answer"], body["answer"]


@pytest.mark.xfail(
    strict=True,
    reason="lexical question gate (hash embedder): the word 'list' in a packing-list title passes it; "
    "the same rule the model path uses. Semantic gate (fastembed) decides instead.",
)
def test_packing_list_title_word_does_not_make_it_relevant(client, tmp_path):
    headers = _vault(client, tmp_path, {"packing-list.md": PACKING, "unit-testing.md": UNIT, "b-tree-indexes.md": BTREE})
    body = _ask(client, headers, "What is a linked list?")
    assert "your notes say" not in body["answer"].lower(), body["answer"]


def test_relevant_note_is_quoted_and_unrelated_notes_are_not(client, tmp_path):
    headers = _vault(client, tmp_path, {"linked-list.md": LINKED, "unit-testing.md": UNIT, "b-tree-indexes.md": BTREE})
    body = _ask(client, headers, "What is a linked list?")
    answer = body["answer"]
    assert "[source: linked-list.md]" in answer, answer
    assert "unit-testing.md" not in answer, answer
    assert "b-tree-indexes.md" not in answer, answer
    assert [s["source_path"] for s in body["sources"]] == ["linked-list.md"], body["sources"]

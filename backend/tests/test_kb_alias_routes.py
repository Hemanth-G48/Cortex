"""W1-3 at the HTTP layer: both search routes expand aliases through run_pipeline.

Routes under test: ``POST /api/kb/search`` (app.routers.kb_search) and
``POST /api/search`` (global search, app.routers.search, vault domain).
"""

from __future__ import annotations

ML_NOTE = "# Intro\n\nMachine learning models learn patterns from data.\n"
OTHER_NOTE = "# Other\n\nSourdough needs a long rest.\n"


def _signup(client, uname="alias-route", email="alias-route@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Alias", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return {"Authorization": f"Bearer {resp.json()['token']}"}


def _scan_vault(client, headers, root):
    (root / "ml").mkdir()
    (root / "ml" / "intro.md").write_text(ML_NOTE)
    (root / "ml" / "other.md").write_text(OTHER_NOTE)
    src = client.post("/api/kb/sources", json={"name": "V", "root_path": str(root)}, headers=headers).json()
    client.post(f"/api/kb/sources/{src['id']}/scan", headers=headers)


def test_kb_search_keyword_expands_abbreviation(client, tmp_path):
    headers = _signup(client)
    _scan_vault(client, headers, tmp_path)

    resp = client.post("/api/kb/search", json={"query": "ML", "mode": "keyword"}, headers=headers)

    assert resp.status_code == 200, resp.text
    assert "ml/intro.md" in [item["source_path"] for item in resp.json()["items"]]


def test_global_search_expands_abbreviation(client, tmp_path):
    headers = _signup(client, uname="alias-global", email="alias-global@test.com")
    _scan_vault(client, headers, tmp_path)

    resp = client.post("/api/search", json={"query": "ML", "domains": ["vault"]}, headers=headers)

    assert resp.status_code == 200, resp.text
    vault = [item for item in resp.json()["items"] if item["domain"] == "vault"]
    snippets = " ".join(item["snippet"] for item in vault)
    assert "Machine learning" in snippets
    assert "Sourdough" not in snippets

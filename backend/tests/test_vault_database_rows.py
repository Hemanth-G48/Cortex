"""Tests for GET /api/vault/database/rows (database views, Step 9 backend)."""


def test_vault_database_rows_returns_table_rows(client):
    resp = client.get("/api/vault/database/rows")
    assert resp.status_code == 200
    rows = resp.json()
    assert isinstance(rows, list)
    assert rows, "seeded database should produce at least one row"

    for row in rows:
        assert set(row) == {"table", "id", "label", "status", "count"}
        assert isinstance(row["table"], str) and row["table"]
        assert isinstance(row["id"], int)
        assert isinstance(row["label"], str) and row["label"]
        assert isinstance(row["status"], str) and row["status"]
        assert isinstance(row["count"], int) and row["count"] >= 0

    tables = {row["table"] for row in rows}
    assert {"users", "habits", "tasks", "projects", "goals", "logs"} <= tables


def test_vault_database_rows_agrees_with_counts(client):
    counts = client.get("/api/vault/database").json()
    rows = client.get("/api/vault/database/rows").json()
    for table, total in counts.items():
        assert sum(1 for r in rows if r["table"] == table) == total

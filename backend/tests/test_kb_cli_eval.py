"""W0-2: ``python -m app.cli.kb eval`` must not open the application database by default.

Module under test: ``app.cli.kb`` (eval dispatch) and ``app.services.kb.eval_harness``.
The hermetic harness itself is stubbed here; its numbers are covered in
``test_kb_eval_corpus.py``.
"""

from __future__ import annotations

import pytest

import app.database as app_db
from app.cli import kb as kb_cli
from app.services.kb import eval_harness as h


@pytest.fixture
def app_db_spy(monkeypatch):
    """Fail the test if the CLI touches the application database or migrates it."""
    touched: list[str] = []

    def session_factory(*_a, **_k):
        touched.append("SessionLocal")
        raise AssertionError("eval opened the application database")

    def migrate(*_a, **_k):
        touched.append("migrate_schema")
        raise AssertionError("eval migrated the application database")

    monkeypatch.setattr(kb_cli, "SessionLocal", session_factory)
    monkeypatch.setattr(app_db, "migrate_schema", migrate)
    return touched


def _fake_hermetic(*_a, **_k):
    return {
        "config": {}, "corpus": {"notes": 3, "queries": 2},
        "configs": {"run_pipeline/hybrid": {"metrics": {"recall@10": 0.5, "mrr": 0.25}}},
    }


def test_cli_eval_does_not_open_app_db(app_db_spy, monkeypatch, capsys):
    monkeypatch.setattr(h, "run_hermetic_eval", _fake_hermetic)
    assert kb_cli.main(["eval"]) == 0
    assert app_db_spy == []
    assert "run_pipeline/hybrid" in capsys.readouterr().out


def test_cli_eval_real_refuses_without_db(app_db_spy, capsys):
    assert kb_cli.main(["eval", "--real"]) == 2
    assert kb_cli.main(["eval", "--compare", "1", "2"]) == 2
    assert app_db_spy == []
    assert "--db" in capsys.readouterr().err


def test_cli_eval_with_db_reads_only_that_file(app_db_spy, monkeypatch, tmp_path):
    seen: list[str] = []

    def fake_run_eval(db, uid, mode):
        seen.append(str(db.get_bind().url))
        return []

    monkeypatch.setattr(h, "run_eval", fake_run_eval)
    target = tmp_path / "other.db"
    assert kb_cli.main(["eval", "--db", str(target)]) == 1  # no golden sets -> exit 1
    assert seen == [f"sqlite:///{target}"]
    assert app_db_spy == []

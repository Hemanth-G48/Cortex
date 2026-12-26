"""P6-00 runner: load a synthetic history into a TEMP SQLite file and compare outputs.

Behaviour under test: ``load``, ``dump``, ``db_digest``, ``compare_states``.
No product code is called yet. ``compare_states`` takes engine output as a plain
dict, so the engine (P6-B onward) can plug in later without changing the harness.

Safety: every database here is a throwaway file inside a ``TemporaryDirectory``
(which honours TMPDIR). The app engine in ``app.database`` is never used for the
histories, and ``backend/student_os.db`` is never opened.
"""

from __future__ import annotations

import hashlib
import json
import tempfile
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

from sqlalchemy import create_engine, select

from histories import TABLE_ORDER, History, _canon

EXPECTED_PATH = Path(__file__).with_name("expected.json")


def load_expected() -> dict:
    return json.loads(EXPECTED_PATH.read_text(encoding="utf-8"))


def _metadata():
    # Importing the models registers every table on Base.metadata.
    import app.models  # noqa: F401
    from app.database import Base

    return Base.metadata


@contextmanager
def temp_sqlite() -> Iterator[Path]:
    """Yield the path of a throwaway SQLite file. Removed on exit."""
    with tempfile.TemporaryDirectory(prefix="p6-eval-") as tmp:
        yield Path(tmp) / "eval.db"


def load(history: History, db_path: Path) -> dict:
    """Create the schema in ``db_path`` and insert the history. Returns row counts per table."""
    assert "student_os.db" not in str(db_path), "refusing to touch the real database"
    meta = _metadata()
    engine = create_engine(f"sqlite:///{db_path}")
    counts: dict = {}
    try:
        meta.create_all(engine)
        with engine.begin() as conn:
            for table in TABLE_ORDER:
                rows = [row for name, row in history.rows if name == table]
                if rows:
                    conn.execute(meta.tables[table].insert(), rows)
                counts[table] = len(rows)
    finally:
        engine.dispose()
    return counts


def dump(db_path: Path) -> list:
    """Every row of every harness table, in primary-key order, canonical form."""
    meta = _metadata()
    engine = create_engine(f"sqlite:///{db_path}")
    out = []
    try:
        with engine.connect() as conn:
            for table in TABLE_ORDER:
                t = meta.tables[table]
                result = conn.execute(select(t).order_by(*t.primary_key.columns)).mappings().all()
                out.append([table, _canon([dict(r) for r in result])])
    finally:
        engine.dispose()
    return out


def db_digest(db_path: Path) -> str:
    blob = json.dumps(dump(db_path), sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


PENDING_PREFIX = "pending owner decision"


def compare_states(expected: dict, actual: dict) -> tuple:
    """Compare engine output with the expected table.

    ``actual`` has the form ``{scenario_id: {topic_key: {"state": str, "n_raw": int, "n_days": int}}}``.
    Returns ``(failures, pending)``. Mismatches on topics whose expected ``status``
    starts with "pending owner decision" go to ``pending``; all others go to
    ``failures``. Both empty means everything matches.
    """
    failures: list = []
    pending: list = []
    for sc in expected["scenarios"]:
        got_sc = actual.get(sc["id"])
        if got_sc is None:
            failures.append(f"{sc['id']}: no output")
            continue
        for key, exp in sc["topics"].items():
            bucket = pending if str(exp.get("status", "")).startswith(PENDING_PREFIX) else failures
            got = got_sc.get(key)
            if got is None:
                bucket.append(f"{sc['id']}/{key}: no output for topic")
                continue
            for field in ("state", "n_raw", "n_days"):
                if got.get(field) != exp[field]:
                    bucket.append(
                        f"{sc['id']}/{key}: {field} expected {exp[field]!r} got {got.get(field)!r}"
                    )
    return failures, pending

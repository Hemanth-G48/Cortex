"""Phase 6 P6-03: backfill ``learning_events.evidence_kind`` for existing rows (data only).

Mapping (LEARNER_STATE_ARCHITECTURE §4, deterministic):
  quiz, grade                                  -> observed
  revision                                     -> self_report
  session, study, lab, outcome, mistake, recall, doubt -> activity
  practice with key ``practice:<id>`` that matches a ``practice_interactions`` row
                                               -> observed, source_type='practice_interaction'
  practice without such a link                 -> activity (D30, default applied by the orchestrator,
                                                  owner not yet decided)
Other types (for example chat, consolidated) stay NULL and are reported.

Only rows whose ``evidence_kind`` is NULL are touched, so a second run changes nothing.

Usage (from backend/):
    .venv/bin/python scripts/phase6_backfill_evidence.py --database-url sqlite:////path/to/copy.db
    .venv/bin/python scripts/phase6_backfill_evidence.py --database-url sqlite:////path/to/copy.db --apply

Default is a dry run: counts are printed and the transaction is rolled back. Never point this
at backend/student_os.db without owner approval (D26). Run the app's startup (migrate_schema)
first so the P6-01 columns exist.
"""

from __future__ import annotations

import argparse
import re
from collections import Counter

from sqlalchemy import create_engine, text

EVIDENCE_BY_TYPE = {
    "quiz": "observed",
    "grade": "observed",
    "revision": "self_report",
    "session": "activity",
    "study": "activity",
    "lab": "activity",
    "outcome": "activity",
    "mistake": "activity",
    "recall": "activity",
    "doubt": "activity",
}
PRACTICE_KEY = re.compile(r"^practice:(\d+)$")
REQUIRED_COLUMNS = {"source_type", "source_id", "evidence_kind", "event_key"}


def classify(event_type, event_key, practice_ids):
    """Return ``(evidence_kind, source_type, source_id)``, or None when the type is not mapped."""
    if event_type == "practice":
        match = PRACTICE_KEY.match(event_key or "")
        if match and int(match.group(1)) in practice_ids:
            return "observed", "practice_interaction", int(match.group(1))
        return "activity", None, None
    kind = EVIDENCE_BY_TYPE.get(event_type)
    return None if kind is None else (kind, None, None)


def _counts(conn) -> Counter:
    rows = conn.execute(
        text("SELECT event_type, COALESCE(evidence_kind, 'NULL') FROM learning_events")
    ).fetchall()
    return Counter((etype, kind) for etype, kind in rows)


def backfill(database_url: str, apply: bool) -> dict:
    """Map every NULL ``evidence_kind``. Commits only when ``apply`` is true."""
    engine = create_engine(database_url)
    try:
        with engine.connect() as conn:
            cols = {row[1] for row in conn.execute(text("PRAGMA table_info(learning_events)"))}
            if not REQUIRED_COLUMNS <= cols:
                raise RuntimeError(
                    "learning_events lacks the P6-01 columns; start the app (migrate_schema) first"
                )
            try:
                practice_ids = {row[0] for row in conn.execute(text("SELECT id FROM practice_interactions"))}
            except Exception:  # table missing: no link can exist
                practice_ids = set()
            before = _counts(conn)
            pending = conn.execute(
                text("SELECT id, event_type, event_key FROM learning_events WHERE evidence_kind IS NULL ORDER BY id")
            ).fetchall()
            updated = 0
            unmapped: Counter = Counter()
            for row_id, event_type, event_key in pending:
                target = classify(event_type, event_key, practice_ids)
                if target is None:
                    unmapped[event_type] += 1
                    continue
                kind, source_type, source_id = target
                conn.execute(
                    text(
                        "UPDATE learning_events SET evidence_kind = :kind, source_type = :stype, "
                        "source_id = :sid WHERE id = :id AND evidence_kind IS NULL"
                    ),
                    {"kind": kind, "stype": source_type, "sid": source_id, "id": row_id},
                )
                updated += 1
            after = _counts(conn)
            if apply:
                conn.commit()
            else:
                conn.rollback()
    finally:
        engine.dispose()
    return {"before": before, "after": after, "updated": updated, "unmapped": dict(unmapped)}


def _print_table(title: str, counts: Counter) -> None:
    print(title)
    for (etype, kind), n in sorted(counts.items()):
        print(f"  {etype:<12} {kind:<12} {n}")


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--database-url", required=True, help="SQLAlchemy URL of a COPY, not student_os.db")
    parser.add_argument("--apply", action="store_true", help="commit the changes (default: dry run)")
    args = parser.parse_args(argv)
    result = backfill(args.database_url, apply=args.apply)
    _print_table("before (event_type, evidence_kind):", result["before"])
    _print_table("after  (event_type, evidence_kind):", result["after"])
    print(f"updated: {result['updated']}  unmapped: {result['unmapped']}  applied: {args.apply}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

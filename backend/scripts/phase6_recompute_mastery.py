"""Phase 6 P6-11: one-shot recompute of every topic's stored mastery cache.

Refreshes ``topics.mastery_score``, ``mastery_classification``, ``mastery_stage``, ``mastery_gate_json``,
``mastery_state`` and ``mastery_method`` from the learning events, using the same functions the app
uses on every event write. It fixes values that went stale between events (W4 B3) and fills
``mastery_state`` for topics that existed before P6-09.

A topic is written only when a value differs, so a second run changes nothing. No event is rewritten,
nothing is deleted, and no column is added.

Usage (from backend/):
    .venv/bin/python scripts/phase6_recompute_mastery.py --database-url sqlite:////path/to/copy.db
    .venv/bin/python scripts/phase6_recompute_mastery.py --database-url sqlite:////path/to/copy.db --apply

Default is a dry run: counts are printed and the transaction is rolled back. Never point this at
backend/student_os.db without owner approval (D26). Start the app (migrate_schema) on the copy first so
the P6-09 columns exist.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

REQUIRED_COLUMNS = {"mastery_state", "mastery_method"}


def _import_services(database_url: str):
    """Point the app's settings at the copy before importing it, so no import can open another DB."""
    os.environ["DATABASE_URL"] = database_url
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from app.models import Topic
    from app.services.kb import mastery
    from app.services.kb.mastery_policy import MASTERY_METHOD  # noqa: F401  (documents the method)

    return Topic, mastery


def recompute(database_url: str, apply: bool) -> dict:
    """Recompute every topic's cache. Commits only when ``apply`` is true."""
    Topic, mastery = _import_services(database_url)
    engine = create_engine(database_url)
    session = sessionmaker(bind=engine, autoflush=False)()
    try:
        cols = {row[1] for row in session.execute(text("PRAGMA table_info(topics)"))}
        if not REQUIRED_COLUMNS <= cols:
            raise RuntimeError("topics lacks the P6-09 columns; start the app (migrate_schema) first")
        changed = 0
        total = 0
        by_state: dict[str, int] = {}
        for topic in session.query(Topic).order_by(Topic.id).all():
            total += 1
            events = mastery.topic_events(session, topic.user_id, topic.id)
            score = round(mastery._mastery_from_events(events), 4)
            classification = mastery.classify(score, mastery._observed_count(events))
            gate = mastery.topic_gate(session, topic.user_id, topic)
            want = {
                "mastery_score": score,
                "mastery_classification": classification,
                "mastery_stage": gate["stage"],
                "mastery_gate_json": json.dumps(gate, sort_keys=True),
                "mastery_state": gate["state"],
                "mastery_method": gate["method"],
            }
            by_state[gate["state"]] = by_state.get(gate["state"], 0) + 1
            if any(getattr(topic, key) != value for key, value in want.items()):
                for key, value in want.items():
                    setattr(topic, key, value)
                topic.mastery_updated_at = mastery.utcnow()
                changed += 1
        if apply:
            session.commit()
        else:
            session.rollback()
    finally:
        session.close()
        engine.dispose()
    return {"topics": total, "changed": changed, "by_state": by_state}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--database-url", required=True, help="SQLAlchemy URL of a COPY, not student_os.db")
    parser.add_argument("--apply", action="store_true", help="commit the changes (default: dry run)")
    args = parser.parse_args(argv)
    result = recompute(args.database_url, apply=args.apply)
    print(f"topics: {result['topics']}  changed: {result['changed']}  applied: {args.apply}")
    for state, n in sorted(result["by_state"].items()):
        print(f"  {state:<22} {n}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

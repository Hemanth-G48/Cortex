"""GAP-05 — practice mistake queue, SM-2 review scheduling and safe question import.

Wrong graded answers enter a review queue (``practice_review_state``); reviews are
idempotent (``practice_review_events``); bulk imports are batch-idempotent
(``question_import_batches``). All three tables are new and additive.
"""
from __future__ import annotations

import pytest
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.pool import StaticPool

NEW_TABLES = {"practice_review_state", "practice_review_events", "question_import_batches"}


class TestSchema:
    def test_new_tables_exist_on_a_fresh_database(self, db_session):
        names = set(inspect(db_session.get_bind()).get_table_names())
        assert NEW_TABLES <= names

    def test_new_tables_are_added_to_an_old_schema_and_old_rows_survive(self):
        import app.models  # noqa: F401 - registers every model on Base
        from app.database import Base

        engine = create_engine("sqlite://", poolclass=StaticPool)
        old_tables = [t for t in Base.metadata.sorted_tables if t.name not in NEW_TABLES]
        Base.metadata.create_all(bind=engine, tables=old_tables)
        with engine.begin() as conn:
            conn.execute(text(
                "INSERT INTO practice_questions (id, user_id, topic_id, question, answer, status, question_hash) "
                "VALUES (1, 1, 1, 'kept', 'x', 'approved', 'h1')"
            ))
        assert not (NEW_TABLES & set(inspect(engine).get_table_names()))

        # Startup runs create_all: the three tables appear, existing data is untouched.
        Base.metadata.create_all(bind=engine)
        assert NEW_TABLES <= set(inspect(engine).get_table_names())
        with engine.connect() as conn:
            assert conn.execute(text("SELECT question FROM practice_questions WHERE id = 1")).scalar() == "kept"

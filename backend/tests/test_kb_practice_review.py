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


class TestScheduleRating:
    """SM-2-style, deterministic. Rating order must be monotone: again < hard < good < easy."""

    def _interval(self, rating, ease=2.5, interval=10.0, reviews=2):
        from app.services.kb.practice_review import schedule_rating

        return schedule_rating(ease, interval, rating, reviews)

    def test_new_card_good_is_three_days_and_easy_is_longer(self):
        from app.services.kb.practice_review import schedule_rating

        assert schedule_rating(2.5, 0.0, "good", 0)[1] == pytest.approx(3.0)
        assert schedule_rating(2.5, 0.0, "easy", 0)[1] == pytest.approx(3.9)

    def test_intervals_are_monotone_in_rating(self):
        order = ["again", "hard", "good", "easy"]
        intervals = [self._interval(r)[1] for r in order]
        assert intervals == sorted(intervals) and len(set(intervals)) == 4

    def test_again_lowers_ease_and_comes_back_within_minutes(self):
        ease, interval = self._interval("again")
        assert ease == pytest.approx(2.3)
        assert interval == pytest.approx(10 / 1440)

    def test_hard_uses_one_point_two_and_good_uses_the_ease(self):
        assert self._interval("hard", interval=10.0)[1] == pytest.approx(12.0)
        assert self._interval("good", interval=10.0, ease=2.5)[1] == pytest.approx(25.0)

    def test_easy_adds_one_point_three_and_raises_ease(self):
        ease, interval = self._interval("easy", interval=10.0, ease=2.5)
        assert interval == pytest.approx(32.5)
        assert ease == pytest.approx(2.65)

    def test_ease_is_bounded_between_one_point_three_and_three(self):
        ease = 2.5
        for _ in range(20):
            ease = self._interval("again", ease=ease)[0]
        assert ease == pytest.approx(1.3)
        for _ in range(20):
            ease = self._interval("easy", ease=ease)[0]
        assert ease == pytest.approx(3.0)

    def test_interval_is_capped_at_365_days(self):
        from app.services.kb.practice_review import MAX_INTERVAL_DAYS

        assert MAX_INTERVAL_DAYS == 365
        assert self._interval("easy", interval=300.0)[1] == pytest.approx(365.0)

    def test_unknown_rating_is_rejected(self):
        with pytest.raises(ValueError):
            self._interval("meh")

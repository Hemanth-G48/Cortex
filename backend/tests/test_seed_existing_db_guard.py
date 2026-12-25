"""Seed data is written only into an empty database (Phase 6 F3).

Startup seeds used to add demo users and catalog rows, and backfill the owner's
own rows, on any database. The guard in ``app.seed`` makes them no-ops once a
user row exists. A fresh install must still get its demo data.
"""

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models import User
from app.seed import is_fresh_database, seed_database
from app.seed.student_planar import DEMO_TEACHER_USERNAME, seed_student_planar


@pytest.fixture
def empty_session():
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(bind=engine)
    session = sessionmaker(autocommit=False, autoflush=False, bind=engine)()
    yield session
    session.close()
    Base.metadata.drop_all(bind=engine)
    engine.dispose()


def _all_rows(db):
    """Every row of every table as sorted text: equal dumps mean nothing was added, removed or changed."""
    return {
        table.name: sorted(repr(tuple(row)) for row in db.execute(table.select()))
        for table in Base.metadata.sorted_tables
    }


def _startup_seeds(db):
    """Same order as the lifespan in main.py: decide freshness once, then seed."""
    fresh = is_fresh_database(db)
    seed_database(db, fresh=fresh)
    seed_student_planar(db, fresh=fresh)


def test_fresh_database_still_gets_demo_data(empty_session):
    assert is_fresh_database(empty_session)

    _startup_seeds(empty_session)

    owner = empty_session.query(User).filter(User.name == "Alex").one()
    assert owner.is_admin is True
    assert owner.username == "alex"  # STUDENT-PLANAR demo login filled in
    assert empty_session.query(User).filter(User.username == DEMO_TEACHER_USERNAME).one()
    rows = _all_rows(empty_session)
    assert rows["curriculum_courses"]
    assert rows["curriculum_subjects"]


def test_existing_database_receives_no_seed_rows(empty_session):
    # The owner as an older install left it: no demo login, not an admin.
    empty_session.add(User(name="Owner", current_level=1, total_xp=0, is_admin=False))
    empty_session.commit()
    before = _all_rows(empty_session)

    _startup_seeds(empty_session)

    empty_session.expire_all()
    assert _all_rows(empty_session) == before
    owner = empty_session.query(User).one()
    assert owner.username is None and owner.is_admin is False


def test_direct_seed_call_on_existing_database_is_a_no_op(empty_session):
    empty_session.add(User(name="Owner", current_level=1, total_xp=0))
    empty_session.commit()
    before = _all_rows(empty_session)

    seed_database(empty_session)  # no fresh argument: read from the database
    seed_student_planar(empty_session)

    empty_session.expire_all()
    assert _all_rows(empty_session) == before

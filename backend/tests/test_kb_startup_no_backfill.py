"""Startup never rewrites an existing database (Phase 6 fix D, upgrade check A7/A7b).

The KB index backfill used to run on every start: it created courses, tags and
concepts, rewrote concept rows and marked owner documents clean. On an
existing database startup now runs it only when ``KB_STARTUP_BACKFILL`` is on.
Rebuilding the index is an explicit action: ``POST /api/kb/admin/backfill``.
"""

from __future__ import annotations

import os
import sqlite3
import subprocess
import sys
from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.database import Base
from app.models import (
    Course,
    KbChunk,
    KbDocument,
    KbDocumentTag,
    KbEmbedding,
    KbJob,
    KbSource,
    KbTag,
    User,
)

BACKEND_DIR = Path(__file__).resolve().parents[1]
AUTH = "Authorization"

# Starts the real app lifespan (TestClient runs startup and shutdown), then
# checks one route. Runs in its own process, like upgrade-check.sh does.
_START_SCRIPT = """
from fastapi.testclient import TestClient
from main import app
with TestClient(app) as c:
    r = c.get("/api/health")
    print("HEALTH", r.status_code)
raise SystemExit(0 if r.status_code == 200 else 1)
"""


def _legacy_db(tmp_path: Path) -> Path:
    """An owner database with courses, KB documents, tags and an interrupted job."""
    path = tmp_path / "legacy.db"
    engine = create_engine(f"sqlite:///{path}")
    Base.metadata.create_all(bind=engine)
    with Session(engine) as db:
        owner = User(name="Owner")
        db.add(owner)
        db.flush()
        db.add(Course(title="Physics", user_id=owner.id))
        source = KbSource(user_id=owner.id, name="Notes")
        db.add(source)
        db.flush()
        text = "Forces and energy #physics"
        doc = KbDocument(
            user_id=owner.id,
            source_id=source.id,
            title="Lecture 1",
            doc_type="md",
            status="unchanged",
            extracted_text=text,
            embedding_dirty=True,
            tags_dirty=True,
            graph_dirty=True,
        )
        db.add(doc)
        db.flush()
        db.add(KbChunk(user_id=owner.id, document_id=doc.id, seq=0, content=text,
                       char_start=0, char_end=len(text)))
        db.add(KbTag(user_id=owner.id, name="physics", kind="inline"))
        db.add(KbJob(user_id=owner.id, job_type="reindex", status="interrupted",
                     ref_type="documents", ref_ids_json=f"[{doc.id}]", total_items=1))
        db.commit()
    engine.dispose()
    return path


def _rows_by_table(path: Path) -> dict[str, list[str]]:
    con = sqlite3.connect(path)
    try:
        names = [r[0] for r in con.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
        return {t: sorted(repr(tuple(r)) for r in con.execute(f'SELECT * FROM "{t}"')) for t in names}
    finally:
        con.close()


def _start_app(db_path: Path, scratch: Path, **env: str) -> None:
    scratch.mkdir(parents=True, exist_ok=True)
    child_env = {
        **os.environ,
        "DATABASE_URL": f"sqlite:///{db_path}",
        "CALENDAR_DB_PATH": str(scratch / "calendar.db"),
        "UPLOAD_DIR": str(scratch / "uploads"),
        "EMBEDDINGS_BACKEND": "hash",
        "KB_RERANK_ENABLED": "false",
        "AI_ENABLED": "false",
        "KB_LOCAL_ONLY": "true",
        "KB_WATCH_ENABLED": "false",
        "KB_JOBS_SYNC": "true",
        "KB_STARTUP_BACKFILL": "false",
        **env,
    }
    proc = subprocess.run(
        [sys.executable, "-c", _START_SCRIPT],
        cwd=BACKEND_DIR,
        env=child_env,
        capture_output=True,
        text=True,
        timeout=900,
    )
    assert proc.returncode == 0, proc.stderr[-3000:]


def test_legacy_database_rows_are_identical_after_two_starts(tmp_path):
    db_path = _legacy_db(tmp_path)
    before = _rows_by_table(db_path)

    _start_app(db_path, tmp_path / "start1")
    after_first = _rows_by_table(db_path)
    _start_app(db_path, tmp_path / "start2")
    after_second = _rows_by_table(db_path)

    for label, after in (("start 1", after_first), ("start 2", after_second)):
        changed = [t for t in before if before[t] != after.get(t)]
        assert changed == [], f"{label} changed rows in: {changed}"


def test_opt_in_flag_restores_startup_backfill(tmp_path):
    """Proves the test above can fail: with the flag on, startup does run the backfill."""
    db_path = _legacy_db(tmp_path)

    _start_app(db_path, tmp_path / "start1", KB_STARTUP_BACKFILL="true")

    con = sqlite3.connect(db_path)
    try:
        assert con.execute("SELECT status FROM kb_jobs").fetchone()[0] == "done"
    finally:
        con.close()


def _signup(client, uname="kb-startup-user", email="kb-startup@test.com"):
    resp = client.post("/api/auth/signup", json={
        "name": "Startup", "username": uname, "email": email,
        "password": "pass123", "role": "student",
    })
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _make_doc(db, user_id: int, title: str, text: str) -> int:
    doc = KbDocument(
        user_id=user_id, title=title, doc_type="md", status="unchanged",
        extracted_text=text, embedding_dirty=True, tags_dirty=True, graph_dirty=True,
    )
    db.add(doc)
    db.flush()
    db.add(KbChunk(user_id=user_id, document_id=doc.id, seq=0, content=text,
                   char_start=0, char_end=len(text)))
    db.commit()
    return doc.id


def test_explicit_reindex_populates_derived_tables(client, db_session):
    token = _signup(client)
    user = db_session.query(User).filter(User.username == "kb-startup-user").one()
    _make_doc(db_session, user.id, "Lecture", "Forces and energy #physics")
    _make_doc(db_session, user.id, "Lab", "Titration notes #chemistry")
    headers = {AUTH: f"Bearer {token}"}

    # Before the explicit action the index is visibly out of date.
    assert client.get("/api/kb/stats", headers=headers).json()["dirty_documents"] == 2

    resp = client.post("/api/kb/admin/backfill", headers=headers)
    assert resp.status_code == 200, resp.text

    db_session.expire_all()
    assert client.get("/api/kb/stats", headers=headers).json()["dirty_documents"] == 0
    assert db_session.query(KbEmbedding).filter(KbEmbedding.user_id == user.id).count() > 0
    assert db_session.query(KbTag).filter(KbTag.user_id == user.id).count() > 0
    assert db_session.query(KbDocumentTag).count() > 0


def test_keyword_search_answers_before_explicit_reindex(client, db_session):
    """Before a reindex the owner's notes have no embeddings or tags. Keyword search
    still finds them (FTS over the existing chunks), so the feature degrades instead
    of failing; /api/kb/stats shows how many documents are waiting."""
    token = _signup(client, uname="kb-degraded-user", email="kb-degraded@test.com")
    user = db_session.query(User).filter(User.username == "kb-degraded-user").one()
    _make_doc(db_session, user.id, "Lecture on pendulums", "A pendulum swings with period")
    headers = {AUTH: f"Bearer {token}"}

    resp = client.get("/api/kb/search", params={"q": "pendulum"}, headers=headers)
    assert resp.status_code == 200, resp.text
    assert "Lecture on pendulums" in resp.text
    assert client.get("/api/kb/stats", headers=headers).json()["dirty_documents"] == 1

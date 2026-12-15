import logging
import os
from datetime import datetime
from typing import List

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.models import KbDocument, KbSource, Note, Goal, User
from app.schemas.note import NoteCreate, NotePinResponse, NoteResponse, GoalCreate, GoalResponse
from app.services.kb import KbService, lifecycle
from app.services.kb.embedder import embed_after_ingest
from app.services.kb.pipeline import ingest_document

router = APIRouter(prefix="/api", tags=["notes"])
logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# DB-notes → KB bridge (audit defects #15/#78/#94)
#
# Notes written in the app are mirrored as markdown files inside a dedicated
# KB source ("App Notes") so they show up in vault search, the knowledge graph
# and every other KB surface without a second editing system.
# ---------------------------------------------------------------------------

APP_NOTES_SOURCE_NAME = "App Notes (DB bridge)"
APP_NOTES_REL = "app-notes"


def _app_notes_root() -> str:
    """Settings-rooted directory for the App Notes mirror source.

    Previously ``second_brain/app-notes`` resolved against the process CWD,
    so the mirror moved depending on where the server was started.
    """
    return os.path.join(settings.UPLOAD_DIR, "second_brain", "app-notes")


def _mirror_source(db: Session) -> KbSource | None:
    """The owner's existing mirror source. Never creates one."""
    owner = db.query(User).order_by(User.id).first()
    if owner is None:
        return None
    return (
        db.query(KbSource)
        .filter(KbSource.name == APP_NOTES_SOURCE_NAME, KbSource.user_id == owner.id)
        .first()
    )


def _mirror_document(db: Session, src: KbSource, note_id: int) -> KbDocument | None:
    """The mirror document for one note, scoped to the mirror source's owner."""
    return (
        db.query(KbDocument)
        .filter(
            KbDocument.user_id == src.user_id,
            KbDocument.source_id == src.id,
            KbDocument.path_rel == f"{APP_NOTES_REL}/{note_id}.md",
        )
        .first()
    )


def _app_notes_source(db: Session) -> KbSource | None:
    """The dedicated mirror source, created on first use."""
    root = _app_notes_root()
    src = _mirror_source(db)
    if src is not None:
        # Normalize an existing legacy CWD-relative source to the settings
        # root so the mirror stays under the configured upload directory.
        if src.root_path != root or not os.path.isdir(root):
            os.makedirs(root, exist_ok=True)
            if src.root_path != root:
                src.root_path = root
                db.add(src)
                db.commit()
                db.refresh(src)
        return src
    user = db.query(User).first()
    if user is None:
        return None
    os.makedirs(root, exist_ok=True)
    src = KbSource(
        user_id=user.id,
        name=APP_NOTES_SOURCE_NAME,
        source_type="vault_folder",
        root_path=root,
        enabled=True,
    )
    db.add(src)
    db.commit()
    db.refresh(src)
    return src


def _mirror_note_to_kb(db: Session, note: Note) -> None:
    """Create/update the KB mirror document for a DB note. Never raises."""
    # Read the fields before the try: after a failed flush the ORM object is
    # expired, and touching it in the handler would raise a second error.
    note_id, title, content = note.id, note.title, note.content or ""
    try:
        from app.services.kb.auto_sync import _stage

        src = _app_notes_source(db)
        if src is None:
            return
        rel_path = f"{APP_NOTES_REL}/{note_id}.md"
        body = f"# {title}\n\n{content}\n"
        # The path is part of the digest so identical notes get distinct hashes:
        # the KB's (user_id, content_hash) index is unique per user.
        digest = KbService.content_hash(f"{rel_path}\n{body}".encode("utf-8"))

        doc = _mirror_document(db, src, note_id)
        if doc is not None and doc.content_hash == digest:
            return  # unchanged
        if doc is None:
            doc = KbDocument(
                user_id=src.user_id,
                source_id=src.id,
                path_rel=rel_path,
                title=title,
                doc_type="md",
                status="new",
            )
        else:
            doc.status = "changed"
            doc.title = title
        # Cleared until ingest and embed succeed, so a failed mirror is retried
        # by the next save of the same body instead of matching the early return.
        doc.content_hash = None
        doc.file_path = _stage(src, rel_path, body)
        db.add(doc)
        db.commit()
        db.refresh(doc)
        result = ingest_document(db, doc)
        if result.get("status") == "ok":
            # The mirror is a normal KB document: embed its chunks (re_chunk
            # cleared stale vectors on update) and queue the background
            # tag/graph refresh, matching the upload and web-clip flows.
            embedded = embed_after_ingest(db, src.user_id, [doc.id])
            try:
                lifecycle.schedule_refresh(db, src.user_id, [doc.id])
            except Exception:  # noqa: BLE001 — the mirror itself has succeeded
                logger.exception(
                    "Could not schedule the index refresh for mirrored note document %s",
                    doc.id,
                )
                db.rollback()
            db.refresh(doc)
            # embed_after_ingest reports its own failures as an "error" key.
            if not embedded.get("error"):
                doc.content_hash = digest
                db.add(doc)
                db.commit()
    except Exception:  # noqa: BLE001 — mirroring must never break note CRUD
        # Roll back first: logging needs a usable session. The note row was
        # committed before the mirror ran, so it is not affected.
        db.rollback()
        logger.exception("Could not mirror note %s to the KB", note_id)


def _remove_note_mirror(db: Session, note_id: int) -> None:
    """Drop the KB mirror document when the DB note is deleted."""
    try:
        src = _mirror_source(db)
        doc = _mirror_document(db, src, note_id) if src is not None else None
        if doc is not None:
            # Reuse the single KB delete path so chunks, vectors, versions
            # and graph edges go with the mirror document.
            KbService.delete_document(db, doc)
            db.commit()
    except Exception:  # noqa: BLE001
        db.rollback()


# -- Notes --
@router.get("/notes", response_model=List[NoteResponse])
def list_notes(db: Session = Depends(get_db)):
    return (
        db.query(Note)
        .order_by(Note.pinned.desc(), Note.created_date.desc(), Note.id.desc())
        .all()
    )


@router.get("/courses/{course_id}/notes", response_model=List[NoteResponse])
def list_course_notes(course_id: int, db: Session = Depends(get_db)):
    return db.query(Note).filter(Note.course_id == course_id).order_by(Note.pinned.desc(), Note.id.desc()).all()


@router.post("/notes", response_model=NoteResponse)
def create_note(data: NoteCreate, db: Session = Depends(get_db)):
    payload = data.model_dump()
    payload["updated_at"] = datetime.now()
    note = Note(**payload)
    db.add(note)
    db.commit()
    db.refresh(note)
    _mirror_note_to_kb(db, note)
    return note


@router.put("/notes/{note_id}", response_model=NoteResponse)
def update_note(note_id: int, data: NoteCreate, db: Session = Depends(get_db)):
    note = db.query(Note).filter(Note.id == note_id).first()
    if not note:
        raise HTTPException(404, "Note not found")
    for key, val in data.model_dump().items():
        setattr(note, key, val)
    note.updated_at = datetime.now()
    db.commit()
    db.refresh(note)
    _mirror_note_to_kb(db, note)
    return note


@router.put("/notes/{note_id}/pin", response_model=NotePinResponse)
def pin_note(note_id: int, db: Session = Depends(get_db)):
    note = db.query(Note).filter(Note.id == note_id).first()
    if not note:
        raise HTTPException(404, "Note not found")
    note.pinned = not note.pinned
    note.updated_at = datetime.now()
    db.commit()
    return NotePinResponse(id=note.id, pinned=note.pinned)


@router.delete("/notes/{note_id}")
def delete_note(note_id: int, db: Session = Depends(get_db)):
    note = db.query(Note).filter(Note.id == note_id).first()
    if not note:
        raise HTTPException(404, "Note not found")
    db.delete(note)
    db.commit()
    _remove_note_mirror(db, note_id)
    return {"ok": True}


@router.delete("/goals/{goal_id}")
def delete_goal(goal_id: int, db: Session = Depends(get_db)):
    goal = db.query(Goal).filter(Goal.id == goal_id).first()
    if not goal:
        raise HTTPException(404, "Goal not found")
    db.delete(goal)
    db.commit()
    return {"ok": True}


# -- Goals --
@router.get("/goals", response_model=List[GoalResponse])
def list_goals(habit_id: int | None = None, db: Session = Depends(get_db)):
    q = db.query(Goal)
    if habit_id is not None:
        q = q.filter(Goal.habit_id == habit_id)
    return q.all()


@router.post("/goals", response_model=GoalResponse)
def create_goal(data: GoalCreate, db: Session = Depends(get_db)):
    goal = Goal(**data.model_dump())
    db.add(goal)
    db.commit()
    db.refresh(goal)
    return goal


@router.put("/goals/{goal_id}", response_model=GoalResponse)
def update_goal(goal_id: int, data: GoalCreate, db: Session = Depends(get_db)):
    goal = db.query(Goal).filter(Goal.id == goal_id).first()
    if not goal:
        raise HTTPException(404, "Goal not found")
    for key, val in data.model_dump().items():
        setattr(goal, key, val)
    db.commit()
    db.refresh(goal)
    return goal


@router.post("/goals/{goal_id}/complete", response_model=GoalResponse)
def complete_goal(goal_id: int, db: Session = Depends(get_db)):
    goal = db.query(Goal).filter(Goal.id == goal_id).first()
    if not goal:
        raise HTTPException(404, "Goal not found")
    goal.is_completed = True
    goal.progress_percentage = 100.0
    db.commit()
    db.refresh(goal)
    return goal

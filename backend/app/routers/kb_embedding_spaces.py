"""Embedding spaces — inspect them and migrate between embedding models
(Second Brain Phase 3). See ``services/kb/embedding_migration``.

Nothing here changes the active space except ``activate`` and ``rollback``,
and nothing deletes vectors except ``purge`` with the space's key as
confirmation.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.services.kb import embedding_migration as migration
from app.services.users import current_user

router = APIRouter(prefix="/api/kb/embedding-spaces", tags=["kb-embedding-spaces"])


class MigrationStart(BaseModel):
    # "fastembed" (a local sentence model) or "hash" (the deterministic fallback).
    provider: str
    model: str | None = None
    dim: int | None = None


class PurgeRequest(BaseModel):
    # Omit for a dry run. To delete, send the space's key exactly.
    confirm: str | None = None


def _call(fn, *args, **kwargs):
    """Turn a refused lifecycle request into a 409 that carries its reason."""
    try:
        return fn(*args, **kwargs)
    except migration.MigrationError as exc:
        status = 404 if "does not exist" in str(exc) else 409
        raise HTTPException(status_code=status, detail=str(exc)) from exc


@router.get("", response_model=dict)
def list_spaces(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Every registered space, which one is active, and migration progress."""
    return migration.overview(db, user.id)


@router.get("/{space_id}", response_model=dict)
def get_space(space_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return migration.describe(db, _call(migration.get_space, db, user.id, space_id))


@router.post("/migrate", response_model=dict, status_code=202)
def start_migration(
    body: MigrationStart, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    """Start building a new space beside the active one. Search is unaffected."""
    row = _call(migration.start, db, user.id, body.provider, body.model, body.dim)
    return migration.describe(db, row)


@router.post("/{space_id}/resume", response_model=dict, status_code=202)
def resume_migration(
    space_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    return migration.describe(db, _call(migration.resume, db, user.id, space_id))


@router.post("/{space_id}/cancel", response_model=dict)
def cancel_migration(
    space_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    return migration.describe(db, _call(migration.cancel, db, user.id, space_id))


@router.post("/{space_id}/validate", response_model=dict)
def validate_space(
    space_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    """Run every check and store the report. A failed check blocks activation."""
    return _call(migration.validate, db, user.id, space_id)


@router.post("/{space_id}/activate", response_model=dict)
def activate_space(
    space_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    """Switch retrieval to a validated space. The previous one is kept."""
    return migration.describe(db, _call(migration.activate, db, user.id, space_id))


@router.post("/rollback", response_model=dict)
def rollback_space(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Return to the space that was active before the last activation."""
    return _call(migration.rollback, db, user.id)


@router.post("/{space_id}/purge", response_model=dict)
def purge_space(
    space_id: int,
    body: PurgeRequest | None = None,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """Delete a retired or failed space's vectors. Without ``confirm`` this
    only reports what would be deleted."""
    return _call(migration.purge, db, user.id, space_id, body.confirm if body else None)

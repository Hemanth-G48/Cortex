"""Knowledge health + gap endpoints (Phase 3, Ideas 27–28)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.services.kb import health as health_svc
from app.services.kb import integrity as integrity_svc
from app.services.users import current_user

router = APIRouter(prefix="/api/kb", tags=["kb-health"])


@router.get("/integrity", response_model=dict)
def kb_integrity(
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """Audit the index against the documents it describes. Read-only.

    Reports vectors that no longer match their chunk, vectors and edges whose
    owner is gone, chunks with no vector, and duplicate-edge bloat. Hashes
    every chunk, so call it on demand rather than on every page load.
    """
    return integrity_svc.audit(db, current_user.id)


@router.post("/integrity/repair", response_model=dict)
def kb_integrity_repair(
    dry_run: bool = Query(default=True),
    rescan_duplicates: bool = Query(default=False),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """Repair what the audit finds. ``dry_run=true`` (the default) only reports.

    With ``dry_run=false`` affected documents are re-embedded in place and
    derived rows that point at nothing are removed. No document is deleted.
    """
    result = integrity_svc.repair(
        db, current_user.id, dry_run=dry_run, rescan_duplicates=rescan_duplicates
    )
    if not dry_run:
        health_svc.clear_health_cache()
    return result


@router.get("/health", response_model=dict)
def kb_health(
    refresh: bool = Query(default=False),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """Aggregate knowledge-health signals into a 0–100 score (phrase 67).

    Cached per user for a short TTL (single-flight); ``refresh=true`` forces
    a fresh computation. The full audit scans every document + edge, so the
    write-path no longer pays for it on every poll.
    """
    return health_svc.compute_health(db, current_user.id, refresh=refresh)


@router.get("/gaps", response_model=dict)
def kb_gaps(
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """List topic-coverage gaps (Idea 28, phrase 76).

    Built on the Phase-5 stub (``coverage_gaps``) for now; a real subject
    taxonomy feeds this in a later phase.
    """
    gaps = health_svc.coverage_gaps(db, current_user.id)
    threshold = 0.2  # KB_GAP_THRESHOLD default — topics below this are gaps.
    flagged = [g for g in gaps if g["coverage"] < threshold]
    return {
        "items": [
            {
                "topic": g["topic"],
                "coverage": g["coverage"],
                "is_gap": g["coverage"] < threshold,
            }
            for g in gaps
        ],
        "gaps": flagged,
        "threshold": threshold,
        "total": len(gaps),
    }

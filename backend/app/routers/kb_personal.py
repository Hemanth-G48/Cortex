"""Phase 8 — Personalization & Learning Memory router (Ideas 71–80).

Exposes the Phase 8 services under user-scoped endpoints:

- ``GET/PUT /api/users/me/preferences`` — learning profile (Idea 71).
- ``POST /api/kb/preferences/nudge`` — implicit style adjustment (phrase 25).
- ``GET /api/kb/gaps/concepts`` — concept-level knowledge gaps (Idea 72).
- ``POST /api/kb/explain/personalized`` — anchored, preference-aware explanation (Idea 73).
- ``GET /api/kb/memory``, ``POST /api/kb/memory/bump``, ``POST /api/kb/memory/decay`` — learning memory (Idea 79).
- ``GET /api/kb/recommend/next`` — single best next action (Idea 75, phrase 44).
- ``GET /api/kb/documents/{id}/connect-suggestions`` + confirm — connect (Idea 76).
- ``GET/POST /api/kb/suggestions/missing-notes`` + accept/dismiss — missing notes (Idea 77).
- ``POST /api/kb/outdated/scan``, review queue, resolve — outdated notes (Idea 78).

Every query filters ``user_id``; every generation is budget-capped.
"""

from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.services.kb import connect as connect_service
from app.services.kb import explain as explain_service
from app.services.kb import gap_engine as gap_engine_service
from app.services.kb import gap_history as gap_history_service
from app.services.kb import gaps as gaps_service
from app.services.kb import memory as memory_service
from app.services.kb import next_action as next_action_service
from app.services.kb import outdated as outdated_service
from app.services.kb import preferences as preferences_service
from app.services.kb import recommendations as recommendations_service
from app.services.kb import suggestions as suggestions_service
from app.services.users import current_user

router = APIRouter(prefix="/api", tags=["kb-personal"])


# ---------------------------------------------------------------------------
# Idea 71 — learning preference profile
# ---------------------------------------------------------------------------
class PreferencesRequest(BaseModel):
    # Numeric fields deliberately have NO ge/le bounds here: the service
    # (``preferences.upsert_preferences``) clamps them (Idea 71), so an
    # out-of-range client value must be clamped, not rejected with a 422.
    depth: str | None = Field(default=None, max_length=20)
    examples_vs_theory: float | None = None
    style: str | None = Field(default=None, max_length=20)
    session_length_mins: int | None = None
    # Audit defect #58: pomodoro break length (clamped by the service).
    pomodoro_break_mins: int | None = None
    explanation_style: str | None = Field(default=None, max_length=20)
    onboarding_completed: bool | None = None
    # Planning and recommendation fields (P8-07). Validated and clamped by the service.
    work_start: str | None = Field(default=None, max_length=5)
    work_end: str | None = Field(default=None, max_length=5)
    max_daily_study_minutes: int | None = None
    workload_tolerance: str | None = Field(default=None, max_length=10)
    planning_mode: str | None = Field(default=None, max_length=10)
    recommendation_domains_off: list[str] | None = Field(default=None, max_length=10)


@router.get("/users/me/preferences")
def get_my_preferences(
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """Flat values, plus ``values``, ``provenance`` (per-field source) and ``pending`` suggestions."""
    return preferences_service.preference_view(db, current_user.id)


@router.put("/users/me/preferences")
def update_my_preferences(
    body: PreferencesRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    view = preferences_service.upsert_preferences(
        db, current_user.id, body.model_dump(exclude_none=True)
    )
    db.commit()
    return view


@router.post("/users/me/preferences/{field}/reset")
def reset_my_preference(
    field: str,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    try:
        view = preferences_service.reset_field(db, current_user.id, field)
    except KeyError:
        raise HTTPException(404, f"Unknown preference: {field}")
    db.commit()
    return view


@router.post("/users/me/preferences/inferences/{key}/accept")
def accept_preference_inference(
    key: str,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    try:
        view = preferences_service.accept_inference(db, current_user.id, key)
    except LookupError:
        raise HTTPException(404, "No pending suggestion for that preference")
    db.commit()
    return view


@router.post("/users/me/preferences/inferences/{key}/reject")
def reject_preference_inference(
    key: str,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    try:
        view = preferences_service.reject_inference(db, current_user.id, key)
    except LookupError:
        raise HTTPException(404, "No pending suggestion for that preference")
    db.commit()
    return view


class NudgeRequest(BaseModel):
    feedback: str = Field(min_length=1, max_length=500)


@router.post("/kb/preferences/nudge")
def nudge_preferences(
    body: NudgeRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """Suggest a preference change from feedback. Nothing is applied until accepted."""
    result = preferences_service.nudge_for_feedback(db, current_user.id, body.feedback)
    db.commit()
    return result


# ---------------------------------------------------------------------------
# Idea 72 — concept-level knowledge gaps
# ---------------------------------------------------------------------------
@router.get("/kb/gaps/concepts")
def get_concept_gaps(
    limit: int = Query(default=20, ge=1, le=100),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    return {"items": gaps_service.concept_gaps(db, current_user.id, limit=limit)}


# ---------------------------------------------------------------------------
# Redesigned Gap Analysis — actionable learning/skill-gap engine
# ---------------------------------------------------------------------------
@router.get("/kb/gaps/domains")
def get_gap_domains(current_user: User = Depends(current_user)):
    """Available goals + domains for the Gap Analysis goal selector."""
    return {"goals": gap_engine_service.list_domains()}


@router.get("/kb/gaps/goal")
def get_goal_gaps(
    goal: str = Query(min_length=1, max_length=60),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """Goal/career-level Gap Analysis across all of the goal's domains.

    Returns the same actionable payload as the subject analysis (strengths,
    gaps with why/prereqs/learn/practice/next, phased learning path) plus a
    per-domain breakdown (Strong / Developing / Major gap).

    Results are saved per goal: the first request computes and stores the
    analysis; later requests return the saved copy (``cached: True``) without
    recomputing. Recompute happens only on the explicit
    ``POST /kb/gaps/goal/analyze`` or after a KB reindex.
    """
    if not gap_engine_service.goal_exists(goal):
        raise HTTPException(404, f"Unknown goal: {goal}")
    saved = gap_engine_service.load_saved_goal_gaps(db, current_user.id, goal)
    if saved is not None:
        return saved
    result = gap_engine_service.analyze_goal(db, current_user.id, goal)
    if result is None:
        raise HTTPException(404, f"Unknown goal: {goal}")
    result["cached"] = False
    result["analyzed_at"] = datetime.now(timezone.utc).isoformat()
    # Stored with the payload so later cached loads can diff the document
    # count and surface "new notes since this analysis".
    result["document_count"] = gap_engine_service.user_document_count(db, current_user.id)
    gap_engine_service.save_goal_gaps(db, current_user.id, goal, result)
    return result


@router.get("/kb/gaps/goal/history")
def goal_gaps_history(
    goal: str = Query(min_length=1, max_length=60),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """Snapshot log of this goal's gap analyses (oldest → newest).

    Each entry is a compact diffable snapshot (counts, coverage, per-gap/
    per-strength summaries) so the UI can show how the goal's gaps changed
    across re-analyses.
    """
    if not gap_engine_service.goal_exists(goal):
        raise HTTPException(404, f"Unknown goal: {goal}")
    return {"history": gap_history_service.list_gap_history(db, current_user.id, goal_key=goal)}


@router.post("/kb/gaps/goal/analyze")
def reanalyze_goal_gaps(
    goal: str = Query(min_length=1, max_length=60),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """Force a fresh Goal-level Gap Analysis and save the result.

    The only path that recomputes without a KB reindex — used by the UI's
    "Re-analyze" action so the user stays in control of when results update.
    """
    if not gap_engine_service.goal_exists(goal):
        raise HTTPException(404, f"Unknown goal: {goal}")
    result = gap_engine_service.analyze_goal(db, current_user.id, goal)
    if result is None:
        raise HTTPException(404, f"Unknown goal: {goal}")
    result["cached"] = False
    result["analyzed_at"] = datetime.now(timezone.utc).isoformat()
    result["document_count"] = gap_engine_service.user_document_count(db, current_user.id)
    gap_engine_service.save_goal_gaps(db, current_user.id, goal, result)
    return result


class GapNoteSource(BaseModel):
    document_id: int
    title: str | None = None


class CreateGapNoteRequest(BaseModel):
    """Draft a capture note for one gap ("Create note for this gap")."""

    name: str = Field(min_length=1, max_length=200)
    subject: str | None = Field(default=None, max_length=200)
    why: str | None = Field(default=None, max_length=2000)
    learn: list[str] | None = None
    practice: list[str] | None = None
    sources: list[GapNoteSource] | None = None


@router.post("/kb/gaps/note")
def create_gap_note(
    body: CreateGapNoteRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """Draft a ready-to-edit capture note (``status='draft'``) for a gap.

    Idempotent: re-creating a note for the same gap returns the existing
    draft with ``created=False`` instead of duplicating it.
    """
    try:
        doc, created = gap_engine_service.create_gap_note(
            db,
            current_user.id,
            body.name,
            subject=body.subject,
            why=body.why,
            learn=body.learn,
            practice=body.practice,
            sources=[s.model_dump() for s in (body.sources or [])],
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    return {
        "document": {"id": doc.id, "title": doc.title, "status": doc.status},
        "created": created,
    }


# ---------------------------------------------------------------------------
# Idea 73 — personalized explanations
# ---------------------------------------------------------------------------
class PersonalizedExplainRequest(BaseModel):
    concept: str = Field(min_length=1, max_length=500)
    depth: str | None = Field(default=None, max_length=20)
    document_ids: list[int] | None = None


@router.post("/kb/explain/personalized")
def explain_personalized(
    body: PersonalizedExplainRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    return explain_service.explain_personalized(
        db,
        current_user.id,
        body.concept,
        depth=body.depth,
        document_ids=body.document_ids,
    )


# ---------------------------------------------------------------------------
# Idea 79 — learning memory
# ---------------------------------------------------------------------------
@router.get("/kb/memory")
def get_memory(
    limit: int = Query(default=200, ge=1, le=500),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    return {"items": memory_service.get_memory(db, current_user.id, limit=limit)}


class MemoryBumpRequest(BaseModel):
    concept_ids: list[int] = Field(min_length=1, max_length=100)
    delta: float = Field(default=0.1, ge=0.0, le=1.0)
    source: str = Field(default="practice", max_length=20)


@router.post("/kb/memory/bump")
def bump_memory(
    body: MemoryBumpRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    touched = memory_service.bump(
        db, current_user.id, body.concept_ids, delta=body.delta, source=body.source
    )
    db.commit()
    return {"touched": touched}


@router.post("/kb/memory/decay")
def decay_memory(
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    touched = memory_service.decay(db, current_user.id)
    db.commit()
    return {"decayed": touched}


# ---------------------------------------------------------------------------
# Idea 75 — recommend next (phrase 44)
# ---------------------------------------------------------------------------
@router.get("/kb/recommend/next")
def recommend_next(
    limit: int = Query(default=1, ge=1, le=5),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    # One source (R5): the unified list, topics only, with the legacy topic keys kept.
    items = recommendations_service.next_items(db, current_user.id, limit=limit, commit_impressions=True)
    return {"items": items}


# ---------------------------------------------------------------------------
# Idea 76 — connect new documents to existing notes
# ---------------------------------------------------------------------------
@router.get("/kb/documents/{document_id}/connect-suggestions")
def connect_suggestions(
    document_id: int,
    limit: int = Query(default=5, ge=1, le=20),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    return connect_service.connect_suggestions(db, current_user.id, document_id, limit=limit)


class ConnectRequest(BaseModel):
    target_document_id: int
    relation: str = Field(default="RELATED", max_length=20)


@router.post("/kb/documents/{document_id}/connect")
def confirm_connect(
    document_id: int,
    body: ConnectRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    try:
        result = connect_service.confirm_connect(
            db, current_user.id, document_id, body.target_document_id, relation=body.relation
        )
    except ValueError as exc:
        raise HTTPException(404, str(exc))
    db.commit()
    return result


# ---------------------------------------------------------------------------
# Idea 77 — missing-note suggestions
# ---------------------------------------------------------------------------
@router.get("/kb/suggestions/missing-notes")
def list_missing_notes(
    status: str = Query(default="suggested", pattern="^(suggested|accepted|dismissed)$"),
    limit: int = Query(default=50, ge=1, le=200),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    return {"items": suggestions_service.list_suggestions(db, current_user.id, status=status, limit=limit)}


@router.post("/kb/suggestions/missing-notes")
def suggest_missing_notes(
    limit: int = Query(default=10, ge=1, le=50),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    items = suggestions_service.suggest_missing_notes(db, current_user.id, limit=limit)
    db.commit()
    return {"items": items}


@router.post("/kb/suggestions/{suggestion_id}/accept")
def accept_suggestion(
    suggestion_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    try:
        result = suggestions_service.accept_suggestion(db, current_user.id, suggestion_id)
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    db.commit()
    return result


@router.post("/kb/suggestions/{suggestion_id}/dismiss")
def dismiss_suggestion(
    suggestion_id: int,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    try:
        result = suggestions_service.dismiss_suggestion(db, current_user.id, suggestion_id)
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    db.commit()
    return result


# ---------------------------------------------------------------------------
# Idea 78 — outdated-note review queue
# ---------------------------------------------------------------------------
@router.post("/kb/outdated/scan")
def scan_outdated(
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    result = outdated_service.scan(db, current_user.id)
    db.commit()
    return result


@router.get("/kb/outdated/review")
def outdated_review(
    status: str = Query(default="open", pattern="^(open|updated|archived|dismissed)$"),
    limit: int = Query(default=50, ge=1, le=200),
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    return {"items": outdated_service.review_queue(db, current_user.id, status=status, limit=limit)}


class ResolveOutdatedRequest(BaseModel):
    # No regex here: the service validates the action and raises ValueError →
    # 400, so an invalid action surfaces as a 400 (not a Pydantic 422).
    action: str = Field(min_length=1, max_length=20)


@router.post("/kb/outdated/{note_id}/resolve")
def resolve_outdated(
    note_id: int,
    body: ResolveOutdatedRequest,
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    try:
        result = outdated_service.resolve(db, current_user.id, note_id, body.action)
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    db.commit()
    return result

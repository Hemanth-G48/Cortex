from typing import List

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import PomodoroSession, User
from app.schemas.pomodoro import PomodoroSessionBase, PomodoroSessionResponse
from app.services.users import current_user

router = APIRouter(prefix="/api", tags=["pomodoro"])


@router.get("/pomodoro-sessions", response_model=List[PomodoroSessionResponse])
def list_sessions(user: User = Depends(current_user), db: Session = Depends(get_db)):
    return (
        db.query(PomodoroSession)
        .filter(PomodoroSession.user_id == user.id)
        .order_by(PomodoroSession.start_time.desc())
        .all()
    )


@router.post("/pomodoro-sessions", response_model=PomodoroSessionResponse)
def create_session(
    data: PomodoroSessionBase,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    # Ownership always comes from the authenticated owner, never the request
    # body. PomodoroSessionBase (instead of PomodoroSessionCreate) lets clients
    # omit user_id while still ignoring it if an older client sends one.
    session = PomodoroSession(user_id=user.id, **data.model_dump())
    db.add(session)
    db.commit()
    db.refresh(session)
    return session


@router.delete("/pomodoro-sessions/{session_id}")
def delete_pomodoro_session(
    session_id: int,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    # Another user's session is reported as not found, not deleted.
    session = (
        db.query(PomodoroSession)
        .filter(PomodoroSession.id == session_id, PomodoroSession.user_id == user.id)
        .first()
    )
    if not session:
        raise HTTPException(404, "Pomodoro session not found")
    db.delete(session)
    db.commit()
    return {"ok": True}

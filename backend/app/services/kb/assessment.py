"""Server-side practice assessment (GAP-03 minimal + GAP-04).

``open_interaction`` records the question a session served as a pending
``PracticeInteraction``; any older pending row for the same user and topic is
superseded so it cannot be graded later.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy.orm import Session

from app.models import PracticeInteraction, PracticeQuestion

PENDING, ANSWERED, SUPERSEDED = "pending", "answered", "superseded"


def open_interaction(
    db: Session,
    user_id: int,
    question: PracticeQuestion,
    tier: str,
) -> PracticeInteraction:
    """Start a pending interaction for ``question``; supersede older pending ones."""
    (
        db.query(PracticeInteraction)
        .filter(
            PracticeInteraction.user_id == user_id,
            PracticeInteraction.topic_id == question.topic_id,
            PracticeInteraction.status == PENDING,
        )
        .update({PracticeInteraction.status: SUPERSEDED}, synchronize_session=False)
    )
    row = PracticeInteraction(
        user_id=user_id,
        question_id=question.id,
        topic_id=question.topic_id,
        tier=tier,
        status=PENDING,
    )
    db.add(row)
    db.flush()
    return row


__all__ = ["open_interaction", "PENDING", "ANSWERED", "SUPERSEDED"]

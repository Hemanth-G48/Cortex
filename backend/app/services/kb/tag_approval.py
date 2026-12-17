"""Which tag links may drive search filters and graph views (W6b-2).

Approval is decided per document-tag link (``KbDocumentTag.provenance``), never per tag
name: a name is shared by every link that uses it, so its ``KbTag.kind`` says nothing
about any one link. Only the AI auto-tagger writes ``provenance="ai"``; applying the
proposal sets ``"manual"``. Rule, manual and legacy NULL links stay visible. Default
applied by the orchestrator (D13), owner not yet decided.
"""

from __future__ import annotations

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models import KbDocumentTag


def approved_tag_clause():
    """SQL condition for a query that joins ``KbDocumentTag`` to its tag."""
    return func.coalesce(KbDocumentTag.provenance, "rule") != "ai"


def ensure_rule_link(db: Session, user_id: int, document_id: int, tag_id: int) -> bool:
    """Make sure a user-authored (rule) link exists. Returns True if a row was added.

    An unapproved AI link on the same note becomes a rule link, so the user's own
    tag stays visible. Manual and existing rule links are left as they are.
    """
    link = (
        db.query(KbDocumentTag)
        .filter(
            KbDocumentTag.user_id == user_id,
            KbDocumentTag.document_id == document_id,
            KbDocumentTag.tag_id == tag_id,
        )
        .first()
    )
    if link is None:
        db.add(KbDocumentTag(
            user_id=user_id, document_id=document_id, tag_id=tag_id, provenance="rule",
        ))
        return True
    if link.provenance == "ai":
        link.provenance = "rule"
    return False

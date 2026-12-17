"""Which tag links may drive search filters and graph views (W6b-2).

An AI-proposed tag is ``kind="auto"`` with ``provenance="ai"`` until the user applies
it; apply sets ``provenance="manual"``. Only unapproved auto tags are excluded. Default
applied by the orchestrator (D13), owner not yet decided.
"""

from __future__ import annotations

from sqlalchemy import func, or_

from app.models import KbDocumentTag, KbTag


def approved_tag_clause():
    """SQL condition for a query that joins ``KbDocumentTag`` and ``KbTag``."""
    return or_(
        func.coalesce(KbTag.kind, "inline") != "auto",
        KbDocumentTag.provenance == "manual",
    )

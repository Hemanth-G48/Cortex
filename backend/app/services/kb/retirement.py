"""Which documents retrieval may return (SB-1, Phase 5 W1-1).

A document is retired when its file vanished (``deleted``, set by the folder
sweep) or it was set aside as a duplicate (``archived``, set by
``neardup.archive_document``). Its rows and vectors stay, so retired documents
are excluded when retrieval runs instead of being purged.
"""

from __future__ import annotations

from sqlalchemy import select

from app.models import KbDocument

RETIRED_STATUSES = ("deleted", "archived")


def active_document_ids(user_id: int):
    """Select the ids of documents retrieval may return for ``user_id``. Use with ``.in_()``."""
    return select(KbDocument.id).where(
        KbDocument.user_id == user_id, KbDocument.status.notin_(RETIRED_STATUSES)
    )

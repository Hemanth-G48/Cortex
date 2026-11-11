"""Second Brain Knowledge Core services (Phase 1, Ideas 1–10).

Every query filters ``user_id`` — the per-user scoping rule (Idea 2, phrase 11).
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.config import settings
from app.models import KbDocument, KbEdge, KbSource

# Directories never indexed during a scan (Idea 3, phrase 24).
NOISE_DIRS = {".obsidian", ".git", ".trash", ".tmp", "node_modules", ".idea"}


def utcnow() -> datetime:
    """Naive UTC now — SQLite-friendly, avoids datetime.utcnow() deprecation."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


class KbService:
    """User-scoped helper queries for the Knowledge Core."""

    @staticmethod
    def get_source(db: Session, user_id: int, source_id: int) -> KbSource | None:
        return (
            db.query(KbSource)
            .filter(KbSource.id == source_id, KbSource.user_id == user_id)
            .first()
        )

    @staticmethod
    def get_document(db: Session, user_id: int, document_id: int) -> KbDocument | None:
        return (
            db.query(KbDocument)
            .filter(KbDocument.id == document_id, KbDocument.user_id == user_id)
            .first()
        )

    @staticmethod
    def content_hash(data: bytes) -> str:
        """SHA-256 of raw file bytes — never decoded text (Idea 8, phrase 80)."""
        return hashlib.sha256(data).hexdigest()

    @staticmethod
    def file_hash(path: str, block_size: int = 1 << 20) -> str:
        """SHA-256 of a file, read in blocks so large files never sit in memory.

        Produces the same digest as ``content_hash(open(path, 'rb').read())``.
        """
        digest = hashlib.sha256()
        with open(path, "rb") as fh:
            for block in iter(lambda: fh.read(block_size), b""):
                digest.update(block)
        return digest.hexdigest()

    @staticmethod
    def delete_document(db: Session, doc: KbDocument) -> None:
        """Delete a document row and every graph edge that touches it.

        The one delete path for documents. Chunks, vectors, versions and tag
        links go with the row through ORM cascades; edges have no cascade and
        SQLite does not enforce their foreign keys, so they are removed here.
        Deleting a document any other way leaves dangling edges behind. Never
        touches the file on disk. The caller commits.
        """
        db.query(KbEdge).filter(
            KbEdge.user_id == doc.user_id,
            or_(
                KbEdge.source_document_id == doc.id,
                KbEdge.target_document_id == doc.id,
            ),
        ).delete(synchronize_session=False)
        db.delete(doc)

    @staticmethod
    def get_duplicate_map(source: KbSource) -> dict[str, int]:
        """Load the source's persistent ``{path_rel: canonical_document_id}`` map."""
        data = KbService.json_loads(source.duplicate_map_json)
        return {str(k): int(v) for k, v in (data or {}).items()}

    @staticmethod
    def save_duplicate_map(source: KbSource, mapping: dict[str, int]) -> None:
        """Persist the path→canonical dedupe map back to the source row."""
        source.duplicate_map_json = KbService.json_dumps(mapping)

    @staticmethod
    def find_canonical(db: Session, user_id: int, content_hash: str) -> KbDocument | None:
        """Earliest row for (user, hash) — the dedupe canonical document."""
        return (
            db.query(KbDocument)
            .filter(
                KbDocument.user_id == user_id,
                KbDocument.content_hash == content_hash,
            )
            .order_by(KbDocument.id.asc())
            .first()
        )

    @staticmethod
    def record_duplicate(db: Session, user_id: int, canonical_id: int) -> KbEdge:
        """Upsert the DUPLICATE_OF self-loop edge on the canonical document.

        The edge's source == target == canonical row; ``weight`` counts how many
        duplicate files were seen (Idea 8, phrase 73).
        """
        # Sessions run with autoflush off, so an edge added earlier in this
        # transaction is invisible to the lookup below unless flushed first.
        # Without this, every call in a batch inserted a new self-loop row.
        db.flush()
        edge = (
            db.query(KbEdge)
            .filter(
                KbEdge.user_id == user_id,
                KbEdge.source_document_id == canonical_id,
                KbEdge.target_document_id == canonical_id,
                KbEdge.relation == "DUPLICATE_OF",
            )
            .first()
        )
        if edge:
            edge.weight = (edge.weight or 1) + 1
            db.add(edge)
            return edge
        edge = KbEdge(
            user_id=user_id,
            source_document_id=canonical_id,
            target_document_id=canonical_id,
            relation="DUPLICATE_OF",
            weight=1.0,
        )
        db.add(edge)
        return edge

    @staticmethod
    def bool_setting(name: str, default: bool = False) -> bool:
        """Read a boolean config knob defensively (Phase 3 kill switches).

        Returns ``default`` when the setting is absent, so older configs
        degrade safely instead of raising on a missing attribute.
        """
        value = getattr(settings, name, default)
        if value is None:
            return default
        if isinstance(value, str):
            return value.strip().lower() in ("1", "true", "yes", "on")
        return bool(value)

    @staticmethod
    def json_dumps(value: Any) -> str | None:
        if value is None:
            return None
        return json.dumps(value, ensure_ascii=False, default=str)

    @staticmethod
    def json_loads(text: str | None) -> Any:
        if not text:
            return None
        try:
            return json.loads(text)
        except (ValueError, TypeError):
            return None

    @staticmethod
    def token_estimate(text: str) -> int:
        """Rough token count (≈ chars/4) — Phase 2 embedding batch seam."""
        return max(1, len(text) // 4)

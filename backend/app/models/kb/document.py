"""KbDocument model — one indexed document in the Knowledge Core (Idea 1).

Deliberate design decision (arch review F1, remediation 2026-09): this model
intentionally stays a *single-row aggregate* rather than being split into
DocumentContent / DocumentMetadata / DocumentProcessingState tables. Reasons:

- SQLite + ``Base.metadata.create_all`` (no alembic) — a table split would
  need hand-written data migration for every existing install.
- Every KB service reads a mix of facets (scanner needs status + hash,
  pipeline needs text + flags, quality needs scores) — splitting would force
  joins through the hottest query path in the subsystem.
- 225+ service importers already depend on the flat attribute surface.

Instead of a schema split, the facets below are *documented and grouped* so
each concern has a visible home, and new columns must be added to the group
they belong to. If the KB subsystem keeps growing, revisit the split with a
real migration tool in place.

Facet groups (searchable via the section comments below):
- Identity/ownership: id, user_id, source_id, path_rel, file_path, doc_type
- Content: extracted_text, char_count, ocr flags, content_hash
- Metadata: frontmatter_json, outline_json, metadata_json, author,
  source_url, language, reading_time_seconds, doc_date
- Processing state: status, embedding/graph/tags/summary dirty flags,
  indexed_at, quality_score, quality_detail
- Versioning/dedupe: versions relationship, (user_id, content_hash) unique
"""

from __future__ import annotations

from datetime import date, datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    Column,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    func,
)
from sqlalchemy.orm import relationship

from app.database import Base


class KbDocument(Base):
    __tablename__ = "kb_documents"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    source_id = Column(Integer, ForeignKey("kb_sources.id"), nullable=True, index=True)
    path_rel = Column(String(1000), nullable=True)
    # Absolute path of the underlying file (scanned docs under the source root;
    # uploads under settings.UPLOAD_DIR) — lets ingest re-extract on reindex.
    file_path = Column(String(1000), nullable=True)
    # File-stat fast path: last seen file mtime (ns) + size. The folder
    # watcher polls the source every KB_WATCH_POLL_INTERVAL seconds; when a
    # file's stat matches these stamps the scanner skips it WITHOUT reading +
    # SHA-256-hashing its bytes (a full re-read of a large vault on every
    # poll is far too expensive). NULL until a scan has ingested the file.
    file_mtime_ns = Column(BigInteger, nullable=True)
    file_size = Column(BigInteger, nullable=True)
    title = Column(String(500), nullable=True)
    # pdf | md | txt | docx
    doc_type = Column(String(20), default="md")
    # SHA-256 of the raw file bytes (Idea 8, phrase 80) — NULL until ingested.
    content_hash = Column(String(64), nullable=True)
    char_count = Column(Integer, default=0)
    frontmatter_json = Column(Text, nullable=True)
    outline_json = Column(Text, nullable=True)
    metadata_json = Column(Text, nullable=True)
    extracted_text = Column(Text, nullable=True)
    # JSON list of the concept ids extracted for this note: the MENTIONS selection
    # (W2 review). NULL until the first extraction.
    mention_concept_ids = Column(Text, nullable=True)
    ocr_used = Column(Boolean, default=False)
    needs_ocr = Column(Boolean, default=False)
    # new | changed | unchanged | deleted | failed
    status = Column(String(20), default="new", index=True)
    # Why the last ingest failed (NULL after a successful ingest). Shown in
    # the UI so a failed document says what went wrong.
    last_error = Column(Text, nullable=True)
    # Daily-note date detected from the filename (Idea 4, phrase 38).
    doc_date = Column(Date, nullable=True)

    # ── Phase 2 metadata fields (Idea 13) ──
    author = Column(String(300), nullable=True)
    source_url = Column(String(1000), nullable=True)
    language = Column(String(20), nullable=True)
    reading_time_seconds = Column(Integer, nullable=True)

    # ── Phase 2 incremental-reindex dirty flags (Idea 20) ──
    # True when that stage's output is stale and must be recomputed. Each
    # stage clears its own flag only after succeeding (phrase 93).
    embedding_dirty = Column(Boolean, default=True)
    graph_dirty = Column(Boolean, default=True)
    tags_dirty = Column(Boolean, default=True)

    # ── Phase 4 note-quality scoring (Idea 39, phrase 84) ──
    # Cached 0–100 composite score + JSON detail {components, weights}.
    # Recomputed lazily on read and on content change (ingest).
    quality_score = Column(Integer, nullable=True)
    quality_detail = Column(Text, nullable=True)

    # ── Phase 9 summary staleness (Idea 86) ──
    # True when the document's content hash changed since its summary was
    # generated — the nightly summary job selects on this flag.
    summary_dirty = Column(Boolean, default=False)

    created_at = Column(DateTime, server_default=func.now())
    updated_at = Column(DateTime, nullable=True)
    indexed_at = Column(DateTime, nullable=True)

    # Dedupe safety net (Idea 8, phrase 71): one canonical row per (user,
    # content_hash). SQLite treats NULLs as distinct, so pending documents
    # without a hash are unaffected.
    __table_args__ = (
        Index("ix_kb_documents_user_hash", "user_id", "content_hash", unique=True),
        # Scan-path lookup: the folder scanner resolves (source_id, path_rel)
        # once per file on every scan. Without this index SQLite walked the
        # whole user document set per file (~4.5 GB of page reads per scan
        # cycle on a 1.5 k-file vault) — index-backed lookups make it trivial.
        Index("ix_kb_documents_source_path", "source_id", "path_rel"),
    )

    source = relationship("KbSource", back_populates="documents")
    chunks = relationship(
        "KbChunk",
        back_populates="document",
        cascade="all, delete-orphan",
        order_by="KbChunk.seq",
    )
    versions = relationship(
        "KbVersion",
        back_populates="document",
        cascade="all, delete-orphan",
        order_by="KbVersion.version_seq.desc()",
    )
    # Document↔tag association rows (Idea 14). Exposed so the tag endpoints
    # can read applied tags (``provenance`` rule|ai|manual) off the document.
    document_tags = relationship(
        "KbDocumentTag",
        back_populates="document",
        cascade="all, delete-orphan",
    )

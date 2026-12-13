"""MCP server exposing the Second Brain to external agents (stdio).

Run:  python -m app.mcp_server            (from ``backend/``)

Thin adapter: every tool delegates to the existing KB services (the same
search pipeline as ``POST /api/kb/search``). Identity is the single local
owner, or ``CORTEX_MCP_USER_ID`` if set; every query is scoped to that user.
"""

from __future__ import annotations

import functools
import logging
import os
import sys
from contextlib import contextmanager

from mcp.server.fastmcp import FastMCP
from sqlalchemy import inspect
from sqlalchemy.orm import Session

from app.database import SessionLocal, engine
from app.models import KbChunk, KbDocument, User
from app.services.kb import KbService
from app.services.kb.graph import backlinks
from app.services.kb.search import SearchFilters, run_pipeline
from app.services.users import owner_from_db

logger = logging.getLogger("cortex.mcp")
MAX_LIMIT = 50
# Tables the KB tools need; missing means the backend has not migrated this DB yet.
REQUIRED_TABLES = ("kb_documents", "kb_chunks", "kb_edges", "kb_embedding_spaces")
MODES = {"keyword", "semantic", "hybrid", "graph_fused"}


class ToolError(ValueError):
    """Safe, user-facing error (MCP returns the message, never a traceback)."""


def check_schema() -> None:
    have = set(inspect(engine).get_table_names())
    missing = [t for t in REQUIRED_TABLES if t not in have]
    if missing:
        raise ToolError(
            "The Cortex database has not been migrated (missing: " + ", ".join(missing)
            + "). Start the Cortex backend once, then retry."
        )


def _safe(fn):
    """Tool errors pass through; anything else is logged server-side and masked."""

    @functools.wraps(fn)
    def wrapper(*a, **kw):
        try:
            return fn(*a, **kw)
        except ToolError:
            raise
        except Exception:  # noqa: BLE001 — never leak SQL/tracebacks to the client
            logger.exception("MCP tool %s failed", fn.__name__)
            raise ToolError("Internal error while running the tool; see the server log.") from None

    return wrapper


def resolve_user_id(db: Session) -> int:
    raw = os.environ.get("CORTEX_MCP_USER_ID")
    if not raw:
        return owner_from_db(db).id
    if not raw.isdigit() or db.get(User, int(raw)) is None:
        raise ToolError("CORTEX_MCP_USER_ID does not match an existing user")
    return int(raw)


def _limit(value: int, default_max: int = MAX_LIMIT) -> int:
    if not isinstance(value, int) or isinstance(value, bool) or not 1 <= value <= default_max:
        raise ToolError(f"limit must be an integer between 1 and {default_max}")
    return value


def _doc(db: Session, user_id: int, document_id: int) -> KbDocument:
    doc = KbService.get_document(db, user_id, document_id) if isinstance(document_id, int) else None
    if doc is None or doc.status == "deleted":
        raise ToolError(f"Document {document_id} not found")
    return doc


def search_knowledge_impl(
    db: Session, user_id: int, query: str, limit: int = 8, mode: str = "hybrid",
    folder: str | None = None, tag: str | None = None, doc_type: str | None = None,
) -> list[dict]:
    if not isinstance(query, str) or not query.strip():
        raise ToolError("query must be a non-empty string")
    if mode not in MODES:
        raise ToolError(f"mode must be one of {sorted(MODES)}")
    res = run_pipeline(
        db, user_id, query.strip(), mode=mode, limit=_limit(limit),
        filters=SearchFilters(path_prefix=folder, tag=tag, doc_type=doc_type),
    )
    keys = ("document_id", "title", "source_path", "heading_path", "snippet", "score", "fusion_score", "rerank_score", "chunk_id", "char_start", "char_end")
    # graph-expanded neighbours lack the rerank fields, so default reranked to False.
    return [{**{k: h.get(k) for k in keys}, "reranked": bool(h.get("reranked"))} for h in res["items"]]


def get_document_impl(db: Session, user_id: int, document_id: int) -> dict:
    doc = _doc(db, user_id, document_id)
    chunks = (
        db.query(KbChunk.content)
        .filter(KbChunk.document_id == doc.id, KbChunk.user_id == user_id)
        .order_by(KbChunk.seq)
        .all()
    )
    return {
        "document_id": doc.id, "title": doc.title, "source_path": doc.path_rel,
        "doc_type": doc.doc_type, "content": "\n\n".join(c[0] for c in chunks),
    }


def get_backlinks_impl(db: Session, user_id: int, document_id: int, limit: int = 50, offset: int = 0) -> dict:
    doc = _doc(db, user_id, document_id)
    if not isinstance(offset, int) or offset < 0:
        raise ToolError("offset must be a non-negative integer")
    items, total = backlinks(db, user_id, doc.id, limit=_limit(limit), offset=offset)
    return {
        "total": total,
        "items": [
            {"document_id": b["id"], "title": b["title"], "source_path": b["path"], "relation": b["relation"]}
            for b in items
        ],
    }


def list_documents_impl(db: Session, user_id: int, limit: int = 20, offset: int = 0, folder: str | None = None) -> list[dict]:
    if not isinstance(offset, int) or offset < 0:
        raise ToolError("offset must be a non-negative integer")
    q = db.query(KbDocument).filter(KbDocument.user_id == user_id, KbDocument.status != "deleted")
    if folder:
        q = q.filter(KbDocument.path_rel.like(folder.rstrip("/") + "/%"))
    rows = q.order_by(KbDocument.id).offset(offset).limit(_limit(limit)).all()
    return [{"document_id": d.id, "title": d.title, "source_path": d.path_rel, "doc_type": d.doc_type} for d in rows]


@contextmanager
def _session():
    db = SessionLocal()
    try:
        check_schema()
        yield db, resolve_user_id(db)
    finally:
        db.close()


def build_server() -> FastMCP:
    mcp = FastMCP("cortex-second-brain")

    @mcp.tool()
    @_safe
    def search_knowledge(query: str, limit: int = 8, mode: str = "hybrid", folder: str | None = None, tag: str | None = None, doc_type: str | None = None) -> list[dict]:
        """Search the user's notes (keyword|semantic|hybrid|graph_fused). Returns excerpts with document id, title and source path."""
        with _session() as (db, uid):
            return search_knowledge_impl(db, uid, query, limit, mode, folder, tag, doc_type)

    @mcp.tool()
    @_safe
    def get_document(document_id: int) -> dict:
        """Get a document's full text and metadata by id."""
        with _session() as (db, uid):
            return get_document_impl(db, uid, document_id)

    @mcp.tool()
    @_safe
    def get_backlinks(document_id: int, limit: int = 50, offset: int = 0) -> dict:
        """List documents that link TO the given document (paged): {total, items}."""
        with _session() as (db, uid):
            return get_backlinks_impl(db, uid, document_id, limit, offset)

    @mcp.tool()
    @_safe
    def list_documents(limit: int = 20, offset: int = 0, folder: str | None = None) -> list[dict]:
        """Page through documents, optionally within a vault folder."""
        with _session() as (db, uid):
            return list_documents_impl(db, uid, limit, offset, folder)

    return mcp


if __name__ == "__main__":
    logging.basicConfig(stream=sys.stderr, level=logging.WARNING)  # stdout is the MCP channel
    build_server().run()  # stdio

"""Tool adapters: Second Brain research notes (PHASE9 §2.7 workflow 6).

Read tools wrap ``KbSearcher`` and ``research``; the L2 note write is
``notes.create_summary`` through the existing KbDocument create path (row +
``pipeline.re_chunk``, the pattern of ``gap_engine.create_gap_note``). Hard
delete is never registered for agents (decision 11). ``notes.tag`` adds tags
only; its compensation removes exactly the links it added.
"""

from __future__ import annotations

from app.models import KbChunk, KbDocument, KbDocumentTag, KbTag
from app.services.autonomy.tools.common import short, verify_result
from app.services.kb import KbService
from app.services.kb import research as research_service
from app.services.kb.pipeline import re_chunk
from app.services.kb.search import KbSearcher
from app.services.kb import tagger

#: Metadata origin for notes created by the approved summary action.
ORIGIN_SUMMARY = "autonomy_summary"


def _owned_document(db, ctx, document_id: int) -> KbDocument:
    doc = (
        db.query(KbDocument)
        .filter(KbDocument.id == document_id, KbDocument.user_id == ctx.user_id)
        .first()
    )
    if doc is None:
        raise LookupError(f"document not found: {document_id}")
    return doc


# ---------------------------------------------------------------------------
# L0 reads
# ---------------------------------------------------------------------------


def handle_notes_search(db, ctx, payload) -> dict:
    """``notes.search`` (L0) — ``KbSearcher.search``; ids, titles and bounded snippets only."""
    result = KbSearcher(db, ctx.user_id).search(payload.query, mode=payload.mode, limit=payload.limit)
    items = []
    for item in result.get("items") or []:
        if not isinstance(item, dict):
            continue
        items.append(
            {
                "document_id": item.get("document_id"),
                "chunk_id": item.get("chunk_id"),
                "title": short(item.get("title"), 200),
                "snippet": short(item.get("snippet"), 300),
                "score": item.get("score"),
                "mode": item.get("mode"),
                "sources": item.get("sources") or [],
            }
        )
    return {
        "items": items,
        "total": result.get("total", len(items)),
        "mode": result.get("mode", payload.mode),
        "page": result.get("page", 1),
        "page_size": result.get("page_size", payload.limit),
    }


def verify_notes_search(db, ctx, payload, result) -> dict:
    result = result or {}
    items = list(result.get("items") or [])
    shaped = all(isinstance(i, dict) and i.get("document_id") is not None for i in items)
    expected = {"within_limit": True, "items_shaped": True, "total_at_least_items": True}
    observed = {
        "within_limit": len(items) <= payload.limit,
        "items_shaped": shaped,
        "total_at_least_items": int(result.get("total") or 0) >= len(items),
    }
    ok = all(observed.values())
    return verify_result(expected, observed, ok=ok)


def handle_notes_explain(db, ctx, payload) -> dict:
    """``notes.explain`` (L0) — ``research.explain`` (summary, contributions, related, synthesis)."""
    return research_service.explain(db, ctx.user_id, payload.document_id, question=payload.question)


def verify_notes_explain(db, ctx, payload, result) -> dict:
    doc = (
        db.query(KbDocument)
        .filter(KbDocument.id == payload.document_id, KbDocument.user_id == ctx.user_id)
        .first()
    )
    expected = {
        "document_id": payload.document_id,
        "title": short(doc.title, 200) if doc is not None else None,
    }
    observed = {
        "document_id": (result or {}).get("document_id"),
        "title": short((result or {}).get("title"), 200),
    }
    # Titles may hold note-derived text; compare ids only for the read-back.
    ok = doc is not None and observed["document_id"] == expected["document_id"]
    return verify_result({"document_id": payload.document_id}, {"document_id": observed["document_id"]}, ok=ok)


# ---------------------------------------------------------------------------
# L1 drafts
# ---------------------------------------------------------------------------


def handle_notes_contributions(db, ctx, payload) -> dict:
    """``notes.contributions`` (L1) — ``research.extract_contributions`` for one owned note."""
    doc = _owned_document(db, ctx, payload.document_id)
    contributions = research_service.extract_contributions(db, ctx.user_id, doc)
    return {
        "document_id": doc.id,
        "title": short(doc.title, 200),
        "contributions": contributions,
    }


def verify_notes_contributions(db, ctx, payload, result) -> dict:
    rows = list((result or {}).get("contributions") or [])
    bounded = len(rows) <= 5
    shaped = all(isinstance(c, dict) and isinstance(c.get("statement"), str) for c in rows)
    expected = {"document_id": payload.document_id, "bounded": True, "shaped": True}
    observed = {"document_id": (result or {}).get("document_id"), "bounded": bounded, "shaped": shaped}
    ok = observed == expected
    return verify_result(expected, observed, ok=ok)


def handle_notes_draft_summary(db, ctx, payload) -> dict:
    """``notes.draft_summary`` (L1) — deterministic summary draft text, no row written."""
    entries = []
    for document_id in payload.document_ids:
        doc = _owned_document(db, ctx, document_id)
        entries.append(
            {
                "document_id": doc.id,
                "title": short(doc.title, 200) or f"document {doc.id}",
                "excerpt": short(doc.extracted_text, 400),
            }
        )
    title = short(payload.title or ("Summary draft: " + ", ".join(e["title"] for e in entries[:3])), 200)
    lines: list[str] = [f"# {title}", ""]
    for entry in entries:
        lines.append(f"## {entry['title']}")
        lines.append(entry["excerpt"] or "(no extracted text)")
        lines.append("")
    lines.append("_Draft only: review and edit before saving._")
    return {
        "title": title,
        "draft_text": "\n".join(lines),
        "document_ids": [e["document_id"] for e in entries],
        "text_only": True,
    }


def verify_notes_draft_summary(db, ctx, payload, result) -> dict:
    found = (
        db.query(KbDocument.id)
        .filter(KbDocument.user_id == ctx.user_id, KbDocument.id.in_(payload.document_ids))
        .count()
    )
    text = (result or {}).get("draft_text") or ""
    expected = {"documents": len(payload.document_ids), "documents_found": len(payload.document_ids), "text_nonempty": True}
    observed = {"documents": len(payload.document_ids), "documents_found": found, "text_nonempty": bool(str(text).strip())}
    ok = found == len(payload.document_ids) and observed["text_nonempty"]
    return verify_result(expected, observed, ok=ok)


def handle_notes_suggest_links(db, ctx, payload) -> dict:
    """``notes.suggest_links`` (L1) — suggested connections from ``research.related_papers``."""
    doc = _owned_document(db, ctx, payload.document_id)
    related = research_service.related_papers(db, ctx.user_id, doc.id, limit=payload.limit)
    suggestions = [
        {
            "document_id": item.get("document_id"),
            "title": short(item.get("title"), 200),
            "score": item.get("score"),
            "signals": item.get("signals") or {},
        }
        for item in related[: payload.limit]
        if isinstance(item, dict)
    ]
    return {"document_id": doc.id, "title": short(doc.title, 200), "suggestions": suggestions}


def verify_notes_suggest_links(db, ctx, payload, result) -> dict:
    suggestions = list((result or {}).get("suggestions") or [])
    ids = [s.get("document_id") for s in suggestions if s.get("document_id") is not None]
    owned = (
        db.query(KbDocument.id)
        .filter(KbDocument.user_id == ctx.user_id, KbDocument.id.in_(ids))
        .count()
        if ids
        else 0
    )
    expected = {"suggestions": len(suggestions), "within_limit": len(suggestions) <= payload.limit, "owned_targets": len(ids)}
    observed = {"suggestions": len(suggestions), "within_limit": len(suggestions) <= payload.limit, "owned_targets": owned}
    ok = observed["within_limit"] and owned == len(ids)
    return verify_result(expected, observed, ok=ok)


# ---------------------------------------------------------------------------
# L2 writes (approval required)
# ---------------------------------------------------------------------------


def handle_notes_create_summary(db, ctx, payload) -> dict:
    """``notes.create_summary`` (L2) — creates ONE new note; never edits existing notes."""
    content = payload.content
    doc = KbDocument(
        user_id=ctx.user_id,
        title=payload.title.strip()[:200],
        doc_type="md",
        status="new",
        extracted_text=content,
        char_count=len(content),
        content_hash=KbService.content_hash(content.encode("utf-8")),
        metadata_json=KbService.json_dumps(
            {"origin": ORIGIN_SUMMARY, "source_document_ids": list(payload.source_document_ids)}
        ),
    )
    db.add(doc)
    db.flush()
    chunks = re_chunk(db, doc)
    db.flush()
    return {
        "document_id": doc.id,
        "title": doc.title,
        "status": doc.status,
        "chunks": int(chunks),
        "source_document_ids": list(payload.source_document_ids),
    }


def verify_notes_create_summary(db, ctx, payload, result) -> dict:
    result = result or {}
    doc = (
        db.query(KbDocument)
        .filter(KbDocument.id == result.get("document_id"), KbDocument.user_id == ctx.user_id)
        .first()
    )
    chunks = (
        db.query(KbChunk.id).filter(KbChunk.document_id == doc.id, KbChunk.user_id == ctx.user_id).count()
        if doc is not None
        else 0
    )
    expected = {"document_id": result.get("document_id"), "chunks": result.get("chunks"), "status": "new"}
    observed = {
        "document_id": doc.id if doc is not None else None,
        "chunks": chunks,
        "status": doc.status if doc is not None else None,
    }
    return verify_result(expected, observed)


def compensate_notes_create_summary(db, ctx, payload, result) -> dict:
    """Delete the exact note row this action created (restores the pre-state)."""
    document_id = (result or {}).get("document_id")
    doc = (
        db.query(KbDocument)
        .filter(KbDocument.id == document_id, KbDocument.user_id == ctx.user_id)
        .first()
    )
    if doc is None:
        return {"deleted_document_id": None, "note": "already absent"}
    KbService.delete_document(db, doc)
    db.flush()
    return {"deleted_document_id": document_id}


def handle_notes_tag(db, ctx, payload) -> dict:
    """``notes.tag`` (L2) — adds tags only, through ``tagger.create_document_tag``."""
    doc = _owned_document(db, ctx, payload.document_id)
    link_rows = (
        db.query(KbDocumentTag)
        .filter(KbDocumentTag.user_id == ctx.user_id, KbDocumentTag.document_id == doc.id)
        .all()
    )
    link_snapshot = {row.id: (row.tag_id, row.provenance) for row in link_rows}
    existing_tag_ids = {
        tid for (tid,) in db.query(KbTag.id).filter(KbTag.user_id == ctx.user_id).all()
    }
    results = []
    for raw_name in payload.tags:
        tag, applied = tagger.create_document_tag(db, doc, raw_name)
        results.append(
            {
                "tag_id": tag.id,
                "name": short(tag.name, 100),
                "applied": int(applied),
                "created_tag": tag.id not in existing_tag_ids,
            }
        )
    db.flush()
    after = (
        db.query(KbDocumentTag)
        .filter(KbDocumentTag.user_id == ctx.user_id, KbDocumentTag.document_id == doc.id)
        .populate_existing()
        .all()
    )
    new_link_ids = sorted(row.id for row in after if row.id not in link_snapshot)
    promoted = {
        str(row.tag_id): link_snapshot[row.id][1]
        for row in after
        if row.id in link_snapshot and row.provenance != link_snapshot[row.id][1]
    }
    created_tag_ids = sorted({r["tag_id"] for r in results if r["created_tag"]})
    return {
        "document_id": doc.id,
        "tags": results,
        "_snapshot": {
            "existing_link_ids": sorted(link_snapshot),
            "promoted": promoted,
            "created_tag_ids": created_tag_ids,
        },
    }


def verify_notes_tag(db, ctx, payload, result) -> dict:
    tags = list((result or {}).get("tags") or [])
    linked = 0
    manual = 0
    for tag in tags:
        row = (
            db.query(KbDocumentTag)
            .filter(
                KbDocumentTag.user_id == ctx.user_id,
                KbDocumentTag.document_id == payload.document_id,
                KbDocumentTag.tag_id == tag.get("tag_id"),
            )
            .first()
        )
        if row is not None:
            linked += 1
            if row.provenance == "manual":
                manual += 1
    expected = {"tags": len(tags), "linked": len(tags), "manual": len(tags)}
    observed = {"tags": len(tags), "linked": linked, "manual": manual}
    ok = linked == len(tags) and manual == len(tags)
    return verify_result(expected, observed, ok=ok)


def compensate_notes_tag(db, ctx, payload, result) -> dict:
    """Remove the links this call added, restore promoted provenance, drop tags it created."""
    snap = (result or {}).get("_snapshot") or {}
    existing_ids = set(int(i) for i in (snap.get("existing_link_ids") or []))
    promoted = snap.get("promoted") or {}
    rows = (
        db.query(KbDocumentTag)
        .filter(KbDocumentTag.user_id == ctx.user_id, KbDocumentTag.document_id == payload.document_id)
        .all()
    )
    removed_links = 0
    restored = 0
    for row in rows:
        if row.id not in existing_ids:
            db.delete(row)
            removed_links += 1
        elif str(row.tag_id) in promoted and row.provenance != promoted[str(row.tag_id)]:
            row.provenance = promoted[str(row.tag_id)]
            restored += 1
    db.flush()
    removed_tags = 0
    for tag_id in snap.get("created_tag_ids") or []:
        still_used = (
            db.query(KbDocumentTag.id)
            .filter(KbDocumentTag.user_id == ctx.user_id, KbDocumentTag.tag_id == tag_id)
            .first()
        )
        if still_used is None:
            tag = db.query(KbTag).filter(KbTag.id == tag_id, KbTag.user_id == ctx.user_id).first()
            if tag is not None:
                db.delete(tag)
                removed_tags += 1
    db.flush()
    return {
        "removed_links": removed_links,
        "restored_provenance": restored,
        "removed_tags": removed_tags,
    }

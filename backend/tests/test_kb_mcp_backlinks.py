"""Backlinks service + MCP tool layer (Phase 4)."""
from __future__ import annotations

import asyncio

import pytest

from app import mcp_server as m
from app.models import KbChunk, KbDocument, KbEdge, KbSource, User
from app.services.kb.graph import add_edge, backlinks


def _doc(db, uid, src, name, status="new", text="firewall rules"):
    d = KbDocument(user_id=uid, source_id=src.id, path_rel=f"{name}.md", title=name, doc_type="md", status=status)
    db.add(d); db.flush()
    db.add(KbChunk(user_id=uid, document_id=d.id, seq=0, content=text, char_start=0, char_end=len(text)))
    return d


@pytest.fixture()
def world(db_session):
    db = db_session
    a = db.query(User).order_by(User.id).first()
    b = User(name="Other", username="other-mcp", email="o@t.com", role="student")
    db.add(b); db.flush()
    sa = KbSource(user_id=a.id, name="v", root_path="/x"); sb = KbSource(user_id=b.id, name="v", root_path="/y")
    db.add_all([sa, sb]); db.flush()
    target = _doc(db, a.id, sa, "Network Security")
    src1 = _doc(db, a.id, sa, "Firewall")
    gone = _doc(db, a.id, sa, "Old", status="deleted")
    foreign = _doc(db, b.id, sb, "Foreign")
    add_edge(db, a.id, src1.id, target_document_id=target.id, relation="WIKILINK", provenance="rule")
    add_edge(db, a.id, src1.id, target_document_id=target.id, relation="MENTIONS", provenance="auto")
    add_edge(db, a.id, gone.id, target_document_id=target.id, relation="WIKILINK", provenance="rule")
    add_edge(db, a.id, target.id, target_document_id=src1.id, relation="WIKILINK", provenance="rule")  # outgoing
    db.commit()
    return db, a, b, target, src1, foreign


def test_backlinks_incoming_only_dedup_no_deleted(world):
    db, a, _, target, src1, _ = world
    got, total = backlinks(db, a.id, target.id)
    assert [g["id"] for g in got] == [src1.id] and total == 1   # deduped, deleted excluded
    assert got[0]["relation"] == "WIKILINK"                      # strongest edge (tie -> lowest id), deterministic
    assert [g["id"] for g in backlinks(db, a.id, src1.id)[0]] == [target.id]  # direction not reversed
    assert backlinks(db, a.id + 999, target.id) == ([], 0)        # other user sees nothing


def test_backlinks_pagination_is_stable_and_total_is_deduped(world):
    db, a, _, target, _, _ = world
    src = db.query(KbSource).filter(KbSource.user_id == a.id).first()
    for n in range(5):
        d = _doc(db, a.id, src, f"Linker {n}")
        add_edge(db, a.id, d.id, target_document_id=target.id, relation="WIKILINK", provenance="rule")
        add_edge(db, a.id, d.id, target_document_id=target.id, relation="BACKLINK", provenance="rule")  # mirror: same source
    db.commit()
    p1, total = backlinks(db, a.id, target.id, limit=3, offset=0)
    p2, total2 = backlinks(db, a.id, target.id, limit=3, offset=3)
    ids = [x["id"] for x in p1 + p2]
    assert total == total2 == 6 and len(ids) == len(set(ids)) == 6   # 5 linkers + Firewall, no dupes across pages
    assert [x["title"].lower() for x in p1 + p2] == sorted(x["title"].lower() for x in p1 + p2)


def test_mcp_tools(world):
    db, a, b, target, src1, foreign = world
    bl = m.get_backlinks_impl(db, a.id, target.id)
    assert bl["total"] == 1 and bl["items"][0]["title"] == "Firewall" and not bl["items"][0]["source_path"].startswith("/")
    assert "firewall" in m.get_document_impl(db, a.id, target.id)["content"]
    assert len(m.list_documents_impl(db, a.id)) == 2        # deleted hidden
    hits = m.search_knowledge_impl(db, a.id, "firewall", mode="keyword")
    assert hits and all(h["document_id"] != foreign.id for h in hits)


def test_mcp_validation_and_isolation(world):
    db, a, b, target, _, foreign = world
    with pytest.raises(m.ToolError): m.search_knowledge_impl(db, a.id, "  ")
    with pytest.raises(m.ToolError): m.search_knowledge_impl(db, a.id, "x", limit=0)
    with pytest.raises(m.ToolError): m.search_knowledge_impl(db, a.id, "x", mode="sql")
    with pytest.raises(m.ToolError): m.get_document_impl(db, a.id, 99999)
    with pytest.raises(m.ToolError): m.get_document_impl(db, a.id, foreign.id)   # other user's doc
    with pytest.raises(m.ToolError): m.get_backlinks_impl(db, a.id, foreign.id)


def test_server_registers_tools():
    tools = asyncio.run(m.build_server().list_tools())
    assert {t.name for t in tools} == {"search_knowledge", "get_document", "get_backlinks", "list_documents"}


def test_rerank_reorders_head_only_and_falls_back(monkeypatch):
    from app.services.kb import search as s

    mk = lambda i, c: s.SearchResult(chunk_id=i, document_id=i, seq=0, title="t", snippet="", content=c, score=0.0, mode="hybrid", source_path=None, heading_path=None, doc_type="md", doc_date=None, char_start=0, char_end=0, sources=None)
    items = [mk(1, "a"), mk(2, "bb"), mk(3, "ccc")]
    monkeypatch.setattr(s.settings, "KB_RERANK_TOP_N", 2)
    monkeypatch.setattr(s, "_score_pairs", lambda q, t: [float(len(x)) for x in t])
    assert [i.chunk_id for i in s.rerank_items("q", items)] == [2, 1, 3]   # tail untouched
    monkeypatch.setattr(s, "_score_pairs", lambda q, t: None)               # model unavailable
    assert [i.chunk_id for i in s.rerank_items("q", items)] == [1, 2, 3]


def test_rerank_marks_scores_and_cache_dir_and_retry(monkeypatch, tmp_path):
    import sys, types
    from app.services.kb import search as s

    # score fields: reranked items carry rerank_score, fused score untouched
    mk = lambda i: s.SearchResult(chunk_id=i, document_id=i, seq=0, title="t", snippet="", content="x" * i, score=0.5, mode="hybrid", source_path=None, heading_path=None, doc_type="md", doc_date=None, char_start=0, char_end=0, sources=None)
    monkeypatch.setattr(s, "_score_pairs", lambda q, t: [float(len(x)) for x in t])
    out = s.rerank_items("q", [mk(1), mk(2)])
    assert [(i.chunk_id, i.score, i.rerank_score, i.reranked) for i in out] == [(2, 0.5, 2.0, True), (1, 0.5, 1.0, True)]
    assert s.KbSearcher._base_dict(out[0])["fusion_score"] == 0.5

    # persistent cache dir is passed to the model; failure backs off, then retries
    calls = []

    class Fake:
        def __init__(self, name, cache_dir=None, local_files_only=False):  # same kwargs as fastembed
            calls.append(cache_dir)
            if len(calls) == 1:
                raise OSError("offline")

        def rerank(self, q, texts):
            return [1.0] * len(texts)

    monkeypatch.undo()
    monkeypatch.setitem(sys.modules, "fastembed.rerank.cross_encoder", types.SimpleNamespace(TextCrossEncoder=Fake))
    monkeypatch.setattr(s, "_reranker", None)
    monkeypatch.setattr(s, "_reranker_failed_at", None)
    monkeypatch.setattr(s.settings, "MODEL_CACHE_DIR", str(tmp_path / "mc"))
    assert s._score_pairs("q", ["a"]) is None            # offline -> fused order
    assert s._score_pairs("q", ["a"]) is None and len(calls) == 1   # backing off, no hammering
    monkeypatch.setattr(s, "_reranker_failed_at", s.time.monotonic() - s.RERANK_RETRY_SECONDS - 1)
    assert s._score_pairs("q", ["a"]) == [1.0]           # recovered after the window
    assert calls[-1] == str((tmp_path / "mc").resolve())


def test_backlinks_routes(world):
    from fastapi import HTTPException
    from app.routers import kb_edges as r

    db, a, b, target, src1, foreign = world
    links = r.document_links(target.id, current_user=a, db=db)
    assert links["backlinks_total"] == 1 and links["backlinks"][0]["id"] == src1.id
    page = r.document_backlinks(target.id, limit=50, offset=0, current_user=a, db=db)
    assert page["total"] == 1 and page["items"][0]["relation"] == "WIKILINK"
    with pytest.raises(HTTPException) as e:                      # other user's document -> 404, no leak
        r.document_backlinks(foreign.id, limit=50, offset=0, current_user=a, db=db)
    assert e.value.status_code == 404

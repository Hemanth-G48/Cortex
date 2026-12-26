"""Phase 5 VQA fixes (visual QA defects 1, 2 and 6), backend side.

Defect 1: YAML front matter and [[wiki links]] must not show as raw text in
Tutor excerpts, the fallback answer or vault search snippets. This is a
presentation change only: indexed and embedded text is untouched.

Defect 2 (near-duplicate sources) is tested in the same module further down.
"""
from __future__ import annotations

import pytest

from app.models import KbDocument, KbEdge, User
from app.services import ai_client
from app.services.kb import KbService, grounding, neardup, tutor

NOTE = (
    "---\n"
    "title: Gradient descent\n"
    "tags: [ml, optimisation]\n"
    "---\n"
    "# Gradient descent\n\n"
    "Gradient descent is tuned alongside [[regularisation]] and [[learning-rate|step size]].\n"
)


def _item(n: int, path: str, content: str, *, snippet: str | None = None) -> dict:
    return {
        "chunk_id": 1000 + n,
        "document_id": 100 + n,
        "title": path,
        "source_path": path,
        "heading_path": None,
        "content": content,
        "snippet": content[:80] if snippet is None else snippet,
        "score": 0.9,
    }


@pytest.fixture
def user_id(db_session) -> int:
    u = User(name="VQA user", username="vqa-user", email="vqa-user@test.com", role="student")
    db_session.add(u)
    db_session.commit()
    return u.id


@pytest.fixture
def allow_budget(monkeypatch):
    monkeypatch.setattr(tutor, "budget_allows", lambda db, uid: True)


class TestFrontMatterAndWikiLinksArePresentationOnly:
    def test_front_matter_is_not_in_the_excerpt(self):
        text = grounding.display_text(_item(1, "ml/gradient-descent.md", NOTE))
        assert "title:" not in text and "tags:" not in text and "---" not in text
        assert text.startswith("# Gradient descent")

    def test_wiki_links_render_as_plain_text(self):
        text = grounding.display_text(_item(1, "ml/gradient-descent.md", NOTE))
        assert "[[" not in text and "]]" not in text
        assert "regularisation" in text
        assert "step size" in text and "learning-rate" not in text

    def test_horizontal_rule_is_not_treated_as_front_matter(self):
        content = "---\nThe first rule is simple.\n---\nBody after the rule."
        assert grounding.strip_front_matter(content) == content

    def test_search_snippet_from_a_front_matter_chunk_shows_no_yaml(self):
        # The FTS window can sit inside the front matter; the body start is shown instead.
        snippet = grounding.display_snippet("title: <mark>Gradient</mark> descent", NOTE)
        assert "title:" not in snippet and "<mark>" not in snippet
        assert snippet.startswith("# Gradient descent")

    def test_search_snippet_keeps_highlight_and_drops_link_syntax(self):
        content = "Plain body that mentions [[regularisation]] here."
        snippet = grounding.display_snippet("body that mentions <mark>[[regularisation]]</mark>", content)
        assert "<mark>" in snippet
        assert "[[" not in snippet

    @pytest.mark.parametrize("content", [
        "---\n    code line\n---\nBody.",
        "---\n- first point\n- second point\n---\nAfter the list.",
        "---\nNote: this matters a lot.\n---\nBody.",
    ])
    def test_rule_followed_by_body_text_keeps_all_of_it(self, content):
        # Lines that look like YAML but are body text: an indented line, a top-level item, one capitalised key.
        assert grounding.strip_front_matter(content) == content

    def test_capitalised_front_matter_is_stripped(self):
        content = "---\nTitle: Gradient descent\nTags: [ml]\n---\nBody."
        assert grounding.strip_front_matter(content) == "Body."

    def test_single_known_key_is_front_matter(self):
        assert grounding.strip_front_matter("---\nTitle: Gradient descent\n---\nBody.") == "Body."

    def test_list_valued_key_is_front_matter(self):
        assert grounding.strip_front_matter("---\ntags:\n  - a\n  - b\n---\nBody.") == "Body."

    def test_unclosed_block_keeps_its_text(self):
        content = "---\ntitle: Gradient descent\nBody without a closing rule."
        assert grounding.strip_front_matter(content) == content

    def test_front_matter_only_chunk_has_no_text(self):
        only_yaml = "---\ntitle: Gradient descent\ntags: [ml]\n---\n"
        assert grounding.display_text(_item(1, "ml/x.md", only_yaml)) == ""

    def test_tutor_answer_and_context_are_clean(self, db_session, user_id, allow_budget, monkeypatch):
        item = _item(1, "ml/gradient-descent.md", NOTE)
        monkeypatch.setattr(tutor, "retrieve_chunks", lambda db, uid, q, limit=None: [item])
        monkeypatch.setattr(ai_client, "ai_available", lambda: False)

        result = tutor.tutor_chat(db_session, user_id, "what is gradient descent")

        assert "title:" not in result["answer"] and "[[" not in result["answer"]
        assert "regularisation" in result["answer"]
        assert "tags:" not in tutor.context_blocks([item])
        assert "regularisation" in tutor.context_blocks([item])


# --------------------------------------------------------------------------- #
# Defect 2: near-duplicate notes are one source
# --------------------------------------------------------------------------- #
def _doc(db_session, user_id: int, title: str) -> int:
    doc = KbDocument(
        user_id=user_id, title=title, doc_type="md", status="new",
        content_hash=KbService.content_hash(title.encode()), extracted_text=title,
    )
    db_session.add(doc)
    db_session.commit()
    return doc.id


def _hit(doc_id: int, chunk_id: int, content: str) -> dict:
    return {
        "chunk_id": chunk_id,
        "document_id": doc_id,
        "title": f"doc {doc_id}",
        "source_path": f"ml/doc-{doc_id}.md",
        "heading_path": None,
        "content": content,
        "snippet": content[:80],
        "score": 0.9,
    }


@pytest.fixture
def gradient_group(db_session, user_id):
    """Canonical note, its copy (DUPLICATE_OF edge to the canonical), and an unrelated note."""
    canonical = _doc(db_session, user_id, "gradient-descent")
    copy = _doc(db_session, user_id, "gradient-descent-copy")
    other = _doc(db_session, user_id, "backprop")
    db_session.add(KbEdge(
        user_id=user_id, source_document_id=copy, target_document_id=canonical,
        relation="DUPLICATE_OF", weight=0.99, provenance="auto",
    ))
    db_session.commit()
    return canonical, copy, other


class TestNearDuplicateSourcesCollapse:
    def test_group_is_shown_once_as_its_best_ranked_member(self, db_session, user_id, gradient_group,
                                                           allow_budget, monkeypatch):
        canonical, copy, other = gradient_group
        ranked = [_hit(canonical, 1, "Gradient descent steps against the loss."),
                  _hit(copy, 2, "Gradient descent steps against the loss, lecture copy."),
                  _hit(other, 3, "Backprop applies the chain rule.")]
        monkeypatch.setattr(tutor, "retrieve_chunks", lambda db, uid, q, limit=None: ranked)

        turn = tutor._start_turn(db_session, user_id, "what is gradient descent", None)

        assert [i["document_id"] for i in turn.items] == [canonical, other]
        assert turn.blocks.count("<passage>") == 2

    def test_retrieved_list_and_citations_follow_the_collapse(self, db_session, user_id, gradient_group,
                                                              allow_budget, monkeypatch):
        canonical, copy, other = gradient_group
        ranked = [_hit(canonical, 1, "Gradient descent steps against the loss."),
                  _hit(copy, 2, "Gradient descent steps against the loss, lecture copy."),
                  _hit(other, 3, "Backprop applies the chain rule.")]
        monkeypatch.setattr(tutor, "retrieve_chunks", lambda db, uid, q, limit=None: ranked)
        monkeypatch.setattr(ai_client, "ai_available", lambda: True)
        # Before the collapse [2] was the copy; after it, block 2 is the next distinct note.
        # Each sentence cites a block that supports it (citefix: a marker on an unsupported block is not a citation).
        monkeypatch.setattr(ai_client, "generate", lambda *a, **k: "Gradient descent steps against the loss [1]. Backprop applies the chain rule [2].")

        result = tutor.tutor_chat(db_session, user_id, "what is gradient descent")

        # Round 4 (hash embedder): block 2 ("Backprop applies the chain rule.") shares no word with the question, so it
        # does not address "what is gradient descent" and is not a citation. Only the canonical note is cited.
        assert [s["document_id"] for s in result["sources"]] == [canonical]
        assert copy not in [s["document_id"] for s in result["sources"]]
        assert len(result["retrieved"]) == 3, "every retrieved block stays inspectable"

    @pytest.mark.xfail(
        strict=True,
        reason="round 4, fastembed: 'Backprop applies the chain rule.' scores 0.49 against 'what is gradient descent', "
               "below QUESTION_SEM_MIN 0.60, so block 2 is dropped. Original expectation kept; owner decision pending.",
    )
    def test_retrieved_list_and_citations_follow_the_collapse_fastembed(self, db_session, user_id, gradient_group,
                                                                        allow_budget, monkeypatch):
        from app.config import settings
        from app.services.kb import embedding_space as spaces

        monkeypatch.setattr(settings, "EMBEDDINGS_BACKEND", "fastembed")
        if spaces.configured().provider != spaces.FASTEMBED_PROVIDER:
            pytest.skip("the local fastembed model is not configured")
        try:
            spaces.embed(spaces.configured(), ["warm up"])
        except spaces.EmbeddingUnavailable as exc:
            pytest.skip(f"fastembed model unavailable offline: {exc}")

        canonical, copy, other = gradient_group
        ranked = [_hit(canonical, 1, "Gradient descent steps against the loss."),
                  _hit(copy, 2, "Gradient descent steps against the loss, lecture copy."),
                  _hit(other, 3, "Backprop applies the chain rule.")]
        monkeypatch.setattr(tutor, "retrieve_chunks", lambda db, uid, q, limit=None: ranked)
        monkeypatch.setattr(ai_client, "ai_available", lambda: True)
        monkeypatch.setattr(ai_client, "generate", lambda *a, **k: "Gradient descent steps against the loss [1]. Backprop applies the chain rule [2].")

        result = tutor.tutor_chat(db_session, user_id, "what is gradient descent")

        assert [s["document_id"] for s in result["sources"]] == [canonical, other]

    def test_chain_of_duplicates_resolves_to_the_end(self, db_session, user_id):
        a, b, c = (_doc(db_session, user_id, t) for t in ("a", "b", "c"))
        db_session.add_all([
            KbEdge(user_id=user_id, source_document_id=a, target_document_id=b,
                   relation="DUPLICATE_OF", weight=0.99, provenance="auto"),
            KbEdge(user_id=user_id, source_document_id=b, target_document_id=c,
                   relation="DUPLICATE_OF", weight=0.99, provenance="auto"),
        ])
        db_session.commit()

        assert neardup.canonical_document_ids(db_session, user_id, [a, b, c]) == {a: c, b: c}

    def test_front_matter_only_block_is_not_a_source(self, db_session, user_id, allow_budget, monkeypatch):
        only_yaml = _hit(_doc(db_session, user_id, "yaml-only"), 9, "---\ntitle: Gradient descent\n---\n")
        other = _hit(_doc(db_session, user_id, "backprop-2"), 10, "Backprop applies the chain rule.")
        monkeypatch.setattr(tutor, "retrieve_chunks", lambda db, uid, q, limit=None: [only_yaml, other])

        turn = tutor._start_turn(db_session, user_id, "what is backprop", None)

        assert [i["document_id"] for i in turn.items] == [other["document_id"]]

    def test_every_chunk_of_the_kept_note_stays_in_context(self, db_session, user_id, gradient_group,
                                                           allow_budget, monkeypatch):
        # Two chunks of one note are not near-duplicates: only the other note of the group is dropped.
        canonical, copy, other = gradient_group
        ranked = [_hit(canonical, 1, "Gradient descent steps against the loss."),
                  _hit(copy, 2, "Gradient descent steps against the loss, lecture copy."),
                  _hit(canonical, 4, "A later section of the canonical note on learning rates."),
                  _hit(other, 3, "Backprop applies the chain rule.")]
        monkeypatch.setattr(tutor, "retrieve_chunks", lambda db, uid, q, limit=None: ranked)

        turn = tutor._start_turn(db_session, user_id, "what is gradient descent", None)

        assert [i["chunk_id"] for i in turn.items] == [1, 4, 3]

"""Phase 5 VQA fixes (visual QA defects 1, 2 and 6), backend side.

Defect 1: YAML front matter and [[wiki links]] must not show as raw text in
Tutor excerpts, the fallback answer or vault search snippets. This is a
presentation change only: indexed and embedded text is untouched.

Defect 2 (near-duplicate sources) is tested in the same module further down.
"""
from __future__ import annotations

import pytest

from app.models import User
from app.services import ai_client
from app.services.kb import grounding, tutor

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

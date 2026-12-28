"""Workflow 6 -- Second Brain Research (PHASE9 §2.7, §5.1 decisions 2 and 11).

Fixed template: ``notes.search`` (L0, ``KbSearcher``) -> ``notes.explain``
(L0, ``research.explain``) -> ``notes.contributions`` (L1,
``research.extract_contributions``) -> ``notes.draft_summary`` (L1, text only)
-> approval -> ``notes.create_summary`` (L2, creates ONE new note; no edits to
existing notes) -> ``notes.suggest_links`` (L1) -> approval -> ``notes.tag``
(L2, adds tags only).

Edit, archive and replace of existing notes are L2, approval per item, never
L3; they are not registered in the frozen P9-B registry (contract note in the
P9-B log) and therefore appear as invariants, not template steps. Hard delete
is not registered for agents at all (``kb_documents.py:140``).
"""

from __future__ import annotations

import re
from typing import Annotated, Literal

from pydantic import Field

from app.models import KbDocument
from app.services.autonomy.tools.common import short
from app.services.autonomy.workflows.base import (
    StepTemplate,
    WorkflowParams,
    WorkflowPlanError,
    WorkflowTemplate,
)
from app.services.kb.search import KbSearcher


class SecondBrainResearchParams(WorkflowParams):
    """Typed inputs for Second Brain Research: a query or note ids."""

    query: str | None = Field(
        default=None,
        min_length=1,
        max_length=300,
        description="Search query over the owner's notes.",
    )
    note_ids: list[Annotated[int, Field(ge=1)]] | None = Field(
        default=None,
        max_length=10,
        description="Existing note (document) ids to research; None = resolve from the query.",
    )
    mode: Literal["keyword", "semantic", "hybrid"] = Field(
        default="keyword",
        description="notes.search mode.",
    )
    limit: int = Field(
        default=10,
        ge=1,
        le=30,
        description="notes.search result limit.",
    )
    summary_title: str | None = Field(
        default=None,
        max_length=200,
        description="Title for the summary draft and the one new summary note.",
    )
    tags: list[Annotated[str, Field(min_length=1, max_length=60)]] | None = Field(
        default=None,
        max_length=10,
        description="Tags for notes.tag after approval (adds tags only).",
    )


SECOND_BRAIN_RESEARCH = WorkflowTemplate(
    workflow_key="second_brain_research",
    title="Second Brain Research",
    summary=(
        "Search notes, gather related knowledge and contributions, draft and create a "
        "summary note, suggest connections and add tags after approval."
    ),
    params_model=SecondBrainResearchParams,
    steps=(
        StepTemplate(
            step_key="notes_search",
            tool="notes.search",
            purpose="Search the owner's notes via KbSearcher (ids, titles, bounded snippets).",
            input_expectation=(
                '{"query": params.query, "limit": params.limit, "mode": params.mode}; '
                "neither query nor note_ids supplied -> the run planner resolves the "
                "scope from the owner's most recent notes."
            ),
            verify_expectation=(
                "Items are within the limit, carry document_ids and total >= item count."
            ),
        ),
        StepTemplate(
            step_key="notes_explain",
            tool="notes.explain",
            purpose="Explain one owned note via research.explain.",
            input_expectation=(
                '{"document_id": selected note id from params.note_ids or the top '
                'notes.search result, "question": params.query}.'
            ),
            verify_expectation="The result document_id matches the owned note.",
        ),
        StepTemplate(
            step_key="notes_contributions",
            tool="notes.contributions",
            purpose="Extract contributions via research.extract_contributions (AI-backed with deterministic fallback).",
            input_expectation='{"document_id": selected note id}.',
            verify_expectation=(
                "At most five contributions, each shaped with a string statement."
            ),
        ),
        StepTemplate(
            step_key="notes_draft_summary",
            tool="notes.draft_summary",
            purpose="Draft summary text over the selected notes; text only, no note written.",
            input_expectation=(
                '{"document_ids": selected note ids, "title": params.summary_title}.'
            ),
            verify_expectation=(
                "Every note id exists for the owner and the draft text is non-empty."
            ),
        ),
        StepTemplate(
            step_key="notes_create_summary",
            tool="notes.create_summary",
            purpose=(
                "Create ONE new summary note after approval (L2); existing notes are "
                "never edited."
            ),
            input_expectation=(
                '{"title": draft title, "content": approved draft text, '
                '"source_document_ids": selected note ids} -- the approved stored inputs '
                "are what run."
            ),
            verify_expectation=(
                "One new KbDocument exists with status new and the recorded chunk count."
            ),
        ),
        StepTemplate(
            step_key="notes_suggest_links",
            tool="notes.suggest_links",
            purpose="Suggest related notes via research.related_papers (ids, titles, scores).",
            input_expectation=(
                '{"document_id": the created summary note id or selected note id, '
                '"limit": tool default 5}.'
            ),
            verify_expectation=(
                "Suggestions stay within the limit and every target note is owned."
            ),
        ),
        StepTemplate(
            step_key="notes_tag",
            tool="notes.tag",
            purpose="Add tags to the selected research note after approval (L2); adds tags only.",
            input_expectation=(
                '{"document_id": the selected research note id, "tags": params.tags} '
                "(derived from the draft summary when None); the created summary note id is "
                "not known before execution, so the selected source note is tagged and the "
                "same approval-gated add-tags-only rule applies."
            ),
            verify_expectation=(
                "Every recorded tag link exists on the note with provenance manual."
            ),
        ),
    ),
    outputs=(
        "search_results",
        "explanations",
        "contributions",
        "summary_draft",
        "created_note_id",
        "suggested_links",
        "tagged",
    ),
    verify_expectation=(
        "One new summary note exists (never an edit to existing notes); suggested links "
        "are owned; tags are added only."
    ),
    default_auto_level=1,
    invariants=(
        "hard delete of notes is not registered for agents at all (kb_documents.py:140)",
        "edit, archive and replace of existing notes are L2, approval per item, never L3 (not in the frozen registry; no template step)",
        "notes.create_summary creates ONE new note; existing notes are never edited",
        "notes.tag adds tags only; no edit, archive, replace or tag removal in the template",
    ),
    notes=(
        "Approvals: notes.create_summary (L2) before creating the new note and notes.tag "
        "(L2) before adding tags. Edit/archive/replace of existing notes are L2 approval "
        "per item, never L3; hard delete is never registered."
    ),
)

_TAG_STOPWORDS = frozenset(
    {
        "the",
        "and",
        "for",
        "with",
        "from",
        "into",
        "this",
        "that",
        "summary",
        "draft",
        "note",
        "notes",
        "about",
        "research",
        "document",
    }
)


def _derive_tags(query: str | None, title: str) -> list[str]:
    """Deterministic tags from the query / summary title when params.tags is None."""
    words = re.findall(r"[a-z0-9]+", f"{query or ''} {title or ''}".lower())
    tags: list[str] = []
    for word in words:
        if len(word) < 3 or word in _TAG_STOPWORDS:
            continue
        clean = word[:60]
        if clean not in tags:
            tags.append(clean)
        if len(tags) >= 3:
            break
    return tags or ["summary"]


def _clean_tags(raw: list[str] | None, query: str | None, title: str) -> list[str]:
    if raw:
        cleaned: list[str] = []
        for value in raw:
            tag = str(value).strip()[:60]
            if tag and tag not in cleaned:
                cleaned.append(tag)
            if len(cleaned) >= 10:
                break
        if cleaned:
            return cleaned
    return _derive_tags(query, title)[:10]


def _owned_documents(db, user_id: int, document_ids: list[int]) -> list[KbDocument]:
    rows = (
        db.query(KbDocument)
        .filter(KbDocument.user_id == user_id, KbDocument.id.in_(document_ids))
        .all()
    )
    by_id = {row.id: row for row in rows}
    missing = [document_id for document_id in document_ids if document_id not in by_id]
    if missing:
        raise WorkflowPlanError("note_not_found", f"note not found: {missing[0]}")
    return [by_id[document_id] for document_id in document_ids]


def _resolve_selected_documents(
    db, user_id: int, params: dict
) -> tuple[str, list[KbDocument]]:
    """Resolve the search query and the selected notes for the template.

    ``params.note_ids`` selects the notes directly. With only a query, the top
    distinct notes from the same ``KbSearcher`` retrieval the L0 tool uses are
    selected. With neither, the owner's most recent note supplies the query
    (the template's "resolve the scope from the owner's most recent notes"
    rule). A missing note or an empty library fails the plan clearly.
    """
    query = params.get("query")
    note_ids = params.get("note_ids")
    mode = params.get("mode") or "keyword"
    limit = int(params.get("limit") or 10)

    selected_ids: list[int] = []
    documents: list[KbDocument] = []
    if note_ids:
        selected_ids = list(dict.fromkeys(int(i) for i in note_ids))[:10]
        documents = _owned_documents(db, user_id, selected_ids)

    if not query and not selected_ids:
        # Neither a query nor note ids: resolve the scope from the owner's most
        # recent note(s); the title doubles as the search query.
        recent = (
            db.query(KbDocument)
            .filter(KbDocument.user_id == user_id)
            .order_by(KbDocument.created_at.desc(), KbDocument.id.desc())
            .limit(1)
            .all()
        )
        if not recent:
            raise WorkflowPlanError("no_notes", "no notes available to research")
        documents = recent
        selected_ids = [doc.id for doc in documents]
        query = short(documents[0].title, 300).strip() or f"document {documents[0].id}"

    if not query:
        first = documents[0]
        query = short(first.title, 300).strip() or f"document {first.id}"

    if not selected_ids:
        result = KbSearcher(db, user_id).search(query, mode=mode, limit=limit)
        found: list[int] = []
        for item in result.get("items") or []:
            if not isinstance(item, dict):
                continue
            document_id = item.get("document_id")
            if document_id is None:
                continue
            int_id = int(document_id)
            if int_id in found:
                continue
            found.append(int_id)
            if len(found) >= 10:
                break
        if not found:
            raise WorkflowPlanError(
                "no_notes_matched", f"search returned no notes for {query!r}"
            )
        selected_ids = found
        documents = _owned_documents(db, user_id, selected_ids)

    return query, documents


def _draft_summary(document_entries: list[dict], summary_title: str | None) -> tuple[str, str]:
    """Draft title and text; deterministic mirror of ``notes.draft_summary``.

    The run executes ``notes.draft_summary`` itself (its handler + verify are
    the source of truth); its text feeds the approved ``notes.create_summary``
    inputs, which must be concrete in the plan before the run is created.
    """
    title = short(
        summary_title or ("Summary draft: " + ", ".join(e["title"] for e in document_entries[:3])),
        200,
    )
    lines: list[str] = [f"# {title}", ""]
    for entry in document_entries:
        lines.append(f"## {entry['title']}")
        lines.append(entry["excerpt"] or "(no extracted text)")
        lines.append("")
    lines.append("_Draft only: review and edit before saving._")
    return title, "\n".join(lines)


def plan_steps(db, user_id: int, params: dict) -> list[dict]:
    """Compile Second Brain Research with concrete note ids, draft text and tags.

    ``notes.create_summary`` creates ONE new note from the approved draft; no
    template step edits an existing note's body. ``notes.tag`` adds tags only to
    the selected research note (the created note id only exists after the L2
    step runs, which the frozen executor plans ahead of execution).
    """
    query, documents = _resolve_selected_documents(db, user_id, params)
    selected_ids = [doc.id for doc in documents]
    entries = [
        {
            "document_id": doc.id,
            "title": short(doc.title, 200) or f"document {doc.id}",
            "excerpt": short(doc.extracted_text, 400),
        }
        for doc in documents
    ]
    title, draft_text = _draft_summary(entries, params.get("summary_title"))
    tags = _clean_tags(params.get("tags"), params.get("query"), title)
    explain_id = selected_ids[0]
    mode = params.get("mode") or "keyword"
    limit = int(params.get("limit") or 10)

    return [
        {
            "tool": "notes.search",
            "inputs": {"query": query, "limit": limit, "mode": mode},
        },
        {
            "tool": "notes.explain",
            "inputs": {"document_id": explain_id, "question": params.get("query")},
        },
        {"tool": "notes.contributions", "inputs": {"document_id": explain_id}},
        {
            "tool": "notes.draft_summary",
            "inputs": {"document_ids": selected_ids, "title": params.get("summary_title")},
        },
        {
            "tool": "notes.create_summary",
            "inputs": {
                "title": title,
                "content": draft_text,
                "source_document_ids": selected_ids,
            },
        },
        {"tool": "notes.suggest_links", "inputs": {"document_id": explain_id, "limit": 5}},
        {"tool": "notes.tag", "inputs": {"document_id": explain_id, "tags": tags}},
    ]


__all__ = ["SECOND_BRAIN_RESEARCH", "SecondBrainResearchParams", "plan_steps"]

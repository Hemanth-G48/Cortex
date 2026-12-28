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

from typing import Annotated, Literal

from pydantic import Field

from app.services.autonomy.workflows.base import (
    StepTemplate,
    WorkflowParams,
    WorkflowTemplate,
)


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
            purpose="Add tags to the created summary note after approval (L2); adds tags only.",
            input_expectation=(
                '{"document_id": the created summary note id, "tags": params.tags} '
                "(derived from the draft summary when None)."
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

__all__ = ["SECOND_BRAIN_RESEARCH", "SecondBrainResearchParams"]

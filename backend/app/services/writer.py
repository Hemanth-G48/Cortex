"""Writer — draft a longer document from selected Second Brain notes (Feature 4a).

One service owns the workflow: validate the selected notes (ownership, deleted
state, combined size), assemble their text with the existing Second Brain
content/chunk helper, build a purpose+length prompt, make exactly one real AI
call through the shared provider abstraction, validate the citations the model
returned, and persist a writing artifact without touching the sources.

When AI is disabled or no provider is configured at all, the draft is a
clearly-labelled plain collection of the notes (deterministic fallback). A
provider that *is* configured but fails (rate limit, timeout, bad config,
malformed/empty output, interrupted connection) never silently degrades: the
caller gets an actionable error and nothing is stored.
"""

from __future__ import annotations

import hashlib
import logging
import re

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models import KbDocument, WriterDraft, WriterDraftRevision, WriterEditProposal
from app.services import ai_client
from app.services.kb import KbService, utcnow
from app.services.kb.budget import budget_allows, record_generation
from app.services.kb.summarize import document_content

logger = logging.getLogger(__name__)

STALE_CONTENT_MESSAGE = (
    "This draft changed since you loaded it. Reload the latest version and try again."
)


def content_hash(text: str | None) -> str:
    """Stable sha256 hex digest of draft content (used for stale-revision guards)."""
    return hashlib.sha256((text or "").encode("utf-8")).hexdigest()

# ---------------------------------------------------------------------------
# Configurable purpose / length mappings
# ---------------------------------------------------------------------------

# Add a purpose here (key + label + prompt guidance) — no per-purpose code.
PURPOSES: dict[str, dict[str, str]] = {
    "study_notes": {
        "label": "Study notes",
        "description": "Structured notes to study from: definitions, key ideas, examples and points to remember.",
        "guidance": (
            "Write structured study notes. Explain each concept, define key terms, "
            "give an example where the notes provide one, and end each section with "
            "the points to remember."
        ),
    },
    "summary": {
        "label": "Summary",
        "description": "A concise summary of the main argument and the evidence behind it.",
        "guidance": (
            "Write a concise summary. State the main argument or purpose, the key "
            "findings or evidence, and the conclusion. Omit repetition."
        ),
    },
    "report": {
        "label": "Report",
        "description": "A formal report with findings organised by theme.",
        "guidance": (
            "Write a formal report with an introduction, findings organised by "
            "theme, and a conclusion. Stay factual and attribute every claim."
        ),
    },
    "essay": {
        "label": "Essay",
        "description": "A reasoned essay with an introduction, argument and conclusion.",
        "guidance": (
            "Write a coherent essay with an introduction, a body organised by "
            "argument, and a conclusion. Do not invent evidence or quotations."
        ),
    },
    "technical_documentation": {
        "label": "Technical documentation",
        "description": "Precise technical documentation with concepts and reproducible steps.",
        "guidance": (
            "Write technical documentation: purpose, required concepts, procedures "
            "or interfaces, and worked examples. Prefer precise terminology and "
            "reproducible steps."
        ),
    },
    "project_documentation": {
        "label": "Project documentation",
        "description": "Objectives, scope, design decisions and next steps.",
        "guidance": (
            "Write project documentation: objectives, scope, design or plan, "
            "decisions with their rationale, and next steps."
        ),
    },
    "revision_material": {
        "label": "Revision material",
        "description": "Exam-focused revision notes with self-testing prompts.",
        "guidance": (
            "Write revision material: the facts and relationships most likely to be "
            "examined, followed by short question-and-answer prompts for self-testing."
        ),
    },
}

# The length changes the generation instructions (target word range), never a
# post-generation truncation. max_tokens is sized so the upper bound fits.
LENGTHS: dict[str, dict[str, int | str]] = {
    "short": {
        "label": "Short",
        "description": "A focused brief document.",
        "min_words": 250,
        "max_words": 400,
        "max_tokens": 1200,
    },
    "medium": {
        "label": "Medium",
        "description": "A standard-length document.",
        "min_words": 700,
        "max_words": 1100,
        "max_tokens": 2600,
    },
    "long": {
        "label": "Long",
        "description": "A thorough, long-form document.",
        "min_words": 1500,
        "max_words": 2200,
        "max_tokens": 4800,
    },
}

DEFAULT_PURPOSE = "study_notes"
DEFAULT_LENGTH = "medium"

MAX_SOURCES = 10
MAX_TITLE = 300
MAX_INSTRUCTIONS = 2000
MAX_CONTENT = 200_000
# Combined extracted text sent to the provider in one request. Larger inputs
# are refused with an actionable message rather than silently truncated.
MAX_SOURCE_CHARS = 60_000

_CITATION_RE = re.compile(r"\[\[?note:\s*([^\]]+?)\s*\]\]?", re.IGNORECASE)
_ELABORATION_RE = re.compile(r"\[elaboration\]", re.IGNORECASE)

# Actionable mapping for provider failures. ``status`` is the HTTP status the
# route returns; the message tells the owner what to change.
_AI_ERRORS: dict[str, tuple[int, str]] = {
    "invalid_config": (
        503,
        "The AI provider configuration is invalid: {detail} Open Settings → AI providers and select a model.",
    ),
    "unavailable": (
        503,
        "The AI provider is unavailable: {detail} Check that it is running and reachable, or turn AI off to build a plain draft.",
    ),
    "rate_limit": (
        429,
        "The AI provider rate-limited this request: {detail} Wait a moment and try again. Nothing was saved.",
    ),
    "timeout": (
        504,
        "The AI provider timed out: {detail} Nothing was saved. Try a shorter length or try again.",
    ),
    "auth": (
        502,
        "The AI provider rejected its credentials: {detail} Check the API key in Settings → AI providers. Nothing was saved.",
    ),
    "interrupted": (
        502,
        "The AI response was interrupted before it finished: {detail} Nothing was saved. Try again.",
    ),
    "malformed_output": (
        502,
        "The AI provider returned a malformed response: {detail} Nothing was saved. Try again.",
    ),
    "empty_output": (
        502,
        "The AI provider returned an empty draft. Nothing was saved. Try again, or turn AI off to build a plain draft.",
    ),
    "http_error": (
        502,
        "The AI provider rejected the request: {detail} Nothing was saved.",
    ),
}


# ---------------------------------------------------------------------------
# Prompt construction
# ---------------------------------------------------------------------------


def build_prompt(
    *,
    title: str,
    purpose: str,
    length: str,
    instructions: str | None,
    sources: list[dict],
) -> str:
    """Build the single prompt for one draft.

    ``sources`` items are ``{"id": int, "title": str, "text": str}``. The model
    is required to cite each source-derived statement as ``[note:<id>]`` and to
    mark its own unsupported elaboration as ``[elaboration]``.
    """
    purpose_cfg = PURPOSES[purpose]
    length_cfg = LENGTHS[length]
    lines = [
        "You are Cortex Writer. Write a document using ONLY the source notes below.",
        "",
        f"Task type: {purpose_cfg['label']}.",
        f"Instructions for this type: {purpose_cfg['guidance']}",
        "",
        (
            f"Length: {length_cfg['label']} — target {length_cfg['min_words']}-{length_cfg['max_words']} words. "
            "Write the whole document to that length. Do not stop early and do not pad with repetition."
        ),
        f"Document title: {title}",
    ]
    if instructions and instructions.strip():
        lines.append(f"Owner instructions (follow these within the grounding rules): {instructions.strip()}")
    lines += [
        "",
        "Grounding rules:",
        "- Every statement taken from a note must end with a citation marker [note:<id>] using that note's id.",
        "- Only cite ids from the source list. Never cite a note that is not listed and never invent a citation.",
        "- Mark any sentence that is your own general knowledge or elaboration, not supported by the notes, with [elaboration].",
        "- If the notes do not contain enough information for the requested document, say so explicitly under a heading such as \"What the sources do not cover\" instead of filling the gap.",
        "- Do not reproduce the notes verbatim for long stretches; synthesise them in your own structure.",
        "",
        "Source notes:",
    ]
    for source in sources:
        lines += [
            f"[note:{source['id']}] {source.get('title') or 'Untitled note'}",
            str(source.get("text") or ""),
            "",
        ]
    lines += [
        "Return only the finished Markdown document (headings, paragraphs, lists). "
        "Do not wrap it in a code fence and do not add commentary about these instructions.",
    ]
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# Source loading / validation
# ---------------------------------------------------------------------------


def _normalise_ids(source_document_ids: list[int]) -> list[int]:
    """Deduplicate ids while preserving selection order."""
    ordered: list[int] = []
    for raw in source_document_ids:
        try:
            value = int(raw)
        except (TypeError, ValueError):
            raise HTTPException(422, "Source note ids must be integers.") from None
        if value not in ordered:
            ordered.append(value)
    if not ordered:
        raise HTTPException(422, "Select at least one note to draft from.")
    if len(ordered) > MAX_SOURCES:
        raise HTTPException(422, f"Select at most {MAX_SOURCES} notes; {len(ordered)} were given.")
    return ordered


def load_sources(db: Session, user_id: int, source_document_ids: list[int]) -> list[dict]:
    """Resolve selected notes to text, enforcing ownership and size limits.

    Raises 404 for a missing, deleted or foreign note (the existing ownership
    convention returns 404 rather than disclosing another user's row), 422 when
    the selection has no readable text, and 413 when the combined text exceeds
    ``MAX_SOURCE_CHARS``.
    """
    ids = _normalise_ids(source_document_ids)
    sources: list[dict] = []
    for document_id in ids:
        doc = KbService.get_document(db, user_id, document_id)
        if doc is None or doc.status == "deleted":
            raise HTTPException(
                404,
                f"Source note {document_id} was not found. It may have been deleted or is not available.",
            )
        text = document_content(db, doc).strip()
        sources.append(
            {
                "id": doc.id,
                "title": doc.title or doc.path_rel or f"Note {doc.id}",
                "path_rel": doc.path_rel,
                "text": text,
                "char_count": len(text),
            }
        )

    total_chars = sum(source["char_count"] for source in sources)
    if total_chars == 0:
        raise HTTPException(422, "The selected notes contain no text to draft from.")
    if total_chars > MAX_SOURCE_CHARS:
        raise HTTPException(
            413,
            (
                f"The selected notes contain {total_chars:,} characters of text; "
                f"the combined limit is {MAX_SOURCE_CHARS:,}. Select fewer or shorter notes."
            ),
        )
    return sources


def _source_snapshot(sources: list[dict]) -> list[dict]:
    """The source metadata persisted with the draft (survives renames/deletes)."""
    return [
        {
            "id": source["id"],
            "title": source["title"],
            "path_rel": source.get("path_rel"),
            "char_count": source["char_count"],
        }
        for source in sources
    ]


# ---------------------------------------------------------------------------
# AI-off fallback
# ---------------------------------------------------------------------------


def build_fallback_content(title: str, sources: list[dict], reason: str) -> str:
    """Clearly-labelled plain draft: the notes collected under their headings.

    This is not an AI draft and must say so. It is used only when AI is disabled
    or no provider is configured — never after a configured provider fails.
    """
    lines = [
        f"> **Plain draft — not AI-generated.** {reason} This draft simply collects the "
        f"{len(sources)} selected note(s) under their own headings so you can edit it yourself.",
        "",
        f"# {title}",
        "",
        "## Source notes",
        "",
    ]
    for source in sources:
        lines.append(f"- [note:{source['id']}] {source['title']}")
    lines.append("")
    for source in sources:
        lines += [
            f"## {source['title']} [note:{source['id']}]",
            "",
            source.get("text") or "_(This note has no readable text.)_",
            "",
        ]
    return "\n".join(lines).strip() + "\n"


# ---------------------------------------------------------------------------
# Citation validation
# ---------------------------------------------------------------------------


def validate_grounding(content: str, selected_ids: list[int]) -> tuple[str, dict]:
    """Normalise/validate ``[note:<id>]`` markers in the generated draft.

    - Markers that point at a selected note are normalised to ``[note:<id>]``.
    - Markers that point anywhere else are removed and reported in
      ``invalid_citations`` — the model can never add a citation of its own.
    - Selected notes that were never cited are reported in
      ``uncited_source_ids``; a draft with no valid citation is ``grounded=False``.
    """
    selected = list(selected_ids)
    selected_set = set(selected)
    cited: list[int] = []
    invalid: list[int | str] = []

    def replace(match: re.Match) -> str:
        raw = match.group(1).strip()
        try:
            value = int(raw)
        except ValueError:
            invalid.append(raw)
            return ""
        if value in selected_set:
            if value not in cited:
                cited.append(value)
            return f"[note:{value}]"
        invalid.append(value)
        return ""

    cleaned = _CITATION_RE.sub(replace, content)
    uncited = [document_id for document_id in selected if document_id not in cited]
    warnings: list[str] = []
    if invalid:
        shown = ", ".join(str(item) for item in invalid)
        warnings.append(
            f"Removed citation marker(s) that did not refer to a selected note: {shown}."
        )
    if not cited:
        warnings.append(
            "The draft does not cite any selected note. Verify its claims against the sources before relying on it."
        )
    elif uncited:
        shown = ", ".join(str(item) for item in uncited)
        warnings.append(f"Selected note(s) not cited by the draft: {shown}.")
    grounding = {
        "cited_source_ids": cited,
        "uncited_source_ids": uncited,
        "invalid_citations": invalid,
        "grounded": bool(cited),
        "fully_cited": bool(cited) and not uncited,
        "elaboration_markers": len(_ELABORATION_RE.findall(cleaned)),
        "warnings": warnings,
    }
    return cleaned, grounding


# ---------------------------------------------------------------------------
# Draft generation
# ---------------------------------------------------------------------------


def ai_error(kind: str, detail: str | None) -> HTTPException:
    status, template = _AI_ERRORS.get(kind, _AI_ERRORS["unavailable"])
    return HTTPException(status, template.format(detail=(detail or "no further detail").rstrip(".")))


# Backwards-compatible private alias used by Feature 4a call sites.
_ai_error = ai_error


def record_revision(
    db: Session,
    user_id: int,
    draft_id: int,
    content: str | None,
    origin: str,
    proposal_id: int | None = None,
) -> WriterDraftRevision | None:
    """Append a content snapshot unless the latest revision has the same hash.

    Returns the new revision, or None when it was deduplicated. The caller owns
    the transaction (``flush``/``commit``) so snapshots stay atomic with the
    draft change they preserve.
    """
    text = content or ""
    digest = content_hash(text)
    latest = (
        db.query(WriterDraftRevision)
        .filter(
            WriterDraftRevision.user_id == user_id,
            WriterDraftRevision.draft_id == draft_id,
        )
        .order_by(WriterDraftRevision.created_at.desc(), WriterDraftRevision.id.desc())
        .first()
    )
    if latest is not None and latest.content_hash == digest:
        return None
    revision = WriterDraftRevision(
        user_id=user_id,
        draft_id=draft_id,
        content=text,
        content_hash=digest,
        origin=origin,
        proposal_id=proposal_id,
    )
    db.add(revision)
    return revision


def _existing_by_request(db: Session, user_id: int, client_request_id: str | None) -> WriterDraft | None:
    if not client_request_id:
        return None
    return (
        db.query(WriterDraft)
        .filter(
            WriterDraft.user_id == user_id,
            WriterDraft.client_request_id == client_request_id,
        )
        .first()
    )


def create_draft(
    db: Session,
    user_id: int,
    *,
    title: str,
    source_document_ids: list[int],
    purpose: str = DEFAULT_PURPOSE,
    length: str = DEFAULT_LENGTH,
    instructions: str | None = None,
    client_request_id: str | None = None,
) -> tuple[WriterDraft, bool]:
    """Generate and persist one draft. Returns ``(draft, created)``.

    ``created`` is False when the same ``client_request_id`` already produced a
    draft; the existing row is returned without a second AI call or budget row.
    """
    title = (title or "").strip()
    if not title:
        raise HTTPException(422, "A draft title is required.")
    if len(title) > MAX_TITLE:
        raise HTTPException(422, f"The title must be at most {MAX_TITLE} characters.")
    if purpose not in PURPOSES:
        raise HTTPException(422, f"Unknown purpose '{purpose}'.")
    if length not in LENGTHS:
        raise HTTPException(422, f"Unknown length '{length}'.")
    if instructions is not None and len(instructions) > MAX_INSTRUCTIONS:
        raise HTTPException(422, f"Instructions must be at most {MAX_INSTRUCTIONS} characters.")
    if client_request_id is not None and len(client_request_id) > 100:
        raise HTTPException(422, "The client request id must be at most 100 characters.")

    existing = _existing_by_request(db, user_id, client_request_id)
    if existing is not None:
        return existing, False

    sources = load_sources(db, user_id, source_document_ids)
    ordered_ids = [source["id"] for source in sources]

    state, detail = ai_client.ai_status()
    ai_generated = False
    content: str
    grounding: dict

    if state in ("disabled", "unconfigured"):
        reason = (
            "AI is turned off."
            if state == "disabled"
            else "No AI provider is configured."
        )
        content = build_fallback_content(title, sources, reason)
        grounding = {
            "cited_source_ids": ordered_ids,
            "uncited_source_ids": [],
            "invalid_citations": [],
            "grounded": True,
            "fully_cited": True,
            "elaboration_markers": 0,
            "warnings": ["This draft was not written by AI; it collects the selected notes."],
        }
    elif state == "invalid_config":
        raise _ai_error("invalid_config", detail)
    else:
        if not budget_allows(db, user_id):
            from app.config import settings

            raise HTTPException(
                429,
                (
                    f"Daily AI generation budget reached ({settings.KB_DAILY_GEN_LIMIT} per day). "
                    "Try again tomorrow, or turn AI off to build a plain draft."
                ),
            )
        prompt = build_prompt(
            title=title,
            purpose=purpose,
            length=length,
            instructions=instructions,
            sources=sources,
        )
        text, error_kind, error_detail = ai_client.generate_checked(
            prompt,
            max_tokens=int(LENGTHS[length]["max_tokens"]),
            temperature=0.4,
        )
        if text is None:
            if error_kind == "disabled":
                # AI was switched off between the status check and the call.
                content = build_fallback_content(title, sources, "AI is turned off.")
                grounding = {
                    "cited_source_ids": ordered_ids,
                    "uncited_source_ids": [],
                    "invalid_citations": [],
                    "grounded": True,
                    "fully_cited": True,
                    "elaboration_markers": 0,
                    "warnings": ["This draft was not written by AI; it collects the selected notes."],
                }
            else:
                raise _ai_error(error_kind or "unavailable", error_detail)
        else:
            content, grounding = validate_grounding(text, ordered_ids)
            if not content.strip():
                # The model returned only invalid markers or whitespace.
                raise _ai_error("empty_output", "The draft contained no usable text.")
            ai_generated = True
            record_generation(db, user_id, "writer")

    draft = WriterDraft(
        user_id=user_id,
        title=title,
        purpose=purpose,
        length=length,
        instructions=(instructions or None),
        content=content,
        previous_content=None,
        source_document_ids=KbService.json_dumps(ordered_ids) or "[]",
        source_snapshot_json=KbService.json_dumps(_source_snapshot(sources)),
        grounding_json=KbService.json_dumps(grounding),
        ai_generated=ai_generated,
        generator="ai" if ai_generated else "fallback",
        client_request_id=client_request_id,
        updated_at=utcnow(),
    )
    db.add(draft)
    try:
        db.flush()
        # Initial-content snapshot in the same transaction as the draft row.
        if draft.id is not None:
            record_revision(db, user_id, draft.id, draft.content, "initial")
        db.commit()
    except Exception as exc:  # noqa: BLE001 — a failed save must not leave a half-draft
        db.rollback()
        # A concurrent request with the same idempotency key may have won the
        # race; return that row instead of failing the retry.
        existing = _existing_by_request(db, user_id, client_request_id)
        if existing is not None:
            return existing, False
        logger.warning("Writer draft save failed: %s", exc)
        raise HTTPException(
            500,
            "The draft could not be saved. Nothing was stored; check the database and try again.",
        ) from exc
    db.refresh(draft)
    return draft, True


# ---------------------------------------------------------------------------
# Read / edit / delete
# ---------------------------------------------------------------------------


def get_draft(db: Session, user_id: int, draft_id: int) -> WriterDraft:
    draft = (
        db.query(WriterDraft)
        .filter(WriterDraft.id == draft_id, WriterDraft.user_id == user_id)
        .first()
    )
    if draft is None:
        raise HTTPException(404, "Draft not found")
    return draft


def list_drafts(db: Session, user_id: int) -> list[WriterDraft]:
    return (
        db.query(WriterDraft)
        .filter(WriterDraft.user_id == user_id)
        .order_by(WriterDraft.updated_at.desc(), WriterDraft.id.desc())
        .all()
    )


def update_draft(
    db: Session,
    user_id: int,
    draft_id: int,
    *,
    title: str | None = None,
    content: str | None = None,
    purpose: str | None = None,
    length: str | None = None,
    instructions: str | None = None,
    base_content_hash: str | None = None,
) -> WriterDraft:
    draft = get_draft(db, user_id, draft_id)
    if (
        title is None
        and content is None
        and purpose is None
        and length is None
        and instructions is None
    ):
        raise HTTPException(422, "No fields to update.")
    if base_content_hash is not None and content_hash(draft.content) != base_content_hash:
        raise HTTPException(409, STALE_CONTENT_MESSAGE)
    if title is not None:
        title = title.strip()
        if not title:
            raise HTTPException(422, "The title cannot be empty.")
        if len(title) > MAX_TITLE:
            raise HTTPException(422, f"The title must be at most {MAX_TITLE} characters.")
        draft.title = title
    if content is not None:
        if len(content) > MAX_CONTENT:
            raise HTTPException(422, f"A draft can be at most {MAX_CONTENT} characters.")
        if content != draft.content:
            record_revision(db, user_id, draft.id, draft.content, "manual_edit")
            draft.previous_content = draft.content
            draft.content = content
    if purpose is not None:
        if purpose not in PURPOSES:
            raise HTTPException(422, f"Unknown purpose '{purpose}'.")
        draft.purpose = purpose
    if length is not None:
        if length not in LENGTHS:
            raise HTTPException(422, f"Unknown length '{length}'.")
        draft.length = length
    if instructions is not None:
        if len(instructions) > MAX_INSTRUCTIONS:
            raise HTTPException(422, f"Instructions must be at most {MAX_INSTRUCTIONS} characters.")
        draft.instructions = instructions or None
    draft.updated_at = utcnow()
    db.add(draft)
    try:
        db.commit()
    except Exception as exc:  # noqa: BLE001 — recoverable save failure
        db.rollback()
        logger.warning("Writer draft update failed: %s", exc)
        raise HTTPException(
            500, "The draft could not be saved. Your previous version is unchanged; try again."
        ) from exc
    db.refresh(draft)
    return draft


def delete_draft(db: Session, user_id: int, draft_id: int) -> None:
    draft = get_draft(db, user_id, draft_id)
    # SQLite foreign keys are off in this app, so related rows are deleted
    # explicitly alongside the draft.
    (
        db.query(WriterEditProposal)
        .filter(WriterEditProposal.user_id == user_id, WriterEditProposal.draft_id == draft_id)
        .delete(synchronize_session=False)
    )
    (
        db.query(WriterDraftRevision)
        .filter(WriterDraftRevision.user_id == user_id, WriterDraftRevision.draft_id == draft_id)
        .delete(synchronize_session=False)
    )
    db.delete(draft)
    db.commit()


def draft_payload(draft: WriterDraft, *, include_content: bool = True) -> dict:
    """Serialise a draft; the list view omits the potentially large content."""
    source_ids = KbService.json_loads(draft.source_document_ids) or []
    sources = KbService.json_loads(draft.source_snapshot_json) or []
    grounding = KbService.json_loads(draft.grounding_json) or {}
    payload: dict = {
        "id": draft.id,
        "content_hash": content_hash(draft.content),
        "title": draft.title,
        "purpose": draft.purpose,
        "length": draft.length,
        "instructions": draft.instructions,
        "ai_generated": draft.ai_generated,
        "generator": draft.generator,
        "client_request_id": draft.client_request_id,
        "source_document_ids": source_ids,
        "sources": sources,
        "grounding": grounding,
        "created_at": draft.created_at,
        "updated_at": draft.updated_at,
    }
    if include_content:
        payload["content"] = draft.content
        payload["previous_content"] = draft.previous_content
    return payload


def markdown_export(draft: WriterDraft) -> str:
    """Downloadable Markdown: the draft title as H1 plus the saved content."""
    content = draft.content or ""
    if content.lstrip().startswith("#"):
        return content if content.endswith("\n") else content + "\n"
    return f"# {draft.title}\n\n{content}".rstrip() + "\n"


__all__ = [
    "DEFAULT_LENGTH",
    "DEFAULT_PURPOSE",
    "LENGTHS",
    "MAX_CONTENT",
    "MAX_INSTRUCTIONS",
    "MAX_SOURCE_CHARS",
    "MAX_SOURCES",
    "MAX_TITLE",
    "PURPOSES",
    "STALE_CONTENT_MESSAGE",
    "ai_error",
    "build_fallback_content",
    "build_prompt",
    "content_hash",
    "create_draft",
    "delete_draft",
    "draft_payload",
    "get_draft",
    "list_drafts",
    "load_sources",
    "markdown_export",
    "record_revision",
    "update_draft",
    "validate_grounding",
]

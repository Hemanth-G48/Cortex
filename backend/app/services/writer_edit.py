"""Writer edit-with-diff service (Feature 4b).

The model only proposes replacement text for a scope (whole document or a
selection). The server computes the line diff with the standard library
``difflib`` (no extra dependency), stores the exact base/proposed scope text
and hunks, and assembles any accepted subset from the stored lines — never by
regenerating with the model and never from client-supplied final content.

Stale revisions are detected with a sha256 hash of the draft content, and an
atomic conditional update transitions a proposal from ``pending`` to
``accepted``/``rejected`` so concurrent requests cannot apply it twice.
"""

from __future__ import annotations

import difflib
import hashlib
import logging
import re

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.config import settings
from app.models import WriterDraft, WriterDraftRevision, WriterEditProposal
from app.services import ai_client, writer
from app.services.kb import KbService, utcnow
from app.services.kb.budget import budget_allows, record_generation

logger = logging.getLogger(__name__)

SCOPE_DOCUMENT = "document"
SCOPE_SELECTION = "selection"
SCOPES = (SCOPE_DOCUMENT, SCOPE_SELECTION)

# ---------------------------------------------------------------------------
# Configurable edit presets
# ---------------------------------------------------------------------------

# Add a preset here (key + label + description + prompt guidance) — no
# per-preset code path.
EDIT_PRESETS: dict[str, dict[str, str]] = {
    "clarity": {
        "label": "Clarity",
        "description": "Improve clarity and flow without changing meaning or facts.",
        "guidance": (
            "Improve clarity, sentence structure and flow. Keep the meaning, facts, "
            "qualifiers and citations unchanged."
        ),
    },
    "grammar": {
        "label": "Grammar",
        "description": "Fix grammar, spelling and punctuation while preserving formatting.",
        "guidance": (
            "Correct grammar, spelling and punctuation. Preserve Markdown formatting, "
            "terminology and meaning."
        ),
    },
    "shorten": {
        "label": "Shorten",
        "description": "Make the text more concise without dropping facts, qualifiers or citations.",
        "guidance": (
            "Make the text more concise. Remove repetition and filler while keeping every "
            "fact, qualifier, condition and citation."
        ),
    },
    "expand": {
        "label": "Expand",
        "description": "Elaborate on existing points without inventing new facts or citations.",
        "guidance": (
            "Elaborate on the points already present with clearer explanation or examples "
            "drawn only from the existing text. Do not add new facts, statistics, claims or citations."
        ),
    },
    "simplify": {
        "label": "Simplify",
        "description": "Use simpler words and shorter sentences while keeping technical terms defined.",
        "guidance": (
            "Simplify the language with plainer words and shorter sentences. Keep technical "
            "terms accurate and explained; do not change meaning or drop citations."
        ),
    },
    "structure": {
        "label": "Structure",
        "description": "Improve organisation, headings and ordering while keeping wording where possible.",
        "guidance": (
            "Improve organisation, headings, paragraph order and list structure. Keep the "
            "existing wording, facts, qualifiers and citations wherever possible."
        ),
    },
    "tone": {
        "label": "Tone",
        "description": "Make the tone consistent and appropriate for the owner's instruction.",
        "guidance": (
            "Make the tone consistent and appropriate to the owner's instruction. Keep the "
            "meaning, facts, qualifiers, formatting and citations unchanged."
        ),
    },
    "technical_precision": {
        "label": "Technical precision",
        "description": "Use precise terminology and exact definitions without meaning drift.",
        "guidance": (
            "Use precise technical terminology and exact definitions. Do not drift from the "
            "original meaning, facts, qualifiers or citations."
        ),
    },
}

# ---------------------------------------------------------------------------
# Diff helpers (pure functions; no DB/AI)
# ---------------------------------------------------------------------------

# Conservative-qualifier terms surfaced as removal warnings (heuristic; a
# warning never silently drops anything — acceptance stays explicit).
QUALIFIER_TERMS: tuple[str, ...] = (
    "may",
    "might",
    "can",
    "could",
    "usually",
    "often",
    "generally",
    "typically",
    "some",
    "most",
    "approximately",
    "about",
    "up to",
    "at least",
    "at most",
    "only",
    "not",
    "never",
    "always",
    "unless",
    "except",
)

_QUALIFIER_RES: tuple[tuple[str, re.Pattern[str]], ...] = tuple(
    (
        term,
        re.compile(r"(?<![A-Za-z])" + re.escape(term) + r"(?![A-Za-z])", re.IGNORECASE),
    )
    for term in QUALIFIER_TERMS
)
_NUMERIC_RE = re.compile(r"\b\d+(?:[.,:/-]\d+)*(?:%|°[A-Za-z]?)?\b")
_FENCE_RE = re.compile(
    r"^\s*```(?:markdown|md|[A-Za-z0-9_+-]+)?[ \t]*\r?\n(.*?)\r?\n?```\s*$",
    re.DOTALL | re.IGNORECASE,
)


def split_lines(text: str) -> list[str]:
    """Split on newlines with an exact byte round-trip via ``"\\n".join``.

    ``split("\\n")`` / ``join("\\n")`` preserves trailing newlines, CRLF line
    endings (``\\r`` stays at the end of each line), blank lines, indentation
    and all Unicode exactly.
    """
    return (text or "").split("\n")


def _opcodes(a: list[str], b: list[str]) -> list[tuple[str, int, int, int, int]]:
    """SequenceMatcher opcodes with ``autojunk=False``.

    ``autojunk=True`` (the difflib default) marks popular repeated lines in
    documents >= 200 lines as junk, which produces wrong insert/delete hunks
    for repetitive Markdown (blank lines, ``---``, list bullets). Disabling it
    is mandatory for correctness here.
    """
    matcher = difflib.SequenceMatcher(None, a, b, autojunk=False)
    return matcher.get_opcodes()


def _hunk_ops(a: list[str], b: list[str]) -> list[tuple[str, int, int, int, int]]:
    """Only the non-equal opcodes (the proposal's hunks, in order)."""
    return [op for op in _opcodes(a, b) if op[0] != "equal"]


def _hunk_id(index: int, op: str, old_lines: list[str], new_lines: list[str]) -> str:
    """Stable deterministic hunk id: ``h{index}-{sha1(op, old, new)[:10]}``."""
    old_text = "\n".join(old_lines)
    new_text = "\n".join(new_lines)
    digest = hashlib.sha1(
        (op + "\x00" + old_text + "\x00" + new_text).encode("utf-8")
    ).hexdigest()[:10]
    return f"h{index}-{digest}"


def citation_ids(text: str | None) -> list[int]:
    """Numeric ``[note:<id>]`` ids in first-occurrence order (invalid ignored)."""
    ids: list[int] = []
    for match in writer._CITATION_RE.finditer(text or ""):
        raw = match.group(1).strip()
        try:
            value = int(raw)
        except ValueError:
            continue
        if value not in ids:
            ids.append(value)
    return ids


def sanitize_citations(text: str, allowed_ids: list[int]) -> tuple[str, list[str]]:
    """Normalise valid citation markers and strip any id not in the draft sources.

    Mirrors the Feature 4a rule: the model can never introduce a citation of
    its own; invalid markers are removed and reported as warnings. Existing
    citations removed by the edit are *not* silently stripped here — they stay
    absent from the proposed text and are flagged per hunk/proposal so
    acceptance requires explicit acknowledgement.
    """
    allowed = set(allowed_ids)
    removed: list[int | str] = []

    def replace(match: re.Match[str]) -> str:
        raw = match.group(1).strip()
        try:
            value = int(raw)
        except ValueError:
            removed.append(raw)
            return ""
        if value in allowed:
            return f"[note:{value}]"
        removed.append(value)
        return ""

    cleaned = writer._CITATION_RE.sub(replace, text or "")
    warnings: list[str] = []
    if removed:
        shown = ", ".join(str(item) for item in removed)
        warnings.append(
            f"Removed citation marker(s) that did not refer to a draft source note: {shown}."
        )
    return cleaned, warnings


def qualifier_warnings(old_lines: list[str] | str, new_lines: list[str] | str) -> list[str]:
    """Heuristic warnings for conservative qualifiers/numbers removed by a hunk."""
    old_text = "\n".join(old_lines) if isinstance(old_lines, list) else (old_lines or "")
    new_text = "\n".join(new_lines) if isinstance(new_lines, list) else (new_lines or "")
    warnings: list[str] = []
    for term, pattern in _QUALIFIER_RES:
        if pattern.search(old_text) and not pattern.search(new_text):
            warnings.append(f"removed qualifier: '{term}'")
    # Numbers/dates/units: ignore digits inside citation markers (handled as
    # attribution separately).
    masked_old = writer._CITATION_RE.sub("", old_text)
    masked_new = writer._CITATION_RE.sub("", new_text)
    new_numbers = set(_NUMERIC_RE.findall(masked_new))
    seen: set[str] = set()
    for token in _NUMERIC_RE.findall(masked_old):
        if token in new_numbers or token in seen:
            continue
        seen.add(token)
        warnings.append(f"removed number or date: '{token}'")
    return warnings


def compute_hunks(
    base_text: str,
    proposed_text: str,
    source_ids: list[int] | None = None,
) -> list[dict]:
    """Compute one hunk per non-equal line opcode from the real texts.

    Line ranges are 1-based inclusive. For an empty side (e.g. a pure
    insertion's old side) ``start_line = insertion_index + 1`` and
    ``end_line = start_line - 1``, so the range is empty and unambiguous.
    ``context_before``/``context_after`` are at most 3 base lines for display
    only and are never used in assembly.
    """
    a = split_lines(base_text)
    b = split_lines(proposed_text)
    allowed = set(source_ids) if source_ids is not None else None
    hunks: list[dict] = []
    index = 0
    for op, i1, i2, j1, j2 in _hunk_ops(a, b):
        old_lines = a[i1:i2]
        new_lines = b[j1:j2]
        old_text = "\n".join(old_lines)
        new_text = "\n".join(new_lines)
        if op == "insert":
            kind = "insert"
        elif op == "delete":
            kind = "delete"
        else:
            kind = "replace"
        old_ids = citation_ids(old_text)
        new_ids = citation_ids(new_text)
        removed = [cid for cid in old_ids if cid not in set(new_ids)]
        added = [cid for cid in new_ids if cid not in set(old_ids)]
        if allowed is not None:
            added = [cid for cid in added if cid in allowed]
        hunks.append(
            {
                "id": _hunk_id(index, op, old_lines, new_lines),
                "kind": kind,
                "old_start_line": i1 + 1,
                "old_end_line": i2,
                "new_start_line": j1 + 1,
                "new_end_line": j2,
                "old_lines": old_lines,
                "new_lines": new_lines,
                "old_text": old_text,
                "new_text": new_text,
                "context_before": a[max(0, i1 - 3):i1],
                "context_after": a[i2:i2 + 3],
                "removed_citations": removed,
                "added_citations": added,
                "removes_elaboration": bool(writer._ELABORATION_RE.search(old_text))
                and not bool(writer._ELABORATION_RE.search(new_text)),
                "qualifier_warnings": qualifier_warnings(old_lines, new_lines),
            }
        )
        index += 1
    return hunks


def assemble_scope(
    base_text: str,
    proposed_text: str,
    accepted_ids: set[str] | list[str] | tuple[str, ...],
) -> str:
    """Assemble the revised scope ONLY from base lines + accepted hunks.

    Accepting no hunks returns the base text byte-for-byte; accepting every
    hunk returns the proposed text byte-for-byte. Never calls the AI.
    """
    accepted = set(accepted_ids)
    a = split_lines(base_text)
    b = split_lines(proposed_text)
    out: list[str] = []
    index = 0
    for op, i1, i2, j1, j2 in _opcodes(a, b):
        if op == "equal":
            out.extend(a[i1:i2])
            continue
        hunk_id = _hunk_id(index, op, a[i1:i2], b[j1:j2])
        if hunk_id in accepted:
            out.extend(b[j1:j2])
        else:
            out.extend(a[i1:i2])
        index += 1
    return "\n".join(out)


# ---------------------------------------------------------------------------
# Prompt and output cleaning
# ---------------------------------------------------------------------------


def build_edit_prompt(
    *,
    title: str,
    scope_text: str,
    instruction: str | None,
    preset: str | None,
    source_ids: list[int],
    sources: list[dict],
) -> str:
    """Build the single prompt for one edit proposal.

    ``sources`` are the draft's source-note snapshots; only ids/titles are put
    in the prompt (never full source text — editing must not re-draft).
    """
    preset_cfg = EDIT_PRESETS.get(preset) if preset else None
    lines = [
        "You are Cortex Writer editing an existing Markdown document.",
        "",
        f"Document title: {title or 'Untitled draft'}",
        "Task: apply ONLY the requested edit to the text between the delimiters below.",
        "Return ONLY the complete replacement text for that scope, ready to replace the original text as-is.",
        "Do not return a diff, do not describe or list your changes, and do not add commentary.",
        "Do not wrap the result in a Markdown code fence unless the original scope itself is a code block.",
        "",
    ]
    if preset_cfg:
        lines += [
            f"Requested edit preset: {preset_cfg['label']} — {preset_cfg['guidance']}",
            "",
        ]
    if instruction and instruction.strip():
        lines += [f"Owner instruction: {instruction.strip()}", ""]

    ordered_ids: list[int] = []
    for raw in source_ids or []:
        try:
            value = int(raw)
        except (TypeError, ValueError):
            continue
        if value not in ordered_ids:
            ordered_ids.append(value)
    titles: dict[int, str] = {}
    for source in sources or []:
        if not isinstance(source, dict):
            continue
        try:
            sid = int(source.get("id"))
        except (TypeError, ValueError):
            continue
        titles[sid] = str(source.get("title") or f"Note {sid}")

    lines += [
        "Non-negotiable preservation rules (these override any conflicting instruction):",
        "- Preserve Markdown structure exactly: headings, lists, tables, links, blockquotes, code fences, indentation, blank lines and line-break style.",
        "- Preserve all Unicode characters exactly; do not transliterate or normalise them.",
        (
            "- Preserve every factual qualifier: may, might, could, usually, often, generally, "
            "some, most, approximately, up to, at least, at most, only, not, never, always, "
            "unless, except, plus every number, unit, date, condition and exception. Do not "
            "strengthen, weaken, generalise or delete them."
        ),
        (
            "- Preserve every citation marker [note:<id>] and every [elaboration] marker "
            "exactly where it applies. Never remove a citation and never invent citations."
        ),
    ]
    if ordered_ids:
        allowed_text = ", ".join(str(sid) for sid in ordered_ids)
        lines.append(
            f"- Only these note ids exist and may be cited: {allowed_text}. Never cite any other id."
        )
    else:
        lines.append("- No source notes are attached: do not add any [note:<id>] citation marker.")
    lines += [
        (
            "- Do not add facts, figures, examples or claims that are not already in the "
            "original text (for an expand edit, elaborate only on existing content)."
        ),
        "- Change only what the instruction requires; leave unrelated text byte-for-byte identical.",
    ]
    if ordered_ids:
        lines += ["", "Draft source notes (ids and titles only; do not re-draft from them):"]
        for sid in ordered_ids:
            lines.append(f"- [note:{sid}] {titles.get(sid, f'Note {sid}')}")
    lines += [
        "",
        "--- BEGIN ORIGINAL SCOPE ---",
        scope_text,
        "--- END ORIGINAL SCOPE ---",
        "",
        "Return only the complete revised replacement text for the scope between the delimiters.",
    ]
    return "\n".join(lines)


def clean_ai_output(text: str, base_scope_text: str = "") -> str:
    """Strip a single outer Markdown code fence unless the base scope has one.

    Otherwise the raw text is kept untouched (trailing newlines, Markdown and
    whitespace matter for the line diff).
    """
    if not text:
        return ""
    if (base_scope_text or "").lstrip().startswith("```"):
        return text
    match = _FENCE_RE.match(text)
    if match:
        return match.group(1)
    return text


# ---------------------------------------------------------------------------
# Small service helpers
# ---------------------------------------------------------------------------


def _source_ids(draft: WriterDraft) -> list[int]:
    raw = KbService.json_loads(draft.source_document_ids) or []
    ids: list[int] = []
    if isinstance(raw, list):
        for item in raw:
            try:
                value = int(item)
            except (TypeError, ValueError):
                continue
            if value not in ids:
                ids.append(value)
    return ids


def _sources_snapshot(draft: WriterDraft) -> list[dict]:
    raw = KbService.json_loads(draft.source_snapshot_json) or []
    return raw if isinstance(raw, list) else []


def _validate_instruction_preset(
    instruction: str | None, preset: str | None
) -> tuple[str | None, str | None]:
    raw_instruction = instruction or ""
    if len(raw_instruction) > writer.MAX_INSTRUCTIONS:
        raise HTTPException(
            422, f"Instructions must be at most {writer.MAX_INSTRUCTIONS} characters."
        )
    normalized_instruction = raw_instruction.strip() or None
    normalized_preset = (preset or "").strip() or None
    if normalized_preset is not None and normalized_preset not in EDIT_PRESETS:
        raise HTTPException(422, f"Unknown edit preset '{preset}'.")
    if normalized_instruction is None and normalized_preset is None:
        raise HTTPException(422, "Provide an edit instruction, a preset, or both.")
    return normalized_instruction, normalized_preset


def _resolve_scope(
    content: str,
    scope: str,
    selection_start: int | None,
    selection_end: int | None,
    selected_text: str | None,
) -> tuple[int, int]:
    if scope not in SCOPES:
        raise HTTPException(422, "Scope must be 'document' or 'selection'.")
    if scope == SCOPE_DOCUMENT:
        return 0, len(content)
    if selection_start is None or selection_end is None:
        raise HTTPException(
            422, "Selection scope requires selection_start and selection_end."
        )
    if (
        isinstance(selection_start, bool)
        or isinstance(selection_end, bool)
        or not isinstance(selection_start, int)
        or not isinstance(selection_end, int)
    ):
        raise HTTPException(422, "Selection offsets must be integers.")
    if selection_start < 0 or selection_end > len(content) or selection_start >= selection_end:
        raise HTTPException(
            422,
            f"Invalid selection offsets: 0 <= start < end <= {len(content)} is required.",
        )
    expected = content[selection_start:selection_end]
    if selected_text is not None and selected_text != expected:
        raise HTTPException(
            422,
            "The selected text does not match the draft content at those offsets. Reload the draft and select the text again.",
        )
    return selection_start, selection_end


def _precheck_ai() -> None:
    state, detail = ai_client.ai_status()
    if state == "disabled":
        raise HTTPException(
            503,
            "AI editing is unavailable because AI is turned off (AI_ENABLED=false). Turn AI on and configure a provider in Settings → AI providers, then try again. The draft was not changed.",
        )
    if state == "unconfigured":
        raise HTTPException(
            503,
            "AI editing requires a configured AI provider. Open Settings → AI providers and choose a provider and model, then try again. The draft was not changed.",
        )
    if state == "invalid_config":
        raise writer.ai_error("invalid_config", detail)
    if state != "ready":
        raise writer.ai_error("unavailable", detail)


def _proposal_warnings(hunks: list[dict], base_warnings: list[str]) -> list[str]:
    warnings = list(base_warnings)
    for index, hunk in enumerate(hunks, start=1):
        for cid in hunk.get("removed_citations", []) or []:
            warnings.append(
                f"Change {index} removes source attribution [note:{cid}]. Accepting it requires explicit acknowledgement."
            )
        if hunk.get("removes_elaboration"):
            warnings.append(f"Change {index} removes an [elaboration] marker.")
        for warning in hunk.get("qualifier_warnings", []) or []:
            warnings.append(f"Change {index}: {warning}.")
    return warnings


def _verified_hunks(proposal: WriterEditProposal, source_ids: list[int]) -> list[dict]:
    recomputed = compute_hunks(
        proposal.base_scope_text, proposal.proposed_scope_text, source_ids
    )
    stored = KbService.json_loads(proposal.hunks_json) or []
    stored_ids = [h.get("id") for h in stored if isinstance(h, dict)]
    if stored_ids != [h["id"] for h in recomputed]:
        raise HTTPException(
            409,
            "This edit proposal failed its integrity check and cannot be applied. Discard it and propose the edit again.",
        )
    return recomputed


def proposal_payload(proposal: WriterEditProposal) -> dict:
    hunks = KbService.json_loads(proposal.hunks_json) or []
    warnings = KbService.json_loads(proposal.warnings_json) or []
    return {
        "id": proposal.id,
        "draft_id": proposal.draft_id,
        "status": proposal.status,
        "scope": proposal.scope,
        "selection_start": proposal.selection_start,
        "selection_end": proposal.selection_end,
        "base_content_hash": proposal.base_content_hash,
        "proposed_content_hash": proposal.proposed_content_hash,
        "instruction": proposal.instruction,
        "preset": proposal.preset,
        "changed": True,
        "hunks": hunks if isinstance(hunks, list) else [],
        "warnings": warnings if isinstance(warnings, list) else [],
        "created_at": proposal.created_at,
    }


# ---------------------------------------------------------------------------
# Edit proposal workflow
# ---------------------------------------------------------------------------


def create_edit_proposal(
    db: Session,
    user_id: int,
    draft_id: int,
    *,
    instruction: str | None,
    preset: str | None,
    scope: str,
    selection_start: int | None,
    selection_end: int | None,
    selected_text: str | None,
    base_content_hash: str,
) -> tuple[WriterEditProposal | None, dict]:
    """Validate, call the AI once, compute the diff and persist a proposal.

    Returns ``(proposal, payload)``. ``proposal`` is None when the AI output is
    identical to the base scope (``status="no_changes"``, HTTP 200 in the
    route); a real successful LLM call still records one budget row.
    """
    normalized_instruction, normalized_preset = _validate_instruction_preset(
        instruction, preset
    )
    draft = writer.get_draft(db, user_id, draft_id)
    content = draft.content or ""
    if writer.content_hash(content) != base_content_hash:
        raise HTTPException(409, writer.STALE_CONTENT_MESSAGE)
    start, end = _resolve_scope(
        content, scope, selection_start, selection_end, selected_text
    )
    base_scope_text = content[start:end]

    _precheck_ai()
    if not budget_allows(db, user_id):
        raise HTTPException(
            429,
            f"Daily AI generation budget reached ({settings.KB_DAILY_GEN_LIMIT} per day). Try again tomorrow. The draft was not changed.",
        )

    source_ids = _source_ids(draft)
    sources = _sources_snapshot(draft)
    prompt = build_edit_prompt(
        title=draft.title or "",
        scope_text=base_scope_text,
        instruction=normalized_instruction,
        preset=normalized_preset,
        source_ids=source_ids,
        sources=sources,
    )
    max_tokens = max(1200, min(6000, len(base_scope_text) // 3 + 512))
    text, error_kind, error_detail = ai_client.generate_checked(
        prompt, max_tokens=max_tokens, temperature=0.2
    )
    if text is None:
        if error_kind == "disabled":
            raise HTTPException(
                503,
                "AI editing is unavailable because AI was turned off during the request. Enable AI and configure a provider in Settings → AI providers, then try again. The draft was not changed.",
            )
        if error_kind == "unconfigured":
            raise HTTPException(
                503,
                "AI editing requires a configured AI provider. Open Settings → AI providers and choose a provider and model, then try again. The draft was not changed.",
            )
        raise writer.ai_error(error_kind or "unavailable", error_detail)

    cleaned_output = clean_ai_output(text, base_scope_text)
    if not cleaned_output.strip():
        raise writer.ai_error("empty_output", "The edit contained no usable text.")
    proposed_scope_text, sanitize_warnings = sanitize_citations(
        cleaned_output, source_ids
    )
    if not proposed_scope_text.strip():
        raise writer.ai_error(
            "empty_output", "The edit contained no usable text after removing invalid citations."
        )

    proposed_full = content[:start] + proposed_scope_text + content[end:]
    if len(proposed_full) > writer.MAX_CONTENT:
        raise HTTPException(
            422,
            f"The proposed edit would make the draft longer than {writer.MAX_CONTENT} characters. The draft was not changed.",
        )
    changed = proposed_full != content
    proposed_content_hash = writer.content_hash(proposed_full)
    selection_start_out = start if scope == SCOPE_SELECTION else None
    selection_end_out = end if scope == SCOPE_SELECTION else None

    if not changed:
        record_generation(db, user_id, "writer")
        try:
            db.commit()
        except Exception as exc:  # noqa: BLE001 — budget/save failure must not corrupt state
            db.rollback()
            logger.warning("Writer edit no-change save failed: %s", exc)
            raise HTTPException(
                500,
                "The edit result could not be saved. The draft is unchanged; try again.",
            ) from exc
        payload = {
            "id": None,
            "draft_id": draft.id,
            "status": "no_changes",
            "scope": scope,
            "selection_start": selection_start_out,
            "selection_end": selection_end_out,
            "base_content_hash": base_content_hash,
            "proposed_content_hash": proposed_content_hash,
            "instruction": normalized_instruction,
            "preset": normalized_preset,
            "changed": False,
            "hunks": [],
            "warnings": sanitize_warnings,
            "created_at": utcnow(),
        }
        return None, payload

    hunks = compute_hunks(base_scope_text, proposed_scope_text, source_ids)
    warnings = _proposal_warnings(hunks, sanitize_warnings)
    proposal = WriterEditProposal(
        user_id=user_id,
        draft_id=draft.id,
        instruction=normalized_instruction,
        preset=normalized_preset,
        scope=scope,
        selection_start=selection_start_out,
        selection_end=selection_end_out,
        base_content_hash=base_content_hash,
        proposed_content_hash=proposed_content_hash,
        base_scope_text=base_scope_text,
        proposed_scope_text=proposed_scope_text,
        hunks_json=KbService.json_dumps(hunks),
        warnings_json=KbService.json_dumps(warnings),
        status="pending",
        updated_at=utcnow(),
    )
    record_generation(db, user_id, "writer")
    db.add(proposal)
    try:
        db.commit()
    except Exception as exc:  # noqa: BLE001 — failed save leaves no proposal/budget row
        db.rollback()
        logger.warning("Writer edit proposal save failed: %s", exc)
        raise HTTPException(
            500,
            "The edit proposal could not be saved. The draft is unchanged and no proposal was created; try again.",
        ) from exc
    db.refresh(proposal)
    return proposal, proposal_payload(proposal)


def get_edit_proposal(
    db: Session, user_id: int, draft_id: int, proposal_id: int
) -> WriterEditProposal:
    writer.get_draft(db, user_id, draft_id)
    proposal = (
        db.query(WriterEditProposal)
        .filter(
            WriterEditProposal.id == proposal_id,
            WriterEditProposal.user_id == user_id,
            WriterEditProposal.draft_id == draft_id,
        )
        .first()
    )
    if proposal is None:
        raise HTTPException(404, "Edit proposal not found")
    return proposal


def accept_edit_proposal(
    db: Session,
    user_id: int,
    draft_id: int,
    proposal_id: int,
    *,
    hunk_ids: list[str],
    acknowledge_attribution_removal: bool = False,
) -> tuple[WriterDraft, list[str], list[str], int | None]:
    """Assemble accepted hunks into the draft with CAS + stale checks."""
    draft = writer.get_draft(db, user_id, draft_id)
    proposal = get_edit_proposal(db, user_id, draft_id, proposal_id)
    if not isinstance(hunk_ids, list) or not hunk_ids:
        raise HTTPException(422, "Select at least one change to accept.")
    if any(not isinstance(item, str) for item in hunk_ids):
        raise HTTPException(422, "Hunk ids must be strings.")
    if len(hunk_ids) != len(set(hunk_ids)):
        raise HTTPException(422, "Duplicate hunk ids are not allowed.")
    if proposal.status == "accepted":
        raise HTTPException(409, "This edit proposal was already applied.")
    if proposal.status == "rejected":
        raise HTTPException(
            409, "This edit proposal was rejected and can no longer be applied."
        )
    if proposal.status != "pending":
        raise HTTPException(409, "This edit proposal can no longer be applied.")
    if writer.content_hash(draft.content) != proposal.base_content_hash:
        raise HTTPException(409, writer.STALE_CONTENT_MESSAGE)

    source_ids = _source_ids(draft)
    recomputed = _verified_hunks(proposal, source_ids)
    valid_ids = {h["id"] for h in recomputed}
    unknown = [hid for hid in hunk_ids if hid not in valid_ids]
    if unknown:
        raise HTTPException(422, f"Unknown hunk id(s): {', '.join(unknown)}.")

    if proposal.scope == SCOPE_SELECTION:
        start = proposal.selection_start
        end = proposal.selection_end
        if (
            start is None
            or end is None
            or start < 0
            or end > len(draft.content or "")
            or start >= end
            or (draft.content or "")[start:end] != proposal.base_scope_text
        ):
            raise HTTPException(
                409,
                "This edit proposal's selection no longer matches the draft. Propose the edit again.",
            )
    else:
        start, end = 0, len(draft.content or "")
        if (draft.content or "") != proposal.base_scope_text:
            raise HTTPException(
                409, "This edit proposal no longer matches the draft. Propose the edit again."
            )

    accepted_set = set(hunk_ids)
    assembled_scope = assemble_scope(
        proposal.base_scope_text, proposal.proposed_scope_text, accepted_set
    )
    new_content = (draft.content or "")[:start] + assembled_scope + (draft.content or "")[end:]
    if len(new_content) > writer.MAX_CONTENT:
        raise HTTPException(
            422, f"A draft can be at most {writer.MAX_CONTENT} characters."
        )

    base_cited = citation_ids(proposal.base_scope_text)
    final_scope_cited = set(citation_ids(assembled_scope))
    dropped = [cid for cid in base_cited if cid not in final_scope_cited]
    if dropped and not acknowledge_attribution_removal:
        ids_text = ", ".join(f"[note:{cid}]" for cid in dropped)
        raise HTTPException(
            409,
            f"Accepting these changes removes source attribution {ids_text}. Set acknowledge_attribution_removal=true to confirm removing it. The draft was not changed.",
        )

    warnings: list[str] = []
    for hunk in recomputed:
        if hunk["id"] not in accepted_set:
            continue
        for warning in hunk.get("qualifier_warnings", []) or []:
            warnings.append(warning)
        if hunk.get("removes_elaboration"):
            warnings.append("Removed an [elaboration] marker.")
    if dropped:
        for cid in dropped:
            warnings.append(f"Removed source attribution [note:{cid}] (accepted explicitly).")

    _cleaned, grounding = writer.validate_grounding(new_content, source_ids)
    new_hash = writer.content_hash(new_content)
    now = utcnow()
    updated = (
        db.query(WriterEditProposal)
        .filter(
            WriterEditProposal.id == proposal.id,
            WriterEditProposal.user_id == user_id,
            WriterEditProposal.draft_id == draft_id,
            WriterEditProposal.status == "pending",
        )
        .update(
            {
                WriterEditProposal.status: "accepted",
                WriterEditProposal.accepted_hunk_ids_json: KbService.json_dumps(hunk_ids),
                WriterEditProposal.applied_content_hash: new_hash,
                WriterEditProposal.updated_at: now,
            },
            synchronize_session=False,
        )
    )
    if updated != 1:
        db.rollback()
        raise HTTPException(409, "This edit proposal was already applied.")

    pre_change_content = draft.content or ""
    revision_id: int | None = None
    try:
        revision = writer.record_revision(
            db,
            user_id,
            draft.id,
            pre_change_content,
            "accepted_edit",
            proposal.id,
        )
        if revision is not None:
            db.flush()
            revision_id = revision.id
        else:
            latest = (
                db.query(WriterDraftRevision)
                .filter(
                    WriterDraftRevision.user_id == user_id,
                    WriterDraftRevision.draft_id == draft.id,
                )
                .order_by(
                    WriterDraftRevision.created_at.desc(),
                    WriterDraftRevision.id.desc(),
                )
                .first()
            )
            revision_id = latest.id if latest is not None else None
        draft.previous_content = pre_change_content
        draft.content = new_content
        draft.grounding_json = KbService.json_dumps(grounding)
        draft.updated_at = now
        db.add(draft)
        db.commit()
    except Exception as exc:  # noqa: BLE001 — failed save must keep draft/proposal intact
        db.rollback()
        logger.warning("Writer edit accept save failed: %s", exc)
        raise HTTPException(
            500,
            "The accepted edit could not be saved. The draft is unchanged, the proposal is still pending, and you can try again.",
        ) from exc
    db.refresh(draft)
    return draft, list(hunk_ids), warnings, revision_id


def reject_edit_proposal(
    db: Session, user_id: int, draft_id: int, proposal_id: int
) -> dict:
    writer.get_draft(db, user_id, draft_id)
    proposal = (
        db.query(WriterEditProposal)
        .filter(
            WriterEditProposal.id == proposal_id,
            WriterEditProposal.user_id == user_id,
            WriterEditProposal.draft_id == draft_id,
        )
        .first()
    )
    if proposal is None:
        raise HTTPException(404, "Edit proposal not found")
    if proposal.status == "rejected":
        return {"ok": True, "status": "rejected"}
    if proposal.status == "accepted":
        raise HTTPException(
            409, "This edit proposal was already applied and cannot be rejected."
        )
    if proposal.status != "pending":
        raise HTTPException(409, "This edit proposal can no longer be rejected.")
    updated = (
        db.query(WriterEditProposal)
        .filter(
            WriterEditProposal.id == proposal.id,
            WriterEditProposal.user_id == user_id,
            WriterEditProposal.draft_id == draft_id,
            WriterEditProposal.status == "pending",
        )
        .update(
            {
                WriterEditProposal.status: "rejected",
                WriterEditProposal.updated_at: utcnow(),
            },
            synchronize_session=False,
        )
    )
    if updated != 1:
        db.rollback()
        current = (
            db.query(WriterEditProposal)
            .filter(
                WriterEditProposal.id == proposal_id,
                WriterEditProposal.user_id == user_id,
                WriterEditProposal.draft_id == draft_id,
            )
            .first()
        )
        if current is not None and current.status == "rejected":
            return {"ok": True, "status": "rejected"}
        raise HTTPException(
            409, "This edit proposal was already applied and cannot be rejected."
        )
    try:
        db.commit()
    except Exception as exc:  # noqa: BLE001 — failed rejection leaves it pending
        db.rollback()
        logger.warning("Writer edit reject save failed: %s", exc)
        raise HTTPException(
            500,
            "The edit proposal could not be rejected. It is still pending; try again.",
        ) from exc
    return {"ok": True, "status": "rejected"}


# ---------------------------------------------------------------------------
# Revision history / restore
# ---------------------------------------------------------------------------


def _revision_payload(revision: WriterDraftRevision, *, include_content: bool = False) -> dict:
    payload = {
        "id": revision.id,
        "draft_id": revision.draft_id,
        "origin": revision.origin,
        "content_hash": revision.content_hash,
        "char_count": len(revision.content or ""),
        "proposal_id": revision.proposal_id,
        "created_at": revision.created_at,
    }
    if include_content:
        payload["content"] = revision.content or ""
    return payload


def list_revisions(db: Session, user_id: int, draft_id: int) -> list[dict]:
    writer.get_draft(db, user_id, draft_id)
    rows = (
        db.query(WriterDraftRevision)
        .filter(
            WriterDraftRevision.user_id == user_id,
            WriterDraftRevision.draft_id == draft_id,
        )
        .order_by(
            WriterDraftRevision.created_at.desc(), WriterDraftRevision.id.desc()
        )
        .all()
    )
    return [_revision_payload(row) for row in rows]


def get_revision(
    db: Session, user_id: int, draft_id: int, revision_id: int
) -> WriterDraftRevision:
    writer.get_draft(db, user_id, draft_id)
    revision = (
        db.query(WriterDraftRevision)
        .filter(
            WriterDraftRevision.id == revision_id,
            WriterDraftRevision.user_id == user_id,
            WriterDraftRevision.draft_id == draft_id,
        )
        .first()
    )
    if revision is None:
        raise HTTPException(404, "Revision not found")
    return revision


def get_revision_payload(
    db: Session, user_id: int, draft_id: int, revision_id: int
) -> dict:
    revision = get_revision(db, user_id, draft_id, revision_id)
    return _revision_payload(revision, include_content=True)


def restore_revision(
    db: Session,
    user_id: int,
    draft_id: int,
    revision_id: int,
    *,
    base_content_hash: str | None = None,
) -> WriterDraft:
    draft = writer.get_draft(db, user_id, draft_id)
    revision = get_revision(db, user_id, draft_id, revision_id)
    if base_content_hash is not None and writer.content_hash(draft.content) != base_content_hash:
        raise HTTPException(409, writer.STALE_CONTENT_MESSAGE)
    restored_content = revision.content or ""
    if restored_content == (draft.content or ""):
        return draft
    if len(restored_content) > writer.MAX_CONTENT:
        raise HTTPException(422, f"A draft can be at most {writer.MAX_CONTENT} characters.")
    pre_change_content = draft.content or ""
    source_ids = _source_ids(draft)
    _cleaned, grounding = writer.validate_grounding(restored_content, source_ids)
    draft.previous_content = pre_change_content
    draft.content = restored_content
    draft.grounding_json = KbService.json_dumps(grounding)
    draft.updated_at = utcnow()
    try:
        writer.record_revision(db, user_id, draft.id, pre_change_content, "restore")
        db.add(draft)
        db.commit()
    except Exception as exc:  # noqa: BLE001 — failed restore must leave draft intact
        db.rollback()
        logger.warning("Writer revision restore failed: %s", exc)
        raise HTTPException(
            500,
            "The revision could not be restored. Your draft is unchanged; try again.",
        ) from exc
    db.refresh(draft)
    return draft


__all__ = [
    "EDIT_PRESETS",
    "QUALIFIER_TERMS",
    "SCOPES",
    "SCOPE_DOCUMENT",
    "SCOPE_SELECTION",
    "accept_edit_proposal",
    "assemble_scope",
    "build_edit_prompt",
    "citation_ids",
    "clean_ai_output",
    "compute_hunks",
    "create_edit_proposal",
    "get_edit_proposal",
    "get_revision",
    "get_revision_payload",
    "list_revisions",
    "proposal_payload",
    "qualifier_warnings",
    "reject_edit_proposal",
    "restore_revision",
    "sanitize_citations",
    "split_lines",
]

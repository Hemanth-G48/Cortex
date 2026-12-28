"""Phase 7 AI tutor — RAG-grounded answers with mandatory citations (Idea 61).

``tutor_chat`` is the vault-aware counterpart of ``/api/ai/chat``: every user
message is run through Phase 3 hybrid retrieval, the top chunks are injected
as numbered context blocks with ``[source: path]`` markers, and the model must
cite or say it does not know. Empty retrieval → a capture prompt, never
hallucination (Rule A).

``tutor_doubt`` (Idea 62) re-walks a problem after explaining the blocking
concept: retrieved chunks are intersected with the topic DAG + ``kb_concepts``
to find what the student is missing, the gap is explained first, then the
problem is re-walked step by step (phrases 11–17).

The ``user_memory`` seam (Idea 79, Phase 8) is stubbed: when a user_memory
table exists in Phase 8, ``_user_memory`` will return strengths/weaknesses;
until then it returns None and the prompt omits the block gracefully.
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, field
from datetime import date

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.config import settings
from app.models import KbConcept, KbDocument, Topic, TopicDependency, TutorMessage, TutorSession
from app.services import ai_client
from app.services.kb import KbService
from app.services.kb import citations
from app.services.kb import grounding
from app.services.kb.day_window import local_today
from app.services.kb import learner_state
from app.services.kb import memory as memory_service
from app.services.kb import neardup
from app.services.kb.budget import budget_allows, record_generation
from app.services.kb.mastery import log_event
from app.services.kb import solve as solve_service
from app.services.kb.search import KbSearcher, SearchFilters, embedding_terms
from app.services.prompts import TUTOR_SYSTEM_RULE

logger = logging.getLogger(__name__)

# Reference phrasing the tutor may use for concepts in user_memory (Rule A).
REFERENCE_RE = re.compile(
    r"as you saw in your notes on\s+([A-Za-z0-9][A-Za-z0-9 &'_\-]*?)(?=[.,;!?)]|\s+and\s|\s+but\s|\s+for\s|\s+when\s|$)",
    re.IGNORECASE,
)


# --------------------------------------------------------------------------- #
# Retrieval + context assembly
# --------------------------------------------------------------------------- #
class RetrievedChunks(list):
    """Retrieved blocks. ``error`` is set when retrieval failed, so an empty list is not read as "no notes"."""

    error: str | None = None


def retrieve_chunks(
    db: Session, user_id: int, query: str, limit: int | None = None, document_id: int | None = None,
) -> list[dict]:
    """Hybrid retrieval → unified search items (phrase 3). Degrades to an empty list.

    Runs the same query-expansion pipeline as the search router (Idea 24) so
    aliases/abbreviations expand before FTS + semantic retrieval. A failure
    returns an empty list with ``error == "retrieval_error"`` (W3-3).
    """
    limit = limit or settings.KB_TUTOR_MAX_CHUNKS
    found = RetrievedChunks()
    # W5-3: a note-scoped turn searches only that document (existing SearchFilters, no search change).
    filters = SearchFilters(document_ids=[document_id]) if document_id is not None else None
    try:
        searcher = KbSearcher(db, user_id)
        # Try the raw query first. FTS AND-joins bare tokens, so expansion
        # that *adds* terms (e.g. alias canonical names) can zero-out results
        # when the doc lacks the added phrase — retry with the expanded query
        # only when the raw pass misses (Idea 24, phrase 38).
        items = _search_once(db, user_id, searcher, query, limit, filters=filters)
        if not items and KbService.bool_setting("KB_QUERY_EXPANSION_ENABLED", True):
            from app.services.kb import query as query_service

            expanded = query_service.expand(db, user_id, query)
            if expanded != query:
                items = _search_once(
                    db, user_id, searcher, expanded, limit,
                    semantic_query=embedding_terms(expanded), filters=filters,
                )
        # Progressive token drop: natural-language questions carry filler
        # words the vault may never contain ("stuck on choosing the loss…").
        # FTS AND-joins bare tokens, so drop trailing tokens until a pass
        # matches or only the first token remains.
        if not items:
            tokens = re.findall(r"[a-z0-9']+", query.lower())
            while len(tokens) > 1:
                tokens = tokens[:-1]
                items = _search_once(db, user_id, searcher, " ".join(tokens), limit, filters=filters)
                if items:
                    break
        found.extend(items)
    except Exception as exc:  # noqa: BLE001 — retrieval must never break chat
        logger.warning("Tutor retrieval failed: %s", exc)
        found.error = "retrieval_error"
    return found


def _search_once(
    db: Session, user_id: int, searcher: KbSearcher, q: str, limit: int,
    semantic_query: str | None = None, filters: SearchFilters | None = None,
) -> list[dict]:
    """One hybrid search pass; returns unified items. Failures propagate to ``retrieve_chunks``
    so a failed retrieval is reported as ``retrieval_error`` (W3-3), not as no matches."""
    result = searcher.search(
        q, mode="hybrid", limit=limit, include_content=True,
        semantic_query=semantic_query, filters=filters,
    )
    return result.get("items", [])[:limit]


def context_blocks(items: list[dict]) -> str:
    """Numbered context blocks with ``[source: path]`` markers (phrase 4).

    Built by the shared ``grounding`` module from the full chunk text, so the
    model reads the retrieved passage rather than a 24-token highlight.
    """
    return grounding.build_context(items, text_fn=grounding.display_text)


def _sources_dict(items: list[dict]) -> list[dict]:
    return [
        {
            "chunk_id": item.get("chunk_id"),
            "document_id": item.get("document_id"),
            "title": item.get("title"),
            "source_path": item.get("source_path"),
            "heading_path": item.get("heading_path"),
            "snippet": (item.get("snippet") or "")[:400],
            "score": item.get("score"),
        }
        for item in items
    ]


def _user_memory(db: Session, user_id: int) -> dict | None:
    """Phase 8 (Idea 79) strengths/weaknesses — real memory rows (phrase 31).

    Returns None when the user has no memory yet, so the prompt omits the
    strengths/weaknesses block gracefully (backward-compatible).
    """
    rows = memory_service.get_memory(db, user_id, limit=50)
    if not rows:
        return None
    strengths = [r["concept"] for r in rows if r["strength"] >= settings.kb_memory_anchor_min]
    weaknesses = [r["concept"] for r in rows if 0 < r["strength"] < settings.kb_memory_anchor_min]
    if not strengths and not weaknesses:
        return None
    return {"strengths": strengths, "weaknesses": weaknesses}


def _known_context(db: Session, user_id: int, limit: int = 10) -> list[dict]:
    """Top memory rows by strength for the "Known context" prompt block (phrase 32).

    Only rows with strength > 0 are listed — the exact set Rule A allows the
    tutor to reference.
    """
    return [
        {"concept": r["concept"], "strength": r["strength"], "last_seen": r["last_seen"]}
        for r in memory_service.get_memory(db, user_id, limit=limit)
        if r["strength"] > 0
    ]


def _rule_a_sanitize(answer: str, known: set[str]) -> str:
    """Strip references to concepts NOT in user_memory (Rule A, phrase 35).

    The prompt only authorises "as you saw in your notes on X" for concepts in
    ``known_context``; this post-check neutralises any reference to something
    else (or to anything at all when memory is empty) so the tutor never claims
    prior knowledge it cannot prove.
    """
    if not answer:
        return answer
    if not known:
        return REFERENCE_RE.sub("as you saw in your notes", answer)

    def _replace(match: re.Match) -> str:
        concept = match.group(1).strip()
        if concept.lower() in known:
            return match.group(0)
        return "as you saw in your notes"

    return REFERENCE_RE.sub(_replace, answer)


def _log_recalls(db: Session, user_id: int, answer: str, known: set[str]) -> None:
    """Log every tutor reference into learning_events (event_type=recall, phrase 40)."""
    if not known or not answer:
        return
    for match in REFERENCE_RE.finditer(answer):
        if match.group(1).strip().lower() in known:
            log_event(db, user_id, event_type="recall", topic_id=None, value=1.0)
    db.flush()


def _roll(prompt: str, *, max_tokens: int = 800, system: str | None = None) -> str | None:
    """One budget-capped LLM call; None when AI is off/unreachable."""
    if not ai_client.ai_available():
        return None
    return ai_client.generate(prompt, max_tokens=max_tokens, system=system)


# --------------------------------------------------------------------------- #
# Session history (phrase 8)
# --------------------------------------------------------------------------- #
def get_or_create_session(db: Session, user_id: int, session_id: int | None) -> TutorSession:
    """Return the caller's session, or start a new one when no id is given.

    An id that is unknown or belongs to another user is a 404 and nothing is
    written: silently starting a new thread would hide the mismatch.
    """
    if session_id is not None:
        session = db.get(TutorSession, session_id)
        if session is None or session.user_id != user_id:
            raise HTTPException(404, "Tutor session not found")
        return session
    session = TutorSession(user_id=user_id)
    db.add(session)
    db.flush()
    return session


def _history_turns(db: Session, user_id: int, session_id: int, limit: int | None = None) -> str:
    """Rolling assistant-turn window for prompt context (phrase 8)."""
    limit = limit or settings.KB_TUTOR_HISTORY_TURNS
    rows = (
        db.query(TutorMessage)
        .filter(TutorMessage.session_id == session_id, TutorMessage.user_id == user_id)
        .order_by(TutorMessage.id.desc())
        .limit(limit * 2)
        .all()
    )
    rows.reverse()
    return "\n".join(f"{m.role}: {m.content[:500]}" for m in rows)


def save_message(
    db: Session,
    user_id: int,
    session: TutorSession,
    role: str,
    content: str,
    sources: list[dict] | None = None,
    *,
    mode: str = "chat",
    state: dict | None = None,
) -> TutorMessage:
    msg = TutorMessage(
        session_id=session.id,
        user_id=user_id,
        role=role,
        content=content,
        sources=KbService.json_dumps(sources),
        mode=mode,
        state_json=KbService.json_dumps(state) if state else None,
    )
    db.add(msg)
    db.flush()
    return msg


EMPTY_ANSWER = (
    "I don't have this in your Second Brain yet. I can only answer from "
    "your own notes and materials — add a note about it (or link a source) "
    "and I'll be able to help. Want to capture this now?"
)
_WORD_PIECES = re.compile(r"(\s+)")


@dataclass
class _Turn:
    """Everything one chat turn needs, gathered before any model call."""

    message: str
    session: TutorSession
    items: list[dict]
    blocks: str = ""
    memory: object = None
    history: str = ""
    known_context: list = field(default_factory=list)
    known_set: set = field(default_factory=set)
    durable_facts: str = ""
    learner_context: str = ""
    # Every retrieved block, even when the reply abstains (``items`` is then empty).
    retrieved: list = field(default_factory=list)
    # Set when the reply is an abstention or a retrieval failure (W3-3).
    reason: str | None = None
    # Teaching mode for the chat prompt (W4-1): "chat", "hint" or "check".
    teaching: str = "chat"
    # P8-06: the Cortex-data groups the question names, the reply built from them, and the
    # evidence and unavailable sources it cites (all from the unified context bundle, W-B).
    data_groups: list = field(default_factory=list)
    data_summary: str = ""
    evidence: list = field(default_factory=list)
    # The Cortex-data lines the claim check may verify a model sentence against (labels plus date forms).
    claim_facts: list = field(default_factory=list)
    unavailable: list = field(default_factory=list)
    # "Not available" sentences for named groups the context does not hold (W-K); the reply must carry them.
    absent: list = field(default_factory=list)
    recommendations: list = field(default_factory=list)


# Abstention (D6). A question abstains when none of its content words appears in the
# best retrieved passages. Calibrated on the labelled eval corpus (160 queries, 20
# off-topic): 19/20 off-topic abstain, 123/140 answerable are answered. The shortcut:
# it is a lexical test, so it misses answerable questions phrased with no word from the
# notes (see W3_IMPLEMENTATION.md for the trade-off). Upgrade with a calibrated
# semantic score when the embedder is pinned (D2).
OFF_TOPIC_TOP_PASSAGES = 3
_ABSTAIN_STOPWORDS = frozenset(
    "the a an of in on to for and or is are was were be do does did how what which who whom whose "
    "why when where it its i my me you your we our this that these those with from by as at about "
    "can could would should tell me give explain there any some many much best".split()
)


def _off_topic(message: str, items: list[dict]) -> bool:
    """True when no content word of the question appears in the best retrieved passages (D6)."""
    terms = {w for w in re.findall(r"[a-z0-9']+", message.lower()) if len(w) > 1 and w not in _ABSTAIN_STOPWORDS}
    if not terms:
        return False
    passages = " ".join(grounding.passage_text(item) for item in items[:OFF_TOPIC_TOP_PASSAGES])
    return terms.isdisjoint(re.findall(r"[a-z0-9']+", passages.lower()))


def require_document(db: Session, user_id: int, document_id: int | None) -> None:
    """W5-3: a note-scoped turn may only name a note the caller owns (404 otherwise)."""
    if document_id is None:
        return
    owned = db.query(KbDocument.id).filter(KbDocument.id == document_id, KbDocument.user_id == user_id).first()
    if owned is None:
        raise HTTPException(404, "Document not found")


def _presentable(db: Session, user_id: int, found: list[dict]) -> list[dict]:
    """The blocks the model and the reader see (VQA defects 1 and 2).

    A block with no text once its front matter is removed is dropped. Each
    near-duplicate group (Wave 2 ``DUPLICATE_OF`` edges) is shown once, as its
    best-ranked member. Retrieval, ranking and abstention are not changed here.
    """
    blocks = [item for item in found if grounding.display_text(item)]
    canonical = neardup.canonical_document_ids(db, user_id, {item.get("document_id") for item in blocks})
    # The best-ranked note of each group is the one kept; all of its chunks stay.
    kept_note: dict[int, int] = {}
    kept = []
    for item in blocks:
        doc = item.get("document_id")
        group = canonical.get(doc, doc)
        if kept_note.setdefault(group, doc) == doc:
            kept.append(item)
    return kept


# P8-06: the Cortex data a question can be answered from. Each word routes the question to one
# context-bundle group (W-B). A question with no notes and one of these words is answered from the
# bundle alone; a question with notes gets the bundle as evidence in the prompt.
_DATA_GROUP_WORDS: tuple[tuple[str, frozenset[str]], ...] = (
    ("assignments", frozenset({"deadline", "deadlines", "due", "assignment", "assignments", "homework",
                               "exam", "exams", "midterm", "midterms"})),
    ("academic", frozenset({"grade", "grades", "marks", "gpa", "score", "scores"})),
    ("tasks", frozenset({"task", "tasks", "todo", "todos"})),
    ("mastery", frozenset({"mastery", "mastered", "weak", "weakest", "revise", "revision"})),
    ("plan", frozenset({"plan", "schedule", "agenda"})),
    ("history", frozenset({"history", "completed", "productivity"})),
    ("attendance", frozenset({"attendance", "absent", "absences", "absence"})),
    ("streak", frozenset({"streak", "streaks"})),
    ("timetable", frozenset({"timetable", "timetables"})),
    ("sleep", frozenset({"sleep", "slept", "sleeping"})),
)
# Groups the context bundle holds no source for: the reply names the missing source and says so.
_UNSOURCED_GROUPS = {
    "attendance": "attendance",
    "streak": "study streak",
    "timetable": "timetable",
    "sleep": "sleep data",
}
_RECOMMEND_WORDS = frozenset({"recommend", "recommendation", "recommendations", "suggest", "next", "focus"})
_DATA_GROUP_NAMES = {
    "assignments": "deadlines, assignments and exams",
    "academic": "grades",
    "tasks": "tasks",
    "mastery": "learning progress",
    "plan": "study plan",
    "history": "history",
    "activity": "activity",
    "recommendations": "recommendations",
}
_DATA_LIST_LIMIT = 5
_DATA_TERM_STOP = frozenset({"the", "and", "for", "are", "was", "that", "this", "with", "what", "when", "where",
                             "which", "have", "need", "any", "my", "your", "me", "i", "do", "does", "is", "it",
                             "did", "get", "got", "has", "had", "how", "many", "much", "can", "will", "about", "from"})


def _tokens(text: str) -> list[str]:
    return re.findall(r"[a-z0-9']+", text.lower())


def _data_words() -> frozenset[str]:
    return frozenset().union(*(words for _, words in _DATA_GROUP_WORDS), _RECOMMEND_WORDS)


# "What did I study last week?": a past-tense study question is about the study history.
_PAST_STUDY_RE = re.compile(r"\b(?:did i (?:study|review|practi[sc]e)|studied)\b", re.IGNORECASE)


def _data_groups(message: str) -> list[str]:
    """Cortex-data groups the question names, in a fixed order. Empty when it names none."""
    tokens = set(_tokens(message))
    past_study = _PAST_STUDY_RE.search(message) is not None
    groups = [group for group, words in _DATA_GROUP_WORDS if tokens & words or (past_study and group == "history")]
    # "next" alone asks what to do next; "next exam" names a data group and must not pull in the recommendation list.
    if tokens & (_RECOMMEND_WORDS - {"next"}) or (tokens & {"next"} and not groups):
        groups.append("recommendations")
    return groups


def _terms(text: str) -> set[str]:
    """Content words of a question or label, plural-folded, with routing and stop words removed."""
    skip = _data_words() | _DATA_TERM_STOP
    return {t.rstrip("s") for t in _tokens(text) if len(t) > 2 and t not in skip}


_LABEL_KIND_RE = re.compile(r"^[^:]*:\s*")
_LABEL_TAIL_RE = re.compile(r"(?:,|\(|\s+(?:due|in)\b).*$")


def _name_terms(label: str) -> set[str]:
    """The name words of a bundle label: "Grade: Probability quiz 8/10 in Cortex Course" -> probability, quiz."""
    return _terms(_LABEL_TAIL_RE.sub("", _LABEL_KIND_RE.sub("", label, count=1)))


def _covers(terms: set[str], label: str) -> bool:
    """An item matches when all or most of ITS name words are in the question (a one-word question: any shared word).

    One shared word of a longer name is not a match: "physics lab report" must not match "Organic Lab 3" through
    "lab", but "How long until the Organic Lab 3 deadline?" matches it on "organic" and "lab".
    """
    names = _name_terms(label)
    shared = len(terms & names)
    if len(terms) == 1:
        return shared >= 1
    return bool(names) and shared > len(names) // 2


# Words that say when, not which item: a question made only of these asks for the deadline list.
_DUE_WHEN_WORDS = frozenset({"anything", "everything", "today", "tomorrow", "week", "soon", "upcoming", "month"})
_EXAM_WORDS = frozenset({"exam", "exams", "midterm", "midterms"})
_ASSIGNMENT_ONLY_WORDS = frozenset({"assignment", "assignments", "homework", "deadline", "deadlines", "due"})
_DUE_DATE_RE = re.compile(r" due (\d{4}-\d{2}-\d{2})$")


def _due_on(label: str) -> date | None:
    """The due date a bundle label ends with ("Assignment: Essay due 2026-01-15"), or None."""
    m = _DUE_DATE_RE.search(label)
    return date.fromisoformat(m.group(1)) if m else None


def _due_window(tokens: set[str], today: date) -> tuple[str, date, date] | None:
    """(phrase, first day, last day) a generic "when" question asks about. None: no window (all upcoming items)."""
    if "tomorrow" in tokens:
        tomorrow = date.fromordinal(today.toordinal() + 1)
        return "tomorrow", tomorrow, tomorrow
    if "today" in tokens:
        return "today", today, today
    if "week" in tokens:
        return "in the next 7 days", today, date.fromordinal(today.toordinal() + 7)
    return None


def _no_items_sentence(name: str) -> str:
    """"There are no grades in your Cortex data.", with the verb agreeing with an uncountable group."""
    verb = "is no" if name in _UNCOUNTABLE_GROUPS else "are no"
    return f"There {verb} {name} in your Cortex data."


def _recommendations(db: Session, user_id: int) -> list[dict] | None:
    """The top recommendations from the existing service (W-C is not merged; see the W-G log). None on failure."""
    try:
        from app.services.kb import recommendations as recommendation_service

        items = recommendation_service.list_recommendations(db, user_id, limit=3)["items"]
    except Exception as exc:  # noqa: BLE001 — a failed read is reported as unavailable, never guessed
        logger.warning("Tutor recommendations unavailable: %s", exc)
        return None
    return [
        {
            "id": i.get("id"), "domain": i.get("domain"), "title": i.get("title"),
            "action": i.get("action") or i.get("title"), "reason": i.get("reason") or "",
            "evidence": list(i.get("evidence") or []),
        }
        for i in items
    ]


def _data_lines(bundle: dict, groups: list[str], message: str) -> tuple[list[str], list[dict], list[str]]:
    """Answer lines, evidence and unavailable groups for the Cortex-data groups a question names.

    Every line is a bundle item or a fixed sentence. An item the bundle does not hold is never named,
    so an unknown deadline, grade or task comes back as "not in your Cortex data".
    """
    sources = bundle.get("sources") or {}
    terms = _terms(message)
    lines: list[str] = []
    evidence: list[dict] = []
    unavailable: list[str] = []
    for group in groups:
        if group == "recommendations":
            continue
        if group in _UNSOURCED_GROUPS:
            unavailable.append(group)
            lines.append(f"Your Cortex data has no {_UNSOURCED_GROUPS[group]}. {_NOT_AVAILABLE_TAIL} {group}.")
            continue
        name = _DATA_GROUP_NAMES.get(group, group)
        section = sources.get(group) or {}
        if section.get("status") == "unavailable":
            unavailable.append(group)
            lines.append(f"I can't read your {name} right now, so I can't say what is there.")
            continue
        items = section.get("items") or []
        tokens = set(_tokens(message))
        if group == "assignments" and tokens & _EXAM_WORDS and not tokens & _ASSIGNMENT_ONLY_WORDS:
            # "When is my next exam?" asks for exams: an assignment is not an exam, and no exam is not a gap to fill.
            items = [i for i in items if (i.get("label") or "").startswith("Exam:")]
            if not items:
                unavailable.append("exams")
                lines.append(f"I don't have any exams in your Cortex data. {_NOT_AVAILABLE_TAIL} exams.")
                continue
        if not items:
            unavailable.append(group)
            lines.append(f"{_no_items_sentence(name)} {_NOT_AVAILABLE_TAIL} {name}.")
            continue
        if group == "assignments" and terms <= _DUE_WHEN_WORDS:
            # "Do I have anything due tomorrow?" names no item: answer from the deadline list for that day or week.
            window = _due_window(tokens, local_today())
            matched = [
                i for i in items
                if window is None or (_due_on(i.get("label") or "") is not None
                                      and window[1] <= _due_on(i.get("label") or "") <= window[2])
            ]
            if not matched and window is not None:
                lines.append(f"I don't have any deadlines due {window[0]} in your Cortex data.")
                continue
        else:
            matched = [i for i in items if not terms or _covers(terms, i.get("label") or "")]
        if not matched:
            unavailable.append(group)
            lines.append(f"I don't have a matching item for {name} in your Cortex data. {_NOT_AVAILABLE_TAIL} {name}.")
            continue
        for item in matched[:_DATA_LIST_LIMIT]:
            label = grounding.neutralise(item.get("label") or "")
            lines.append(f"- {label} ({item.get('source')}, {item.get('freshness')})")
            evidence.append({
                "source": item.get("source"), "label": label, "as_of": item.get("as_of"),
                "freshness": item.get("freshness"), "confidence": item.get("confidence"),
            })
    return lines, evidence, unavailable


def _claim_facts(evidence: list[dict]) -> list[str]:
    """Cortex-data lines a model sentence is checked against: each item's label plus the forms a due date is
    written in ("2026-12-29", "29 December 2026", "in 2 days"), so a true date the model states is kept."""
    today = local_today()
    lines = []
    for e in evidence:
        label = e.get("label") or ""
        due = _due_on(label)
        if due is None:
            lines.append(label)
            continue
        days = (due - today).days
        when = "today" if days == 0 else "tomorrow" if days == 1 else f"in {days} days" if days > 1 else f"{-days} days overdue"
        lines.append(f"{label} {due.isoformat()} {due.strftime('%-d %B %Y')} {when}")
    return lines


def _attach_data(db: Session, user_id: int, turn: _Turn, bundle: dict) -> None:
    """Fill the turn's Cortex-data fields from the bundle for the groups its question names."""
    groups = _data_groups(turn.message)
    submission = _SUBMISSION_RE.search(turn.message) is not None
    if not groups and not submission:
        return
    lines, evidence, unavailable = _data_lines(bundle, groups, turn.message) if groups else ([], [], [])
    if "recommendations" in groups:
        recs = _recommendations(db, user_id)
        if recs is None:
            unavailable.append("recommendations")
            lines.append("I can't read your recommendations right now.")
        elif not recs:
            lines.append("I have no recommendation grounded in your data right now.")
        else:
            turn.recommendations = recs
            lines.append("Suggested next (from your recommendations):")
            lines.extend(f"- {r['action']}" + (f": {r['reason']}" if r["reason"] else "") for r in recs)
            # The recommendation list is the source of these lines: each item's own evidence refs back them.
            for r in recs:
                refs = r["evidence"] or [{"source": f"recommendation:{r['id']}", "label": r["title"]}]
                evidence.extend(
                    {"source": ref.get("source"), "label": ref.get("label"), "as_of": ref.get("as_of"),
                     "freshness": ref.get("freshness"), "confidence": "inferred"}
                    for ref in refs
                )
    if submission:
        # The context lists open assignments only; no submitted status is held for any of them.
        unavailable.append("submission")
        lines.append(_SUBMISSION_ABSENT)
    turn.data_groups = groups
    turn.data_summary = "\n".join(lines)
    turn.evidence = evidence
    turn.claim_facts = _claim_facts(evidence)
    turn.unavailable = unavailable
    turn.absent = [line for line in lines if _NOT_AVAILABLE_TAIL in line or line == _SUBMISSION_ABSENT]


# Names the missing group, so the statement reads the same for any group name ("Not available: history.").
_NOT_AVAILABLE_TAIL = "Not available:"
_UNCOUNTABLE_GROUPS = frozenset({"history"})
_SUBMISSION_ABSENT = "Submission status is not available in your Cortex data."
_SUBMISSION_RE = re.compile(r"\b(?:submit|submitted|submission|handed in|hand in|turned in)\b", re.IGNORECASE)


def _absent_subjects(turn: _Turn) -> list[str]:
    """Capitalised names in the question that neither the notes nor the Cortex data mention."""
    text = "\n".join(
        [e.get("label") or "" for e in turn.evidence] + [grounding.passage_text(i) for i in turn.items]
    ).lower()
    absent = [t for t in grounding.named_terms(turn.message) if t.lower().rstrip("s") not in text]
    # named_terms returns lower case: show each name as the question wrote it.
    return [m.group() for t in absent if (m := re.search(re.escape(t), turn.message, re.IGNORECASE))]


def _with_absent(answer: str, turn: _Turn) -> str:
    """The reply carries the "not available" sentences: named groups, submission status, and named subjects
    that the notes and Cortex data do not mention."""
    statements = list(turn.absent)
    subjects = _absent_subjects(turn)
    if subjects:
        statements.append(f"Not available in your notes or Cortex data: {', '.join(subjects)}.")
    missing = [line for line in statements if line not in answer]
    if not missing:
        return answer
    return answer.rstrip() + "\n\n" + " ".join(missing)


def _data_block(turn: _Turn) -> str:
    """The prompt block for a model answer: the Cortex data for this question and what is not available."""
    if not turn.data_summary:
        return ""
    return (
        "Cortex data for this question (the only facts you may state about the student's deadlines, grades, "
        "tasks and history; anything not listed is not in their data, so say so):\n" + turn.data_summary
    )


def _data_turn(db: Session, user_id: int, turn: _Turn) -> _Turn:
    """A turn with no usable notes: attach Cortex data when the question names some (or asks about submission)."""
    groups = _data_groups(turn.message)
    if groups or _SUBMISSION_RE.search(turn.message):
        from app.services.kb import context as context_service

        _attach_data(db, user_id, turn, context_service.build_bundle(db, user_id))
    return turn


def _start_turn(
    db: Session, user_id: int, message: str, session_id: int | None, document_id: int | None = None,
) -> _Turn:
    """Retrieve the notes and open the session. Writes nothing yet."""
    require_document(db, user_id, document_id)
    # The scope argument is sent only when set, so unscoped turns keep the existing call shape.
    scope = {} if document_id is None else {"document_id": document_id}
    found = retrieve_chunks(db, user_id, message, **scope)
    error = getattr(found, "error", None)
    retrieved = list(found)
    session = get_or_create_session(db, user_id, session_id)
    if error or not retrieved or _off_topic(message, retrieved):
        reason = error or "no_evidence"
        turn = _Turn(message=message, session=session, items=[], retrieved=retrieved, reason=reason)
        return _data_turn(db, user_id, turn)
    # After the abstention decision, so D6 and the recall guard see the raw retrieval.
    items = _presentable(db, user_id, retrieved)
    if not items:
        turn = _Turn(message=message, session=session, items=[], retrieved=retrieved, reason="no_evidence")
        return _data_turn(db, user_id, turn)
    known_context = _known_context(db, user_id)
    # Phase 10 (Ideas 92/95): durable facts + learner context blocks.
    from app.services.kb import context as context_service
    from app.services.kb import memory_longterm

    # P8-06: one bundle per turn, from the unified context engine (W-B).
    bundle = context_service.build_bundle(db, user_id)
    turn = _Turn(
        message=message,
        session=session,
        items=items,
        retrieved=retrieved,
        blocks=context_blocks(items),
        memory=_user_memory(db, user_id),
        history=_history_turns(db, user_id, session.id),
        known_context=known_context,
        known_set={k["concept"].lower() for k in known_context},
        durable_facts=memory_longterm.durable_facts_block(db, user_id),
        learner_context=context_service.context_prompt_block(bundle),
    )
    _attach_data(db, user_id, turn, bundle)
    turn.learner_context = "\n\n".join(b for b in (turn.learner_context, _data_block(turn)) if b)
    return turn


def _turn_prompt(turn: _Turn, *, insist_cite: bool = False) -> str:
    from app.services.prompts import tutor_chat_prompt

    # The retry carries the same context as the first attempt (W3-4).
    return tutor_chat_prompt(
        turn.message, turn.blocks, memory=turn.memory, history=turn.history, known_context=turn.known_context,
        insist_cite=insist_cite, durable_facts=turn.durable_facts, learner_context=turn.learner_context,
        teaching=turn.teaching,
    )


def _chat_answer(db: Session, user_id: int, turn: _Turn) -> tuple[str, bool]:
    """One budget-capped answer, with one citation retry. Falls back to the cited deterministic answer."""
    if not budget_allows(db, user_id):
        return _fallback_answer(turn.message, turn.items, turn.data_summary), False
    raw = _roll(_turn_prompt(turn), system=TUTOR_SYSTEM_RULE)
    if not raw:
        return _fallback_answer(turn.message, turn.items, turn.data_summary), False
    record_generation(db, user_id, "tutor")
    answer = grounding.strip_unresolved(raw, turn.items)
    # Post-generation citation check — regenerate once if missing (phrase 7).
    if not _cited(answer, turn.items, turn.message) and budget_allows(db, user_id):
        retry = _roll(_turn_prompt(turn, insist_cite=True), system=TUTOR_SYSTEM_RULE)
        if retry:
            answer = grounding.strip_unresolved(retry, turn.items)
            record_generation(db, user_id, "tutor")
    return answer, True


def _supported_numbers(answer: str, items: list[dict], question: str | None = None) -> list[int]:
    """Block numbers a marker names where that block supports the sentence it cites (citefix).

    A marker on an unrelated block, or on no retrieved block, cites nothing. With ``question`` (round 4) the
    cited block must also address the question.
    """
    return grounding.supported_numbers(answer, items, question)


def _cited(answer: str, items: list[dict], question: str | None = None) -> bool:
    """True when the answer carries a supported citation to a retrieved block (W3-1, citefix)."""
    return bool(_supported_numbers(answer, items, question))


def _page_boundaries(db: Session, document_id: int) -> list[tuple[int, int]]:
    doc = db.get(KbDocument, document_id)
    stored = (KbService.json_loads(doc.metadata_json) or {}).get("page_boundaries") if doc else None
    return [tuple(b) for b in stored or []]


def _answer_pages(db: Session, answer: str, items: list[dict]) -> dict[int, int]:
    """Block number -> PDF page of the ANSWER sentence that cites it (verification 00).

    The sentence is matched inside that block's own text. A block whose sentence is
    not located gets no entry, so its citation shows no page rather than a guess.
    """
    pages: dict[int, int] = {}
    bounds_by_doc: dict[int, list[tuple[int, int]]] = {}
    for claim, marker in grounding.answer_claims(answer):
        if not claim:
            continue
        for c in grounding.map_citations(marker, items)["citations"]:
            n = c["n"]
            item = items[n - 1]
            if n in pages or item.get("doc_type") != "pdf":
                continue
            doc_id = item.get("document_id")
            if doc_id not in bounds_by_doc:
                bounds_by_doc[doc_id] = _page_boundaries(db, doc_id)
            idx = citations.locate_sentence(item.get("content") or "", claim)
            if idx is None:
                continue
            page = citations.resolve_page("pdf", (item.get("char_start") or 0) + idx, bounds_by_doc[doc_id])
            if page is not None:
                pages[n] = page
    return pages


def _cited_sources(db: Session, answer: str, items: list[dict], question: str | None = None) -> list[dict]:
    """The cited blocks, each with the page of its citing sentence (sync and stream done)."""
    numbers = _supported_numbers(answer, items, question)
    pages = _answer_pages(db, answer, items)
    sources = _sources_dict([items[n - 1] for n in numbers])
    for entry, n in zip(sources, numbers):
        entry["page"] = pages.get(n)
    return sources


def _solve_answer(db: Session, user_id: int, turn: _Turn) -> tuple[str, bool, dict]:
    """Deep Solve (GAP-08): bounded plan, steps and replan. Each model call is budget-checked."""

    def generate(prompt: str) -> str | None:
        if not budget_allows(db, user_id):
            return None
        raw = _roll(prompt, max_tokens=500)
        if raw:
            record_generation(db, user_id, "tutor")
        return raw

    result = solve_service.run_solve(turn.message, turn.blocks, generate)
    if result.answer is None:
        return _fallback_answer(turn.message, turn.items, turn.data_summary), False, {"steps": [], "replans": 0}
    return result.answer, result.ai_used, result.to_state()


def _finish_empty(db: Session, user_id: int, turn: _Turn, mode: str) -> dict:
    """Empty retrieval: the capture prompt, saved as a plain turn. Never hallucinate (Rule A)."""
    answer = _empty_answer(turn.reason)
    save_message(db, user_id, turn.session, "user", turn.message, mode=mode)
    save_message(db, user_id, turn.session, "assistant", answer, sources=[], mode=mode)
    db.flush()
    return {
        "session_id": turn.session.id,
        "answer": answer,
        "sources": [],
        "retrieved": _sources_dict(turn.retrieved),
        "empty_retrieval": True,
        "reason": turn.reason or "no_evidence",
        "fallback_reason": turn.reason or "no_evidence",
        "ai_used": False,
        "mode": mode,
        "steps": [],
        "evidence": [],
        "unavailable": list(turn.unavailable),
        "recommendations": [],
    }


def _finish_data(db: Session, user_id: int, turn: _Turn, mode: str) -> dict:
    """A question about Cortex data, with no usable notes: answered from the context bundle, no model call.

    Every line names a bundle item, or says the item is not in the user's data. The reply carries the
    evidence it was built from and the sources that were unavailable (P8-06).
    """
    answer = "From your Cortex data:\n" + turn.data_summary
    save_message(db, user_id, turn.session, "user", turn.message, mode=mode)
    save_message(db, user_id, turn.session, "assistant", answer, sources=[], mode=mode)
    db.flush()
    return {
        "session_id": turn.session.id,
        "answer": answer,
        "sources": [],
        "retrieved": _sources_dict(turn.retrieved),
        "empty_retrieval": True,
        # ``reason`` keeps the notes result (no_evidence or retrieval_error); the answer's source is separate.
        "reason": turn.reason or "no_evidence",
        "answered_from": "cortex_data",
        "fallback_reason": None,
        "ai_used": False,
        "cited": False,
        "conflicts": [],
        "mode": mode,
        "steps": [],
        "evidence": list(turn.evidence),
        "unavailable": list(turn.unavailable),
        "recommendations": list(turn.recommendations),
    }


RETRIEVAL_ERROR_ANSWER = "I couldn't search your notes just now. Try the question again in a moment."


def _empty_answer(reason: str | None) -> str:
    """The reply for a turn with no notes to answer from (W3-3)."""
    return RETRIEVAL_ERROR_ANSWER if reason == "retrieval_error" else EMPTY_ANSWER


def _fallback_reason(db: Session, user_id: int) -> str:
    """Why a reply is not model-generated: the daily budget, else the provider (W3-3)."""
    return "provider_unavailable" if budget_allows(db, user_id) else "budget"


def _strip_unsupported(answer: str, turn: _Turn) -> str:
    """P8-06 claim check: a model sentence stating a date, deadline, grade or score that neither the
    Cortex data nor the retrieved notes contain is removed, and the reply says so."""
    evidence_text = "\n".join(
        [f"{e.get('label') or ''} {e.get('source') or ''} {e.get('freshness') or ''}" for e in turn.evidence]
        + turn.claim_facts + [grounding.passage_text(i) for i in turn.items]
    )
    # Status claims are checked against the Cortex-data labels only, never against note wording (W-K).
    facts = "\n".join(turn.claim_facts)
    flagged = grounding.unsupported_data_claims(answer, evidence_text, facts=facts)
    if not flagged:
        return answer
    for sentence in flagged:
        answer = answer.replace(sentence, "", 1)
    return answer.strip() + "\n\nI removed a date, deadline, grade or score I could not find in your Cortex data or notes."


def _finish_turn(
    db: Session, user_id: int, turn: _Turn, answer: str, used_ai: bool, mode: str, state: dict | None
) -> dict:
    """Post-checks, concept bookkeeping, persistence and metering. Shared by the sync and streamed paths."""
    reason = None if used_ai else _fallback_reason(db, user_id)
    # Unresolved citation markers are not citations: drop them (W3-1).
    answer = grounding.strip_unresolved(answer, turn.items)
    if used_ai:
        answer = _strip_unsupported(answer, turn)
    answer = _with_absent(answer, turn)
    # Rule A post-check: strip references to concepts not in user_memory (phrase 35).
    answer = _rule_a_sanitize(answer, turn.known_set)
    # Retrieval never changes user_memory (W4-2): memory moves only on quiz, practice and revision evidence.
    # Log every surviving reference for trajectory analysis (phrase 40).
    _log_recalls(db, user_id, answer, turn.known_set)

    # Sources are the blocks the answer cites; every retrieved block stays inspectable (W3-2).
    # A cited block's page comes from the answer sentence that cites it (verification 00).
    # Round 4: the question check applies to model answers only; the deterministic fallback keeps its old rule.
    question = turn.message if used_ai else None
    sources = _cited_sources(db, answer, turn.items, question)
    save_message(db, user_id, turn.session, "user", turn.message, mode=mode)
    save_message(db, user_id, turn.session, "assistant", answer, sources=sources, mode=mode, state=state)
    # Phase 10 (Rule A, Idea 100): meter every tutor turn into ai_logs.
    try:
        from app.services.kb import ai_log as ai_log_service

        ai_log_service.log_event(
            db, user_id,
            feature="tutor",
            request=turn.message,
            response=answer[:2000],
            retrieval={"mode": "hybrid", "chunk_ids": [i.get("chunk_id") for i in turn.items[:10]]},
            tokens=KbService.token_estimate(f"{turn.message} {answer}"),
        )
    except Exception:  # noqa: BLE001 — logging must never break chat
        pass
    db.flush()
    return {
        "session_id": turn.session.id,
        "answer": answer,
        "sources": sources,
        "retrieved": _sources_dict(turn.retrieved),
        "empty_retrieval": False,
        "ai_used": used_ai,
        "cited": _cited(answer, turn.items, question),
        # X-CITE: cited blocks that disagree; the answer is returned unchanged (see grounding.conflicts).
        "conflicts": grounding.conflicts(answer, turn.items),
        "reason": reason,
        "fallback_reason": reason,
        "mode": mode,
        "steps": (state or {}).get("steps", []),
        # P8-06: what the reply was built from (Cortex-data items and cited notes) and what was unavailable.
        "evidence": list(turn.evidence) + [
            {"source": "note", "label": s.get("title") or s.get("source_path"), "as_of": None,
             "freshness": None, "confidence": "confirmed"}
            for s in sources
        ],
        "unavailable": list(turn.unavailable),
        "recommendations": list(turn.recommendations),
    }


def tutor_chat(
    db: Session, user_id: int, message: str, session_id: int | None = None, mode: str = "chat",
    document_id: int | None = None,
) -> dict:
    """Full RAG chat turn (phrases 3–9). ``mode="solve"`` runs the bounded Deep Solve loop (GAP-08)."""
    turn = _start_turn(db, user_id, message, session_id, document_id)
    turn.teaching = mode
    if not turn.items:
        # A submission question has no data group but still has a "not available" statement to give.
        if turn.data_groups or turn.absent:
            return _finish_data(db, user_id, turn, mode)
        return _finish_empty(db, user_id, turn, mode)
    if mode == "solve":
        answer, used_ai, state = _solve_answer(db, user_id, turn)
    else:
        answer, used_ai = _chat_answer(db, user_id, turn)
        state = None
    return _finish_turn(db, user_id, turn, answer, used_ai, mode, state)


def _words(text: str):
    for piece in _WORD_PIECES.split(text):
        if piece:
            yield "token", {"text": piece}


def _stream_chat(db: Session, user_id: int, turn: _Turn):
    """Yield token events from the provider. Returns (answer, used_ai), or None after an error event.

    A provider that cannot stream (Anthropic, Google) or an empty stream gets the deterministic cited
    answer, streamed word by word. The citation retry is not run here: text already shown cannot be
    replaced, so ``cited`` in the reply shows whether the streamed answer carries a citation.
    """
    text = ""
    if budget_allows(db, user_id) and ai_client.ai_available():
        tokens = None
        try:
            tokens = ai_client.generate_stream(_turn_prompt(turn), max_tokens=800, system=TUTOR_SYSTEM_RULE)
            for token in tokens:
                if not token:
                    continue
                text += token
                yield "token", {"text": token}
        except Exception as exc:  # noqa: BLE001 — surfaced as an error event; nothing is saved
            logger.warning("Tutor stream failed: %s", exc)
            yield "error", {"message": str(exc) or "AI provider failed"}
            return None
        finally:
            close = getattr(tokens, "close", None)
            if close is not None:
                try:
                    close()
                except Exception:  # noqa: BLE001
                    pass
    if text.strip():
        record_generation(db, user_id, "tutor")
        return text, True
    answer = _fallback_answer(turn.message, turn.items, turn.data_summary)
    yield from _words(answer)
    return answer, False


def tutor_chat_events(
    db: Session, user_id: int, message: str, session_id: int | None = None, mode: str = "chat",
    document_id: int | None = None,
):
    """Yield ``(event, payload)`` for one streamed turn: ``sources``, then ``token``s, then ``done``.

    An ``error`` event ends the stream and nothing is saved. ``done`` carries the same reply as
    ``tutor_chat``; the client replaces the streamed text with ``done.answer``, which is sanitised.
    """
    turn = _start_turn(db, user_id, message, session_id, document_id)
    turn.teaching = mode
    # Before the answer only the retrieved list is known; ``done.sources`` is the cited subset (W3-2).
    yield "sources", {
        "session_id": turn.session.id,
        "sources": _sources_dict(turn.retrieved),
        "retrieved": _sources_dict(turn.retrieved),
        "empty_retrieval": not turn.items,
    }
    if not turn.items:
        if turn.data_groups:
            done = _finish_data(db, user_id, turn, mode)
            yield from _words(done["answer"])
            yield "done", done
            return
        yield from _words(_empty_answer(turn.reason))
        yield "done", _finish_empty(db, user_id, turn, mode)
        return
    if mode == "solve":
        answer, used_ai, state = _solve_answer(db, user_id, turn)
        yield from _words(answer)
        yield "done", _finish_turn(db, user_id, turn, answer, used_ai, mode, state)
        return
    streamed = yield from _stream_chat(db, user_id, turn)
    if streamed is None:
        return
    answer, used_ai = streamed
    yield "done", _finish_turn(db, user_id, turn, answer, used_ai, mode, None)


_NO_NOTE_LINE = "I don't have this in your Second Brain yet. Add a note about it and I'll be able to help."


def _quotable(message: str, items: list[dict]) -> list[dict]:
    """The top notes the no-provider reply may quote: those that pass the model path's question gate.

    The gate is ``grounding.answers_question`` (the per-block check the model path applies to its citations).
    The turn-level off-topic gate only asks whether the question shares a word with the top passages as a
    group, so a note unrelated to the question could ride along with one that is related (report 9b, defect 3).
    """
    top = items[:3]
    keep = grounding.answers_question(message, [(message, n) for n in range(1, len(top) + 1)], top)
    return [item for item, ok in zip(top, keep) if ok]


def _fallback_answer(message: str, items: list[dict], data_summary: str = "") -> str:
    """Deterministic cited fallback (phrase 9) — no LLM, always cited.

    P8-06: ``data_summary`` is the Cortex-data answer for the question (from the context bundle), so
    the no-provider reply is a grounded summary too.
    """
    if not items:
        return _NO_NOTE_LINE
    quoted = _quotable(message, items)
    if not quoted:
        # No retrieved note addresses the question: say so, and keep the Cortex-data answer if there is one.
        return "\n".join((["From your Cortex data:", data_summary] if data_summary else []) + [_NO_NOTE_LINE])
    lines = (["From your Cortex data:", data_summary] if data_summary else []) + ["Here's what your notes say:"]
    for i, item in enumerate(quoted, start=1):
        src = grounding.source_label(item)
        # The passage itself as one plain line — not the search highlight,
        # whose <mark> tags would show up raw in the chat.
        snippet = grounding.preview(grounding.display_text(item), 300)
        lines.append(f"{i}. [source: {src}] {snippet}")
    lines.append("(Deterministic answer — AI generation is disabled.)")
    return "\n".join(lines)


# --------------------------------------------------------------------------- #
# Idea 62 — doubt solving
# --------------------------------------------------------------------------- #
# P6-11: a prerequisite counts as mastered in these learner states (default applied by the
# orchestrator, owner not yet decided).
_MASTERED_STATES = frozenset({"proficient", "strong"})


def blocking_concepts(db: Session, user_id: int, items: list[dict]) -> list[dict]:
    """Candidate blocking concepts (phrase 12): intersect retrieved chunks with
    the topic DAG prereqs + kb_concepts.

    Returns ``[{concept, definition, topic_id, topic_name}]`` — the prereqs of
    matched topics whose mastery is weak/unknown, plus kb_concepts whose
    canonical name appears in the chunk text.
    """
    matched_topic_ids: set[int] = set()
    # Strip FTS <mark> highlight tags so topic-name substring matching works
    # across highlighted terms (e.g. "<mark>Linear</mark> regression").
    haystack = " ".join(
        (item.get("snippet") or "") + " " + (item.get("heading_path") or "")
        for item in items
    ).replace("<mark>", "").replace("</mark>", "").lower()

    # Topics whose name appears in retrieved chunks.
    for topic in db.query(Topic).filter(Topic.user_id == user_id).all():
        if topic.normalized_name and topic.normalized_name in haystack:
            matched_topic_ids.add(topic.id)
        if topic.name and topic.name.lower() in haystack:
            matched_topic_ids.add(topic.id)

    # Prereq topics (the DAG) of matched topics.
    out: list[dict] = []
    seen: set[int] = set()
    if matched_topic_ids:
        deps = (
            db.query(TopicDependency)
            .filter(
                TopicDependency.user_id == user_id,
                TopicDependency.postreq_topic_id.in_(list(matched_topic_ids)),
            )
            .all()
        )
        for dep in deps:
            prereq = db.get(Topic, dep.prereq_topic_id)
            if prereq is None or prereq.id in seen:
                continue
            seen.add(prereq.id)
            # Only surface prereqs the student hasn't mastered (phrase 12). P6-11: judged from the
            # learner state computed on read (proficient or strong, or cleared by the learner's own
            # override), not the stored classification, which goes stale (W4 R3).
            state = learner_state.topic_state(db, user_id, prereq.id)
            if not (state["cleared_by"] == "override" or state["state"] in _MASTERED_STATES):
                out.append(
                    {
                        "concept": prereq.name,
                        "definition": None,
                        "topic_id": prereq.id,
                        "topic_name": prereq.name,
                        "kind": "prerequisite",
                    }
                )

    # kb_concepts whose canonical name or alias appears in the chunks.
    for concept in db.query(KbConcept).filter(KbConcept.user_id == user_id).all():
        names = [concept.canonical_name or ""] + (KbService.json_loads(concept.aliases) or [])
        if any(str(n).strip().lower() and str(n).strip().lower() in haystack for n in names):
            if concept.id in seen:
                continue
            seen.add(concept.id)
            out.append(
                {
                    "concept": concept.canonical_name,
                    "definition": concept.definition,
                    "topic_id": None,
                    "topic_name": None,
                    "kind": "concept",
                }
            )
    return out[:5]


def tutor_doubt(
    db: Session,
    user_id: int,
    question: str,
    step_where_stuck: str | None = None,
    session_id: int | None = None,
    topic_id: int | None = None,
) -> dict:
    """Gap-first doubt resolution (phrases 11–17)."""
    # An explicit topic attribution must reference a topic the caller owns.
    if topic_id is not None:
        topic = db.get(Topic, topic_id)
        if topic is None or topic.user_id != user_id:
            raise HTTPException(404, "Topic not found")

    items = _presentable(db, user_id, retrieve_chunks(db, user_id, f"{question} {step_where_stuck or ''}"))
    blocking = blocking_concepts(db, user_id, items)
    session = get_or_create_session(db, user_id, session_id)
    used_ai = False

    # Log a doubt event only for a genuinely resolved, owned topic: the explicit request topic, else
    # the first blocking concept's topic. Never attribute to an arbitrary first topic of the user.
    # This runs before the no-notes return, so an explicit owned topic is attributed with no notes too
    # (Phase 4 F2). "doubt" is not in mastery_policy.OBSERVED_EVENT_TYPES, so it moves no mastery.
    resolved_topic_id = topic_id
    if resolved_topic_id is None and blocking:
        resolved_topic_id = blocking[0].get("topic_id")
    if resolved_topic_id is not None:
        log_event(db, user_id, event_type="doubt", topic_id=resolved_topic_id, value=0.5)
        db.flush()

    if not items:
        answer = (
            "I don't have notes on this yet — add them to your Second Brain "
            "and I can help you through the stuck step."
        )
        save_message(db, user_id, session, "user", question)
        save_message(db, user_id, session, "assistant", answer, sources=[])
        db.flush()
        return {
            "session_id": session.id,
            "answer": answer,
            "sources": [],
            "blocking_concepts": [],
            "ai_used": False,
            "follow_ups": ["capture"],
        }

    blocks = context_blocks(items)
    gap_line = "\n".join(
        f"- {b['concept']}" + (f": {b['definition']}" if b.get("definition") else "")
        for b in blocking
    ) or "none detected"

    from app.services.prompts import tutor_doubt_prompt

    if budget_allows(db, user_id):
        raw = _roll(tutor_doubt_prompt(question, step_where_stuck, blocks, gap_line), max_tokens=900)
        if raw:
            # The call was made, so it is metered even when its answer is rejected below.
            record_generation(db, user_id, "doubt")
            # P8-06 claim check, as for chat replies: a date, deadline, grade or score that the prompt did not
            # contain makes the answer unusable, and the deterministic grounded answer is shown instead.
            shown = "\n".join([question, step_where_stuck or "", blocks, gap_line])
            if grounding.unsupported_data_claims(raw, shown):
                answer = _doubt_fallback(question, items, blocking)
            else:
                used_ai = True
                answer = raw
        else:
            answer = _doubt_fallback(question, items, blocking)
    else:
        answer = _doubt_fallback(question, items, blocking)

    sources = _sources_dict(items)
    save_message(db, user_id, session, "user", question)
    save_message(db, user_id, session, "assistant", answer, sources=sources)
    db.flush()

    follow_ups = ["review_prerequisite"] if blocking else []
    follow_ups.append("try_practice_question")
    return {
        "session_id": session.id,
        "answer": answer,
        "sources": sources,
        "blocking_concepts": blocking,
        "ai_used": used_ai,
        "follow_ups": follow_ups,
    }


def _doubt_fallback(question: str, items: list[dict], blocking: list[dict]) -> str:
    """Deterministic doubt fallback (phrase 17): list the blocking concepts +
    related chunks, no LLM walkthrough."""
    lines = ["Let's work through this step by step."]
    if blocking:
        lines.append("Before we re-walk the problem, review this prerequisite:")
        for b in blocking:
            lines.append(f"- {b['concept']}")
    lines.append("Related notes:")
    for i, item in enumerate(items[:3], start=1):
        src = item.get("source_path") or f"doc {item.get('document_id')}"
        lines.append(f"{i}. [source: {src}] {(item.get('snippet') or '')[:280]}")
    lines.append("(Deterministic answer — AI generation is disabled.)")
    return "\n".join(lines)


__all__ = [
    "tutor_chat",
    "tutor_doubt",
    "retrieve_chunks",
    "blocking_concepts",
    "context_blocks",
    "get_or_create_session",
    "save_message",
]

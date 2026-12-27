"""Full-text search (Idea 21).

Dev backend: SQLite FTS5 virtual table ``kb_fts`` synced by AFTER INSERT /
UPDATE / DELETE triggers on ``kb_chunks`` (phrase 3), so the index never drifts
from rows. Prod path: Postgres generated ``tsvector`` column + GIN index behind
the same ``FtsBackend`` interface (phrase 4) — routers never write backend-
specific SQL.

All queries are user-scoped: the FTS query always filters ``user_id`` (phrase
6). Results carry a ``<mark>``-friendly snippet via FTS5 ``snippet()``.
"""

from __future__ import annotations

import logging
import re
from abc import ABC, abstractmethod
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine

from app.config import settings
from app.services.kb.retirement import RETIRED_STATUSES

logger = logging.getLogger(__name__)

# FTS5 special characters that must be quoted in a query string.
_FTS_SPECIAL = set('+-&|!(){}[]^"~*?:\\')

# Matches a quoted phrase token like "deep learning".
_PHRASE_RE = re.compile(r'"([^"]+)"')
_GROUP_RE = re.compile(r"\(([^()]*)\)")  # one-level group: (alt1 OR "alt two")
_OPERATORS = ("AND", "OR")

# Filler words never useful for retrieval. FTS AND-joins bare tokens, so a
# natural-language query like "what is linear regression?" must drop the
# stopwords or zero chunks match. Mirrors tagger.STOPWORDS (Phase 3, Idea 24).
STOPWORDS = frozenset(
    "a an the and or but in on at to for of with by from as is are was were "
    "be been being have has had do does did will would shall should may might "
    "can could must need dare not no nor so if then than too very just about "
    "also into over after before between under again further once here there "
    "when where why how all each every both few more most other some such "
    "only own same this that these those it its he she they them their his "
    "her our my your me him us you what which who whom whose".split()
)


def _engine_of(bind: Engine | Connection) -> Engine:
    """The engine behind ``bind``: the key for the per-engine bookkeeping below."""
    return bind.engine if isinstance(bind, Connection) else bind


@contextmanager
def _read_conn(bind: Engine | Connection) -> Iterator[Connection]:
    """Connection for a read. A ``Connection`` is the caller's own: nothing is checked out or returned,
    so a write the caller still has pending on it is neither rolled back nor committed here.
    """
    if isinstance(bind, Connection):
        yield bind
    else:
        with bind.connect() as conn:
            yield conn


@contextmanager
def _write_conn(bind: Engine | Connection) -> Iterator[Connection]:
    """Transaction for DDL or a rebuild. On a ``Connection`` the caller owns the commit."""
    if isinstance(bind, Connection):
        yield bind
    else:
        with bind.begin() as conn:
            yield conn


class FtsBackend(ABC):
    """Abstraction over the full-text index (SQLite FTS5 / Postgres tsvector)."""

    @abstractmethod
    def ensure_schema(self, engine: Engine) -> None:
        """Create the index + sync triggers idempotently."""

    @abstractmethod
    def rebuild(self, engine: Engine) -> int:
        """Backfill the index from kb_chunks; returns row count."""

    @abstractmethod
    def search(
        self,
        engine: Engine,
        user_id: int,
        query: str,
        limit: int = 20,
    ) -> list[dict[str, Any]]:
        """Ranked chunks: [{chunk_id, document_id, seq, snippet, rank}]."""


class SQLiteFtsBackend(FtsBackend):
    """SQLite FTS5 virtual table + triggers (dev, and the test backend)."""

    def ensure_schema(self, engine: Engine) -> None:
        _ensure_fts_ddl(engine)

    def rebuild(self, engine: Engine | Connection) -> int:
        with _write_conn(engine) as conn:
            conn.execute(text("DELETE FROM kb_fts"))
            conn.execute(
                text(
                    """
                    INSERT INTO kb_fts(rowid, content, user_id, document_id, chunk_id, seq)
                    SELECT id, content, user_id, document_id, id, seq FROM kb_chunks
                    """
                )
            )
            row = conn.execute(text("SELECT changes()")).scalar()
        return int(row or 0)

    def search(
        self,
        engine: Engine,
        user_id: int,
        query: str,
        limit: int = 20,
    ) -> list[dict[str, Any]]:
        fts_query = build_fts_query(query)
        if not fts_query:
            return []
        # Retired documents (deleted, archived) keep their FTS rows; leave them out
        # here, so they cannot use up the LIMIT. The names are constants, not input.
        retired = ", ".join(f"'{s}'" for s in RETIRED_STATUSES)
        sql = text(
            f"""
            SELECT chunk_id, document_id, seq, snippet(kb_fts, 0, '<mark>', '</mark>', ' … ', 24) AS snippet
            FROM kb_fts
            WHERE kb_fts MATCH :q AND user_id = :uid
              AND document_id IN (
                  SELECT id FROM kb_documents
                  WHERE user_id = :uid AND status NOT IN ({retired})
              )
            ORDER BY rank,
                     (SELECT d.path_rel FROM kb_documents d WHERE d.id = kb_fts.document_id),
                     kb_fts.seq
            LIMIT :limit
            """
        )
        with _read_conn(engine) as conn:
            rows = conn.execute(
                sql, {"q": fts_query, "uid": user_id, "limit": limit}
            ).fetchall()
        return [
            {
                "chunk_id": r[0],
                "document_id": r[1],
                "seq": r[2],
                "snippet": r[3] or "",
                "rank": idx,
            }
            for idx, r in enumerate(rows)
        ]


class PostgresFtsBackend(FtsBackend):
    """Postgres ``tsvector`` + GIN path (prod, phrase 4).

    Documented seam: the real implementation runs on a generated tsvector
    column + GIN index over the same fields. Kept import-guarded and behind
    the interface so dev never blocks on a live Postgres.
    """

    def ensure_schema(self, engine: Engine) -> None:  # pragma: no cover
        raise NotImplementedError("Postgres FTS backend ships with prod migrations")

    def rebuild(self, engine: Engine) -> int:  # pragma: no cover
        raise NotImplementedError("Postgres FTS backend ships with prod migrations")

    def search(
        self,
        engine: Engine,
        user_id: int,
        query: str,
        limit: int = 20,
    ) -> list[dict[str, Any]]:  # pragma: no cover
        raise NotImplementedError("Postgres FTS backend ships with prod migrations")


def _ensure_fts_ddl(engine: Engine) -> None:
    """Create the FTS5 table + sync triggers idempotently on ``engine``.

    Called by ``ensure_schema`` (startup) and lazily by ``ensure_fts_schema``
    so tests that swap in an in-memory engine still get a working index.
    """
    with _write_conn(engine) as conn:
        # A stale kb_fts from an older schema (e.g. created before the seq
        # column was added) breaks triggers/queries. Detect and recreate it.
        cols = {
            row[1]
            for row in conn.execute(text("PRAGMA table_info(kb_fts)"))
        }
        # PRAGMA returns rows only when the table exists; an existing table
        # without the seq column is a stale schema → drop so it's recreated.
        if cols and "seq" not in cols:
            conn.execute(text("DROP TABLE kb_fts"))
        conn.execute(
            text(
                """
                CREATE VIRTUAL TABLE IF NOT EXISTS kb_fts USING fts5(
                    content,
                    user_id UNINDEXED,
                    document_id UNINDEXED,
                    chunk_id UNINDEXED,
                    seq UNINDEXED,
                    tokenize='porter unicode61'
                )
                """
            )
        )
        # Idempotent sync triggers (phrase 3). Guarded by DROP-then-CREATE so
        # re-running startup never stacks duplicate triggers.
        for name in ("kb_fts_ai", "kb_fts_ad", "kb_fts_au"):
            conn.execute(text(f"DROP TRIGGER IF EXISTS {name}"))
        conn.execute(
            text(
                """
                CREATE TRIGGER kb_fts_ai AFTER INSERT ON kb_chunks BEGIN
                    INSERT INTO kb_fts(rowid, content, user_id, document_id, chunk_id, seq)
                    VALUES (new.id, new.content, new.user_id, new.document_id, new.id, new.seq);
                END
                """
            )
        )
        conn.execute(
            text(
                """
                CREATE TRIGGER kb_fts_ad AFTER DELETE ON kb_chunks BEGIN
                    DELETE FROM kb_fts WHERE rowid = old.id;
                END
                """
            )
        )
        conn.execute(
            text(
                """
                CREATE TRIGGER kb_fts_au AFTER UPDATE ON kb_chunks BEGIN
                    DELETE FROM kb_fts WHERE rowid = old.id;
                    INSERT INTO kb_fts(rowid, content, user_id, document_id, chunk_id, seq)
                    VALUES (new.id, new.content, new.user_id, new.document_id, new.id, new.seq);
                END
                """
            )
        )


def get_fts_backend() -> FtsBackend:
    """Return the backend matching the configured database driver."""
    url = (settings.DATABASE_URL or "").lower()
    if url.startswith("postgres"):
        return PostgresFtsBackend()
    return SQLiteFtsBackend()


# --------------------------------------------------------------------------- #
# Query builder (phrase 5)
# --------------------------------------------------------------------------- #

def _escape_term(term: str) -> str:
    """Escape a bare term against FTS5 special chars."""
    return "".join("\\" + ch if ch in _FTS_SPECIAL else ch for ch in term)


def _text_terms(text: str) -> list[str]:
    """Tokens of plain text. Uppercase AND/OR stay operators; other words are normalised."""
    terms: list[str] = []
    for word in text.split():
        if word in _OPERATORS:
            terms.append(word)
        else:
            terms.extend(tokenize_query(word))
    return terms


def _render_group(body: str) -> str:
    """``ml OR "machine learning"`` -> ``(ml* OR "machine learning")``; OR-ed alternatives only."""
    alternatives: list[str] = []
    for m in re.finditer(r'"([^"]+)"|(\S+)', body):
        if m.group(1) is not None:
            alternatives.append(f'"{_escape_term(m.group(1))}"')
        elif m.group(2) != "OR":
            alternatives.extend(f"{_escape_term(t)}*" for t in tokenize_query(m.group(2)))
    if not alternatives:
        return ""
    return alternatives[0] if len(alternatives) == 1 else "(" + " OR ".join(alternatives) + ")"


def tokenize_query(query: str) -> list[str]:
    """Lowercase, strip punctuation, split into word tokens (phrase 5).

    Stopwords (``what``, ``is``, …) are dropped so natural-language questions
    don't AND-empty the index (Phase 3, Idea 24 typo-tolerance spirit).
    """
    words = re.findall(r"\w+", (query or "").lower())
    return [
        w
        for w in words
        if len(w) >= settings.KB_FTS_MIN_TOKEN and w not in STOPWORDS
    ]


def build_fts_query(query: str) -> str:
    """Translate a raw query into an FTS5 match expression.

    ``"phrase here"`` → quoted phrase; bare words → prefix-matched and
    AND-joined; ``(a OR "b c")`` → one OR-ed group; uppercase AND/OR are
    operators. Dangling operators are dropped so FTS5 never sees them.
    """
    q = (query or "").strip()
    if not q:
        return ""

    # Split out one-level groups; their alternatives are OR-ed, not AND-joined.
    segments: list[tuple[bool, str]] = []
    pos = 0
    for m in _GROUP_RE.finditer(q):
        segments.append((False, q[pos : m.start()]))
        segments.append((True, m.group(1)))
        pos = m.end()
    segments.append((False, q[pos:]))

    tokens: list[str] = []
    for is_group, text_part in segments:
        if is_group:
            rendered = _render_group(text_part)
            if rendered:
                tokens.append(rendered)
            continue
        # Preserve explicit quoted phrases; other words keep their operators.
        pos = 0
        for m in _PHRASE_RE.finditer(text_part):
            tokens.extend(_text_terms(text_part[pos : m.start()]))
            phrase = m.group(1).strip()
            if phrase:
                tokens.append(f'"{_escape_term(phrase)}"')
            pos = m.end()
        tokens.extend(_text_terms(text_part[pos:]))

    expr_parts: list[str] = []
    for tok in tokens:
        if tok in _OPERATORS:
            expr_parts.append(tok)
        elif tok.startswith(('"', "(")):
            expr_parts.append(tok)
        else:
            # Prefix match (phrase 5 / typo tolerance, Idea 24).
            expr_parts.append(f"{_escape_term(tok)}*")

    # FTS5 rejects a leading, trailing or doubled operator, and it accepts an
    # implicit AND only between plain terms, so adjacent items get an explicit AND.
    cleaned: list[str] = []
    for part in expr_parts:
        if part in _OPERATORS and (not cleaned or cleaned[-1] in _OPERATORS):
            continue
        if cleaned and part not in _OPERATORS and cleaned[-1] not in _OPERATORS:
            cleaned.append("AND")
        cleaned.append(part)
    while cleaned and cleaned[-1] in _OPERATORS:
        cleaned.pop()
    return " ".join(cleaned)


# Engines that already ran the DDL — avoids dropping/recreating triggers on
# every search. Safe because SQLAlchemy engines are long-lived singletons.
_initialized_engines: set[int] = set()


def ensure_fts_schema(engine: Engine) -> None:
    """Idempotent startup hook: create the FTS index if enabled (phrase 2)."""
    if not settings.KB_FTS_ENABLED:
        return
    if id(engine) in _initialized_engines:
        return
    get_fts_backend().ensure_schema(engine)
    _initialized_engines.add(id(engine))


__all__ = [
    "FtsBackend",
    "SQLiteFtsBackend",
    "PostgresFtsBackend",
    "get_fts_backend",
    "build_fts_query",
    "tokenize_query",
    "ensure_fts_schema",
    "ensure_fts_schema_for",
]


def ensure_fts_schema_for(bind: Engine | Connection) -> None:
    """Ensure the FTS schema exists on the given engine or connection, if enabled.

    Used by ``KbSearcher`` so retrieval self-heals when a session is bound to
    an engine (e.g. an in-memory test engine) that never ran the startup hook.
    Also reconciles drift: the FTS virtual table is *not* part of
    ``Base.metadata``, so test ``drop_all``/``create_all`` wipes ``kb_chunks``
    but leaves stale ``kb_fts`` rows behind (colliding rowids). A count check
    lets us rebuild cheaply whenever the two diverge.
    """
    if not settings.KB_FTS_ENABLED:
        return
    key = id(_engine_of(bind))
    if key not in _initialized_engines:
        get_fts_backend().ensure_schema(bind)
        _initialized_engines.add(key)
    _heal_drift(bind)


def _heal_drift(bind: Engine | Connection) -> None:
    """Reconcile the FTS index + triggers with ``kb_chunks``.

    Handles three divergences cheaply:
    - The FTS table or its sync trigger is missing (a ``drop_all``/``create_all``
      in tests took the triggers with ``kb_chunks``; a rollback of the caller's
      transaction takes the table, which was created inside it) → re-run the DDL.
    - ``kb_chunks`` has rows but ``kb_fts`` is empty → full rebuild.
    - ``kb_fts`` has stale rows but ``kb_chunks`` is empty (table reset) → clear.

    Only "has rows or not" is decided, so existence probes replace the full row
    counts that used to run on every search.
    """
    key = id(_engine_of(bind))
    try:
        with _read_conn(bind) as conn:
            # One catalog read for both objects: the table and the trigger are
            # created together and must both be present for the index to work.
            present = {
                row[0]
                for row in conn.execute(
                    text("SELECT name FROM sqlite_master WHERE name IN ('kb_fts', 'kb_fts_ai')")
                )
            }
            ddl_ok = {"kb_fts", "kb_fts_ai"} <= present
            fts_has_rows = ddl_ok and bool(conn.execute(text("SELECT EXISTS(SELECT 1 FROM kb_fts)")).scalar())
            chunks_exist = bool(conn.execute(text("SELECT EXISTS(SELECT 1 FROM kb_chunks)")).scalar())
        if not ddl_ok:
            # The index DDL is gone (test drop_all, or a rollback of the transaction
            # that first ran it). Stale kb_fts rows would collide with fresh chunk
            # rowids. Re-create the DDL, then clear stale rows by rebuilding from
            # the (possibly empty) chunk table.
            _initialized_engines.discard(key)
            get_fts_backend().ensure_schema(bind)
            get_fts_backend().rebuild(bind)
            _initialized_engines.add(key)
            return
        if not fts_has_rows and chunks_exist:
            get_fts_backend().rebuild(bind)
        elif fts_has_rows and not chunks_exist:
            with _write_conn(bind) as conn:
                conn.execute(text("DELETE FROM kb_fts"))
    except Exception as exc:  # noqa: BLE001 — never fail retrieval on heal
        logger.warning("FTS drift heal skipped (%s)", exc)

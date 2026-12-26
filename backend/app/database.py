import logging

from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import declarative_base, sessionmaker

from app.config import settings

logger = logging.getLogger(__name__)

# Pool sizing: a single page load fires ~10-15 parallel API calls and the
# background KB watcher holds one connection during its scan pass, so the
# default pool (5 + 10 overflow) can exhaust under that burst — every waiting
# request then fails after the 30 s checkout timeout and the whole app stalls.
# WAL mode serves many concurrent readers happily, so a larger pool is safe.
# pool_timeout caps how long a request may wait for a slot (fail fast).
engine = create_engine(
    settings.DATABASE_URL,
    connect_args={"check_same_thread": False, "timeout": 30},
    pool_size=15,
    max_overflow=20,
    pool_timeout=10,
)


def _enable_wal(dbapi_conn, _record) -> None:
    """WAL lets readers run while the background jobs write. The pool above
    assumes it; a fresh install would otherwise use the default journal and
    requests would wait on each other. Stored in the file, so repeating it on
    every connection is harmless.

    shortcut: SQLite foreign keys stay off. Turning them on fails 16 existing
    tests (deletes and inserts that violate constraints, e.g. delete course,
    delete habit, delete quest). Fix those, then add "PRAGMA foreign_keys=ON".
    """
    cursor = dbapi_conn.cursor()
    cursor.execute("PRAGMA journal_mode=WAL")
    cursor.close()


if engine.dialect.name == "sqlite":
    event.listen(engine, "connect", _enable_wal)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()

# Idempotent column migrations. `create_all` cannot ALTER existing tables, so
# any new column added to a model must be registered here as an ALTER TABLE.
COLUMN_MIGRATIONS: dict[str, list[tuple[str, str]]] = {
    "kb_eval_runs": [("config_json", "TEXT"), ("metrics_json", "TEXT")],
    # Phase 6 (P6-01): provenance for learner evidence. All nullable; old rows stay NULL
    # until the P6-03 backfill. Old code ignores these columns.
    "learning_events": [
        ("source_type", "VARCHAR(40)"),
        ("source_id", "INTEGER"),
        ("evidence_kind", "VARCHAR(16)"),
        ("event_key", "VARCHAR(120)"),
    ],
    "notes": [
        ("pinned", "BOOLEAN DEFAULT 0"),
        ("updated_at", "DATETIME"),
    ],
    "courses": [
        ("credits", "INTEGER DEFAULT 3"),
        ("google_id", "VARCHAR(100)"),
        ("curriculum_subject_id", "INTEGER"),
        ("source_type", "VARCHAR(20) DEFAULT 'manual'"),
        ("kb_tag_id", "INTEGER"),
        # Folder-derived subjects (top-level vault folders).
        ("kb_source_id", "INTEGER"),
        ("kb_folder_path", "VARCHAR(500)"),
        ("classroom_url", "VARCHAR(1000)"),
        # Second Brain course sync: KB doc count is a distinct field from
        # total_assignments (which counts real Assignment rows).
        ("kb_document_count", "INTEGER DEFAULT 0"),
        # Folder-derived subjects: metadata read from the folder's index.md
        # frontmatter (description / status / color keys).
        ("description", "TEXT"),
        ("color", "VARCHAR(50)"),
        ("updated_at", "DATETIME"),  # P8 W-A2: freshness; NULL = unknown, never backfilled
    ],
    "learning_tasks": [
        # Layer-1 source references (Learning Path Planner): which discovered
        # resource/path a roadmap task points at (progress per path).
        ("resource_id", "INTEGER"),
        ("path_id", "INTEGER"),
        # P6-20: manual-edit marker and missed-day counter (both nullable, additive).
        ("user_edited_at", "DATETIME"),
        ("missed_count", "INTEGER DEFAULT 0"),
    ],
    "learning_plans": [
        # Layer-1 source snapshot (Learning Path Planner): the real platform
        # hierarchy the crawler persisted (platform, paths, resources, crawl
        # report). Added with the two-layer planner; legacy rows lack it.
        ("source_json", "TEXT"),
        # Roadmap → study schedule (day-by-day plan built from the roadmap).
        ("schedule_json", "TEXT"),
    ],
    "micro_sessions": [
        # Study-Session Loop (workflow): micro-sessions may be tied to a
        # learning-plan task instead of a curriculum topic.
        ("learning_plan_id", "INTEGER"),
        ("learning_task_id", "INTEGER"),
    ],
    "course_sync_log": [
        ("course_folders", "INTEGER DEFAULT 0"),
    ],
    "curriculum_subjects": [
        # Audit defect #9: curriculum semester label served to the UI instead
        # of the frontend formatting "Semester N" from the integer.
        ("semester_label", "VARCHAR(50)"),
    ],
    "user_preferences": [
        # Audit defect #58: pomodoro break length persisted with the profile.
        ("pomodoro_break_mins", "INTEGER DEFAULT 5"),
        # Phase 8 (P8-07): per-field provenance; NULL = stored before tracking.
        ("provenance_json", "TEXT"),
    ],
    "assignments": [
        ("google_id", "VARCHAR(100)"),
        ("type", "VARCHAR(30) DEFAULT 'Homework'"),
        ("type_color", "VARCHAR(20)"),
        ("time_estimate", "INTEGER"),
        ("file_url", "VARCHAR(500)"),
        ("updated_at", "DATETIME"),  # P8 W-A2: freshness; NULL = unknown, never backfilled
    ],
    # Learning journal: owner-corrected reviews carry what was learned;
    # `edited` marks rows the model must never overwrite.
    "day_reviews": [
        ("learned", "TEXT"),
        ("edited", "BOOLEAN DEFAULT 0"),
    ],
    # NOTE: the retired legacy `events` table has no column migrations —
    # nothing reads/writes it; --retire in the migration script drops it.
    "users": [
        # Audit defect #96: client prefs (e.g. AI model choice) persisted
        # server-side so they follow the user across browsers/devices.
        ("prefs_json", "TEXT"),
        ("avatar_class", "VARCHAR(50) DEFAULT 'Wizard'"),
        ("current_streak", "INTEGER DEFAULT 0"),
        ("current_weight", "FLOAT"),
        ("initial_weight", "FLOAT"),
        ("target_weight", "FLOAT"),
        ("membership_status", "VARCHAR(50) DEFAULT 'Active'"),
        ("next_payment_date", "DATE"),
        ("username", "VARCHAR(100)"),
        ("email", "VARCHAR(255)"),
        ("password_hash", "VARCHAR(255)"),
        ("role", "VARCHAR(20) DEFAULT 'student'"),
        ("is_admin", "BOOLEAN DEFAULT 0"),
        ("institution_id", "INTEGER"),
        ("program_id", "INTEGER"),
        ("pacing_multiplier", "FLOAT DEFAULT 1.0"),
    ],
    "missions": [
        ("linked_quests", "VARCHAR(500)"),
    ],
    "life_areas": [
        ("target_days", "INTEGER"),
        ("status", "VARCHAR(50) DEFAULT 'In progress'"),
        ("total_xp_earned", "INTEGER DEFAULT 0"),
    ],
    "habits": [
        ("color_theme", "VARCHAR(20) DEFAULT 'blue'"),
        ("is_archived", "BOOLEAN DEFAULT 0"),
        ("habit_type", "VARCHAR(20) DEFAULT 'good'"),
        ("xp_reward", "INTEGER DEFAULT 30"),
        ("xp_penalty", "INTEGER DEFAULT 20"),
        ("image_url", "VARCHAR(500)"),
        ("days_caught", "INTEGER DEFAULT 0"),
        ("goal", "VARCHAR(300)"),
        ("heatmap_data", "TEXT"),
        # Audit defect #49: archive provenance for the Archived Habits page.
        ("archived_reason", "VARCHAR(300)"),
        ("archived_document_id", "INTEGER"),
    ],
    "habit_logs": [
        ("type", "VARCHAR(10) DEFAULT 'good'"),
        ("status", "VARCHAR(20) DEFAULT 'Completed'"),
        ("xp_change", "INTEGER DEFAULT 0"),
        ("sort_order", "INTEGER DEFAULT 0"),
    ],
    "pomodoro_sessions": [
        ("mode", "VARCHAR(10) DEFAULT 'Focus'"),
    ],
    "goals": [
        ("habit_id", "INTEGER"),
        ("target_date", "DATE"),
        ("is_completed", "BOOLEAN DEFAULT 0"),
        # Phase 10 (Idea 98, phrase 71): goal↔subject/roadmap linkage + owner.
        ("user_id", "INTEGER"),
        ("subject_id", "INTEGER"),
        ("roadmap_id", "INTEGER"),
    ],
    "tasks": [
        ("project_id", "INTEGER"),
        ("priority_quadrant", "VARCHAR(30)"),
        ("updated_at", "DATETIME"),  # P8 W-A2: freshness; NULL = unknown, never backfilled
    ],
    "schedule_events": [
        ("event_type", "VARCHAR(50)"),
        ("location", "VARCHAR(200)"),
    ],
    # Phase 0 daily loop: planner provenance on schedule blocks
    # (NULL source_type = owner-created row).
    "daily_schedule_items": [
        ("source_type", "VARCHAR(20)"),
        ("source_id", "INTEGER"),
        ("source_prev_status", "VARCHAR(50)"),
        # Phase 8 (P8-03): locked rows survive re-planning. Old rows read as unlocked.
        ("locked", "BOOLEAN DEFAULT 0"),
    ],
    # Second Brain (Phase 1): columns added after the tables first shipped.
    "kb_embeddings": [
        ("space", "VARCHAR(200)"),
    ],
    "kb_jobs": [
        ("ref_type", "VARCHAR(20)"),
        ("ref_id", "INTEGER"),
        ("ref_ids_json", "TEXT"),
        ("summary_json", "TEXT"),
        ("dedup_key", "VARCHAR(64)"),
    ],
    # NOTE: exactly one entry per table — a duplicated dict key silently
    # drops the earlier list (Python keeps the last value), so every
    # kb_documents column must live in this single entry.
    "kb_documents": [
        ("file_path", "VARCHAR(1000)"),
        # Scan perf: file-stat fast path (mtime_ns + size) so unchanged files
        # are skipped without re-reading + hashing their bytes.
        ("file_mtime_ns", "BIGINT"),
        ("file_size", "BIGINT"),
        # Reason the last ingest failed (NULL on success). Additive and
        # nullable: older code ignores it, so a rollback needs no migration.
        ("last_error", "TEXT"),
        # Phase 2 (Idea 13 metadata + Idea 20 dirty flags)
        ("author", "VARCHAR(300)"),
        ("source_url", "VARCHAR(1000)"),
        ("language", "VARCHAR(20)"),
        ("reading_time_seconds", "INTEGER"),
        ("embedding_dirty", "BOOLEAN DEFAULT 1"),
        ("graph_dirty", "BOOLEAN DEFAULT 1"),
        ("tags_dirty", "BOOLEAN DEFAULT 1"),
        # Phase 4 (Idea 39, phrase 84): cached note-quality score + detail.
        ("quality_score", "INTEGER"),
        ("quality_detail", "TEXT"),
        # Phase 9 (Idea 86): summary_dirty — set on content-hash change,
        # consumed by the nightly summary job.
        ("summary_dirty", "BOOLEAN DEFAULT 0"),
        # W2 review: the concepts extracted for this note (MENTIONS selection).
        ("mention_concept_ids", "TEXT"),
    ],
    # NOTE: one entry per table (see the kb_documents note above).
    "kb_sources": [
        ("duplicate_map_json", "TEXT"),
        # Phase 9 (Idea 89): external-repo sync adapters.
        ("sync_type", "VARCHAR(20) DEFAULT 'none'"),
        ("sync_cursor_json", "TEXT"),
        # "local" adapter: external Obsidian vault dir mirrored into this
        # source's knowledge root (Copy Recent Notes).
        ("sync_source_path", "VARCHAR(500)"),
    ],
    "kb_edges": [
        # Phase 2 (Idea 16 provenance + polymorphic target)
        ("provenance", "VARCHAR(10) DEFAULT 'auto'"),
        ("target_type", "VARCHAR(20) DEFAULT 'document'"),
        ("target_concept_id", "INTEGER"),
        # Phase 9 (Idea 83) pending-edge review queue status.
        ("status", "VARCHAR(20) DEFAULT 'active'"),
    ],
    # Phase 5 (Idea 43, phrase 21): detected term on units.
    "curriculum_units": [
        ("semester", "VARCHAR(30)"),
    ],
    # Phase 6 (Idea 51, phrase 1): study plans gained an owner.
    "study_plans": [
        ("user_id", "INTEGER"),
        ("updated_at", "DATETIME"),  # P8 W-A2: freshness; NULL = unknown, never backfilled
    ],
    # Phase 6 (Idea 58, phrase 75): mastery on topics, recomputed on writes.
    "topics": [
        ("mastery_score", "FLOAT DEFAULT 0.0"),
        ("mastery_classification", "VARCHAR(10) DEFAULT 'unknown'"),
        # GAP-01 (additive): knowledge type and gate state; existing rows read as concept/not_started.
        ("knowledge_type", "VARCHAR(20) DEFAULT 'concept'"),
        ("mastery_stage", "VARCHAR(20) DEFAULT 'not_started'"),
        ("mastery_gate_json", "TEXT"),
        ("mastery_updated_at", "DATETIME"),
        # P6-09 (additive): six-state label and method; old rows stay NULL until next refresh.
        ("mastery_state", "VARCHAR(20)"),
        ("mastery_method", "VARCHAR(20)"),
    ],
    # Phase 9 (Automation, Ideas 81–90): summary staleness + sync adapters
    # are declared in the merged kb_documents / kb_sources entries above.
    # Phase 10 (Idea 98) + FSRS columns follow.
    # Phase 9 (Idea 85, phrase 44): auto-vs-manual flashcard candidates.
    "kb_flashcard_candidates": [
        ("source", "VARCHAR(10) DEFAULT 'manual'"),
    ],
    # Phase 6 / Idea 52 (FSRS): state columns persisted alongside the legacy
    # SM-2 display columns. Same layout as ``flashcards`` below.
    "revision_schedule": [
        ("stability", "FLOAT"),
        ("difficulty", "FLOAT"),
        ("state", "INTEGER"),
        ("step", "INTEGER"),
        # GAP-02 (additive): strategy snapshot; old rows keep the pre-GAP-02 behaviour (0.9 / 1.0, no preset).
        ("desired_retention", "FLOAT DEFAULT 0.9"),
        ("strategy_preset", "VARCHAR(40)"),
        ("interval_scale", "FLOAT DEFAULT 1.0"),
    ],
    # FSRS-powered flashcard review flow (Idea 52): per-card scheduler state.
    # ``fsrs_difficulty`` mirrors the model rename (the existing ``difficulty``
    # column is the display tier).
    "flashcards": [
        ("state", "INTEGER"),
        ("step", "INTEGER"),
        ("stability", "FLOAT"),
        ("fsrs_difficulty", "FLOAT"),
        ("reps", "INTEGER DEFAULT 0"),
        ("lapses", "INTEGER DEFAULT 0"),
    ],
    # Book Knowledge Gap Analyzer — TOC-first workflow (Stage 1 rollup
    # buckets + deep-analysis linkage).
    "book_gap_analysis": [
        ("needs_review", "INTEGER DEFAULT 0"),
        ("deep_analyzed", "INTEGER DEFAULT 0"),
    ],
    "book_gap_items": [
        ("deep_topic_id", "INTEGER"),
    ],
    # Phase 4 (W1-4 / H4): quiz provenance — "ai" for provider-generated
    # questions, "demo" for the labelled AI-disabled fallback.
    "quizzes": [
        ("generation_source", "VARCHAR(20) DEFAULT 'ai'"),
    ],
    # GAP-06: typed practice questions (choice | short_answer | fill_in_blank | numeric).
    # GAP-08: tutor mode and solve state. No default: old rows stay NULL (read as chat).
    "tutor_messages": [
        ("mode", "VARCHAR(20)"),
        ("state_json", "TEXT"),
    ],
    "practice_questions": [
        ("question_type", "VARCHAR(20) DEFAULT 'choice'"),
        ("accepted_answers_json", "TEXT"),
        # F2: no default on purpose, so rows created before this column stay NULL (unknown), not "ai".
        ("generation_source", "VARCHAR(20)"),
    ],
    # Phase 8 (P8 W-A2): nullable updated_at for freshness. Additive; old rows stay NULL.
    "exams": [("updated_at", "DATETIME")],
    "projects": [("updated_at", "DATETIME")],
    "grades": [("updated_at", "DATETIME")],
}


def migrate_schema() -> None:
    """Add missing columns to existing tables (safe to run every startup)."""
    with engine.begin() as conn:
        for table, cols in COLUMN_MIGRATIONS.items():
            try:
                # PRAGMA table_info columns: cid, name, type, notnull, dflt_value, pk
                existing = {row[1] for row in conn.execute(text(f"PRAGMA table_info({table})"))}
            except Exception:
                continue  # table does not exist yet
            for col, ddl in cols:
                if col not in existing:
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col} {ddl}"))
        # Phase 4 (Idea 33): the legacy ``quizzes.unit_id`` column was NOT NULL.
        # SQLite cannot ALTER a column, so rebuild the table to relax it.
        _relax_quizzes_unit_id(conn)
        # Phase 2 (Ideas 15-16): ``kb_edges.target_document_id`` shipped NOT NULL,
        # but MENTIONS edges target concepts via ``target_concept_id`` (NULL
        # target document). Rebuild the table to make it nullable.
        _relax_kb_edges_target_document_id(conn)
        # Concept-targeted lookups (MENTIONS edges, gap analysis) scan
        # ``kb_edges`` by ``target_concept_id`` — the model column has no
        # ``index=True`` and older table rebuilds dropped it, so ensure the
        # index exists on every startup. SQLite: IF NOT EXISTS is idempotent.
        _ensure_kb_edges_concept_index(conn)
        # W2-5: unique dedupe key, added only when no duplicate rows exist (D5).
        _ensure_kb_edges_dedupe_index(conn)
        # Scan-path lookup index — the folder scanner resolves
        # (source_id, path_rel) once per file per scan; without the index that
        # walks the whole user document set every time (multi-GB page reads
        # per scan cycle). IF NOT EXISTS keeps this idempotent on every boot.
        _ensure_kb_documents_source_path_index(conn)
        # Phase 3 (safe embedding migration): a chunk may hold one vector per
        # embedding space, and spaces are tracked in their own table.
        _allow_one_vector_per_space(conn)
        _ensure_kb_embedding_spaces_table(conn)
        # P6-02: partial unique index on learning_events(user_id, event_key).
        _ensure_learning_event_key_index(conn)


def _allow_one_vector_per_space(conn) -> None:
    """Replace "one vector per chunk" with "one vector per chunk per space".

    The old rule was a separate unique index on ``kb_embeddings.chunk_id``, so
    this swaps indexes and leaves the table and its rows untouched. Rows are
    already unique per chunk, so the new unique index cannot fail on existing
    data. Idempotent. SQLite-only.
    """
    if conn.dialect.name != "sqlite":
        return
    columns = {row[1] for row in conn.execute(text("PRAGMA table_info('kb_embeddings')"))}
    if not {"chunk_id", "space"} <= columns:
        # Table missing (create_all makes it) or a shape this migration does not
        # know. Never fail startup over it; the unique index is not essential
        # to reading vectors.
        return
    indexes = {
        row[1]: bool(row[2])  # name -> unique
        for row in conn.execute(text("PRAGMA index_list('kb_embeddings')"))
    }
    # Create the new guarantee before dropping the old one.
    conn.execute(
        text(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_kb_embeddings_chunk_space "
            "ON kb_embeddings (chunk_id, coalesce(space, ''))"
        )
    )
    if indexes.get("ix_kb_embeddings_chunk_id"):
        conn.execute(text("DROP INDEX ix_kb_embeddings_chunk_id"))
    conn.execute(
        text(
            "CREATE INDEX IF NOT EXISTS ix_kb_embeddings_chunk_id "
            "ON kb_embeddings (chunk_id)"
        )
    )


def _ensure_kb_embedding_spaces_table(conn) -> None:
    """Create ``kb_embedding_spaces`` when missing.

    The app's startup ``create_all`` does this too; the CLI can run against a
    database the app has not opened since the upgrade.
    """
    from app.models.kb.embedding_space import KbEmbeddingSpace

    KbEmbeddingSpace.__table__.create(conn, checkfirst=True)


def _relax_quizzes_unit_id(conn) -> None:
    """Rebuild ``quizzes`` with a nullable ``unit_id`` (Idea 33 note quizzes).

    Note quizzes have no curriculum unit, so the FK column must accept NULL.
    Idempotent: only rebuilds when the column is still NOT NULL. SQLite-only.
    """
    try:
        cols = conn.execute(text("PRAGMA table_info(quizzes)")).fetchall()
    except Exception:
        return  # table does not exist yet
    if not cols:
        return
    unit = next((row for row in cols if row[1] == "unit_id"), None)
    if unit is None or unit[3] == 0:  # already nullable
        return
    names = [row[1] for row in cols]
    col_defs = ", ".join(
        f'"{row[1]}" {row[2]}' + ("" if row[3] else "")  # drop NOT NULL
        + (" PRIMARY KEY" if row[5] else "")
        + (" REFERENCES curriculum_units(id)" if row[1] == "unit_id" else "")
        for row in cols
    )
    conn.execute(text(f"CREATE TABLE quizzes_new ({col_defs})"))
    conn.execute(
        text(
            f"INSERT INTO quizzes_new ({', '.join(names)}) "
            f"SELECT {', '.join(names)} FROM quizzes"
        )
    )
    conn.execute(text("DROP TABLE quizzes"))
    conn.execute(text("ALTER TABLE quizzes_new RENAME TO quizzes"))


# FK clauses the KbEdge model declares (mirrors ``Base.metadata.create_all``
# output). Re-added when the table is rebuilt because SQLite's PRAGMA
# table_info carries no FK metadata.
_KB_EDGES_FK_CLAUSES = {
    "user_id": "REFERENCES users (id)",
    "source_document_id": "REFERENCES kb_documents (id)",
    "target_document_id": "REFERENCES kb_documents (id)",
}


def _relax_kb_edges_target_document_id(conn) -> None:
    """Rebuild ``kb_edges`` with a nullable ``target_document_id``.

    Knowledge-graph edges are polymorphic: document→document edges carry a
    target document, but document→concept ``MENTIONS`` edges only carry
    ``target_concept_id`` (target document is NULL). The column shipped as
    NOT NULL in early builds, which crashed concept linking. Idempotent:
    only rebuilds while the column is still NOT NULL (or FK metadata is
    missing after an earlier rebuild). SQLite-only.
    """
    try:
        cols = conn.execute(text("PRAGMA table_info(kb_edges)")).fetchall()
    except Exception:
        return  # table does not exist yet
    if not cols:
        return
    target = next((row for row in cols if row[1] == "target_document_id"), None)
    if target is None:
        return
    fks = conn.execute(text("PRAGMA foreign_key_list(kb_edges)")).fetchall()
    if target[3] == 0 and len(fks) > 0:  # already nullable + FKs present
        return

    names = [row[1] for row in cols]

    def col_ddl(row) -> str:
        # row: cid, name, type, notnull, dflt_value, pk
        name, ctype, notnull, default, pk = row[1], row[2], row[3], row[4], row[5]
        parts = [f'"{name}" {ctype}']
        # Drop NOT NULL on the target document column only; keep it elsewhere.
        if name != "target_document_id" and notnull and not pk:
            parts.append("NOT NULL")
        if pk:
            parts.append("PRIMARY KEY")
        if default is not None:
            parts.append(f"DEFAULT {default}")
        fk = _KB_EDGES_FK_CLAUSES.get(name)
        if fk:
            parts.append(fk)
        return " ".join(parts)

    col_defs = ", ".join(col_ddl(row) for row in cols)
    conn.execute(text(f"CREATE TABLE kb_edges_new ({col_defs})"))
    conn.execute(
        text(
            f"INSERT INTO kb_edges_new ({', '.join(names)}) "
            f"SELECT {', '.join(names)} FROM kb_edges"
        )
    )
    conn.execute(text("DROP TABLE kb_edges"))
    conn.execute(text("ALTER TABLE kb_edges_new RENAME TO kb_edges"))
    # Recreate the indexes lost in the rebuild (mirrors the model's
    # ``index=True`` columns + __table_args__ index).
    conn.execute(text("CREATE INDEX ix_kb_edges_user_id ON kb_edges (user_id)"))
    conn.execute(
        text("CREATE INDEX ix_kb_edges_source_document_id ON kb_edges (source_document_id)")
    )
    conn.execute(
        text("CREATE INDEX ix_kb_edges_target_document_id ON kb_edges (target_document_id)")
    )
    conn.execute(
        text(
            "CREATE INDEX ix_kb_edges_user_docs ON kb_edges "
            "(user_id, source_document_id, target_document_id)"
        )
    )
    conn.execute(text("CREATE INDEX ix_kb_edges_relation ON kb_edges (relation)"))
    # Concept-targeted lookups (MENTIONS edges) need this index; the rebuild
    # above drops whatever the model had, so it is re-created here too.
    conn.execute(
        text("CREATE INDEX IF NOT EXISTS ix_kb_edges_target_concept_id ON kb_edges (target_concept_id)")
    )


_KB_EDGES_DEDUPE_INDEX = "uq_kb_edges_dedupe"
_KB_EDGES_DEDUPE_COLUMNS = {
    "user_id", "source_document_id", "target_document_id", "target_concept_id", "relation",
}
_KB_EDGES_DEDUPE_KEY = (
    "user_id, source_document_id, coalesce(target_document_id, -1), "
    "coalesce(target_concept_id, -1), relation"
)


def _ensure_kb_edges_dedupe_index(conn) -> None:
    """Add the edge dedupe key as a unique index on an existing database (W2-5, D5).

    Never deletes or rewrites ``kb_edges`` rows. If duplicates already exist, the
    index is skipped and the count is logged; removing them is an explicit
    operator action. A fresh schema gets the index from the model.
    """
    if conn.dialect.name != "sqlite":
        return
    columns = {row[1] for row in conn.execute(text("PRAGMA table_info(kb_edges)"))}
    if not _KB_EDGES_DEDUPE_COLUMNS <= columns:
        return  # no table yet (create_all builds it), or a legacy shape without the key
    names = {row[1] for row in conn.execute(text("PRAGMA index_list(kb_edges)"))}
    if _KB_EDGES_DEDUPE_INDEX in names:
        return
    groups = conn.execute(
        text(
            f"SELECT COUNT(*) FROM (SELECT 1 FROM kb_edges GROUP BY {_KB_EDGES_DEDUPE_KEY} "
            "HAVING COUNT(*) > 1)"
        )
    ).scalar()
    if groups:
        logger.warning(
            "kb_edges has %d duplicate edge group(s); not adding unique index %s. "
            "Remove the duplicates explicitly, then restart.",
            groups, _KB_EDGES_DEDUPE_INDEX,
        )
        return
    conn.execute(
        text(
            f"CREATE UNIQUE INDEX IF NOT EXISTS {_KB_EDGES_DEDUPE_INDEX} "
            f"ON kb_edges ({_KB_EDGES_DEDUPE_KEY})"
        )
    )


def _ensure_kb_edges_concept_index(conn) -> None:
    """Idempotently create the ``kb_edges(target_concept_id)`` index.

    Gap analysis and concept links filter MENTIONS edges by target concept;
    without this index every lookup is a full table scan of ``kb_edges``.
    """
    try:
        conn.execute(text("PRAGMA table_info(kb_edges)"))
    except Exception:
        return  # table does not exist yet
    conn.execute(
        text("CREATE INDEX IF NOT EXISTS ix_kb_edges_target_concept_id ON kb_edges (target_concept_id)")
    )


def _ensure_learning_event_key_index(conn) -> None:
    """Idempotently create the partial unique index behind ``log_event(event_key=...)`` (P6-02).

    Only keyed rows are constrained (``WHERE event_key IS NOT NULL``), so legacy rows,
    which have NULL keys, never conflict. Skips when the table or columns are missing.
    """
    try:
        cols = {row[1] for row in conn.execute(text("PRAGMA table_info(learning_events)")).fetchall()}
    except Exception:
        return
    if not {"user_id", "event_key"}.issubset(cols):
        return
    conn.execute(
        text(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_learning_event_key "
            "ON learning_events (user_id, event_key) WHERE event_key IS NOT NULL"
        )
    )


def _ensure_kb_documents_source_path_index(conn) -> None:
    """Idempotently create the ``kb_documents(source_id, path_rel)`` index.

    The folder scanner resolves one document per (source_id, path_rel) for
    every file on every scan pass; without the index SQLite walks the user's
    entire document set per file, which costs multi-GB of page reads per scan
    cycle on a large vault.

    Skips gracefully when the table lacks the base columns (minimal/legacy
    tables — the column-migration test stubs are ``id``-only).
    """
    try:
        cols = {
            row[1]
            for row in conn.execute(text("PRAGMA table_info(kb_documents)")).fetchall()
        }
    except Exception:
        return  # table does not exist yet
    if not {"source_id", "path_rel"}.issubset(cols):
        return  # legacy/minimal table without the base columns — nothing to index
    conn.execute(
        text(
            "CREATE INDEX IF NOT EXISTS ix_kb_documents_source_path "
            "ON kb_documents (source_id, path_rel)"
        )
    )


def get_db():
    """Dependency that yields a database session and guarantees cleanup.

    The ``try/finally`` ensures the session is closed even if the request
    handler raises — without this, SQLite connections accumulate under load.
    A rollback on exception prevents a dirty session from being reused by the
    next request in the same process (SQLite ``check_same_thread=False``).
    """
    db = SessionLocal()
    try:
        yield db
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()

# Cortex — Database Migration Notes

Date: 2026-12-12 · Companion: `RUST_MIGRATION_AUDIT.md` §3

## Current mechanism (Python)

- `Base.metadata.create_all()` creates missing tables only.
- `migrate_schema()` applies idempotent `ALTER TABLE … ADD COLUMN` entries
  from `COLUMN_MIGRATIONS` (`backend/app/database.py`).
- FTS5 virtual table `kb_fts` + sync triggers created imperatively by
  `services/kb/fts.py::ensure_fts_schema`.
- `PRAGMA user_version = 0`; `PRAGMA foreign_keys` never enabled;
  `journal_mode = WAL` on every connection; busy timeout 30s.

## Rust baseline migration

`migrations/20261212000000_baseline.sql` was generated from the live
`sqlite_master` DDL (119 tables + indexes + triggers, 432 objects) with
`CREATE … IF NOT EXISTS`. It deliberately **excludes** `kb_fts` and its
shadow tables (`kb_fts_data/_idx/_docsize/_config/_content`) — SQLite
recreates shadow tables automatically, and the virtual-table DDL itself
moves to Phase 4 with the search crate.

Properties:
- Applying it to the existing `student_os.db` changes **no user data**; the
  only write is SQLx's `_sqlx_migrations` bookkeeping table.
- Applying it to an empty file creates the full Cortex schema.

## Safety protocol (every future schema change)

1. Verified backup (`cp` + `PRAGMA integrity_check`, file hash recorded).
2. Record row counts for all user tables (script in audit §9).
3. Apply on a **copy** first; compare counts + `foreign_key_check` output.
4. Only then, with explicit approval (`RUN_MIGRATIONS=1`), apply to the real DB.
5. Rollback = restore backup (schema changes are additive-only by policy).

## Known schema facts the Rust code must respect

- 4,357 pre-existing FK violations → `foreign_keys = false` permanently
  until a separately-approved data-cleanup migration lands.
- `kb_embeddings.vector` is TEXT (JSON float list, ~5,880 chars, 384-dim,
  `model='fastembed'` for all 5,772 rows). No `space` column exists live
  despite the dirty-tree `COLUMN_MIGRATIONS` entry — Rust code must not
  reference it until an approved migration adds it.
- `users` has 3 rows; owner = first row (`ORDER BY id LIMIT 1`).
- Booleans stored as 0/1 integers; dates as `YYYY-MM-DD` text; datetimes as
  SQLite `DATETIME` strings (naive, treated as UTC where Python re-attaches tz).
- 38 user tables are empty — present in schema, unused by current frontend flows.

## Connection parity

| Setting | Python | Rust |
|---|---|---|
| Journal | WAL | WAL |
| Busy timeout | 30s | 30s |
| Pool | 15 + 20 overflow, checkout 10s | max 35, min 1, acquire 10s |
| FK enforcement | off | off |
| Read-only mode | n/a | `DATABASE_READ_ONLY=1` (`mode=ro`) |

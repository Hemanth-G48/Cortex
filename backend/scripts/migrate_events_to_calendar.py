"""One-time migration: legacy ``events`` table -> calendar store.

The owner runs this later, against the real database. It is *not* run by
this task (tests use a copy of the verified backup only).

Behaviour:
  * Default: dry run. Prints per-table counts and a per-row mapping
    (source ``events.id`` -> would-be calendar row), writes nothing.
  * ``--apply --backup <path>``: refuses to run unless ``<path>`` exists
    and ``PRAGMA integrity_check`` returns ``ok``. Then it writes a fresh
    backup of the source DB next to the source
    (``<source>.pre-calendar-<timestamp>.bak``), copies each legacy
    ``events`` row into the calendar store, and prints a verification
    report (counts and titles match). Source rows are never deleted.
  * ``--retire`` (opt-in, default off): after a successful ``--apply``
    in the *same* run -- fresh backup written, verification passed with
    counts and titles matching -- drops the old ``events`` table from
    the source DB. ``--retire`` without ``--apply``, or when
    verification failed, drops nothing. This is the only code path in
    the app that drops the table; nothing drops it by default, in
    tests, or on startup.
  * Idempotent: the migration key (source table + source id) is stored
    on each new row (``cortex_events.source_table/source_id``), so a
    second ``--apply`` creates no duplicates. A second ``--apply
    --retire`` after the table is gone is a no-op (nothing to read,
    nothing to drop; verification compares the source snapshot taken
    before the drop).

Usage (from ``backend/``):
    .venv/bin/python scripts/migrate_events_to_calendar.py \
        --source ./student_os.db --dry-run
    .venv/bin/python scripts/migrate_events_to_calendar.py \
        --source ./student_os.db --apply --backup /path/to/verified-backup.db \
        --calendar ./data/calendar.db
    # Later, once verified good, retire the old table explicitly:
    .venv/bin/python scripts/migrate_events_to_calendar.py \
        --source ./student_os.db --apply --retire \
        --backup /path/to/verified-backup.db --calendar ./data/calendar.db
"""

from __future__ import annotations

import argparse
import shutil
import sqlite3
import sys
from datetime import date, datetime, time, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.services.deeptutor.calendar import adapter  # noqa: E402
from app.services.deeptutor.calendar.store import CalendarStore  # noqa: E402

SOURCE_TABLE = "events"


def _parse_time(raw):
    if raw is None:
        return None
    text = str(raw).strip()
    if not text:
        return None
    try:
        return time.fromisoformat(text)
    except ValueError:
        return None


def read_source_rows(source: Path) -> list[dict]:
    """Legacy events rows (read-only), in id order."""
    conn = sqlite3.connect(f"file:{source}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    try:
        exists = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (SOURCE_TABLE,)
        ).fetchone()
        if not exists:
            return []
        rows = conn.execute(
            f"SELECT id, title, time, date, location, is_completed, google_id "
            f"FROM {SOURCE_TABLE} ORDER BY id"
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def row_to_input(row: dict):
    ev_date = date.fromisoformat(str(row["date"])[:10])
    return adapter.legacy_to_input(
        title=row["title"] or "",
        ev_date=ev_date,
        ev_time=_parse_time(row.get("time")),
        location=row.get("location"),
        is_completed=bool(row.get("is_completed")),
        google_id=row.get("google_id"),
    )


def integrity_ok(path: Path) -> bool:
    if not path.exists():
        return False
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        rows = conn.execute("PRAGMA integrity_check").fetchall()
        return len(rows) == 1 and rows[0][0] == "ok"
    finally:
        conn.close()


def print_plan(rows: list[dict], store: CalendarStore | None) -> None:
    print(f"source table '{SOURCE_TABLE}': {len(rows)} row(s)")
    already = 0
    for row in rows:
        existing = store.find_by_source(SOURCE_TABLE, int(row["id"])) if store else None
        if existing is not None:
            already += 1
            print(
                f"  events.id={row['id']}  title={row['title']!r}  "
                f"-> calendar id={existing.id[:12]}... (already migrated)"
            )
        else:
            print(
                f"  events.id={row['id']}  title={row['title']!r}  "
                f"date={row['date']} time={row['time']} "
                f"google_id={row.get('google_id')!r} -> would create"
            )
    if store is not None:
        print(f"already migrated: {already}; to create: {len(rows) - already}")


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--source", default="./student_os.db", help="legacy student_os.db copy")
    parser.add_argument(
        "--calendar",
        default="./data/calendar.db",
        help="calendar store file (created if missing on --apply)",
    )
    parser.add_argument("--dry-run", action="store_true", help="print plan only (default)")
    parser.add_argument("--apply", action="store_true", help="write into the calendar store")
    parser.add_argument(
        "--backup",
        help="existing verified backup; required with --apply (integrity must be ok)",
    )
    parser.add_argument(
        "--retire",
        action="store_true",
        help=(
            "opt-in: after a successful --apply in this run (fresh backup "
            "written, verification passed), drop the old 'events' table "
            "from the source DB. Default off; requires --apply."
        ),
    )
    args = parser.parse_args(argv)

    source = Path(args.source)
    calendar_path = Path(args.calendar)
    if not source.exists():
        print(f"ERROR: source not found: {source}", file=sys.stderr)
        return 2

    rows = read_source_rows(source)
    apply = args.apply and not args.dry_run

    store: CalendarStore | None = None
    if calendar_path.exists() or apply:
        # Dry-run against an existing store shows already-migrated rows;
        # a fresh store is only created on --apply.
        store = CalendarStore(calendar_path) if (apply or calendar_path.exists()) else None

    print(f"migration plan: source={source} calendar={calendar_path}")
    print_plan(rows, store)
    if args.retire and not apply:
        print(
            "ERROR: --retire requires --apply (it only runs after a fresh "
            "backup and a passing verification in the same run)",
            file=sys.stderr,
        )
        return 2
    if not apply:
        print("dry run: nothing written (pass --apply --backup <verified-backup> to write)")
        return 0

    if not args.backup:
        print("ERROR: --apply requires --backup <path>", file=sys.stderr)
        return 2
    backup = Path(args.backup)
    if not integrity_ok(backup):
        print(
            f"ERROR: backup missing or integrity_check != ok: {backup}",
            file=sys.stderr,
        )
        return 2

    assert store is not None
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    fresh = source.with_name(f"{source.name}.pre-calendar-{stamp}.bak")
    shutil.copy2(source, fresh)
    print(f"fresh source backup written: {fresh}")

    created = 0
    skipped = 0
    for row in rows:
        result = store.upsert_by_source(SOURCE_TABLE, int(row["id"]), row_to_input(row))
        if result.get("created"):
            created += 1
        else:
            skipped += 1
    print(f"copied: {created} created, {skipped} already present (idempotent)")

    # Verification: counts and titles match the source snapshot taken
    # before any retire-drop in this run.
    cal_rows = adapter.legacy_rows(store)
    src_titles = sorted(str(r["title"]) for r in rows)
    cal_titles = sorted(str(r["title"]) for r in cal_rows)
    ok = len(src_titles) == len(cal_titles) and src_titles == cal_titles
    print("verification:")
    print(f"  source events: {len(src_titles)}")
    print(f"  calendar events: {len(cal_titles)}")
    print(f"  titles match: {src_titles == cal_titles}")
    if not ok:
        print("  MISMATCH — investigate before relying on the calendar store")
        for title in sorted(set(src_titles) ^ set(cal_titles)):
            print(f"    only in {'source' if title in src_titles else 'calendar'}: {title!r}")
        if args.retire:
            print("  --retire skipped: verification did not pass")
        return 1
    print("verification OK: counts and titles match")

    if args.retire:
        # Opt-in retire: only reachable here, i.e. after a fresh backup
        # was written above and this run's verification passed. Drops
        # the old table from the *source* DB (never the calendar store).
        conn = sqlite3.connect(str(source))
        try:
            exists = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
                (SOURCE_TABLE,),
            ).fetchone()
            if exists:
                conn.execute(f"DROP TABLE {SOURCE_TABLE}")
                conn.commit()
                print(
                    f"retired: dropped legacy '{SOURCE_TABLE}' table from {source} "
                    f"(fresh backup: {fresh})"
                )
            else:
                print(f"retire: '{SOURCE_TABLE}' table already absent from {source}; nothing to drop")
        finally:
            conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

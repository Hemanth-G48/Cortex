"""Second Brain CLI (Phase 2 + Phase 3).

Usage:
    python -m app.cli.kb reindex [--source <id>] [--user <id>]  # Phase 2 dirty-flag reindex
    python -m app.cli.kb backfill [--source <id>] [--user <id>]  # Phase 2 full reindex
    python -m app.cli.kb stats [--user <id>]                     # Phase 2 per-user stats
    python -m app.cli.kb integrity [--repair] [--rescan-duplicates]  # audit / repair the index
    python -m app.cli.kb rebuild-fts          # rebuild the FTS5 index
    python -m app.cli.kb eval                 # hermetic synthetic corpus (app DB never opened)
    python -m app.cli.kb eval --db PATH      # golden sets / --real / --compare on PATH

Phase 2 commands (reindex/backfill/stats) live here; Phase 3 commands share
this module additively.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from sqlalchemy.exc import OperationalError

from app.database import SessionLocal, engine

_OLD_SCHEMA = (
    "The database schema is older than this code. Start the app once, "
    "or run `python -m app.cli.kb migrate`, then try again."
)


def cmd_embedding_space(user_id: int | None, adopt: bool) -> int:
    """Show which embedding model the stored vectors belong to.

    ``--adopt`` labels vectors written before spaces were recorded as the
    configured model. Run it only if the embedding model has not been changed
    since those vectors were made: it is your statement that they match.
    """
    from app.services.kb import embedding_space

    db = SessionLocal()
    try:
        uid = user_id or 1
        if adopt:
            labelled = embedding_space.adopt_legacy(db, uid)
            print(f"labelled {labelled} vectors as {embedding_space.active(db, uid).id}")
        try:
            info = embedding_space.summary(db, uid)
        except OperationalError as exc:
            if "no such column" not in str(exc) and "no such table" not in str(exc):
                raise
            print(_OLD_SCHEMA)
            return 2
        print(f"active:     {info['active']}")
        if info["configured_differs"]:
            print(f"settings:   {info['configured']}  (not in use; migrate to switch)")
        print(f"  labelled with it:          {info['labelled']}")
        print(f"  unlabelled, accepted:      {info['legacy_unlabelled']}")
        print(f"  unlabelled, unknown origin: {info['unknown_origin']}")
        print(f"  other spaces (not used):   {info['foreign_count']}")
        for name, count in info["foreign"].items():
            print(f"    {name}  {count}")
        for name, count in info["other_spaces"].items():
            print(f"  registered space {name}: {count} vectors")
        if info["foreign_count"]:
            print("run `python -m app.cli.kb integrity --repair` to register them for cleanup")
        return 1 if info["foreign_count"] else 0
    finally:
        db.close()


_SPACE_ACTIONS = (
    "show", "list", "start", "status", "resume", "cancel",
    "validate", "activate", "rollback", "purge",
)
_SPACE_READ_ONLY = ("show", "list", "status")


def _print_space(s: dict) -> None:
    line = f"#{s['id']:<3} {s['status']:<9} {s['space_key']}  vectors={s['vector_count']}"
    if s["missing_chunks"] is not None:
        line += f" missing={s['missing_chunks']}/{s['chunk_total']}"
    print(line)
    job = s.get("job")
    if job:
        print(
            f"     job #{job['id']} {job['status']} "
            f"{job['processed_items']}/{job['total_items']}"
            + (f"  error: {job['error']}" if job.get("error") else "")
        )
    if s.get("last_error"):
        print(f"     last error: {s['last_error']}")
    if s.get("validation"):
        v = s["validation"]
        failed = [name for name, check in v["checks"].items() if not check["ok"]]
        print(
            f"     validation {'passed' if v['ok'] else 'FAILED'} at {v['checked_at']}"
            + (f"  failed checks: {', '.join(failed)}" if failed else "")
        )


def cmd_embedding_space_action(args) -> int:
    """Embedding-space lifecycle: build a new model's index beside the active
    one, validate it, switch, roll back, and purge retired spaces.

    Exit code 0 on success, 1 when a request is refused or validation fails,
    2 when the database schema is older than the code.
    """
    from app.config import settings
    from app.services.kb import embedding_migration as migration

    # Run the migration job in this process and wait for it, so the command
    # returns when the work is done and Ctrl-C leaves a resumable state.
    settings.KB_JOBS_SYNC = True
    db = SessionLocal()
    uid = args.user_id or 1
    try:
        if args.action == "list":
            info = migration.overview(db, uid)
            print(f"active: {info['active']}")
            if info["configured_differs"]:
                print(f"settings: {info['configured']}  (not in use; migrate to switch)")
            if info["rollback_to"]:
                print(f"rollback available to: {info['rollback_to']}")
            for s in info["spaces"]:
                _print_space(s)
            if not info["spaces"]:
                print("no spaces registered yet (the active space is inferred from the vectors)")
            return 0
        if args.action == "start":
            if not args.provider:
                print("start needs --provider fastembed --model <name>, or --provider hash")
                return 1
            row = migration.start(db, uid, args.provider, args.model, args.dim)
            _print_space(migration.describe(db, row))
            return 0 if row.status == "building" and not row.last_error else 1
        if args.action == "rollback":
            result = migration.rollback(db, uid)
            print(
                f"active again: {result['active']}  (retired: {result['retired']}; "
                f"caught up {result['caught_up_passages']} passages, "
                f"{result['documents_flagged_for_embedding']} documents flagged)"
            )
            return 0
        if args.space is None:
            print(f"{args.action} needs --space <id> (see `embedding-space list`)")
            return 1
        if args.action == "status":
            _print_space(migration.describe(db, migration.get_space(db, uid, args.space)))
            return 0
        if args.action == "resume":
            row = migration.resume(db, uid, args.space, force=args.force)
            _print_space(migration.describe(db, row))
            return 0 if row.status == "building" else 1
        if args.action == "cancel":
            _print_space(migration.describe(db, migration.cancel(db, uid, args.space)))
            return 0
        if args.action == "validate":
            report = migration.validate(db, uid, args.space)
            for name, check in report["checks"].items():
                detail = ", ".join(f"{k}={v}" for k, v in check.items() if k != "ok")
                print(f"  {'ok  ' if check['ok'] else 'FAIL'} {name:<15} {detail}")
            print("validation passed; the space is ready to activate" if report["ok"]
                  else "validation FAILED; the space cannot be activated")
            return 0 if report["ok"] else 1
        if args.action == "activate":
            row = migration.activate(db, uid, args.space)
            print(f"active: {row.space_key}  (the previous space is kept; "
                  "`embedding-space rollback` returns to it)")
            return 0
        if args.action == "purge":
            result = migration.purge(db, uid, args.space, args.confirm)
            if result["dry_run"]:
                print(
                    f"would delete {result['vectors']} vectors of {result['space']} "
                    f"({result['status']}) and nothing else"
                )
                if result["ends_rollback"]:
                    print("this is the space rollback returns to; purging it ends rollback")
                print(f"to delete, repeat with --confirm '{result['space']}'")
                return 0
            print(f"deleted {result['deleted']} vectors of {result['space']}")
            return 0
        return 1
    except migration.MigrationError as exc:
        print(f"refused: {exc}")
        return 1
    except OperationalError as exc:
        if "no such column" not in str(exc) and "no such table" not in str(exc):
            raise
        print(_OLD_SCHEMA)
        return 2
    finally:
        db.close()


def cmd_reindex(source_id: int | None, user_id: int | None) -> int:
    """Run the Phase 2 incremental reindex coordinator (phrase 91)."""
    from app.services.kb import reindex as reindex_service

    db = SessionLocal()
    try:
        uid = user_id or 1
        summary = reindex_service.reindex_documents(
            db, uid, source_id=source_id
        )
        print(
            f"reindex user={uid} source={source_id or 'all'}  "
            f"docs={summary['documents']} embedded={summary['embedded']} "
            f"tags={summary['tags']} concepts={summary['concepts']} "
            f"edges={summary['edges']} neardup={summary['neardup_pairs']} "
            f"dirty_left={summary['dirty_remaining']}"
        )
        return 0
    finally:
        db.close()


def cmd_backfill(source_id: int | None, user_id: int | None) -> int:
    """Mark everything dirty and run a full reindex (phrase 92/99)."""
    from app.services.kb import reindex as reindex_service

    db = SessionLocal()
    try:
        uid = user_id or 1
        summary = reindex_service.backfill(db, uid, source_id=source_id)
        print(
            f"backfill user={uid} source={source_id or 'all'}  "
            f"marked={summary['marked_dirty']} docs={summary['documents']} "
            f"embedded={summary['embedded']} neardup={summary['neardup_pairs']} "
            f"dirty_left={summary['dirty_remaining']}"
        )
        return 0
    finally:
        db.close()


def cmd_stats(user_id: int | None) -> int:
    """Print per-user Knowledge Core statistics (phrase 20)."""
    from app.services.kb.embedder import stats

    db = SessionLocal()
    try:
        uid = user_id or 1
        data = stats(db, uid)
        for key, value in data.items():
            print(f"{key:<22} {value}")
        return 0
    finally:
        db.close()


def cmd_integrity(user_id: int | None, repair: bool, rescan_duplicates: bool) -> int:
    """Audit the index; with ``--repair`` fix what the audit finds.

    Without ``--repair`` nothing is written. Exit code 0 means the index is
    consistent (after repair, when requested), 1 means issues remain.
    """
    from app.services.kb import integrity

    def show(report: dict) -> None:
        totals = report["totals"]
        print(
            f"documents={totals['documents']} chunks={totals['chunks']} "
            f"embeddings={totals['embeddings']} edges={totals['edges']} "
            f"index_vectors={totals['index_vectors']} dim={totals['index_dim']}"
        )
        for name, check in report["checks"].items():
            extra = f"  ({check['documents']} documents)" if "documents" in check else ""
            flag = "ok  " if check["count"] == 0 else "FAIL"
            print(f"  {flag} {name:<26} {check['count']}{extra}")
        space = report["embedding_space"]
        print(
            f"  embedding space: {space['configured']}  "
            f"(labelled {space['labelled']}, unlabelled but accepted "
            f"{space['legacy_unlabelled']}, unknown origin {space['unknown_origin']}, "
            f"other {space['foreign_count']})"
        )
        for name, count in space["foreign"].items():
            print(f"    other space: {name}  {count} vectors")

    db = SessionLocal()
    try:
        uid = user_id or 1
        if not repair:
            try:
                report = integrity.audit(db, uid)
            except OperationalError as exc:
                if "no such column" not in str(exc):
                    raise
                # The read-only report never changes the schema itself.
                print(_OLD_SCHEMA)
                return 2
            show(report)
            print("index is consistent" if report["ok"] else
                  f"{report['issues']} issues — rerun with --repair to fix")
            return 0 if report["ok"] else 1
        result = integrity.repair(
            db, uid, dry_run=False, rescan_duplicates=rescan_duplicates
        )
        print("before:")
        show(result["before"])
        print("actions:")
        for name, value in result["actions"].items():
            print(f"  {name:<34} {value}")
        print("after:")
        show(result["after"])
        return 0 if result["after"]["ok"] else 1
    finally:
        db.close()


def rebuild_fts() -> int:
    """Rebuild the FTS5 index from kb_chunks (Idea 21, phrase 10)."""
    from app.services.kb import fts

    fts.ensure_fts_schema(engine)
    backend = fts.get_fts_backend()
    count = backend.rebuild(engine)
    print(f"FTS index rebuilt: {count} rows")
    return 0


def _hermetic_eval() -> int:
    """Measure the checked-in synthetic corpus in a temporary database (W0-2)."""
    from app.services.kb.eval_harness import run_hermetic_eval

    out = run_hermetic_eval()
    print(f"hermetic corpus: {out['corpus']['notes']} notes, {out['corpus']['queries']} queries")
    for name, cfg in out["configs"].items():
        print(f"  {name:<32} R@10={cfg['metrics']['recall@10']:.3f} MRR={cfg['metrics']['mrr']:.3f}")
    return 0


def run_eval(mode: str, user_id: int | None, real: bool = False, rerank: str = "config",
             compare: list[int] | None = None, db_path: Path | None = None) -> int:
    """Run retrieval evaluation over the golden sets (Idea 26, phrase 53).

    Without ``db_path`` the hermetic corpus runs and the application database
    is never opened. ``--real`` runs the graded real-world set (modes ``all`` =
    the four standard configurations); ``--compare A B`` diffs two persisted
    runs. Both read a database, so they need ``db_path``.
    """
    from app.services.kb.eval_harness import DEFAULT_FIXTURE_DIR, compare_runs, run_eval, run_graded_eval

    if db_path is None:
        if real or compare:
            print("--real and --compare read a persisted database: pass --db PATH", file=sys.stderr)
            return 2
        return _hermetic_eval()

    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    db = sessionmaker(bind=create_engine(f"sqlite:///{db_path}"))()
    try:
        uid = user_id or 1
        if compare:
            for k, (a, b, d) in compare_runs(db, *compare).items():
                print(f"  {k:<16} {a:>9.3f} {b:>9.3f} {d:>+9.3f}")
            return 0
        if real:
            configs = ([("keyword", False), ("semantic", False), ("hybrid", False), ("hybrid", True)]
                       if mode == "all" else [(mode, {"on": True, "off": False}.get(rerank))])
            for m, rr in configs:
                out = run_graded_eval(db, uid, mode=m, rerank=rr)
                x, c = out["metrics"], out["config"]
                print(f"run {out['run_id']} {m:<8} rerank={c['rerank']['enabled']!s:<5} "
                      f"R@5={x['recall@5']:.3f} R@10={x['recall@10']:.3f} P@5={x['precision@5']:.3f} "
                      f"P@10={x['precision@10']:.3f} MRR={x['mrr']:.3f} NDCG@10={x['ndcg@10']:.3f} "
                      f"p50={x['latency_ms_p50']:.0f}ms p95={x['latency_ms_p95']:.0f}ms "
                      f"offtopic_returned={x['off_topic']['returned_any']}/{x['off_topic']['queries']}")
            return 0
        runs = run_eval(db, uid, mode=mode)
        if not runs:
            print(f"No golden sets found under {DEFAULT_FIXTURE_DIR}")
            return 1
        print(f"mode={mode}  golden sets={len(runs)}")
        for run in runs:
            print(
                f"  {run['golden_set']:<20} "
                f"recall={run['recall@k']:.3f} precision={run['precision@k']:.3f} "
                f"mrr={run['mrr']:.3f}"
            )
        return 0
    finally:
        bind = db.get_bind()
        db.close()
        bind.dispose()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.cli.kb")
    sub = parser.add_subparsers(dest="command", required=True)

    # ── Phase 2: reindex / backfill / stats (Idea 20) ──
    reindex_p = sub.add_parser("reindex", help="Incremental reindex (dirty docs)")
    reindex_p.add_argument("--source", type=int, default=None, help="Source id to scope")
    reindex_p.add_argument("--user-id", type=int, default=None, dest="user_id")

    backfill_p = sub.add_parser("backfill", help="Mark all docs dirty + full reindex")
    backfill_p.add_argument("--source", type=int, default=None, help="Source id to scope")
    backfill_p.add_argument("--user-id", type=int, default=None, dest="user_id")

    stats_p = sub.add_parser("stats", help="Print per-user Knowledge Core stats")
    stats_p.add_argument("--user-id", type=int, default=None, dest="user_id")

    integrity_p = sub.add_parser(
        "integrity", help="Audit the index (read-only); --repair to fix"
    )
    integrity_p.add_argument("--user-id", type=int, default=None, dest="user_id")
    integrity_p.add_argument(
        "--repair", action="store_true",
        help="Re-embed stale documents and remove derived rows that point at nothing",
    )
    integrity_p.add_argument(
        "--rescan-duplicates", action="store_true", dest="rescan_duplicates",
        help="After repairing, recompute near-duplicate pairs from the repaired vectors",
    )

    sub.add_parser("migrate", help="Add columns this version of the code expects")

    space_p = sub.add_parser(
        "embedding-space", help="Show which embedding model the stored vectors belong to"
    )
    space_p.add_argument(
        "action", nargs="?", default="show", choices=_SPACE_ACTIONS,
        help="show (default) | list | start | status | resume | cancel | "
             "validate | activate | rollback | purge",
    )
    space_p.add_argument("--user-id", type=int, default=None, dest="user_id")
    space_p.add_argument("--space", type=int, default=None, help="Space id, from `list`")
    space_p.add_argument("--provider", default=None, help="start: fastembed or hash")
    space_p.add_argument("--model", default=None, help="start: fastembed model name")
    space_p.add_argument("--dim", type=int, default=None, help="start: hash dimension")
    space_p.add_argument(
        "--force", action="store_true",
        help="resume: take over from a job that still reads 'running' after a crash",
    )
    space_p.add_argument(
        "--confirm", default=None,
        help="purge: the space's key, typed exactly. Without it purge only reports.",
    )
    space_p.add_argument(
        "--adopt", action="store_true",
        help="Label older, unlabelled vectors as the configured model "
             "(only if the model has not changed since they were made)",
    )

    # ── Phase 3 ──
    sub.add_parser("rebuild-fts", help="Rebuild the FTS5 index")

    eval_p = sub.add_parser("eval", help="Run retrieval evaluation (hermetic corpus unless --db)")
    eval_p.add_argument("--db", type=Path, default=None,
                        help="SQLite file for golden sets, --real and --compare; never the app DB by default")
    eval_p.add_argument("--mode", default="hybrid",
                        choices=["keyword", "semantic", "hybrid", "all"])
    eval_p.add_argument("--user-id", type=int, default=None)
    eval_p.add_argument("--real", action="store_true", help="graded real-world golden set")
    eval_p.add_argument("--rerank", choices=["config", "on", "off"], default="config")
    eval_p.add_argument("--compare", type=int, nargs=2, metavar=("RUN_A", "RUN_B"))

    args = parser.parse_args(argv)
    # The app adds new columns at startup; the CLI can run against a database
    # the app has not opened since an upgrade, so apply the same additive
    # migrations first. Read-only commands leave the schema alone.
    read_only = (
        args.command in ("stats", "eval")
        or (args.command == "integrity" and not args.repair)
        or (
            args.command == "embedding-space"
            and not args.adopt
            and args.action in _SPACE_READ_ONLY
        )
    )
    if not read_only:
        from app.database import migrate_schema

        migrate_schema()
    if args.command == "migrate":
        print("schema is up to date")
        return 0
    if args.command == "embedding-space":
        if args.adopt or args.action == "show":
            return cmd_embedding_space(args.user_id, args.adopt)
        return cmd_embedding_space_action(args)
    if args.command == "reindex":
        return cmd_reindex(args.source, args.user_id)
    if args.command == "backfill":
        return cmd_backfill(args.source, args.user_id)
    if args.command == "stats":
        return cmd_stats(args.user_id)
    if args.command == "integrity":
        return cmd_integrity(args.user_id, args.repair, args.rescan_duplicates)
    if args.command == "rebuild-fts":
        return rebuild_fts()
    if args.command == "eval":
        return run_eval(args.mode, args.user_id, args.real, args.rerank, args.compare, args.db)
    return 1


if __name__ == "__main__":
    sys.exit(main())

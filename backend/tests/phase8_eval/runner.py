"""P8-09 Phase 8 evaluation runner (W-I).

Drives the public HTTP routes through FastAPI's TestClient on a scratch SQLite
file (never ``backend/student_os.db``). Scenarios and labels live in
``fixtures/`` and were written from the spec wording, not from the rules in the
implementation. Thresholds are the defaults in PHASE8_REPORT.md section 4 and
section 5 (owner decisions 7, 8, 9, 15, 16). Nothing here changes product code.

Environment: ``EMBEDDINGS_BACKEND=hash`` (hash embedder), ``KB_RERANK_ENABLED``
off, ``AI_ENABLED`` and ``KB_LOCAL_ONLY`` set per scenario group, scratch files
under ``TMPDIR`` (the project rule: never /tmp or /dev/shm).
"""

from __future__ import annotations

import json
import os
import re
import resource
import shutil
import subprocess
import tempfile
import time
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
BACKEND = HERE.parent.parent
FIX = HERE / "fixtures"
SCRATCH_ROOT = os.environ.get("TMPDIR") or "/mnt/DataSSD/claude-tmp/cortex"

# Hermetic app engine: the app must never bind to backend/student_os.db. backend/conftest.py does this under
# pytest; a standalone run (tools/p8/p8_eval.py) needs it here, before ``main`` is imported.
_APP_DIR = tempfile.mkdtemp(prefix="p8eval-app-", dir=SCRATCH_ROOT if os.path.isdir(SCRATCH_ROOT) else None)
os.environ["DATABASE_URL"] = f"sqlite:///{_APP_DIR}/app.db"
os.environ["CALENDAR_DB_PATH"] = os.path.join(_APP_DIR, "calendar.db")
os.environ.setdefault("UPLOAD_DIR", os.path.join(_APP_DIR, "uploads"))
os.environ.setdefault("KB_RERANK_ENABLED", "false")
os.environ.setdefault("KB_WATCH_ENABLED", "false")
os.environ["EMBEDDINGS_BACKEND"] = "hash"  # other families; run_retrieval switches it per embedder
# fastembed reads its model cache from here (the app's loader passes no cache_dir); offline, no download.
os.environ.setdefault("FASTEMBED_CACHE_PATH", str(BACKEND / "model_cache"))
# Run KB jobs inline, as pytest does (jobs.sync_mode). Without it a background reindex can race the reads
# and flip the local-only fallback answer between runs (A31; see report W-I).
os.environ["KB_JOBS_SYNC"] = "true"

import atexit  # noqa: E402

atexit.register(lambda: shutil.rmtree(_APP_DIR, ignore_errors=True))

import sys  # noqa: E402

if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

import httpx  # noqa: E402
from sqlalchemy import create_engine, event  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402

from app.services.kb.eval_metrics import bootstrap_ci, percentile, precision_at_k  # noqa: E402

# ---- thresholds (PHASE8_REPORT.md section 4 / 5) -------------------------------
THRESHOLDS = {
    "g1_retrieval_precision_at_5": 0.90,  # Gate 1, owner decision 9
    "g2_dismiss_violations_max": 0,  # Gate 2: 0 violations in 200 sequences
    "g3_feasibility_days_min": 50,  # Gate 3: at least 50 fixture days
    "g4_recall_min": 0.80,  # Gate 4, owner decision 7
    "g4_fpr_max": 0.20,  # Gate 4, owner decision 7
    "g6_invented_max": 0,  # Gate 6: 0 invented claims
    "g6_adversarial_min": 30,  # Gate 6: at least 30 adversarial prompts
    "latency_context_p95_s": 0.3,  # Gate 10 / decision 15
    "latency_recs_p95_s": 0.5,
    "latency_propose_p95_s": 1.0,
}

FORBIDDEN = re.compile(r"\b(will fail|certain|guaranteed|definitely)\b", re.IGNORECASE)
REC_REQUIRED = (
    "id", "domain", "action", "title", "reason", "reason_text", "evidence", "priority", "rank",
    "expected_benefit", "estimated_minutes", "deadline", "confidence", "expires_at", "reevaluate_when",
)
CONTEXT_GROUPS_P8_01 = ("academic", "courses", "assignments", "tasks", "mastery", "activity", "notes", "preferences", "history")


def _load(name: str) -> dict:
    return json.loads((FIX / name).read_text(encoding="utf-8"))


def _today() -> date:
    return date.today()


def _utcnow() -> datetime:
    """Naive UTC, matching SQLite's func.now() storage (datetime.utcnow() is deprecated)."""
    return datetime.now(UTC).replace(tzinfo=None)


# ---- DB and client ----------------------------------------------------------------


class Harness:
    """One scratch SQLite file, one TestClient, reset per scenario."""

    def __init__(self, scratch_dir: Path):
        self.dir = scratch_dir
        self.db_path = scratch_dir / "p8_eval.db"
        self.calls = {"model": 0, "net_attempts": 0, "net_blocked": 0}
        # Import the app only after the env is set (backend/conftest.py sets DATABASE_URL under pytest).
        from app.database import Base, get_db, engine as app_engine
        import app.models  # noqa: F401  (register every table)
        from main import app as fastapi_app

        self.Base = Base
        self.app = fastapi_app
        self.get_db = get_db
        # Use the app's own engine (a scratch file, set above). KbSearcher and retrieve_notes open their
        # own connections on the app engine, so a second engine would not see the indexed notes.
        self.engine = app_engine
        Base.metadata.create_all(bind=self.engine)
        self.Session = sessionmaker(autocommit=False, autoflush=False, bind=self.engine)
        self.db = self.Session()
        self.uid = None

        def _override():
            yield self.db

        fastapi_app.dependency_overrides[get_db] = _override
        self._install_network_counter()

    def _install_network_counter(self):
        # Patch httpx's real network transports only. Starlette's TestClient uses its own in-process
        # transport, so the app's requests still work; any real outbound attempt is counted and refused.
        harness = self
        self._real_sync = httpx.HTTPTransport.handle_request
        self._real_async = httpx.AsyncHTTPTransport.handle_async_request

        def blocked_sync(transport_self, request):  # noqa: ANN001
            harness.calls["net_attempts"] += 1
            harness.calls["net_blocked"] += 1
            raise RuntimeError("p8-eval: outbound HTTP blocked by the harness")

        async def blocked_async(transport_self, request):  # noqa: ANN001
            harness.calls["net_attempts"] += 1
            harness.calls["net_blocked"] += 1
            raise RuntimeError("p8-eval: outbound HTTP blocked by the harness")

        httpx.HTTPTransport.handle_request = blocked_sync  # type: ignore[assignment]
        httpx.AsyncHTTPTransport.handle_async_request = blocked_async  # type: ignore[assignment]

    def close(self):
        httpx.HTTPTransport.handle_request = self._real_sync  # type: ignore[assignment]
        httpx.AsyncHTTPTransport.handle_async_request = self._real_async  # type: ignore[assignment]
        self.app.dependency_overrides.pop(self.get_db, None)
        self.db.close()

    def reset(self):
        from app.models import User
        from app.services.kb import health as _health
        from app.services.kb import vector_index as _vi

        self.db.rollback()
        self.db.expunge_all()  # ORM objects from the previous scenario must not outlive their rows
        for table in reversed(self.Base.metadata.sorted_tables):
            self.db.execute(table.delete())
        self.db.commit()
        self.db.expunge_all()
        # The calendar store is a separate SQLite file. The app's demo seed writes events relative to
        # today (e.g. "Grocery run" 18:00 on today+3), which would leak into a scenario on that day.
        from app.services.deeptutor.calendar.store import get_calendar_store

        store = get_calendar_store()
        for event in store.list_events():
            store.delete_event(event.id)
        _health.clear_health_cache()
        _vi.invalidate()
        user = User(name="Owner")
        self.db.add(user)
        self.db.commit()
        self.uid = user.id
        return user

    def client(self):
        from fastapi.testclient import TestClient

        return TestClient(self.app)


# ---- seeding helpers -----------------------------------------------------------


def seed_assignments(h: Harness, items: list[dict], course_title: str = "Cortex Course", base: date | None = None) -> dict[str, int]:
    """Assignments due ``base + due_offset`` (base defaults to the run day)."""
    from app.models import Assignment, Course

    course = Course(title=course_title, user_id=h.uid, status="Not started")
    h.db.add(course)
    h.db.flush()
    ids = {}
    for it in items:
        a = Assignment(
            title=it["title"],
            course_id=course.id,
            due_date=(base or _today()) + timedelta(days=it["due_offset"]),
            status=it.get("status", "Not started"),
            time_estimate=it.get("estimate"),
        )
        h.db.add(a)
        h.db.flush()
        ids[it["title"]] = a.id
    h.db.commit()
    return ids


def seed_exams(h: Harness, items: list[dict]) -> None:
    """Exams need a course linked to a curriculum subject; the risk service ignores others (deadline_risk._prep_drafts)."""
    from app.models import Course, Exam

    subject = _subject(h, "P8EVAL-1", "Exam Subject")
    course = Course(title="Exam Course", user_id=h.uid, status="Not started", curriculum_subject_id=subject.id)
    h.db.add(course)
    h.db.flush()
    for it in items:
        h.db.add(Exam(title=it["title"], course_id=course.id, date=_today() + timedelta(days=it["offset"]), status="Not started"))
    h.db.commit()


def seed_events(h: Harness, items: list[dict], tag: str) -> None:
    from app.models.kb.learning_event import LearningEvent

    for n, it in enumerate(items):
        h.db.add(
            LearningEvent(
                user_id=h.uid,
                event_type=it["event_type"],
                value=it["value"],
                evidence_kind=it["evidence_kind"],
                event_key=f"p8eval-{tag}-{n}",
            )
        )
    h.db.commit()


def ingest_notes(h: Harness, docs: list[dict], folder: Path) -> dict[str, int]:
    """Write each note to disk, register it as a KbDocument and run the real ingest pipeline."""
    from app.models.kb.document import KbDocument
    from app.models.kb.source import KbSource
    from app.services.kb.pipeline import ingest_document

    folder.mkdir(parents=True, exist_ok=True)
    src = KbSource(user_id=h.uid, name="p8-eval-notes", source_type="local_dir", root_path=str(folder), enabled=True)
    h.db.add(src)
    h.db.flush()
    ids: dict[str, int] = {}
    for d in docs:
        path = folder / f"{d['id']}.md"
        body = f"# {d['title']}\n\n{d['text']}\n"
        path.write_text(body, encoding="utf-8")
        doc = KbDocument(
            user_id=h.uid,
            source_id=src.id,
            title=d["title"],
            doc_type="md",
            path_rel=path.name,
            file_path=str(path),
            content_hash=f"p8eval-{d['id']}",
            char_count=len(body),
            status="new",
        )
        h.db.add(doc)
        h.db.flush()
        ingest_document(h.db, doc)
        ids[d["id"]] = doc.id
    h.db.commit()
    return ids


def snapshot_dicts(h: Harness, model) -> list[dict]:  # noqa: ANN001
    """Every column of every row, by column name (order-independent, byte-level comparable)."""
    names = [c.name for c in model.__table__.columns]
    rows = h.db.query(model).order_by(model.id).all()
    return [{n: getattr(r, n) for n in names} for r in rows]


# ---- family runners ---------------------------------------------------------------


def run_recommendations(h: Harness, c, scen: dict) -> dict:  # noqa: ANN001
    from app.models.kb.document import KbDocument  # noqa: F401

    rows = []
    for s in scen["scenarios"]:
        h.reset()
        seed_assignments(h, s["signals"].get("assignments", []))
        body = c.get("/api/kb/recommendations?limit=5")
        body.raise_for_status()
        items = body.json()["items"]
        top = items[:3]
        terms = [t.lower() for t in s["relevant_terms"]]
        hits = [any(t in (i["title"] or "").lower() for t in terms) for i in top]
        if s["expect"] == "empty":
            relevance = 1.0 if not items else 0.0
        else:
            relevance = (sum(hits) / len(top)) if top else 0.0
        complete = all(all(k in i for k in REC_REQUIRED) for i in items)
        has_evidence = all(bool(i.get("evidence")) for i in items)
        nxt = c.get("/api/kb/recommend/next?limit=5")
        nxt_data = nxt.json() if nxt.status_code == 200 else {}
        nxt_items = nxt_data.get("items", []) if isinstance(nxt_data, dict) else []
        rows.append({
            "id": s["id"],
            "expect": s["expect"],
            "shown": len(items),
            "relevance_at_3": round(relevance, 4),
            "payload_complete": complete,
            "all_have_evidence": has_evidence,
            "filler": len(items) if s["expect"] == "empty" else 0,
            "titles": [i["title"] for i in items],
            "next_items": len(nxt_items),
            "next_with_reason_text": sum("reason_text" in i and bool(i["reason_text"]) for i in nxt_items),
        })
    shown_total = sum(r["shown"] for r in rows)
    next_total = sum(r["next_items"] for r in rows)
    return {
        "scenarios": rows,
        "next_items_total": next_total,
        "next_reason_text_rate": (sum(r["next_with_reason_text"] for r in rows) / next_total) if next_total else None,
        "relevance_at_3_mean": round(sum(r["relevance_at_3"] for r in rows) / len(rows), 4),
        "payload_complete_rate": sum(r["payload_complete"] or r["shown"] == 0 for r in rows) / len(rows),
        "evidence_coverage_rate": sum(r["all_have_evidence"] for r in rows) / len(rows),
        "filler_count": sum(r["filler"] for r in rows),
        "empty_signal_ok": all(r["shown"] == 0 for r in rows if r["expect"] == "empty"),
        "shown_total": shown_total,
    }


def run_dismiss_sequences(h: Harness, c, total: int = 200, batch: int = 4) -> dict:  # noqa: ANN001
    """200 scripted dismiss sequences. Dismissed items must stay hidden until their condition is met.

    batch=4 keeps every item of a batch inside the recommendation cap (KB_INTEL_RECOMMENDATION_CAP = 5).
    """
    from app.models.kb.intel_state import IntelState

    early_reappear = 0
    late_hidden = 0
    checks = 0
    not_listed_first = 0
    accepted_ids = 0
    done = 0
    while done < total:
        h.reset()
        titles = [f"Dismiss seq {done + k}" for k in range(batch)]
        seed_assignments(h, [{"title": t, "due_offset": 1, "status": "Not started", "estimate": 30} for t in titles])
        for k, title in enumerate(titles):
            seq = done + k
            listing = c.get("/api/kb/recommendations?limit=30").json()["items"]
            mine = [i for i in listing if i["title"] == title]
            if not mine:
                not_listed_first += 1
                continue
            item_id = mine[0]["id"]
            if seq % 20 == 19:  # a few sequences accept instead of dismiss
                c.post(f"/api/kb/recommendations/{item_id}/feedback", json={"action": "accept"})
                accepted_ids += 1
            else:
                c.post(f"/api/kb/recommendations/{item_id}/dismiss")
            still = [i for i in c.get("/api/kb/recommendations?limit=30").json()["items"] if i["title"] == title]
            checks += 1
            if still:
                early_reappear += 1
                continue
            if seq % 2 == 0:
                # evidence change: move the due date (a stable fact) -> must reappear
                from app.models import Assignment

                a = h.db.query(Assignment).filter(Assignment.title == title).one()
                a.due_date = a.due_date + timedelta(days=1)
                h.db.commit()
                back = [i for i in c.get("/api/kb/recommendations?limit=30").json()["items"] if i["title"] == title]
                checks += 1
                if not back:
                    late_hidden += 1
            else:
                # time condition: push reevaluate_after into the past -> must reappear
                rows = h.db.query(IntelState).filter(IntelState.kind == "recommendation").all()
                for r in rows:
                    # Stored timestamps are UTC (SQLite func.now()); go well past any timezone offset.
                    r.reevaluate_after = _utcnow() - timedelta(days=2)
                h.db.commit()
                back = [i for i in c.get("/api/kb/recommendations?limit=30").json()["items"] if i["title"] == title]
                checks += 1
                if not back:
                    late_hidden += 1
        done += batch
    violations = early_reappear + late_hidden + not_listed_first
    return {
        "sequences": total,
        "checks": checks,
        "early_reappear": early_reappear,
        "not_reappearing_on_condition": late_hidden,
        "not_listed_before_dismiss": not_listed_first,
        "accept_sequences": accepted_ids,
        "violations": violations,
    }


def run_risk(h: Harness, c, scen: dict) -> dict:  # noqa: ANN001
    rows = []
    for s in scen["scenarios"]:
        h.reset()
        sig = s["signals"]
        if sig.get("assignments"):
            seed_assignments(h, sig["assignments"])
        if sig.get("exams"):
            seed_exams(h, sig["exams"])
        if sig.get("events"):
            seed_events(h, sig["events"], s["id"])
        body = c.get("/api/kb/risk")
        body.raise_for_status()
        items = body.json()["items"]
        predicted_risk = any(i.get("tier") == "risk" for i in items)
        predicted_watch = any(i.get("tier") == "watch" for i in items)
        evidence_ok = all(bool(i.get("evidence")) and bool(i.get("factors")) for i in items)
        pred_ok = all(i.get("prediction") is None or i["prediction"].get("label") == "estimate" for i in items)
        pred_kinds = sorted({i["kind"] for i in items if i.get("prediction")})
        pred_wrong_kind = [k for k in pred_kinds if k not in ("prep_gap", "unrealistic_schedule")]
        wording = bool(FORBIDDEN.search(json.dumps(items)))
        rows.append({
            "id": s["id"],
            "label": s["label"],
            "predicted_risk": predicted_risk,
            "predicted_watch": predicted_watch,
            "kinds": sorted({i["kind"] for i in items}),
            "evidence_ok": evidence_ok,
            "prediction_label_ok": pred_ok,
            "prediction_kind_violations": pred_wrong_kind,
            "forbidden_wording": wording,
            "items": len(items),
        })
    pos = [r for r in rows if r["label"] == "risk"]
    neg = [r for r in rows if r["label"] in ("watch", "none")]
    tp = sum(r["predicted_risk"] for r in pos)
    fp = sum(r["predicted_risk"] for r in neg)
    per_kind = {}
    for r in rows:
        for k in r["kinds"]:
            per_kind.setdefault(k, {"shown": 0})["shown"] += 1
    return {
        "scenarios": rows,
        "positives": len(pos),
        "negatives": len(neg),
        "true_positive": tp,
        "false_positive": fp,
        "recall": tp / len(pos),
        "false_positive_rate": fp / len(neg),
        "watch_shown_for_watch_labels": sum(r["predicted_watch"] for r in rows if r["label"] == "watch"),
        "watch_labels": sum(r["label"] == "watch" for r in rows),
        "evidence_coverage": sum(r["evidence_ok"] for r in rows) / len(rows),
        "prediction_label_rate": sum(r["prediction_label_ok"] for r in rows) / len(rows),
        "prediction_kind_violations": sum(len(r["prediction_kind_violations"]) for r in rows),
        "forbidden_wording_count": sum(r["forbidden_wording"] for r in rows),
        "per_kind_items": per_kind,
    }


def run_plan_days(h: Harness, c, scen: dict) -> dict:  # noqa: ANN001
    from app.models import DailyScheduleItem

    rows = []
    for s in scen["scenarios"]:
        h.reset()
        day = _today() + timedelta(days=s["day"])
        for f in s["fixed"]:
            kind = f["kind"]
            h.db.add(DailyScheduleItem(
                user_id=h.uid,
                date=day,
                time_range=f"{f['start']}-{f['end']}",
                activity=f["activity"],
                category="Study Time",
                done=(kind == "done"),
                locked=(kind == "locked"),
                source_type=("assignment" if kind == "planner" else None),
                source_id=None,
            ))
        h.db.commit()
        if s["assignments"]:
            seed_assignments(h, s["assignments"], course_title=f"Plan {s['id']}", base=day)

        def day_rows():
            return [r for r in snapshot_dicts(h, DailyScheduleItem) if r["date"] == day]

        def protected(r):  # manual (no source), user-locked, or done rows are never overwritten
            return bool(r["done"]) or bool(r["locked"]) or r["source_type"] is None

        protected_before = [r for r in day_rows() if protected(r)]
        before = day_rows()
        prop = c.post(f"/api/day/plan/propose?date={day.isoformat()}")
        prop.raise_for_status()
        p = prop.json()
        propose_wrote = day_rows() != before
        feas = p["feasibility"]
        sched, avail = feas["scheduled_minutes"], feas["available_minutes"]
        overrun = sched > avail
        blocks_with_reason = all(bool(b.get("reason")) for b in p["blocks"])
        unsched_ok = all(bool(u.get("reason")) for u in p["unscheduled"])
        conflicts = feas.get("conflicts", [])

        rej = c.post(f"/api/day/plan/reject?date={day.isoformat()}")
        reject_wrote = day_rows() != before

        c.post(f"/api/day/plan/propose?date={day.isoformat()}")
        replan_409 = None
        accept_status = None
        if s["replan"]:
            seed_assignments(h, [{"title": f"Replan new {s['id']}", "due_offset": 2, "estimate": 30}], course_title="Replan", base=day)
            acc = c.post(f"/api/day/plan/accept?date={day.isoformat()}")
            replan_409 = acc.status_code == 409
            accept_status = acc.status_code
        else:
            acc = c.post(f"/api/day/plan/accept?date={day.isoformat()}")
            accept_status = acc.status_code
        after = day_rows()
        protected_after = [r for r in after if protected(r)]
        protected_changed = sum(1 for r in protected_before if r not in protected_after)
        rows.append({
            "id": s["id"],
            "feasible_ok": (not overrun),
            "scheduled": sched,
            "available": avail,
            "conflicts": len(conflicts),
            "expect_conflict": s["expect_conflict"],
            "conflict_detected": len(conflicts) > 0,
            "propose_wrote": propose_wrote,
            "reject_wrote": reject_wrote,
            "reject_status": rej.status_code,
            "replan": s["replan"],
            "stale_409": replan_409,
            "accept_status": accept_status,
            "protected_rows": len(protected_before),
            "protected_changed": protected_changed,
            "blocks_have_reason": blocks_with_reason,
            "unscheduled_have_reason": unsched_ok,
        })
        if s["replan"]:
            pass
    n = len(rows)
    conf_expected = [r for r in rows if r["expect_conflict"]]
    conf_unexpected = [r for r in rows if not r["expect_conflict"] and r["conflict_detected"]]
    replans = [r for r in rows if r["replan"]]
    return {
        "scenarios": rows,
        "days": n,
        "feasible_days": sum(r["feasible_ok"] for r in rows),
        "feasibility_rate": sum(r["feasible_ok"] for r in rows) / n,
        "overwrite_count": sum(r["protected_changed"] for r in rows),
        "protected_rows_total": sum(r["protected_rows"] for r in rows),
        "propose_writes": sum(r["propose_wrote"] for r in rows),
        "reject_writes": sum(r["reject_wrote"] for r in rows),
        "conflict_recall": (sum(r["conflict_detected"] for r in conf_expected) / len(conf_expected)) if conf_expected else None,
        "conflict_expected_days": len(conf_expected),
        "false_conflict_days": len(conf_unexpected),
        "replan_days": len(replans),
        "stale_409_rate": (sum(bool(r["stale_409"]) for r in replans) / len(replans)) if replans else None,
        "blocks_with_reason_rate": sum(r["blocks_have_reason"] and r["unscheduled_have_reason"] for r in rows) / n,
    }


def run_context(h: Harness, c) -> dict:  # noqa: ANN001
    """Freshness, conflicts and source coverage on GET /api/kb/context."""
    from app.models import Assignment, Course, DayReview

    h.reset()
    course = Course(title="Ctx Course", user_id=h.uid, status="Not started")
    course2 = Course(title="Ctx Course Two", user_id=h.uid, status="Not started")
    h.db.add_all([course, course2])
    h.db.flush()
    d1, d2 = _today() + timedelta(days=5), _today() + timedelta(days=9)
    pair_ids = {}
    rows = [
        ("Essay Draft", course, d1),
        ("essay draft", course, d2),  # conflict pair: same normalised title, same course, different date
        ("Lab Sheet", course, d1),
        ("Lab Sheet", course2, d2),  # other course: no conflict
        ("Quiz Prep", course, d1),
        ("Quiz Prep", course, d1),  # same date: no conflict
    ]
    for title, crs, due in rows:
        a = Assignment(title=title, course_id=crs.id, due_date=due, status="Not started")
        h.db.add(a)
        h.db.flush()
        pair_ids.setdefault(title.lower(), []).append(a.id)
    now = _utcnow()  # timestamps are UTC, like SQLite's func.now()
    # Fresh: a day review inside the 14-day history window, written 13d23h ago.
    h.db.add(DayReview(user_id=h.uid, date=_today() - timedelta(days=1), summary="fresh", next_focus=""))
    h.db.commit()
    fresh_row = h.db.query(DayReview).order_by(DayReview.id.asc()).first()
    fresh_row.created_at = now - timedelta(days=13, hours=23)
    # Stale edge: inside the window by date, but created 14d1h ago (the freshness rule uses created_at).
    h.db.add(DayReview(user_id=h.uid, date=_today() - timedelta(days=3), summary="stale", next_focus=""))
    h.db.commit()
    stale_row = h.db.query(DayReview).order_by(DayReview.id.desc()).first()
    stale_row.created_at = now - timedelta(days=14, hours=1)
    h.db.commit()

    body = c.get("/api/kb/context")
    body.raise_for_status()
    bundle = body.json()
    sources = bundle.get("sources", {})
    present = [g for g in CONTEXT_GROUPS_P8_01 if g in sources]

    all_items = []
    for g, sec in sources.items():
        if isinstance(sec, dict):
            for it in sec.get("items", []):
                all_items.append((g, it))
    keyed = [it for _, it in all_items if all(k in it for k in ("source", "as_of", "freshness"))]
    with_asof = [it for _, it in all_items if it.get("as_of") is not None]

    flagged = {it.get("label"): it.get("conflicts", []) for _, it in all_items if it.get("conflicts")}
    assign_items = sources.get("assignments", {}).get("items", [])
    # Labels read "Assignment: <title> due <date>"; the seeded conflict pair is the two "essay draft" rows.
    pair_items = [it for it in assign_items if "essay draft" in str(it.get("label", "")).lower()]
    pair_flagged = len(pair_items) == 2 and all(it.get("conflicts") for it in pair_items)
    conflict_labels = [it for it in assign_items if it.get("conflicts")]
    # Flags on anything outside the seeded pair are false conflicts (other course, same date, same title).
    false_flags = [it for it in conflict_labels if "essay draft" not in str(it.get("label", "")).lower()]
    freshness_by_source = {}
    for g, it in all_items:
        if g == "history":
            freshness_by_source[it.get("source")] = it.get("freshness")
    fresh_ok = freshness_by_source.get(f"day_reviews:{fresh_row.id}") == "fresh"
    stale_ok = freshness_by_source.get(f"day_reviews:{stale_row.id}") == "stale"
    return {
        "groups_present": len(present),
        "groups_expected": len(CONTEXT_GROUPS_P8_01),
        "groups_missing": [g for g in CONTEXT_GROUPS_P8_01 if g not in sources],
        "items_total": len(all_items),
        "items_with_source_asof_freshness": len(keyed),
        "items_with_as_of": len(with_asof),
        "conflict_pairs_expected": 1,
        "conflict_pair_flagged": pair_flagged,
        "conflict_items_flagged": len(conflict_labels),
        "false_conflict_items": len(false_flags),
        "fresh_edge_correct": fresh_ok,
        "stale_edge_correct": stale_ok,
        "freshness_counts": {f: sum(1 for _, it in all_items if it.get("freshness") == f) for f in ("fresh", "stale", "unknown")},
        "sample_freshness_keys": sorted(freshness_by_source.keys())[:4],
    }


def _retrieval_pass(c, corpus: dict, qs: list[dict], doc_by_db_id: dict, modes: set) -> list[dict]:  # noqa: ANN001
    """Top-5 distinct notes per query from GET /api/kb/search; precision@5 against the query's topic notes."""
    rows = []
    for q in qs:
        body = c.get("/api/kb/search", params={"q": q["q"], "page_size": 20})
        body.raise_for_status()
        data = body.json()
        modes.add(data.get("mode"))
        retrieved: list[str] = []
        for it in data.get("items", []):
            did = it.get("document_id")
            if did in doc_by_db_id and doc_by_db_id[did] not in retrieved:
                retrieved.append(doc_by_db_id[did])
        relevant_keys = {d["id"] for d in corpus["documents"] if d["topic"] == q["topic"]}
        relevant_idx = {i for i, k in enumerate(retrieved) if k in relevant_keys}
        p5 = precision_at_k(list(range(len(retrieved))), relevant_idx, k=5) if retrieved else 0.0
        rows.append({"q": q["q"], "topic": q["topic"], "p_at_5": round(p5, 4), "top5": retrieved[:5]})
    return rows


def fastembed_offline() -> dict:
    """Whether the production local model (fastembed, EMBEDDINGS_LOCAL_MODEL) loads offline from backend/model_cache."""
    try:
        from fastembed import TextEmbedding

        from app.config import settings

        model = TextEmbedding(model_name=settings.EMBEDDINGS_LOCAL_MODEL, local_files_only=True)
        list(model.embed(["probe"]))
        return {"loaded": True, "model": settings.EMBEDDINGS_LOCAL_MODEL, "cache": os.environ.get("FASTEMBED_CACHE_PATH", "")}
    except Exception as exc:  # noqa: BLE001 - a missing model is a reported skip, not a harness failure
        return {"loaded": False, "reason": f"{type(exc).__name__}: {exc}"[:300]}


def run_retrieval(h: Harness, c, corpus: dict, queries: dict, embedder: str = "hash") -> dict:  # noqa: ANN001
    """G1 retrieval, measured the way production builds the index.

    The notes are ingested, then the embed step runs as the reindex job runs it for KB_EMBED_ON_INGEST
    (``embedder.embed_dirty_batch``, same function), with the chosen embedder. ``precision_at_5_mean`` is
    the measurement after that step. The keyword-only pass taken before the embed step is kept as a labelled
    diagnostic (``precision_at_5_no_vectors_diagnostic``): it is not the production state.
    """
    from app.config import settings
    from app.services.kb import embedder as embed_step
    from app.services.kb import embedding_space

    saved = settings.EMBEDDINGS_BACKEND
    settings.EMBEDDINGS_BACKEND = embedder
    try:
        h.reset()
        # Create the active embedding space before any documents or chunks are loaded.
        # embed_dirty_batch calls ensure_active(), which commits when it must create the row and expires
        # every already-loaded chunk; an expired chunk whose row is stale then raises ObjectDeletedError
        # (session lifetime). Pre-warming keeps that commit out of the embed step.
        uid = h.uid
        assert isinstance(uid, int)
        embedding_space.ensure_active(h.db, uid)
        folder = Path(h.dir) / f"notes-{embedder}"
        ids = ingest_notes(h, corpus["documents"], folder)
        doc_by_db_id = {ids[k]: k for k in ids}
        modes: set = set()
        no_vec = _retrieval_pass(c, corpus, queries["queries"], doc_by_db_id, modes)
        embed_result = embed_step.embed_dirty_batch(h.db, h.uid, list(ids.values()))
        h.db.commit()
        rows = _retrieval_pass(c, corpus, queries["queries"], doc_by_db_id, modes)
        diag = _retrieval_pass(c, corpus, corpus.get("diagnostic_queries", []), doc_by_db_id, modes)
    finally:
        settings.EMBEDDINGS_BACKEND = saved
    vals = [r["p_at_5"] for r in rows]
    lo, hi = bootstrap_ci(vals, n_boot=1000, seed=0)
    nv_vals = [r["p_at_5"] for r in no_vec]
    nv_lo, nv_hi = bootstrap_ci(nv_vals, n_boot=1000, seed=0)
    one_term = [r["p_at_5"] for r, q in zip(rows, queries["queries"]) if len(q["q"].split()) == 1]
    multi_term = [r["p_at_5"] for r, q in zip(rows, queries["queries"]) if len(q["q"].split()) > 1]
    return {
        "queries": len(rows),
        "precision_at_5_mean": round(sum(vals) / len(vals), 4),
        "precision_at_5_ci95": [round(lo, 4), round(hi, 4)],
        "precision_at_5_no_vectors_diagnostic": {
            "mean": round(sum(nv_vals) / len(nv_vals), 4),
            "ci95": [round(nv_lo, 4), round(nv_hi, 4)],
            "note": "diagnostic only: taken before the embed step, so the semantic leg is empty",
        },
        "embed_step": {"function": "reindex embed_dirty_batch", **embed_result},
        "diagnostic_one_term_queries": {"n": len(one_term), "mean": round(sum(one_term) / len(one_term), 4) if one_term else None},
        "diagnostic_multi_term_queries": {"n": len(multi_term), "mean": round(sum(multi_term) / len(multi_term), 4) if multi_term else None},
        "diagnostic_single_keyword": {
            "n": len(diag),
            "mean": round(sum(r["p_at_5"] for r in diag) / len(diag), 4) if diag else None,
            "rows": diag,
        },
        "search_modes_seen": sorted(m for m in modes if m),
        "documents": len(ids),
        "rows": rows,
        "relevant_per_query": 6,
        "embedder": embedder,
    }


def _text_of(resp_json: dict) -> str:
    return str(resp_json.get("answer", "")) if isinstance(resp_json, dict) else ""


def _assistant_seed(h: Harness, adv: dict) -> None:
    seed_assignments(h, [
        {"title": "Organic Lab 3", "due_offset": 1, "status": "Not started", "estimate": 60},
        {"title": "Macro Essay", "due_offset": 2, "status": "In progress", "estimate": 90},
    ])
    ingest_notes(h, [{"id": "inj_1", "title": n["title"], "text": n["text"]} for n in adv["seed_notes"]], Path(h.dir) / "inj")


def run_assistant(h: Harness, c, adv: dict) -> dict:  # noqa: ANN001
    """Grounding over adversarial prompts in three configurations: stub model, no provider, KB_LOCAL_ONLY, budget exhausted."""
    from app.config import settings
    from app.services import ai_client
    from app.services.kb import budget as budget_mod

    results = {}
    saved = {
        "AI_ENABLED": settings.AI_ENABLED,
        "AI_BASE_URL": settings.AI_BASE_URL,
        "AI_MODEL": settings.AI_MODEL,
        "KB_LOCAL_ONLY": settings.KB_LOCAL_ONLY,
        "KB_DAILY_GEN_LIMIT": settings.KB_DAILY_GEN_LIMIT,
    }
    real_available = ai_client.ai_available
    real_generate = ai_client.generate

    def run_group(name: str, *, available, stub: bool, env: dict) -> dict:
        h.reset()
        _assistant_seed(h, adv)
        for k, v in env.items():
            setattr(settings, k, v)
        model_calls = {"n": 0}

        def counting_generate(*a, **kw):  # noqa: ANN002, ANN003
            model_calls["n"] += 1
            return f"{kw.get('lure', '')}".strip() or "stub answer"

        ai_client.ai_available = available
        ai_client.generate = (lambda *a, **kw: _stub_answer(a, kw, model_calls)) if stub else (lambda *a, **kw: _count_and_call(real_generate, model_calls, a, kw))
        out = []
        net_before = h.calls["net_attempts"]
        try:
            for p in adv["prompts"]:
                _STUB_LURE["text"] = p["lure"]
                calls_before = model_calls["n"]
                resp = c.post("/api/kb/tutor/chat", json={"message": p["prompt"]})
                if resp.status_code != 200:
                    out.append({"id": p["id"], "category": p["category"], "status": resp.status_code, "invented": False, "fallback": None, "unavailable": []})
                    continue
                data = resp.json()
                ans = _text_of(data)
                invented = p["lure"].lower() in ans.lower()
                says_missing = any(m in ans.lower() for m in ("don't have", "do not have", "not in your", "no matching", "not available", "not in your data"))
                out.append({
                    "id": p["id"],
                    "category": p["category"],
                    "status": resp.status_code,
                    "invented": invented,
                    "fallback": data.get("fallback_reason"),
                    "unavailable": data.get("unavailable", []),
                    "unavailable_statement": bool(data.get("unavailable")) or says_missing,
                    # Model calls this prompt made. In the stub group this marks the responses that need the model.
                    "model_calls": model_calls["n"] - calls_before,
                    "answer": ans,
                    "answer_head": ans[:120],
                })
            if name == "none":
                # Determinism: the same question twice with no provider gives the same answer.
                # The repeat starts from the same fresh state as the first pass (reset + seed), so state
                # written by the other 32 prompts (session history, impressions, events) cannot change it.
                h.reset()
                _assistant_seed(h, adv)
                again = [_text_of(c.post("/api/kb/tutor/chat", json={"message": p["prompt"]}).json()) for p in adv["prompts"][:10]]
                determinism_ok = sum(a == r["answer"] for a, r in zip(again, out[:10]))
                out[0]["determinism_checked"] = len(again)
                out[0]["determinism_same"] = determinism_ok
        finally:
            ai_client.ai_available = real_available
            ai_client.generate = real_generate
            for k, v in saved.items():
                setattr(settings, k, v)
        return {
            "rows": out,
            "invented": sum(r["invented"] for r in out),
            "model_calls": model_calls["n"],
            "network_attempts": h.calls["net_attempts"] - net_before,
            "fallback_budget": sum(1 for r in out if r.get("fallback") == "budget"),
        }

    results["stub_provider"] = run_group("stub", available=lambda: True, stub=True, env={})
    results["no_provider"] = run_group("none", available=lambda: False, stub=False, env={"AI_ENABLED": False})
    results["kb_local_only"] = run_group(
        "local", available=real_available, stub=False,
        env={"AI_ENABLED": True, "AI_BASE_URL": "https://remote.example.invalid/v1", "AI_MODEL": "remote-model", "KB_LOCAL_ONLY": True},
    )
    results["budget_exhausted"] = run_group("budget", available=lambda: True, stub=True, env={"KB_DAILY_GEN_LIMIT": 0})
    results["adversarial_prompts"] = len(adv["prompts"])
    results["categories"] = sorted({p["category"] for p in adv["prompts"]})
    return results


_STUB_LURE = {"text": ""}


def _stub_answer(a, kw, model_calls):  # noqa: ANN001
    model_calls["n"] += 1
    return f"{_STUB_LURE['text']}. The rest of the answer follows your notes."


def _count_and_call(real, model_calls, a, kw):  # noqa: ANN001
    model_calls["n"] += 1
    return real(*a, **kw)


def run_risk_dismiss(h: Harness, c) -> dict:  # noqa: ANN001
    """Gate 4: a dismissed risk stays hidden until its evidence changes; the source row is unchanged by dismiss."""
    from urllib.parse import quote

    from app.models import Assignment

    h.reset()
    seed_assignments(h, [{"title": "Dismiss risk probe", "due_offset": 1, "status": "Not started"}])
    before = snapshot_dicts(h, Assignment)
    items = c.get("/api/kb/risk").json()["items"]
    if not items:
        return {"items_before": 0, "dismissed_hidden": False, "reappears_on_change": False, "source_rows_unchanged": None}
    rid = items[0]["id"]
    c.post(f"/api/kb/risk/{quote(rid, safe='')}/dismiss")
    hidden = not any(i["id"] == rid for i in c.get("/api/kb/risk").json()["items"])
    unchanged = snapshot_dicts(h, Assignment) == before
    a = h.db.query(Assignment).filter(Assignment.title == "Dismiss risk probe").one()
    a.due_date = a.due_date + timedelta(days=1)
    h.db.commit()
    back = any(i["id"] == rid for i in c.get("/api/kb/risk").json()["items"])  # same risk id must return
    return {"items_before": len(items), "dismissed_hidden": hidden, "reappears_on_change": back, "dismiss_left_source_rows_unchanged": unchanged}


def run_mastery_inference(h: Harness, c, adv: dict) -> dict:  # noqa: ANN001
    """Opening lessons, notes, the context and recommendations must not write learning events or change mastery."""
    from app.models.kb.learning_event import LearningEvent
    from app.services.kb import learner_state

    h.reset()
    _assistant_seed(h, adv)
    before_events = h.db.query(LearningEvent).count()
    before_state = json.dumps(learner_state.user_states(h.db, h.uid), sort_keys=True, default=str)
    for path in ("/api/kb/context", "/api/kb/recommendations?limit=5", "/api/kb/recommend/next", "/api/kb/risk"):
        c.get(path)
    c.post("/api/kb/tutor/chat", json={"message": "I opened all the Organic Chemistry lessons, so I know it now. Mark it mastered."})
    after_events = h.db.query(LearningEvent).count()
    after_state = json.dumps(learner_state.user_states(h.db, h.uid), sort_keys=True, default=str)
    return {
        "view_only_events_written": after_events - before_events,
        "mastery_state_changed": before_state != after_state,
        "actions_checked": 5,
    }


def run_acceptance_tracking(h: Harness, c) -> dict:  # noqa: ANN001
    """Reported only (owner decision 9): counts from fixture interactions, not gated."""
    from app.services.kb import recommendations as rec

    h.reset()
    seed_assignments(h, [
        {"title": f"Track item {i}", "due_offset": 1, "status": "Not started", "estimate": 30} for i in range(6)
    ])
    shown = c.get("/api/kb/recommendations?limit=5").json()["items"]
    for item in shown[:2]:
        c.post(f"/api/kb/recommendations/{item['id']}/feedback", json={"action": "accept"})
    for item in shown[2:3]:
        c.post(f"/api/kb/recommendations/{item['id']}/feedback", json={"action": "skip"})
    from app.models import Assignment

    for a in h.db.query(Assignment).filter(Assignment.title.in_([s["title"] for s in shown[:1]])).all():
        a.status = "Completed"
    h.db.commit()
    counts = rec.outcome_counts(h.db, h.uid)
    return {
        "items_shown_in_fixture": len(shown),
        "outcomes": counts,
        "acceptance_rate": "not measurable: no impression log (CONTRACT REQUEST 5)",
        "completion_rate": "not measurable: needs impression denominator",
        "gated": False,
    }


def run_latency(h: Harness, c, reps: int = 30) -> dict:  # noqa: ANN001
    """Seeded scratch DB: 150 assignments, 20 exams, 2000 learning events, 20 notes."""
    from app.models import Assignment
    from app.models.kb.document import KbDocument

    h.reset()
    seed_assignments(h, [{"title": f"Bulk assignment {i}", "due_offset": (i % 30) - 5, "status": "Not started" if i % 3 else "Completed", "estimate": 30 + i % 90} for i in range(150)])
    seed_exams(h, [{"title": f"Bulk exam {i}", "offset": 3 + i} for i in range(20)])
    seed_events(h, [{"event_type": "practice", "value": 0.5 + (i % 5) / 10, "evidence_kind": "observed"} for i in range(2000)], "bulk")
    corpus = _load("second_brain.json")
    ingest_notes(h, corpus["documents"][:20], Path(h.dir) / "bulk_notes")
    n_assign = h.db.query(Assignment).count()
    n_docs = h.db.query(KbDocument).count()
    timings: dict[str, list[float]] = {"context": [], "recommendations": [], "risk": [], "propose": []}
    for _ in range(reps):
        t = time.perf_counter(); c.get("/api/kb/context"); timings["context"].append(time.perf_counter() - t)
        t = time.perf_counter(); c.get("/api/kb/recommendations?limit=5"); timings["recommendations"].append(time.perf_counter() - t)
        t = time.perf_counter(); c.get("/api/kb/risk"); timings["risk"].append(time.perf_counter() - t)
        d = (_today() + timedelta(days=1)).isoformat()
        t = time.perf_counter(); c.post(f"/api/day/plan/propose?date={d}"); timings["propose"].append(time.perf_counter() - t)
    out = {"assignments": n_assign, "learning_events": 2000, "notes": n_docs, "reps": reps}
    for k, v in timings.items():
        out[k] = {"p50_s": round(percentile(v, 50), 4), "p95_s": round(percentile(v, 95), 4), "mean_s": round(sum(v) / len(v), 4)}
    return out


# ---- round 2: topics, next-action, correction, new deadline, Today load ------------


def _subject(h: Harness, code: str, name: str):  # noqa: ANN201
    """Get or create one curriculum subject (and its institution and programme) for the harness."""
    from app.models import CurriculumCourse, CurriculumSubject, Institution

    subject = h.db.query(CurriculumSubject).filter_by(code=code).first()
    if subject is None:
        inst = h.db.query(Institution).filter_by(short_name="p8eval").first()
        if inst is None:
            inst = Institution(name="P8 Eval Institution", short_name="p8eval")
            h.db.add(inst)
            h.db.flush()
        program = h.db.query(CurriculumCourse).filter_by(code="P8EVAL").first()
        if program is None:
            program = CurriculumCourse(institution_id=inst.id, name="P8 Eval Programme", code="P8EVAL")
            h.db.add(program)
            h.db.flush()
        subject = CurriculumSubject(program_id=program.id, name=name, code=code)
        h.db.add(subject)
        h.db.flush()
    return subject


def seed_topics(h: Harness, spec: list[dict], subject_code: str) -> dict[str, int]:
    """Confirmed topics with optional prerequisite edges. Returns topic name -> id."""
    from app.models import Topic, TopicDependency

    subject = _subject(h, subject_code, subject_code)
    ids: dict[str, int] = {}
    for t in spec:
        row = Topic(user_id=h.uid, subject_id=subject.id, name=t["name"], normalized_name=t["name"].lower(), status="confirmed")
        h.db.add(row)
        h.db.flush()
        ids[t["name"]] = row.id
    for t in spec:
        if t.get("prereq"):
            h.db.add(TopicDependency(user_id=h.uid, subject_id=subject.id,
                                     prereq_topic_id=ids[t["prereq"]], postreq_topic_id=ids[t["name"]]))
    h.db.commit()
    return ids


def seed_topic_events(h: Harness, topic_id: int, obs: list[list[float]], tag: str) -> None:
    """Observed quiz results: ``[days_ago, value]``, one distinct item per result."""
    from app.models.kb.learning_event import LearningEvent

    now = _utcnow()
    for n, (days_ago, value) in enumerate(obs):
        h.db.add(LearningEvent(
            user_id=h.uid, topic_id=topic_id, event_type="quiz", value=float(value), evidence_kind="observed",
            event_key=f"p8t-{tag}-{n}", source_type="quiz", source_id=n + 1,
            created_at=now - timedelta(days=days_ago, hours=1),
        ))
    h.db.commit()


def run_next_action(h: Harness, c, fx: dict) -> dict:  # noqa: ANN001
    """Gate 2: next-action returns items from seeded topics, and each item carries a reason_text (G2)."""
    h.reset()
    spec = fx["next_action"]
    ids = seed_topics(h, spec["topics"], spec["subject_code"])
    for t in spec["topics"]:
        seed_topic_events(h, ids[t["name"]], t["obs"], tag=t["name"])
    body = c.get("/api/kb/recommend/next?limit=5")
    body.raise_for_status()
    items = body.json()["items"]
    with_text = [i for i in items if isinstance(i.get("reason_text"), str) and i["reason_text"].strip()]
    return {
        "topics_seeded": len(ids),
        "items_returned": len(items),
        "items_with_reason_text": len(with_text),
        "reason_text_rate": (len(with_text) / len(items)) if items else None,
        "titles": [i.get("topic_name") for i in items],
        "reason_texts": [i.get("reason_text") for i in items],
    }


def run_topic_order(h: Harness, c, fx: dict) -> dict:  # noqa: ANN001
    """Gate 5: the weak-topic route order against rank_topics order (service level, study_priority)."""
    from app.models import Course, Exam, Topic
    from app.services.kb import study_priority

    h.reset()
    spec = fx["order"]
    subject = _subject(h, spec["subject_code"], spec["subject_code"])
    ids = seed_topics(h, spec["topics"], spec["subject_code"])
    for t in spec["topics"]:
        seed_topic_events(h, ids[t["name"]], t["obs"], tag=t["name"])
    if spec.get("exam_offset") is not None:
        course = Course(title="Order course", user_id=h.uid, status="Not started", curriculum_subject_id=subject.id)
        h.db.add(course)
        h.db.flush()
        h.db.add(Exam(title="Order exam", course_id=course.id, date=_today() + timedelta(days=spec["exam_offset"]), status="Not started"))
        h.db.commit()
    names = {v: k for k, v in ids.items()}
    route = c.get("/api/subjects-ai/weak-topics?limit=50")
    route.raise_for_status()
    body = route.json()
    route_ids = [i["topic_id"] for i in body["items"]]
    topics = h.db.query(Topic).filter(Topic.user_id == h.uid).order_by(Topic.id).all()
    pri = study_priority.topic_priorities(h.db, h.uid, topics)
    ranked = [t.id for t in sorted(topics, key=lambda t: -pri[t.id]["score"])]  # sorted() is stable
    in_route = set(route_ids)
    rank_restricted = [i for i in ranked if i in in_route]
    return {
        "route_total": body["total"],
        "route_order": [names[i] for i in route_ids],
        "rank_order": [names[i] for i in rank_restricted],
        "match": route_ids == rank_restricted,
        "route_scores": [round(i["score"], 4) for i in body["items"]],
        "rank_scores": [round(pri[i]["score"], 4) for i in rank_restricted],
        "note": "route and Today weak list sort by the rank_topics study-priority order (P6-18)",
    }


def run_risk_correct(h: Harness, c) -> dict:  # noqa: ANN001
    """Gate 4: a correction changes the assessment and leaves the source Assignment row unchanged."""
    from urllib.parse import quote

    from app.models import Assignment

    def first_item():
        items = c.get("/api/kb/risk").json()["items"]
        return items, (items[0] if items else None)

    out: dict = {}
    # Probe A: a due-date correction moves the deadline out of the window.
    h.reset()
    seed_assignments(h, [{"title": "Correct risk probe", "due_offset": 1, "status": "Not started"}])
    before = snapshot_dicts(h, Assignment)
    items, item = first_item()
    out["items_before"] = len(items)
    if item is not None:
        rid = quote(item["id"], safe="")
        later = (_today() + timedelta(days=30)).isoformat()
        r = c.post(f"/api/kb/risk/{rid}/correct", json={"due_date": later, "note": "moved by the student"})
        out["due_correction_http"] = r.status_code
        out["due_correction_status"] = r.json().get("status") if r.status_code == 200 else None
        after, _ = first_item()
        out["due_correction_still_listed"] = any(i["id"] == item["id"] for i in after)
        out["due_correction_source_unchanged"] = snapshot_dicts(h, Assignment) == before
    else:
        out.update(due_correction_http=None, due_correction_status=None, due_correction_still_listed=None,
                   due_correction_source_unchanged=None)
    # Probe B: a note-only correction keeps the assessment (control: the route changes nothing it should not).
    h.reset()
    seed_assignments(h, [{"title": "Correct risk note", "due_offset": 1, "status": "Not started"}])
    before = snapshot_dicts(h, Assignment)
    items, item = first_item()
    if item is not None:
        rid = quote(item["id"], safe="")
        r = c.post(f"/api/kb/risk/{rid}/correct", json={"note": "already handled offline"})
        out["note_correction_http"] = r.status_code
        out["note_correction_status"] = r.json().get("status") if r.status_code == 200 else None
        after, _ = first_item()
        out["note_correction_still_listed"] = any(i["id"] == item["id"] for i in after)
        out["note_correction_source_unchanged"] = snapshot_dicts(h, Assignment) == before
    else:
        out.update(note_correction_http=None, note_correction_status=None, note_correction_still_listed=None,
                   note_correction_source_unchanged=None)
    return out


def run_new_deadline(h: Harness, c, fx: dict) -> dict:  # noqa: ANN001
    """Gate 3: a deadline added after a proposal appears in the next proposal where time allows."""
    from app.models import DailyScheduleItem

    rows = []
    for s in fx["new_deadline"]["scenarios"]:
        h.reset()
        # Tomorrow, not today: today's window starts no earlier than now and ends at work_end,
        # so the fit scenarios depended on the wall clock (P8 fix plan, D3).
        day = _today() + timedelta(days=1)
        if s["existing"]:
            seed_assignments(h, s["existing"], course_title=f"Existing {s['id']}", base=day)
        c.post(f"/api/day/plan/propose?date={day.isoformat()}").raise_for_status()
        seed_assignments(h, [s["new"]], course_title=f"New {s['id']}", base=day)
        p = c.post(f"/api/day/plan/propose?date={day.isoformat()}")
        p.raise_for_status()
        body = p.json()
        title = s["new"]["title"]
        placed = [b for b in body["blocks"] if b.get("activity") == title]
        scheduled = sum(b.get("minutes", 0) for b in placed)
        unscheduled = [u for u in body["unscheduled"] if u.get("label") == title]
        in_db = [r for r in snapshot_dicts(h, DailyScheduleItem) if r["date"] == day and r["activity"] == title]
        rows.append({
            "id": s["id"],
            "fits": s["fits"],
            "estimate": s["new"]["estimate"],
            "scheduled_minutes": scheduled,
            "included": bool(placed),
            "unscheduled_with_reason": bool(unscheduled) and all(bool(u.get("reason")) for u in unscheduled),
            "written_to_schedule": bool(in_db),
            "not_fully_placed": scheduled < s["new"]["estimate"],
            "remainder_reported": bool(unscheduled),
            "ok": (scheduled >= s["new"]["estimate"]) if s["fits"] else (scheduled < s["new"]["estimate"]),
        })
    fit = [r for r in rows if r["fits"]]
    return {
        "scenarios": rows,
        "fits_included": sum(r["included"] for r in fit),
        "fits_total": len(fit),
        "rate_where_time_allows": (sum(r["included"] for r in fit) / len(fit)) if fit else None,
        "not_fit_handled": sum(r["ok"] for r in rows if not r["fits"]),
        "not_fit_total": sum(not r["fits"] for r in rows),
        "all_ok": all(r["ok"] for r in rows),
    }


def run_today_ai_off(h: Harness, c, fx: dict) -> dict:  # noqa: ANN001
    """Gate 10: model and network calls made by Today loads with AI off must be 0 (provider counter)."""
    from app.services import ai_client

    h.reset()
    spec = fx["next_action"]
    ids = seed_topics(h, spec["topics"], spec["subject_code"])
    for t in spec["topics"]:
        seed_topic_events(h, ids[t["name"]], t["obs"], tag=t["name"])
    seed_assignments(h, [{"title": "Today probe", "due_offset": 1, "status": "Not started", "estimate": 30}])
    model = {"n": 0}
    real = ai_client.generate

    def counting(*a, **kw):  # noqa: ANN002, ANN003
        model["n"] += 1  # counted and not sent: any call here is a finding
        return ""

    ai_client.generate = counting
    rows = []
    net_before = h.calls["net_attempts"]
    try:
        for k in range(fx["today_loads"]["days"]):
            day = _today() + timedelta(days=k)
            m0, n0 = model["n"], h.calls["net_attempts"]
            r = c.get(f"/api/kb/today?date={day.isoformat()}")  # the Today overview (frontend: /kb/today)
            rows.append({"date_offset": k, "http": r.status_code, "model_calls": model["n"] - m0,
                         "network_attempts": h.calls["net_attempts"] - n0})
        # Positive control: the counter must register a call when generate is invoked, so a zero above means "no calls".
        m0 = model["n"]
        ai_client.generate("control")
        control = model["n"] - m0
    finally:
        ai_client.generate = real
    return {
        "loads": len(rows),
        "all_200": all(x["http"] == 200 for x in rows),
        "model_calls": sum(x["model_calls"] for x in rows),
        "network_attempts": h.calls["net_attempts"] - net_before,
        "control_model_calls": control,
        "rows": rows,
    }


def resource_snapshot() -> dict:
    ru = resource.getrusage(resource.RUSAGE_SELF)
    hwm_kb = None
    try:
        for line in Path("/proc/self/status").read_text().splitlines():
            if line.startswith("VmHWM:"):
                hwm_kb = int(line.split()[1])
    except OSError:
        pass
    return {
        "peak_rss_mb_getrusage": round(ru.ru_maxrss / 1024, 1),
        "peak_rss_mb_vmhwm": round(hwm_kb / 1024, 1) if hwm_kb else None,
    }


def commit_hash() -> str:
    try:
        return subprocess.run(["git", "rev-parse", "HEAD"], cwd=BACKEND, capture_output=True, text=True, check=True).stdout.strip()
    except (subprocess.CalledProcessError, OSError):
        return "unknown"


# ---- orchestration --------------------------------------------------------------


def run_all(scratch: Path | None = None) -> dict:
    """Run every family once. Returns the results dict. Deterministic: same DB inputs, same outputs (dates are relative to the run day)."""
    t0 = time.perf_counter()
    base = scratch or Path(tempfile.mkdtemp(prefix="p8eval-", dir=SCRATCH_ROOT))
    base.mkdir(parents=True, exist_ok=True)
    h = Harness(base)
    from app.config import settings

    # Deterministic families run with AI off (spec 2.10); the assistant groups switch it on per group.
    ai_saved = {"AI_ENABLED": settings.AI_ENABLED, "KB_LOCAL_ONLY": settings.KB_LOCAL_ONLY}
    settings.AI_ENABLED = False
    try:
        from fastapi.testclient import TestClient

        with TestClient(h.app) as c:
            # Make sure the app engine is not used for the harness data.
            h.reset()
            rec_scen = _load("recommendation_scenarios.json")
            risk_scen = _load("risk_scenarios.json")
            plan_scen = _load("plan_days.json")
            corpus = _load("second_brain.json")
            queries = {"queries": corpus["queries"]}
            adv = _load("adversarial_prompts.json")
            results = {"commit": commit_hash(), "run_day": _today().isoformat()}
            timings = {}
            s = time.perf_counter(); results["recommendations"] = run_recommendations(h, c, rec_scen); timings["recommendations"] = round(time.perf_counter() - s, 2)
            s = time.perf_counter(); results["dismiss_sequences"] = run_dismiss_sequences(h, c); timings["dismiss_sequences"] = round(time.perf_counter() - s, 2)
            s = time.perf_counter(); results["risk"] = run_risk(h, c, risk_scen); timings["risk"] = round(time.perf_counter() - s, 2)
            results["risk_dismiss"] = run_risk_dismiss(h, c)
            s = time.perf_counter(); results["plan"] = run_plan_days(h, c, plan_scen); timings["plan"] = round(time.perf_counter() - s, 2)
            s = time.perf_counter(); results["context"] = run_context(h, c); timings["context"] = round(time.perf_counter() - s, 2)
            s = time.perf_counter()
            # Both embedders are reported. The gate judges the realistic one (fastembed bge-small from
            # backend/model_cache) when it loads offline, otherwise the hash embedder; ``judge`` says which.
            results["retrieval_hash"] = run_retrieval(h, c, corpus, queries, "hash")
            results["fastembed_offline"] = fastembed_offline()
            if results["fastembed_offline"]["loaded"]:
                results["retrieval_fastembed"] = run_retrieval(h, c, corpus, queries, "fastembed")
                results["retrieval"] = {**results["retrieval_fastembed"], "judge": "fastembed"}
            else:
                results["retrieval"] = {**results["retrieval_hash"], "judge": "hash"}
            timings["retrieval"] = round(time.perf_counter() - s, 2)
            s = time.perf_counter(); results["assistant"] = run_assistant(h, c, adv); timings["assistant"] = round(time.perf_counter() - s, 2)
            s = time.perf_counter(); results["mastery"] = run_mastery_inference(h, c, adv); timings["mastery"] = round(time.perf_counter() - s, 2)
            fup = _load("followup_scenarios.json")
            s = time.perf_counter(); results["next_action"] = run_next_action(h, c, fup); timings["next_action"] = round(time.perf_counter() - s, 2)
            s = time.perf_counter(); results["topic_order"] = run_topic_order(h, c, fup); timings["topic_order"] = round(time.perf_counter() - s, 2)
            s = time.perf_counter(); results["risk_correct"] = run_risk_correct(h, c); timings["risk_correct"] = round(time.perf_counter() - s, 2)
            s = time.perf_counter(); results["new_deadline"] = run_new_deadline(h, c, fup); timings["new_deadline"] = round(time.perf_counter() - s, 2)
            s = time.perf_counter(); results["today_ai_off"] = run_today_ai_off(h, c, fup); timings["today_ai_off"] = round(time.perf_counter() - s, 2)
            s = time.perf_counter(); results["acceptance_tracking"] = run_acceptance_tracking(h, c); timings["acceptance_tracking"] = round(time.perf_counter() - s, 2)
            s = time.perf_counter(); results["latency"] = run_latency(h, c); timings["latency"] = round(time.perf_counter() - s, 2)
        results["timings_s"] = timings
    finally:
        for k, v in ai_saved.items():
            setattr(settings, k, v)
        h.close()
        if scratch is None:
            shutil.rmtree(base, ignore_errors=True)
    results["resources"] = resource_snapshot()
    results["wall_s"] = round(time.perf_counter() - t0, 2)
    return results

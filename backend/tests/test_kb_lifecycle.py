"""Automatic index lifecycle (Phase 2, milestone 2).

After a note is ingested or edited, its tags, concepts and graph links are
refreshed by a background job without a manual reindex. These tests pin down:

- the refresh happens, and removes the edges of links that left the note;
- it makes no model call unless that is switched on;
- jobs do not pile up, and a job that was already picked up is left alone;
- a failed or interrupted refresh loses nothing and finishes on the next run;
- edges the user made are never relabelled or removed.

Jobs run inline under pytest (``jobs.sync_mode``), so a scan returns with its
refresh already done.
"""

from __future__ import annotations

import json

import pytest
from sqlalchemy.orm import Session

from app.config import settings
from app.models import (
    KbConcept,
    KbDocument,
    KbDocumentTag,
    KbEdge,
    KbJob,
    KbSource,
    KbTag,
    User,
)
from app.services.kb import concepts, graph, jobs, lifecycle, tagger
from app.services.kb.jobs import AUTO_REFRESH_KEY
from app.services.kb.scanner import scan_and_ingest


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #


def _user(db: Session, username: str = "lifecycle-user") -> User:
    user = db.query(User).filter(User.username == username).first()
    if user is None:
        user = User(name=username, username=username, email=f"{username}@test.com", role="student")
        db.add(user)
        db.commit()
        db.refresh(user)
    return user


def _source(db: Session, user_id: int, root) -> KbSource:
    src = KbSource(
        user_id=user_id, name="notes", source_type="vault_folder", root_path=str(root), enabled=True
    )
    db.add(src)
    db.commit()
    db.refresh(src)
    return src


def _vault(tmp_path, files: dict[str, str]):
    for rel, text in files.items():
        target = tmp_path / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
    return tmp_path


def _doc(db: Session, source_id: int, path_rel: str) -> KbDocument:
    db.expire_all()
    doc = (
        db.query(KbDocument)
        .filter(KbDocument.source_id == source_id, KbDocument.path_rel == path_rel)
        .first()
    )
    assert doc is not None, path_rel
    return doc


def _edges(db: Session, user_id: int, relations=("WIKILINK", "BACKLINK", "RELATED")) -> set:
    """{(source path, relation, target path, provenance)} for document edges."""
    db.expire_all()
    paths = dict(db.query(KbDocument.id, KbDocument.path_rel).filter(KbDocument.user_id == user_id))
    return {
        (paths[e.source_document_id], e.relation, paths[e.target_document_id], e.provenance)
        for e in db.query(KbEdge).filter(
            KbEdge.user_id == user_id,
            KbEdge.relation.in_(relations),
            KbEdge.target_document_id.is_not(None),
        )
    }


def _auto_jobs(db: Session, user_id: int) -> list[KbJob]:
    db.expire_all()
    return (
        db.query(KbJob)
        .filter(KbJob.user_id == user_id, KbJob.dedup_key == AUTO_REFRESH_KEY)
        .order_by(KbJob.id)
        .all()
    )


def _rule_tags(db: Session, doc_id: int) -> set[str]:
    return {
        name
        for (name,) in db.query(KbTag.name)
        .join(KbDocumentTag, KbDocumentTag.tag_id == KbTag.id)
        .filter(KbDocumentTag.document_id == doc_id, KbDocumentTag.provenance == "rule")
    }


ALPHA = "# Alpha\n\nRouting notes. #networks\n\nSee [[beta]] and [[gamma]].\n"
BETA = "# Beta\n\nSwitching and bridging between segments of a local network.\n"
GAMMA = "# Gamma\n\nSubnetting divides an address block into smaller ranges.\n"
FILES = {"alpha.md": ALPHA, "beta.md": BETA, "gamma.md": GAMMA}


@pytest.fixture
def vault(db_session, tmp_path):
    """A scanned three-note vault: alpha links to beta and gamma."""
    uid = _user(db_session).id
    src = _source(db_session, uid, _vault(tmp_path, FILES))
    scan_and_ingest(db_session, src.id)
    return uid, src, tmp_path


@pytest.fixture
def no_refresh(monkeypatch):
    """Leave documents dirty after a scan, as if no refresh had been scheduled."""
    monkeypatch.setattr(settings, "KB_AUTO_REFRESH", False)
    return lambda: monkeypatch.setattr(settings, "KB_AUTO_REFRESH", True)


# --------------------------------------------------------------------------- #
# The refresh happens
# --------------------------------------------------------------------------- #


class TestRefreshAfterIngest:
    def test_scan_refreshes_tags_and_links_without_a_manual_reindex(self, db_session, vault):
        uid, src, _ = vault

        alpha = _doc(db_session, src.id, "alpha.md")
        assert alpha.tags_dirty is False and alpha.graph_dirty is False
        assert "networks" in _rule_tags(db_session, alpha.id)
        assert _edges(db_session, uid, ("WIKILINK", "BACKLINK")) == {
            ("alpha.md", "WIKILINK", "beta.md", "rule"),
            ("beta.md", "BACKLINK", "alpha.md", "rule"),
            ("alpha.md", "WIKILINK", "gamma.md", "rule"),
            ("gamma.md", "BACKLINK", "alpha.md", "rule"),
        }

    def test_the_work_is_recorded_as_one_finished_automatic_job(self, db_session, vault):
        uid, _, _ = vault

        auto = _auto_jobs(db_session, uid)

        assert len(auto) == 1
        job = auto[0]
        assert (job.job_type, job.status, job.total_items) == ("reindex", "done", 3)
        summary = json.loads(job.summary_json)
        assert summary["automatic"] is True and summary["discovery"] is False
        assert summary["documents"] == 3 and summary["failures"] == 0
        # Three notes are below the threshold for the whole-vault passes.
        assert summary["vault_passes"] == "skipped"

    def test_editing_a_note_removes_the_edges_of_links_it_no_longer_has(self, db_session, vault):
        uid, src, root = vault

        (root / "alpha.md").write_text("# Alpha\n\nRouting notes. #networks\n\nSee [[beta]] only.\n")
        scan_and_ingest(db_session, src.id)

        assert _edges(db_session, uid, ("WIKILINK", "BACKLINK")) == {
            ("alpha.md", "WIKILINK", "beta.md", "rule"),
            ("beta.md", "BACKLINK", "alpha.md", "rule"),
        }
        alpha = _doc(db_session, src.id, "alpha.md")
        assert alpha.graph_dirty is False and alpha.tags_dirty is False

    def test_an_unchanged_vault_schedules_nothing(self, db_session, vault):
        uid, src, _ = vault

        summary = scan_and_ingest(db_session, src.id)

        assert "refresh_job_id" not in summary
        assert len(_auto_jobs(db_session, uid)) == 1

    def test_upload_is_refreshed_too(self, client, db_session):
        resp = client.post(
            "/api/kb/documents/upload",
            files={"file": ("up.md", b"# Upload\n\nA note about caching. #performance\n", "text/markdown")},
        )

        assert resp.status_code == 201, resp.text
        doc = resp.json()["document"]
        assert doc["tags_dirty"] is False and doc["graph_dirty"] is False
        assert "performance" in _rule_tags(db_session, doc["id"])

    def test_switching_it_off_leaves_the_stages_for_a_manual_reindex(
        self, db_session, tmp_path, no_refresh
    ):
        uid = _user(db_session).id
        src = _source(db_session, uid, _vault(tmp_path, FILES))

        scan_and_ingest(db_session, src.id)

        alpha = _doc(db_session, src.id, "alpha.md")
        assert alpha.tags_dirty is True and alpha.graph_dirty is True
        assert alpha.embedding_dirty is False  # embedding is not part of this switch
        assert _auto_jobs(db_session, uid) == []

    def test_a_large_refresh_runs_the_whole_vault_passes(self, db_session, tmp_path, monkeypatch):
        monkeypatch.setattr(settings, "KB_AUTO_REFRESH_GLOBAL_THRESHOLD", 3)
        uid = _user(db_session).id
        src = _source(db_session, uid, _vault(tmp_path, FILES))

        scan_and_ingest(db_session, src.id)

        summary = json.loads(_auto_jobs(db_session, uid)[0].summary_json)
        assert "vault_passes" not in summary and "neardup_pairs" in summary


# --------------------------------------------------------------------------- #
# No model calls unless asked
# --------------------------------------------------------------------------- #


class TestModelCalls:
    @pytest.fixture
    def model(self, monkeypatch):
        """An "available" LLM that counts how often it is asked."""
        calls: list[str] = []

        def generate(prompt, **_kwargs):
            calls.append(prompt)
            return []

        for module in (tagger, concepts):
            monkeypatch.setattr(module, "ai_available", lambda: True)
            monkeypatch.setattr(module, "generate_json", generate)
        return calls

    def test_automatic_refresh_makes_no_model_call(self, db_session, tmp_path, model):
        uid = _user(db_session).id
        src = _source(db_session, uid, _vault(tmp_path, FILES))

        scan_and_ingest(db_session, src.id)

        assert model == []
        alpha = _doc(db_session, src.id, "alpha.md")
        assert alpha.tags_dirty is False and alpha.graph_dirty is False

    def test_automatic_refresh_guesses_no_concepts_or_tag_suggestions(self, db_session, vault):
        """With no LLM configured, a manual reindex falls back to TF-IDF guesses.
        An automatic refresh must not: it would turn headings into concepts
        and fill every note with suggested tags nobody asked for."""
        uid, _, _ = vault

        assert db_session.query(KbConcept).filter(KbConcept.user_id == uid).count() == 0
        assert (
            db_session.query(KbDocumentTag)
            .filter(KbDocumentTag.user_id == uid, KbDocumentTag.provenance != "rule")
            .count()
            == 0
        )

    def test_it_links_mentions_of_concepts_that_already_exist(self, db_session, vault):
        uid, src, root = vault
        concept = KbConcept(user_id=uid, canonical_name="subnetting")
        db_session.add(concept)
        db_session.commit()

        (root / "beta.md").write_text("# Beta\n\nSwitching, and a word on subnetting.\n")
        scan_and_ingest(db_session, src.id)

        beta = _doc(db_session, src.id, "beta.md")
        mention = (
            db_session.query(KbEdge)
            .filter(KbEdge.source_document_id == beta.id, KbEdge.relation == "MENTIONS")
            .one()
        )
        assert mention.target_concept_id == concept.id

    def test_it_uses_the_model_when_switched_on(self, db_session, tmp_path, model, monkeypatch):
        monkeypatch.setattr(settings, "KB_AUTO_REFRESH_LLM", True)
        uid = _user(db_session).id
        src = _source(db_session, uid, _vault(tmp_path, FILES))

        scan_and_ingest(db_session, src.id)

        assert len(model) >= 1
        assert json.loads(_auto_jobs(db_session, uid)[0].summary_json)["discovery"] is True

    def test_a_manual_reindex_still_uses_the_model(self, db_session, tmp_path, model, no_refresh):
        uid = _user(db_session).id
        src = _source(db_session, uid, _vault(tmp_path, FILES))
        scan_and_ingest(db_session, src.id)
        alpha = _doc(db_session, src.id, "alpha.md")
        assert model == []

        jobs.submit_reindex_job(db_session, uid, document_ids=[alpha.id])

        assert len(model) >= 1


# --------------------------------------------------------------------------- #
# Deduplication
# --------------------------------------------------------------------------- #


class TestDeduplication:
    @pytest.fixture
    def dirty(self, db_session, tmp_path, no_refresh, monkeypatch):
        """Three dirty documents, automatic refresh on, and a dispatcher that
        only records, so jobs stay in the state the test puts them in."""
        uid = _user(db_session).id
        src = _source(db_session, uid, _vault(tmp_path, FILES))
        scan_and_ingest(db_session, src.id)
        no_refresh()  # back on
        dispatched: list[int] = []
        monkeypatch.setattr(jobs, "_dispatch", lambda job, *a, **k: dispatched.append(job.id))
        ids = {p: _doc(db_session, src.id, p).id for p in FILES}
        return uid, ids, dispatched

    def _job(self, db, uid, status, ids):
        job = KbJob(
            user_id=uid,
            job_type="reindex",
            status=status,
            ref_type="documents",
            ref_ids_json=json.dumps(ids),
            total_items=len(ids),
            dedup_key=AUTO_REFRESH_KEY,
        )
        db.add(job)
        db.commit()
        db.refresh(job)
        return job

    def test_a_queued_job_absorbs_new_documents(self, db_session, dirty):
        uid, ids, dispatched = dirty
        queued = self._job(db_session, uid, "queued", [ids["alpha.md"]])

        first = lifecycle.schedule_refresh(db_session, uid, [ids["beta.md"]])
        second = lifecycle.schedule_refresh(db_session, uid, [ids["gamma.md"], ids["beta.md"]])

        assert first.id == second.id == queued.id
        assert dispatched == []  # it is already waiting for a worker
        auto = _auto_jobs(db_session, uid)
        assert len(auto) == 1
        assert json.loads(auto[0].ref_ids_json) == sorted(ids.values())
        assert auto[0].total_items == 3

    def test_a_job_that_has_started_is_left_alone(self, db_session, dirty):
        uid, ids, dispatched = dirty
        running = self._job(db_session, uid, "running", [ids["alpha.md"]])

        follow_up = lifecycle.schedule_refresh(db_session, uid, [ids["beta.md"]])

        assert follow_up.id != running.id and dispatched == [follow_up.id]
        db_session.refresh(running)
        assert json.loads(running.ref_ids_json) == [ids["alpha.md"]]
        assert json.loads(follow_up.ref_ids_json) == [ids["beta.md"]]

    def test_only_one_follow_up_is_queued_behind_a_running_job(self, db_session, dirty):
        uid, ids, _ = dirty
        self._job(db_session, uid, "running", [ids["alpha.md"]])

        first = lifecycle.schedule_refresh(db_session, uid, [ids["beta.md"]])
        second = lifecycle.schedule_refresh(db_session, uid, [ids["gamma.md"]])

        assert first.id == second.id
        assert len(_auto_jobs(db_session, uid)) == 2  # the running one and one follow-up

    def test_clean_deleted_and_failed_documents_are_not_scheduled(self, db_session, dirty):
        uid, ids, dispatched = dirty
        docs = {p: db_session.get(KbDocument, i) for p, i in ids.items()}
        docs["alpha.md"].tags_dirty = docs["alpha.md"].graph_dirty = False
        docs["beta.md"].status = "deleted"
        docs["gamma.md"].status = "failed"
        db_session.commit()

        assert lifecycle.pending_document_ids(db_session, uid) == []
        assert lifecycle.schedule_refresh(db_session, uid) is None
        assert dispatched == [] and _auto_jobs(db_session, uid) == []

    def test_a_manual_reindex_job_is_never_merged_into(self, db_session, dirty):
        uid, ids, _ = dirty
        manual = KbJob(
            user_id=uid, job_type="reindex", status="queued", ref_type="documents",
            ref_ids_json=json.dumps([ids["alpha.md"]]), total_items=1,
        )
        db_session.add(manual)
        db_session.commit()

        job = lifecycle.schedule_refresh(db_session, uid, [ids["beta.md"]])

        db_session.refresh(manual)
        assert job.id != manual.id and json.loads(manual.ref_ids_json) == [ids["alpha.md"]]


# --------------------------------------------------------------------------- #
# Failure and recovery
# --------------------------------------------------------------------------- #


class TestRecovery:
    def test_a_failed_refresh_keeps_the_old_edges_and_finishes_on_the_next_run(
        self, db_session, vault, monkeypatch
    ):
        uid, src, root = vault
        before = _edges(db_session, uid, ("WIKILINK", "BACKLINK"))
        assert len(before) == 4

        # The graph stage fails after it has written the new link and pruned
        # the old ones, but before it commits.
        def boom(*_a, **_k):
            raise RuntimeError("graph stage interrupted")

        monkeypatch.setattr(graph, "link_mentions_edges", boom)
        (root / "alpha.md").write_text("# Alpha\n\nNow it only mentions [[gamma]].\n")
        scan_and_ingest(db_session, src.id)

        alpha = _doc(db_session, src.id, "alpha.md")
        assert alpha.graph_dirty is True  # still owed
        assert _edges(db_session, uid, ("WIKILINK", "BACKLINK")) == before  # nothing lost
        failed = _auto_jobs(db_session, uid)[-1]
        assert json.loads(failed.summary_json)["failures"] == 1

        monkeypatch.undo()
        job = lifecycle.schedule_refresh(db_session, uid)

        assert job is not None and job.status == "done"
        assert _doc(db_session, src.id, "alpha.md").graph_dirty is False
        assert _edges(db_session, uid, ("WIKILINK", "BACKLINK")) == {
            ("alpha.md", "WIKILINK", "gamma.md", "rule"),
            ("gamma.md", "BACKLINK", "alpha.md", "rule"),
        }

    def test_an_interrupted_job_finishes_when_it_is_run_again(
        self, db_session, tmp_path, no_refresh
    ):
        uid = _user(db_session).id
        src = _source(db_session, uid, _vault(tmp_path, FILES))
        scan_and_ingest(db_session, src.id)
        no_refresh()
        ids = [_doc(db_session, src.id, p).id for p in FILES]
        # Half done when the process died: beta was finished, the rest not.
        beta = _doc(db_session, src.id, "beta.md")
        beta.tags_dirty = beta.graph_dirty = False
        job = KbJob(
            user_id=uid, job_type="reindex", status="interrupted", ref_type="documents",
            ref_ids_json=json.dumps(ids), total_items=3, processed_items=1,
            dedup_key=AUTO_REFRESH_KEY,
        )
        db_session.add(job)
        db_session.commit()

        jobs._run_inline(db_session, job.id)

        db_session.refresh(job)
        assert job.status == "done" and job.processed_items == 3
        assert lifecycle.pending_document_ids(db_session, uid) == []
        assert ("alpha.md", "WIKILINK", "beta.md", "rule") in _edges(db_session, uid)

        # A finished job is never executed twice.
        jobs._run_inline(db_session, job.id)
        db_session.refresh(job)
        assert job.status == "done"

    def test_startup_catch_up_schedules_documents_no_job_covers(
        self, db_session, tmp_path, no_refresh
    ):
        uid = _user(db_session).id
        src = _source(db_session, uid, _vault(tmp_path, FILES))
        scan_and_ingest(db_session, src.id)
        assert len(lifecycle.pending_document_ids(db_session, uid)) == 3
        assert lifecycle.schedule_pending(lambda: db_session) == 0  # off: nothing happens
        no_refresh()

        scheduled = lifecycle.schedule_pending(lambda: db_session)

        assert scheduled == 1
        assert lifecycle.pending_document_ids(db_session, uid) == []
        assert [j.status for j in _auto_jobs(db_session, uid)] == ["done"]
        assert lifecycle.schedule_pending(lambda: db_session) == 0  # nothing left

    def test_a_scheduling_failure_does_not_fail_the_scan(self, db_session, tmp_path, monkeypatch):
        def boom(*_a, **_k):
            raise RuntimeError("queue unavailable")

        monkeypatch.setattr(lifecycle, "schedule_refresh", boom)
        uid = _user(db_session).id
        src = _source(db_session, uid, _vault(tmp_path, FILES))

        summary = scan_and_ingest(db_session, src.id)

        assert summary["ingested"] == 3 and summary["embedded"] >= 3
        assert len(lifecycle.pending_document_ids(db_session, uid)) == 3  # still flagged


# --------------------------------------------------------------------------- #
# The user's own edges
# --------------------------------------------------------------------------- #


class TestManualEdges:
    def _manual(self, db, uid, source_id, target_id, relation):
        edge = KbEdge(
            user_id=uid, source_document_id=source_id, target_document_id=target_id,
            relation=relation, weight=1.0, provenance="manual", target_type="document",
        )
        db.add(edge)
        db.commit()
        return edge

    def test_a_refresh_never_removes_or_relabels_them(self, db_session, vault):
        uid, src, root = vault
        alpha, beta, gamma = (_doc(db_session, src.id, p) for p in FILES)
        # The user linked beta → alpha as a wikilink and alpha → gamma as related;
        # neither link is written in the notes.
        self._manual(db_session, uid, beta.id, alpha.id, "WIKILINK")
        self._manual(db_session, uid, alpha.id, gamma.id, "RELATED")

        (root / "alpha.md").write_text("# Alpha\n\nNo links here any more.\n")
        (root / "beta.md").write_text("# Beta\n\nRewritten, still without links.\n")
        scan_and_ingest(db_session, src.id)

        assert _edges(db_session, uid) == {
            ("beta.md", "WIKILINK", "alpha.md", "manual"),
            ("alpha.md", "RELATED", "gamma.md", "manual"),
        }

    def test_writing_the_same_link_in_the_note_keeps_it_manual(self, db_session, vault):
        uid, src, root = vault
        alpha, beta, _ = (_doc(db_session, src.id, p) for p in FILES)
        self._manual(db_session, uid, beta.id, alpha.id, "WIKILINK")

        (root / "beta.md").write_text("# Beta\n\nSwitching. See [[alpha]].\n")
        scan_and_ingest(db_session, src.id)
        assert ("beta.md", "WIKILINK", "alpha.md", "manual") in _edges(db_session, uid)

        # And taking the written link out again does not take the user's edge with it.
        (root / "beta.md").write_text("# Beta\n\nSwitching, with no link.\n")
        scan_and_ingest(db_session, src.id)
        assert ("beta.md", "WIKILINK", "alpha.md", "manual") in _edges(db_session, uid)


# --------------------------------------------------------------------------- #
# Resolving wikilinks
# --------------------------------------------------------------------------- #


class TestWikilinkTargets:
    def test_matches_by_path_then_title_and_skips_self_and_missing(self, db_session, tmp_path):
        uid = _user(db_session).id
        files = {
            "hub.md": "# Hub\n\n[[sub/Deep Note]] [[SECOND TITLE]] [[hub]] [[nowhere]] [[second title]]\n",
            "sub/Deep Note.md": "# Deep\n\nBody of the deep note.\n",
            "other.md": "# Other\n\nBody of the other note.\n",
        }
        src = _source(db_session, uid, _vault(tmp_path, files))
        scan_and_ingest(db_session, src.id)
        hub = _doc(db_session, src.id, "hub.md")
        deep = _doc(db_session, src.id, "sub/Deep Note.md")
        other = _doc(db_session, src.id, "other.md")
        other.title = "Second Title"
        db_session.commit()

        assert graph.wikilink_targets(db_session, uid, hub) == [deep.id, other.id]

    def test_a_note_with_no_text_keeps_its_edges(self, db_session, vault):
        uid, src, _ = vault
        alpha = _doc(db_session, src.id, "alpha.md")
        alpha.extracted_text = ""
        db_session.commit()

        assert graph.build_wikilink_edges(db_session, uid, alpha, prune=True) == []
        db_session.commit()

        assert len(_edges(db_session, uid, ("WIKILINK", "BACKLINK"))) == 4

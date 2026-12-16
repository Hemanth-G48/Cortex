"""Synthetic retrieval-evaluation corpus and hermetic harness (RETRIEVAL_EVALUATION RE-1..RE-12).

Module under test: ``app.services.kb.eval_harness`` (corpus verification, labels,
hermetic run) and ``app.services.kb.eval_metrics`` (metric definitions). Existing
coverage: ``test_kb_eval.py`` (legacy metrics and golden set) and
``test_kb_eval_graded.py`` (graded harness on a monkeypatched search). Nothing
else covers the checked-in corpus. The full 160-query run is not part of the
suite; run it with ``python -m app.services.kb.eval_harness --out <file>``.
"""
from __future__ import annotations

import shutil
from collections import Counter

import pytest

import app.database as app_db
from app.config import settings
from app.services.kb import eval_harness as h
from app.services.kb import eval_metrics as m
from app.services.kb import jobs as kb_jobs

CATEGORIES = [
    "factual", "paraphrase", "abbreviation_synonym", "natural_question",
    "multi_doc", "ambiguous", "typo", "off_topic",
]


class TestMetricDefinitions:
    def test_precision_divides_by_k_not_result_count(self):
        # Two results returned for k=5: precision@5 is 1/5, not 1/2 (RE-6).
        assert m.precision_at_k([10, 11], {10}, k=5) == pytest.approx(0.2)

    def test_precision_without_k_uses_list_length(self):
        assert m.precision_at_k([10, 11], {10}) == pytest.approx(0.5)

    def test_hit_rate_at_k(self):
        assert m.hit_at_k([1, 2, 3], {3}, k=3) == 1.0
        assert m.hit_at_k([1, 2, 3], {3}, k=2) == 0.0
        assert m.hit_at_k([], {3}, k=5) == 0.0

    def test_bootstrap_ci_is_seeded_and_brackets_the_mean(self):
        values = [1.0, 0.0, 1.0, 1.0, 0.0, 1.0, 1.0, 0.0]
        first = m.bootstrap_ci(values, n_boot=500)
        assert first == m.bootstrap_ci(values, n_boot=500)
        assert first[0] <= sum(values) / len(values) <= first[1]
        assert m.bootstrap_ci([]) == (0.0, 0.0)


class TestCorpusAndQueries:
    def test_manifest_matches_vault_files(self):
        man = h.verify_corpus()
        assert len(man["files"]) >= 60
        assert len(man["sha256"]) == 64

    def test_tampered_note_is_rejected(self, tmp_path):
        dst = tmp_path / "corpus"
        shutil.copytree(h.CORPUS_DIR, dst)
        (dst / "vault" / "ml" / "overfitting.md").write_text("edited", encoding="utf-8")
        with pytest.raises(ValueError, match="changed since"):
            h.verify_corpus(dst)

    def test_key_sentences_appear_exactly_once_in_their_note(self):
        man = h.verify_corpus()
        for f in man["files"]:
            if not f["key_passage"]:
                continue
            text = (h.CORPUS_DIR / "vault" / f["path_rel"]).read_text(encoding="utf-8")
            assert text.count(f["key_passage"]) == 1, f["path_rel"]

    def test_query_set_meets_the_mission_counts(self):
        ds = h.load_corpus_queries()
        counts = Counter(q["category"] for q in ds["queries"])
        assert len(ds["queries"]) >= 150
        for cat in CATEGORIES:
            assert counts[cat] >= 20, cat
        assert len({q["id"] for q in ds["queries"]}) == len(ds["queries"])

    def test_labels_reference_real_notes_and_abstention_is_consistent(self):
        man = h.verify_corpus()
        files = {f["path_rel"]: f for f in man["files"]}
        for q in h.load_corpus_queries()["queries"]:
            assert q["expect_abstain"] == (q["category"] == "off_topic"), q["id"]
            if q["expect_abstain"]:
                assert q["relevant"] == [], q["id"]
                continue
            assert q["relevant"], q["id"]
            for r in q["relevant"]:
                assert r["path_rel"] in files, (q["id"], r["path_rel"])
                assert files[r["path_rel"]]["key_passage"], (q["id"], r["path_rel"])


class TestHermeticRun:
    def test_small_run_end_to_end_leaves_global_state_alone(self):
        before_jobs = settings.KB_JOBS_SYNC
        before_session = app_db.SessionLocal
        before_jobs_session = kb_jobs.SessionLocal

        out = h.run_hermetic_eval(repeats=2, max_queries=10, chunk_variants=())

        assert set(out["configs"]) == {name for name, *_ in h.HERMETIC_CONFIGS}
        assert out["corpus"]["queries"] == 10
        assert out["chunk_variants"] == {}
        for name, cfg in out["configs"].items():
            assert cfg["deterministic_across_repeats"] is True, name
            assert 0.0 <= cfg["metrics"]["recall@10"] <= 1.0, name
            assert len(cfg["latency"]["p50_ms_per_repeat"]) == 2, name
        first = out["configs"]["run_pipeline/hybrid"]["per_query"][0]
        assert all(p is None or p.endswith(".md") for p in first["top_docs"])
        # The run must restore every setting and session it redirected.
        assert settings.KB_JOBS_SYNC == before_jobs
        assert app_db.SessionLocal is before_session
        assert kb_jobs.SessionLocal is before_jobs_session


class TestEnvironmentPin:
    def test_eval_config_records_versions(self):
        import platform
        import sqlite3

        import numpy

        out = h.run_hermetic_eval(repeats=1, max_queries=5, chunk_variants=())
        env = out["config"]["environment"]
        assert env["python"] == platform.python_version()
        assert env["numpy"] == numpy.__version__
        assert env["sqlite"] == sqlite3.sqlite_version
        for key in ("fastembed", "onnxruntime"):
            assert key in env
            assert env[key] is None or isinstance(env[key], str)

    def test_eval_rerun_is_identical(self):
        def stable(out):
            # Latency and wall time are the only fields allowed to vary between runs.
            return {n: {k: v for k, v in cfg.items() if k != "latency"} for n, cfg in out["configs"].items()}

        first = h.run_hermetic_eval(repeats=1, max_queries=10, chunk_variants=())
        second = h.run_hermetic_eval(repeats=1, max_queries=10, chunk_variants=())
        assert stable(first) == stable(second)
        assert first["corpus"] == second["corpus"]
        assert first["config"] == second["config"]


class TestCorpusFixtures:
    def test_corpus_manifest_hash_stable(self, tmp_path):
        import importlib.util

        spec = importlib.util.spec_from_file_location("build_corpus", h.CORPUS_DIR / "build_corpus.py")
        builder = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(builder)
        builder.build(tmp_path)

        committed = h.CORPUS_DIR
        assert (tmp_path / "MANIFEST.json").read_bytes() == (committed / "MANIFEST.json").read_bytes()
        for path in sorted((committed / "vault").rglob("*")):
            if path.is_file():
                rebuilt = tmp_path / "vault" / path.relative_to(committed / "vault")
                assert rebuilt.read_bytes() == path.read_bytes(), path.name
        h.verify_corpus(tmp_path)

    def test_corpus_has_lifecycle_format_and_name_fixtures(self):
        import re
        from pathlib import Path

        files = h.verify_corpus()["files"]
        assert len([f for f in files if f["lifecycle"] == "archived"]) == 2
        assert len([f for f in files if f["lifecycle"] == "deleted"]) == 1
        pdfs = [f for f in files if f["doc_type"] == "pdf"]
        assert len(pdfs) == 3 and all(f["pages"] >= 2 for f in pdfs)
        assert any(re.fullmatch(r"[0-9a-f]{32}\.md", Path(f["path_rel"]).name) for f in files)

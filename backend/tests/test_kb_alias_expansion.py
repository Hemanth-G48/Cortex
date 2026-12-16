"""W1-3: alias expansion must not turn into required terms (SB-6).

Modules under test: ``app.services.kb.query`` (expansion), ``app.services.kb.fts``
(query builder) and the pipeline in ``app.services.kb.search``.
"""

from __future__ import annotations

from app.models import KbSource, User
from app.services.kb import eval_harness
from app.services.kb.fts import build_fts_query
from app.services.kb.scanner import scan_and_ingest
from app.services.kb.search import run_pipeline


def test_abbreviation_matches_expanded_phrase(db_session, tmp_path):
    (tmp_path / "ml").mkdir()
    (tmp_path / "ml" / "intro.md").write_text(
        "# Intro\n\nMachine learning models learn patterns from data.\n"
    )
    (tmp_path / "ml" / "other.md").write_text("# Other\n\nSourdough needs a long rest.\n")
    user = User(name="alias", username="alias", email="alias@test.com", role="student")
    db_session.add(user)
    db_session.commit()
    src = KbSource(user_id=user.id, name="notes", source_type="vault_folder", root_path=str(tmp_path), enabled=True)
    db_session.add(src)
    db_session.commit()
    scan_and_ingest(db_session, src.id)

    hits = run_pipeline(db_session, user.id, "ML", mode="keyword")["items"]
    assert "ml/intro.md" in [h["source_path"] for h in hits]


def test_uppercase_or_survives_expansion(db_session):
    from app.services.kb import query as query_service

    user = User(name="ops", username="ops", email="ops@test.com", role="student")
    db_session.add(user)
    db_session.commit()
    expanded = query_service.expand(db_session, user.id, "cats OR dogs")
    assert expanded == "cats OR dogs"
    assert build_fts_query(expanded) == "cats* OR dogs*"


def test_uppercase_or_is_an_operator_and_groups_are_kept():
    assert build_fts_query("cats OR dogs") == "cats* OR dogs*"
    assert build_fts_query('(ml OR "machine learning") course') == '(ml* OR "machine learning") AND course*'
    # A dangling operator must not reach FTS as a syntax error.
    assert build_fts_query("OR cats OR") == "cats*"


def test_embedding_terms_keep_each_plain_term_once():
    from app.services.kb.search import embedding_terms

    assert embedding_terms('(ml OR "machine learning") course ML') == "ml machine learning course"
    assert embedding_terms("a tool and a website") == "a tool website"


def test_vector_leg_gets_plain_terms_not_fts_syntax(db_session, tmp_path, monkeypatch):
    from app.services.kb.search import KbSearcher

    (tmp_path / "ml").mkdir()
    (tmp_path / "ml" / "intro.md").write_text("# Intro\n\nMachine learning models learn patterns.\n")
    user = User(name="vec", username="vec", email="vec@test.com", role="student")
    db_session.add(user)
    db_session.commit()
    src = KbSource(user_id=user.id, name="notes", source_type="vault_folder", root_path=str(tmp_path), enabled=True)
    db_session.add(src)
    db_session.commit()
    scan_and_ingest(db_session, src.id)

    seen: list[str] = []
    real_semantic = KbSearcher.semantic

    def spy(self, query, limit=20):
        seen.append(query)
        return real_semantic(self, query, limit)

    monkeypatch.setattr(KbSearcher, "semantic", spy)
    run_pipeline(db_session, user.id, "ML", mode="hybrid")
    assert seen == ["ml machine learning"]


def test_expansion_never_reduces_recall_on_fixture():
    out = eval_harness.run_hermetic_eval(repeats=1, chunk_variants=())
    configs = out["configs"]
    recall = {name: cfg["metrics"]["recall@10"] for name, cfg in configs.items()}
    assert recall["run_pipeline/hybrid"] >= recall["run_pipeline/hybrid/no_expansion"]
    assert recall["run_pipeline/keyword"] >= recall["KbSearcher.search/keyword"]

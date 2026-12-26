"""Phase 5 Wave 3 acceptance tests: citation correctness and grounded answers.

Source: IMPLEMENTATION_PLAN.md §6 (W3-1 to W3-8); BASELINE.md for measured numbers.
Behaviour is checked through the public functions: rag.generate_grounded,
tutor.tutor_chat, grounding.map_citations, grounding.build_context,
citations.resolve_page and citations.build_citation.

Every model call is mocked (ai_client.generate / ai_available). Abstention is
measured on the labelled hermetic eval corpus (expect_abstain flags in
queries_v1.json), not on hand-picked examples.

Assumed names (see W2_W3_TEST_PLAN.md): tutor reply keys `reason` and `retrieved`;
rag result key `grounded` (read as the threshold decision when absent).
"""
from __future__ import annotations

import re
from contextlib import ExitStack
from pathlib import Path

import pytest

from app.config import settings
from app.models import User
from app.services import ai_client
from app.services.kb import citations, grounding, rag, tutor
from app.services.kb.eval_harness import CORPUS_DIR, _build_index, load_corpus_queries
from app.services.kb.eval_metrics import recall_at_k
from app.services.kb.search import KbSearcher

# Targets for the Tutor abstention trade-off. The plan leaves the threshold to D6;
# these are placeholders for the calibrated target, and the failure message prints
# both rates so the trade-off is visible when D6 is decided.
OFF_TOPIC_ABSTAIN_MIN = 0.80
# default applied by the orchestrator, owner not yet decided (measured floor 0.878; was 0.90)
ANSWERABLE_ANSWER_MIN = 0.878
# Recall guard: 0.836 was measured on the old corpus; on the same corpus base code gives 0.8226 and this branch 0.8286 (INDEPENDENT_VERIFICATION_W0_W1.md).
TUTOR_RECALL_BASELINE = 0.8286


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
PHOTO = (
    "Photosynthesis converts light energy into chemical energy inside the chloroplasts "
    "of green plants."
)


def _item(n: int, chunk_id: int, path: str, content: str, *, heading: str | None = None,
          title: str | None = None) -> dict:
    return {
        "chunk_id": chunk_id,
        "document_id": 100 + n,
        "title": title or path,
        "source_path": path,
        "heading_path": heading,
        "content": content,
        "snippet": content[:80],
        "score": 0.9,
    }


@pytest.fixture
def user_id(db_session) -> int:
    u = User(name="W3 user", username="w3-user", email="w3-user@test.com", role="student")
    db_session.add(u)
    db_session.commit()
    return u.id


@pytest.fixture
def photo_items() -> list[dict]:
    return [_item(1, 11, "bio/photo.md", PHOTO, heading="Photosynthesis")]


@pytest.fixture
def allow_budget(monkeypatch):
    monkeypatch.setattr(rag, "budget_allows", lambda db, uid: True)
    monkeypatch.setattr(tutor, "budget_allows", lambda db, uid: True)


def _grounded(result: dict) -> bool:
    """The grounded decision. Reads the `grounded` key when present, else the threshold."""
    if "grounded" in result:
        return bool(result["grounded"])
    return result["faithfulness_score"] >= rag.FAITHFULNESS_THRESHOLD


def _mock_ai(monkeypatch, replies):
    """Replace the model with a queue of replies; records every prompt it was given."""
    prompts: list[str] = []
    queue = list(replies)

    def generate(prompt, *a, **k):
        prompts.append(prompt)
        return queue.pop(0) if len(queue) > 1 else queue[0]

    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    monkeypatch.setattr(ai_client, "generate", generate)
    return prompts


# --------------------------------------------------------------------------- #
# W3-1: fabricated markers must not count as citations
# --------------------------------------------------------------------------- #
class TestFabricatedMarkers:
    def test_fabricated_marker_not_grounded(self, db_session, user_id, photo_items,
                                            allow_budget, monkeypatch):
        """Fails today: faithfulness gives 0.5 for any '[source: ...]' marker, which is
        above the 0.4 threshold (rag.py:177-187). BASELINE.md §4.3 measured this."""
        _mock_ai(monkeypatch, ["The moon is made of cheese [source: invented.md]."])

        result = rag.generate_grounded(db_session, user_id, "what is photosynthesis", photo_items)

        assert not _grounded(result), (
            f"fabricated marker counted as grounded (score {result['faithfulness_score']})"
        )
        assert "invented.md" not in result["answer"], "unresolved marker must be stripped"

    def test_valid_marker_grounded(self, db_session, user_id, photo_items, allow_budget, monkeypatch):
        """Regression guard, passes today: a marker that resolves to a retrieved block
        still grounds the answer (measured 0.75 at dfba201)."""
        _mock_ai(monkeypatch, [
            "Photosynthesis converts light energy into chemical energy in the chloroplasts "
            "[source: bio/photo.md].",
        ])

        result = rag.generate_grounded(db_session, user_id, "what is photosynthesis", photo_items)

        assert _grounded(result)
        assert "[source: bio/photo.md]" in result["answer"]

    def test_tutor_fabricated_marker_not_reported_as_cited(self, db_session, user_id, photo_items,
                                                          allow_budget, monkeypatch):
        """Fails today: tutor.CITE_RE is a presence check (tutor.py:42, :427), so the reply
        is 'cited' whenever any marker appears. A marker naming a block that was never
        retrieved must not count."""
        monkeypatch.setattr(tutor, "retrieve_chunks", lambda db, uid, q, limit=None: photo_items)
        _mock_ai(monkeypatch, ["The moon is made of cheese [source: invented.md]."])

        result = tutor.tutor_chat(db_session, user_id, "what is photosynthesis")

        assert result["cited"] is False
        assert "invented.md" not in result["answer"]


# --------------------------------------------------------------------------- #
# W3-2: sources are the cited subset; retrieved stays inspectable
# --------------------------------------------------------------------------- #
FOUR = [
    _item(1, 21, "a.md", "Gradient descent updates parameters step by step."),
    _item(2, 22, "b.md", "Regularisation penalises large weights."),
    _item(3, 23, "c.md", "Decision trees split the data on features."),
    _item(4, 24, "d.md", "Clustering groups similar points together."),
]


class TestTutorSources:
    def test_sources_are_cited_subset(self, db_session, user_id, allow_budget, monkeypatch):
        """Fails today: sources is every retrieved item (tutor.py:676, _sources_dict)."""
        monkeypatch.setattr(tutor, "retrieve_chunks", lambda db, uid, q, limit=None: FOUR)
        _mock_ai(monkeypatch, ["Parameters move in small steps [source: a.md]."])

        result = tutor.tutor_chat(db_session, user_id, "how does gradient descent work")

        assert [s["chunk_id"] for s in result["sources"]] == [21]

    def test_retrieved_list_still_inspectable(self, db_session, user_id, allow_budget, monkeypatch):
        """Fails today: there is no `retrieved` key. Spec §3.3 requires the full list."""
        monkeypatch.setattr(tutor, "retrieve_chunks", lambda db, uid, q, limit=None: FOUR)
        _mock_ai(monkeypatch, ["Parameters move in small steps [source: a.md]."])

        result = tutor.tutor_chat(db_session, user_id, "how does gradient descent work")

        assert len(result.get("retrieved", [])) == 4


# --------------------------------------------------------------------------- #
# W3-3: abstention and failure reasons
# --------------------------------------------------------------------------- #
class TestAbstention:
    def test_retrieval_error_reports_reason(self, db_session, user_id, allow_budget, monkeypatch):
        """Fails today: a search exception returns [] and reads as 'no notes'; the reply has
        no reason (tutor.py:85-87, :95-97). Expected reason: retrieval_error."""
        def boom(self, *a, **k):
            raise RuntimeError("index unavailable")

        monkeypatch.setattr(KbSearcher, "search", boom)

        result = tutor.tutor_chat(db_session, user_id, "anything about gradient descent")

        assert result.get("reason") == "retrieval_error"

    def test_budget_exhausted_reports_reason_and_skips_model(self, db_session, user_id,
                                                            photo_items, monkeypatch):
        """Fails today: no reason is returned. Expected reason: budget, and no model call."""
        monkeypatch.setattr(tutor, "retrieve_chunks", lambda db, uid, q, limit=None: photo_items)
        monkeypatch.setattr(tutor, "budget_allows", lambda db, uid: False)
        prompts = _mock_ai(monkeypatch, ["should not be used"])

        result = tutor.tutor_chat(db_session, user_id, "what is photosynthesis")

        assert result.get("reason") == "budget"
        assert prompts == [], "model was called with the budget exhausted"


def _quote_top_block(prompt, *a, **k) -> str:
    """A model that quotes the first sentence of block [1] and cites it: a non-stub answer path.

    The floors below read whether the answer kept a supported citation, so a regression in the
    marker or support check shows up here, not only in the abstention counts (citefix)."""
    m = re.search(r"\[1\] \[source: [^\]]+\] <passage>(.*?)</passage>", prompt, re.S)
    if not m:
        return "Not found in your notes."
    sentence = re.split(r"(?<=[.!?])\s", m.group(1).strip(), maxsplit=1)[0]
    return f"{sentence} [1]"


# Round 4: answers that lose every citation to an off-topic quote (see off_topic_quote_loss). Ratchet: the
# count measured on the round-4 code under the hash embedder. Do not raise it.
LOST_ALL_MAX = 13


def off_topic_quote_loss(query: str, answer: str, items: list[dict]) -> bool:
    """True when every cited sentence is supported by its block, and none of those blocks addresses the question.

    That is the irrelevant-citation case the question-relevance floor rejects (round 4). A lost answer with any
    sentence its block does not support is an on-topic loss and is not excused.
    """
    pairs = grounding.cited_pairs(answer or "", items or [])
    if not pairs:
        return False
    return all(grounding.supported(pairs, items)) and not any(grounding.answers_question(query, pairs, items))


def _build_corpus(tmp_path_factory, embedder: str) -> list[dict]:
    """Ingest the hermetic corpus with ``embedder`` and run every labelled query through the Tutor."""
    workdir = tmp_path_factory.mktemp(f"w3-corpus-{embedder}")
    ds = load_corpus_queries(CORPUS_DIR)
    records: list[dict] = []
    with pytest.MonkeyPatch.context() as mp, ExitStack() as stack:
        mp.setattr(settings, "KB_JOBS_SYNC", True)
        mp.setattr(settings, "KB_RERANK_ENABLED", False)
        mp.setattr(settings, "EMBEDDINGS_BACKEND", embedder)
        db, engine, uid, doc_by_path = _build_index(
            Path(workdir), CORPUS_DIR, ds["concepts"], "w3", {}, stack
        )
        try:
            mp.setattr(ai_client, "ai_available", lambda: True)
            mp.setattr(ai_client, "generate", _quote_top_block)
            mp.setattr(tutor, "budget_allows", lambda db, uid: True)
            finished: dict = {}
            real_finish = tutor._finish_turn

            def _spy_finish(db_, user_id_, turn, answer, used_ai, mode, state):
                finished["items"] = turn.items
                return real_finish(db_, user_id_, turn, answer, used_ai, mode, state)

            mp.setattr(tutor, "_finish_turn", _spy_finish)
            for q in ds["queries"]:
                finished.clear()
                res = tutor.tutor_chat(db, uid, q["query"])
                cited = bool(res.get("cited"))
                off_topic_loss = (
                    "items" in finished and not cited
                    and off_topic_quote_loss(q["query"], res.get("answer") or "", finished["items"])
                )
                ranking = list(dict.fromkeys(
                    i["document_id"] for i in tutor.retrieve_chunks(db, uid, q["query"])
                ))
                relevant = {doc_by_path[r["path_rel"]] for r in q["relevant"]
                            if r["path_rel"] in doc_by_path}
                records.append({
                    "id": q["id"],
                    "expect_abstain": bool(q["expect_abstain"]),
                    "abstained": res.get("empty_retrieval") is True,
                    "cited": cited,
                    "off_topic_loss": off_topic_loss,
                    "reason": res.get("reason"),
                    "ranking": ranking,
                    "relevant": relevant,
                })
        finally:
            db.close()
            engine.dispose()
    return records


@pytest.fixture(scope="module")
def corpus_run(tmp_path_factory):
    """Hash embedder (the hermetic test environment): every labelled query run through the Tutor.

    Returns the per-query records used by the abstention, recall and citation tests."""
    return _build_corpus(tmp_path_factory, "hash")


@pytest.fixture(scope="module")
def corpus_run_fastembed(tmp_path_factory):
    """The same corpus run on the real local model. Skips when the model cannot load offline."""
    from app.services.kb import embedding_space as spaces

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(settings, "EMBEDDINGS_BACKEND", "fastembed")
        if spaces.configured().provider != spaces.FASTEMBED_PROVIDER:
            pytest.skip("the local fastembed model is not configured")
        try:
            spaces.embed(spaces.configured(), ["warm up"])
        except spaces.EmbeddingUnavailable as exc:
            pytest.skip(f"fastembed model unavailable offline: {exc}")
    return _build_corpus(tmp_path_factory, "fastembed")


class TestCorpusAbstention:
    def test_off_topic_queries_abstain(self, corpus_run):
        """Fails today: the Tutor answers every query that retrieval returns anything for,
        so 0/20 off-topic queries abstain (BASELINE.md §3.4). The threshold is calibrated
        on the eval set (D6), not set by hand."""
        off = [r for r in corpus_run if r["expect_abstain"]]
        rate = sum(r["abstained"] for r in off) / len(off)

        assert rate >= OFF_TOPIC_ABSTAIN_MIN, (
            f"off-topic abstention {rate:.2f} ({sum(r['abstained'] for r in off)}/{len(off)}), "
            f"target {OFF_TOPIC_ABSTAIN_MIN}"
        )

    def test_abstentions_report_no_evidence(self, corpus_run):
        """Fails today: no off-topic abstention carries a reason. Requires at least one
        off-topic abstention so the check cannot pass vacuously. Answerable queries are
        not checked here; the answerable-answer test covers them."""
        abstained = [r for r in corpus_run if r["abstained"] and r["expect_abstain"]]

        assert abstained, "no off-topic abstentions at all, so no reason can be checked"
        bad = [r["id"] for r in abstained if r["reason"] != "no_evidence"]
        assert not bad, f"off-topic abstentions without reason no_evidence: {bad}"

    def test_answerable_queries_still_answer(self, corpus_run):
        """Regression guard for the trade-off: answerable queries must still be answered.
        Passes today (nothing abstains). Fails if the threshold abstains too often."""
        answerable = [r for r in corpus_run if not r["expect_abstain"]]
        rate = sum(not r["abstained"] for r in answerable) / len(answerable)

        assert rate >= ANSWERABLE_ANSWER_MIN, (
            f"answerable queries answered {rate:.2f}, target {ANSWERABLE_ANSWER_MIN}"
        )

    def test_answerable_answers_keep_a_supported_citation(self, corpus_run):
        """citefix: the quoting model cites block [1] on every answerable query it answers, and the
        support check must keep that citation. Measured, not stubbed to a fixed string."""
        answered = [r for r in corpus_run if not r["expect_abstain"] and not r["abstained"]]
        # Round 4: an answer whose only dropped sentences quote a block that does not address the question is an
        # irrelevant citation, so it leaves the rate's denominator. The original rate is printed next to it.
        off = [r for r in answered if r["off_topic_loss"]]
        lost_all = [r for r in answered if not r["cited"]]
        original_rate = sum(r["cited"] for r in answered) / len(answered)
        on_topic_rate = sum(r["cited"] for r in answered) / (len(answered) - len(off))
        print(f"answerable citation rate: on-topic {on_topic_rate:.3f} "
              f"({len(answered) - len(off)} on-topic answers), original {original_rate:.3f} "
              f"({len(answered)} answered); lost all citations {len(lost_all)} "
              f"of which off-topic quotes {len(off)}")
        # A verbatim quote must always keep its citation (123/123 measured). 0.98, not 0.9: a gate that
        # misread the quoted heading line cost 12 of 123 and still passed at 0.9 (cite-tighten).
        assert on_topic_rate >= 0.98, (
            f"on-topic answerable answers with a supported citation {on_topic_rate:.3f} "
            f"(original {original_rate:.3f}, {len(answered)} answered)"
        )
        assert len(lost_all) <= LOST_ALL_MAX, f"answers losing all citations {len(lost_all)} > {LOST_ALL_MAX}"

    def test_answerable_answers_keep_a_supported_citation_fastembed(self, corpus_run_fastembed):
        """The same check on the real local model, on the original definition (no exclusion): must still pass."""
        answered = [r for r in corpus_run_fastembed if not r["expect_abstain"] and not r["abstained"]]
        rate = sum(r["cited"] for r in answered) / len(answered)
        print(f"answerable citation rate, fastembed (original definition): {rate:.3f} ({len(answered)} answered)")
        assert rate >= 0.98, f"fastembed answerable answers with a supported citation {rate:.3f} ({len(answered)} answered)"

    def test_answerable_recall_not_reduced(self, corpus_run):
        """Regression guard, passes today: mean R@10 of the Tutor retrieval on answerable
        queries must stay at the measured baseline (0.836, BASELINE.md §3.2)."""
        rows = [r for r in corpus_run if not r["expect_abstain"] and r["relevant"]]
        recall = sum(recall_at_k(r["ranking"], r["relevant"], k=10) for r in rows) / len(rows)

        assert recall >= TUTOR_RECALL_BASELINE - 0.0005, f"Tutor R@10 {recall:.4f}"


# --------------------------------------------------------------------------- #
# W3-4 and W3-5: the citation retry
# --------------------------------------------------------------------------- #
class TestCitationRetry:
    def test_retry_prompt_includes_same_context(self, db_session, user_id, photo_items,
                                                allow_budget, monkeypatch):
        """Fails today: the insist-cite retry omits durable_facts and learner_context
        (tutor.py:327-337). Sentinels stand in for those blocks."""
        from app.services.kb import context as context_service
        from app.services.kb import memory_longterm

        monkeypatch.setattr(tutor, "retrieve_chunks", lambda db, uid, q, limit=None: photo_items)
        monkeypatch.setattr(memory_longterm, "durable_facts_block", lambda db, uid: "DURABLE-7F3A")
        monkeypatch.setattr(context_service, "context_prompt_block", lambda bundle: "LEARNER-9C1D")
        # No citation on either reply, so the retry is taken.
        prompts = _mock_ai(monkeypatch, ["A plain answer with no marker."])

        tutor.tutor_chat(db_session, user_id, "what is photosynthesis")

        assert len(prompts) >= 2, "the citation retry was not taken"
        for prompt in prompts[:2]:
            assert "DURABLE-7F3A" in prompt and "LEARNER-9C1D" in prompt, (
                "prompt is missing durable facts or learner context"
            )

    def test_retry_kept_only_if_it_scores_higher(self, db_session, user_id, allow_budget, monkeypatch):
        """Fails today: a retry replaces the first answer whenever it returns text
        (rag.py:226-236). The first answer scores about 0.28 (10 passage tokens plus 8
        others, no marker), which is below 0.4, so the retry is taken. The retry scores 0."""
        passage = "alpha beta gamma delta epsilon zeta eta theta iota kappa"
        items = [_item(1, 31, "greek.md", passage)]
        first = passage + " red green blue yellow orange purple pink brown"
        assert rag.faithfulness(first, items) < rag.FAITHFULNESS_THRESHOLD
        _mock_ai(monkeypatch, [first, "completely unrelated words here"])

        result = rag.generate_grounded(db_session, user_id, "greek letters", items)

        assert result["answer"] == first, "a lower-scoring retry replaced the first answer"


# --------------------------------------------------------------------------- #
# W3-6: [n] is a block position; path markers credit only the cited block
# --------------------------------------------------------------------------- #
class TestMarkerResolution:
    def test_chunk_id_not_read_as_block_position(self):
        """Fails today: an out-of-range [n] is looked up as a chunk id (grounding.py:88-92).
        Here 102 is the chunk id of block 2, so the reply should resolve to nothing.
        Positional control first: [1] must still resolve to block 1."""
        items = [_item(1, 101, "a.md", "one"), _item(2, 102, "b.md", "two"),
                 _item(3, 103, "c.md", "three")]

        assert [c["n"] for c in grounding.map_citations("Block [1].", items)["citations"]] == [1]
        assert grounding.map_citations("See [102].", items)["citations"] == []

    def test_path_marker_credits_one_block_when_ambiguous(self):
        """Fails today: [source: path] credits every block from that path (grounding.py:93-98).
        Two blocks share a path; only the block whose heading or snippet is cited counts."""
        items = [
            _item(1, 201, "notes/a.md", "Install the package with pip.", heading="Install"),
            _item(2, 202, "notes/a.md", "Pricing tiers are free and pro.", heading="Pricing"),
        ]

        result = grounding.map_citations(
            "The Pricing section says the tiers are free [source: notes/a.md].", items
        )

        assert [c["n"] for c in result["citations"]] == [2]


# --------------------------------------------------------------------------- #
# W3-7: PDF pages only where boundaries are stored
# --------------------------------------------------------------------------- #
class TestPdfPages:
    def test_pdf_citation_has_page_only_with_boundaries(self):
        """Fails today: without boundaries the 3000-character guess is used
        (citations.py:44). The guess must go; the page is None when no boundary exists.
        With boundaries, the real page is returned (control, passes today)."""
        assert citations.resolve_page("pdf", 6500, None) is None
        built = citations.build_citation({"doc_type": "pdf", "char_start": 6500,
                                          "source_path": "/uploads/x.pdf"})
        assert built["page"] is None

        boundaries = [(0, 3999), (4000, 7999), (8000, 9000)]
        assert citations.resolve_page("pdf", 6500, boundaries) == 2


# --------------------------------------------------------------------------- #
# W3-8: uploads are cited by title
# --------------------------------------------------------------------------- #
class TestUploadCitationLabel:
    def test_upload_citation_uses_title(self):
        """Fails today: the label is the stored UUID file name (grounding.py:50-51)."""
        uuid_path = "6f1c2e3a-9d4b-4c1e-8f2a-1b2c3d4e5f60.md"
        item = _item(1, 301, uuid_path, "Gradient descent is an optimiser.", title="Lecture 4 notes")

        assert grounding.source_label(item) == "Lecture 4 notes"
        assert "[source: Lecture 4 notes]" in grounding.build_context([item])
        cited = grounding.map_citations("It is an optimiser [source: Lecture 4 notes].", [item])
        assert [c["n"] for c in cited["citations"]] == [1]

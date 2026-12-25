"""Citation support, tightened (P5 cite-tighten): a marker's sentence is judged against the best
sentences of the block it cites, not against the block as a whole.

Hermetic: the hash embedder is the test default, so the lexical rule runs as in tests of the rest of
the suite; the semantic leg is driven with fake vectors, never a real model. The probe-set floors on
the real model live at the end of this file (skipped when fastembed is unavailable).
"""
from __future__ import annotations

from collections import defaultdict

import pytest

from app.services.kb import embedding_space as spaces
from app.services.kb import grounding


def _block(content: str, path: str = "notes/a.md", chunk_id: int = 1) -> dict:
    return {"chunk_id": chunk_id, "document_id": chunk_id, "source_path": path, "title": path,
            "heading_path": None, "content": content, "snippet": content[:80], "score": 1.0}


def _fake_model(monkeypatch, vectors: dict[str, list[float]]):
    """A real-looking model whose vectors are looked up by exact text."""
    monkeypatch.setattr(spaces, "configured", lambda: spaces.Space(spaces.FASTEMBED_PROVIDER, "m", 3))
    monkeypatch.setattr(spaces, "embed", lambda space, texts: [vectors[t] for t in texts])


# --- A: the best sentences of the cited block, not the whole block ---------------------------------

SPREAD = _block(
    "Cache the planets tonight. Tomorrow the harbour opens early. Ships carry coal north. "
    "Mountains stay snowy through spring. Rivers freeze quickly. Winter ends soon."
)


def test_words_spread_over_unrelated_sentences_do_not_support_a_claim(monkeypatch):
    """Each block sentence holds one claim word. The whole block holds all of them; no sentence does."""
    claim = "Planets, harbour, coal, mountains, rivers, winter."
    words = grounding.content_words(claim)
    assert len(words & grounding._tokens(grounding.passage_text(SPREAD))) / len(words) >= 0.8  # the whole block
    assert grounding.support(words, SPREAD) <= 0.34  # the best two sentences
    # With a real model the words alone (SUPPORT_LEX_STRONG) cannot carry it: no sentence is close in meaning.
    vectors = defaultdict(lambda: [0.0, 1.0, 0.0], {claim: [1.0, 0.0, 0.0]})
    _fake_model(monkeypatch, vectors)
    assert grounding.supported([(claim, 1)], [SPREAD]) == [False]


def test_claim_matching_one_sentence_is_supported():
    claim = "Ships carry coal to the north."
    assert grounding.supported([(claim, 1)], [SPREAD]) == [True]


def test_front_matter_and_heading_are_not_sentences_of_the_block():
    block = _block("---\ntitle: Harbour plans\ntags: [ships, coal]\n---\n# Harbour plans\n\nThe tide table is posted daily.")
    assert grounding.block_sentences(block) == ["The tide table is posted daily."]
    assert grounding.supported([("Harbour plans for ships and coal.", 1)], [block]) == [False]


def test_table_rows_and_list_items_are_sentences():
    block = _block("Splits:\n\n| Measure | Range |\n|---|---|\n| Gini | 0 to 0.5 |\n\n- Entropy runs 0 to 1\n- Pruning limits depth")
    sentences = grounding.block_sentences(block)
    assert "Gini 0 to 0.5" in sentences and "Entropy runs 0 to 1" in sentences and "Pruning limits depth" in sentences
    assert not any("---" in s for s in sentences)


def test_semantic_leg_uses_the_best_sentence_not_the_whole_block(monkeypatch):
    claim = "A claim about harbours."
    block = _block("First sentence here. Second sentence here.")
    # No sentence, and no pair of them, is close to the claim (the old rule embedded the whole block text,
    # which is the pair here, and would have been fooled by a vector close to the claim).
    vectors = {claim: [1.0, 0.0, 0.0], "First sentence here.": [0.0, 1.0, 0.0], "Second sentence here.": [0.0, 0.0, 1.0],
               "First sentence here. Second sentence here.": [0.0, 0.7, 0.7]}
    _fake_model(monkeypatch, vectors)
    scores = grounding.semantic_scores([(claim, 1)], [block])
    assert scores is not None and scores[0] < 0.2
    assert grounding.supported([(claim, 1)], [block]) == [False]


def test_semantic_leg_keeps_a_claim_close_to_one_sentence(monkeypatch):
    claim = "Verdant foliage turns illumination into sweetness."
    block = _block("Plants grow in soil. Leaves convert sunlight to sugar.")
    vectors = {claim: [1.0, 0.0, 0.0], "Plants grow in soil.": [0.0, 1.0, 0.0],
               "Leaves convert sunlight to sugar.": [0.95, 0.31, 0.0],
               "Plants grow in soil. Leaves convert sunlight to sugar.": [0.5, 0.5, 0.0]}
    _fake_model(monkeypatch, vectors)
    assert grounding.support(grounding.content_words(claim), block) == 0.0
    assert grounding.supported([(claim, 1)], [block]) == [True]


def test_two_adjacent_sentences_can_support_one_long_claim(monkeypatch):
    claim = "A long claim joining two facts."
    first, second = "The first fact stands alone.", "The second fact follows it."
    block = _block(f"{first} {second}")
    vectors = {claim: [1.0, 0.0, 0.0], first: [0.5, 0.87, 0.0], second: [0.5, 0.0, 0.87], f"{first} {second}": [0.98, 0.2, 0.0]}
    _fake_model(monkeypatch, vectors)
    assert grounding.supported([(claim, 1)], [block]) == [True]

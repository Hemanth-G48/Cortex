"""GAP-04 — deterministic-first answer assessment (services/kb/assessment.py).

Deterministic rules decide closed-choice and numeric answers. Open text answers
go to a bounded LLM judge that must quote source support; anything malformed,
unsupported or unavailable fails closed (AssessmentUnavailable) and nothing is
graded. An answer that just restates the question is rejected before any judge.
"""
from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from app.services.kb import assessment as A


def _q(answer="Alpha", options=("Alpha", "Beta", "Gamma", "Delta"), question="Which is first?"):
    return SimpleNamespace(
        id=1,
        user_id=1,
        topic_id=1,
        question=question,
        answer=answer,
        options=json.dumps(list(options)) if options is not None else None,
        explanation="Because.",
    )


@pytest.fixture
def no_judge(monkeypatch):
    """Fail the test if the LLM judge is reached."""
    def _forbidden(*_a, **_k):
        raise AssertionError("judge must not run for this answer")

    monkeypatch.setattr(A, "judge_open_answer", _forbidden)


class TestDeterministicRules:
    def test_exact_option_is_correct_without_a_model_call(self, no_judge):
        verdict = A.evaluate_answer(None, 1, _q(), "Alpha")
        assert verdict.correct is True
        assert verdict.source == "deterministic"

    def test_other_option_is_incorrect(self, no_judge):
        verdict = A.evaluate_answer(None, 1, _q(), "Beta")
        assert verdict.correct is False
        assert verdict.source == "deterministic"

    def test_text_outside_the_options_is_incorrect(self, no_judge):
        assert A.evaluate_answer(None, 1, _q(), "Zeta").correct is False

    def test_numeric_answers_compare_by_value(self, no_judge):
        q = _q(answer="3.0", options=None, question="Speed?")
        verdict = A.evaluate_answer(None, 1, q, "3")
        assert verdict.correct is True
        assert verdict.source == "deterministic"

    def test_open_text_goes_to_the_judge_and_is_not_fuzzy_matched(self, monkeypatch):
        seen = []

        def _judge(db, user_id, question, answer):
            seen.append(answer)
            raise A.AssessmentUnavailable("no provider")

        monkeypatch.setattr(A, "judge_open_answer", _judge)
        q = _q(answer="hypotonic", options=None, question="Solution type?")
        with pytest.raises(A.AssessmentUnavailable):
            A.evaluate_answer(None, 1, q, "hypertonic")
        assert seen == ["hypertonic"]


class TestAcceptedAnswers:
    def test_an_accepted_phrasing_is_correct_without_a_model_call(self, no_judge):
        import json as _json

        q = _q(answer="gradient descent", options=None, question="Name the optimiser.")
        q.accepted_answers_json = _json.dumps(["Gradient Descent method"])
        verdict = A.evaluate_answer(None, 1, q, "gradient descent method.")
        assert verdict.correct is True
        assert verdict.source == "deterministic"

    def test_an_answer_outside_the_accepted_list_still_goes_to_the_judge(self, monkeypatch):
        seen = []
        monkeypatch.setattr(A, "judge_open_answer", lambda db, uid, q, a: seen.append(a) or A.Verdict(False, "judge"))
        q = _q(answer="gradient descent", options=None, question="Name the optimiser.")
        q.accepted_answers_json = '["Gradient Descent method"]'
        assert A.evaluate_answer(None, 1, q, "newton's method").correct is False
        assert seen == ["newton's method"]


class TestRestatementRefusal:
    def test_answer_that_repeats_the_question_is_rejected_before_judging(self, no_judge):
        q = _q(answer="Osmosis moves water", options=None, question="What does osmosis do to water?")
        with pytest.raises(A.AssessmentRejected):
            A.evaluate_answer(None, 1, q, "What does osmosis do to water?")


class _Ai:
    """Stub for the provider surface the judge uses."""

    def __init__(self, reply, available=True):
        self.reply = reply
        self.available = available

    def ai_available(self):
        return self.available

    def generate_json(self, prompt, **_kwargs):
        return self.reply


class _Db:
    """Stub session: the judge only reads the question's topic."""

    def get(self, _model, _pk):
        return SimpleNamespace(name="Osmosis")


DB = _Db()
OPEN_Q = _q(answer="Water crosses membranes", options=None, question="What does osmosis do?")
SOURCE = "Osmosis moves water across membranes from dilute to concentrated solutions."


@pytest.fixture
def judge_env(monkeypatch):
    """Judge path with a stub provider, source snippets and an open budget."""
    env = {
        "ai": _Ai({"verdict": "correct", "evidence": "osmosis moves water across membranes",
                   "feedback": "Right."}),
        "sources": [{"snippet": SOURCE}],
    }
    monkeypatch.setattr(A, "ai_client", env["ai"])
    monkeypatch.setattr(A, "budget_allows", lambda *a, **k: True)
    monkeypatch.setattr(A, "record_generation", lambda *a, **k: None)
    monkeypatch.setattr(A, "retrieve_chunks", lambda *a, **k: env["sources"])
    return env


class TestBoundedJudge:
    def test_supported_correct_verdict_is_accepted(self, judge_env):
        verdict = A.judge_open_answer(DB, 1, OPEN_Q, "It moves water across membranes")
        assert verdict.correct is True
        assert verdict.source == "judge"
        assert verdict.feedback == "Right."

    def test_answer_pasted_from_the_notes_is_refused_before_judging(self, judge_env):
        # A pasted note sentence is not an answer. It would pass the quote check trivially.
        judge_env["ai"].reply = {"verdict": "correct", "evidence": SOURCE, "feedback": "Right."}
        with pytest.raises(A.AssessmentRejected):
            A.judge_open_answer(DB, 1, OPEN_Q, SOURCE)

    def test_copy_check_ignores_short_and_common_word_answers(self):
        # Short answers and honest answers built from common words are not copies.
        assert A._copies_source("water membranes", SOURCE) is False
        assert A._copies_source("the water is in the cell and it is by the wall", SOURCE) is False
        assert A._copies_source("moves water across membranes from dilute", SOURCE) is True

    def test_short_verbatim_copy_is_refused_before_judging(self, judge_env):
        # F1b: a five-word run copied from the notes used to pass the six-word check.
        judge_env["ai"].reply = {"verdict": "correct", "evidence": SOURCE, "feedback": "Right."}
        with pytest.raises(A.AssessmentRejected):
            A.judge_open_answer(DB, 1, OPEN_Q, "water across membranes from dilute")

    def test_copy_check_refuses_short_verbatim_runs_and_long_near_copies(self):
        # F1b: a verbatim four- or five-word answer, and a longer answer with two words changed, are copies.
        assert A._copies_source("water across membranes from dilute", SOURCE) is True
        assert A._copies_source("Osmosis moves water across membranes", SOURCE) is True
        assert A._copies_source("Osmosis moves water across membranes from dilute to concentrated fluids", SOURCE) is True

    def test_copy_check_still_credits_a_paraphrase_with_a_shared_phrase(self):
        # Partial overlap inside an honest answer is credited, not refused.
        assert A._copies_source("It moves water across membranes which is a passive process", SOURCE) is False
        assert A._copies_source("Water crosses membranes", SOURCE) is False

    def test_evidence_not_in_the_source_fails_closed(self, judge_env):
        judge_env["ai"].reply = {"verdict": "correct", "evidence": "a quote the note never says", "feedback": "x"}
        with pytest.raises(A.AssessmentUnavailable):
            A.judge_open_answer(DB, 1, OPEN_Q, "It moves water")

    @pytest.mark.parametrize(
        "reply",
        [
            None,
            [],
            {"verdict": "maybe", "evidence": "osmosis moves water", "feedback": ""},
            {"verdict": "correct", "feedback": "no evidence key"},
        ],
    )
    def test_malformed_output_fails_closed(self, judge_env, reply):
        judge_env["ai"].reply = reply
        with pytest.raises(A.AssessmentUnavailable):
            A.judge_open_answer(DB, 1, OPEN_Q, "It moves water")

    def test_provider_unavailable_fails_closed(self, judge_env):
        judge_env["ai"].available = False
        with pytest.raises(A.AssessmentUnavailable):
            A.judge_open_answer(DB, 1, OPEN_Q, "It moves water")

    def test_exhausted_budget_fails_closed(self, judge_env, monkeypatch):
        monkeypatch.setattr(A, "budget_allows", lambda *a, **k: False)
        with pytest.raises(A.AssessmentUnavailable):
            A.judge_open_answer(DB, 1, OPEN_Q, "It moves water")

    def test_no_source_material_fails_closed(self, judge_env):
        judge_env["sources"] = []
        with pytest.raises(A.AssessmentUnavailable):
            A.judge_open_answer(DB, 1, OPEN_Q, "It moves water")

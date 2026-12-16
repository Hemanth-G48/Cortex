"""GAP-08 — AI Tutor Deep Solve: a bounded plan -> step -> replan loop (services/kb/solve.py).

The loop takes an injected ``generate`` callable, so these tests need no model. Limits under test:
plan size, step and result length, replans (DEFAULT_MAX_REPLANS=2) and total calls (MAX_CALLS).
"""
from __future__ import annotations

import json

import pytest

from app.services.kb import solve as S


def _plan(*goals):
    return json.dumps({"steps": [{"goal": g} for g in goals]})


class _Model:
    """A scripted model: returns the next reply for each call, and records the prompts."""

    def __init__(self, replies):
        self.replies = list(replies)
        self.prompts: list[str] = []

    def __call__(self, prompt):
        self.prompts.append(prompt)
        if not self.replies:
            return None
        reply = self.replies.pop(0)
        if callable(reply):
            return reply(prompt)
        return reply


class TestParsePlan:
    def test_object_with_goal_objects_is_accepted(self):
        assert S.parse_plan(_plan("Find the formula", "Substitute values")) == ["Find the formula", "Substitute values"]

    def test_plain_string_goals_are_accepted(self):
        assert S.parse_plan(json.dumps({"steps": ["a", "b"]})) == ["a", "b"]

    def test_json_inside_a_fenced_reply_is_found(self):
        assert S.parse_plan("Here you go:\n```json\n" + _plan("one") + "\n```") == ["one"]

    @pytest.mark.parametrize("raw", [None, "", "no json here", "[]", json.dumps({"steps": []}),
                                     json.dumps({"steps": 5}), json.dumps({"steps": [{"goal": "  "}]})])
    def test_malformed_or_empty_plans_are_rejected(self, raw):
        assert S.parse_plan(raw) is None

    def test_plan_is_capped_at_max_steps_and_goals_are_trimmed(self):
        goals = [f"step {i}" for i in range(S.MAX_STEPS + 3)]
        assert S.parse_plan(_plan(*goals)) == goals[: S.MAX_STEPS]
        assert len(S.parse_plan(_plan("x" * 500))[0]) == S.MAX_GOAL_CHARS


class TestRunSolve:
    def test_plan_then_steps_then_final_answer(self):
        model = _Model([_plan("Find the formula", "Substitute"), "Formula is F = ma.", "F = 2 * 3 = 6.",
                        "Final: F = 6 N [source: physics.md]."])
        out = S.run_solve("What is the force?", "ctx", model)
        assert out.answer == "Final: F = 6 N [source: physics.md]."
        assert [s.status for s in out.steps] == ["done", "done"]
        assert out.replans == 0 and out.ai_used is True
        assert len(model.prompts) == 4  # plan, two steps, final

    def test_prompts_carry_the_question_and_the_retrieved_context(self):
        model = _Model([_plan("only"), "step", "final"])
        S.run_solve("What is ATP?", "ATP is made in the mitochondria.", model)
        assert all("What is ATP?" in p for p in model.prompts)
        assert "ATP is made in the mitochondria." in model.prompts[0]

    def test_malformed_plan_falls_back_to_one_step_answering_the_question(self):
        model = _Model(["not a plan", "answer step", "final answer"])
        out = S.run_solve("Explain osmosis", "ctx", model)
        assert [s.goal for s in out.steps] == ["Explain osmosis"]
        assert out.answer == "final answer"

    def test_a_failed_step_is_replanned_once(self):
        model = _Model([_plan("first", "second"), "", _plan("retry differently"), "ok", "final"])
        out = S.run_solve("q", "ctx", model)
        assert out.replans == 1
        assert [s.goal for s in out.steps] == ["retry differently"]
        assert out.steps[0].status == "done"
        assert out.answer == "final"

    def test_replans_are_bounded_and_the_loop_stops(self):
        blank_plan = _plan("a")
        model = _Model([blank_plan, "", blank_plan, "", blank_plan, "", blank_plan, ""])
        out = S.run_solve("q", "ctx", model)
        assert out.replans == S.DEFAULT_MAX_REPLANS == 2
        assert out.steps[-1].status == "failed"
        assert len(model.prompts) <= S.MAX_CALLS

    def test_total_model_calls_are_capped(self):
        many = _plan(*[f"g{i}" for i in range(S.MAX_STEPS)])
        model = _Model([many] + [""] * 200)
        S.run_solve("q", "ctx", model)
        assert len(model.prompts) <= S.MAX_CALLS

    def test_ai_unavailable_returns_no_answer_so_the_caller_can_fall_back(self):
        out = S.run_solve("q", "ctx", lambda prompt: None)
        assert out.answer is None and out.ai_used is False and out.steps == []

    def test_missing_final_reply_joins_the_completed_steps(self):
        model = _Model([_plan("a", "b"), "A done.", "B done.", None])
        out = S.run_solve("q", "ctx", model)
        assert out.ai_used is True
        assert out.answer == "A done.\n\nB done."

    def test_step_results_are_bounded(self):
        model = _Model([_plan("a"), "x" * 5000, "final"])
        out = S.run_solve("q", "ctx", model)
        assert len(out.steps[0].result) == S.MAX_RESULT_CHARS

    def test_steps_serialise_for_the_message_state(self):
        model = _Model([_plan("a"), "step text", "final"])
        out = S.run_solve("q", "ctx", model)
        assert out.to_state()["steps"] == [{"goal": "a", "status": "done", "result": "step text"}]

# Copyright 2025 Data Intelligence Lab, The University of Hong Kong
#
# Pattern adapted from DeepTutor deeptutor/capabilities/solve/session.py
# (SolveSession: plan, per-step completion, replan budget with
# DEFAULT_MAX_REPLANS = 2), licensed under the Apache License, Version 2.0.
# Rewritten for Cortex: the plan and steps are returned for the message state
# instead of a process-local store, and the model is an injected callable.
# See services/deeptutor/NOTICE.
"""Deep Solve for the AI Tutor (GAP-08): a bounded plan -> step -> replan loop.

The model writes a short plan, works through each step with the retrieved notes,
and writes one final answer. A step that returns nothing is replanned, at most
``DEFAULT_MAX_REPLANS`` times. The total number of model calls is capped at
``MAX_CALLS``. ``generate(prompt) -> str | None`` is supplied by the caller and
returns None when AI is off or over budget; the loop then reports no answer and
the caller falls back to the deterministic cited answer.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field

DEFAULT_MAX_REPLANS = 2
MAX_STEPS = 4
MAX_GOAL_CHARS = 200
MAX_RESULT_CHARS = 1200
MAX_CALLS = 12


@dataclass
class SolveStep:
    goal: str
    status: str = "pending"  # pending | done | failed
    result: str = ""


@dataclass
class SolveResult:
    answer: str | None
    steps: list[SolveStep] = field(default_factory=list)
    replans: int = 0
    ai_used: bool = False

    def to_state(self) -> dict:
        return {
            "steps": [{"goal": s.goal, "status": s.status, "result": s.result} for s in self.steps],
            "replans": self.replans,
        }


def _json_object(text: str | None) -> dict | None:
    """The first JSON object in a reply, tolerating code fences and prose around it."""
    if not text:
        return None
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        parsed = json.loads(text[start:end + 1])
    except ValueError:
        return None
    return parsed if isinstance(parsed, dict) else None


def parse_plan(raw: str | None) -> list[str] | None:
    """Goals from a model plan: ``{"steps": [{"goal": ...}]}`` or ``{"steps": ["..."]}``. None when unusable."""
    obj = _json_object(raw)
    steps = obj.get("steps") if obj else None
    if not isinstance(steps, list):
        return None
    goals: list[str] = []
    for item in steps:
        goal = item.get("goal") if isinstance(item, dict) else item
        if isinstance(goal, str) and goal.strip():
            goals.append(goal.strip()[:MAX_GOAL_CHARS])
    goals = goals[:MAX_STEPS]
    return goals or None


def _plan_prompt(question: str, context: str) -> str:
    return (
        "Plan how to answer the student's question in at most "
        f"{MAX_STEPS} short steps, using only the notes below.\n"
        'Reply with JSON only: {"steps": [{"goal": "<one step>"}]}.\n'
        f"QUESTION: {question}\n\nNOTES:\n{context}"
    )


def _step_prompt(question: str, goal: str, prior: list[SolveStep], context: str) -> str:
    done = "\n".join(f"- {s.goal}: {s.result}" for s in prior if s.status == "done") or "(none yet)"
    return (
        f"Work on this step of the plan for the question.\nQUESTION: {question}\nSTEP: {goal}\n"
        f"EARLIER STEPS:\n{done}\n\nNOTES:\n{context}\n"
        "Answer this step only, in a few sentences. Cite the notes as [source: ...]."
    )


def _replan_prompt(question: str, failed_goal: str, prior: list[SolveStep], context: str) -> str:
    done = "\n".join(f"- {s.goal}: {s.result}" for s in prior if s.status == "done") or "(none yet)"
    return (
        f"A step failed: {failed_goal}. Write a new plan for the rest of the question in at most {MAX_STEPS} steps.\n"
        f'Reply with JSON only: {{"steps": [{{"goal": "<one step>"}}]}}.\n'
        f"QUESTION: {question}\nEARLIER STEPS:\n{done}\n\nNOTES:\n{context}"
    )


def _final_prompt(question: str, steps: list[SolveStep], context: str) -> str:
    worked = "\n".join(f"- {s.goal}: {s.result}" for s in steps if s.status == "done")
    return (
        f"Write the final answer to the student's question from the worked steps. Cite the notes as [source: ...].\n"
        f"QUESTION: {question}\nWORKED STEPS:\n{worked}\n\nNOTES:\n{context}"
    )


def run_solve(question: str, context: str, generate, *, max_replans: int = DEFAULT_MAX_REPLANS) -> SolveResult:
    """Plan, work each step, replan a failed step within budget, then write the final answer."""
    calls = 0

    def call(prompt: str) -> str | None:
        nonlocal calls
        if calls >= MAX_CALLS:
            return None
        calls += 1
        reply = generate(prompt)
        return reply if isinstance(reply, str) and reply.strip() else None

    first = call(_plan_prompt(question, context))
    if first is None:
        return SolveResult(answer=None)
    goals = parse_plan(first) or [question]
    steps = [SolveStep(goal=g) for g in goals]
    replans = 0
    i = 0
    while i < len(steps):
        text = call(_step_prompt(question, steps[i].goal, steps[:i], context))
        if text:
            steps[i].status, steps[i].result = "done", text.strip()[:MAX_RESULT_CHARS]
            i += 1
            continue
        steps[i].status = "failed"
        if replans >= max_replans:
            break
        replans += 1
        replan = parse_plan(call(_replan_prompt(question, steps[i].goal, steps[:i], context)))
        if not replan:
            break
        steps = steps[:i] + [SolveStep(goal=g) for g in replan]

    final = call(_final_prompt(question, steps, context))
    if final is None:
        done = [s.result for s in steps if s.status == "done"]
        final = "\n\n".join(done) if done else None
    else:
        final = final.strip()
    return SolveResult(answer=final, steps=steps, replans=replans, ai_used=calls > 0 and final is not None)

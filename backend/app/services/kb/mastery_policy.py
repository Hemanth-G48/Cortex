# Copyright 2025 Data Intelligence Lab, The University of Hong Kong
#
# Adapted for Cortex from DeepTutor (Apache License 2.0):
#   deeptutor/learning/policy.py  (gate thresholds, stage/next-objective ideas)
#   deeptutor/learning/mastery.py (recency-weighted score with low-evidence cap)
# Changes: rewritten as pure functions over Cortex LearningEvent rows; the
# knowledge-type names are Cortex's; the evidence minimum (3 results on 2 days,
# Phase 6 decision D2) and the learner override/defer model are Cortex-specific.
# See backend/app/services/deeptutor/NOTICE and LICENSE.
"""Mastery-gated advancement policy (GAP-01) — pure, no I/O.

``evaluate_gate`` answers "is this objective mastered, and what stage is the
learner in?" from observed results only. Self-rated revisions, study minutes,
labs and other activity never open a gate (Phase 6 decision D3). An objective
needs at least ``MIN_EVIDENCE`` observed results on ``MIN_EVIDENCE_DAYS``
distinct days before any mastery claim is made (decision D2). A learner may
``override`` (declare mastery) or ``defer`` (postpone) an objective; both are
stored by the caller, not here.

The score is a stand-in for the gate only. The existing topic score in
``services/kb/mastery.py`` is unchanged.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from datetime import date

KNOWLEDGE_TYPES: tuple[str, ...] = ("memory", "procedure", "concept", "design")
DEFAULT_KNOWLEDGE_TYPE = "concept"
# Quantitative types are string-graded accuracy; the others are judged by explanation.
QUANTITATIVE_TYPES = frozenset({"memory", "procedure"})
QUANTITATIVE_GATE = 0.9
QUALITATIVE_GATE = 0.75

# Phase 6 decision D2: a mastery claim needs 3 observed results on 2 distinct days.
MIN_EVIDENCE = 3
MIN_EVIDENCE_DAYS = 2

# Only these event types are observed correctness (server-graded or quiz/mock).
# ``revision`` is a self-rating and ``session``/``study``/``lab``/``outcome`` are activity.
OBSERVED_EVENT_TYPES = frozenset({"practice", "quiz", "grade"})

STAGES: tuple[str, ...] = ("diagnostic", "explain", "practice", "review", "completed")
NEXT_ACTION_BY_STAGE: dict[str, str] = {
    "diagnostic": "probe",
    "explain": "teach",
    "practice": "practice",
    "review": "review",
    "completed": "complete",
}
OVERRIDE_ACTIONS: tuple[str, ...] = ("override", "defer")

# Recency weights for the most recent observed results (oldest -> newest).
_RECENCY_WEIGHTS: tuple[float, ...] = (0.5, 0.7, 0.85, 0.95, 1.0)
# Score cannot exceed this with very few results, so one answer cannot clear a gate.
_CONFIDENCE_CAP: dict[int, float] = {1: 0.5, 2: 0.8}


def gate_threshold(knowledge_type: str) -> float:
    """The mastery bar for ``knowledge_type``. Raises ``ValueError`` if unknown."""
    if knowledge_type not in KNOWLEDGE_TYPES:
        raise ValueError(f"unknown knowledge type: {knowledge_type!r}")
    return QUANTITATIVE_GATE if knowledge_type in QUANTITATIVE_TYPES else QUALITATIVE_GATE


def observed_outcomes(rows: Iterable[tuple[str, float, date]]) -> list[tuple[date, float]]:
    """Filter chronological ``(event_type, value, day)`` rows to observed results.

    Values are clamped to 0..1 (``grade`` values are already scaled to 0..1 by
    their writer; the clamp keeps a bad row from pushing the score out of range).
    """
    out: list[tuple[date, float]] = []
    for event_type, value, day in rows:
        if event_type in OBSERVED_EVENT_TYPES:
            out.append((day, max(0.0, min(1.0, float(value)))))
    return out


def observed_score(values: Sequence[float]) -> float:
    """Recency-weighted accuracy over the last five observed results, capped when thin."""
    if not values:
        return 0.0
    recent = list(values)[-len(_RECENCY_WEIGHTS):]
    weights = _RECENCY_WEIGHTS[-len(recent):]
    score = sum(w * max(0.0, min(1.0, float(v))) for v, w in zip(recent, weights)) / sum(weights)
    return min(score, _CONFIDENCE_CAP.get(len(recent), 1.0))


def evaluate_gate(
    knowledge_type: str,
    observations: Sequence[tuple[date, float]],
    override: str | None = None,
) -> dict:
    """Gate, stage and next action for one objective.

    ``observations`` is chronological ``(day, value)`` from ``observed_outcomes``.
    ``override`` is ``"override"`` (learner declares mastery), ``"defer"`` or ``None``.
    """
    threshold = gate_threshold(knowledge_type)
    if override is not None and override not in OVERRIDE_ACTIONS:
        raise ValueError(f"unknown override action: {override!r}")

    values = [float(v) for _, v in observations]
    n_raw = len(values)
    n_days = len({day for day, _ in observations})
    score = observed_score(values)
    evidence_ok = n_raw >= MIN_EVIDENCE and n_days >= MIN_EVIDENCE_DAYS
    met_by_evidence = evidence_ok and score >= threshold
    last = values[-1] if values else None

    if override == "override":
        cleared, cleared_by, stage = True, "override", "completed"
        reason = "Learner marked this objective as mastered."
    else:
        cleared = met_by_evidence
        cleared_by = "evidence" if met_by_evidence else None
        if n_raw == 0:
            stage = "diagnostic"
            reason = "No observed results yet."
        elif not evidence_ok:
            stage = "explain"
            reason = (
                f"{n_raw} observed result(s) on {n_days} day(s); "
                f"needs {MIN_EVIDENCE} on {MIN_EVIDENCE_DAYS} days."
            )
        elif not met_by_evidence:
            stage = "practice"
            reason = f"Score {score:.2f} is below the {threshold:.2f} gate."
        elif last >= 0.5:
            stage = "completed"
            reason = "Gate cleared by observed results."
        else:
            stage = "review"
            reason = "Gate cleared, but the latest result was a miss."

    return {
        "knowledge_type": knowledge_type,
        "threshold": threshold,
        "score": round(score, 4),
        "n_raw": n_raw,
        "n_days": n_days,
        "evidence_ok": evidence_ok,
        "cleared": cleared,
        "cleared_by": cleared_by,
        "override": override,
        "deferred": override == "defer",
        "stage": stage,
        "next_action": NEXT_ACTION_BY_STAGE[stage],
        "reason": reason,
    }


def next_objective(candidates: Iterable[dict]) -> dict | None:
    """The next objective to work on, or ``None``.

    Each candidate carries ``sort_key`` (for example ``(subject_id, topic_id)``),
    ``stage``, ``deferred`` and ``prereqs_cleared``. Deferred objectives, completed
    ones and ones blocked by an uncleared prerequisite are skipped.
    """
    eligible = [
        c
        for c in candidates
        if not c["deferred"] and c["stage"] != "completed" and c["prereqs_cleared"]
    ]
    if not eligible:
        return None
    best = min(eligible, key=lambda c: c["sort_key"])
    return {**best, "next_action": NEXT_ACTION_BY_STAGE[best["stage"]]}


def map_summary(gates: Iterable[dict]) -> dict:
    """Counts for the mastery map header: totals, cleared, deferred and per stage."""
    gates = list(gates)
    by_stage = {stage: 0 for stage in STAGES}
    for gate in gates:
        by_stage[gate["stage"]] += 1
    return {
        "total": len(gates),
        "cleared": sum(1 for g in gates if g["cleared"]),
        "deferred": sum(1 for g in gates if g["deferred"]),
        "by_stage": by_stage,
    }


__all__ = [
    "KNOWLEDGE_TYPES",
    "DEFAULT_KNOWLEDGE_TYPE",
    "QUANTITATIVE_GATE",
    "QUALITATIVE_GATE",
    "MIN_EVIDENCE",
    "MIN_EVIDENCE_DAYS",
    "OBSERVED_EVENT_TYPES",
    "STAGES",
    "OVERRIDE_ACTIONS",
    "gate_threshold",
    "observed_outcomes",
    "observed_score",
    "evaluate_gate",
    "next_objective",
    "map_summary",
]

# Copyright 2025 Data Intelligence Lab, The University of Hong Kong
#
# Adapted for Cortex from DeepTutor (Apache License 2.0):
#   deeptutor/learning/policy.py  (gate threshold, stage and next-action ideas)
#   deeptutor/learning/mastery.py (recency-weighted score with low-evidence cap)
# Changes: rewritten as pure functions over Cortex LearningEvent rows; knowledge
# types are Cortex's; accuracy cannot clear a qualitative type (only a learner
# override does); the evidence minimum (3 results on 2 days, Phase 6 decision D2)
# and the master/defer override model are Cortex-specific. See
# backend/app/services/deeptutor/NOTICE and LICENSE.
"""Mastery-gated advancement policy (GAP-01), pure with no I/O.

``evaluate_gate`` answers "is this objective mastered, and what stage is the
learner in?" from observed results only. Self-rated revisions, study minutes,
labs and other activity never open a gate (Phase 6 decision D3). An objective
needs at least ``MIN_EVIDENCE`` observed results on ``MIN_EVIDENCE_DAYS``
distinct days before any mastery claim is made (decision D2).

Memory and procedure are quantitative: observed accuracy can clear them at
``QUANTITATIVE_GATE``. Concept and design are qualitative: accuracy never clears
them, so they stay open until the learner overrides them (``master``). A
``defer`` postpones an objective until ``defer_until`` (or until reopened).
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from datetime import date
from app.services.kb.day_window import local_today

KNOWLEDGE_TYPES: tuple[str, ...] = ("memory", "procedure", "concept", "design")
DEFAULT_KNOWLEDGE_TYPE = "concept"
QUANTITATIVE_TYPES = frozenset({"memory", "procedure"})
QUANTITATIVE_GATE = 0.9

# Phase 6 decision D2: a mastery claim needs 3 observed results on 2 distinct days.
MIN_EVIDENCE = 3
MIN_EVIDENCE_DAYS = 2
# P6-07 decision D15 (default applied by the orchestrator, owner not yet decided): the results must
# come from at least 3 distinct items, so one question repeated cannot clear a gate (W4 D-1).
MIN_DISTINCT_ITEMS = 3
# P6-07 decision D16 (default applied by the orchestrator, owner not yet decided): AI-graded
# ``grade`` results count at 0.6 weight (W4 D-5). Other observed results count at 1.0.
GRADE_WEIGHT = 0.6

# P6-09 decisions D2, D4, D11, D12 (default applied by the orchestrator, owner not yet decided):
# one estimator (the gate score below), six display states, confidence computed on read.
# Band cut-offs follow LEARNER_STATE_ARCHITECTURE section 5. The score is recency-weighted by
# result order, never by elapsed days, so inactivity changes nothing (ground rule 3; D35 note in
# the eval report).
MASTERY_METHOD = "gate-recency-v1"
STATES: tuple[str, ...] = (
    "not_assessed",
    "insufficient_evidence",
    "learning",
    "developing",
    "proficient",
    "strong",
)
LEARNING_MAX = 0.40
DEVELOPING_MAX = 0.60
PROFICIENT_MAX = 0.80
STRONG_MIN_CONFIDENCE = 0.60
# confidence = n_eff / (n_eff + CONFIDENCE_PRIOR); an unvalidated constant (architecture section 5).
CONFIDENCE_PRIOR = 3.0

# Only these event types are observed correctness (server-graded or quiz/mock).
# ``revision`` is a self-rating and ``session``/``study``/``lab``/``outcome`` are activity.
OBSERVED_EVENT_TYPES = frozenset({"practice", "quiz", "grade"})

# Stage names follow architecture §6 (not_started default); next actions follow §5.4.
STAGES: tuple[str, ...] = ("not_started", "explain", "practice", "completed")
NEXT_ACTION_BY_STAGE: dict[str, str] = {
    "not_started": "probe",
    "explain": "teach",
    "practice": "practice",
    "completed": "complete",
}
OVERRIDE_ACTIONS: tuple[str, ...] = ("master", "defer")

# F3 (FIX_E D11 option 2; default applied by the orchestrator, owner not yet decided): the score reads the last
# ten observed results, weighted by a linear ramp from 0.5 (oldest) to 1.0 (newest). Was: last five, weights
# (0.5, 0.7, 0.85, 0.95, 1.0). The ramp endpoints are a choice, not validated.
_RECENCY_WINDOW = 10
_RECENCY_WEIGHTS: tuple[float, ...] = tuple(
    0.5 + 0.5 * i / (_RECENCY_WINDOW - 1) for i in range(_RECENCY_WINDOW)
)
# Score cannot exceed this with very few results, so one answer cannot clear a gate.
_CONFIDENCE_CAP: dict[int, float] = {1: 0.5, 2: 0.8}


def gate_threshold(knowledge_type: str) -> float | None:
    """The accuracy bar for a quantitative type, ``None`` for qualitative types."""
    if knowledge_type not in KNOWLEDGE_TYPES:
        raise ValueError(f"unknown knowledge type: {knowledge_type!r}")
    return QUANTITATIVE_GATE if knowledge_type in QUANTITATIVE_TYPES else None


def observed_outcomes(rows: Iterable[tuple]) -> list[tuple[date, float, float, object]]:
    """Filter chronological rows to observed results as ``(day, value, weight, item_key)``.

    Rows are ``(event_type, value, day)`` or ``(event_type, value, day, item_key)``. A row without
    an item key gets ``None``. Values are clamped to 0..1 so a bad row cannot push the score out of range.
    """
    out: list[tuple[date, float, float, object]] = []
    for row in rows:
        event_type, value, day = row[0], row[1], row[2]
        item_key = row[3] if len(row) > 3 else None
        if event_type in OBSERVED_EVENT_TYPES:
            weight = GRADE_WEIGHT if event_type == "grade" else 1.0
            out.append((day, max(0.0, min(1.0, float(value))), weight, item_key))
    return out


def observed_score(values: Sequence[float], weights: Sequence[float] | None = None) -> float:
    """Recency-weighted accuracy over the last ``_RECENCY_WINDOW`` observed results, capped when thin.

    ``weights`` (one per value, default 1.0) scale each result's recency weight.
    """
    if not values:
        return 0.0
    vals = list(values)
    ws = [1.0] * len(vals) if weights is None else list(weights)
    recent = vals[-len(_RECENCY_WEIGHTS):]
    recent_ws = ws[-len(recent):]
    combined = [r * w for r, w in zip(_RECENCY_WEIGHTS[-len(recent):], recent_ws)]
    total = sum(combined)
    if total <= 0:
        return 0.0
    score = sum(c * max(0.0, min(1.0, float(v))) for v, c in zip(recent, combined)) / total
    return min(score, _CONFIDENCE_CAP.get(len(recent), 1.0))


def _normalise(observations: Sequence[tuple]) -> list[tuple[date, float, float, object]]:
    """Accept ``(day, value)`` (legacy: weight 1.0, its own item) or ``(day, value, weight, item_key)``."""
    out: list[tuple[date, float, float, object]] = []
    for index, obs in enumerate(observations):
        if len(obs) == 2:
            day, value = obs
            out.append((day, float(value), 1.0, ("legacy", index)))
        else:
            day, value, weight, item = obs
            out.append((day, float(value), float(weight), item if item is not None else ("legacy", index)))
    return out


def confidence_for(n_eff: float) -> float:
    """Evidence confidence in 0..1 from the effective item count (computed on read, D12)."""
    return max(0.0, n_eff) / (max(0.0, n_eff) + CONFIDENCE_PRIOR)


def state_for(
    score: float,
    n_raw: int,
    n_days: int,
    confidence: float,
    n_items: int | None = None,
) -> str:
    """The six-state label from the gate score and its evidence counts (P6-09).

    ``not_assessed`` has no observed result. ``insufficient_evidence`` has fewer than
    ``MIN_EVIDENCE`` results, fewer than ``MIN_EVIDENCE_DAYS`` days, or (when ``n_items`` is given)
    fewer than ``MIN_DISTINCT_ITEMS`` distinct items. Above that the score picks the band. A score of
    0.80 or more is ``strong`` only with confidence >= 0.60; otherwise it is ``proficient``
    (default applied by the orchestrator, owner not yet decided: the spec leaves that case open).
    """
    if n_raw <= 0:
        return "not_assessed"
    if n_raw < MIN_EVIDENCE or n_days < MIN_EVIDENCE_DAYS:
        return "insufficient_evidence"
    if n_items is not None and n_items < MIN_DISTINCT_ITEMS:
        return "insufficient_evidence"
    if score < LEARNING_MAX:
        return "learning"
    if score < DEVELOPING_MAX:
        return "developing"
    if score < PROFICIENT_MAX:
        return "proficient"
    return "strong" if confidence >= STRONG_MIN_CONFIDENCE else "proficient"


def state_reason(state: str, score: float, n_raw: int, n_days: int, n_items: int, confidence: float) -> str:
    """One fixed-template sentence that explains the state from the stored evidence."""
    counts = f"{n_raw} observed result(s) on {n_days} day(s) from {n_items} item(s)"
    if state == "not_assessed":
        return "No observed results yet."
    if state == "insufficient_evidence":
        return (
            f"{counts}; needs {MIN_EVIDENCE} on {MIN_EVIDENCE_DAYS} days "
            f"and {MIN_DISTINCT_ITEMS} distinct items."
        )
    label = state.replace("_", " ")
    if state == "proficient" and score >= PROFICIENT_MAX:
        return (
            f"{counts}; score {score:.2f} but confidence {confidence:.2f} "
            f"is below {STRONG_MIN_CONFIDENCE:.2f}, so not strong yet."
        )
    return f"{counts}; score {score:.2f}, confidence {confidence:.2f}: {label}."


def evaluate_gate(
    knowledge_type: str,
    observations: Sequence[tuple[date, float]],
    override: str | None = None,
    defer_until: date | None = None,
    today: date | None = None,
) -> dict:
    """Gate, stage and next action for one objective.

    ``observations`` is chronological, from ``observed_outcomes``: ``(day, value, weight, item_key)``.
    The older ``(day, value)`` form is still accepted (weight 1.0, each result its own item).
    ``override`` is ``"master"``, ``"defer"`` or ``None``. A deferral with
    ``defer_until`` ends on that date; without a date it lasts until reopened.
    """
    threshold = gate_threshold(knowledge_type)
    if override is not None and override not in OVERRIDE_ACTIONS:
        raise ValueError(f"unknown override action: {override!r}")
    today = today or local_today()

    obs = _normalise(observations)
    values = [v for _, v, _, _ in obs]
    weights = [w for _, _, w, _ in obs]
    n_raw = len(obs)
    n_days = len({day for day, *_ in obs})
    n_items = len({item for *_, item in obs})
    score = observed_score(values, weights)
    # Effective items: each distinct item counts once, at its highest weight (repeats add nothing).
    best: dict = {}
    for _, _, weight, item in obs:
        best[item] = max(best.get(item, 0.0), weight)
    confidence = confidence_for(sum(best.values()))
    state = state_for(score, n_raw, n_days, confidence, n_items)
    evidence_ok = n_raw >= MIN_EVIDENCE and n_days >= MIN_EVIDENCE_DAYS and n_items >= MIN_DISTINCT_ITEMS
    quantitative = threshold is not None
    met_by_evidence = quantitative and evidence_ok and score >= threshold
    deferred = override == "defer" and (defer_until is None or defer_until > today)

    missing: list[str] = []
    if override == "master":
        cleared, cleared_by, stage = True, "override", "completed"
        reason = "Learner marked this objective as mastered."
    else:
        cleared = met_by_evidence
        cleared_by = "evidence" if met_by_evidence else None
        if n_raw < MIN_EVIDENCE:
            missing.append(f"{MIN_EVIDENCE - n_raw} more observed result(s)")
        if n_days < MIN_EVIDENCE_DAYS:
            missing.append(f"results on {MIN_EVIDENCE_DAYS - n_days} more day(s)")
        if n_items < MIN_DISTINCT_ITEMS:
            missing.append(f"{MIN_DISTINCT_ITEMS - n_items} more distinct item(s)")
        if not quantitative:
            missing.append("an explanation check or a manual override (accuracy cannot clear this type)")
        elif evidence_ok and score < threshold:
            missing.append(f"accuracy of {threshold:.2f} (now {score:.2f})")
        if n_raw == 0:
            stage = "not_started"
            reason = "No observed results yet."
        elif cleared:
            stage, reason = "completed", "Gate cleared by observed results."
        elif not evidence_ok:
            stage = "explain"
            reason = (
                f"{n_raw} observed result(s) on {n_days} day(s) from {n_items} item(s); "
                f"needs {MIN_EVIDENCE} on {MIN_EVIDENCE_DAYS} days and {MIN_DISTINCT_ITEMS} distinct items."
            )
        else:
            stage = "practice"
            reason = (
                f"Score {score:.2f} is below the {threshold:.2f} gate."
                if quantitative
                else "Qualitative objective: needs an explanation check or a manual override."
            )

    return {
        "knowledge_type": knowledge_type,
        "threshold": threshold,
        "score": round(score, 4),
        "n_raw": n_raw,
        "n_days": n_days,
        "n_items": n_items,
        "confidence": round(confidence, 4),
        "state": state,
        "method": MASTERY_METHOD,
        "state_reason": state_reason(state, score, n_raw, n_days, n_items, confidence),
        "evidence_ok": evidence_ok,
        "cleared": cleared,
        "cleared_by": cleared_by,
        "missing": missing,
        "override": override,
        "deferred": deferred,
        "stage": stage,
        "next_action": NEXT_ACTION_BY_STAGE[stage],
        "reason": reason,
    }


__all__ = [
    "KNOWLEDGE_TYPES",
    "DEFAULT_KNOWLEDGE_TYPE",
    "QUANTITATIVE_TYPES",
    "QUANTITATIVE_GATE",
    "MIN_EVIDENCE",
    "MIN_EVIDENCE_DAYS",
    "OBSERVED_EVENT_TYPES",
    "MASTERY_METHOD",
    "STATES",
    "confidence_for",
    "state_for",
    "state_reason",
    "STAGES",
    "OVERRIDE_ACTIONS",
    "gate_threshold",
    "observed_outcomes",
    "observed_score",
    "evaluate_gate",
]

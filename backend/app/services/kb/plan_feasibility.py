"""Plan feasibility for the daily planner (P8-03). Pure: no DB, no clock.

Minutes are wall-clock minutes from midnight. ``assess`` answers: how much
time is free, how much did the plan schedule, does it fit, which fixed or
planned blocks overlap, and what to change for each item that did not fit.
"""

from __future__ import annotations

from collections.abc import Iterable

Span = tuple[int, int]
Labelled = tuple[int, int, str]


def fmt(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def free_minutes(window: Span, busy: Iterable[Span]) -> int:
    """Minutes of ``window`` not covered by any busy span (overlaps counted once)."""
    lo, hi = window
    merged: list[list[int]] = []
    for start, end in sorted(busy):
        start, end = max(start, lo), min(end, hi)
        if end <= start:
            continue
        if merged and start <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    covered = sum(end - start for start, end in merged)
    return max(0, (hi - lo) - covered)


def find_conflicts(items: list[Labelled]) -> list[str]:
    """One message per overlapping pair. Touching spans (a end == b start) do not overlap."""
    ordered = sorted(items, key=lambda item: (item[0], item[1]))
    messages: list[str] = []
    for index, first in enumerate(ordered):
        for second in ordered[index + 1 :]:
            if second[0] >= first[1]:
                break
            messages.append(
                f"{first[2]} {fmt(first[0])}-{fmt(first[1])} overlaps "
                f"{second[2]} {fmt(second[0])}-{fmt(second[1])}"
            )
    return messages


def assess(
    *,
    window: Span,
    fixed: list[Labelled],
    placed: list[Labelled],
    unscheduled: list[tuple[str, int]],
    stored: list[Labelled] | None = None,
    budget: int | None = None,
) -> dict:
    """Feasibility of ``placed`` inside ``window`` around ``fixed`` busy time.

    ``feasible`` is ``scheduled_minutes <= available_minutes`` and, when
    ``budget`` (planned-study minutes allowed) is given, ``scheduled_minutes <=
    budget``. ``fixed`` is the time the plan cannot use. ``stored`` is every row
    on the day, including the planner rows a new plan replaces; overlaps among
    them go to ``conflicts`` (a replaced row still overlaps). Placed blocks never
    overlap ``fixed``, so they are not checked again. Each unscheduled item gets
    one adjustment that names it.
    """
    scheduled = sum(end - start for start, end, _ in placed)
    available = free_minutes(window, [(start, end) for start, end, _ in fixed])
    return {
        "scheduled_minutes": scheduled,
        "available_minutes": available,
        "feasible": scheduled <= available and (budget is None or scheduled <= budget),
        "conflicts": find_conflicts(fixed if stored is None else stored),
        "adjustments": [
            f"Move '{label}' to another day, or shorten it to fit a free gap"
            for label, _minutes in unscheduled
        ],
    }

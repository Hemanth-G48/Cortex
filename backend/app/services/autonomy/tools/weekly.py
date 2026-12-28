"""Tool adapters: weekly review, learning analytics and the next-week draft (PHASE9 §2.7 workflow 5)."""

from __future__ import annotations

from app.services.autonomy.tools.common import verify_result
from app.services.kb import learning_analytics
from app.services.kb import weekly_review as weekly_review_service

#: Analytics metrics quoted in the draft text.
_DRAFT_METRICS = ("consistency", "planned_vs_completed", "revision_completion", "practice_accuracy")


def handle_weekly_review(db, ctx, payload) -> dict:
    """``weekly.review`` (L0) — ``weekly_review.weekly_review`` (no writes)."""
    return weekly_review_service.weekly_review(db, ctx.user_id)


def verify_weekly_review(db, ctx, payload, result) -> dict:
    result = result or {}
    start, end = result.get("week_start"), result.get("week_end")
    activity = result.get("activity")
    expected = {"has_week_bounds": True, "has_activity": True}
    observed = {
        "has_week_bounds": bool(start and end),
        "has_activity": isinstance(activity, dict),
    }
    ok = observed["has_week_bounds"] and observed["has_activity"] and "derived_goals" in result
    return verify_result(expected, observed, ok=ok)


def handle_analytics_summary(db, ctx, payload) -> dict:
    """``analytics.summary`` (L0) — ``learning_analytics.analytics_for_user`` (evidence only)."""
    return learning_analytics.analytics_for_user(db, ctx.user_id)


def verify_analytics_summary(db, ctx, payload, result) -> dict:
    metrics = (result or {}).get("metrics")
    names = sorted(metrics.keys()) if isinstance(metrics, dict) else []
    well_formed = bool(names) and all(
        isinstance(m, dict) and "definition" in m and "value" in m for m in (metrics or {}).values()
    )
    expected = {"metric_count": len(names), "well_formed": True}
    observed = {"metric_count": len(names), "well_formed": well_formed}
    ok = well_formed and len(names) > 0
    return verify_result(expected, observed, ok=ok)


def handle_weekly_draft_next(db, ctx, payload) -> dict:
    """``weekly.draft_next`` (L1) — next-week recommendations as draft text only (no row written)."""
    review = weekly_review_service.weekly_review(db, ctx.user_id)
    analytics = learning_analytics.analytics_for_user(db, ctx.user_id)
    weak = list(review.get("weak_topics") or [])
    metrics = analytics.get("metrics") or {}
    lines: list[str] = ["# Next week — draft", ""]
    lines.append(
        f"Draft recommendations after the week {review.get('week_start')} to {review.get('week_end')}."
    )
    lines.append("")
    lines.append("## Weak topics to revisit")
    if weak:
        for item in weak[:5]:
            name = item.get("topic_name") or item.get("name") or "topic"
            lines.append(f"- {name} ({item.get('state') or 'unassessed'})")
    else:
        lines.append("- No weak topics observed this week.")
    lines.append("")
    lines.append("## Signals from the 28-day analytics window")
    for name in _DRAFT_METRICS:
        metric = metrics.get(name) or {}
        lines.append(f"- {name}: {metric.get('value')}")
    lines.append("")
    lines.append("## Suggested goals for next week")
    derived = list(review.get("derived_goals") or [])
    if derived:
        for goal in derived[:5]:
            if isinstance(goal, dict):
                label = goal.get("title") or goal.get("goal") or goal.get("text") or ""
            else:
                label = str(goal)
            lines.append(f"- {str(label)[:200]}")
    else:
        lines.append("- Keep the current goals; confirm any change through the goals confirm route.")
    lines.append("")
    lines.append("_Draft text only: confirm through the existing goals confirm route._")
    text = "\n".join(lines)
    return {
        "week_start": review.get("week_start"),
        "week_end": review.get("week_end"),
        "draft_text": text,
        "weak_topic_count": len(weak),
        "text_only": True,
    }


def verify_weekly_draft_next(db, ctx, payload, result) -> dict:
    result = result or {}
    text = result.get("draft_text") or ""
    expected = {"text_nonempty": True, "text_only": True, "weak_topics": result.get("weak_topic_count")}
    observed = {
        "text_nonempty": bool(str(text).strip()),
        "text_only": result.get("text_only") is True,
        "weak_topics": result.get("weak_topic_count"),
    }
    ok = observed["text_nonempty"] and observed["text_only"] and isinstance(text, str)
    return verify_result(expected, observed, ok=ok)

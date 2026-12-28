"""Tool adapters: the unified recommendation list and the decision-2 dismiss candidate (PHASE9 §2.7, §5.1 dec 2)."""

from __future__ import annotations

from app.models import IntelState
from app.services.autonomy.tools.common import verify_result
from app.services.kb import next_action as next_action_service
from app.services.kb import recommendations as rec_service


def handle_recommendations_list(db, ctx, payload) -> dict:
    """``recommendations.list`` (L0) — the unified list, dismissals and caps applied."""
    return rec_service.list_recommendations(
        db, ctx.user_id, limit=payload.limit, commit_impressions=False
    )


def verify_recommendations_list(db, ctx, payload, result) -> dict:
    items = list((result or {}).get("items") or [])
    with_ids = all(isinstance(i, dict) and i.get("id") for i in items)
    expected = {"total": len(items), "items_have_ids": True, "within_limit": True}
    observed = {
        "total": (result or {}).get("total"),
        "items_have_ids": with_ids,
        "within_limit": len(items) <= payload.limit,
    }
    ok = observed["total"] == len(items) and with_ids and observed["within_limit"]
    return verify_result(expected, observed, ok=ok)


def handle_recommendations_dismiss(db, ctx, payload) -> dict:
    """``recommendations.dismiss`` (L3 candidate b, decision 2) — hide one current item."""
    state = rec_service.dismiss(db, ctx.user_id, payload.item_id)
    return {"item_id": payload.item_id, "state": state, "undismissable": True}


def verify_recommendations_dismiss(db, ctx, payload, result) -> dict:
    row = (
        db.query(IntelState)
        .filter(
            IntelState.user_id == ctx.user_id,
            IntelState.kind == next_action_service.SUPPRESS_KIND,
            IntelState.item_key == payload.item_id,
        )
        .first()
    )
    expected = {"item_id": payload.item_id, "status": "dismissed"}
    observed = {"item_id": payload.item_id, "status": row.status if row is not None else None}
    return verify_result(expected, observed)


def compensate_recommendations_dismiss(db, ctx, payload, result) -> dict:
    """Undismiss: ``recommendations.restore`` removes the suppression row."""
    rec_service.restore(db, ctx.user_id, payload.item_id)
    return {"item_id": payload.item_id, "restored": True, "status": "active"}

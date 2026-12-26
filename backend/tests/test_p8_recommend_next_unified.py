"""Phase 8 W-J(2): GET /api/kb/recommend/next is derived from the unified recommendation list (R5).

The route returns topic items only (NextUpCard reads ready, blocked_by and reasons, which only topics
have). Each topic keeps every key next_action.recommend returned, with the same values, and gains the
unified fields additively. Dismissals hide a topic from the list and from this route alike.
"""
from __future__ import annotations

import pytest

from app.services.kb import next_action as next_action_service
from app.services.kb import recommendations as rec_service
from app.services.security import decode_bearer_token

SYLLABUS = """\
# Linear Algebra

Fall 2026

## Unit 1: Foundations
- Linear algebra review
- Probability review

## Unit 2: Regression
- Linear regression
- Gradient descent
"""


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _signup(client, uname="wj2-user", email="wj2@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "WJ2", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _vault(client, token):
    r = client.post("/api/subjects/import", json={"text": SYLLABUS}, headers=_auth(token))
    profile = r.json()["profile"]
    profile = client.post(f"/api/subjects/{profile['id']}/confirm", json={}, headers=_auth(token)).json()["profile"]
    client.post(f"/api/subjects/{profile['id']}/topics/generate", headers=_auth(token))


class TestUnifiedNextRoute:
    def test_items_are_unified_topic_items_with_legacy_keys(self, client):
        token = _signup(client)
        _vault(client, token)
        items = client.get("/api/kb/recommend/next?limit=5", headers=_auth(token)).json()["items"]
        assert items
        for item in items:
            assert item["id"] == f"study:{item['topic_id']}"
            assert item["domain"] == "study"
            assert item["evidence"], "every unified item carries evidence"
            assert item["expires_at"] and item["reevaluate_when"]
            # Legacy keys the card reads are still there.
            for key in ("topic_name", "subject_id", "reasons", "ready", "blocked_by", "session_length_mins"):
                assert key in item

    def test_legacy_values_match_next_action_recommend(self, client, db_session):
        token = _signup(client, "wj2-eq", "wj2-eq@test.com")
        _vault(client, token)
        user_id = decode_bearer_token(token)["user_id"]
        legacy = next_action_service.recommend(db_session, user_id, limit=5)
        items = client.get("/api/kb/recommend/next?limit=5", headers=_auth(token)).json()["items"]
        by_topic = {i["topic_id"]: i for i in items}
        assert legacy
        for old in legacy:
            new = by_topic[old["topic_id"]]
            for key, value in old.items():
                assert new[key] == value, key

    def test_route_items_are_all_in_the_unified_ranking(self, client, db_session):
        token = _signup(client, "wj2-agree", "wj2-agree@test.com")
        _vault(client, token)
        user_id = decode_bearer_token(token)["user_id"]
        ranked_ids = {i["id"] for i in rec_service._ranked(db_session, user_id, cap=None)}
        route_ids = {i["id"] for i in client.get("/api/kb/recommend/next?limit=5", headers=_auth(token)).json()["items"]}
        assert route_ids
        assert route_ids <= ranked_ids

    def test_dismissed_topic_leaves_both_surfaces(self, client, db_session):
        token = _signup(client, "wj2-dis", "wj2-dis@test.com")
        _vault(client, token)
        first = client.get("/api/kb/recommend/next?limit=1", headers=_auth(token)).json()["items"][0]
        client.post(f"/api/kb/recommendations/{first['id']}/dismiss", headers=_auth(token))
        after = client.get("/api/kb/recommend/next?limit=5", headers=_auth(token)).json()["items"]
        assert all(i["id"] != first["id"] for i in after)
        user_id = decode_bearer_token(token)["user_id"]
        listed = rec_service.list_recommendations(db_session, user_id, limit=5)["items"]
        assert all(i["id"] != first["id"] for i in listed)

    def test_limit_is_respected_and_ranks_are_sequential(self, client):
        token = _signup(client, "wj2-lim", "wj2-lim@test.com")
        _vault(client, token)
        items = client.get("/api/kb/recommend/next?limit=2", headers=_auth(token)).json()["items"]
        assert len(items) <= 2
        assert [i["rank"] for i in items] == list(range(1, len(items) + 1))

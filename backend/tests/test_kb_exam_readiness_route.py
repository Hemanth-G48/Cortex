"""P6-27 route: GET /api/kb/exam-readiness/{subject_id} returns buckets for the caller only, never a grade."""
from __future__ import annotations


def _signup(client, uname="ready-user", email="ready@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Ready", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def test_p6_readiness_route_no_topics_returns_empty_buckets(client):
    token = _signup(client)
    resp = client.get("/api/kb/exam-readiness/999", headers=_auth(token))
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["topic_count"] == 0
    assert body["confidence"] == "none"
    assert set(body["buckets"]) == {"strong", "weak", "insufficient_evidence", "prerequisite_gaps"}
    assert all(v == [] for v in body["buckets"].values())
    assert not any(k in body for k in ("percent", "percentage", "grade", "score"))

"""P6-29 route: GET /api/kb/learning-analytics returns evidence-only metrics for the caller, each with its definition."""
from __future__ import annotations

EXPECTED_METRICS = {
    "topic_progress", "mastery_trend", "revision_completion", "practice_accuracy",
    "consistency", "planned_vs_completed", "weak_topic_distribution", "readiness_evidence",
}


def _signup(client, uname="analytics-user", email="analytics@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Analytics", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def test_p6_learning_analytics_route_returns_definitions(client):
    # The shared client fixture overrides current_user, so the 401 path is not exercised here. The route uses the same
    # dependency as the P6-27 readiness route.
    token = _signup(client)
    resp = client.get("/api/kb/learning-analytics", headers=_auth(token))

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert set(body["metrics"]) == EXPECTED_METRICS
    for name, metric in body["metrics"].items():
        assert metric["definition"].strip(), name
    assert "productivity score" in body["excluded"]
    assert not any(k in body["metrics"] for k in ("grade", "score", "percent", "productivity"))

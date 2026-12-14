"""Tests for the Study Plans feature (Groups 6-7)."""
from __future__ import annotations

import json

from app.models import StudyPlan
from app.services import ai_client


def test_seeded_study_plan(client):
    resp = client.get("/api/study-plans")
    assert resp.status_code == 200
    plans = resp.json()
    assert len(plans) >= 1
    assert plans[0]["subject"]
    assert len(plans[0]["weeks"]) == 4


def test_study_plan_crud(client):
    resp = client.post("/api/study-plans", json={
        "subject": "Calculus Final",
        "exam_date": "2026-06-01",
        "weeks": [
            {"week": 1, "topic": "Limits", "tasks": ["Read Ch 1", "Practice problems"]},
            {"week": 2, "topic": "Derivatives", "tasks": ["Read Ch 2", "Past exams"]},
        ],
    })
    assert resp.status_code == 200
    created = resp.json()
    assert created["id"]
    assert created["subject"] == "Calculus Final"
    assert len(created["weeks"]) == 2
    assert created["weeks"][0]["tasks"][0] == "Read Ch 1"

    resp = client.get(f"/api/study-plans/{created['id']}")
    assert resp.json()["weeks"][1]["topic"] == "Derivatives"

    resp = client.delete(f"/api/study-plans/{created['id']}")
    assert resp.status_code == 200
    assert client.get(f"/api/study-plans/{created['id']}").status_code == 404


def test_ai_study_plan_endpoint_fallback(client, monkeypatch):
    monkeypatch.setattr(ai_client, "ai_available", lambda: False)
    resp = client.post("/api/ai/study-plan", json={"subject": "Physics Midterm", "exam_date": "2026-05-20"})
    assert resp.status_code == 200
    data = resp.json()
    assert data["ai_used"] is False
    assert data["plan"]["subject"] == "Physics Midterm"
    assert data["plan"]["exam_date"] == "2026-05-20"
    assert len(data["plan"]["weeks"]) == 4


def _signup(client, name: str, username: str, email: str, password: str = "pass123"):
    resp = client.post("/api/auth/signup", json={
        "name": name, "username": username, "email": email,
        "password": password, "role": "student",
    })
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def test_update_study_plan_replaces_fields_and_keeps_created_at(client):
    created = client.post("/api/study-plans", json={
        "subject": "Before Edit",
        "exam_date": "2026-06-01",
        "weeks": [{"week": 1, "topic": "Limits", "tasks": ["Read Ch 1"]}],
    })
    assert created.status_code == 200, created.text
    plan_id = created.json()["id"]
    created_at = created.json()["created_at"]

    resp = client.put(f"/api/study-plans/{plan_id}", json={
        "subject": "After Edit",
        "exam_date": "2026-06-15",
        "weeks": [
            {"week": 1, "topic": "Limits", "tasks": ["Read Ch 1", "Practice"]},
            {"week": 2, "topic": "Derivatives", "tasks": ["Read Ch 2"]},
        ],
    })
    assert resp.status_code == 200, resp.text
    updated = resp.json()
    assert updated["subject"] == "After Edit"
    assert updated["exam_date"] == "2026-06-15"
    assert updated["weeks"][0]["tasks"] == ["Read Ch 1", "Practice"]
    assert updated["weeks"][1]["topic"] == "Derivatives"
    assert updated["created_at"] == created_at

    # The edit survives a reload (fresh read from the database).
    reloaded = client.get(f"/api/study-plans/{plan_id}").json()
    assert reloaded["subject"] == "After Edit"
    assert len(reloaded["weeks"]) == 2


def test_extra_week_fields_round_trip_through_update(client):
    created = client.post("/api/study-plans", json={
        "subject": "KB Plan",
        "exam_date": None,
        "weeks": [{
            "week": 1,
            "topic": "Algebra",
            "tasks": ["Study Algebra"],
            "topic_ids": [11, 12],
            "chunk_refs": ["doc-1#chunk-3"],
            "hours_estimate": 4.5,
        }],
    })
    assert created.status_code == 200, created.text
    plan_id = created.json()["id"]

    resp = client.put(f"/api/study-plans/{plan_id}", json={
        "subject": "KB Plan Edited",
        "exam_date": None,
        "weeks": [{
            "week": 1,
            "topic": "Algebra II",
            "tasks": ["Study Algebra II"],
            "topic_ids": [11, 12],
            "chunk_refs": ["doc-1#chunk-3"],
            "hours_estimate": 4.5,
        }],
    })
    assert resp.status_code == 200, resp.text
    week = resp.json()["weeks"][0]
    assert week["topic"] == "Algebra II"
    assert week["topic_ids"] == [11, 12]
    assert week["chunk_refs"] == ["doc-1#chunk-3"]
    assert week["hours_estimate"] == 4.5


def test_update_with_empty_subject_returns_422(client):
    created = client.post("/api/study-plans", json={
        "subject": "Keep Me",
        "exam_date": None,
        "weeks": [{"week": 1, "topic": "Intro", "tasks": []}],
    })
    assert created.status_code == 200, created.text
    plan_id = created.json()["id"]

    resp = client.put(f"/api/study-plans/{plan_id}", json={
        "subject": "   ",
        "exam_date": None,
        "weeks": [],
    })
    assert resp.status_code == 422

    # The stored plan is untouched.
    assert client.get(f"/api/study-plans/{plan_id}").json()["subject"] == "Keep Me"


def test_another_users_plan_returns_404_on_get_put_and_delete(client):
    token_a = _signup(client, "Plan Owner A", "plan-a", "plan-a@test.com")
    token_b = _signup(client, "Plan Owner B", "plan-b", "plan-b@test.com")

    created = client.post("/api/study-plans", json={
        "subject": "A's Private Plan",
        "exam_date": None,
        "weeks": [{"week": 1, "topic": "Secrets", "tasks": ["Hidden"]}],
    }, headers={"Authorization": f"Bearer {token_a}"})
    assert created.status_code == 200, created.text
    plan_id = created.json()["id"]

    # B cannot see A's plan in the list either.
    listing = client.get("/api/study-plans", headers={"Authorization": f"Bearer {token_b}"})
    assert all(p["id"] != plan_id for p in listing.json())

    get_resp = client.get(
        f"/api/study-plans/{plan_id}",
        headers={"Authorization": f"Bearer {token_b}"},
    )
    assert get_resp.status_code == 404

    put_resp = client.put(f"/api/study-plans/{plan_id}", json={
        "subject": "Hijacked",
        "exam_date": None,
        "weeks": [],
    }, headers={"Authorization": f"Bearer {token_b}"})
    assert put_resp.status_code == 404

    delete_resp = client.delete(
        f"/api/study-plans/{plan_id}",
        headers={"Authorization": f"Bearer {token_b}"},
    )
    assert delete_resp.status_code == 404

    # A's plan is untouched by B's attempts.
    still_there = client.get(
        f"/api/study-plans/{plan_id}",
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert still_there.status_code == 200
    assert still_there.json()["subject"] == "A's Private Plan"


def test_ownerless_legacy_plan_is_visible(client, db_session):
    plan = StudyPlan(
        user_id=None,
        subject="Legacy Seeded Plan",
        exam_date=None,
        weeks_json=json.dumps(
            [{"week": 1, "topic": "Orientation", "tasks": ["Read syllabus"]}],
            ensure_ascii=False,
        ),
    )
    db_session.add(plan)
    db_session.commit()

    resp = client.get(f"/api/study-plans/{plan.id}")
    assert resp.status_code == 200
    assert resp.json()["subject"] == "Legacy Seeded Plan"

    listing = client.get("/api/study-plans")
    assert any(p["id"] == plan.id for p in listing.json())

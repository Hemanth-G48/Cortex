"""user_id contract: writes work without user_id (single local owner), and an
explicit user_id is still honoured.

Covers the write routes the API contract audit flagged: habits, projects,
life areas and mission tasks.
"""

import pytest

from app.models import User


@pytest.fixture
def second_user(db_session):
    user = User(name="Second owner")
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user.id


# Habits
def test_habit_create_without_user_id_uses_owner(client):
    resp = client.post("/api/habits", json={"name": "No owner sent"})
    assert resp.status_code == 200
    assert resp.json()["user_id"] == 1


def test_habit_create_honours_explicit_user_id(client, second_user):
    resp = client.post("/api/habits", json={"name": "Explicit", "user_id": second_user})
    assert resp.status_code == 200
    assert resp.json()["user_id"] == second_user


def test_habit_update_without_user_id_keeps_owner(client, second_user):
    habit = client.post("/api/habits", json={"name": "Keep", "user_id": second_user}).json()
    resp = client.put(f"/api/habits/{habit['id']}", json={"name": "Renamed"})
    assert resp.status_code == 200
    assert resp.json()["name"] == "Renamed"
    assert resp.json()["user_id"] == second_user


# Projects
def test_project_create_without_user_id_uses_owner(client):
    resp = client.post("/api/projects", json={"name": "Thesis"})
    assert resp.status_code == 200
    assert resp.json()["user_id"] == 1


def test_project_create_honours_explicit_user_id(client, second_user):
    resp = client.post("/api/projects", json={"name": "Thesis", "user_id": second_user})
    assert resp.status_code == 200
    assert resp.json()["user_id"] == second_user


def test_project_update_without_user_id_renames_and_keeps_owner(client, second_user):
    project = client.post("/api/projects", json={"name": "Thesis", "user_id": second_user}).json()
    resp = client.put(f"/api/projects/{project['id']}", json={"name": "Thesis v2"})
    assert resp.status_code == 200
    assert resp.json()["name"] == "Thesis v2"
    assert resp.json()["user_id"] == second_user


def test_project_create_still_requires_name(client):
    assert client.post("/api/projects", json={}).status_code == 422


# Life areas
def test_life_area_create_without_user_id_uses_owner(client):
    resp = client.post("/api/life-areas", json={"name": "Health", "satisfaction_score": 5})
    assert resp.status_code == 200
    assert resp.json()["user_id"] == 1


def test_life_area_create_honours_explicit_user_id(client, second_user):
    resp = client.post("/api/life-areas", json={"name": "Work", "satisfaction_score": 4,
                                                "user_id": second_user})
    assert resp.status_code == 200
    assert resp.json()["user_id"] == second_user


# Mission tasks: the mission comes from the URL, so the body needs no mission_id
def test_mission_task_create_without_mission_id_uses_path(client):
    mission = client.post("/api/missions", json={
        "user_id": 1,
        "title": "Ship it",
        "mission_type": "Productivity",
        "priority": "High",
        "xp_reward": 100,
    }).json()
    resp = client.post(f"/api/missions/{mission['id']}/tasks",
                       json={"title": "First step", "sort_order": 0})
    assert resp.status_code == 200
    assert resp.json()["mission_id"] == mission["id"]

"""Regression (XP F3): project progress counts tasks stored via /api/tasks with
project_id as well as ProjectTask rows, in both the batch summaries and the
per-project summary, so the two views agree."""


def _new_project(client, name):
    resp = client.post("/api/projects", json={"name": name})
    assert resp.status_code == 200
    return resp.json()["id"]


def _owner_id(client):
    return client.get("/api/projects").json()[0]["user_id"]


def test_summaries_count_task_rows_with_project_id(client):
    project_id = _new_project(client, "Thesis")
    user_id = _owner_id(client)

    client.post("/api/project-tasks", json={"project_id": project_id, "title": "Outline"})
    task = client.post("/api/tasks", json={
        "title": "Draft chapter", "project_id": project_id, "user_id": user_id,
    }).json()

    summary = client.get("/api/projects/summaries").json()[str(project_id)]
    assert summary["total_tasks"] == 2
    assert summary["incomplete_tasks"] == 2

    # Completing the /api/tasks row (status "Completed") moves the done count.
    client.put(f"/api/tasks/{task['id']}", json={"status": "Completed"})

    summary = client.get("/api/projects/summaries").json()[str(project_id)]
    assert summary["total_tasks"] == 2
    assert summary["incomplete_tasks"] == 1

    detail = client.get(f"/api/projects/{project_id}/summary").json()
    assert detail["total_tasks"] == summary["total_tasks"]
    assert detail["incomplete_tasks"] == summary["incomplete_tasks"]

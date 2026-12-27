"""Regression (XP F3b): the project detail checklist (GET /api/projects/{id}/tasks) lists both
kinds of project work, ProjectTask rows and Task rows linked by project_id, each row once
with a kind label, and its done state agrees with the project summary counts."""


def _new_project(client, name):
    resp = client.post("/api/projects", json={"name": name})
    assert resp.status_code == 200
    return resp.json()["id"]


def _owner_id(client):
    return client.get("/api/projects").json()[0]["user_id"]


def _checklist(client, project_id):
    resp = client.get(f"/api/projects/{project_id}/tasks")
    assert resp.status_code == 200
    return resp.json()


def test_checklist_lists_project_tasks_and_linked_tasks_once_each(client):
    project_id = _new_project(client, "Thesis")
    user_id = _owner_id(client)
    pt = client.post("/api/project-tasks", json={"project_id": project_id, "title": "Outline"}).json()
    task = client.post("/api/tasks", json={
        "title": "Draft chapter", "project_id": project_id, "user_id": user_id,
    }).json()

    items = _checklist(client, project_id)
    assert sorted((i["kind"], i["id"], i["title"]) for i in items) == sorted([
        ("project_task", pt["id"], "Outline"),
        ("task", task["id"], "Draft chapter"),
    ])


def test_checklist_done_state_follows_each_kind_and_matches_summary(client):
    project_id = _new_project(client, "Thesis")
    user_id = _owner_id(client)
    pt = client.post("/api/project-tasks", json={"project_id": project_id, "title": "Outline"}).json()
    task = client.post("/api/tasks", json={
        "title": "Draft chapter", "project_id": project_id, "user_id": user_id,
    }).json()

    # Toggle each kind through its own route, as the checklist does.
    client.put(f"/api/project-tasks/{pt['id']}", json={"completed": True})
    client.put(f"/api/tasks/{task['id']}", json={"status": "Completed"})

    items = _checklist(client, project_id)
    done = {(i["kind"], i["id"]): i["completed"] for i in items}
    assert done == {("project_task", pt["id"]): True, ("task", task["id"]): True}

    summary = client.get(f"/api/projects/{project_id}/summary").json()
    assert summary["total_tasks"] == len(items) == 2
    assert summary["incomplete_tasks"] == 0

    # Reopening the /api/tasks row (status "Not started") makes it undone again.
    client.put(f"/api/tasks/{task['id']}", json={"status": "Not started"})
    items = _checklist(client, project_id)
    done = {(i["kind"], i["id"]): i["completed"] for i in items}
    assert done[("task", task["id"])] is False
    assert client.get(f"/api/projects/{project_id}/summary").json()["incomplete_tasks"] == 1


def test_checklist_excludes_rows_of_other_projects(client):
    thesis = _new_project(client, "Thesis")
    garden = _new_project(client, "Garden")
    user_id = _owner_id(client)
    client.post("/api/project-tasks", json={"project_id": garden, "title": "Plant beans"})
    client.post("/api/tasks", json={"title": "Water", "project_id": garden, "user_id": user_id})

    assert _checklist(client, thesis) == []

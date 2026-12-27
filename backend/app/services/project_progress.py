"""Project task progress across both task stores, so every reader agrees.

A project's work lives in two tables: ``project_tasks`` (``completed`` flag)
and ``tasks`` linked by ``Task.project_id`` (done when ``status == "Completed"``,
the same rule the vault uses). The tables share no key, so each row is counted
once and nothing is deduplicated.
"""

from collections import defaultdict
from typing import Dict, Iterable, List, Optional, Tuple

from sqlalchemy.orm import Session

from app.models import ProjectTask, Task


def checklist(db: Session, project_id: int) -> List[dict]:
    """A project's checklist: its ProjectTask rows, then its Task rows, each listed once.

    Rows are keyed by (kind, id). They are not matched by title: two different tasks can share
    a title, and the two tables have no link key to say which rows are the same.
    """
    items = [
        {"kind": "project_task", "id": t.id, "project_id": t.project_id,
         "title": t.title, "completed": bool(t.completed)}
        for t in db.query(ProjectTask).filter(ProjectTask.project_id == project_id).order_by(ProjectTask.id)
    ]
    items += [
        {"kind": "task", "id": t.id, "project_id": t.project_id,
         "title": t.title, "completed": t.status == "Completed"}
        for t in db.query(Task).filter(Task.project_id == project_id).order_by(Task.id)
    ]
    return items


def task_counts(db: Session, project_ids: Optional[Iterable[int]] = None) -> Dict[int, Tuple[int, int]]:
    """Map project id -> (total, incomplete). Projects with no tasks are absent."""
    ids = list(project_ids) if project_ids is not None else None
    pt_q = db.query(ProjectTask.project_id, ProjectTask.completed)
    tk_q = db.query(Task.project_id, Task.status).filter(Task.project_id.isnot(None))
    if ids is not None:
        pt_q = pt_q.filter(ProjectTask.project_id.in_(ids))
        tk_q = tk_q.filter(Task.project_id.in_(ids))

    counts: Dict[int, list] = defaultdict(lambda: [0, 0])
    for pid, completed in pt_q.all():
        counts[pid][0] += 1
        counts[pid][1] += 0 if completed else 1
    for pid, status in tk_q.all():
        counts[pid][0] += 1
        counts[pid][1] += 0 if status == "Completed" else 1
    return {pid: (total, incomplete) for pid, (total, incomplete) in counts.items()}

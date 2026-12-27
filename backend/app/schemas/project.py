from datetime import date
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict


class ProjectBase(BaseModel):
    name: str
    description: Optional[str] = None
    status: str = "Not started"
    deadline: Optional[date] = None


class ProjectCreate(ProjectBase):
    # Optional: the router fills in the single local owner when it is omitted.
    user_id: Optional[int] = None


class ProjectResponse(ProjectBase):
    id: int
    user_id: int
    model_config = ConfigDict(from_attributes=True)


class ProjectTaskBase(BaseModel):
    project_id: int
    title: str
    completed: bool = False


class ProjectTaskCreate(ProjectTaskBase):
    pass


class ProjectTaskUpdate(BaseModel):
    """Partial updates for project tasks (all fields optional)."""
    project_id: Optional[int] = None
    title: Optional[str] = None
    completed: Optional[bool] = None


class ProjectTaskResponse(ProjectTaskBase):
    id: int
    model_config = ConfigDict(from_attributes=True)


class ProjectChecklistItem(BaseModel):
    """One checklist row: a ProjectTask (kind "project_task") or a Task linked by project_id ("task").

    ``id`` is unique only within its kind, so the pair (kind, id) identifies the row.
    """
    kind: Literal["project_task", "task"]
    id: int
    project_id: int
    title: str
    completed: bool

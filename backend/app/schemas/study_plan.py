from pydantic import BaseModel, ConfigDict, field_validator
from typing import Optional
from datetime import datetime


class StudyPlanWeek(BaseModel):
    week: int
    topic: str
    tasks: list[str] = []

    # Plans built from course topics (services/kb/plans.py) store extra
    # per-week fields — topic_ids, chunk_refs, hours_estimate — alongside the
    # display fields. Without allow, an edit through this schema would erase
    # them when the week is re-serialized.
    model_config = ConfigDict(extra="allow")


class StudyPlanBase(BaseModel):
    subject: str
    exam_date: Optional[str] = None

    @field_validator("subject", mode="before")
    @classmethod
    def _subject_not_blank(cls, value):
        if isinstance(value, str) and not value.strip():
            raise ValueError("subject must not be empty")
        return value


class StudyPlanCreate(StudyPlanBase):
    weeks: list[StudyPlanWeek] = []


class StudyPlanUpdate(StudyPlanBase):
    weeks: list[StudyPlanWeek] = []


class StudyPlanResponse(StudyPlanBase):
    id: int
    weeks: list[StudyPlanWeek] = []
    created_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)

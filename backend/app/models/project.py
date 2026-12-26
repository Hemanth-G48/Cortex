from sqlalchemy import Column, Integer, String, Text, Boolean, Date, ForeignKey, DateTime, func

from app.database import Base


class Project(Base):
    __tablename__ = "projects"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"))
    name = Column(String(200), nullable=False)
    description = Column(Text, nullable=True)
    status = Column(String(50), default="Not started")
    deadline = Column(Date, nullable=True)
    updated_at = Column(DateTime, nullable=True, default=func.now(), onupdate=func.now())  # P8 W-A2: freshness; old rows NULL


class ProjectTask(Base):
    __tablename__ = "project_tasks"

    id = Column(Integer, primary_key=True, index=True)
    project_id = Column(Integer, ForeignKey("projects.id"))
    title = Column(String(200), nullable=False)
    completed = Column(Boolean, default=False)

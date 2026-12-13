//! Projects + project tasks — behaviour-for-behaviour from
//! `backend/app/routers/projects.py` + `backend/app/schemas/project.py` +
//! `backend/app/models/project.py` (Phase 3b.3).
//!
//! Python semantics preserved:
//! - Lists are unscoped (no owner filter).
//! - `POST` returns 200. `ProjectCreate.user_id` required (422 `missing`).
//! - `PUT /api/projects/{id}` is a FULL replace (`model_dump()`): omitted
//!   fields reset to schema defaults (description null, status "Not started",
//!   deadline null). `PUT /api/project-tasks/{id}` is partial (`exclude_unset`).
//! - Project delete does NOT cascade tasks (FK enforcement off) — orphans remain.
//! - Summaries: `days_to_go`/`deadline_status` derived from `date.today()`.
//! - Literal `/api/projects/summaries` registered before `/{id}` in the API crate.

use chrono::{Local, NaiveDate};
use cortex_core::ApiError;
use serde::{Deserialize, Serialize};
use sqlx::FromRow;

/// A project row (`projects` table) — `ProjectResponse` field-for-field.
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Project {
    /// Primary key.
    pub id: i64,
    /// Project name.
    pub name: String,
    /// Description.
    pub description: Option<String>,
    /// Status, default `"Not started"`.
    pub status: String,
    /// Deadline (`YYYY-MM-DD`).
    pub deadline: Option<NaiveDate>,
    /// Owning user (required on create by schema).
    pub user_id: Option<i64>,
}

/// Create/full-replace project payload (`ProjectCreate`).
#[derive(Debug, Clone, Deserialize)]
pub struct ProjectCreate {
    /// Project name (required).
    pub name: String,
    /// Description.
    pub description: Option<String>,
    /// Status (default `"Not started"` when absent, like Pydantic).
    pub status: Option<String>,
    /// Deadline.
    pub deadline: Option<NaiveDate>,
    /// Owner id — required by the Python schema.
    pub user_id: i64,
}

/// A project-task row (`project_tasks` table).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct ProjectTask {
    /// Primary key.
    pub id: i64,
    /// Parent project.
    pub project_id: i64,
    /// Title.
    pub title: String,
    /// Completion flag (stored 0/1).
    pub completed: bool,
}

/// Create project-task payload.
#[derive(Debug, Clone, Deserialize)]
pub struct ProjectTaskCreate {
    /// Parent project.
    pub project_id: i64,
    /// Title.
    pub title: String,
    /// Completion (default false).
    pub completed: Option<bool>,
}

/// Partial update project-task payload (all optional).
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ProjectTaskUpdate {
    /// Parent project.
    pub project_id: Option<i64>,
    /// Title.
    pub title: Option<String>,
    /// Completion.
    pub completed: Option<bool>,
}

/// Repository for projects/project-tasks. All SQL lives here.
pub struct ProjectRepository<'p> {
    pool: &'p sqlx::SqlitePool,
}

impl<'p> ProjectRepository<'p> {
    /// Wrap a pool.
    #[must_use]
    pub const fn new(pool: &'p sqlx::SqlitePool) -> Self {
        Self { pool }
    }

    /// `GET /api/projects` — all rows.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_projects(&self) -> Result<Vec<Project>, ApiError> {
        sqlx::query_as::<_, Project>(
            "SELECT id, name, description, status, deadline, user_id FROM projects ORDER BY id",
        )
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)
    }

    /// Fetch one project.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn get_project(&self, id: i64) -> Result<Option<Project>, ApiError> {
        sqlx::query_as::<_, Project>(
            "SELECT id, name, description, status, deadline, user_id FROM projects WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(self.pool)
        .await
        .map_err(cortex_database::db_err)
    }

    /// Insert a project; returns stored row.
    ///
    /// # Errors
    /// [`ApiError::Database`] on insert failure.
    pub async fn create_project(&self, data: &ProjectCreate) -> Result<Project, ApiError> {
        let status = data
            .status
            .clone()
            .unwrap_or_else(|| "Not started".to_string());
        let result = sqlx::query(
            "INSERT INTO projects (user_id, name, description, status, deadline) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(data.user_id)
        .bind(&data.name)
        .bind(&data.description)
        .bind(&status)
        .bind(data.deadline.map(|d| d.to_string()))
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        self.get_project(result.last_insert_rowid())
            .await?
            .ok_or_else(|| ApiError::Internal("project vanished after insert".into()))
    }

    /// Full-replace update (Python `model_dump()` semantics).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent; [`ApiError::Database`] otherwise.
    pub async fn update_project(&self, id: i64, data: &ProjectCreate) -> Result<Project, ApiError> {
        if self.get_project(id).await?.is_none() {
            return Err(ApiError::NotFound("Project not found".to_string()));
        }
        let status = data
            .status
            .clone()
            .unwrap_or_else(|| "Not started".to_string());
        sqlx::query(
            "UPDATE projects SET user_id=?, name=?, description=?, status=?, deadline=? WHERE id=?",
        )
        .bind(data.user_id)
        .bind(&data.name)
        .bind(&data.description)
        .bind(&status)
        .bind(data.deadline.map(|d| d.to_string()))
        .bind(id)
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        self.get_project(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Project not found".to_string()))
    }

    /// Delete a project (tasks remain orphaned — Python parity).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent; [`ApiError::Database`] otherwise.
    pub async fn delete_project(&self, id: i64) -> Result<(), ApiError> {
        if self.get_project(id).await?.is_none() {
            return Err(ApiError::NotFound("Project not found".to_string()));
        }
        sqlx::query("DELETE FROM projects WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// `GET /api/projects/{id}/tasks` — tasks of one project.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_project_tasks(&self, project_id: i64) -> Result<Vec<ProjectTask>, ApiError> {
        sqlx::query_as::<_, ProjectTask>(
            "SELECT id, project_id, title, completed FROM project_tasks WHERE project_id = ? ORDER BY id",
        )
        .bind(project_id)
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)
    }

    /// Fetch one project task.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn get_project_task(&self, id: i64) -> Result<Option<ProjectTask>, ApiError> {
        sqlx::query_as::<_, ProjectTask>(
            "SELECT id, project_id, title, completed FROM project_tasks WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(self.pool)
        .await
        .map_err(cortex_database::db_err)
    }

    /// Insert a project task; returns stored row.
    ///
    /// # Errors
    /// [`ApiError::Database`] on insert failure.
    pub async fn create_project_task(
        &self,
        data: &ProjectTaskCreate,
    ) -> Result<ProjectTask, ApiError> {
        let done = data.completed.unwrap_or(false);
        let result = sqlx::query(
            "INSERT INTO project_tasks (project_id, title, completed) VALUES (?, ?, ?)",
        )
        .bind(data.project_id)
        .bind(&data.title)
        .bind(i64::from(done))
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        self.get_project_task(result.last_insert_rowid())
            .await?
            .ok_or_else(|| ApiError::Internal("project task vanished after insert".into()))
    }

    /// Partial update (`exclude_unset` semantics via presence set).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent; [`ApiError::Database`] otherwise.
    pub async fn update_project_task(
        &self,
        id: i64,
        data: &ProjectTaskUpdate,
        present: &std::collections::HashSet<String>,
    ) -> Result<ProjectTask, ApiError> {
        let current = self
            .get_project_task(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Project task not found".to_string()))?;
        let project_id = if present.contains("project_id") {
            data.project_id.unwrap_or(current.project_id)
        } else {
            current.project_id
        };
        let title = if present.contains("title") {
            data.title.clone().unwrap_or_default()
        } else {
            current.title.clone()
        };
        let completed = if present.contains("completed") {
            data.completed.unwrap_or(false)
        } else {
            current.completed
        };
        sqlx::query("UPDATE project_tasks SET project_id=?, title=?, completed=? WHERE id=?")
            .bind(project_id)
            .bind(&title)
            .bind(i64::from(completed))
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        self.get_project_task(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Project task not found".to_string()))
    }

    /// Delete a project task.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent; [`ApiError::Database`] otherwise.
    pub async fn delete_project_task(&self, id: i64) -> Result<(), ApiError> {
        if self.get_project_task(id).await?.is_none() {
            return Err(ApiError::NotFound("Project task not found".to_string()));
        }
        sqlx::query("DELETE FROM project_tasks WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    fn summary_json(
        project: &Project,
        tasks: &[ProjectTask],
        today: NaiveDate,
    ) -> serde_json::Value {
        let total = tasks.len() as i64;
        let incomplete = tasks.iter().filter(|t| !t.completed).count() as i64;
        let days_to_go: Option<i64> = project.deadline.map(|d| (d - today).num_days());
        let deadline_status = if project.status == "Completed" {
            "Completed".to_string()
        } else if let Some(days) = days_to_go {
            if days < 0 {
                "Overdue".to_string()
            } else if days <= 7 {
                "7 Days to go".to_string()
            } else {
                format!("{days} Days to go")
            }
        } else {
            "No deadline".to_string()
        };
        serde_json::json!({
            "total_tasks": total,
            "incomplete_tasks": incomplete,
            "days_to_go": days_to_go,
            "deadline_status": deadline_status,
        })
    }

    /// `GET /api/projects/{id}/summary`.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent; [`ApiError::Database`] otherwise.
    pub async fn project_summary(&self, id: i64) -> Result<serde_json::Value, ApiError> {
        let project = self
            .get_project(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Project not found".to_string()))?;
        let tasks = self.list_project_tasks(id).await?;
        Ok(Self::summary_json(
            &project,
            &tasks,
            Local::now().date_naive(),
        ))
    }

    /// `GET /api/projects/summaries` — all projects in one call.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn project_summaries(&self) -> Result<serde_json::Value, ApiError> {
        let projects = self.list_projects().await?;
        let today = Local::now().date_naive();
        let mut out = serde_json::Map::new();
        for project in &projects {
            let tasks = self.list_project_tasks(project.id).await?;
            out.insert(
                project.id.to_string(),
                Self::summary_json(project, &tasks, today),
            );
        }
        Ok(serde_json::Value::Object(out))
    }
}

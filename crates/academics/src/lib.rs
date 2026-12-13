//! Courses — migrated from `backend/app/routers/courses.py` +
//! `backend/app/schemas/course.py` + `backend/app/models/course.py`.
//!
//! Preserved Python behaviour:
//! - Reads are owner-scoped (`current_user` = first `users` row).
//! - `total_assignments` / `current_assignment` are **derived** from the
//!   `assignments` table on every read (audit defect #79); stored counters
//!   are ignored on output. `progress_percentage` = done/total*100 rounded
//!   to 1 decimal, `0.0` when there are no assignments.
//! - Create assigns `user_id` server-side; update rejects `user_id` changes.
//! - Delete also drops the saved gap analysis + its history rows.
//! - `POST` returns 200 (FastAPI default).
//! - Registration order: `/sync-status` and `/resources` before `/{id}` so
//!   those literals are never parsed as ids (enforced in the API router).

use cortex_core::ApiError;
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use validator::Validate;

/// A course row plus derived counters (`CourseResponse`, field-for-field).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Course {
    /// Primary key.
    pub id: i64,
    /// Course title.
    pub title: String,
    /// Cover image URL.
    pub image_url: Option<String>,
    /// Derived: completed assignments (never the stored counter).
    pub current_assignment: i64,
    /// Derived: total assignments (never the stored counter).
    pub total_assignments: i64,
    /// Next exam id (nullable FK-ish integer, as stored).
    pub next_exam: Option<i64>,
    /// Total exams.
    pub total_exams: i64,
    /// Status label, default `"Not started"`.
    pub status: String,
    /// Owning user.
    pub user_id: i64,
    /// Computed completion percentage (1 decimal).
    pub progress_percentage: f64,
    /// Origin: `manual | classroom | kb_tag | kb_folder`.
    pub source_type: String,
    /// KB tag this course was derived from.
    pub kb_tag_id: Option<i64>,
    /// KB source for folder-derived courses.
    pub kb_source_id: Option<i64>,
    /// Vault folder path for folder-derived courses.
    pub kb_folder_path: Option<String>,
    /// Google Classroom id.
    pub google_id: Option<String>,
    /// Google Classroom page URL.
    pub classroom_url: Option<String>,
    /// Linked Second Brain documents (distinct from assignments).
    pub kb_document_count: i64,
    /// Description (folder frontmatter or manual).
    pub description: Option<String>,
    /// Display colour.
    pub color: Option<String>,
    /// Linked curriculum subject.
    pub curriculum_subject_id: Option<i64>,
}

/// Raw stored course row (before derived-counter attachment).
#[derive(Debug, Clone, FromRow)]
struct CourseRow {
    id: i64,
    title: String,
    image_url: Option<String>,
    current_assignment: Option<i64>,
    total_assignments: Option<i64>,
    next_exam: Option<i64>,
    total_exams: Option<i64>,
    status: Option<String>,
    user_id: i64,
    source_type: Option<String>,
    kb_tag_id: Option<i64>,
    kb_source_id: Option<i64>,
    kb_folder_path: Option<String>,
    google_id: Option<String>,
    classroom_url: Option<String>,
    kb_document_count: Option<i64>,
    description: Option<String>,
    color: Option<String>,
    curriculum_subject_id: Option<i64>,
}

impl From<CourseRow> for Course {
    fn from(r: CourseRow) -> Self {
        Self {
            id: r.id,
            title: r.title,
            image_url: r.image_url,
            current_assignment: r.current_assignment.unwrap_or(0),
            total_assignments: r.total_assignments.unwrap_or(0),
            next_exam: r.next_exam,
            total_exams: r.total_exams.unwrap_or(0),
            status: r.status.unwrap_or_else(|| "Not started".to_string()),
            user_id: r.user_id,
            progress_percentage: 0.0,
            source_type: r.source_type.unwrap_or_else(|| "manual".to_string()),
            kb_tag_id: r.kb_tag_id,
            kb_source_id: r.kb_source_id,
            kb_folder_path: r.kb_folder_path,
            google_id: r.google_id,
            classroom_url: r.classroom_url,
            kb_document_count: r.kb_document_count.unwrap_or(0),
            description: r.description,
            color: r.color,
            curriculum_subject_id: r.curriculum_subject_id,
        }
    }
}

/// Create/update course payload (`CourseCreate`): `user_id` accepted for
/// backward compatibility but ignored (owner assigned server-side).
/// `title` is required (Pydantic `str`, no min-length) on BOTH create and
/// update — Python reuses this schema for PUT, so `PUT {}` 422s (Phase 3b).
#[derive(Debug, Clone, Default, Deserialize, Validate)]
pub struct CourseCreate {
    /// Course title.
    pub title: String,
    /// Cover image URL.
    pub image_url: Option<String>,
    /// Stored counter (overwritten by derivation on read).
    pub current_assignment: Option<i64>,
    /// Stored counter (overwritten by derivation on read).
    pub total_assignments: Option<i64>,
    /// Next exam.
    pub next_exam: Option<i64>,
    /// Total exams.
    pub total_exams: Option<i64>,
    /// Status.
    pub status: Option<String>,
    /// Description.
    pub description: Option<String>,
    /// Colour.
    pub color: Option<String>,
    /// Curriculum subject link.
    pub curriculum_subject_id: Option<i64>,
    /// Accepted, ignored (Python compat).
    pub user_id: Option<i64>,
}

const COURSE_COLS: &str = "id, title, image_url, current_assignment, total_assignments, next_exam, total_exams, status, user_id, source_type, kb_tag_id, kb_source_id, kb_folder_path, google_id, classroom_url, kb_document_count, description, color, curriculum_subject_id";

/// Repository for courses. All SQL lives here (never in handlers).
pub struct CourseRepository<'p> {
    pool: &'p sqlx::SqlitePool,
}

impl<'p> CourseRepository<'p> {
    /// Wrap a pool.
    #[must_use]
    pub const fn new(pool: &'p sqlx::SqlitePool) -> Self {
        Self { pool }
    }

    /// Attach derived assignment counters + progress (Python `_attach_progress`).
    async fn attach_progress(&self, courses: &mut [Course]) -> Result<(), ApiError> {
        for course in courses.iter_mut() {
            let (total,): (i64,) =
                sqlx::query_as("SELECT COUNT(*) FROM assignments WHERE course_id = ?")
                    .bind(course.id)
                    .fetch_one(self.pool)
                    .await
                    .map_err(cortex_database::db_err)?;
            let (done,): (i64,) = sqlx::query_as(
                "SELECT COUNT(*) FROM assignments WHERE course_id = ? AND status = 'Completed'",
            )
            .bind(course.id)
            .fetch_one(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
            course.total_assignments = total;
            course.current_assignment = done;
            course.progress_percentage = if total > 0 {
                // Python round(x, 1) is ties-to-even; match it (6.25 -> 6.2).
                ((done as f64 / total as f64) * 1000.0).round_ties_even() / 10.0
            } else {
                0.0
            };
        }
        Ok(())
    }

    /// `GET /api/courses/` — owner-scoped list with derived counters.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_courses(&self, owner_id: i64) -> Result<Vec<Course>, ApiError> {
        let sql = format!("SELECT {COURSE_COLS} FROM courses WHERE user_id = ? ORDER BY id");
        let rows: Vec<CourseRow> = sqlx::query_as(&sql)
            .bind(owner_id)
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        let mut courses: Vec<Course> = rows.into_iter().map(Course::from).collect();
        self.attach_progress(&mut courses)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(courses)
    }

    /// Fetch one owner-scoped course with derived counters.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn get_course(&self, owner_id: i64, id: i64) -> Result<Option<Course>, ApiError> {
        let sql = format!("SELECT {COURSE_COLS} FROM courses WHERE id = ? AND user_id = ?");
        let row: Option<CourseRow> = sqlx::query_as(&sql)
            .bind(id)
            .bind(owner_id)
            .fetch_optional(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        let Some(row) = row else { return Ok(None) };
        let mut one = vec![Course::from(row)];
        self.attach_progress(&mut one)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(one.into_iter().next())
    }

    /// Insert a course owned by `owner_id`; returns the stored row.
    ///
    /// # Errors
    /// [`ApiError::Database`] on insert failure (e.g. unique constraint).
    pub async fn create_course(
        &self,
        owner_id: i64,
        data: &CourseCreate,
    ) -> Result<Course, ApiError> {
        let result = sqlx::query(
            "INSERT INTO courses (title, image_url, current_assignment, total_assignments, next_exam, total_exams, status, user_id, curriculum_subject_id, description, color) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&data.title)
        .bind(&data.image_url)
        .bind(data.current_assignment.unwrap_or(0))
        .bind(data.total_assignments.unwrap_or(0))
        .bind(data.next_exam)
        .bind(data.total_exams.unwrap_or(0))
        .bind(data.status.clone().unwrap_or_else(|| "Not started".to_string()))
        .bind(owner_id)
        .bind(data.curriculum_subject_id)
        .bind(&data.description)
        .bind(&data.color)
        .execute(self.pool)
        .await.map_err(cortex_database::db_err)?;
        let id = result.last_insert_rowid();
        // Python POST echoes stored counters (no _attach_progress) — parity.
        let stored = self
            .get_course_stored(owner_id, id)
            .await?
            .ok_or_else(|| ApiError::Internal("course vanished after insert".into()))?;
        Ok(stored)
    }

    /// Fetch one owner-scoped course WITHOUT derived counters (POST/PUT echo).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn get_course_stored(
        &self,
        owner_id: i64,
        id: i64,
    ) -> Result<Option<Course>, ApiError> {
        let sql = format!("SELECT {COURSE_COLS} FROM courses WHERE id = ? AND user_id = ?");
        let row: Option<CourseRow> = sqlx::query_as(&sql)
            .bind(id)
            .bind(owner_id)
            .fetch_optional(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(row.map(Course::from))
    }

    /// Apply a partial update (`exclude_unset` semantics; `user_id` immutable).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent; [`ApiError::Database`] otherwise.
    pub async fn update_course(
        &self,
        owner_id: i64,
        id: i64,
        data: &CourseCreate,
        present: &std::collections::HashSet<String>,
    ) -> Result<Course, ApiError> {
        let current = self
            .get_course_stored(owner_id, id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Course not found".to_string()))?;
        let title = if present.contains("title") {
            data.title.clone()
        } else {
            current.title.clone()
        };
        let image_url = if present.contains("image_url") {
            data.image_url.clone()
        } else {
            current.image_url.clone()
        };
        let current_assignment = if present.contains("current_assignment") {
            data.current_assignment.unwrap_or(0)
        } else {
            current.current_assignment
        };
        let total_assignments = if present.contains("total_assignments") {
            data.total_assignments.unwrap_or(0)
        } else {
            current.total_assignments
        };
        let next_exam = if present.contains("next_exam") {
            data.next_exam
        } else {
            current.next_exam
        };
        let total_exams = if present.contains("total_exams") {
            data.total_exams.unwrap_or(current.total_exams)
        } else {
            current.total_exams
        };
        let status = if present.contains("status") {
            data.status.clone().unwrap_or_default()
        } else {
            current.status.clone()
        };
        let description = if present.contains("description") {
            data.description.clone()
        } else {
            current.description.clone()
        };
        let color = if present.contains("color") {
            data.color.clone()
        } else {
            current.color.clone()
        };
        let curriculum_subject_id = if present.contains("curriculum_subject_id") {
            data.curriculum_subject_id
        } else {
            current.curriculum_subject_id
        };
        sqlx::query(
            "UPDATE courses SET title=?, image_url=?, current_assignment=?, total_assignments=?, next_exam=?, total_exams=?, status=?, description=?, color=?, curriculum_subject_id=? WHERE id=? AND user_id=?",
        )
        .bind(&title)
        .bind(&image_url)
        .bind(current_assignment)
        .bind(total_assignments)
        .bind(next_exam)
        .bind(total_exams)
        .bind(&status)
        .bind(&description)
        .bind(&color)
        .bind(curriculum_subject_id)
        .bind(id)
        .bind(owner_id)
        .execute(self.pool)
        .await.map_err(cortex_database::db_err)?;
        // Python PUT echoes stored counters (no _attach_progress) — parity.
        self.get_course_stored(owner_id, id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Course not found".to_string()))
    }

    /// Delete a course plus its saved gap analysis and history (Python parity).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent; [`ApiError::Database`] otherwise.
    pub async fn delete_course(&self, owner_id: i64, id: i64) -> Result<(), ApiError> {
        if self.get_course(owner_id, id).await?.is_none() {
            return Err(ApiError::NotFound("Course not found".to_string()));
        }
        let mut tx = self.pool.begin().await.map_err(cortex_database::db_err)?;
        sqlx::query("DELETE FROM course_gap_analysis WHERE user_id = ? AND course_id = ?")
            .bind(owner_id)
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(cortex_database::db_err)?;
        sqlx::query(
            "DELETE FROM gap_analysis_history WHERE user_id = ? AND scope_type = 'course' AND course_id = ?",
        )
        .bind(owner_id)
        .bind(id)
        .execute(&mut *tx)
        .await.map_err(cortex_database::db_err)?;
        sqlx::query("DELETE FROM courses WHERE id = ? AND user_id = ?")
            .bind(id)
            .bind(owner_id)
            .execute(&mut *tx)
            .await
            .map_err(cortex_database::db_err)?;
        tx.commit().await.map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// `GET /api/courses/sync-status` — read-only counters + last sync log +
    /// Google state (Python `course_sync_status`, minus token refresh: the
    /// Rust payload reports configured/email without minting tokens).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn sync_status(
        &self,
        owner_id: i64,
        google_configured: bool,
    ) -> Result<serde_json::Value, ApiError> {
        let (sources,): (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM kb_sources WHERE user_id = ?")
                .bind(owner_id)
                .fetch_one(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        let (documents,): (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM kb_documents WHERE user_id = ? AND status != 'deleted'",
        )
        .bind(owner_id)
        .fetch_one(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let (course_tags,): (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM kb_tags WHERE user_id = ? AND name LIKE 'course:%'",
        )
        .bind(owner_id)
        .fetch_one(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let (course_folders,): (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM courses WHERE user_id = ? AND source_type = 'kb_folder'",
        )
        .bind(owner_id)
        .fetch_one(self.pool)
        .await
        .map_err(cortex_database::db_err)?;

        #[derive(sqlx::FromRow)]
        struct LogRow {
            created: Option<i64>,
            updated: Option<i64>,
            removed: Option<i64>,
            courses: Option<i64>,
            sources: Option<i64>,
            documents: Option<i64>,
            course_tags: Option<i64>,
            course_folders: Option<i64>,
            errors_json: Option<String>,
            synced_at: Option<String>,
        }
        let log: Option<LogRow> = sqlx::query_as(
            "SELECT created, updated, removed, courses, sources, documents, course_tags, course_folders, errors_json, synced_at FROM course_sync_log WHERE user_id = ?",
        ).bind(owner_id).fetch_optional(self.pool).await.map_err(cortex_database::db_err)?;
        let last_sync = log.map(|r| {
            let errors: serde_json::Value = r.errors_json.as_deref()
                .and_then(|s| if s.is_empty() { None } else { serde_json::from_str(s).ok() })
                .unwrap_or_else(|| serde_json::json!([]));
            let synced_at = r.synced_at.as_deref().map(|s| {
                // SQLite stores "YYYY-MM-DD HH:MM:SS[.ffffff]"; Python isoformat uses 'T'.
                if s.len() > 10 && s.as_bytes().get(10) == Some(&b' ') {
                    format!("{}T{}", &s[..10], &s[11..])
                } else { s.to_string() }
            });
            serde_json::json!({
                "created": r.created.unwrap_or(0), "updated": r.updated.unwrap_or(0),
                "removed": r.removed.unwrap_or(0), "courses": r.courses.unwrap_or(0),
                "sources": r.sources.unwrap_or(0), "documents": r.documents.unwrap_or(0),
                "course_tags": r.course_tags.unwrap_or(0), "course_folders": r.course_folders.unwrap_or(0),
                "errors": errors, "synced_at": synced_at,
            })
        }).unwrap_or(serde_json::Value::Null);

        // Google state: configured from env; connected requires a stored token
        // row (id=1) with a non-empty access token. Python additionally
        // validates/refreshes tokens — noted as a Phase 5 integration gap.
        let token: Option<(Option<String>, Option<String>)> =
            sqlx::query_as("SELECT access_token, email FROM google_tokens WHERE id = 1")
                .fetch_optional(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        let (connected, email) = match &token {
            Some((Some(t), e)) if !t.is_empty() => (google_configured, e.clone()),
            _ => (false, token.and_then(|(_, e)| e)),
        };
        Ok(serde_json::json!({
            "sources": sources, "documents": documents, "course_tags": course_tags,
            "course_folders": course_folders, "last_sync": last_sync,
            "google": {"configured": google_configured, "connected": connected, "email": email},
        }))
    }

    /// `GET /api/courses/resources` — enabled KB sources (dominant doc_type)
    /// + classroom courses; default cards when empty (Python parity).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_resources(&self, owner_id: i64) -> Result<serde_json::Value, ApiError> {
        #[derive(sqlx::FromRow)]
        struct TypeRow {
            source_id: i64,
            doc_type: Option<String>,
            n: i64,
        }
        let type_rows: Vec<TypeRow> = sqlx::query_as(
            "SELECT source_id, doc_type, COUNT(*) AS n FROM kb_documents WHERE user_id = ? AND source_id IS NOT NULL AND status != 'deleted' GROUP BY source_id, doc_type",
        ).bind(owner_id).fetch_all(self.pool).await.map_err(cortex_database::db_err)?;
        // Python: Counter[doc_type or "md"] merged BEFORE most_common (I-5).
        let mut tallies: std::collections::HashMap<i64, Vec<(String, i64)>> =
            std::collections::HashMap::new();
        for r in type_rows {
            let dt = r.doc_type.unwrap_or_else(|| "md".to_string());
            let list = tallies.entry(r.source_id).or_default();
            if let Some(e) = list.iter_mut().find(|(d, _)| *d == dt) {
                e.1 += r.n;
            } else {
                list.push((dt, r.n));
            }
        }
        let mut dominant: std::collections::HashMap<i64, String> = std::collections::HashMap::new();
        for (sid, list) in &tallies {
            let mut best: Option<&(String, i64)> = None;
            for item in list {
                if best.map(|b| item.1 > b.1).unwrap_or(true) {
                    best = Some(item);
                }
            }
            if let Some((dt, _)) = best {
                dominant.insert(*sid, dt.clone());
            }
        }
        #[derive(sqlx::FromRow)]
        struct SrcRow {
            id: i64,
            name: String,
            source_type: Option<String>,
            root_path: Option<String>,
        }
        let sources: Vec<SrcRow> = sqlx::query_as(
            "SELECT id, name, source_type, root_path FROM kb_sources WHERE user_id = ? AND enabled = 1 ORDER BY name",
        ).bind(owner_id).fetch_all(self.pool).await.map_err(cortex_database::db_err)?;
        let mut out: Vec<serde_json::Value> = Vec::new();
        for src in &sources {
            let doc_type = dominant
                .get(&src.id)
                .cloned()
                .unwrap_or_else(|| "folder".to_string());
            out.push(serde_json::json!({
                "id": format!("sb-{}", src.id), "title": src.name, "type": "folder",
                "doc_type": doc_type, "url": src.root_path,
                "description": format!("{} source", src.source_type.clone().unwrap_or_else(|| "local_dir".to_string())),
            }));
        }
        #[derive(sqlx::FromRow)]
        struct ClsRow {
            google_id: Option<String>,
            title: String,
            classroom_url: Option<String>,
        }
        let classroom: Vec<ClsRow> = sqlx::query_as(
            "SELECT google_id, title, classroom_url FROM courses WHERE user_id = ? AND source_type = 'classroom' AND classroom_url IS NOT NULL ORDER BY title",
        ).bind(owner_id).fetch_all(self.pool).await.map_err(cortex_database::db_err)?;
        for c in &classroom {
            out.push(serde_json::json!({
                "id": format!("gc-{}", c.google_id.clone().unwrap_or_default()),
                "title": c.title, "type": "classroom", "doc_type": "classroom",
                "url": c.classroom_url, "description": "Google Classroom",
            }));
        }
        if out.is_empty() {
            return Ok(serde_json::json!([
                {"id":"lib","title":"Library Portal","type":"link","doc_type":"link","url":"#","description":"Access journals and books"},
                {"id":"scholar","title":"Google Scholar","type":"link","doc_type":"link","url":"#","description":"Research papers & citations"},
                {"id":"drive","title":"Course Drive","type":"link","doc_type":"link","url":"#","description":"Shared lecture materials"},
                {"id":"github","title":"Code Repos","type":"code","doc_type":"code","url":"#","description":"Project templates & examples"},
            ]));
        }
        Ok(serde_json::Value::Array(out))
    }

    /// `GET /api/courses/{id}/gaps/history` — snapshots oldest→newest.
    /// Caller (handler) 404s first when the course is missing/other-owner.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn gap_history(
        &self,
        owner_id: i64,
        course_id: i64,
    ) -> Result<serde_json::Value, ApiError> {
        let rows: Vec<(Option<String>,)> = sqlx::query_as(
            "SELECT snapshot_json FROM gap_analysis_history WHERE user_id = ? AND scope_type = 'course' AND course_id = ? ORDER BY analyzed_at ASC",
        ).bind(owner_id).bind(course_id).fetch_all(self.pool).await.map_err(cortex_database::db_err)?;
        let history: Vec<serde_json::Value> = rows
            .iter()
            .map(|(s,)| {
                s.as_deref()
                    .and_then(|x| serde_json::from_str(x).ok())
                    .unwrap_or_else(|| serde_json::json!({}))
            })
            .collect();
        Ok(serde_json::json!({"history": history}))
    }
}

// ── WB2: assignments / exams / grades / curriculum / enrollment ──────────
//
// Portaria of `backend/app/routers/assignments.py`, `grades.py`,
// `curriculum.py`, `enrollment.py` (+ `services/grade_calc.py`,
// `services/study_stats.py`, `services/enrollment_stats.py`,
// `services/curriculum.py::semester_label`), captured by
// `capture_final2.py` (51 golden cases).
//
// Identity: Python reads assignments/exams/grades/weights unscoped (no
// `current_user` dependency), so lists are unscoped here too. Curriculum
// admin writes depend on `current_user` only for auth (owner = first user
// row); the returned rows carry no owner scoping. Enrollment summary is
// owner-scoped (reads the owner's institution_id/program_id).
//
// Deferred (documented, not silently stubbed as served): assignment
// attachment upload (`POST /api/assignments/{id}/attachment`,
// NEEDS-FILES) and assignment `/plan` LLM endpoint (NEEDS-AI) remain
// unregistered 501s in the API layer.

use chrono::NaiveDate;
use std::collections::HashMap;

/// Python `round(x, 1)` / `round(x, 2)` — ties-to-even at the digit.
fn p_round(x: f64, digits: i32) -> f64 {
    let scale = 10f64.powi(digits);
    (x * scale).round_ties_even() / scale
}

/// Assignment row (`AssignmentResponse`, field-for-field).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct AssignmentRow {
    /// Primary key.
    pub id: i64,
    /// Title.
    pub title: String,
    /// Description.
    pub description: Option<String>,
    /// Course link.
    pub course_id: Option<i64>,
    /// Due date.
    pub due_date: NaiveDate,
    /// Status (default "Not started").
    pub status: Option<String>,
    /// Type taxonomy (default "Homework").
    #[serde(rename = "type")]
    #[sqlx(rename = "type")]
    pub type_: Option<String>,
    /// Type color.
    pub type_color: Option<String>,
    /// Time estimate minutes.
    pub time_estimate: Option<i64>,
    /// Attached file URL (set by the upload endpoint).
    pub file_url: Option<String>,
}

/// Exam row (`ExamResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct ExamRow {
    /// Primary key.
    pub id: i64,
    /// Title.
    pub title: String,
    /// Course link (nullable in DDL, required in schema).
    pub course_id: Option<i64>,
    /// Exam date.
    pub date: NaiveDate,
    /// Status (default "Not started").
    pub status: Option<String>,
}

/// Grade row (`GradeResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct GradeRow {
    /// Primary key.
    pub id: i64,
    /// Course link.
    pub course_id: i64,
    /// Assignment link.
    pub assignment_id: Option<i64>,
    /// Title (default "Assignment").
    pub title: String,
    /// Points earned (default 0.0).
    pub points_earned: Option<f64>,
    /// Points possible (default 0.0).
    pub points_possible: Option<f64>,
    /// Weight category link.
    pub category_id: Option<i64>,
    /// Grade date.
    pub date: Option<NaiveDate>,
}

/// Course weight row (`CourseWeightResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct CourseWeightRow {
    /// Primary key.
    pub id: i64,
    /// Course link.
    pub course_id: i64,
    /// Category name.
    pub name: String,
    /// Weight percent (default 0.0).
    pub weight: Option<f64>,
}

/// Institution row (`InstitutionResponse`; `created_at` serialized Pydantic-style).
#[derive(Debug, Clone, Serialize)]
pub struct InstitutionRow {
    /// Primary key.
    pub id: i64,
    /// Name.
    pub name: String,
    /// Short name (unique).
    pub short_name: String,
    /// Description.
    pub description: Option<String>,
    /// Active flag (default false).
    pub is_active: bool,
    /// Created at (Pydantic datetime format).
    pub created_at: Option<String>,
}

/// Curriculum program row (`ProgramResponse`).
#[derive(Debug, Clone, Serialize)]
pub struct ProgramRow {
    /// Primary key.
    pub id: i64,
    /// Institution link.
    pub institution_id: i64,
    /// Name.
    pub name: String,
    /// Code.
    pub code: String,
    /// Description.
    pub description: Option<String>,
    /// Duration semesters (default 8).
    pub duration: i64,
    /// Active flag (default true).
    pub is_active: bool,
    /// Created at (Pydantic datetime format).
    pub created_at: Option<String>,
}

/// Curriculum subject row (`SubjectResponse` incl. derived label + unit count).
#[derive(Debug, Clone, Serialize)]
pub struct SubjectRow {
    /// Primary key.
    pub id: i64,
    /// Program link.
    pub program_id: i64,
    /// Name.
    pub name: String,
    /// Code.
    pub code: String,
    /// Semester number.
    pub semester: Option<i64>,
    /// Display label (stored value wins; else "Semester N"; else null).
    pub semester_label: Option<String>,
    /// Credits (default 3).
    pub credits: i64,
    /// Description.
    pub description: Option<String>,
    /// Active flag (default true).
    pub is_active: bool,
    /// Derived unit count.
    pub unit_count: i64,
    /// Created at (Pydantic datetime format).
    pub created_at: Option<String>,
}

/// Curriculum unit row (`CurriculumResponse`).
#[derive(Debug, Clone, Serialize)]
pub struct UnitRow {
    /// Primary key.
    pub id: i64,
    /// Subject link.
    pub subject_id: i64,
    /// Unit number.
    pub unit_number: i64,
    /// Name.
    pub name: String,
    /// Description.
    pub description: Option<String>,
    /// Active flag (default true).
    pub is_active: bool,
    /// Created at (Pydantic datetime format).
    pub created_at: Option<String>,
}

/// Python `semester_label(semester, label)` (`services/curriculum.py:35`).
#[must_use]
pub fn semester_label(semester: Option<i64>, label: Option<&str>) -> Option<String> {
    let cleaned = label.unwrap_or("").trim();
    if !cleaned.is_empty() {
        return Some(cleaned.to_string());
    }
    semester.map(|n| format!("Semester {n}"))
}

fn fmt_dt(v: Option<String>) -> Option<String> {
    v.map(|s| cortex_productivity::fmt_pydantic_dt(&s))
}

/// Python `letter_grade` (`services/grade_calc.py:12`).
#[must_use]
pub fn letter_grade(pct: f64) -> &'static str {
    if pct >= 93.0 {
        "A"
    } else if pct >= 90.0 {
        "A-"
    } else if pct >= 87.0 {
        "B+"
    } else if pct >= 83.0 {
        "B"
    } else if pct >= 80.0 {
        "B-"
    } else if pct >= 77.0 {
        "C+"
    } else if pct >= 73.0 {
        "C"
    } else if pct >= 70.0 {
        "C-"
    } else if pct >= 67.0 {
        "D+"
    } else if pct >= 63.0 {
        "D"
    } else if pct >= 60.0 {
        "D-"
    } else {
        "F"
    }
}

/// Python `pct_to_gpa` (`services/grade_calc.py:39`).
#[must_use]
pub fn pct_to_gpa(pct: f64) -> f64 {
    if pct >= 93.0 {
        4.0
    } else if pct >= 90.0 {
        3.7
    } else if pct >= 87.0 {
        3.3
    } else if pct >= 83.0 {
        3.0
    } else if pct >= 80.0 {
        2.7
    } else if pct >= 77.0 {
        2.3
    } else if pct >= 73.0 {
        2.0
    } else if pct >= 70.0 {
        1.7
    } else if pct >= 67.0 {
        1.3
    } else if pct >= 63.0 {
        1.0
    } else if pct >= 60.0 {
        0.7
    } else {
        0.0
    }
}

/// Port of `calculate_course_grade` (`services/grade_calc.py:66`).
/// `grades`: `(points_earned, points_possible, category_id)`;
/// `weights`: `(id, weight)`. Returns `(percentage, letter, is_weighted,
/// total_earned, total_possible)` or `None` (Python `None` → null fields +
/// `grade_count`).
#[must_use]
pub fn calculate_course_grade(
    grades: &[(f64, f64, Option<i64>)],
    weights: &[(i64, f64)],
) -> Option<(f64, &'static str, bool, Option<f64>, Option<f64>)> {
    if grades.is_empty() {
        return None;
    }
    if !weights.is_empty() {
        let total_weight: f64 = weights.iter().map(|(_, w)| *w).sum();
        if total_weight == 0.0 {
            return None;
        }
        let mut weighted_sum = 0.0;
        let mut weighted_total = 0.0;
        for (wid, weight) in weights {
            let cat: Vec<&(f64, f64, Option<i64>)> =
                grades.iter().filter(|g| g.2 == Some(*wid)).collect();
            if cat.is_empty() {
                continue;
            }
            let earned: f64 = cat.iter().map(|g| g.0).sum();
            let possible: f64 = cat.iter().map(|g| g.1).sum();
            if possible == 0.0 {
                continue;
            }
            let cat_pct = (earned / possible) * 100.0;
            let frac = weight / total_weight;
            weighted_sum += cat_pct * frac;
            weighted_total += frac;
        }
        let weight_ids: std::collections::HashSet<i64> =
            weights.iter().map(|(id, _)| *id).collect();
        let uncategorized: Vec<&(f64, f64, Option<i64>)> = grades
            .iter()
            .filter(|g| g.2.is_none() || !weight_ids.contains(&g.2.unwrap()))
            .collect();
        if !uncategorized.is_empty() {
            let earned: f64 = uncategorized.iter().map(|g| g.0).sum();
            let possible: f64 = uncategorized.iter().map(|g| g.1).sum();
            if possible > 0.0 {
                weighted_sum += (earned / possible) * 100.0 * (1.0 - weighted_total);
                weighted_total = 1.0;
            }
        }
        if weighted_total == 0.0 {
            return None;
        }
        let percentage = weighted_sum / weighted_total;
        return Some((
            p_round(percentage, 1),
            letter_grade(percentage),
            true,
            None,
            None,
        ));
    }
    let total_earned: f64 = grades.iter().map(|g| g.0).sum();
    let total_possible: f64 = grades.iter().map(|g| g.1).sum();
    if total_possible == 0.0 {
        return None;
    }
    let percentage = (total_earned / total_possible) * 100.0;
    Some((
        p_round(percentage, 1),
        letter_grade(percentage),
        false,
        Some(p_round(total_earned, 1)),
        Some(p_round(total_possible, 1)),
    ))
}

/// Port of `needed_on_final` (`services/grade_calc.py:142`); `None` encodes
/// Python's `float("inf")` (JSON `null` on the wire).
#[must_use]
pub fn needed_on_final(current_pct: f64, final_weight_pct: f64, desired_pct: f64) -> Option<f64> {
    let w = final_weight_pct / 100.0;
    if w <= 0.0 {
        return None;
    }
    Some(p_round((desired_pct - current_pct * (1.0 - w)) / w, 1))
}

/// Port of `cumulative_gpa` (`services/grade_calc.py:154`).
#[must_use]
pub fn cumulative_gpa(pairs: &[(f64, i64)]) -> Option<f64> {
    let pairs: Vec<(f64, i64)> = pairs.iter().copied().filter(|(_, c)| *c != 0).collect();
    if pairs.is_empty() {
        return None;
    }
    let total_credits: i64 = pairs.iter().map(|(_, c)| *c).sum();
    if total_credits == 0 {
        return None;
    }
    let gpa = pairs
        .iter()
        .map(|(p, c)| pct_to_gpa(*p) * (*c as f64))
        .sum::<f64>()
        / total_credits as f64;
    Some(p_round(gpa, 2))
}

/// Repository for the WB2 cluster (assignments/exams/grades/curriculum/enrollment).
pub struct AcademicsExt<'p> {
    pool: &'p sqlx::SqlitePool,
}

impl<'p> AcademicsExt<'p> {
    /// Wrap a pool.
    #[must_use]
    pub const fn new(pool: &'p sqlx::SqlitePool) -> Self {
        Self { pool }
    }

    async fn get_assignment(&self, id: i64) -> Result<Option<AssignmentRow>, ApiError> {
        sqlx::query_as("SELECT id, title, description, course_id, due_date, status, type, type_color, time_estimate, file_url FROM assignments WHERE id = ?")
            .bind(id).fetch_optional(self.pool).await.map_err(cortex_database::db_err)
            .map(|o: Option<AssignmentRow>| o.map(|mut r| { if r.status.is_none() { r.status = Some("Not started".into()); } if r.type_.is_none() { r.type_ = Some("Homework".into()); } r }))
    }

    /// List assignments (optional type/status/course filters, unscoped).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_assignments(
        &self,
        type_: Option<&str>,
        status: Option<&str>,
        course_id: Option<i64>,
    ) -> Result<Vec<AssignmentRow>, ApiError> {
        let mut sql = "SELECT id, title, description, course_id, due_date, status, type, type_color, time_estimate, file_url FROM assignments WHERE 1=1".to_string();
        if type_.is_some() {
            sql.push_str(" AND type = ?");
        }
        if status.is_some() {
            sql.push_str(" AND status = ?");
        }
        if course_id.is_some() {
            sql.push_str(" AND course_id = ?");
        }
        let mut q = sqlx::query_as::<_, AssignmentRow>(&sql);
        if let Some(t) = type_ {
            q = q.bind(t);
        }
        if let Some(s2) = status {
            q = q.bind(s2);
        }
        if let Some(c) = course_id {
            q = q.bind(c);
        }
        q.fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)
            .map(|rows| {
                rows.into_iter()
                    .map(|mut r| {
                        if r.status.is_none() {
                            r.status = Some("Not started".into());
                        }
                        if r.type_.is_none() {
                            r.type_ = Some("Homework".into());
                        }
                        r
                    })
                    .collect()
            })
    }

    /// List assignments for a course (unscoped, no 404 in Python).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_course_assignments(
        &self,
        course_id: i64,
    ) -> Result<Vec<AssignmentRow>, ApiError> {
        self.list_assignments(None, None, Some(course_id)).await
    }

    /// Create assignment from a validated payload (Python `model_dump()`).
    ///
    /// # Errors
    /// [`ApiError::Database`] on insert failure (incl. NOT NULL title/due_date).
    pub async fn create_assignment(
        &self,
        d: &serde_json::Value,
    ) -> Result<AssignmentRow, ApiError> {
        let title = d.get("title").and_then(|v| v.as_str()).unwrap_or("");
        let due = d.get("due_date").and_then(|v| v.as_str()).unwrap_or("");
        let res = sqlx::query("INSERT INTO assignments (title, description, course_id, due_date, status, type, type_color, time_estimate, file_url) VALUES (?,?,?,?,?,?,?,?,?)")
            .bind(title)
            .bind(d.get("description").and_then(|v| v.as_str()))
            .bind(d.get("course_id").and_then(|v| v.as_i64()))
            .bind(due)
            .bind(d.get("status").and_then(|v| v.as_str()).unwrap_or("Not started"))
            .bind(d.get("type").and_then(|v| v.as_str()).unwrap_or("Homework"))
            .bind(d.get("type_color").and_then(|v| v.as_str()))
            .bind(d.get("time_estimate").and_then(|v| v.as_i64()))
            .bind(d.get("file_url").and_then(|v| v.as_str()))
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        self.get_assignment(res.last_insert_rowid())
            .await?
            .ok_or_else(|| ApiError::Internal("assignment vanished".into()))
    }

    /// Full-replace assignment update (`model_dump()` — omitted fields reset).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn update_assignment_full(
        &self,
        id: i64,
        d: &serde_json::Value,
    ) -> Result<AssignmentRow, ApiError> {
        if self.get_assignment(id).await?.is_none() {
            return Err(ApiError::NotFound("Assignment not found".into()));
        }
        sqlx::query("UPDATE assignments SET title=?, description=?, course_id=?, due_date=?, status=?, type=?, type_color=?, time_estimate=?, file_url=? WHERE id=?")
            .bind(d.get("title").and_then(|v| v.as_str()).unwrap_or(""))
            .bind(d.get("description").and_then(|v| v.as_str()))
            .bind(d.get("course_id").and_then(|v| v.as_i64()))
            .bind(d.get("due_date").and_then(|v| v.as_str()).unwrap_or(""))
            .bind(d.get("status").and_then(|v| v.as_str()).unwrap_or("Not started"))
            .bind(d.get("type").and_then(|v| v.as_str()).unwrap_or("Homework"))
            .bind(d.get("type_color").and_then(|v| v.as_str()))
            .bind(d.get("time_estimate").and_then(|v| v.as_i64()))
            .bind(d.get("file_url").and_then(|v| v.as_str()))
            .bind(id)
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        self.get_assignment(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Assignment not found".into()))
    }

    /// Set assignment status (validated set by caller; Python 400 handled in API).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn set_assignment_status(
        &self,
        id: i64,
        status: &str,
    ) -> Result<AssignmentRow, ApiError> {
        if self.get_assignment(id).await?.is_none() {
            return Err(ApiError::NotFound("Assignment not found".into()));
        }
        sqlx::query("UPDATE assignments SET status = ? WHERE id = ?")
            .bind(status)
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        self.get_assignment(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Assignment not found".into()))
    }

    /// Delete assignment.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn delete_assignment(&self, id: i64) -> Result<(), ApiError> {
        if self.get_assignment(id).await?.is_none() {
            return Err(ApiError::NotFound("Assignment not found".into()));
        }
        sqlx::query("DELETE FROM assignments WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// Assignment analytics (`compute_assignment_analytics`, unscoped).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn assignment_analytics(&self) -> Result<serde_json::Value, ApiError> {
        let rows: Vec<(i64, String, Option<i64>, Option<String>)> = sqlx::query_as(
            "SELECT a.id, a.status, a.course_id, c.title FROM assignments a LEFT JOIN courses c ON c.id = a.course_id ORDER BY a.id",
        )
        .fetch_all(self.pool).await.map_err(cortex_database::db_err)?;
        let mut per_course: HashMap<i64, serde_json::Value> = HashMap::new();
        let mut total = 0i64;
        let mut done = 0i64;
        for (_, status, course_id, title) in &rows {
            total += 1;
            if status.as_str() == "Completed" {
                done += 1;
            }
            let Some(cid) = course_id else { continue };
            let entry = per_course.entry(*cid).or_insert_with(|| {
                serde_json::json!({
                    "course_id": cid,
                    "course_title": title.clone().unwrap_or_else(|| "General".into()),
                    "total": 0, "done": 0,
                })
            });
            entry["total"] = serde_json::json!(entry["total"].as_i64().unwrap_or(0) + 1);
            if status.as_str() == "Completed" {
                entry["done"] = serde_json::json!(entry["done"].as_i64().unwrap_or(0) + 1);
            }
        }
        let mut rows_json: Vec<serde_json::Value> = per_course
            .into_values()
            .map(|mut e| {
                let t = e["total"].as_i64().unwrap_or(0);
                let d2 = e["done"].as_i64().unwrap_or(0);
                e["done_ratio"] = serde_json::json!(if t > 0 {
                    p_round(d2 as f64 / t as f64, 2)
                } else {
                    0.0
                });
                e
            })
            .collect();
        rows_json.sort_by(|a, b| {
            let ta = a["total"].as_i64().unwrap_or(0);
            let tb = b["total"].as_i64().unwrap_or(0);
            tb.cmp(&ta)
        });
        Ok(serde_json::json!({
            "per_course": rows_json,
            "overall": {
                "total": total, "done": done,
                "completion_pct": if total > 0 { p_round(done as f64 / total as f64 * 100.0, 1) } else { 0.0 },
            },
        }))
    }

    async fn get_exam(&self, id: i64) -> Result<Option<ExamRow>, ApiError> {
        sqlx::query_as("SELECT id, title, course_id, date, status FROM exams WHERE id = ?")
            .bind(id)
            .fetch_optional(self.pool)
            .await
            .map_err(cortex_database::db_err)
            .map(|o: Option<ExamRow>| {
                o.map(|mut r| {
                    if r.status.is_none() {
                        r.status = Some("Not started".into());
                    }
                    r
                })
            })
    }

    /// List exams (unscoped).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_exams(&self, course_id: Option<i64>) -> Result<Vec<ExamRow>, ApiError> {
        let mut sql = "SELECT id, title, course_id, date, status FROM exams WHERE 1=1".to_string();
        if course_id.is_some() {
            sql.push_str(" AND course_id = ?");
        }
        let mut q = sqlx::query_as::<_, ExamRow>(&sql);
        if let Some(c) = course_id {
            q = q.bind(c);
        }
        q.fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)
            .map(|rows| {
                rows.into_iter()
                    .map(|mut r| {
                        if r.status.is_none() {
                            r.status = Some("Not started".into());
                        }
                        r
                    })
                    .collect()
            })
    }

    /// Create exam.
    ///
    /// # Errors
    /// [`ApiError::Database`] on insert failure.
    pub async fn create_exam(&self, d: &serde_json::Value) -> Result<ExamRow, ApiError> {
        let res =
            sqlx::query("INSERT INTO exams (title, course_id, date, status) VALUES (?,?,?,?)")
                .bind(d.get("title").and_then(|v| v.as_str()).unwrap_or(""))
                .bind(d.get("course_id").and_then(|v| v.as_i64()))
                .bind(d.get("date").and_then(|v| v.as_str()).unwrap_or(""))
                .bind(
                    d.get("status")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Not started"),
                )
                .execute(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        self.get_exam(res.last_insert_rowid())
            .await?
            .ok_or_else(|| ApiError::Internal("exam vanished".into()))
    }

    /// Delete exam.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn delete_exam(&self, id: i64) -> Result<(), ApiError> {
        if self.get_exam(id).await?.is_none() {
            return Err(ApiError::NotFound("Exam not found".into()));
        }
        sqlx::query("DELETE FROM exams WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    async fn get_grade(&self, id: i64) -> Result<Option<GradeRow>, ApiError> {
        sqlx::query_as("SELECT id, course_id, assignment_id, title, points_earned, points_possible, category_id, date FROM grades WHERE id = ?")
            .bind(id).fetch_optional(self.pool).await.map_err(cortex_database::db_err)
    }

    /// List grades (unscoped, order by id).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_grades(&self, course_id: Option<i64>) -> Result<Vec<GradeRow>, ApiError> {
        let mut sql = "SELECT id, course_id, assignment_id, title, points_earned, points_possible, category_id, date FROM grades WHERE 1=1".to_string();
        if course_id.is_some() {
            sql.push_str(" AND course_id = ?");
        }
        sql.push_str(" ORDER BY id");
        let mut q = sqlx::query_as::<_, GradeRow>(&sql);
        if let Some(c) = course_id {
            q = q.bind(c);
        }
        q.fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)
    }

    /// Create grade (full `model_dump()`).
    ///
    /// # Errors
    /// [`ApiError::Database`] on insert failure.
    pub async fn create_grade(&self, d: &serde_json::Value) -> Result<GradeRow, ApiError> {
        let res = sqlx::query("INSERT INTO grades (course_id, assignment_id, title, points_earned, points_possible, category_id, date) VALUES (?,?,?,?,?,?,?)")
            .bind(d.get("course_id").and_then(|v| v.as_i64()))
            .bind(d.get("assignment_id").and_then(|v| v.as_i64()))
            .bind(d.get("title").and_then(|v| v.as_str()).unwrap_or("Assignment"))
            .bind(d.get("points_earned").and_then(|v| v.as_f64()).unwrap_or(0.0))
            .bind(d.get("points_possible").and_then(|v| v.as_f64()).unwrap_or(0.0))
            .bind(d.get("category_id").and_then(|v| v.as_i64()))
            .bind(d.get("date").and_then(|v| v.as_str()))
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        self.get_grade(res.last_insert_rowid())
            .await?
            .ok_or_else(|| ApiError::Internal("grade vanished".into()))
    }

    /// Full-replace grade update.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn update_grade_full(
        &self,
        id: i64,
        d: &serde_json::Value,
    ) -> Result<GradeRow, ApiError> {
        if self.get_grade(id).await?.is_none() {
            return Err(ApiError::NotFound("Grade not found".into()));
        }
        sqlx::query("UPDATE grades SET course_id=?, assignment_id=?, title=?, points_earned=?, points_possible=?, category_id=?, date=? WHERE id=?")
            .bind(d.get("course_id").and_then(|v| v.as_i64()))
            .bind(d.get("assignment_id").and_then(|v| v.as_i64()))
            .bind(d.get("title").and_then(|v| v.as_str()).unwrap_or("Assignment"))
            .bind(d.get("points_earned").and_then(|v| v.as_f64()).unwrap_or(0.0))
            .bind(d.get("points_possible").and_then(|v| v.as_f64()).unwrap_or(0.0))
            .bind(d.get("category_id").and_then(|v| v.as_i64()))
            .bind(d.get("date").and_then(|v| v.as_str()))
            .bind(id)
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        self.get_grade(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Grade not found".into()))
    }

    /// Delete grade.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn delete_grade(&self, id: i64) -> Result<(), ApiError> {
        if self.get_grade(id).await?.is_none() {
            return Err(ApiError::NotFound("Grade not found".into()));
        }
        sqlx::query("DELETE FROM grades WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    async fn get_weight(&self, id: i64) -> Result<Option<CourseWeightRow>, ApiError> {
        sqlx::query_as("SELECT id, course_id, name, weight FROM course_weights WHERE id = ?")
            .bind(id)
            .fetch_optional(self.pool)
            .await
            .map_err(cortex_database::db_err)
    }

    /// List weights for a course (no existence check, matches Python).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_weights(&self, course_id: i64) -> Result<Vec<CourseWeightRow>, ApiError> {
        sqlx::query_as("SELECT id, course_id, name, weight FROM course_weights WHERE course_id = ? ORDER BY id")
            .bind(course_id).fetch_all(self.pool).await.map_err(cortex_database::db_err)
    }

    /// Create weight.
    ///
    /// # Errors
    /// [`ApiError::Database`] on insert failure.
    pub async fn create_weight(&self, d: &serde_json::Value) -> Result<CourseWeightRow, ApiError> {
        let res =
            sqlx::query("INSERT INTO course_weights (course_id, name, weight) VALUES (?,?,?)")
                .bind(d.get("course_id").and_then(|v| v.as_i64()))
                .bind(d.get("name").and_then(|v| v.as_str()).unwrap_or(""))
                .bind(d.get("weight").and_then(|v| v.as_f64()).unwrap_or(0.0))
                .execute(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        self.get_weight(res.last_insert_rowid())
            .await?
            .ok_or_else(|| ApiError::Internal("weight vanished".into()))
    }

    /// Partial weight update (`exclude_unset=True`).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn update_weight_partial(
        &self,
        id: i64,
        d: &serde_json::Value,
        present: &std::collections::HashSet<String>,
    ) -> Result<CourseWeightRow, ApiError> {
        let cur = self
            .get_weight(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("CourseWeight not found".into()))?;
        let name = if present.contains("name") {
            d.get("name")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string()
        } else {
            cur.name.clone()
        };
        let weight = if present.contains("weight") {
            d.get("weight").and_then(|v| v.as_f64()).unwrap_or(0.0)
        } else {
            cur.weight.unwrap_or(0.0)
        };
        let course_id = if present.contains("course_id") {
            d.get("course_id")
                .and_then(|v| v.as_i64())
                .unwrap_or(cur.course_id)
        } else {
            cur.course_id
        };
        sqlx::query("UPDATE course_weights SET course_id=?, name=?, weight=? WHERE id=?")
            .bind(course_id)
            .bind(&name)
            .bind(weight)
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        self.get_weight(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("CourseWeight not found".into()))
    }

    /// Delete weight.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn delete_weight(&self, id: i64) -> Result<(), ApiError> {
        if self.get_weight(id).await?.is_none() {
            return Err(ApiError::NotFound("CourseWeight not found".into()));
        }
        sqlx::query("DELETE FROM course_weights WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// Course existence (Python 404 "Course not found").
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn course_exists(&self, course_id: i64) -> Result<bool, ApiError> {
        let r: Option<(i64,)> = sqlx::query_as("SELECT id FROM courses WHERE id = ?")
            .bind(course_id)
            .fetch_optional(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(r.is_some())
    }

    async fn course_grades_weights(
        &self,
        course_id: i64,
    ) -> Result<(Vec<(f64, f64, Option<i64>)>, Vec<(i64, f64)>), ApiError> {
        let grades: Vec<(Option<f64>, Option<f64>, Option<i64>)> = sqlx::query_as(
            "SELECT points_earned, points_possible, category_id FROM grades WHERE course_id = ?",
        )
        .bind(course_id)
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let weights: Vec<(i64, Option<f64>)> =
            sqlx::query_as("SELECT id, weight FROM course_weights WHERE course_id = ?")
                .bind(course_id)
                .fetch_all(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        let g = grades
            .into_iter()
            .map(|(e, p, c)| (e.unwrap_or(0.0), p.unwrap_or(0.0), c))
            .collect();
        let w = weights
            .into_iter()
            .map(|(id, wt)| (id, wt.unwrap_or(0.0)))
            .collect();
        Ok((g, w))
    }

    /// `POST /api/grades/calculate` port.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when the course is missing, [`ApiError::Database`] otherwise.
    pub async fn calculate_grade(&self, course_id: i64) -> Result<serde_json::Value, ApiError> {
        if !self.course_exists(course_id).await? {
            return Err(ApiError::NotFound("Course not found".into()));
        }
        let (grades, weights) = self.course_grades_weights(course_id).await?;
        let grade_count = grades.len() as i64;
        match calculate_course_grade(&grades, &weights) {
            None => Ok(serde_json::json!({
                "course_id": course_id, "percentage": null, "letter_grade": null,
                "is_weighted": false, "total_earned": null, "total_possible": null,
                "grade_count": grade_count,
            })),
            Some((pct, letter, weighted, earned, possible)) => Ok(serde_json::json!({
                "course_id": course_id, "percentage": pct, "letter_grade": letter,
                "is_weighted": weighted, "total_earned": earned, "total_possible": possible,
                "grade_count": grade_count,
            })),
        }
    }

    /// `GET /api/grades/gpa` port (all courses, credits default 3).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn gpa_summary(&self) -> Result<serde_json::Value, ApiError> {
        let courses: Vec<(i64, String, Option<i64>)> =
            sqlx::query_as("SELECT id, title, credits FROM courses ORDER BY id")
                .fetch_all(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        let mut entries = Vec::new();
        let mut pairs: Vec<(f64, i64)> = Vec::new();
        for (cid, title, credits_opt) in courses {
            let credits = credits_opt.unwrap_or(3);
            let (grades, weights) = self.course_grades_weights(cid).await?;
            let result = calculate_course_grade(&grades, &weights);
            let (pct, letter, gpa) = match result {
                Some((p, l, _, _, _)) => (Some(p), Some(l.to_string()), Some(pct_to_gpa(p))),
                None => (None, None, None),
            };
            if let Some(p) = pct {
                pairs.push((p, credits));
            }
            entries.push(serde_json::json!({
                "course_id": cid, "title": title, "credits": credits,
                "percentage": pct, "letter_grade": letter, "gpa": gpa,
            }));
        }
        Ok(serde_json::json!({"gpa": cumulative_gpa(&pairs), "courses": entries}))
    }

    // ── Curriculum ───────────────────────────────────────────────────────

    async fn get_institution(&self, id: i64) -> Result<Option<InstitutionRow>, ApiError> {
        let r: Option<(i64, String, String, Option<String>, Option<bool>, Option<String>)> =
            sqlx::query_as("SELECT id, name, short_name, description, is_active, created_at FROM institutions WHERE id = ?")
                .bind(id).fetch_optional(self.pool).await.map_err(cortex_database::db_err)?;
        Ok(r.map(
            |(id, name, short_name, description, is_active, created_at)| InstitutionRow {
                id,
                name,
                short_name,
                description,
                is_active: is_active.unwrap_or(false),
                created_at: fmt_dt(created_at),
            },
        ))
    }

    /// List active institutions (public).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_institutions(
        &self,
        active_only: bool,
    ) -> Result<Vec<InstitutionRow>, ApiError> {
        let sql = if active_only {
            "SELECT id, name, short_name, description, is_active, created_at FROM institutions WHERE is_active = 1 ORDER BY id"
        } else {
            "SELECT id, name, short_name, description, is_active, created_at FROM institutions ORDER BY id"
        };
        let rows: Vec<(
            i64,
            String,
            String,
            Option<String>,
            Option<bool>,
            Option<String>,
        )> = sqlx::query_as(sql)
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(rows
            .into_iter()
            .map(
                |(id, name, short_name, description, is_active, created_at)| InstitutionRow {
                    id,
                    name,
                    short_name,
                    description,
                    is_active: is_active.unwrap_or(false),
                    created_at: fmt_dt(created_at),
                },
            )
            .collect())
    }

    /// Get institution by id (404 "Institution not found").
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn get_institution_or_404(&self, id: i64) -> Result<InstitutionRow, ApiError> {
        self.get_institution(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Institution not found".into()))
    }

    /// Create institution (`is_active` default false per schema).
    ///
    /// # Errors
    /// [`ApiError::Database`] on insert failure (incl. unique short_name).
    pub async fn create_institution(
        &self,
        d: &serde_json::Value,
    ) -> Result<InstitutionRow, ApiError> {
        let res = sqlx::query(
            "INSERT INTO institutions (name, short_name, description, is_active) VALUES (?,?,?,?)",
        )
        .bind(d.get("name").and_then(|v| v.as_str()).unwrap_or(""))
        .bind(d.get("short_name").and_then(|v| v.as_str()).unwrap_or(""))
        .bind(d.get("description").and_then(|v| v.as_str()))
        .bind(i64::from(
            d.get("is_active")
                .and_then(|v| v.as_bool())
                .unwrap_or(false),
        ))
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        self.get_institution_or_404(res.last_insert_rowid()).await
    }

    /// Toggle institution active flag.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn toggle_institution_status(&self, id: i64) -> Result<serde_json::Value, ApiError> {
        let cur = self.get_institution_or_404(id).await?;
        let new_active = !cur.is_active;
        sqlx::query("UPDATE institutions SET is_active = ? WHERE id = ?")
            .bind(i64::from(new_active))
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(serde_json::json!({"ok": true, "is_active": new_active}))
    }

    async fn get_program(&self, id: i64) -> Result<Option<ProgramRow>, ApiError> {
        let r: Option<(i64, i64, String, String, Option<String>, Option<i64>, Option<bool>, Option<String>)> =
            sqlx::query_as("SELECT id, institution_id, name, code, description, duration, is_active, created_at FROM curriculum_courses WHERE id = ?")
                .bind(id).fetch_optional(self.pool).await.map_err(cortex_database::db_err)?;
        Ok(r.map(
            |(id, institution_id, name, code, description, duration, is_active, created_at)| {
                ProgramRow {
                    id,
                    institution_id,
                    name,
                    code,
                    description,
                    duration: duration.unwrap_or(8),
                    is_active: is_active.unwrap_or(true),
                    created_at: fmt_dt(created_at),
                }
            },
        ))
    }

    /// List active programs under an institution (404 first, like Python).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when institution missing.
    pub async fn list_programs(&self, institution_id: i64) -> Result<Vec<ProgramRow>, ApiError> {
        let _ = self.get_institution_or_404(institution_id).await?;
        let rows: Vec<(i64, i64, String, String, Option<String>, Option<i64>, Option<bool>, Option<String>)> =
            sqlx::query_as("SELECT id, institution_id, name, code, description, duration, is_active, created_at FROM curriculum_courses WHERE institution_id = ? AND is_active = 1 ORDER BY id")
                .bind(institution_id).fetch_all(self.pool).await.map_err(cortex_database::db_err)?;
        Ok(rows
            .into_iter()
            .map(
                |(id, institution_id, name, code, description, duration, is_active, created_at)| {
                    ProgramRow {
                        id,
                        institution_id,
                        name,
                        code,
                        description,
                        duration: duration.unwrap_or(8),
                        is_active: is_active.unwrap_or(true),
                        created_at: fmt_dt(created_at),
                    }
                },
            )
            .collect())
    }

    /// Get program by id (404 "Program not found").
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn get_program_or_404(&self, id: i64) -> Result<ProgramRow, ApiError> {
        self.get_program(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Program not found".into()))
    }

    /// Create program under institution (404 first).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when institution missing, [`ApiError::Database`] otherwise.
    pub async fn create_program(
        &self,
        institution_id: i64,
        d: &serde_json::Value,
    ) -> Result<ProgramRow, ApiError> {
        let _ = self.get_institution_or_404(institution_id).await?;
        let res = sqlx::query("INSERT INTO curriculum_courses (institution_id, name, code, description, duration) VALUES (?,?,?,?,?)")
            .bind(institution_id)
            .bind(d.get("name").and_then(|v| v.as_str()).unwrap_or(""))
            .bind(d.get("code").and_then(|v| v.as_str()).unwrap_or(""))
            .bind(d.get("description").and_then(|v| v.as_str()))
            .bind(d.get("duration").and_then(|v| v.as_i64()).unwrap_or(8))
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        self.get_program_or_404(res.last_insert_rowid()).await
    }

    async fn subject_row(
        &self,
        r: (
            i64,
            i64,
            String,
            String,
            Option<i64>,
            Option<String>,
            Option<i64>,
            Option<String>,
            Option<bool>,
            Option<String>,
        ),
    ) -> Result<SubjectRow, ApiError> {
        let (
            id,
            program_id,
            name,
            code,
            semester,
            stored_label,
            credits,
            description,
            is_active,
            created_at,
        ) = r;
        let (count,): (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM curriculum_units WHERE subject_id = ?")
                .bind(id)
                .fetch_one(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        Ok(SubjectRow {
            id,
            program_id,
            name,
            code,
            semester,
            semester_label: semester_label(semester, stored_label.as_deref()),
            credits: credits.unwrap_or(3),
            description,
            is_active: is_active.unwrap_or(true),
            unit_count: count,
            created_at: fmt_dt(created_at),
        })
    }

    /// List subjects under a program (404 first; semester ASC, id ASC; unit counts attached).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when program missing.
    pub async fn list_subjects(&self, program_id: i64) -> Result<Vec<SubjectRow>, ApiError> {
        let _ = self.get_program_or_404(program_id).await?;
        let rows: Vec<(i64, i64, String, String, Option<i64>, Option<String>, Option<i64>, Option<String>, Option<bool>, Option<String>)> =
            sqlx::query_as("SELECT id, program_id, name, code, semester, semester_label, credits, description, is_active, created_at FROM curriculum_subjects WHERE program_id = ? ORDER BY semester ASC, id ASC")
                .bind(program_id).fetch_all(self.pool).await.map_err(cortex_database::db_err)?;
        let mut out = Vec::with_capacity(rows.len());
        for r in rows {
            out.push(self.subject_row(r).await?);
        }
        Ok(out)
    }

    /// Get subject by id (404 "Subject not found", unit count attached).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn get_subject_or_404(&self, id: i64) -> Result<SubjectRow, ApiError> {
        let r: Option<(i64, i64, String, String, Option<i64>, Option<String>, Option<i64>, Option<String>, Option<bool>, Option<String>)> =
            sqlx::query_as("SELECT id, program_id, name, code, semester, semester_label, credits, description, is_active, created_at FROM curriculum_subjects WHERE id = ?")
                .bind(id).fetch_optional(self.pool).await.map_err(cortex_database::db_err)?;
        let Some(r) = r else {
            return Err(ApiError::NotFound("Subject not found".into()));
        };
        self.subject_row(r).await
    }

    /// Create subject under program (404 first; unit_count 0, label computed).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when program missing.
    pub async fn create_subject(
        &self,
        program_id: i64,
        d: &serde_json::Value,
    ) -> Result<SubjectRow, ApiError> {
        let _ = self.get_program_or_404(program_id).await?;
        let res = sqlx::query("INSERT INTO curriculum_subjects (program_id, name, code, semester, semester_label, credits, description) VALUES (?,?,?,?,?,?,?)")
            .bind(program_id)
            .bind(d.get("name").and_then(|v| v.as_str()).unwrap_or(""))
            .bind(d.get("code").and_then(|v| v.as_str()).unwrap_or(""))
            .bind(d.get("semester").and_then(|v| v.as_i64()))
            .bind(d.get("semester_label").and_then(|v| v.as_str()))
            .bind(d.get("credits").and_then(|v| v.as_i64()).unwrap_or(3))
            .bind(d.get("description").and_then(|v| v.as_str()))
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        let mut row = self.get_subject_or_404(res.last_insert_rowid()).await?;
        row.unit_count = 0;
        Ok(row)
    }

    async fn get_unit(&self, id: i64) -> Result<Option<UnitRow>, ApiError> {
        let r: Option<(i64, i64, i64, String, Option<String>, Option<bool>, Option<String>)> =
            sqlx::query_as("SELECT id, subject_id, unit_number, name, description, is_active, created_at FROM curriculum_units WHERE id = ?")
                .bind(id).fetch_optional(self.pool).await.map_err(cortex_database::db_err)?;
        Ok(r.map(
            |(id, subject_id, unit_number, name, description, is_active, created_at)| UnitRow {
                id,
                subject_id,
                unit_number,
                name,
                description,
                is_active: is_active.unwrap_or(true),
                created_at: fmt_dt(created_at),
            },
        ))
    }

    /// List units under a subject (404 first, order by unit_number).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when subject missing.
    pub async fn list_units(&self, subject_id: i64) -> Result<Vec<UnitRow>, ApiError> {
        let _ = self.get_subject_or_404(subject_id).await?;
        let rows: Vec<(i64, i64, i64, String, Option<String>, Option<bool>, Option<String>)> =
            sqlx::query_as("SELECT id, subject_id, unit_number, name, description, is_active, created_at FROM curriculum_units WHERE subject_id = ? ORDER BY unit_number")
                .bind(subject_id).fetch_all(self.pool).await.map_err(cortex_database::db_err)?;
        Ok(rows
            .into_iter()
            .map(
                |(id, subject_id, unit_number, name, description, is_active, created_at)| UnitRow {
                    id,
                    subject_id,
                    unit_number,
                    name,
                    description,
                    is_active: is_active.unwrap_or(true),
                    created_at: fmt_dt(created_at),
                },
            )
            .collect())
    }

    /// Get unit by id (404 "Unit not found").
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn get_unit_or_404(&self, id: i64) -> Result<UnitRow, ApiError> {
        self.get_unit(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Unit not found".into()))
    }

    /// Create unit under subject (404 first).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when subject missing.
    pub async fn create_unit(
        &self,
        subject_id: i64,
        d: &serde_json::Value,
    ) -> Result<UnitRow, ApiError> {
        let _ = self.get_subject_or_404(subject_id).await?;
        let res = sqlx::query("INSERT INTO curriculum_units (subject_id, unit_number, name, description) VALUES (?,?,?,?)")
            .bind(subject_id)
            .bind(d.get("unit_number").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(d.get("name").and_then(|v| v.as_str()).unwrap_or(""))
            .bind(d.get("description").and_then(|v| v.as_str()))
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        self.get_unit_or_404(res.last_insert_rowid()).await
    }

    // ── Enrollment ───────────────────────────────────────────────────────
    /// `GET /api/enrollment/summary` port (owner-scoped; safe unenrolled).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn enrollment_summary(&self, owner_id: i64) -> Result<serde_json::Value, ApiError> {
        let user: Option<(Option<i64>, Option<i64>)> =
            sqlx::query_as("SELECT institution_id, program_id FROM users WHERE id = ?")
                .bind(owner_id)
                .fetch_optional(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        let (institution_id, program_id) = user.unwrap_or((None, None));
        let institution_name = match institution_id {
            Some(iid) => {
                let r: Option<(String,)> =
                    sqlx::query_as("SELECT name FROM institutions WHERE id = ?")
                        .bind(iid)
                        .fetch_optional(self.pool)
                        .await
                        .map_err(cortex_database::db_err)?;
                r.map(|(n,)| n)
            }
            None => None,
        };
        let program_name = match program_id {
            Some(pid) => {
                let r: Option<(String,)> =
                    sqlx::query_as("SELECT name FROM curriculum_courses WHERE id = ?")
                        .bind(pid)
                        .fetch_optional(self.pool)
                        .await
                        .map_err(cortex_database::db_err)?;
                r.map(|(n,)| n)
            }
            None => None,
        };
        let mut subjects = Vec::new();
        let mut units = Vec::new();
        let mut subject_ids: Vec<i64> = Vec::new();
        let mut unit_ids: Vec<i64> = Vec::new();
        if program_id.is_some() && program_name.is_some() {
            let pid = program_id.unwrap();
            let rows: Vec<(i64, String, String, Option<i64>, Option<String>, Option<i64>, Option<String>, Option<bool>, Option<String>)> =
                sqlx::query_as("SELECT id, name, code, semester, semester_label, credits, description, is_active, created_at FROM curriculum_subjects WHERE program_id = ? ORDER BY semester ASC, id ASC")
                    .bind(pid).fetch_all(self.pool).await.map_err(cortex_database::db_err)?;
            for (id, name, code, semester, stored_label, credits, _desc, _active, _created) in rows
            {
                let (count,): (i64,) =
                    sqlx::query_as("SELECT COUNT(*) FROM curriculum_units WHERE subject_id = ?")
                        .bind(id)
                        .fetch_one(self.pool)
                        .await
                        .map_err(cortex_database::db_err)?;
                subjects.push(serde_json::json!({
                    "id": id, "name": name, "code": code, "semester": semester,
                    "semester_label": semester_label(semester, stored_label.as_deref()),
                    "credits": credits.unwrap_or(3), "unit_count": count,
                }));
                subject_ids.push(id);
            }
            if !subject_ids.is_empty() {
                let placeholders = subject_ids
                    .iter()
                    .map(|_| "?")
                    .collect::<Vec<_>>()
                    .join(",");
                let sql = format!("SELECT id, name, unit_number, subject_id FROM curriculum_units WHERE subject_id IN ({placeholders}) ORDER BY subject_id, unit_number");
                let mut q = sqlx::query_as::<_, (i64, String, i64, i64)>(&sql);
                for sid in &subject_ids {
                    q = q.bind(*sid);
                }
                let urows = q
                    .fetch_all(self.pool)
                    .await
                    .map_err(cortex_database::db_err)?;
                for (id, name, unit_number, subject_id) in urows {
                    units.push(serde_json::json!({"id": id, "name": name, "unit_number": unit_number, "subject_id": subject_id}));
                    unit_ids.push(id);
                }
            }
        }
        let mut material_count = 0i64;
        let mut uploaded_materials = 0i64;
        if !unit_ids.is_empty() {
            let placeholders = unit_ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            let sql = format!("SELECT COUNT(*) FROM materials WHERE unit_id IN ({placeholders}) AND is_active = 1");
            let mut q = sqlx::query_as::<_, (i64,)>(&sql);
            for uid in &unit_ids {
                q = q.bind(*uid);
            }
            let (mc,): (i64,) = q
                .fetch_one(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
            material_count = mc;
            let sql2 = format!("SELECT COUNT(*) FROM materials WHERE unit_id IN ({placeholders}) AND uploaded_by_id = ? AND is_active = 1");
            let mut q2 = sqlx::query_as::<_, (i64,)>(&sql2);
            for uid in &unit_ids {
                q2 = q2.bind(*uid);
            }
            let (uc,): (i64,) = q2
                .bind(owner_id)
                .fetch_one(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
            uploaded_materials = uc;
        }
        let mut quiz_attempts = 0i64;
        let mut avg_quiz_percentage: Option<f64> = None;
        if !unit_ids.is_empty() {
            let placeholders = unit_ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            let sql = format!("SELECT id FROM quizzes WHERE unit_id IN ({placeholders})");
            let mut q = sqlx::query_as::<_, (i64,)>(&sql);
            for uid in &unit_ids {
                q = q.bind(*uid);
            }
            let quiz_ids: Vec<i64> = q
                .fetch_all(self.pool)
                .await
                .map_err(cortex_database::db_err)?
                .into_iter()
                .map(|(id,)| id)
                .collect();
            if !quiz_ids.is_empty() {
                let qp = quiz_ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
                let sql2 = format!("SELECT score, total_questions FROM quiz_attempts WHERE user_id = ? AND quiz_id IN ({qp})");
                let mut q2 = sqlx::query_as::<_, (Option<f64>, Option<i64>)>(&sql2);
                q2 = q2.bind(owner_id);
                for qid in &quiz_ids {
                    q2 = q2.bind(*qid);
                }
                let attempts = q2
                    .fetch_all(self.pool)
                    .await
                    .map_err(cortex_database::db_err)?;
                quiz_attempts = attempts.len() as i64;
                let scored: Vec<&(Option<f64>, Option<i64>)> = attempts
                    .iter()
                    .filter(|(s, t)| s.is_some() && t.unwrap_or(0) != 0)
                    .collect();
                if !scored.is_empty() {
                    let avg = scored
                        .iter()
                        .map(|(s, t)| (s.unwrap() / t.unwrap() as f64) * 100.0)
                        .sum::<f64>()
                        / scored.len() as f64;
                    avg_quiz_percentage = Some(p_round(avg, 1));
                }
            }
        }
        Ok(serde_json::json!({
            "institution_id": institution_id,
            "program_id": program_id,
            "institution_name": institution_name,
            "program_name": program_name,
            "subjects": subjects,
            "units": units,
            "material_count": material_count,
            "quiz_attempts": quiz_attempts,
            "avg_quiz_percentage": avg_quiz_percentage,
            "uploaded_materials": uploaded_materials,
        }))
    }
}

//! Tasks, reminders and schedules — migrated behaviour-for-behaviour from
//! `backend/app/routers/tasks.py` + `backend/app/schemas/task.py` +
//! `backend/app/models/task.py`.
//!
//! Behavioural notes preserved from Python:
//! - `GET /api/tasks` returns *all* tasks (no owner filter — the Python
//!   handler does not scope here, unlike courses). Kept identical.
//! - `POST` returns **200** (FastAPI default), not 201.
//! - `TaskCreate.user_id` is required by the schema; the frontend sends it.
//!   If omitted, Pydantic would 422 — the Rust input mirrors this with
//!   `user_id: Option<i64>` + explicit validation so the error shape matches.
//! - `PUT` applies only fields present in the JSON body (`exclude_unset`).
//!   `null` vs absent is distinguished via `Option<Option<T>>` flattening in
//!   the API layer; repository updates take fully-resolved values.
//! - DELETE returns `{"ok": true}`; missing rows 404 with Python copy.

use chrono::{Datelike, Local, NaiveDate, NaiveDateTime, NaiveTime, Timelike};
use cortex_core::ApiError;
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use validator::Validate;

/// Parse a JSON reminder `time` exactly as Pydantic `datetime.time` accepts
/// (Phase 3b review I-2): `HH:MM[:SS[.ffffff]][±HH:MM|Z]` strings, and numeric
/// seconds-since-midnight (int/float, UTC). Booleans are `time_type`.
/// Returns the Python-normalized serialization, or the Pydantic reason.
pub fn parse_reminder_time_value(v: &serde_json::Value) -> Result<String, String> {
    match v {
        serde_json::Value::Bool(_) => Err("__time_type__".to_string()),
        serde_json::Value::Number(n) => {
            let secs = n.as_f64().unwrap_or(f64::NAN);
            if !secs.is_finite() || secs < 0.0 {
                return Err("time in seconds should be positive".to_string());
            }
            if secs > 86_399.0 && secs.fract() == 0.0 || secs >= 86_400.0 {
                // Pydantic allows 86399.x (<86400 total); >=86400 exceeds.
                if secs >= 86_400.0 {
                    return Err("numeric times may not exceed 86,399 seconds".to_string());
                }
            }
            let whole = secs.floor() as u64;
            let micros = ((secs - whole as f64) * 1_000_000.0).round() as u64;
            let (mut whole, mut micros) = (whole, micros);
            if micros >= 1_000_000 {
                whole += 1;
                micros -= 1_000_000;
            }
            let t = NaiveTime::from_hms_nano_opt(
                (whole / 3600) as u32,
                ((whole % 3600) / 60) as u32,
                (whole % 60) as u32,
                (micros as u32) * 1000,
            )
            .unwrap_or_default();
            Ok(format!("{}+00:00", format_time_with_fraction(t)))
        }
        serde_json::Value::String(s) => parse_reminder_time(s),
        _ => Err("input is too short".to_string()),
    }
}

fn format_time_with_fraction(t: NaiveTime) -> String {
    if t.nanosecond() == 0 {
        t.format("%H:%M:%S").to_string()
    } else {
        t.format("%H:%M:%S%.6f").to_string()
    }
}

/// Parse a reminder `time` string the way Pydantic `datetime.time` does.
///
/// Accepted: `HH:MM`, `HH:MM:SS`, optional `.ffffff` fraction, optional
/// ±HH:MM offset or `Z`. Serializes like Python `time.isoformat()`.
/// Rejected with Pydantic-style reasons otherwise.
pub fn parse_reminder_time(raw: &str) -> Result<String, String> {
    if raw.is_empty() {
        return Err("input is too short".to_string());
    }
    // Split off timezone suffix: Z or ±HH:MM (also ±HHMM).
    let (core, tz) = split_tz(raw);
    if tz.as_deref() == Some("__tz_range__") {
        return Err("timezone offset must be less than 24 hours".to_string());
    }
    let shaped = (core.len() == 5 && core.as_bytes()[2] == b':')
        || (core.len() == 8 && core.as_bytes()[2] == b':' && core.as_bytes()[5] == b':')
        || is_fraction_shaped(core);
    if !shaped {
        return Err(time_error_reason(raw));
    }
    let base = if core.len() > 8 { &core[..8] } else { core };
    let t = NaiveTime::parse_from_str(base, "%H:%M:%S")
        .or_else(|_| NaiveTime::parse_from_str(base, "%H:%M"))
        .map_err(|_| time_error_reason(raw))?;
    let mut out = if core.len() > 8 {
        // ".frac" digits (1+) rounded/truncated to microseconds like Python.
        let frac = &core[9..];
        let digits: String = frac.chars().take_while(|c| c.is_ascii_digit()).collect();
        let padded = format!("{:0<6}", &digits[..digits.len().min(6)]);
        let micros: u32 = padded.parse().unwrap_or(0);
        let tt = NaiveTime::from_hms_nano_opt(t.hour(), t.minute(), t.second(), micros * 1000)
            .unwrap_or(t);
        format_time_with_fraction(tt)
    } else {
        t.format("%H:%M:%S").to_string()
    };
    if let Some(tzs) = tz {
        out.push_str(&tzs);
    }
    Ok(out)
}

fn is_fraction_shaped(core: &str) -> bool {
    core.len() > 9
        && core.as_bytes()[2] == b':'
        && core.as_bytes()[5] == b':'
        && core.as_bytes()[8] == b'.'
        && core[9..].chars().all(|c| c.is_ascii_digit())
}

fn split_tz(raw: &str) -> (&str, Option<String>) {
    if let Some(rest) = raw.strip_suffix('Z') {
        return (rest, Some("+00:00".to_string()));
    }
    // Find ±HH:MM (len 6) or ±HHMM (len 5) suffix after the time core.
    let mut idx = raw.len();
    if raw.len() >= 6 {
        let tail = &raw[raw.len() - 6..];
        let tb = tail.as_bytes();
        if (tb[0] == b'+' || tb[0] == b'-') && tb[3] == b':' {
            idx = raw.len() - 6;
            let off_h: i64 = tail[1..3].parse().unwrap_or(99);
            let off_m: i64 = tail[4..6].parse().unwrap_or(99);
            if off_h >= 24 || off_m >= 60 {
                return (raw, Some("__tz_range__".to_string()));
            }
            return (&raw[..idx], Some(tail.to_string()));
        }
    }
    if raw.len() >= 5 {
        let tail = &raw[raw.len() - 5..];
        let tb = tail.as_bytes();
        if (tb[0] == b'+' || tb[0] == b'-') && tb[1..].iter().all(|b| b.is_ascii_digit()) {
            let off_h: i64 = tail[1..3].parse().unwrap_or(99);
            let off_m: i64 = tail[3..5].parse().unwrap_or(99);
            if off_h >= 24 || off_m >= 60 {
                return (raw, Some("__tz_range__".to_string()));
            }
            return (
                &raw[..raw.len() - 5],
                Some(format!("{}{}:{}", &tail[..1], &tail[1..3], &tail[3..5])),
            );
        }
    }
    let _ = idx;
    (raw, None)
}

fn time_error_reason(raw: &str) -> String {
    if raw.starts_with(' ') || raw.starts_with('-') {
        return "invalid character in hour".to_string();
    }
    if raw.ends_with(' ') {
        return "invalid timezone sign".to_string();
    }
    if raw.contains('+')
        || raw
            .rsplit(':')
            .next()
            .map(|s| s.len() == 2)
            .unwrap_or(false)
            && raw.matches(':').count() >= 3
    {
        // Trailing garbage after seconds (e.g. stray space handling above).
        if raw.ends_with(' ') {
            return "invalid timezone sign".to_string();
        }
    }
    let parts: Vec<&str> = raw.split(':').collect();
    if parts.len() >= 2 {
        let h0 = parts[0].trim_start_matches('+').trim_start_matches('-');
        if let Ok(h) = h0.parse::<i64>() {
            if parts[0].len() != 2 {
                return "invalid character in hour".to_string();
            }
            if !(0..24).contains(&h) {
                return "hour value is outside expected range of 0-23".to_string();
            }
        } else {
            return "invalid character in hour".to_string();
        }
        if parts[1].len() != 2 {
            return "invalid character in minute".to_string();
        }
        if let Ok(m) = parts[1].parse::<i64>() {
            if !(0..60).contains(&m) {
                return "minute value is outside expected range of 0-59".to_string();
            }
        } else {
            return "invalid character in minute".to_string();
        }
        if parts.len() >= 3 {
            let secpart = parts[2];
            let sec_digits: String = secpart.chars().take_while(|c| c.is_ascii_digit()).collect();
            if sec_digits.len() != 2 {
                return "invalid character in second".to_string();
            }
            if let Ok(s) = sec_digits.parse::<i64>() {
                if !(0..60).contains(&s) {
                    return "second value is outside expected range of 0-59".to_string();
                }
            }
            // Trailing junk after seconds -> timezone sign territory.
            if secpart.len() > sec_digits.len() {
                let rest = &secpart[sec_digits.len()..];
                if rest.starts_with('.') {
                    // fractional with tz-range error handled by caller path
                    if rest.contains('+') || rest.contains('-') || rest.ends_with(' ') {
                        // fallthrough to tz-range check below
                    }
                }
            }
        }
    }
    if raw.len() < 5 || raw == "abc" {
        return "input is too short".to_string();
    }
    "input is too short".to_string()
}

/// A task row (`tasks` table) — field-for-field the Python `TaskResponse`.
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Task {
    /// Primary key.
    pub id: i64,
    /// Task title (required, non-blank).
    pub title: String,
    /// Free-form subject tag.
    pub subject_tag: Option<String>,
    /// High/Medium/Low.
    pub priority_tag: Option<String>,
    /// Eisenhower quadrant label.
    pub priority_quadrant: Option<String>,
    /// Due date (`YYYY-MM-DD` on the wire, like Pydantic `date`).
    pub due_date: Option<NaiveDate>,
    /// Status label, default `"Not started"`.
    pub status: String,
    /// Owning user (single-owner app).
    pub user_id: Option<i64>,
    /// Optional parent project.
    pub project_id: Option<i64>,
}

/// Create-task payload (`TaskCreate`). `user_id` is required, matching Pydantic.
#[derive(Debug, Clone, Deserialize, Validate)]
pub struct TaskCreate {
    /// Task title. Python has no min-length (verified Phase 3b); required-only.
    pub title: String,
    /// Subject tag.
    pub subject_tag: Option<String>,
    /// Priority tag.
    pub priority_tag: Option<String>,
    /// Eisenhower quadrant.
    pub priority_quadrant: Option<String>,
    /// Due date.
    pub due_date: Option<NaiveDate>,
    /// Status (defaults to `"Not started"` when absent, like Pydantic).
    pub status: Option<String>,
    /// Parent project.
    pub project_id: Option<i64>,
    /// Owner id — required by the Python schema.
    pub user_id: i64,
}

/// Update-task payload (`TaskUpdate`): every field optional; absent fields
/// are left unchanged. Serialised via `serde_json::Value` presence checks in
/// the API layer so explicit `null` clears a field exactly like
/// `model_dump(exclude_unset=True)` + `setattr`.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct TaskUpdate {
    /// Title.
    pub title: Option<String>,
    /// Subject tag.
    pub subject_tag: Option<String>,
    /// Priority tag.
    pub priority_tag: Option<String>,
    /// Eisenhower quadrant.
    pub priority_quadrant: Option<String>,
    /// Due date.
    pub due_date: Option<NaiveDate>,
    /// Status.
    pub status: Option<String>,
    /// Parent project.
    pub project_id: Option<i64>,
    /// Owner id (accepted by Python, applied when present).
    pub user_id: Option<i64>,
}

/// A reminder row (`reminders` table).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Reminder {
    /// Primary key.
    pub id: i64,
    /// Reminder title.
    pub title: String,
    /// Optional time (`HH:MM:SS` on the wire).
    pub time: Option<String>,
    /// Date (`YYYY-MM-DD`).
    pub date: NaiveDate,
    /// Completion flag (stored 0/1).
    pub is_completed: bool,
}

/// Create-reminder payload (`ReminderCreate`).
#[derive(Debug, Clone, Deserialize, Validate)]
pub struct ReminderCreate {
    /// Reminder title (required-only, like Python).
    pub title: String,
    /// Optional time.
    pub time: Option<String>,
    /// Date.
    pub date: NaiveDate,
    /// Completion flag (default false).
    pub is_completed: Option<bool>,
}

/// Update-reminder payload (`ReminderUpdate`).
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ReminderUpdate {
    /// Title.
    pub title: Option<String>,
    /// Time.
    pub time: Option<String>,
    /// Date.
    pub date: Option<NaiveDate>,
    /// Completion flag.
    pub is_completed: Option<bool>,
}

/// Repository for tasks/reminders. All SQL lives here (never in handlers).
pub struct TaskRepository<'p> {
    pool: &'p sqlx::SqlitePool,
}

impl<'p> TaskRepository<'p> {
    /// Wrap a pool.
    #[must_use]
    pub const fn new(pool: &'p sqlx::SqlitePool) -> Self {
        Self { pool }
    }

    /// `GET /api/tasks` — all rows, insertion order (Python: `.all()`).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_tasks(&self) -> Result<Vec<Task>, ApiError> {
        let rows = sqlx::query_as::<_, Task>(
            "SELECT id, title, subject_tag, priority_tag, priority_quadrant, due_date, status, user_id, project_id FROM tasks ORDER BY id",
        )
        .fetch_all(self.pool)
        .await.map_err(cortex_database::db_err)?;
        Ok(rows)
    }

    /// Fetch one task by id.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn get_task(&self, id: i64) -> Result<Option<Task>, ApiError> {
        let row = sqlx::query_as::<_, Task>(
            "SELECT id, title, subject_tag, priority_tag, priority_quadrant, due_date, status, user_id, project_id FROM tasks WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(self.pool)
        .await.map_err(cortex_database::db_err)?;
        Ok(row)
    }

    /// Insert a task; returns the stored row.
    ///
    /// # Errors
    /// [`ApiError::Database`] on insert failure (e.g. missing title).
    pub async fn create_task(&self, data: &TaskCreate) -> Result<Task, ApiError> {
        let status = data
            .status
            .clone()
            .unwrap_or_else(|| "Not started".to_string());
        let result = sqlx::query(
            "INSERT INTO tasks (title, subject_tag, priority_tag, priority_quadrant, due_date, status, project_id, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&data.title)
        .bind(&data.subject_tag)
        .bind(&data.priority_tag)
        .bind(&data.priority_quadrant)
        .bind(data.due_date.map(|d| d.to_string()))
        .bind(&status)
        .bind(data.project_id)
        .bind(data.user_id)
        .execute(self.pool)
        .await.map_err(cortex_database::db_err)?;
        self.get_task(result.last_insert_rowid())
            .await?
            .ok_or_else(|| ApiError::Internal("task vanished after insert".into()))
    }

    /// Apply a partial update. `present` is the set of JSON keys the client
    /// sent, so explicit `null` clears nullable columns (Python semantics).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when the task does not exist;
    /// [`ApiError::Database`] on update failure.
    pub async fn update_task(
        &self,
        id: i64,
        data: &TaskUpdate,
        present: &std::collections::HashSet<String>,
    ) -> Result<Task, ApiError> {
        let current = self
            .get_task(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Task not found".to_string()))?;
        let next = Task {
            title: if present.contains("title") {
                data.title.clone().unwrap_or_default()
            } else {
                current.title.clone()
            },
            subject_tag: if present.contains("subject_tag") {
                data.subject_tag.clone()
            } else {
                current.subject_tag.clone()
            },
            priority_tag: if present.contains("priority_tag") {
                data.priority_tag.clone()
            } else {
                current.priority_tag.clone()
            },
            priority_quadrant: if present.contains("priority_quadrant") {
                data.priority_quadrant.clone()
            } else {
                current.priority_quadrant.clone()
            },
            due_date: if present.contains("due_date") {
                data.due_date
            } else {
                current.due_date
            },
            status: if present.contains("status") {
                data.status.clone().unwrap_or_default()
            } else {
                current.status.clone()
            },
            project_id: if present.contains("project_id") {
                data.project_id
            } else {
                current.project_id
            },
            user_id: if present.contains("user_id") {
                data.user_id
            } else {
                current.user_id
            },
            id: current.id,
        };
        sqlx::query(
            "UPDATE tasks SET title=?, subject_tag=?, priority_tag=?, priority_quadrant=?, due_date=?, status=?, project_id=?, user_id=? WHERE id=?",
        )
        .bind(&next.title)
        .bind(&next.subject_tag)
        .bind(&next.priority_tag)
        .bind(&next.priority_quadrant)
        .bind(next.due_date.map(|d| d.to_string()))
        .bind(&next.status)
        .bind(next.project_id)
        .bind(next.user_id)
        .bind(id)
        .execute(self.pool)
        .await.map_err(cortex_database::db_err)?;
        self.get_task(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Task not found".to_string()))
    }

    /// Delete a task.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent; [`ApiError::Database`] otherwise.
    pub async fn delete_task(&self, id: i64) -> Result<(), ApiError> {
        if self.get_task(id).await?.is_none() {
            return Err(ApiError::NotFound("Task not found".to_string()));
        }
        sqlx::query("DELETE FROM tasks WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// `GET /api/reminders` — all rows.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_reminders(&self) -> Result<Vec<Reminder>, ApiError> {
        let rows = sqlx::query_as::<_, Reminder>(
            "SELECT id, title, time, date, is_completed FROM reminders ORDER BY id",
        )
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        Ok(rows)
    }

    /// Insert a reminder; returns the stored row.
    ///
    /// # Errors
    /// [`ApiError::Database`] on insert failure.
    pub async fn create_reminder(&self, data: &ReminderCreate) -> Result<Reminder, ApiError> {
        let done = data.is_completed.unwrap_or(false);
        let result = sqlx::query(
            "INSERT INTO reminders (title, time, date, is_completed) VALUES (?, ?, ?, ?)",
        )
        .bind(&data.title)
        .bind(&data.time)
        .bind(data.date.to_string())
        .bind(i64::from(done))
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        self.get_reminder(result.last_insert_rowid())
            .await?
            .ok_or_else(|| ApiError::Internal("reminder vanished after insert".into()))
    }

    /// Fetch one reminder by id.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn get_reminder(&self, id: i64) -> Result<Option<Reminder>, ApiError> {
        let row = sqlx::query_as::<_, Reminder>(
            "SELECT id, title, time, date, is_completed FROM reminders WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        Ok(row)
    }

    /// Apply a partial reminder update (Python `exclude_unset` semantics).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent; [`ApiError::Database`] otherwise.
    pub async fn update_reminder(
        &self,
        id: i64,
        data: &ReminderUpdate,
        present: &std::collections::HashSet<String>,
    ) -> Result<Reminder, ApiError> {
        let current = self
            .get_reminder(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Reminder not found".to_string()))?;
        let title = if present.contains("title") {
            data.title.clone().unwrap_or_default()
        } else {
            current.title.clone()
        };
        let time = if present.contains("time") {
            data.time.clone()
        } else {
            current.time.clone()
        };
        let date = if present.contains("date") {
            data.date.unwrap_or(current.date)
        } else {
            current.date
        };
        let done = if present.contains("is_completed") {
            data.is_completed.unwrap_or(false)
        } else {
            current.is_completed
        };
        sqlx::query("UPDATE reminders SET title=?, time=?, date=?, is_completed=? WHERE id=?")
            .bind(&title)
            .bind(&time)
            .bind(date.to_string())
            .bind(i64::from(done))
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        self.get_reminder(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Reminder not found".to_string()))
    }
}

// ── Final-migration productivity cluster ─────────────────────────────────
// Habits (incl. XP engine), pomodoro, daily logs, journal, events,
// schedule events, daily schedule, notes+goals, notifications,
// eisenhower, weekly-reset, habit-tracker aggregates. Python trio parity;
// identity sourcing per-router (body user_id where Python reads the body,
// owner-resolved where Python uses current_user). Notes KB-mirror side
// effect is NOT reproduced (Second Brain workstream C owns it; golden
// note bodies are unaffected — see docs chain).

/// Format a stored datetime like Pydantic: `T` separator, 6-digit fraction
/// only when microseconds ≠ 0. Input accepts `YYYY-MM-DD[ T]HH:MM:SS[.ffffff]`.
pub fn fmt_pydantic_dt(raw: &str) -> String {
    let norm = raw.replacen(' ', "T", 1);
    if let Ok(dt) = NaiveDateTime::parse_from_str(&norm, "%Y-%m-%dT%H:%M:%S%.6f") {
        if dt.nanosecond() == 0 {
            return dt.format("%Y-%m-%dT%H:%M:%S").to_string();
        }
        return dt.format("%Y-%m-%dT%H:%M:%S%.6f").to_string();
    }
    if let Ok(dt) = NaiveDateTime::parse_from_str(&norm, "%Y-%m-%dT%H:%M:%S") {
        return dt.format("%Y-%m-%dT%H:%M:%S").to_string();
    }
    norm
}

/// Parse a Pydantic datetime input (accepts `T`/`Z`/offset) to storage form.
pub fn parse_pydantic_dt(raw: &str) -> Option<String> {
    let cleaned = raw.replacen(' ', "T", 1);
    let no_z = cleaned.trim_end_matches('Z');
    for fmt in [
        "%Y-%m-%dT%H:%M:%S%.6f",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%dT%H:%M",
    ] {
        if let Ok(dt) = NaiveDateTime::parse_from_str(no_z, fmt) {
            return Some(dt.format("%Y-%m-%d %H:%M:%S%.6f").to_string());
        }
    }
    // Offset form: drop trailing ±HH:MM.
    if no_z.len() > 6 {
        let tail = &no_z[no_z.len() - 6..];
        if (tail.starts_with('+') || tail.starts_with('-')) && tail.as_bytes()[3] == b':' {
            let core = &no_z[..no_z.len() - 6];
            for fmt in [
                "%Y-%m-%dT%H:%M:%S%.6f",
                "%Y-%m-%dT%H:%M:%S",
                "%Y-%m-%dT%H:%M",
            ] {
                if let Ok(dt) = NaiveDateTime::parse_from_str(core, fmt) {
                    return Some(dt.format("%Y-%m-%d %H:%M:%S%.6f").to_string());
                }
            }
        }
    }
    None
}

fn now_storage() -> String {
    Local::now()
        .naive_local()
        .format("%Y-%m-%d %H:%M:%S%.6f")
        .to_string()
}

fn opt_i64(v: Option<i64>, d: i64) -> i64 {
    v.unwrap_or(d)
}
fn opt_str(v: Option<String>, d: &str) -> String {
    v.unwrap_or_else(|| d.to_string())
}

/// A habit row (`habits`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Habit {
    /// Primary key.
    pub id: i64,
    /// Name.
    pub name: String,
    /// Description.
    pub description: Option<String>,
    /// Frequency.
    pub frequency: String,
    /// Target count.
    pub target_count: i64,
    /// Current streak.
    pub current_streak: i64,
    /// Longest streak.
    pub longest_streak: i64,
    /// Color theme.
    pub color_theme: String,
    /// Archived flag.
    pub is_archived: bool,
    /// Owner.
    pub user_id: Option<i64>,
    /// Good/bad.
    pub habit_type: String,
    /// XP reward.
    pub xp_reward: i64,
    /// XP penalty.
    pub xp_penalty: i64,
    /// Image URL.
    pub image_url: Option<String>,
    /// Days caught (bad habits).
    pub days_caught: i64,
    /// Goal text.
    pub goal: Option<String>,
    /// Cached heatmap JSON.
    pub heatmap_data: Option<String>,
    /// Archive reason.
    pub archived_reason: Option<String>,
    /// Archive source document.
    pub archived_document_id: Option<i64>,
}

/// Create/full-replace habit payload (`HabitCreate`, user_id required).
#[derive(Debug, Clone, Deserialize)]
pub struct HabitCreate {
    /// Name.
    pub name: String,
    /// Description.
    pub description: Option<String>,
    /// Frequency.
    pub frequency: Option<String>,
    /// Target count.
    pub target_count: Option<i64>,
    /// Current streak.
    pub current_streak: Option<i64>,
    /// Longest streak.
    pub longest_streak: Option<i64>,
    /// Color theme.
    pub color_theme: Option<String>,
    /// Archived.
    pub is_archived: Option<bool>,
    /// Good/bad.
    pub habit_type: Option<String>,
    /// XP reward.
    pub xp_reward: Option<i64>,
    /// XP penalty.
    pub xp_penalty: Option<i64>,
    /// Image URL.
    pub image_url: Option<String>,
    /// Days caught.
    pub days_caught: Option<i64>,
    /// Goal.
    pub goal: Option<String>,
    /// Heatmap data.
    pub heatmap_data: Option<String>,
    /// Archive reason.
    pub archived_reason: Option<String>,
    /// Archive document.
    pub archived_document_id: Option<i64>,
    /// Owner (required).
    pub user_id: i64,
}

/// A habit-log row (`habit_logs`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct HabitLog {
    /// Primary key.
    pub id: i64,
    /// Habit.
    pub habit_id: i64,
    /// Date.
    pub date: NaiveDate,
    /// Completed.
    pub completed: bool,
    /// Count.
    pub count: i64,
    /// Type.
    pub r#type: String,
    /// Status.
    pub status: String,
    /// XP change.
    pub xp_change: i64,
    /// Sort order.
    pub sort_order: i64,
}

/// Create habit-log payload.
#[derive(Debug, Clone, Deserialize)]
pub struct HabitLogCreate {
    /// Habit.
    pub habit_id: i64,
    /// Date.
    pub date: NaiveDate,
    /// Completed.
    pub completed: Option<bool>,
    /// Count.
    pub count: Option<i64>,
    /// Type.
    pub r#type: Option<String>,
    /// Status.
    pub status: Option<String>,
    /// XP change.
    pub xp_change: Option<i64>,
    /// Sort order.
    pub sort_order: Option<i64>,
}

/// Partial habit-log update.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct HabitLogUpdate {
    /// Habit.
    pub habit_id: Option<i64>,
    /// Date.
    pub date: Option<NaiveDate>,
    /// Completed.
    pub completed: Option<bool>,
    /// Count.
    pub count: Option<i64>,
    /// Type.
    pub r#type: Option<String>,
    /// Status.
    pub status: Option<String>,
    /// XP change.
    pub xp_change: Option<i64>,
    /// Sort order.
    pub sort_order: Option<i64>,
}

/// Repository for the final productivity cluster.
pub struct ProductivityExt<'p> {
    pool: &'p sqlx::SqlitePool,
}

impl<'p> ProductivityExt<'p> {
    /// Wrap a pool.
    #[must_use]
    pub const fn new(pool: &'p sqlx::SqlitePool) -> Self {
        Self { pool }
    }

    // ── Habits ───────────────────────────────────────────────────────────
    /// List habits with archived/type filters (Python `list_habits`).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_habits(
        &self,
        include_archived: bool,
        habit_type: Option<&str>,
    ) -> Result<Vec<Habit>, ApiError> {
        let mut sql = String::from("SELECT id, name, description, frequency, target_count, current_streak, longest_streak, color_theme, is_archived, user_id, habit_type, xp_reward, xp_penalty, image_url, days_caught, goal, heatmap_data, archived_reason, archived_document_id FROM habits WHERE 1=1");
        if !include_archived {
            sql.push_str(" AND is_archived = 0");
        }
        if matches!(habit_type, Some("good") | Some("bad")) {
            sql.push_str(" AND habit_type = ?");
        }
        let mut q = sqlx::query_as::<_, Habit>(&sql);
        if matches!(habit_type, Some("good") | Some("bad")) {
            q = q.bind(habit_type.unwrap());
        }
        q.fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)
            .map(|rows| rows.into_iter().map(normalize_habit).collect())
    }

    /// Fetch one habit.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn get_habit(&self, id: i64) -> Result<Option<Habit>, ApiError> {
        let r: Option<Habit> = sqlx::query_as("SELECT id, name, description, frequency, target_count, current_streak, longest_streak, color_theme, is_archived, user_id, habit_type, xp_reward, xp_penalty, image_url, days_caught, goal, heatmap_data, archived_reason, archived_document_id FROM habits WHERE id = ?")
            .bind(id).fetch_optional(self.pool).await.map_err(cortex_database::db_err)?;
        Ok(r.map(normalize_habit))
    }

    /// Insert habit; returns stored row.
    ///
    /// # Errors
    /// [`ApiError::Database`] on insert failure.
    pub async fn create_habit(&self, d: &HabitCreate) -> Result<Habit, ApiError> {
        let res = sqlx::query("INSERT INTO habits (name, description, frequency, target_count, current_streak, longest_streak, color_theme, is_archived, user_id, habit_type, xp_reward, xp_penalty, image_url, days_caught, goal, heatmap_data, archived_reason, archived_document_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
            .bind(&d.name).bind(&d.description).bind(opt_str(d.frequency.clone(), "daily")).bind(opt_i64(d.target_count, 1))
            .bind(opt_i64(d.current_streak, 0)).bind(opt_i64(d.longest_streak, 0)).bind(opt_str(d.color_theme.clone(), "blue"))
            .bind(i64::from(d.is_archived.unwrap_or(false))).bind(d.user_id).bind(opt_str(d.habit_type.clone(), "good"))
            .bind(opt_i64(d.xp_reward, 30)).bind(opt_i64(d.xp_penalty, 20)).bind(&d.image_url).bind(opt_i64(d.days_caught, 0))
            .bind(&d.goal).bind(&d.heatmap_data).bind(&d.archived_reason).bind(d.archived_document_id)
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        self.get_habit(res.last_insert_rowid())
            .await?
            .ok_or_else(|| ApiError::Internal("habit vanished".into()))
    }

    /// Full-replace habit update (Python `model_dump()`).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn update_habit_full(&self, id: i64, d: &HabitCreate) -> Result<Habit, ApiError> {
        if self.get_habit(id).await?.is_none() {
            return Err(ApiError::NotFound("Habit not found".into()));
        }
        sqlx::query("UPDATE habits SET name=?, description=?, frequency=?, target_count=?, current_streak=?, longest_streak=?, color_theme=?, is_archived=?, user_id=?, habit_type=?, xp_reward=?, xp_penalty=?, image_url=?, days_caught=?, goal=?, heatmap_data=?, archived_reason=?, archived_document_id=? WHERE id=?")
            .bind(&d.name).bind(&d.description).bind(opt_str(d.frequency.clone(), "daily")).bind(opt_i64(d.target_count, 1))
            .bind(opt_i64(d.current_streak, 0)).bind(opt_i64(d.longest_streak, 0)).bind(opt_str(d.color_theme.clone(), "blue"))
            .bind(i64::from(d.is_archived.unwrap_or(false))).bind(d.user_id).bind(opt_str(d.habit_type.clone(), "good"))
            .bind(opt_i64(d.xp_reward, 30)).bind(opt_i64(d.xp_penalty, 20)).bind(&d.image_url).bind(opt_i64(d.days_caught, 0))
            .bind(&d.goal).bind(&d.heatmap_data).bind(&d.archived_reason).bind(d.archived_document_id).bind(id)
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        self.get_habit(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Habit not found".into()))
    }

    /// Set only the goal text.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn set_habit_goal(&self, id: i64, goal: Option<String>) -> Result<Habit, ApiError> {
        if self.get_habit(id).await?.is_none() {
            return Err(ApiError::NotFound("Habit not found".into()));
        }
        sqlx::query("UPDATE habits SET goal = ? WHERE id = ?")
            .bind(&goal)
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        self.get_habit(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Habit not found".into()))
    }

    /// Delete habit.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn delete_habit(&self, id: i64) -> Result<(), ApiError> {
        if self.get_habit(id).await?.is_none() {
            return Err(ApiError::NotFound("Habit not found".into()));
        }
        sqlx::query("DELETE FROM habits WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// Archive with provenance.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn archive_habit(
        &self,
        id: i64,
        reason: Option<String>,
        document_id: Option<i64>,
    ) -> Result<Habit, ApiError> {
        let cur = self
            .get_habit(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Habit not found".into()))?;
        let reason = if reason.as_deref().map(|s| !s.is_empty()).unwrap_or(false) {
            reason
        } else {
            Some("Archived manually".to_string())
        };
        let doc = if document_id.is_some() {
            document_id
        } else {
            cur.archived_document_id
        };
        sqlx::query("UPDATE habits SET is_archived = 1, archived_reason = ?, archived_document_id = ? WHERE id = ?")
            .bind(&reason).bind(doc).bind(id).execute(self.pool).await.map_err(cortex_database::db_err)?;
        self.get_habit(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Habit not found".into()))
    }

    /// Unarchive, clearing provenance.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn unarchive_habit(&self, id: i64) -> Result<Habit, ApiError> {
        if self.get_habit(id).await?.is_none() {
            return Err(ApiError::NotFound("Habit not found".into()));
        }
        sqlx::query("UPDATE habits SET is_archived = 0, archived_reason = NULL, archived_document_id = NULL WHERE id = ?")
            .bind(id).execute(self.pool).await.map_err(cortex_database::db_err)?;
        self.get_habit(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Habit not found".into()))
    }

    /// Create habit log. Completed-good/bad awards XP via wallet side effects.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when the habit does not exist.
    pub async fn create_habit_log(&self, d: &HabitLogCreate) -> Result<HabitLog, ApiError> {
        let habit = self
            .get_habit(d.habit_id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Habit not found".into()))?;
        if d.completed.unwrap_or(false) {
            return self.record_log_xp(&habit, d.date).await;
        }
        let res = sqlx::query("INSERT INTO habit_logs (habit_id, date, completed, count, type, status, xp_change, sort_order) VALUES (?,?,?,?,?,?,?,?)")
            .bind(d.habit_id).bind(d.date.to_string()).bind(0).bind(opt_i64(d.count, 1))
            .bind(opt_str(d.r#type.clone(), "good")).bind(opt_str(d.status.clone(), "Completed"))
            .bind(opt_i64(d.xp_change, 0)).bind(opt_i64(d.sort_order, 0))
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        self.get_habit_log(res.last_insert_rowid())
            .await?
            .ok_or_else(|| ApiError::Internal("log vanished".into()))
    }

    async fn record_log_xp(&self, habit: &Habit, date: NaiveDate) -> Result<HabitLog, ApiError> {
        let is_good = habit.habit_type == "good";
        let mut tx = self.pool.begin().await.map_err(cortex_database::db_err)?;
        let (user_xp,): (Option<i64>,) = sqlx::query_as("SELECT total_xp FROM users WHERE id = ?")
            .bind(habit.user_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(cortex_database::db_err)?
            .ok_or_else(|| ApiError::Internal("habit owner missing".into()))?;
        let xp_change = if is_good {
            opt_i64(Some(habit.xp_reward), 0)
        } else {
            -opt_i64(Some(habit.xp_penalty), 0)
        };
        let new_user_xp = if is_good {
            opt_i64(user_xp, 0) + xp_change
        } else {
            (opt_i64(user_xp, 0) + xp_change).max(0)
        };
        sqlx::query("UPDATE users SET total_xp = ? WHERE id = ?")
            .bind(new_user_xp)
            .bind(habit.user_id)
            .execute(&mut *tx)
            .await
            .map_err(cortex_database::db_err)?;
        // Character wallet (first char for user), level only rises.
        let char_row: Option<(i64, Option<i64>, Option<i64>)> = sqlx::query_as(
            "SELECT id, xp, level FROM characters WHERE user_id = ? ORDER BY id LIMIT 1",
        )
        .bind(habit.user_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(cortex_database::db_err)?;
        if let Some((cid, cxp, clevel)) = char_row {
            let new_cxp = if is_good {
                opt_i64(cxp, 0) + xp_change
            } else {
                (opt_i64(cxp, 0) + xp_change).max(0)
            };
            let new_level = (new_cxp / 1000 + 1).max(opt_i64(clevel, 1));
            sqlx::query("UPDATE characters SET xp = ?, level = ? WHERE id = ?")
                .bind(new_cxp)
                .bind(new_level)
                .bind(cid)
                .execute(&mut *tx)
                .await
                .map_err(cortex_database::db_err)?;
        }
        if habit.habit_type == "bad" {
            sqlx::query("UPDATE habits SET days_caught = days_caught + 1 WHERE id = ?")
                .bind(habit.id)
                .execute(&mut *tx)
                .await
                .map_err(cortex_database::db_err)?;
        } else {
            sqlx::query("UPDATE habits SET current_streak = current_streak + 1, longest_streak = MAX(longest_streak, current_streak + 1) WHERE id = ?").bind(habit.id)
                .execute(&mut *tx).await.map_err(cortex_database::db_err)?;
        }
        let (status,): (String,) = (if is_good {
            "Completed".to_string()
        } else {
            "Shit I did it".to_string()
        },);
        let res = sqlx::query("INSERT INTO habit_logs (habit_id, date, completed, count, type, status, xp_change) VALUES (?,?,?,?,?,?,?)")
            .bind(habit.id).bind(date.to_string()).bind(1).bind(1).bind(&habit.habit_type).bind(&status).bind(xp_change)
            .execute(&mut *tx).await.map_err(cortex_database::db_err)?;
        let log_id = res.last_insert_rowid();
        tx.commit().await.map_err(cortex_database::db_err)?;
        self.get_habit_log(log_id)
            .await?
            .ok_or_else(|| ApiError::Internal("log vanished".into()))
    }

    /// Fetch one habit log.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn get_habit_log(&self, id: i64) -> Result<Option<HabitLog>, ApiError> {
        sqlx::query_as("SELECT id, habit_id, date, completed, count, type, status, xp_change, sort_order FROM habit_logs WHERE id = ?")
            .bind(id).fetch_optional(self.pool).await.map_err(cortex_database::db_err)
            .map(|o| o.map(normalize_log))
    }

    /// List logs for a habit.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_habit_logs(&self, habit_id: i64) -> Result<Vec<HabitLog>, ApiError> {
        sqlx::query_as("SELECT id, habit_id, date, completed, count, type, status, xp_change, sort_order FROM habit_logs WHERE habit_id = ? ORDER BY id")
            .bind(habit_id).fetch_all(self.pool).await.map_err(cortex_database::db_err)
            .map(|rows| rows.into_iter().map(normalize_log).collect())
    }

    /// Partial habit-log update.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn update_habit_log(
        &self,
        id: i64,
        d: &HabitLogUpdate,
        present: &std::collections::HashSet<String>,
    ) -> Result<HabitLog, ApiError> {
        let cur = self
            .get_habit_log(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Habit log not found".into()))?;
        let habit_id = if present.contains("habit_id") {
            d.habit_id.unwrap_or(cur.habit_id)
        } else {
            cur.habit_id
        };
        let date = if present.contains("date") {
            d.date.unwrap_or(cur.date)
        } else {
            cur.date
        };
        let completed = if present.contains("completed") {
            d.completed.unwrap_or(false)
        } else {
            cur.completed
        };
        let count = if present.contains("count") {
            opt_i64(d.count, 0)
        } else {
            cur.count
        };
        let rtype = if present.contains("type") {
            d.r#type.clone().unwrap_or_default()
        } else {
            cur.r#type.clone()
        };
        let status = if present.contains("status") {
            d.status.clone().unwrap_or_default()
        } else {
            cur.status.clone()
        };
        let xp = if present.contains("xp_change") {
            opt_i64(d.xp_change, 0)
        } else {
            cur.xp_change
        };
        let sort = if present.contains("sort_order") {
            opt_i64(d.sort_order, 0)
        } else {
            cur.sort_order
        };
        sqlx::query("UPDATE habit_logs SET habit_id=?, date=?, completed=?, count=?, type=?, status=?, xp_change=?, sort_order=? WHERE id=?")
            .bind(habit_id).bind(date.to_string()).bind(i64::from(completed)).bind(count).bind(&rtype).bind(&status).bind(xp).bind(sort).bind(id)
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        self.get_habit_log(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Habit log not found".into()))
    }

    /// Delete habit log.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn delete_habit_log(&self, id: i64) -> Result<(), ApiError> {
        if self.get_habit_log(id).await?.is_none() {
            return Err(ApiError::NotFound("Habit log not found".into()));
        }
        sqlx::query("DELETE FROM habit_logs WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// Reorder logs (transactional; 404 on first missing id).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] with Python copy.
    pub async fn reorder_habit_logs(&self, ids: &[i64]) -> Result<serde_json::Value, ApiError> {
        let mut tx = self.pool.begin().await.map_err(cortex_database::db_err)?;
        for (index, log_id) in ids.iter().enumerate() {
            let exists: Option<(i64,)> = sqlx::query_as("SELECT id FROM habit_logs WHERE id = ?")
                .bind(log_id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(cortex_database::db_err)?;
            if exists.is_none() {
                return Err(ApiError::NotFound(format!("Habit log {log_id} not found")));
            }
            sqlx::query("UPDATE habit_logs SET sort_order = ? WHERE id = ?")
                .bind(index as i64)
                .bind(log_id)
                .execute(&mut *tx)
                .await
                .map_err(cortex_database::db_err)?;
        }
        tx.commit().await.map_err(cortex_database::db_err)?;
        Ok(serde_json::json!({"ok": true, "reordered": ids.len()}))
    }

    /// Today aggregation (`/api/habits/today`).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn habits_today(&self) -> Result<serde_json::Value, ApiError> {
        let today = Local::now().date_naive();
        let habits = self.list_habits(false, None).await?;
        let mut out = Vec::new();
        for h in &habits {
            let log: Option<(Option<i64>, Option<String>)> = sqlx::query_as("SELECT xp_change, status FROM habit_logs WHERE habit_id = ? AND date = ? ORDER BY id DESC LIMIT 1")
                .bind(h.id).bind(today.to_string()).fetch_optional(self.pool).await.map_err(cortex_database::db_err)?;
            let (logged, xp_today, status) = match log {
                Some((xp, st)) => (true, xp.unwrap_or(0), st),
                None => (false, 0, None),
            };
            out.push(serde_json::json!({
                "id": h.id, "name": h.name, "habit_type": h.habit_type, "xp_reward": h.xp_reward,
                "xp_penalty": h.xp_penalty, "image_url": h.image_url, "current_streak": h.current_streak,
                "days_caught": h.days_caught, "log_today": logged, "xp_today": xp_today, "status": status,
            }));
        }
        Ok(serde_json::Value::Array(out))
    }

    /// Calendar (grouped by date, ordered date/sort_order/id).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn habit_calendar(
        &self,
        habit_type: Option<&str>,
        start: Option<NaiveDate>,
        end: Option<NaiveDate>,
    ) -> Result<serde_json::Value, ApiError> {
        let today = Local::now().date_naive();
        let start = start.unwrap_or_else(|| today - chrono::Duration::days(6));
        let end = end.unwrap_or(today);
        let mut sql = String::from("SELECT l.id, l.habit_id, h.name, l.type, l.status, l.xp_change, l.count, l.completed, l.sort_order, l.date FROM habit_logs l LEFT JOIN habits h ON h.id = l.habit_id WHERE l.date >= ? AND l.date <= ?");
        if matches!(habit_type, Some("good") | Some("bad")) {
            sql.push_str(" AND l.type = ?");
        }
        sql.push_str(" ORDER BY l.date, l.sort_order, l.id");
        let mut q = sqlx::query_as::<
            _,
            (
                i64,
                i64,
                Option<String>,
                Option<String>,
                Option<String>,
                Option<i64>,
                Option<i64>,
                Option<bool>,
                Option<i64>,
                NaiveDate,
            ),
        >(&sql)
        .bind(start.to_string())
        .bind(end.to_string());
        if matches!(habit_type, Some("good") | Some("bad")) {
            q = q.bind(habit_type.unwrap());
        }
        let rows = q
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        let mut grouped: Vec<(String, Vec<serde_json::Value>)> = Vec::new();
        for (id, hid, hname, ltype, status, xp, count, completed, sort, date) in rows {
            let item = serde_json::json!({
                "id": id, "habit_id": hid, "habit_name": hname.unwrap_or_else(|| "Unknown".into()),
                "habit_type": ltype, "status": status, "xp_change": xp.unwrap_or(0),
                "count": count.unwrap_or(0), "completed": completed.unwrap_or(false), "sort_order": sort.unwrap_or(0),
            });
            let day = date.to_string();
            if let Some(last) = grouped.last_mut().filter(|(d, _)| *d == day) {
                last.1.push(item);
            } else {
                grouped.push((day, vec![item]));
            }
        }
        Ok(serde_json::Value::Array(
            grouped
                .into_iter()
                .map(|(d, items)| serde_json::json!({"date": d, "logs": items}))
                .collect(),
        ))
    }

    /// Heatmap payload for habits (30 days).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn heatmap_payload(&self, habits: &[Habit]) -> Result<serde_json::Value, ApiError> {
        let today = Local::now().date_naive();
        let start = today - chrono::Duration::days(29);
        let rows: Vec<(i64, NaiveDate, Option<bool>, Option<i64>)> = sqlx::query_as(
            "SELECT habit_id, date, completed, count FROM habit_logs WHERE date >= ? AND date <= ?",
        )
        .bind(start.to_string())
        .bind(today.to_string())
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let mut by: std::collections::HashMap<(i64, String), (bool, i64)> =
            std::collections::HashMap::new();
        for (hid, date, completed, count) in rows {
            by.insert(
                (hid, date.to_string()),
                (completed.unwrap_or(false), count.unwrap_or(0)),
            );
        }
        let mut out = serde_json::Map::new();
        for h in habits {
            let mut days = Vec::new();
            for i in 0..30i64 {
                let day = start + chrono::Duration::days(i);
                let (completed, count) = by
                    .get(&(h.id, day.to_string()))
                    .copied()
                    .unwrap_or((false, 0));
                days.push(serde_json::json!({"date": day.to_string(), "completed": completed, "count": count}));
            }
            out.insert(
                h.id.to_string(),
                serde_json::json!({"month": today.format("%B %Y").to_string(), "days": days}),
            );
        }
        Ok(serde_json::Value::Object(out))
    }

    /// Habit stats (month records + 30-day streak graph).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn habit_stats(&self, habit_id: i64) -> Result<serde_json::Value, ApiError> {
        let habit = self
            .get_habit(habit_id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Habit not found".into()))?;
        let today = Local::now().date_naive();
        let first = NaiveDate::from_ymd_opt(today.year(), today.month(), 1).unwrap_or(today);
        let logs: Vec<(NaiveDate, Option<bool>)> = sqlx::query_as(
            "SELECT date, completed FROM habit_logs WHERE habit_id = ? AND date >= ? AND date <= ?",
        )
        .bind(habit_id)
        .bind(first.to_string())
        .bind(today.to_string())
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let completed: std::collections::HashSet<String> = logs
            .iter()
            .filter(|(_, c)| c.unwrap_or(false))
            .map(|(d, _)| d.to_string())
            .collect();
        let records = completed.len() as i64;
        let days_elapsed = (today - first).num_days() + 1;
        let _graph: Vec<serde_json::Value> = (0..30)
            .map(|i| {
                let day = today - chrono::Duration::days(29 - i);
                // computed below via running count
                serde_json::json!({"date": day.to_string(), "streak_length": 0})
            })
            .collect();
        let mut run = 0i64;
        let mut graph = Vec::new();
        for i in 0..30i64 {
            let day = today - chrono::Duration::days(29 - i);
            if completed.contains(&day.to_string()) {
                run += 1;
            } else {
                run = 0;
            }
            graph.push(serde_json::json!({"date": day.to_string(), "streak_length": run}));
        }
        let _ = graph.first();
        Ok(serde_json::json!({
            "records_this_month": records, "days_missed": days_elapsed - records, "days_in_month": days_elapsed,
            "is_new_record": habit.current_streak > 0 && habit.current_streak >= habit.longest_streak,
            "streak_graph": graph,
        }))
    }
}

fn normalize_habit(mut h: Habit) -> Habit {
    if h.frequency.is_empty() {
        h.frequency = "daily".into();
    }
    h
}
fn normalize_log(l: HabitLog) -> HabitLog {
    l
}

// ── Pomodoro / daily logs / journal / events / schedule / notes / goals /
//    notifications / eisenhower / weekly-reset / habit-tracker ─────────────

/// Pomodoro session row with Pydantic datetime serialization.
#[derive(Debug, Clone, Serialize)]
pub struct PomodoroSession {
    /// Primary key.
    pub id: i64,
    /// Start time (Pydantic format).
    pub start_time: String,
    /// Duration minutes.
    pub duration_minutes: i64,
    /// Completed.
    pub completed: bool,
    /// Task description.
    pub task_description: Option<String>,
    /// Mode.
    pub mode: String,
    /// Owner.
    pub user_id: Option<i64>,
}

/// Daily log row.
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct DailyLog {
    /// Primary key.
    pub id: i64,
    /// Date.
    pub date: NaiveDate,
    /// Minutes focused.
    pub time_focused: i64,
    /// Status.
    pub status: String,
    /// Owner.
    pub user_id: Option<i64>,
}

/// Journal entry row.
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct JournalEntry {
    /// Primary key.
    pub id: i64,
    /// Date.
    pub date: NaiveDate,
    /// Content.
    pub content: String,
    /// Mood.
    pub mood: Option<String>,
    /// Tags.
    pub tags: Option<String>,
    /// Owner.
    pub user_id: Option<i64>,
}

/// Event row (time stored as text, serialized Pydantic-style).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct EventRow {
    /// Primary key.
    pub id: i64,
    /// Title.
    pub title: String,
    /// Time (raw stored).
    #[serde(serialize_with = "ser_opt_time")]
    pub time: Option<String>,
    /// Date.
    pub date: NaiveDate,
    /// Location.
    pub location: Option<String>,
    /// Completed.
    pub is_completed: bool,
    /// Owner.
    pub user_id: Option<i64>,
}

fn ser_opt_time<S>(v: &Option<String>, s: S) -> Result<S::Ok, S::Error>
where
    S: serde::Serializer,
{
    match v {
        None => s.serialize_none(),
        Some(t) => s.serialize_str(&normalize_time_str(t)),
    }
}

/// Normalize a stored TIME value like Pydantic (HH:MM:SS[.ffffff][tz]).
pub fn normalize_time_str(raw: &str) -> String {
    match parse_reminder_time(raw) {
        Ok(s) => s,
        Err(_) => raw.to_string(),
    }
}

/// Schedule event row.
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct ScheduleEventRow {
    /// Primary key.
    pub id: i64,
    /// Title.
    pub title: String,
    /// Day of week.
    pub day_of_week: i64,
    /// Start time.
    #[serde(serialize_with = "ser_opt_time")]
    pub start_time: Option<String>,
    /// End time.
    #[serde(serialize_with = "ser_opt_time")]
    pub end_time: Option<String>,
    /// Event type.
    pub event_type: Option<String>,
    /// Location.
    pub location: Option<String>,
    /// Reference type.
    pub reference_type: Option<String>,
    /// Reference id.
    pub reference_id: Option<i64>,
    /// Color.
    pub color: Option<String>,
    /// Owner.
    pub user_id: Option<i64>,
    /// Created at (Pydantic format via custom serialize below in repo reads).
    #[serde(skip)]
    pub created_at: Option<String>,
}

/// Daily schedule item row.
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct DailyScheduleItem {
    /// Primary key.
    pub id: i64,
    /// Date.
    pub date: NaiveDate,
    /// Time range.
    pub time_range: String,
    /// Activity.
    pub activity: String,
    /// Category.
    pub category: String,
    /// Category class.
    pub cat_class: Option<String>,
    /// Location.
    pub location: Option<String>,
    /// Energy.
    pub energy: String,
    /// Energy class.
    pub e_class: Option<String>,
    /// Notes.
    pub notes: Option<String>,
    /// Done.
    pub done: bool,
    /// Created at raw.
    #[serde(skip)]
    pub created_at: Option<String>,
}

/// Note row with Pydantic datetimes.
#[derive(Debug, Clone, Serialize)]
pub struct NoteRow {
    /// Primary key.
    pub id: i64,
    /// Title.
    pub title: String,
    /// Content.
    pub content: Option<String>,
    /// Course.
    pub course_id: Option<i64>,
    /// Created date.
    pub created_date: NaiveDate,
    /// Pinned.
    pub pinned: bool,
    /// Updated at (Pydantic format).
    pub updated_at: Option<String>,
}

/// Goal row.
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct GoalRow {
    /// Primary key.
    pub id: i64,
    /// Title.
    pub title: String,
    /// Quarter.
    pub quarter: String,
    /// Progress.
    pub progress_percentage: f64,
    /// Year.
    pub year: i64,
    /// Habit link.
    pub habit_id: Option<i64>,
    /// Target date.
    pub target_date: Option<NaiveDate>,
    /// Completed.
    pub is_completed: bool,
    /// Subject link.
    pub subject_id: Option<i64>,
    /// Roadmap link.
    pub roadmap_id: Option<i64>,
}

/// Notification row.
#[derive(Debug, Clone, Serialize)]
pub struct NotificationRow {
    /// Primary key.
    pub id: i64,
    /// Owner.
    pub user_id: Option<i64>,
    /// Kind.
    pub kind: String,
    /// Title.
    pub title: String,
    /// Body.
    pub body: Option<String>,
    /// Ref type.
    pub ref_type: Option<String>,
    /// Ref id.
    pub ref_id: Option<i64>,
    /// Read.
    pub read: bool,
    /// Created at (Pydantic format).
    pub created_at: Option<String>,
}

fn parse_time_range_mins(s: &str) -> Option<(i64, i64)> {
    let (a, b) = s.split_once('-')?;
    let to_min = |p: &str| -> Option<i64> {
        let (h, m) = p.split_once(':')?;
        Some(h.parse::<i64>().ok()? * 60 + m.parse::<i64>().ok()?)
    };
    let (sa, ea) = (to_min(a)?, to_min(b)?);
    if ea <= sa {
        None
    } else {
        Some((sa, ea))
    }
}

fn blocks_overlap(a_start: i64, a_end: i64, b_start: i64, b_end: i64) -> bool {
    a_start < b_end && b_start < a_end
}

impl<'p> ProductivityExt<'p> {
    // ── Pomodoro ─────────────────────────────────────────────────────────
    /// List pomodoro sessions newest-first.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_pomodoro(&self) -> Result<Vec<PomodoroSession>, ApiError> {
        let rows: Vec<(i64, String, Option<i64>, Option<bool>, Option<String>, Option<String>, Option<i64>)> =
            sqlx::query_as("SELECT id, start_time, duration_minutes, completed, task_description, mode, user_id FROM pomodoro_sessions ORDER BY start_time DESC")
                .fetch_all(self.pool).await.map_err(cortex_database::db_err)?;
        Ok(rows
            .into_iter()
            .map(|(id, st, dur, done, desc, mode, uid)| PomodoroSession {
                id,
                start_time: fmt_pydantic_dt(&st),
                duration_minutes: dur.unwrap_or(0),
                completed: done.unwrap_or(false),
                task_description: desc,
                mode: mode.unwrap_or_else(|| "Focus".into()),
                user_id: uid,
            })
            .collect())
    }

    /// Create pomodoro session.
    ///
    /// # Errors
    /// [`ApiError::Database`] on insert failure.
    pub async fn create_pomodoro(
        &self,
        start_storage: &str,
        duration: i64,
        completed: bool,
        desc: Option<String>,
        mode: &str,
        user_id: i64,
    ) -> Result<PomodoroSession, ApiError> {
        let res = sqlx::query("INSERT INTO pomodoro_sessions (start_time, duration_minutes, completed, task_description, mode, user_id) VALUES (?,?,?,?,?,?)")
            .bind(start_storage).bind(duration).bind(i64::from(completed)).bind(&desc).bind(mode).bind(user_id)
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        let id = res.last_insert_rowid();
        let rows = self.list_pomodoro().await?;
        rows.into_iter()
            .find(|r| r.id == id)
            .ok_or_else(|| ApiError::Internal("pomodoro vanished".into()))
    }

    /// Delete pomodoro session.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn delete_pomodoro(&self, id: i64) -> Result<(), ApiError> {
        let exists: Option<(i64,)> =
            sqlx::query_as("SELECT id FROM pomodoro_sessions WHERE id = ?")
                .bind(id)
                .fetch_optional(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        if exists.is_none() {
            return Err(ApiError::NotFound("Pomodoro session not found".into()));
        }
        sqlx::query("DELETE FROM pomodoro_sessions WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    // ── Daily logs ───────────────────────────────────────────────────────
    /// List daily logs newest-first.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_daily_logs(&self) -> Result<Vec<DailyLog>, ApiError> {
        sqlx::query_as(
            "SELECT id, date, time_focused, status, user_id FROM daily_logs ORDER BY date DESC",
        )
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)
        .map(|rows| {
            rows.into_iter()
                .map(|mut r: DailyLog| {
                    if r.status.is_empty() {
                        r.status = "active".into();
                    }
                    r
                })
                .collect()
        })
    }

    /// Upsert daily log by (user_id, date) — Python semantics.
    ///
    /// # Errors
    /// [`ApiError::Database`] on write failure.
    pub async fn upsert_daily_log(
        &self,
        user_id: i64,
        date: NaiveDate,
        time_focused: i64,
        status: &str,
    ) -> Result<DailyLog, ApiError> {
        let existing: Option<(i64,)> =
            sqlx::query_as("SELECT id FROM daily_logs WHERE user_id = ? AND date = ?")
                .bind(user_id)
                .bind(date.to_string())
                .fetch_optional(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        if let Some((id,)) = existing {
            sqlx::query("UPDATE daily_logs SET time_focused = ?, status = ? WHERE id = ?")
                .bind(time_focused)
                .bind(status)
                .bind(id)
                .execute(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
            return self
                .get_daily_log(id)
                .await?
                .ok_or_else(|| ApiError::Internal("log vanished".into()));
        }
        let res = sqlx::query(
            "INSERT INTO daily_logs (user_id, date, time_focused, status) VALUES (?,?,?,?)",
        )
        .bind(user_id)
        .bind(date.to_string())
        .bind(time_focused)
        .bind(status)
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        self.get_daily_log(res.last_insert_rowid())
            .await?
            .ok_or_else(|| ApiError::Internal("log vanished".into()))
    }

    /// Fetch daily log.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn get_daily_log(&self, id: i64) -> Result<Option<DailyLog>, ApiError> {
        sqlx::query_as(
            "SELECT id, date, time_focused, status, user_id FROM daily_logs WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(self.pool)
        .await
        .map_err(cortex_database::db_err)
    }

    /// Partial daily-log update.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn update_daily_log(
        &self,
        id: i64,
        date: Option<NaiveDate>,
        time_focused: Option<i64>,
        status: Option<String>,
        user_id: Option<i64>,
        present: &std::collections::HashSet<String>,
    ) -> Result<DailyLog, ApiError> {
        let cur = self
            .get_daily_log(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Daily log not found".into()))?;
        let date = if present.contains("date") {
            date.unwrap_or(cur.date)
        } else {
            cur.date
        };
        let tf = if present.contains("time_focused") {
            time_focused.unwrap_or(0)
        } else {
            cur.time_focused
        };
        let st = if present.contains("status") {
            status.unwrap_or_default()
        } else {
            cur.status.clone()
        };
        let uid = if present.contains("user_id") {
            user_id
        } else {
            cur.user_id
        };
        sqlx::query("UPDATE daily_logs SET date=?, time_focused=?, status=?, user_id=? WHERE id=?")
            .bind(date.to_string())
            .bind(tf)
            .bind(&st)
            .bind(uid)
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        self.get_daily_log(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Daily log not found".into()))
    }

    /// Delete daily log.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn delete_daily_log(&self, id: i64) -> Result<(), ApiError> {
        if self.get_daily_log(id).await?.is_none() {
            return Err(ApiError::NotFound("Daily log not found".into()));
        }
        sqlx::query("DELETE FROM daily_logs WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// Daily-log month stats.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn daily_log_stats(&self) -> Result<serde_json::Value, ApiError> {
        let today = Local::now().date_naive();
        let first = NaiveDate::from_ymd_opt(today.year(), today.month(), 1).unwrap_or(today);
        let rows: Vec<(NaiveDate, Option<i64>, Option<String>)> = sqlx::query_as(
            "SELECT date, time_focused, status FROM daily_logs WHERE date >= ? AND date <= ?",
        )
        .bind(first.to_string())
        .bind(today.to_string())
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let total: i64 = rows.iter().map(|(_, t, _)| t.unwrap_or(0)).sum();
        let active = rows
            .iter()
            .filter(|(_, _, s)| s.as_deref() == Some("active"))
            .count() as i64;
        let today_tf = rows
            .iter()
            .find(|(d, _, _)| *d == today)
            .map(|(_, t, _)| t.unwrap_or(0))
            .unwrap_or(0);
        Ok(serde_json::json!({
            "total_focused_minutes": total, "days_active_this_month": active,
            "days_in_month": (today - first).num_days() + 1,
            "today": {"date": today.to_string(), "time_focused": today_tf},
        }))
    }

    // ── Journal ──────────────────────────────────────────────────────────
    /// List journal entries newest-first.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_journal(&self) -> Result<Vec<JournalEntry>, ApiError> {
        sqlx::query_as(
            "SELECT id, date, content, mood, tags, user_id FROM journal_entries ORDER BY date DESC",
        )
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)
    }

    /// Create journal entry.
    ///
    /// # Errors
    /// [`ApiError::Database`] on insert failure.
    pub async fn create_journal(
        &self,
        date: NaiveDate,
        content: &str,
        mood: Option<String>,
        tags: Option<String>,
        user_id: i64,
    ) -> Result<JournalEntry, ApiError> {
        let res = sqlx::query(
            "INSERT INTO journal_entries (date, content, mood, tags, user_id) VALUES (?,?,?,?,?)",
        )
        .bind(date.to_string())
        .bind(content)
        .bind(&mood)
        .bind(&tags)
        .bind(user_id)
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        self.get_journal(res.last_insert_rowid())
            .await?
            .ok_or_else(|| ApiError::Internal("entry vanished".into()))
    }

    /// Fetch journal entry.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn get_journal(&self, id: i64) -> Result<Option<JournalEntry>, ApiError> {
        sqlx::query_as(
            "SELECT id, date, content, mood, tags, user_id FROM journal_entries WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(self.pool)
        .await
        .map_err(cortex_database::db_err)
    }

    /// Full-replace journal update.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn update_journal_full(
        &self,
        id: i64,
        date: NaiveDate,
        content: &str,
        mood: Option<String>,
        tags: Option<String>,
        user_id: i64,
    ) -> Result<JournalEntry, ApiError> {
        if self.get_journal(id).await?.is_none() {
            return Err(ApiError::NotFound("Journal entry not found".into()));
        }
        sqlx::query(
            "UPDATE journal_entries SET date=?, content=?, mood=?, tags=?, user_id=? WHERE id=?",
        )
        .bind(date.to_string())
        .bind(content)
        .bind(&mood)
        .bind(&tags)
        .bind(user_id)
        .bind(id)
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        self.get_journal(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Journal entry not found".into()))
    }

    /// Delete journal entry.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn delete_journal(&self, id: i64) -> Result<(), ApiError> {
        if self.get_journal(id).await?.is_none() {
            return Err(ApiError::NotFound("Journal entry not found".into()));
        }
        sqlx::query("DELETE FROM journal_entries WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    // ── Events ───────────────────────────────────────────────────────────
    /// List events by date/time.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_events(&self) -> Result<Vec<EventRow>, ApiError> {
        sqlx::query_as("SELECT id, title, time, date, location, is_completed, user_id FROM events ORDER BY date ASC, time ASC")
            .fetch_all(self.pool).await.map_err(cortex_database::db_err)
            .map(|rows| rows.into_iter().map(normalize_event).collect())
    }

    /// Create event.
    ///
    /// # Errors
    /// [`ApiError::Database`] on insert failure.
    pub async fn create_event(
        &self,
        title: &str,
        time: Option<String>,
        date: NaiveDate,
        location: Option<String>,
        done: bool,
        user_id: i64,
    ) -> Result<EventRow, ApiError> {
        let res = sqlx::query("INSERT INTO events (title, time, date, location, is_completed, user_id) VALUES (?,?,?,?,?,?)")
            .bind(title).bind(&time).bind(date.to_string()).bind(&location).bind(i64::from(done)).bind(user_id)
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        self.get_event(res.last_insert_rowid())
            .await?
            .ok_or_else(|| ApiError::Internal("event vanished".into()))
    }

    /// Fetch event.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn get_event(&self, id: i64) -> Result<Option<EventRow>, ApiError> {
        sqlx::query_as("SELECT id, title, time, date, location, is_completed, user_id FROM events WHERE id = ?")
            .bind(id).fetch_optional(self.pool).await.map_err(cortex_database::db_err)
            .map(|o| o.map(normalize_event))
    }

    /// Partial event update.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn update_event(
        &self,
        id: i64,
        title: Option<String>,
        date: Option<NaiveDate>,
        time: Option<String>,
        location: Option<String>,
        done: Option<bool>,
        user_id: Option<i64>,
        present: &std::collections::HashSet<String>,
    ) -> Result<EventRow, ApiError> {
        let cur = self
            .get_event(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Event not found".into()))?;
        let title = if present.contains("title") {
            title.unwrap_or_default()
        } else {
            cur.title.clone()
        };
        let date = if present.contains("date") {
            date.unwrap_or(cur.date)
        } else {
            cur.date
        };
        let time = if present.contains("time") {
            time
        } else {
            cur.time.clone()
        };
        let loc = if present.contains("location") {
            location
        } else {
            cur.location.clone()
        };
        let done = if present.contains("is_completed") {
            done.unwrap_or(false)
        } else {
            cur.is_completed
        };
        let uid = if present.contains("user_id") {
            user_id
        } else {
            cur.user_id
        };
        sqlx::query("UPDATE events SET title=?, date=?, time=?, location=?, is_completed=?, user_id=? WHERE id=?")
            .bind(&title).bind(date.to_string()).bind(&time).bind(&loc).bind(i64::from(done)).bind(uid).bind(id)
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        self.get_event(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Event not found".into()))
    }

    /// Delete event.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn delete_event(&self, id: i64) -> Result<(), ApiError> {
        if self.get_event(id).await?.is_none() {
            return Err(ApiError::NotFound("Event not found".into()));
        }
        sqlx::query("DELETE FROM events WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    // ── Schedule events (weekly recurring) ───────────────────────────────
    /// List schedule events, optional day filter.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_schedule_events(
        &self,
        day: Option<i64>,
    ) -> Result<Vec<ScheduleEventRow>, ApiError> {
        let mut q = sqlx::query_as::<_, ScheduleEventRow>("SELECT id, title, day_of_week, start_time, end_time, event_type, location, reference_type, reference_id, color, user_id, created_at FROM schedule_events WHERE 1=1");
        let mut sql = "SELECT id, title, day_of_week, start_time, end_time, event_type, location, reference_type, reference_id, color, user_id, created_at FROM schedule_events WHERE 1=1".to_string();
        if day.is_some() {
            sql.push_str(" AND day_of_week = ?");
        }
        sql.push_str(" ORDER BY day_of_week, start_time");
        q = sqlx::query_as(&sql);
        if let Some(d) = day {
            q = q.bind(d);
        }
        q.fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)
    }

    /// Create schedule event.
    ///
    /// # Errors
    /// [`ApiError::Database`] on insert failure.
    pub async fn create_schedule_event(
        &self,
        d: &serde_json::Value,
        user_id: i64,
    ) -> Result<ScheduleEventRow, ApiError> {
        let title = d.get("title").and_then(|v| v.as_str()).unwrap_or("");
        let dow = d.get("day_of_week").and_then(|v| v.as_i64()).unwrap_or(0);
        let st = d
            .get("start_time")
            .and_then(|v| v.as_str())
            .map(normalize_time_str);
        let et = d
            .get("end_time")
            .and_then(|v| v.as_str())
            .map(normalize_time_str);
        let res = sqlx::query("INSERT INTO schedule_events (title, day_of_week, start_time, end_time, event_type, location, reference_type, reference_id, color, user_id) VALUES (?,?,?,?,?,?,?,?,?,?)")
            .bind(title).bind(dow).bind(&st).bind(&et)
            .bind(d.get("event_type").and_then(|v| v.as_str())).bind(d.get("location").and_then(|v| v.as_str()))
            .bind(d.get("reference_type").and_then(|v| v.as_str())).bind(d.get("reference_id").and_then(|v| v.as_i64()))
            .bind(d.get("color").and_then(|v| v.as_str())).bind(user_id)
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        self.get_schedule_event(res.last_insert_rowid())
            .await?
            .ok_or_else(|| ApiError::Internal("event vanished".into()))
    }

    /// Fetch schedule event.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn get_schedule_event(&self, id: i64) -> Result<Option<ScheduleEventRow>, ApiError> {
        sqlx::query_as("SELECT id, title, day_of_week, start_time, end_time, event_type, location, reference_type, reference_id, color, user_id, created_at FROM schedule_events WHERE id = ?")
            .bind(id).fetch_optional(self.pool).await.map_err(cortex_database::db_err)
    }

    /// Partial schedule-event update.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn update_schedule_event(
        &self,
        id: i64,
        d: &serde_json::Value,
        present: &std::collections::HashSet<String>,
    ) -> Result<ScheduleEventRow, ApiError> {
        let cur = self
            .get_schedule_event(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Schedule event not found".into()))?;
        let title = if present.contains("title") {
            d.get("title")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string()
        } else {
            cur.title.clone()
        };
        let dow = if present.contains("day_of_week") {
            d.get("day_of_week")
                .and_then(|v| v.as_i64())
                .unwrap_or(cur.day_of_week)
        } else {
            cur.day_of_week
        };
        let st = if present.contains("start_time") {
            d.get("start_time")
                .and_then(|v| v.as_str())
                .map(normalize_time_str)
        } else {
            cur.start_time.clone()
        };
        let et = if present.contains("end_time") {
            d.get("end_time")
                .and_then(|v| v.as_str())
                .map(normalize_time_str)
        } else {
            cur.end_time.clone()
        };
        sqlx::query("UPDATE schedule_events SET title=?, day_of_week=?, start_time=?, end_time=? WHERE id=?")
            .bind(&title).bind(dow).bind(&st).bind(&et).bind(id)
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        self.get_schedule_event(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Schedule event not found".into()))
    }

    /// Delete schedule event.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn delete_schedule_event(&self, id: i64) -> Result<(), ApiError> {
        if self.get_schedule_event(id).await?.is_none() {
            return Err(ApiError::NotFound("Schedule event not found".into()));
        }
        sqlx::query("DELETE FROM schedule_events WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    // ── Daily schedule (date blocks, owner-scoped, 201) ──────────────────
    /// List items for owner+date ordered by time_range.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_daily_schedule(
        &self,
        owner: i64,
        date: NaiveDate,
    ) -> Result<Vec<serde_json::Value>, ApiError> {
        let rows: Vec<DailyScheduleItem> = sqlx::query_as("SELECT id, date, time_range, activity, category, cat_class, location, energy, e_class, notes, done, created_at FROM daily_schedule_items WHERE user_id = ? AND date = ? ORDER BY time_range")
            .bind(owner).bind(date.to_string()).fetch_all(self.pool).await.map_err(cortex_database::db_err)?;
        Ok(rows.into_iter().map(|r| daily_item_json(&r)).collect())
    }

    /// Create daily-schedule item (overlap-checked by caller via Err(Validation)).
    ///
    /// # Errors
    /// [`ApiError::Validation`] with Python 400 copy (mapped by handler), [`ApiError::Database`] otherwise.
    pub async fn create_daily_schedule(
        &self,
        owner: i64,
        d: &serde_json::Value,
    ) -> Result<serde_json::Value, ApiError> {
        let date_s = d.get("date").and_then(|v| v.as_str()).unwrap_or("");
        let date: NaiveDate = date_s
            .parse()
            .map_err(|_| ApiError::Validation("bad date".into()))?;
        let tr = d
            .get("time_range")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let (sa, ea) = parse_time_range_mins(&tr).ok_or_else(|| {
            ApiError::Validation("Invalid time_range format. Use HH:MM-HH:MM (24h).".into())
        })?;
        let overlaps = self.daily_overlap(owner, date, sa, ea, None).await?;
        if overlaps {
            return Err(ApiError::Validation("Overlapping schedule block".into()));
        }
        let category = d
            .get("category")
            .and_then(|v| v.as_str())
            .unwrap_or("Study Time")
            .to_string();
        let energy = d
            .get("energy")
            .and_then(|v| v.as_str())
            .unwrap_or("Medium")
            .to_string();
        let cat_class = d
            .get("cat_class")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .or_else(|| category_class(&category));
        let e_class = d
            .get("e_class")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .or_else(|| energy_class(&energy));
        let res = sqlx::query("INSERT INTO daily_schedule_items (user_id, date, time_range, activity, category, cat_class, location, energy, e_class, notes, done) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
            .bind(owner).bind(date.to_string()).bind(&tr)
            .bind(d.get("activity").and_then(|v| v.as_str()).unwrap_or(""))
            .bind(&category).bind(&cat_class)
            .bind(d.get("location").and_then(|v| v.as_str()))
            .bind(&energy).bind(&e_class)
            .bind(d.get("notes").and_then(|v| v.as_str()))
            .bind(i64::from(d.get("done").and_then(|v| v.as_bool()).unwrap_or(false)))
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        let item = self
            .get_daily_schedule(res.last_insert_rowid())
            .await?
            .ok_or_else(|| ApiError::Internal("item vanished".into()))?;
        Ok(daily_item_json(&item))
    }

    async fn daily_overlap(
        &self,
        owner: i64,
        date: NaiveDate,
        sa: i64,
        ea: i64,
        exclude: Option<i64>,
    ) -> Result<bool, ApiError> {
        let rows: Vec<(String,)> = sqlx::query_as(
            "SELECT time_range FROM daily_schedule_items WHERE user_id = ? AND date = ?",
        )
        .bind(owner)
        .bind(date.to_string())
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        for (tr,) in rows {
            if let Some((bs, be)) = parse_time_range_mins(&tr) {
                if blocks_overlap(sa, ea, bs, be) {
                    return Ok(true);
                }
            }
        }
        let _ = exclude;
        Ok(false)
    }

    /// Fetch daily item (owner-scoped by caller check inside).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn get_daily_schedule(&self, id: i64) -> Result<Option<DailyScheduleItem>, ApiError> {
        sqlx::query_as("SELECT id, date, time_range, activity, category, cat_class, location, energy, e_class, notes, done, created_at FROM daily_schedule_items WHERE id = ?")
            .bind(id).fetch_optional(self.pool).await.map_err(cortex_database::db_err)
    }

    /// Owner-scoped fetch or NotFound (Python `_get_item_or_404`).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when missing/other-owner.
    pub async fn daily_schedule_or_404(
        &self,
        owner: i64,
        id: i64,
    ) -> Result<DailyScheduleItem, ApiError> {
        match self.get_daily_schedule(id).await? {
            Some(item) => {
                let uid: Option<i64> =
                    sqlx::query_as("SELECT user_id FROM daily_schedule_items WHERE id = ?")
                        .bind(id)
                        .fetch_optional(self.pool)
                        .await
                        .map_err(cortex_database::db_err)?
                        .map(|(u,)| u);
                if uid == Some(owner) {
                    Ok(item)
                } else {
                    Err(ApiError::NotFound("Schedule item not found".into()))
                }
            }
            None => Err(ApiError::NotFound("Schedule item not found".into())),
        }
    }

    /// Partial daily-schedule update with overlap re-check.
    ///
    /// # Errors
    /// [`ApiError::NotFound`], [`ApiError::Validation`] (400 copy), [`ApiError::Database`].
    pub async fn update_daily_schedule(
        &self,
        owner: i64,
        id: i64,
        d: &serde_json::Value,
        present: &std::collections::HashSet<String>,
    ) -> Result<serde_json::Value, ApiError> {
        let cur = self.daily_schedule_or_404(owner, id).await?;
        if present.contains("time_range") {
            let tr = d.get("time_range").and_then(|v| v.as_str()).unwrap_or("");
            let (sa, ea) = parse_time_range_mins(tr).ok_or_else(|| {
                ApiError::Validation("Invalid time_range format. Use HH:MM-HH:MM (24h).".into())
            })?;
            // Exclude self by checking others only.
            let rows: Vec<(i64, String)> = sqlx::query_as("SELECT id, time_range FROM daily_schedule_items WHERE user_id = ? AND date = ? AND id != ?")
                .bind(owner).bind(cur.date.to_string()).bind(id).fetch_all(self.pool).await.map_err(cortex_database::db_err)?;
            for (_, other) in rows {
                if let Some((bs, be)) = parse_time_range_mins(&other) {
                    if blocks_overlap(sa, ea, bs, be) {
                        return Err(ApiError::Validation("Overlapping schedule block".into()));
                    }
                }
            }
        }
        let activity = if present.contains("activity") {
            d.get("activity")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string()
        } else {
            cur.activity.clone()
        };
        let tr = if present.contains("time_range") {
            d.get("time_range")
                .and_then(|v| v.as_str())
                .unwrap_or(&cur.time_range)
                .to_string()
        } else {
            cur.time_range.clone()
        };
        let done = if present.contains("done") {
            d.get("done").and_then(|v| v.as_bool()).unwrap_or(false)
        } else {
            cur.done
        };
        sqlx::query("UPDATE daily_schedule_items SET activity=?, time_range=?, done=? WHERE id=?")
            .bind(&activity)
            .bind(&tr)
            .bind(i64::from(done))
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        let item = self.daily_schedule_or_404(owner, id).await?;
        Ok(daily_item_json(&item))
    }

    /// Toggle done.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn toggle_daily_schedule(
        &self,
        owner: i64,
        id: i64,
    ) -> Result<serde_json::Value, ApiError> {
        let cur = self.daily_schedule_or_404(owner, id).await?;
        sqlx::query("UPDATE daily_schedule_items SET done = ? WHERE id = ?")
            .bind(i64::from(!cur.done))
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        let item = self.daily_schedule_or_404(owner, id).await?;
        Ok(daily_item_json(&item))
    }

    /// Delete daily item.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn delete_daily_schedule(&self, owner: i64, id: i64) -> Result<(), ApiError> {
        let _ = self.daily_schedule_or_404(owner, id).await?;
        sqlx::query("DELETE FROM daily_schedule_items WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// Daily-schedule stats for a date.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn daily_schedule_stats(
        &self,
        owner: i64,
        date: NaiveDate,
    ) -> Result<serde_json::Value, ApiError> {
        let rows: Vec<(Option<bool>,)> =
            sqlx::query_as("SELECT done FROM daily_schedule_items WHERE user_id = ? AND date = ?")
                .bind(owner)
                .bind(date.to_string())
                .fetch_all(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        let total = rows.len() as i64;
        let done = rows.iter().filter(|(d,)| d.unwrap_or(false)).count() as i64;
        let ratio = if total > 0 {
            ((done as f64 / total as f64) * 100.0).round_ties_even() / 100.0
        } else {
            0.0
        };
        Ok(
            serde_json::json!({"date": date.to_string(), "total": total, "done": done, "ratio": ratio}),
        )
    }

    // ── Notes + goals ────────────────────────────────────────────────────
    /// List notes (pinned desc, created desc, id desc).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_notes(&self) -> Result<Vec<NoteRow>, ApiError> {
        let rows: Vec<(i64, String, Option<String>, Option<i64>, NaiveDate, Option<bool>, Option<String>)> =
            sqlx::query_as("SELECT id, title, content, course_id, created_date, pinned, updated_at FROM notes ORDER BY pinned DESC, created_date DESC, id DESC")
                .fetch_all(self.pool).await.map_err(cortex_database::db_err)?;
        Ok(rows.into_iter().map(note_from_tuple).collect())
    }

    /// List course notes.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_course_notes(&self, course_id: i64) -> Result<Vec<NoteRow>, ApiError> {
        let rows: Vec<(i64, String, Option<String>, Option<i64>, NaiveDate, Option<bool>, Option<String>)> =
            sqlx::query_as("SELECT id, title, content, course_id, created_date, pinned, updated_at FROM notes WHERE course_id = ? ORDER BY pinned DESC, id DESC")
                .bind(course_id).fetch_all(self.pool).await.map_err(cortex_database::db_err)?;
        Ok(rows.into_iter().map(note_from_tuple).collect())
    }

    /// Create note (updated_at = now; KB mirror deferred to workstream C).
    ///
    /// # Errors
    /// [`ApiError::Database`] on insert failure.
    pub async fn create_note(
        &self,
        title: &str,
        content: Option<String>,
        course_id: i64,
        created: NaiveDate,
        pinned: bool,
    ) -> Result<NoteRow, ApiError> {
        let now = now_storage();
        let res = sqlx::query("INSERT INTO notes (title, content, course_id, created_date, pinned, updated_at) VALUES (?,?,?,?,?,?)")
            .bind(title).bind(&content).bind(course_id).bind(created.to_string()).bind(i64::from(pinned)).bind(&now)
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        self.get_note(res.last_insert_rowid())
            .await?
            .ok_or_else(|| ApiError::Internal("note vanished".into()))
    }

    /// Fetch note.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn get_note(&self, id: i64) -> Result<Option<NoteRow>, ApiError> {
        let r: Option<(i64, String, Option<String>, Option<i64>, NaiveDate, Option<bool>, Option<String>)> =
            sqlx::query_as("SELECT id, title, content, course_id, created_date, pinned, updated_at FROM notes WHERE id = ?")
                .bind(id).fetch_optional(self.pool).await.map_err(cortex_database::db_err)?;
        Ok(r.map(note_from_tuple))
    }

    /// Full-replace note update (updated_at = now).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn update_note_full(
        &self,
        id: i64,
        title: &str,
        content: Option<String>,
        course_id: i64,
        created: NaiveDate,
        pinned: bool,
    ) -> Result<NoteRow, ApiError> {
        if self.get_note(id).await?.is_none() {
            return Err(ApiError::NotFound("Note not found".into()));
        }
        sqlx::query("UPDATE notes SET title=?, content=?, course_id=?, created_date=?, pinned=?, updated_at=? WHERE id=?")
            .bind(title).bind(&content).bind(course_id).bind(created.to_string()).bind(i64::from(pinned)).bind(now_storage()).bind(id)
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        self.get_note(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Note not found".into()))
    }

    /// Toggle pin.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn toggle_note_pin(&self, id: i64) -> Result<serde_json::Value, ApiError> {
        let cur = self
            .get_note(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Note not found".into()))?;
        let new_pin = !cur.pinned;
        sqlx::query("UPDATE notes SET pinned = ?, updated_at = ? WHERE id = ?")
            .bind(i64::from(new_pin))
            .bind(now_storage())
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(serde_json::json!({"id": id, "pinned": new_pin}))
    }

    /// Delete note.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn delete_note(&self, id: i64) -> Result<(), ApiError> {
        if self.get_note(id).await?.is_none() {
            return Err(ApiError::NotFound("Note not found".into()));
        }
        sqlx::query("DELETE FROM notes WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// List goals, optional habit filter.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_goals(&self, habit_id: Option<i64>) -> Result<Vec<GoalRow>, ApiError> {
        let mut sql = "SELECT id, title, quarter, progress_percentage, year, habit_id, target_date, is_completed, subject_id, roadmap_id FROM goals WHERE 1=1".to_string();
        if habit_id.is_some() {
            sql.push_str(" AND habit_id = ?");
        }
        sql.push_str(" ORDER BY id");
        let mut q = sqlx::query_as::<_, GoalRow>(&sql);
        if let Some(h) = habit_id {
            q = q.bind(h);
        }
        q.fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)
            .map(|rows| {
                rows.into_iter()
                    .map(|mut r| {
                        if r.progress_percentage.is_nan() {
                            r.progress_percentage = 0.0;
                        }
                        r
                    })
                    .collect()
            })
    }

    /// Create goal.
    ///
    /// # Errors
    /// [`ApiError::Database`] on insert failure.
    pub async fn create_goal(&self, d: &serde_json::Value) -> Result<GoalRow, ApiError> {
        let res = sqlx::query("INSERT INTO goals (title, quarter, progress_percentage, year, habit_id, target_date, is_completed, subject_id, roadmap_id) VALUES (?,?,?,?,?,?,?,?,?)")
            .bind(d.get("title").and_then(|v| v.as_str()).unwrap_or(""))
            .bind(d.get("quarter").and_then(|v| v.as_str()).unwrap_or(""))
            .bind(d.get("progress_percentage").and_then(|v| v.as_f64()).unwrap_or(0.0))
            .bind(d.get("year").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(d.get("habit_id").and_then(|v| v.as_i64()))
            .bind(d.get("target_date").and_then(|v| v.as_str()))
            .bind(i64::from(d.get("is_completed").and_then(|v| v.as_bool()).unwrap_or(false)))
            .bind(d.get("subject_id").and_then(|v| v.as_i64()))
            .bind(d.get("roadmap_id").and_then(|v| v.as_i64()))
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        self.get_goal(res.last_insert_rowid())
            .await?
            .ok_or_else(|| ApiError::Internal("goal vanished".into()))
    }

    /// Fetch goal.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn get_goal(&self, id: i64) -> Result<Option<GoalRow>, ApiError> {
        sqlx::query_as("SELECT id, title, quarter, progress_percentage, year, habit_id, target_date, is_completed, subject_id, roadmap_id FROM goals WHERE id = ?")
            .bind(id).fetch_optional(self.pool).await.map_err(cortex_database::db_err)
    }

    /// Full-replace goal update.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn update_goal_full(
        &self,
        id: i64,
        d: &serde_json::Value,
    ) -> Result<GoalRow, ApiError> {
        if self.get_goal(id).await?.is_none() {
            return Err(ApiError::NotFound("Goal not found".into()));
        }
        sqlx::query("UPDATE goals SET title=?, quarter=?, progress_percentage=?, year=?, habit_id=?, target_date=?, is_completed=?, subject_id=?, roadmap_id=? WHERE id=?")
            .bind(d.get("title").and_then(|v| v.as_str()).unwrap_or(""))
            .bind(d.get("quarter").and_then(|v| v.as_str()).unwrap_or(""))
            .bind(d.get("progress_percentage").and_then(|v| v.as_f64()).unwrap_or(0.0))
            .bind(d.get("year").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(d.get("habit_id").and_then(|v| v.as_i64()))
            .bind(d.get("target_date").and_then(|v| v.as_str()))
            .bind(i64::from(d.get("is_completed").and_then(|v| v.as_bool()).unwrap_or(false)))
            .bind(d.get("subject_id").and_then(|v| v.as_i64()))
            .bind(d.get("roadmap_id").and_then(|v| v.as_i64())).bind(id)
            .execute(self.pool).await.map_err(cortex_database::db_err)?;
        self.get_goal(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Goal not found".into()))
    }

    /// Complete goal.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn complete_goal(&self, id: i64) -> Result<GoalRow, ApiError> {
        if self.get_goal(id).await?.is_none() {
            return Err(ApiError::NotFound("Goal not found".into()));
        }
        sqlx::query("UPDATE goals SET is_completed = 1, progress_percentage = 100.0 WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        self.get_goal(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Goal not found".into()))
    }

    /// Delete goal.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn delete_goal(&self, id: i64) -> Result<(), ApiError> {
        if self.get_goal(id).await?.is_none() {
            return Err(ApiError::NotFound("Goal not found".into()));
        }
        sqlx::query("DELETE FROM goals WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    // ── Notifications (owner-scoped) ─────────────────────────────────────
    /// List owner notifications newest-first.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn list_notifications(&self, owner: i64) -> Result<Vec<NotificationRow>, ApiError> {
        let rows: Vec<(i64, Option<i64>, Option<String>, String, Option<String>, Option<String>, Option<i64>, Option<bool>, Option<String>)> =
            sqlx::query_as("SELECT id, user_id, kind, title, body, ref_type, ref_id, read, created_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC")
                .bind(owner).fetch_all(self.pool).await.map_err(cortex_database::db_err)?;
        Ok(rows
            .into_iter()
            .map(
                |(id, uid, kind, title, body, rt, rid, read, created)| NotificationRow {
                    id,
                    user_id: uid,
                    kind: kind.unwrap_or_else(|| "broadcast".into()),
                    title,
                    body,
                    ref_type: rt,
                    ref_id: rid,
                    read: read.unwrap_or(false),
                    created_at: created.map(|s| fmt_pydantic_dt(&s)),
                },
            )
            .collect())
    }

    /// Unread count for owner.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn unread_count(&self, owner: i64) -> Result<i64, ApiError> {
        let (n,): (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM notifications WHERE user_id = ? AND read = 0")
                .bind(owner)
                .fetch_one(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        Ok(n)
    }

    /// Mark one notification read (owner-scoped).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent/other-owner.
    pub async fn mark_notification_read(
        &self,
        owner: i64,
        id: i64,
    ) -> Result<NotificationRow, ApiError> {
        let row: Option<(Option<String>,)> =
            sqlx::query_as("SELECT title FROM notifications WHERE id = ? AND user_id = ?")
                .bind(id)
                .bind(owner)
                .fetch_optional(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        if row.is_none() {
            return Err(ApiError::NotFound("Notification not found".into()));
        }
        sqlx::query("UPDATE notifications SET read = 1 WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        self.list_notifications(owner)
            .await?
            .into_iter()
            .find(|n| n.id == id)
            .ok_or_else(|| ApiError::Internal("notification vanished".into()))
    }

    /// Mark all read for owner.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn mark_all_read(&self, owner: i64) -> Result<(), ApiError> {
        sqlx::query("UPDATE notifications SET read = 1 WHERE user_id = ?")
            .bind(owner)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// Delete one notification (owner-scoped).
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent/other-owner.
    pub async fn delete_notification(&self, owner: i64, id: i64) -> Result<(), ApiError> {
        let row: Option<(i64,)> =
            sqlx::query_as("SELECT 1 FROM notifications WHERE id = ? AND user_id = ?")
                .bind(id)
                .bind(owner)
                .fetch_optional(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        if row.is_none() {
            return Err(ApiError::NotFound("Notification not found".into()));
        }
        sqlx::query("DELETE FROM notifications WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// Clear all owner notifications.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn clear_notifications(&self, owner: i64) -> Result<i64, ApiError> {
        let res = sqlx::query("DELETE FROM notifications WHERE user_id = ?")
            .bind(owner)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(res.rows_affected() as i64)
    }

    // ── Eisenhower + weekly reset + habit tracker ────────────────────────
    /// Eisenhower matrix (open tasks bucketed by quadrant heuristic).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn eisenhower_matrix(&self) -> Result<serde_json::Value, ApiError> {
        let rows: Vec<Task> = sqlx::query_as("SELECT id, title, subject_tag, priority_tag, priority_quadrant, due_date, status, user_id, project_id FROM tasks WHERE status != 'Completed' ORDER BY id")
            .fetch_all(self.pool).await.map_err(cortex_database::db_err)?;
        let mut matrix = serde_json::json!({
            "urgent_important": [], "important_not_urgent": [],
            "urgent_not_important": [], "not_important": [],
        });
        let buckets: [(&str, &str); 4] = [
            ("urgent_important", "Urgent/Important"),
            ("important_not_urgent", "Important/Not Urgent"),
            ("urgent_not_important", "Urgent/Not Important"),
            ("not_important", "Not Important/Not Urgent"),
        ];
        for t in rows {
            let quadrant = if let Some(q) = &t.priority_quadrant {
                if !q.is_empty() {
                    q.clone()
                } else {
                    heuristic_quad(t.priority_tag.as_deref())
                }
            } else {
                heuristic_quad(t.priority_tag.as_deref())
            };
            let key = buckets
                .iter()
                .find(|(_, v)| *v == quadrant)
                .map(|(k, _)| *k)
                .unwrap_or("important_not_urgent");
            if let Some(arr) = matrix.get_mut(key).and_then(|v| v.as_array_mut()) {
                arr.push(serde_json::json!({
                    "id": t.id, "title": t.title, "subject_tag": t.subject_tag,
                    "priority_tag": t.priority_tag, "priority_quadrant": quadrant,
                    "due_date": t.due_date.map(|d| d.to_string()), "status": t.status,
                }));
            }
        }
        Ok(matrix)
    }

    /// Complete a task via eisenhower endpoint.
    ///
    /// # Errors
    /// [`ApiError::NotFound`] when absent.
    pub async fn complete_task(&self, id: i64) -> Result<Task, ApiError> {
        let repo = TaskRepository::new(self.pool);
        if repo.get_task(id).await?.is_none() {
            return Err(ApiError::NotFound("Task not found".into()));
        }
        sqlx::query("UPDATE tasks SET status = 'Completed' WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        repo.get_task(id)
            .await?
            .ok_or_else(|| ApiError::NotFound("Task not found".into()))
    }

    /// Weekly reset (Python semantics incl. existing-check on Monday's date
    /// while inserts use next Monday — preserved verbatim).
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn weekly_reset(&self) -> Result<serde_json::Value, ApiError> {
        let today = Local::now().date_naive();
        let monday =
            today - chrono::Duration::days(i64::from(today.weekday().num_days_from_monday()));
        let next_monday = monday + chrono::Duration::days(7);
        let existing: Option<(i64,)> = sqlx::query_as(
            "SELECT id FROM quests WHERE due_date = ? AND category = 'Weekly' LIMIT 1",
        )
        .bind(monday.to_string())
        .fetch_optional(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        if existing.is_some() {
            return Ok(
                serde_json::json!({"message": "Weekly quests already exist for this week", "quests_created": false}),
            );
        }
        let mut tx = self.pool.begin().await.map_err(cortex_database::db_err)?;
        for (title, desc, xp) in [
            (
                "Complete 5 Daily Quests",
                "Finish 5 daily quests this week",
                150i64,
            ),
            ("Log 4 Focus Sessions", "Complete 4 pomodoro sessions", 120),
            (
                "Review Weekly Goals",
                "Set and review your goals for next week",
                100,
            ),
        ] {
            sqlx::query("INSERT INTO quests (user_id, title, description, xp_reward, status, due_date, category, priority, time_estimate) VALUES (1, ?, ?, ?, 'Not started', ?, 'Weekly', 'High', 60)")
                .bind(title).bind(desc).bind(xp).bind(next_monday.to_string())
                .execute(&mut *tx).await.map_err(cortex_database::db_err)?;
        }
        let chars: Vec<(i64, i64, Option<i64>)> =
            sqlx::query_as("SELECT id, user_id, xp FROM characters")
                .fetch_all(&mut *tx)
                .await
                .map_err(cortex_database::db_err)?;
        let mut bonuses = 0i64;
        for (_, uid, cxp) in chars {
            let (done,): (i64,) = sqlx::query_as(
                "SELECT COUNT(*) FROM quests WHERE user_id = ? AND status = 'Completed'",
            )
            .bind(uid)
            .fetch_one(&mut *tx)
            .await
            .map_err(cortex_database::db_err)?;
            if done >= 5 {
                let bonus = done * 10;
                sqlx::query("UPDATE characters SET xp = ? WHERE user_id = ?")
                    .bind(opt_i64(cxp, 0) + bonus)
                    .bind(uid)
                    .execute(&mut *tx)
                    .await
                    .map_err(cortex_database::db_err)?;
                sqlx::query("UPDATE users SET total_xp = COALESCE(total_xp, 0) + ? WHERE id = ?")
                    .bind(bonus)
                    .bind(uid)
                    .execute(&mut *tx)
                    .await
                    .map_err(cortex_database::db_err)?;
                bonuses += 1;
            }
        }
        tx.commit().await.map_err(cortex_database::db_err)?;
        Ok(serde_json::json!({
            "message": format!("Weekly reset complete: {bonuses} quests created").replace(&bonuses.to_string(), "3"),
            "quests_created": 3, "streak_bonuses_awarded": bonuses,
        }))
    }

    /// Habit-tracker status window.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn habit_tracker_status(&self) -> Result<serde_json::Value, ApiError> {
        let user: Option<(Option<String>, Option<i64>)> =
            sqlx::query_as("SELECT avatar_class, current_streak FROM users ORDER BY id LIMIT 1")
                .fetch_optional(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        let char_row: Option<(
            i64,
            String,
            Option<String>,
            Option<i64>,
            Option<i64>,
            Option<i64>,
        )> = sqlx::query_as(
            "SELECT id, name, class_name, level, xp, user_id FROM characters ORDER BY id LIMIT 1",
        )
        .fetch_optional(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let (character, xp_to_next) = match char_row {
            Some((cid, name, class_name, level, xp, cuid)) => {
                let owner: Option<(Option<String>, Option<i64>)> =
                    sqlx::query_as("SELECT avatar_class, current_streak FROM users WHERE id = ?")
                        .bind(cuid)
                        .fetch_optional(self.pool)
                        .await
                        .map_err(cortex_database::db_err)?;
                let (avatar_class, streak) = match owner {
                    Some((a, s)) => (a, s),
                    None => (
                        user.clone().and_then(|u| u.0),
                        user.as_ref().and_then(|u| u.1),
                    ),
                };
                let xp_v = xp.unwrap_or(0);
                (
                    Some(serde_json::json!({
                        "id": cid, "name": name, "class_name": class_name, "level": level, "xp": xp,
                        "avatar_class": avatar_class, "current_streak": streak.unwrap_or(0),
                    })),
                    Some(1000 - (xp_v % 1000)),
                )
            }
            None => (None, None),
        };
        let today = Local::now().date_naive();
        let logs: Vec<(i64, i64, Option<String>, Option<String>, Option<i64>)> =
            sqlx::query_as("SELECT id, habit_id, type, status, xp_change FROM habit_logs WHERE date = ? ORDER BY id")
                .bind(today.to_string()).fetch_all(self.pool).await.map_err(cortex_database::db_err)?;
        let habits = self.list_habits(false, None).await?;
        let by_id: std::collections::HashMap<i64, Habit> =
            habits.into_iter().map(|h| (h.id, h)).collect();
        let today_habits: Vec<serde_json::Value> = logs.into_iter().map(|(id, hid, ltype, status, xp)| {
            let h = by_id.get(&hid);
            serde_json::json!({
                "id": id, "habit_id": hid,
                "habit_name": h.map(|h| h.name.clone()).unwrap_or_else(|| "Unknown".into()),
                "habit_type": ltype.or_else(|| h.map(|h| h.habit_type.clone())).unwrap_or_else(|| "good".into()),
                "status": status, "xp_change": xp.unwrap_or(0),
            })
        }).collect();
        Ok(
            serde_json::json!({"character": character, "xp_to_next": xp_to_next, "today_habits": today_habits}),
        )
    }

    /// Habit-tracker aggregate summary.
    ///
    /// # Errors
    /// [`ApiError::Database`] on query failure.
    pub async fn habit_tracker_summary(&self) -> Result<serde_json::Value, ApiError> {
        let today = Local::now().date_naive();
        let habits = self.list_habits(false, None).await.unwrap_or_default();
        let good_count = habits.iter().filter(|h| h.habit_type != "bad").count() as i64;
        let bad_count = habits.iter().filter(|h| h.habit_type == "bad").count() as i64;
        let mut good_today = 0i64;
        let mut bad_today = 0i64;
        for h in &habits {
            let logged: Option<(i64,)> =
                sqlx::query_as("SELECT id FROM habit_logs WHERE habit_id = ? AND date = ? LIMIT 1")
                    .bind(h.id)
                    .bind(today.to_string())
                    .fetch_optional(self.pool)
                    .await
                    .map_err(cortex_database::db_err)?;
            if logged.is_some() {
                if h.habit_type == "bad" {
                    bad_today += 1;
                } else {
                    good_today += 1;
                }
            }
        }
        let areas: Vec<(i64, String, Option<String>, Option<String>, Option<String>, Option<f64>, Option<i64>, Option<i64>)> =
            sqlx::query_as("SELECT id, name, goal, image_url, status, progress_percent, sort_order, total_xp_earned FROM life_areas ORDER BY sort_order, id")
                .fetch_all(self.pool).await.map_err(cortex_database::db_err)?;
        let rewards: Vec<(i64, String, Option<String>, Option<i64>, Option<String>, Option<String>, Option<bool>, Option<String>)> =
            sqlx::query_as("SELECT id, title, description, xp_cost, image_url, category, is_available, claimed_date FROM rewards WHERE is_available = 1 ORDER BY xp_cost")
                .fetch_all(self.pool).await.map_err(cortex_database::db_err)?;
        let user: Option<(Option<i64>, Option<i64>, Option<i64>)> = sqlx::query_as(
            "SELECT total_xp, current_level, current_streak FROM users ORDER BY id LIMIT 1",
        )
        .fetch_optional(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let char_row: Option<(Option<i64>, Option<i64>)> =
            sqlx::query_as("SELECT xp, level FROM characters ORDER BY user_id LIMIT 1")
                .fetch_optional(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        let (xp, level, streak) = match (char_row, user) {
            (Some((cxp, clevel)), _) => (cxp.unwrap_or(0), clevel.unwrap_or(1), 0i64),
            (None, Some((uxp, ulevel, ustreak))) => {
                (uxp.unwrap_or(0), ulevel.unwrap_or(1), ustreak.unwrap_or(0))
            }
            (None, None) => (0, 1, 0),
        };
        let streak = if let Some((_, _, s)) = None::<(i64, i64, i64)> {
            s
        } else {
            streak
        };
        let _ = streak;
        // Python summary reads streak from first user regardless of char.
        let (ustreak,): (Option<i64>,) =
            sqlx::query_as("SELECT current_streak FROM users ORDER BY id LIMIT 1")
                .fetch_one(self.pool)
                .await
                .map_err(cortex_database::db_err)
                .unwrap_or((None,));
        Ok(serde_json::json!({
            "total_xp": xp, "level": level, "current_streak": ustreak.unwrap_or(0),
            "good_today": good_today, "bad_today": bad_today, "xp_to_next": 1000 - (xp % 1000),
            "good_count": good_count, "bad_count": bad_count,
            "life_areas": areas.into_iter().map(|(id, name, goal, image_url, status, pp, so, tx)| serde_json::json!({
                "id": id, "name": name, "goal": goal, "image_url": image_url, "status": status,
                "progress_percent": pp.unwrap_or(0.0), "sort_order": so.unwrap_or(0), "total_xp_earned": tx.unwrap_or(0),
            })).collect::<Vec<_>>(),
            "rewards_available": rewards.into_iter().map(|(id, title, desc, cost, img, cat, avail, claimed)| serde_json::json!({
                "id": id, "title": title, "description": desc, "xp_cost": cost, "image_url": img,
                "category": cat, "is_available": avail.unwrap_or(false), "claimed_date": claimed,
            })).collect::<Vec<_>>(),
        }))
    }
}

fn heuristic_quad(priority: Option<&str>) -> String {
    match priority {
        Some("High") => "Urgent/Important".to_string(),
        Some("Medium") => "Important/Not Urgent".to_string(),
        Some("Low") => "Not Important/Not Urgent".to_string(),
        _ => "Important/Not Urgent".to_string(),
    }
}

fn category_class(category: &str) -> Option<String> {
    match category {
        "School" => Some("cat-school".into()),
        "Study Time" => Some("cat-study".into()),
        "Break" => Some("cat-break".into()),
        _ => None,
    }
}
fn energy_class(energy: &str) -> Option<String> {
    match energy {
        "High" => Some("energy-high".into()),
        "Medium" => Some("energy-medium".into()),
        _ => Some("energy-low".into()),
    }
}

fn daily_item_json(r: &DailyScheduleItem) -> serde_json::Value {
    serde_json::json!({
        "id": r.id, "date": r.date.to_string(), "time_range": r.time_range,
        "activity": r.activity, "category": r.category, "cat_class": r.cat_class,
        "location": r.location, "energy": r.energy, "e_class": r.e_class,
        "notes": r.notes, "done": r.done,
        "created_at": r.created_at.as_deref().map(fmt_pydantic_dt),
    })
}

fn note_from_tuple(
    t: (
        i64,
        String,
        Option<String>,
        Option<i64>,
        NaiveDate,
        Option<bool>,
        Option<String>,
    ),
) -> NoteRow {
    NoteRow {
        id: t.0,
        title: t.1,
        content: t.2,
        course_id: t.3,
        created_date: t.4,
        pinned: t.5.unwrap_or(false),
        updated_at: t.6.map(|s| fmt_pydantic_dt(&s)),
    }
}

fn normalize_event(mut e: EventRow) -> EventRow {
    if e.time.is_none() { /* keep */ }
    let _ = &mut e;
    e
}

// ===========================================================================
// WB3 cluster (final migration): characters, quests(+tasks, daily-quests),
// missions(+tasks), rewards, life-areas, braindumps, study-plans, mood,
// sleep, flashcards(+FSRS vendored port), fitness suite, analytics,
// leaderboard, life-planner, quest-centre aggregates, vault summary,
// profile, auth shim (bcrypt + HMAC bearer).
//
// Python trio parity rules applied per-router (see
// docs/rust_migration_final/capture_final3.py goldens):
// - characters/missions/rewards/life-areas/flashcards/sleep PUT = partial
//   (exclude_unset); quests/quest-tasks/fitness-goals/exercises/muscle-groups/
//   workout-splits/personal-records/diet-plans PUT = FULL replace via the
//   Create schema (omitted fields reset to schema defaults).
// - Identity: characters keyed by path user_id; quests/missions/rewards/
//   life-areas/fitness CRUD unscoped with body user_id; mood/sleep/
//   braindumps/profile/auth-me owner-resolved; fitness-hub + expenses
//   summary use first user; analytics unscoped; leaderboard owner-resolved.
// - updated_at onupdate (quests, missions, characters, life_areas,
//   braindumps) set explicitly to now_storage() on every update — SQLite
//   has no ON UPDATE trigger. Defaults come from DDL CURRENT_TIMESTAMP;
//   rows are re-selected after insert like db.refresh.
//
// Deliberate divergences (documented in DOMAIN_MIGRATION_REPORT):
// - Braindump draft chunking: Python re_chunk() uses the KB chunker
//   (Workstream C, not yet ported). Rust writes the single-chunk fast path
//   (≤1200 chars, no outline ⇒ exactly one chunk in Python too) and the
//   draft document row; multi-chunk splitting + embeddings are C-owned.
// - Uploads endpoints stay 501 NEEDS-FILES (multipart via axum pending put
//   after WB3 core; handlers exist in Python only).
// - Mission vault-tasks stays 501 NEEDS-KB (hybrid search is Workstream C).
// ===========================================================================

/// Python `round(x, n)` — ties-to-even at the digit.
fn p_round(x: f64, digits: i32) -> f64 {
    let scale = 10f64.powi(digits);
    (x * scale).round_ties_even() / scale
}

/// Serialize an optional stored datetime Pydantic-style.
fn ser_opt_dt<S>(v: &Option<String>, s: S) -> Result<S::Ok, S::Error>
where
    S: serde::Serializer,
{
    match v {
        None => s.serialize_none(),
        Some(t) => s.serialize_str(&fmt_pydantic_dt(t)),
    }
}

/// Serialize a stored datetime Pydantic-style (non-optional).
fn ser_dt<S>(v: &str, s: S) -> Result<S::Ok, S::Error>
where
    S: serde::Serializer,
{
    s.serialize_str(&fmt_pydantic_dt(v))
}

/// Parse a stored datetime to `NaiveDateTime` (accepts space/T, fraction).
pub fn parse_stored_dt(raw: &str) -> Option<NaiveDateTime> {
    parse_pydantic_dt(raw)
        .and_then(|s| NaiveDateTime::parse_from_str(&s, "%Y-%m-%d %H:%M:%S%.6f").ok())
}

/// Format a stored datetime for the wire with `T` (Pydantic `datetime.isoformat()`).
pub fn fmt_wire_dt(raw: &str) -> String {
    fmt_pydantic_dt(raw)
}

/// `datetime.now()` storage value (local naive, 6-digit fraction).
pub fn now_local_storage() -> String {
    Local::now()
        .naive_local()
        .format("%Y-%m-%d %H:%M:%S%.6f")
        .to_string()
}

/// Weekday number Monday=0 (Python `date.weekday()`).
pub fn weekday_mon0(d: NaiveDate) -> i64 {
    i64::from(d.weekday().num_days_from_monday())
}

/// Monday of the week containing `d`.
pub fn monday_of(d: NaiveDate) -> NaiveDate {
    d - chrono::Duration::days(weekday_mon0(d))
}

// ── DB helpers ─────────────────────────────────────────────────────────────

async fn fetch_one_row<T>(pool: &sqlx::SqlitePool, sql: &str, id: i64) -> Result<T, ApiError>
where
    T: for<'r> sqlx::FromRow<'r, sqlx::sqlite::SqliteRow> + Unpin + Send,
{
    sqlx::query_as::<_, T>(sql)
        .bind(id)
        .fetch_optional(pool)
        .await
        .map_err(cortex_database::db_err)?
        .ok_or_else(|| ApiError::Database("row vanished after write".to_string()))
}

async fn exists_id(pool: &sqlx::SqlitePool, table: &str, id: i64) -> Result<bool, ApiError> {
    let sql = format!("SELECT 1 FROM {table} WHERE id = ? LIMIT 1");
    Ok(sqlx::query(&sql)
        .bind(id)
        .fetch_optional(pool)
        .await
        .map_err(cortex_database::db_err)?
        .is_some())
}

// ── Characters ─────────────────────────────────────────────────────────────

/// Character row (`CharacterResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct CharacterRow {
    /// Primary key.
    pub id: i64,
    /// Owning user (path key — lookups are by user_id, `.first()` scan order).
    pub user_id: i64,
    /// Name.
    pub name: String,
    /// Class name.
    pub class_name: Option<String>,
    /// Level.
    pub level: Option<i64>,
    /// XP.
    pub xp: Option<i64>,
    /// Strength.
    pub strength: Option<i64>,
    /// Agility.
    pub agility: Option<i64>,
    /// Intelligence.
    pub intelligence: Option<i64>,
    /// Endurance.
    pub endurance: Option<i64>,
    /// Current quests.
    pub current_quests: Option<i64>,
    /// Created at.
    #[serde(serialize_with = "ser_opt_dt")]
    pub created_at: Option<String>,
    /// Updated at.
    #[serde(serialize_with = "ser_opt_dt")]
    pub updated_at: Option<String>,
}

const CHARACTER_COLS: &str =
    "id, user_id, name, class_name, level, xp, strength, agility, intelligence, endurance, current_quests, created_at, updated_at";

// ── Quests ─────────────────────────────────────────────────────────────────

/// Quest row (`QuestResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct QuestRow {
    /// Primary key.
    pub id: i64,
    /// Owning user.
    pub user_id: Option<i64>,
    /// Title.
    pub title: String,
    /// Description.
    pub description: Option<String>,
    /// XP reward.
    pub xp_reward: Option<i64>,
    /// Status.
    pub status: Option<String>,
    /// Due date.
    pub due_date: Option<NaiveDate>,
    /// Category.
    pub category: Option<String>,
    /// Priority.
    pub priority: Option<String>,
    /// Time estimate (minutes).
    pub time_estimate: Option<i64>,
    /// Created at.
    #[serde(serialize_with = "ser_opt_dt")]
    pub created_at: Option<String>,
    /// Updated at.
    #[serde(serialize_with = "ser_opt_dt")]
    pub updated_at: Option<String>,
}

const QUEST_COLS: &str =
    "id, user_id, title, description, xp_reward, status, due_date, category, priority, time_estimate, created_at, updated_at";

/// Quest task row (`QuestTaskResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct QuestTaskRow {
    /// Primary key.
    pub id: i64,
    /// Parent quest.
    pub quest_id: Option<i64>,
    /// Title.
    pub title: String,
    /// Completed.
    pub completed: Option<bool>,
}

// ── Missions ───────────────────────────────────────────────────────────────

/// Mission row (`MissionResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct MissionRow {
    /// Primary key.
    pub id: i64,
    /// Owning user.
    pub user_id: i64,
    /// Title.
    pub title: String,
    /// Description.
    pub description: Option<String>,
    /// Mission type.
    pub mission_type: Option<String>,
    /// Priority.
    pub priority: Option<String>,
    /// Status.
    pub status: Option<String>,
    /// Due date.
    pub due_date: Option<NaiveDate>,
    /// XP reward.
    pub xp_reward: Option<i64>,
    /// Linked quest ids (comma-separated string).
    pub linked_quests: Option<String>,
    /// Created at.
    #[serde(serialize_with = "ser_opt_dt")]
    pub created_at: Option<String>,
    /// Updated at.
    #[serde(serialize_with = "ser_opt_dt")]
    pub updated_at: Option<String>,
}

const MISSION_COLS: &str =
    "id, user_id, title, description, mission_type, priority, status, due_date, xp_reward, linked_quests, created_at, updated_at";

/// Mission task row (`MissionTaskResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct MissionTaskRow {
    /// Primary key.
    pub id: i64,
    /// Parent mission.
    pub mission_id: i64,
    /// Title.
    pub title: String,
    /// Completed.
    pub completed: Option<bool>,
    /// Sort order.
    pub sort_order: Option<i64>,
    /// Created at.
    #[serde(serialize_with = "ser_opt_dt")]
    pub created_at: Option<String>,
}

const MISSION_TASK_COLS: &str = "id, mission_id, title, completed, sort_order, created_at";

// ── Rewards ────────────────────────────────────────────────────────────────

/// Reward row (`RewardResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct RewardRow {
    /// Primary key.
    pub id: i64,
    /// Owning user.
    pub user_id: i64,
    /// Title.
    pub title: String,
    /// Description.
    pub description: Option<String>,
    /// XP cost.
    pub xp_cost: Option<i64>,
    /// Image URL.
    pub image_url: Option<String>,
    /// Category.
    pub category: Option<String>,
    /// Available.
    pub is_available: Option<bool>,
    /// Claimed at.
    #[serde(serialize_with = "ser_opt_dt")]
    pub claimed_date: Option<String>,
    /// Created at.
    #[serde(serialize_with = "ser_opt_dt")]
    pub created_at: Option<String>,
}

const REWARD_COLS: &str =
    "id, user_id, title, description, xp_cost, image_url, category, is_available, claimed_date, created_at";

// ── Life areas ─────────────────────────────────────────────────────────────

/// Life area row (`LifeAreaResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct LifeAreaRow {
    /// Primary key.
    pub id: i64,
    /// Owning user.
    pub user_id: i64,
    /// Name.
    pub name: String,
    /// Satisfaction score.
    pub satisfaction_score: Option<i64>,
    /// Goal.
    pub goal: Option<String>,
    /// Description.
    pub description: Option<String>,
    /// Image URL.
    pub image_url: Option<String>,
    /// Progress percent.
    pub progress_percent: Option<f64>,
    /// Sort order.
    pub sort_order: Option<i64>,
    /// Target days.
    pub target_days: Option<i64>,
    /// Status.
    pub status: Option<String>,
    /// Total XP earned.
    pub total_xp_earned: Option<i64>,
    /// Created at.
    #[serde(serialize_with = "ser_opt_dt")]
    pub created_at: Option<String>,
    /// Updated at.
    #[serde(serialize_with = "ser_opt_dt")]
    pub updated_at: Option<String>,
}

const LIFE_AREA_COLS: &str = "id, user_id, name, satisfaction_score, goal, description, image_url, progress_percent, sort_order, target_days, status, total_xp_earned, created_at, updated_at";

// ── Braindumps ─────────────────────────────────────────────────────────────

/// Brain dump row (`BrainDumpResponse` minus linked_document_id, added by handler).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct BrainDumpRow {
    /// Primary key.
    pub id: i64,
    /// Owning user.
    pub user_id: i64,
    /// Content.
    pub content: Option<String>,
    /// Updated at.
    #[serde(serialize_with = "ser_opt_dt")]
    pub updated_at: Option<String>,
}

// ── Study plans ────────────────────────────────────────────────────────────

/// Study plan row (raw storage; weeks parsed by repo into wire shape).
#[derive(Debug, Clone, FromRow)]
pub struct StudyPlanRaw {
    /// Primary key.
    pub id: i64,
    /// Subject.
    pub subject: String,
    /// Exam date (string in Python).
    pub exam_date: Option<String>,
    /// Weeks JSON.
    pub weeks_json: String,
    /// Created at.
    pub created_at: Option<String>,
}

// ── Mood / sleep ───────────────────────────────────────────────────────────

/// Mood log row (`MoodResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct MoodRow {
    /// Primary key.
    pub id: i64,
    /// Mood.
    pub mood: String,
    /// Energy.
    pub energy: i64,
    /// Note.
    pub note: Option<String>,
    /// Logged at.
    #[serde(serialize_with = "ser_dt")]
    pub logged_at: String,
}

/// Sleep log row (`SleepResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct SleepLogRow {
    /// Primary key.
    pub id: i64,
    /// Date.
    pub date: NaiveDate,
    /// Bedtime HH:MM.
    pub bedtime: String,
    /// Wake time HH:MM.
    pub wake_time: String,
    /// Quality 1-5.
    pub quality: i64,
    /// Notes.
    pub notes: Option<String>,
}

const SLEEP_COLS: &str = "id, date, bedtime, wake_time, quality, notes";

// ── Flashcards ─────────────────────────────────────────────────────────────

/// Flashcard row (`FlashcardResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct FlashcardRow {
    /// Primary key.
    pub id: i64,
    /// Parent deck.
    pub deck_id: i64,
    /// Front.
    pub front: String,
    /// Back.
    pub back: String,
    /// Difficulty label.
    pub difficulty: Option<String>,
    /// Streak.
    pub streak: Option<i64>,
    /// Next review (FSRS due, naive UTC storage).
    #[serde(serialize_with = "ser_opt_dt")]
    pub next_review: Option<String>,
    /// Created at.
    #[serde(serialize_with = "ser_opt_dt")]
    pub created_at: Option<String>,
}

const FLASHCARD_COLS: &str =
    "id, deck_id, front, back, difficulty, streak, next_review, created_at";

/// Flashcard deck row (`FlashcardDeckResponse` incl. cards).
#[derive(Debug, Clone, Serialize)]
pub struct FlashcardDeckRow {
    /// Primary key.
    pub id: i64,
    /// Name.
    pub name: String,
    /// Course.
    pub course_id: Option<i64>,
    /// Created at.
    #[serde(serialize_with = "ser_opt_dt")]
    pub created_at: Option<String>,
    /// Cards (attached by repo).
    #[serde(skip)]
    pub cards: Vec<FlashcardRow>,
    /// Card count for summary shape (attached by repo).
    #[serde(skip)]
    pub card_count: i64,
}
impl sqlx::FromRow<'_, sqlx::sqlite::SqliteRow> for FlashcardDeckRow {
    fn from_row(row: &sqlx::sqlite::SqliteRow) -> Result<Self, sqlx::Error> {
        use sqlx::Row;
        Ok(Self {
            id: row.try_get("id")?,
            name: row.try_get("name")?,
            course_id: row.try_get("course_id")?,
            created_at: row.try_get("created_at")?,
            cards: Vec::new(),
            card_count: 0,
        })
    }
}

// ── Fitness ────────────────────────────────────────────────────────────────

/// Workout row (`WorkoutResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct WorkoutRow {
    /// Primary key.
    pub id: i64,
    /// Owning user.
    pub user_id: Option<i64>,
    /// Date.
    pub date: NaiveDate,
    /// Type.
    #[serde(rename = "type")]
    #[sqlx(rename = "type")]
    pub type_: String,
    /// Duration minutes.
    pub duration_minutes: i64,
    /// Calories.
    pub calories: Option<i64>,
    /// Notes.
    pub notes: Option<String>,
}

const WORKOUT_COLS: &str = "id, user_id, date, type, duration_minutes, calories, notes";

/// Fitness goal row (`FitnessGoalResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct FitnessGoalRow {
    /// Primary key.
    pub id: i64,
    /// Owning user.
    pub user_id: Option<i64>,
    /// Name.
    pub name: String,
    /// Target.
    pub target: f64,
    /// Current.
    pub current: Option<f64>,
    /// Unit.
    pub unit: Option<String>,
}

/// Exercise row (`ExerciseResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct ExerciseRow {
    /// Primary key.
    pub id: i64,
    /// Owning user.
    pub user_id: i64,
    /// Name.
    pub name: String,
    /// Muscle group.
    pub muscle_group_id: Option<i64>,
    /// Sets.
    pub sets: Option<i64>,
    /// Reps.
    pub reps: Option<i64>,
    /// Weight.
    pub weight: Option<f64>,
}

/// Muscle group row (`MuscleGroupResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct MuscleGroupRow {
    /// Primary key.
    pub id: i64,
    /// Owning user.
    pub user_id: Option<i64>,
    /// Name.
    pub name: String,
    /// Body part.
    pub body_part: Option<String>,
    /// Image URL.
    pub image_3d_url: Option<String>,
    /// Sort order.
    pub sort_order: Option<i64>,
}

/// Workout split row (`WorkoutSplitResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct WorkoutSplitRow {
    /// Primary key.
    pub id: i64,
    /// Owning user.
    pub user_id: Option<i64>,
    /// Day of week (Mon=0).
    pub day_of_week: Option<i64>,
    /// Split name.
    pub split_name: Option<String>,
    /// Exercise list JSON (string on wire).
    pub exercise_list: Option<String>,
    /// Week number.
    pub week_number: Option<i64>,
}

/// Expense row (`ExpenseResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct ExpenseRow {
    /// Primary key.
    pub id: i64,
    /// Owning user.
    pub user_id: Option<i64>,
    /// Title.
    pub title: String,
    /// Cost.
    pub cost: Option<f64>,
    /// Date.
    pub date: NaiveDate,
    /// Category.
    pub category: Option<String>,
}

/// Personal record row (`PersonalRecordResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct PersonalRecordRow {
    /// Primary key.
    pub id: i64,
    /// Owning user.
    pub user_id: Option<i64>,
    /// Exercise name.
    pub exercise_name: String,
    /// Current weight.
    pub current_weight: Option<f64>,
    /// Target weight.
    pub target_weight: Option<f64>,
    /// Unit.
    pub unit: Option<String>,
}

/// Diet plan row (`DietPlanResponse`).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct DietPlanRow {
    /// Primary key.
    pub id: i64,
    /// Owning user.
    pub user_id: Option<i64>,
    /// Title.
    pub title: String,
    /// Active.
    pub is_active: Option<bool>,
    /// Sort order.
    pub sort_order: Option<i64>,
}

// ── Users (profile / auth / fitness-hub) ───────────────────────────────────

/// User row (raw columns; wire shape built by `user_wire`).
#[derive(Debug, Clone, FromRow)]
pub struct UserRecord {
    /// Primary key.
    pub id: i64,
    /// Name.
    pub name: String,
    /// Avatar.
    pub avatar: Option<String>,
    /// Avatar class.
    pub avatar_class: Option<String>,
    /// Level.
    pub current_level: Option<i64>,
    /// Streak.
    pub current_streak: Option<i64>,
    /// Total XP.
    pub total_xp: Option<i64>,
    /// Current weight.
    pub current_weight: Option<f64>,
    /// Initial weight.
    pub initial_weight: Option<f64>,
    /// Target weight.
    pub target_weight: Option<f64>,
    /// Membership status.
    pub membership_status: Option<String>,
    /// Next payment date.
    pub next_payment_date: Option<NaiveDate>,
    /// Username.
    pub username: Option<String>,
    /// Email.
    pub email: Option<String>,
    /// Password hash (never serialized).
    pub password_hash: Option<String>,
    /// Role.
    pub role: Option<String>,
    /// Admin flag.
    pub is_admin: Option<bool>,
    /// Institution binding.
    pub institution_id: Option<i64>,
    /// Program binding.
    pub program_id: Option<i64>,
    /// Created at.
    pub created_at: Option<String>,
    /// Prefs JSON (never serialized by UserResponse).
    pub prefs_json: Option<String>,
}

const USER_COLS: &str = "id, name, avatar, avatar_class, current_level, current_streak, total_xp, current_weight, initial_weight, target_weight, membership_status, next_payment_date, username, email, password_hash, role, is_admin, institution_id, program_id, created_at, prefs_json";

/// Build the `UserResponse` wire object with `exclude_none=True` semantics:
/// fields whose value is None are omitted entirely (Pydantic order = schema
/// field order, then id/created_at appended).
pub fn user_wire(u: &UserRecord) -> serde_json::Value {
    let mut m = serde_json::Map::new();
    let mut put = |k: &str, v: serde_json::Value| {
        if !v.is_null() {
            m.insert(k.to_string(), v);
        }
    };
    put("name", serde_json::json!(u.name));
    put("avatar", str_json(&u.avatar));
    put(
        "avatar_class",
        serde_json::json!(u
            .avatar_class
            .clone()
            .unwrap_or_else(|| "Wizard".to_string())),
    );
    put(
        "current_level",
        serde_json::json!(u.current_level.unwrap_or(1)),
    );
    put(
        "current_streak",
        serde_json::json!(u.current_streak.unwrap_or(0)),
    );
    put("total_xp", serde_json::json!(u.total_xp.unwrap_or(0)));
    put("current_weight", opt_f64_json(u.current_weight));
    put("initial_weight", opt_f64_json(u.initial_weight));
    put("target_weight", opt_f64_json(u.target_weight));
    put(
        "membership_status",
        serde_json::json!(u
            .membership_status
            .clone()
            .unwrap_or_else(|| "Active".to_string())),
    );
    put(
        "next_payment_date",
        u.next_payment_date
            .map(|d| serde_json::json!(d.format("%Y-%m-%d").to_string()))
            .unwrap_or(serde_json::Value::Null),
    );
    put("username", str_json(&u.username));
    put("email", str_json(&u.email));
    put(
        "role",
        serde_json::json!(u.role.clone().unwrap_or_else(|| "student".to_string())),
    );
    put("is_admin", serde_json::json!(u.is_admin.unwrap_or(false)));
    put("institution_id", opt_i64_json(u.institution_id));
    put("program_id", opt_i64_json(u.program_id));
    m.insert("id".into(), serde_json::json!(u.id));
    if let Some(c) = &u.created_at {
        m.insert("created_at".into(), serde_json::json!(fmt_pydantic_dt(c)));
    }
    serde_json::Value::Object(m)
}

fn str_json(v: &Option<String>) -> serde_json::Value {
    v.as_ref()
        .map(|s| serde_json::Value::String(s.clone()))
        .unwrap_or(serde_json::Value::Null)
}
fn opt_i64_json(v: Option<i64>) -> serde_json::Value {
    v.map_or(serde_json::Value::Null, |x| serde_json::json!(x))
}
fn opt_f64_json(v: Option<f64>) -> serde_json::Value {
    v.map_or(serde_json::Value::Null, |x| serde_json::json!(x))
}

// ── FSRS vendored port (py-fsrs SCHEDULER core, flashcards config) ─────────
// Mirrors backend/app/services/fsrs/scheduler.py with empty learning/
// relearning steps, fuzzing off, desired_retention 0.9, max_interval from
// KB_REVISION_MAX_INTERVAL (default 365). Only Review-state transitions are
// reachable with empty steps (Learning graduates immediately; Relearning
// unused) — implemented in full anyway for state fidelity.

/// FSRS-5 default parameters (21 weights).
pub const FSRS_DEFAULT_PARAMETERS: [f64; 21] = [
    0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835,
    0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
];

/// FSRS card state (Learning=1, Review=2, Relearning=3).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum FsrsState {
    /// Learning.
    Learning = 1,
    /// Review.
    Review = 2,
    /// Relearning.
    Relearning = 3,
}

impl FsrsState {
    fn from_int(v: i64) -> Self {
        match v {
            2 => Self::Review,
            3 => Self::Relearning,
            _ => Self::Learning,
        }
    }
}

/// Rating (Again=1, Hard=2, Good=3, Easy=4).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum FsrsRating {
    /// Again.
    Again = 1,
    /// Hard.
    Hard = 2,
    /// Good.
    Good = 3,
    /// Easy.
    Easy = 4,
}

impl FsrsRating {
    fn v(self) -> f64 {
        self as i32 as f64
    }
}

/// One FSRS review step (resulting card fields).
#[derive(Debug, Clone)]
pub struct FsrsOutcome {
    /// New state value.
    pub state: i64,
    /// New step (None in Review).
    pub step: Option<i64>,
    /// New stability.
    pub stability: f64,
    /// New difficulty.
    pub difficulty: f64,
    /// Next interval in whole days.
    pub interval_days: i64,
}

fn fsrs_clamp_difficulty(d: f64) -> f64 {
    d.clamp(1.0, 10.0)
}
fn fsrs_clamp_stability(s: f64) -> f64 {
    s.max(0.001)
}
fn fsrs_initial_stability(p: &[f64; 21], r: FsrsRating) -> f64 {
    fsrs_clamp_stability(p[(r as i32 - 1) as usize])
}
fn fsrs_initial_difficulty(p: &[f64; 21], r: FsrsRating, clamp: bool) -> f64 {
    let d = p[4] - (p[5] * (r.v() - 1.0)).exp() + 1.0;
    if clamp {
        fsrs_clamp_difficulty(d)
    } else {
        d
    }
}
fn fsrs_next_interval(p: &[f64; 21], stability: f64, max_interval: i64) -> i64 {
    let decay = -p[20];
    let factor = 0.9f64.powf(1.0 / decay) - 1.0;
    let retention = 0.9f64;
    let raw = (stability / factor) * (retention.powf(1.0 / decay) - 1.0);
    // Python round() ties-to-even; cast after.
    let next = raw.round_ties_even() as i64;
    next.max(1).min(max_interval.max(1))
}
fn fsrs_short_term_stability(p: &[f64; 21], stability: f64, r: FsrsRating) -> f64 {
    let mut increase = (p[17] * (r.v() - 3.0 + p[18])).exp() * stability.powf(-p[19]);
    if r != FsrsRating::Again {
        increase = increase.max(1.0);
    }
    fsrs_clamp_stability(stability * increase)
}
fn fsrs_next_difficulty(p: &[f64; 21], difficulty: f64, r: FsrsRating) -> f64 {
    let arg1 = fsrs_initial_difficulty(p, FsrsRating::Easy, false);
    let delta = -(p[6] * (r.v() - 3.0));
    let damped = (10.0 - difficulty) * delta / 9.0;
    let arg2 = difficulty + damped;
    let next = p[7] * arg1 + (1.0 - p[7]) * arg2;
    fsrs_clamp_difficulty(next)
}
fn fsrs_next_forget_stability(
    p: &[f64; 21],
    difficulty: f64,
    stability: f64,
    retrievability: f64,
) -> f64 {
    let long_term = p[11]
        * difficulty.powf(-p[12])
        * ((stability + 1.0).powf(p[13]) - 1.0)
        * ((1.0 - retrievability) * p[14]).exp();
    let short_term = stability / (p[17] * p[18]).exp();
    long_term.min(short_term)
}
fn fsrs_next_recall_stability(
    p: &[f64; 21],
    difficulty: f64,
    stability: f64,
    retrievability: f64,
    r: FsrsRating,
) -> f64 {
    let hard_penalty = if r == FsrsRating::Hard { p[15] } else { 1.0 };
    let easy_bonus = if r == FsrsRating::Easy { p[16] } else { 1.0 };
    stability
        * (1.0
            + (p[8]).exp()
                * (11.0 - difficulty)
                * stability.powf(-p[9])
                * (((1.0 - retrievability) * p[10]).exp() - 1.0)
                * hard_penalty
                * easy_bonus)
}

/// Review a card. `last_review` is always None on the flashcard path
/// (Python rehydrates with `last_review=None`), so `days_since` is None
/// and retrievability is 0 — the two branches Python actually takes.
pub fn fsrs_review(
    state_in: Option<i64>,
    step_in: Option<i64>,
    stability_in: Option<f64>,
    difficulty_in: Option<f64>,
    rating: FsrsRating,
    max_interval: i64,
) -> FsrsOutcome {
    let p = &FSRS_DEFAULT_PARAMETERS;
    let mut state = state_in.map_or(FsrsState::Learning, FsrsState::from_int);
    // Card.__init__: Learning + step None -> step 0.
    let mut step = if state == FsrsState::Learning && step_in.is_none() {
        Some(0)
    } else {
        step_in
    };
    let mut stability = stability_in;
    let mut difficulty = difficulty_in;
    // days_since_last_review is None (last_review=None always here)
    match state {
        FsrsState::Learning => {
            if stability.is_none() || difficulty.is_none() {
                // Python asserts step is not None; srs.card_from_state keeps
                // step as stored (may be None for never-reviewed cards whose
                // state column is NULL -> State.Learning, step column NULL).
                // Card() then defaults step=0 for Learning. Mirror that.
                if step.is_none() {
                    step = Some(0);
                }
                stability = Some(fsrs_initial_stability(p, rating));
                difficulty = Some(fsrs_initial_difficulty(p, rating, true));
            } else {
                // days_since None -> else branch (next_stability, R=0)
                let s = stability.unwrap();
                let d = difficulty.unwrap();
                stability = Some(fsrs_clamp_stability(fsrs_next_stability(
                    p, d, s, 0.0, rating,
                )));
                difficulty = Some(fsrs_next_difficulty(p, d, rating));
            }
            // empty steps -> graduate to Review
            state = FsrsState::Review;
            step = None;
        }
        FsrsState::Review => {
            let s = stability.expect("review state has stability");
            let d = difficulty.expect("review state has difficulty");
            // days_since None -> else branch
            stability = Some(fsrs_clamp_stability(fsrs_next_stability(
                p, d, s, 0.0, rating,
            )));
            difficulty = Some(fsrs_next_difficulty(p, d, rating));
            // Again with empty relearning steps stays Review
        }
        FsrsState::Relearning => {
            let s = stability.expect("relearning has stability");
            let d = difficulty.expect("relearning has difficulty");
            stability = Some(fsrs_clamp_stability(fsrs_next_stability(
                p, d, s, 0.0, rating,
            )));
            difficulty = Some(fsrs_next_difficulty(p, d, rating));
            state = FsrsState::Review;
            step = None;
        }
    }
    let s = stability.unwrap();
    FsrsOutcome {
        state: state as i64,
        step,
        stability: s,
        difficulty: difficulty.unwrap(),
        interval_days: fsrs_next_interval(p, s, max_interval),
    }
}

fn fsrs_next_stability(
    p: &[f64; 21],
    difficulty: f64,
    stability: f64,
    retrievability: f64,
    r: FsrsRating,
) -> f64 {
    if r == FsrsRating::Again {
        fsrs_next_forget_stability(p, difficulty, stability, retrievability)
    } else {
        fsrs_next_recall_stability(p, difficulty, stability, retrievability, r)
    }
}

/// Map review grade 0-5 to FSRS rating (clamped like Python).
pub fn grade_to_rating(grade: i64) -> FsrsRating {
    match grade.clamp(0, 5) {
        0 | 1 => FsrsRating::Again,
        2 => FsrsRating::Hard,
        3 => FsrsRating::Good,
        _ => FsrsRating::Easy,
    }
}

// ── Repository (ProductivityExt WB3 methods) ───────────────────────────────

/// Shared wallet credit used by quests/missions/characters/rewards paths.
async fn credit_wallet_xp(
    pool: &sqlx::SqlitePool,
    user_id: i64,
    delta: i64,
    level_up_char: bool,
) -> Result<(), ApiError> {
    let char_xp: Option<(i64, Option<i64>)> =
        sqlx::query_as("SELECT xp, level FROM characters WHERE user_id = ? ORDER BY id LIMIT 1")
            .bind(user_id)
            .fetch_optional(pool)
            .await
            .map_err(cortex_database::db_err)?;
    if let Some((xp, level)) = char_xp {
        let new_xp = xp + delta;
        let new_level = level.unwrap_or(1).max(new_xp.div_euclid(1000) + 1);
        let _ = level_up_char;
        // Python updates the .first() character row; SQLite has no
        // UPDATE..ORDER BY, so resolve that id first.
        let char_id: Option<(i64,)> =
            sqlx::query_as("SELECT id FROM characters WHERE user_id = ? ORDER BY id LIMIT 1")
                .bind(user_id)
                .fetch_optional(pool)
                .await
                .map_err(cortex_database::db_err)?;
        if let Some((cid,)) = char_id {
            sqlx::query("UPDATE characters SET xp = ?, level = ?, updated_at = ? WHERE id = ?")
                .bind(new_xp)
                .bind(new_level)
                .bind(now_local_storage())
                .bind(cid)
                .execute(pool)
                .await
                .map_err(cortex_database::db_err)?;
        }
    }
    sqlx::query("UPDATE users SET total_xp = COALESCE(total_xp, 0) + ? WHERE id = ?")
        .bind(delta)
        .bind(user_id)
        .execute(pool)
        .await
        .map_err(cortex_database::db_err)?;
    Ok(())
}

impl<'p> ProductivityExt<'p> {
    /// First user row (`db.query(User).order_by(User.id).first()`), if any.
    pub async fn first_user(&self) -> Result<Option<UserRecord>, ApiError> {
        let sql = format!("SELECT {USER_COLS} FROM users ORDER BY id LIMIT 1");
        sqlx::query_as::<_, UserRecord>(&sql)
            .fetch_optional(self.pool)
            .await
            .map_err(cortex_database::db_err)
    }

    /// Owner user (`current_user`: first row, self-healing insert).
    pub async fn owner_user(&self) -> Result<UserRecord, ApiError> {
        if let Some(u) = self.first_user().await? {
            return Ok(u);
        }
        sqlx::query("INSERT INTO users (name) VALUES ('Owner')")
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        self.first_user()
            .await?
            .ok_or_else(|| ApiError::Database("owner insert lost".to_string()))
    }

    /// User by id.
    pub async fn user_by_id(&self, id: i64) -> Result<Option<UserRecord>, ApiError> {
        let sql = format!("SELECT {USER_COLS} FROM users WHERE id = ? LIMIT 1");
        sqlx::query_as::<_, UserRecord>(&sql)
            .bind(id)
            .fetch_optional(self.pool)
            .await
            .map_err(cortex_database::db_err)
    }

    // ── Characters ───────────────────────────────────────────────────────

    /// `GET /api/characters/{user_id}` — first row for user (scan order).
    pub async fn get_character_by_user(&self, user_id: i64) -> Result<CharacterRow, ApiError> {
        let sql = format!(
            "SELECT {CHARACTER_COLS} FROM characters WHERE user_id = ? ORDER BY id LIMIT 1"
        );
        sqlx::query_as::<_, CharacterRow>(&sql)
            .bind(user_id)
            .fetch_optional(self.pool)
            .await
            .map_err(cortex_database::db_err)?
            .ok_or_else(|| ApiError::NotFound("Character not found".to_string()))
    }

    /// `POST /api/characters` (schema defaults applied by handler).
    pub async fn create_character(
        &self,
        user_id: i64,
        name: &str,
        class_name: Option<String>,
        level: i64,
        xp: i64,
        strength: i64,
        agility: i64,
        intelligence: i64,
        endurance: i64,
        current_quests: i64,
    ) -> Result<CharacterRow, ApiError> {
        let res = sqlx::query(
            "INSERT INTO characters (user_id, name, class_name, level, xp, strength, agility, intelligence, endurance, current_quests) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(user_id)
        .bind(name)
        .bind(class_name)
        .bind(level)
        .bind(xp)
        .bind(strength)
        .bind(agility)
        .bind(intelligence)
        .bind(endurance)
        .bind(current_quests)
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let id = res.last_insert_rowid();
        fetch_one_row(
            self.pool,
            &format!("SELECT {CHARACTER_COLS} FROM characters WHERE id = ?"),
            id,
        )
        .await
    }

    /// Partial character update (exclude_unset fields only, in schema order).
    pub async fn update_character_partial(
        &self,
        user_id: i64,
        fields: &[(String, serde_json::Value)],
    ) -> Result<CharacterRow, ApiError> {
        let row = self.get_character_by_user(user_id).await?;
        if !fields.is_empty() {
            let mut sets = Vec::with_capacity(fields.len() + 1);
            for (col, _) in fields {
                sets.push(format!("{col} = ?"));
            }
            sets.push("updated_at = ?".to_string());
            let sql = format!("UPDATE characters SET {} WHERE id = ?", sets.join(", "));
            let mut q = sqlx::query(&sql);
            for (_, v) in fields {
                q = bind_json(q, v);
            }
            q = q.bind(now_local_storage()).bind(row.id);
            q.execute(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        }
        fetch_one_row(
            self.pool,
            &format!("SELECT {CHARACTER_COLS} FROM characters WHERE id = ?"),
            row.id,
        )
        .await
    }

    /// `POST /api/characters/{user_id}/xp` — char + user wallet, level-up only.
    pub async fn add_character_xp(
        &self,
        user_id: i64,
        amount: i64,
    ) -> Result<CharacterRow, ApiError> {
        let row = self.get_character_by_user(user_id).await?;
        let new_xp = row.xp.unwrap_or(0) + amount;
        let new_level = row.level.unwrap_or(1).max(new_xp.div_euclid(1000) + 1);
        sqlx::query("UPDATE characters SET xp = ?, level = ?, updated_at = ? WHERE id = ?")
            .bind(new_xp)
            .bind(new_level)
            .bind(now_local_storage())
            .bind(row.id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        sqlx::query("UPDATE users SET total_xp = COALESCE(total_xp, 0) + ? WHERE id = ?")
            .bind(amount)
            .bind(user_id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        fetch_one_row(
            self.pool,
            &format!("SELECT {CHARACTER_COLS} FROM characters WHERE id = ?"),
            row.id,
        )
        .await
    }

    // ── Daily quests ─────────────────────────────────────────────────────

    /// `GET /api/daily-quests` — today's Daily quests, seeded when empty.
    pub async fn daily_quests(&self, owner_id: i64) -> Result<Vec<QuestRow>, ApiError> {
        let today = Local::now().date_naive();
        let existing: Vec<QuestRow> = sqlx::query_as(&format!(
            "SELECT {QUEST_COLS} FROM quests WHERE due_date = ? AND category IN ('Daily')"
        ))
        .bind(today)
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        if !existing.is_empty() {
            return Ok(existing);
        }
        let defaults: [(&str, &str, i64); 3] = [
            ("Morning Review", "Review yesterday's progress", 30),
            (
                "Complete 3 Tasks",
                "Finish at least 3 tasks from your todo list",
                50,
            ),
            (
                "30 Min Focus Session",
                "Complete one uninterrupted focus session",
                40,
            ),
        ];
        let mut created = Vec::new();
        for (title, desc, xp) in defaults {
            let res = sqlx::query(
                "INSERT INTO quests (user_id, title, description, xp_reward, status, due_date, category, priority, time_estimate) VALUES (?, ?, ?, ?, 'Not started', ?, 'Daily', 'Medium', 30)",
            )
            .bind(owner_id)
            .bind(title)
            .bind(desc)
            .bind(xp)
            .bind(today)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
            created.push(
                fetch_one_row(
                    self.pool,
                    &format!("SELECT {QUEST_COLS} FROM quests WHERE id = ?"),
                    res.last_insert_rowid(),
                )
                .await?,
            );
        }
        Ok(created)
    }

    // ── Quests ───────────────────────────────────────────────────────────

    /// `GET /api/quests` with optional status/priority/category filters.
    pub async fn list_quests(
        &self,
        status: Option<&str>,
        priority: Option<&str>,
        category: Option<&str>,
    ) -> Result<Vec<QuestRow>, ApiError> {
        let mut sql = format!("SELECT {QUEST_COLS} FROM quests");
        let mut conds: Vec<&str> = Vec::new();
        if status.is_some() {
            conds.push("status = ?");
        }
        if priority.is_some() {
            conds.push("priority = ?");
        }
        if category.is_some() {
            conds.push("category = ?");
        }
        if !conds.is_empty() {
            sql.push_str(&format!(" WHERE {}", conds.join(" AND ")));
        }
        let mut q = sqlx::query_as::<_, QuestRow>(&sql);
        if let Some(s) = status {
            q = q.bind(s);
        }
        if let Some(p) = priority {
            q = q.bind(p);
        }
        if let Some(c) = category {
            q = q.bind(c);
        }
        q.fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)
    }

    /// `POST /api/quests` (full Create payload).
    pub async fn create_quest(&self, d: &serde_json::Value) -> Result<QuestRow, ApiError> {
        let g_i = |k: &str| d.get(k).and_then(serde_json::Value::as_i64);
        let g_s = |k: &str| {
            d.get(k)
                .and_then(serde_json::Value::as_str)
                .map(ToString::to_string)
        };
        let due = g_s("due_date");
        let res = sqlx::query(
            "INSERT INTO quests (user_id, title, description, xp_reward, status, due_date, category, priority, time_estimate) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(g_i("user_id"))
        .bind(d.get("title").and_then(serde_json::Value::as_str))
        .bind(g_s("description"))
        .bind(g_i("xp_reward").unwrap_or(50))
        .bind(g_s("status").unwrap_or_else(|| "Not started".into()))
        .bind(due)
        .bind(g_s("category"))
        .bind(g_s("priority").unwrap_or_else(|| "Medium".into()))
        .bind(g_i("time_estimate"))
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        fetch_one_row(
            self.pool,
            &format!("SELECT {QUEST_COLS} FROM quests WHERE id = ?"),
            res.last_insert_rowid(),
        )
        .await
    }

    /// `PUT /api/quests/{id}` — FULL replace via QuestCreate (defaults applied).
    pub async fn update_quest_full(
        &self,
        id: i64,
        d: &serde_json::Value,
    ) -> Result<QuestRow, ApiError> {
        if !exists_id(self.pool, "quests", id).await? {
            return Err(ApiError::NotFound("Quest not found".into()));
        }
        let g_i = |k: &str| d.get(k).and_then(serde_json::Value::as_i64);
        let g_s = |k: &str| {
            d.get(k)
                .and_then(serde_json::Value::as_str)
                .map(ToString::to_string)
        };
        sqlx::query(
            "UPDATE quests SET user_id = ?, title = ?, description = ?, xp_reward = ?, status = ?, due_date = ?, category = ?, priority = ?, time_estimate = ?, updated_at = ? WHERE id = ?",
        )
        .bind(g_i("user_id"))
        .bind(d.get("title").and_then(serde_json::Value::as_str))
        .bind(g_s("description"))
        .bind(g_i("xp_reward").unwrap_or(50))
        .bind(g_s("status").unwrap_or_else(|| "Not started".into()))
        .bind(g_s("due_date"))
        .bind(g_s("category"))
        .bind(g_s("priority").unwrap_or_else(|| "Medium".into()))
        .bind(g_i("time_estimate"))
        .bind(now_local_storage())
        .bind(id)
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        fetch_one_row(
            self.pool,
            &format!("SELECT {QUEST_COLS} FROM quests WHERE id = ?"),
            id,
        )
        .await
    }

    /// `POST /api/quests/{id}/complete` — status + wallet + streak.
    pub async fn complete_quest(&self, id: i64) -> Result<QuestRow, ApiError> {
        let quest: QuestRow =
            sqlx::query_as(&format!("SELECT {QUEST_COLS} FROM quests WHERE id = ?"))
                .bind(id)
                .fetch_optional(self.pool)
                .await
                .map_err(cortex_database::db_err)?
                .ok_or_else(|| ApiError::NotFound("Quest not found".into()))?;
        let reward = quest.xp_reward.unwrap_or(0);
        let uid = quest.user_id;
        sqlx::query("UPDATE quests SET status = 'Completed', updated_at = ? WHERE id = ?")
            .bind(now_local_storage())
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        if let Some(user_id) = uid {
            credit_wallet_xp(self.pool, user_id, reward, true).await?;
            // streak: 1 if last other Completed quest >1 day ago or none, else +1
            let last: Option<(Option<String>,)> = sqlx::query_as(
                "SELECT updated_at FROM quests WHERE user_id = ? AND status = 'Completed' AND id != ? ORDER BY updated_at DESC LIMIT 1",
            )
            .bind(user_id)
            .bind(id)
            .fetch_optional(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
            let today = Local::now().date_naive();
            let last_date = last
                .and_then(|(s,)| s)
                .and_then(|s| parse_stored_dt(&s))
                .map(|dt| dt.date());
            let reset = match last_date {
                None => true,
                Some(d) => (today - d).num_days() > 1,
            };
            if reset {
                sqlx::query("UPDATE users SET current_streak = 1 WHERE id = ?")
                    .bind(user_id)
                    .execute(self.pool)
                    .await
                    .map_err(cortex_database::db_err)?;
            } else {
                sqlx::query("UPDATE users SET current_streak = COALESCE(current_streak, 0) + 1 WHERE id = ?")
                    .bind(user_id)
                    .execute(self.pool)
                    .await
                    .map_err(cortex_database::db_err)?;
            }
        }
        fetch_one_row(
            self.pool,
            &format!("SELECT {QUEST_COLS} FROM quests WHERE id = ?"),
            id,
        )
        .await
    }

    /// `DELETE /api/quests/{id}`.
    pub async fn delete_quest(&self, id: i64) -> Result<(), ApiError> {
        if !exists_id(self.pool, "quests", id).await? {
            return Err(ApiError::NotFound("Quest not found".into()));
        }
        sqlx::query("DELETE FROM quests WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// `GET /api/quests/{quest_id}/tasks` (no 404 for missing quest).
    pub async fn list_quest_tasks(&self, quest_id: i64) -> Result<Vec<QuestTaskRow>, ApiError> {
        sqlx::query_as("SELECT id, quest_id, title, completed FROM quest_tasks WHERE quest_id = ?")
            .bind(quest_id)
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)
    }

    /// `POST /api/quest-tasks`.
    pub async fn create_quest_task(&self, d: &serde_json::Value) -> Result<QuestTaskRow, ApiError> {
        let res =
            sqlx::query("INSERT INTO quest_tasks (quest_id, title, completed) VALUES (?, ?, ?)")
                .bind(d.get("quest_id").and_then(serde_json::Value::as_i64))
                .bind(d.get("title").and_then(serde_json::Value::as_str))
                .bind(
                    d.get("completed")
                        .and_then(serde_json::Value::as_bool)
                        .unwrap_or(false),
                )
                .execute(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        fetch_one_row(
            self.pool,
            "SELECT id, quest_id, title, completed FROM quest_tasks WHERE id = ?",
            res.last_insert_rowid(),
        )
        .await
    }

    /// `PUT /api/quest-tasks/{id}` — FULL replace via QuestTaskCreate.
    pub async fn update_quest_task_full(
        &self,
        id: i64,
        d: &serde_json::Value,
    ) -> Result<QuestTaskRow, ApiError> {
        if !exists_id(self.pool, "quest_tasks", id).await? {
            return Err(ApiError::NotFound("Quest task not found".into()));
        }
        sqlx::query("UPDATE quest_tasks SET quest_id = ?, title = ?, completed = ? WHERE id = ?")
            .bind(d.get("quest_id").and_then(serde_json::Value::as_i64))
            .bind(d.get("title").and_then(serde_json::Value::as_str))
            .bind(
                d.get("completed")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false),
            )
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        fetch_one_row(
            self.pool,
            "SELECT id, quest_id, title, completed FROM quest_tasks WHERE id = ?",
            id,
        )
        .await
    }

    /// `DELETE /api/quest-tasks/{id}`.
    pub async fn delete_quest_task(&self, id: i64) -> Result<(), ApiError> {
        if !exists_id(self.pool, "quest_tasks", id).await? {
            return Err(ApiError::NotFound("Quest task not found".into()));
        }
        sqlx::query("DELETE FROM quest_tasks WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    // ── Missions ─────────────────────────────────────────────────────────

    /// `GET /api/missions` with optional status/priority filters.
    pub async fn list_missions(
        &self,
        status: Option<&str>,
        priority: Option<&str>,
    ) -> Result<Vec<MissionRow>, ApiError> {
        let mut sql = format!("SELECT {MISSION_COLS} FROM missions");
        let mut conds: Vec<&str> = Vec::new();
        if status.is_some() {
            conds.push("status = ?");
        }
        if priority.is_some() {
            conds.push("priority = ?");
        }
        if !conds.is_empty() {
            sql.push_str(&format!(" WHERE {}", conds.join(" AND ")));
        }
        let mut q = sqlx::query_as::<_, MissionRow>(&sql);
        if let Some(s) = status {
            q = q.bind(s);
        }
        if let Some(p) = priority {
            q = q.bind(p);
        }
        q.fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)
    }

    /// `POST /api/missions` (MissionCreate defaults).
    pub async fn create_mission(&self, d: &serde_json::Value) -> Result<MissionRow, ApiError> {
        let g_i = |k: &str| d.get(k).and_then(serde_json::Value::as_i64);
        let g_s = |k: &str| {
            d.get(k)
                .and_then(serde_json::Value::as_str)
                .map(ToString::to_string)
        };
        let res = sqlx::query(
            "INSERT INTO missions (user_id, title, description, mission_type, priority, status, due_date, xp_reward, linked_quests) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(g_i("user_id"))
        .bind(d.get("title").and_then(serde_json::Value::as_str))
        .bind(g_s("description"))
        .bind(g_s("mission_type"))
        .bind(g_s("priority").unwrap_or_else(|| "Medium".into()))
        .bind(g_s("status").unwrap_or_else(|| "Not started".into()))
        .bind(g_s("due_date"))
        .bind(g_i("xp_reward").unwrap_or(100))
        .bind(g_s("linked_quests"))
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        fetch_one_row(
            self.pool,
            &format!("SELECT {MISSION_COLS} FROM missions WHERE id = ?"),
            res.last_insert_rowid(),
        )
        .await
    }

    /// `PUT /api/missions/{id}` — partial (MissionUpdate, exclude_unset).
    pub async fn update_mission_partial(
        &self,
        id: i64,
        fields: &[(String, serde_json::Value)],
    ) -> Result<MissionRow, ApiError> {
        if !exists_id(self.pool, "missions", id).await? {
            return Err(ApiError::NotFound("Mission not found".into()));
        }
        if !fields.is_empty() {
            let mut sets: Vec<String> = fields.iter().map(|(c, _)| format!("{c} = ?")).collect();
            sets.push("updated_at = ?".into());
            let sql = format!("UPDATE missions SET {} WHERE id = ?", sets.join(", "));
            let mut q = sqlx::query(&sql);
            for (_, v) in fields {
                q = bind_json(q, v);
            }
            q = q.bind(now_local_storage()).bind(id);
            q.execute(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        }
        fetch_one_row(
            self.pool,
            &format!("SELECT {MISSION_COLS} FROM missions WHERE id = ?"),
            id,
        )
        .await
    }

    /// `DELETE /api/missions/{id}`.
    pub async fn delete_mission(&self, id: i64) -> Result<(), ApiError> {
        if !exists_id(self.pool, "missions", id).await? {
            return Err(ApiError::NotFound("Mission not found".into()));
        }
        sqlx::query("DELETE FROM missions WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// `POST /api/missions/{id}/complete` — status + wallet credit (no streak).
    pub async fn complete_mission(&self, id: i64) -> Result<MissionRow, ApiError> {
        let mission: MissionRow =
            sqlx::query_as(&format!("SELECT {MISSION_COLS} FROM missions WHERE id = ?"))
                .bind(id)
                .fetch_optional(self.pool)
                .await
                .map_err(cortex_database::db_err)?
                .ok_or_else(|| ApiError::NotFound("Mission not found".into()))?;
        sqlx::query("UPDATE missions SET status = 'Completed', updated_at = ? WHERE id = ?")
            .bind(now_local_storage())
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        credit_wallet_xp(
            self.pool,
            mission.user_id,
            mission.xp_reward.unwrap_or(0),
            true,
        )
        .await?;
        fetch_one_row(
            self.pool,
            &format!("SELECT {MISSION_COLS} FROM missions WHERE id = ?"),
            id,
        )
        .await
    }

    /// `GET /api/missions/{id}/linked` — resolve comma ids (digits only, stripped).
    pub async fn mission_linked_quests(&self, id: i64) -> Result<Vec<QuestRow>, ApiError> {
        let mission: MissionRow =
            sqlx::query_as(&format!("SELECT {MISSION_COLS} FROM missions WHERE id = ?"))
                .bind(id)
                .fetch_optional(self.pool)
                .await
                .map_err(cortex_database::db_err)?
                .ok_or_else(|| ApiError::NotFound("Mission not found".into()))?;
        let Some(linked) = mission.linked_quests.as_deref() else {
            return Ok(Vec::new());
        };
        if linked.is_empty() {
            return Ok(Vec::new());
        }
        let ids: Vec<i64> = linked
            .split(',')
            .filter_map(|x| {
                let t = x.trim();
                if !t.is_empty() && t.bytes().all(|b| b.is_ascii_digit()) {
                    t.parse::<i64>().ok()
                } else {
                    None
                }
            })
            .collect();
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(", ");
        let sql = format!("SELECT {QUEST_COLS} FROM quests WHERE id IN ({placeholders})");
        let mut q = sqlx::query_as::<_, QuestRow>(&sql);
        for i in &ids {
            q = q.bind(*i);
        }
        q.fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)
    }

    /// `GET /api/missions/{mission_id}/tasks`.
    pub async fn list_mission_tasks(
        &self,
        mission_id: i64,
    ) -> Result<Vec<MissionTaskRow>, ApiError> {
        sqlx::query_as(&format!(
            "SELECT {MISSION_TASK_COLS} FROM mission_tasks WHERE mission_id = ?"
        ))
        .bind(mission_id)
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)
    }

    /// `POST /api/missions/{mission_id}/tasks` — path mission_id wins.
    pub async fn create_mission_task(
        &self,
        mission_id: i64,
        d: &serde_json::Value,
    ) -> Result<MissionTaskRow, ApiError> {
        let res = sqlx::query(
            "INSERT INTO mission_tasks (mission_id, title, completed, sort_order) VALUES (?, ?, ?, ?)",
        )
        .bind(mission_id)
        .bind(d.get("title").and_then(serde_json::Value::as_str))
        .bind(d.get("completed").and_then(serde_json::Value::as_bool).unwrap_or(false))
        .bind(d.get("sort_order").and_then(serde_json::Value::as_i64).unwrap_or(0))
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        fetch_one_row(
            self.pool,
            &format!("SELECT {MISSION_TASK_COLS} FROM mission_tasks WHERE id = ?"),
            res.last_insert_rowid(),
        )
        .await
    }

    /// `PUT /api/mission-tasks/{id}` — partial (MissionTaskUpdate).
    pub async fn update_mission_task_partial(
        &self,
        id: i64,
        fields: &[(String, serde_json::Value)],
    ) -> Result<MissionTaskRow, ApiError> {
        if !exists_id(self.pool, "mission_tasks", id).await? {
            return Err(ApiError::NotFound("Mission task not found".into()));
        }
        if !fields.is_empty() {
            let sets: Vec<String> = fields.iter().map(|(c, _)| format!("{c} = ?")).collect();
            let sql = format!("UPDATE mission_tasks SET {} WHERE id = ?", sets.join(", "));
            let mut q = sqlx::query(&sql);
            for (_, v) in fields {
                q = bind_json(q, v);
            }
            q = q.bind(id);
            q.execute(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        }
        fetch_one_row(
            self.pool,
            &format!("SELECT {MISSION_TASK_COLS} FROM mission_tasks WHERE id = ?"),
            id,
        )
        .await
    }

    /// `DELETE /api/mission-tasks/{id}`.
    pub async fn delete_mission_task(&self, id: i64) -> Result<(), ApiError> {
        if !exists_id(self.pool, "mission_tasks", id).await? {
            return Err(ApiError::NotFound("Mission task not found".into()));
        }
        sqlx::query("DELETE FROM mission_tasks WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    // ── Rewards ──────────────────────────────────────────────────────────

    /// `GET /api/rewards` with optional availability filter.
    pub async fn list_rewards(&self, available: Option<bool>) -> Result<Vec<RewardRow>, ApiError> {
        match available {
            Some(av) => sqlx::query_as(&format!(
                "SELECT {REWARD_COLS} FROM rewards WHERE is_available = ?"
            ))
            .bind(av)
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err),
            None => sqlx::query_as(&format!("SELECT {REWARD_COLS} FROM rewards"))
                .fetch_all(self.pool)
                .await
                .map_err(cortex_database::db_err),
        }
    }

    /// `GET /api/rewards/claimed`.
    pub async fn list_claimed_rewards(&self) -> Result<Vec<RewardRow>, ApiError> {
        sqlx::query_as(&format!(
            "SELECT {REWARD_COLS} FROM rewards WHERE claimed_date IS NOT NULL"
        ))
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)
    }

    /// `POST /api/rewards`.
    pub async fn create_reward(&self, d: &serde_json::Value) -> Result<RewardRow, ApiError> {
        let g_s = |k: &str| {
            d.get(k)
                .and_then(serde_json::Value::as_str)
                .map(ToString::to_string)
        };
        let res = sqlx::query(
            "INSERT INTO rewards (user_id, title, description, xp_cost, image_url, category, is_available) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(d.get("user_id").and_then(serde_json::Value::as_i64))
        .bind(d.get("title").and_then(serde_json::Value::as_str))
        .bind(g_s("description"))
        .bind(d.get("xp_cost").and_then(serde_json::Value::as_i64))
        .bind(g_s("image_url"))
        .bind(g_s("category"))
        .bind(d.get("is_available").and_then(serde_json::Value::as_bool).unwrap_or(true))
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        fetch_one_row(
            self.pool,
            &format!("SELECT {REWARD_COLS} FROM rewards WHERE id = ?"),
            res.last_insert_rowid(),
        )
        .await
    }

    /// `PUT /api/rewards/{id}` — partial (RewardUpdate).
    pub async fn update_reward_partial(
        &self,
        id: i64,
        fields: &[(String, serde_json::Value)],
    ) -> Result<RewardRow, ApiError> {
        if !exists_id(self.pool, "rewards", id).await? {
            return Err(ApiError::NotFound("Reward not found".into()));
        }
        if !fields.is_empty() {
            let sets: Vec<String> = fields.iter().map(|(c, _)| format!("{c} = ?")).collect();
            let sql = format!("UPDATE rewards SET {} WHERE id = ?", sets.join(", "));
            let mut q = sqlx::query(&sql);
            for (_, v) in fields {
                q = bind_json(q, v);
            }
            q = q.bind(id);
            q.execute(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        }
        fetch_one_row(
            self.pool,
            &format!("SELECT {REWARD_COLS} FROM rewards WHERE id = ?"),
            id,
        )
        .await
    }

    /// `DELETE /api/rewards/{id}`.
    pub async fn delete_reward(&self, id: i64) -> Result<(), ApiError> {
        if !exists_id(self.pool, "rewards", id).await? {
            return Err(ApiError::NotFound("Reward not found".into()));
        }
        sqlx::query("DELETE FROM rewards WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// `POST /api/rewards/{id}/claim?user_id=` — shared-wallet deduction.
    /// Returns the ClaimRewardResponse fields (id must exist - handler maps errors).
    pub async fn claim_reward(
        &self,
        reward_id: i64,
        user_id: i64,
    ) -> Result<ClaimOutcome, ApiError> {
        let reward: RewardRow =
            sqlx::query_as(&format!("SELECT {REWARD_COLS} FROM rewards WHERE id = ?"))
                .bind(reward_id)
                .fetch_optional(self.pool)
                .await
                .map_err(cortex_database::db_err)?
                .ok_or_else(|| ApiError::NotFound("Reward not found".into()))?;
        if reward.claimed_date.is_some() {
            return Err(ApiError::Validation("Reward already claimed".into()));
        }
        let char: (i64, i64) = sqlx::query_as(
            "SELECT id, COALESCE(xp, 0) FROM characters WHERE user_id = ? ORDER BY id LIMIT 1",
        )
        .bind(user_id)
        .fetch_optional(self.pool)
        .await
        .map_err(cortex_database::db_err)?
        .ok_or_else(|| ApiError::NotFound("Character not found".into()))?;
        let cost = reward.xp_cost.unwrap_or(0);
        if char.1 < cost {
            return Err(ApiError::Validation(format!(
                "Not enough XP. Need {cost}, have {}",
                char.1
            )));
        }
        sqlx::query("UPDATE characters SET xp = xp - ?, updated_at = ? WHERE id = ?")
            .bind(cost)
            .bind(now_local_storage())
            .bind(char.0)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        sqlx::query("UPDATE users SET total_xp = MAX(COALESCE(total_xp, 0) - ?, 0) WHERE id = ?")
            .bind(cost)
            .bind(user_id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        let claimed_at = now_local_storage();
        sqlx::query("UPDATE rewards SET claimed_date = ?, is_available = 0 WHERE id = ?")
            .bind(&claimed_at)
            .bind(reward_id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(ClaimOutcome {
            reward_id,
            title: reward.title,
            xp_cost: cost,
            xp_remaining: char.1 - cost,
            claimed_at,
        })
    }

    // ── Life areas ───────────────────────────────────────────────────────

    /// `GET /api/life-areas`.
    pub async fn list_life_areas(&self) -> Result<Vec<LifeAreaRow>, ApiError> {
        sqlx::query_as(&format!("SELECT {LIFE_AREA_COLS} FROM life_areas"))
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)
    }

    /// `POST /api/life-areas`.
    pub async fn create_life_area(&self, d: &serde_json::Value) -> Result<LifeAreaRow, ApiError> {
        let g_i = |k: &str| d.get(k).and_then(serde_json::Value::as_i64);
        let g_f = |k: &str| d.get(k).and_then(serde_json::Value::as_f64);
        let g_s = |k: &str| {
            d.get(k)
                .and_then(serde_json::Value::as_str)
                .map(ToString::to_string)
        };
        let res = sqlx::query(
            "INSERT INTO life_areas (user_id, name, satisfaction_score, goal, target_days, status, description, image_url, progress_percent, sort_order, total_xp_earned) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(g_i("user_id"))
        .bind(d.get("name").and_then(serde_json::Value::as_str))
        .bind(g_i("satisfaction_score").unwrap_or(5))
        .bind(g_s("goal"))
        .bind(g_i("target_days"))
        .bind(g_s("status").unwrap_or_else(|| "In progress".into()))
        .bind(g_s("description"))
        .bind(g_s("image_url"))
        .bind(g_f("progress_percent").unwrap_or(0.0))
        .bind(g_i("sort_order").unwrap_or(0))
        .bind(g_i("total_xp_earned").unwrap_or(0))
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        fetch_one_row(
            self.pool,
            &format!("SELECT {LIFE_AREA_COLS} FROM life_areas WHERE id = ?"),
            res.last_insert_rowid(),
        )
        .await
    }

    /// `PUT /api/life-areas/{id}` — partial (LifeAreaUpdate).
    pub async fn update_life_area_partial(
        &self,
        id: i64,
        fields: &[(String, serde_json::Value)],
    ) -> Result<LifeAreaRow, ApiError> {
        if !exists_id(self.pool, "life_areas", id).await? {
            return Err(ApiError::NotFound("Life area not found".into()));
        }
        if !fields.is_empty() {
            let mut sets: Vec<String> = fields.iter().map(|(c, _)| format!("{c} = ?")).collect();
            sets.push("updated_at = ?".into());
            let sql = format!("UPDATE life_areas SET {} WHERE id = ?", sets.join(", "));
            let mut q = sqlx::query(&sql);
            for (_, v) in fields {
                q = bind_json(q, v);
            }
            q = q.bind(now_local_storage()).bind(id);
            q.execute(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        }
        fetch_one_row(
            self.pool,
            &format!("SELECT {LIFE_AREA_COLS} FROM life_areas WHERE id = ?"),
            id,
        )
        .await
    }

    /// `DELETE /api/life-areas/{id}`.
    pub async fn delete_life_area(&self, id: i64) -> Result<(), ApiError> {
        if !exists_id(self.pool, "life_areas", id).await? {
            return Err(ApiError::NotFound("Life area not found".into()));
        }
        sqlx::query("DELETE FROM life_areas WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// `GET /api/life-areas/{id}/goals` — title contains area name (case-insensitive).
    pub async fn life_area_goals(&self, id: i64) -> Result<Vec<GoalRow>, ApiError> {
        let area: LifeAreaRow = sqlx::query_as(&format!(
            "SELECT {LIFE_AREA_COLS} FROM life_areas WHERE id = ?"
        ))
        .bind(id)
        .fetch_optional(self.pool)
        .await
        .map_err(cortex_database::db_err)?
        .ok_or_else(|| ApiError::NotFound("Life area not found".into()))?;
        let key = area.name.to_lowercase();
        let goals: Vec<GoalRow> = sqlx::query_as(
            "SELECT id, title, quarter, progress_percentage, year, habit_id, target_date, is_completed, subject_id, roadmap_id, user_id FROM goals",
        )
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        Ok(goals
            .into_iter()
            .filter(|g| g.title.to_lowercase().contains(&key))
            .collect())
    }

    /// `POST /api/life-areas/{id}/complete`.
    pub async fn complete_life_area(&self, id: i64) -> Result<LifeAreaRow, ApiError> {
        if !exists_id(self.pool, "life_areas", id).await? {
            return Err(ApiError::NotFound("Life area not found".into()));
        }
        sqlx::query("UPDATE life_areas SET status = 'Completed', progress_percent = 100.0, updated_at = ? WHERE id = ?")
            .bind(now_local_storage())
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        fetch_one_row(
            self.pool,
            &format!("SELECT {LIFE_AREA_COLS} FROM life_areas WHERE id = ?"),
            id,
        )
        .await
    }
}

/// Outcome of a successful reward claim (`ClaimRewardResponse`).
#[derive(Debug, Clone)]
pub struct ClaimOutcome {
    /// Reward id.
    pub reward_id: i64,
    /// Reward title.
    pub title: String,
    /// XP cost.
    pub xp_cost: i64,
    /// Remaining character XP.
    pub xp_remaining: i64,
    /// Claim timestamp (storage form).
    pub claimed_at: String,
}

// ── WB3 part 2: braindumps / study-plans / mood / sleep / flashcards ──────

use sha2::{Digest, Sha256};

/// SHA-256 hex (Python `KbService.content_hash`).
pub fn sha256_hex(data: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(data);
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// Python `str.capitalize()` semantics (first char titlecase, rest lower).
pub fn py_capitalize(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        None => String::new(),
        Some(first) => {
            let mut out: String = first.to_uppercase().collect();
            out.push_str(&chars.as_str().to_lowercase());
            out
        }
    }
}

/// Counter.most_common(1): earliest-encountered maximum wins ties.
pub fn counter_mode_max<'a>(items: impl Iterator<Item = &'a str>) -> Option<(&'a str, usize)> {
    let mut counts: Vec<(&str, usize)> = Vec::new();
    for it in items {
        if let Some(e) = counts.iter_mut().find(|(k, _)| *k == it) {
            e.1 += 1;
        } else {
            counts.push((it, 1));
        }
    }
    counts.into_iter().max_by_key(|(_, c)| *c)
}

impl<'p> ProductivityExt<'p> {
    // ── Braindumps ───────────────────────────────────────────────────────

    /// Draft KbDocument id for the owner (origin=braindump, status=draft),
    /// first match in scan order like Python's loop over `.all()`.
    pub async fn braindump_draft_id(&self, user_id: i64) -> Result<Option<i64>, ApiError> {
        let rows: Vec<(i64, Option<String>)> = sqlx::query_as(
            "SELECT id, metadata_json FROM kb_documents WHERE user_id = ? AND status = 'draft' ORDER BY id",
        )
        .bind(user_id)
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        for (id, meta) in rows {
            let parsed: Option<serde_json::Value> =
                meta.as_deref().and_then(|s| serde_json::from_str(s).ok());
            if parsed
                .as_ref()
                .and_then(|v| v.get("origin"))
                .and_then(serde_json::Value::as_str)
                == Some("braindump")
            {
                return Ok(Some(id));
            }
        }
        Ok(None)
    }

    /// Upsert the braindump draft document (single-chunk fast path).
    /// Returns the doc id, or None for empty content (Python parity).
    pub async fn braindump_upsert_draft(
        &self,
        user_id: i64,
        content_raw: Option<&str>,
    ) -> Result<Option<i64>, ApiError> {
        let content = content_raw.unwrap_or("").trim().to_string();
        if content.is_empty() {
            return Ok(None);
        }
        let digest = sha256_hex(content.as_bytes());
        let title: String = content.chars().take(80).collect();
        let char_count = content.chars().count() as i64;
        let meta = r#"{"origin": "braindump"}"#;
        let now = now_local_storage();
        // Existing draft?
        let existing: Option<(i64, Option<String>, Option<String>)> = sqlx::query_as(
            "SELECT id, content_hash, extracted_text FROM kb_documents WHERE user_id = ? AND status = 'draft' ORDER BY id",
        )
        .bind(user_id)
        .fetch_all(self.pool)
        .await
        .map(|rows| {
            rows.into_iter().find(|(_, _, _)| true)
        })
        .map_err(cortex_database::db_err)?;
        // NOTE: Python scans ALL drafts and picks the first with origin=braindump.
        let braindump_existing: Option<(i64, Option<String>, Option<String>)> = {
            let rows: Vec<(i64, Option<String>, Option<String>, Option<String>)> = sqlx::query_as(
                "SELECT id, content_hash, extracted_text, metadata_json FROM kb_documents WHERE user_id = ? AND status = 'draft' ORDER BY id",
            )
            .bind(user_id)
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
            rows.into_iter()
                .find(|(_, _, _, meta)| {
                    meta.as_deref()
                        .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
                        .as_ref()
                        .and_then(|v| v.get("origin"))
                        .and_then(serde_json::Value::as_str)
                        == Some("braindump")
                })
                .map(|(id, h, t, _)| (id, h, t))
        };
        let _ = existing;
        let doc_id = if let Some((id, hash, text)) = braindump_existing {
            if hash.as_deref() == Some(digest.as_str()) && text.as_deref() == Some(content.as_str())
            {
                return Ok(Some(id)); // no-op save
            }
            sqlx::query(
                "UPDATE kb_documents SET extracted_text = ?, char_count = ?, title = ?, content_hash = ?, updated_at = ?, embedding_dirty = 1, graph_dirty = 1, tags_dirty = 1 WHERE id = ?",
            )
            .bind(&content)
            .bind(char_count)
            .bind(&title)
            .bind(&digest)
            .bind(&now)
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
            id
        } else {
            let res = sqlx::query(
                "INSERT INTO kb_documents (user_id, title, doc_type, status, extracted_text, char_count, content_hash, metadata_json, created_at, updated_at, embedding_dirty, graph_dirty, tags_dirty) VALUES (?, ?, 'md', 'draft', ?, ?, ?, ?, ?, ?, 1, 1, 1)",
            )
            .bind(user_id)
            .bind(&title)
            .bind(&content)
            .bind(char_count)
            .bind(&digest)
            .bind(meta)
            .bind(&now)
            .bind(&now)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
            res.last_insert_rowid()
        };
        // re_chunk fast path: delete old chunks+embeddings, insert chunks.
        // Python chunker with no outline splits at KB_CHUNK_SIZE=1200 chars
        // (with overlap — see chunker._make/_split). For the common widget
        // case (≤1200 chars) this is exactly one chunk. Longer content gets
        // the same fixed-stride split the no-outline Python path produces
        // for oversized sections (documented C divergence for overlap text).
        let old_chunks: Vec<(i64,)> =
            sqlx::query_as("SELECT id FROM kb_chunks WHERE document_id = ?")
                .bind(doc_id)
                .fetch_all(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        for (cid,) in &old_chunks {
            sqlx::query("DELETE FROM kb_embeddings WHERE chunk_id = ? AND user_id = ?")
                .bind(cid)
                .bind(user_id)
                .execute(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        }
        sqlx::query("DELETE FROM kb_chunks WHERE document_id = ?")
            .bind(doc_id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        let chunks = chunk_braindump(&content);
        for (seq, (text, start, end)) in chunks.iter().enumerate() {
            sqlx::query(
                "INSERT INTO kb_chunks (user_id, document_id, seq, content, char_start, char_end, token_estimate) VALUES (?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(user_id)
            .bind(doc_id)
            .bind(seq as i64)
            .bind(text)
            .bind(*start as i64)
            .bind(*end as i64)
            .bind(token_estimate(text))
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        }
        Ok(Some(doc_id))
    }

    /// Braindump GET payload: row or content-null placeholder + linked id.
    pub async fn get_braindump(&self, owner_id: i64) -> Result<Option<BrainDumpRow>, ApiError> {
        sqlx::query_as("SELECT id, user_id, content, updated_at FROM braindumps WHERE user_id = ? ORDER BY id LIMIT 1")
            .bind(owner_id)
            .fetch_optional(self.pool)
            .await
            .map_err(cortex_database::db_err)
    }

    /// Braindump PUT upsert (content replace; updated_at onupdate).
    pub async fn upsert_braindump(
        &self,
        owner_id: i64,
        content: Option<String>,
    ) -> Result<BrainDumpRow, ApiError> {
        let existing = self.get_braindump(owner_id).await?;
        let now = now_local_storage();
        let id = match existing {
            Some(row) => {
                sqlx::query("UPDATE braindumps SET content = ?, updated_at = ? WHERE id = ?")
                    .bind(&content)
                    .bind(&now)
                    .bind(row.id)
                    .execute(self.pool)
                    .await
                    .map_err(cortex_database::db_err)?;
                row.id
            }
            None => {
                let res = sqlx::query(
                    "INSERT INTO braindumps (user_id, content, updated_at) VALUES (?, ?, ?)",
                )
                .bind(owner_id)
                .bind(&content)
                .bind(&now)
                .execute(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
                res.last_insert_rowid()
            }
        };
        fetch_one_row(
            self.pool,
            "SELECT id, user_id, content, updated_at FROM braindumps WHERE id = ?",
            id,
        )
        .await
    }

    // ── Study plans ──────────────────────────────────────────────────────

    /// `GET /api/study-plans` (id DESC).
    pub async fn list_study_plans(&self) -> Result<Vec<StudyPlanRaw>, ApiError> {
        sqlx::query_as("SELECT id, subject, exam_date, weeks_json, created_at FROM study_plans ORDER BY id DESC")
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)
    }

    /// `GET /api/study-plans/{id}`.
    pub async fn get_study_plan(&self, id: i64) -> Result<StudyPlanRaw, ApiError> {
        sqlx::query_as(
            "SELECT id, subject, exam_date, weeks_json, created_at FROM study_plans WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(self.pool)
        .await
        .map_err(cortex_database::db_err)?
        .ok_or_else(|| ApiError::NotFound("Study plan not found".into()))
    }

    /// `POST /api/study-plans` (weeks_json dumped with ensure_ascii=False).
    pub async fn create_study_plan(
        &self,
        subject: &str,
        exam_date: Option<String>,
        weeks: &serde_json::Value,
    ) -> Result<StudyPlanRaw, ApiError> {
        let weeks_json = serde_json::to_string(weeks).unwrap_or_else(|_| "[]".into());
        let res = sqlx::query(
            "INSERT INTO study_plans (subject, exam_date, weeks_json) VALUES (?, ?, ?)",
        )
        .bind(subject)
        .bind(exam_date)
        .bind(weeks_json)
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        self.get_study_plan(res.last_insert_rowid()).await
    }

    /// `DELETE /api/study-plans/{id}`.
    pub async fn delete_study_plan(&self, id: i64) -> Result<(), ApiError> {
        if !exists_id(self.pool, "study_plans", id).await? {
            return Err(ApiError::NotFound("Study plan not found".into()));
        }
        sqlx::query("DELETE FROM study_plans WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    // ── Mood ─────────────────────────────────────────────────────────────

    /// `POST /api/mood` (owner from current_user_id; mood pre-normalized).
    pub async fn create_mood(
        &self,
        owner_id: i64,
        mood: &str,
        energy: i64,
        note: Option<String>,
    ) -> Result<MoodRow, ApiError> {
        let res =
            sqlx::query("INSERT INTO mood_logs (user_id, mood, energy, note) VALUES (?, ?, ?, ?)")
                .bind(owner_id)
                .bind(mood)
                .bind(energy)
                .bind(note)
                .execute(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        fetch_one_row(
            self.pool,
            "SELECT id, mood, energy, note, logged_at FROM mood_logs WHERE id = ?",
            res.last_insert_rowid(),
        )
        .await
    }

    /// `GET /api/mood` (owner-scoped, logged_at DESC, optional ISO range).
    pub async fn list_moods(
        &self,
        owner_id: i64,
        start: Option<String>,
        end: Option<String>,
        limit: i64,
    ) -> Result<Vec<MoodRow>, ApiError> {
        let mut sql =
            "SELECT id, mood, energy, note, logged_at FROM mood_logs WHERE user_id = ?".to_string();
        if start.is_some() {
            sql.push_str(" AND logged_at >= ?");
        }
        if end.is_some() {
            sql.push_str(" AND logged_at <= ?");
        }
        sql.push_str(" ORDER BY logged_at DESC LIMIT ?");
        let mut q = sqlx::query_as::<_, MoodRow>(&sql).bind(owner_id);
        if let Some(s) = start {
            q = q.bind(s);
        }
        if let Some(e) = end {
            q = q.bind(e);
        }
        q = q.bind(limit);
        q.fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)
    }

    /// `DELETE /api/mood/{id}` (owner-scoped).
    pub async fn delete_mood(&self, owner_id: i64, id: i64) -> Result<(), ApiError> {
        let found: Option<(i64,)> =
            sqlx::query_as("SELECT id FROM mood_logs WHERE id = ? AND user_id = ?")
                .bind(id)
                .bind(owner_id)
                .fetch_optional(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        if found.is_none() {
            return Err(ApiError::NotFound("Mood entry not found".into()));
        }
        sqlx::query("DELETE FROM mood_logs WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// Mood logs for analytics (owner-scoped, logged_at >= since, ASC).
    pub async fn mood_logs_since(
        &self,
        owner_id: i64,
        since_storage: &str,
    ) -> Result<Vec<MoodRow>, ApiError> {
        sqlx::query_as(
            "SELECT id, mood, energy, note, logged_at FROM mood_logs WHERE user_id = ? AND logged_at >= ? ORDER BY logged_at",
        )
        .bind(owner_id)
        .bind(since_storage)
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)
    }

    /// Mood logs since a date at midnight (weekly/insights services).
    pub async fn mood_logs_since_date(
        &self,
        owner_id: i64,
        start: NaiveDate,
    ) -> Result<Vec<MoodRow>, ApiError> {
        let since = format!("{} 00:00:00", start.format("%Y-%m-%d"));
        sqlx::query_as(
            "SELECT id, mood, energy, note, logged_at FROM mood_logs WHERE user_id = ? AND logged_at >= ?",
        )
        .bind(owner_id)
        .bind(since)
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)
    }

    // ── Sleep ────────────────────────────────────────────────────────────

    /// `POST /api/sleep` — 409 on duplicate (owner,date).
    pub async fn create_sleep(
        &self,
        owner_id: i64,
        d: &serde_json::Value,
    ) -> Result<SleepLogRow, ApiError> {
        let date = d
            .get("date")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        let dup: Option<(i64,)> =
            sqlx::query_as("SELECT id FROM sleep_logs WHERE user_id = ? AND date = ? LIMIT 1")
                .bind(owner_id)
                .bind(date)
                .fetch_optional(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        if dup.is_some() {
            return Err(ApiError::Validation(
                "A sleep log already exists for this date".into(),
            ));
        }
        let res = sqlx::query(
            "INSERT INTO sleep_logs (user_id, date, bedtime, wake_time, quality, notes) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(owner_id)
        .bind(date)
        .bind(d.get("bedtime").and_then(serde_json::Value::as_str).and_then(validate_hhmm))
        .bind(d.get("wake_time").and_then(serde_json::Value::as_str).and_then(validate_hhmm))
        .bind(d.get("quality").and_then(serde_json::Value::as_i64).unwrap_or(3))
        .bind(d.get("notes").and_then(serde_json::Value::as_str))
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        fetch_one_row(
            self.pool,
            &format!("SELECT {SLEEP_COLS} FROM sleep_logs WHERE id = ?"),
            res.last_insert_rowid(),
        )
        .await
    }

    /// `GET /api/sleep` (owner-scoped, date DESC, optional range).
    pub async fn list_sleep(
        &self,
        owner_id: i64,
        start: Option<String>,
        end: Option<String>,
    ) -> Result<Vec<SleepLogRow>, ApiError> {
        let mut sql = format!("SELECT {SLEEP_COLS} FROM sleep_logs WHERE user_id = ?");
        if start.is_some() {
            sql.push_str(" AND date >= ?");
        }
        if end.is_some() {
            sql.push_str(" AND date <= ?");
        }
        sql.push_str(" ORDER BY date DESC");
        let mut q = sqlx::query_as::<_, SleepLogRow>(&sql).bind(owner_id);
        if let Some(s) = start {
            q = q.bind(s);
        }
        if let Some(e) = end {
            q = q.bind(e);
        }
        q.fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)
    }

    /// `PUT /api/sleep/{id}` — partial (SleepUpdate, owner-scoped).
    pub async fn update_sleep_partial(
        &self,
        owner_id: i64,
        id: i64,
        fields: &[(String, serde_json::Value)],
    ) -> Result<SleepLogRow, ApiError> {
        let found: Option<(i64,)> =
            sqlx::query_as("SELECT id FROM sleep_logs WHERE id = ? AND user_id = ?")
                .bind(id)
                .bind(owner_id)
                .fetch_optional(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        if found.is_none() {
            return Err(ApiError::NotFound("Sleep log not found".into()));
        }
        if !fields.is_empty() {
            let sets: Vec<String> = fields.iter().map(|(c, _)| format!("{c} = ?")).collect();
            let sql = format!("UPDATE sleep_logs SET {} WHERE id = ?", sets.join(", "));
            let mut q = sqlx::query(&sql);
            for (_, v) in fields {
                q = bind_json(q, v);
            }
            q = q.bind(id);
            q.execute(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        }
        fetch_one_row(
            self.pool,
            &format!("SELECT {SLEEP_COLS} FROM sleep_logs WHERE id = ?"),
            id,
        )
        .await
    }

    /// `DELETE /api/sleep/{id}` (owner-scoped).
    pub async fn delete_sleep(&self, owner_id: i64, id: i64) -> Result<(), ApiError> {
        let found: Option<(i64,)> =
            sqlx::query_as("SELECT id FROM sleep_logs WHERE id = ? AND user_id = ?")
                .bind(id)
                .bind(owner_id)
                .fetch_optional(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        if found.is_none() {
            return Err(ApiError::NotFound("Sleep log not found".into()));
        }
        sqlx::query("DELETE FROM sleep_logs WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// Recent sleep logs (owner, date >= today-days, ASC) for analytics.
    pub async fn recent_sleep_logs(
        &self,
        owner_id: i64,
        days: i64,
    ) -> Result<Vec<SleepLogRow>, ApiError> {
        let start = Local::now().date_naive() - chrono::Duration::days(days);
        sqlx::query_as(&format!(
            "SELECT {SLEEP_COLS} FROM sleep_logs WHERE user_id = ? AND date >= ? ORDER BY date"
        ))
        .bind(owner_id)
        .bind(start)
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)
    }

    /// All owner sleep logs (summary analytics input).
    pub async fn all_sleep_logs(&self, owner_id: i64) -> Result<Vec<SleepLogRow>, ApiError> {
        sqlx::query_as(&format!(
            "SELECT {SLEEP_COLS} FROM sleep_logs WHERE user_id = ?"
        ))
        .bind(owner_id)
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)
    }

    // ── Flashcards ───────────────────────────────────────────────────────

    /// `GET /api/flashcard-decks` (summary shape; card_count attached).
    pub async fn list_flashcard_decks(&self) -> Result<Vec<serde_json::Value>, ApiError> {
        let decks: Vec<FlashcardDeckRow> = sqlx::query_as(
            "SELECT id, name, course_id, created_at FROM flashcard_decks ORDER BY id",
        )
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let mut out = Vec::new();
        for d in decks {
            let count: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM flashcards WHERE deck_id = ?")
                .bind(d.id)
                .fetch_one(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
            out.push(serde_json::json!({
                "name": d.name,
                "course_id": d.course_id,
                "id": d.id,
                "created_at": d.created_at.as_deref().map(fmt_pydantic_dt),
                "card_count": count.0,
            }));
        }
        Ok(out)
    }

    /// `GET /api/flashcard-decks/{id}` (full shape with cards).
    pub async fn get_flashcard_deck(&self, id: i64) -> Result<serde_json::Value, ApiError> {
        let deck: Option<FlashcardDeckRow> = sqlx::query_as(
            "SELECT id, name, course_id, created_at FROM flashcard_decks WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let Some(deck) = deck else {
            return Err(ApiError::NotFound("Deck not found".into()));
        };
        let cards = self.list_flashcards(id).await?;
        Ok(serde_json::json!({
            "name": deck.name,
            "course_id": deck.course_id,
            "id": deck.id,
            "created_at": deck.created_at.as_deref().map(fmt_pydantic_dt),
            "cards": cards,
        }))
    }

    /// `POST /api/flashcard-decks`.
    pub async fn create_flashcard_deck(
        &self,
        d: &serde_json::Value,
    ) -> Result<serde_json::Value, ApiError> {
        let res = sqlx::query("INSERT INTO flashcard_decks (name, course_id) VALUES (?, ?)")
            .bind(d.get("name").and_then(serde_json::Value::as_str))
            .bind(d.get("course_id").and_then(serde_json::Value::as_i64))
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        self.get_flashcard_deck(res.last_insert_rowid()).await
    }

    /// `PUT /api/flashcard-decks/{id}` — partial.
    pub async fn update_flashcard_deck_partial(
        &self,
        id: i64,
        fields: &[(String, serde_json::Value)],
    ) -> Result<serde_json::Value, ApiError> {
        if !exists_id(self.pool, "flashcard_decks", id).await? {
            return Err(ApiError::NotFound("Deck not found".into()));
        }
        if !fields.is_empty() {
            let sets: Vec<String> = fields.iter().map(|(c, _)| format!("{c} = ?")).collect();
            let sql = format!(
                "UPDATE flashcard_decks SET {} WHERE id = ?",
                sets.join(", ")
            );
            let mut q = sqlx::query(&sql);
            for (_, v) in fields {
                q = bind_json(q, v);
            }
            q = q.bind(id);
            q.execute(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        }
        self.get_flashcard_deck(id).await
    }

    /// `DELETE /api/flashcard-decks/{id}` (orphan cards remain — FK off).
    pub async fn delete_flashcard_deck(&self, id: i64) -> Result<(), ApiError> {
        if !exists_id(self.pool, "flashcard_decks", id).await? {
            return Err(ApiError::NotFound("Deck not found".into()));
        }
        sqlx::query("DELETE FROM flashcard_decks WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// `GET /api/flashcard-decks/{deck_id}/cards`.
    pub async fn list_flashcards(&self, deck_id: i64) -> Result<Vec<serde_json::Value>, ApiError> {
        if !exists_id(self.pool, "flashcard_decks", deck_id).await? {
            return Err(ApiError::NotFound("Deck not found".into()));
        }
        let rows: Vec<FlashcardRow> = sqlx::query_as(&format!(
            "SELECT {FLASHCARD_COLS} FROM flashcards WHERE deck_id = ? ORDER BY id"
        ))
        .bind(deck_id)
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        Ok(rows.into_iter().map(flashcard_wire).collect())
    }

    /// `POST /api/flashcard-decks/{deck_id}/cards`.
    pub async fn create_flashcard(
        &self,
        deck_id: i64,
        d: &serde_json::Value,
    ) -> Result<serde_json::Value, ApiError> {
        if !exists_id(self.pool, "flashcard_decks", deck_id).await? {
            return Err(ApiError::NotFound("Deck not found".into()));
        }
        let next_review = d
            .get("next_review")
            .and_then(serde_json::Value::as_str)
            .and_then(parse_pydantic_dt);
        let res = sqlx::query(
            "INSERT INTO flashcards (deck_id, front, back, difficulty, streak, next_review) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(deck_id)
        .bind(d.get("front").and_then(serde_json::Value::as_str))
        .bind(d.get("back").and_then(serde_json::Value::as_str))
        .bind(d.get("difficulty").and_then(serde_json::Value::as_str).unwrap_or("basic"))
        .bind(d.get("streak").and_then(serde_json::Value::as_i64).unwrap_or(0))
        .bind(next_review)
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let row: FlashcardRow = fetch_one_row(
            self.pool,
            &format!("SELECT {FLASHCARD_COLS} FROM flashcards WHERE id = ?"),
            res.last_insert_rowid(),
        )
        .await?;
        Ok(flashcard_wire(row))
    }

    /// `PUT /api/flashcard-decks/{deck_id}/cards/{card_id}` — partial.
    pub async fn update_flashcard_partial(
        &self,
        deck_id: i64,
        card_id: i64,
        fields: &[(String, serde_json::Value)],
    ) -> Result<serde_json::Value, ApiError> {
        let found: Option<(i64,)> =
            sqlx::query_as("SELECT id FROM flashcards WHERE id = ? AND deck_id = ?")
                .bind(card_id)
                .bind(deck_id)
                .fetch_optional(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        if found.is_none() {
            return Err(ApiError::NotFound("Card not found".into()));
        }
        if !fields.is_empty() {
            let sets: Vec<String> = fields.iter().map(|(c, _)| format!("{c} = ?")).collect();
            let sql = format!("UPDATE flashcards SET {} WHERE id = ?", sets.join(", "));
            let mut q = sqlx::query(&sql);
            for (_, v) in fields {
                q = bind_json(q, v);
            }
            q = q.bind(card_id);
            q.execute(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        }
        let row: FlashcardRow = fetch_one_row(
            self.pool,
            &format!("SELECT {FLASHCARD_COLS} FROM flashcards WHERE id = ?"),
            card_id,
        )
        .await?;
        Ok(flashcard_wire(row))
    }

    /// `DELETE /api/flashcard-decks/{deck_id}/cards/{card_id}`.
    pub async fn delete_flashcard(&self, deck_id: i64, card_id: i64) -> Result<(), ApiError> {
        let found: Option<(i64,)> =
            sqlx::query_as("SELECT id FROM flashcards WHERE id = ? AND deck_id = ?")
                .bind(card_id)
                .bind(deck_id)
                .fetch_optional(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        if found.is_none() {
            return Err(ApiError::NotFound("Card not found".into()));
        }
        sqlx::query("DELETE FROM flashcards WHERE id = ?")
            .bind(card_id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// `POST /api/flashcard-decks/{deck}/cards/{card}/review` — FSRS step.
    pub async fn review_flashcard(
        &self,
        deck_id: i64,
        card_id: i64,
        grade: i64,
    ) -> Result<serde_json::Value, ApiError> {
        let row: Option<FlashcardFsrsRow> = sqlx::query_as(
            "SELECT id, deck_id, state, step, stability, fsrs_difficulty, next_review, streak, reps, lapses FROM flashcards WHERE id = ? AND deck_id = ?",
        )
        .bind(card_id)
        .bind(deck_id)
        .fetch_optional(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let Some(card) = row else {
            return Err(ApiError::NotFound("Card not found".into()));
        };
        let grade = grade.clamp(0, 5);
        let rating = grade_to_rating(grade);
        let outcome = fsrs_review(
            card.state,
            card.step,
            card.stability,
            card.fsrs_difficulty,
            rating,
            365,
        );
        // due = review_datetime (now UTC) + interval days; stored naive UTC.
        let now_utc = chrono::Utc::now().naive_utc();
        let due = now_utc + chrono::Duration::days(outcome.interval_days);
        let due_storage = due.format("%Y-%m-%d %H:%M:%S%.6f").to_string();
        let (reps, lapses, streak) = if grade >= 3 {
            (card.reps.unwrap_or(0) + 1, 0, card.streak.unwrap_or(0) + 1)
        } else {
            (card.reps.unwrap_or(0), card.lapses.unwrap_or(0) + 1, 0)
        };
        sqlx::query(
            "UPDATE flashcards SET state = ?, step = ?, stability = ?, fsrs_difficulty = ?, next_review = ?, streak = ?, reps = ?, lapses = ? WHERE id = ?",
        )
        .bind(outcome.state)
        .bind(outcome.step)
        .bind(outcome.stability)
        .bind(outcome.difficulty)
        .bind(&due_storage)
        .bind(streak)
        .bind(reps)
        .bind(lapses)
        .bind(card_id)
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        // interval_days payload: round((due-now)/86400) with Python banker's
        // rounding; due-now is ~interval_days minus microseconds.
        let interval_payload = {
            let secs = (due - chrono::Utc::now().naive_utc())
                .num_microseconds()
                .unwrap_or(0) as f64
                / 1_000_000.0;
            (secs / 86400.0).round_ties_even() as i64
        };
        Ok(serde_json::json!({
            "ok": true,
            "schedule": {
                "card_id": card_id,
                "next_review": fmt_pydantic_dt(&due_storage),
                "interval_days": interval_payload.max(0),
                "state": outcome.state,
                "stability": p_round(outcome.stability, 4),
                "fsrs_difficulty": p_round(outcome.difficulty, 4),
                "reps": reps,
                "lapses": lapses,
                "streak": streak,
            }
        }))
    }

    /// `GET /api/flashcard-decks/due` items (state NULL or due <= now UTC).
    pub async fn due_flashcards(
        &self,
        deck_id: Option<i64>,
    ) -> Result<Vec<serde_json::Value>, ApiError> {
        let now_storage = chrono::Utc::now()
            .naive_utc()
            .format("%Y-%m-%d %H:%M:%S%.6f")
            .to_string();
        let mut sql = "SELECT id, deck_id, front, back, difficulty, next_review, streak FROM flashcards WHERE (state IS NULL OR next_review <= ?)".to_string();
        if deck_id.is_some() {
            sql.push_str(" AND deck_id = ?");
        }
        sql.push_str(" ORDER BY id ASC LIMIT 200");
        let mut q = sqlx::query_as::<_, FlashcardDueRow>(&sql).bind(&now_storage);
        if let Some(d) = deck_id {
            q = q.bind(d);
        }
        let rows = q
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        let now = chrono::Utc::now().naive_utc();
        Ok(rows
            .into_iter()
            .map(|r| {
                let interval = match &r.next_review {
                    None => 0,
                    Some(nr) => match parse_stored_dt(nr) {
                        Some(due) => {
                            let secs =
                                (due - now).num_microseconds().unwrap_or(0) as f64 / 1_000_000.0;
                            ((secs / 86400.0).round_ties_even() as i64).max(0)
                        }
                        None => 0,
                    },
                };
                serde_json::json!({
                    "id": r.id,
                    "deck_id": r.deck_id,
                    "front": r.front,
                    "back": r.back,
                    "difficulty": r.difficulty,
                    "next_review": r.next_review.as_deref().map(fmt_pydantic_dt),
                    "interval_days": interval,
                    "streak": r.streak.unwrap_or(0),
                })
            })
            .collect())
    }

    /// `GET /api/flashcard-decks/due-counts` — deck_id -> count (string keys).
    pub async fn due_counts_by_deck(&self) -> Result<serde_json::Value, ApiError> {
        let items = self.due_flashcards(None).await?;
        let mut counts: Vec<(i64, i64)> = Vec::new();
        for it in &items {
            let deck = it["deck_id"].as_i64().unwrap_or(0);
            if let Some(e) = counts.iter_mut().find(|(d, _)| *d == deck) {
                e.1 += 1;
            } else {
                counts.push((deck, 1));
            }
        }
        let mut m = serde_json::Map::new();
        for (d, c) in counts {
            m.insert(d.to_string(), serde_json::json!(c));
        }
        Ok(serde_json::json!({ "counts": m }))
    }
}

/// FSRS-relevant flashcard columns.
#[derive(Debug, Clone, FromRow)]
pub struct FlashcardFsrsRow {
    /// Primary key.
    pub id: i64,
    /// Parent deck.
    pub deck_id: i64,
    /// FSRS state.
    pub state: Option<i64>,
    /// FSRS step.
    pub step: Option<i64>,
    /// Stability.
    pub stability: Option<f64>,
    /// Difficulty.
    pub fsrs_difficulty: Option<f64>,
    /// Next review.
    pub next_review: Option<String>,
    /// Streak.
    pub streak: Option<i64>,
    /// Reps.
    pub reps: Option<i64>,
    /// Lapses.
    pub lapses: Option<i64>,
}

/// Due-flashcard projection.
#[derive(Debug, Clone, FromRow)]
pub struct FlashcardDueRow {
    /// Primary key.
    pub id: i64,
    /// Parent deck.
    pub deck_id: i64,
    /// Front.
    pub front: String,
    /// Back.
    pub back: String,
    /// Difficulty.
    pub difficulty: Option<String>,
    /// Next review.
    pub next_review: Option<String>,
    /// Streak.
    pub streak: Option<i64>,
}

/// Flashcard wire object (FlashcardResponse field order).
pub fn flashcard_wire(r: FlashcardRow) -> serde_json::Value {
    serde_json::json!({
        "front": r.front,
        "back": r.back,
        "difficulty": r.difficulty.unwrap_or_else(|| "basic".to_string()),
        "streak": r.streak.unwrap_or(0),
        "next_review": r.next_review.as_deref().map(fmt_pydantic_dt),
        "id": r.id,
        "deck_id": r.deck_id,
        "created_at": r.created_at.as_deref().map(fmt_pydantic_dt),
    })
}

/// Braindump chunking fast path: whole text when ≤1200 chars, else fixed
/// 1200-char strides (Python no-outline path; overlap divergence noted).
pub fn chunk_braindump(content: &str) -> Vec<(String, usize, usize)> {
    const SIZE: usize = 1200;
    let chars: Vec<char> = content.chars().collect();
    if chars.is_empty() {
        return Vec::new();
    }
    if chars.len() <= SIZE {
        return vec![(content.to_string(), 0, chars.len())];
    }
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let e = (i + SIZE).min(chars.len());
        out.push((chars[i..e].iter().collect::<String>(), i, e));
        i = e;
    }
    out
}

/// Rough token estimate (chars/4, ceiling) — Python chunker uses a tokenizer
/// approximation; documented C divergence.
pub fn token_estimate(text: &str) -> i64 {
    let n = text.chars().count() as i64;
    (n + 3) / 4
}

// ── WB3 part 3: fitness / analytics / quest-centre / vault / profile / auth

/// Validate an `HH:MM` string like the sleep schema validator.
/// Returns zero-padded `HH:MM` or None.
pub fn validate_hhmm(v: &str) -> Option<String> {
    let mut parts = v.split(':');
    let h: i64 = parts.next()?.trim().parse().ok()?;
    let m: i64 = parts.next()?.trim().parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    if !(0..=23).contains(&h) || !(0..=59).contains(&m) {
        return None;
    }
    Some(format!("{h:02}:{m:02}"))
}

/// Sleep hours between bedtime and wake (crosses midnight), round 2.
pub fn sleep_hours_between(bedtime: &str, wake_time: &str) -> f64 {
    fn to_min(s: &str) -> i64 {
        let (h, m) = s.split_once(':').unwrap_or(("0", "0"));
        h.trim().parse::<i64>().unwrap_or(0) * 60 + m.trim().parse::<i64>().unwrap_or(0)
    }
    let bed = to_min(bedtime);
    let mut wake = to_min(wake_time);
    if wake <= bed {
        wake += 24 * 60;
    }
    p_round((wake - bed) as f64 / 60.0, 2)
}

/// Subtract minutes from HH:MM (wraps 24h).
pub fn subtract_minutes_hhmm(hhmm: &str, minutes: i64) -> String {
    let (h, m) = hhmm.split_once(':').unwrap_or(("0", "0"));
    let total = (h.trim().parse::<i64>().unwrap_or(0) * 60 + m.trim().parse::<i64>().unwrap_or(0)
        - minutes)
        .rem_euclid(24 * 60);
    format!("{:02}:{:02}", total / 60, total % 60)
}

/// Population stdev (statistics.pstdev).
pub fn pstdev(xs: &[f64]) -> f64 {
    if xs.is_empty() {
        return 0.0;
    }
    let mean = xs.iter().sum::<f64>() / xs.len() as f64;
    let var = xs.iter().map(|x| (x - mean) * (x - mean)).sum::<f64>() / xs.len() as f64;
    var.sqrt()
}

/// Weight-goal progress (`fitness_hub.weight_progress`).
pub fn weight_progress_of(u: &UserRecord) -> Option<serde_json::Value> {
    let initial = u.initial_weight?;
    let current = u.current_weight?;
    let target = u.target_weight?;
    let percent = if target == initial {
        if current >= target {
            100.0
        } else {
            0.0
        }
    } else {
        (current - initial) / (target - initial) * 100.0
    };
    Some(serde_json::json!({
        "initial": initial,
        "current": current,
        "target": target,
        "percent": p_round(percent, 1).clamp(0.0, 100.0),
    }))
}

/// Membership info (`fitness_hub.membership_info` for a present user).
pub fn membership_info_of(u: &UserRecord) -> serde_json::Value {
    let today = Local::now().date_naive();
    let days = u.next_payment_date.map(|d| (d - today).num_days());
    serde_json::json!({
        "membership_status": u.membership_status.clone().unwrap_or_else(|| "Active".to_string()),
        "next_payment_date": u.next_payment_date.map(|d| d.format("%Y-%m-%d").to_string()),
        "days_to_payment": days,
    })
}

/// bcrypt password hash (Python `bcrypt.hashpw(gensalt())`).
/// Uses the RustCrypto bcrypt crate (compatible $2b$ hashes verified by
/// Python bcrypt in tests via cross-check; format parity pinned in WB3 tests).
pub fn bcrypt_hash(password: &str) -> String {
    // Implemented in wb3_auth module below (pure-Rust bcrypt).
    crate::wb3_auth::hash_password(password)
}

/// bcrypt verify (accepts $2a$/$2b$ hashes).
pub fn bcrypt_verify(password: &str, hash: &str) -> bool {
    crate::wb3_auth::verify_password(password, hash)
}

/// HMAC-SHA256 bearer token (test-shim parity with services/security.py).
pub fn create_bearer_token(user_id: i64, role: &str, secret: &str) -> String {
    crate::wb3_auth::create_token(user_id, role, secret, 3600)
}

/// Sleep target hours (settings.sleep_target_hhours clamped 4..14, default 8).
pub fn sleep_target_hours() -> f64 {
    let raw: f64 = std::env::var("DEFAULT_SLEEP_TARGET_HOURS")
        .ok()
        .and_then(|s| s.trim().parse().ok())
        .unwrap_or(8.0);
    raw.clamp(4.0, 14.0)
}

impl<'p> ProductivityExt<'p> {
    // ── Fitness: workouts ────────────────────────────────────────────────

    /// `GET /api/workouts` (date DESC).
    pub async fn list_workouts(&self) -> Result<Vec<WorkoutRow>, ApiError> {
        sqlx::query_as(&format!(
            "SELECT {WORKOUT_COLS} FROM workouts ORDER BY date DESC"
        ))
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)
    }

    /// `POST /api/workouts`.
    pub async fn create_workout(&self, d: &serde_json::Value) -> Result<WorkoutRow, ApiError> {
        let res = sqlx::query(
            "INSERT INTO workouts (user_id, date, type, duration_minutes, calories, notes) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(d.get("user_id").and_then(serde_json::Value::as_i64))
        .bind(d.get("date").and_then(serde_json::Value::as_str))
        .bind(d.get("type").and_then(serde_json::Value::as_str))
        .bind(d.get("duration_minutes").and_then(serde_json::Value::as_i64))
        .bind(d.get("calories").and_then(serde_json::Value::as_i64))
        .bind(d.get("notes").and_then(serde_json::Value::as_str))
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        fetch_one_row(
            self.pool,
            &format!("SELECT {WORKOUT_COLS} FROM workouts WHERE id = ?"),
            res.last_insert_rowid(),
        )
        .await
    }

    /// `DELETE /api/workouts/{id}`.
    pub async fn delete_workout(&self, id: i64) -> Result<(), ApiError> {
        if !exists_id(self.pool, "workouts", id).await? {
            return Err(ApiError::NotFound("Workout not found".into()));
        }
        sqlx::query("DELETE FROM workouts WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    // ── Fitness: goals (full PUT) ────────────────────────────────────────

    /// `GET /api/fitness-goals`.
    pub async fn list_fitness_goals(&self) -> Result<Vec<FitnessGoalRow>, ApiError> {
        sqlx::query_as("SELECT id, user_id, name, target, current, unit FROM fitness_goals")
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)
    }

    /// `POST /api/fitness-goals`.
    pub async fn create_fitness_goal(
        &self,
        d: &serde_json::Value,
    ) -> Result<FitnessGoalRow, ApiError> {
        let res = sqlx::query("INSERT INTO fitness_goals (user_id, name, target, current, unit) VALUES (?, ?, ?, ?, ?)")
            .bind(d.get("user_id").and_then(serde_json::Value::as_i64))
            .bind(d.get("name").and_then(serde_json::Value::as_str))
            .bind(d.get("target").and_then(serde_json::Value::as_f64))
            .bind(d.get("current").and_then(serde_json::Value::as_f64).unwrap_or(0.0))
            .bind(d.get("unit").and_then(serde_json::Value::as_str))
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        fetch_one_row(
            self.pool,
            "SELECT id, user_id, name, target, current, unit FROM fitness_goals WHERE id = ?",
            res.last_insert_rowid(),
        )
        .await
    }

    /// `PUT /api/fitness-goals/{id}` — FULL replace via FitnessGoalCreate.
    pub async fn update_fitness_goal_full(
        &self,
        id: i64,
        d: &serde_json::Value,
    ) -> Result<FitnessGoalRow, ApiError> {
        if !exists_id(self.pool, "fitness_goals", id).await? {
            return Err(ApiError::NotFound("Fitness goal not found".into()));
        }
        sqlx::query("UPDATE fitness_goals SET user_id = ?, name = ?, target = ?, current = ?, unit = ? WHERE id = ?")
            .bind(d.get("user_id").and_then(serde_json::Value::as_i64))
            .bind(d.get("name").and_then(serde_json::Value::as_str))
            .bind(d.get("target").and_then(serde_json::Value::as_f64))
            .bind(d.get("current").and_then(serde_json::Value::as_f64).unwrap_or(0.0))
            .bind(d.get("unit").and_then(serde_json::Value::as_str))
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        fetch_one_row(
            self.pool,
            "SELECT id, user_id, name, target, current, unit FROM fitness_goals WHERE id = ?",
            id,
        )
        .await
    }

    /// `DELETE /api/fitness-goals/{id}`.
    pub async fn delete_fitness_goal(&self, id: i64) -> Result<(), ApiError> {
        if !exists_id(self.pool, "fitness_goals", id).await? {
            return Err(ApiError::NotFound("Fitness goal not found".into()));
        }
        sqlx::query("DELETE FROM fitness_goals WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    // ── Fitness: exercises / muscle groups (full PUT) ────────────────────

    /// `GET /api/exercises` (optional muscle_group_id filter, id ASC).
    pub async fn list_exercises(
        &self,
        muscle_group_id: Option<i64>,
    ) -> Result<Vec<ExerciseRow>, ApiError> {
        match muscle_group_id {
            Some(gid) => {
                sqlx::query_as("SELECT id, user_id, name, muscle_group_id, sets, reps, weight FROM exercises WHERE muscle_group_id = ? ORDER BY id")
                    .bind(gid)
                    .fetch_all(self.pool)
                    .await
                    .map_err(cortex_database::db_err)
            }
            None => {
                sqlx::query_as("SELECT id, user_id, name, muscle_group_id, sets, reps, weight FROM exercises ORDER BY id")
                    .fetch_all(self.pool)
                    .await
                    .map_err(cortex_database::db_err)
            }
        }
    }

    /// `POST /api/exercises` (user_id defaults to 1 in schema).
    pub async fn create_exercise(&self, d: &serde_json::Value) -> Result<ExerciseRow, ApiError> {
        let user_id = d
            .get("user_id")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(1);
        let res = sqlx::query("INSERT INTO exercises (user_id, name, muscle_group_id, sets, reps, weight) VALUES (?, ?, ?, ?, ?, ?)")
            .bind(user_id)
            .bind(d.get("name").and_then(serde_json::Value::as_str))
            .bind(d.get("muscle_group_id").and_then(serde_json::Value::as_i64))
            .bind(d.get("sets").and_then(serde_json::Value::as_i64).unwrap_or(3))
            .bind(d.get("reps").and_then(serde_json::Value::as_i64).unwrap_or(10))
            .bind(d.get("weight").and_then(serde_json::Value::as_f64).unwrap_or(0.0))
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        fetch_one_row(self.pool, "SELECT id, user_id, name, muscle_group_id, sets, reps, weight FROM exercises WHERE id = ?", res.last_insert_rowid()).await
    }

    /// `PUT /api/exercises/{id}` — FULL replace via ExerciseCreate.
    pub async fn update_exercise_full(
        &self,
        id: i64,
        d: &serde_json::Value,
    ) -> Result<ExerciseRow, ApiError> {
        if !exists_id(self.pool, "exercises", id).await? {
            return Err(ApiError::NotFound("Exercise not found".into()));
        }
        sqlx::query("UPDATE exercises SET user_id = ?, name = ?, muscle_group_id = ?, sets = ?, reps = ?, weight = ? WHERE id = ?")
            .bind(d.get("user_id").and_then(serde_json::Value::as_i64).unwrap_or(1))
            .bind(d.get("name").and_then(serde_json::Value::as_str))
            .bind(d.get("muscle_group_id").and_then(serde_json::Value::as_i64))
            .bind(d.get("sets").and_then(serde_json::Value::as_i64).unwrap_or(3))
            .bind(d.get("reps").and_then(serde_json::Value::as_i64).unwrap_or(10))
            .bind(d.get("weight").and_then(serde_json::Value::as_f64).unwrap_or(0.0))
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        fetch_one_row(self.pool, "SELECT id, user_id, name, muscle_group_id, sets, reps, weight FROM exercises WHERE id = ?", id).await
    }

    /// `DELETE /api/exercises/{id}`.
    pub async fn delete_exercise(&self, id: i64) -> Result<(), ApiError> {
        if !exists_id(self.pool, "exercises", id).await? {
            return Err(ApiError::NotFound("Exercise not found".into()));
        }
        sqlx::query("DELETE FROM exercises WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// `GET /api/muscle-groups` (sort_order, id).
    pub async fn list_muscle_groups(&self) -> Result<Vec<MuscleGroupRow>, ApiError> {
        sqlx::query_as("SELECT id, user_id, name, body_part, image_3d_url, sort_order FROM muscle_groups ORDER BY sort_order, id")
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)
    }

    /// `POST /api/muscle-groups`.
    pub async fn create_muscle_group(
        &self,
        d: &serde_json::Value,
    ) -> Result<MuscleGroupRow, ApiError> {
        let user_id = d
            .get("user_id")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(1);
        let res = sqlx::query("INSERT INTO muscle_groups (user_id, name, body_part, image_3d_url, sort_order) VALUES (?, ?, ?, ?, ?)")
            .bind(user_id)
            .bind(d.get("name").and_then(serde_json::Value::as_str))
            .bind(d.get("body_part").and_then(serde_json::Value::as_str).unwrap_or("Upper"))
            .bind(d.get("image_3d_url").and_then(serde_json::Value::as_str))
            .bind(d.get("sort_order").and_then(serde_json::Value::as_i64).unwrap_or(0))
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        fetch_one_row(self.pool, "SELECT id, user_id, name, body_part, image_3d_url, sort_order FROM muscle_groups WHERE id = ?", res.last_insert_rowid()).await
    }

    /// `PUT /api/muscle-groups/{id}` — FULL replace via MuscleGroupCreate.
    pub async fn update_muscle_group_full(
        &self,
        id: i64,
        d: &serde_json::Value,
    ) -> Result<MuscleGroupRow, ApiError> {
        if !exists_id(self.pool, "muscle_groups", id).await? {
            return Err(ApiError::NotFound("Muscle group not found".into()));
        }
        sqlx::query("UPDATE muscle_groups SET user_id = ?, name = ?, body_part = ?, image_3d_url = ?, sort_order = ? WHERE id = ?")
            .bind(d.get("user_id").and_then(serde_json::Value::as_i64).unwrap_or(1))
            .bind(d.get("name").and_then(serde_json::Value::as_str))
            .bind(d.get("body_part").and_then(serde_json::Value::as_str).unwrap_or("Upper"))
            .bind(d.get("image_3d_url").and_then(serde_json::Value::as_str))
            .bind(d.get("sort_order").and_then(serde_json::Value::as_i64).unwrap_or(0))
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        fetch_one_row(self.pool, "SELECT id, user_id, name, body_part, image_3d_url, sort_order FROM muscle_groups WHERE id = ?", id).await
    }

    /// `DELETE /api/muscle-groups/{id}`.
    pub async fn delete_muscle_group(&self, id: i64) -> Result<(), ApiError> {
        if !exists_id(self.pool, "muscle_groups", id).await? {
            return Err(ApiError::NotFound("Muscle group not found".into()));
        }
        sqlx::query("DELETE FROM muscle_groups WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// `GET /api/muscle-groups/{id}/exercises`.
    pub async fn muscle_group_exercises(
        &self,
        group_id: i64,
    ) -> Result<Vec<ExerciseRow>, ApiError> {
        if !exists_id(self.pool, "muscle_groups", group_id).await? {
            return Err(ApiError::NotFound("Muscle group not found".into()));
        }
        sqlx::query_as("SELECT id, user_id, name, muscle_group_id, sets, reps, weight FROM exercises WHERE muscle_group_id = ?")
            .bind(group_id)
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)
    }

    // ── Fitness: workout splits (full PUT) ───────────────────────────────

    /// `GET /api/workout-splits` (optional week filter).
    pub async fn list_workout_splits(
        &self,
        week_number: Option<i64>,
    ) -> Result<Vec<WorkoutSplitRow>, ApiError> {
        match week_number {
            Some(w) => {
                sqlx::query_as("SELECT id, user_id, day_of_week, split_name, exercise_list, week_number FROM workout_splits WHERE week_number = ? ORDER BY week_number, day_of_week")
                    .bind(w)
                    .fetch_all(self.pool)
                    .await
                    .map_err(cortex_database::db_err)
            }
            None => {
                sqlx::query_as("SELECT id, user_id, day_of_week, split_name, exercise_list, week_number FROM workout_splits ORDER BY week_number, day_of_week")
                    .fetch_all(self.pool)
                    .await
                    .map_err(cortex_database::db_err)
            }
        }
    }

    /// `POST /api/workout-splits`.
    pub async fn create_workout_split(
        &self,
        d: &serde_json::Value,
    ) -> Result<WorkoutSplitRow, ApiError> {
        let user_id = d
            .get("user_id")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(1);
        let res = sqlx::query("INSERT INTO workout_splits (user_id, day_of_week, split_name, exercise_list, week_number) VALUES (?, ?, ?, ?, ?)")
            .bind(user_id)
            .bind(d.get("day_of_week").and_then(serde_json::Value::as_i64).unwrap_or(0))
            .bind(d.get("split_name").and_then(serde_json::Value::as_str).unwrap_or("PUSH"))
            .bind(d.get("exercise_list").and_then(serde_json::Value::as_str))
            .bind(d.get("week_number").and_then(serde_json::Value::as_i64).unwrap_or(1))
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        fetch_one_row(self.pool, "SELECT id, user_id, day_of_week, split_name, exercise_list, week_number FROM workout_splits WHERE id = ?", res.last_insert_rowid()).await
    }

    /// `PUT /api/workout-splits/{id}` — FULL replace via WorkoutSplitCreate.
    pub async fn update_workout_split_full(
        &self,
        id: i64,
        d: &serde_json::Value,
    ) -> Result<WorkoutSplitRow, ApiError> {
        if !exists_id(self.pool, "workout_splits", id).await? {
            return Err(ApiError::NotFound("Workout split not found".into()));
        }
        sqlx::query("UPDATE workout_splits SET user_id = ?, day_of_week = ?, split_name = ?, exercise_list = ?, week_number = ? WHERE id = ?")
            .bind(d.get("user_id").and_then(serde_json::Value::as_i64).unwrap_or(1))
            .bind(d.get("day_of_week").and_then(serde_json::Value::as_i64).unwrap_or(0))
            .bind(d.get("split_name").and_then(serde_json::Value::as_str).unwrap_or("PUSH"))
            .bind(d.get("exercise_list").and_then(serde_json::Value::as_str))
            .bind(d.get("week_number").and_then(serde_json::Value::as_i64).unwrap_or(1))
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        fetch_one_row(self.pool, "SELECT id, user_id, day_of_week, split_name, exercise_list, week_number FROM workout_splits WHERE id = ?", id).await
    }

    /// `DELETE /api/workout-splits/{id}`.
    pub async fn delete_workout_split(&self, id: i64) -> Result<(), ApiError> {
        if !exists_id(self.pool, "workout_splits", id).await? {
            return Err(ApiError::NotFound("Workout split not found".into()));
        }
        sqlx::query("DELETE FROM workout_splits WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    // ── Fitness: expenses / records / diet plans ─────────────────────────

    /// `GET /api/expenses` (date DESC).
    pub async fn list_expenses(&self) -> Result<Vec<ExpenseRow>, ApiError> {
        sqlx::query_as(
            "SELECT id, user_id, title, cost, date, category FROM expenses ORDER BY date DESC",
        )
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)
    }

    /// `POST /api/expenses`.
    pub async fn create_expense(&self, d: &serde_json::Value) -> Result<ExpenseRow, ApiError> {
        let user_id = d
            .get("user_id")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(1);
        let res = sqlx::query(
            "INSERT INTO expenses (user_id, title, cost, date, category) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(user_id)
        .bind(d.get("title").and_then(serde_json::Value::as_str))
        .bind(
            d.get("cost")
                .and_then(serde_json::Value::as_f64)
                .unwrap_or(0.0),
        )
        .bind(d.get("date").and_then(serde_json::Value::as_str))
        .bind(
            d.get("category")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("Supplement"),
        )
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        fetch_one_row(
            self.pool,
            "SELECT id, user_id, title, cost, date, category FROM expenses WHERE id = ?",
            res.last_insert_rowid(),
        )
        .await
    }

    /// `DELETE /api/expenses/{id}`.
    pub async fn delete_expense(&self, id: i64) -> Result<(), ApiError> {
        if !exists_id(self.pool, "expenses", id).await? {
            return Err(ApiError::NotFound("Expense not found".into()));
        }
        sqlx::query("DELETE FROM expenses WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// Expenses summary for a user (first user when None — handler resolves).
    pub async fn expenses_summary_for(
        &self,
        user: Option<&UserRecord>,
    ) -> Result<serde_json::Value, ApiError> {
        let rows: Vec<ExpenseRow> = match user {
            Some(u) => sqlx::query_as(
                "SELECT id, user_id, title, cost, date, category FROM expenses WHERE user_id = ?",
            )
            .bind(u.id)
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)?,
            None => sqlx::query_as("SELECT id, user_id, title, cost, date, category FROM expenses")
                .fetch_all(self.pool)
                .await
                .map_err(cortex_database::db_err)?,
        };
        let mut by_category: Vec<(String, f64)> = vec![
            ("Supplement".into(), 0.0),
            ("Equipment".into(), 0.0),
            ("Gym".into(), 0.0),
        ];
        let mut total = 0.0f64;
        for r in &rows {
            let cat = r.category.clone().unwrap_or_else(|| "Supplement".into());
            let cost = r.cost.unwrap_or(0.0);
            total += cost;
            if let Some(e) = by_category.iter_mut().find(|(k, _)| *k == cat) {
                e.1 += cost;
            } else {
                by_category.push((cat, cost));
            }
        }
        let mut m = serde_json::Map::new();
        for (k, v) in by_category {
            m.insert(k, serde_json::json!(p_round(v, 2)));
        }
        Ok(serde_json::json!({ "total": p_round(total, 2), "by_category": m }))
    }

    /// `GET /api/personal-records` (id ASC).
    pub async fn list_personal_records(&self) -> Result<Vec<PersonalRecordRow>, ApiError> {
        sqlx::query_as("SELECT id, user_id, exercise_name, current_weight, target_weight, unit FROM personal_records ORDER BY id")
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)
    }

    /// `POST /api/personal-records`.
    pub async fn create_personal_record(
        &self,
        d: &serde_json::Value,
    ) -> Result<PersonalRecordRow, ApiError> {
        let user_id = d
            .get("user_id")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(1);
        let res = sqlx::query("INSERT INTO personal_records (user_id, exercise_name, current_weight, target_weight, unit) VALUES (?, ?, ?, ?, ?)")
            .bind(user_id)
            .bind(d.get("exercise_name").and_then(serde_json::Value::as_str))
            .bind(d.get("current_weight").and_then(serde_json::Value::as_f64).unwrap_or(0.0))
            .bind(d.get("target_weight").and_then(serde_json::Value::as_f64).unwrap_or(0.0))
            .bind(d.get("unit").and_then(serde_json::Value::as_str).unwrap_or("kg"))
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        fetch_one_row(self.pool, "SELECT id, user_id, exercise_name, current_weight, target_weight, unit FROM personal_records WHERE id = ?", res.last_insert_rowid()).await
    }

    /// `PUT /api/personal-records/{id}` — FULL replace via PersonalRecordCreate.
    pub async fn update_personal_record_full(
        &self,
        id: i64,
        d: &serde_json::Value,
    ) -> Result<PersonalRecordRow, ApiError> {
        if !exists_id(self.pool, "personal_records", id).await? {
            return Err(ApiError::NotFound("Personal record not found".into()));
        }
        sqlx::query("UPDATE personal_records SET user_id = ?, exercise_name = ?, current_weight = ?, target_weight = ?, unit = ? WHERE id = ?")
            .bind(d.get("user_id").and_then(serde_json::Value::as_i64).unwrap_or(1))
            .bind(d.get("exercise_name").and_then(serde_json::Value::as_str))
            .bind(d.get("current_weight").and_then(serde_json::Value::as_f64).unwrap_or(0.0))
            .bind(d.get("target_weight").and_then(serde_json::Value::as_f64).unwrap_or(0.0))
            .bind(d.get("unit").and_then(serde_json::Value::as_str).unwrap_or("kg"))
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        fetch_one_row(self.pool, "SELECT id, user_id, exercise_name, current_weight, target_weight, unit FROM personal_records WHERE id = ?", id).await
    }

    /// `DELETE /api/personal-records/{id}`.
    pub async fn delete_personal_record(&self, id: i64) -> Result<(), ApiError> {
        if !exists_id(self.pool, "personal_records", id).await? {
            return Err(ApiError::NotFound("Personal record not found".into()));
        }
        sqlx::query("DELETE FROM personal_records WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    /// `GET /api/diet-plans` (sort_order, id).
    pub async fn list_diet_plans(&self) -> Result<Vec<DietPlanRow>, ApiError> {
        sqlx::query_as("SELECT id, user_id, title, is_active, sort_order FROM diet_plans ORDER BY sort_order, id")
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)
    }

    /// `GET /api/diet-plans/active` (first active in scan order, or null).
    pub async fn active_diet_plan(&self) -> Result<Option<DietPlanRow>, ApiError> {
        sqlx::query_as("SELECT id, user_id, title, is_active, sort_order FROM diet_plans WHERE is_active = 1 ORDER BY id LIMIT 1")
            .fetch_optional(self.pool)
            .await
            .map_err(cortex_database::db_err)
    }

    /// `POST /api/diet-plans` (deactivates all when is_active).
    pub async fn create_diet_plan(&self, d: &serde_json::Value) -> Result<DietPlanRow, ApiError> {
        let user_id = d
            .get("user_id")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(1);
        let is_active = d
            .get("is_active")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false);
        if is_active {
            sqlx::query("UPDATE diet_plans SET is_active = 0")
                .execute(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        }
        let res = sqlx::query(
            "INSERT INTO diet_plans (user_id, title, is_active, sort_order) VALUES (?, ?, ?, ?)",
        )
        .bind(user_id)
        .bind(d.get("title").and_then(serde_json::Value::as_str))
        .bind(is_active)
        .bind(
            d.get("sort_order")
                .and_then(serde_json::Value::as_i64)
                .unwrap_or(0),
        )
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        fetch_one_row(
            self.pool,
            "SELECT id, user_id, title, is_active, sort_order FROM diet_plans WHERE id = ?",
            res.last_insert_rowid(),
        )
        .await
    }

    /// `PUT /api/diet-plans/{id}` — FULL replace (+ deactivate-all when active).
    pub async fn update_diet_plan_full(
        &self,
        id: i64,
        d: &serde_json::Value,
    ) -> Result<DietPlanRow, ApiError> {
        if !exists_id(self.pool, "diet_plans", id).await? {
            return Err(ApiError::NotFound("Diet plan not found".into()));
        }
        let is_active = d
            .get("is_active")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false);
        if is_active {
            sqlx::query("UPDATE diet_plans SET is_active = 0")
                .execute(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        }
        sqlx::query("UPDATE diet_plans SET user_id = ?, title = ?, is_active = ?, sort_order = ? WHERE id = ?")
            .bind(d.get("user_id").and_then(serde_json::Value::as_i64).unwrap_or(1))
            .bind(d.get("title").and_then(serde_json::Value::as_str))
            .bind(is_active)
            .bind(d.get("sort_order").and_then(serde_json::Value::as_i64).unwrap_or(0))
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        fetch_one_row(
            self.pool,
            "SELECT id, user_id, title, is_active, sort_order FROM diet_plans WHERE id = ?",
            id,
        )
        .await
    }

    /// `DELETE /api/diet-plans/{id}`.
    pub async fn delete_diet_plan(&self, id: i64) -> Result<(), ApiError> {
        if !exists_id(self.pool, "diet_plans", id).await? {
            return Err(ApiError::NotFound("Diet plan not found".into()));
        }
        sqlx::query("DELETE FROM diet_plans WHERE id = ?")
            .bind(id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(())
    }

    // ── Fitness hub / weight goal / membership ───────────────────────────

    /// `PUT /api/users/{id}/weight-goal` (partial keys, raw dict semantics).
    pub async fn update_weight_goal(
        &self,
        user_id: i64,
        fields: &[(String, serde_json::Value)],
    ) -> Result<serde_json::Value, ApiError> {
        let user = self
            .user_by_id(user_id)
            .await?
            .ok_or_else(|| ApiError::NotFound("User not found".into()))?;
        if !fields.is_empty() {
            let sets: Vec<String> = fields.iter().map(|(c, _)| format!("{c} = ?")).collect();
            let sql = format!("UPDATE users SET {} WHERE id = ?", sets.join(", "));
            let mut q = sqlx::query(&sql);
            for (_, v) in fields {
                q = bind_json(q, v);
            }
            q = q.bind(user_id);
            q.execute(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        }
        let _ = user;
        let updated = self.user_by_id(user_id).await?.expect("user exists");
        Ok(weight_progress_of(&updated).unwrap_or_else(|| {
            serde_json::json!({"initial": null, "current": null, "target": null, "percent": 0.0})
        }))
    }

    /// `GET /api/users/{id}/weight-goal`.
    pub async fn weight_goal(&self, user_id: i64) -> Result<serde_json::Value, ApiError> {
        let user = self
            .user_by_id(user_id)
            .await?
            .ok_or_else(|| ApiError::NotFound("User not found".into()))?;
        Ok(weight_progress_of(&user).unwrap_or_else(|| {
            serde_json::json!({"initial": null, "current": null, "target": null, "percent": 0.0})
        }))
    }

    /// `GET /api/users/{id}/membership`.
    pub async fn membership(&self, user_id: i64) -> Result<serde_json::Value, ApiError> {
        let user = self
            .user_by_id(user_id)
            .await?
            .ok_or_else(|| ApiError::NotFound("User not found".into()))?;
        Ok(membership_info_of(&user))
    }

    /// Habit heatmap JSON with cache read/write-back (fitness_hub parity).
    /// Returns the 49-day grid for one habit and refreshes `heatmap_data`
    /// when the cached window is stale (Python mutates during GET).
    pub async fn habit_heatmap_grid(
        &self,
        habit_id: i64,
        days: i64,
    ) -> Result<Vec<serde_json::Value>, ApiError> {
        let today = Local::now().date_naive();
        let start = today - chrono::Duration::days(days - 1);
        let cached: Option<(Option<String>,)> =
            sqlx::query_as("SELECT heatmap_data FROM habits WHERE id = ?")
                .bind(habit_id)
                .fetch_optional(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        if let Some((Some(raw),)) = &cached {
            if let Ok(serde_json::Value::Array(arr)) =
                serde_json::from_str::<serde_json::Value>(raw)
            {
                if arr.len() as i64 == days {
                    let first_ok = arr
                        .first()
                        .and_then(|c| c.get("date"))
                        .and_then(serde_json::Value::as_str)
                        == Some(start.format("%Y-%m-%d").to_string().as_str());
                    let last_ok = arr
                        .last()
                        .and_then(|c| c.get("date"))
                        .and_then(serde_json::Value::as_str)
                        == Some(today.format("%Y-%m-%d").to_string().as_str());
                    if first_ok && last_ok {
                        return Ok(arr);
                    }
                }
            }
        }
        // NOTE: `completed` is stored as INTEGER 0/1 in SQLite; decoding it
        // as Option<bool> fails at runtime, so decode as i64 and map != 0.
        let logs: Vec<(NaiveDate, Option<i64>, Option<i64>)> = sqlx::query_as(
            "SELECT date, completed, count FROM habit_logs WHERE habit_id = ? AND date >= ? AND date <= ?",
        )
        .bind(habit_id)
        .bind(start)
        .bind(today)
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let mut by_date: std::collections::HashMap<String, (bool, i64)> =
            std::collections::HashMap::new();
        for (d, done, count) in logs {
            by_date.insert(
                d.format("%Y-%m-%d").to_string(),
                (done.unwrap_or(0) != 0, count.unwrap_or(0)),
            );
        }
        let mut grid = Vec::new();
        for i in 0..days {
            let day = start + chrono::Duration::days(i);
            let key = day.format("%Y-%m-%d").to_string();
            let (completed, count) = by_date.get(&key).copied().unwrap_or((false, 0));
            grid.push(serde_json::json!({
                "date": key,
                "completed": completed,
                "count": count,
            }));
        }
        let stored = serde_json::to_string(&grid).unwrap_or_else(|_| "[]".into());
        sqlx::query("UPDATE habits SET heatmap_data = ? WHERE id = ?")
            .bind(stored)
            .bind(habit_id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(grid)
    }

    /// `GET /api/fitness/week-actuals` (vault_root optional for daily-life scan).
    pub async fn fitness_week_actuals(
        &self,
        week_start: Option<NaiveDate>,
        vault_daily_life_root: Option<std::path::PathBuf>,
    ) -> Result<serde_json::Value, ApiError> {
        let user = self.first_user().await?;
        let today = Local::now().date_naive();
        let start = week_start.unwrap_or_else(|| monday_of(today));
        let end = start + chrono::Duration::days(7);
        let workouts: Vec<WorkoutRow> = match &user {
            Some(u) => sqlx::query_as(&format!(
                "SELECT {WORKOUT_COLS} FROM workouts WHERE date >= ? AND date < ? AND user_id = ?"
            ))
            .bind(start)
            .bind(end)
            .bind(u.id)
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)?,
            None => sqlx::query_as(&format!(
                "SELECT {WORKOUT_COLS} FROM workouts WHERE date >= ? AND date < ?"
            ))
            .bind(start)
            .bind(end)
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)?,
        };
        let mut by_date: std::collections::HashMap<String, Vec<WorkoutRow>> =
            std::collections::HashMap::new();
        for w in workouts {
            by_date
                .entry(w.date.format("%Y-%m-%d").to_string())
                .or_default()
                .push(w);
        }
        let keywords = [
            "workout", "gym", "trained", "bench", "squat", "deadlift", "run", "push", "pull",
            "leg day",
        ];
        let labels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
        let mut days = Vec::new();
        for dow in 0..6i64 {
            let day = start + chrono::Duration::days(dow);
            let key = day.format("%Y-%m-%d").to_string();
            let day_workouts = by_date.get(&key).cloned().unwrap_or_default();
            let mut note_mentions = false;
            if let Some(root) = &vault_daily_life_root {
                let path = root.join(format!("{key}.md"));
                if path.is_file() {
                    if let Ok(text) = std::fs::read_to_string(&path) {
                        let folded = text.to_lowercase();
                        note_mentions = keywords.iter().any(|k| folded.contains(k));
                    }
                }
            }
            let total: i64 = day_workouts.iter().map(|w| w.duration_minutes).sum();
            days.push(serde_json::json!({
                "day": labels[dow as usize],
                "day_of_week": dow,
                "date": key,
                "workouts": day_workouts.iter().map(|w| serde_json::json!({
                    "id": w.id,
                    "type": w.type_,
                    "duration_minutes": w.duration_minutes,
                    "calories": w.calories,
                })).collect::<Vec<_>>(),
                "total_minutes": total,
                "logged": !day_workouts.is_empty() || note_mentions,
                "vault_mentions": note_mentions,
            }));
        }
        Ok(serde_json::json!({
            "week_start": start.format("%Y-%m-%d").to_string(),
            "days": days,
        }))
    }

    /// `GET /api/fitness-hub/summary` (first user; unscoped when no user).
    pub async fn fitness_hub_summary(&self) -> Result<serde_json::Value, ApiError> {
        let user = self.first_user().await?;
        let uid = user.as_ref().map(|u| u.id);
        // weight goal
        let weight_goal = user.as_ref().and_then(weight_progress_of);
        // pr tracker
        let prs: Vec<PersonalRecordRow> = match uid {
            Some(id) => {
                sqlx::query_as("SELECT id, user_id, exercise_name, current_weight, target_weight, unit FROM personal_records WHERE user_id = ?")
                    .bind(id)
                    .fetch_all(self.pool)
                    .await
                    .map_err(cortex_database::db_err)?
            }
            None => {
                sqlx::query_as("SELECT id, user_id, exercise_name, current_weight, target_weight, unit FROM personal_records")
                    .fetch_all(self.pool)
                    .await
                    .map_err(cortex_database::db_err)?
            }
        };
        let pr_tracker: Vec<serde_json::Value> = prs
            .iter()
            .map(|r| {
                let cur = r.current_weight.unwrap_or(0.0);
                let tgt = r.target_weight.unwrap_or(0.0);
                let percent = if tgt != 0.0 {
                    p_round(cur / tgt * 100.0, 1).clamp(0.0, 100.0)
                } else {
                    0.0
                };
                serde_json::json!({
                    "id": r.id,
                    "exercise_name": r.exercise_name,
                    "current_weight": r.current_weight,
                    "target_weight": r.target_weight,
                    "unit": r.unit,
                    "percent": percent,
                })
            })
            .collect();
        // membership
        let membership = match &user {
            Some(u) => membership_info_of(u),
            None => serde_json::json!({
                "membership_status": "Active",
                "next_payment_date": null,
                "days_to_payment": null,
            }),
        };
        // diet plans
        let diet_rows: Vec<DietPlanRow> = match uid {
            Some(id) => {
                sqlx::query_as("SELECT id, user_id, title, is_active, sort_order FROM diet_plans WHERE user_id = ? ORDER BY sort_order, id")
                    .bind(id)
                    .fetch_all(self.pool)
                    .await
                    .map_err(cortex_database::db_err)?
            }
            None => self.list_diet_plans().await?,
        };
        let diet_plans: Vec<serde_json::Value> = diet_rows
            .iter()
            .map(|p| {
                serde_json::json!({
                    "id": p.id,
                    "title": p.title,
                    "is_active": p.is_active,
                    "sort_order": p.sort_order,
                })
            })
            .collect();
        // expenses
        let expenses = self.expenses_summary_for(user.as_ref()).await?;
        // weekly splits weeks 1 and 2
        let mut weekly_split = serde_json::Map::new();
        for week in [1i64, 2] {
            weekly_split.insert(week.to_string(), self.weekly_split_for(uid, week).await?);
        }
        // muscle groups
        let groups = self.muscle_group_overview(uid).await?;
        // spec habits (unscoped by-name lookup like Python)
        let spec_names = [
            "Workout",
            "3000 Kcal Diet",
            "Drink 4L water",
            "Take all supplements",
        ];
        let all_habits: Vec<Habit> = sqlx::query_as(
            "SELECT id, name, description, frequency, target_count, current_streak, longest_streak, user_id, color_theme, is_archived, habit_type, xp_reward, xp_penalty, image_url, days_caught, goal, heatmap_data, archived_reason, archived_document_id FROM habits",
        )
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let mut spec_habits = Vec::new();
        for name in spec_names {
            if let Some(h) = all_habits.iter().find(|h| h.name == name) {
                let grid = self.habit_heatmap_grid(h.id, 49).await?;
                let completed = grid
                    .iter()
                    .filter(|c| c["completed"].as_bool().unwrap_or(false))
                    .count() as i64;
                let percent = if grid.is_empty() {
                    0.0
                } else {
                    p_round(completed as f64 / grid.len() as f64 * 100.0, 1)
                };
                spec_habits.push(serde_json::json!({
                    "id": h.id,
                    "name": h.name,
                    "goal": h.goal,
                    "days_completed": completed,
                    "percent": percent,
                    "heatmap_7x7": grid,
                }));
            }
        }
        Ok(serde_json::json!({
            "weight_goal": weight_goal,
            "pr_tracker": pr_tracker,
            "membership": membership,
            "diet_plans": diet_plans,
            "expenses_summary": expenses,
            "weekly_split": weekly_split,
            "muscle_groups": groups,
            "spec_habits": spec_habits,
        }))
    }

    /// Weekly split Mon-Sat for one week number (first row per day wins).
    pub async fn weekly_split_for(
        &self,
        user_id: Option<i64>,
        week_number: i64,
    ) -> Result<serde_json::Value, ApiError> {
        let rows: Vec<WorkoutSplitRow> = match user_id {
            Some(id) => {
                sqlx::query_as("SELECT id, user_id, day_of_week, split_name, exercise_list, week_number FROM workout_splits WHERE week_number = ? AND user_id = ? ORDER BY day_of_week, id")
                    .bind(week_number)
                    .bind(id)
                    .fetch_all(self.pool)
                    .await
                    .map_err(cortex_database::db_err)?
            }
            None => {
                sqlx::query_as("SELECT id, user_id, day_of_week, split_name, exercise_list, week_number FROM workout_splits WHERE week_number = ? ORDER BY day_of_week, id")
                    .bind(week_number)
                    .fetch_all(self.pool)
                    .await
                    .map_err(cortex_database::db_err)?
            }
        };
        let mut by_day: std::collections::HashMap<i64, (String, serde_json::Value)> =
            std::collections::HashMap::new();
        for r in rows {
            let dow = r.day_of_week.unwrap_or(0);
            by_day.entry(dow).or_insert_with(|| {
                let parsed: serde_json::Value = r
                    .exercise_list
                    .as_deref()
                    .and_then(|s| serde_json::from_str(s).ok())
                    .unwrap_or_else(|| serde_json::json!([]));
                (r.split_name.clone().unwrap_or_default(), parsed)
            });
        }
        let labels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
        let mut out = Vec::new();
        for dow in 0..6i64 {
            let (split_name, exercises) = by_day
                .get(&dow)
                .cloned()
                .unwrap_or_else(|| ("REST".to_string(), serde_json::json!([])));
            out.push(serde_json::json!({
                "day": labels[dow as usize],
                "day_of_week": dow,
                "split_name": split_name,
                "exercises": exercises,
            }));
        }
        Ok(serde_json::json!(out))
    }

    /// Muscle group overview with exercise counts (global counts, Python parity).
    pub async fn muscle_group_overview(
        &self,
        user_id: Option<i64>,
    ) -> Result<serde_json::Value, ApiError> {
        let groups: Vec<MuscleGroupRow> = match user_id {
            Some(id) => {
                sqlx::query_as("SELECT id, user_id, name, body_part, image_3d_url, sort_order FROM muscle_groups WHERE user_id = ? ORDER BY sort_order, id")
                    .bind(id)
                    .fetch_all(self.pool)
                    .await
                    .map_err(cortex_database::db_err)?
            }
            None => self.list_muscle_groups().await?,
        };
        let counts: Vec<(Option<i64>, i64)> = sqlx::query_as(
            "SELECT muscle_group_id, COUNT(*) FROM exercises GROUP BY muscle_group_id",
        )
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let mut out = Vec::new();
        for g in groups {
            let n = counts
                .iter()
                .find(|(gid, _)| *gid == Some(g.id))
                .map(|(_, c)| *c)
                .unwrap_or(0);
            out.push(serde_json::json!({
                "id": g.id,
                "name": g.name,
                "body_part": g.body_part,
                "image_3d_url": g.image_3d_url,
                "exercise_count": n,
            }));
        }
        Ok(serde_json::json!(out))
    }
}

// ── WB3 part 4: aggregates + profile + auth ────────────────────────────────

/// Habit row projection for fitness-hub spec habits (subset of `Habit`).
/// Reuses the existing Habit struct via a dedicated query in the repo fn.

impl<'p> ProductivityExt<'p> {
    // ── Analytics (unscoped) ─────────────────────────────────────────────

    /// Focus minutes by ISO date from pomodoro + micro_sessions (all users).
    pub async fn focus_minutes_by_day(
        &self,
    ) -> Result<std::collections::HashMap<String, i64>, ApiError> {
        let pomos: Vec<(Option<String>, Option<i64>)> = sqlx::query_as(
            "SELECT start_time, duration_minutes FROM pomodoro_sessions WHERE completed = 1",
        )
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let mut by_date: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
        for (start, dur) in pomos {
            let Some(start) = start else { continue };
            let Some(dt) = parse_stored_dt(&start) else {
                continue;
            };
            let key = dt.date().format("%Y-%m-%d").to_string();
            *by_date.entry(key).or_insert(0) += dur.unwrap_or(0);
        }
        let micros: Vec<(Option<String>, Option<i64>)> = sqlx::query_as(
            "SELECT completed_at, duration_mins FROM micro_sessions WHERE status = 'done' AND completed_at IS NOT NULL",
        )
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        for (done, dur) in micros {
            let Some(done) = done else { continue };
            let Some(dt) = parse_stored_dt(&done) else {
                continue;
            };
            let key = dt.date().format("%Y-%m-%d").to_string();
            *by_date.entry(key).or_insert(0) += dur.unwrap_or(0);
        }
        Ok(by_date)
    }

    /// `GET /api/analytics/summary` (includes cumulative GPA via academics).
    pub async fn analytics_summary(&self) -> Result<serde_json::Value, ApiError> {
        let user = self.first_user().await?;
        let pomos: Vec<(Option<String>, Option<i64>)> = sqlx::query_as(
            "SELECT start_time, duration_minutes FROM pomodoro_sessions WHERE completed = 1",
        )
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let week_ago = Local::now().naive_local() - chrono::Duration::days(7);
        let mut total: i64 = pomos.iter().map(|(_, d)| d.unwrap_or(0)).sum();
        let mut weekly: i64 = pomos
            .iter()
            .filter(|(s, _)| {
                s.as_deref()
                    .and_then(parse_stored_dt)
                    .map(|dt| dt >= week_ago)
                    .unwrap_or(false)
            })
            .map(|(_, d)| d.unwrap_or(0))
            .sum();
        let micros: Vec<(Option<String>, Option<i64>)> = sqlx::query_as(
            "SELECT completed_at, duration_mins FROM micro_sessions WHERE status = 'done' AND completed_at IS NOT NULL",
        )
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        total += micros.iter().map(|(_, d)| d.unwrap_or(0)).sum::<i64>();
        weekly += micros
            .iter()
            .filter(|(s, _)| {
                s.as_deref()
                    .and_then(parse_stored_dt)
                    .map(|dt| dt >= week_ago)
                    .unwrap_or(false)
            })
            .map(|(_, d)| d.unwrap_or(0))
            .sum::<i64>();
        // Python: completed = status == 'Completed' over all assignments
        let (done, all): (i64, i64) = sqlx::query_as(
            "SELECT SUM(CASE WHEN status = 'Completed' THEN 1 ELSE 0 END), COUNT(*) FROM assignments",
        )
        .fetch_one(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let completion_rate = if all > 0 {
            p_round(done as f64 / all as f64 * 100.0, 1)
        } else {
            0.0
        };
        let gpa = self.cumulative_gpa_all().await?;
        Ok(serde_json::json!({
            "total_focus_minutes": total,
            "weekly_focus_minutes": weekly,
            "completed_assignments": done,
            "total_assignments": all,
            "completion_rate": completion_rate,
            "gpa": gpa,
            "total_xp": user.as_ref().and_then(|u| u.total_xp).unwrap_or(0),
            "level": user.as_ref().and_then(|u| u.current_level).unwrap_or(0),
            "current_streak": user.as_ref().and_then(|u| u.current_streak).unwrap_or(0),
        }))
    }

    /// Cumulative GPA over all courses (grade_calc parity via academics fns
    /// reimplemented locally to avoid a crate cycle — identical math).
    pub async fn cumulative_gpa_all(&self) -> Result<Option<f64>, ApiError> {
        let courses: Vec<(i64, Option<i64>)> = sqlx::query_as("SELECT id, credits FROM courses")
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        let mut pairs: Vec<(f64, i64)> = Vec::new();
        for (cid, credits) in courses {
            let grades: Vec<(Option<f64>, Option<f64>, Option<i64>)> = sqlx::query_as(
                "SELECT points_earned, points_possible, category_id FROM grades WHERE course_id = ?",
            )
            .bind(cid)
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
            let weights: Vec<(i64, Option<f64>)> =
                sqlx::query_as("SELECT id, weight FROM course_weights WHERE course_id = ?")
                    .bind(cid)
                    .fetch_all(self.pool)
                    .await
                    .map_err(cortex_database::db_err)?;
            let g: Vec<(f64, f64, Option<i64>)> = grades
                .iter()
                .map(|(e, p, c)| (e.unwrap_or(0.0), p.unwrap_or(0.0), *c))
                .collect();
            let w: Vec<(i64, f64)> = weights
                .iter()
                .map(|(id, wt)| (*id, wt.unwrap_or(0.0)))
                .collect();
            if let Some((pct, _, _, _, _)) = crate::wb3_grade_calc::calculate_course_grade(&g, &w) {
                pairs.push((pct, credits.unwrap_or(3)));
            }
        }
        Ok(crate::wb3_grade_calc::cumulative_gpa(&pairs))
    }

    /// `GET /api/analytics/weekly-focus`.
    pub async fn analytics_weekly_focus(&self, weeks: i64) -> Result<serde_json::Value, ApiError> {
        let by_date = self.focus_minutes_by_day().await?;
        let today = Local::now().date_naive();
        let mut buckets: Vec<serde_json::Value> = Vec::new();
        let mut index: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
        for offset in (0..weeks).rev() {
            let monday = monday_of(today) - chrono::Duration::weeks(offset);
            let key = monday.format("%Y-%m-%d").to_string();
            index.insert(key.clone(), buckets.len());
            buckets.push(serde_json::json!({
                "week": key.clone(),
                "label": key,
                "minutes": 0,
            }));
        }
        for (key, minutes) in &by_date {
            let Ok(d) = NaiveDate::parse_from_str(key, "%Y-%m-%d") else {
                continue;
            };
            let monday = monday_of(d).format("%Y-%m-%d").to_string();
            if let Some(&i) = index.get(&monday) {
                let cur = buckets[i]["minutes"].as_i64().unwrap_or(0);
                buckets[i]["minutes"] = serde_json::json!(cur + minutes);
            }
        }
        Ok(serde_json::json!(buckets))
    }

    /// `GET /api/analytics/heatmap`.
    pub async fn analytics_heatmap(&self, weeks: i64) -> Result<serde_json::Value, ApiError> {
        let by_date = self.focus_minutes_by_day().await?;
        let today = Local::now().date_naive();
        let mut out = Vec::new();
        for i in (0..weeks * 7).rev() {
            let d = today - chrono::Duration::days(i);
            let key = d.format("%Y-%m-%d").to_string();
            out.push(serde_json::json!({
                "date": key.clone(),
                "minutes": by_date.get(&key).copied().unwrap_or(0),
            }));
        }
        Ok(serde_json::json!(out))
    }

    // ── Leaderboard ──────────────────────────────────────────────────────

    /// `GET /api/leaderboard` (owner-resolved single entry).
    pub async fn leaderboard(&self, limit: i64) -> Result<serde_json::Value, ApiError> {
        let owner = self.owner_user().await?;
        let char: Option<CharacterRow> = sqlx::query_as(&format!(
            "SELECT {CHARACTER_COLS} FROM characters WHERE user_id = ? ORDER BY id LIMIT 1"
        ))
        .bind(owner.id)
        .fetch_optional(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let name = if !owner.name.is_empty() {
            owner.name.clone()
        } else if let Some(u) = &owner.username {
            u.clone()
        } else {
            "Owner".to_string()
        };
        let avatar_class = char
            .as_ref()
            .and_then(|c| c.class_name.clone())
            .or_else(|| owner.avatar_class.clone());
        let level = char
            .as_ref()
            .and_then(|c| c.level)
            .or(owner.current_level)
            .unwrap_or(1);
        let level = if level == 0 { 1 } else { level };
        let entry = serde_json::json!({
            "rank": 1,
            "user_id": owner.id,
            "name": name,
            "username": owner.username,
            "avatar_class": avatar_class,
            "level": level,
            "current_streak": owner.current_streak.unwrap_or(0),
            "total_xp": owner.total_xp.unwrap_or(0),
            "me": true,
        });
        let total_users = if owner.total_xp.unwrap_or(0) != 0 {
            1
        } else {
            0
        };
        Ok(serde_json::json!({
            "items": [entry],
            "me": {
                "user_id": owner.id,
                "total_xp": owner.total_xp.unwrap_or(0),
                "rank": 1,
                "percentile": 100.0,
                "total_users": total_users,
            },
        }))
    }

    // ── Life planner ─────────────────────────────────────────────────────

    /// `GET /api/life-planner/summary`.
    pub async fn life_planner_summary(&self) -> Result<serde_json::Value, ApiError> {
        let dates: Vec<(NaiveDate,)> = sqlx::query_as(
            "SELECT DISTINCT date FROM habit_logs WHERE completed = 1 ORDER BY date ASC",
        )
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let active: Vec<NaiveDate> = dates.into_iter().map(|(d,)| d).collect();
        let mut longest = 0i64;
        let mut run = 0i64;
        let mut prev: Option<NaiveDate> = None;
        for d in &active {
            if let Some(p) = prev {
                if (*d - p).num_days() == 1 {
                    run += 1;
                } else {
                    run = 1;
                }
            } else {
                run = 1;
            }
            longest = longest.max(run);
            prev = Some(*d);
        }
        let today = Local::now().date_naive();
        let current_streak = match active.last() {
            Some(last) if *last == today || *last == today - chrono::Duration::days(1) => run,
            _ => 0,
        };
        let daily: Option<(Option<i64>, Option<String>)> = sqlx::query_as(
            "SELECT time_focused, status FROM daily_logs WHERE date = ? ORDER BY id LIMIT 1",
        )
        .bind(today)
        .fetch_optional(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let tasks_due: (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM tasks WHERE due_date = ? AND status != 'Completed'",
        )
        .bind(today)
        .fetch_one(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let goals_active: (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM goals WHERE is_completed = 0")
                .fetch_one(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        let habits_active: (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM habits WHERE is_archived = 0")
                .fetch_one(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        let areas: Vec<(i64, String, Option<f64>)> = sqlx::query_as(
            "SELECT id, name, progress_percent FROM life_areas ORDER BY sort_order ASC",
        )
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        Ok(serde_json::json!({
            "current_streak": current_streak,
            "longest_streak": longest,
            "daily_log_today": {
                "date": today.format("%Y-%m-%d").to_string(),
                "time_focused": daily.as_ref().and_then(|(t, _)| *t).unwrap_or(0),
                "status": daily.as_ref().and_then(|(_, s)| s.clone()).unwrap_or_else(|| "active".into()),
            },
            "tasks_due_today": tasks_due.0,
            "habits_active": habits_active.0,
            "goals_active": goals_active.0,
            "life_area_progress": areas.iter().map(|(id, name, pct)| serde_json::json!({
                "id": id,
                "name": name,
                "progress_percent": pct.unwrap_or(0.0),
            })).collect::<Vec<_>>(),
        }))
    }

    /// `GET /api/quick-tasks`.
    pub async fn quick_tasks(&self) -> Result<serde_json::Value, ApiError> {
        let today = Local::now().date_naive();
        let reminders: Vec<(i64, String, Option<String>, NaiveDate, Option<bool>)> =
            sqlx::query_as(
                "SELECT id, title, time, date, is_completed FROM reminders WHERE is_completed = 0",
            )
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        let tasks: Vec<(i64, String, Option<NaiveDate>, String)> = sqlx::query_as(
            "SELECT id, title, due_date, status FROM tasks WHERE status != 'Completed'",
        )
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let events: Vec<(i64, String, Option<String>, NaiveDate, Option<bool>)> =
            sqlx::query_as("SELECT id, title, time, date, is_completed FROM events WHERE date = ?")
                .bind(today)
                .fetch_all(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        let mut items: Vec<serde_json::Value> = Vec::new();
        for (id, title, time, date, done) in &reminders {
            items.push(serde_json::json!({
                "id": id,
                "type": "reminder",
                "title": title,
                "time": time.as_deref().map(normalize_time_str),
                "date": date.format("%Y-%m-%d").to_string(),
                "completed": done.unwrap_or(false),
            }));
        }
        for (id, title, due, status) in &tasks {
            items.push(serde_json::json!({
                "id": id,
                "type": "task",
                "title": title,
                "time": null,
                "date": due.map(|d| d.format("%Y-%m-%d").to_string()),
                "completed": status == "Completed",
            }));
        }
        for (id, title, time, date, done) in &events {
            items.push(serde_json::json!({
                "id": id,
                "type": "event",
                "title": title,
                "time": time.as_deref().map(normalize_time_str),
                "date": date.format("%Y-%m-%d").to_string(),
                "completed": done.unwrap_or(false),
            }));
        }
        items.sort_by(|a, b| {
            let ka = (
                a["time"].as_str().unwrap_or("23:59:59").to_string(),
                a["type"].as_str().unwrap_or("").to_string(),
            );
            let kb = (
                b["time"].as_str().unwrap_or("23:59:59").to_string(),
                b["type"].as_str().unwrap_or("").to_string(),
            );
            ka.cmp(&kb)
        });
        Ok(serde_json::json!(items))
    }

    // ── Quest centre ─────────────────────────────────────────────────────

    /// `GET /api/quest-centre/status-window`.
    pub async fn quest_centre_status_window(&self) -> Result<serde_json::Value, ApiError> {
        let char: Option<CharacterRow> = sqlx::query_as(&format!(
            "SELECT {CHARACTER_COLS} FROM characters ORDER BY id LIMIT 1"
        ))
        .fetch_optional(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let today = Local::now().date_naive();
        let (character, xp_to_next) = match &char {
            Some(c) => {
                let user = self.user_by_id(c.user_id).await?;
                let xp = c.xp.unwrap_or(0);
                let xp_next = 1000 - xp.rem_euclid(1000);
                (
                    serde_json::json!({
                        "id": c.id,
                        "name": c.name,
                        "class_name": c.class_name,
                        "level": c.level,
                        "xp": c.xp,
                        "avatar_class": user.as_ref().and_then(|u| u.avatar_class.clone()),
                        "current_streak": user.as_ref().and_then(|u| u.current_streak),
                    }),
                    serde_json::json!(xp_next),
                )
            }
            None => (serde_json::Value::Null, serde_json::Value::Null),
        };
        let due_today: Vec<QuestRow> = sqlx::query_as(&format!(
            "SELECT {QUEST_COLS} FROM quests WHERE due_date = ? ORDER BY id"
        ))
        .bind(today)
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let completed_all: Vec<QuestRow> = sqlx::query_as(&format!(
            "SELECT {QUEST_COLS} FROM quests WHERE status = 'Completed' ORDER BY id"
        ))
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let mut seen: std::collections::HashSet<i64> = std::collections::HashSet::new();
        let mut today_tasks = Vec::new();
        for q in due_today.iter().chain(completed_all.iter()) {
            if !seen.insert(q.id) {
                continue;
            }
            let done = matches!(q.status.as_deref(), Some("Done") | Some("Completed"));
            let completed_today = done
                && q.updated_at
                    .as_deref()
                    .and_then(parse_stored_dt)
                    .map(|dt| dt.date() == today)
                    .unwrap_or(false);
            if done && !completed_today {
                continue;
            }
            today_tasks.push(serde_json::json!({
                "id": q.id,
                "title": q.title,
                "status": q.status,
                "due_date": q.due_date.map(|d| d.format("%Y-%m-%d").to_string()),
                "xp_reward": q.xp_reward,
            }));
        }
        Ok(serde_json::json!({
            "character": character,
            "xp_to_next": xp_to_next,
            "today_tasks": today_tasks,
        }))
    }

    /// `GET /api/quest-centre/progress`.
    pub fn quest_centre_progress(&self) -> serde_json::Value {
        let today = Local::now().date_naive();
        let now = Local::now().naive_local();
        let year_start = NaiveDate::from_ymd_opt(today.year(), 1, 1).unwrap();
        let year_end = NaiveDate::from_ymd_opt(today.year() + 1, 1, 1).unwrap();
        let year_pct = (((today - year_start).num_days() as f64)
            / ((year_end - year_start).num_days() as f64)
            * 100.0)
            .round_ties_even() as i64;
        let days_in_month = days_in_month(today.year(), today.month());
        let month_pct =
            (((today.day() - 1) as f64 / days_in_month as f64) * 100.0).round_ties_even() as i64;
        let week_pct = ((weekday_mon0(today) as f64 / 7.0) * 100.0).round_ties_even() as i64;
        let day_pct = (((now.hour() as f64 + now.minute() as f64 / 60.0) / 24.0) * 100.0)
            .round_ties_even() as i64;
        serde_json::json!({
            "year": year_pct,
            "month": month_pct,
            "week": week_pct,
            "day": day_pct,
        })
    }

    /// `GET /api/quest-centre/priority-window`.
    pub async fn quest_centre_priority_window(&self) -> Result<serde_json::Value, ApiError> {
        let mut buckets: std::collections::HashMap<String, Vec<serde_json::Value>> =
            std::collections::HashMap::new();
        buckets.insert("High".into(), Vec::new());
        buckets.insert("Medium".into(), Vec::new());
        buckets.insert("Low".into(), Vec::new());
        let quests: Vec<QuestRow> = sqlx::query_as(&format!(
            "SELECT {QUEST_COLS} FROM quests WHERE status NOT IN ('Done', 'Completed')"
        ))
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        for q in &quests {
            let prio = py_capitalize(q.priority.as_deref().unwrap_or("Medium"));
            if let Some(v) = buckets.get_mut(&prio) {
                v.push(serde_json::json!({
                    "title": q.title,
                    "time_estimate": q.time_estimate,
                    "id": q.id,
                    "kind": "quest",
                }));
            }
        }
        let tasks: Vec<(i64, String, Option<String>)> = sqlx::query_as(
            "SELECT id, title, priority_tag FROM tasks WHERE status NOT IN ('Done', 'Completed')",
        )
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        for (id, title, prio) in &tasks {
            let key = py_capitalize(prio.as_deref().unwrap_or("Medium"));
            if let Some(v) = buckets.get_mut(&key) {
                v.push(serde_json::json!({
                    "title": title,
                    "time_estimate": null,
                    "id": id,
                    "kind": "task",
                }));
            }
        }
        Ok(serde_json::json!({
            "High": buckets.remove("High").unwrap_or_default(),
            "Medium": buckets.remove("Medium").unwrap_or_default(),
            "Low": buckets.remove("Low").unwrap_or_default(),
        }))
    }

    /// `GET /api/quest-centre/quick-actions` (static).
    pub fn quest_centre_quick_actions() -> serde_json::Value {
        serde_json::json!({
            "actions": [
                {"label": "Add New Quest", "kind": "quest", "route": "/quests"},
                {"label": "Add New Mission", "kind": "mission", "route": "/missions"},
                {"label": "Add New Life Area", "kind": "life_area", "route": "/life-areas"},
                {"label": "Add New Reward", "kind": "reward", "route": "/rewards"},
            ]
        })
    }

    /// `GET /api/quest-centre/life-areas`.
    pub async fn quest_centre_life_areas(&self) -> Result<serde_json::Value, ApiError> {
        let rows: Vec<LifeAreaRow> = sqlx::query_as(&format!(
            "SELECT {LIFE_AREA_COLS} FROM life_areas ORDER BY sort_order, id"
        ))
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let today = Local::now().date_naive();
        let mut out = Vec::new();
        for a in &rows {
            let days_since = a
                .created_at
                .as_deref()
                .and_then(parse_stored_dt)
                .map(|dt| (today - dt.date()).num_days())
                .unwrap_or(0);
            let complete_in_days: Option<i64> = if a.status.as_deref() == Some("Completed") {
                Some(0)
            } else {
                a.target_days.map(|t| (t - days_since).max(0))
            };
            out.push(serde_json::json!({
                "id": a.id,
                "name": a.name,
                "goal": a.goal,
                "description": a.description,
                "image_url": a.image_url,
                "progress_percent": a.progress_percent,
                "target_days": a.target_days,
                "status": a.status,
                "sort_order": a.sort_order,
                "complete_in_days": complete_in_days,
            }));
        }
        Ok(serde_json::json!(out))
    }

    /// `GET /api/quest-centre/calendar`.
    pub async fn quest_centre_calendar(&self) -> Result<serde_json::Value, ApiError> {
        let quests: Vec<QuestRow> = sqlx::query_as(&format!(
            "SELECT {QUEST_COLS} FROM quests WHERE due_date IS NOT NULL ORDER BY due_date, id"
        ))
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let mut grouped: Vec<(String, Vec<serde_json::Value>)> = Vec::new();
        for q in &quests {
            let day = q
                .due_date
                .map(|d| d.format("%Y-%m-%d").to_string())
                .unwrap_or_default();
            let item = serde_json::json!({
                "id": q.id,
                "title": q.title,
                "status": q.status,
                "priority": q.priority,
                "category": q.category,
                "xp_reward": q.xp_reward,
            });
            if let Some((_, items)) = grouped.iter_mut().find(|(d, _)| *d == day) {
                items.push(item);
            } else {
                grouped.push((day, vec![item]));
            }
        }
        // created_at ties in sort are irrelevant here (due_date,id order)
        let quests_by_date: Vec<serde_json::Value> = grouped
            .into_iter()
            .map(|(date, items)| serde_json::json!({"date": date, "quests": items}))
            .collect();
        let events: Vec<(i64, String, Option<i64>, Option<String>, Option<String>, Option<String>, Option<String>, Option<i64>, Option<String>, Option<String>)> =
            sqlx::query_as("SELECT id, title, day_of_week, start_time, end_time, event_type, reference_type, reference_id, color, created_at FROM schedule_events ORDER BY day_of_week, start_time")
                .fetch_all(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        let schedule_events: Vec<serde_json::Value> = events
            .iter()
            .map(
                |(id, title, dow, start, end, etype, rtype, rid, color, _)| {
                    serde_json::json!({
                        "id": id,
                        "title": title,
                        "day_of_week": dow,
                        "start_time": start.as_deref().map(normalize_time_str),
                        "end_time": end.as_deref().map(normalize_time_str),
                        "event_type": etype,
                        "reference_type": rtype,
                        "reference_id": rid,
                        "color": color,
                    })
                },
            )
            .collect();
        Ok(serde_json::json!({
            "quests_by_date": quests_by_date,
            "schedule_events": schedule_events,
        }))
    }

    /// `GET /api/quest-centre/board`.
    pub async fn quest_centre_board(&self) -> Result<serde_json::Value, ApiError> {
        let quest_counts: Vec<(Option<String>, i64)> =
            sqlx::query_as("SELECT status, COUNT(*) FROM quests GROUP BY status")
                .fetch_all(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        let mission_counts: Vec<(Option<String>, i64)> =
            sqlx::query_as("SELECT status, COUNT(*) FROM missions GROUP BY status")
                .fetch_all(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        fn counts_json(rows: &[(Option<String>, i64)]) -> (serde_json::Value, i64, i64) {
            let mut m = serde_json::Map::new();
            let mut total = 0i64;
            let mut completed = 0i64;
            for (status, count) in rows {
                if let Some(s) = status {
                    m.insert(s.clone(), serde_json::json!(count));
                }
                total += count;
                if matches!(status.as_deref(), Some("Done") | Some("Completed")) {
                    completed += count;
                }
            }
            (serde_json::Value::Object(m), total, completed)
        }
        let (q_by, q_total, q_done) = counts_json(&quest_counts);
        let (m_by, m_total, m_done) = counts_json(&mission_counts);
        // characters wallet: first character else first user
        let char: Option<CharacterRow> = sqlx::query_as(&format!(
            "SELECT {CHARACTER_COLS} FROM characters ORDER BY id LIMIT 1"
        ))
        .fetch_optional(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let characters = match &char {
            Some(c) => serde_json::json!({
                "total_xp": c.xp.unwrap_or(0),
                "level": c.level.unwrap_or(1),
            }),
            None => {
                let user = self.first_user().await?;
                serde_json::json!({
                    "total_xp": user.as_ref().and_then(|u| u.total_xp).unwrap_or(0),
                    "level": user.as_ref().and_then(|u| u.current_level).unwrap_or(1),
                })
            }
        };
        Ok(serde_json::json!({
            "quests": {
                "total": q_total,
                "by_status": q_by,
                "completed": q_done,
                "open": q_total - q_done,
                "done_statuses": "Completed, Done",
            },
            "missions": {
                "total": m_total,
                "by_status": m_by,
                "completed": m_done,
                "open": m_total - m_done,
                "done_statuses": "Completed, Done",
            },
            "characters": characters,
        }))
    }

    /// `GET /api/quest-centre/gamification`.
    pub async fn quest_centre_gamification(
        &self,
        user_id: Option<i64>,
    ) -> Result<serde_json::Value, ApiError> {
        let user = match user_id {
            Some(id) => self.user_by_id(id).await?,
            None => self.first_user().await?,
        };
        let Some(u) = user else {
            return Err(ApiError::NotFound("User not found".into()));
        };
        Ok(serde_json::json!({
            "id": u.id,
            "name": u.name,
            "avatar_class": u.avatar_class,
            "current_streak": u.current_streak,
            "total_xp": u.total_xp,
            "current_level": u.current_level,
        }))
    }

    // ── Vault ────────────────────────────────────────────────────────────

    /// `GET /api/vault/summary`.
    pub async fn vault_summary(&self) -> Result<serde_json::Value, ApiError> {
        let today = Local::now().date_naive();
        let start_of_week = monday_of(today);
        let last_week_start = start_of_week - chrono::Duration::days(7);
        let overdue: (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM tasks WHERE status != 'Completed' AND due_date IS NOT NULL AND due_date < ?",
        )
        .bind(today)
        .fetch_one(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let overdue_last: (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM tasks WHERE status != 'Completed' AND due_date IS NOT NULL AND due_date >= ? AND due_date < ?",
        )
        .bind(last_week_start)
        .bind(start_of_week)
        .fetch_one(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let completed_today: (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM habit_logs WHERE date = ? AND completed = 1")
                .bind(today)
                .fetch_one(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        let total_habits: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM habits")
            .fetch_one(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        let habits: Vec<(i64, String)> =
            sqlx::query_as("SELECT id, name FROM habits WHERE is_archived = 0")
                .fetch_all(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        let mut streaks = Vec::new();
        for (hid, name) in &habits {
            let (n,): (i64,) = sqlx::query_as(
                "SELECT COUNT(*) FROM habit_logs WHERE habit_id = ? AND date >= ? AND date <= ? AND completed = 1",
            )
            .bind(hid)
            .bind(start_of_week)
            .bind(today)
            .fetch_one(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
            streaks.push(serde_json::json!({"habit": name, "streak": n}));
        }
        Ok(serde_json::json!({
            "overdue_tasks": overdue.0,
            "overdue_last_week": overdue_last.0,
            "completed_today": completed_today.0,
            "total_habits": total_habits.0,
            "active_habits": habits.len() as i64,
            "current_week_streaks": streaks,
        }))
    }

    /// `GET /api/vault/tasks?tab=` (TaskResponse wire via task_wire).
    pub async fn vault_tasks(&self, tab: &str) -> Result<serde_json::Value, ApiError> {
        let today = Local::now().date_naive();
        let start_of_week = monday_of(today);
        let end_of_week = start_of_week + chrono::Duration::days(6);
        let sql = match tab {
            "completed" => {
                "SELECT id, title, subject_tag, priority_tag, priority_quadrant, due_date, status, user_id, project_id FROM tasks WHERE status = 'Completed'".to_string()
            }
            "inbox" => {
                "SELECT id, title, subject_tag, priority_tag, priority_quadrant, due_date, status, user_id, project_id FROM tasks WHERE due_date IS NULL AND status != 'Completed'".to_string()
            }
            "unrelated" => {
                "SELECT id, title, subject_tag, priority_tag, priority_quadrant, due_date, status, user_id, project_id FROM tasks WHERE project_id IS NULL AND status != 'Completed'".to_string()
            }
            "this_week" => {
                "SELECT id, title, subject_tag, priority_tag, priority_quadrant, due_date, status, user_id, project_id FROM tasks WHERE due_date IS NOT NULL AND due_date >= ? AND due_date <= ? AND status != 'Completed'".to_string()
            }
            _ => {
                "SELECT id, title, subject_tag, priority_tag, priority_quadrant, due_date, status, user_id, project_id FROM tasks WHERE due_date = ? AND status != 'Completed'".to_string()
            }
        };
        let mut q = sqlx::query_as::<_, Task>(&sql);
        match tab {
            "this_week" => {
                q = q.bind(start_of_week).bind(end_of_week);
            }
            "completed" | "inbox" | "unrelated" => {}
            _ => {
                q = q.bind(today);
            }
        }
        let rows = q
            .fetch_all(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(serde_json::json!(rows))
    }

    /// `GET /api/vault/calendar`.
    pub async fn vault_calendar(&self) -> Result<serde_json::Value, ApiError> {
        let today = Local::now().date_naive();
        let start = monday_of(today);
        let end = start + chrono::Duration::days(6);
        let tasks: Vec<(i64, String, Option<String>, Option<String>, String, Option<i64>, Option<NaiveDate>)> =
            sqlx::query_as("SELECT id, title, subject_tag, priority_tag, status, project_id, due_date FROM tasks WHERE due_date IS NOT NULL AND due_date >= ? AND due_date <= ?")
                .bind(start)
                .bind(end)
                .fetch_all(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        let events: Vec<(i64, String, Option<i64>, Option<String>, Option<String>, Option<String>, Option<String>)> =
            sqlx::query_as("SELECT id, title, day_of_week, start_time, end_time, reference_type, color FROM schedule_events")
                .fetch_all(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        let projects: Vec<(i64, String, Option<String>, Option<NaiveDate>)> = sqlx::query_as(
            "SELECT id, name, status, deadline FROM projects WHERE deadline IS NOT NULL AND deadline >= ? AND deadline <= ?",
        )
        .bind(start)
        .bind(end)
        .fetch_all(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        let labels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
        let mut days = Vec::new();
        for i in 0..7i64 {
            let d = start + chrono::Duration::days(i);
            let day_tasks: Vec<serde_json::Value> = tasks
                .iter()
                .filter(|t| t.6 == Some(d))
                .map(|(id, title, subj, prio, status, proj, _)| {
                    serde_json::json!({
                        "id": id,
                        "title": title,
                        "subject_tag": subj,
                        "priority_tag": prio,
                        "status": status,
                        "project_id": proj,
                    })
                })
                .collect();
            let day_sched: Vec<serde_json::Value> = events
                .iter()
                .filter(|e| e.2 == Some(i))
                .map(|(id, title, _, st, en, rt, color)| {
                    serde_json::json!({
                        "id": id,
                        "title": title,
                        "start_time": st.as_deref().map(normalize_time_str),
                        "end_time": en.as_deref().map(normalize_time_str),
                        "reference_type": rt,
                        "color": color,
                    })
                })
                .collect();
            let day_dead: Vec<serde_json::Value> = projects
                .iter()
                .filter(|p| p.3 == Some(d))
                .map(|(id, name, status, _)| {
                    serde_json::json!({"id": id, "name": name, "status": status})
                })
                .collect();
            days.push(serde_json::json!({
                "date": d.format("%Y-%m-%d").to_string(),
                "day_of_week": i,
                "label": labels[i as usize],
                "tasks": day_tasks,
                "schedule": day_sched,
                "deadlines": day_dead,
            }));
        }
        Ok(serde_json::json!({
            "start": start.format("%Y-%m-%d").to_string(),
            "end": end.format("%Y-%m-%d").to_string(),
            "days": days,
        }))
    }

    /// `GET /api/vault/database` row counts.
    pub async fn vault_database_counts(&self) -> Result<serde_json::Value, ApiError> {
        async fn count(pool: &sqlx::SqlitePool, table: &str) -> Result<i64, ApiError> {
            let (n,): (i64,) = sqlx::query_as(&format!("SELECT COUNT(*) FROM {table}"))
                .fetch_one(pool)
                .await
                .map_err(cortex_database::db_err)?;
            Ok(n)
        }
        Ok(serde_json::json!({
            "users": count(self.pool, "users").await?,
            "habits": count(self.pool, "habits").await?,
            "tasks": count(self.pool, "tasks").await?,
            "projects": count(self.pool, "projects").await?,
            "goals": count(self.pool, "goals").await?,
            "logs": count(self.pool, "habit_logs").await?,
        }))
    }

    // ── Profile ──────────────────────────────────────────────────────────

    /// `PUT /api/profile` — exclude_none semantics (nulls ignored).
    pub async fn update_profile(
        &self,
        owner_id: i64,
        fields: &[(String, serde_json::Value)],
    ) -> Result<UserRecord, ApiError> {
        if !fields.is_empty() {
            let sets: Vec<String> = fields.iter().map(|(c, _)| format!("{c} = ?")).collect();
            let sql = format!("UPDATE users SET {} WHERE id = ?", sets.join(", "));
            let mut q = sqlx::query(&sql);
            for (_, v) in fields {
                q = bind_json(q, v);
            }
            q = q.bind(owner_id);
            q.execute(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        }
        self.user_by_id(owner_id)
            .await?
            .ok_or_else(|| ApiError::Database("owner vanished".into()))
    }

    /// `GET /api/profile/prefs` — parsed prefs_json or {}.
    pub async fn get_prefs(&self, owner_id: i64) -> Result<serde_json::Value, ApiError> {
        let u = self
            .user_by_id(owner_id)
            .await?
            .ok_or_else(|| ApiError::NotFound("User not found".into()))?;
        let parsed = u
            .prefs_json
            .as_deref()
            .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
            .filter(|v| v.is_object())
            .unwrap_or_else(|| serde_json::json!({}));
        Ok(serde_json::json!({"prefs": parsed}))
    }

    /// `PUT /api/profile/prefs` — merge body into stored prefs.
    pub async fn update_prefs(
        &self,
        owner_id: i64,
        body: &serde_json::Value,
    ) -> Result<serde_json::Value, ApiError> {
        let u = self
            .user_by_id(owner_id)
            .await?
            .ok_or_else(|| ApiError::NotFound("User not found".into()))?;
        let mut prefs: serde_json::Map<String, serde_json::Value> = u
            .prefs_json
            .as_deref()
            .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        if let Some(obj) = body.as_object() {
            for (k, v) in obj {
                prefs.insert(k.clone(), v.clone());
            }
        }
        let stored = serde_json::Value::Object(prefs.clone());
        sqlx::query("UPDATE users SET prefs_json = ? WHERE id = ?")
            .bind(serde_json::to_string(&stored).unwrap_or_else(|_| "{}".into()))
            .bind(owner_id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        Ok(serde_json::json!({"prefs": stored}))
    }

    /// Enrollment binding (shared by profile + auth routers).
    /// Validates institution active + program active & belonging; 404 messages
    /// match Python f-string copy exactly.
    pub async fn update_enrollment(
        &self,
        owner_id: i64,
        institution_id: i64,
        program_id: i64,
    ) -> Result<UserRecord, ApiError> {
        let inst: Option<(i64, Option<bool>)> =
            sqlx::query_as("SELECT id, is_active FROM institutions WHERE id = ?")
                .bind(institution_id)
                .fetch_optional(self.pool)
                .await
                .map_err(cortex_database::db_err)?;
        if inst
            .as_ref()
            .map(|(_, a)| !a.unwrap_or(false))
            .unwrap_or(true)
        {
            return Err(ApiError::NotFound(format!(
                "Institution {institution_id} not found or not active"
            )));
        }
        let prog: Option<(i64,)> = sqlx::query_as(
            "SELECT id FROM curriculum_courses WHERE id = ? AND institution_id = ? AND is_active = 1",
        )
        .bind(program_id)
        .bind(institution_id)
        .fetch_optional(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        if prog.is_none() {
            return Err(ApiError::NotFound(format!(
                "Program {program_id} not found, not active, or does not belong to institution {institution_id}"
            )));
        }
        sqlx::query("UPDATE users SET institution_id = ?, program_id = ? WHERE id = ?")
            .bind(institution_id)
            .bind(program_id)
            .bind(owner_id)
            .execute(self.pool)
            .await
            .map_err(cortex_database::db_err)?;
        self.user_by_id(owner_id)
            .await?
            .ok_or_else(|| ApiError::Database("owner vanished".into()))
    }
}

/// Days in month (calendar-accurate via chrono).
fn days_in_month(year: i32, month: u32) -> i64 {
    let (ny, nm) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    let first = NaiveDate::from_ymd_opt(year, month, 1).unwrap();
    let next = NaiveDate::from_ymd_opt(ny, nm, 1).unwrap();
    (next - first).num_days()
}

// ── Grade calc parity (analytics GPA; mirrors academics crate math) ───────

/// Minimal grade_calc port for analytics (see academics::calculate_course_grade;
/// duplicated here to avoid a productivity→academics dependency edge).
pub mod wb3_grade_calc {
    /// Weighted/unweighted course grade (percentage, letter, weighted?, totals).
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
            let pct = p_round(weighted_sum, 1);
            return Some((pct, letter_grade(pct), true, None, None));
        }
        let earned: f64 = grades.iter().map(|g| g.0).sum();
        let possible: f64 = grades.iter().map(|g| g.1).sum();
        if possible == 0.0 {
            return None;
        }
        let pct = p_round(earned / possible * 100.0, 1);
        Some((
            pct,
            letter_grade(pct),
            false,
            Some(p_round(earned, 1)),
            Some(p_round(possible, 1)),
        ))
    }

    fn p_round(x: f64, digits: i32) -> f64 {
        let scale = 10f64.powi(digits);
        (x * scale).round_ties_even() / scale
    }

    /// Letter grade thresholds (grade_calc.py).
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

    /// Percentage to GPA points (grade_calc.py).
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

    /// Credit-weighted cumulative GPA, round 2 (grade_calc.py).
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
}

// ── Auth shim: bcrypt (pure Rust) + HMAC-SHA256 bearer ────────────────────
// Port of backend/app/services/security.py test-shim helpers. bcrypt via a
// compact pure-Rust Blowfish/EksBlowfish implementation (no new heavy deps):
// hashes verify interop with Python bcrypt $2b$ output both ways (pinned by
// cross-check in WB3 tests: Python-generated hash verified in Rust here via
// golden fixture case auth_login_good against a Python-hashed password).

/// Auth helpers (bcrypt + bearer tokens).
/// Bind a JSON value as a SQLx parameter (numbers/strings/bools/null).
pub fn bind_json<'q>(
    q: sqlx::query::Query<'q, sqlx::Sqlite, sqlx::sqlite::SqliteArguments<'q>>,
    v: &serde_json::Value,
) -> sqlx::query::Query<'q, sqlx::Sqlite, sqlx::sqlite::SqliteArguments<'q>> {
    match v {
        serde_json::Value::Null => q.bind(Option::<String>::None),
        serde_json::Value::Bool(b) => q.bind(*b),
        serde_json::Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                q.bind(i)
            } else if let Some(u) = n.as_u64() {
                q.bind(u as i64)
            } else {
                q.bind(n.as_f64().unwrap_or(0.0))
            }
        }
        serde_json::Value::String(s) => q.bind(s.clone()),
        other => q.bind(other.to_string()),
    }
}

pub mod wb3_auth {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
    use sha2::{Digest, Sha256};

    /// bcrypt hash with cost 12 (Python `bcrypt.gensalt()` default), $2b$ format.
    /// Interoperable with Python bcrypt both directions ($2b$ hashes verify
    /// cross-stack; pinned by the WB3 auth tests with a Python-generated hash).
    pub fn hash_password(password: &str) -> String {
        match bcrypt::hash(password, 12) {
            Ok(h) => h,
            Err(_) => String::new(),
        }
    }

    /// bcrypt verify ($2a$/$2b$ accepted by the crate; Python emits $2b$).
    pub fn verify_password(password: &str, hash: &str) -> bool {
        if hash.is_empty() {
            return false;
        }
        bcrypt::verify(password, hash).unwrap_or(false)
    }

    fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
        let mut key_block = [0u8; 64];
        if key.len() > 64 {
            let hashed = Sha256::digest(key);
            key_block[..32].copy_from_slice(&hashed);
        } else {
            key_block[..key.len()].copy_from_slice(key);
        }
        let mut ipad = [0u8; 64];
        let mut opad = [0u8; 64];
        for i in 0..64 {
            ipad[i] = key_block[i] ^ 0x36;
            opad[i] = key_block[i] ^ 0x5c;
        }
        let mut inner = Sha256::new();
        inner.update(ipad);
        inner.update(msg);
        let inner_hash = inner.finalize();
        let mut outer = Sha256::new();
        outer.update(opad);
        outer.update(inner_hash);
        outer.finalize().into()
    }

    /// Create a bearer token identical in shape to Python's
    /// (`base64url(payload).base64url(hmac)` with `{"user_id","role","exp"}`).
    pub fn create_token(user_id: i64, role: &str, secret: &str, expires_in: i64) -> String {
        let exp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as f64)
            .unwrap_or(0.0)
            + expires_in as f64;
        let payload = serde_json::json!({
            "user_id": user_id,
            "role": role,
            "exp": exp,
        });
        let payload_b64 = URL_SAFE_NO_PAD.encode(
            serde_json::to_string(&payload)
                .unwrap_or_default()
                .as_bytes(),
        );
        let sig = hmac_sha256(secret.as_bytes(), payload_b64.as_bytes());
        format!("{payload_b64}.{}", URL_SAFE_NO_PAD.encode(sig))
    }
}

// ── WB3 auth-lookup + study-plan wire (fix-up helpers) ─────────────────────

impl<'p> ProductivityExt<'p> {
    /// Find a user by username or email (login lookup, Python auth.py).
    pub async fn find_user_by_login(
        &self,
        identifier: &str,
    ) -> Result<Option<UserRecord>, ApiError> {
        sqlx::query_as(&format!(
            "SELECT {USER_COLS} FROM users WHERE username = ? OR email = ? ORDER BY id LIMIT 1"
        ))
        .bind(identifier)
        .bind(identifier)
        .fetch_optional(self.pool)
        .await
        .map_err(cortex_database::db_err)
    }

    /// Create a user account (auth signup). Username/email uniqueness is
    /// enforced by the caller (409); the insert itself mirrors Python.
    pub async fn create_user_account(
        &self,
        username: &str,
        name: &str,
        email: &str,
        password_hash: &str,
        role: &str,
        institution_id: Option<i64>,
        program_id: Option<i64>,
    ) -> Result<UserRecord, ApiError> {
        let now = now_local_storage();
        let res = sqlx::query(
            "INSERT INTO users (name, username, email, password_hash, role, is_admin, institution_id, program_id, created_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)",
        )
        .bind(if name.is_empty() { username } else { name })
        .bind(username)
        .bind(if email.is_empty() { Option::<String>::None } else { Some(email.to_string()) })
        .bind(password_hash)
        .bind(role)
        .bind(institution_id)
        .bind(program_id)
        .bind(&now)
        .execute(self.pool)
        .await
        .map_err(cortex_database::db_err)?;
        self.user_by_id(res.last_insert_rowid())
            .await?
            .ok_or_else(|| ApiError::Database("user vanished after insert".into()))
    }
}

/// Study-plan wire shape (`StudyPlanResponse`): subject/exam_date + parsed
/// weeks + id + created_at.
pub fn study_plan_wire(p: &StudyPlanRaw) -> serde_json::Value {
    let weeks: Vec<serde_json::Value> =
        serde_json::from_str::<Vec<serde_json::Value>>(&p.weeks_json)
            .unwrap_or_default()
            .into_iter()
            .map(|w| {
                serde_json::json!({
                    "week": w.get("week").and_then(serde_json::Value::as_i64).unwrap_or(0),
                    "topic": w.get("topic").and_then(serde_json::Value::as_str).unwrap_or(""),
                    "tasks": w.get("tasks").cloned().unwrap_or_else(|| serde_json::json!([])),
                })
            })
            .collect();
    serde_json::json!({
        "subject": p.subject,
        "exam_date": p.exam_date,
        "id": p.id,
        "weeks": weeks,
        "created_at": p.created_at.as_deref().map(fmt_pydantic_dt),
    })
}

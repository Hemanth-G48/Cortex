//! Axum HTTP layer for Cortex.
//!
//! Routing, CORS, tracing and the FastAPI-compatible error envelope live here;
//! all SQL lives in the domain crates. Handlers for the migrated groups
//! (health, tasks/reminders, courses CRUD) are registered below. Unmigrated
//! Python routes still return 501 with an explicit pointer to the migration
//! plan — the Rust binary must never silently pretend to serve them.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json};
use axum::routing::{delete, get, patch, post, put};
use axum::Router;
use cortex_academics::{AcademicsExt, CourseCreate, CourseRepository};
use cortex_core::{ApiError, Config, ErrorBody};
use cortex_database::DbPool;
use cortex_productivity::{
    HabitCreate, HabitLogCreate, HabitLogUpdate, ProductivityExt, ReminderCreate, ReminderUpdate,
    TaskCreate, TaskRepository, TaskUpdate,
};
use cortex_projects::{ProjectCreate, ProjectRepository, ProjectTaskCreate, ProjectTaskUpdate};
use serde_json::json;
use std::collections::HashSet;
use tower_http::cors::{Any, CorsLayer};
use tower_http::trace::TraceLayer;
use validator::Validate;

/// Shared application state.
#[derive(Clone)]
pub struct AppState {
    /// SQLite pool.
    pub pool: DbPool,
    /// Application name/version for the health payload (mirrors Python settings).
    pub app_name: String,
    /// Version string.
    pub version: String,
    /// Google OAuth configured (both client id+secret set)? Mirrors
    /// `google_oauth.is_configured()`; used by courses sync-status.
    pub google_configured: bool,
}

/// Map a domain error to its HTTP response (orphan rules forbid `From` here).
pub fn err_response(e: ApiError) -> (StatusCode, Json<ErrorBody>) {
    match &e {
        ApiError::Database(_) | ApiError::Internal(_) => {
            tracing::error!(error = %e, "request failed");
        }
        _ => {}
    }
    let code = StatusCode::from_u16(e.status()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    (code, Json(e.body()))
}

/// Newtype so handlers can use `?` with `ApiError` via `IntoResponse`.
pub struct ApiErr(pub ApiError);

impl From<ApiError> for ApiErr {
    fn from(e: ApiError) -> Self {
        Self(e)
    }
}

impl IntoResponse for ApiErr {
    fn into_response(self) -> axum::response::Response {
        let (code, body) = err_response(self.0);
        (code, body).into_response()
    }
}

fn validation_error(field: &str, msg: &str) -> (StatusCode, Json<ErrorBody>) {
    (
        StatusCode::UNPROCESSABLE_ENTITY,
        Json(ErrorBody::validation(field, msg)),
    )
}

/// Normalize an optional reminder `time` value (Phase 3b parity helper).
/// Returns `Ok(Some(normalized))`, `Ok(None)` for absent/null, or the 422 wire error.
fn normalize_time(
    raw: &serde_json::Value,
) -> Result<Option<String>, (StatusCode, Json<ErrorBody>)> {
    match raw.get("time") {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(other) => cortex_productivity::parse_reminder_time_value(other)
            .map(Some)
            .map_err(|reason| {
                if reason == "__time_type__" {
                    (
                        StatusCode::UNPROCESSABLE_ENTITY,
                        Json(ErrorBody::validation(
                            "time",
                            "Input should be a valid time",
                        )),
                    )
                } else {
                    (
                        StatusCode::UNPROCESSABLE_ENTITY,
                        Json(ErrorBody::time_parsing(other, &reason)),
                    )
                }
            }),
    }
}

/// Apply normalized time to a create payload clone (keeps repo input typed).
fn apply_time_create(
    data: &mut ReminderCreate,
    raw: &serde_json::Value,
) -> Result<(), (StatusCode, Json<ErrorBody>)> {
    data.time = normalize_time(raw)?;
    Ok(())
}

/// Preprocess a reminder create/update body: normalize `time` on the raw JSON
/// (so numeric/tz forms survive serde) and return the rewritten body.
fn normalize_time_in_body(raw: &serde_json::Value) -> Result<serde_json::Value, WireErr> {
    let mut body = raw.clone();
    if body.get("time").is_some() {
        let normalized = normalize_time(raw)?;
        match body.as_object_mut() {
            Some(map) => match normalized {
                Some(s) => {
                    map.insert("time".to_string(), serde_json::Value::String(s));
                }
                None => {
                    map.insert("time".to_string(), serde_json::Value::Null);
                }
            },
            None => {}
        }
    }
    Ok(body)
}

fn present_keys(body: &serde_json::Value) -> HashSet<String> {
    body.as_object()
        .map(|m| m.keys().cloned().collect())
        .unwrap_or_default()
}

/// Reject explicit `null` on fields Python types as non-nullable `str`/`int`/
/// `bool` with a schema default (review I-3). Returns the first offending
/// field as a 422. Nullable fields (Option without default) are exempt.
fn reject_nulls(raw: &serde_json::Value, fields: &[&str]) -> Result<(), WireErr> {
    for f in fields {
        if matches!(raw.get(*f), Some(serde_json::Value::Null)) {
            return Err((
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(ErrorBody::validation(f, "Input should not be None")),
            ));
        }
    }
    Ok(())
}

/// Build the full Axum router.
pub fn router(state: AppState) -> Router {
    // CORS mirrors Python's CORSMiddleware: explicit Vite origins with
    // credentials (wildcard + credentials is rejected by browsers).
    let cors = CorsLayer::new()
        .allow_origin([
            "http://localhost:5173".parse().expect("static origin"),
            "http://127.0.0.1:5173".parse().expect("static origin"),
        ])
        .allow_methods(Any)
        .allow_headers(Any);

    Router::new()
        // ── Health (exact Python parity) ──
        .route("/api/health", get(health))
        // ── Productivity ──
        .route("/api/tasks", get(list_tasks).post(create_task))
        .route("/api/tasks/{id}", put(update_task).delete(delete_task))
        .route("/api/reminders", get(list_reminders).post(create_reminder))
        .route("/api/reminders/{id}", put(update_reminder))
        // ── Academics: literal routes BEFORE {id} (Python parity) ──
        .route("/api/courses/sync-status", get(courses_sync_status))
        .route("/api/courses/resources", get(courses_resources))
        .route("/api/courses/{id}/documents", get(courses_not_yet_migrated))
        .route("/api/courses/{id}/content", get(courses_not_yet_migrated))
        .route("/api/courses/{id}/gaps", get(courses_not_yet_migrated))
        .route(
            "/api/courses/{id}/gaps/analyze",
            post(courses_not_yet_migrated),
        )
        .route("/api/courses/{id}/gaps/history", get(courses_gaps_history))
        .route("/api/courses/{id}/resync", post(courses_not_yet_migrated))
        .route("/api/courses/sync-kb", post(courses_not_yet_migrated))
        .route("/api/courses", get(list_courses).post(create_course))
        .route("/api/courses/", get(list_courses).post(create_course))
        .route(
            "/api/courses/{id}",
            get(get_course).put(update_course).delete(delete_course),
        )
        // ── Projects (Phase 3b.3): literals BEFORE {id} ──
        .route("/api/projects/summaries", get(project_summaries))
        .route("/api/projects", get(list_projects).post(create_project))
        .route("/api/projects/{id}/tasks", get(list_project_tasks))
        .route("/api/projects/{id}/summary", get(project_summary))
        .route(
            "/api/projects/{id}",
            put(update_project).delete(delete_project),
        )
        .route("/api/project-tasks", post(create_project_task))
        .route(
            "/api/project-tasks/{id}",
            put(update_project_task).delete(delete_project_task),
        )
        // ── Final productivity cluster (habits/pomodoro/daily/journal/
        //    events/schedule/notes/goals/notifications/eisenhower/weekly) ──
        .route("/api/habits/good", get(list_good_habits))
        .route("/api/habits/bad", get(list_bad_habits))
        .route("/api/habits/today", get(habits_today_h))
        .route("/api/habits/heatmaps", get(habit_heatmaps_h))
        .route("/api/habits", get(list_habits_h).post(create_habit_h))
        .route(
            "/api/habits/{id}",
            get(get_habit_h).put(update_habit_h).delete(delete_habit_h),
        )
        .route("/api/habits/{id}/goal", put(update_habit_goal_h))
        .route("/api/habits/{id}/archive", post(archive_habit_h))
        .route("/api/habits/{id}/unarchive", post(unarchive_habit_h))
        .route("/api/habits/{id}/logs", get(list_habit_logs_h))
        .route("/api/habits/{id}/stats", get(habit_stats_h))
        .route("/api/habits/{id}/heatmap", get(habit_heatmap_h))
        .route("/api/habit-logs/calendar", get(habit_calendar_h))
        .route("/api/habit-logs/reorder", post(reorder_habit_logs_h))
        .route("/api/habit-logs", post(create_habit_log_h))
        .route(
            "/api/habit-logs/{id}",
            put(update_habit_log_h).delete(delete_habit_log_h),
        )
        .route(
            "/api/habit-tracker/status-window",
            get(habit_tracker_status_h),
        )
        .route("/api/habit-tracker/summary", get(habit_tracker_summary_h))
        .route(
            "/api/pomodoro-sessions",
            get(list_pomodoro_h).post(create_pomodoro_h),
        )
        .route("/api/pomodoro-sessions/{id}", delete(delete_pomodoro_h))
        .route("/api/daily-logs/stats", get(daily_log_stats_h))
        .route(
            "/api/daily-logs",
            get(list_daily_logs_h).post(create_daily_log_h),
        )
        .route(
            "/api/daily-logs/{id}",
            put(update_daily_log_h).delete(delete_daily_log_h),
        )
        .route(
            "/api/journal-entries",
            get(list_journal_h).post(create_journal_h),
        )
        .route(
            "/api/journal-entries/{id}",
            put(update_journal_h).delete(delete_journal_h),
        )
        .route("/api/events/today", get(events_today_h))
        .route("/api/events", get(list_events_h).post(create_event_h))
        .route(
            "/api/events/{id}",
            put(update_event_h).delete(delete_event_h),
        )
        .route(
            "/api/schedule",
            get(list_schedule_events_h).post(create_schedule_event_h),
        )
        .route(
            "/api/schedule/{id}",
            put(update_schedule_event_h).delete(delete_schedule_event_h),
        )
        .route("/api/dailyschedule/stats", get(dailyschedule_stats_h))
        .route(
            "/api/dailyschedule",
            get(list_dailyschedule_h).post(create_dailyschedule_h),
        )
        .route(
            "/api/dailyschedule/{id}/toggle",
            post(toggle_dailyschedule_h),
        )
        .route(
            "/api/dailyschedule/{id}",
            put(update_dailyschedule_h).delete(delete_dailyschedule_h),
        )
        .route("/api/courses/{id}/notes", get(list_course_notes_h))
        .route("/api/notes", get(list_notes_h).post(create_note_h))
        .route("/api/notes/{id}/pin", put(pin_note_h))
        .route("/api/notes/{id}", put(update_note_h).delete(delete_note_h))
        .route("/api/goals", get(list_goals_h).post(create_goal_h))
        .route("/api/goals/{id}/complete", post(complete_goal_h))
        .route("/api/goals/{id}", put(update_goal_h).delete(delete_goal_h))
        .route(
            "/api/notifications/unread-count",
            get(notification_unread_h),
        )
        .route(
            "/api/notifications/mark-all-read",
            post(notification_mark_all_h),
        )
        .route("/api/notifications/{id}/read", post(notification_read_h))
        .route(
            "/api/notifications",
            get(list_notifications_h).delete(clear_notifications_h),
        )
        .route("/api/notifications/{id}", delete(delete_notification_h))
        .route("/api/eisenhower/matrix", get(eisenhower_matrix_h))
        .route(
            "/api/eisenhower/tasks/{id}/complete",
            post(eisenhower_complete_h),
        )
        .route("/api/weekly-reset", post(weekly_reset_h))
        // ── WB2: assignments / exams / grades / curriculum / enrollment ──
        // Literal routes before {id} (Python registration order parity).
        .route("/api/assignments/analytics", get(assignment_analytics_h))
        .route(
            "/api/assignments",
            get(list_assignments_h).post(create_assignment_h),
        )
        .route(
            "/api/courses/{id}/assignments",
            get(list_course_assignments_h),
        )
        .route("/api/courses/{id}/exams", get(list_course_exams_h))
        .route("/api/exams", get(list_exams_h).post(create_exam_h))
        .route(
            "/api/assignments/{id}",
            put(update_assignment_h).delete(delete_assignment_h),
        )
        .route(
            "/api/assignments/{id}/status",
            post(update_assignment_status_h),
        )
        .route(
            "/api/assignments/{id}/complete",
            post(complete_assignment_h),
        )
        // Deferred NEEDS-FILES / NEEDS-AI (unregistered 501s, documented in
        // DOMAIN_MIGRATION_REPORT): /api/assignments/{id}/attachment (upload),
        // /api/assignments/{id}/plan (LLM), curriculum unit materials.
        .route("/api/exams/{id}", delete(delete_exam_h))
        .route("/api/grades", get(list_grades_h).post(create_grade_h))
        .route("/api/grades/gpa", get(grades_gpa_h))
        .route("/api/grades/calculate", post(grades_calculate_h))
        .route(
            "/api/grades/needed-on-final",
            post(grades_needed_on_final_h),
        )
        .route("/api/grades/weights", post(create_weight_h))
        .route(
            "/api/grades/weights/{id}",
            put(update_weight_h).delete(delete_weight_h),
        )
        .route("/api/grades/courses/{id}", get(list_course_grades_h))
        .route(
            "/api/grades/courses/{id}/weights",
            get(list_course_weights_h),
        )
        .route(
            "/api/grades/{id}",
            put(update_grade_h).delete(delete_grade_h),
        )
        .route(
            "/api/curriculum/institutions",
            get(list_institutions_h).post(create_institution_h),
        )
        // Admin literal before {institution_id} (Python order parity).
        .route(
            "/api/curriculum/institutions/admin/all",
            get(list_all_institutions_h),
        )
        .route("/api/curriculum/institutions/{id}", get(get_institution_h))
        .route(
            "/api/curriculum/institutions/{id}/status",
            patch(toggle_institution_status_h),
        )
        .route(
            "/api/curriculum/institutions/{id}/programs",
            get(list_programs_h).post(create_program_h),
        )
        .route("/api/curriculum/programs/{id}", get(get_program_h))
        .route(
            "/api/curriculum/programs/{id}/subjects",
            get(list_subjects_h).post(create_subject_h),
        )
        .route("/api/curriculum/subjects/{id}", get(get_subject_h))
        .route(
            "/api/curriculum/subjects/{id}/units",
            get(list_units_h).post(create_unit_h),
        )
        .route("/api/curriculum/units/{id}", get(get_unit_h))
        .route("/api/enrollment/summary", get(enrollment_summary_h))
        // ── WB3: characters/quests/missions/rewards/life-areas (literals
        //    before {id} where Python registers them first) ──
        .route("/api/daily-quests", get(daily_quests_h))
        .route("/api/quests", get(list_quests_h).post(create_quest_h))
        .route(
            "/api/quests/{id}",
            put(update_quest_h).delete(delete_quest_h),
        )
        .route("/api/quests/{id}/complete", post(complete_quest_h))
        .route("/api/quests/{id}/tasks", get(list_quest_tasks_h))
        .route("/api/quest-tasks", post(create_quest_task_h))
        .route(
            "/api/quest-tasks/{id}",
            put(update_quest_task_h).delete(delete_quest_task_h),
        )
        .route("/api/characters", post(create_character_h))
        .route(
            "/api/characters/{user_id}",
            get(get_character_h).put(update_character_h),
        )
        .route("/api/characters/{user_id}/xp", post(add_character_xp_h))
        .route(
            "/api/characters/{user_id}/stats",
            get(get_character_stats_h),
        )
        .route("/api/missions", get(list_missions_h).post(create_mission_h))
        .route(
            "/api/missions/{id}",
            put(update_mission_h).delete(delete_mission_h),
        )
        .route("/api/missions/{id}/complete", post(complete_mission_h))
        .route("/api/missions/{id}/linked", get(mission_linked_h))
        // NEEDS-KB (Workstream C): vault-derived subtask suggestions.
        .route(
            "/api/missions/{id}/vault-tasks",
            get(missions_not_yet_migrated),
        )
        .route(
            "/api/missions/{id}/tasks",
            get(list_mission_tasks_h).post(create_mission_task_h),
        )
        .route(
            "/api/mission-tasks/{id}",
            put(update_mission_task_h).delete(delete_mission_task_h),
        )
        .route("/api/rewards/claimed", get(list_claimed_rewards_h))
        .route("/api/rewards", get(list_rewards_h).post(create_reward_h))
        .route(
            "/api/rewards/{id}",
            put(update_reward_h).delete(delete_reward_h),
        )
        .route("/api/rewards/{id}/claim", post(claim_reward_h))
        .route(
            "/api/life-areas",
            get(list_life_areas_h).post(create_life_area_h),
        )
        .route(
            "/api/life-areas/{id}",
            put(update_life_area_h).delete(delete_life_area_h),
        )
        .route("/api/life-areas/{id}/goals", get(life_area_goals_h))
        .route("/api/life-areas/{id}/complete", post(complete_life_area_h))
        // ── WB3: braindumps / study-plans / mood / sleep ──
        .route(
            "/api/braindumps/",
            get(get_braindump_h).put(upsert_braindump_h),
        )
        .route(
            "/api/braindumps",
            get(get_braindump_h).put(upsert_braindump_h),
        )
        .route(
            "/api/study-plans",
            get(list_study_plans_h).post(create_study_plan_h),
        )
        .route(
            "/api/study-plans/{id}",
            get(get_study_plan_h).delete(delete_study_plan_h),
        )
        .route("/api/mood/session-params", get(mood_session_params_h))
        .route("/api/mood/analytics", get(mood_analytics_h))
        .route("/api/mood/weekly", get(mood_weekly_h))
        .route("/api/mood/insights", get(mood_insights_h))
        .route("/api/mood", post(create_mood_h).get(list_moods_h))
        .route("/api/mood/{id}", delete(delete_mood_h))
        .route("/api/sleep/analytics", get(sleep_analytics_h))
        .route("/api/sleep/recommendations", get(sleep_recommendations_h))
        .route("/api/sleep/summary", get(sleep_summary_h))
        .route("/api/sleep", post(create_sleep_h).get(list_sleep_h))
        .route(
            "/api/sleep/{id}",
            put(update_sleep_h).delete(delete_sleep_h),
        )
        // ── WB3: flashcards (literals before {deck_id}) ──
        .route("/api/flashcard-decks/due", get(flashcard_due_h))
        .route(
            "/api/flashcard-decks/due-counts",
            get(flashcard_due_counts_h),
        )
        .route(
            "/api/flashcard-decks",
            get(list_decks_h).post(create_deck_h),
        )
        .route(
            "/api/flashcard-decks/{deck_id}",
            get(get_deck_h).put(update_deck_h).delete(delete_deck_h),
        )
        .route(
            "/api/flashcard-decks/{deck_id}/cards",
            get(list_cards_h).post(create_card_h),
        )
        .route(
            "/api/flashcard-decks/{deck_id}/cards/{card_id}",
            put(update_card_h).delete(delete_card_h),
        )
        .route(
            "/api/flashcard-decks/{deck_id}/cards/{card_id}/review",
            post(review_card_h),
        )
        // ── WB3: fitness suite (literals before {id}) ──
        .route("/api/workouts", get(list_workouts_h).post(create_workout_h))
        .route("/api/workouts/{id}", delete(delete_workout_h))
        .route(
            "/api/fitness-goals",
            get(list_fitness_goals_h).post(create_fitness_goal_h),
        )
        .route(
            "/api/fitness-goals/{id}",
            put(update_fitness_goal_h).delete(delete_fitness_goal_h),
        )
        .route(
            "/api/exercises",
            get(list_exercises_h).post(create_exercise_h),
        )
        .route(
            "/api/exercises/{id}",
            put(update_exercise_h).delete(delete_exercise_h),
        )
        .route(
            "/api/muscle-groups",
            get(list_muscle_groups_h).post(create_muscle_group_h),
        )
        .route(
            "/api/muscle-groups/{id}/exercises",
            get(muscle_group_exercises_h),
        )
        .route(
            "/api/muscle-groups/{id}",
            put(update_muscle_group_h).delete(delete_muscle_group_h),
        )
        .route(
            "/api/workout-splits",
            get(list_workout_splits_h).post(create_workout_split_h),
        )
        .route(
            "/api/workout-splits/{id}",
            put(update_workout_split_h).delete(delete_workout_split_h),
        )
        .route("/api/expenses/summary", get(expense_summary_h))
        .route("/api/expenses", get(list_expenses_h).post(create_expense_h))
        .route("/api/expenses/{id}", delete(delete_expense_h))
        .route(
            "/api/personal-records",
            get(list_personal_records_h).post(create_personal_record_h),
        )
        .route(
            "/api/personal-records/{id}",
            put(update_personal_record_h).delete(delete_personal_record_h),
        )
        .route("/api/diet-plans/active", get(active_diet_plan_h))
        .route(
            "/api/diet-plans",
            get(list_diet_plans_h).post(create_diet_plan_h),
        )
        .route(
            "/api/diet-plans/{id}",
            put(update_diet_plan_h).delete(delete_diet_plan_h),
        )
        .route(
            "/api/users/{id}/weight-goal",
            get(weight_goal_h).put(update_weight_goal_h),
        )
        .route("/api/users/{id}/membership", get(membership_h))
        .route("/api/fitness/week-actuals", get(fitness_week_actuals_h))
        .route("/api/fitness-hub/summary", get(fitness_hub_summary_h))
        // ── WB3: analytics / leaderboard / life-planner / quest-centre / vault ──
        .route("/api/analytics/summary", get(analytics_summary_h))
        .route("/api/analytics/weekly-focus", get(analytics_weekly_h))
        .route("/api/analytics/heatmap", get(analytics_heatmap_h))
        .route("/api/leaderboard", get(leaderboard_h))
        .route("/api/life-planner/summary", get(life_planner_summary_h))
        .route("/api/quick-tasks", get(quick_tasks_h))
        .route(
            "/api/quest-centre/status-window",
            get(quest_centre_status_window_h),
        )
        .route("/api/quest-centre/progress", get(quest_centre_progress_h))
        .route(
            "/api/quest-centre/priority-window",
            get(quest_centre_priority_h),
        )
        .route(
            "/api/quest-centre/quick-actions",
            get(quest_centre_quick_actions_h),
        )
        .route(
            "/api/quest-centre/life-areas",
            get(quest_centre_life_areas_h),
        )
        .route("/api/quest-centre/calendar", get(quest_centre_calendar_h))
        .route("/api/quest-centre/board", get(quest_centre_board_h))
        .route(
            "/api/quest-centre/gamification",
            get(quest_centre_gamification_h),
        )
        .route("/api/vault/summary", get(vault_summary_h))
        .route("/api/vault/tasks", get(vault_tasks_h))
        .route("/api/vault/calendar", get(vault_calendar_h))
        .route("/api/vault/database", get(vault_database_h))
        // ── WB3: profile + auth shim + uploads stub ──
        .route("/api/profile", get(profile_get_h).put(profile_put_h))
        .route(
            "/api/profile/prefs",
            get(profile_prefs_get_h).put(profile_prefs_put_h),
        )
        .route("/api/profile/enrollment", put(profile_enrollment_h))
        .route("/api/auth/me", get(auth_me_h))
        .route("/api/auth/logout", post(auth_logout_h))
        .route("/api/auth/login", post(auth_login_h))
        .route("/api/auth/signup", post(auth_signup_h))
        .route("/api/auth/enrollment", put(auth_enrollment_h))
        // NEEDS-FILES: multipart uploads (axum multipart pending).
        .route(
            "/api/uploads",
            get(courses_not_yet_migrated).post(courses_not_yet_migrated),
        )
        .route("/api/uploads/{name}", delete(courses_not_yet_migrated))
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

/// `GET /api/health` — identical payload to `backend/main.py`.
async fn health(State(s): State<AppState>) -> Json<serde_json::Value> {
    Json(json!({
        "status": "ok",
        "app": s.app_name,
        "version": s.version,
    }))
}

async fn courses_not_yet_migrated() -> (StatusCode, Json<ErrorBody>) {
    (
        StatusCode::NOT_IMPLEMENTED,
        Json(ErrorBody::message(
            "Not yet migrated to Rust — see docs/RUST_MIGRATION_PLAN.md Phase 3",
        )),
    )
}

async fn courses_sync_status(
    State(s): State<AppState>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ErrorBody>)> {
    let owner = owner_id(&s.pool).await?;
    let repo = CourseRepository::new(&s.pool);
    repo.sync_status(owner, s.google_configured)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn courses_resources(
    State(s): State<AppState>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ErrorBody>)> {
    let owner = owner_id(&s.pool).await?;
    let repo = CourseRepository::new(&s.pool);
    repo.list_resources(owner)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn courses_gaps_history(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ErrorBody>)> {
    let owner = owner_id(&s.pool).await?;
    let repo = CourseRepository::new(&s.pool);
    // Python _course_or_404 first (owner-scoped).
    if repo
        .get_course_stored(owner, id)
        .await
        .map_err(err_response)?
        .is_none()
    {
        return Err(err_response(ApiError::NotFound(
            "Course not found".to_string(),
        )));
    }
    repo.gap_history(owner, id)
        .await
        .map(Json)
        .map_err(err_response)
}

// ── Projects ─────────────────────────────────────────────────────────────

type WireErr = (StatusCode, Json<ErrorBody>);

fn parse_project(raw: &serde_json::Value) -> Result<ProjectCreate, WireErr> {
    reject_nulls(raw, &["status"])?;
    if raw.get("user_id").map(|v| v.is_null()).unwrap_or(true) {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::missing("user_id", raw)),
        ));
    }
    serde_json::from_value(raw.clone()).map_err(|e| {
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::validation("body", e.to_string())),
        )
    })
}

async fn list_projects(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_projects::Project>>, WireErr> {
    ProjectRepository::new(&s.pool)
        .list_projects()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_project(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_projects::Project>, WireErr> {
    let data = parse_project(&raw)?;
    ProjectRepository::new(&s.pool)
        .create_project(&data)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_project(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_projects::Project>, WireErr> {
    // Python validates the body (ProjectCreate) before the 404 check.
    let data = parse_project(&raw)?;
    ProjectRepository::new(&s.pool)
        .update_project(id, &data)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_project(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ProjectRepository::new(&s.pool)
        .delete_project(id)
        .await
        .map_err(err_response)?;
    Ok(Json(json!({ "ok": true })))
}

async fn list_project_tasks(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Vec<cortex_projects::ProjectTask>>, WireErr> {
    ProjectRepository::new(&s.pool)
        .list_project_tasks(id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn project_summary(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ProjectRepository::new(&s.pool)
        .project_summary(id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn project_summaries(State(s): State<AppState>) -> Result<Json<serde_json::Value>, WireErr> {
    ProjectRepository::new(&s.pool)
        .project_summaries()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_project_task(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_projects::ProjectTask>, WireErr> {
    reject_nulls(&raw, &["completed"])?;
    let data: ProjectTaskCreate = serde_json::from_value(raw).map_err(|e| {
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::validation("body", e.to_string())),
        )
    })?;
    ProjectRepository::new(&s.pool)
        .create_project_task(&data)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_project_task(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_projects::ProjectTask>, WireErr> {
    let present = present_keys(&raw);
    let data: ProjectTaskUpdate = serde_json::from_value(raw).map_err(|e| {
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::validation("body", e.to_string())),
        )
    })?;
    ProjectRepository::new(&s.pool)
        .update_project_task(id, &data, &present)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_project_task(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ProjectRepository::new(&s.pool)
        .delete_project_task(id)
        .await
        .map_err(err_response)?;
    Ok(Json(json!({ "ok": true })))
}

// ── Tasks ────────────────────────────────────────────────────────────────

async fn list_tasks(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_productivity::Task>>, (StatusCode, Json<ErrorBody>)> {
    let repo = TaskRepository::new(&s.pool);
    repo.list_tasks().await.map(Json).map_err(err_response)
}

async fn create_task(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::Task>, (StatusCode, Json<ErrorBody>)> {
    reject_nulls(&raw, &["status"])?;
    let data: TaskCreate = serde_json::from_value(raw).map_err(|e| {
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::validation("user_id", e.to_string())),
        )
    })?;
    if let Err(e) = data.validate() {
        let (field, msg) = e
            .field_errors()
            .iter()
            .next()
            .map(|(k, v)| {
                (
                    (*k).to_string(),
                    v.first()
                        .and_then(|x| x.message.as_ref().map(|m| m.to_string()))
                        .unwrap_or_default(),
                )
            })
            .unwrap_or_else(|| ("title".into(), "validation failed".into()));
        return Err(validation_error(&field, &msg));
    }
    let repo = TaskRepository::new(&s.pool);
    repo.create_task(&data)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_task(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::Task>, (StatusCode, Json<ErrorBody>)> {
    let present = present_keys(&raw);
    let data: TaskUpdate = serde_json::from_value(raw).map_err(|e| {
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::validation("body", e.to_string())),
        )
    })?;
    let repo = TaskRepository::new(&s.pool);
    repo.update_task(id, &data, &present)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_task(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ErrorBody>)> {
    let repo = TaskRepository::new(&s.pool);
    repo.delete_task(id).await.map_err(err_response)?;
    Ok(Json(json!({ "ok": true })))
}

// ── Reminders ────────────────────────────────────────────────────────────

async fn list_reminders(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_productivity::Reminder>>, (StatusCode, Json<ErrorBody>)> {
    let repo = TaskRepository::new(&s.pool);
    repo.list_reminders().await.map(Json).map_err(err_response)
}

async fn create_reminder(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::Reminder>, (StatusCode, Json<ErrorBody>)> {
    reject_nulls(&raw, &["is_completed"])?;
    let body = normalize_time_in_body(&raw)?;
    let mut data: ReminderCreate = serde_json::from_value(body).map_err(|e| {
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::validation("date", e.to_string())),
        )
    })?;
    apply_time_create(&mut data, &raw)?;
    if let Err(e) = data.validate() {
        let (field, msg) = e
            .field_errors()
            .iter()
            .next()
            .map(|(k, v)| {
                (
                    (*k).to_string(),
                    v.first()
                        .and_then(|x| x.message.as_ref().map(|m| m.to_string()))
                        .unwrap_or_default(),
                )
            })
            .unwrap_or_else(|| ("title".into(), "validation failed".into()));
        return Err(validation_error(&field, &msg));
    }
    let repo = TaskRepository::new(&s.pool);
    repo.create_reminder(&data)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_reminder(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::Reminder>, (StatusCode, Json<ErrorBody>)> {
    let present = present_keys(&raw);
    let body = normalize_time_in_body(&raw)?;
    let mut data: ReminderUpdate = serde_json::from_value(body).map_err(|e| {
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::validation("body", e.to_string())),
        )
    })?;
    if present.contains("time") {
        data.time = normalize_time(&raw)?;
    }
    let repo = TaskRepository::new(&s.pool);
    repo.update_reminder(id, &data, &present)
        .await
        .map(Json)
        .map_err(err_response)
}

// ── Courses ──────────────────────────────────────────────────────────────

async fn owner_id(pool: &DbPool) -> Result<i64, (StatusCode, Json<ErrorBody>)> {
    cortex_database::current_owner_id(pool)
        .await
        .map_err(err_response)
}

async fn list_courses(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_academics::Course>>, (StatusCode, Json<ErrorBody>)> {
    let owner = owner_id(&s.pool).await?;
    let repo = CourseRepository::new(&s.pool);
    repo.list_courses(owner)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_course(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_academics::Course>, (StatusCode, Json<ErrorBody>)> {
    reject_nulls(
        &raw,
        &[
            "status",
            "current_assignment",
            "total_assignments",
            "total_exams",
        ],
    )?;
    let data: CourseCreate = serde_json::from_value(raw).map_err(|e| {
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::validation("title", e.to_string())),
        )
    })?;
    if let Err(e) = data.validate() {
        let (field, msg) = e
            .field_errors()
            .iter()
            .next()
            .map(|(k, v)| {
                (
                    (*k).to_string(),
                    v.first()
                        .and_then(|x| x.message.as_ref().map(|m| m.to_string()))
                        .unwrap_or_default(),
                )
            })
            .unwrap_or_else(|| ("title".into(), "validation failed".into()));
        return Err(validation_error(&field, &msg));
    }
    let owner = owner_id(&s.pool).await?;
    let repo = CourseRepository::new(&s.pool);
    repo.create_course(owner, &data)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn get_course(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<cortex_academics::Course>, (StatusCode, Json<ErrorBody>)> {
    let owner = owner_id(&s.pool).await?;
    let repo = CourseRepository::new(&s.pool);
    repo.get_course(owner, id)
        .await
        .map_err(err_response)?
        .map(Json)
        .ok_or_else(|| err_response(ApiError::NotFound("Course not found".to_string())))
}

async fn update_course(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_academics::Course>, (StatusCode, Json<ErrorBody>)> {
    // Python reuses CourseCreate for PUT: title required (missing/null -> 422).
    let has_title = raw.get("title").map(|v| !v.is_null()).unwrap_or(false);
    if !has_title {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::missing("title", &raw)),
        ));
    }
    reject_nulls(
        &raw,
        &[
            "status",
            "current_assignment",
            "total_assignments",
            "total_exams",
        ],
    )?;
    let present = present_keys(&raw);
    let data: CourseCreate = serde_json::from_value(raw).map_err(|e| {
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::validation("body", e.to_string())),
        )
    })?;
    let owner = owner_id(&s.pool).await?;
    let repo = CourseRepository::new(&s.pool);
    repo.update_course(owner, id, &data, &present)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_course(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ErrorBody>)> {
    let owner = owner_id(&s.pool).await?;
    let repo = CourseRepository::new(&s.pool);
    repo.delete_course(owner, id).await.map_err(err_response)?;
    Ok(Json(json!({ "ok": true })))
}

/// Graceful-shutdown-aware serve loop (used by `main` and tests).
///
/// # Errors
/// Returns the underlying I/O error if binding or serving fails before a
/// shutdown signal.
pub async fn serve(config: &Config, state: AppState) -> std::io::Result<()> {
    let app = router(state);
    let listener = tokio::net::TcpListener::bind(config.bind_addr).await?;
    tracing::info!(addr = %config.bind_addr, "cortex-api listening");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
}

async fn shutdown_signal() {
    let ctrl_c = async {
        tokio::signal::ctrl_c()
            .await
            .expect("failed to install Ctrl+C handler");
    };
    #[cfg(unix)]
    let terminate = async {
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("failed to install SIGTERM handler")
            .recv()
            .await;
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        () = ctrl_c => {},
        () = terminate => {},
    }
    tracing::info!("shutdown signal received; draining connections");
}

// ── Final productivity cluster handlers ──────────────────────────────────

fn ext(s: &AppState) -> ProductivityExt<'_> {
    ProductivityExt::new(&s.pool)
}

fn bad_request(msg: &str) -> WireErr {
    (
        StatusCode::BAD_REQUEST,
        Json(ErrorBody::message(msg.to_string())),
    )
}

fn map_validation(e: ApiError) -> WireErr {
    match e {
        ApiError::Validation(m) => bad_request(&m),
        other => err_response(other),
    }
}

#[derive(serde::Deserialize, Default)]
struct HabitListQ {
    include_archived: Option<bool>,
    #[serde(rename = "type")]
    habit_type: Option<String>,
}

async fn list_habits_h(
    State(s): State<AppState>,
    Query(q): Query<HabitListQ>,
) -> Result<Json<Vec<cortex_productivity::Habit>>, WireErr> {
    ext(&s)
        .list_habits(q.include_archived.unwrap_or(false), q.habit_type.as_deref())
        .await
        .map(Json)
        .map_err(err_response)
}
async fn list_good_habits(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_productivity::Habit>>, WireErr> {
    ext(&s)
        .list_habits(false, Some("good"))
        .await
        .map(Json)
        .map_err(err_response)
}
async fn list_bad_habits(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_productivity::Habit>>, WireErr> {
    ext(&s)
        .list_habits(false, Some("bad"))
        .await
        .map(Json)
        .map_err(err_response)
}
async fn habits_today_h(State(s): State<AppState>) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).habits_today().await.map(Json).map_err(err_response)
}
async fn habit_heatmaps_h(State(s): State<AppState>) -> Result<Json<serde_json::Value>, WireErr> {
    let habits = ext(&s)
        .list_habits(false, None)
        .await
        .map_err(err_response)?;
    ext(&s)
        .heatmap_payload(&habits)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn get_habit_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<cortex_productivity::Habit>, WireErr> {
    ext(&s)
        .get_habit(id)
        .await
        .map_err(err_response)?
        .map(Json)
        .ok_or_else(|| err_response(ApiError::NotFound("Habit not found".into())))
}
async fn create_habit_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::Habit>, WireErr> {
    if raw.get("user_id").map(|v| v.is_null()).unwrap_or(true) {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::missing("user_id", &raw)),
        ));
    }
    let data: HabitCreate = serde_json::from_value(raw).map_err(|e| {
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::validation("body", e.to_string())),
        )
    })?;
    ext(&s)
        .create_habit(&data)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn update_habit_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::Habit>, WireErr> {
    let data: HabitCreate = serde_json::from_value(raw.clone()).map_err(|e| {
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::validation("body", e.to_string())),
        )
    })?;
    let _ = &raw;
    ext(&s)
        .update_habit_full(id, &data)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn update_habit_goal_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::Habit>, WireErr> {
    let goal = raw
        .get("goal")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    ext(&s)
        .set_habit_goal(id, goal)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn delete_habit_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).delete_habit(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}
async fn archive_habit_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    body: Option<axum::extract::Json<serde_json::Value>>,
) -> Result<Json<cortex_productivity::Habit>, WireErr> {
    let (reason, doc) = match &body {
        Some(axum::extract::Json(v)) => (
            v.get("reason")
                .and_then(|x| x.as_str())
                .map(|x| x.to_string()),
            v.get("document_id").and_then(|x| x.as_i64()),
        ),
        None => (None, None),
    };
    ext(&s)
        .archive_habit(id, reason, doc)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn unarchive_habit_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<cortex_productivity::Habit>, WireErr> {
    ext(&s)
        .unarchive_habit(id)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn list_habit_logs_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Vec<cortex_productivity::HabitLog>>, WireErr> {
    ext(&s)
        .list_habit_logs(id)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn create_habit_log_h(
    State(s): State<AppState>,
    axum::extract::Json(data): axum::extract::Json<HabitLogCreate>,
) -> Result<Json<cortex_productivity::HabitLog>, WireErr> {
    ext(&s)
        .create_habit_log(&data)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn update_habit_log_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::HabitLog>, WireErr> {
    let present = present_keys(&raw);
    let data: HabitLogUpdate = serde_json::from_value(raw).map_err(|e| {
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::validation("body", e.to_string())),
        )
    })?;
    ext(&s)
        .update_habit_log(id, &data, &present)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn delete_habit_log_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).delete_habit_log(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}
#[derive(serde::Deserialize)]
struct ReorderQ {
    log_ids: Vec<i64>,
}
#[derive(serde::Deserialize, Default)]
struct CalendarQ {
    #[serde(rename = "type")]
    habit_type: Option<String>,
    start: Option<chrono::NaiveDate>,
    end: Option<chrono::NaiveDate>,
}
async fn habit_calendar_h(
    State(s): State<AppState>,
    Query(q): Query<CalendarQ>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .habit_calendar(q.habit_type.as_deref(), q.start, q.end)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn reorder_habit_logs_h(
    State(s): State<AppState>,
    axum::extract::Json(data): axum::extract::Json<ReorderQ>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .reorder_habit_logs(&data.log_ids)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn habit_stats_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .habit_stats(id)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn habit_heatmap_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let habit = ext(&s)
        .get_habit(id)
        .await
        .map_err(err_response)?
        .ok_or_else(|| err_response(ApiError::NotFound("Habit not found".into())))?;
    let all = ext(&s)
        .heatmap_payload(std::slice::from_ref(&habit))
        .await
        .map_err(err_response)?;
    Ok(Json(
        all.get(id.to_string())
            .cloned()
            .unwrap_or(serde_json::Value::Null),
    ))
}
async fn habit_tracker_status_h(
    State(s): State<AppState>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .habit_tracker_status()
        .await
        .map(Json)
        .map_err(err_response)
}
async fn habit_tracker_summary_h(
    State(s): State<AppState>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .habit_tracker_summary()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn list_pomodoro_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_productivity::PomodoroSession>>, WireErr> {
    ext(&s)
        .list_pomodoro()
        .await
        .map(Json)
        .map_err(err_response)
}
async fn create_pomodoro_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::PomodoroSession>, WireErr> {
    if raw.get("user_id").map(|v| v.is_null()).unwrap_or(true) {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::missing("user_id", &raw)),
        ));
    }
    let start_raw = raw.get("start_time").and_then(|v| v.as_str()).unwrap_or("");
    let storage = cortex_productivity::parse_pydantic_dt(start_raw).ok_or_else(|| {
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::validation(
                "start_time",
                "Input should be a valid datetime",
            )),
        )
    })?;
    let duration = raw
        .get("duration_minutes")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let completed = raw
        .get("completed")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let mode = raw
        .get("mode")
        .and_then(|v| v.as_str())
        .unwrap_or("Focus")
        .to_string();
    let desc = raw
        .get("task_description")
        .and_then(|v| v.as_str())
        .map(|x| x.to_string());
    let uid = raw.get("user_id").and_then(|v| v.as_i64()).unwrap_or(0);
    ext(&s)
        .create_pomodoro(&storage, duration, completed, desc, &mode, uid)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn delete_pomodoro_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).delete_pomodoro(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

async fn list_daily_logs_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_productivity::DailyLog>>, WireErr> {
    ext(&s)
        .list_daily_logs()
        .await
        .map(Json)
        .map_err(err_response)
}
async fn create_daily_log_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::DailyLog>, WireErr> {
    if raw.get("user_id").map(|v| v.is_null()).unwrap_or(true) {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::missing("user_id", &raw)),
        ));
    }
    let date: chrono::NaiveDate = raw
        .get("date")
        .and_then(|v| v.as_str())
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| {
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(ErrorBody::validation("date", "date required")),
            )
        })?;
    let uid = raw.get("user_id").and_then(|v| v.as_i64()).unwrap_or(0);
    let tf = raw
        .get("time_focused")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let status = raw
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("active");
    ext(&s)
        .upsert_daily_log(uid, date, tf, status)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn update_daily_log_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::DailyLog>, WireErr> {
    let present = present_keys(&raw);
    let date = raw
        .get("date")
        .and_then(|v| v.as_str())
        .and_then(|x| x.parse().ok());
    let tf = raw.get("time_focused").and_then(|v| v.as_i64());
    let status = raw
        .get("status")
        .and_then(|v| v.as_str())
        .map(|x| x.to_string());
    let uid = raw.get("user_id").and_then(|v| v.as_i64());
    ext(&s)
        .update_daily_log(id, date, tf, status, uid, &present)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn delete_daily_log_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).delete_daily_log(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}
async fn daily_log_stats_h(State(s): State<AppState>) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .daily_log_stats()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn list_journal_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_productivity::JournalEntry>>, WireErr> {
    ext(&s).list_journal().await.map(Json).map_err(err_response)
}
async fn create_journal_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::JournalEntry>, WireErr> {
    if raw.get("user_id").map(|v| v.is_null()).unwrap_or(true) {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::missing("user_id", &raw)),
        ));
    }
    let date: chrono::NaiveDate = raw
        .get("date")
        .and_then(|v| v.as_str())
        .and_then(|x| x.parse().ok())
        .ok_or_else(|| {
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(ErrorBody::validation("date", "date required")),
            )
        })?;
    let content = raw.get("content").and_then(|v| v.as_str()).unwrap_or("");
    ext(&s)
        .create_journal(
            date,
            content,
            raw.get("mood")
                .and_then(|v| v.as_str())
                .map(|x| x.to_string()),
            raw.get("tags")
                .and_then(|v| v.as_str())
                .map(|x| x.to_string()),
            raw.get("user_id").and_then(|v| v.as_i64()).unwrap_or(0),
        )
        .await
        .map(Json)
        .map_err(err_response)
}
async fn update_journal_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::JournalEntry>, WireErr> {
    let date: chrono::NaiveDate = raw
        .get("date")
        .and_then(|v| v.as_str())
        .and_then(|x| x.parse().ok())
        .ok_or_else(|| {
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(ErrorBody::validation("date", "date required")),
            )
        })?;
    let content = raw.get("content").and_then(|v| v.as_str()).unwrap_or("");
    ext(&s)
        .update_journal_full(
            id,
            date,
            content,
            raw.get("mood")
                .and_then(|v| v.as_str())
                .map(|x| x.to_string()),
            raw.get("tags")
                .and_then(|v| v.as_str())
                .map(|x| x.to_string()),
            raw.get("user_id").and_then(|v| v.as_i64()).unwrap_or(0),
        )
        .await
        .map(Json)
        .map_err(err_response)
}
async fn delete_journal_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).delete_journal(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

fn event_time(raw: &serde_json::Value, field: &str) -> Result<Option<String>, WireErr> {
    match raw.get(field) {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(v) => cortex_productivity::parse_reminder_time_value(v)
            .map(Some)
            .map_err(|reason| {
                if reason == "__time_type__" {
                    (
                        StatusCode::UNPROCESSABLE_ENTITY,
                        Json(ErrorBody::validation(field, "Input should be a valid time")),
                    )
                } else {
                    (
                        StatusCode::UNPROCESSABLE_ENTITY,
                        Json(ErrorBody::time_parsing(v, &reason)),
                    )
                }
            }),
    }
}

async fn list_events_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_productivity::EventRow>>, WireErr> {
    ext(&s).list_events().await.map(Json).map_err(err_response)
}
async fn events_today_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_productivity::EventRow>>, WireErr> {
    let today = chrono::Local::now().date_naive().to_string();
    let all = ext(&s).list_events().await.map_err(err_response)?;
    Ok(Json(
        all.into_iter()
            .filter(|e| e.date.to_string() == today)
            .collect(),
    ))
}
async fn create_event_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::EventRow>, WireErr> {
    if raw.get("user_id").map(|v| v.is_null()).unwrap_or(true) {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::missing("user_id", &raw)),
        ));
    }
    let time = event_time(&raw, "time")?;
    let date: chrono::NaiveDate = raw
        .get("date")
        .and_then(|v| v.as_str())
        .and_then(|x| x.parse().ok())
        .ok_or_else(|| {
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(ErrorBody::validation("date", "date required")),
            )
        })?;
    ext(&s)
        .create_event(
            raw.get("title").and_then(|v| v.as_str()).unwrap_or(""),
            time,
            date,
            raw.get("location")
                .and_then(|v| v.as_str())
                .map(|x| x.to_string()),
            raw.get("is_completed")
                .and_then(|v| v.as_bool())
                .unwrap_or(false),
            raw.get("user_id").and_then(|v| v.as_i64()).unwrap_or(0),
        )
        .await
        .map(Json)
        .map_err(err_response)
}
async fn update_event_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::EventRow>, WireErr> {
    let present = present_keys(&raw);
    let time = if present.contains("time") {
        event_time(&raw, "time")?
    } else {
        None
    };
    let date = raw
        .get("date")
        .and_then(|v| v.as_str())
        .and_then(|x| x.parse().ok());
    ext(&s)
        .update_event(
            id,
            raw.get("title")
                .and_then(|v| v.as_str())
                .map(|x| x.to_string()),
            date,
            time,
            raw.get("location")
                .and_then(|v| v.as_str())
                .map(|x| x.to_string()),
            raw.get("is_completed").and_then(|v| v.as_bool()),
            raw.get("user_id").and_then(|v| v.as_i64()),
            &present,
        )
        .await
        .map(Json)
        .map_err(err_response)
}
async fn delete_event_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).delete_event(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

#[derive(serde::Deserialize, Default)]
struct ScheduleQ {
    day_of_week: Option<i64>,
}
async fn list_schedule_events_h(
    State(s): State<AppState>,
    Query(q): Query<ScheduleQ>,
) -> Result<Json<Vec<serde_json::Value>>, WireErr> {
    let rows = ext(&s)
        .list_schedule_events(q.day_of_week)
        .await
        .map_err(err_response)?;
    Ok(Json(rows.into_iter().map(schedule_event_json).collect()))
}
fn schedule_event_json(r: cortex_productivity::ScheduleEventRow) -> serde_json::Value {
    json!({
        "id": r.id, "title": r.title, "day_of_week": r.day_of_week,
        "start_time": r.start_time.as_deref().map(cortex_productivity::normalize_time_str),
        "end_time": r.end_time.as_deref().map(cortex_productivity::normalize_time_str),
        "event_type": r.event_type, "location": r.location,
        "reference_type": r.reference_type, "reference_id": r.reference_id,
        "color": r.color, "user_id": r.user_id,
        "created_at": r.created_at.as_deref().map(cortex_productivity::fmt_pydantic_dt),
    })
}
async fn create_schedule_event_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, WireErr> {
    if raw.get("user_id").map(|v| v.is_null()).unwrap_or(true) {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::missing("user_id", &raw)),
        ));
    }
    let uid = raw.get("user_id").and_then(|v| v.as_i64()).unwrap_or(0);
    let row = ext(&s)
        .create_schedule_event(&raw, uid)
        .await
        .map_err(err_response)?;
    Ok(Json(schedule_event_json(row)))
}
async fn update_schedule_event_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let present = present_keys(&raw);
    let row = ext(&s)
        .update_schedule_event(id, &raw, &present)
        .await
        .map_err(err_response)?;
    Ok(Json(schedule_event_json(row)))
}
async fn delete_schedule_event_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .delete_schedule_event(id)
        .await
        .map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

#[derive(serde::Deserialize, Default)]
struct DateQ {
    date: Option<chrono::NaiveDate>,
}
async fn list_dailyschedule_h(
    State(s): State<AppState>,
    Query(q): Query<DateQ>,
) -> Result<Json<Vec<serde_json::Value>>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    let date = q.date.ok_or_else(|| {
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::validation("date", "Field required")),
        )
    })?;
    ext(&s)
        .list_daily_schedule(owner, date)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn create_dailyschedule_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<(StatusCode, Json<serde_json::Value>), WireErr> {
    let owner = owner_id(&s.pool).await?;
    match ext(&s).create_daily_schedule(owner, &raw).await {
        Ok(v) => Ok((StatusCode::CREATED, Json(v))),
        Err(ApiError::Validation(m)) => Err(bad_request(&m)),
        Err(e) => Err(err_response(e)),
    }
}
async fn update_dailyschedule_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    let present = present_keys(&raw);
    match ext(&s)
        .update_daily_schedule(owner, id, &raw, &present)
        .await
    {
        Ok(v) => Ok(Json(v)),
        Err(ApiError::Validation(m)) => Err(bad_request(&m)),
        Err(e) => Err(err_response(e)),
    }
}
async fn toggle_dailyschedule_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    ext(&s)
        .toggle_daily_schedule(owner, id)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn delete_dailyschedule_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    ext(&s)
        .delete_daily_schedule(owner, id)
        .await
        .map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}
async fn dailyschedule_stats_h(
    State(s): State<AppState>,
    Query(q): Query<DateQ>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    let date = q.date.ok_or_else(|| {
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody::validation("date", "Field required")),
        )
    })?;
    ext(&s)
        .daily_schedule_stats(owner, date)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn list_course_notes_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Vec<cortex_productivity::NoteRow>>, WireErr> {
    ext(&s)
        .list_course_notes(id)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn list_notes_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_productivity::NoteRow>>, WireErr> {
    ext(&s).list_notes().await.map(Json).map_err(err_response)
}
async fn create_note_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::NoteRow>, WireErr> {
    let date: chrono::NaiveDate = raw
        .get("created_date")
        .and_then(|v| v.as_str())
        .and_then(|x| x.parse().ok())
        .ok_or_else(|| {
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(ErrorBody::validation("created_date", "date required")),
            )
        })?;
    ext(&s)
        .create_note(
            raw.get("title").and_then(|v| v.as_str()).unwrap_or(""),
            raw.get("content")
                .and_then(|v| v.as_str())
                .map(|x| x.to_string()),
            raw.get("course_id").and_then(|v| v.as_i64()).unwrap_or(0),
            date,
            raw.get("pinned").and_then(|v| v.as_bool()).unwrap_or(false),
        )
        .await
        .map(Json)
        .map_err(err_response)
}
async fn update_note_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::NoteRow>, WireErr> {
    let date: chrono::NaiveDate = raw
        .get("created_date")
        .and_then(|v| v.as_str())
        .and_then(|x| x.parse().ok())
        .ok_or_else(|| {
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(ErrorBody::validation("created_date", "date required")),
            )
        })?;
    ext(&s)
        .update_note_full(
            id,
            raw.get("title").and_then(|v| v.as_str()).unwrap_or(""),
            raw.get("content")
                .and_then(|v| v.as_str())
                .map(|x| x.to_string()),
            raw.get("course_id").and_then(|v| v.as_i64()).unwrap_or(0),
            date,
            raw.get("pinned").and_then(|v| v.as_bool()).unwrap_or(false),
        )
        .await
        .map(Json)
        .map_err(err_response)
}
async fn pin_note_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .toggle_note_pin(id)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn delete_note_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).delete_note(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

#[derive(serde::Deserialize, Default)]
struct GoalsQ {
    habit_id: Option<i64>,
}
async fn list_goals_h(
    State(s): State<AppState>,
    Query(q): Query<GoalsQ>,
) -> Result<Json<Vec<cortex_productivity::GoalRow>>, WireErr> {
    ext(&s)
        .list_goals(q.habit_id)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn create_goal_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::GoalRow>, WireErr> {
    ext(&s)
        .create_goal(&raw)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn update_goal_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::GoalRow>, WireErr> {
    ext(&s)
        .update_goal_full(id, &raw)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn complete_goal_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<cortex_productivity::GoalRow>, WireErr> {
    ext(&s)
        .complete_goal(id)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn delete_goal_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).delete_goal(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

async fn list_notifications_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_productivity::NotificationRow>>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    ext(&s)
        .list_notifications(owner)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn notification_unread_h(
    State(s): State<AppState>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    let n = ext(&s).unread_count(owner).await.map_err(err_response)?;
    Ok(Json(json!({"unread": n})))
}
async fn notification_read_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<cortex_productivity::NotificationRow>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    ext(&s)
        .mark_notification_read(owner, id)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn notification_mark_all_h(
    State(s): State<AppState>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    ext(&s).mark_all_read(owner).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}
async fn delete_notification_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    ext(&s)
        .delete_notification(owner, id)
        .await
        .map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}
async fn clear_notifications_h(
    State(s): State<AppState>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    let n = ext(&s)
        .clear_notifications(owner)
        .await
        .map_err(err_response)?;
    Ok(Json(json!({"ok": true, "deleted": n})))
}

async fn eisenhower_matrix_h(
    State(s): State<AppState>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .eisenhower_matrix()
        .await
        .map(Json)
        .map_err(err_response)
}
async fn eisenhower_complete_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<cortex_productivity::Task>, WireErr> {
    ext(&s)
        .complete_task(id)
        .await
        .map(Json)
        .map_err(err_response)
}
async fn weekly_reset_h(State(s): State<AppState>) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).weekly_reset().await.map(Json).map_err(err_response)
}

// ── WB2 handlers (assignments/exams/grades/curriculum/enrollment) ────────

fn ax(s: &AppState) -> AcademicsExt<'_> {
    AcademicsExt::new(&s.pool)
}

#[derive(serde::Deserialize, Default)]
struct AssignmentQ {
    #[serde(rename = "type")]
    type_: Option<String>,
    status: Option<String>,
    course_id: Option<i64>,
}

fn missing_field(field: &str, raw: &serde_json::Value) -> WireErr {
    (
        StatusCode::UNPROCESSABLE_ENTITY,
        Json(ErrorBody::missing(field, raw)),
    )
}

fn is_blank_or_null(raw: &serde_json::Value, field: &str) -> bool {
    matches!(raw.get(field), None | Some(serde_json::Value::Null))
}

async fn list_assignments_h(
    State(s): State<AppState>,
    Query(q): Query<AssignmentQ>,
) -> Result<Json<Vec<cortex_academics::AssignmentRow>>, WireErr> {
    ax(&s)
        .list_assignments(q.type_.as_deref(), q.status.as_deref(), q.course_id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn assignment_analytics_h(
    State(s): State<AppState>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ax(&s)
        .assignment_analytics()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn list_course_assignments_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Vec<cortex_academics::AssignmentRow>>, WireErr> {
    ax(&s)
        .list_course_assignments(id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_assignment_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_academics::AssignmentRow>, WireErr> {
    if is_blank_or_null(&raw, "title") {
        return Err(missing_field("title", &raw));
    }
    if is_blank_or_null(&raw, "due_date") {
        return Err(missing_field("due_date", &raw));
    }
    reject_nulls(&raw, &["status", "type"])?;
    ax(&s)
        .create_assignment(&raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_assignment_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_academics::AssignmentRow>, WireErr> {
    if is_blank_or_null(&raw, "title") {
        return Err(missing_field("title", &raw));
    }
    if is_blank_or_null(&raw, "due_date") {
        return Err(missing_field("due_date", &raw));
    }
    reject_nulls(&raw, &["status", "type"])?;
    ax(&s)
        .update_assignment_full(id, &raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_assignment_status_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_academics::AssignmentRow>, WireErr> {
    if is_blank_or_null(&raw, "status") {
        return Err(missing_field("status", &raw));
    }
    let status = raw
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if !matches!(status.as_str(), "Not started" | "In progress" | "Completed") {
        // Python: HTTPException(400, detail={"error": "Invalid status"})
        // → {"detail": {"error": "Invalid status"}} (golden final2).
        return Err((
            StatusCode::BAD_REQUEST,
            Json(ErrorBody {
                detail: json!({"error": "Invalid status"}),
            }),
        ));
    }
    ax(&s)
        .set_assignment_status(id, &status)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn complete_assignment_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<cortex_academics::AssignmentRow>, WireErr> {
    ax(&s)
        .set_assignment_status(id, "Completed")
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_assignment_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ax(&s).delete_assignment(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

async fn list_exams_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_academics::ExamRow>>, WireErr> {
    ax(&s)
        .list_exams(None)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn list_course_exams_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Vec<cortex_academics::ExamRow>>, WireErr> {
    ax(&s)
        .list_exams(Some(id))
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_exam_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_academics::ExamRow>, WireErr> {
    if is_blank_or_null(&raw, "title") {
        return Err(missing_field("title", &raw));
    }
    if is_blank_or_null(&raw, "course_id") {
        return Err(missing_field("course_id", &raw));
    }
    if is_blank_or_null(&raw, "date") {
        return Err(missing_field("date", &raw));
    }
    reject_nulls(&raw, &["status"])?;
    ax(&s)
        .create_exam(&raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_exam_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ax(&s).delete_exam(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

async fn list_grades_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_academics::GradeRow>>, WireErr> {
    ax(&s)
        .list_grades(None)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn list_course_grades_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Vec<cortex_academics::GradeRow>>, WireErr> {
    if !ax(&s).course_exists(id).await.map_err(err_response)? {
        return Err(err_response(ApiError::NotFound("Course not found".into())));
    }
    ax(&s)
        .list_grades(Some(id))
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_grade_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_academics::GradeRow>, WireErr> {
    if is_blank_or_null(&raw, "course_id") {
        return Err(missing_field("course_id", &raw));
    }
    reject_nulls(&raw, &["title", "points_earned", "points_possible"])?;
    ax(&s)
        .create_grade(&raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_grade_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_academics::GradeRow>, WireErr> {
    if is_blank_or_null(&raw, "course_id") {
        return Err(missing_field("course_id", &raw));
    }
    reject_nulls(&raw, &["title", "points_earned", "points_possible"])?;
    ax(&s)
        .update_grade_full(id, &raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_grade_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ax(&s).delete_grade(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

async fn list_course_weights_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Vec<cortex_academics::CourseWeightRow>>, WireErr> {
    ax(&s)
        .list_weights(id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_weight_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_academics::CourseWeightRow>, WireErr> {
    if is_blank_or_null(&raw, "course_id") {
        return Err(missing_field("course_id", &raw));
    }
    if is_blank_or_null(&raw, "name") {
        return Err(missing_field("name", &raw));
    }
    reject_nulls(&raw, &["weight"])?;
    ax(&s)
        .create_weight(&raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_weight_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_academics::CourseWeightRow>, WireErr> {
    reject_nulls(&raw, &["name", "weight"])?;
    let present = present_keys(&raw);
    ax(&s)
        .update_weight_partial(id, &raw, &present)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_weight_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ax(&s).delete_weight(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

async fn grades_calculate_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, WireErr> {
    if is_blank_or_null(&raw, "course_id") {
        return Err(missing_field("course_id", &raw));
    }
    let course_id = raw.get("course_id").and_then(|v| v.as_i64()).unwrap_or(0);
    ax(&s)
        .calculate_grade(course_id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn grades_gpa_h(State(s): State<AppState>) -> Result<Json<serde_json::Value>, WireErr> {
    ax(&s).gpa_summary().await.map(Json).map_err(err_response)
}

async fn grades_needed_on_final_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, WireErr> {
    if is_blank_or_null(&raw, "current_pct") {
        return Err(missing_field("current_pct", &raw));
    }
    reject_nulls(&raw, &["current_pct", "final_weight_pct", "desired_pct"])?;
    let current = raw
        .get("current_pct")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let weight = raw
        .get("final_weight_pct")
        .and_then(|v| v.as_f64())
        .unwrap_or(30.0);
    let desired = raw
        .get("desired_pct")
        .and_then(|v| v.as_f64())
        .unwrap_or(90.0);
    let needed = cortex_academics::needed_on_final(current, weight, desired);
    Ok(Json(json!({"needed_pct": needed})))
}

async fn list_institutions_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_academics::InstitutionRow>>, WireErr> {
    ax(&s)
        .list_institutions(true)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn list_all_institutions_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_academics::InstitutionRow>>, WireErr> {
    ax(&s)
        .list_institutions(false)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn get_institution_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<cortex_academics::InstitutionRow>, WireErr> {
    ax(&s)
        .get_institution_or_404(id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_institution_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_academics::InstitutionRow>, WireErr> {
    if is_blank_or_null(&raw, "name") {
        return Err(missing_field("name", &raw));
    }
    if is_blank_or_null(&raw, "short_name") {
        return Err(missing_field("short_name", &raw));
    }
    reject_nulls(&raw, &["is_active"])?;
    ax(&s)
        .create_institution(&raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn toggle_institution_status_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ax(&s)
        .toggle_institution_status(id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn list_programs_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Vec<cortex_academics::ProgramRow>>, WireErr> {
    ax(&s)
        .list_programs(id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_program_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_academics::ProgramRow>, WireErr> {
    if is_blank_or_null(&raw, "name") {
        return Err(missing_field("name", &raw));
    }
    if is_blank_or_null(&raw, "code") {
        return Err(missing_field("code", &raw));
    }
    reject_nulls(&raw, &["duration"])?;
    ax(&s)
        .create_program(id, &raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn get_program_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<cortex_academics::ProgramRow>, WireErr> {
    ax(&s)
        .get_program_or_404(id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn list_subjects_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Vec<cortex_academics::SubjectRow>>, WireErr> {
    ax(&s)
        .list_subjects(id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_subject_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_academics::SubjectRow>, WireErr> {
    if is_blank_or_null(&raw, "name") {
        return Err(missing_field("name", &raw));
    }
    if is_blank_or_null(&raw, "code") {
        return Err(missing_field("code", &raw));
    }
    reject_nulls(&raw, &["credits"])?;
    ax(&s)
        .create_subject(id, &raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn get_subject_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<cortex_academics::SubjectRow>, WireErr> {
    ax(&s)
        .get_subject_or_404(id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn list_units_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Vec<cortex_academics::UnitRow>>, WireErr> {
    ax(&s).list_units(id).await.map(Json).map_err(err_response)
}

async fn create_unit_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_academics::UnitRow>, WireErr> {
    if is_blank_or_null(&raw, "unit_number") {
        return Err(missing_field("unit_number", &raw));
    }
    if is_blank_or_null(&raw, "name") {
        return Err(missing_field("name", &raw));
    }
    ax(&s)
        .create_unit(id, &raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn get_unit_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<cortex_academics::UnitRow>, WireErr> {
    ax(&s)
        .get_unit_or_404(id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn enrollment_summary_h(
    State(s): State<AppState>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    ax(&s)
        .enrollment_summary(owner)
        .await
        .map(Json)
        .map_err(err_response)
}

// ── WB3 handlers ───────────────────────────────────────────────────────────

/// 501 stub (Workstream C-owned routes).
async fn missions_not_yet_migrated() -> (StatusCode, Json<ErrorBody>) {
    courses_not_yet_migrated().await
}

fn ok_json() -> WireErr {
    (StatusCode::OK, Json(ErrorBody::message("")))
}

/// Domain Validation -> HTTP 400 with the message as detail (Python
/// `HTTPException(400, msg)` parity for claim/enrollment errors).
fn validation_as_400(e: ApiError) -> WireErr {
    match e {
        ApiError::Validation(m) => (StatusCode::BAD_REQUEST, Json(ErrorBody::message(m))),
        other => err_response(other),
    }
}

/// Partial fields in schema order (present keys only, values kept raw).
fn partial_fields(
    raw: &serde_json::Value,
    schema_order: &[&str],
) -> Vec<(String, serde_json::Value)> {
    let present = present_keys(raw);
    schema_order
        .iter()
        .filter(|f| present.contains(**f))
        .map(|f| {
            (
                f.to_string(),
                raw.get(*f).cloned().unwrap_or(serde_json::Value::Null),
            )
        })
        .collect()
}

fn range_error(field: &str, input: &serde_json::Value, kind: &str, bound: i64) -> WireErr {
    let (ty, msg, ctx_key) = if kind == "le" {
        (
            "less_than_equal",
            format!("Input should be less than or equal to {bound}"),
            "le",
        )
    } else {
        (
            "greater_than_equal",
            format!("Input should be greater than or equal to {bound}"),
            "ge",
        )
    };
    (
        StatusCode::UNPROCESSABLE_ENTITY,
        Json(ErrorBody {
            detail: json!([{
                "type": ty,
                "loc": ["body", field],
                "msg": msg,
                "input": input.clone(),
                "ctx": {ctx_key: bound},
            }]),
        }),
    )
}

fn query_range_error(field: &str, input: &str, kind: &str, bound: i64) -> WireErr {
    let (ty, msg, ctx_key) = if kind == "le" {
        (
            "less_than_equal",
            format!("Input should be less than or equal to {bound}"),
            "le",
        )
    } else {
        (
            "greater_than_equal",
            format!("Input should be greater than or equal to {bound}"),
            "ge",
        )
    };
    (
        StatusCode::UNPROCESSABLE_ENTITY,
        Json(ErrorBody {
            detail: json!([{
                "type": ty,
                "loc": ["query", field],
                "msg": msg,
                "input": input,
                "ctx": {ctx_key: bound},
            }]),
        }),
    )
}

fn value_error(field: &str, input: &serde_json::Value, msg: &str) -> WireErr {
    (
        StatusCode::UNPROCESSABLE_ENTITY,
        Json(ErrorBody {
            detail: json!([{
                "type": "value_error",
                "loc": ["body", field],
                "msg": format!("Value error, {msg}"),
                "input": input.clone(),
                "ctx": {"error": {}},
            }]),
        }),
    )
}

// ── Characters ─────────────────────────────────────────────────────────────

#[derive(serde::Deserialize, Default)]
struct QuestListQ {
    status: Option<String>,
    priority: Option<String>,
    category: Option<String>,
}

async fn get_character_h(
    State(s): State<AppState>,
    Path(user_id): Path<i64>,
) -> Result<Json<cortex_productivity::CharacterRow>, WireErr> {
    ext(&s)
        .get_character_by_user(user_id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn get_character_stats_h(
    State(s): State<AppState>,
    Path(user_id): Path<i64>,
) -> Result<Json<cortex_productivity::CharacterRow>, WireErr> {
    get_character_h(State(s), Path(user_id)).await
}

async fn create_character_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::CharacterRow>, WireErr> {
    if is_blank_or_null(&raw, "name") {
        return Err(missing_field("name", &raw));
    }
    if is_blank_or_null(&raw, "user_id") {
        return Err(missing_field("user_id", &raw));
    }
    reject_nulls(
        &raw,
        &[
            "class_name",
            "level",
            "xp",
            "strength",
            "agility",
            "intelligence",
            "endurance",
            "current_quests",
        ],
    )?;
    let g_i = |k: &str, d: i64| raw.get(k).and_then(serde_json::Value::as_i64).unwrap_or(d);
    ext(&s)
        .create_character(
            raw.get("user_id")
                .and_then(serde_json::Value::as_i64)
                .unwrap_or(0),
            raw.get("name")
                .and_then(serde_json::Value::as_str)
                .unwrap_or(""),
            raw.get("class_name")
                .and_then(serde_json::Value::as_str)
                .map(ToString::to_string)
                .or(Some("Wizard".to_string())),
            g_i("level", 1),
            g_i("xp", 0),
            g_i("strength", 5),
            g_i("agility", 5),
            g_i("intelligence", 5),
            g_i("endurance", 5),
            g_i("current_quests", 0),
        )
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_character_h(
    State(s): State<AppState>,
    Path(user_id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::CharacterRow>, WireErr> {
    // CharacterUpdate fields are all Optional WITHOUT defaults — explicit
    // null IS accepted by Pydantic and sets the column NULL (exclude_unset
    // keeps nulls). No reject_nulls here: partial_fields keeps the nulls,
    // and the repo binds them as NULL.
    let fields = partial_fields(
        &raw,
        &[
            "name",
            "class_name",
            "level",
            "xp",
            "strength",
            "agility",
            "intelligence",
            "endurance",
            "current_quests",
        ],
    );
    ext(&s)
        .update_character_partial(user_id, &fields)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn add_character_xp_h(
    State(s): State<AppState>,
    Path(user_id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::CharacterRow>, WireErr> {
    if is_blank_or_null(&raw, "amount") {
        return Err(missing_field("amount", &raw));
    }
    let amount = raw
        .get("amount")
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(0);
    ext(&s)
        .add_character_xp(user_id, amount)
        .await
        .map(Json)
        .map_err(err_response)
}

// ── Daily quests ───────────────────────────────────────────────────────────

async fn daily_quests_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_productivity::QuestRow>>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    ext(&s)
        .daily_quests(owner)
        .await
        .map(Json)
        .map_err(err_response)
}

// ── Quests ─────────────────────────────────────────────────────────────────

async fn list_quests_h(
    State(s): State<AppState>,
    Query(q): Query<QuestListQ>,
) -> Result<Json<Vec<cortex_productivity::QuestRow>>, WireErr> {
    ext(&s)
        .list_quests(
            q.status.as_deref().filter(|v| !v.is_empty()),
            q.priority.as_deref().filter(|v| !v.is_empty()),
            q.category.as_deref().filter(|v| !v.is_empty()),
        )
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_quest_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::QuestRow>, WireErr> {
    if is_blank_or_null(&raw, "title") {
        return Err(missing_field("title", &raw));
    }
    if is_blank_or_null(&raw, "user_id") {
        return Err(missing_field("user_id", &raw));
    }
    reject_nulls(&raw, &["xp_reward", "status", "priority"])?;
    ext(&s)
        .create_quest(&raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_quest_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::QuestRow>, WireErr> {
    if is_blank_or_null(&raw, "title") {
        return Err(missing_field("title", &raw));
    }
    if is_blank_or_null(&raw, "user_id") {
        return Err(missing_field("user_id", &raw));
    }
    reject_nulls(&raw, &["xp_reward", "status", "priority"])?;
    ext(&s)
        .update_quest_full(id, &raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn complete_quest_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<cortex_productivity::QuestRow>, WireErr> {
    ext(&s)
        .complete_quest(id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_quest_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).delete_quest(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

async fn list_quest_tasks_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Vec<cortex_productivity::QuestTaskRow>>, WireErr> {
    ext(&s)
        .list_quest_tasks(id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_quest_task_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::QuestTaskRow>, WireErr> {
    if is_blank_or_null(&raw, "quest_id") {
        return Err(missing_field("quest_id", &raw));
    }
    if is_blank_or_null(&raw, "title") {
        return Err(missing_field("title", &raw));
    }
    reject_nulls(&raw, &["completed"])?;
    ext(&s)
        .create_quest_task(&raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_quest_task_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::QuestTaskRow>, WireErr> {
    if is_blank_or_null(&raw, "quest_id") {
        return Err(missing_field("quest_id", &raw));
    }
    if is_blank_or_null(&raw, "title") {
        return Err(missing_field("title", &raw));
    }
    reject_nulls(&raw, &["completed"])?;
    ext(&s)
        .update_quest_task_full(id, &raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_quest_task_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).delete_quest_task(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

// ── Missions ───────────────────────────────────────────────────────────────

async fn list_missions_h(
    State(s): State<AppState>,
    Query(q): Query<QuestListQ>,
) -> Result<Json<Vec<cortex_productivity::MissionRow>>, WireErr> {
    ext(&s)
        .list_missions(
            q.status.as_deref().filter(|v| !v.is_empty()),
            q.priority.as_deref().filter(|v| !v.is_empty()),
        )
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_mission_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::MissionRow>, WireErr> {
    if is_blank_or_null(&raw, "title") {
        return Err(missing_field("title", &raw));
    }
    if is_blank_or_null(&raw, "user_id") {
        return Err(missing_field("user_id", &raw));
    }
    reject_nulls(&raw, &["priority", "status", "xp_reward"])?;
    ext(&s)
        .create_mission(&raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_mission_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::MissionRow>, WireErr> {
    let fields = partial_fields(
        &raw,
        &[
            "title",
            "description",
            "mission_type",
            "priority",
            "status",
            "due_date",
            "xp_reward",
            "linked_quests",
        ],
    );
    ext(&s)
        .update_mission_partial(id, &fields)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_mission_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).delete_mission(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

async fn complete_mission_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<cortex_productivity::MissionRow>, WireErr> {
    ext(&s)
        .complete_mission(id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn mission_linked_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Vec<cortex_productivity::QuestRow>>, WireErr> {
    ext(&s)
        .mission_linked_quests(id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn list_mission_tasks_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Vec<cortex_productivity::MissionTaskRow>>, WireErr> {
    ext(&s)
        .list_mission_tasks(id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_mission_task_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::MissionTaskRow>, WireErr> {
    if is_blank_or_null(&raw, "title") {
        return Err(missing_field("title", &raw));
    }
    reject_nulls(&raw, &["completed", "sort_order"])?;
    ext(&s)
        .create_mission_task(id, &raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_mission_task_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::MissionTaskRow>, WireErr> {
    let fields = partial_fields(&raw, &["title", "completed", "sort_order"]);
    ext(&s)
        .update_mission_task_partial(id, &fields)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_mission_task_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .delete_mission_task(id)
        .await
        .map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

// ── Rewards ────────────────────────────────────────────────────────────────

#[derive(serde::Deserialize, Default)]
struct RewardListQ {
    available: Option<bool>,
}

#[derive(serde::Deserialize, Default)]
struct ClaimQ {
    user_id: Option<i64>,
}

async fn list_rewards_h(
    State(s): State<AppState>,
    Query(q): Query<RewardListQ>,
) -> Result<Json<Vec<cortex_productivity::RewardRow>>, WireErr> {
    ext(&s)
        .list_rewards(q.available)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn list_claimed_rewards_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_productivity::RewardRow>>, WireErr> {
    ext(&s)
        .list_claimed_rewards()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_reward_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::RewardRow>, WireErr> {
    if is_blank_or_null(&raw, "title") {
        return Err(missing_field("title", &raw));
    }
    if is_blank_or_null(&raw, "user_id") {
        return Err(missing_field("user_id", &raw));
    }
    if is_blank_or_null(&raw, "xp_cost") {
        return Err(missing_field("xp_cost", &raw));
    }
    reject_nulls(&raw, &["is_available"])?;
    ext(&s)
        .create_reward(&raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_reward_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::RewardRow>, WireErr> {
    let fields = partial_fields(
        &raw,
        &[
            "title",
            "description",
            "xp_cost",
            "image_url",
            "category",
            "is_available",
        ],
    );
    ext(&s)
        .update_reward_partial(id, &fields)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_reward_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).delete_reward(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

async fn claim_reward_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    Query(q): Query<ClaimQ>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let Some(user_id) = q.user_id else {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ErrorBody {
                detail: json!([{
                    "type": "missing",
                    "loc": ["query", "user_id"],
                    "msg": "Field required",
                    "input": null,
                }]),
            }),
        ));
    };
    let outcome = ext(&s)
        .claim_reward(id, user_id)
        .await
        .map_err(validation_as_400)?;
    Ok(Json(json!({
        "reward_id": outcome.reward_id,
        "title": outcome.title,
        "xp_cost": outcome.xp_cost,
        "xp_remaining": outcome.xp_remaining,
        "claimed_at": cortex_productivity::fmt_wire_dt(&outcome.claimed_at),
    })))
}

// ── Life areas ─────────────────────────────────────────────────────────────

async fn list_life_areas_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_productivity::LifeAreaRow>>, WireErr> {
    ext(&s)
        .list_life_areas()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_life_area_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::LifeAreaRow>, WireErr> {
    if is_blank_or_null(&raw, "name") {
        return Err(missing_field("name", &raw));
    }
    if is_blank_or_null(&raw, "user_id") {
        return Err(missing_field("user_id", &raw));
    }
    reject_nulls(
        &raw,
        &[
            "satisfaction_score",
            "status",
            "progress_percent",
            "sort_order",
            "total_xp_earned",
        ],
    )?;
    ext(&s)
        .create_life_area(&raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_life_area_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::LifeAreaRow>, WireErr> {
    let fields = partial_fields(
        &raw,
        &[
            "name",
            "satisfaction_score",
            "goal",
            "target_days",
            "status",
            "description",
            "image_url",
            "progress_percent",
            "sort_order",
            "total_xp_earned",
        ],
    );
    ext(&s)
        .update_life_area_partial(id, &fields)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_life_area_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).delete_life_area(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

async fn life_area_goals_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Vec<cortex_productivity::GoalRow>>, WireErr> {
    ext(&s)
        .life_area_goals(id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn complete_life_area_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<cortex_productivity::LifeAreaRow>, WireErr> {
    ext(&s)
        .complete_life_area(id)
        .await
        .map(Json)
        .map_err(err_response)
}

// ── Braindumps / study-plans ───────────────────────────────────────────────

async fn get_braindump_h(State(s): State<AppState>) -> Result<Json<serde_json::Value>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    match ext(&s).get_braindump(owner).await.map_err(err_response)? {
        Some(row) => {
            let mut v = serde_json::json!({
                "id": row.id,
                "user_id": row.user_id,
                "content": row.content,
                "updated_at": row.updated_at.as_deref().map(cortex_productivity::fmt_pydantic_dt),
            });
            let linked = ext(&s)
                .braindump_draft_id(owner)
                .await
                .map_err(err_response)?;
            v.as_object_mut()
                .unwrap()
                .insert("linked_document_id".into(), serde_json::json!(linked));
            Ok(Json(v))
        }
        None => Ok(Json(
            serde_json::json!({"content": null, "linked_document_id": null}),
        )),
    }
}

async fn upsert_braindump_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    let content = raw
        .get("content")
        .and_then(serde_json::Value::as_str)
        .map(ToString::to_string);
    let row = ext(&s)
        .upsert_braindump(owner, content.clone())
        .await
        .map_err(err_response)?;
    // Python upserts a draft KbDocument (braindump_draft.upsert_draft) and
    // returns its id; empty content creates no draft -> null.
    let linked = ext(&s)
        .braindump_upsert_draft(owner, content.as_deref())
        .await
        .map_err(err_response)?;
    let mut v = serde_json::json!({
        "id": row.id,
        "user_id": row.user_id,
        "content": row.content,
        "updated_at": row.updated_at.as_deref().map(cortex_productivity::fmt_pydantic_dt),
    });
    v.as_object_mut()
        .unwrap()
        .insert("linked_document_id".into(), serde_json::json!(linked));
    Ok(Json(v))
}

async fn list_study_plans_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<serde_json::Value>>, WireErr> {
    ext(&s)
        .list_study_plans()
        .await
        .map(|rows| {
            Json(
                rows.iter()
                    .map(cortex_productivity::study_plan_wire)
                    .collect(),
            )
        })
        .map_err(err_response)
}

async fn create_study_plan_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, WireErr> {
    if is_blank_or_null(&raw, "subject") {
        return Err(missing_field("subject", &raw));
    }
    reject_nulls(&raw, &["exam_date"])?;
    let subject = raw
        .get("subject")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string();
    let exam_date = raw
        .get("exam_date")
        .and_then(serde_json::Value::as_str)
        .map(ToString::to_string);
    let weeks = raw
        .get("weeks")
        .cloned()
        .unwrap_or_else(|| serde_json::json!([]));
    ext(&s)
        .create_study_plan(&subject, exam_date, &weeks)
        .await
        .map(|row| Json(cortex_productivity::study_plan_wire(&row)))
        .map_err(err_response)
}

async fn get_study_plan_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .get_study_plan(id)
        .await
        .map(|row| Json(cortex_productivity::study_plan_wire(&row)))
        .map_err(err_response)
}

async fn delete_study_plan_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).delete_study_plan(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

// ── Mood ───────────────────────────────────────────────────────────────────

async fn create_mood_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::MoodRow>, WireErr> {
    if is_blank_or_null(&raw, "mood") {
        return Err(missing_field("mood", &raw));
    }
    reject_nulls(&raw, &["mood", "energy", "note"])?;
    let mood_raw = raw
        .get("mood")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let mood = mood_raw.trim().to_lowercase();
    if !["stressed", "focused", "relaxed"].contains(&mood.as_str()) {
        return Err(value_error(
            "mood",
            &serde_json::Value::String(mood_raw.to_string()),
            "mood must be one of stressed, focused, relaxed",
        ));
    }
    let energy_v = raw.get("energy").cloned();
    if let Some(v) = energy_v.as_ref().and_then(serde_json::Value::as_i64) {
        if v > 5 {
            return Err(range_error("energy", energy_v.as_ref().unwrap(), "le", 5));
        }
        if v < 1 {
            return Err(range_error("energy", energy_v.as_ref().unwrap(), "ge", 1));
        }
    }
    let energy = energy_v
        .as_ref()
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(3);
    let note = raw
        .get("note")
        .and_then(serde_json::Value::as_str)
        .map(ToString::to_string);
    let owner = owner_id(&s.pool).await?;
    ext(&s)
        .create_mood(owner, &mood, energy, note)
        .await
        .map(Json)
        .map_err(err_response)
}

#[derive(serde::Deserialize, Default)]
struct MoodListQ {
    start: Option<String>,
    end: Option<String>,
    limit: Option<i64>,
}

async fn list_moods_h(
    State(s): State<AppState>,
    Query(q): Query<MoodListQ>,
) -> Result<Json<Vec<cortex_productivity::MoodRow>>, WireErr> {
    let limit = q.limit.unwrap_or(100);
    if limit > 500 {
        return Err(query_range_error("limit", &limit.to_string(), "le", 500));
    }
    if limit < 1 {
        return Err(query_range_error("limit", &limit.to_string(), "ge", 1));
    }
    let owner = owner_id(&s.pool).await?;
    ext(&s)
        .list_moods(owner, q.start, q.end, limit)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_mood_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    ext(&s).delete_mood(owner, id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

#[derive(serde::Deserialize, Default)]
struct MoodQ {
    mood: Option<String>,
    days: Option<i64>,
}

async fn mood_session_params_h(
    State(_s): State<AppState>,
    Query(q): Query<MoodQ>,
) -> Json<serde_json::Value> {
    let mood_in = q.mood.unwrap_or_else(|| "focused".to_string());
    let key = mood_in.trim().to_lowercase();
    let (focus, break_type, difficulty, description) = match key.as_str() {
        "stressed" => (
            20,
            "Gentle (stretch / breathing / walk)",
            "Easy",
            "Short sprints with calming breaks and lighter material to reduce pressure.",
        ),
        "relaxed" => (
            35,
            "Creative (sketch / music / mini-game)",
            "Normal",
            "Comfortable pace with creative breaks to keep motivation up.",
        ),
        _ => (
            50,
            "Standard (5\u{2013}10 min away from screen)",
            "Challenging",
            "Long, deep focus blocks for the hardest topics while you're in the zone.",
        ),
    };
    Json(serde_json::json!({
        "mood": key,
        "focus_minutes": focus,
        "break_type": break_type,
        "difficulty": difficulty,
        "description": description,
    }))
}

fn dominant_mood(logs: &[cortex_productivity::MoodRow]) -> Option<String> {
    let mut counts: Vec<(String, i64)> = Vec::new();
    for l in logs {
        if let Some(e) = counts.iter_mut().find(|(m, _)| *m == l.mood) {
            e.1 += 1;
        } else {
            counts.push((l.mood.clone(), 1));
        }
    }
    // Counter.most_common: counts desc, ties by first-encounter order.
    let mut best: Option<(String, i64)> = None;
    for (m, c) in counts {
        if best.as_ref().map(|(_, b)| c > *b).unwrap_or(true) {
            best = Some((m, c));
        }
    }
    best.map(|(m, _)| m)
}

fn day_logs<'a>(
    logs: &'a [cortex_productivity::MoodRow],
    day: chrono::NaiveDate,
) -> Vec<&'a cortex_productivity::MoodRow> {
    logs.iter()
        .filter(|l| {
            cortex_productivity::parse_stored_dt(&l.logged_at)
                .map(|dt| dt.date() == day)
                .unwrap_or(false)
        })
        .collect()
}

fn p_round2(x: f64) -> f64 {
    (x * 100.0).round_ties_even() / 100.0
}

async fn mood_analytics_h(
    State(s): State<AppState>,
    Query(q): Query<MoodQ>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let days = q.days.unwrap_or(30);
    if days > 365 {
        return Err(query_range_error("days", &days.to_string(), "le", 365));
    }
    if days < 1 {
        return Err(query_range_error("days", &days.to_string(), "ge", 1));
    }
    let owner = owner_id(&s.pool).await?;
    let since = chrono::Local::now().naive_local() - chrono::Duration::days(days);
    let since_str = since.format("%Y-%m-%d %H:%M:%S").to_string();
    let logs = ext(&s)
        .mood_logs_since(owner, &since_str)
        .await
        .map_err(err_response)?;
    if logs.is_empty() {
        return Ok(Json(serde_json::json!({
            "total_entries": 0,
            "avg_energy": null,
            "dominant_mood": null,
            "distribution": [
                {"mood": "stressed", "count": 0},
                {"mood": "focused", "count": 0},
                {"mood": "relaxed", "count": 0},
            ],
            "daily_trend": [],
        })));
    }
    let mut dist = vec![("stressed", 0i64), ("focused", 0i64), ("relaxed", 0i64)];
    for l in &logs {
        if let Some(e) = dist.iter_mut().find(|(m, _)| *m == l.mood) {
            e.1 += 1;
        }
    }
    let avg_energy =
        p_round2(logs.iter().map(|l| l.energy as f64).sum::<f64>() / logs.len() as f64);
    let mut days_sorted: Vec<chrono::NaiveDate> = logs
        .iter()
        .filter_map(|l| cortex_productivity::parse_stored_dt(&l.logged_at).map(|dt| dt.date()))
        .collect();
    days_sorted.sort();
    days_sorted.dedup();
    let mut trend = Vec::new();
    for day in days_sorted {
        let dl = day_logs(&logs, day);
        let avg = p_round2(dl.iter().map(|l| l.energy as f64).sum::<f64>() / dl.len() as f64);
        let clones: Vec<cortex_productivity::MoodRow> = dl.iter().map(|x| (*x).clone()).collect();
        trend.push(serde_json::json!({
            "date": day.format("%Y-%m-%d").to_string(),
            "avg_energy": avg,
            "mood": dominant_mood(&clones),
        }));
    }
    Ok(Json(serde_json::json!({
        "total_entries": logs.len(),
        "avg_energy": avg_energy,
        "dominant_mood": dominant_mood(&logs),
        "distribution": dist.iter().map(|(m, c)| serde_json::json!({"mood": m, "count": c})).collect::<Vec<_>>(),
        "daily_trend": trend,
    })))
}

async fn mood_weekly_h(
    State(s): State<AppState>,
    Query(q): Query<MoodQ>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let days = q.days.unwrap_or(7);
    if days > 31 {
        return Err(query_range_error("days", &days.to_string(), "le", 31));
    }
    if days < 1 {
        return Err(query_range_error("days", &days.to_string(), "ge", 1));
    }
    let owner = owner_id(&s.pool).await?;
    let today = chrono::Local::now().date_naive();
    let start = today - chrono::Duration::days(days - 1);
    let logs = ext(&s)
        .mood_logs_since_date(owner, start)
        .await
        .map_err(err_response)?;
    let mut out = Vec::new();
    for offset in 0..days {
        let day = start + chrono::Duration::days(offset);
        let dl = day_logs(&logs, day);
        if dl.is_empty() {
            out.push(serde_json::json!({
                "date": day.format("%Y-%m-%d").to_string(),
                "mood": null,
                "energy": null,
            }));
        } else {
            let clones: Vec<cortex_productivity::MoodRow> =
                dl.iter().map(|x| (*x).clone()).collect();
            let avg = p_round2(dl.iter().map(|l| l.energy as f64).sum::<f64>() / dl.len() as f64);
            out.push(serde_json::json!({
                "date": day.format("%Y-%m-%d").to_string(),
                "mood": dominant_mood(&clones),
                "energy": avg,
            }));
        }
    }
    Ok(Json(serde_json::json!({"days": out})))
}

async fn mood_insights_h(
    State(s): State<AppState>,
    Query(q): Query<MoodQ>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let days = q.days.unwrap_or(7);
    if days > 31 {
        return Err(query_range_error("days", &days.to_string(), "le", 31));
    }
    if days < 1 {
        return Err(query_range_error("days", &days.to_string(), "ge", 1));
    }
    let owner = owner_id(&s.pool).await?;
    let today = chrono::Local::now().date_naive();
    let start = today - chrono::Duration::days(days - 1);
    let logs = ext(&s)
        .mood_logs_since_date(owner, start)
        .await
        .map_err(err_response)?;
    // journals + daily_logs for the window (owner-scoped, service parity)
    let journals: Vec<(chrono::NaiveDate, Option<String>)> =
        sqlx::query_as("SELECT date, content FROM journal_entries WHERE user_id = ? AND date >= ?")
            .bind(owner)
            .bind(start)
            .fetch_all(&s.pool)
            .await
            .map_err(cortex_database::db_err)
            .map_err(err_response)?;
    let dailies: Vec<(chrono::NaiveDate, Option<i64>)> =
        sqlx::query_as("SELECT date, time_focused FROM daily_logs WHERE user_id = ? AND date >= ?")
            .bind(owner)
            .bind(start)
            .fetch_all(&s.pool)
            .await
            .map_err(cortex_database::db_err)
            .map_err(err_response)?;
    let mut out = Vec::new();
    for offset in 0..days {
        let day = start + chrono::Duration::days(offset);
        let dl = day_logs(&logs, day);
        let (mood_v, energy_v) = if dl.is_empty() {
            (serde_json::Value::Null, serde_json::Value::Null)
        } else {
            let clones: Vec<cortex_productivity::MoodRow> =
                dl.iter().map(|x| (*x).clone()).collect();
            let avg = p_round2(dl.iter().map(|l| l.energy as f64).sum::<f64>() / dl.len() as f64);
            (
                serde_json::json!(dominant_mood(&clones)),
                serde_json::json!(avg),
            )
        };
        let journal = journals
            .iter()
            .find(|(d, _)| *d == day)
            .and_then(|(_, c)| c.clone());
        let snippet = match &journal {
            None => serde_json::Value::Null,
            Some(c) if c.chars().count() > 160 => {
                let prefix: String = c.chars().take(160).collect();
                serde_json::json!(format!("{prefix}\u{2026}"))
            }
            Some(c) => serde_json::json!(c),
        };
        let focus = dailies
            .iter()
            .find(|(d, _)| *d == day)
            .and_then(|(_, t)| *t);
        out.push(serde_json::json!({
            "date": day.format("%Y-%m-%d").to_string(),
            "mood": mood_v,
            "energy": energy_v,
            "journal_snippet": snippet,
            "daily_log_focus_minutes": focus.map_or(serde_json::Value::Null, |v| serde_json::json!(v)),
        }));
    }
    Ok(Json(serde_json::json!(out)))
}

// ── Sleep ──────────────────────────────────────────────────────────────────

async fn create_sleep_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::SleepLogRow>, WireErr> {
    if is_blank_or_null(&raw, "date") {
        return Err(missing_field("date", &raw));
    }
    if is_blank_or_null(&raw, "bedtime") {
        return Err(missing_field("bedtime", &raw));
    }
    if is_blank_or_null(&raw, "wake_time") {
        return Err(missing_field("wake_time", &raw));
    }
    reject_nulls(&raw, &["date", "bedtime", "wake_time", "quality", "notes"])?;
    for field in ["bedtime", "wake_time"] {
        let v = raw
            .get(field)
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        if cortex_productivity::validate_hhmm(v).is_none() {
            return Err(value_error(
                field,
                &serde_json::Value::String(v.to_string()),
                "time must be in HH:MM 24h format",
            ));
        }
    }
    if let Some(q) = raw.get("quality").and_then(serde_json::Value::as_i64) {
        if q > 5 {
            return Err(range_error("quality", &raw["quality"], "le", 5));
        }
        if q < 1 {
            return Err(range_error("quality", &raw["quality"], "ge", 1));
        }
    }
    let owner = owner_id(&s.pool).await?;
    ext(&s)
        .create_sleep(owner, &raw)
        .await
        .map(Json)
        .map_err(|e| match e {
            ApiError::Validation(m) if m == "A sleep log already exists for this date" => {
                (StatusCode::CONFLICT, Json(ErrorBody::message(m)))
            }
            other => err_response(other),
        })
}

#[derive(serde::Deserialize, Default)]
struct WeekQ {
    week_number: Option<i64>,
}

#[derive(serde::Deserialize, Default)]
struct SleepListQ {
    start: Option<String>,
    end: Option<String>,
}

async fn list_sleep_h(
    State(s): State<AppState>,
    Query(q): Query<SleepListQ>,
) -> Result<Json<Vec<cortex_productivity::SleepLogRow>>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    ext(&s)
        .list_sleep(owner, q.start, q.end)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_sleep_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::SleepLogRow>, WireErr> {
    for field in ["bedtime", "wake_time"] {
        if let Some(w) = raw.get(field) {
            if !w.is_null() {
                let s = w.as_str().unwrap_or("");
                if cortex_productivity::validate_hhmm(s).is_none() {
                    return Err(value_error(
                        field,
                        &serde_json::Value::String(s.to_string()),
                        "must be HH:MM (24h)",
                    ));
                }
            }
        }
    }
    if let Some(q) = raw.get("quality").and_then(serde_json::Value::as_i64) {
        if q > 5 {
            return Err(range_error("quality", &raw["quality"], "le", 5));
        }
        if q < 1 {
            return Err(range_error("quality", &raw["quality"], "ge", 1));
        }
    }
    reject_nulls(&raw, &["quality"])?;
    let owner = owner_id(&s.pool).await?;
    let fields = partial_fields(&raw, &["bedtime", "wake_time", "quality", "notes"]);
    ext(&s)
        .update_sleep_partial(owner, id, &fields)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_sleep_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    ext(&s)
        .delete_sleep(owner, id)
        .await
        .map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

const SLEEP_TARGET_HOURS: f64 = 8.0;

fn sleep_analytics_of(rows: &[cortex_productivity::SleepLogRow]) -> serde_json::Value {
    let target = SLEEP_TARGET_HOURS;
    if rows.is_empty() {
        return serde_json::json!({
            "nights_logged": 0,
            "avg_hours": null,
            "consistency_hours": null,
            "deviation_hours": null,
            "nights_under_target": 0,
            "target_hours": p_round2(target),
        });
    }
    let hours: Vec<f64> = rows
        .iter()
        .map(|r| cortex_productivity::sleep_hours_between(&r.bedtime, &r.wake_time))
        .collect();
    let avg_raw: f64 = hours.iter().sum::<f64>() / hours.len() as f64;
    let avg = p_round2(avg_raw);
    let consistency = if hours.len() > 1 {
        p_round2(cortex_productivity::pstdev(&hours))
    } else {
        0.0
    };
    serde_json::json!({
        "nights_logged": hours.len(),
        "avg_hours": avg,
        "consistency_hours": consistency,
        "deviation_hours": p_round2(avg - target),
        "nights_under_target": hours.iter().filter(|h| **h < target).count(),
        "target_hours": p_round2(target),
    })
}

#[derive(serde::Deserialize, Default)]
struct SleepDaysQ {
    days: Option<i64>,
    wake_time: Option<String>,
}

async fn sleep_analytics_h(
    State(s): State<AppState>,
    Query(q): Query<SleepDaysQ>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let days = q.days.unwrap_or(14);
    if days > 365 {
        return Err(query_range_error("days", &days.to_string(), "le", 365));
    }
    if days < 1 {
        return Err(query_range_error("days", &days.to_string(), "ge", 1));
    }
    let owner = owner_id(&s.pool).await?;
    let rows = ext(&s)
        .recent_sleep_logs(owner, days)
        .await
        .map_err(err_response)?;
    Ok(Json(sleep_analytics_of(&rows)))
}

async fn sleep_recommendations_h(
    State(s): State<AppState>,
    Query(q): Query<SleepDaysQ>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let days = q.days.unwrap_or(14);
    if days > 365 {
        return Err(query_range_error("days", &days.to_string(), "le", 365));
    }
    if days < 1 {
        return Err(query_range_error("days", &days.to_string(), "ge", 1));
    }
    let wake_time = q.wake_time.unwrap_or_else(|| "07:00".to_string());
    let owner = owner_id(&s.pool).await?;
    let rows = ext(&s)
        .recent_sleep_logs(owner, days)
        .await
        .map_err(err_response)?;
    let target = SLEEP_TARGET_HOURS;
    let recommended =
        cortex_productivity::subtract_minutes_hhmm(&wake_time, (target * 60.0).round() as i64);
    let mut alert = serde_json::Value::Null;
    let mut hints: Vec<String> = Vec::new();
    if !rows.is_empty() {
        let hours: Vec<f64> = rows
            .iter()
            .map(|r| cortex_productivity::sleep_hours_between(&r.bedtime, &r.wake_time))
            .collect();
        let avg: f64 = hours.iter().sum::<f64>() / hours.len() as f64;
        if avg < target.min(6.0) {
            alert = serde_json::json!(format!(
                "Your recent average is {avg:.1}h \u{2014} below a healthy baseline. Consider protecting more rest this week."
            ));
            hints.push(
                "Block 30 extra minutes of wind-down time before the recommended bedtime."
                    .to_string(),
            );
        }
        if avg < target {
            let deficit1 = {
                let d = target - avg;
                (d * 10.0).round_ties_even() / 10.0
            };
            hints.push(format!(
                "You\u{2019}re averaging {deficit1}h less than your {target}h target."
            ));
            if deficit1 >= 1.0 {
                hints.push(
                    "Move heavy study blocks earlier in the day for the next few days.".to_string(),
                );
                hints.push(
                    "Protect the last hour before bed as rest \u{2014} no screens, no deadlines."
                        .to_string(),
                );
            } else {
                hints.push(
                    "Shift evening study 30 minutes earlier to protect wind-down time.".to_string(),
                );
            }
        }
    }
    let mut deduped: Vec<String> = Vec::new();
    for h in &hints {
        if !deduped.contains(h) {
            deduped.push(h.clone());
        }
    }
    Ok(Json(serde_json::json!({
        "target_hours": p_round2(target),
        "wake_time": wake_time,
        "recommended_bedtime": recommended,
        "alert": alert,
        "tips": [
            format!("Wind down by {} \u{2014} screens off, lights low.", cortex_productivity::subtract_minutes_hhmm(&recommended, 30)),
            "Keep your wake-up time consistent even on weekends.",
            "Avoid caffeine after mid-afternoon for deeper sleep.",
        ],
        "schedule_hints": deduped,
    })))
}

async fn sleep_summary_h(State(s): State<AppState>) -> Result<Json<serde_json::Value>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    let today = chrono::Local::now().date_naive();
    let start = today - chrono::Duration::days(6);
    let rows = ext(&s)
        .list_sleep(
            owner,
            Some(start.format("%Y-%m-%d").to_string()),
            Some(today.format("%Y-%m-%d").to_string()),
        )
        .await
        .map_err(err_response)?;
    let mut week = Vec::new();
    for offset in 0..7i64 {
        let day = start + chrono::Duration::days(offset);
        match rows.iter().find(|r| r.date == day) {
            Some(r) => week.push(serde_json::json!({
                "date": day.format("%Y-%m-%d").to_string(),
                "hours": p_round2(cortex_productivity::sleep_hours_between(&r.bedtime, &r.wake_time)),
                "quality": r.quality,
            })),
            None => week.push(serde_json::json!({
                "date": day.format("%Y-%m-%d").to_string(),
                "hours": null,
                "quality": null,
            })),
        }
    }
    let last_night = week.last().cloned().filter(|p| !p["hours"].is_null());
    let all = ext(&s).all_sleep_logs(owner).await.map_err(err_response)?;
    let analytics = sleep_analytics_of(&all);
    Ok(Json(serde_json::json!({
        "target_hours": p_round2(SLEEP_TARGET_HOURS),
        "last_night": last_night.map_or(serde_json::Value::Null, |v| v),
        "week": week,
        "avg_hours": analytics["avg_hours"],
        "nights_under_target": analytics["nights_under_target"],
    })))
}

// ── Flashcards ─────────────────────────────────────────────────────────────

#[derive(serde::Deserialize, Default)]
struct WeekDaysQ {
    weeks: Option<i64>,
}

#[derive(serde::Deserialize, Default)]
struct DueQ {
    deck_id: Option<i64>,
}

async fn flashcard_due_h(
    State(s): State<AppState>,
    Query(q): Query<DueQ>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let items = ext(&s)
        .due_flashcards(q.deck_id)
        .await
        .map_err(err_response)?;
    let count = items.len();
    Ok(Json(serde_json::json!({"items": items, "count": count})))
}

async fn flashcard_due_counts_h(
    State(s): State<AppState>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .due_counts_by_deck()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn list_decks_h(State(s): State<AppState>) -> Result<Json<Vec<serde_json::Value>>, WireErr> {
    ext(&s)
        .list_flashcard_decks()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_deck_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, WireErr> {
    if is_blank_or_null(&raw, "name") {
        return Err(missing_field("name", &raw));
    }
    ext(&s)
        .create_flashcard_deck(&raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn get_deck_h(
    State(s): State<AppState>,
    Path(deck_id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .get_flashcard_deck(deck_id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_deck_h(
    State(s): State<AppState>,
    Path(deck_id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let fields = partial_fields(&raw, &["name", "course_id"]);
    ext(&s)
        .update_flashcard_deck_partial(deck_id, &fields)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_deck_h(
    State(s): State<AppState>,
    Path(deck_id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .delete_flashcard_deck(deck_id)
        .await
        .map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

async fn list_cards_h(
    State(s): State<AppState>,
    Path(deck_id): Path<i64>,
) -> Result<Json<Vec<serde_json::Value>>, WireErr> {
    ext(&s)
        .list_flashcards(deck_id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_card_h(
    State(s): State<AppState>,
    Path(deck_id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, WireErr> {
    if is_blank_or_null(&raw, "front") {
        return Err(missing_field("front", &raw));
    }
    if is_blank_or_null(&raw, "back") {
        return Err(missing_field("back", &raw));
    }
    ext(&s)
        .create_flashcard(deck_id, &raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_card_h(
    State(s): State<AppState>,
    Path((deck_id, card_id)): Path<(i64, i64)>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let fields = partial_fields(&raw, &["front", "back"]);
    ext(&s)
        .update_flashcard_partial(deck_id, card_id, &fields)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_card_h(
    State(s): State<AppState>,
    Path((deck_id, card_id)): Path<(i64, i64)>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .delete_flashcard(deck_id, card_id)
        .await
        .map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

async fn review_card_h(
    State(s): State<AppState>,
    Path((deck_id, card_id)): Path<(i64, i64)>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, WireErr> {
    if is_blank_or_null(&raw, "grade") {
        return Err(missing_field("grade", &raw));
    }
    let grade = raw
        .get("grade")
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(0);
    if grade > 5 {
        return Err(range_error("grade", &raw["grade"], "le", 5));
    }
    if grade < 0 {
        return Err(range_error("grade", &raw["grade"], "ge", 0));
    }
    ext(&s)
        .review_flashcard(deck_id, card_id, grade)
        .await
        .map(Json)
        .map_err(err_response)
}

// ── Fitness suite ──────────────────────────────────────────────────────────

async fn list_workouts_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_productivity::WorkoutRow>>, WireErr> {
    ext(&s)
        .list_workouts()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_workout_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::WorkoutRow>, WireErr> {
    if is_blank_or_null(&raw, "date") {
        return Err(missing_field("date", &raw));
    }
    if is_blank_or_null(&raw, "type") {
        return Err(missing_field("type", &raw));
    }
    if is_blank_or_null(&raw, "duration_minutes") {
        return Err(missing_field("duration_minutes", &raw));
    }
    if is_blank_or_null(&raw, "user_id") {
        return Err(missing_field("user_id", &raw));
    }
    ext(&s)
        .create_workout(&raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_workout_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).delete_workout(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

async fn list_fitness_goals_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_productivity::FitnessGoalRow>>, WireErr> {
    ext(&s)
        .list_fitness_goals()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_fitness_goal_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::FitnessGoalRow>, WireErr> {
    if is_blank_or_null(&raw, "name") {
        return Err(missing_field("name", &raw));
    }
    ext(&s)
        .create_fitness_goal(&raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_fitness_goal_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::FitnessGoalRow>, WireErr> {
    if is_blank_or_null(&raw, "name") {
        return Err(missing_field("name", &raw));
    }
    ext(&s)
        .update_fitness_goal_full(id, &raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_fitness_goal_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .delete_fitness_goal(id)
        .await
        .map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

#[derive(serde::Deserialize, Default)]
struct ExerciseQ {
    muscle_group_id: Option<i64>,
}

async fn list_exercises_h(
    State(s): State<AppState>,
    Query(q): Query<ExerciseQ>,
) -> Result<Json<Vec<cortex_productivity::ExerciseRow>>, WireErr> {
    ext(&s)
        .list_exercises(q.muscle_group_id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_exercise_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::ExerciseRow>, WireErr> {
    if is_blank_or_null(&raw, "name") {
        return Err(missing_field("name", &raw));
    }
    reject_nulls(&raw, &["muscle_group_id"])?;
    ext(&s)
        .create_exercise(&raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_exercise_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::ExerciseRow>, WireErr> {
    if is_blank_or_null(&raw, "name") {
        return Err(missing_field("name", &raw));
    }
    // muscle_group_id is Optional in ExerciseCreate: explicit null is
    // accepted and clears the column (full PUT semantics).
    ext(&s)
        .update_exercise_full(id, &raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_exercise_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).delete_exercise(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

async fn list_muscle_groups_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_productivity::MuscleGroupRow>>, WireErr> {
    ext(&s)
        .list_muscle_groups()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_muscle_group_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::MuscleGroupRow>, WireErr> {
    if is_blank_or_null(&raw, "name") {
        return Err(missing_field("name", &raw));
    }
    ext(&s)
        .create_muscle_group(&raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_muscle_group_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .delete_muscle_group(id)
        .await
        .map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

async fn muscle_group_exercises_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Vec<cortex_productivity::ExerciseRow>>, WireErr> {
    ext(&s)
        .muscle_group_exercises(id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_muscle_group_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::MuscleGroupRow>, WireErr> {
    if is_blank_or_null(&raw, "name") {
        return Err(missing_field("name", &raw));
    }
    ext(&s)
        .update_muscle_group_full(id, &raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn list_workout_splits_h(
    State(s): State<AppState>,
    Query(q): Query<WeekQ>,
) -> Result<Json<Vec<cortex_productivity::WorkoutSplitRow>>, WireErr> {
    ext(&s)
        .list_workout_splits(q.week_number)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_workout_split_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::WorkoutSplitRow>, WireErr> {
    // WorkoutSplitCreate: every field has a default — no required fields.
    ext(&s)
        .create_workout_split(&raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_workout_split_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::WorkoutSplitRow>, WireErr> {
    // WorkoutSplitCreate (full PUT): every field has a default.
    ext(&s)
        .update_workout_split_full(id, &raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_workout_split_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .delete_workout_split(id)
        .await
        .map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

async fn expense_summary_h(State(s): State<AppState>) -> Result<Json<serde_json::Value>, WireErr> {
    let user = ext(&s).owner_user().await.map_err(err_response)?;
    ext(&s)
        .expenses_summary_for(Some(&user))
        .await
        .map(Json)
        .map_err(err_response)
}

async fn list_expenses_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_productivity::ExpenseRow>>, WireErr> {
    ext(&s)
        .list_expenses()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_expense_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::ExpenseRow>, WireErr> {
    if is_blank_or_null(&raw, "amount") {
        return Err(missing_field("amount", &raw));
    }
    if is_blank_or_null(&raw, "category") {
        return Err(missing_field("category", &raw));
    }
    ext(&s)
        .create_expense(&raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_expense_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).delete_expense(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

async fn list_personal_records_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_productivity::PersonalRecordRow>>, WireErr> {
    ext(&s)
        .list_personal_records()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_personal_record_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::PersonalRecordRow>, WireErr> {
    if is_blank_or_null(&raw, "exercise_id") {
        return Err(missing_field("exercise_id", &raw));
    }
    if is_blank_or_null(&raw, "weight") {
        return Err(missing_field("weight", &raw));
    }
    ext(&s)
        .create_personal_record(&raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_personal_record_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::PersonalRecordRow>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    ext(&s)
        .update_personal_record_full(id, &raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_personal_record_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .delete_personal_record(id)
        .await
        .map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

async fn active_diet_plan_h(
    State(s): State<AppState>,
) -> Result<Json<Option<cortex_productivity::DietPlanRow>>, WireErr> {
    ext(&s)
        .active_diet_plan()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn list_diet_plans_h(
    State(s): State<AppState>,
) -> Result<Json<Vec<cortex_productivity::DietPlanRow>>, WireErr> {
    ext(&s)
        .list_diet_plans()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn create_diet_plan_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::DietPlanRow>, WireErr> {
    if is_blank_or_null(&raw, "title") {
        return Err(missing_field("title", &raw));
    }
    reject_nulls(&raw, &["is_active", "sort_order"])?;
    ext(&s)
        .create_diet_plan(&raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_diet_plan_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<cortex_productivity::DietPlanRow>, WireErr> {
    if is_blank_or_null(&raw, "title") {
        return Err(missing_field("title", &raw));
    }
    ext(&s)
        .update_diet_plan_full(id, &raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn delete_diet_plan_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).delete_diet_plan(id).await.map_err(err_response)?;
    Ok(Json(json!({"ok": true})))
}

async fn weight_goal_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .weight_goal(id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn update_weight_goal_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, WireErr> {
    // Python takes a raw dict and sets whichever weight keys are present
    // (no required fields) — partial_fields mirrors that.
    let fields = partial_fields(&raw, &["current_weight", "initial_weight", "target_weight"]);
    ext(&s)
        .update_weight_goal(id, &fields)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn membership_h(
    State(s): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).membership(id).await.map(Json).map_err(err_response)
}

#[derive(serde::Deserialize, Default)]
struct WeekStartQ {
    week_start: Option<String>,
}

async fn fitness_week_actuals_h(
    State(s): State<AppState>,
    Query(q): Query<WeekStartQ>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let start = match q.week_start.as_deref() {
        Some(v) => match chrono::NaiveDate::parse_from_str(v, "%Y-%m-%d") {
            Ok(d) => Some(d),
            Err(_) => {
                return Err((
                    StatusCode::BAD_REQUEST,
                    Json(ErrorBody::message(
                        "week_start must be an ISO date (YYYY-MM-DD)",
                    )),
                ))
            }
        },
        None => None,
    };
    ext(&s)
        .fitness_week_actuals(start, None)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn fitness_hub_summary_h(
    State(s): State<AppState>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .fitness_hub_summary()
        .await
        .map(Json)
        .map_err(err_response)
}

// ── Analytics / leaderboard / life-planner / quest-centre / vault ─────────

async fn analytics_summary_h(
    State(s): State<AppState>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .analytics_summary()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn analytics_weekly_h(
    State(s): State<AppState>,
    Query(q): Query<WeekDaysQ>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let weeks = q.weeks.unwrap_or(8);
    if weeks > 52 {
        return Err(query_range_error("weeks", &weeks.to_string(), "le", 52));
    }
    if weeks < 1 {
        return Err(query_range_error("weeks", &weeks.to_string(), "ge", 1));
    }
    ext(&s)
        .analytics_weekly_focus(weeks)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn analytics_heatmap_h(
    State(s): State<AppState>,
    Query(q): Query<WeekDaysQ>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let weeks = q.weeks.unwrap_or(26);
    if weeks > 52 {
        return Err(query_range_error("weeks", &weeks.to_string(), "le", 52));
    }
    if weeks < 1 {
        return Err(query_range_error("weeks", &weeks.to_string(), "ge", 1));
    }
    ext(&s)
        .analytics_heatmap(weeks)
        .await
        .map(Json)
        .map_err(err_response)
}

#[derive(serde::Deserialize, Default)]
struct LeaderboardQ {
    limit: Option<i64>,
}

async fn leaderboard_h(
    State(s): State<AppState>,
    Query(q): Query<LeaderboardQ>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let limit = q.limit.unwrap_or(10);
    if !(-1..=50).contains(&limit) {
        let kind = if limit < 0 { "ge" } else { "le" };
        let bound = if limit < 0 { -1 } else { 50 };
        return Err(query_range_error("limit", &limit.to_string(), kind, bound));
    }
    ext(&s)
        .leaderboard(limit)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn life_planner_summary_h(
    State(s): State<AppState>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .life_planner_summary()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn quick_tasks_h(State(s): State<AppState>) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s).quick_tasks().await.map(Json).map_err(err_response)
}

async fn quest_centre_status_window_h(
    State(s): State<AppState>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .quest_centre_status_window()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn quest_centre_progress_h(State(s): State<AppState>) -> Json<serde_json::Value> {
    Json(ext(&s).quest_centre_progress())
}

async fn quest_centre_priority_h(
    State(s): State<AppState>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .quest_centre_priority_window()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn quest_centre_quick_actions_h() -> Json<serde_json::Value> {
    Json(cortex_productivity::ProductivityExt::quest_centre_quick_actions())
}

async fn quest_centre_life_areas_h(
    State(s): State<AppState>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .quest_centre_life_areas()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn quest_centre_calendar_h(
    State(s): State<AppState>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .quest_centre_calendar()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn quest_centre_board_h(
    State(s): State<AppState>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .quest_centre_board()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn quest_centre_gamification_h(
    State(s): State<AppState>,
    Query(q): Query<ClaimQ>,
) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .quest_centre_gamification(q.user_id)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn vault_summary_h(State(s): State<AppState>) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .vault_summary()
        .await
        .map(Json)
        .map_err(err_response)
}

#[derive(serde::Deserialize, Default)]
struct VaultTasksQ {
    tab: Option<String>,
}

async fn vault_tasks_h(
    State(s): State<AppState>,
    Query(q): Query<VaultTasksQ>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let tab = q.tab.as_deref().unwrap_or("today");
    ext(&s)
        .vault_tasks(tab)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn vault_calendar_h(State(s): State<AppState>) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .vault_calendar()
        .await
        .map(Json)
        .map_err(err_response)
}

async fn vault_database_h(State(s): State<AppState>) -> Result<Json<serde_json::Value>, WireErr> {
    ext(&s)
        .vault_database_counts()
        .await
        .map(Json)
        .map_err(err_response)
}

// ── Profile ────────────────────────────────────────────────────────────────

async fn profile_get_h(State(s): State<AppState>) -> Result<Json<serde_json::Value>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    match ext(&s).user_by_id(owner).await.map_err(err_response)? {
        Some(u) => Ok(Json(
            serde_json::json!({"user": cortex_productivity::user_wire(&u)}),
        )),
        None => Err((
            StatusCode::NOT_FOUND,
            Json(ErrorBody::message("User not found")),
        )),
    }
}

async fn profile_put_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    let fields = partial_fields(
        &raw,
        &[
            "name",
            "avatar",
            "avatar_class",
            "current_level",
            "current_streak",
            "total_xp",
            "current_weight",
            "initial_weight",
            "target_weight",
            "membership_status",
            "next_payment_date",
            "username",
            "email",
            "role",
            "is_admin",
        ],
    )
    .into_iter()
    .filter(|(_, v)| !v.is_null())
    .collect::<Vec<_>>();
    let user = ext(&s)
        .update_profile(owner, &fields)
        .await
        .map_err(validation_as_400)?;
    Ok(Json(
        serde_json::json!({"user": cortex_productivity::user_wire(&user)}),
    ))
}

async fn profile_prefs_get_h(
    State(s): State<AppState>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    ext(&s)
        .get_prefs(owner)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn profile_prefs_put_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    ext(&s)
        .update_prefs(owner, &raw)
        .await
        .map(Json)
        .map_err(err_response)
}

async fn profile_enrollment_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    let institution_id = raw
        .get("institution_id")
        .and_then(serde_json::Value::as_i64)
        .ok_or_else(|| missing_field("institution_id", &raw))?;
    let program_id = raw
        .get("program_id")
        .and_then(serde_json::Value::as_i64)
        .ok_or_else(|| missing_field("program_id", &raw))?;
    let user = ext(&s)
        .update_enrollment(owner, institution_id, program_id)
        .await
        .map_err(err_response)?;
    Ok(Json(
        serde_json::json!({"user": cortex_productivity::user_wire(&user)}),
    ))
}

// ── Auth shim ──────────────────────────────────────────────────────────────

fn auth_detail(msg: &str, status: StatusCode) -> WireErr {
    (status, Json(ErrorBody::message(msg.to_string())))
}

fn auth_secret() -> String {
    // config.APP_SECRET default (backend/app/config.py)
    std::env::var("APP_SECRET")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "student-os-dev-secret".to_string())
}

async fn auth_logout_h() -> Json<serde_json::Value> {
    Json(json!({"ok": true}))
}

async fn auth_me_h(State(s): State<AppState>) -> Result<Json<serde_json::Value>, WireErr> {
    let owner = owner_id(&s.pool).await?;
    match ext(&s).user_by_id(owner).await.map_err(err_response)? {
        Some(u) => Ok(Json(
            serde_json::json!({"user": cortex_productivity::user_wire(&u)}),
        )),
        None => Err(auth_detail("User not found", StatusCode::NOT_FOUND)),
    }
}

/// POST /api/auth/login — empty body → first user + token; malformed →
/// 422 "Invalid login payload"; bad creds → 401. (Python reads the raw JSON
/// body itself and builds UserLogin(identifier, password).)
async fn auth_login_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, WireErr> {
    let body_obj = raw.as_object();
    let is_empty = matches!(body_obj, Some(o) if o.is_empty()) || raw.is_null();
    if is_empty {
        // Legacy no-body login: first user with a fresh token.
        let user = ext(&s).first_user().await.map_err(err_response)?;
        return match user {
            Some(u) => {
                let role = u.role.clone().unwrap_or_else(|| "student".to_string());
                let token =
                    cortex_productivity::wb3_auth::create_token(u.id, &role, &auth_secret(), 3600);
                Ok(Json(serde_json::json!({
                    "user": cortex_productivity::user_wire(&u),
                    "token": token,
                })))
            }
            None => Ok(Json(serde_json::json!({"user": null}))),
        };
    }
    let identifier = body_obj
        .and_then(|o| o.get("identifier"))
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let password = body_obj
        .and_then(|o| o.get("password"))
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    if identifier.is_empty() || password.is_empty() {
        return Err(auth_detail(
            "Invalid login payload",
            StatusCode::UNPROCESSABLE_ENTITY,
        ));
    }
    let user = ext(&s)
        .find_user_by_login(identifier)
        .await
        .map_err(err_response)?;
    let Some(user) = user else {
        return Err(auth_detail("Invalid credentials", StatusCode::UNAUTHORIZED));
    };
    let stored = user.password_hash.clone().unwrap_or_default();
    if stored.is_empty() || !cortex_productivity::wb3_auth::verify_password(password, &stored) {
        return Err(auth_detail("Invalid credentials", StatusCode::UNAUTHORIZED));
    }
    let role = user.role.clone().unwrap_or_else(|| "student".to_string());
    let token = cortex_productivity::wb3_auth::create_token(user.id, &role, &auth_secret(), 3600);
    Ok(Json(serde_json::json!({
        "user": cortex_productivity::user_wire(&user),
        "token": token,
    })))
}

/// POST /api/auth/signup — 201 on success, 403 teacher w/o secret, 409 dup.
async fn auth_signup_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<(StatusCode, Json<serde_json::Value>), WireErr> {
    let g_str = |k: &str| {
        raw.get(k)
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    let name = g_str("name");
    let username = g_str("username");
    let email = g_str("email");
    let password = g_str("password");
    let role_in = g_str("role");
    if name.is_empty() || password.is_empty() {
        return Err(missing_field(
            if name.is_empty() { "name" } else { "password" },
            &raw,
        ));
    }
    let role = if role_in.is_empty() {
        "student".to_string()
    } else {
        role_in
    };
    if role == "teacher" {
        let provided = raw
            .get("teacher_secret")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        let expected = std::env::var("TEACHER_SECRET_KEY").unwrap_or_default();
        if expected.is_empty() || provided.is_empty() || provided != expected {
            return Err(auth_detail(
                "Teacher secret required",
                StatusCode::FORBIDDEN,
            ));
        }
    }
    if !username.is_empty()
        && ext(&s)
            .find_user_by_login(&username)
            .await
            .map_err(err_response)?
            .is_some()
    {
        return Err(auth_detail(
            "Username or email already registered",
            StatusCode::CONFLICT,
        ));
    }
    if !email.is_empty()
        && ext(&s)
            .find_user_by_login(&email)
            .await
            .map_err(err_response)?
            .is_some()
    {
        return Err(auth_detail(
            "Username or email already registered",
            StatusCode::CONFLICT,
        ));
    }
    let hashed = cortex_productivity::wb3_auth::hash_password(&password);
    let user = ext(&s)
        .create_user_account(&username, &name, &email, &hashed, &role, None, None)
        .await
        .map_err(err_response)?;
    Ok((
        StatusCode::CREATED,
        Json(serde_json::json!({
            "user": cortex_productivity::user_wire(&user),
            "token": cortex_productivity::wb3_auth::create_token(
                user.id, &role, &auth_secret(), 3600
            ),
        })),
    ))
}

async fn auth_enrollment_h(
    State(s): State<AppState>,
    axum::extract::Json(raw): axum::extract::Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, WireErr> {
    profile_enrollment_h(State(s), axum::extract::Json(raw)).await
}

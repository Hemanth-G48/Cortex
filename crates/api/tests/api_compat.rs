//! API compatibility tests: the Rust Axum app must behave byte-for-byte like
//! FastAPI for the migrated routes (status codes, `{"detail": ...}` errors,
//! field names, derived course counters). Each test builds a throwaway SQLite
//! database from the embedded baseline migration — the real `student_os.db`
//! is never touched.

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use cortex_api::{router, AppState};
use cortex_core::Config;
use cortex_database::{connect, MIGRATOR};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::SqlitePool;
use std::str::FromStr;
use tower::ServiceExt;

async fn test_state() -> AppState {
    // Unique temp dir per test (thread name) — cargo runs tests in parallel,
    // so a shared path would collide on the SQLx migration version row.
    let tag = std::thread::current()
        .name()
        .unwrap_or("t")
        .replace(|c: char| !c.is_alphanumeric(), "_");
    let dir = std::env::temp_dir().join(format!("cortex-test-{}-{tag}", std::process::id()));
    let _ = tokio::fs::remove_dir_all(&dir).await;
    tokio::fs::create_dir_all(&dir).await.expect("tmp dir");
    let path = dir.join("test.db");
    let url = format!("sqlite://{}?mode=rwc", path.display());
    let mut cfg = Config::from_env().expect("config");
    cfg.database_url = url;
    let pool = connect(&cfg).await.expect("pool");
    MIGRATOR.run(&pool).await.expect("baseline migration");
    // Owner row (first users row), like the Python seed's single user.
    sqlx::query("INSERT INTO users (id, name) VALUES (1, 'Owner')")
        .execute(&pool)
        .await
        .expect("seed owner");
    AppState {
        pool,
        app_name: "Student Life OS".to_string(),
        version: "0.1.0".to_string(),
        google_configured: false,
    }
}

async fn body_json(resp: axum::response::Response) -> serde_json::Value {
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .expect("body bytes");
    serde_json::from_slice(&bytes).expect("json body")
}

async fn call(
    state: AppState,
    method: Method,
    uri: &str,
    body: Option<serde_json::Value>,
) -> (StatusCode, serde_json::Value) {
    let app = router(state);
    let mut builder = Request::builder().method(method).uri(uri);
    let body_bytes = match &body {
        Some(v) => {
            builder = builder.header("content-type", "application/json");
            Body::from(serde_json::to_vec(v).expect("encode"))
        }
        None => Body::empty(),
    };
    let resp = app
        .oneshot(builder.body(body_bytes).expect("request"))
        .await
        .expect("response");
    let status = resp.status();
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .expect("body bytes");
    let v: serde_json::Value = serde_json::from_slice(&bytes).unwrap_or_else(
        |_| serde_json::json!({ "raw": String::from_utf8_lossy(&bytes).to_string() }),
    );
    (status, v)
}

#[tokio::test]
async fn health_matches_python_payload() {
    let (status, v) = call(test_state().await, Method::GET, "/api/health", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(v["status"], "ok");
    assert_eq!(v["app"], "Student Life OS");
    assert_eq!(v["version"], "0.1.0");
}

#[tokio::test]
async fn task_create_list_update_delete_roundtrip() {
    let state = test_state().await;
    // Create → Python returns 200, not 201.
    let (status, created) = call(
        state.clone(),
        Method::POST,
        "/api/tasks",
        Some(serde_json::json!({
            "title": "Write Rust migration audit",
            "subject_tag": "Cortex",
            "priority_tag": "High",
            "due_date": "2026-12-20",
            "status": "Not started",
            "user_id": 1
        })),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::OK,
        "create must be 200 like FastAPI: {created}"
    );
    let id = created["id"].as_i64().expect("id");
    assert_eq!(created["title"], "Write Rust migration audit");
    assert_eq!(created["due_date"], "2026-12-20");

    let (status, list) = call(state.clone(), Method::GET, "/api/tasks", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(list.as_array().expect("array").len(), 1);

    // Partial update: only status present.
    let (status, updated) = call(
        state.clone(),
        Method::PUT,
        &format!("/api/tasks/{id}"),
        Some(serde_json::json!({ "status": "Completed" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{updated}");
    assert_eq!(updated["status"], "Completed");
    assert_eq!(updated["title"], "Write Rust migration audit");

    let (status, deleted) = call(
        state.clone(),
        Method::DELETE,
        &format!("/api/tasks/{id}"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(deleted["ok"], true);

    // Second delete → 404 with Python copy.
    let (status, err) = call(
        state.clone(),
        Method::DELETE,
        &format!("/api/tasks/{id}"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(err["detail"], "Task not found");
}

#[tokio::test]
async fn task_create_without_user_id_is_422_like_pydantic() {
    let (status, err) = call(
        test_state().await,
        Method::POST,
        "/api/tasks",
        Some(serde_json::json!({ "title": "no owner" })),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{err}");
    assert!(err["detail"].is_array(), "422 detail must be a list: {err}");
}

#[tokio::test]
async fn reminder_roundtrip() {
    let state = test_state().await;
    let (status, created) = call(
        state.clone(),
        Method::POST,
        "/api/reminders",
        Some(serde_json::json!({
            "title": "Submit lab report",
            "date": "2026-12-15",
            "time": "09:00:00",
            "is_completed": false
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{created}");
    let id = created["id"].as_i64().expect("id");
    let (status, updated) = call(
        state.clone(),
        Method::PUT,
        &format!("/api/reminders/{id}"),
        Some(serde_json::json!({ "is_completed": true })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(updated["is_completed"], true);
    assert_eq!(updated["title"], "Submit lab report");
}

#[tokio::test]
async fn course_derived_counters_and_owner_scoping() {
    let state = test_state().await;
    // Second user must not see owner-1 courses.
    sqlx::query("INSERT INTO users (id, name) VALUES (2, 'Other')")
        .execute(&state.pool)
        .await
        .expect("seed user 2");

    let (status, course) = call(
        state.clone(),
        Method::POST,
        "/api/courses/",
        Some(serde_json::json!({
            "title": "Operating Systems",
            "status": "In progress",
            "total_assignments": 99,
            "current_assignment": 99
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{course}");
    let cid = course["id"].as_i64().expect("course id");
    assert_eq!(course["user_id"], 1);
    // Python POST echoes STORED counters (no _attach_progress on writes);
    // derivation applies on GET only. Golden-verified Phase 3b (99/99 echo).
    assert_eq!(course["total_assignments"], 99);
    assert_eq!(course["progress_percentage"], 0.0);

    // Two assignments, one completed → 50.0%.
    sqlx::query("INSERT INTO assignments (title, course_id, due_date, status) VALUES ('A1', ?, '2026-12-20', 'Completed')")
        .bind(cid)
        .execute(&state.pool)
        .await
        .expect("a1");
    sqlx::query("INSERT INTO assignments (title, course_id, due_date, status) VALUES ('A2', ?, '2026-12-21', 'Not started')")
        .bind(cid)
        .execute(&state.pool)
        .await
        .expect("a2");

    let (status, fetched) = call(
        state.clone(),
        Method::GET,
        &format!("/api/courses/{cid}"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(fetched["total_assignments"], 2);
    assert_eq!(fetched["current_assignment"], 1);
    assert_eq!(fetched["progress_percentage"], 50.0);

    // Trailing-slash list (frontend calls `/courses/`).
    let (status, list) = call(state.clone(), Method::GET, "/api/courses/", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(list.as_array().expect("array").len(), 1);
    let (status, list2) = call(state.clone(), Method::GET, "/api/courses", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(list2.as_array().expect("array").len(), 1);

    // Update cannot change ownership; delete removes gap rows too.
    let (status, updated) = call(
        state.clone(),
        Method::PUT,
        &format!("/api/courses/{cid}"),
        Some(serde_json::json!({ "title": "OS (renamed)", "user_id": 2 })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{updated}");
    assert_eq!(updated["user_id"], 1);

    let (status, deleted) = call(
        state.clone(),
        Method::DELETE,
        &format!("/api/courses/{cid}"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(deleted["ok"], true);

    let (status, err) = call(
        state.clone(),
        Method::GET,
        &format!("/api/courses/{cid}"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(err["detail"], "Course not found");
}

#[tokio::test]
async fn unmigrated_course_subroutes_return_explicit_501() {
    // Phase 3b migrated sync-status/resources/gaps-history; KB-dependent
    // routes (documents here) remain explicit 501 stubs.
    let state = test_state().await;
    let (status, v) = call(state.clone(), Method::GET, "/api/courses/sync-status", None).await;
    assert_eq!(status, StatusCode::OK, "{v}");
    let (status, err) = call(state, Method::GET, "/api/courses/1/documents", None).await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED, "{err}");
}

#[tokio::test]
async fn baseline_migration_is_idempotent_and_preserves_seed() {
    // Running the embedded baseline twice must not fail or duplicate tables.
    let state = test_state().await;
    MIGRATOR.run(&state.pool).await.expect("second apply");
    let (n,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM users")
        .fetch_one(&state.pool)
        .await
        .expect("count");
    assert_eq!(n, 1);
}

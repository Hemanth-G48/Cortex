//! Phase 3b.0 regression tests (TDD): reminder `time` validation parity and
//! course PUT title-required parity, captured from the Python baseline
//! (`docs/phase3b/fixtures/python_golden.json`, 2026-12-13).
//!
//! These tests were written FIRST and observed RED against the pre-fix Rust
//! code (see `docs/phase3b/compatibility_fixes.md`).

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use cortex_api::{router, AppState};
use cortex_core::Config;
use cortex_database::{connect, MIGRATOR};
use tower::ServiceExt;

async fn test_state() -> AppState {
    let tag = std::thread::current()
        .name()
        .unwrap_or("t")
        .replace(|c: char| !c.is_alphanumeric(), "_");
    let dir = std::env::temp_dir().join(format!("cortex-3b0-{}-{tag}", std::process::id()));
    let _ = tokio::fs::remove_dir_all(&dir).await;
    tokio::fs::create_dir_all(&dir).await.expect("tmp dir");
    let url = format!("sqlite://{}?mode=rwc", dir.join("test.db").display());
    let mut cfg = Config::from_env().expect("config");
    cfg.database_url = url;
    let pool = connect(&cfg).await.expect("pool");
    MIGRATOR.run(&pool).await.expect("baseline migration");
    sqlx::query("INSERT INTO users (id, name) VALUES (1, 'Owner')")
        .execute(&pool)
        .await
        .expect("seed owner");
    // Seed course 9001 with stored counters 99/99 + 2 assignments (1 done),
    // mirroring the golden capture setup.
    sqlx::query(
        "INSERT INTO courses (id, title, status, total_assignments, current_assignment, user_id) VALUES (9001, 'Golden OS', 'In progress', 99, 99, 1)",
    )
    .execute(&pool)
    .await
    .expect("seed course");
    sqlx::query("INSERT INTO assignments (title, course_id, due_date, status) VALUES ('GA1', 9001, '2026-12-20', 'Completed')")
        .execute(&pool).await.expect("a1");
    sqlx::query("INSERT INTO assignments (title, course_id, due_date, status) VALUES ('GA2', 9001, '2026-12-21', 'Not started')")
        .execute(&pool).await.expect("a2");
    AppState {
        pool,
        app_name: "Student Life OS".to_string(),
        version: "0.1.0".to_string(),
        google_configured: false,
    }
}

async fn call(
    state: AppState,
    method: Method,
    uri: &str,
    body: Option<serde_json::Value>,
) -> (StatusCode, serde_json::Value) {
    let app = router(state);
    let mut builder = Request::builder().method(method).uri(uri);
    let bytes = match &body {
        Some(v) => {
            builder = builder.header("content-type", "application/json");
            Body::from(serde_json::to_vec(v).expect("encode"))
        }
        None => Body::empty(),
    };
    let resp = app
        .oneshot(builder.body(bytes).expect("request"))
        .await
        .expect("response");
    let status = resp.status();
    let raw = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .expect("body");
    let v = serde_json::from_slice(&raw)
        .unwrap_or_else(|_| serde_json::json!({"raw": String::from_utf8_lossy(&raw).to_string()}));
    (status, v)
}

fn detail_first(err: &serde_json::Value) -> serde_json::Value {
    err["detail"]
        .as_array()
        .and_then(|a| a.first())
        .cloned()
        .unwrap_or(serde_json::Value::Null)
}

// ── A. Reminder time ─────────────────────────────────────────────────────

#[tokio::test]
async fn reminder_time_hhmm_normalizes_to_hhmmss() {
    let (status, v) = call(
        test_state().await,
        Method::POST,
        "/api/reminders",
        Some(serde_json::json!({"title":"t","date":"2026-12-15","time":"09:00"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["time"], "09:00:00");
}

#[tokio::test]
async fn reminder_time_full_preserved() {
    let (status, v) = call(
        test_state().await,
        Method::POST,
        "/api/reminders",
        Some(serde_json::json!({"title":"t","date":"2026-12-15","time":"09:30:15"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["time"], "09:30:15");
}

#[tokio::test]
async fn reminder_time_invalid_single_digit_is_422_time_parsing() {
    let (status, v) = call(
        test_state().await,
        Method::POST,
        "/api/reminders",
        Some(serde_json::json!({"title":"t","date":"2026-12-15","time":"9:00:00"})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let first = detail_first(&v);
    assert_eq!(first["loc"], serde_json::json!(["body", "time"]));
    assert_eq!(first["type"], "time_parsing");
    assert_eq!(first["input"], "9:00:00");
}

#[tokio::test]
async fn reminder_time_invalid_hour_range_is_422() {
    let (status, v) = call(
        test_state().await,
        Method::POST,
        "/api/reminders",
        Some(serde_json::json!({"title":"t","date":"2026-12-15","time":"25:00:00"})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert_eq!(detail_first(&v)["type"], "time_parsing");
}

#[tokio::test]
async fn reminder_time_missing_and_null_are_accepted() {
    let s = test_state().await;
    let (status, v) = call(
        s.clone(),
        Method::POST,
        "/api/reminders",
        Some(serde_json::json!({"title":"t","date":"2026-12-15"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert!(v["time"].is_null());
    let (status, v) = call(
        s.clone(),
        Method::POST,
        "/api/reminders",
        Some(serde_json::json!({"title":"t","date":"2026-12-15","time":null})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert!(v["time"].is_null());
}

#[tokio::test]
async fn reminder_time_empty_and_garbage_are_422() {
    let s = test_state().await;
    for bad in ["", "abc"] {
        let (status, v) = call(
            s.clone(),
            Method::POST,
            "/api/reminders",
            Some(serde_json::json!({"title":"t","date":"2026-12-15","time":bad})),
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "case {bad}: {v}");
        assert_eq!(detail_first(&v)["type"], "time_parsing");
    }
}

#[tokio::test]
async fn reminder_put_time_validation_and_normalization() {
    let s = test_state().await;
    let (status, created) = call(
        s.clone(),
        Method::POST,
        "/api/reminders",
        Some(serde_json::json!({"title":"seed","date":"2026-12-15","time":"09:00:00"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{created}");
    let id = created["id"].as_i64().expect("id");
    let (status, v) = call(
        s.clone(),
        Method::PUT,
        &format!("/api/reminders/{id}"),
        Some(serde_json::json!({"time":"abc"})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert_eq!(detail_first(&v)["loc"], serde_json::json!(["body", "time"]));
    let (status, v) = call(
        s.clone(),
        Method::PUT,
        &format!("/api/reminders/{id}"),
        Some(serde_json::json!({"time":"08:15"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["time"], "08:15:00");
    // Explicit null clears (Python exclude_unset applies null).
    let (status, v) = call(
        s.clone(),
        Method::PUT,
        &format!("/api/reminders/{id}"),
        Some(serde_json::json!({"time":null})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert!(v["time"].is_null());
}

// ── B. Course PUT title-required ─────────────────────────────────────────

#[tokio::test]
async fn course_put_empty_object_is_422_missing_title() {
    let (status, v) = call(
        test_state().await,
        Method::PUT,
        "/api/courses/9001",
        Some(serde_json::json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let first = detail_first(&v);
    assert_eq!(first["loc"], serde_json::json!(["body", "title"]));
    assert_eq!(first["type"], "missing");
    assert_eq!(first["msg"], "Field required");
}

#[tokio::test]
async fn course_put_without_title_is_422() {
    let (status, v) = call(
        test_state().await,
        Method::PUT,
        "/api/courses/9001",
        Some(serde_json::json!({"status":"Completed"})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert_eq!(detail_first(&v)["type"], "missing");
}

#[tokio::test]
async fn course_put_with_title_succeeds_and_echoes_stored_counters() {
    // Python PUT does NOT attach derived progress: stored 99/99 echoes back.
    // Rust previously returned derived (2/1) — golden capture classifies the
    // Rust pre-fix behaviour as a compatibility defect; fix makes PUT echo stored.
    let (status, v) = call(
        test_state().await,
        Method::PUT,
        "/api/courses/9001",
        Some(serde_json::json!({"title":"Renamed","status":"Completed"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["title"], "Renamed");
    assert_eq!(v["status"], "Completed");
    assert_eq!(v["total_assignments"], 99);
    assert_eq!(v["current_assignment"], 99);
    assert_eq!(v["progress_percentage"], 0.0);
}

#[tokio::test]
async fn course_put_empty_string_title_accepted_like_python() {
    // Python CourseCreate.title has no min-length: "" is valid (verified golden).
    let (status, v) = call(
        test_state().await,
        Method::PUT,
        "/api/courses/9001",
        Some(serde_json::json!({"title":""})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["title"], "");
}

#[tokio::test]
async fn course_put_missing_id_is_404() {
    let (status, v) = call(
        test_state().await,
        Method::PUT,
        "/api/courses/999999",
        Some(serde_json::json!({"title":"Renamed"})),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{v}");
    assert_eq!(v["detail"], "Course not found");
}

#[tokio::test]
async fn course_put_title_null_is_422() {
    let (status, v) = call(
        test_state().await,
        Method::PUT,
        "/api/courses/9001",
        Some(serde_json::json!({"title":null})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
}

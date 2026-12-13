//! Phase 3b review-fix tests (I-1..I-6, N-3): github card, fractional/tz/numeric
//! times, null-rejection on non-nullable creates, google branches,
//! NULL doc_type merge, ties-even rounding. Written RED-first vs the review.

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use cortex_api::{router, AppState};
use cortex_core::Config;
use cortex_database::{connect, MIGRATOR};
use tower::ServiceExt;

async fn test_state(google_configured: bool) -> AppState {
    let tag = std::thread::current()
        .name()
        .unwrap_or("t")
        .replace(|c: char| !c.is_alphanumeric(), "_");
    let dir = std::env::temp_dir().join(format!(
        "cortex-3b-fix-{}-{tag}-{}",
        std::process::id(),
        google_configured
    ));
    let _ = tokio::fs::remove_dir_all(&dir).await;
    tokio::fs::create_dir_all(&dir).await.expect("tmp dir");
    let url = format!("sqlite://{}?mode=rwc", dir.join("test.db").display());
    let mut cfg = Config::from_env().expect("config");
    cfg.database_url = url;
    let pool = connect(&cfg).await.expect("pool");
    MIGRATOR.run(&pool).await.expect("baseline");
    sqlx::query("INSERT INTO users (id, name) VALUES (1, 'Owner')")
        .execute(&pool)
        .await
        .expect("owner");
    AppState {
        pool,
        app_name: "Student Life OS".into(),
        version: "0.1.0".into(),
        google_configured,
    }
}

async fn call(
    state: AppState,
    method: Method,
    uri: &str,
    body: Option<serde_json::Value>,
) -> (StatusCode, serde_json::Value) {
    let app = router(state);
    let mut b = Request::builder().method(method).uri(uri);
    let payload = match &body {
        Some(v) => {
            b = b.header("content-type", "application/json");
            Body::from(serde_json::to_vec(v).expect("enc"))
        }
        None => Body::empty(),
    };
    let resp = app
        .oneshot(b.body(payload).expect("req"))
        .await
        .expect("resp");
    let status = resp.status();
    let raw = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .expect("body");
    (
        status,
        serde_json::from_slice(&raw).unwrap_or_else(
            |_| serde_json::json!({"raw": String::from_utf8_lossy(&raw).to_string()}),
        ),
    )
}

#[tokio::test]
async fn default_github_card_is_code_type() {
    let (status, v) = call(
        test_state(false).await,
        Method::GET,
        "/api/courses/resources",
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{v}");
    let arr = v.as_array().expect("arr");
    assert_eq!(arr.len(), 4);
    let gh = arr
        .iter()
        .find(|c| c["id"] == "github")
        .expect("github card");
    assert_eq!(gh["type"], "code");
    assert_eq!(gh["doc_type"], "code");
    // Full default set pinned (I-1).
    assert_eq!(arr[0]["id"], "lib");
    assert_eq!(arr[1]["id"], "scholar");
    assert_eq!(arr[2]["id"], "drive");
}

#[tokio::test]
async fn reminder_fractional_seconds_accepted_and_serialized() {
    let (status, v) = call(
        test_state(false).await,
        Method::POST,
        "/api/reminders",
        Some(serde_json::json!({"title":"t","date":"2026-12-15","time":"09:00:00.123"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["time"], "09:00:00.123000");
}

#[tokio::test]
async fn reminder_tz_offset_accepted() {
    let (status, v) = call(
        test_state(false).await,
        Method::POST,
        "/api/reminders",
        Some(serde_json::json!({"title":"t","date":"2026-12-15","time":"09:00:00+05:30"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["time"], "09:00:00+05:30");
}

#[tokio::test]
async fn reminder_numeric_time_seconds_since_midnight() {
    let (status, v) = call(
        test_state(false).await,
        Method::POST,
        "/api/reminders",
        Some(serde_json::json!({"title":"t","date":"2026-12-15","time":123})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["time"], "00:02:03+00:00");
}

#[tokio::test]
async fn reminder_time_reason_strings_match_pydantic() {
    let s = test_state(false).await;
    for (bad, reason) in [
        (" 09:00:00", "invalid character in hour"),
        ("09:00:0", "invalid character in second"),
        ("09:0:00", "invalid character in minute"),
        ("09:00:00 ", "invalid timezone sign"),
        (
            "09:00:00+25:00",
            "timezone offset must be less than 24 hours",
        ),
    ] {
        let (status, v) = call(
            s.clone(),
            Method::POST,
            "/api/reminders",
            Some(serde_json::json!({"title":"t","date":"2026-12-15","time":bad})),
        )
        .await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "case {bad:?}: {v}"
        );
        assert_eq!(v["detail"][0]["ctx"]["error"], reason, "case {bad:?}: {v}");
    }
}

#[tokio::test]
async fn null_on_non_nullable_create_fields_is_422() {
    let s = test_state(false).await;
    // Course POST null status / null counter (Python string_type/int_type).
    let (status, v) = call(
        s.clone(),
        Method::POST,
        "/api/courses/",
        Some(serde_json::json!({"title":"X","status":null})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (status, v) = call(
        s.clone(),
        Method::POST,
        "/api/courses/",
        Some(serde_json::json!({"title":"X","total_assignments":null})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    // Project create null status.
    let (status, v) = call(
        s.clone(),
        Method::POST,
        "/api/projects",
        Some(serde_json::json!({"name":"P","user_id":1,"status":null})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    // Reminder create null is_completed.
    let (status, v) = call(
        s.clone(),
        Method::POST,
        "/api/reminders",
        Some(serde_json::json!({"title":"t","date":"2026-12-15","is_completed":null})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    // Task create null status (str with default — Python 422).
    let (status, v) = call(
        s.clone(),
        Method::POST,
        "/api/tasks",
        Some(serde_json::json!({"title":"t","user_id":1,"status":null})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    // Project-task create null completed.
    let (status, v) = call(
        s.clone(),
        Method::POST,
        "/api/project-tasks",
        Some(serde_json::json!({"project_id":1,"title":"t","completed":null})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
}

#[tokio::test]
async fn course_put_null_counter_and_status_are_422() {
    let s = test_state(false).await;
    sqlx::query("INSERT INTO courses (id, title, user_id, total_assignments, current_assignment, total_exams, status) VALUES (9001, 'OS', 1, 99, 99, 4, 'In progress')")
        .execute(&s.pool).await.expect("course");
    for body in [
        serde_json::json!({"title":"OS","status":null}),
        serde_json::json!({"title":"OS","total_assignments":null}),
        serde_json::json!({"title":"OS","total_exams":null}),
    ] {
        let (status, v) = call(
            s.clone(),
            Method::PUT,
            "/api/courses/9001",
            Some(body.clone()),
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}: {v}");
    }
    // Row unchanged.
    let (status, v) = call(s.clone(), Method::GET, "/api/courses/9001", None).await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["status"], "In progress");
}

#[tokio::test]
async fn google_connected_branches() {
    // Configured + token row -> connected true, email from row.
    let s = test_state(true).await;
    sqlx::query(
        "INSERT INTO google_tokens (id, access_token, email) VALUES (1, 'tok', 'me@example.com')",
    )
    .execute(&s.pool)
    .await
    .expect("token");
    let (status, v) = call(s, Method::GET, "/api/courses/sync-status", None).await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["google"]["configured"], true);
    assert_eq!(v["google"]["connected"], true);
    assert_eq!(v["google"]["email"], "me@example.com");
    // Token row but NOT configured -> connected false (Python access_token None).
    let s2 = test_state(false).await;
    sqlx::query(
        "INSERT INTO google_tokens (id, access_token, email) VALUES (1, 'tok', 'me@example.com')",
    )
    .execute(&s2.pool)
    .await
    .expect("token2");
    let (status, v) = call(s2, Method::GET, "/api/courses/sync-status", None).await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["google"]["configured"], false);
    assert_eq!(v["google"]["connected"], false);
    assert_eq!(v["google"]["email"], "me@example.com");
}

#[tokio::test]
async fn resources_null_doc_type_merges_into_md_tally() {
    // Python: Counter[doc_type or "md"] — 3 NULL + 2 md = md(5) beats pdf(3).
    let s = test_state(false).await;
    sqlx::query("INSERT INTO kb_sources (id, user_id, name, source_type, root_path, enabled) VALUES (7, 1, 'Notes', 'local_dir', '/notes', 1)")
        .execute(&s.pool).await.expect("src");
    for i in 1..=3 {
        sqlx::query("INSERT INTO kb_documents (id, user_id, source_id, title, doc_type, status) VALUES (?, 1, 7, ?, NULL, 'unchanged')")
            .bind(i).bind(format!("N{i}")).execute(&s.pool).await.expect("null doc");
    }
    for i in 4..=5 {
        sqlx::query("INSERT INTO kb_documents (id, user_id, source_id, title, doc_type, status) VALUES (?, 1, 7, ?, 'md', 'unchanged')")
            .bind(i).bind(format!("M{i}")).execute(&s.pool).await.expect("md doc");
    }
    for i in 6..=8 {
        sqlx::query("INSERT INTO kb_documents (id, user_id, source_id, title, doc_type, status) VALUES (?, 1, 7, ?, 'pdf', 'unchanged')")
            .bind(i).bind(format!("P{i}")).execute(&s.pool).await.expect("pdf doc");
    }
    let (status, v) = call(s, Method::GET, "/api/courses/resources", None).await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v[0]["doc_type"], "md", "{v}");
}

#[tokio::test]
async fn course_progress_uses_ties_even_rounding() {
    // 1/16 = 6.25% -> Python round(...,1) banker's -> 6.2 (Rust round() gave 6.3).
    let s = test_state(false).await;
    sqlx::query("INSERT INTO courses (id, title, user_id) VALUES (9001, 'OS', 1)")
        .execute(&s.pool)
        .await
        .expect("course");
    for i in 0..16 {
        let st = if i == 0 { "Completed" } else { "Not started" };
        sqlx::query("INSERT INTO assignments (title, course_id, due_date, status) VALUES (?, 9001, '2026-12-20', ?)")
            .bind(format!("A{i}")).bind(st).execute(&s.pool).await.expect("assignment");
    }
    let (status, v) = call(s, Method::GET, "/api/courses/9001", None).await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["progress_percentage"], 6.2, "{v}");
}

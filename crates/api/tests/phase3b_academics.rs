//! Phase 3b.2 academics subroute tests: sync-status, resources, gaps/history.
//! Golden: docs/phase3b/fixtures/python_golden.json (courses_* cases).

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
    let dir = std::env::temp_dir().join(format!("cortex-3b2-{}-{tag}", std::process::id()));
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
        google_configured: false,
    }
}

async fn call(state: AppState, method: Method, uri: &str) -> (StatusCode, serde_json::Value) {
    let resp = router(state)
        .oneshot(
            Request::builder()
                .method(method)
                .uri(uri)
                .body(Body::empty())
                .expect("req"),
        )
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
async fn sync_status_empty_db_matches_golden() {
    let s = test_state().await;
    let (status, v) = call(s, Method::GET, "/api/courses/sync-status").await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(
        v,
        serde_json::json!({
            "sources": 0, "documents": 0, "course_tags": 0, "course_folders": 0,
            "last_sync": null,
            "google": {"configured": false, "connected": false, "email": null}
        })
    );
}

#[tokio::test]
async fn sync_status_counts_and_last_sync() {
    let s = test_state().await;
    sqlx::query("INSERT INTO kb_sources (id, user_id, name, source_type, root_path, enabled) VALUES (1, 1, 'Vault', 'vault_folder', '/vault', 1)").execute(&s.pool).await.expect("src");
    sqlx::query("INSERT INTO kb_documents (id, user_id, source_id, title, status) VALUES (1, 1, 1, 'D1', 'unchanged')").execute(&s.pool).await.expect("doc");
    sqlx::query(
        "INSERT INTO kb_tags (id, user_id, name) VALUES (1, 1, 'course:Operating Systems')",
    )
    .execute(&s.pool)
    .await
    .expect("tag");
    sqlx::query(
        "INSERT INTO courses (id, title, user_id, source_type) VALUES (5, 'OS', 1, 'kb_folder')",
    )
    .execute(&s.pool)
    .await
    .expect("course");
    sqlx::query("INSERT INTO course_sync_log (user_id, created, updated, removed, courses, sources, documents, course_tags, course_folders, errors_json, synced_at) VALUES (1, 2, 1, 0, 3, 1, 10, 1, 0, '[\"err1\"]', '2026-12-01 10:00:00')").execute(&s.pool).await.expect("log");
    let (status, v) = call(s, Method::GET, "/api/courses/sync-status").await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["sources"], 1);
    assert_eq!(v["documents"], 1);
    assert_eq!(v["course_tags"], 1);
    assert_eq!(v["course_folders"], 1);
    assert_eq!(v["last_sync"]["created"], 2);
    assert_eq!(v["last_sync"]["errors"], serde_json::json!(["err1"]));
    assert_eq!(v["last_sync"]["synced_at"], "2026-12-01T10:00:00");
}

#[tokio::test]
async fn resources_default_cards_when_empty() {
    let (status, v) = call(test_state().await, Method::GET, "/api/courses/resources").await;
    assert_eq!(status, StatusCode::OK, "{v}");
    let arr = v.as_array().expect("array");
    assert_eq!(arr.len(), 4);
    assert_eq!(arr[0]["id"], "lib");
    assert_eq!(arr[0]["title"], "Library Portal");
}

#[tokio::test]
async fn resources_include_enabled_sources_and_classroom() {
    let s = test_state().await;
    sqlx::query("INSERT INTO kb_sources (id, user_id, name, source_type, root_path, enabled) VALUES (7, 1, 'Notes', 'local_dir', '/notes', 1)").execute(&s.pool).await.expect("src");
    sqlx::query("INSERT INTO kb_documents (id, user_id, source_id, title, doc_type, status) VALUES (1, 1, 7, 'D', 'pdf', 'unchanged')").execute(&s.pool).await.expect("doc");
    sqlx::query("INSERT INTO courses (id, title, user_id, source_type, google_id, classroom_url) VALUES (3, 'Math', 1, 'classroom', 'g1', 'https://classroom.google.com/c/g1')").execute(&s.pool).await.expect("course");
    let (status, v) = call(s, Method::GET, "/api/courses/resources").await;
    assert_eq!(status, StatusCode::OK, "{v}");
    let arr = v.as_array().expect("array");
    assert_eq!(arr.len(), 2);
    assert_eq!(arr[0]["id"], "sb-7");
    assert_eq!(arr[0]["doc_type"], "pdf");
    assert_eq!(arr[0]["url"], "/notes");
    assert_eq!(arr[1]["id"], "gc-g1");
    assert_eq!(arr[1]["type"], "classroom");
}

#[tokio::test]
async fn gaps_history_404_and_empty() {
    let s = test_state().await;
    let (status, v) = call(s.clone(), Method::GET, "/api/courses/999999/gaps/history").await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{v}");
    assert_eq!(v["detail"], "Course not found");
    sqlx::query("INSERT INTO courses (id, title, user_id) VALUES (9001, 'Golden OS', 1)")
        .execute(&s.pool)
        .await
        .expect("course");
    let (status, v) = call(s.clone(), Method::GET, "/api/courses/9001/gaps/history").await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v, serde_json::json!({"history": []}));
}

#[tokio::test]
async fn gaps_history_returns_snapshots_oldest_first() {
    let s = test_state().await;
    sqlx::query("INSERT INTO courses (id, title, user_id) VALUES (9001, 'Golden OS', 1)")
        .execute(&s.pool)
        .await
        .expect("course");
    sqlx::query("INSERT INTO gap_analysis_history (user_id, scope_type, course_id, snapshot_json, analyzed_at) VALUES (1, 'course', 9001, '{\"gap_count\": 2}', '2026-12-01 10:00:00')").execute(&s.pool).await.expect("h1");
    sqlx::query("INSERT INTO gap_analysis_history (user_id, scope_type, course_id, snapshot_json, analyzed_at) VALUES (1, 'course', 9001, '{\"gap_count\": 1}', '2026-12-02 10:00:00')").execute(&s.pool).await.expect("h2");
    let (status, v) = call(s, Method::GET, "/api/courses/9001/gaps/history").await;
    assert_eq!(status, StatusCode::OK, "{v}");
    let hist = v["history"].as_array().expect("history");
    assert_eq!(hist.len(), 2);
    assert_eq!(hist[0]["gap_count"], 2);
    assert_eq!(hist[1]["gap_count"], 1);
}

#[tokio::test]
async fn kb_dependent_subroutes_stay_explicit_501() {
    let s = test_state().await;
    for (m, uri) in [
        (Method::GET, "/api/courses/1/documents"),
        (Method::GET, "/api/courses/1/content"),
        (Method::GET, "/api/courses/1/gaps"),
        (Method::POST, "/api/courses/1/gaps/analyze"),
        (Method::POST, "/api/courses/1/resync"),
        (Method::POST, "/api/courses/sync-kb"),
    ] {
        let (status, v) = call(s.clone(), m, uri).await;
        assert_eq!(status, StatusCode::NOT_IMPLEMENTED, "{uri}: {v}");
    }
}

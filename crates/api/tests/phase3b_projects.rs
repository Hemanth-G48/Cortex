//! Phase 3b.3 projects crate tests. Golden: docs/phase3b/fixtures/python_golden.json (project_* cases).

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
    let dir = std::env::temp_dir().join(format!("cortex-3b3-{}-{tag}", std::process::id()));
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

async fn seed_project(s: &AppState) {
    sqlx::query("INSERT INTO projects (id, user_id, name, description, status, deadline) VALUES (9002, 1, 'Golden Project', 'gp', 'In progress', NULL)")
        .execute(&s.pool).await.expect("project");
    sqlx::query("INSERT INTO project_tasks (project_id, title, completed) VALUES (9002, 'GT1', 1)")
        .execute(&s.pool)
        .await
        .expect("t1");
    sqlx::query("INSERT INTO project_tasks (project_id, title, completed) VALUES (9002, 'GT2', 0)")
        .execute(&s.pool)
        .await
        .expect("t2");
}

#[tokio::test]
async fn project_create_and_missing_user_422() {
    let s = test_state().await;
    let (status, v) = call(
        s.clone(),
        Method::POST,
        "/api/projects",
        Some(serde_json::json!({"name":"P1","user_id":1,"status":"Not started"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["name"], "P1");
    assert_eq!(v["user_id"], 1);
    let (status, v) = call(
        s.clone(),
        Method::POST,
        "/api/projects",
        Some(serde_json::json!({"name":"P1"})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert_eq!(
        v["detail"][0]["loc"],
        serde_json::json!(["body", "user_id"])
    );
    assert_eq!(v["detail"][0]["type"], "missing");
}

#[tokio::test]
async fn project_put_full_replace_resets_defaults() {
    // Python PUT uses ProjectCreate (full model_dump): omitted fields reset to
    // schema defaults (description->null, status->"Not started", deadline->null).
    let s = test_state().await;
    seed_project(&s).await;
    let (status, v) = call(
        s.clone(),
        Method::PUT,
        "/api/projects/9002",
        Some(serde_json::json!({"name":"GP2","user_id":1})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["name"], "GP2");
    assert!(v["description"].is_null(), "{v}");
    assert_eq!(v["status"], "Not started");
    assert!(v["deadline"].is_null());
    let (status, v) = call(
        s.clone(),
        Method::PUT,
        "/api/projects/999999",
        Some(serde_json::json!({"name":"X","user_id":1})),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{v}");
    assert_eq!(v["detail"], "Project not found");
}

#[tokio::test]
async fn project_tasks_crud_and_partial_update() {
    let s = test_state().await;
    seed_project(&s).await;
    let (status, v) = call(s.clone(), Method::GET, "/api/projects/9002/tasks", None).await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v.as_array().expect("arr").len(), 2);
    let (status, v) = call(
        s.clone(),
        Method::POST,
        "/api/project-tasks",
        Some(serde_json::json!({"project_id":9002,"title":"NT"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["completed"], false);
    let tid = v["id"].as_i64().expect("tid");
    // Partial PUT: only completed present (exclude_unset semantics).
    let (status, v) = call(
        s.clone(),
        Method::PUT,
        &format!("/api/project-tasks/{tid}"),
        Some(serde_json::json!({"completed":true})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["completed"], true);
    assert_eq!(v["title"], "NT");
    let (status, v) = call(
        s.clone(),
        Method::PUT,
        "/api/project-tasks/999999",
        Some(serde_json::json!({"completed":true})),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{v}");
    assert_eq!(v["detail"], "Project task not found");
    let (status, v) = call(
        s.clone(),
        Method::DELETE,
        &format!("/api/project-tasks/{tid}"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["ok"], true);
}

#[tokio::test]
async fn project_summary_and_batch() {
    let s = test_state().await;
    seed_project(&s).await;
    // Add the third incomplete task to mirror golden summary (3 total, 2 incomplete).
    sqlx::query("INSERT INTO project_tasks (project_id, title, completed) VALUES (9002, 'NT', 0)")
        .execute(&s.pool)
        .await
        .expect("t3");
    let (status, v) = call(s.clone(), Method::GET, "/api/projects/9002/summary", None).await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(
        v,
        serde_json::json!({"total_tasks":3,"incomplete_tasks":2,"days_to_go":null,"deadline_status":"No deadline"})
    );
    let (status, v) = call(s.clone(), Method::GET, "/api/projects/summaries", None).await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["9002"]["total_tasks"], 3);
    let (status, v) = call(s.clone(), Method::GET, "/api/projects/999999/summary", None).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{v}");
}

#[tokio::test]
async fn project_delete_leaves_tasks_orphaned_like_python() {
    // Python has no cascade and FK enforcement OFF: tasks survive project delete.
    let s = test_state().await;
    seed_project(&s).await;
    let (status, v) = call(s.clone(), Method::DELETE, "/api/projects/9002", None).await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["ok"], true);
    let (n,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM project_tasks WHERE project_id = 9002")
        .fetch_one(&s.pool)
        .await
        .expect("count");
    assert_eq!(n, 2);
    let (status, v) = call(s.clone(), Method::DELETE, "/api/projects/999999", None).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{v}");
    assert_eq!(v["detail"], "Project not found");
}

#[tokio::test]
async fn project_list_and_literal_summaries_route() {
    let s = test_state().await;
    seed_project(&s).await;
    let (status, v) = call(s.clone(), Method::GET, "/api/projects", None).await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert!(v.as_array().expect("arr").iter().any(|p| p["id"] == 9002));
    // /summaries literal must not parse as an id (registration order).
    let (status, v) = call(s.clone(), Method::GET, "/api/projects/summaries", None).await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert!(v.get("9002").is_some(), "{v}");
}

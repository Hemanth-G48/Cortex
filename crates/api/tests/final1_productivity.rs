//! Phase final-1 productivity cluster tests (habits/pomodoro/daily/journal/events/schedule/notes/goals/notifications/eisenhower/weekly-reset).
//! Golden: docs/rust_migration_final/fixtures/python_golden_final1.json (51 cases).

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
    let dir = std::env::temp_dir().join(format!("cortex-f1-{}-{tag}", std::process::id()));
    let _ = tokio::fs::remove_dir_all(&dir).await;
    tokio::fs::create_dir_all(&dir).await.expect("tmp dir");
    let url = format!("sqlite://{}?mode=rwc", dir.join("test.db").display());
    let mut cfg = Config::from_env().expect("config");
    cfg.database_url = url;
    let pool = connect(&cfg).await.expect("pool");
    MIGRATOR.run(&pool).await.expect("baseline");
    sqlx::query("INSERT INTO users (id, name, total_xp, current_streak) VALUES (1, 'Owner', 0, 0)")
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

async fn seed_habits(s: &AppState) {
    sqlx::query("INSERT INTO habits (id, name, user_id, habit_type, xp_reward, xp_penalty, current_streak, longest_streak, days_caught) VALUES (9101, 'Read', 1, 'good', 30, 20, 2, 5, 0)").execute(&s.pool).await.expect("h1");
    sqlx::query("INSERT INTO habits (id, name, user_id, habit_type, xp_reward, xp_penalty, current_streak, longest_streak, days_caught, is_archived) VALUES (9102, 'Smoke', 1, 'bad', 30, 20, 0, 0, 3, 0)").execute(&s.pool).await.expect("h2");
    sqlx::query("INSERT INTO habits (id, name, user_id, habit_type, is_archived) VALUES (9103, 'Old', 1, 'good', 1)").execute(&s.pool).await.expect("h3");
}

#[tokio::test]
async fn habit_list_filters_and_aliases() {
    let s = test_state().await;
    seed_habits(&s).await;
    let (st, v) = call(s.clone(), Method::GET, "/api/habits", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v.as_array().expect("arr").len(), 2);
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/habits?include_archived=true",
        None,
    )
    .await;
    assert_eq!(v.as_array().expect("arr").len(), 3);
    let (st, v) = call(s.clone(), Method::GET, "/api/habits/good", None).await;
    assert_eq!(v.as_array().expect("arr").len(), 1);
    let (st, v) = call(s.clone(), Method::GET, "/api/habits/999999", None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    assert_eq!(v["detail"], "Habit not found");
}

#[tokio::test]
async fn habit_create_defaults_and_full_replace_put() {
    let s = test_state().await;
    seed_habits(&s).await;
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/habits",
        Some(serde_json::json!({"name":"NewH","user_id":1,"habit_type":"good"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["frequency"], "daily");
    assert_eq!(v["xp_reward"], 30);
    // Full replace: omitted fields reset (streak 2->0 etc.)
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/habits/9101",
        Some(serde_json::json!({"name":"Read2","user_id":1})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["current_streak"], 0);
    assert_eq!(v["longest_streak"], 0);
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/habits/9101/goal",
        Some(serde_json::json!({"goal":"10 pages"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["goal"], "10 pages");
}

#[tokio::test]
async fn habit_archive_unarchive_provenance() {
    let s = test_state().await;
    seed_habits(&s).await;
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/habits/9102/archive",
        Some(serde_json::json!({"reason":"quit"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["is_archived"], true);
    assert_eq!(v["archived_reason"], "quit");
    let (st, v) = call(s.clone(), Method::POST, "/api/habits/9102/unarchive", None).await;
    assert_eq!(v["is_archived"], false);
    assert!(v["archived_reason"].is_null());
}

#[tokio::test]
async fn habit_log_completed_awards_xp_and_streak() {
    let s = test_state().await;
    seed_habits(&s).await;
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/habit-logs",
        Some(serde_json::json!({"habit_id":9101,"date":today,"completed":true})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["status"], "Completed");
    assert_eq!(v["xp_change"], 30);
    let (xp,): (i64,) = sqlx::query_as("SELECT total_xp FROM users WHERE id = 1")
        .fetch_one(&s.pool)
        .await
        .expect("xp");
    assert_eq!(xp, 30);
    let (streak, longest): (i64, i64) =
        sqlx::query_as("SELECT current_streak, longest_streak FROM habits WHERE id = 9101")
            .fetch_one(&s.pool)
            .await
            .expect("streak");
    assert_eq!((streak, longest), (3, 5));
    // Bad habit penalty floors at 0, days_caught bumps.
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/habit-logs",
        Some(serde_json::json!({"habit_id":9102,"date":today,"completed":true})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["status"], "Shit I did it");
    assert_eq!(v["xp_change"], -20);
    let (xp,): (i64,) = sqlx::query_as("SELECT total_xp FROM users WHERE id = 1")
        .fetch_one(&s.pool)
        .await
        .expect("xp2");
    assert_eq!(xp, 10);
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/habit-logs",
        Some(serde_json::json!({"habit_id":999999,"date":today,"completed":true})),
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    assert_eq!(v["detail"], "Habit not found");
}

#[tokio::test]
async fn habit_today_heatmap_stats_shapes() {
    let s = test_state().await;
    seed_habits(&s).await;
    let (st, v) = call(s.clone(), Method::GET, "/api/habits/today", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v.as_array().expect("arr").len(), 2);
    assert!(v[0].get("log_today").is_some());
    let (st, v) = call(s.clone(), Method::GET, "/api/habits/9101/heatmap", None).await;
    assert_eq!(v["days"].as_array().expect("days").len(), 30);
    let (st, v) = call(s.clone(), Method::GET, "/api/habits/9101/stats", None).await;
    assert_eq!(v["streak_graph"].as_array().expect("graph").len(), 30);
    // Python: days_in_month = (today - first_of_month).days + 1 (habits.py:297),
    // i.e. elapsed days, not calendar days-in-month. Golden fixture captured
    // 2026-12-13 → 13. Assert elapsed-day parity, not a calendar constant.
    let elapsed = chrono::Datelike::day(&chrono::Local::now().date_naive()) as i64;
    assert_eq!(v["days_in_month"].as_i64().unwrap(), elapsed);
    let (st, v) = call(s.clone(), Method::GET, "/api/habits/heatmaps", None).await;
    assert!(v.get("9101").is_some(), "{v}");
}

#[tokio::test]
async fn pomodoro_and_daily_log_upsert() {
    let s = test_state().await;
    let (st, v) = call(s.clone(), Method::POST, "/api/pomodoro-sessions",
        Some(serde_json::json!({"start_time":"2026-12-13T09:00:00","duration_minutes":25,"user_id":1}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["start_time"], "2026-12-13T09:00:00");
    assert_eq!(v["mode"], "Focus");
    let (st, v) = call(s.clone(), Method::POST, "/api/daily-logs",
        Some(serde_json::json!({"date":"2026-12-13","time_focused":45,"status":"active","user_id":1}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let (st, v2) = call(s.clone(), Method::POST, "/api/daily-logs",
        Some(serde_json::json!({"date":"2026-12-13","time_focused":90,"status":"active","user_id":1}))).await;
    assert_eq!(v2["id"], v["id"]);
    assert_eq!(v2["time_focused"], 90);
    let (st, v) = call(s.clone(), Method::GET, "/api/daily-logs/stats", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(v["total_focused_minutes"].as_i64().unwrap() >= 90);
}

#[tokio::test]
async fn journal_events_schedule_crud() {
    let s = test_state().await;
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/journal-entries",
        Some(serde_json::json!({"date":"2026-12-13","content":"hello","user_id":1})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/events",
        Some(serde_json::json!({"title":"Meet","date":"2026-12-13","time":"10:00","user_id":1})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["time"], "10:00:00");
    let (st, v) = call(s.clone(), Method::POST, "/api/schedule",
        Some(serde_json::json!({"title":"Class","day_of_week":1,"start_time":"09:00","end_time":"10:00","user_id":1}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let (st, v) = call(s.clone(), Method::GET, "/api/schedule?day_of_week=1", None).await;
    assert!(
        v.as_array()
            .expect("arr")
            .iter()
            .any(|e| e["title"] == "Class"),
        "{v}"
    );
}

#[tokio::test]
async fn dailyschedule_201_overlap_and_bad_range() {
    let s = test_state().await;
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/dailyschedule",
        Some(
            serde_json::json!({"date":"2026-12-13","time_range":"08:00-09:30","activity":"Study"}),
        ),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED, "{v}");
    assert_eq!(v["cat_class"], "cat-study");
    assert_eq!(v["e_class"], "energy-medium");
    let id = v["id"].as_i64().expect("id");
    let (st, v) = call(s.clone(), Method::POST, "/api/dailyschedule",
        Some(serde_json::json!({"date":"2026-12-13","time_range":"09:00-10:00","activity":"Overlap"}))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(v["detail"], "Overlapping schedule block");
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/dailyschedule",
        Some(serde_json::json!({"date":"2026-12-13","time_range":"bogus","activity":"X"})),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(
        v["detail"],
        "Invalid time_range format. Use HH:MM-HH:MM (24h)."
    );
    let (st, v) = call(
        s.clone(),
        Method::POST,
        &format!("/api/dailyschedule/{id}/toggle"),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["done"], true);
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/dailyschedule/stats?date=2026-12-13",
        None,
    )
    .await;
    assert_eq!(v["total"], 1);
    assert_eq!(v["done"], 1);
    assert_eq!(v["ratio"], 1.0);
}

#[tokio::test]
async fn notes_goals_notifications_eisenhower_weekly() {
    let s = test_state().await;
    sqlx::query("INSERT INTO courses (id, title, user_id) VALUES (9201, 'NC', 1)")
        .execute(&s.pool)
        .await
        .expect("course");
    let (st, v) = call(s.clone(), Method::POST, "/api/notes",
        Some(serde_json::json!({"title":"N1","content":"c","course_id":9201,"created_date":"2026-12-13"}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let nid = v["id"].as_i64().expect("nid");
    assert!(v["updated_at"].as_str().unwrap().contains('T'), "{v}");
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        &format!("/api/notes/{nid}/pin"),
        None,
    )
    .await;
    assert_eq!(v["pinned"], true);
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/goals",
        Some(serde_json::json!({"title":"G1","quarter":"Q4","year":2026})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let gid = v["id"].as_i64().expect("gid");
    let (st, v) = call(
        s.clone(),
        Method::POST,
        &format!("/api/goals/{gid}/complete"),
        None,
    )
    .await;
    assert_eq!(v["is_completed"], true);
    assert_eq!(v["progress_percentage"], 100.0);
    // Notifications: seed one unread.
    sqlx::query("INSERT INTO notifications (id, user_id, kind, title, read) VALUES (1, 1, 'broadcast', 'Hi', 0)").execute(&s.pool).await.expect("notif");
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/notifications/unread-count",
        None,
    )
    .await;
    assert_eq!(v["unread"], 1);
    let (st, v) = call(s.clone(), Method::POST, "/api/notifications/1/read", None).await;
    assert_eq!(v["read"], true);
    // Eisenhower + weekly reset (quest table must exist via baseline).
    let (st, v) = call(s.clone(), Method::GET, "/api/eisenhower/matrix", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(v.get("urgent_important").is_some());
    let (st, v) = call(s.clone(), Method::POST, "/api/weekly-reset", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["quests_created"], 3);
}

//! Phase final-3 WB3 tests (characters/quests/missions/rewards/life-areas/
//! braindumps/study-plans/mood/sleep/flashcards+FSRS/fitness/analytics/
//! leaderboard/life-planner/quest-centre/vault/profile/auth-shim).
//! Golden: docs/rust_migration_final/fixtures/python_golden_final3.json (171 cases).
//! Assertions are literal Python values captured from the incumbent (capture_final3.py).
//! Where seed_database rows polluted the capture (character id 1 = "Alex"), the
//! Rust test DB seeds its own rows with 93xx ids and asserts the same shapes.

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
    let dir = std::env::temp_dir().join(format!("cortex-f3-{tag}-{pid}", pid = std::process::id()));
    let _ = tokio::fs::remove_dir_all(&dir).await;
    tokio::fs::create_dir_all(&dir).await.expect("tmp dir");
    let url = format!("sqlite://{}?mode=rwc", dir.join("test.db").display());
    let mut cfg = Config::from_env().expect("config");
    cfg.database_url = url;
    let pool = connect(&cfg).await.expect("pool");
    MIGRATOR.run(&pool).await.expect("baseline");
    sqlx::query("INSERT INTO users (id, name, total_xp, current_streak, current_level, initial_weight, current_weight, target_weight, next_payment_date) VALUES (1, 'Owner', 2500, 5, 3, 80.0, 75.0, 70.0, date('now', '+10 days'))")
        .execute(&pool).await.expect("owner");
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

async fn seed_all(s: &AppState) {
    let q = |sql: &'static str| sqlx::query(sql);
    q("INSERT INTO characters (id, user_id, name, class_name, level, xp, strength, agility, intelligence, endurance, current_quests) VALUES (9301, 1, 'Hero', 'Mage', 2, 1900, 6, 7, 8, 5, 1)").execute(&s.pool).await.expect("char");
    q("INSERT INTO quests (id, user_id, title, description, xp_reward, status, due_date, category, priority, time_estimate) VALUES (9301, 1, 'Slay Dragon', 'd', 150, 'Not started', date('now'), 'Main', 'High', 45)").execute(&s.pool).await.expect("q1");
    q("INSERT INTO quests (id, user_id, title, description, xp_reward, status, due_date, category, priority, time_estimate, updated_at) VALUES (9302, 1, 'Fetch Quest', NULL, 50, 'Completed', NULL, 'Side', 'Low', NULL, datetime('now', '-1 day', 'start of day', '+10 hours'))") .execute(&s.pool).await.expect("q2");
    q("INSERT INTO quest_tasks (id, quest_id, title, completed) VALUES (9301, 9301, 'Sharpen sword', 0)").execute(&s.pool).await.expect("qt");
    q("INSERT INTO missions (id, user_id, title, description, mission_type, priority, status, due_date, xp_reward, linked_quests) VALUES (9301, 1, 'Campaign', 'd', 'Story', 'High', 'Not started', date('now'), 300, '9301, 9302, abc, 999999')").execute(&s.pool).await.expect("m");
    q("INSERT INTO mission_tasks (id, mission_id, title, completed, sort_order) VALUES (9301, 9301, 'Step 1', 0, 1)").execute(&s.pool).await.expect("mt");
    q("INSERT INTO rewards (id, user_id, title, description, xp_cost, image_url, category, is_available) VALUES (9301, 1, 'Cake', 'd', 100, NULL, 'Food', 1)").execute(&s.pool).await.expect("r1");
    q("INSERT INTO rewards (id, user_id, title, description, xp_cost, image_url, category, is_available, claimed_date) VALUES (9302, 1, 'ClaimedCheap', NULL, 10, NULL, NULL, 0, '2026-12-01 09:00:00')").execute(&s.pool).await.expect("r2");
    q("INSERT INTO life_areas (id, user_id, name, satisfaction_score, goal, description, image_url, progress_percent, sort_order, status, total_xp_earned, target_days) VALUES (9301, 1, 'Health', 7, 'Run 5k', 'd', NULL, 40.0, 2, 'In progress', 0, 30)").execute(&s.pool).await.expect("la");
    q("INSERT INTO goals (id, user_id, title, quarter, year, is_completed) VALUES (9301, 1, 'Health goal', 'Q1', 2026, 0)").execute(&s.pool).await.expect("goal");
    q("INSERT INTO mood_logs (id, user_id, mood, energy, note, logged_at) VALUES (9301, 1, 'focused', 4, 'n1', datetime(date('now'), '+9 hours'))").execute(&s.pool).await.expect("mood1");
    q("INSERT INTO mood_logs (id, user_id, mood, energy, note, logged_at) VALUES (9302, 1, 'stressed', 2, NULL, datetime(date('now'), '+10 hours'))").execute(&s.pool).await.expect("mood2");
    q("INSERT INTO mood_logs (id, user_id, mood, energy, note, logged_at) VALUES (9303, 1, 'focused', 5, NULL, datetime(date('now', '-1 day'), '+9 hours'))").execute(&s.pool).await.expect("mood3");
    q("INSERT INTO sleep_logs (id, user_id, date, bedtime, wake_time, quality, notes) VALUES (9301, 1, date('now', '-1 day'), '23:00', '07:00', 4, NULL)").execute(&s.pool).await.expect("sleep1");
    q("INSERT INTO sleep_logs (id, user_id, date, bedtime, wake_time, quality, notes) VALUES (9302, 1, date('now', '-2 days'), '23:30', '06:30', 3, 'late')").execute(&s.pool).await.expect("sleep2");
    q("INSERT INTO study_plans (id, subject, exam_date, weeks_json) VALUES (9301, 'Math', '2027-01-15', '[{\"week\":1,\"topic\":\"Algebra\",\"tasks\":[\"t1\"]}]')").execute(&s.pool).await.expect("sp");
    q("INSERT INTO flashcard_decks (id, name, course_id) VALUES (9301, 'Bio Deck', NULL)")
        .execute(&s.pool)
        .await
        .expect("deck");
    q("INSERT INTO flashcards (id, deck_id, front, back, difficulty, streak) VALUES (9301, 9301, 'Q1', 'A1', 'basic', 2)").execute(&s.pool).await.expect("card1");
    q("INSERT INTO flashcards (id, deck_id, front, back, difficulty, streak, state, step, stability, fsrs_difficulty, reps, lapses, next_review) VALUES (9302, 9301, 'Q2', 'A2', 'hard', 0, 2, NULL, 5.0, 5.0, 1, 0, datetime('now', '+1 day'))").execute(&s.pool).await.expect("card2");
    q("INSERT INTO habits (id, user_id, name, goal) VALUES (9301, 1, 'Workout', 'daily')")
        .execute(&s.pool)
        .await
        .expect("habit");
    q("INSERT INTO habit_logs (id, habit_id, date, completed, count) VALUES (9301, 9301, date('now'), 1, 1)").execute(&s.pool).await.expect("hl1");
    q("INSERT INTO habit_logs (id, habit_id, date, completed, count) VALUES (9302, 9301, date('now', '-1 day'), 1, 1)").execute(&s.pool).await.expect("hl2");
    q("INSERT INTO workouts (id, user_id, date, type, duration_minutes, calories) VALUES (9301, 1, date('now'), 'Push', 60, 300)").execute(&s.pool).await.expect("wo");
    q("INSERT INTO muscle_groups (id, user_id, name, body_part, sort_order) VALUES (9301, 1, 'Chest', 'Upper', 1)").execute(&s.pool).await.expect("mg");
    q("INSERT INTO exercises (id, user_id, name, muscle_group_id, sets, reps, weight) VALUES (9301, 1, 'Bench', 9301, 4, 8, 60.0)").execute(&s.pool).await.expect("ex");
    q("INSERT INTO workout_splits (id, user_id, day_of_week, split_name, exercise_list, week_number) VALUES (9301, 1, 0, 'PUSH', '[\"Bench\"]', 1)").execute(&s.pool).await.expect("ws1");
    q("INSERT INTO workout_splits (id, user_id, day_of_week, split_name, exercise_list, week_number) VALUES (9302, 1, 1, 'PULL', 'not json', 1)").execute(&s.pool).await.expect("ws2");
    q("INSERT INTO expenses (id, user_id, title, cost, date, category) VALUES (9301, 1, 'Whey', 25.5, date('now'), 'Supplement')").execute(&s.pool).await.expect("exp");
    q("INSERT INTO personal_records (id, user_id, exercise_name, current_weight, target_weight, unit) VALUES (9301, 1, 'Bench', 60.0, 100.0, 'kg')").execute(&s.pool).await.expect("pr");
    q("INSERT INTO diet_plans (id, user_id, title, is_active, sort_order) VALUES (9301, 1, 'Cut', 1, 1)").execute(&s.pool).await.expect("dp1");
    q("INSERT INTO diet_plans (id, user_id, title, is_active, sort_order) VALUES (9302, 1, 'Bulk', 0, 2)").execute(&s.pool).await.expect("dp2");
    q("INSERT INTO pomodoro_sessions (id, user_id, start_time, duration_minutes, completed) VALUES (9301, 1, datetime(date('now'), '+10 hours'), 25, 1)").execute(&s.pool).await.expect("pomo");
    q("INSERT INTO micro_sessions (id, user_id, duration_mins, status, completed_at) VALUES (9301, 1, 15, 'done', datetime(date('now'), '+11 hours'))").execute(&s.pool).await.expect("micro");
    q("INSERT INTO institutions (id, name, short_name, description, is_active) VALUES (9301, 'State U', 'STU', 'd', 1)").execute(&s.pool).await.expect("inst");
    q("INSERT INTO curriculum_courses (id, institution_id, name, code, duration, is_active) VALUES (9301, 9301, 'BSc CS', 'BCS', 8, 1)").execute(&s.pool).await.expect("prog");
    // tasks/events/reminders for life-planner + quick-tasks + vault
    q("INSERT INTO tasks (id, user_id, title, status, due_date, priority_tag, subject_tag, project_id) VALUES (9301, 1, 'OverdueTask', 'Pending', date('now', '-2 days'), 'High', NULL, NULL)").execute(&s.pool).await.expect("task1");
    q("INSERT INTO events (id, user_id, title, time, date, is_completed) VALUES (9301, 1, 'TodayEvent', '13:00:00', date('now'), 0)").execute(&s.pool).await.expect("ev");
    q("INSERT INTO reminders (id, title, time, date, is_completed) VALUES (9301, 'TodayReminder', '09:00:00', date('now'), 0)").execute(&s.pool).await.expect("rem");
    q("INSERT INTO goals (id, user_id, title, quarter, year, is_completed) VALUES (9302, 1, 'Other goal', 'Q2', 2026, 1)").execute(&s.pool).await.expect("goal2");
}

fn today_str() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

#[tokio::test]
async fn characters_crud_and_xp() {
    let s = test_state().await;
    seed_all(&s).await;
    let (st, v) = call(s.clone(), Method::GET, "/api/characters/1", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["name"], "Hero");
    assert_eq!(v["xp"], 1900);
    assert_eq!(v["level"], 2);
    let (st, v) = call(s.clone(), Method::GET, "/api/characters/999999", None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    assert_eq!(v["detail"], "Character not found");
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/characters",
        Some(serde_json::json!({"user_id": 1, "name": "Alt"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["class_name"], "Wizard");
    assert_eq!(v["strength"], 5);
    assert_eq!(v["level"], 1);
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/characters",
        Some(serde_json::json!({"user_id": 1})),
    )
    .await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert_eq!(v["detail"][0]["type"], "missing");
    assert_eq!(v["detail"][0]["loc"][1], "name");
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/characters/1",
        Some(serde_json::json!({"xp": 1950})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["xp"], 1950);
    assert_eq!(v["name"], "Hero"); // partial keeps other fields
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/characters/999999",
        Some(serde_json::json!({"xp": 1})),
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/characters/1/xp",
        Some(serde_json::json!({"amount": 200})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["xp"], 2150);
    assert_eq!(v["level"], 3); // 2150//1000+1
                               // user wallet also credited: 2500 + 200
    let xp: (i64,) = sqlx::query_as("SELECT total_xp FROM users WHERE id = 1")
        .fetch_one(&s.pool)
        .await
        .expect("wallet");
    assert_eq!(xp.0, 2700);
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/characters/1/xp",
        Some(serde_json::json!({"amount": -5000})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["xp"], -2850);
    assert_eq!(v["level"], 3); // level never decreases
    let (st, v) = call(s.clone(), Method::GET, "/api/characters/1/stats", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["xp"], -2850);
}

#[tokio::test]
async fn quests_full_replace_and_complete() {
    let s = test_state().await;
    seed_all(&s).await;
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/quests?status=Not%20started&priority=High",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v.as_array().expect("arr").len(), 1);
    assert_eq!(v[0]["title"], "Slay Dragon");
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/quests",
        Some(serde_json::json!({"user_id": 1, "title": "Defaults"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["xp_reward"], 50);
    assert_eq!(v["status"], "Not started");
    assert_eq!(v["priority"], "Medium");
    assert_eq!(v["description"], serde_json::Value::Null);
    let (st, _) = call(
        s.clone(),
        Method::POST,
        "/api/quests",
        Some(serde_json::json!({"user_id": 1})),
    )
    .await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    // PUT is FULL replace via QuestCreate: omitted fields reset to defaults
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/quests/9301",
        Some(serde_json::json!({"user_id": 1, "title": "Slay Dragon II", "status": "In progress"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["xp_reward"], 50);
    assert_eq!(v["description"], serde_json::Value::Null);
    assert_eq!(v["due_date"], serde_json::Value::Null);
    assert_eq!(v["time_estimate"], serde_json::Value::Null);
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/quests/9301",
        Some(serde_json::json!({"title": "X"})),
    )
    .await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert_eq!(v["detail"][0]["loc"][1], "user_id");
    // complete credits char + user (xp_reward now 50 after full PUT) and streak++ (last done yesterday)
    let (st, v) = call(s.clone(), Method::POST, "/api/quests/9301/complete", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["status"], "Completed");
    let (xp, streak): (i64, i64) =
        sqlx::query_as("SELECT total_xp, current_streak FROM users WHERE id = 1")
            .fetch_one(&s.pool)
            .await
            .expect("wallet");
    assert_eq!(xp, 2550);
    assert_eq!(streak, 6); // 5 + 1, last completed yesterday
    let c_xp: (i64,) = sqlx::query_as("SELECT xp FROM characters WHERE user_id = 1")
        .fetch_one(&s.pool)
        .await
        .expect("char");
    assert_eq!(c_xp.0, 1950);
    let (st, _) = call(s.clone(), Method::POST, "/api/quests/999999/complete", None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    // quest tasks
    let (st, v) = call(s.clone(), Method::GET, "/api/quests/9301/tasks", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v[0]["title"], "Sharpen sword");
    assert_eq!(v[0]["completed"], false);
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/quest-tasks",
        Some(serde_json::json!({"quest_id": 9301, "title": "New subtask", "completed": true})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["completed"], true);
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/quest-tasks/9301",
        Some(serde_json::json!({"quest_id": 9301, "title": "Renamed subtask"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["completed"], false); // full replace: default false
    let (st, v) = call(s.clone(), Method::DELETE, "/api/quest-tasks/9301", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["ok"], true);
    let (st, _) = call(s.clone(), Method::DELETE, "/api/quests/999999", None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, v) = call(s.clone(), Method::DELETE, "/api/quests/9301", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["ok"], true);
}

#[tokio::test]
async fn daily_quests_seeds_when_empty() {
    let s = test_state().await;
    let (st, v) = call(s.clone(), Method::GET, "/api/daily-quests", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let arr = v.as_array().expect("arr");
    assert_eq!(arr.len(), 3);
    assert_eq!(arr[0]["title"], "Morning Review");
    assert_eq!(arr[0]["xp_reward"], 30);
    assert_eq!(arr[0]["category"], "Daily");
    assert_eq!(arr[0]["time_estimate"], 30);
    assert_eq!(arr[0]["due_date"], today_str());
    assert_eq!(arr[0]["user_id"], 1);
    // second call returns the same rows (no reseed)
    let (st, v2) = call(s.clone(), Method::GET, "/api/daily-quests", None).await;
    assert_eq!(st, StatusCode::OK, "{v2}");
    assert_eq!(v2.as_array().expect("arr").len(), 3);
    assert_eq!(v2[0]["id"], arr[0]["id"]);
}

#[tokio::test]
async fn missions_rewards_life_areas() {
    let s = test_state().await;
    seed_all(&s).await;
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/missions",
        Some(serde_json::json!({"user_id": 1, "title": "NewMission"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["xp_reward"], 100);
    assert_eq!(v["status"], "Not started");
    // PUT partial (exclude_unset)
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/missions/9301",
        Some(serde_json::json!({"status": "In progress"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["xp_reward"], 300);
    assert_eq!(v["title"], "Campaign");
    let (st, _) = call(
        s.clone(),
        Method::PUT,
        "/api/missions/999999",
        Some(serde_json::json!({"status": "X"})),
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    // linked quests: "9301, 9302, abc, 999999" -> only numeric existing ids, in DB scan order (id IN)
    let (st, v) = call(s.clone(), Method::GET, "/api/missions/9301/linked", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let ids: Vec<i64> = v
        .as_array()
        .expect("arr")
        .iter()
        .map(|x| x["id"].as_i64().unwrap())
        .collect();
    assert_eq!(ids, vec![9301, 9302]);
    let (st, _) = call(s.clone(), Method::GET, "/api/missions/999999/linked", None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    // mission complete credits wallet
    let (st, v) = call(s.clone(), Method::POST, "/api/missions/9301/complete", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["status"], "Completed");
    let xp: (i64,) = sqlx::query_as("SELECT total_xp FROM users WHERE id = 1")
        .fetch_one(&s.pool)
        .await
        .expect("wallet");
    assert_eq!(xp.0, 2800);
    // mission tasks: body mission_id ignored, path wins
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/missions/9301/tasks",
        Some(serde_json::json!({"mission_id": 999999, "title": "Path task", "sort_order": 3})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["mission_id"], 9301);
    assert_eq!(v["sort_order"], 3);
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/mission-tasks/9301",
        Some(serde_json::json!({"completed": true})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["completed"], true);
    assert_eq!(v["title"], "Step 1");
    // vault-tasks is Second Brain (Workstream C) — registered 501 stub
    let (st, _) = call(
        s.clone(),
        Method::GET,
        "/api/missions/9301/vault-tasks",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::NOT_IMPLEMENTED);

    // rewards
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/rewards",
        Some(serde_json::json!({"user_id": 1, "title": "Prize", "xp_cost": 50})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["is_available"], true);
    let (st, _) = call(
        s.clone(),
        Method::POST,
        "/api/rewards",
        Some(serde_json::json!({"user_id": 1, "title": "NoCost"})),
    )
    .await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    let (st, v) = call(s.clone(), Method::GET, "/api/rewards?available=true", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(v
        .as_array()
        .expect("arr")
        .iter()
        .all(|r| r["is_available"] == true));
    // claim: char xp for user 1 is 1900+300=2200 after mission complete -> ok path tested via cheap reward
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/rewards/9302/claim?user_id=1",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(v["detail"], "Reward already claimed");
    let (st, v) = call(s.clone(), Method::POST, "/api/rewards/9301/claim", None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert_eq!(v["detail"][0]["loc"][0], "query");
    assert_eq!(v["detail"][0]["loc"][1], "user_id");
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/rewards/9301/claim?user_id=999999",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND, "{v}");
    assert_eq!(v["detail"], "Character not found");
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/rewards/9301/claim?user_id=1",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["xp_cost"], 100);
    assert_eq!(v["xp_remaining"], 2100); // 2200-100
    assert!(v["claimed_at"].as_str().expect("ts").contains('T'));
    let (st, v) = call(s.clone(), Method::GET, "/api/rewards/claimed", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let ids: Vec<i64> = v
        .as_array()
        .expect("arr")
        .iter()
        .map(|x| x["id"].as_i64().unwrap())
        .collect();
    assert!(ids.contains(&9301) && ids.contains(&9302));
    // unaffordable: create expensive reward
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/rewards",
        Some(serde_json::json!({"user_id": 1, "title": "Pricey", "xp_cost": 99999})),
    )
    .await;
    let rid = v["id"].as_i64().unwrap();
    let (st, v) = call(
        s.clone(),
        Method::POST,
        &format!("/api/rewards/{rid}/claim?user_id=1"),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(v["detail"], "Not enough XP. Need 99999, have 2100");

    // life areas
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/life-areas",
        Some(serde_json::json!({"user_id": 1, "name": "Study"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["satisfaction_score"], 5);
    assert_eq!(v["status"], "In progress");
    assert_eq!(v["progress_percent"], 0.0);
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/life-areas/9301",
        Some(serde_json::json!({"progress_percent": 55.5})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["progress_percent"], 55.5);
    assert_eq!(v["name"], "Health");
    let (st, v) = call(s.clone(), Method::GET, "/api/life-areas/9301/goals", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let titles: Vec<String> = v
        .as_array()
        .expect("arr")
        .iter()
        .map(|g| g["title"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(titles, vec!["Health goal".to_string()]); // title contains area name (case-insensitive)
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/life-areas/9301/complete",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["status"], "Completed");
    assert_eq!(v["progress_percent"], 100.0);
}

#[tokio::test]
async fn braindumps_study_plans() {
    let s = test_state().await;
    seed_all(&s).await;
    let (st, v) = call(s.clone(), Method::GET, "/api/braindumps/", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["content"], serde_json::Value::Null);
    assert_eq!(v["linked_document_id"], serde_json::Value::Null);
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/braindumps/",
        Some(serde_json::json!({"content": "hello dump"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["content"], "hello dump");
    assert_eq!(v["user_id"], 1);
    assert!(v["linked_document_id"].as_i64().is_some(), "{v}");
    // draft document side effect: status draft, title = content[:80]
    let (title, status): (String, String) = sqlx::query_as(
        "SELECT title, status FROM kb_documents WHERE status = 'draft' ORDER BY id LIMIT 1",
    )
    .fetch_one(&s.pool)
    .await
    .expect("draft");
    assert_eq!(title, "hello dump");
    assert_eq!(status, "draft");
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/braindumps/",
        Some(serde_json::json!({"content": ""})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["content"], "");
    assert_eq!(v["linked_document_id"], serde_json::Value::Null);
    let (st, v) = call(s.clone(), Method::GET, "/api/braindumps/", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["content"], "");
    assert!(v["linked_document_id"].as_i64().is_some());

    // study plans
    let (st, v) = call(s.clone(), Method::GET, "/api/study-plans", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v[0]["subject"], "Math"); // id DESC order, 9301 first
    assert_eq!(v[0]["weeks"][0]["topic"], "Algebra");
    let (st, _) = call(s.clone(), Method::GET, "/api/study-plans/999999", None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, v) = call(s.clone(), Method::POST, "/api/study-plans", Some(serde_json::json!({"subject": "Physics", "exam_date": "2027-02-01", "weeks": [{"week": 1, "topic": "Optics", "tasks": ["a"]}, {"week": 2, "topic": "Waves"}]}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["weeks"][1]["tasks"], serde_json::json!([])); // default []
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/study-plans",
        Some(serde_json::json!({})),
    )
    .await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert_eq!(v["detail"][0]["loc"][1], "subject");
    let (st, v) = call(s.clone(), Method::DELETE, "/api/study-plans/9301", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["ok"], true);
}

#[tokio::test]
async fn mood_and_sleep() {
    let s = test_state().await;
    seed_all(&s).await;
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/mood",
        Some(serde_json::json!({"mood": "Relaxed", "energy": 4, "note": "ok"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["mood"], "relaxed"); // normalized
    assert!(v["logged_at"].as_str().expect("ts").contains('T'));
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/mood",
        Some(serde_json::json!({"mood": "angry"})),
    )
    .await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert_eq!(v["detail"][0]["type"], "value_error");
    assert_eq!(v["detail"][0]["loc"][1], "mood");
    assert_eq!(
        v["detail"][0]["msg"],
        "Value error, mood must be one of stressed, focused, relaxed"
    );
    assert_eq!(v["detail"][0]["input"], "angry");
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/mood",
        Some(serde_json::json!({"mood": "focused", "energy": 9})),
    )
    .await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert_eq!(v["detail"][0]["type"], "less_than_equal");
    assert_eq!(v["detail"][0]["ctx"]["le"], 5);
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/mood",
        Some(serde_json::json!({"mood": "focused", "energy": 0})),
    )
    .await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert_eq!(v["detail"][0]["type"], "greater_than_equal");
    assert_eq!(v["detail"][0]["ctx"]["ge"], 1);
    let (st, v) = call(s.clone(), Method::GET, "/api/mood?limit=2", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v.as_array().expect("arr").len(), 2);
    // DESC by logged_at (Python order_by logged_at.desc()): newest first.
    // The just-created row (9304, now) vs the +10h seed (9302) — whichever
    // clock wins, both must be in the top 2 and 9301 (+9h) third.
    let ids: Vec<i64> = v
        .as_array()
        .expect("arr")
        .iter()
        .map(|m| m["id"].as_i64().unwrap())
        .collect();
    assert_eq!(ids.len(), 2);
    assert!(ids.contains(&9304) && ids.contains(&9302));
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/mood/session-params?mood=Stressed",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["mood"], "stressed");
    assert_eq!(v["focus_minutes"], 20);
    assert_eq!(v["difficulty"], "Easy");
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/mood/session-params?mood=unknown",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["focus_minutes"], 50);
    assert_eq!(v["difficulty"], "Challenging");
    // analytics: 3 seeded + 1 created (relaxed 4) => total 4, energies 4,2,5,4 avg 3.75
    let (st, v) = call(s.clone(), Method::GET, "/api/mood/analytics", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["total_entries"], 4);
    assert_eq!(v["avg_energy"], 3.75);
    assert_eq!(v["dominant_mood"], "focused");
    assert_eq!(v["distribution"][0]["mood"], "stressed");
    assert_eq!(v["distribution"][0]["count"], 1);
    let (st, v) = call(s.clone(), Method::GET, "/api/mood/weekly?days=3", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["days"].as_array().expect("arr").len(), 3);
    assert_eq!(v["days"][2]["date"], today_str());
    let (st, v) = call(s.clone(), Method::GET, "/api/mood/insights?days=2", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v.as_array().expect("arr").len(), 2);
    assert_eq!(v[1]["daily_log_focus_minutes"], serde_json::Value::Null); // no daily log seeded
    let (st, v) = call(s.clone(), Method::DELETE, "/api/mood/9301", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["ok"], true);
    let (st, _) = call(s.clone(), Method::DELETE, "/api/mood/999999", None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // sleep
    let (st, v) = call(s.clone(), Method::POST, "/api/sleep", Some(serde_json::json!({"date": today_str(), "bedtime": "23:15", "wake_time": "7:05", "quality": 5}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["wake_time"], "07:05");
    assert_eq!(v["bedtime"], "23:15");
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/sleep",
        Some(serde_json::json!({"date": today_str(), "bedtime": "22:00", "wake_time": "06:00"})),
    )
    .await;
    assert_eq!(st, StatusCode::CONFLICT, "{v}");
    assert_eq!(v["detail"], "A sleep log already exists for this date");
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/sleep",
        Some(serde_json::json!({"date": "2026-01-01", "bedtime": "25:00", "wake_time": "07:00"})),
    )
    .await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert_eq!(
        v["detail"][0]["msg"],
        "Value error, time must be in HH:MM 24h format"
    );
    // list DESC by date
    let (st, v) = call(s.clone(), Method::GET, "/api/sleep", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v[0]["date"], today_str());
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/sleep/9301",
        Some(serde_json::json!({"quality": 2})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["quality"], 2);
    assert_eq!(v["bedtime"], "23:00");
    // analytics over 9301 (8.0h), 9302 (7.0h), today (7h50m=7.83): avg round2 of hours_between values
    let (st, v) = call(s.clone(), Method::GET, "/api/sleep/analytics", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["nights_logged"], 3);
    assert_eq!(v["target_hours"], 8.0);
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/sleep/recommendations?wake_time=06:30",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["recommended_bedtime"], "22:30");
    assert_eq!(v["wake_time"], "06:30");
    assert_eq!(v["tips"].as_array().expect("arr").len(), 3);
    let (st, v) = call(s.clone(), Method::GET, "/api/sleep/summary", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["target_hours"], 8.0);
    assert_eq!(v["week"].as_array().expect("arr").len(), 7);
    assert_eq!(v["last_night"]["date"], today_str());
    let (st, v) = call(s.clone(), Method::DELETE, "/api/sleep/9302", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["ok"], true);
}

#[tokio::test]
async fn flashcards_fsrs() {
    let s = test_state().await;
    seed_all(&s).await;
    let (st, v) = call(s.clone(), Method::GET, "/api/flashcard-decks", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v[0]["name"], "Bio Deck");
    assert_eq!(v[0]["card_count"], 2);
    assert!(v[0].get("cards").is_none()); // summary shape has no cards key
    let (st, v) = call(s.clone(), Method::GET, "/api/flashcard-decks/9301", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["cards"].as_array().expect("arr").len(), 2);
    assert_eq!(v["cards"][0]["front"], "Q1");
    let (st, _) = call(
        s.clone(),
        Method::GET,
        "/api/flashcard-decks/999999/cards",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/flashcard-decks",
        Some(serde_json::json!({"name": "New Deck"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["cards"], serde_json::json!([]));
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/flashcard-decks/9301/cards",
        Some(serde_json::json!({"front": "Q3", "back": "A3"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["difficulty"], "basic");
    assert_eq!(v["next_review"], serde_json::Value::Null);
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/flashcard-decks/9301/cards/9301",
        Some(serde_json::json!({"front": "Q1b"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["front"], "Q1b");
    assert_eq!(v["back"], "A1"); // partial
                                 // FSRS: new card + Good(grade3) -> stability = w[2] = 2.3065, difficulty 2.1181, state Review(2), interval 2
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/flashcard-decks/9301/cards/9301/review",
        Some(serde_json::json!({"grade": 3})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let sc = &v["schedule"];
    assert_eq!(v["ok"], true);
    assert_eq!(sc["card_id"], 9301);
    assert_eq!(sc["state"], 2);
    assert_eq!(sc["stability"], 2.3065);
    assert_eq!(sc["fsrs_difficulty"], 2.1181);
    assert_eq!(sc["interval_days"], 2);
    assert_eq!(sc["reps"], 1);
    assert_eq!(sc["lapses"], 0);
    assert_eq!(sc["streak"], 3);
    // again on the now-Review card (last_review still None in Python rehydration) -> R=0 forget path
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/flashcard-decks/9301/cards/9301/review",
        Some(serde_json::json!({"grade": 0})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let sc = &v["schedule"];
    assert_eq!(sc["state"], 2);
    assert_eq!(sc["stability"], 2.1952);
    assert_eq!(sc["fsrs_difficulty"], 7.3945);
    assert_eq!(sc["lapses"], 1);
    assert_eq!(sc["streak"], 0);
    assert_eq!(sc["reps"], 1);
    // reviewed card (stability 5, difficulty 5) + Easy(grade5) -> recall path == golden 344.9708 / 3.3145
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/flashcard-decks/9301/cards/9302/review",
        Some(serde_json::json!({"grade": 5})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let sc = &v["schedule"];
    assert_eq!(sc["stability"], 344.9708);
    assert_eq!(sc["fsrs_difficulty"], 3.3145);
    assert_eq!(sc["interval_days"], 345);
    assert_eq!(sc["reps"], 2);
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/flashcard-decks/9301/cards/9301/review",
        Some(serde_json::json!({"grade": 9})),
    )
    .await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert_eq!(v["detail"][0]["type"], "less_than_equal");
    assert_eq!(v["detail"][0]["ctx"]["le"], 5);
    // due: Q3 (never reviewed, null state) + Q1 (due in future? after Again interval 2d -> not due) -> only 9303
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/flashcard-decks/due?deck_id=9301",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let ids: Vec<i64> = v["items"]
        .as_array()
        .expect("arr")
        .iter()
        .map(|c| c["id"].as_i64().unwrap())
        .collect();
    assert_eq!(ids, vec![9303]);
    assert_eq!(v["count"], 1);
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/flashcard-decks/due-counts",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["counts"]["9301"], 1);
    let (st, v) = call(
        s.clone(),
        Method::DELETE,
        "/api/flashcard-decks/9301/cards/9301",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["ok"], true);
}

#[tokio::test]
async fn fitness_endpoints() {
    let s = test_state().await;
    seed_all(&s).await;
    let (st, v) = call(s.clone(), Method::GET, "/api/workouts", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v[0]["type"], "Push"); // date DESC (only one row)
    let (st, v) = call(s.clone(), Method::POST, "/api/workouts", Some(serde_json::json!({"user_id": 1, "date": today_str(), "type": "Legs", "duration_minutes": 45, "calories": 200}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["type"], "Legs");
    let (st, _) = call(
        s.clone(),
        Method::POST,
        "/api/workouts",
        Some(serde_json::json!({"date": today_str(), "type": "X", "duration_minutes": 1})),
    )
    .await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY); // user_id required
    let (st, v) = call(s.clone(), Method::DELETE, "/api/workouts/9301", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["ok"], true);
    // fitness goals full PUT
    let (st, v) = call(s.clone(), Method::POST, "/api/fitness-goals", Some(serde_json::json!({"user_id": 1, "name": "Run 5k", "target": 5.0, "current": 1.5, "unit": "km"}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let gid = v["id"].as_i64().unwrap();
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        &format!("/api/fitness-goals/{gid}"),
        Some(serde_json::json!({"user_id": 1, "name": "Run 10k", "target": 10.0})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["current"], 0.0);
    assert_eq!(v["unit"], serde_json::Value::Null); // full replace resets
                                                    // exercises
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/exercises",
        Some(serde_json::json!({"name": "Squat", "muscle_group_id": 9301})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["user_id"], 1);
    assert_eq!(v["sets"], 3);
    assert_eq!(v["reps"], 10);
    assert_eq!(v["weight"], 0.0);
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/exercises?muscle_group_id=9301",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v.as_array().expect("arr").len(), 2); // seed + new
    let (st, v) = call(s.clone(), Method::PUT, "/api/exercises/9301", Some(serde_json::json!({"user_id": 1, "name": "Bench Press", "muscle_group_id": null, "sets": 5, "reps": 5, "weight": 80.0}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["muscle_group_id"], serde_json::Value::Null);
    let (st, _) = call(
        s.clone(),
        Method::GET,
        "/api/muscle-groups/999999/exercises",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/muscle-groups",
        Some(serde_json::json!({"name": "Legs"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["body_part"], "Upper");
    assert_eq!(v["user_id"], 1);
    // workout splits
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/workout-splits?week_number=1",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v.as_array().expect("arr").len(), 2);
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/workout-splits",
        Some(serde_json::json!({"day_of_week": 2, "split_name": "LEGS", "week_number": 2})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["user_id"], 1);
    assert_eq!(v["exercise_list"], serde_json::Value::Null);
    // expenses
    let (st, v) = call(s.clone(), Method::GET, "/api/expenses/summary", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["total"], 25.5);
    assert_eq!(v["by_category"]["Supplement"], 25.5);
    assert_eq!(v["by_category"]["Gym"], 0.0);
    let (st, v) = call(s.clone(), Method::GET, "/api/personal-records", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v[0]["exercise_name"], "Bench");
    // diet plans active switching
    let (st, v) = call(s.clone(), Method::GET, "/api/diet-plans/active", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["title"], "Cut");
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/diet-plans",
        Some(serde_json::json!({"title": "NewActive", "is_active": true, "sort_order": 3})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["is_active"], true);
    let (st, v) = call(s.clone(), Method::GET, "/api/diet-plans/active", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["title"], "NewActive");
    let (st, v) = call(s.clone(), Method::GET, "/api/diet-plans", None).await;
    let cut = v
        .as_array()
        .expect("arr")
        .iter()
        .find(|p| p["title"] == "Cut")
        .expect("cut");
    assert_eq!(cut["is_active"], false); // deactivated by create
                                         // weight goal
    let (st, v) = call(s.clone(), Method::GET, "/api/users/1/weight-goal", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["initial"], 80.0);
    assert_eq!(v["current"], 75.0);
    assert_eq!(v["target"], 70.0);
    assert_eq!(v["percent"], 50.0);
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/users/1/weight-goal",
        Some(serde_json::json!({"current_weight": 72.5})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["percent"], 75.0);
    let (st, _) = call(
        s.clone(),
        Method::GET,
        "/api/users/999999/weight-goal",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, v) = call(s.clone(), Method::GET, "/api/users/1/membership", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["membership_status"], "Active");
    assert_eq!(v["days_to_payment"], 10);
    assert!(v["next_payment_date"].as_str().expect("d").len() == 10);
    // week actuals
    let (st, v) = call(s.clone(), Method::GET, "/api/fitness/week-actuals", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["days"].as_array().expect("arr").len(), 6);
    // today is Sunday 2026-12-13 in fixtures; in-test weekday varies — assert structure only
    assert!(v["days"][0]["day"] == "Mon");
    let logged: Vec<bool> = v["days"]
        .as_array()
        .expect("arr")
        .iter()
        .map(|d| d["logged"].as_bool().unwrap())
        .collect();
    // Python overlays only Mon-Sat of the Monday-anchored week; the seeded
    // workout is "today" — on a Sunday run it falls outside the overlay
    // (golden fitness_week_actuals: all logged=false when run on Sunday).
    // Weekday-independent invariant: exactly one day is logged iff today
    // is Mon-Sat, and its date is today.
    let today = chrono::Local::now().date_naive();
    let dow = chrono::Datelike::weekday(&today).num_days_from_monday();
    if dow < 6 {
        assert_eq!(
            logged.iter().filter(|b| **b).count(),
            1,
            "{logged:?} on dow={dow}"
        );
        let hit = v["days"]
            .as_array()
            .unwrap()
            .iter()
            .find(|d| d["logged"] == true)
            .unwrap();
        assert_eq!(hit["date"], today_str());
    } else {
        assert!(
            logged.iter().all(|b| !*b),
            "Sunday: today outside Mon-Sat overlay, {logged:?}"
        );
    }
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/fitness/week-actuals?week_start=not-a-date",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(v["detail"], "week_start must be an ISO date (YYYY-MM-DD)");
    // fitness hub summary
    let (st, v) = call(s.clone(), Method::GET, "/api/fitness-hub/summary", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["weight_goal"]["percent"], 75.0); // after PUT above
    assert_eq!(v["pr_tracker"][0]["percent"], 60.0);
    assert_eq!(v["weekly_split"]["1"][0]["split_name"], "PUSH");
    assert_eq!(
        v["weekly_split"]["1"][0]["exercises"],
        serde_json::json!(["Bench"])
    );
    assert_eq!(
        v["weekly_split"]["1"][1]["exercises"],
        serde_json::json!([])
    ); // 'not json' -> []
    assert_eq!(v["weekly_split"]["1"][2]["split_name"], "REST");
    // Python orders by (sort_order, id): Legs (sort 0, created above) first,
    // Chest (sort 1) second. Assert by name.
    let chest = v["muscle_groups"]
        .as_array()
        .unwrap()
        .iter()
        .find(|g| g["name"] == "Chest")
        .expect("chest");
    assert_eq!(chest["exercise_count"], 1);
    // spec habits: "Workout" exists
    let spec = v["spec_habits"].as_array().expect("arr");
    assert!(spec.iter().any(|h| h["name"] == "Workout"));
    let w = spec.iter().find(|h| h["name"] == "Workout").expect("w");
    assert_eq!(w["heatmap_7x7"].as_array().expect("arr").len(), 49);
    assert_eq!(w["days_completed"], 2); // today + yesterday logs
}

#[tokio::test]
async fn analytics_leaderboard_planner_quest_centre_vault() {
    let s = test_state().await;
    seed_all(&s).await;
    let (st, v) = call(s.clone(), Method::GET, "/api/analytics/summary", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["total_focus_minutes"], 40); // 25 pomo + 15 micro
    assert_eq!(v["weekly_focus_minutes"], 40);
    assert_eq!(v["total_assignments"], 0);
    assert_eq!(v["completion_rate"], 0.0);
    assert_eq!(v["total_xp"], 2500);
    assert_eq!(v["level"], 3);
    assert_eq!(v["gpa"], serde_json::Value::Null);
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/analytics/weekly-focus?weeks=2",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v.as_array().expect("arr").len(), 2);
    assert_eq!(v[1]["minutes"], 40);
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/analytics/heatmap?weeks=1",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v.as_array().expect("arr").len(), 7);
    assert_eq!(v[6]["date"], today_str());
    assert_eq!(v[6]["minutes"], 40);
    let (st, v) = call(s.clone(), Method::GET, "/api/leaderboard", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["items"][0]["rank"], 1);
    assert_eq!(v["items"][0]["name"], "Owner");
    assert_eq!(v["items"][0]["avatar_class"], "Mage"); // char class wins over user avatar_class
    assert_eq!(v["items"][0]["level"], 2);
    assert_eq!(v["me"]["total_users"], 1);
    assert_eq!(v["me"]["percentile"], 100.0);
    let (st, v) = call(s.clone(), Method::GET, "/api/leaderboard?limit=500", None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert_eq!(v["detail"][0]["loc"][0], "query");
    assert_eq!(v["detail"][0]["input"], "500");
    // life planner
    let (st, v) = call(s.clone(), Method::GET, "/api/life-planner/summary", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["current_streak"], 2);
    assert_eq!(v["longest_streak"], 2);
    assert_eq!(v["tasks_due_today"], 0);
    assert_eq!(v["habits_active"], 1);
    assert_eq!(v["goals_active"], 1);
    assert_eq!(v["daily_log_today"]["time_focused"], 0);
    assert_eq!(v["daily_log_today"]["status"], "active");
    assert_eq!(v["life_area_progress"][0]["name"], "Health");
    let (st, v) = call(s.clone(), Method::GET, "/api/quick-tasks", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let arr = v.as_array().expect("arr");
    assert_eq!(arr[0]["type"], "reminder"); // 09:00 sorts first
    assert_eq!(arr[0]["time"], "09:00:00");
    assert!(arr
        .iter()
        .any(|i| i["type"] == "event" && i["title"] == "TodayEvent"));
    assert!(arr
        .iter()
        .any(|i| i["type"] == "task" && i["title"] == "OverdueTask"));
    // quest centre
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/quest-centre/status-window",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["character"]["name"], "Hero");
    assert_eq!(v["xp_to_next"], 100); // 1000 - 1900%1000
    assert!(v["today_tasks"]
        .as_array()
        .expect("arr")
        .iter()
        .any(|t| t["id"] == 9301));
    let (st, v) = call(s.clone(), Method::GET, "/api/quest-centre/progress", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    for k in ["year", "month", "week", "day"] {
        assert!(v[k].as_i64().is_some(), "{k}");
    }
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/quest-centre/priority-window",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(v["High"]
        .as_array()
        .expect("arr")
        .iter()
        .any(|i| i["title"] == "Slay Dragon" && i["kind"] == "quest"));
    assert!(v["High"]
        .as_array()
        .expect("arr")
        .iter()
        .any(|i| i["title"] == "OverdueTask" && i["kind"] == "task"));
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/quest-centre/quick-actions",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["actions"].as_array().expect("arr").len(), 4);
    assert_eq!(v["actions"][0]["route"], "/quests");
    let (st, v) = call(s.clone(), Method::GET, "/api/quest-centre/life-areas", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v[0]["name"], "Health");
    assert!(v[0]["complete_in_days"].is_number());
    let (st, v) = call(s.clone(), Method::GET, "/api/quest-centre/calendar", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(v["quests_by_date"]
        .as_array()
        .expect("arr")
        .iter()
        .any(|d| d["date"] == today_str()));
    assert!(v["schedule_events"].is_array());
    let (st, v) = call(s.clone(), Method::GET, "/api/quest-centre/board", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["quests"]["total"], 2);
    assert_eq!(v["quests"]["completed"], 1);
    assert_eq!(v["quests"]["open"], 1);
    assert_eq!(v["quests"]["done_statuses"], "Completed, Done");
    assert_eq!(v["characters"]["total_xp"], 1900);
    assert_eq!(v["characters"]["level"], 2);
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/quest-centre/gamification",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["total_xp"], 2500);
    assert_eq!(v["current_level"], 3);
    let (st, _) = call(
        s.clone(),
        Method::GET,
        "/api/quest-centre/gamification?user_id=999999",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    // vault
    let (st, v) = call(s.clone(), Method::GET, "/api/vault/summary", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["overdue_tasks"], 1);
    assert_eq!(v["completed_today"], 1);
    assert_eq!(v["total_habits"], 1);
    assert_eq!(v["active_habits"], 1);
    assert_eq!(v["current_week_streaks"][0]["habit"], "Workout");
    let (st, v) = call(s.clone(), Method::GET, "/api/vault/tasks?tab=today", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v.as_array().expect("arr").len(), 0);
    let (st, v) = call(s.clone(), Method::GET, "/api/vault/tasks?tab=inbox", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let (st, v) = call(s.clone(), Method::GET, "/api/vault/calendar", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["days"].as_array().expect("arr").len(), 7);
    let (st, v) = call(s.clone(), Method::GET, "/api/vault/database", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["users"], 1);
    assert_eq!(v["habits"], 1);
    assert_eq!(v["goals"], 2);
    assert_eq!(v["logs"], 2);
}

#[tokio::test]
async fn profile_and_auth_shim() {
    let s = test_state().await;
    seed_all(&s).await;
    let (st, v) = call(s.clone(), Method::GET, "/api/profile", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["user"]["name"], "Owner");
    assert_eq!(v["user"]["total_xp"], 2500);
    assert!(v["user"].get("password_hash").is_none());
    assert!(v["user"].get("prefs_json").is_none());
    // PUT excludes None (explicit null does NOT clear)
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/profile",
        Some(serde_json::json!({"name": "Owner Renamed", "current_weight": null})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["user"]["name"], "Owner Renamed");
    assert_eq!(v["user"]["current_weight"], 75.0);
    let (st, v) = call(s.clone(), Method::GET, "/api/profile/prefs", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["prefs"], serde_json::json!({}));
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/profile/prefs",
        Some(serde_json::json!({"ai_model": "x"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["prefs"]["ai_model"], "x");
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/profile/prefs",
        Some(serde_json::json!({"theme": "dark"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["prefs"]["ai_model"], "x");
    assert_eq!(v["prefs"]["theme"], "dark"); // merged
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/profile/enrollment",
        Some(serde_json::json!({"institution_id": 9301, "program_id": 9301})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["user"]["institution_id"], 9301);
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/profile/enrollment",
        Some(serde_json::json!({"institution_id": 999999, "program_id": 9301})),
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND, "{v}");
    assert_eq!(v["detail"], "Institution 999999 not found or not active");
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/profile/enrollment",
        Some(serde_json::json!({"institution_id": 9301, "program_id": 999999})),
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND, "{v}");
    assert_eq!(
        v["detail"],
        "Program 999999 not found, not active, or does not belong to institution 9301"
    );

    // auth shim
    let (st, v) = call(s.clone(), Method::GET, "/api/auth/me", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["user"]["name"], "Owner Renamed");
    let (st, v) = call(s.clone(), Method::POST, "/api/auth/logout", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["ok"], true);
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/auth/login",
        Some(serde_json::json!({})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(v["token"].as_str().expect("tok").contains('.'));
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/auth/login",
        Some(serde_json::json!({"identifier": "x"})),
    )
    .await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert_eq!(v["detail"], "Invalid login payload");
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/auth/login",
        Some(serde_json::json!({"identifier": "nobody", "password": "wrong"})),
    )
    .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED, "{v}");
    assert_eq!(v["detail"], "Invalid credentials");
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/auth/signup",
        Some(serde_json::json!({"name": "Teach", "password": "pw123456", "role": "teacher"})),
    )
    .await;
    assert_eq!(st, StatusCode::FORBIDDEN, "{v}");
    assert_eq!(v["detail"], "Teacher secret required");
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/auth/signup",
        Some(serde_json::json!({"name": "Newbie", "username": "newbie1", "password": "pw123456"})),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED, "{v}");
    assert_eq!(v["user"]["username"], "newbie1");
    assert!(v["token"].as_str().expect("tok").contains('.'));
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/auth/signup",
        Some(serde_json::json!({"name": "Dup", "username": "newbie1", "password": "pw123456"})),
    )
    .await;
    assert_eq!(st, StatusCode::CONFLICT, "{v}");
    assert_eq!(v["detail"], "Username or email already registered");
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/auth/login",
        Some(serde_json::json!({"identifier": "newbie1", "password": "pw123456"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["user"]["username"], "newbie1");
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/auth/enrollment",
        Some(serde_json::json!({"institution_id": 9301, "program_id": 9301})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    // uploads are NEEDS-FILES: registered 501 stubs (see DOMAIN report)
    let (st, _) = call(s.clone(), Method::GET, "/api/uploads", None).await;
    assert_eq!(st, StatusCode::NOT_IMPLEMENTED);
}

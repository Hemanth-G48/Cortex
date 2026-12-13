//! Phase final-2 WB2 tests (assignments/exams/grades/weights/curriculum/enrollment).
//! Golden: docs/rust_migration_final/fixtures/python_golden_final2.json (51 cases).
//! Assertions are literal Python values captured from the incumbent (capture_final2.py).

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
    let dir = std::env::temp_dir().join(format!("cortex-f2-{}-{tag}", std::process::id()));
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

async fn seed_all(s: &AppState) {
    sqlx::query("INSERT INTO courses (id, title, user_id, credits) VALUES (9301, 'CS101', 1, 4)")
        .execute(&s.pool)
        .await
        .expect("course");
    sqlx::query("INSERT INTO assignments (id, title, course_id, due_date, status, type, time_estimate) VALUES (9301, 'HW1', 9301, '2026-12-20', 'Completed', 'Homework', 60)")
        .execute(&s.pool).await.expect("a1");
    sqlx::query("INSERT INTO assignments (id, title, course_id, due_date, status, type) VALUES (9302, 'HW2', 9301, '2026-12-22', 'In progress', 'Quiz')")
        .execute(&s.pool).await.expect("a2");
    sqlx::query("INSERT INTO exams (id, title, course_id, date, status) VALUES (9301, 'Midterm', 9301, '2026-12-25', 'Not started')")
        .execute(&s.pool).await.expect("exam");
    sqlx::query("INSERT INTO course_weights (id, course_id, name, weight) VALUES (9301, 9301, 'Homework', 40)")
        .execute(&s.pool).await.expect("w1");
    sqlx::query(
        "INSERT INTO course_weights (id, course_id, name, weight) VALUES (9302, 9301, 'Exam', 60)",
    )
    .execute(&s.pool)
    .await
    .expect("w2");
    sqlx::query("INSERT INTO grades (id, course_id, title, points_earned, points_possible, category_id) VALUES (9301, 9301, 'A1', 18, 20, 9301)")
        .execute(&s.pool).await.expect("g1");
    sqlx::query("INSERT INTO grades (id, course_id, title, points_earned, points_possible) VALUES (9302, 9301, 'A2', 9, 10)")
        .execute(&s.pool).await.expect("g2");
    sqlx::query("INSERT INTO institutions (id, name, short_name, description, is_active) VALUES (9301, 'State U', 'STU', 'd', 1)")
        .execute(&s.pool).await.expect("inst");
    sqlx::query("INSERT INTO curriculum_courses (id, institution_id, name, code, duration, is_active) VALUES (9301, 9301, 'BSc CS', 'BCS', 8, 1)")
        .execute(&s.pool).await.expect("prog");
    sqlx::query("INSERT INTO curriculum_subjects (id, program_id, name, code, semester, semester_label, credits) VALUES (9301, 9301, 'Algebra', 'M101', 1, 'Fall 2026', 4)")
        .execute(&s.pool).await.expect("sub1");
    sqlx::query("INSERT INTO curriculum_subjects (id, program_id, name, code, semester, semester_label, credits) VALUES (9302, 9301, 'Calculus', 'M102', NULL, '  ', 3)")
        .execute(&s.pool).await.expect("sub2");
    sqlx::query("INSERT INTO curriculum_units (id, subject_id, unit_number, name, is_active) VALUES (9301, 9301, 1, 'Intro', 1)")
        .execute(&s.pool).await.expect("u1");
    sqlx::query("INSERT INTO curriculum_units (id, subject_id, unit_number, name, is_active) VALUES (9302, 9301, 2, 'Limits', 1)")
        .execute(&s.pool).await.expect("u2");
}

#[tokio::test]
async fn assignments_crud_status_complete() {
    let s = test_state().await;
    seed_all(&s).await;
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/assignments?course_id=9301",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v.as_array().expect("arr").len(), 2);
    assert_eq!(v[0]["title"], "HW1");
    assert_eq!(v[0]["due_date"], "2026-12-20");
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/courses/9301/assignments",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v.as_array().expect("arr").len(), 2);
    // Create: defaults status Not started, type from body.
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/assignments",
        Some(serde_json::json!({"title":"NewHW","due_date":"2026-12-13","course_id":9301,"type":"Project","time_estimate":90})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["status"], "Not started");
    assert_eq!(v["type"], "Project");
    assert_eq!(v["description"], serde_json::Value::Null);
    // Missing due_date → 422 missing (literal Python entry).
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/assignments",
        Some(serde_json::json!({"title":"X"})),
    )
    .await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert_eq!(v["detail"][0]["type"], "missing");
    assert_eq!(
        v["detail"][0]["loc"],
        serde_json::json!(["body", "due_date"])
    );
    // PUT full replace: omitted course_id → null (Python model_dump() semantics).
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/assignments/9302",
        Some(serde_json::json!({"title":"HW2b","due_date":"2026-12-13","status":"Completed"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["course_id"], serde_json::Value::Null);
    assert_eq!(v["type"], "Homework");
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/assignments/999999",
        Some(serde_json::json!({"title":"X","due_date":"2026-12-13"})),
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND, "{v}");
    assert_eq!(v["detail"], "Assignment not found");
    // Status endpoint: valid + invalid (400 detail object, literal).
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/assignments/9302/status",
        Some(serde_json::json!({"status":"In progress"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["status"], "In progress");
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/assignments/9302/status",
        Some(serde_json::json!({"status":"Nope"})),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(v["detail"], serde_json::json!({"error": "Invalid status"}));
    // Complete + delete + delete-missing.
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/assignments/9302/complete",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["status"], "Completed");
    let (st, v) = call(s.clone(), Method::DELETE, "/api/assignments/9301", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["ok"], true);
    let (st, v) = call(s.clone(), Method::DELETE, "/api/assignments/999999", None).await;
    assert_eq!(st, StatusCode::NOT_FOUND, "{v}");
    assert_eq!(v["detail"], "Assignment not found");
}

#[tokio::test]
async fn assignment_analytics_shape() {
    let s = test_state().await;
    seed_all(&s).await;
    let (st, v) = call(s.clone(), Method::GET, "/api/assignments/analytics", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    // Seeded course 9301: 2 total, 1 done (before mutations in other tests).
    let row = v["per_course"]
        .as_array()
        .expect("pc")
        .iter()
        .find(|r| r["course_id"] == 9301)
        .expect("row9301");
    assert_eq!(row["course_title"], "CS101");
    assert_eq!(row["total"], 2);
    assert_eq!(row["done"], 1);
    assert_eq!(row["done_ratio"], 0.5);
    assert!(v["overall"]["total"].as_i64().unwrap() >= 2);
}

#[tokio::test]
async fn exams_crud() {
    let s = test_state().await;
    seed_all(&s).await;
    let (st, v) = call(s.clone(), Method::GET, "/api/courses/9301/exams", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v.as_array().expect("arr").len(), 1);
    assert_eq!(v[0]["date"], "2026-12-25");
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/exams",
        Some(serde_json::json!({"title":"Final","course_id":9301,"date":"2026-12-13"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["status"], "Not started");
    let (st, v) = call(s.clone(), Method::DELETE, "/api/exams/9301", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["ok"], true);
    let (st, v) = call(s.clone(), Method::DELETE, "/api/exams/999999", None).await;
    assert_eq!(st, StatusCode::NOT_FOUND, "{v}");
    assert_eq!(v["detail"], "Exam not found");
}

#[tokio::test]
async fn grades_weights_calculate_gpa_needed() {
    let s = test_state().await;
    seed_all(&s).await;
    // Create grade (category 9302 = Exam weight 60).
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/grades",
        Some(serde_json::json!({"course_id":9301,"title":"A3","points_earned":7,"points_possible":10,"category_id":9302})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["points_earned"], 7.0);
    assert_eq!(v["points_possible"], 10.0);
    // PUT full replace defaults category/date to null.
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/grades/9301",
        Some(serde_json::json!({"course_id":9301,"title":"A1b","points_earned":20,"points_possible":20})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["category_id"], serde_json::Value::Null);
    // Weighted calculate over grades {20/20 (uncat), 9/10 (uncat), 7/10 (cat 9302)} with
    // weights 40/60: Homework cat has no grades → skipped; Exam cat 70% * 0.6; uncategorized
    // 29/30 * 0.4 → 42 + 38.666… = 80.666…/1.0 → round 80.7, letter B- (Python golden).
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/grades/calculate",
        Some(serde_json::json!({"course_id":9301})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["percentage"], 80.7);
    assert_eq!(v["letter_grade"], "B-");
    assert_eq!(v["is_weighted"], true);
    assert_eq!(v["total_earned"], serde_json::Value::Null);
    assert_eq!(v["grade_count"], 3);
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/grades/calculate",
        Some(serde_json::json!({"course_id":999999})),
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND, "{v}");
    assert_eq!(v["detail"], "Course not found");
    // GPA includes every course (credits default or 3); seeded course present.
    let (st, v) = call(s.clone(), Method::GET, "/api/grades/gpa", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(v["gpa"].is_number(), "{v}");
    let row = v["courses"]
        .as_array()
        .expect("courses")
        .iter()
        .find(|r| r["course_id"] == 9301)
        .expect("gpa9301");
    assert_eq!(row["percentage"], 80.7);
    assert_eq!(row["gpa"], 2.7);
    assert_eq!(row["credits"], 4);
    // Needed on final: (90 - 75*0.7)/0.3 = 125.0; zero weight → Python inf → JSON null.
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/grades/needed-on-final",
        Some(serde_json::json!({"current_pct":75,"final_weight_pct":30,"desired_pct":90})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["needed_pct"], 125.0);
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/grades/needed-on-final",
        Some(serde_json::json!({"current_pct":75,"final_weight_pct":0,"desired_pct":90})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["needed_pct"], serde_json::Value::Null);
    // Weights: partial PUT (exclude_unset) + delete.
    let (st, v) = call(
        s.clone(),
        Method::PUT,
        "/api/grades/weights/9301",
        Some(serde_json::json!({"weight":45})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["weight"], 45.0);
    assert_eq!(v["name"], "Homework");
    let (st, v) = call(s.clone(), Method::DELETE, "/api/grades/weights/9302", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["ok"], true);
    // Course-scoped grade list 404s for missing course; delete-missing 404.
    let (st, v) = call(s.clone(), Method::GET, "/api/grades/courses/999999", None).await;
    assert_eq!(st, StatusCode::NOT_FOUND, "{v}");
    assert_eq!(v["detail"], "Course not found");
    let (st, v) = call(s.clone(), Method::DELETE, "/api/grades/999999", None).await;
    assert_eq!(st, StatusCode::NOT_FOUND, "{v}");
    assert_eq!(v["detail"], "Grade not found");
}

#[tokio::test]
async fn curriculum_catalog_and_enrollment() {
    let s = test_state().await;
    seed_all(&s).await;
    // Enroll owner user row for /enrollment/summary.
    sqlx::query("UPDATE users SET institution_id = 9301, program_id = 9301 WHERE id = 1")
        .execute(&s.pool)
        .await
        .expect("enroll");
    let (st, v) = call(s.clone(), Method::GET, "/api/curriculum/institutions", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(v.as_array().expect("arr").iter().any(|r| r["id"] == 9301));
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/curriculum/institutions/999999",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND, "{v}");
    assert_eq!(v["detail"], "Institution not found");
    // Subjects: stored label preferred; whitespace-only/semester-null → null.
    // Order: semester ASC (NULLs first in SQLite), then id.
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/curriculum/programs/9301/subjects",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let arr = v.as_array().expect("arr");
    assert_eq!(arr.len(), 2);
    let s9302 = arr.iter().find(|r| r["id"] == 9302).expect("9302");
    assert_eq!(s9302["semester_label"], serde_json::Value::Null);
    assert_eq!(s9302["unit_count"], 0);
    let s9301 = arr.iter().find(|r| r["id"] == 9301).expect("9301");
    assert_eq!(s9301["semester_label"], "Fall 2026");
    assert_eq!(s9301["unit_count"], 2);
    // Subject create computes label from semester (unit_count 0).
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/curriculum/programs/9301/subjects",
        Some(serde_json::json!({"name":"Physics","code":"P101","semester":2})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["semester_label"], "Semester 2");
    assert_eq!(v["unit_count"], 0);
    // Units ordered by unit_number; unit create echoes row.
    let (st, v) = call(
        s.clone(),
        Method::GET,
        "/api/curriculum/subjects/9301/units",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v.as_array().expect("arr").len(), 2);
    let (st, v) = call(s.clone(), Method::GET, "/api/curriculum/units/999999", None).await;
    assert_eq!(st, StatusCode::NOT_FOUND, "{v}");
    assert_eq!(v["detail"], "Unit not found");
    // Institution create + toggle (PATCH without body).
    let (st, v) = call(
        s.clone(),
        Method::POST,
        "/api/curriculum/institutions",
        Some(serde_json::json!({"name":"Tech U","short_name":"TECHU","description":"d2","is_active":true})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["is_active"], true);
    assert!(
        v["created_at"].as_str().expect("created").contains('T'),
        "{v}"
    );
    let (st, v) = call(
        s.clone(),
        Method::PATCH,
        "/api/curriculum/institutions/9301/status",
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["ok"], true);
    assert_eq!(v["is_active"], false);
    // Enrollment summary for enrolled owner (materials/quizzes tables empty in baseline).
    let (st, v) = call(s.clone(), Method::GET, "/api/enrollment/summary", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["institution_id"], 9301);
    assert_eq!(v["program_id"], 9301);
    assert_eq!(v["institution_name"], "State U");
    assert_eq!(v["program_name"], "BSc CS");
    let subj = v["subjects"].as_array().expect("subjects");
    assert!(
        subj.iter().any(|r| r["id"] == 9301 && r["unit_count"] == 2),
        "{v}"
    );
    assert_eq!(v["units"].as_array().expect("units").len(), 2);
    assert_eq!(v["material_count"], 0);
    assert_eq!(v["avg_quiz_percentage"], serde_json::Value::Null);
}

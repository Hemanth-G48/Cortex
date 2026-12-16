"""analytics summary assignment and GPA figures come from the caller's own courses."""
from __future__ import annotations

from datetime import date


def _signup(client, db_session, uname, email):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Course", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    db_session.commit()
    return resp.json()["token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _user_id(token):
    from app.services.security import decode_bearer_token

    return decode_bearer_token(token)["user_id"]


def _course(db_session, user_id, title):
    from app.models import Course

    course = Course(title=title, user_id=user_id, credits=3)
    db_session.add(course)
    db_session.commit()
    return course.id


def _assignments(db_session, course_id, statuses):
    from app.models import Assignment

    for i, status in enumerate(statuses):
        db_session.add(
            Assignment(
                title=f"HW {i}",
                course_id=course_id,
                due_date=date(2026, 3, 1),
                status=status,
            )
        )
    db_session.commit()


def _grade(db_session, course_id, earned, possible):
    from app.models import Grade

    db_session.add(
        Grade(course_id=course_id, title="Test", points_earned=earned, points_possible=possible)
    )
    db_session.commit()


def _summary(client, token):
    resp = client.get("/api/analytics/summary", headers=_auth(token))
    assert resp.status_code == 200, resp.text
    return resp.json()


def test_assignment_counts_cover_only_the_callers_courses(client, db_session):
    token_a = _signup(client, db_session, "course-a", "course-a@test.com")
    token_b = _signup(client, db_session, "course-b", "course-b@test.com")
    course_a = _course(db_session, _user_id(token_a), "A course")
    course_b = _course(db_session, _user_id(token_b), "B course")
    _assignments(db_session, course_a, ["Completed", "Not started"])
    _assignments(db_session, course_b, ["Completed", "Completed", "Completed"])

    a = _summary(client, token_a)
    b = _summary(client, token_b)

    assert (a["total_assignments"], a["completed_assignments"], a["completion_rate"]) == (2, 1, 50.0)
    assert (b["total_assignments"], b["completed_assignments"], b["completion_rate"]) == (3, 3, 100.0)


def test_user_with_no_courses_sees_no_assignments_from_others(client, db_session):
    token_a = _signup(client, db_session, "course-c", "course-c@test.com")
    token_b = _signup(client, db_session, "course-d", "course-d@test.com")
    course_b = _course(db_session, _user_id(token_b), "B only")
    _assignments(db_session, course_b, ["Completed"])

    a = _summary(client, token_a)

    assert a["total_assignments"] == 0
    assert a["completed_assignments"] == 0


def test_gpa_is_unchanged_by_another_users_course(client, db_session):
    token_a = _signup(client, db_session, "course-e", "course-e@test.com")
    course_a = _course(db_session, _user_id(token_a), "A graded")
    _grade(db_session, course_a, 90, 100)
    gpa_before = _summary(client, token_a)["gpa"]
    assert gpa_before is not None

    token_b = _signup(client, db_session, "course-f", "course-f@test.com")
    course_b = _course(db_session, _user_id(token_b), "B failing")
    _grade(db_session, course_b, 40, 100)

    assert _summary(client, token_a)["gpa"] == gpa_before
    gpa_b = _summary(client, token_b)["gpa"]
    assert gpa_b is not None and gpa_b != gpa_before

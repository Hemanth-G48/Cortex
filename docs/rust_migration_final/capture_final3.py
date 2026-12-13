"""Capture Python golden baselines for WB3 (gamification/wellness/fitness/misc).

Disposable DB only. Writes docs/rust_migration_final/fixtures/python_golden_final3.json.
Run: env -i PATH=/usr/bin:/bin HOME=/home/hemanth backend/.venv/bin/python docs/rust_migration_final/capture_final3.py
"""
import json, os, sys, tempfile
from pathlib import Path

ROOT = Path("/mnt/DataSSD/projects/cortex/productivity_app")
sys.path.insert(0, str(ROOT / "backend"))
_TMP = tempfile.mkdtemp(prefix="cortex-final3-golden-")
os.environ["DATABASE_URL"] = f"sqlite:///{_TMP}/test.db"
os.environ["KB_RERANK_ENABLED"] = "false"
os.environ.setdefault("UPLOAD_DIR", os.path.join(_TMP, "uploads"))
os.environ.setdefault("KB_WATCH_ENABLED", "false")
os.environ.setdefault("EMBEDDINGS_BACKEND", "hash")
os.environ["GOOGLE_CLIENT_ID"] = ""
os.environ["GOOGLE_CLIENT_SECRET"] = ""

from fastapi import Depends  # noqa: E402
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

import app.models  # noqa: E402,F401
from app.database import Base, get_db  # noqa: E402
from app.models import User  # noqa: E402
from app.seed import seed_database  # noqa: E402
from app.services.security import decode_bearer_token  # noqa: E402
from app.services.users import current_user as _owner  # noqa: E402
from main import app  # noqa: E402

engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base.metadata.create_all(bind=engine)
db = TestingSessionLocal()
seed_database(db)

_bearer = HTTPBearer(auto_error=False)

def _current(credentials: HTTPAuthorizationCredentials = Depends(_bearer), d=Depends(get_db)):
    if credentials and credentials.credentials:
        p = decode_bearer_token(credentials.credentials)
        if p:
            u = d.query(User).filter(User.id == p["user_id"]).first()
            if u is not None:
                return u
    return _owner(d)

app.dependency_overrides[get_db] = lambda: db
app.dependency_overrides[_owner] = _current
from app.services import users as _users_mod  # noqa: E402
app.dependency_overrides[_users_mod.current_user] = _current

OUT = ROOT / "docs/rust_migration_final/fixtures"
OUT.mkdir(parents=True, exist_ok=True)
cases = []

def record(name, method, path, body=None, setup=None):
    if setup:
        setup()
    with TestClient(app, raise_server_exceptions=False) as c:
        r = c.request(method, path, json=body) if body is not None else c.request(method, path)
    try:
        resp = r.json()
    except Exception:
        resp = {"_raw": r.text[:800]}
    cases.append({"name": name, "method": method, "path": path, "request": body,
                  "python_status": r.status_code, "python_body": resp})
    print(f"{name}: {method} {path} -> {r.status_code} {json.dumps(resp)[:220]}")

# ── Seed owner gamification profile + 93xx rows ────────────────────────────
import datetime as _dt
today = _dt.date.today()
def seed_all():
    from app.models import (Character, Quest, QuestTask, Mission, MissionTask, Reward,
        LifeArea, MoodLog, SleepLog, StudyPlan, FlashcardDeck, Flashcard, Habit, HabitLog,
        Workout, MuscleGroup, Exercise, WorkoutSplit, Expense, PersonalRecord, DietPlan,
        PomodoroSession, MicroSession, Goal, Task, Event, Reminder, Institution, CurriculumCourse)
    u = db.query(User).filter(User.id == 1).first()
    # Owner weights for fitness hub (only set when unset so capture is idempotent)
    if u is not None and u.initial_weight is None:
        u.initial_weight = 80.0; u.current_weight = 75.0; u.target_weight = 70.0
        u.next_payment_date = today + _dt.timedelta(days=10)
        u.total_xp = 2500; u.current_level = 3; u.current_streak = 5
        db.commit()
    def ensure(model, _id, **kw):
        if db.query(model).filter(model.id == _id).first() is None:
            db.add(model(id=_id, **kw)); db.commit()
    ensure(Character, 9301, user_id=1, name="Hero", class_name="Mage", level=2, xp=1900,
           strength=6, agility=7, intelligence=8, endurance=5, current_quests=1)
    ensure(Quest, 9301, user_id=1, title="Slay Dragon", description="d", xp_reward=150,
           status="Not started", due_date=today, category="Main", priority="High", time_estimate=45)
    ensure(Quest, 9302, user_id=1, title="Fetch Quest", description=None, xp_reward=50,
           status="Completed", due_date=None, category="Side", priority="Low", time_estimate=None)
    # completed yesterday so quest-complete streak increments
    q2 = db.query(Quest).filter(Quest.id == 9302).first()
    if q2 is not None:
        q2.updated_at = _dt.datetime.combine(today - _dt.timedelta(days=1), _dt.time(10, 0, 0))
        db.commit()
    ensure(QuestTask, 9301, quest_id=9301, title="Sharpen sword", completed=False)
    ensure(Mission, 9301, user_id=1, title="Campaign", description="d", mission_type="Story",
           priority="High", status="Not started", due_date=today, xp_reward=300, linked_quests="9301, 9302, abc, 999999")
    ensure(MissionTask, 9301, mission_id=9301, title="Step 1", completed=False, sort_order=1)
    ensure(Reward, 9301, user_id=1, title="Cake", description="d", xp_cost=100, image_url=None,
           category="Food", is_available=True)
    ensure(Reward, 9302, user_id=1, title="ClaimedCheap", description=None, xp_cost=10, image_url=None,
           category=None, is_available=False, claimed_date=_dt.datetime(2026, 12, 1, 9, 0, 0))
    ensure(LifeArea, 9301, user_id=1, name="Health", satisfaction_score=7, goal="Run 5k",
           description="d", image_url=None, progress_percent=40.0, sort_order=2, status="In progress",
           total_xp_earned=0, target_days=30)
    ensure(Goal, 9301, user_id=1, title="Health goal", quarter="Q1", year=2026, is_completed=False)
    ensure(MoodLog, 9301, user_id=1, mood="focused", energy=4, note="n1",
           logged_at=_dt.datetime.combine(today, _dt.time(9, 0, 0)))
    ensure(MoodLog, 9302, user_id=1, mood="stressed", energy=2, note=None,
           logged_at=_dt.datetime.combine(today, _dt.time(10, 0, 0)))
    ensure(MoodLog, 9303, user_id=1, mood="focused", energy=5, note=None,
           logged_at=_dt.datetime.combine(today - _dt.timedelta(days=1), _dt.time(9, 0, 0)))
    ensure(SleepLog, 9301, user_id=1, date=today - _dt.timedelta(days=1), bedtime="23:00",
           wake_time="07:00", quality=4, notes=None)
    ensure(SleepLog, 9302, user_id=1, date=today - _dt.timedelta(days=2), bedtime="23:30",
           wake_time="06:30", quality=3, notes="late")
    ensure(StudyPlan, 9301, subject="Math", exam_date="2027-01-15",
           weeks_json=json.dumps([{"week": 1, "topic": "Algebra", "tasks": ["t1"]}], ensure_ascii=False))
    ensure(FlashcardDeck, 9301, name="Bio Deck", course_id=None)
    ensure(Flashcard, 9301, deck_id=9301, front="Q1", back="A1", difficulty="basic", streak=2)
    ensure(Flashcard, 9302, deck_id=9301, front="Q2", back="A2", difficulty="hard", streak=0)
    c2 = db.query(Flashcard).filter(Flashcard.id == 9302).first()
    if c2 is not None and c2.state is None:
        # Reviewed card: Review state, stability 5.0, difficulty 5.0, due tomorrow UTC
        c2.state = 2; c2.step = None; c2.stability = 5.0; c2.fsrs_difficulty = 5.0
        c2.reps = 1; c2.lapses = 0
        c2.next_review = _dt.datetime.now(_dt.timezone.utc).replace(tzinfo=None) + _dt.timedelta(days=1)
        db.commit()
    ensure(Habit, 9301, user_id=1, name="Workout", goal="daily", heatmap_data=None)
    ensure(HabitLog, 9301, habit_id=9301, date=today, completed=True, count=1)
    ensure(HabitLog, 9302, habit_id=9301, date=today - _dt.timedelta(days=1), completed=True, count=1)
    ensure(Workout, 9301, user_id=1, date=today, type="Push", duration_minutes=60, calories=300)
    ensure(MuscleGroup, 9301, user_id=1, name="Chest", body_part="Upper", sort_order=1)
    ensure(Exercise, 9301, user_id=1, name="Bench", muscle_group_id=9301, sets=4, reps=8, weight=60.0)
    ensure(WorkoutSplit, 9301, user_id=1, day_of_week=0, split_name="PUSH", exercise_list='["Bench"]', week_number=1)
    ensure(WorkoutSplit, 9302, user_id=1, day_of_week=1, split_name="PULL", exercise_list='not json', week_number=1)
    ensure(Expense, 9301, user_id=1, title="Whey", cost=25.5, date=today, category="Supplement")
    ensure(PersonalRecord, 9301, user_id=1, exercise_name="Bench", current_weight=60.0, target_weight=100.0, unit="kg")
    ensure(DietPlan, 9301, user_id=1, title="Cut", is_active=True, sort_order=1)
    ensure(DietPlan, 9302, user_id=1, title="Bulk", is_active=False, sort_order=2)
    ensure(PomodoroSession, 9301, user_id=1, start_time=_dt.datetime.combine(today, _dt.time(10, 0, 0)),
           duration_minutes=25, completed=True)
    ensure(MicroSession, 9301, user_id=1, duration_mins=15, status="done",
           completed_at=_dt.datetime.combine(today, _dt.time(11, 0, 0)))
    ensure(Institution, 9301, name="State U", short_name="STU", description="d", is_active=True)
    ensure(CurriculumCourse, 9301, institution_id=9301, name="BSc CS", code="BCS", duration=8, is_active=True)

# ── Characters ─────────────────────────────────────────────────────────────
record("character_get", "GET", "/api/characters/1", setup=seed_all)
record("character_get_missing", "GET", "/api/characters/999999", setup=seed_all)
record("character_create", "POST", "/api/characters",
       {"user_id": 1, "name": "Alt"}, setup=seed_all)
record("character_create_defaults", "POST", "/api/characters",
       {"user_id": 2, "name": "Second", "class_name": "Rogue", "level": 1, "xp": 250,
        "strength": 9, "agility": 9, "intelligence": 3, "endurance": 4, "current_quests": 2}, setup=seed_all)
record("character_create_missing_name", "POST", "/api/characters", {"user_id": 1}, setup=seed_all)
record("character_put_partial", "PUT", "/api/characters/1", {"xp": 1950}, setup=seed_all)
record("character_put_missing", "PUT", "/api/characters/999999", {"xp": 1}, setup=seed_all)
record("character_add_xp", "POST", "/api/characters/1/xp", {"amount": 200}, setup=seed_all)
record("character_add_xp_negative", "POST", "/api/characters/1/xp", {"amount": -5000}, setup=seed_all)
record("character_stats", "GET", "/api/characters/1/stats", setup=seed_all)

# ── Daily quests ───────────────────────────────────────────────────────────
record("daily_quests_get_or_seed", "GET", "/api/daily-quests", setup=seed_all)

# ── Quests ─────────────────────────────────────────────────────────────────
record("quest_list", "GET", "/api/quests", setup=seed_all)
record("quest_list_filter", "GET", "/api/quests?status=Not%20started&priority=High", setup=seed_all)
record("quest_create", "POST", "/api/quests",
       {"user_id": 1, "title": "NewQuest", "xp_reward": 75, "priority": "Medium"}, setup=seed_all)
record("quest_create_defaults", "POST", "/api/quests", {"user_id": 1, "title": "Defaults"}, setup=seed_all)
record("quest_create_missing_title", "POST", "/api/quests", {"user_id": 1}, setup=seed_all)
record("quest_put_full", "PUT", "/api/quests/9301",
       {"user_id": 1, "title": "Slay Dragon II", "status": "In progress"}, setup=seed_all)
record("quest_put_missing_user", "PUT", "/api/quests/9301", {"title": "X"}, setup=seed_all)
record("quest_complete", "POST", "/api/quests/9301/complete", setup=seed_all)
record("quest_complete_missing", "POST", "/api/quests/999999/complete", setup=seed_all)
record("quest_tasks_list", "GET", "/api/quests/9301/tasks", setup=seed_all)
record("quest_task_create", "POST", "/api/quest-tasks",
       {"quest_id": 9301, "title": "New subtask", "completed": True}, setup=seed_all)
record("quest_task_put_full", "PUT", "/api/quest-tasks/9301",
       {"quest_id": 9301, "title": "Renamed subtask"}, setup=seed_all)
record("quest_task_delete", "DELETE", "/api/quest-tasks/9301", setup=seed_all)
record("quest_delete", "DELETE", "/api/quests/9301", setup=seed_all)

# ── Missions ───────────────────────────────────────────────────────────────
record("mission_list", "GET", "/api/missions", setup=seed_all)
record("mission_create", "POST", "/api/missions", {"user_id": 1, "title": "NewMission"}, setup=seed_all)
record("mission_put_partial", "PUT", "/api/missions/9301", {"status": "In progress"}, setup=seed_all)
record("mission_put_missing", "PUT", "/api/missions/999999", {"status": "X"}, setup=seed_all)
record("mission_complete", "POST", "/api/missions/9301/complete", setup=seed_all)
record("mission_linked", "GET", "/api/missions/9301/linked", setup=seed_all)
record("mission_linked_missing", "GET", "/api/missions/999999/linked", setup=seed_all)
record("mission_tasks_list", "GET", "/api/missions/9301/tasks", setup=seed_all)
record("mission_task_create", "POST", "/api/missions/9301/tasks",
       {"mission_id": 999999, "title": "Path task", "sort_order": 3}, setup=seed_all)
record("mission_task_put_partial", "PUT", "/api/mission-tasks/9301", {"completed": True}, setup=seed_all)
record("mission_task_delete", "DELETE", "/api/mission-tasks/9301", setup=seed_all)
record("mission_delete", "DELETE", "/api/missions/9301", setup=seed_all)

# ── Rewards ────────────────────────────────────────────────────────────────
record("reward_list", "GET", "/api/rewards", setup=seed_all)
record("reward_list_available", "GET", "/api/rewards?available=true", setup=seed_all)
record("reward_create", "POST", "/api/rewards", {"user_id": 1, "title": "Prize", "xp_cost": 50}, setup=seed_all)
record("reward_create_missing_cost", "POST", "/api/rewards", {"user_id": 1, "title": "NoCost"}, setup=seed_all)
record("reward_put_partial", "PUT", "/api/rewards/9301", {"title": "Cake II"}, setup=seed_all)
record("reward_claim_ok", "POST", "/api/rewards/9301/claim?user_id=1", setup=seed_all)
record("reward_claim_missing_user", "POST", "/api/rewards/9301/claim", setup=seed_all)
record("reward_claim_already", "POST", "/api/rewards/9302/claim?user_id=1", setup=seed_all)
record("reward_claim_no_char", "POST", "/api/rewards/9301/claim?user_id=999999", setup=seed_all)
record("reward_claimed_list", "GET", "/api/rewards/claimed", setup=seed_all)
record("reward_delete", "DELETE", "/api/rewards/9301", setup=seed_all)

# ── Life areas ─────────────────────────────────────────────────────────────
record("life_area_list", "GET", "/api/life-areas", setup=seed_all)
record("life_area_create", "POST", "/api/life-areas", {"user_id": 1, "name": "Study"}, setup=seed_all)
record("life_area_put_partial", "PUT", "/api/life-areas/9301", {"progress_percent": 55.5}, setup=seed_all)
record("life_area_goals", "GET", "/api/life-areas/9301/goals", setup=seed_all)
record("life_area_complete", "POST", "/api/life-areas/9301/complete", setup=seed_all)
record("life_area_delete", "DELETE", "/api/life-areas/9301", setup=seed_all)

# ── Braindumps (KB-draft side effect; golden ignores linked id where noted) ─
record("braindump_get_empty", "GET", "/api/braindumps/", setup=seed_all)
record("braindump_put", "PUT", "/api/braindumps/", {"content": "hello dump"}, setup=seed_all)
record("braindump_put_empty", "PUT", "/api/braindumps/", {"content": ""}, setup=seed_all)
record("braindump_get_after", "GET", "/api/braindumps/", setup=seed_all)

# ── Study plans ────────────────────────────────────────────────────────────
record("study_plan_list", "GET", "/api/study-plans", setup=seed_all)
record("study_plan_get", "GET", "/api/study-plans/9301", setup=seed_all)
record("study_plan_get_missing", "GET", "/api/study-plans/999999", setup=seed_all)
record("study_plan_create", "POST", "/api/study-plans",
       {"subject": "Physics", "exam_date": "2027-02-01",
        "weeks": [{"week": 1, "topic": "Optics", "tasks": ["a"]}, {"week": 2, "topic": "Waves"}]}, setup=seed_all)
record("study_plan_create_missing_subject", "POST", "/api/study-plans", {}, setup=seed_all)
record("study_plan_delete", "DELETE", "/api/study-plans/9301", setup=seed_all)

# ── Mood ───────────────────────────────────────────────────────────────────
record("mood_create", "POST", "/api/mood", {"mood": "Relaxed", "energy": 4, "note": "ok"}, setup=seed_all)
record("mood_create_invalid", "POST", "/api/mood", {"mood": "angry"}, setup=seed_all)
record("mood_create_energy_high", "POST", "/api/mood", {"mood": "focused", "energy": 9}, setup=seed_all)
record("mood_create_missing", "POST", "/api/mood", {}, setup=seed_all)
record("mood_list", "GET", "/api/mood", setup=seed_all)
record("mood_list_range", "GET", "/api/mood?start=2026-01-01T00:00:00&end=2027-01-01T00:00:00&limit=5", setup=seed_all)
record("mood_session_params", "GET", "/api/mood/session-params?mood=Stressed", setup=seed_all)
record("mood_session_params_default", "GET", "/api/mood/session-params?mood=unknown", setup=seed_all)
record("mood_analytics", "GET", "/api/mood/analytics", setup=seed_all)
record("mood_weekly", "GET", "/api/mood/weekly", setup=seed_all)
record("mood_insights", "GET", "/api/mood/insights", setup=seed_all)
record("mood_delete", "DELETE", "/api/mood/9301", setup=seed_all)
record("mood_delete_missing", "DELETE", "/api/mood/999999", setup=seed_all)

# ── Sleep ──────────────────────────────────────────────────────────────────
record("sleep_create", "POST", "/api/sleep",
       {"date": str(today), "bedtime": "23:15", "wake_time": "7:05", "quality": 5}, setup=seed_all)
record("sleep_create_duplicate", "POST", "/api/sleep",
       {"date": str(today - _dt.timedelta(days=1)), "bedtime": "22:00", "wake_time": "06:00"}, setup=seed_all)
record("sleep_create_bad_time", "POST", "/api/sleep",
       {"date": str(today), "bedtime": "25:00", "wake_time": "07:00"}, setup=seed_all)
record("sleep_list", "GET", "/api/sleep", setup=seed_all)
record("sleep_put_partial", "PUT", "/api/sleep/9301", {"quality": 2}, setup=seed_all)
record("sleep_delete", "DELETE", "/api/sleep/9302", setup=seed_all)
record("sleep_analytics", "GET", "/api/sleep/analytics", setup=seed_all)
record("sleep_recommendations", "GET", "/api/sleep/recommendations?wake_time=06:30", setup=seed_all)
record("sleep_summary", "GET", "/api/sleep/summary", setup=seed_all)

# ── Flashcards + FSRS ──────────────────────────────────────────────────────
record("flashcard_deck_list", "GET", "/api/flashcard-decks", setup=seed_all)
record("flashcard_deck_get", "GET", "/api/flashcard-decks/9301", setup=seed_all)
record("flashcard_deck_create", "POST", "/api/flashcard-decks", {"name": "New Deck"}, setup=seed_all)
record("flashcard_deck_put_partial", "PUT", "/api/flashcard-decks/9301", {"name": "Bio Deck II"}, setup=seed_all)
record("flashcard_cards_list", "GET", "/api/flashcard-decks/9301/cards", setup=seed_all)
record("flashcard_cards_missing_deck", "GET", "/api/flashcard-decks/999999/cards", setup=seed_all)
record("flashcard_card_create", "POST", "/api/flashcard-decks/9301/cards",
       {"front": "Q3", "back": "A3", "difficulty": "basic"}, setup=seed_all)
record("flashcard_card_put_partial", "PUT", "/api/flashcard-decks/9301/cards/9301", {"front": "Q1b"}, setup=seed_all)
record("flashcard_review_new_good", "POST", "/api/flashcard-decks/9301/cards/9301/review",
       {"grade": 3}, setup=seed_all)
record("flashcard_review_new_again", "POST", "/api/flashcard-decks/9301/cards/9301/review",
       {"grade": 0}, setup=seed_all)
record("flashcard_review_reviewed_easy", "POST", "/api/flashcard-decks/9301/cards/9302/review",
       {"grade": 5}, setup=seed_all)
record("flashcard_review_bad_grade", "POST", "/api/flashcard-decks/9301/cards/9301/review",
       {"grade": 9}, setup=seed_all)
record("flashcard_due", "GET", "/api/flashcard-decks/due", setup=seed_all)
record("flashcard_due_counts", "GET", "/api/flashcard-decks/due-counts", setup=seed_all)
record("flashcard_card_delete", "DELETE", "/api/flashcard-decks/9301/cards/9301", setup=seed_all)
record("flashcard_deck_delete", "DELETE", "/api/flashcard-decks/9301", setup=seed_all)

# ── Fitness ────────────────────────────────────────────────────────────────
record("workout_list", "GET", "/api/workouts", setup=seed_all)
record("workout_create", "POST", "/api/workouts",
       {"user_id": 1, "date": str(today), "type": "Legs", "duration_minutes": 45, "calories": 200}, setup=seed_all)
record("workout_delete", "DELETE", "/api/workouts/9301", setup=seed_all)
record("fitness_goal_list", "GET", "/api/fitness-goals", setup=seed_all)
record("fitness_goal_create", "POST", "/api/fitness-goals",
       {"user_id": 1, "name": "Run 5k", "target": 5.0, "current": 1.5, "unit": "km"}, setup=seed_all)
record("fitness_goal_put_full", "PUT", "/api/fitness-goals/9301",
       {"user_id": 1, "name": "Run 10k", "target": 10.0}, setup=seed_all)
record("exercise_list", "GET", "/api/exercises", setup=seed_all)
record("exercise_list_filter", "GET", "/api/exercises?muscle_group_id=9301", setup=seed_all)
record("exercise_create", "POST", "/api/exercises",
       {"name": "Squat", "muscle_group_id": 9301}, setup=seed_all)
record("exercise_put_full", "PUT", "/api/exercises/9301",
       {"user_id": 1, "name": "Bench Press", "muscle_group_id": None, "sets": 5, "reps": 5, "weight": 80.0}, setup=seed_all)
record("muscle_group_list", "GET", "/api/muscle-groups", setup=seed_all)
record("muscle_group_create", "POST", "/api/muscle-groups", {"name": "Legs"}, setup=seed_all)
record("muscle_group_exercises", "GET", "/api/muscle-groups/9301/exercises", setup=seed_all)
record("muscle_group_exercises_missing", "GET", "/api/muscle-groups/999999/exercises", setup=seed_all)
record("workout_split_list", "GET", "/api/workout-splits", setup=seed_all)
record("workout_split_create", "POST", "/api/workout-splits",
       {"day_of_week": 2, "split_name": "LEGS", "exercise_list": '["Squat"]', "week_number": 2}, setup=seed_all)
record("expense_list", "GET", "/api/expenses", setup=seed_all)
record("expense_summary", "GET", "/api/expenses/summary", setup=seed_all)
record("expense_create", "POST", "/api/expenses",
       {"title": "Shoes", "cost": 99.99, "date": str(today), "category": "Equipment"}, setup=seed_all)
record("personal_record_list", "GET", "/api/personal-records", setup=seed_all)
record("personal_record_create", "POST", "/api/personal-records",
       {"exercise_name": "Squat", "current_weight": 80.0, "target_weight": 120.0}, setup=seed_all)
record("diet_plan_list", "GET", "/api/diet-plans", setup=seed_all)
record("diet_plan_active", "GET", "/api/diet-plans/active", setup=seed_all)
record("diet_plan_create_active", "POST", "/api/diet-plans",
       {"title": "NewActive", "is_active": True, "sort_order": 3}, setup=seed_all)
record("weight_goal_get", "GET", "/api/users/1/weight-goal", setup=seed_all)
record("weight_goal_get_missing", "GET", "/api/users/999999/weight-goal", setup=seed_all)
record("weight_goal_put", "PUT", "/api/users/1/weight-goal", {"current_weight": 72.5}, setup=seed_all)
record("membership_get", "GET", "/api/users/1/membership", setup=seed_all)
record("fitness_week_actuals", "GET", "/api/fitness/week-actuals", setup=seed_all)
record("fitness_week_actuals_param", "GET",
       f"/api/fitness/week-actuals?week_start={today - _dt.timedelta(days=today.weekday())}", setup=seed_all)
record("fitness_week_actuals_bad", "GET", "/api/fitness/week-actuals?week_start=not-a-date", setup=seed_all)
record("fitness_hub_summary", "GET", "/api/fitness-hub/summary", setup=seed_all)

# ── Analytics / leaderboard / life-planner / quest-centre / vault ──────────
record("analytics_summary", "GET", "/api/analytics/summary", setup=seed_all)
record("analytics_weekly", "GET", "/api/analytics/weekly-focus?weeks=2", setup=seed_all)
record("analytics_heatmap", "GET", "/api/analytics/heatmap?weeks=1", setup=seed_all)
record("leaderboard", "GET", "/api/leaderboard", setup=seed_all)
record("leaderboard_limit_bad", "GET", "/api/leaderboard?limit=500", setup=seed_all)
record("life_planner_summary", "GET", "/api/life-planner/summary", setup=seed_all)
record("quick_tasks", "GET", "/api/quick-tasks", setup=seed_all)
record("quest_centre_status_window", "GET", "/api/quest-centre/status-window", setup=seed_all)
record("quest_centre_progress", "GET", "/api/quest-centre/progress", setup=seed_all)
record("quest_centre_priority_window", "GET", "/api/quest-centre/priority-window", setup=seed_all)
record("quest_centre_quick_actions", "GET", "/api/quest-centre/quick-actions", setup=seed_all)
record("quest_centre_life_areas", "GET", "/api/quest-centre/life-areas", setup=seed_all)
record("quest_centre_calendar", "GET", "/api/quest-centre/calendar", setup=seed_all)
record("quest_centre_board", "GET", "/api/quest-centre/board", setup=seed_all)
record("quest_centre_gamification", "GET", "/api/quest-centre/gamification", setup=seed_all)
record("quest_centre_gamification_missing", "GET", "/api/quest-centre/gamification?user_id=999999", setup=seed_all)
record("vault_summary", "GET", "/api/vault/summary", setup=seed_all)
record("vault_tasks_today", "GET", "/api/vault/tasks?tab=today", setup=seed_all)
record("vault_calendar", "GET", "/api/vault/calendar", setup=seed_all)
record("vault_database", "GET", "/api/vault/database", setup=seed_all)

# ── Profile ────────────────────────────────────────────────────────────────
record("profile_get", "GET", "/api/profile", setup=seed_all)
record("profile_put", "PUT", "/api/profile", {"name": "Owner Renamed", "current_weight": None}, setup=seed_all)
record("profile_prefs_get", "GET", "/api/profile/prefs", setup=seed_all)
record("profile_prefs_put", "PUT", "/api/profile/prefs", {"ai_model": "x", "theme": "dark"}, setup=seed_all)
record("profile_enrollment_ok", "PUT", "/api/profile/enrollment",
       {"institution_id": 9301, "program_id": 9301}, setup=seed_all)
record("profile_enrollment_bad_inst", "PUT", "/api/profile/enrollment",
       {"institution_id": 999999, "program_id": 9301}, setup=seed_all)
record("profile_enrollment_bad_prog", "PUT", "/api/profile/enrollment",
       {"institution_id": 9301, "program_id": 999999}, setup=seed_all)

# ── Auth shim ──────────────────────────────────────────────────────────────
record("auth_me", "GET", "/api/auth/me", setup=seed_all)
record("auth_logout", "POST", "/api/auth/logout", setup=seed_all)
record("auth_login_empty", "POST", "/api/auth/login", {}, setup=seed_all)
record("auth_login_bad_payload", "POST", "/api/auth/login", {"identifier": "x"}, setup=seed_all)
record("auth_login_bad_creds", "POST", "/api/auth/login",
       {"identifier": "nobody", "password": "wrong"}, setup=seed_all)
record("auth_signup_teacher_no_secret", "POST", "/api/auth/signup",
       {"name": "Teach", "password": "pw123456", "role": "teacher"}, setup=seed_all)
record("auth_signup_ok", "POST", "/api/auth/signup",
       {"name": "Newbie", "username": "newbie1", "password": "pw123456"}, setup=seed_all)
record("auth_signup_duplicate", "POST", "/api/auth/signup",
       {"name": "Dup", "username": "newbie1", "password": "pw123456"}, setup=seed_all)
record("auth_login_good", "POST", "/api/auth/login",
       {"identifier": "newbie1", "password": "pw123456"}, setup=seed_all)
record("auth_enrollment_ok", "PUT", "/api/auth/enrollment",
       {"institution_id": 9301, "program_id": 9301}, setup=seed_all)

out = {"generated_from": "capture_final3.py (WB3)", "cases": cases}
(OUT / "python_golden_final3.json").write_text(json.dumps(out, indent=1, ensure_ascii=False))
print(f"wrote {OUT / 'python_golden_final3.json'} cases={len(cases)}")
print(f"db_counts_end={db.query(User).count()} users")

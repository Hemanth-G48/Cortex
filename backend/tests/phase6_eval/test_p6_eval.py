"""P6-00 tests: the synthetic learner-history harness (mission 6.10).

Behaviour under test: ``histories.build_history`` / ``digest`` (determinism and
synthetic-only data), ``histories.observed_items`` against ``expected.json``
(counts), and ``runner.load`` / ``runner.dump`` / ``runner.compare_states``.
No product code is exercised. Every database is a temp file.
"""

from __future__ import annotations

import copy
import tempfile
from pathlib import Path

import pytest

import histories as H
import runner as R


@pytest.fixture(scope="module")
def expected() -> dict:
    return R.load_expected()


def test_p6_eval_histories_are_deterministic():
    for scenario in H.SCENARIOS:
        first = H.build_history(scenario)
        again = H.build_history(scenario)
        assert H.digest(first) == H.digest(again), scenario.id

    # Same seed in two temp DBs gives identical stored rows.
    scenario = H.scenario_by_id("S04_consistent_improvement")
    history = H.build_history(scenario)
    with R.temp_sqlite() as db_a, R.temp_sqlite() as db_b:
        R.load(history, db_a)
        R.load(history, db_b)
        assert R.db_digest(db_a) == R.db_digest(db_b)

    # A different seed changes timestamps but not table layout or calendar dates.
    other = H.build_history(scenario, seed=H.DEFAULT_SEED + 1)
    assert H.digest(other) != H.digest(history)
    assert [name for name, _ in other.rows] == [name for name, _ in history.rows]
    assert [row["created_at"].date() for name, row in other.rows if "created_at" in row] == [
        row["created_at"].date() for name, row in history.rows if "created_at" in row
    ]


def test_p6_eval_no_real_user_data():
    assert H.SYNTHETIC_USER["name"].startswith("Synthetic")
    assert H.SYNTHETIC_USER["username"].startswith("synthetic-")
    assert H.SYNTHETIC_USER["email"].endswith("@example.invalid")
    for scenario in H.SCENARIOS:
        users = [row for name, row in H.build_history(scenario).rows if name == "users"]
        assert len(users) == 1
        assert users[0]["email"] == H.SYNTHETIC_USER["email"]
        assert users[0]["name"] == H.SYNTHETIC_USER["name"]

    # The temp DB is outside the repo and is never the real student database.
    with R.temp_sqlite() as db:
        assert "student_os.db" not in str(db)
        assert str(db).startswith(tempfile.gettempdir())
    with pytest.raises(AssertionError):
        R.load(H.build_history(H.SCENARIOS[0]), Path("/nonexistent/student_os.db"))


def test_p6_eval_scenarios_are_the_eleven_planned():
    assert len(H.SCENARIOS) == 11
    assert len({s.id for s in H.SCENARIOS}) == 11


def test_p6_eval_expected_covers_eleven_scenarios(expected):
    assert [s["id"] for s in expected["scenarios"]] == [s.id for s in H.SCENARIOS]
    for sc_exp, sc in zip(expected["scenarios"], H.SCENARIOS):
        assert sorted(sc_exp["topics"]) == sorted(t.key for t in sc.topics), sc.id


def test_p6_eval_expected_counts_match_history(expected):
    for sc_exp, sc in zip(expected["scenarios"], H.SCENARIOS):
        for key, exp in sc_exp["topics"].items():
            items = H.observed_items(sc, key)
            assert exp["n_raw"] == len(items), f"{sc.id}/{key} n_raw"
            assert exp["n_days"] == len({age for age, *_ in items}), f"{sc.id}/{key} n_days"


def test_p6_eval_loads_history_into_temp_db():
    # S04 has 3 quiz items (ages 28, 15, 2), 2 practice items (ages 22, 6) and
    # mock items on 3 distinct ages (40, 34, 10).
    history = H.build_history(H.scenario_by_id("S04_consistent_improvement"))
    with R.temp_sqlite() as db:
        counts = R.load(history, db)
        assert counts["learning_events"] == 3
        assert counts["practice_interactions"] == 2
        assert counts["mock_test_attempts"] == 3
        dumped = dict(R.dump(db))
        assert len(dumped["practice_interactions"]) == 2
        assert all(r["status"] == "answered" for r in dumped["practice_interactions"])


def test_p6_eval_compare_states_flags_mismatch(expected):
    actual = {
        sc["id"]: {key: {"state": v["state"], "n_raw": v["n_raw"], "n_days": v["n_days"]}
                   for key, v in sc["topics"].items()}
        for sc in expected["scenarios"]
    }
    assert R.compare_states(expected, actual) == ([], [])

    # A real mismatch fails the comparison.
    broken = copy.deepcopy(actual)
    broken["S03_conflicting_results"]["A"]["state"] = "Strong"
    failures, pending = R.compare_states(expected, broken)
    assert len(failures) == 1 and "S03_conflicting_results/A: state" in failures[0]
    assert pending == []

    # A mismatch on S08 (pending owner decision D35) is reported as pending, not failed.
    s08_alt = copy.deepcopy(actual)
    s08_alt["S08_missed_study_sessions"]["A"]["state"] = "Strong"
    failures, pending = R.compare_states(expected, s08_alt)
    assert failures == []
    assert len(pending) == 1 and "S08_missed_study_sessions/A: state" in pending[0]

    missing = copy.deepcopy(actual)
    del missing["S01_cold_start"]
    assert R.compare_states(expected, missing) == (["S01_cold_start: no output"], [])

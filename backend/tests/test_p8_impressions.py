"""Phase 8 W-J(3): impression logging and acceptance / completion rates (P8-02, P8-09 inputs).

A served recommendation is logged once per item, fingerprint and day, in intel_states (kind ``impression``),
so repeat reads add nothing. outcome_counts() divides by the number of shown items. No new table is used.
"""
from __future__ import annotations

from datetime import date, timedelta

import pytest
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.models import AiLog
from app.models.kb.intel_state import IntelState
from app.services.kb import ai_log as ai_log_service
from app.services.kb import recommendations as rec_service
from app.services.kb.intel_state import put_state
from app.services.security import decode_bearer_token

SYLLABUS = """\
# Linear Algebra

Fall 2026

## Unit 1: Foundations
- Linear algebra review
- Probability review

## Unit 2: Regression
- Linear regression
- Gradient descent
"""


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _signup(client, uname="wj3-user", email="wj3@test.com") -> str:
    resp = client.post(
        "/api/auth/signup",
        json={"name": "WJ3", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _vault(client, token):
    r = client.post("/api/subjects/import", json={"text": SYLLABUS}, headers=_auth(token))
    profile = r.json()["profile"]
    profile = client.post(f"/api/subjects/{profile['id']}/confirm", json={}, headers=_auth(token)).json()["profile"]
    client.post(f"/api/subjects/{profile['id']}/topics/generate", headers=_auth(token))


def _impression_rows(db: Session, uid: int) -> list[IntelState]:
    return db.query(IntelState).filter(IntelState.user_id == uid, IntelState.kind == rec_service.IMPRESSION_KIND).all()


def _item(item_id: str, fingerprint: str) -> dict:
    return {"id": item_id, "fingerprint": fingerprint}


class TestServedListIsLogged:
    def test_one_impression_per_served_item_and_repeat_reads_add_none(self, client, db_session):
        token = _signup(client)
        _vault(client, token)
        uid = decode_bearer_token(token)["user_id"]

        served = client.get("/api/kb/recommendations?limit=5", headers=_auth(token)).json()["items"]
        assert served
        assert len(_impression_rows(db_session, uid)) == len(served)

        client.get("/api/kb/recommendations?limit=5", headers=_auth(token))
        client.get("/api/kb/recommend/next?limit=5", headers=_auth(token))
        assert len(_impression_rows(db_session, uid)) == len(served)
        assert rec_service.outcome_counts(db_session, uid)["shown"] == len(served)

    def test_recommend_next_serves_and_logs_its_items(self, client, db_session):
        token = _signup(client, "wj3-next", "wj3-next@test.com")
        _vault(client, token)
        uid = decode_bearer_token(token)["user_id"]
        served = client.get("/api/kb/recommend/next?limit=2", headers=_auth(token)).json()["items"]
        assert served
        assert {r.payload_json for r in _impression_rows(db_session, uid)}
        assert rec_service.outcome_counts(db_session, uid)["shown"] == len(served)


class TestIdempotence:
    def test_same_item_and_fingerprint_on_the_same_day_is_logged_once(self, client, db_session):
        token = _signup(client, "wj3-idem", "wj3-idem@test.com")
        uid = decode_bearer_token(token)["user_id"]
        day = date(2026, 12, 27)
        items = [_item("study:1", "f" * 64)]
        assert rec_service.record_impressions(db_session, uid, items, day=day) == 1
        assert rec_service.record_impressions(db_session, uid, items, day=day) == 0
        assert len(_impression_rows(db_session, uid)) == 1

    def test_next_day_or_new_fingerprint_is_logged_again(self, client, db_session):
        token = _signup(client, "wj3-again", "wj3-again@test.com")
        uid = decode_bearer_token(token)["user_id"]
        day = date(2026, 12, 27)
        rec_service.record_impressions(db_session, uid, [_item("study:1", "a" * 64)], day=day)
        assert rec_service.record_impressions(db_session, uid, [_item("study:1", "a" * 64)], day=day + timedelta(days=1)) == 1
        assert rec_service.record_impressions(db_session, uid, [_item("study:1", "b" * 64)], day=day) == 1
        assert len(_impression_rows(db_session, uid)) == 3
        assert rec_service.outcome_counts(db_session, uid)["shown"] == 1  # one distinct item


class TestRates:
    def test_rates_are_over_shown_items_and_stay_in_range(self, client, db_session):
        token = _signup(client, "wj3-rate", "wj3-rate@test.com")
        _vault(client, token)
        uid = decode_bearer_token(token)["user_id"]
        served = client.get("/api/kb/recommendations?limit=5", headers=_auth(token)).json()["items"]
        shown = len(served)
        assert shown >= 2

        client.post(f"/api/kb/recommendations/{served[0]['id']}/feedback", json={"action": "accept"},
                    headers=_auth(token))
        client.post(f"/api/kb/recommendations/{served[1]['id']}/feedback", json={"action": "skip"},
                    headers=_auth(token))
        counts = rec_service.outcome_counts(db_session, uid)

        assert counts["shown"] == shown
        assert counts["accepted"] == 1 and counts["dismissed"] == 1
        assert counts["acceptance_rate"] == round(1 / shown, 4)
        assert counts["dismissal_rate"] == round(1 / shown, 4)
        # Nothing accepted has completed yet.
        assert counts["completion_rate"] == 0.0
        for key in ("acceptance_rate", "dismissal_rate", "completion_rate"):
            assert 0.0 <= counts[key] <= 1.0

    def test_acceptance_of_an_item_never_shown_does_not_inflate_the_rate(self, client, db_session):
        token = _signup(client, "wj3-unseen", "wj3-unseen@test.com")
        uid = decode_bearer_token(token)["user_id"]
        rec_service.record_impressions(db_session, uid, [_item("study:1", "c" * 64)], day=date(2026, 12, 27))
        put_state(db_session, uid, "recommendation", "study:999", status="accepted", fingerprint="x")
        db_session.commit()
        counts = rec_service.outcome_counts(db_session, uid)
        assert counts["shown"] == 1
        assert counts["accepted"] == 1
        assert counts["acceptance_rate"] == 0.0  # the accepted item was not among the shown ones

    def test_no_shown_items_gives_none_not_a_division_error(self, client, db_session):
        token = _signup(client, "wj3-none", "wj3-none@test.com")
        uid = decode_bearer_token(token)["user_id"]
        counts = rec_service.outcome_counts(db_session, uid)
        assert counts["shown"] == 0
        assert counts["acceptance_rate"] is None and counts["dismissal_rate"] is None
        assert counts["completion_rate"] is None


class TestCommitRule:
    """The test engine shares one DBAPI connection, so row visibility across sessions proves nothing here.
    These tests count the commit calls instead."""

    def _count_commits(self, db_session):
        commits: list[int] = []
        real_commit = db_session.commit
        db_session.commit = lambda: (commits.append(1), real_commit())[1]
        return commits, real_commit

    def test_impressions_do_not_commit_another_writers_pending_work(self, client, db_session):
        token = _signup(client, "wj3-pend", "wj3-pend@test.com")
        uid = decode_bearer_token(token)["user_id"]
        ai_log_service.log_event(db_session, uid, feature="recommend", request="pending-tutor", response="x")

        commits, real_commit = self._count_commits(db_session)
        try:
            assert rec_service.record_impressions(db_session, uid, [_item("study:7", "d" * 64)], day=date(2026, 12, 27)) == 1
            assert commits == []
            assert len(_impression_rows(db_session, uid)) == 1
        finally:
            db_session.commit = real_commit
        real_commit()

    def test_serving_without_commit_flag_leaves_the_transaction_open(self, client, db_session):
        # The tutor calls list_recommendations mid-turn; it must not commit the turn's writes early.
        token = _signup(client, "wj3-tutor", "wj3-tutor@test.com")
        _vault(client, token)
        uid = decode_bearer_token(token)["user_id"]
        commits, real_commit = self._count_commits(db_session)
        try:
            served = rec_service.list_recommendations(db_session, uid, limit=5)["items"]
            assert served
            assert commits == []
        finally:
            db_session.commit = real_commit
        real_commit()

    def test_commit_flag_persists_the_impressions(self, client, db_session):
        token = _signup(client, "wj3-solo", "wj3-solo@test.com")
        uid = decode_bearer_token(token)["user_id"]
        commits, real_commit = self._count_commits(db_session)
        try:
            assert rec_service.record_impressions(
                db_session, uid, [_item("study:8", "e" * 64)], day=date(2026, 12, 27), commit=True
            ) == 1
        finally:
            db_session.commit = real_commit
        assert commits == [1]


def _locked(*_args, **_kwargs):
    raise OperationalError("INSERT", {}, Exception("database is locked"))


class TestBestEffort:
    """P8-IMP: a failed impression write must not turn the read into a 500."""

    def test_get_recommendations_still_serves_when_logging_fails(self, client, db_session, monkeypatch, caplog):
        token = _signup(client, "wj3-besteffort", "wj3-besteffort@test.com")
        _vault(client, token)
        monkeypatch.setattr(rec_service, "add_state_if_absent", _locked)

        with caplog.at_level("WARNING", logger=rec_service.logger.name):
            resp = client.get("/api/kb/recommendations?limit=5", headers=_auth(token))

        assert resp.status_code == 200, resp.text
        assert resp.json()["items"]
        assert any("impressions not logged" in r.getMessage() for r in caplog.records)

    def test_mid_turn_caller_still_sees_the_error(self, client, db_session, monkeypatch):
        # Without commit the caller owns the transaction; swallowing here would hide a broken session.
        token = _signup(client, "wj3-midturn", "wj3-midturn@test.com")
        uid = decode_bearer_token(token)["user_id"]
        monkeypatch.setattr(rec_service, "add_state_if_absent", _locked)

        with pytest.raises(OperationalError):
            rec_service.record_impressions(db_session, uid, [_item("study:9", "9" * 64)], day=date(2026, 12, 27))

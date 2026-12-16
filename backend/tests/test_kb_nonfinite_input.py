"""Non-finite floats in request bodies are a clean 422, not a server error (W4 verification B2).

Python's json accepts ``NaN``/``Infinity``. FastAPI's default validation handler
echoes the rejected input back with ``json.dumps(allow_nan=False)``, which raises
for these values. The shared handler in ``main.py`` must render them as strings.
"""
from __future__ import annotations

import json
import math

import pytest

from app.models import CurriculumSubject, User


def _signup(client, uname: str, email: str) -> dict:
    resp = client.post(
        "/api/auth/signup",
        json={"name": uname, "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return {"Authorization": f"Bearer {resp.json()['token']}"}


@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf")])
def test_non_finite_retention_is_422_with_a_json_body(client, db_session, value):
    headers = _signup(client, "nf-user", "nf-user@test.com")
    subject = CurriculumSubject(
        program_id=db_session.query(CurriculumSubject).first().program_id,
        name="NF Subject", code="NFSUBJ", semester=1,
    )
    db_session.add(subject)
    db_session.commit()

    # httpx's json= refuses NaN, so send the raw body a non-Python client would send.
    body = json.dumps({"scope": "subject", "subject_id": subject.id, "preset": "science",
                       "desired_retention": value})
    resp = client.put(
        "/api/kb/review/strategy",
        content=body,
        headers={**headers, "Content-Type": "application/json"},
    )

    assert resp.status_code == 422, resp.text
    body = resp.json()  # must be valid JSON, not an exception
    assert "detail" in body
    assert not any(isinstance(x, float) and not math.isfinite(x) for x in _flatten(body))


def _flatten(obj):
    if isinstance(obj, dict):
        for v in obj.values():
            yield from _flatten(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from _flatten(v)
    else:
        yield obj

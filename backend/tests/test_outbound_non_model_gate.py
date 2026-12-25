"""KB_LOCAL_ONLY gates the non-model outbound HTTP that a user can reach implicitly.

With KB_LOCAL_ONLY on, the clip page fetch, the arXiv-by-id lookup and the Google
token refresh make no outbound request (the mocked client is never called) and
return the graceful local-only result. With it off, the allowed path still works
through the mocked client.

Not gated here, by design: Google code exchange (only after the user clicks
Connect and Google redirects back) and PortSwigger login, session and crawl
(only from POST actions the user takes). See X_PRIVACY_IMPLEMENTATION.md.
"""

from __future__ import annotations

import datetime as dt
from types import SimpleNamespace

import pytest

from app.config import settings
from app.services import google_oauth
from app.services.kb import arxiv, web_clip
from test_web_clip import PUBLIC_IP, FakeResolver, FakeTransport, html_response

ATOM_XML = (
    '<feed xmlns="http://www.w3.org/2005/Atom"><entry>'
    "<title>Attention Is All You Need</title>"
    "<author><name>A. Author</name></author>"
    "<summary>An abstract.</summary></entry></feed>"
)


class _Recorder:
    """Stands in for httpx.get/post; records every call and returns a canned response."""

    def __init__(self, response=None):
        self.calls: list[tuple] = []
        self._response = response

    def __call__(self, *args, **kwargs):
        self.calls.append((args, kwargs))
        if self._response is None:
            raise AssertionError("outbound HTTP attempted")
        return self._response


def _arxiv_ok():
    return SimpleNamespace(status_code=200, text=ATOM_XML)


# --- clip page fetch -------------------------------------------------------


def test_clip_local_only_makes_no_request(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    resolver = FakeResolver({"example.com": [PUBLIC_IP]})
    transport = FakeTransport([html_response()])

    with pytest.raises(web_clip.ClipError) as info:
        web_clip.fetch_and_extract("https://example.com/article", resolver=resolver, transport=transport)

    assert info.value.code == "local_only"
    assert info.value.status_code == 403
    assert "KB_LOCAL_ONLY" in info.value.message
    assert resolver.calls == [], "no DNS lookup with KB_LOCAL_ONLY on"
    assert transport.requests == [], "the mocked HTTP client must never be called"


def test_clip_local_only_off_still_fetches_through_mocked_client(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", False)
    resolver = FakeResolver({"example.com": [PUBLIC_IP]})
    transport = FakeTransport([html_response()])

    preview = web_clip.fetch_and_extract(
        "https://example.com/article", resolver=resolver, transport=transport
    )

    assert len(transport.requests) == 1
    assert preview["source_url"].startswith("https://example.com/")


# --- arXiv by id -----------------------------------------------------------


def test_arxiv_local_only_makes_no_request(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    arxiv._CACHE.pop("1706.03762", None)
    recorder = _Recorder()
    monkeypatch.setattr(arxiv.httpx, "get", recorder)

    assert arxiv.fetch_arxiv_metadata("1706.03762") is None
    assert recorder.calls == [], "the mocked HTTP client must never be called"


def test_arxiv_local_only_off_still_fetches_through_mocked_client(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", False)
    arxiv._CACHE.pop("1706.03762", None)
    recorder = _Recorder(_arxiv_ok())
    monkeypatch.setattr(arxiv.httpx, "get", recorder)

    meta = arxiv.fetch_arxiv_metadata("1706.03762")

    assert len(recorder.calls) == 1
    assert meta is not None and meta["title"] == "Attention Is All You Need"
    arxiv._CACHE.pop("1706.03762", None)


# --- Google token refresh (reached implicitly via GET /google/status) ------


class _Query:
    def __init__(self, row):
        self._row = row

    def filter(self, *_args, **_kwargs):
        return self

    def first(self):
        return self._row


class _Db:
    def __init__(self, row):
        self._row = row

    def query(self, *_args, **_kwargs):
        return _Query(self._row)


def _expired_google_row():
    # Acquired long ago, so the token is past expiry and a refresh is due.
    return SimpleNamespace(
        id=1,
        access_token="old-token",
        refresh_token="refresh-token",
        token_type="Bearer",
        expires_in=3600,
        acquired_at=dt.datetime(2000, 1, 1),
        email="user@example.invalid",
    )


def test_google_refresh_local_only_makes_no_request(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    monkeypatch.setattr(google_oauth, "is_configured", lambda: True)
    recorder = _Recorder()
    monkeypatch.setattr(google_oauth.httpx, "post", recorder)

    assert google_oauth.access_token(_Db(_expired_google_row())) is None
    assert recorder.calls == [], "the mocked HTTP client must never be called"


def test_google_refresh_local_only_off_still_refreshes_through_mocked_client(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", False)
    monkeypatch.setattr(google_oauth, "is_configured", lambda: True)
    token_response = SimpleNamespace(
        status_code=200,
        json=lambda: {"access_token": "new-token", "expires_in": 3600},
        raise_for_status=lambda: None,
    )
    recorder = _Recorder(token_response)
    monkeypatch.setattr(google_oauth.httpx, "post", recorder)
    monkeypatch.setattr(
        google_oauth, "_save_tokens", lambda db, data, email: SimpleNamespace(access_token="new-token")
    )

    assert google_oauth.access_token(_Db(_expired_google_row())) == "new-token"
    assert len(recorder.calls) == 1

"""KB_LOCAL_ONLY gates the non-model outbound HTTP the app makes.

With KB_LOCAL_ONLY on, each entry point below makes no outbound request (the
HTTP client is never constructed, or the mocked transport is never called) and
returns its graceful local-only result. With it off, the allowed path still
reaches the mocked client.

Covered: clip page fetch, arXiv by id, Google token refresh, Google code exchange,
Google data GET, learning-path crawl and discovery, PortSwigger session check,
PortSwigger login (``login`` and ``_login_httpx``).

Not covered here: the model-provider path, which is gated in ``services/outbound.py``
and tested in ``test_outbound_local_only.py``. The catch-all test at the end scans
``app/`` for raw ``httpx`` call sites and fails on any site that is not on the
allowlist, so a new site must be gated or justified there.

See X_PRIVACY_IMPLEMENTATION.md.
"""

from __future__ import annotations

import ast
import datetime as dt
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest

from app.config import settings
from app.services import google_oauth
from app.services.kb import arxiv, portswigger_session, source_crawler, web_clip
from test_web_clip import PUBLIC_IP, FakeResolver, FakeTransport, html_response

APP_DIR = Path(__file__).resolve().parents[1] / "app"

ATOM_XML = (
    '<feed xmlns="http://www.w3.org/2005/Atom"><entry>'
    "<title>Attention Is All You Need</title>"
    "<author><name>A. Author</name></author>"
    "<summary>An abstract.</summary></entry></feed>"
)

SITE_HTML = (
    "<html><body><p>" + ("Learning content for a course. " * 10) + "</p>"
    '<a href="https://example.com/learning-path/intro">Learning path: Intro</a>'
    "</body></html>"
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


class _HttpSpy:
    """Counts every httpx.Client built and every request sent through one.

    The requests go to a mock transport. With no handler, a request is recorded
    and then fails. The spy records before it fails, so a swallowed error
    still shows up in ``requests``.
    """

    def __init__(self, monkeypatch, handler=None):
        self.clients = 0
        self.requests: list[httpx.Request] = []
        real_client = httpx.Client

        def _handle(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            if handler is None:
                raise AssertionError(f"outbound HTTP attempted: {request.url}")
            return handler(request)

        def _factory(*args, **kwargs):
            self.clients += 1
            kwargs["transport"] = httpx.MockTransport(_handle)
            return real_client(*args, **kwargs)

        monkeypatch.setattr(httpx, "Client", _factory)


def _html_response(request: httpx.Request) -> httpx.Response:
    return httpx.Response(200, headers={"content-type": "text/html"}, text=SITE_HTML, request=request)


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


# --- learning-path crawl and discovery --------------------------------------


def test_crawl_local_only_makes_no_request(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    spy = _HttpSpy(monkeypatch)

    record = source_crawler.fetch_verified("https://example.com/learning-path/intro")

    assert record["crawl_status"] == source_crawler.CRAWL_DISCOVERED
    assert "KB_LOCAL_ONLY" in record["error"]
    assert record["status_code"] is None
    assert spy.clients == 0 and spy.requests == []


def test_crawl_local_only_off_fetches_through_mocked_client(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", False)
    spy = _HttpSpy(monkeypatch, _html_response)

    record = source_crawler.fetch_verified("https://example.com/learning-path/intro")

    assert record["crawl_status"] == source_crawler.CRAWL_CRAWLED
    assert len(spy.requests) == 1


def test_discover_local_only_makes_no_request(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    spy = _HttpSpy(monkeypatch)

    assert source_crawler.discover_learning_paths("https://example.com/learning-path") is None
    assert spy.clients == 0 and spy.requests == []


def test_discover_local_only_off_fetches_through_mocked_client(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", False)
    spy = _HttpSpy(monkeypatch, _html_response)

    found = source_crawler.discover_learning_paths("https://example.com/learning-path")

    assert found is not None and len(found["paths"]) == 1
    assert len(spy.requests) == 1


# --- PortSwigger session check and login -------------------------------------


def test_portswigger_session_check_local_only_makes_no_request(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    spy = _HttpSpy(monkeypatch)

    ok, detail = portswigger_session._gate_verdict({"session": "placeholder"})

    assert ok is False and "KB_LOCAL_ONLY" in detail
    assert spy.clients == 0 and spy.requests == []


def test_portswigger_session_check_local_only_off_reaches_mocked_client(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", False)
    spy = _HttpSpy(monkeypatch, lambda request: httpx.Response(200, request=request))

    ok, _ = portswigger_session._gate_verdict({"session": "placeholder"})

    assert ok is True
    assert len(spy.requests) == 1


def test_portswigger_login_httpx_local_only_makes_no_request(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    spy = _HttpSpy(monkeypatch)

    with pytest.raises(portswigger_session.AuthError, match="KB_LOCAL_ONLY"):
        portswigger_session._login_httpx("user@example.invalid", "placeholder-password")

    assert spy.clients == 0 and spy.requests == []


def test_portswigger_login_httpx_local_only_off_reaches_mocked_client(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", False)
    # A 500 with no sign-in state ends the flow with AuthError after one request.
    spy = _HttpSpy(monkeypatch, lambda request: httpx.Response(500, request=request))

    with pytest.raises(portswigger_session.AuthError):
        portswigger_session._login_httpx("user@example.invalid", "placeholder-password")

    assert len(spy.requests) == 1
    assert spy.requests[0].url.host == "portswigger.net"


def test_portswigger_login_local_only_makes_no_request(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    spy = _HttpSpy(monkeypatch)
    browser_starts: list[tuple] = []
    monkeypatch.setattr(
        portswigger_session, "_login_with_browser", lambda *a, **k: browser_starts.append(a) or {}
    )

    with pytest.raises(portswigger_session.AuthError, match="KB_LOCAL_ONLY"):
        portswigger_session.login("user@example.invalid", "placeholder-password")

    assert browser_starts == [], "the browser path must not start either"
    assert spy.clients == 0 and spy.requests == []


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


def _fresh_google_row():
    # Acquired now, so the stored token is valid and no refresh is due.
    return SimpleNamespace(
        id=1,
        access_token="current-token",
        refresh_token="refresh-token",
        token_type="Bearer",
        expires_in=3600,
        acquired_at=dt.datetime.now(),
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


# --- Google code exchange (after the user clicks Connect) --------------------


def test_google_code_exchange_local_only_makes_no_request(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    monkeypatch.setattr(google_oauth, "is_configured", lambda: True)
    post, get = _Recorder(), _Recorder()
    monkeypatch.setattr(google_oauth.httpx, "post", post)
    monkeypatch.setattr(google_oauth.httpx, "get", get)

    # Raises rather than returning a result: the callback shows its error page.
    with pytest.raises(RuntimeError, match="KB_LOCAL_ONLY"):
        google_oauth.exchange_code("placeholder-code", _Db(None))

    assert post.calls == [] and get.calls == []


def test_google_code_exchange_local_only_off_reaches_mocked_client(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", False)
    monkeypatch.setattr(google_oauth, "is_configured", lambda: True)
    token = SimpleNamespace(
        status_code=200,
        json=lambda: {"access_token": "new-token", "expires_in": 3600},
        raise_for_status=lambda: None,
    )
    userinfo = SimpleNamespace(json=lambda: {"email": "user@example.invalid"})
    post, get = _Recorder(token), _Recorder(userinfo)
    monkeypatch.setattr(google_oauth.httpx, "post", post)
    monkeypatch.setattr(google_oauth.httpx, "get", get)
    monkeypatch.setattr(google_oauth, "_save_tokens", lambda db, data, email: None)

    assert google_oauth.exchange_code("placeholder-code", _Db(None)) == {
        "connected": True,
        "email": "user@example.invalid",
    }
    assert len(post.calls) == 1 and len(get.calls) == 1


# --- Google data GET (Gmail, Calendar, classroom sync) ----------------------


def test_google_data_get_local_only_makes_no_request(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    monkeypatch.setattr(google_oauth, "is_configured", lambda: True)
    recorder = _Recorder()
    monkeypatch.setattr(google_oauth.httpx, "get", recorder)

    url = "https://www.googleapis.com/gmail/v1/users/me/profile"
    assert google_oauth.authorized_get(url, _Db(_fresh_google_row())) is None
    assert recorder.calls == [], "the mocked HTTP client must never be called"


def test_google_data_get_local_only_off_reaches_mocked_client(monkeypatch):
    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", False)
    monkeypatch.setattr(google_oauth, "is_configured", lambda: True)
    response = SimpleNamespace(
        status_code=200, json=lambda: {"items": []}, raise_for_status=lambda: None, text=""
    )
    recorder = _Recorder(response)
    monkeypatch.setattr(google_oauth.httpx, "get", recorder)

    url = "https://www.googleapis.com/gmail/v1/users/me/profile"
    assert google_oauth.authorized_get(url, _Db(_fresh_google_row())) == {"items": []}
    assert len(recorder.calls) == 1


# --- catch-all: every raw httpx call site in app/ is gated or allowlisted ---

# Raw httpx request calls in app/, keyed "relative/path.py:function". Each entry
# names why the site is safe: gated (it returns before any request when
# KB_LOCAL_ONLY is on), or reached only through a gated caller.
RAW_HTTPX_ALLOWLIST: dict[str, str] = {
    "services/outbound.py:client": "model client: GuardedTransport checks every hop",
    "services/kb/web_clip.py:fetch": "pinned transport behind fetch_and_extract, which refuses first",
    "services/kb/arxiv.py:fetch_arxiv_metadata": "gated: returns None before the request",
    "services/google_oauth.py:exchange_code": "gated: raises before the request",
    "services/google_oauth.py:_refresh": "gated: returns None before the request",
    "services/google_oauth.py:authorized_get": "gated: returns None before the request",
    "services/kb/source_crawler.py:fetch_verified": "gated: returns a discovered record before the request",
    "services/kb/source_crawler.py:_ps_fetch_widgets": "reached only after fetch_verified returns crawled",
    "services/kb/portswigger_session.py:_gate_verdict": "gated: returns not-authenticated before the request",
    "services/kb/portswigger_session.py:_login_httpx": "gated: raises AuthError before the request",
}

_HTTPX_REQUEST_ATTRS = frozenset(
    {"Client", "AsyncClient", "get", "post", "put", "patch", "delete", "head", "options", "request", "stream"}
)


def _raw_httpx_sites(root: Path = APP_DIR) -> set[str]:
    """``rel/path.py:function`` for every httpx request call, or import, under ``root``."""
    sites: set[str] = set()
    for path in sorted(root.rglob("*.py")):
        rel = path.relative_to(root).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        parents = {child: parent for parent in ast.walk(tree) for child in ast.iter_child_nodes(parent)}
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom) and node.module == "httpx":
                if any(alias.name in _HTTPX_REQUEST_ATTRS for alias in node.names):
                    sites.add(f"{rel}:<import>")
                continue
            if not (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr in _HTTPX_REQUEST_ATTRS
                and isinstance(node.func.value, ast.Name)
                and node.func.value.id == "httpx"
            ):
                continue
            owner = parents.get(node)
            while owner is not None and not isinstance(owner, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Module)):
                owner = parents.get(owner)
            name = owner.name if isinstance(owner, (ast.FunctionDef, ast.AsyncFunctionDef)) else "<module>"
            sites.add(f"{rel}:{name}")
    return sites


def test_every_raw_httpx_call_site_is_gated_or_allowlisted():
    found = _raw_httpx_sites()
    assert found, "the scan found no httpx call sites, so it proves nothing"

    unlisted = sorted(found - set(RAW_HTTPX_ALLOWLIST))
    assert not unlisted, (
        "raw httpx call sites not on the allowlist (gate them on KB_LOCAL_ONLY or justify them): "
        + ", ".join(unlisted)
    )
    stale = sorted(set(RAW_HTTPX_ALLOWLIST) - found)
    assert not stale, "allowlist entries with no matching call site: " + ", ".join(stale)

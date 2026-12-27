"""Feature 5 — secure web page clipping.

Every test here is hermetic: DNS is a fake resolver and HTTP is a fake
transport. No test opens a socket. The SSRF cases assert the *decision* made
for each address form, and the pinning test asserts which IP the transport was
told to connect to.
"""

from __future__ import annotations

import gzip
import json
import socket

import pytest

from app.models import KbChunk, KbDocument
from app.services.kb import web_clip

AUTH = "Authorization"

PUBLIC_IP = "93.184.216.34"
UNIQUE_WORD = "zygomorphic"


# ---------------------------------------------------------------------------
# Test doubles
# ---------------------------------------------------------------------------


class FakeResolver:
    """Callable DNS resolver: host -> list of addresses (or an exception)."""

    def __init__(self, mapping=None, default=None):
        self.mapping = mapping or {}
        self.default = default
        self.calls: list[tuple[str, int]] = []

    def __call__(self, host: str, port: int):
        self.calls.append((host, port))
        value = self.mapping.get(host, self.default)
        if callable(value):
            return value(host, port)
        if isinstance(value, BaseException):
            raise value
        if value is None:
            raise socket.gaierror("no such host")
        return list(value)


class FakeResponse:
    def __init__(self, status_code=200, headers=None, chunks=None):
        self.status_code = status_code
        self.headers = {str(k).lower(): str(v) for k, v in (headers or {}).items()}
        self._chunks = list(chunks if chunks is not None else [b""])
        self.chunks_read = 0
        self.closed = False

    def iter_chunks(self):
        for chunk in self._chunks:
            self.chunks_read += 1
            yield chunk

    def close(self):
        self.closed = True


class FakeTransport:
    """Returns queued responses (or raises queued exceptions) per request."""

    def __init__(self, responses):
        self._responses = list(responses)
        self.requests = []
        self.timeouts = []

    def fetch(self, target, *, timeout):
        self.requests.append(target)
        self.timeouts.append(timeout)
        if not self._responses:
            raise AssertionError("unexpected extra fetch")
        item = self._responses.pop(0)
        if isinstance(item, BaseException):
            raise item
        return item


def html_page(
    title: str = "A Test Article",
    body: str = (
        "This paragraph explains the zygomorphic structure of certain flowers "
        "and why the petals are arranged symmetrically. It is long enough to be "
        "useful reading material for a knowledge base clip."
    ),
    *,
    language: str = "en-US",
    canonical: str | None = None,
    og_title: str | None = None,
    extra_head: str = "",
) -> bytes:
    head = [f"<title>{title}</title>"]
    if canonical:
        head.append(f'<link rel="canonical" href="{canonical}">')
    if og_title:
        head.append(f'<meta property="og:title" content="{og_title}">')
    head.append(extra_head)
    lang_attr = f' lang="{language}"' if language else ""
    return (
        f"<!doctype html><html{lang_attr}><head>" + "".join(head) + "</head><body>"
        f"<nav>Home About Contact</nav>"
        f"<article><h1>{title}</h1><p>{body}</p></article>"
        "<footer>Copyright notice</footer></body></html>"
    ).encode("utf-8")


def html_response(
    *,
    status=200,
    body: bytes | None = None,
    content_type="text/html; charset=utf-8",
    headers=None,
    chunks=None,
):
    merged = {"Content-Type": content_type}
    merged.update(headers or {})
    return FakeResponse(
        status_code=status,
        headers=merged,
        chunks=chunks if chunks is not None else [body if body is not None else html_page()],
    )


@pytest.fixture()
def net(monkeypatch):
    """Install fake DNS + transport for API-level clipping tests."""

    def install(resolver: FakeResolver, transport: FakeTransport):
        monkeypatch.setattr(web_clip, "DEFAULT_RESOLVER", resolver)
        monkeypatch.setattr(web_clip, "DEFAULT_TRANSPORT", transport)
        return resolver, transport

    return install


def _preview(url, resolver, transport):
    return web_clip.fetch_and_extract(url, resolver=resolver, transport=transport)


def _signup(client, uname="clip-user", email="clip@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={
            "name": "Clip",
            "username": uname,
            "email": email,
            "password": "pass123",
            "role": "student",
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _confirm_body(preview: dict) -> dict:
    return {
        "source_url": preview["source_url"],
        "canonical_url": preview["canonical_url"],
        "title": preview["title"],
        "content": preview["content"],
        "retrieved_at": preview["retrieved_at"],
        "language": preview["language"],
    }


# ---------------------------------------------------------------------------
# URL validation — parsing ambiguities and literal forms
# ---------------------------------------------------------------------------


class TestUrlValidation:
    @pytest.mark.parametrize(
        "url",
        [
            "",
            "   ",
            "not a url",
            "example.com/article",
            "http://",
            "http:///path",
            "http:// example.com/",
            "http://exa mple.com/",
        ],
    )
    def test_invalid_urls(self, url):
        with pytest.raises(web_clip.ClipError) as exc:
            web_clip.validate_url(url)
        assert exc.value.code == "invalid_url"

    @pytest.mark.parametrize(
        "url",
        [
            "file:///etc/passwd",
            "ftp://example.com/file",
            "javascript:alert(1)",
            "data:text/html,<p>hi</p>",
            "gopher://example.com/",
            "//example.com/no-scheme",
        ],
    )
    def test_unsupported_schemes(self, url):
        with pytest.raises(web_clip.ClipError) as exc:
            web_clip.validate_url(url)
        assert exc.value.code == "invalid_url"

    @pytest.mark.parametrize(
        "url",
        [
            "http://user:secret@example.com/",
            "http://user@example.com/",
            "https://@example.com/",
            "http://user:pass@127.0.0.1/",
        ],
    )
    def test_userinfo_is_rejected(self, url):
        with pytest.raises(web_clip.ClipError) as exc:
            web_clip.validate_url(url)
        assert exc.value.code == "invalid_url"

    @pytest.mark.parametrize(
        "url",
        [
            "http://127.0.0.1/",
            "http://127.1/",
            "http://127.0.0.1.1/",
            "http://2130706433/",  # decimal
            "http://0177.0.0.1/",  # octal
            "http://0x7f.0.0.1/",  # dotted hex
            "http://0x7f000001/",  # hex
            "http://017700000001/",  # octal integer
            "http://[::1]/",
            "http://[::ffff:127.0.0.1]/",
            "http://[::ffff:10.0.0.5]/",
            "http://[fd00:ec2::254]/",
            "http://[fe80::1]/",
            "http://169.254.169.254/latest/meta-data/",
        ],
    )
    def test_ip_literals_in_any_form_are_rejected(self, url):
        with pytest.raises(web_clip.ClipError) as exc:
            web_clip.validate_url(url)
        assert exc.value.code == "invalid_url"

    @pytest.mark.parametrize(
        "url",
        [
            "http://example.com./article",
            "http://example.com./",
            "http://example.com../",
            "http://localhost/",
            "http://localhost:8080/",
            "http://metadata.google.internal/computeMetadata/v1/",
            "http://metadata.google.internal./",
            "http://metadata.azure.com/",
            "http://metadata.tencentyun.com/",
            "http://metadata/",
            "http://printer.local/",
            "http://service.internal/",
        ],
    )
    def test_blocked_hostnames_and_trailing_dot(self, url):
        with pytest.raises(web_clip.ClipError) as exc:
            web_clip.validate_url(url)
        assert exc.value.code in {"invalid_url", "blocked_destination"}

    def test_ip_literal_host_never_reaches_dns(self):
        resolver = FakeResolver(default=[PUBLIC_IP])
        with pytest.raises(web_clip.ClipError):
            web_clip.fetch_and_extract(
                "http://0x7f000001/", resolver=resolver, transport=FakeTransport([])
            )
        assert resolver.calls == []

    def test_public_url_is_normalised(self):
        parsed = web_clip.validate_url("HTTPS://Example.COM:443/a/../b?q=1#frag")
        assert parsed.scheme == "https"
        assert parsed.host == "example.com"
        assert parsed.normalized_url == "https://example.com/a/../b?q=1"

    def test_url_length_is_bounded(self):
        with pytest.raises(web_clip.ClipError) as exc:
            web_clip.validate_url("https://example.com/" + "a" * 4000)
        assert exc.value.code == "invalid_url"


# ---------------------------------------------------------------------------
# DNS answers — every answer must be public
# ---------------------------------------------------------------------------


class TestDnsValidation:
    @pytest.mark.parametrize(
        "address",
        [
            "127.0.0.1",
            "127.10.20.30",
            "10.0.0.1",
            "10.255.255.254",
            "172.16.0.1",
            "172.31.255.254",
            "192.168.0.1",
            "192.168.255.254",
            "100.64.0.1",
            "100.127.255.254",
            "169.254.1.1",
            "169.254.169.254",
            "0.0.0.0",
            "224.0.0.1",
            "255.255.255.255",
            "192.0.2.10",
            "198.51.100.10",
            "203.0.113.10",
            "198.18.0.1",
            "::1",
            "::",
            "fc00::1",
            "fd12:3456::1",
            "fe80::1",
            "fec0::1",
            "fd00:ec2::254",
            "2001:db8::1",
            "3fff::1",
            "ff02::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.5",
            "::ffff:192.168.1.10",
            "::ffff:169.254.169.254",
            "::127.0.0.1",
            "::10.0.0.5",
            "::ffff:0:127.0.0.1",
            "::ffff:0:10.0.0.5",
        ],
    )
    def test_prohibited_resolved_addresses(self, address):
        resolver = FakeResolver({"example.com": [address]})
        transport = FakeTransport([html_response()])
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/article", resolver, transport)
        assert exc.value.code == "blocked_destination"
        assert transport.requests == []

    def test_any_private_answer_rejects_the_whole_request(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP, "10.0.0.5"]})
        transport = FakeTransport([html_response()])
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/article", resolver, transport)
        assert exc.value.code == "blocked_destination"
        assert transport.requests == []

    def test_ipv6_private_answer_rejects_even_with_a_public_ipv4(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP, "fd00::1"]})
        transport = FakeTransport([html_response()])
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/article", resolver, transport)
        assert exc.value.code == "blocked_destination"
        assert transport.requests == []

    def test_dns_failure_is_generic(self):
        resolver = FakeResolver({"example.com": socket.gaierror("nxdomain")})
        transport = FakeTransport([])
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/article", resolver, transport)
        assert exc.value.code == "fetch_failed"
        assert "nxdomain" not in exc.value.message

    def test_empty_dns_answer_is_generic(self):
        resolver = FakeResolver({"example.com": []})
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/article", resolver, FakeTransport([]))
        assert exc.value.code == "fetch_failed"

    def test_dns_rebinding_uses_the_first_validated_ip(self):
        answers = iter([PUBLIC_IP, "10.0.0.5"])

        def rebinding(host, port):
            return [next(answers)]

        resolver = FakeResolver({"example.com": rebinding})
        transport = FakeTransport([html_response()])
        preview = _preview("https://example.com/article", resolver, transport)
        assert preview["title"] == "A Test Article"
        assert len(resolver.calls) == 1
        assert len(transport.requests) == 1
        assert transport.requests[0].ip == PUBLIC_IP
        assert transport.requests[0].host == "example.com"
        assert transport.requests[0].scheme == "https"


# ---------------------------------------------------------------------------
# Pinning, header hygiene, redirects
# ---------------------------------------------------------------------------


class TestFetchAndRedirects:
    def test_pinned_transport_receives_validated_ip_and_original_host(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport([html_response()])
        preview = _preview("https://example.com/article?x=1", resolver, transport)
        target = transport.requests[0]
        assert target.ip == PUBLIC_IP
        assert target.host == "example.com"
        assert target.port == 443
        assert target.host_header == "example.com"
        assert target.path_query == "/article?x=1"
        assert preview["source_url"] == "https://example.com/article?x=1"

    def test_default_transport_pins_ip_and_preserves_host_and_sni(self):
        import httpx

        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        target = web_clip.resolve_target(
            web_clip.validate_url("https://example.com/article?x=1"), resolver
        )
        seen = {}

        def handler(request):
            seen["url"] = request.url
            seen["host"] = request.headers.get("host")
            seen["sni"] = request.extensions.get("sni_hostname")
            seen["cookie"] = request.headers.get("cookie")
            seen["auth"] = request.headers.get("authorization")
            seen["ua"] = request.headers.get("user-agent")
            return httpx.Response(
                200,
                headers={"Content-Type": "text/html"},
                stream=httpx.ByteStream(html_page()),
            )

        transport = web_clip.PinnedHTTPTransport(inner_transport=httpx.MockTransport(handler))
        raw = transport.fetch(target, timeout=15)
        try:
            body = b"".join(raw.iter_chunks())
        finally:
            raw.close()

        assert str(seen["url"].host) == PUBLIC_IP
        assert seen["url"].scheme == "https"
        assert seen["url"].path == "/article"
        assert seen["url"].query == b"x=1"
        assert seen["host"] == "example.com"
        assert seen["sni"] == "example.com"
        assert seen["cookie"] is None
        assert seen["auth"] is None
        assert seen["ua"] == web_clip.USER_AGENT
        assert "A Test Article" in body.decode("utf-8", errors="replace")

    def test_non_default_port_is_kept_and_pinned(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport([html_response()])
        _preview("http://example.com:8080/x", resolver, transport)
        target = transport.requests[0]
        assert target.port == 8080
        assert target.ip == PUBLIC_IP
        assert target.host_header == "example.com:8080"
        assert transport.timeouts[0] <= 15.0

    def test_no_cookies_authorization_or_session_headers_are_sent(self):
        # The transport only receives the planned target; the default transport
        # builds its own allow-list of headers. Assert the planned target has
        # no header bag to smuggle cookies through.
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport([html_response()])
        _preview("https://example.com/", resolver, transport)
        target = transport.requests[0]
        assert not hasattr(target, "headers")
        assert web_clip.REQUEST_HEADERS["Accept"].startswith("text/html")
        assert "Cookie" not in web_clip.REQUEST_HEADERS
        assert "Authorization" not in web_clip.REQUEST_HEADERS
        assert web_clip.REQUEST_HEADERS["User-Agent"] == web_clip.USER_AGENT
        assert "python" not in web_clip.USER_AGENT.lower()

    def test_redirect_is_resolved_validated_and_pinned(self):
        resolver = FakeResolver(
            {"example.com": [PUBLIC_IP], "other.example": ["93.184.216.35"]}
        )
        transport = FakeTransport(
            [
                html_response(status=302, headers={"Location": "https://other.example/x"}),
                html_response(body=html_page("Redirected")),
            ]
        )
        preview = _preview("https://example.com/start", resolver, transport)
        assert preview["title"] == "Redirected"
        assert [t.host for t in transport.requests] == ["example.com", "other.example"]
        assert transport.requests[1].ip == "93.184.216.35"

    def test_redirect_to_private_address_is_blocked(self):
        resolver = FakeResolver(
            {"example.com": [PUBLIC_IP], "internal.example": ["10.0.0.5"]}
        )
        transport = FakeTransport(
            [html_response(status=302, headers={"Location": "http://internal.example/secret"})]
        )
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/start", resolver, transport)
        assert exc.value.code == "blocked_destination"
        assert len(transport.requests) == 1
        assert "10.0.0.5" not in exc.value.message

    def test_redirect_to_localhost_is_blocked(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport(
            [html_response(status=302, headers={"Location": "http://localhost/admin"})]
        )
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/start", resolver, transport)
        assert exc.value.code == "blocked_destination"
        assert len(transport.requests) == 1

    def test_redirect_to_metadata_ip_is_blocked(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport(
            [
                html_response(
                    status=302,
                    headers={"Location": "http://169.254.169.254/latest/meta-data/"},
                )
            ]
        )
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/start", resolver, transport)
        assert exc.value.code == "blocked_destination"
        assert len(transport.requests) == 1

    def test_redirect_to_file_scheme_is_blocked(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport(
            [html_response(status=301, headers={"Location": "file:///etc/passwd"})]
        )
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/start", resolver, transport)
        assert exc.value.code == "blocked_destination"
        assert len(transport.requests) == 1

    def test_redirect_loop_is_detected(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport(
            [
                html_response(status=302, headers={"Location": "https://example.com/b"}),
                html_response(status=302, headers={"Location": "https://example.com/a"}),
            ]
        )
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/a", resolver, transport)
        assert exc.value.code == "fetch_failed"
        assert "loop" in exc.value.message.lower()

    def test_redirect_chain_longer_than_five_is_rejected(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        responses = [
            html_response(status=302, headers={"Location": f"https://example.com/{i + 1}"})
            for i in range(6)
        ]
        transport = FakeTransport(responses)
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/0", resolver, transport)
        assert exc.value.code == "fetch_failed"
        assert "redirect" in exc.value.message.lower()
        assert len(transport.requests) == 6  # 1 original + 5 followed

    def test_five_redirects_are_allowed(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        responses = [
            html_response(status=302, headers={"Location": f"https://example.com/{i + 1}"})
            for i in range(5)
        ] + [html_response(body=html_page("Final"))]
        transport = FakeTransport(responses)
        preview = _preview("https://example.com/0", resolver, transport)
        assert preview["title"] == "Final"
        assert len(transport.requests) == 6

    def test_https_to_http_downgrade_is_rejected(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport(
            [html_response(status=302, headers={"Location": "http://example.com/plain"})]
        )
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/start", resolver, transport)
        assert exc.value.code == "blocked_destination"
        assert len(transport.requests) == 1

    def test_http_to_https_redirect_is_allowed(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport(
            [
                html_response(status=302, headers={"Location": "https://example.com/secure"}),
                html_response(body=html_page("Secure")),
            ]
        )
        preview = _preview("http://example.com/plain", resolver, transport)
        assert preview["title"] == "Secure"
        assert len(transport.requests) == 2

    def test_redirect_without_location_is_a_fetch_failure(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport([html_response(status=302)])
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/start", resolver, transport)
        assert exc.value.code == "fetch_failed"

    def test_http_error_response_is_generic(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport([html_response(status=404)])
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/start", resolver, transport)
        assert exc.value.code == "fetch_failed"
        assert "404" not in exc.value.message

    def test_transport_timeout_maps_to_timeout(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport([web_clip.TransportTimeout("slow")])
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/start", resolver, transport)
        assert exc.value.code == "timed_out"
        assert "slow" not in exc.value.message

    def test_transport_network_error_maps_to_fetch_failed(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport([web_clip.TransportError("connection reset")])
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/start", resolver, transport)
        assert exc.value.code == "fetch_failed"
        assert "reset" not in exc.value.message

    def test_total_timeout_is_enforced_while_streaming(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport([html_response(chunks=[html_page()])])
        ticks = iter([0.0, 0.0, 16.0, 16.0, 16.0])

        def clock():
            return next(ticks, 16.0)

        with pytest.raises(web_clip.ClipError) as exc:
            web_clip.fetch_and_extract(
                "https://example.com/start",
                resolver=resolver,
                transport=transport,
                clock=clock,
            )
        assert exc.value.code == "timed_out"


# ---------------------------------------------------------------------------
# Response limits and content type
# ---------------------------------------------------------------------------


class TestResponseLimits:
    def test_oversized_response_stops_while_streaming(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        chunks = [b"x" * 600_000 for _ in range(12)]
        response = html_response(chunks=chunks)
        transport = FakeTransport([response])
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/big", resolver, transport)
        assert exc.value.code == "too_large"
        assert response.chunks_read < len(chunks)
        assert response.closed is True

    def test_content_length_over_cap_is_rejected_before_reading(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        response = html_response(
            chunks=[b"x" * 100],
            headers={"Content-Length": str(web_clip.MAX_RESPONSE_BYTES + 1)},
        )
        transport = FakeTransport([response])
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/big", resolver, transport)
        assert exc.value.code == "too_large"
        assert response.chunks_read == 0

    def test_gzip_bomb_is_bounded_after_decompression(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        bomb = gzip.compress(b"<html><body><p>" + b"a" * (6 * 1024 * 1024) + b"</p></body></html>")
        response = html_response(
            chunks=[bomb],
            headers={"Content-Encoding": "gzip", "Content-Length": str(len(bomb))},
        )
        transport = FakeTransport([response])
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/bomb", resolver, transport)
        assert exc.value.code == "too_large"

    def test_non_html_content_type_is_rejected(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport(
            [html_response(body=b"%PDF-1.7", content_type="application/pdf")]
        )
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/file.pdf", resolver, transport)
        assert exc.value.code == "unsupported_content"

    def test_missing_content_type_is_rejected(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        response = FakeResponse(
            status_code=200, headers={}, chunks=[html_page()]
        )
        transport = FakeTransport([response])
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/", resolver, transport)
        assert exc.value.code == "unsupported_content"

    def test_plain_text_is_rejected(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport(
            [html_response(body=b"just text", content_type="text/plain")]
        )
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/", resolver, transport)
        assert exc.value.code == "unsupported_content"

    def test_xhtml_is_accepted(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport(
            [html_response(content_type="application/xhtml+xml; charset=utf-8")]
        )
        preview = _preview("https://example.com/", resolver, transport)
        assert preview["title"] == "A Test Article"

    def test_response_error_does_not_leak_body(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport(
            [FakeResponse(status_code=500, headers={"Content-Type": "text/html"}, chunks=[b"secret internal trace"])]
        )
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/", resolver, transport)
        assert "secret internal trace" not in exc.value.message


# ---------------------------------------------------------------------------
# Extraction
# ---------------------------------------------------------------------------


class TestExtraction:
    def test_title_prefers_og_title(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport(
            [html_response(body=html_page(og_title="OG Headline"))]
        )
        preview = _preview("https://example.com/", resolver, transport)
        assert preview["title"] == "OG Headline"

    def test_title_falls_back_to_title_tag_then_h1(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        body = b"<html><head></head><body><article><h1>Heading Only</h1><p>" + b"long enough words " * 20 + b"</p></article></body></html>"
        transport = FakeTransport([html_response(body=body)])
        preview = _preview("https://example.com/", resolver, transport)
        assert preview["title"] == "Heading Only"

    def test_language_is_extracted_and_normalised(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport([html_response(body=html_page(language="EN-us"))])
        preview = _preview("https://example.com/", resolver, transport)
        assert preview["language"] == "en-us"

    def test_markdown_preserves_structure_and_unicode(self):
        body = (
            "<html><head><title>Café</title><meta charset='utf-8'></head><body><article>"
            "<h2>Résumé</h2><p>Naïve café — 日本語のテキスト with enough words to pass "
            "the minimum readable length threshold for clipping, plus more text here "
            "so the article comfortably exceeds the minimum length requirement.</p>"
            "<ul><li>One</li><li>Two</li></ul><pre><code>x = 1</code></pre>"
            "</article></body></html>"
        ).encode("utf-8")
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport([html_response(body=body)])
        preview = _preview("https://example.com/", resolver, transport)
        assert "Résumé" in preview["content"]
        assert "日本語" in preview["content"]
        assert "## Résumé" in preview["content"]
        assert "- One" in preview["content"]
        assert "```" in preview["content"]

    def test_canonical_url_is_validated_and_kept(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport(
            [html_response(body=html_page(canonical="/clean-article"))]
        )
        preview = _preview("https://example.com/dirty?utm=1", resolver, transport)
        assert preview["canonical_url"] == "https://example.com/clean-article"

    def test_canonical_url_to_private_address_is_ignored(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP], "internal.example": ["10.0.0.5"]})
        transport = FakeTransport(
            [
                html_response(
                    body=html_page(canonical="http://internal.example/admin")
                )
            ]
        )
        preview = _preview("https://example.com/article", resolver, transport)
        assert preview["canonical_url"] is None
        assert any("canonical" in w.lower() for w in preview["warnings"])
        # The canonical URL is metadata only; it is never fetched.
        assert len(transport.requests) == 1

    def test_canonical_url_with_file_scheme_is_ignored(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport(
            [html_response(body=html_page(canonical="file:///etc/passwd"))]
        )
        preview = _preview("https://example.com/article", resolver, transport)
        assert preview["canonical_url"] is None

    def test_malformed_html_still_extracts_content(self):
        body = (
            b"<html><head><title>Broken</title><body><article><p>unclosed paragraph "
            b"with enough readable material to pass the minimum threshold for a clip, "
            b"and even more words to be safe and ensure the extracted text is over the "
            b"minimum length<div><p>another paragraph"
        )
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport([html_response(body=body)])
        preview = _preview("https://example.com/", resolver, transport)
        assert preview["title"] == "Broken"
        assert "unclosed paragraph" in preview["content"]

    def test_empty_extraction_is_reported(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        body = b"<html><head><title>Empty</title></head><body><script>var x=1;</script></body></html>"
        transport = FakeTransport([html_response(body=body)])
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/", resolver, transport)
        assert exc.value.code == "empty_content"

    def test_too_short_extraction_is_reported(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        body = b"<html><head><title>Short</title></head><body><p>Hi.</p></body></html>"
        transport = FakeTransport([html_response(body=body)])
        with pytest.raises(web_clip.ClipError) as exc:
            _preview("https://example.com/", resolver, transport)
        assert exc.value.code == "too_short"
        assert str(web_clip.MIN_CONTENT_CHARS) in exc.value.message

    def test_content_is_capped_with_a_warning(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        body = html_page(body="word " * (web_clip.MAX_CLIP_CHARS + 5000))
        transport = FakeTransport([html_response(body=body)])
        preview = _preview("https://example.com/", resolver, transport)
        assert len(preview["content"]) <= web_clip.MAX_CLIP_CHARS + 200
        assert any("truncated" in w.lower() for w in preview["warnings"])

    def test_clip_drops_css_hidden_text(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        body = html_page().decode().replace(
            "</article>",
            '<p style="display: none">HIDDEN-MARKER-ONE</p>'
            '<p style="visibility:hidden">HIDDEN-MARKER-TWO</p></article>',
        ).encode()
        transport = FakeTransport([html_response(body=body)])
        preview = _preview("https://example.com/", resolver, transport)
        assert "zygomorphic" in preview["content"]
        assert "HIDDEN-MARKER-ONE" not in preview["content"]
        assert "HIDDEN-MARKER-TWO" not in preview["content"]

    def test_clip_drops_hidden_attribute(self):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        body = html_page().decode().replace(
            "</article>", "<p hidden>HIDDEN-MARKER-THREE</p></article>"
        ).encode()
        transport = FakeTransport([html_response(body=body)])
        preview = _preview("https://example.com/", resolver, transport)
        assert "zygomorphic" in preview["content"]
        assert "HIDDEN-MARKER-THREE" not in preview["content"]

    @pytest.mark.parametrize(
        "style", ["width:0", "height: 0px", "left:-9999px", "text-indent: -12345px"]
    )
    def test_clip_drops_zero_size_and_off_screen_inline_styles(self, style):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        body = html_page().decode().replace(
            "</article>", f'<p style="{style}">HIDDEN-MARKER-FOUR</p></article>'
        ).encode()
        transport = FakeTransport([html_response(body=body)])
        preview = _preview("https://example.com/", resolver, transport)
        assert "zygomorphic" in preview["content"]
        assert "HIDDEN-MARKER-FOUR" not in preview["content"]

    @pytest.mark.parametrize(
        "style",
        [
            "width:0 !important",
            "height:0.0px",
            "width:0em",
            "height:0%",
            "max-height:0",
            "width:0;height:50px",
            "DISPLAY:/**/NONE",
            "visibility:hidden !important",
            "left:-999px",
            "left:-9999em",
            "top:-1000px",
            "text-indent:-2in",
            "opacity:0",
            "opacity:0.0",
            "font-size:0",
            "color:transparent",
            "clip:rect(0,0,0,0)",
            "clip-path:inset(100%)",
        ],
    )
    def test_clip_drops_hidden_style_variants(self, style):
        body = html_page().decode().replace(
            "</article>", f'<p style="{style}">HIDDEN-MARKER-VARIANT</p></article>'
        ).encode()
        preview = _preview("https://example.com/", FakeResolver({"example.com": [PUBLIC_IP]}),
                           FakeTransport([html_response(body=body)]))
        assert "zygomorphic" in preview["content"]
        assert "HIDDEN-MARKER-VARIANT" not in preview["content"]

    @pytest.mark.parametrize(
        "style",
        [
            "width:0.5px",
            "height:10px",
            "left:-5px",
            "left:-1.5em",
            "text-indent:0",
            "opacity:0.5",
            "font-size:0.5em",
            "color:red",
            "clip:rect(0,10px,10px,0)",
        ],
    )
    def test_clip_keeps_visible_style_variants(self, style):
        body = html_page().decode().replace(
            "</article>", f'<p style="{style}">VISIBLE-MARKER-VARIANT</p></article>'
        ).encode()
        preview = _preview("https://example.com/", FakeResolver({"example.com": [PUBLIC_IP]}),
                           FakeTransport([html_response(body=body)]))
        assert "VISIBLE-MARKER-VARIANT" in preview["content"]


# ---------------------------------------------------------------------------
# API: preview, confirm, duplicates, ingestion, search attribution
# ---------------------------------------------------------------------------


class TestClipApi:
    def test_preview_returns_metadata_without_storing(self, client, db_session, net):
        resolver, _ = net(FakeResolver({"example.com": [PUBLIC_IP]}), FakeTransport([html_response()]))
        resp = client.post("/api/kb/clips/preview", json={"url": "https://example.com/article"})
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["title"] == "A Test Article"
        assert data["source_url"] == "https://example.com/article"
        assert data["retrieved_at"]
        assert data["length"] == len(data["content"])
        assert data["content_preview"]
        assert data["warnings"] == []
        assert db_session.query(KbDocument).count() == 0
        assert len(resolver.calls) == 1

    def test_confirm_saves_chunks_embeds_and_is_searchable(self, client, db_session, net, monkeypatch):
        resolver, transport = net(
            FakeResolver({"example.com": [PUBLIC_IP]}),
            FakeTransport([html_response(), html_response()]),
        )
        embedded = []
        monkeypatch.setattr(
            web_clip, "embed_after_ingest", lambda db, uid, ids: embedded.append((uid, list(ids))) or {}
        )
        monkeypatch.setattr(web_clip.lifecycle, "schedule_refresh", lambda *a, **k: None)

        preview = client.post(
            "/api/kb/clips/preview", json={"url": "https://example.com/article"}
        ).json()
        resp = client.post("/api/kb/clips/confirm", json=_confirm_body(preview))
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["deduped"] is False
        doc = data["document"]
        assert doc["source_url"] == "https://example.com/article"
        assert doc["title"] == "A Test Article"
        assert doc["chunk_count"] >= 1
        assert doc["status"] == "unchanged"
        assert doc["metadata"]["retrieved_at"] == preview["retrieved_at"]
        assert doc["metadata"]["canonical_url"] is None

        stored = db_session.query(KbDocument).filter(KbDocument.id == doc["id"]).one()
        assert stored.content_hash
        assert db_session.query(KbChunk).filter(KbChunk.document_id == stored.id).count() >= 1
        assert embedded and embedded[0][1] == [stored.id]

        search = client.post(
            "/api/kb/search",
            json={"query": UNIQUE_WORD, "mode": "keyword"},
        )
        assert search.status_code == 200, search.text
        items = search.json()["items"]
        assert items, "the clipped document was not indexed for search"
        assert items[0]["document_id"] == stored.id
        assert items[0]["source_url"] == "https://example.com/article"

    def test_confirm_runs_fts_on_the_request_connection(self, client, db_session, net, monkeypatch):
        # W-L(1): the FTS self-heal must get the request session's connection, not the pooled engine.
        from sqlalchemy.engine import Connection

        seen: list[type] = []
        real_ensure = web_clip.fts.ensure_fts_schema_for

        def spy(bind):
            seen.append(type(bind))
            return real_ensure(bind)

        monkeypatch.setattr(web_clip.fts, "ensure_fts_schema_for", spy)
        net(FakeResolver({"example.com": [PUBLIC_IP]}), FakeTransport([html_response(), html_response()]))
        monkeypatch.setattr(web_clip, "embed_after_ingest", lambda db, uid, ids: {})
        monkeypatch.setattr(web_clip.lifecycle, "schedule_refresh", lambda *a, **k: None)

        preview = client.post("/api/kb/clips/preview", json={"url": "https://example.com/article"}).json()
        resp = client.post("/api/kb/clips/confirm", json=_confirm_body(preview))
        assert resp.status_code == 200, resp.text
        assert seen and all(issubclass(t, Connection) for t in seen), seen

    @pytest.mark.parametrize(
        "refetched_body",
        [
            pytest.param(html_page(), id="tampered-payload"),
            pytest.param(html_page("Page Changed Since Preview"), id="page-changed"),
        ],
    )
    def test_confirm_rejects_content_not_matching_fetch(
        self, client, db_session, net, monkeypatch, refetched_body
    ):
        # Preview fetch, then the confirm-time re-fetch. Tampered payload (first
        # case) and a page that changed after preview (second case) must both be refused.
        net(
            FakeResolver({"example.com": [PUBLIC_IP]}),
            FakeTransport([html_response(), html_response(body=refetched_body)]),
        )
        monkeypatch.setattr(web_clip, "embed_after_ingest", lambda *a, **k: {})
        monkeypatch.setattr(web_clip.lifecycle, "schedule_refresh", lambda *a, **k: None)
        preview = client.post(
            "/api/kb/clips/preview", json={"url": "https://example.com/article"}
        ).json()
        body = _confirm_body(preview)
        body["content"] = body["content"] + " Sentence the page never contained."
        resp = client.post("/api/kb/clips/confirm", json=body)
        assert resp.status_code == 409, resp.text
        assert db_session.query(KbDocument).count() == 0

    def test_confirm_refuses_rebinding_between_check_and_refetch(self, client, db_session, monkeypatch):
        # R7: the re-fetch resolves again. A name that answers public for the confirm check and
        # private for the re-fetch must be refused by the real fetch path, not the test double.
        from app.services.security import decode_bearer_token

        uid = decode_bearer_token(_signup(client, "rebind-user", "rebind@test.com"))["user_id"]
        answers = [[PUBLIC_IP], ["10.0.0.5"]]

        def rebinding_resolver(host, port):
            return answers.pop(0) if len(answers) > 1 else answers[0]

        monkeypatch.setattr(web_clip, "DEFAULT_TRANSPORT", FakeTransport([]))
        content = "A sufficiently long excerpt about zygomorphic flowers. " * 4
        with pytest.raises(web_clip.ClipError) as exc:
            web_clip.confirm_clip(
                db_session, uid,
                {"source_url": "https://example.com/article", "content": content, "title": "T"},
                resolver=rebinding_resolver,
            )
        assert exc.value.code == "blocked_destination"
        assert db_session.query(KbDocument).count() == 0

    def test_confirm_is_owner_scoped(self, client, db_session, net, monkeypatch):
        net(
            FakeResolver({"example.com": [PUBLIC_IP]}),
            FakeTransport([html_response()] * 4),
        )
        monkeypatch.setattr(web_clip, "embed_after_ingest", lambda *a, **k: {})
        monkeypatch.setattr(web_clip.lifecycle, "schedule_refresh", lambda *a, **k: None)
        token_a = _signup(client, "clip-a", "clip-a@test.com")
        token_b = _signup(client, "clip-b", "clip-b@test.com")

        preview = client.post(
            "/api/kb/clips/preview",
            json={"url": "https://example.com/article"},
            headers={AUTH: f"Bearer {token_a}"},
        ).json()
        saved_a = client.post(
            "/api/kb/clips/confirm",
            json=_confirm_body(preview),
            headers={AUTH: f"Bearer {token_a}"},
        ).json()
        assert saved_a["deduped"] is False

        # B does not see A's document as a duplicate and gets its own copy.
        preview_b = client.post(
            "/api/kb/clips/preview",
            json={"url": "https://example.com/article"},
            headers={AUTH: f"Bearer {token_b}"},
        ).json()
        assert preview_b["duplicate_of_id"] is None
        saved_b = client.post(
            "/api/kb/clips/confirm",
            json=_confirm_body(preview_b),
            headers={AUTH: f"Bearer {token_b}"},
        ).json()
        assert saved_b["deduped"] is False
        assert saved_b["document"]["id"] != saved_a["document"]["id"]

    def test_duplicate_url_is_not_saved_twice(self, client, db_session, net, monkeypatch):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        transport = FakeTransport(
            [
                html_response(body=html_page("First copy")),
                html_response(body=html_page("First copy")),  # confirm re-fetch
                html_response(body=html_page("Second copy")),
            ]
        )
        net(resolver, transport)
        monkeypatch.setattr(web_clip, "embed_after_ingest", lambda *a, **k: {})
        monkeypatch.setattr(web_clip.lifecycle, "schedule_refresh", lambda *a, **k: None)

        first = client.post("/api/kb/clips/preview", json={"url": "https://example.com/article"}).json()
        saved = client.post("/api/kb/clips/confirm", json=_confirm_body(first)).json()
        assert saved["deduped"] is False

        second = client.post("/api/kb/clips/preview", json={"url": "https://example.com/article"}).json()
        assert second["duplicate_of_id"] == saved["document"]["id"]
        assert any("already" in w.lower() for w in second["warnings"])

        dup = client.post("/api/kb/clips/confirm", json=_confirm_body(second)).json()
        assert dup["deduped"] is True
        assert dup["duplicate_of_id"] == saved["document"]["id"]
        assert dup["duplicate_reason"] == "url"
        assert db_session.query(KbDocument).count() == 1
        # Never overwritten silently: the original content and title survive.
        doc = db_session.get(KbDocument, saved["document"]["id"])
        assert doc.title == "First copy"
        assert "First copy" in doc.extracted_text

    def test_duplicate_content_hash_is_not_saved_twice(self, client, db_session, net, monkeypatch):
        net(
            FakeResolver({"a.example": [PUBLIC_IP], "b.example": [PUBLIC_IP]}),
            FakeTransport([html_response(body=html_page("Same"))] * 3),
        )
        monkeypatch.setattr(web_clip, "embed_after_ingest", lambda *a, **k: {})
        monkeypatch.setattr(web_clip.lifecycle, "schedule_refresh", lambda *a, **k: None)

        first = client.post("/api/kb/clips/preview", json={"url": "https://a.example/x"}).json()
        saved = client.post("/api/kb/clips/confirm", json=_confirm_body(first)).json()
        second = client.post("/api/kb/clips/preview", json={"url": "https://b.example/y"}).json()
        dup = client.post("/api/kb/clips/confirm", json=_confirm_body(second)).json()
        assert dup["deduped"] is True
        assert dup["duplicate_reason"] == "content"
        assert dup["duplicate_of_id"] == saved["document"]["id"]
        assert db_session.query(KbDocument).count() == 1

    @pytest.mark.parametrize(
        "url,status,fragment",
        [
            ("ftp://example.com/x", 400, "Invalid URL"),
            ("http://localhost/x", 403, "not allowed"),
            ("https://example.com/x", 415, "not HTML"),
            ("https://example.com/x", 413, "too large"),
            ("https://example.com/x", 504, "too long"),
            ("https://example.com/x", 422, "too little readable content"),
        ],
    )
    def test_preview_error_mapping(self, client, net, url, status, fragment):
        resolver = FakeResolver({"example.com": [PUBLIC_IP]})
        if status == 415:
            transport = FakeTransport(
                [html_response(body=b"%PDF", content_type="application/pdf")]
            )
        elif status == 413:
            transport = FakeTransport([html_response(chunks=[b"x" * (web_clip.MAX_RESPONSE_BYTES + 1)])])
        elif status == 504:
            transport = FakeTransport([web_clip.TransportTimeout("slow")])
        elif status == 422:
            transport = FakeTransport(
                [html_response(body=b"<html><title>Short</title><body><p>Hi</p></body></html>")]
            )
        else:
            transport = FakeTransport([html_response()])
        net(resolver, transport)
        resp = client.post("/api/kb/clips/preview", json={"url": url})
        assert resp.status_code == status, resp.text
        detail = resp.json()["detail"]
        assert fragment.lower() in detail.lower()
        assert "10.0.0.5" not in detail
        assert "127.0.0.1" not in detail

    def test_confirm_rejects_short_content_and_stores_nothing(self, client, db_session, net):
        net(FakeResolver({"example.com": [PUBLIC_IP]}), FakeTransport([]))
        resp = client.post(
            "/api/kb/clips/confirm",
            json={
                "source_url": "https://example.com/article",
                "title": "Tiny",
                "content": "too small",
                "retrieved_at": "2026-12-15T00:00:00Z",
            },
        )
        assert resp.status_code == 422
        assert db_session.query(KbDocument).count() == 0

    def test_confirm_revalidates_blocked_source_url(self, client, db_session, net):
        net(FakeResolver({"internal.example": ["10.0.0.5"]}), FakeTransport([]))
        resp = client.post(
            "/api/kb/clips/confirm",
            json={
                "source_url": "http://internal.example/article",
                "title": "Internal",
                "content": "word " * 100,
                "retrieved_at": "2026-12-15T00:00:00Z",
            },
        )
        assert resp.status_code == 403
        assert db_session.query(KbDocument).count() == 0

    def test_confirm_rejects_invalid_source_url(self, client, db_session, net):
        net(FakeResolver(default=[PUBLIC_IP]), FakeTransport([]))
        resp = client.post(
            "/api/kb/clips/confirm",
            json={
                "source_url": "file:///etc/passwd",
                "title": "Bad",
                "content": "word " * 100,
                "retrieved_at": "2026-12-15T00:00:00Z",
            },
        )
        assert resp.status_code == 400
        assert db_session.query(KbDocument).count() == 0

    def test_confirm_cleans_the_title(self, client, db_session, net, monkeypatch):
        net(FakeResolver({"example.com": [PUBLIC_IP]}), FakeTransport([html_response(), html_response()]))
        monkeypatch.setattr(web_clip, "embed_after_ingest", lambda *a, **k: {})
        monkeypatch.setattr(web_clip.lifecycle, "schedule_refresh", lambda *a, **k: None)
        preview = client.post("/api/kb/clips/preview", json={"url": "https://example.com/article"}).json()
        resp = client.post(
            "/api/kb/clips/confirm",
            json={
                "source_url": "https://example.com/article",
                "title": "  A\n title \x00 with   spaces  ",
                "content": preview["content"],
                "retrieved_at": "2026-12-15T00:00:00Z",
                "canonical_url": "https://example.com/canonical",
                "language": "EN",
            },
        )
        assert resp.status_code == 200, resp.text
        doc = resp.json()["document"]
        assert doc["title"] == "A title with spaces"
        assert doc["metadata"]["canonical_url"] == "https://example.com/canonical"
        assert doc["metadata"]["retrieved_at"] == "2026-12-15T00:00:00Z"
        assert doc["language"] == "en"

    def test_confirm_rejects_canonical_url_to_private_address(self, client, db_session, net, monkeypatch):
        net(
            FakeResolver({"example.com": [PUBLIC_IP], "internal.example": ["10.0.0.5"]}),
            FakeTransport([html_response(), html_response()]),
        )
        monkeypatch.setattr(web_clip, "embed_after_ingest", lambda *a, **k: {})
        monkeypatch.setattr(web_clip.lifecycle, "schedule_refresh", lambda *a, **k: None)
        preview = client.post("/api/kb/clips/preview", json={"url": "https://example.com/article"}).json()
        resp = client.post(
            "/api/kb/clips/confirm",
            json={
                "source_url": "https://example.com/article",
                "canonical_url": "http://internal.example/admin",
                "title": "Accepted",
                "content": preview["content"],
                "retrieved_at": "2026-12-15T00:00:00Z",
            },
        )
        assert resp.status_code == 200, resp.text
        doc = resp.json()["document"]
        assert doc["metadata"]["canonical_url"] is None
        assert any("canonical" in w.lower() for w in resp.json()["warnings"])

    def test_confirm_bad_retrieved_at_is_rejected(self, client, db_session, net):
        net(FakeResolver({"example.com": [PUBLIC_IP]}), FakeTransport([]))
        resp = client.post(
            "/api/kb/clips/confirm",
            json={
                "source_url": "https://example.com/article",
                "title": "Bad time",
                "content": "A sufficiently long excerpt. " * 10,
                "retrieved_at": "not-a-date",
            },
        )
        assert resp.status_code == 400
        assert db_session.query(KbDocument).count() == 0

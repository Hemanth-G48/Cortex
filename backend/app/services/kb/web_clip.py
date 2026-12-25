"""Feature 5 — secure web page clipping (validate → pin → fetch → extract).

Security posture (see FEATURE_5_WEB_CLIPPING_REPORT.md):

* Only ``http``/``https`` URLs with a hostname. IP literals in any form
  (dotted, decimal, octal, hex, IPv4-mapped/compatible IPv6), userinfo,
  trailing dots, encoded hosts and internal hostnames are rejected before DNS.
* DNS is resolved once per hop by :func:`resolve_target`; **every** A/AAAA
  answer must be a public address. The first validated address is pinned into
  :class:`ResolvedTarget` and the transport connects to that IP while keeping
  the original hostname for TLS SNI and the ``Host`` header. The hostname is
  never resolved a second time (DNS rebinding protection).
* Redirects are followed manually: each ``Location`` is parsed with the same
  URL rules, resolved and validated again, loops are rejected and only five
  redirects are followed. ``https`` → ``http`` downgrades are refused.
* No cookies, Authorization headers or session data are ever sent; the UA is
  fixed and identifies Cortex. Response size and decompressed size are capped
  while streaming, and connect/total timeouts are enforced.
* User-facing errors are generic categories; internal IPs, DNS answers,
  response bodies and stack traces never reach the caller.

Charset detection is adapted from DeepTutor's ``tools/web_fetch.py``
(Apache License 2.0; see ``app/services/deeptutor/NOTICE``).
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
import logging
import os
import re
import socket
import time
import uuid
import zlib
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Callable, Iterable
from urllib.parse import urljoin, urlsplit, urlunsplit

import httpx
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import settings
from app.models import KbDocument
from app.services import outbound
from app.services.ingestion import MAX_EXTRACTED_CHARS
from app.services.kb import KbService, fts, lifecycle
from app.services.kb.embedder import embed_after_ingest
from app.services.kb.pipeline import _parse_markdown_meta, ingest_document
from app.services.kb.web_extract import extract_article

logger = logging.getLogger(__name__)

# ── Limits and policy ────────────────────────────────────────────────────
ALLOWED_SCHEMES = frozenset({"http", "https"})
ALLOWED_CONTENT_TYPES = frozenset({"text/html", "application/xhtml+xml"})
MAX_URL_LENGTH = 1000  # fits KbDocument.source_url (String(1000))
MAX_REDIRECTS = 5
CONNECT_TIMEOUT = 5.0
TOTAL_TIMEOUT = 15.0
MAX_RESPONSE_BYTES = 5 * 1024 * 1024  # 5 MB of wire bytes
MAX_DECOMPRESSED_BYTES = 5 * 1024 * 1024  # 5 MB after decompression
MAX_CLIP_CHARS = MAX_EXTRACTED_CHARS  # 60,000 — same cap as ingestion
MIN_CONTENT_CHARS = 120  # non-whitespace characters
PREVIEW_CHARS = 600

# Generic product token only: no handle, URL or contact detail is sent to sites.
USER_AGENT = "Cortex-StudyApp/1.0"
# Strict allow-list: no Cookie, Authorization, Referer or session data.
REQUEST_HEADERS = {
    "User-Agent": USER_AGENT,
    "Accept": "text/html,application/xhtml+xml;q=0.9",
    "Accept-Encoding": "gzip, deflate",
    "Connection": "close",
}

_REDIRECT_STATUSES = frozenset({301, 302, 303, 307, 308})

_BLOCKED_HOSTS = frozenset(
    {
        "localhost",
        "localhost.localdomain",
        "ip6-localhost",
        "ip6-loopback",
        "metadata",
        "metadata.google.internal",
        "metadata.goog",
        "instance-data",
    }
)
_BLOCKED_HOST_SUFFIXES = (
    ".localhost",
    ".local",
    ".localdomain",
    ".internal",
    ".home.arpa",
)

# Cloud metadata addresses are covered by link-local/ULA too, but are listed
# explicitly so the policy is auditable.
_METADATA_ADDRESSES = frozenset(
    {
        ipaddress.ip_address("169.254.169.254"),
        ipaddress.ip_address("fd00:ec2::254"),
        ipaddress.ip_address("100.100.100.200"),
    }
)

_PROHIBITED_V4 = tuple(
    ipaddress.ip_network(net)
    for net in (
        "0.0.0.0/8",  # "this" network / unspecified
        "10.0.0.0/8",  # RFC1918
        "100.64.0.0/10",  # CGNAT / shared address space
        "127.0.0.0/8",  # loopback
        "169.254.0.0/16",  # link-local + cloud metadata
        "172.16.0.0/12",  # RFC1918
        "192.0.0.0/24",  # IETF protocol assignments
        "192.0.2.0/24",  # TEST-NET-1 (documentation)
        "192.88.99.0/24",  # 6to4 relay anycast
        "192.168.0.0/16",  # RFC1918
        "198.18.0.0/15",  # benchmarking
        "198.51.100.0/24",  # TEST-NET-2 (documentation)
        "203.0.113.0/24",  # TEST-NET-3 (documentation)
        "224.0.0.0/4",  # multicast
        "240.0.0.0/4",  # reserved / broadcast
    )
)

_PROHIBITED_V6 = tuple(
    ipaddress.ip_network(net)
    for net in (
        "::/128",  # unspecified
        "::1/128",  # loopback
        "fc00::/7",  # unique-local (includes fd00:ec2::254)
        "fe80::/10",  # link-local
        "fec0::/10",  # deprecated site-local
        "ff00::/8",  # multicast
        "2001:db8::/32",  # documentation
        "3fff::/20",  # documentation (RFC 9637)
        "2001:10::/28",  # ORCHID
        "2001:20::/28",  # ORCHIDv2
        "2002::/16",  # 6to4 (embedded IPv4)
        "2001::/32",  # Teredo (embedded IPv4)
        "::ffff:0:0:0/96",  # IPv4-translated
        "64:ff9b::/96",  # NAT64 well-known prefix
        "100::/64",  # discard-only
    )
)


class ClipError(Exception):
    """A clipping failure with a stable category and user-safe message."""

    _STATUS = {
        "invalid_url": 400,
        "invalid_request": 400,
        "blocked_destination": 403,
        "local_only": 403,
        "source_not_found": 404,
        "too_large": 413,
        "unsupported_content": 415,
        "empty_content": 422,
        "too_short": 422,
        "content_mismatch": 409,
        "timed_out": 504,
        "fetch_failed": 502,
    }

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message

    @property
    def status_code(self) -> int:
        return self._STATUS.get(self.code, 400)


# Generic user-facing categories — never include hosts, IPs or response bodies.
_MSG_INVALID_URL = "Invalid URL. Enter a complete http:// or https:// address."
_MSG_BLOCKED = "That destination is not allowed."
_MSG_UNSUPPORTED = "This page is not HTML, so it can't be clipped."
_MSG_TOO_LARGE = "The page is too large to clip."
_MSG_TIMEOUT = "The page took too long to respond."
_MSG_FETCH_FAILED = "The page could not be fetched."
_MSG_EMPTY = "No readable content was found on this page."
_MSG_TOO_SHORT = (
    f"This page has too little readable content to clip (minimum {MIN_CONTENT_CHARS} characters)."
)
_MSG_INVALID_REQUEST = "The clip request is not valid."
_MSG_CONTENT_MISMATCH = (
    "This page no longer matches the content you previewed. Preview it again before saving."
)
_MSG_SOURCE_NOT_FOUND = "Source not found."
_MSG_LOCAL_ONLY = (
    "KB_LOCAL_ONLY is on: web pages are not fetched. Turn KB_LOCAL_ONLY off to clip a page."
)


class TransportTimeout(Exception):
    """Raised by a transport when connect/read/total time is exceeded."""


class TransportError(Exception):
    """Raised by a transport for any other network failure."""


@dataclass(frozen=True)
class ParsedUrl:
    scheme: str
    host: str  # ASCII (IDNA) lower-case hostname
    port: int
    path_query: str
    normalized_url: str
    host_header: str


@dataclass(frozen=True)
class ResolvedTarget:
    scheme: str
    host: str
    port: int
    ip: str
    path_query: str
    normalized_url: str
    host_header: str
    pinned_url: str


@dataclass
class RawResponse:
    """Minimal streaming response returned by a transport."""

    status_code: int
    headers: dict[str, str]
    chunks: Iterable[bytes]
    closer: Callable[[], None]

    def iter_chunks(self):
        return self.chunks

    def close(self) -> None:
        self.closer()


# ---------------------------------------------------------------------------
# URL parsing and validation
# ---------------------------------------------------------------------------


def _looks_like_ip_literal(host: str) -> bool:
    """True for any IPv4/IPv6 literal, including legacy integer forms."""
    candidate = host.strip("[]")
    try:
        ipaddress.ip_address(candidate)
        return True
    except ValueError:
        pass
    # inet_aton accepts decimal, octal, hex and short IPv4 forms
    # (2130706433, 0177.0.0.1, 0x7f.0.0.1, 127.1).
    try:
        socket.inet_aton(candidate)
        return True
    except OSError:
        pass
    # Numeric-only labels are never valid public hostnames.
    if re.fullmatch(r"[0-9]+", candidate) or re.fullmatch(r"[0-9.]+", candidate):
        return True
    if re.fullmatch(r"0x[0-9a-f]+", candidate, re.I):
        return True
    return False


def _normalise_hostname(raw_host: str) -> str:
    """IDNA-normalise and syntactic-check a hostname (no DNS)."""
    host = raw_host.strip().lower()
    if not host:
        raise ClipError("invalid_url", _MSG_INVALID_URL)
    if any(ch.isspace() or ord(ch) < 0x20 or ord(ch) == 0x7F for ch in host):
        raise ClipError("invalid_url", _MSG_INVALID_URL)
    if "%" in host or "[" in host or "]" in host or "\\" in host:
        raise ClipError("invalid_url", _MSG_INVALID_URL)
    try:
        ascii_host = host.encode("idna").decode("ascii").lower()
    except UnicodeError as exc:
        raise ClipError("invalid_url", _MSG_INVALID_URL) from exc
    if not ascii_host or len(ascii_host) > 253:
        raise ClipError("invalid_url", _MSG_INVALID_URL)
    if ascii_host.startswith(".") or ascii_host.endswith(".") or ".." in ascii_host:
        raise ClipError("invalid_url", _MSG_INVALID_URL)
    labels = ascii_host.split(".")
    if any(not label or len(label) > 63 for label in labels):
        raise ClipError("invalid_url", _MSG_INVALID_URL)
    if not re.fullmatch(r"[a-z0-9.-]+", ascii_host):
        raise ClipError("invalid_url", _MSG_INVALID_URL)
    return ascii_host


def _blocked_hostname(host: str) -> bool:
    if host in _BLOCKED_HOSTS:
        return True
    if host.startswith("metadata."):
        return True
    return any(host.endswith(suffix) for suffix in _BLOCKED_HOST_SUFFIXES)


def validate_url(raw: str) -> ParsedUrl:
    """Validate URL syntax/ambiguities without touching the network."""
    if not isinstance(raw, str):
        raise ClipError("invalid_url", _MSG_INVALID_URL)
    url = raw.strip()
    if not url or len(url) > MAX_URL_LENGTH:
        raise ClipError("invalid_url", _MSG_INVALID_URL)
    if any(ch.isspace() or ord(ch) < 0x20 or ord(ch) == 0x7F for ch in url):
        raise ClipError("invalid_url", _MSG_INVALID_URL)
    if "\\" in url:
        raise ClipError("invalid_url", _MSG_INVALID_URL)

    try:
        split = urlsplit(url)
    except ValueError as exc:
        raise ClipError("invalid_url", _MSG_INVALID_URL) from exc

    scheme = split.scheme.lower()
    if scheme not in ALLOWED_SCHEMES:
        raise ClipError("invalid_url", _MSG_INVALID_URL)
    if not split.netloc:
        raise ClipError("invalid_url", _MSG_INVALID_URL)
    if "@" in split.netloc:
        # Reject userinfo outright (urlsplit would otherwise strip it).
        raise ClipError("invalid_url", _MSG_INVALID_URL)

    try:
        raw_host = split.hostname
    except ValueError as exc:
        raise ClipError("invalid_url", _MSG_INVALID_URL) from exc
    if not raw_host:
        raise ClipError("invalid_url", _MSG_INVALID_URL)

    host = _normalise_hostname(raw_host)
    if _looks_like_ip_literal(host):
        raise ClipError("invalid_url", _MSG_INVALID_URL)
    if _blocked_hostname(host):
        raise ClipError("blocked_destination", _MSG_BLOCKED)

    try:
        port = split.port
    except ValueError as exc:
        raise ClipError("invalid_url", _MSG_INVALID_URL) from exc
    if port is None:
        port = 443 if scheme == "https" else 80
    if port <= 0 or port > 65535:
        raise ClipError("invalid_url", _MSG_INVALID_URL)

    default_port = 443 if scheme == "https" else 80
    port_suffix = "" if port == default_port else f":{port}"
    netloc = f"{host}{port_suffix}"
    path = split.path or "/"
    path_query = path + (f"?{split.query}" if split.query else "")
    normalized_url = urlunsplit((scheme, netloc, path, split.query, ""))
    if len(normalized_url) > MAX_URL_LENGTH:
        raise ClipError("invalid_url", _MSG_INVALID_URL)
    return ParsedUrl(
        scheme=scheme,
        host=host,
        port=port,
        path_query=path_query,
        normalized_url=normalized_url,
        host_header=netloc,
    )


# ---------------------------------------------------------------------------
# Address policy and DNS resolution
# ---------------------------------------------------------------------------


def _prohibited_ipv4(ip: ipaddress.IPv4Address) -> bool:
    if ip in _METADATA_ADDRESSES:
        return True
    if any(ip in net for net in _PROHIBITED_V4):
        return True
    return bool(
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_unspecified
        or ip.is_reserved
        or not ip.is_global
    )


def is_prohibited_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    """True when an address must never be contacted by the clipper."""
    if isinstance(ip, ipaddress.IPv6Address):
        mapped = ip.ipv4_mapped
        if mapped is not None:
            return _prohibited_ipv4(mapped)
        # IPv4-compatible (deprecated ::a.b.c.d) and IPv4-translated forms.
        if ip.ipv4_mapped is None:
            value = int(ip)
            if value >> 32 == 0 and (value & 0xFFFFFFFF) != 0:
                return _prohibited_ipv4(ipaddress.IPv4Address(value & 0xFFFFFFFF))
        if _METADATA_ADDRESSES and ip in _METADATA_ADDRESSES:
            return True
        if any(ip in net for net in _PROHIBITED_V6):
            return True
        return bool(
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_multicast
            or ip.is_unspecified
            or ip.is_reserved
            or not ip.is_global
        )
    return _prohibited_ipv4(ip)


def resolve_hostname(host: str, port: int) -> list[str]:
    """Default DNS resolver — returns every A/AAAA answer for ``host``."""
    infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    addresses: list[str] = []
    for info in infos:
        try:
            address = str(info[4][0])
        except (IndexError, TypeError):
            continue
        if address and address not in addresses:
            addresses.append(address)
    return addresses


def resolve_target(
    parsed: ParsedUrl, resolver: Callable[[str, int], list[str]] | None = None
) -> ResolvedTarget:
    """Resolve ``parsed.host`` once and validate every returned address."""
    resolve = resolver if resolver is not None else DEFAULT_RESOLVER
    try:
        answers = resolve(parsed.host, parsed.port)
    except ClipError:
        raise
    except Exception as exc:  # noqa: BLE001 — DNS failure is a generic fetch error
        logger.info("Clip DNS resolution failed for %s: %s", parsed.host, type(exc).__name__)
        raise ClipError("fetch_failed", _MSG_FETCH_FAILED) from None

    if not answers:
        raise ClipError("fetch_failed", _MSG_FETCH_FAILED)

    validated: list[ipaddress.IPv4Address | ipaddress.IPv6Address] = []
    for raw_address in answers:
        candidate = str(raw_address).strip()
        if not candidate:
            raise ClipError("blocked_destination", _MSG_BLOCKED)
        if "%" in candidate:
            candidate = candidate.split("%", 1)[0]  # scope id on link-local
        try:
            ip = ipaddress.ip_address(candidate)
        except ValueError:
            # A resolver answer we cannot parse fails closed.
            raise ClipError("blocked_destination", _MSG_BLOCKED) from None
        if is_prohibited_ip(ip):
            logger.info(
                "Clip blocked destination %s -> %s (prohibited address)", parsed.host, ip
            )
            raise ClipError("blocked_destination", _MSG_BLOCKED)
        validated.append(ip)

    chosen = validated[0]
    ip_text = str(chosen)
    ip_host = f"[{ip_text}]" if ":" in ip_text else ip_text
    default_port = 443 if parsed.scheme == "https" else 80
    port_suffix = "" if parsed.port == default_port else f":{parsed.port}"
    pinned_url = f"{parsed.scheme}://{ip_host}{port_suffix}{parsed.path_query}"
    return ResolvedTarget(
        scheme=parsed.scheme,
        host=parsed.host,
        port=parsed.port,
        ip=ip_text,
        path_query=parsed.path_query,
        normalized_url=parsed.normalized_url,
        host_header=parsed.host_header,
        pinned_url=pinned_url,
    )


# ---------------------------------------------------------------------------
# Transport — connects to the pinned IP, preserves SNI + Host
# ---------------------------------------------------------------------------


class PinnedHTTPTransport:
    """Default transport: one HTTP(S) request to an already-validated IP.

    The URL host is the pinned IP so the HTTP client cannot resolve a hostname
    again. TLS SNI is carried in httpcore's ``sni_hostname`` extension and the
    ``Host`` header is set explicitly from the original hostname.
    """

    def __init__(self, inner_transport: httpx.BaseTransport | None = None):
        self._inner = inner_transport

    def fetch(self, target: ResolvedTarget, *, timeout: float) -> RawResponse:
        headers = dict(REQUEST_HEADERS)
        headers["Host"] = target.host_header
        request = httpx.Request("GET", target.pinned_url, headers=headers)
        request.extensions["sni_hostname"] = target.host

        timeouts = httpx.Timeout(
            connect=min(CONNECT_TIMEOUT, timeout),
            read=timeout,
            write=timeout,
            pool=min(CONNECT_TIMEOUT, timeout),
        )
        client_kwargs: dict[str, Any] = {
            "timeout": timeouts,
            "follow_redirects": False,
            "trust_env": False,
        }
        if self._inner is not None:
            client_kwargs["transport"] = self._inner
        client = httpx.Client(**client_kwargs)
        try:
            response = client.send(request, stream=True)
        except httpx.TimeoutException as exc:
            client.close()
            raise TransportTimeout(type(exc).__name__) from None
        except (httpx.HTTPError, OSError, ValueError) as exc:
            client.close()
            raise TransportError(type(exc).__name__) from None

        def _close() -> None:
            try:
                response.close()
            finally:
                client.close()

        body_chunks: Iterable[bytes]
        if response.is_stream_consumed:
            body_chunks = [response.content]
        else:
            body_chunks = response.iter_raw()
        return RawResponse(
            status_code=response.status_code,
            headers={str(k).lower(): str(v) for k, v in response.headers.items()},
            chunks=body_chunks,
            closer=_close,
        )


class _LazyDefaultTransport:
    """Defer constructing the real transport until it is actually used."""

    def __init__(self) -> None:
        self._instance: PinnedHTTPTransport | None = None

    def fetch(self, target: ResolvedTarget, *, timeout: float) -> RawResponse:
        if self._instance is None:
            self._instance = PinnedHTTPTransport()
        return self._instance.fetch(target, timeout=timeout)


DEFAULT_RESOLVER: Callable[[str, int], list[str]] = resolve_hostname
DEFAULT_TRANSPORT: Any = _LazyDefaultTransport()


# ---------------------------------------------------------------------------
# Response reading and decoding (bounded, streaming)
# ---------------------------------------------------------------------------


def _html_content_type(value: str | None) -> str | None:
    if not value:
        return None
    mime = value.split(";", 1)[0].strip().lower()
    return mime if mime in ALLOWED_CONTENT_TYPES else None


def _header_int(headers: dict[str, str], name: str) -> int | None:
    raw = headers.get(name)
    if raw is None:
        return None
    try:
        return int(raw.strip())
    except (TypeError, ValueError):
        return None


def _read_bounded(
    raw: RawResponse,
    headers: dict[str, str],
    *,
    clock: Callable[[], float],
    started_at: float,
) -> bytes:
    """Read the response body with wire + decompressed caps while streaming."""
    declared_length = _header_int(headers, "content-length")
    if declared_length is not None and declared_length > MAX_RESPONSE_BYTES:
        raise ClipError("too_large", _MSG_TOO_LARGE)

    encoding_header = (headers.get("content-encoding") or "").strip().lower()
    encodings = [part.strip() for part in encoding_header.split(",") if part.strip()]
    if len(encodings) > 1:
        raise ClipError("fetch_failed", _MSG_FETCH_FAILED)
    encoding = encodings[0] if encodings else ""
    if encoding in ("", "identity"):
        decompressor = None
    elif encoding in ("gzip", "x-gzip"):
        decompressor = zlib.decompressobj(16 + zlib.MAX_WBITS)
    elif encoding == "deflate":
        decompressor = zlib.decompressobj(zlib.MAX_WBITS)
    else:
        raise ClipError("fetch_failed", _MSG_FETCH_FAILED)

    wire_bytes = 0
    output_bytes = 0
    buffer = bytearray()

    def _append(data: bytes) -> None:
        nonlocal output_bytes
        output_bytes += len(data)
        if output_bytes > MAX_DECOMPRESSED_BYTES:
            raise ClipError("too_large", _MSG_TOO_LARGE)
        buffer.extend(data)

    try:
        for chunk in raw.iter_chunks():
            if clock() - started_at > TOTAL_TIMEOUT:
                raise ClipError("timed_out", _MSG_TIMEOUT)
            if not chunk:
                continue
            wire_bytes += len(chunk)
            if wire_bytes > MAX_RESPONSE_BYTES:
                raise ClipError("too_large", _MSG_TOO_LARGE)
            if decompressor is None:
                _append(chunk)
                continue
            data = chunk
            while data:
                remaining = MAX_DECOMPRESSED_BYTES - output_bytes
                # Ask for one byte past the remaining budget so overflow is
                # detectable without letting zlib expand an unbounded chunk.
                out = decompressor.decompress(data, remaining + 1)
                _append(out)
                data = decompressor.unconsumed_tail
                if not data:
                    break
        if decompressor is not None:
            tail = decompressor.flush()
            if tail:
                _append(tail)
    except ClipError:
        raise
    except TransportTimeout:
        raise ClipError("timed_out", _MSG_TIMEOUT) from None
    except (TransportError, zlib.error, OSError, httpx.HTTPError, ValueError):
        raise ClipError("fetch_failed", _MSG_FETCH_FAILED) from None

    if not buffer:
        raise ClipError("empty_content", _MSG_EMPTY)
    return bytes(buffer)


# Charset detection adapted from DeepTutor tools/web_fetch.py (Apache-2.0).
_BOMS = (
    (b"\xef\xbb\xbf", "utf-8-sig"),
    (b"\xff\xfe", "utf-16"),
    (b"\xfe\xff", "utf-16"),
)
_HEADER_CHARSET_RE = re.compile(r"""charset\s*=\s*["']?([\w.:-]+)""", re.IGNORECASE)
_META_CHARSET_RE = re.compile(
    rb"""<meta[^>]+?charset\s*=\s*["']?\s*([\w.:-]+)""", re.IGNORECASE
)
_META_PRESCAN_BYTES = 1024
_CHARSET_SUPERSETS = {
    "gb2312": "gb18030",
    "gbk": "gb18030",
    "x-gbk": "gb18030",
    "iso-8859-1": "cp1252",
    "latin1": "cp1252",
    "latin-1": "cp1252",
    "us-ascii": "cp1252",
    "ascii": "cp1252",
}


def _usable_charset(label: str | bytes | None) -> str | None:
    if not label:
        return None
    if isinstance(label, bytes):
        label = label.decode("ascii", errors="ignore")
    name = label.strip().lower()
    name = _CHARSET_SUPERSETS.get(name, name)
    try:
        import codecs

        codecs.lookup(name)
    except LookupError:
        return None
    return name


def detect_encoding(body: bytes, content_type: str) -> str:
    for bom, encoding in _BOMS:
        if body.startswith(bom):
            return encoding
    header_match = _HEADER_CHARSET_RE.search(content_type or "")
    declared = _usable_charset(header_match.group(1) if header_match else None)
    if declared:
        return declared
    meta_match = _META_CHARSET_RE.search(body[:_META_PRESCAN_BYTES])
    sniffed = _usable_charset(meta_match.group(1) if meta_match else None)
    if sniffed and not sniffed.startswith("utf-16"):
        return sniffed
    return "utf-8"


def _decode_body(body: bytes, content_type: str) -> str:
    encoding = detect_encoding(body, content_type)
    try:
        return body.decode(encoding, errors="replace")
    except (LookupError, TypeError):
        return body.decode("utf-8", errors="replace")


# ---------------------------------------------------------------------------
# Fetch loop with manual, re-validated redirects
# ---------------------------------------------------------------------------


def _validate_canonical(
    candidate: str | None,
    resolved: ResolvedTarget,
    resolver: Callable[[str, int], list[str]] | None,
    warnings: list[str],
) -> str | None:
    if not candidate:
        return None
    try:
        parsed = validate_url(candidate)
    except ClipError:
        warnings.append("The page's canonical URL was ignored because it is not allowed.")
        return None
    # Same host/port as the page we just fetched: already validated, and the
    # canonical URL is metadata only (never fetched).
    if parsed.host == resolved.host and parsed.port == resolved.port:
        return parsed.normalized_url
    try:
        resolve_target(parsed, resolver)
    except ClipError:
        warnings.append("The page's canonical URL was ignored because it is not allowed.")
        return None
    return parsed.normalized_url


def _preview_text(content: str, limit: int = PREVIEW_CHARS) -> str:
    plain = re.sub(r"```.*?```", " ", content, flags=re.S)
    plain = re.sub(r"[#>*_`~|]", " ", plain)
    plain = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", plain)
    plain = re.sub(r"\s+", " ", plain).strip()
    if len(plain) > limit:
        return plain[:limit].rstrip() + "…"
    return plain


def _retrieved_at_now() -> str:
    return (
        datetime.now(timezone.utc)
        .isoformat(timespec="seconds")
        .replace("+00:00", "Z")
    )


def fetch_and_extract(
    url: str,
    *,
    resolver: Callable[[str, int], list[str]] | None = None,
    transport: Any = None,
    clock: Callable[[], float] | None = None,
) -> dict[str, Any]:
    """Validate, fetch (pinned), extract and return a preview payload.

    Does not touch the database. Raises :class:`ClipError` on every failure.
    """
    # KB_LOCAL_ONLY: refuse before any DNS lookup or request (no outbound at all).
    if outbound.local_only_on():
        raise ClipError("local_only", _MSG_LOCAL_ONLY)
    resolve = resolver if resolver is not None else DEFAULT_RESOLVER
    http = transport if transport is not None else DEFAULT_TRANSPORT
    now = clock if clock is not None else time.monotonic

    started_at = now()
    current_url = url.strip() if isinstance(url, str) else url
    visited: set[str] = set()
    redirects = 0
    previous_scheme: str | None = None
    final_parsed: ParsedUrl | None = None
    final_target: ResolvedTarget | None = None
    html_text = ""

    while True:
        try:
            parsed = validate_url(current_url)
        except ClipError as exc:
            if redirects > 0:
                # A redirect target that fails URL validation (IP literal,
                # userinfo, malformed host, odd scheme…) is refused generically.
                raise ClipError(
                    "blocked_destination",
                    "The page redirected to a destination that is not allowed.",
                ) from None
            raise exc
        if parsed.normalized_url in visited:
            raise ClipError("fetch_failed", "The page redirected in a loop.")
        visited.add(parsed.normalized_url)

        if previous_scheme == "https" and parsed.scheme == "http":
            raise ClipError(
                "blocked_destination",
                "The page redirected from a secure connection to an insecure one.",
            )

        target = resolve_target(parsed, resolve)
        elapsed = now() - started_at
        if elapsed > TOTAL_TIMEOUT:
            raise ClipError("timed_out", _MSG_TIMEOUT)
        remaining_timeout = max(0.1, TOTAL_TIMEOUT - elapsed)

        try:
            raw = http.fetch(target, timeout=remaining_timeout)
        except TransportTimeout:
            raise ClipError("timed_out", _MSG_TIMEOUT) from None
        except (TransportError, OSError, httpx.HTTPError, ValueError):
            raise ClipError("fetch_failed", _MSG_FETCH_FAILED) from None

        try:
            headers = {str(k).lower(): str(v) for k, v in raw.headers.items()}
            status = raw.status_code
            if status in _REDIRECT_STATUSES:
                location = headers.get("location", "").strip()
                if not location:
                    raise ClipError("fetch_failed", _MSG_FETCH_FAILED)
                if redirects >= MAX_REDIRECTS:
                    raise ClipError("fetch_failed", "The page redirected too many times.")
                try:
                    next_url = urljoin(parsed.normalized_url, location)
                    next_scheme = urlsplit(next_url).scheme.lower()
                except ValueError:
                    raise ClipError("fetch_failed", _MSG_FETCH_FAILED) from None
                if next_scheme not in ALLOWED_SCHEMES:
                    raise ClipError(
                        "blocked_destination",
                        "The page redirected to a destination that is not allowed.",
                    )
                redirects += 1
                previous_scheme = parsed.scheme
                current_url = next_url
                continue

            if status < 200 or status >= 300:
                raise ClipError("fetch_failed", _MSG_FETCH_FAILED)

            content_type_header = headers.get("content-type", "")
            if _html_content_type(content_type_header) is None:
                raise ClipError("unsupported_content", _MSG_UNSUPPORTED)

            body = _read_bounded(raw, headers, clock=now, started_at=started_at)
            html_text = _decode_body(body, content_type_header)
        finally:
            raw.close()

        final_parsed = parsed
        final_target = target
        break

    assert final_parsed is not None and final_target is not None
    retrieved_at = _retrieved_at_now()
    extracted = extract_article(html_text, base_url=final_parsed.normalized_url)
    warnings: list[str] = []

    if not extracted.text.strip():
        raise ClipError("empty_content", _MSG_EMPTY)
    readable_length = len(re.sub(r"\s+", "", extracted.text))
    if readable_length < MIN_CONTENT_CHARS:
        raise ClipError("too_short", _MSG_TOO_SHORT)

    title = extracted.title.strip()
    if not title:
        title = final_parsed.host
        warnings.append("No title was found; the host name was used instead.")

    canonical_url = _validate_canonical(
        extracted.canonical_url, final_target, resolve, warnings
    )

    content = extracted.content.strip()
    if not content:
        content = extracted.text
    if len(content) > MAX_CLIP_CHARS:
        content = content[:MAX_CLIP_CHARS].rstrip()
        warnings.append(
            f"Content was truncated to {MAX_CLIP_CHARS:,} characters."
        )

    return {
        "title": title[:500],
        "source_url": final_parsed.normalized_url,
        "canonical_url": canonical_url,
        "retrieved_at": retrieved_at,
        "content": content,
        "content_preview": _preview_text(content),
        "length": len(content),
        "language": extracted.language,
        "warnings": warnings,
        "duplicate_of_id": None,
    }


# ---------------------------------------------------------------------------
# Database workflow: preview (stateless), confirm (dedupe + ingest)
# ---------------------------------------------------------------------------


def _content_digest(content: str) -> str:
    return hashlib.sha256(content.encode("utf-8")).hexdigest()


def _find_duplicate(
    db: Session, user_id: int, source_url: str, content_hash: str
) -> tuple[KbDocument | None, str | None]:
    by_url = (
        db.query(KbDocument)
        .filter(
            KbDocument.user_id == user_id,
            KbDocument.source_url == source_url,
            KbDocument.status != "deleted",
        )
        .order_by(KbDocument.id.asc())
        .first()
    )
    if by_url is not None:
        return by_url, "url"
    by_hash = KbService.find_canonical(db, user_id, content_hash)
    if by_hash is not None and by_hash.status != "deleted":
        return by_hash, "content"
    return None, None


def _duplicate_result(
    db: Session, user_id: int, doc: KbDocument, reason: str
) -> dict[str, Any]:
    KbService.record_duplicate(db, user_id, doc.id)
    try:
        db.commit()
    except Exception:  # noqa: BLE001 — the duplicate answer still stands
        db.rollback()
    return {
        "document": doc,
        "deduped": True,
        "duplicate_of_id": doc.id,
        "duplicate_reason": reason,
        "warnings": [],
    }


def preview_clip(
    db: Session,
    user_id: int,
    url: str,
    *,
    resolver: Callable[[str, int], list[str]] | None = None,
    transport: Any = None,
    clock: Callable[[], float] | None = None,
) -> dict[str, Any]:
    """Fetch and extract without storing anything; flag an existing copy."""
    preview = fetch_and_extract(
        url, resolver=resolver, transport=transport, clock=clock
    )
    duplicate, _reason = _find_duplicate(
        db, user_id, preview["source_url"], _content_digest(preview["content"])
    )
    if duplicate is not None:
        preview["duplicate_of_id"] = duplicate.id
        preview["warnings"].append(
            f"This page is already in your library as document #{duplicate.id}."
        )
    return preview


def _parse_retrieved_at(value: str | None) -> str:
    if not value:
        return _retrieved_at_now()
    raw = value.strip()
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(raw)
    except ValueError as exc:
        raise ClipError("invalid_request", _MSG_INVALID_REQUEST) from exc
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return (
        parsed.astimezone(timezone.utc)
        .isoformat(timespec="seconds")
        .replace("+00:00", "Z")
    )


def _clean_title(raw: str | None, fallback: str) -> str:
    title = re.sub(r"[\x00-\x1f\x7f]+", " ", raw or "")
    title = re.sub(r"\s+", " ", title).strip()
    return title[:500] if title else fallback


def _clean_language(raw: str | None) -> str | None:
    if not raw:
        return None
    candidate = str(raw).strip().lower()
    if not re.fullmatch(r"[a-z]{2,3}(?:-[a-z0-9]{1,8})*", candidate):
        return None
    return candidate[:20]


def _discard_file(path: str) -> None:
    try:
        os.remove(path)
    except OSError:
        pass


def _delete_clip_document(db: Session, doc_id: int) -> None:
    """Delete a just-created clip row after a failed ingest."""
    try:
        doc = db.get(KbDocument, doc_id)
        if doc is not None:
            KbService.delete_document(db, doc)
        db.commit()
    except Exception:  # noqa: BLE001 — best-effort cleanup
        db.rollback()


def confirm_clip(
    db: Session,
    user_id: int,
    payload: dict[str, Any],
    *,
    resolver: Callable[[str, int], list[str]] | None = None,
) -> dict[str, Any]:
    """Save previewed content, dedupe, then run the existing ingest pipeline."""
    content = str(payload.get("content") or "").strip()
    if not content:
        raise ClipError("empty_content", _MSG_EMPTY)
    if len(re.sub(r"\s+", "", content)) < MIN_CONTENT_CHARS:
        raise ClipError("too_short", _MSG_TOO_SHORT)

    warnings: list[str] = []
    if len(content) > MAX_CLIP_CHARS:
        content = content[:MAX_CLIP_CHARS].rstrip()
        warnings.append(f"Content was truncated to {MAX_CLIP_CHARS:,} characters.")

    source_url = payload.get("source_url")
    parsed_source = validate_url(source_url if isinstance(source_url, str) else "")
    resolved_source = resolve_target(parsed_source, resolver)
    normalized_source = parsed_source.normalized_url

    canonical_url = None
    if payload.get("canonical_url"):
        canonical_url = _validate_canonical(
            str(payload["canonical_url"]), resolved_source, resolver, warnings
        )

    retrieved_at = _parse_retrieved_at(payload.get("retrieved_at"))

    source_id = payload.get("source_id")
    source = None
    if source_id is not None:
        source = KbService.get_source(db, user_id, int(source_id))
        if source is None:
            raise ClipError("source_not_found", _MSG_SOURCE_NOT_FOUND)

    digest = _content_digest(content)
    duplicate, reason = _find_duplicate(db, user_id, normalized_source, digest)
    if duplicate is not None:
        return _duplicate_result(db, user_id, duplicate, reason or "url")

    # The claimed URL must still produce this content: re-fetch through the pinned,
    # SSRF-checked path and refuse anything else (tampered payload or changed page).
    refetched = fetch_and_extract(normalized_source, resolver=resolver)
    if _content_digest(str(refetched["content"] or "").strip()) != digest:
        raise ClipError("content_mismatch", _MSG_CONTENT_MISMATCH)

    title = _clean_title(payload.get("title"), parsed_source.host)
    language = _clean_language(payload.get("language"))
    word_count = len(content.split())
    reading_time = max(1, round(word_count / 200 * 60)) if word_count else None

    # Ensure the FTS sync triggers exist before chunks are inserted, without
    # doing it inside the ingest transaction (SQLite DDL opens its own
    # connection; see pipeline.re_chunk). Best-effort: keyword search self-heals.
    try:
        fts.ensure_fts_schema_for(db.bind)
    except Exception:  # noqa: BLE001 — semantic search still works
        logger.warning("Could not ensure the FTS schema before a clip", exc_info=True)

    os.makedirs(settings.UPLOAD_DIR, exist_ok=True)
    stored_name = f"{uuid.uuid4().hex}.md"
    file_path = os.path.join(settings.UPLOAD_DIR, stored_name)
    with open(file_path, "w", encoding="utf-8") as fh:
        fh.write(content)

    clip_meta = {
        "clipped": True,
        "canonical_url": canonical_url,
        "retrieved_at": retrieved_at,
        "source_url": normalized_source,
    }
    doc = KbDocument(
        user_id=user_id,
        source_id=source.id if source else None,
        path_rel=stored_name,
        file_path=file_path,
        title=title,
        doc_type="md",
        content_hash=digest,
        status="new",
        extracted_text=content,
        char_count=len(content),
        source_url=normalized_source,
        language=language,
        reading_time_seconds=reading_time,
    )
    db.add(doc)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        _discard_file(file_path)
        existing = KbService.find_canonical(db, user_id, digest)
        if existing is not None:
            return _duplicate_result(db, user_id, existing, "content")
        raise ClipError("fetch_failed", "The page could not be saved.") from None
    db.refresh(doc)

    try:
        _parse_markdown_meta(db, doc, content)
        existing_meta = KbService.json_loads(doc.metadata_json) or {}
        existing_meta.update(clip_meta)
        doc.metadata_json = KbService.json_dumps(existing_meta)
        result = ingest_document(db, doc)
    except Exception:  # noqa: BLE001 — never expose internal ingest errors
        logger.exception("Clip ingestion failed for document %s", doc.id)
        db.rollback()
        _delete_clip_document(db, doc.id)
        _discard_file(file_path)
        raise ClipError("fetch_failed", "The page could not be saved.") from None

    if result.get("status") != "ok":
        _delete_clip_document(db, doc.id)
        _discard_file(file_path)
        raise ClipError("fetch_failed", "The page could not be saved.")

    embed_after_ingest(db, user_id, [doc.id])
    try:
        lifecycle.schedule_refresh(db, user_id, [doc.id])
    except Exception:  # noqa: BLE001 — the clip itself has succeeded
        logger.exception("Could not schedule refresh for clipped document %s", doc.id)
        db.rollback()
    db.refresh(doc)
    return {
        "document": doc,
        "deduped": False,
        "duplicate_of_id": None,
        "duplicate_reason": None,
        "warnings": warnings,
    }


__all__ = [
    "ClipError",
    "DEFAULT_RESOLVER",
    "DEFAULT_TRANSPORT",
    "MAX_CLIP_CHARS",
    "MAX_DECOMPRESSED_BYTES",
    "MAX_REDIRECTS",
    "MAX_RESPONSE_BYTES",
    "MIN_CONTENT_CHARS",
    "REQUEST_HEADERS",
    "USER_AGENT",
    "PinnedHTTPTransport",
    "RawResponse",
    "TransportError",
    "TransportTimeout",
    "confirm_clip",
    "fetch_and_extract",
    "is_prohibited_ip",
    "preview_clip",
    "resolve_target",
    "validate_url",
]

"""The one gate every model call passes through when ``KB_LOCAL_ONLY`` is on.

Local-only means the destination is loopback or a unix socket. The decision is
made on the host that is contacted, after resolving it: provider type names
(``ollama``, ``lmstudio``) and string prefixes are not trusted.

Three parts, all here:

* :func:`allowed` and :func:`check_destination` decide a URL (pre-check, no I/O
  beyond DNS).
* :class:`GuardedTransport` runs for every request hop, redirects included. It
  connects to the address it checked, not to a second lookup of the name, so a
  DNS answer that changes between the check and the connect cannot send data
  elsewhere. It sends the original ``Host`` header and TLS SNI name.
* :func:`client` builds an ``httpx.Client`` on that transport. Providers,
  embeddings and any future model call use it.

Model-file downloads (fastembed) are not HTTP calls through this module. They
get ``local_files_only`` from :func:`local_only_on` instead.
"""

from __future__ import annotations

import ipaddress
import socket
from urllib.parse import urlsplit

import httpx

from app.config import settings

# Kept as a module attribute so tests can replace DNS without touching the network.
_getaddrinfo = socket.getaddrinfo


class LocalOnlyRefused(Exception):
    """A model call was refused because KB_LOCAL_ONLY is on and the destination is not local."""


def local_only_on() -> bool:
    return bool(settings.KB_LOCAL_ONLY)


def _loopback_ip(text: str) -> bool:
    try:
        ip = ipaddress.ip_address(text)
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return ip.is_loopback


def _resolve_loopback(host: str, port: int) -> str:
    """Return the loopback address to connect to, or refuse.

    Every address the name resolves to must be loopback. A name with any public
    answer is refused, and so is a name that does not resolve.
    """
    if _loopback_ip(host):
        return host
    try:
        infos = _getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError):
        raise LocalOnlyRefused("KB_LOCAL_ONLY is on: destination does not resolve") from None
    addresses = [info[4][0] for info in infos]
    if not addresses or not all(_loopback_ip(a) for a in addresses):
        raise LocalOnlyRefused("KB_LOCAL_ONLY is on: destination is not loopback")
    # Pin one address. IPv4 first: local runners listen on 127.0.0.1 more often than ::1.
    return min(addresses, key=lambda a: ":" in a)


def check_destination(url: str) -> str | None:
    """Return the loopback address to connect to, ``None`` for a unix socket, or raise."""
    try:
        parts = urlsplit(url or "")
        if parts.scheme == "unix":
            return None
        if parts.scheme not in ("http", "https"):
            raise LocalOnlyRefused("KB_LOCAL_ONLY is on: unsupported scheme")
        host = parts.hostname or ""
        port = parts.port or (443 if parts.scheme == "https" else 80)
    except ValueError:
        raise LocalOnlyRefused("KB_LOCAL_ONLY is on: malformed URL") from None
    if not host:
        raise LocalOnlyRefused("KB_LOCAL_ONLY is on: no host")
    return _resolve_loopback(host, port)


def allowed(url: str) -> bool:
    """True when the URL may be contacted now. Never raises."""
    if not local_only_on():
        return True
    try:
        check_destination(url)
    except LocalOnlyRefused:
        return False
    return True


def _open_transport() -> httpx.BaseTransport:
    # Local-only off: same behaviour as before, env proxies included.
    return httpx.HTTPTransport()


def _local_transport() -> httpx.BaseTransport:
    # Local-only on: no env proxy, so the only route is the checked address.
    return httpx.HTTPTransport(trust_env=False)


def _pin(request: httpx.Request, address: str) -> httpx.Request:
    """A copy of ``request`` that connects to ``address`` and keeps the original name."""
    url = request.url
    headers = httpx.Headers(request.headers)
    headers["Host"] = url.netloc.decode("ascii")
    extensions = dict(request.extensions)
    if url.scheme == "https":
        extensions["sni_hostname"] = url.host
    return httpx.Request(
        request.method,
        url.copy_with(host=address),
        headers=headers,
        stream=request.stream,
        extensions=extensions,
    )


class GuardedTransport(httpx.BaseTransport):
    """Transport that enforces KB_LOCAL_ONLY on every hop it sends."""

    def __init__(self) -> None:
        self._open = _open_transport()
        self._local = _local_transport()

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        if not local_only_on():
            return self._open.handle_request(request)
        address = check_destination(str(request.url))
        if address is None:
            raise LocalOnlyRefused("KB_LOCAL_ONLY is on: unix sockets have no route in this app")
        return self._local.handle_request(_pin(request, address))


def client(base_url: str = "", timeout: float = 60.0, follow_redirects: bool = False) -> httpx.Client:
    """The only way to make a model HTTP call. Redirects are not followed unless asked for,
    and when they are, each hop goes through :class:`GuardedTransport` again."""
    return httpx.Client(
        base_url=base_url,
        timeout=timeout,
        transport=GuardedTransport(),
        follow_redirects=follow_redirects,
    )

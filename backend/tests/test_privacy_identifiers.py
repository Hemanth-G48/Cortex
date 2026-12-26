"""Tracked application code must not carry the owner's personal identifiers.

The identifier list is built at run time from the environment, the login
name, the home folder name and the git user name. Nothing personal is
hardcoded here. An extra list can be passed in CORTEX_PRIVACY_IDENTIFIERS
(comma-separated), for example a public handle.

Failure messages give file:line only, never the matched value.
"""

from __future__ import annotations

import getpass
import os
import re
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]

# Application code and tracked docs/harness: where a leaked identifier is a privacy defect.
SCANNED_PREFIXES = (
    "backend/app/",
    "backend/scripts/",
    "backend/tests/",
    "frontend/src/",
    "scripts/",
    "docs/",
    "audit-harness/",
)

# Deliberately personal fixture: already in git history, not rewritten (see report).
EXCLUDED_PATHS = frozenset({"backend/tests/fixtures/kb_eval_real/real_world_v1.json"})

# Shorter values match too much text ("me", "root") to be a useful signal.
MIN_IDENTIFIER_LENGTH = 4


def _git(*args: str) -> str:
    try:
        out = subprocess.run(
            ["git", *args], cwd=REPO_ROOT, capture_output=True, text=True, timeout=30, check=False
        )
    except (OSError, subprocess.TimeoutExpired):
        return ""
    return out.stdout if out.returncode == 0 else ""


def runtime_identifiers() -> set[str]:
    values: set[str] = set()
    for name in ("USER", "LOGNAME", "USERNAME"):
        values.add(os.environ.get(name, ""))
    try:
        values.add(getpass.getuser())
    except Exception:  # noqa: BLE001 — no login name in some sandboxes
        pass
    values.add(Path.home().name)
    values.add(_git("config", "--get", "user.name").strip())
    email = _git("config", "--get", "user.email").strip()
    values.update({email, email.partition("@")[0]})
    for part in os.environ.get("CORTEX_PRIVACY_IDENTIFIERS", "").split(","):
        values.add(part.strip())
    # Each word of a multi-word name is an identifier too.
    expanded: set[str] = set()
    for value in values:
        if value:
            expanded.add(value)
            expanded.update(word for word in re.split(r"\s+", value) if word)
    return {v for v in expanded if len(v) >= MIN_IDENTIFIER_LENGTH}


def tracked_app_files() -> list[str]:
    listed = _git("ls-files", "-z").split("\0")
    return [
        p
        for p in listed
        if p and p.startswith(SCANNED_PREFIXES) and p not in EXCLUDED_PATHS
    ]


def find_identifier_hits(identifiers: set[str], files: list[str]) -> list[str]:
    hits: list[str] = []
    lowered = [ident.lower() for ident in identifiers]
    for rel in files:
        try:
            text = (REPO_ROOT / rel).read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        for line_no, line in enumerate(text.splitlines(), start=1):
            low = line.lower()
            if any(lower in low for lower in lowered):
                hits.append(f"{rel}:{line_no}")
    return hits


def _in_git_checkout() -> bool:
    return bool(_git("rev-parse", "--is-inside-work-tree").strip())


@pytest.mark.skipif(not _in_git_checkout(), reason="not a git checkout")
def test_tracked_app_code_has_no_personal_identifiers():
    identifiers = runtime_identifiers()
    assert identifiers, "no identifiers to check: the scan would prove nothing"
    files = tracked_app_files()
    assert files, "no tracked application files found"
    hits = find_identifier_hits(identifiers, files)
    assert not hits, "personal identifiers in tracked application code (file:line): " + ", ".join(hits)


@pytest.mark.skipif(not _in_git_checkout(), reason="not a git checkout")
def test_tracked_app_code_has_no_home_folder_paths():
    home = str(Path.home())
    hits: list[str] = []
    for rel in tracked_app_files():
        try:
            text = (REPO_ROOT / rel).read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        for line_no, line in enumerate(text.splitlines(), start=1):
            if home in line:
                hits.append(f"{rel}:{line_no}")
    assert not hits, "home-folder paths in tracked application code (file:line): " + ", ".join(hits)


def test_clip_client_header_has_no_handle_or_contact_detail():
    from app.services.kb import web_clip

    user_agent = web_clip.REQUEST_HEADERS["User-Agent"]
    # A generic product token and version only: no URL, no e-mail, no handle.
    assert re.fullmatch(r"[A-Za-z][A-Za-z0-9]*(-[A-Za-z0-9]+)*/\d+\.\d+", user_agent), user_agent
    assert "@" not in user_agent
    assert "://" not in user_agent
    lowered = user_agent.lower()
    for ident in runtime_identifiers():
        assert ident.lower() not in lowered

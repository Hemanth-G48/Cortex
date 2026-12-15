"""Hermetic environment for every pytest run under ``backend/``.

Lives here, not in ``tests/conftest.py``, because ``app.config.settings`` is
built at import time and pytest collects ``backend/app`` (including
``app/models/kb/mock_test.py``, which matches ``*_test.py``) before it enters
``tests/``. Loaded there, the redirect came too late: from the repo root the
settings kept their defaults (``fastembed`` embedder, ``./student_os.db``,
``./data/calendar.db``) and the calendar file leaked between runs.
"""

import os
import tempfile

# Redirect the app's database, calendar and uploads to a per-session temp dir
# so tests never touch the real files, and use the hash embedder.
_TMPDIR = tempfile.mkdtemp(prefix="slos-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{_TMPDIR}/test.db"
os.environ["CALENDAR_DB_PATH"] = os.path.join(_TMPDIR, "calendar.db")
os.environ["KB_RERANK_ENABLED"] = "false"  # no model download in tests
os.environ.setdefault("UPLOAD_DIR", os.path.join(_TMPDIR, "uploads"))
os.environ.setdefault("KB_WATCH_ENABLED", "false")
os.environ.setdefault("EMBEDDINGS_BACKEND", "hash")


def pytest_sessionfinish(session, exitstatus):
    """Delete the throwaway app-engine DB/uploads at session end."""
    import shutil

    shutil.rmtree(_TMPDIR, ignore_errors=True)

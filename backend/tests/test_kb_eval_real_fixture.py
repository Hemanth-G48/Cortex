"""W6b-3 — the committed graded eval fixture must hold synthetic data only.

The file used to hold a real personal study vault. It is replaced in the tree
(history is left as is, decision D14). This guards against the real data
being committed again.
"""

from __future__ import annotations

import json
from pathlib import Path

from app.services.kb import eval_harness as h


def test_no_personal_fixture_in_tree():
    ds = json.loads(Path(h.REAL_DATASET).read_text(encoding="utf-8"))
    paths = {r["path_rel"] for q in ds["queries"] for r in q["relevant"]}
    assert ds["name"] == "synthetic_graded"
    assert paths, "fixture has no labelled documents"
    assert all(p.startswith("synthetic/") for p in paths)

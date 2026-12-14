# Copyright 2025 Data Intelligence Lab, The University of Hong Kong
#
# Licensed under the Apache License, Version 2.0 (the "License"); you may not
# use this file except in compliance with the License. You may obtain a copy
# of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS, WITHOUT
# WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the
# License for the specific language governing permissions and limitations
# under the License.
#
# Source: deeptutor/reading/_grounding.py (DeepTutor commit 1961fbe, v1.7.7)
# Modified for Cortex: only evidence_key (with _LINE_NUMBER and _SPACING) was
# copied — the normalized-text window helpers (normalized_with_map,
# selection_range, grounding_context, grounded_prompt) are not used by the
# note-quiz source check. Apache-2.0 header added. See NOTICE/LICENSE in this
# package.
"""Evidence-key normalisation adapted from DeepTutor for Cortex.

Only :func:`evidence_key` is copied: it reduces a quote and a document to a
comparison form that drops margin line numbers, whitespace and hyphens, so a
model quoting a passage still matches when the extractor put a line number
between the words or broke a word across lines with a hyphen.
"""

from __future__ import annotations

import re


_LINE_NUMBER = re.compile(r"^[ \t]*\d{1,4}[ \t]*$", re.MULTILINE)
_SPACING = re.compile(r"[\s\-\u00ad\u2010\u2011]+")


def evidence_key(value: str) -> str:
    """A comparison form for "is this quote from the text?".

    Review copies and legal texts number their lines in the margin, and the
    extractor puts each number on a line of its own ("fall short in\n3\n
    delivering"). A model quoting the passage leaves them out, and it rejoins
    a word the line broke with a hyphen ("DeepTu-\n4\ntor"). Neither is a
    difference in what the text says, so the key drops number-only lines,
    spacing and hyphens before comparing.
    """
    return _SPACING.sub("", _LINE_NUMBER.sub(" ", value.casefold()))

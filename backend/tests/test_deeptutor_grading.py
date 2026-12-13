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
# Source: deeptutor/learning/tests/test_grading.py (DeepTutor commit 1961fbe,
# v1.7.7) — number tests only; and tests/fixtures/numeric_answers.json
# (copied unchanged to backend/tests/fixtures/numeric_answers.json).
# Modified for Cortex: imports rewritten to app.services.deeptutor.grading;
# fixture path points at backend/tests/fixtures/; the choice/open/fuzzy,
# classify_error, LearningService and exact_verdict tests were not copied
# (Cortex has no fuzzy text grading). Header added.
"""Number tests for the adapted DeepTutor grading module.

Covers ``numeric_equivalent`` (the shared vector file), the numeric cases
that used to live in DeepTutor's short-answer tests, and Cortex's own
acceptance criteria for ``is_correct_answer`` / the demo grader.
"""

import json
from pathlib import Path

import pytest

from app.services.deeptutor.grading import is_correct_answer, numeric_equivalent

_VECTORS = json.loads(
    (Path(__file__).parent / "fixtures" / "numeric_answers.json").read_text("utf-8")
)["vectors"]


@pytest.mark.parametrize("vector", _VECTORS, ids=lambda v: f"{v['user']!r}~{v['expected']!r}")
def test_numeric_equivalent_shared_vectors(vector):
    """The web port consumes the same file, so both implementations agree."""
    result = numeric_equivalent(vector["user"], vector["expected"])
    assert result.comparable is vector["comparable"]
    assert result.correct is vector["correct"]
    assert result.ambiguous is vector.get("ambiguous", False)


class TestNumericEquivalent:
    def test_parts_report_each_comparison(self):
        result = numeric_equivalent("b) 3,6; a) 12", "a) 12; b) 3,5")
        assert [(p.label, p.correct) for p in result.parts] == [("a", True), ("b", False)]
        assert (result.comparable, result.correct) == (True, False)

    def test_ambiguous_numbers_have_no_verdict(self):
        # An ambiguous reading is neither correct nor incorrect.
        for user, expected in [("12500", "12.500"), ("12.5", "12.500 €")]:
            result = numeric_equivalent(user, expected)
            assert result.ambiguous is True
            assert result.correct is False
            assert is_correct_answer(user, expected, exact_match=False) is False


class TestShortNumericGrading:
    """The numeric cases from DeepTutor's short-answer tests, via Cortex's
    rule: exact match OR numeric-equivalent-and-not-ambiguous."""

    @pytest.mark.parametrize(
        ("user", "expected"),
        [("1250.60", "1250.50"), ("-200", "200"), ("x=3, y=4", "x=3, y=5"), ("125000", "125.000")],
    )
    def test_numeric_mismatch_is_wrong(self, user, expected):
        assert is_correct_answer(user, expected, exact_match=False) is False

    @pytest.mark.parametrize(
        ("user", "expected"),
        [("1.250,50", "1250.50"), ("1250,50 €", "1250.50"), ("1/8", "0.125"), ("12.5%", "0.125")],
    )
    def test_numeric_formats_are_accepted(self, user, expected):
        assert is_correct_answer(user, expected, exact_match=False) is True


class TestCortexAcceptance:
    def test_formatted_number_matches_plain(self):
        assert is_correct_answer("1,250.00", "1250", exact_match=False) is True

    def test_wrong_cents_do_not_match(self):
        assert is_correct_answer("1250.60", "1250.50", exact_match=False) is False

    def test_near_miss_word_does_not_match(self):
        # No loose text match: a one-letter difference in a word is wrong.
        assert is_correct_answer("hypertonic", "hypotonic", exact_match=False) is False

    def test_exact_match_still_wins_for_text(self):
        assert is_correct_answer("Hypertonic ", "hypertonic", exact_match=True) is True


class TestDemoGradeAnswer:
    """ai_fallback.demo_grade_answer uses the same shared helper."""

    def test_number_formatting_is_correct(self):
        from app.services.ai_fallback import demo_grade_answer

        assert demo_grade_answer("q", "1250", "1,250.00")["correct"] is True
        assert demo_grade_answer("q", "1250.50", "1250.60")["correct"] is False
        assert demo_grade_answer("q", "hypotonic", "hypertonic")["correct"] is False
        assert demo_grade_answer("q", "The answer", "the answer")["correct"] is True

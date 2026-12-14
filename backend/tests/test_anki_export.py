"""Anki text export for Cortex flashcards.

Adapted from DeepTutor tests/notes/test_anki_export.py (commit 1961fbe).
The CoWriter/storage cases are dropped (Cortex has no notebook store);
the pure rendering cases are kept with Cortex deck/tag/GUID expectations,
plus route tests for GET /api/flashcard-decks/{id}/export.
"""

from __future__ import annotations

import pytest

from app.services.deeptutor.anki_export import (
    ANKI_HEADERS,
    deck_name,
    markdown_to_anki_html,
    note_tags,
    render_anki_export,
)


def _rows(text: str) -> list[list[str]]:
    body = text.splitlines()
    assert tuple(body[: len(ANKI_HEADERS)]) == ANKI_HEADERS
    return [line.split("\t") for line in body[len(ANKI_HEADERS) :] if line]


# ── Route ────────────────────────────────────────────────────────────────


def test_export_route_returns_tsv_with_filename(client):
    deck = client.post("/api/flashcard-decks", json={"name": "Biology Ch 3"}).json()
    resp = client.post(
        f"/api/flashcard-decks/{deck['id']}/cards",
        json={"front": "What is ATP?", "back": "Energy currency"},
    )
    assert resp.status_code == 200
    card = resp.json()

    resp = client.get(f"/api/flashcard-decks/{deck['id']}/export")
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith(
        "text/tab-separated-values"
    )
    assert "charset=utf-8" in resp.headers["content-type"]
    assert (
        resp.headers["content-disposition"]
        == f'attachment; filename="cortex-deck-{deck["id"]}.txt"'
    )
    rows = _rows(resp.text)
    assert len(rows) == 1
    front, back, deck_col, tags, guid = rows[0]
    assert "ATP" in front
    assert "Energy" in back
    assert deck_col == "Cortex::Biology Ch 3"
    assert tags == "cortex biology-ch-3"
    assert guid.startswith(f"cortex-{card['id']}-")


def test_export_route_404_for_missing_deck(client):
    resp = client.get("/api/flashcard-decks/99999/export")
    assert resp.status_code == 404


def test_export_guid_stable_across_two_exports(client):
    deck = client.post("/api/flashcard-decks", json={"name": "Stable"}).json()
    client.post(
        f"/api/flashcard-decks/{deck['id']}/cards",
        json={"front": "Q", "back": "A"},
    )
    first = client.get(f"/api/flashcard-decks/{deck['id']}/export").text
    second = client.get(f"/api/flashcard-decks/{deck['id']}/export").text
    assert _rows(first)[0][4] == _rows(second)[0][4]
    assert first == second


def test_export_route_orders_cards_by_id(client):
    deck = client.post("/api/flashcard-decks", json={"name": "Ordered"}).json()
    for front in ("First?", "Second?", "Third?"):
        client.post(
            f"/api/flashcard-decks/{deck['id']}/cards",
            json={"front": front, "back": "x"},
        )
    rows = _rows(client.get(f"/api/flashcard-decks/{deck['id']}/export").text)
    assert len(rows) == 3
    assert "First" in rows[0][0]
    assert "Second" in rows[1][0]
    assert "Third" in rows[2][0]


# ── Pure rendering (adapted from DeepTutor test_anki_export.py) ─────────


def test_headers_and_one_row_per_card_with_deck_tag_guid_columns():
    text = render_anki_export(
        [
            {
                "front": "What is frequency?",
                "back": "Cycles per second",
                "deck_name": "Fourier analysis",
                "guid": "cortex-42-1700000000",
            }
        ]
    )
    rows = _rows(text)
    assert len(rows) == 1
    front, back, deck, tags, guid = rows[0]
    assert "frequency" in front
    assert "Cycles" in back
    assert deck == "Cortex::Fourier analysis"
    assert tags == "cortex fourier-analysis"
    assert guid == "cortex-42-1700000000"


def test_tab_newline_and_html_are_escaped_inside_fields():
    html = markdown_to_anki_html("See <script>alert(1)</script> and a\tb\nline")
    assert "<script>" not in html
    assert "&lt;script&gt;" in html
    assert "\t" not in html
    assert "\n" not in html
    row = _rows(
        render_anki_export(
            [
                {
                    "front": "A\tB\nC",
                    "back": "<img src=x onerror=alert(1)>",
                    "deck_name": "Safe",
                    "guid": "cortex-1-0",
                }
            ]
        )
    )[0]
    assert len(row) == 5
    assert "\t" not in "".join(row)
    assert "<img" not in row[1]
    assert "&lt;img" in row[1]


def test_latex_becomes_anki_mathjax_and_markdown_inline_is_html():
    html = markdown_to_anki_html("Energy **is** $E=mc^2$ and\n\n$$\\int x$$")
    assert r"\(E=mc^2\)" in html
    assert r"\[\int x\]" in html
    assert "$E=mc^2$" not in html
    assert "$$" not in html
    assert "<b>is</b>" in html
    assert html.startswith("<p>")
    code = markdown_to_anki_html("Use `$raw$` and ```\n$also$\n```")
    assert r"\(" not in code
    assert "<code>" in code
    italic = markdown_to_anki_html("say *this*")
    assert "<i>this</i>" in italic


@pytest.mark.parametrize(
    "text",
    [
        "It costs $5 and $10 total",
        "Cost: $5. Price: $7.",
        "From $3 to $4.50 a share",
        "Between $5-$10 per hour",
        "Write the $ sign before amounts in US$",
        "US$5 and US$6",
        "Price $5.00, tax $0.40",
        "$5,000 or $6,000",
    ],
)
def test_dollar_amounts_stay_literal_text(text):
    # Pandoc's rule: no space just inside the delimiters and no digit right
    # after the closing one, so prices are never read as inline math.
    html = markdown_to_anki_html(text)
    assert r"\(" not in html
    assert html == f"<p>{text}</p>"


def test_inline_math_still_converts_next_to_a_price():
    html = markdown_to_anki_html("Let $x$ be the cost, about $5 each, and $e^{i\\pi}+1=0$.")
    assert r"\(x\)" in html
    assert r"\(e^{i\pi}+1=0\)" in html
    assert "about $5 each" in html


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Half is $ \\frac{1}{2} $ here", r"<p>Half is \(\frac{1}{2}\) here</p>"),
        ("So $ x^2 + y^2 = r^2 $.", r"<p>So \(x^2 + y^2 = r^2\).</p>"),
        ("Index $ a_i $ here", r"<p>Index \(a_i\) here</p>"),
        ("Square $ x^2 $ here", r"<p>Square \(x^2\) here</p>"),
        ("Let $ y = 3 $ hold", r"<p>Let \(y = 3\) hold</p>"),
    ],
)
def test_padded_inline_math_with_latex_structure_still_converts(text, expected):
    # Model output often pads the dollars. A padded body that reads like math
    # (a \command, ^, _ or =) still converts, as in the web renderer.
    assert markdown_to_anki_html(text) == expected


def test_fenced_code_language_is_not_part_of_the_code_body():
    html = markdown_to_anki_html("```python\nprint(1)\n```")
    assert "<pre><code>print(1)</code></pre>" in html
    assert "python" not in html


def test_deck_title_sanitises_hierarchy_and_tags_slug_the_title():
    assert deck_name("Child::Name") == "Cortex::Child — Name"
    assert deck_name("") == "Cortex::Untitled"
    assert note_tags("Fourier Transform") == "cortex fourier-transform"
    assert note_tags("") == "cortex"
    assert note_tags("cortex") == "cortex"


def test_protected_spans_do_not_nest_or_accept_user_placeholders():
    rendered = markdown_to_anki_html("$a `b` c$ and `code $literal$`")
    assert r"\(a `b` c\)" in rendered
    assert "<code>code $literal$</code>" in rendered
    assert "\x00" not in rendered
    assert "99" in markdown_to_anki_html("literal \x0099\x00")
    assert "<script>" not in markdown_to_anki_html("$<script>`x`</script>$")

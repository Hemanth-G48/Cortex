"""Safe bulk import of practice questions (GAP-05).

Parsing is bounded (2 MB, 5000 rows), read-only and deterministic: no formulas, macros
or file content are executed, and no model is called. ``preview`` writes nothing.
``commit`` inserts approved questions, skips duplicates by question hash, and is
idempotent on ``client_request_id``.
"""

from __future__ import annotations

import csv
import io
import json
import zipfile

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import PracticeQuestion, QuestionImportBatch, Topic
from app.services.deeptutor.grading import numeric_equivalent
from app.services.kb import KbService
from app.services.kb.question_pipeline import QUESTION_TYPES
from app.services.kb.questions import question_hash

MAX_BYTES = 2 * 1024 * 1024
# A small .xlsx can declare gigabytes of shared strings; bound the declared total before openpyxl inflates it.
MAX_INFLATED_BYTES = 30 * 1024 * 1024
MAX_ROWS = 5000
MAX_REPORTED_ERRORS = 100
MAX_PREVIEW_ROWS = 20
DIFFICULTIES = ("E", "M", "H")
TEXT_TYPES = ("short_answer", "fill_in_blank")
COLUMNS = ("question", "question_type", "options", "answer", "accepted_answers", "explanation", "difficulty")
TEMPLATE_CSV = (
    ",".join(COLUMNS) + "\n"
    + '"Which organelle makes ATP?",choice,"Nucleus|Mitochondria|Ribosome|Golgi",Mitochondria,,"It makes ATP.",E\n'
    + '"Name the optimiser used in deep learning.",short_answer,,gradient descent,"SGD|gradient descent method",,M\n'
    + '"What is 6 x 7?",numeric,,42,,,H\n'
)


class ImportFileError(Exception):
    """The file cannot be read as a bank of questions. The message is safe to show the user."""


def parse_import_file(filename: str, data: bytes) -> list[dict]:
    """Read CSV, JSON or XLSX bytes into raw row dicts keyed by lower-case column name."""
    if len(data) > MAX_BYTES:
        raise ImportFileError("The file is larger than 2 MB.")
    name = (filename or "").lower()
    if name.endswith(".csv"):
        rows = _csv_rows(data)
    elif name.endswith(".json"):
        rows = _json_rows(data)
    elif name.endswith(".xlsx"):
        rows = _xlsx_rows(data)
    else:
        raise ImportFileError("Use a .csv, .json or .xlsx file.")
    if len(rows) > MAX_ROWS:
        raise ImportFileError(f"The file has more than {MAX_ROWS} rows. Split it and import in parts.")
    return rows


def _text_file(data: bytes) -> str:
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise ImportFileError("The file is not UTF-8 text.") from exc


def _csv_rows(data: bytes) -> list[dict]:
    reader = csv.reader(io.StringIO(_text_file(data)))
    try:
        header = [str(c).strip().lower() for c in next(reader)]
    except StopIteration:
        return []
    except csv.Error as exc:
        raise ImportFileError("The CSV could not be read.") from exc
    if "question" not in header:
        raise ImportFileError("The header must include a question column.")
    rows: list[dict] = []
    try:
        for cells in reader:
            if not any(c.strip() for c in cells):
                continue
            rows.append({k: (cells[i] if i < len(cells) else "") for i, k in enumerate(header)})
            if len(rows) > MAX_ROWS:
                break
    except csv.Error as exc:
        raise ImportFileError("The CSV could not be read.") from exc
    return rows


def _json_rows(data: bytes) -> list[dict]:
    try:
        parsed = json.loads(_text_file(data))
    except ValueError as exc:
        raise ImportFileError("The JSON could not be read.") from exc
    if isinstance(parsed, dict):
        parsed = parsed.get("questions")
    if not isinstance(parsed, list):
        raise ImportFileError("JSON must be a list of questions, or an object with a questions list.")
    rows: list[dict] = []
    for item in parsed:
        if len(rows) == MAX_ROWS:
            raise ImportFileError(f"The file has more than {MAX_ROWS} rows. Split it and import in parts.")
        rows.append({str(k).strip().lower(): v for k, v in item.items()} if isinstance(item, dict) else {})
    return rows


def _check_inflated_size(data: bytes) -> None:
    """Reject a workbook whose members declare too much uncompressed data.

    zipfile reads each member only up to its declared size, so the declared total also bounds
    what openpyxl can read. The check runs before ``load_workbook`` inflates anything.
    """
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            declared = sum(info.file_size for info in archive.infolist())
    except zipfile.BadZipFile as exc:
        raise ImportFileError("That is not a readable .xlsx file.") from exc
    if declared > MAX_INFLATED_BYTES:
        raise ImportFileError("The workbook expands to more than 30 MB. Split it and import in parts.")


def _xlsx_rows(data: bytes) -> list[dict]:
    from openpyxl import load_workbook

    _check_inflated_size(data)
    try:
        # Read-only and data-only: formulas are never evaluated, macros are never loaded.
        workbook = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except Exception as exc:  # noqa: BLE001 - any parser failure is a bad file, not a server error
        raise ImportFileError("That is not a readable .xlsx file.") from exc
    try:
        sheet = workbook.worksheets[0]
        iterator = sheet.iter_rows(values_only=True)
        header_row = next(iterator, None)
        if not header_row:
            return []
        header = [_cell(c).lower() for c in header_row]
        if "question" not in header:
            raise ImportFileError("The header must include a question column.")
        rows: list[dict] = []
        for cells in iterator:
            if cells is None or not any(_cell(c) for c in cells):
                continue
            rows.append({k: (cells[i] if i < len(cells) else None) for i, k in enumerate(header) if k})
            if len(rows) > MAX_ROWS:
                break
        return rows
    except ImportFileError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise ImportFileError("That is not a readable .xlsx file.") from exc
    finally:
        workbook.close()


def _cell(value) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def _split(value, sep: str = "|") -> list[str]:
    if isinstance(value, list):
        return [_cell(v) for v in value if _cell(v)]
    return [part.strip() for part in _cell(value).split(sep) if part.strip()]


def _norm(text: str) -> str:
    return " ".join(text.split()).casefold()


def normalize_row(raw: dict) -> tuple[dict | None, str | None]:
    """Validate one row. Returns (candidate, None) or (None, reason). Deterministic only."""
    question = _cell(raw.get("question"))
    if not question:
        return None, "The question is empty."
    if len(question) > 1000:
        return None, "The question is longer than 1000 characters."
    qtype = (_cell(raw.get("question_type")) or "choice").lower()
    if qtype not in QUESTION_TYPES:
        return None, f"Unknown question_type {qtype!r}. Use one of: {', '.join(QUESTION_TYPES)}."
    difficulty = (_cell(raw.get("difficulty")) or "M").upper()
    if difficulty not in DIFFICULTIES:
        return None, "difficulty must be E, M or H."
    explanation = _cell(raw.get("explanation"))
    if len(explanation) > 800:
        return None, "The explanation is longer than 800 characters."
    answer = _cell(raw.get("answer"))
    if not answer or len(answer) > 500:
        return None, "The answer is empty or longer than 500 characters."

    accepted: list[str] = []
    if qtype in TEXT_TYPES:
        accepted = _split(raw.get("accepted_answers"))
        if len(accepted) > 10 or any(len(a) > 200 for a in accepted):
            return None, "At most 10 accepted answers, each up to 200 characters."

    options: list[str] = []
    if qtype == "choice":
        options = _split(raw.get("options"))
        if not 2 <= len(options) <= 6:
            return None, "A choice question needs 2 to 6 options separated by |."
        if any(len(o) > 500 for o in options):
            return None, "Each option is longer than 500 characters."
        if len({_norm(o) for o in options}) != len(options):
            return None, "The options must be distinct."
        match = next((o for o in options if _norm(o) == _norm(answer)), None)
        if match is None:
            return None, "The answer must be exactly one of the options."
        answer = match
    elif qtype == "numeric" and not numeric_equivalent(answer, answer).comparable:
        return None, "A numeric question needs a number as its answer."

    return {
        "question": question,
        "question_type": qtype,
        "options": options,
        "answer": answer,
        "accepted_answers": accepted,
        "explanation": explanation,
        "difficulty": difficulty,
    }, None


def _existing_hashes(db: Session, user_id: int) -> set[str]:
    return {h for (h,) in db.query(PracticeQuestion.question_hash).filter(PracticeQuestion.user_id == user_id).all()}


def preview(db: Session, user_id: int, rows: list[dict]) -> dict:
    """Validate without writing. Row numbers count the header as row 1."""
    existing = _existing_hashes(db, user_id)
    seen: set[str] = set()
    valid = invalid = duplicates = 0
    errors: list[dict] = []
    sample: list[dict] = []
    for number, raw in enumerate(rows, start=2):
        cand, reason = normalize_row(raw)
        if reason:
            invalid += 1
            if len(errors) < MAX_REPORTED_ERRORS:
                errors.append({"row": number, "message": reason})
            continue
        digest = question_hash(cand["question"])
        if digest in existing or digest in seen:
            duplicates += 1
            continue
        seen.add(digest)
        valid += 1
        if len(sample) < MAX_PREVIEW_ROWS:
            sample.append({"row": number, **{k: cand[k] for k in ("question", "question_type", "options", "difficulty")}})
    return {"rows": len(rows), "valid": valid, "invalid": invalid, "duplicates": duplicates,
            "errors": errors, "preview": sample}


def commit(
    db: Session,
    user_id: int,
    topic: Topic,
    rows: list[dict],
    client_request_id: str,
    filename: str | None,
) -> dict:
    """Insert the valid, new rows as approved questions. A repeated client_request_id replays its result."""
    prior = _batch(db, user_id, client_request_id)
    if prior is not None:
        return {**json.loads(prior.result_json or "{}"), "replayed": True}

    existing = _existing_hashes(db, user_id)
    seen: set[str] = set()
    created = skipped = 0
    errors: list[dict] = []
    for number, raw in enumerate(rows, start=2):
        cand, reason = normalize_row(raw)
        if reason:
            if len(errors) < MAX_REPORTED_ERRORS:
                errors.append({"row": number, "message": reason})
            continue
        digest = question_hash(cand["question"])
        if digest in existing or digest in seen:
            skipped += 1
            continue
        seen.add(digest)
        db.add(PracticeQuestion(
            user_id=user_id,
            topic_id=topic.id,
            question=cand["question"],
            question_type=cand["question_type"],
            options=KbService.json_dumps(cand["options"]) if cand["options"] else None,
            answer=cand["answer"],
            accepted_answers_json=KbService.json_dumps(cand["accepted_answers"]) if cand["accepted_answers"] else None,
            explanation=cand["explanation"] or None,
            difficulty=cand["difficulty"],
            status="approved",
            question_hash=digest,
            generation_source="import",
        ))
        created += 1

    result = {"batch_id": None, "created": created, "skipped": skipped,
              "error_count": len(rows) - created - skipped, "errors": errors, "replayed": False}
    batch = QuestionImportBatch(
        user_id=user_id, topic_id=topic.id, client_request_id=client_request_id,
        filename=(filename or "")[:255] or None, created_count=created, skipped_count=skipped,
        error_count=result["error_count"], result_json=json.dumps(result),
    )
    db.add(batch)
    try:
        db.flush()
    except IntegrityError:
        # A concurrent commit with the same request id (or a clashing hash) won the race.
        db.rollback()
        prior = _batch(db, user_id, client_request_id)
        if prior is None:
            from fastapi import HTTPException

            raise HTTPException(409, "Some of these questions were added at the same time. Try the import again.")
        return {**json.loads(prior.result_json or "{}"), "replayed": True}
    result["batch_id"] = batch.id
    batch.result_json = json.dumps(result)
    db.flush()
    return result


def _batch(db: Session, user_id: int, client_request_id: str) -> QuestionImportBatch | None:
    return (
        db.query(QuestionImportBatch)
        .filter(QuestionImportBatch.user_id == user_id, QuestionImportBatch.client_request_id == client_request_id)
        .first()
    )

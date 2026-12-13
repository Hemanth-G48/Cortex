//! Structured errors rendered with the exact wire shape FastAPI produces.
//!
//! The React frontend (`frontend/src/services/api/core.ts`) reads
//! `body.detail ?? body.error ?? body.message` and shows it to the user.
//! FastAPI/Starlette renders `HTTPException` as `{"detail": "..."}` and
//! request-validation failures as
//! `{"detail": [{"loc": [...], "msg": "...", "type": "..."}]}`.
//! [`ErrorBody`] reproduces both so the frontend behaves identically against
//! the Rust backend. Domain crates return [`ApiError`]; the API crate maps it
//! to HTTP. Internal details are logged, never leaked in the body beyond the
//! mapped message (also avoiding sensitive document content in errors).

use serde::Serialize;

/// Error body matching FastAPI's `{"detail": ...}` envelope.
#[derive(Debug, Clone, Serialize)]
pub struct ErrorBody {
    /// Either a plain message (`HTTPException`) or the list of field errors
    /// (422 validation), mirroring Pydantic/FastAPI output.
    pub detail: serde_json::Value,
}

impl ErrorBody {
    /// Plain-message body, e.g. `{"detail": "Task not found"}`.
    #[must_use]
    pub fn message(msg: impl Into<String>) -> Self {
        Self {
            detail: serde_json::Value::String(msg.into()),
        }
    }

    /// Validation body from a single field error, shaped like FastAPI's 422
    /// payload: `[{"loc": ["body", "<field>"], "msg": ...}]`.
    #[must_use]
    pub fn validation(field: &str, msg: impl Into<String>) -> Self {
        Self {
            detail: serde_json::json!([{
                "loc": ["body", field],
                "msg": msg.into(),
                "type": "value_error",
            }]),
        }
    }

    /// Pydantic `missing` body (Phase 3b parity): required field absent.
    /// Golden: `{"type":"missing","loc":["body","title"],"msg":"Field required","input":{...}}`.
    #[must_use]
    pub fn missing(field: &str, input: &serde_json::Value) -> Self {
        Self {
            detail: serde_json::json!([{
                "type": "missing",
                "loc": ["body", field],
                "msg": "Field required",
                "input": input.clone(),
            }]),
        }
    }

    /// Pydantic `time_parsing` body (Phase 3b parity for `datetime.time`).
    /// Golden: `{"type":"time_parsing","loc":["body","time"],"msg":"Input should
    /// be in a valid time format, <reason>","input":"<raw>","ctx":{"error":"<reason>"}}`.
    #[must_use]
    pub fn time_parsing(input: &serde_json::Value, reason: &str) -> Self {
        Self {
            detail: serde_json::json!([{
                "type": "time_parsing",
                "loc": ["body", "time"],
                "msg": format!("Input should be in a valid time format, {reason}"),
                "input": input.clone(),
                "ctx": {"error": reason},
            }]),
        }
    }
}

/// Domain/API error taxonomy. Status codes match the Python behaviour:
/// 404 for missing rows, 422 for validation, 500 otherwise.
///
/// The database variant carries a log-safe summary only; the `From<sqlx::Error>`
/// conversion lives in `cortex-database` so `cortex-core` stays SQLx-free.
#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    /// Row not found (scoped to the owner). Message matches Python copy.
    #[error("{0}")]
    NotFound(String),
    /// Input failed validation (mirrors the Python rule that was violated).
    #[error("validation failed: {0}")]
    Validation(String),
    /// Database failure. Details are logged server-side and intentionally
    /// not echoed to the client.
    #[error("database error: {0}")]
    Database(String),
    /// Unexpected internal failure.
    #[error("internal error: {0}")]
    Internal(String),
}

impl ApiError {
    /// HTTP status code for this error.
    #[must_use]
    pub const fn status(&self) -> u16 {
        match self {
            Self::NotFound(_) => 404,
            Self::Validation(_) => 422,
            Self::Database(_) | Self::Internal(_) => 500,
        }
    }

    /// Wire body (`{"detail": ...}`) for this error.
    #[must_use]
    pub fn body(&self) -> ErrorBody {
        match self {
            Self::NotFound(m) => ErrorBody::message(m.clone()),
            Self::Validation(m) => ErrorBody::message(m.clone()),
            Self::Database(_) | Self::Internal(_) => ErrorBody::message("Internal Server Error"),
        }
    }
}

//! Shared single-owner helpers.
//!
//! Cortex is tokenless and single-user (`backend/app/services/users.py`):
//! the owner is the first `users` row, created on demand. The Rust backend
//! preserves this exactly — no Authorization header is required or consulted
//! in production, matching the frontend's `core.ts` behaviour.

/// Validate a required title/name field the way SQLAlchemy `nullable=False`
/// plus Python non-empty checks behave: must be present and non-blank.
///
/// # Errors
/// Returns [`crate::ApiError::Validation`] when the title is blank.
pub fn validate_title(title: &str) -> Result<(), crate::ApiError> {
    if title.trim().is_empty() {
        return Err(crate::ApiError::Validation(
            "String should have at least 1 character".to_string(),
        ));
    }
    Ok(())
}

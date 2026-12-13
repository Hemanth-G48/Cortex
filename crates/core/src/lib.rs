//! Shared domain types, configuration and errors for Cortex.
//!
//! This crate intentionally contains no I/O: pure types and validation rules
//! mirrored from the Python Pydantic schemas so the Axum layer can validate
//! identically (see `docs/API_COMPATIBILITY.md`).

pub mod config;
pub mod error;
pub mod owner;

pub use config::Config;
pub use error::{ApiError, ErrorBody};
pub use owner::validate_title;

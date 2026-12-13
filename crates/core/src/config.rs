//! Application configuration, read from the environment.
//!
//! Mirrors the relevant subset of `backend/app/config.py` (Pydantic settings).
//! Unknown variables are ignored, matching Python behaviour. Secrets are never
//! logged.

use std::env;
use std::net::SocketAddr;
use std::path::PathBuf;

/// Runtime configuration for the Rust backend.
#[derive(Debug, Clone)]
pub struct Config {
    /// SQLite database URL understood by SQLx, e.g.
    /// `sqlite://backend/student_os.db?mode=rwc`.
    pub database_url: String,
    /// Bind address. Loopback-only by default (single-user local app);
    /// `BIND_HOST=0.0.0.0` exposes it deliberately.
    pub bind_addr: SocketAddr,
    /// `true` makes the pool read-only (`mode=ro`): the Rust process may
    /// inspect the database but every write fails loudly. Used for safe
    /// first contact with the real `student_os.db`.
    pub database_read_only: bool,
    /// Explicit opt-in required before running SQLx migrations against a
    /// pre-existing Cortex database. Mirrors the brief's rule: no destructive
    /// or schema-changing operation without explicit approval.
    pub run_migrations: bool,
    /// Folder that holds the (future) read-only vault roots. Paths are
    /// validated against this root before any file access.
    pub vault_root: Option<PathBuf>,
    /// Google OAuth configured? (mirrors `google_oauth.is_configured()`:
    /// both client id and secret non-empty). Secret itself never stored/logged.
    pub google_configured: bool,
}

impl Config {
    /// Build configuration from environment variables.
    ///
    /// Recognised variables (defaults in brackets):
    /// - `DATABASE_URL` [`sqlite://backend/student_os.db?mode=rwc`]
    /// - `BIND_HOST` [`127.0.0.1`], `BIND_PORT` [`8000`]
    /// - `DATABASE_READ_ONLY` [`false`]
    /// - `RUN_MIGRATIONS` [`false`]
    /// - `VAULT_ROOT` [unset]
    ///
    /// # Errors
    /// Returns an error only if `BIND_HOST`/`BIND_PORT` cannot be parsed.
    pub fn from_env() -> Result<Self, std::io::Error> {
        let host = env::var("BIND_HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
        let port: u16 = env::var("BIND_PORT")
            .unwrap_or_else(|_| "8000".to_string())
            .parse()
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))?;
        let addr: SocketAddr = format!("{host}:{port}")
            .parse()
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))?;

        Ok(Self {
            database_url: env::var("DATABASE_URL")
                .unwrap_or_else(|_| "sqlite://backend/student_os.db?mode=rwc".to_string()),
            bind_addr: addr,
            database_read_only: env_truthy("DATABASE_READ_ONLY"),
            run_migrations: env_truthy("RUN_MIGRATIONS"),
            vault_root: env::var("VAULT_ROOT")
                .ok()
                .filter(|s| !s.is_empty())
                .map(PathBuf::from),
            google_configured: {
                let id_ok = env::var("GOOGLE_CLIENT_ID")
                    .map(|v| !v.trim().is_empty())
                    .unwrap_or(false);
                let secret_ok = env::var("GOOGLE_CLIENT_SECRET")
                    .map(|v| !v.trim().is_empty())
                    .unwrap_or(false);
                id_ok && secret_ok
            },
        })
    }
}

fn env_truthy(name: &str) -> bool {
    matches!(
        env::var(name).ok().as_deref(),
        Some("1" | "true" | "TRUE" | "True" | "yes")
    )
}

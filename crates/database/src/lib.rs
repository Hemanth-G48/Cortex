//! SQLx/SQLite pool, embedded migrations and single-owner resolution.
//!
//! Data-safety rules (see `docs/DATABASE_MIGRATION.md`):
//! - The pool defaults to read-write-create only when explicitly configured;
//!   callers can force `mode=ro` for inspection of the real database.
//! - Migrations run only when `Config::run_migrations` is set. The embedded
//!   baseline migration reproduces the current Python schema exactly and is
//!   a no-op against a database that already has every table.
//! - Foreign-key enforcement stays OFF, matching Python
//!   (`PRAGMA foreign_keys` is never enabled in `backend/app/database.py`):
//!   the live database contains 4,357 pre-existing FK violations, so turning
//!   enforcement on would break deletes the frontend relies on.

use cortex_core::{ApiError, Config};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::{Pool, Sqlite};
use std::str::FromStr;
use std::time::Duration;

/// Shared SQLite pool type.
pub type DbPool = Pool<Sqlite>;

/// Embedded SQLx migrations (`migrations/` at the workspace root).
pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("../../migrations");

/// Convert any SQLx failure into the domain error (log-safe summary).
///
/// Defined as a free function rather than `From` because orphan rules forbid
/// implementing `From<sqlx::Error>` for `cortex_core::ApiError` from this
/// crate. Domain crates call this at their SQLx boundaries.
pub fn db_err(e: impl std::fmt::Display) -> ApiError {
    ApiError::Database(e.to_string())
}

/// Build the connection pool for `config`.
///
/// WAL mode is enabled on every connection (like Python), the busy timeout is
/// 30s, and the pool matches the Python sizing (15 + 20 overflow) so a page
/// load's parallel burst cannot stall.
///
/// # Errors
/// Returns [`ApiError::Database`] if the URL is invalid or the pool cannot
/// connect.
pub async fn connect(config: &Config) -> Result<DbPool, ApiError> {
    let mut opts = SqliteConnectOptions::from_str(&config.database_url).map_err(db_err)?;
    opts = opts
        .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal)
        .busy_timeout(Duration::from_secs(30))
        .foreign_keys(false)
        .read_only(config.database_read_only)
        .create_if_missing(!config.database_read_only);
    let pool = SqlitePoolOptions::new()
        .max_connections(35)
        .min_connections(1)
        .acquire_timeout(Duration::from_secs(10))
        .connect_with(opts)
        .await
        .map_err(db_err)?;
    tracing::info!(
        read_only = config.database_read_only,
        "database pool connected"
    );
    Ok(pool)
}

/// Run embedded migrations when explicitly enabled.
///
/// Against the existing Cortex database this only creates the FTS-free
/// baseline bookkeeping (`_sqlx_migrations`) because every baseline table
/// already exists (`CREATE TABLE IF NOT EXISTS`); no rows are touched.
///
/// # Errors
/// Returns [`ApiError::Database`] on migration failure.
pub async fn run_migrations(pool: &DbPool, enabled: bool) -> Result<(), ApiError> {
    if !enabled {
        tracing::info!("migrations skipped (RUN_MIGRATIONS not set)");
        return Ok(());
    }
    MIGRATOR.run(pool).await.map_err(db_err)?;
    tracing::info!("migrations applied");
    Ok(())
}

/// Resolve the single application owner, creating it on first use.
///
/// Mirrors `services/users.py::current_user` exactly: the first `users` row
/// is the owner; on an empty database a minimal `Owner` row is inserted.
///
/// # Errors
/// Returns [`ApiError::Database`] on query failure.
pub async fn current_owner_id(pool: &DbPool) -> Result<i64, ApiError> {
    let row: Option<(i64,)> = sqlx::query_as("SELECT id FROM users ORDER BY id LIMIT 1")
        .fetch_optional(pool)
        .await
        .map_err(db_err)?;
    if let Some((id,)) = row {
        return Ok(id);
    }
    let result = sqlx::query("INSERT INTO users (name) VALUES ('Owner')")
        .execute(pool)
        .await
        .map_err(db_err)?;
    Ok(result.last_insert_rowid())
}

//! Cortex Axum API binary.
//!
//! Phase 1+3a: health + productivity + courses CRUD against the existing
//! SQLite database, with FastAPI-compatible wire behaviour. See
//! `docs/RUST_MIGRATION_PLAN.md` for the remaining groups.

use cortex_core::Config;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let config = Config::from_env()?;
    let pool = cortex_database::connect(&config).await?;
    cortex_database::run_migrations(&pool, config.run_migrations).await?;

    let state = cortex_api::AppState {
        pool,
        // Mirror backend/app/config.py defaults (APP_NAME / VERSION).
        app_name: std::env::var("APP_NAME").unwrap_or_else(|_| "Student Life OS".to_string()),
        version: std::env::var("APP_VERSION").unwrap_or_else(|_| "0.1.0".to_string()),
        google_configured: config.google_configured,
    };
    cortex_api::serve(&config, state).await?;
    Ok(())
}

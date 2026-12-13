# Cortex — Rust Migration Audit Review (Phase 1 Independent Verification)

Date: 2026-12-12 · Reviewer: coordinator + 4 independent subagents (sidecars in `docs/phase1/`)
Original audit (`docs/RUST_MIGRATION_AUDIT.md`, sha256 `c72a2278…`) is **not modified** by this review. Corrections live here.

## Verdict classes
- **VERIFIED** — independently reproduced by execution/recomputation.
- **VERIFIED-FROM-SOURCE** — confirmed by reading code; not executed.
- **REPORTED-ONLY** — prior worker claim; reviewer did not reproduce.
- **INCORRECT** — contradicted by evidence (correction recorded).
- **UNABLE** — could not be checked this phase.

## Claim-by-claim verdicts

### Routes & frontend (sidecar `_routes_sidecar.md`)
| Claim | Verdict | Note |
|---|---|---|
| 595 decorators + health = 596; GET261 POST231 PUT49 DELETE52 PATCH2 | VERIFIED | AST=regex; OpenAPI diff empty; 486 distinct paths |
| 536 sites / 527 pairs / 522 matched / 73 uncalled | VERIFIED | 531/536 sites matched |
| 96 dead client fns | VERIFIED-FROM-SOURCE | 96 in 4-dir scope; strict recount 98 |
| D-1 double `/api` (kb.ts:11/31/33/58) | VERIFIED | Always `/api/api/...` → 404 |
| D-2 backup-export GET vs POST-only | VERIFIED | kb_backup.py:20 POST only |
| 337/595 no response_model | VERIFIED-FROM-SOURCE | TS is de-facto contract |

### Database (sidecar `_database_sidecar.md`)
| Claim | Verdict | Note |
|---|---|---|
| 120 declared / 119 live tables; kb_embedding_spaces missing; kb_fts undeclared | VERIFIED | |
| 80,249 rows; 38 empty; 1,093 vs 1,115 cols; 4 missing cols | VERIFIED | 119/119 rows re-match |
| 342 indexes; 162/179 FKs; 4,357 violations; 58.6% freelist | VERIFIED | 4,350 document_tags + 7 kb_citations |
| Baseline exact reproduce + no-op + kb_fts gap | VERIFIED | Executed on copies |
| “100,229 rows incl FTS” | **INCORRECT (minor)** | 100,229 excl. sqlite_stat1; 100,235 incl. it |
| §13.13 uniques duplicate risk | REFINED | ai_insights clean; courses dups only under NULLs → UNIQUE still creatable |

### Inconsistency #1 — `kb_jobs.dedup_key` (RESOLVED: §11/§5 wrong, §13 right)
Live `PRAGMA table_info(kb_jobs)` = 13 columns, **no dedup_key**. Model (`job.py:31`), `COLUMN_MIGRATIONS` (`database.py:187`), service code (`lifecycle.py:98,129`, `jobs.py:115`) all require it; the other 4 migration columns ARE present, so `migrate_schema()` predates the dedup feature. Copy probe: dedup SELECT/INSERT → `OperationalError: no such column`; succeeds after applying the 4 adds. Audit §11.7 (line 1727) and §5 (line 125) describe intended code, not live schema. **Consequence:** auto-refresh dedup fails against this DB file until Python startup migration runs — Rust must treat dedup_key as M1 work, not existing schema. §13 lines 2733/2762/2771/2868 are correct.

### Second Brain / AI (sidecar `_ai_sidecar.md`)
| Claim | Verdict | Note |
|---|---|---|
| 17A/3B/1C; requirements:49 line-join; watchdog absent; OCR absent | VERIFIED | Clean-env python runs |
| Hash embedder 12/12 bit-identical | VERIFIED (Python half re-executed 11/11 + pair) | Rust half: prior scratch crate, NOT in repo — treat as REPORTED-ONLY until ported as a test |
| CUDA silent-CPU cliff | VERIFIED mechanism | Tiny-ONNX repro; 14.5×/11.6× = REPORTED-ONLY (scratch bench) |
| Rust fastembed 7.8.2 same-model default | REPORTED-ONLY (sourced) | No Rust embedding code exists in workspace |
| Neural parity (BGE/rerank) | **UNABLE — not executed** | Stored vectors structural-only (5,772 fastembed/384, norms 1.0) |
| 1,572 docs / 23,358 edges / 5,772 chunks+embeddings | VERIFIED | Read-only counts |

### Rust implementation (sidecar `_rust_sidecar.md`)
| Claim | Verdict | Note |
|---|---|---|
| build/test/fmt green; clippy warn-only (30 diags) | VERIFIED | Both coordinator + subagent ran |
| Health/tasks/courses-CRUD parity | VERIFIED | 7/7 tests; live-copy parity Phase 0 |
| Courses subroutes = 501 stubs | VERIFIED-FROM-SOURCE | 9 routes, header-documented |
| “Migration complete” (any reading) | **INCORRECT if claimed** | Only ~13/596 routes migrated; ~100 routers absent by design |

## Corrections register (apply to audit by reference, file untouched)
1. §5/§11 `kb_jobs.dedup_key` → read as “model feature, not yet migrated live” (§13 correct).
2. §13 “100,229 rows” → 100,229 excl. sqlite_stat1 (100,235 incl.).
3. §14 speedup ratios + Rust-half hash proof → REPORTED-ONLY until re-executed in-repo.
4. Any “embeddings parity proven” reading → hash-parity only; neural parity unexecuted.

## What was NOT verified this phase (explicit)
BGE cosine gate, reranker equivalence, PDF extraction quality, frontend vitest run, Python pytest re-run (Phase 0 §10 stands: 1,788 passed dirty-tree baseline), performance comparison. No test is claimed passed unless listed above as executed.

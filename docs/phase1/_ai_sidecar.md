# Phase 1 evidence — Second Brain / AI dependencies + embedding parity scope

**Date:** 2026-12-12 · **Scope:** independent verification of the claims in
`docs/RUST_MIGRATION_AUDIT.md` §14 + `docs/PYTHON_DEPENDENCY_REGISTER.md`.
**Method:** read-only. No shared report modified, no DB write, `backend/benchmark_gpu.py`
NOT run (it deletes KB rows: `db.query(KbEmbedding).filter(user_id==1).delete()` et al.).
Hash-parity and stored-vector checks executed; neural (BGE/rerank) parity NOT executed
(per brief) — existing vs executed distinguished throughout.

DB integrity before/after: `backend/student_os.db` md5 `d1a3404dd8d43244366bf2e0b9fba07a`,
181,653,504 bytes, mtime `2026-11-11 15:23:47 +0530` — unchanged after all checks
(all DB access `mode=ro&immutable=1`).

Env note: the agent shell exports a polluted `PYTHONPATH` (Hermes py3.14 site-packages)
that breaks the backend venv numpy import. All Python checks below were run with
`env -i PATH=/usr/bin:/bin HOME=/home/hemanth backend/.venv/bin/python …` (clean env).

---

## 1. Classification tally: 17A / 3B / 1C — CONFIRMED (as a register-internal count)

Register §3 rows 1–21 tally exactly **17 A, 3 B, 1 C** (counted from the table cells,
not the prose summary):

- **B (3):** `pypdf` (#8), `pytesseract` (#15), `pdf2image` (#16).
- **C (1, outside slice):** `playwright` (#19).
- **A (17):** fastapi, uvicorn, sqlalchemy, pydantic, pydantic-settings, python-multipart,
  bcrypt, python-docx, httpx, numpy, python-frontmatter, fastembed-gpu, onnxruntime-gpu,
  Pillow, watchdog, mcp, pytest(+plugins).

Audit §14.2 lists the same 17/3/1 and the C-item is consistently `playwright`.
Classification is a *judgement* (named Rust target + risk + gate), not a measurement —
incl. "A (gated)" for fastembed-gpu/onnxruntime-gpu, whose gate (§8.2 cosine) has
**never been run** (see §4). Treat 17A as "mechanical port identified", not "ported".

## 2. No sidecar; Rust fastembed 7.8.2 same-model claim — TRUE AS DESIGN, NOT YET REALISED

- **No sidecar code exists.** `grep -ri sidecar backend/app/ crates/` → no hits.
  The sidecar is a *specified contingency* only (register §6, audit §14.4): triggers are
  (a) `ort` CUDA EP cannot register, (b) Rust fastembed cannot load ms-marco files,
  (c) BGE cosine gate fails unfixably in a day. Verdict "(R) pure Rust. No sidecar." stands.
- **Rust embedding code does not exist in the workspace.** `crates/` contains only
  `core, database, productivity, academics, api`. No `crates/embeddings/` (despite
  `docs/RUST_TARGET_ARCHITECTURE.md:36` drawing it), no `crates/kb/`.
  Workspace `Cargo.toml` members = the 5 above; deps = tokio/axum/sqlx/serde/validator/
  chrono/tracing/thiserror only. `grep -w embed crates/**/*.rs` → zero hits;
  `grep fastembed|ort|onnx Cargo.lock` → no `fastembed`/`ort` package entries.
  The only "kb" hit in Rust is a stub route `POST /api/courses/sync-kb → courses_not_yet_migrated`.
- **Same-model claim (register §6/§12):** Rust `fastembed` 7.8.2's default model is
  `BAAI/bge-small-en-v1.5`, matching `EMBEDDINGS_LOCAL_MODEL` (`backend/app/config.py:146`),
  and `TextRerank::try_new_from_user_defined` can load arbitrary ONNX rerankers
  (ms-marco is *not* in the `RerankerModel` enum, so user-defined path is mandatory).
  This is a crates.io/docs.rs-sourced claim — plausible and name-exact, but
  **unexecuted**: no Rust binary has embedded anything. Do not read it as parity evidence.

## 3. Provider availability (executed)

| Check | Result |
|---|---|
| `nvidia-smi` | RTX 3050 6GB Laptop, driver **595.104.02**, CUDA **13.2**, 6144 MiB |
| `backend/.venv` Python | 3.12.12; clean-env imports: fastembed **0.8.0** ✓, onnxruntime **1.28.0** ✓, numpy **2.5.1** ✓, Pillow **12.3.0** ✓, playwright ✓ |
| `ort.get_available_providers()` | `['TensorrtExecutionProvider', 'CUDAExecutionProvider', 'CPUExecutionProvider']` |
| Absent (clean-env `ModuleNotFoundError`) | **watchdog, mcp, pytesseract, pdf2image** — exactly as claimed |
| Model cache | `backend/model_cache` 152M, both ONNX present: `models--qdrant--bge-small-en-v1.5-onnx-q/…/model_optimized.onnx`, `models--Xenova--ms-marco-MiniLM-L-6-v2/…/onnx/model.onnx` |

Caveat: with the polluted agent `PYTHONPATH`, numpy/fastembed imports *fail* (py314 wheels
shadow py312). Any benchmark run from a contaminated shell will misreport. Use clean env.

## 4. Embedding parity — the critical distinction

### 4a. Hash embedder (`local_embed`) — EXECUTED, 12/12 ✅

Recomputed `app/services/embeddings.local_embed()` (dim=384) on the register §8.1
synthetic cases and SHA-256'd the f32-LE vectors. **All 11 published digests match**,
plus the 12th (case pair) matches — i.e. **12/12**:

| Case | Result |
|---|---|
| ascii_lower, whitespace, accents_precomposed, accents_combining, cjk, emoji, underscore_punct, digits, join_control_zwnj, empty, only_punctuation | ✅ digest-identical to register table |
| `TCP Three-Way Handshake` ≡ `tcp three-way handshake` | ✅ same digest as ascii_lower |

This proves the *Python* digests in the register are accurate today, and the trap table
(`\w+` vs `[\p{Alphabetic}\p{Nd}_]+`, `(text or " ")` empty quirk) is correctly described.
**Scope limit:** this proves Python↔published-digest, NOT Python↔Rust. The Rust port
(`tokenparity` crate in the original audit) is not in this repo and was not re-run here;
register §8.1's "12/12 bit-identical Python↔Rust" rests on that scratch crate.
Hash parity ≠ neural parity — different code path, different risk.

### 4b. Neural BGE + rerank parity — EXISTS AS SPEC, NEVER EXECUTED ❌/⏳

- **Stored vectors verified read-only:** `kb_embeddings` 5,772 rows, **all** `model='fastembed'`,
  `dim=384`; every vector parses to exactly 384 floats; every norm = 1.0 (±1e-3, 0 bad).
  Stored-vector format note: elements are JSON **strings** (`["0.01959845", …]`), not numbers —
  parity tests must `float()` them. 1:1 chunk↔embedding (0 orphans either way);
  `kb_documents` **1,572**, `kb_edges` **23,358**, jobs done 112 / failed 6,
  doc status unchanged 1,567 / draft 3 / failed 2. All match §13.8/§14 exactly.
  Live `kb_embeddings` has **no `space` column** (cols: id,user_id,chunk_id,model,dim,
  content_hash,vector,created_at) — Phase-3 space machinery never ran live; `ix_…_chunk_id UNIQUE` applies.
- **What exists:** Python fastembed-GPU path (`embeddings.py` `_get_fastembed`,
  `providers=[CUDA,CPU]`, `batch_size=256`); reranker `TextCrossEncoder(Xenova/ms-marco-MiniLM-L-6-v2)`
  (`kb/search.py:159-163`, `KB_RERANK_MODEL` config:108) with 300s failure backoff +
  fused-order degrade (register invariant 7.7, code-confirmed).
- **What was actually executed (this verification):** stored-vector shape/norm counts only.
  No BGE embed, no rerank, no cosine gate — per brief (no big-model load unless cached/fast;
  here deliberately avoided to keep the check disposable). Prior audit numbers
  (14.5×/11.6×, §5 below) come from scratch scripts (`bench_py_stack*.py`) not in repo.
- **Gate still required before any Rust cutover (register §8.2/§8.3):** cosine ≥0.9999
  per-vector over 200 real chunks + norm ±1e-4 + rerank Spearman ≥0.99 + graded-eval
  per-query top-10 equivalence (61 queries; ±0.01 mean gate false-fails >50% — audit §14.8).
  Re-embed recovery is cheap *if* GPU numbers hold: 5,772 ÷ 128 × 18.27ms ≈ 0.82s.

## 5. CUDA preload cliff: 14.5× / 11.6×, silent CPU fallback — MECHANISM CONFIRMED, RATIOS UNREPRODUCED

- Prior measured ratios (register §2 / audit §14.3): embed batch32 GPU 6.76ms vs CPU 98.33ms
  (**14.5×**); rerank 30 pairs 5.36ms vs 62.39ms (**11.6×**). **Not re-benchmarked here**
  (would require loading BGE/ms-marco; also `benchmark_gpu.py` is destructive — confirmed
  deletes embeddings/chunks/documents for user 1, lines 18–21/94–96; **do not run**).
- **Mechanism reproduced live** with a tiny bundled ONNX (`onnxruntime/datasets/mul_1.onnx`,
  no big model): WITHOUT preload → session providers `['CPUExecutionProvider']` only, with
  `Failed to load …libonnxruntime_providers_cuda.so … libcublasLt.so.12: cannot open shared
  object file` + `Failed to create CUDAExecutionProvider. Require cuDNN 9.* and CUDA 12.*`
  (warning, not error — silent degrade confirmed). WITH preload → `['CUDAExecutionProvider',
  'CPUExecutionProvider']`. Lib count matches claim exactly: **22 `.so` files across 7
  `nvidia/*/lib` dirs** (cudnn 10, cuda_nvrtc 4, cublas 3, cufft 2, nvjitlink/curand/cuda_runtime 1 ea).
- `embeddings._preload_nvidia_libs()` code-confirmed (ctypes RTLD_GLOBAL best-effort scan).
  Why the pin: PyPI `onnxruntime-gpu` targets CUDA 13; `requirements.txt:43` pins NVIDIA
  CUDA-12 wheel 1.28.0 (cp312/manylinux-specific — defect D4). Rust `ort` rc.15 prebuilt
  CUDA ≥13.2 binaries match this driver, but that path is unbuilt (see §2).

## 6. requirements.txt defects — ALL CONFIRMED VERBATIM

- **Line 49 `# Pillowmcp>=1.26,<2`** (`od -c`: `#␣Pillowmcp>=1.26,<2\n`): `# Pillow` lost its
  newline, gluing `mcp>=1.26,<2` into a comment. `pip install -r requirements.txt` therefore
  never installs `mcp`; clean-env import confirms `mcp` absent; `app/mcp_server.py:18`
  (`from mcp.server.fastmcp import FastMCP`) fails only when the MCP server is wanted
  (never imported by `main.py`) — worst-kind silent failure (register D1). Fix: split into
  `# Pillow` + uncommented `mcp>=1.26,<2` (or install explicitly). Not fixed here (read-only).
- **OCR deps absent:** `pytesseract`/`pdf2image` commented (L47–48) and `ModuleNotFoundError`;
  `kb/ocr.py` is import-guarded, `KB_OCR_ENABLED=False` (config:125) → `ocr_available()=False`.
  Pillow *is* installed (12.3.0, transitive via fastembed-gpu) but commented — declared≠installed
  divergence both ways (D3). Enabling OCR today fails ingest, does not degrade (pipeline.py).
- **Declared vs installed pins current:** fastembed-gpu 0.8.0, onnxruntime-gpu 1.28.0,
  numpy 2.5.1, Pillow 12.3.0 in venv dist-info; config `EMBEDDINGS_BACKEND=fastembed`,
  `EMBEDDINGS_LOCAL_MODEL=BAAI/bge-small-en-v1.5`, `EMBEDDINGS_DIM=384`, `MODEL_CACHE_DIR=./model_cache`.

## 7. Watchdog / watcher — CONFIRMED: polling 30s is the only live path

- `watchdog` undeclared in requirements.txt and absent from venv (import probe).
  `kb/watcher.py:321-334` `_start_watchdog()` import-guards → logs `watchdog unavailable —
  using polling fallback`, returns False; `_poll_loop` always runs (L368-371) at
  `KB_WATCH_POLL_INTERVAL=30` (`config.py:77`), floored to 300s while an observer *would* be active
  (`OBSERVED_POLL_FLOOR_SECONDS=300`, watcher:41). Event path has never executed here —
  Rust `notify` adoption is an upgrade; parity = port `_poll_loop` first (register §7.9/D2).

## 8. Verdict table

| Claim | Verdict | Evidence |
|---|---|---|
| 17A/3B/1C | ✅ register tally exact | §1 cell-count; B=pypdf/pytesseract/pdf2image, C=playwright |
| No sidecar | ✅ design verdict, no code | §2 grep; register §6 / audit §14.4 |
| Rust fastembed 7.8.2 same bge-small | ⚠️ sourced, unexecuted | default-model name match; zero Rust embed code in `crates/` |
| Hash 12/12 bit-identical | ✅ Python half re-executed today | §4a digests 11/11 + case pair; Rust half = prior scratch crate, not in repo |
| Neural parity | ❌ never executed | §4b spec only (§8.2 gate); stored vectors healthy but no Rust vector exists to compare |
| CUDA 14.5×/11.6× only w/ preload, else silent CPU | ✅ mechanism live; ⚠️ ratios prior-only | §5 tiny-model probe; ratios from audit scratch benches |
| `# Pillowmcp` breaks mcp | ✅ verbatim | §6 od + import probe |
| watchdog absent, polling 30s | ✅ | §7 import probe + watcher code |
| OCR deps absent | ✅ | §6 import probe, `KB_OCR_ENABLED=False` |
| 5772 dim384 model=fastembed; 1572 docs; 23358 edges | ✅ read-only recount | §4b; md5 unchanged |

**Bottom line:** dependency *inventory* claims are accurate and reproducible. Embedding
*parity* is proven only for the deterministic hash embedder (Python side). Neural parity —
the load-bearing claim for deleting `fastembed-gpu` — remains a well-specified, unrun gate:
no Rust inference code exists yet, so there is nothing to be 12/12 *with*. Next step when
taken: build `crates/embeddings` (ort+fastembed, CPU first), run §8.2 cosine gate on 200
chunks vs stored vectors (mind string-float format), then §8.3 per-query top-10 equivalence.

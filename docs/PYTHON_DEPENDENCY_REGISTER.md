# Cortex — Python Dependency Register (Second Brain / AI slice)

**Phase 0 Rust migration — evidence register.**
Scope: the Second Brain knowledge pipeline, the AI/LLM client, and local inference (embeddings + reranking).
Status: read-only audit. No application code was changed; nothing was written to `student_os.db`.

Companion section: [`RUST_MIGRATION_AUDIT.md` → "Second Brain / AI pipeline + Python dependency classification"](./RUST_MIGRATION_AUDIT.md).

---

## 0. Scope, method, and classification scheme

### What this register owns

| In scope | Out of scope (other Phase 0 slices) |
|---|---|
| `backend/app/services/embeddings.py`, `ai_client.py`, `ai_providers.py`, `ai_fallback.py`, `ai_cache.py`, `text_extractor.py`, `ingestion.py` | HTTP routing/DI, ORM models, migrations (`crates/api`, `crates/database`) |
| `backend/app/services/kb/{pipeline,chunker,embedder,vector_index,search,fts,fusion,graph,jobs,scanner,watcher,rag,grounding,ocr,markdown_parser}.py` | Productivity/academics domain logic |
| `backend/requirements.txt`, AI/KB/EMBEDDINGS settings in `backend/app/config.py` | Frontend |

### How the dependency list was produced

Three independent sources, cross-checked — no dependency is listed from memory:

1. **Declared:** `backend/requirements.txt` (49 lines, 15 uncommented requirement lines).
2. **Used:** import scan of every `backend/app/**/*.py` (`grep` of `^import` / `^from`).
3. **Installed:** `.venv/bin/pip freeze` — 70 packages. This is the only way to see what `fastembed-gpu` drags in, and it caught three dependencies that are *imported but undeclared* (§11).

Where a dependency is imported, the module and line are recorded. Where it is only present transitively, the requiring package is named.

### Classification

| Cat | Meaning | Bar to clear |
|---|---|---|
| **A** | Migrate to Rust. The Rust crate covers the behaviour and no Python-specific semantics have to survive. | A named crate exists, is maintained, and the port is mechanical. |
| **B** | Investigate. A candidate crate exists, but its *output* must be measured against Cortex's own corpus before committing, because "works" is not "same results". | Named candidate **and** the specific risk **and** the measurement that retires the risk. |
| **C** | Retain Python temporarily, behind an explicit interface. | No credible Rust equivalent, or behaviour drift is riskier than keeping the dependency. Must state the interface and the exit path. |

A classification is a *verdict on the dependency*, not on the module. `numpy` is A even though `vector_index.py` is subtle, because the subtlety lives in Cortex's code (which ports) rather than in the library.

---

## 1. Verdict summary

| Category | Count | What it means for the dependency footprint |
|---|---:|---|
| **A** — migrate to Rust | 17 in-slice | These plus their transitive tree leave the stack entirely. |
| **B** — investigate | 3 | Stay Python until a corpus measurement clears them. |
| **C** — retain temporarily | 1 (outside this slice) | `playwright` (PortSwigger browser login); not on the Second Brain path. |
| Transitive packages removed as a side effect | **24** | Enumerated in §4 — the real cost of `fastembed-gpu`: 3.45 GB of the 3.8 GB venv. |

### The three headline verdicts

1. **Local inference moves to Rust — do not build a Python sidecar.** `fastembed` 7.8.2 (Rust) uses the same `ort`/ONNX Runtime, the same HuggingFace `tokenizers`, and the *same model files*, and it ships **`BAAI/bge-small-en-v1.5` as its default model** — a name-for-name match with Cortex's `EMBEDDINGS_LOCAL_MODEL`. Cross-encoder reranking has a `TextRerank::try_new_from_user_defined` path that loads arbitrary ONNX reranker files, so `Xenova/ms-marco-MiniLM-L-6-v2` can be reused as-is rather than retuned. Evidence and numbers in §6.
2. **The pip-pinned CUDA 12 runtime is load-bearing and silently degradable.** Measured on this machine: with the ctypes preload in `embeddings._preload_nvidia_libs()`, embedding is **14.5× faster** than without it — and without it ONNX Runtime **does not error, it falls back to CPU with a log warning**. Any change that breaks the preload (a wheel bump, a different venv layout, `PYTHONPATH` differences, a container rebuild) silently costs an order of magnitude of throughput. Rust `ort` removes this failure class (see R2).
3. **A full re-embed is cheap, so parity risk is recoverable, not catastrophic.** At the measured 0.14–0.21 ms/text on GPU, the live corpus of **5,772 chunks ↔ 5,772 embeddings (1:1, all `model='fastembed'`, `dim=384`)** — the exact counts verified in `RUST_MIGRATION_AUDIT.md` §13.8 — re-embeds in **under one second of GPU time** (5,772 ÷ 128 × 18.27 ms ≈ 0.82 s). That converts "what if the Rust vectors differ?" from a data-integrity emergency into a sub-second recompute — which is why the parity gate in §8 can be strict *and* cheap.

---

## 2. Measured baseline (this machine, 2026-12-12)

Hardware: NVIDIA RTX 3050 6 GB Laptop GPU, driver 595.104.02 reporting **CUDA 13.2**; 16 cores; 23 GB RAM.
Stack: Python 3.12.12, `fastembed-gpu==0.8.0`, `onnxruntime-gpu==1.28.0` (CUDA-12 wheel), `numpy==2.5.1`.
Models: `BAAI/bge-small-en-v1.5` (384-d, vectors L2-normalised — verified), `Xenova/ms-marco-MiniLM-L-6-v2`.

| Operation | GPU (CUDA EP active) | CPU (fallback) | Ratio |
|---|---:|---:|---:|
| Embed, batch 8 | 2.20 ms | — | — |
| Embed, batch 32 | **6.76 ms** (0.21 ms/text) | 98.33 ms | **14.5×** |
| Embed, batch 64 | 11.99 ms (0.19 ms/text) | — | — |
| Embed, batch 128 | 18.27 ms (0.14 ms/text) | — | — |
| Rerank, 30 query–doc pairs | **5.36 ms** | 62.39 ms | **11.6×** |
| Model load, already on disk | 339.8 ms | — | — |
| Model load, cold (download, 152 MB) | 32.6 s | — | — |
| Cosine top-20 over 6,000 × 384 (numpy, the `vector_index` shape) | — | 3.51 ms | — |

Derived: `embed_dirty_batch` at `batch_size=512` (§ `kb/embedder.py`) pays roughly 70 ms of GPU time per 512-chunk batch — the DB write dominates, not the model.

**The GPU path only works because of a ctypes preload.** Loading the model with `providers=["CUDAExecutionProvider", "CPUExecutionProvider"]` but *without* `_preload_nvidia_libs()` produces:

```
Failed to load library .../onnxruntime/capi/libonnxruntime_providers_cuda.so
  with error: libcublasLt.so.12: cannot open shared object file
Failed to create CUDAExecutionProvider. Require cuDNN 9.* and CUDA 12.*
RuntimeWarning: Attempt to set CUDAExecutionProvider failed.
  Current providers: ['CPUExecutionProvider']
```

The preload `ctypes.CDLL(..., RTLD_GLOBAL)`s **22 shared objects from 7 pip `nvidia/*/lib` directories**, after which the session reports `['CUDAExecutionProvider', 'CPUExecutionProvider']`. In-process this is a warning; in a product it is a silent 14.5× regression. The application knows this and pre-warms the model at startup (`main.py:93–96`), which is exactly why the preload must stay correct today.

Why the pin exists at all: the PyPI `onnxruntime-gpu` wheel targets CUDA 13 and wants system CUDA libraries, so `requirements.txt:43` pins an NVIDIA-hosted **CUDA-12** wheel and hand-installs five `nvidia-*-cu12` packages. That pin hard-codes `cp312` and `manylinux_2_27/2_28` — it is a Python-ABI-specific, platform-specific artifact. Rust `ort` 2.0.0-rc.15 ships prebuilt CUDA binaries for **CUDA ≥ 13.2 / cuDNN ≥ 9.23**, which is what this driver actually is.

---

## 3. Register — direct dependencies

Paths are `backend/app/...`. Line numbers are the declaration in `backend/requirements.txt`.

| # | Dependency (pinned) | Where used | Role in the AI/KB path | Cat | Rust target | Risk / note |
|---:|---|---|---|---|---|---|
| 1 | `fastapi==0.140.7` (L3) | 128 import sites | HTTP framework | **A** | `axum` 0.8 (already in `crates/api`) | None; already scaffolded. |
| 2 | `uvicorn[standard]==0.51.0` (L4) | `start.sh:120–122` (`main:app`) | ASGI server | **A** | `axum::serve` + `tokio` | `uvloop`/`httptools`/`watchfiles` reload extras disappear. |
| 3 | `sqlalchemy==2.0.51` (L5) | 375 import sites | ORM / sessions | **A** | `sqlx` 0.8 (already in workspace) | Async vs sync session semantics; `vector_index` relies on ORM mutation events (§7.6). |
| 4 | `pydantic==2.13.4` (L6) | 67 import sites | Validation / API schemas | **A** | `serde` + `validator` | Already used by `crates/*`. |
| 5 | `pydantic-settings==2.14.2` (L7) | `app/config.py` | Settings from env + `.env` | **A** | `serde` + `dotenvy`, or `figment` | 485-line settings object; the AI/KB block is ~90 fields. `crates/core/src/config.rs` already exists. |
| 6 | `python-multipart==0.0.32` (L8) | upload routers | Multipart upload | **A** | `axum` multipart (`multer`) | — |
| 7 | `bcrypt==5.0.0` (L12) | `services/security.py:26,32` | Password hashing (not AI) | **A** | `argon2` (or `bcrypt` crate) | Listed for completeness; other slices schedule it. |
| 8 | `pypdf==6.15.0` (L13) | `services/text_extractor.py:37,71` | PDF → text, per page | **B** | `pdfium-render` 0.9.7 **or** `pdf-extract` 0.12.1 | **The single largest quality risk in this slice.** See §3.1. |
| 9 | `python-docx==1.2.0` (L14) | `services/text_extractor.py:51` | DOCX → text | **A** | `docx-rs` 0.4.22 (`read_docx`) | Reading is supported and used in production by several crates. Paragraphs + runs + tables; reproduce heading tracking. |
| 10 | `httpx==0.28.1` (L15) | `ai_providers.py`, `embeddings.py:402`, `source_crawler.py`, `portswigger_session.py` | LLM/embedding HTTP client | **A** | `reqwest` 0.12 (blocking or async) | Provider quirks (404 → next model, `Bearer` header) must be preserved verbatim. |
| 11 | `numpy==2.5.1` (L16) | `embeddings.py`, `kb/{vector_index,neardup,auto_link,related,units}.py` | Vectors, cosine, normalisation | **A** | `ndarray` 0.17, or plain `f32` slices | The maths is small: normalise rows, dot product, `argpartition`. Measured 3.51 ms for 6,000×384 — a `f32` loop in Rust will match it. |
| 12 | `python-frontmatter==1.3.0` (L17) | `kb/markdown_parser.py:13` | YAML frontmatter | **A** | `comrak` 1.4 `front_matter_delimiter` + `serde_yaml_ng` | Frontmatter is one of many things `markdown_parser.py` extracts; see §3.2. |
| 13 | `fastembed-gpu==0.8.0` (L40) | `services/embeddings.py:124,190,228`; `kb/search.py:159` | **Embeddings + cross-encoder rerank** | **A** (gated, §8) | `fastembed` **7.8.2** (Rust) over `ort` | The whole point of this register. `bge-small-en-v1.5` is the Rust crate's default model. Reranker: `TextRerank::try_new_from_user_defined`. |
| 14 | `onnxruntime-gpu==1.28.0` (L43, NVIDIA CUDA-12 URL wheel) | transitive of 13 | ONNX inference, CUDA EP | **A** (gated) | `ort` **2.0.0-rc.15** | Still a release candidate, and `fastembed` pins it to `=2.0.0-rc.15` exactly. rc.13+ dropped CUDA 12 binaries — irrelevant here, the driver is CUDA 13.2. See R2/R3. |
| 15 | `pytesseract` (L47, **commented**; **not installed**) | `kb/ocr.py:28,37,71` | OCR of scanned PDFs | **B** | `rusty-tesseract` 1.1.10 | Verified absent from `.venv`, so OCR is currently inert. Wraps the same `tesseract` binary as a subprocess → identical output, no build deps. Last release 2024-03, 5 dependents: acceptable *because* it shells out. `leptess` 0.14.0 is the alternative but needs `libtesseract-dev` + `leptonica` + `clang` at build time. `ocrs` 0.14.0 (pure Rust) is Latin-script only, no page-layout analysis — not a fit for maths-heavy academic scans. See R5. |
| 16 | `pdf2image` (L48, **commented**; **not installed**) | `kb/ocr.py:26,72` | Rasterise PDF pages for OCR | **B** | `pdfium-render` 0.9.7 (page render → `image` 0.25) | `pdf2image` requires the system **poppler** binary (`pdfinfo`/`pdftoppm`). `pdfium-render` renders scans fastest in the public pdf-bench set (10 pages of a 200 MB scan in 0.37 s) and removes poppler entirely — but adds a shipped `libpdfium` binary. |
| 17 | `Pillow` (L49, **commented**; installed 12.3.0) | `kb/ocr.py:27` | Image object for tesseract | **A** | `image` 0.25 | Present but undeclared. Already a transitive dependency of `pdfium-render`. |
| 18 | `watchdog` (**undeclared**; **not installed**) | `kb/watcher.py:278,325` | Filesystem events for vault watching | **A** | `notify` **9.0.0** | Verified absent from `.venv`, so `_start_watchdog()` returns `False` and the **30 s polling loop is the only live path** (matches `RUST_MIGRATION_AUDIT.md` §5). `notify` (223 M downloads, 3,540 dependents, inotify on Linux) is therefore an *upgrade*, not a parity requirement — port `_poll_loop` first (§7.9). |
| 19 | `playwright` (L23, commented, installed 1.62.0) | `kb/portswigger_session.py:254,397` | Real-browser login for PortSwigger | **C** | none credible (or `chromiumoxide` as a later option) | Out of this slice's runtime path; it only fires for the Learning-Path-Planner crawler. Keep Python or drop the feature; do not let it block the migration. |
| 20 | `mcp>=1.26,<2` (L49, **malformed — see §11**; **not installed**) | `app/mcp_server.py:18` (`FastMCP`) | MCP server exposing KB search to agents | **A** | `rmcp` **3.13.0** (official Rust SDK) | 63 M downloads, 2,799 dependents. The requirement is commented out by a line-join bug, so the package is absent from the venv (verified). |
| 21 | `pytest` / `pytest-mock` / `py-spy` (dev) | `backend/tests/**` | Test harness | **A** | `cargo nextest` + `criterion` | `pytest-mock` monkeypatching has no direct equivalent — the tests that patch `sys.modules["fastembed.rerank.cross_encoder"]` become trait-injection points (§7.7). |

### 3.1 Note on PDF extraction (the one genuine B)

`pypdf` is used two ways: `extract_text()` per page (`text_extractor.py:66–74`) and a single-pass join (`:36–48`). Two Rust candidates, and they are not equivalent:

| Candidate | Version | Pure Rust | Hard-file robustness | Character quality | Cost |
|---|---|---|---|---|---|
| `pdf-extract` | 0.12.1 | yes (on `lopdf` 0.42) | 2 of 3 (public bench) | 85% token accuracy (public bench) | slow on very large files (>10 min for a 100 MB file in that bench) |
| `pdfium-render` | 0.9.7 | no — loads `libpdfium` at runtime | 3 of 3 | 85% | ships a ~10 MB native library per platform; also gives page rasterisation, replacing `pdf2image`/poppler |

The public [pdf-bench](https://github.com/zakiego/pdf-bench) figures (57 libraries, measured 2026-12-06 on an Apple M4, default settings, single-threaded) are a *prior*, not evidence for Cortex. Both candidates must be run over the real `kb_documents` PDF corpus and compared against the current pypdf output on: character count, whitespace-token F1 against pypdf, and — the metric that actually matters downstream — **how often a page falls below the 50-character OCR threshold** (`kb/ocr.py:LOW_TEXT_CHARS`), because a worse extractor silently converts text PDFs into OCR candidates.

That is the measurement that clears B → A. It is deliberately *not* claimed here.

### 3.2 Note on Markdown parsing (a pleasant surprise)

`comrak` 1.4.0 is not merely a CommonMark parser for this purpose — its `Extension` options include the four Obsidian-isms `markdown_parser.py` hand-rolls:

| `markdown_parser.py` construct | `comrak` option | Notes |
|---|---|---|
| YAML frontmatter (`fm.loads`) | `front_matter_delimiter` | Pair with `serde_yaml_ng` (not `serde_yaml`, unmaintained). |
| `[[wikilinks]]`, `[[t\|alias]]`, `[[n#h]]` | `wikilinks_title_after_pipe`, `wikilinks_title_before_pipe`, `wikilinks_ignore_embeds` | Gives AST nodes with source spans. |
| `> [!note]` callouts | `ofm_callouts`, `alerts` | Obsidian Flavored Markdown callouts are first-class. |
| Heading outline | AST `NodeValue::Heading` + `sourcepos` | Must be converted to **character** offsets (§7.3). |
| Inline `#tag` / `#nested/tag` / `#course:Operating Systems` | **none** — keep the existing regex | Obsidian tags are not CommonMark. `TAG_RE` ports as-is; it is a plain regex with no Python semantics. |
| Fenced/indented code ranges | AST `NodeValue::CodeBlock` | Replaces `_code_block_ranges`, including the "skip tags/headings inside code" behaviour. |

---

## 4. Transitive dependencies removed with `fastembed-gpu`

None of these are imported by Cortex. All are installed only because `fastembed-gpu` pulls them, and all disappear when inference moves to the `fastembed` Rust crate.

| Package | Installed version | Pulled in by | Replaced by |
|---|---|---|---|
| `onnxruntime-gpu` | 1.28.0 (CUDA-12 wheel) | `fastembed-gpu` | `ort` 2.0.0-rc.15 |
| `nvidia-cublas-cu12` | 12.9.2.10 | ORT CUDA runtime | gone — `ort` ships/CUDA provides it |
| `nvidia-cudnn-cu12` | 9.24.0.43 | ORT CUDA runtime | gone |
| `nvidia-cuda-runtime-cu12` | 12.9.79 | ORT CUDA runtime | gone |
| `nvidia-cuda-nvrtc-cu12` | 12.9.86 | ORT CUDA runtime | gone |
| `nvidia-curand-cu12` | 10.3.10.19 | ORT CUDA runtime | gone |
| `nvidia-cufft-cu12` | 11.4.1.4 | ORT CUDA runtime | gone |
| `nvidia-nvjitlink-cu12` | 12.9.86 | ORT CUDA runtime | gone |
| `tokenizers` | 0.23.1 | `fastembed` | `tokenizers` crate 0.23 (same project, Rust-native) |
| `huggingface_hub` | 1.27.0 | `fastembed` | `hf-hub` 0.5 |
| `hf-xet` | 1.6.0 | `huggingface_hub` | `hf-hub` |
| `fsspec` | 2026.7.0 | `huggingface_hub` | `hf-hub` |
| `loguru` | 0.7.3 | `fastembed` | `tracing` |
| `mmh3` | 5.2.1 | `fastembed` | `fastembed` (Rust) |
| `protobuf` | 7.35.1 | `onnxruntime-gpu` | gone |
| `flatbuffers` | 25.12.19 | `onnxruntime-gpu` | gone |
| `py_rust_stemmers` | 0.1.8 | `fastembed` | not needed (BM25 path unused) |
| `tqdm` | 4.70.0 | `huggingface_hub` | not needed |
| `requests` | 2.34.2 | `fastembed-gpu` (`Required-by: fastembed-gpu`) | `reqwest` |
| `filelock` | 3.32.2 | `huggingface_hub` | `hf-hub` |
| `packaging` | 26.2 | `huggingface_hub` | (build-time only) |
| `PyYAML` | 6.0.3 | `python-frontmatter` | `serde_yaml_ng` |
| `lxml` | 6.1.1 | `python-docx` (`Required-by: python-docx`) | `docx-rs` (`quick-xml`) — no libxml2 C dependency |
| `pillow` | 12.3.0 | `fastembed-gpu` (`Required-by: fastembed-gpu` — **not** the OCR extra, which is not installed) | `image` 0.25 |

Net: **24 packages — 8 native CUDA artifacts (`onnxruntime-gpu` + seven `nvidia-*-cu12` packages) — occupying 3.45 GB of the 3.8 GB venv** (measured: `site-packages/nvidia` 2.8 GB + `site-packages/onnxruntime` 651 MB), replaced by one Rust dependency tree.

---

## 5. Platform dependencies this slice does *not* schedule

Listed so the register is complete and so no later slice is surprised by a classification it did not make.

| Dependency | Cat | Owner slice | Why not here |
|---|---|---|---|
| `fastapi`, `uvicorn`, `starlette`, `anyio`, `h11`, `httpcore`, `uvloop`, `httptools`, `websockets`, `click` | A | HTTP/API slice (`crates/api`) | Already scaffolded with `axum`. |
| `sqlalchemy`, `greenlet`, `aiosqlite`/`sqlite3` | A | Persistence slice (`crates/database`) | `sqlx` already in workspace. **Caveat:** `sqlx` links its own SQLite; confirm FTS5 is compiled in (`rusqlite` needs the `bundled`/`modern_sqlite` feature to expose FTS5 — the `kb_fts` virtual table and its triggers depend on it). |
| `pydantic`, `pydantic_core`, `pydantic-settings`, `annotated-types`, `annotated-doc`, `typing_extensions`, `typing-inspection` | A | Core slice (`crates/core`) | `serde` + `validator`. |
| `bcrypt` | A | Auth slice | `argon2` / `bcrypt`. |
| `python-multipart` | A | Upload slice | `axum` multipart. |
| `python-dotenv` | A | `crates/core/src/config.rs` | `dotenvy`. |
| `iniconfig`, `pluggy`, `pytest`, `pytest-mock`, `py-spy` | A | Build tooling | `cargo nextest`, `criterion`, `samply`. |
| `charset-normalizer`, `certifi`, `idna`, `urllib3` | A | `reqwest` | `reqwest` bundles the equivalent. |

---

## 6. The specific question: Python embedding/rerank sidecar vs pure-Rust `ort`/`fastembed`

### Options

- **(S) Sidecar.** A tiny Python HTTP service: `POST /embed {texts}` → `{vectors}`, `POST /rerank {query, docs}` → `{scores}`. Stateless, no DB access. The Rust API calls it over loopback.
- **(R) Pure Rust.** `fastembed` 7.8.2 (which is `ort` + `tokenizers` + model registry) compiled into the API binary.

### Comparison

| Criterion | (S) Python sidecar | (R) Pure Rust | Winner |
|---|---|---|---|
| Model identity | Exact by construction | Exact if the same ONNX files are loaded — `bge-small-en-v1.5` is `fastembed` Rust's **default**; reranker via `try_new_from_user_defined` | tie (both exact, R needs a numeric gate) |
| Vector identity | Exact | Verified for the hash space (**12/12 bit-identical**, §8.1); bge is the same ORT runtime on the same files | tie after gate |
| CUDA story | Keeps the pip `nvidia-*-cu12` + `ctypes` preload, the silent CPU fallback, and a `cp312`-pinned wheel | `ort` prebuilt CUDA ≥13.2 binaries match this driver (CUDA 13.2); `ep::CUDA::error_on_failure()` makes degradation **loud** | **R** |
| Dependencies removed | 0 (relocated, not removed) | ~24 (§4) | **R** |
| Ops surface | +1 process, +1 port, +1 supervisor, +1 venv, +1 health check, +2 restart policies | one binary | **R** |
| Failure isolation | sidecar crash ≠ API crash (genuine advantage) | inference runs in-process; a model-load failure must be caught at startup | **S** (only real point) |
| Latency | +loopback RTT per query embed (~0.3–1 ms) on a 5–7 ms operation | inline | **R** |
| Rollback | repoint a URL | config flag; keep the Python path as oracle until the gate passes | tie |
| Model cache | shared `./model_cache` (huggingface_hub layout) | `hf-hub` 0.5 layout — **models re-download once (152 MB measured)** | **S**, once |
| Maintenance forever | Python 3.12 + 8 CUDA wheels + ORT-CUDA compatibility matrix | one pinned `ort` | **R** |

### Verdict: **(R) — pure Rust. No sidecar.**

Reasoning, in the order that decided it:

1. **The sidecar's only durable advantage is failure isolation, and that advantage is bought with a permanent second runtime.** Cortex is a single-user, single-process local app (`start.sh` starts exactly one uvicorn and one Vite dev server). Adding a daemon to protect a 340 ms model load inverts the operational cost for a benefit that a `tokio::task` + `catch_unwind`-free error type gives for free.
2. **The sidecar does not remove the fragile thing — it enshrines it.** Every CUDA-12 wheel, the `ctypes` preload, the `cp312` pin, the silent CPU fallback all survive. The measured 14.5× cliff stays in the architecture.
3. **The migration risk is numeric, not architectural, and it is cheap to measure.** 12/12 parity is already demonstrated for the hash embedder (the *hard* one — it has Python-specific tokenisation semantics), and the bge path is the same ONNX graph on the same runtime. A cosine gate of ≥ 0.9999 per vector over 200 real chunks is a 30-line test. Architecture cannot substitute for that test — only the test can.
4. **Consequence if the gate fails: ~0.8 s of GPU recompute** for the whole live corpus. The downside is bounded.

### What the sidecar *would* be right for

Keep it on the shelf as the documented contingency (§9, R1), with the interface below already specified, so that if `ort` fails to deliver on this hardware the fallback is a two-day lift rather than a redesign. Triggers to activate it: `ort` cannot register the CUDA EP on the target driver; `fastembed` Rust cannot load the `Xenova/ms-marco-MiniLM-L-6-v2` files; or the bge cosine gate fails and the cause cannot be fixed in a day.

### Sidecar interface, if activated (stable contract)

```
POST /v1/embed
  {"texts": ["…"], "model": "BAAI/bge-small-en-v1.5", "space": "fastembed:BAAI/bge-small-en-v1.5:384"}
  200 {"space": "fastembed:BAAI/bge-small-en-v1.5:384", "dim": 384, "model_marker": "fastembed",
       "vectors": [[…384 floats…]]}
  503 {"error": "model_unavailable", "detail": "…"}      # never a different model's vectors

POST /v1/rerank
  {"query": "…", "documents": ["…"], "model": "Xenova/ms-marco-MiniLM-L-6-v2"}
  200 {"scores": [0.0, …]}                              # one float per document, input order

GET /v1/health
  200 {"space": "fastembed:BAAI/bge-small-en-v1.5:384", "provider": "CUDA", "model_loaded": true}
```

Rules that make it a *contract* rather than a shim:
- The response **must** echo `space`. `embedding_space.embed()` already refuses vectors whose length disagrees with the space (`EmbeddingUnavailable`); the Rust caller must refuse a mismatched `space` id the same way.
- A 503 is required instead of a fallback. Silently answering with the hash embedder is precisely the bug `embedding_space` was written to prevent (ADR 0007).
- `/v1/health` must report the *execution provider actually registered*, so the silent-CPU-degrade failure is detectable by a health check rather than by a benchmark.

---

## 7. Parity contract — invariants the Rust port must hold

These are not style preferences. Each one, if broken, silently changes stored data or retrieval results.

| # | Invariant | Where | Breaks what if changed |
|---|---|---|---|
| 7.1 | Space identity string is `provider:model:dim`, e.g. `fastembed:BAAI/bge-small-en-v1.5:384`, `hash:token-hash:384` | `kb/embedding_space.py` `Space.id` | Every existing vector becomes `foreign` → full re-embed. |
| 7.2 | `kb_embeddings.model` markers are the literal strings `fastembed` and `local` | `embeddings.py:36,40`; `embedding_space.LOCAL_MARKERS` | Rows stop being recognised as local → treated as provider rows, counted against the daily budget, and mis-classified as `unknown`. |
| 7.3 | `kb_chunks.char_start/char_end` are **character** (code-point) offsets into the extracted text, and chunk boundaries must reproduce `chunker.py` exactly (`KB_CHUNK_SIZE=1200`, `KB_CHUNK_OVERLAP=150`, heading-aware) | `kb/chunker.py` | Rust string indexing is **bytes**. Byte offsets would corrupt every CJK/accented note's highlight ranges — and any chunking change rewrites every `content_hash`, invalidating the embedding cache (§7.4). |
| 7.4 | `kb_embeddings.content_hash` = `sha256(chunk_text)` hex | `embeddings.embedding_hash` | Cache misses on every chunk → full re-embed on first run. |
| 7.5 | Vectors persist as JSON arrays of `f32` in `kb_embeddings.vector`, with `dim` and `space` recorded on the row | `embedder.py:118–121`, `embedding_space.stamp` | Index rebuild skips rows whose length ≠ space dim (`vector_index._build`), so a wrong dim silently shrinks the index. |
| 7.6 | Any `KbEmbedding` insert/update/delete must invalidate the in-process vector index | `vector_index.py:67–68` (SQLAlchemy `event.listen`) | Stale index: new/edited notes unsearchable until process restart. `sqlx` has no equivalent — the Rust port needs an explicit invalidation hook on the write path (and the same signature check: row count, max id, max `created_at`). |
| 7.7 | Rerank failure must degrade to fused order, and a failed model load must not be retried for 300 s | `search.py:147–169` (`_reranker_failed_at`, `RERANK_RETRY_SECONDS`) | An offline machine would retry a model download on every keystroke. |
| 7.8 | RRF `k=60`, min-max normalisation per retriever, `KB_RERANK_TOP_N=30` head-only rerank, per-model semantic floor (`KB_SEMANTIC_MIN_SCORE` applies only to `KB_SEMANTIC_MIN_SCORE_MODEL`) | `search.py`, `config.py` | Scores are not comparable across models; a floor calibrated on one model silently drops correct hits from another. |
| 7.9 | Vault watching must fall back to polling when inotify is unavailable, and must ignore noise paths | `watcher.py` (`_poll_loop`, `_is_noise_path`, `KB_WATCH_POLL_INTERVAL=30`) | Notes stop being ingested on filesystems without inotify (network mounts, some containers). |
| 7.10 | LLM/embedding provider chain: provider → local → hash, with `force_local=True` on the index path and budget exemption for `local`/`fastembed` markers | `embeddings.backend_embed` | Mixing provider and local vectors in one index makes cosine meaningless. |

---

## 8. Verified parity evidence

### 8.1 The deterministic hash embedder ports bit-exactly

`embeddings.local_embed()` is the last-resort embedder and the one that *looks* unportable, because it depends on Python's `re` semantics. It was ported and diffed against the Python output — **12/12 cases bit-identical**, comparing SHA-256 over the f32 little-endian vector.

The naive port is wrong in three ways, each caught by the test:

| Trap | Python | Naive Rust | Consequence |
|---|---|---|---|
| `\w+` class | `\w` = alphanumerics + `_` (no combining marks) | Rust `regex` `\w` = `Alphabetic \| M \| Nd \| Pc \| Join_Control` — **absorbs** U+0300-range and U+200C/200D | `"cafe\u{301}"` → Python `["cafe"]`, Rust `["café"]` → different vector |
| Empty input | `(text or " ")` — the empty string becomes a single **space token** | `""` → no tokens → zero vector | a zero vector has no cosine with anything; Python's has norm 1.0 |
| Pattern | — | `[\p{Alphabetic}\p{Nd}_]+` reproduces Python exactly | verified across precomposed accents, combining marks, ZWNJ, CJK, emoji, digits, punctuation-only |

Verified reference digests (SHA-256 of the f32-LE vector, `dim=384`), for the Rust test suite:

| Case | Input | Tokens | Digest |
|---|---|---:|---|
| ascii_lower | `tcp three-way handshake` | 4 | `fbee4a3d3a5f84eaa690b6e8ebb76c0138dcc9ddfd18bcbe4dab2c196bf5d429` |
| whitespace | `  leading and   trailing   spaces  ` | 4 | `d7c043b2cbd79135b3d8e4b16983e463680fac5f5e27d63ab79b4bb8582c4950` |
| accents_precomposed | `café naïve résumé` | 3 | `ef4d7aa8a6f975d48641afb1474b8e0ed41dbdc8f6aa119b4a00c30124420c9d` |
| accents_combining | `cafe\u0301 nai\u0308ve` | 3 | `100b0fd73d8e94b8dc9d50ce3a08c7bf793b228bcc434430724eec1f792e54ad` |
| cjk | `网络 协议 三次握手` | 3 | `88ba42516f8c443f0a19d0ed76b3613d5f1ba31530c11aa0e5d147d555c083ee` |
| emoji | `emoji 🚀 in text` | 3 | `a61aacc827fbd2b67141061d7a1e8539b9f9bcc19e94c128ecb25c1efbe98618` |
| underscore_punct | `under_score and-hyphen.dots` | 4 | `a1519b532b4bf2d20a3faad44a2bb321c6ee74dde130611166fd9818e3c6c62c` |
| digits | `digits 2026 12 12` | 4 | `ebbd85d5adeda2b57f1f7a08df776d3372e21e799000e44d1278d8f264942e87` |
| join_control_zwnj | `half\u200cword other` | 3 | `836149ab43887cb25bf9c8e4c8d910c1e31dec28d5ea6b2bcc1c1a899ff4a843` |
| empty | `` | 1 (`" "`) | `533b866494a5c2af77d9f35edda7185de65e9e26a010a5725ae8fb2434b03f5f` |
| only_punctuation | `!!! ??? ...` | 11 | `db1e47ab86a4933f81113fd21e08d866c1b2467bd0f945ff8482ae5864475f5a` |

Also note: `TCP Three-Way Handshake` and `tcp three-way handshake` produce the **same** vector (lowercase before hashing), which is what makes the fallback usable for search at all.

### 8.2 The bge model needs a cosine gate, not a leap of faith

Acceptance test for `A` on dependency #13:

```
for 200 real chunks from kb_chunks (stratified: shortest, longest, CJK, code, math):
    v_py = python fastembed embed(chunk)        # current implementation, CUDA EP
    v_rs = rust fastembed embed(chunk)          # same model files
    assert len(v_rs) == 384
    assert cosine(v_py, v_rs) >= 0.9999         # identical graph, different runtime build
    assert abs(||v_rs|| - 1.0) <= 1e-4          # normalisation preserved
then: rust rerank(query, docs) vs python rerank → Spearman rho >= 0.99 on 30 docs x 20 queries
then: run_graded_eval() (§8.3) with the Rust embedder and compare nDCG@10 / MRR to the Python run
```

The last step is the one that matters: **vector cosine is a proxy; retrieval metrics are the objective.** A vector can be 0.9999-similar and still reorder a near-tie at rank 10.

### 8.3 The evaluation harness already exists — use it as the gate

`kb/eval_harness.py` + `kb/eval_metrics.py` already do exactly what a migration gate needs:

| Piece | Function | Why it is the right gate |
|---|---|---|
| Golden set | `tests/fixtures/kb_eval/*.json` | query → relevant chunk ids |
| Graded set | `tests/fixtures/kb_eval_real/real_world_v1.json` (versioned, SHA-256'd) | document-level grades, not just binary relevance |
| Metrics | `recall@k`, `precision@k`, `MRR`, `nDCG@k` | ranking quality, not just "did it return something" |
| Comparison | `compare_runs(db, a_id, b_id)` → `(a, b, b-a)` per metric | the exact A/B a migration needs |
| Reproducibility | each run persists dataset name/version/sha, model, `rerank.enabled`, `top_n`, snapshot doc count | makes "the Rust port regressed retrieval" a falsifiable claim |

**The gate:** run the same graded dataset through the Python stack and the Rust stack, then compare. But **do not** gate a port on a mean-metric tolerance: with 61 graded queries and a per-query nDCG@10 sd of ≈0.38, a ±0.01 absolute tolerance false-fails a *faithful* port **54.5%** of the time at ρ=0.95 (Monte Carlo, 20,000 trials; see `RUST_MIGRATION_AUDIT.md` §14.8). A port is an **equivalence** claim, so gate on per-query agreement:

1. **Per-query equivalence** (primary, for the port): for each of the 61 queries, the top-10 retrieved chunk-id sets must be identical — or, where floating-point noise reorders a near-tie, the per-query nDCG delta must be bounded and the differing queries listed by id. This is deterministic where the embedder is deterministic, so it needs no statistics.
2. **Aggregate metrics** (secondary, for *intentional* changes — PDF engine, reranker model, chunker): pre-register a non-inferiority margin of **≥0.03 absolute** on nDCG@10/MRR, or use a paired bootstrap CI. Never ±0.01 on 61 queries.
3. Register the criterion *before* running, or the result will be rationalised after the fact.

### 8.4 Model-file compatibility

Both stacks load ONNX from disk; `MODEL_CACHE_DIR` is `./model_cache`. The Rust `hf-hub` 0.5 cache layout differs from Python's `huggingface_hub`, so the first Rust run re-downloads (~152 MB measured for the two models). Plan for it; do not treat a 30 s first-run stall as a regression.

---

## 9. Risks

| # | Risk | Likelihood | Impact | Mitigation | Gate |
|---|---|---|---|---|---|
| **R1** | Rust embeddings/rerank diverge enough to change retrieval quality | Low | Medium | Per-query top-10 equivalence as the primary gate; aggregate metrics (nDCG@10/MRR) only for intentional changes at ≥0.03 margin — see §8.3 and audit §14.8 | identical top-10 per query, or explained diffs |
| **R2** | `ort` cannot register the CUDA EP on the target machine/driver, silently running CPU | Medium | Medium | `ep::CUDA::default().build().error_on_failure()`; assert the registered provider at startup and expose it in `/health` | Startup fails loudly, or health reports `CPU` |
| **R3** | `ort` is still `2.0.0-rc.15` and `fastembed` pins it with `=`, so a `fastembed` bump can force an `ort` bump | Medium | Low | Pin both in the workspace `Cargo.toml`; treat the pair as one upgrade unit; read rc release notes (rc.15 fixed 30 UB/memory-safety issues — do not sit on an older rc) | `cargo update -p ort` is a reviewed change |
| **R4** | CUDA 12 is already unsupported by `ort` ≥ rc.13. If any deployment target still has a CUDA 12-only driver, the Rust path degrades to CPU there | Low (this host is CUDA 13.2) | Medium | Support matrix decision: either require driver ≥ CUDA 13, or build ORT from source, or fall back to the sidecar (§6) | Documented minimum driver |
| **R5** | OCR parity (`pytesseract` → `rusty-tesseract`): different psm/dpi defaults change extracted text | Low | Low | OCR has **never run in this environment** (both Python deps absent, `KB_OCR_ENABLED=False`), so there is no behaviour to preserve — the port defines it. `rusty-tesseract` shells out to the same binary; replicate `Args::default()` (lang `eng`, dpi 150, psm 3, oem 3) and diff on the OCR fixtures once OCR is actually enabled | Text diff on 5 scanned PDFs |
| **R6** | PDF extractor swap changes `extracted_text` → changes every `content_hash` → full re-embed **and** changes retrieval | High if swapped early | High | **Sequence it last.** Port retrieval/embedding first against byte-identical text; treat the extractor as an independent, separately-gated change with an eval run before/after | Graded eval before and after |
| **R7** | `comrak`-based markdown parsing changes the outline/tag/wikilink output → chunk boundaries move | Medium | High | Byte-diff `parse_markdown()` output (frontmatter, outline char offsets, tags, wikilinks, callouts, code ranges) across all `*.md` in the vault before enabling the new parser | Zero diffs on the corpus, or explained diffs |
| **R8** | `sqlx`'s bundled SQLite lacks FTS5 → keyword search silently returns nothing | Low | High | Verify `sqlite_compileoption_used('ENABLE_FTS5')` at startup; `kb_fts` and its triggers are a hard dependency for hybrid search | Startup assertion + a keyword-search test |
| **R9** | Hash fallback ported with bare `\w+` | Low (now) | Medium | The §8.1 digest table is the test; it fails loudly | 12/12 digests |

---

## 10. Recommended sequencing

1. **Freeze the reference.** Record a Python graded-eval run (`kb_eval_real/real_world_v1.json`, rerank on and off) and store the run ids. This is the "before" the whole migration is measured against. No Rust code blocks on it, but everything is judged by it.
2. **Port the pure-computation core first** — `chunker`, `grounding`, `fts` query building, `rrf_fuse`, `vector_index` maths, `markdown_parser` (via `comrak`), `text_extractor` for txt/md/docx. These have no model and no GPU: they can be diff-tested to the character.
3. **Port the hash embedder** using §8.1 as the test (already proven).
4. **Port embeddings + rerank** (`fastembed` + `ort`), starting on CPU to remove the CUDA variable, then enable `ep::CUDA` with `error_on_failure()`. Run the §8.2 cosine gate, then the §8.3 graded eval.
5. **Port the AI client** (`ai_client`/`ai_providers`/`ai_cache`) — straightforward `reqwest`, but the model-fallback and 404-retry behaviour must be preserved and tested.
6. **Only then** the extraction-quality changes (PDF engine, OCR) as their own gated steps, each with a before/after graded eval.
7. **Delete** `fastembed-gpu`, `onnxruntime-gpu`, the five `nvidia-*-cu12` packages, and `_preload_nvidia_libs()` — this is the moment the dependency count actually drops, and it should be a visible, single commit.

Do **not** start with step 4. A model swap at the beginning makes every later diff ambiguous: a retrieval regression could come from the port or from the model, and the gate cannot tell them apart.

---

## 11. Defects found while building this register

These are real, current defects in the AI/KB dependency declarations. They are reported, not fixed (this audit is read-only).

| # | Defect | Evidence | Impact |
|---|---|---|---|
| D1 | **`mcp` is not installed by `requirements.txt`.** The requirement is glued onto a comment: `# Pillowmcp>=1.26,<2` (line 49) | `tail -8 backend/requirements.txt`; `app/mcp_server.py:18` does `from mcp.server.fastmcp import FastMCP` | `python -m app.mcp_server` fails on a clean install. Not fatal at startup (`main.py` never imports it), so it fails only when the MCP server is actually wanted — the worst kind of failure. |
| D2 | **`watchdog` is imported but neither declared nor installed.** `requirements.txt` has no line for it and it is absent from `.venv` | `kb/watcher.py:278,325`; import-probe of `.venv` | `_start_watchdog()` returns `False`, so the **30 s polling loop is the only path that has ever run here**. The event-driven watcher is effectively untested code. Consequence for the port: polling is the parity requirement, `notify` is an upgrade. |
| D3 | **The declared environment and the tested environment disagree in both directions.** `playwright` and `Pillow` are installed but commented out; `pytesseract`, `pdf2image` and `mcp` are commented out/malformed *and* absent | `requirements.txt:23,47,48,49` vs `pip freeze` + import probe | Reproducibility of the AI/OCR surface cannot be established from the repo. In particular **OCR cannot run at all here**: `ocr.ocr_available()` is `False`, and setting `KB_OCR_ENABLED=true` makes scanned-PDF ingest *fail* with "OCR deps missing" (`pipeline.py:283–285`) rather than degrade. |
| D4 | **The `onnxruntime-gpu` wheel URL is pinned to `cp312` and `manylinux_2_27/2_28`** | `requirements.txt:43` | Any Python version bump (3.13) or non-glibc-2.27+ target breaks the install with a URL that cannot resolve. Another reason this dependency should not survive. |
| D5 | **CUDA failure is a warning, not an error** | Measured: without the preload, ORT logs `Failed to create CUDAExecutionProvider` and continues on CPU at 1/14.5 the throughput | Silent 14.5× regression on any preload regression. The Rust port must invert this default (`error_on_failure`). |
| D6 | **`backend/benchmark_gpu.py` deletes live data** | `benchmark_gpu.py`: `db.query(KbEmbedding).filter(user_id == 1).delete()`, then chunks, then documents | A benchmark script in the app root wipes user 1's knowledge base. Must not be carried into the Rust port; should be deleted or moved behind an explicit `--i-know-what-im-doing` flag with a temp DB. **Not run during this audit.** |

---

## 12. Sources

Web research behind the crate verdicts. Versions and download figures are as reported by the sources on 2026-12-12.

| Source | What it established |
|---|---|
| [crates.io/crates/fastembed](https://crates.io/crates/fastembed) (7.8.2) | Rust `fastembed` exists, is maintained (updated 2026-12-09), 350 dependents; depends on `ort =2.0.0-rc.15` + `tokenizers 0.23.2`; feature table (`onnx`, `ort-download-binaries`, `cuda`, `metal`, `directml`). |
| [github.com/Anush008/fastembed-rs](https://github.com/Anush008/fastembed-rs) | `BAAI/bge-small-en-v1.5` is the **default** embedding model; `TextRerank`/`RerankerModel` = bge-reranker-base, bge-reranker-v2-m3, jina-reranker-v1-turbo-en, jina-reranker-v2-base-multilingual. |
| [docs.rs/fastembed — TextRerank](https://docs.rs/fastembed/latest/fastembed/struct.TextRerank.html) | `try_new_from_user_defined(UserDefinedRerankingModel, …)` — bring-your-own reranker, which is what lets `Xenova/ms-marco-MiniLM-L-6-v2` be reused instead of retuned. |
| [docs.rs/fastembed — RerankerModel](https://docs.rs/fastembed/latest/fastembed/enum.RerankerModel.html) | Confirms `ms-marco` is **not** in the enum → the user-defined path is mandatory for parity, not optional. |
| [ort.pyke.io — execution providers](https://ort.pyke.io/perf/execution-providers), [pykeio/ort releases](https://github.com/pykeio/ort/releases) | `ort` 2.0.0-rc.15; `cuda` cargo feature; **prebuilt binaries target CUDA ≥ 13.2 / cuDNN ≥ 9.23**; rc.13 **dropped CUDA 12**; rc.12 shipped both with `ORT_CUDA_VERSION`; `copy-dylibs` symlinks EP dylibs into `target/`; `.error_on_failure()` for loud EP failure. |
| [docs.rs/ort — CUDA EP](https://docs.rs/ort/latest/ort/ep/cuda/struct.CUDA.html) | Per-EP config surface (device id, memory arena, CUDA graphs); `error_on_failure` semantics. |
| [crates.io/crates/pdf-extract](https://crates.io/crates/pdf-extract) (0.12.1), [crates.io/crates/lopdf](https://crates.io/crates/lopdf) (0.48.0) | Pure-Rust PDF parsing + text extraction; `lopdf` 0.48 exposes `extract_text`; both actively maintained. |
| [crates.io/crates/pdfium-render](https://crates.io/crates/pdfium-render) (0.9.7) | PDFium wrapper with text extraction **and** page rasterisation (replaces `pdf2image`); needs a `libpdfium` binary at runtime. |
| [zakiego/pdf-bench](https://github.com/zakiego/pdf-bench) | 57 libraries, 11 languages, measured 2026-12-06: `pdf-extract` 85% accuracy / 2-of-3 hard files; `pdfium-render` 85% / 3-of-3 and fastest scan rasteriser (0.37 s for 10 pages of a 200 MB scan). Used as a prior only. |
| [crates.io/crates/docx-rs](https://crates.io/crates/docx-rs) (0.4.22), [docs.rs — read_docx](https://docs.rs/docx-rs/latest/docx_rs/fn.read_docx.html) | `read_docx(&[u8]) -> Result<Docx, ReaderError>`; paragraph/run/table/heading traversal; used in production extractors. |
| [crates.io/crates/comrak](https://crates.io/crates/comrak) (1.4.0), [docs.rs — options::Extension](https://docs.rs/comrak/latest/comrak/options/struct.Extension.html) | `front_matter_delimiter`, `wikilinks_title_after_pipe`/`_before_pipe`, `ofm_callouts`, `alerts`, `ofm_comments` — the Obsidian constructs `markdown_parser.py` hand-rolls. |
| [crates.io/crates/notify](https://crates.io/crates/notify) (9.0.0) | inotify/FSEvents/kqueue cross-platform watcher, 3,540 dependents; replaces `watchdog`. |
| [crates.io/crates/rusty-tesseract](https://crates.io/crates/rusty-tesseract) (1.1.10), [crates.io/crates/leptess](https://crates.io/crates/leptess) (0.14.0), [crates.io/crates/ocrs](https://crates.io/crates/ocrs) (0.14.0) | `rusty-tesseract` = subprocess wrapper (same binary, no build deps); `leptess` = bindings needing `libtesseract-dev`+`leptonica`+`clang`; `ocrs` = pure-Rust, Latin-script, no layout analysis. |
| [crates.io/crates/rmcp](https://crates.io/crates/rmcp) (3.13.0) | Official Rust MCP SDK, 2,799 dependents; replaces the Python `mcp` package. |
| [docs.rs/rusqlite](https://docs.rs/rusqlite/latest/rusqlite/) | SQLite bindings; relevant to the FTS5 caveat (R8) for whichever crate links SQLite in the Rust side. |

Local measurements were produced by three scratch scripts (kept out of the repo): `bench_py_stack.py` (CPU baseline), `bench_py_stack_gpu.py` (CUDA baseline with the `_preload_nvidia_libs` replica), and a Rust `tokenparity` crate (the 12/12 digest proof). None of them writes to `student_os.db`; the GPU benchmark populated `backend/model_cache` (git-ignored, 152 MB), which is the location the application itself uses.

---

*Register produced 2026-12-12 as part of Cortex Rust migration Phase 0. Read-only: no application code, configuration, database, or vault file was modified.*

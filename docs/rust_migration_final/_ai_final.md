# Final AI parity spike — executed evidence (Second Brain / AI)

**Date:** 2026-12-13 · **Workspace:** `/mnt/DataSSD/projects/cortex/productivity_app`
**Scope:** execute what Phase 1 left as spec (`docs/phase1/_ai_sidecar.md` §4b/§5,
`docs/PYTHON_DEPENDENCY_REGISTER.md` §8.1–8.3). **Write scope honoured:** only this
file in the repo; all probes/files under `~/.hermes/cache/scratch/ai_spike/`.
`backend/student_os.db` **never written** (md5 `d1a3404dd8d43244366bf2e0b9fba07a`,
181,653,504 B before and after — unchanged). `backend/benchmark_gpu.py` **NOT run**.
Python probes: `env -i PATH=/usr/bin:/bin HOME=/home/hemanth backend/.venv/bin/python`
(clean env, per Phase-1 caveat about polluted `PYTHONPATH`). Rust probes: scratch
crates in scratch dir, CPU execution provider only.

## Verdict summary

| # | Item | Status | Headline number |
|---|---|---|---|
| 1 | Hash embedder Python↔Rust | ✅ EXECUTED | **12/12 digests bit-identical** (11 register cases + case-pair) |
| 2 | Neural BGE (Python fastembed vs Rust fastembed 7.8.2, same ONNX files, CPU) | ✅ EXECUTED | **cosine min 0.99999955, 5/5 ≥ 0.9999 gate**, dim 384, norm 1.0 |
| 3 | Reranker ms-marco (Python vs Rust, same ONNX file, CPU) | ✅ EXECUTED | **identical order [0,3,1,2], max score diff 1.4e-6** (Spearman 1.0, n=4) |
| 4 | PDF/txt/md/docx extraction (Python `text_extractor`) | ✅ EXECUTED | all 5 disposable files extracted; exact chars/pages below |
| 5 | Provider detection + CPU fallback | ✅ RECORDED | GPU present but **not used** in either parity half; CPU fallback behaviour observed live (§5) |

**GO / NO-GO:** **GO for the CPU parity claim** — same-model files, CPU-only Rust
`fastembed` 7.8.2 + `ort` rc.15 reproduces Python embeddings (cos ≥0.9999995) and
ms-marco scores (Δ≤1.4e-6) on the probed texts. **NOT a full §8.2/§8.3 gate pass:**
5 short synthetic texts, not 200 real chunks; no graded-eval top-10 run; CUDA EP in
Rust **not** probed (§5). The remaining risk moved from "does Rust load these files
at all" (now answered: yes) to "does it hold at corpus scale / on CUDA" (still open).

---

## 1. Hash embedder — EXECUTED, 12/12 bit-identical Python↔Rust ✅

- **Python:** `app/services/embeddings.local_embed(digest)` recomputed clean-env on
  all register §8.1 cases; SHA-256 over f32-LE vector (`dim=384`). All 11 published
  digests reproduced exactly, plus the case-pair.
- **Rust:** scratch crate `~/.hermes/cache/scratch/ai_spike/hashprobe/` (`regex` 1.13.2,
  `sha2` 0.10.9 — both already in local cargo cache):
  pattern `[\p{Alphabetic}\p{Nd}_]+` on `to_lowercase()` text, `(text or " ")`
  empty-quirk preserved, `h = SHA256(tok)[0..8] BE`, `idx = h % 384`,
  `sign = +1 iff (h>>16)%2==0`, L2-normalise — i.e. a line-for-line port of
  `embeddings.py:341-365`.
- **Result:** Rust digests identical to Python on **12/12** cases:

| Case | Input | Python digest = Rust digest |
|---|---|---|
| ascii_lower | `tcp three-way handshake` | `fbee4a3d…5d429` ✅ |
| whitespace | `  leading and   trailing   spaces  ` | `d7c043b2…c4950` ✅ |
| accents_precomposed | `café naïve résumé` | `ef4d7aa8…420c9d` ✅ |
| accents_combining | `cafe\u0301 nai\u0308ve` | `100b0fd7…4eec1f792e54ad` ✅ |
| cjk | `网络 协议 三次握手` | `88ba4251…083ee` ✅ |
| emoji | `emoji 🚀 in text` | `a61aacc8…98618` ✅ |
| underscore_punct | `under_score and-hyphen.dots` | `a1519b53…81e3c6c62c` ✅ |
| digits | `digits 2026 12 12` | `ebbd85d5…942e87` ✅ |
| join_control_zwnj | `half\u200cword other` | `836149ab…ff4a843` ✅ |
| empty | `` | `533b8664…34b03f5f` ✅ |
| only_punctuation | `!!! ??? ...` | `db1e47ab…4475f5a` ✅ |
| case_pair_upper | `TCP Three-Way Handshake` | `fbee4a3d…5d429` (= ascii_lower) ✅ |

Full digests in `scratch/ai_spike/py_hash.json`; Rust output reproduced verbatim in
probe log. This closes Phase-1 §4a's scope limit ("Python↔digest, NOT Python↔Rust"):
the Rust half now exists and is bit-identical. Trap table re-confirmed: bare Rust
`\w+` would absorb combining marks/ZWNJ; the `[\p{Alphabetic}\p{Nd}_]+` class is required.

## 2. Neural BGE — EXECUTED (CPU, same files) ✅

### Availability (executed)

- `cargo search fastembed` → **`fastembed = "7.8.2"`** on crates.io (network up;
  `cargo info fastembed`/`ort` downloaded successfully: `ort 2.0.0-rc.15`).
  Local registry cache (150 MB) did **not** initially contain fastembed/ort/tokenizers
  — first build fetched them; no blocker.
- Model cache present (read-only use): `backend/model_cache/`
  `models--qdrant--bge-small-en-v1.5-onnx-q/…/model_optimized.onnx` (**64 MB** blob),
  `models--Xenova--ms-marco-MiniLM-L-6-v2/…/onnx/model.onnx` (**87 MB** blob),
  each with `tokenizer.json`/`config.json`/`special_tokens_map.json`/`tokenizer_config.json`.
- **File-identity catch:** Python `fastembed` 0.8.0 maps `BAAI/bge-small-en-v1.5` →
  `qdrant/bge-small-en-v1.5-onnx-q` / `model_optimized.onnx` (verified in
  `fastembed/text/onnx_embedding.py`). Rust's *default* `BGESmallENV15` instead points
  at `Xenova/bge-small-en-v1.5` / `onnx/model.onnx` — a **different file**. The matching
  Rust variant is `BGESmallENV15Q` (`Qdrant/bge-small-en-v1.5-onnx-Q`,
  `model_optimized.onnx`, dim 384, CLS pooling, Static quantization).
  Phase-1's "same-model claim" is therefore true only via the Q variant / user-defined
  path — a naive `EmbeddingModel::default()` port would silently embed with different
  weights. This probe used the exact Python files via
  `TextEmbedding::try_new_from_user_defined` (`Pooling::Cls`, `QuantizationMode::Static`,
  max_length 512), CPU EP (no EPs requested → ORT CPU default).

### Probe (executed, CPU both sides)

- Python: `TextEmbedding("BAAI/bge-small-en-v1.5", providers=["CPUExecutionProvider"], cache_dir="backend/model_cache")`,
  `HF_HUB_OFFLINE=1`, clean env. Load+embed 5 texts: **0.17 s**.
- Rust: scratch crate `scratch/ai_spike/rsprobe/` —
  `fastembed = { version="7.8.2", default-features=false, features=["onnx","onig","ort-download-binaries"] }`
  (build notes: `tokenizers 0.23.2` needs `onig` or `fancy-regex`; without
  `ort-download-binaries` link fails `undefined symbol: OrtGetApiBase` — feature
  downloads prebuilt CPU ORT). Load+embed: **0.20 s**. Target dir 571 MB (build artefacts,
  scratch only).
- Texts: TCP handshake / neural network / photosynthesis / cat windowsill / quarterly revenue.

| Text | cosine(Python, Rust) | max \|Δ\| per element |
|---:|---:|---:|
| 0 TCP handshake | 0.9999998003 | 2.16e-04 |
| 1 neural network | 0.9999998879 | 1.06e-04 |
| 2 photosynthesis | 0.9999997888 | 1.06e-04 |
| 3 cat windowsill | 0.9999996580 | 2.13e-04 |
| 4 quarterly revenue | 0.9999995546 | 4.05e-04 |

**Min cosine 0.9999995546 ≥ 0.9999 gate → 5/5 PASS.** Mean 0.9999997379.
Both sides: dim **384**, norm **1.000000** every vector. Residual ~1e-4 element diffs
are cross-runtime float noise (ORT 1.28.0 Python vs ORT 1.31/rc.15 Rust), not model diff.
Full vectors: `scratch/ai_spike/py_embed.json` / `rs_embed.json`.

### Blocked / not done (honest list)

- **§8.2 gate proper NOT run:** 200 real `kb_chunks` stratified set, norm ±1e-4 over
  corpus, is still outstanding (brief asked for 3–5 short texts; done exactly that).
  No DB read of chunks was needed for this probe and none was performed beyond md5 checks.
- **Rust CUDA EP NOT probed:** probe intentionally CPU-only (removes the CUDA variable,
  per register §10 step 4 sequencing). `ep::CUDA…error_on_failure()` path untested here.
- Python half ran **CPU-only too** (CUDA EP failed to load without preload — see §5);
  parity claim is CPU↔CPU. Preload+CUDA Python numbers (14.5×) remain prior-audit only.

## 3. Reranker ms-marco — EXECUTED (CPU, same files) ✅

- Python: `TextCrossEncoder("Xenova/ms-marco-MiniLM-L-6-v2", cache_dir="backend/model_cache")`.
  Rust: `TextRerank::try_new_from_user_defined(UserDefinedRerankingModel::new(bytes, tokenizer_files), …)`
  loading the **same** cached `onnx/model.onnx` + tokenizer files. ms-marco is **not** in
  Rust's `RerankerModel` enum (`BGERerankerBase`, `BGERerankerV2M3` only) — user-defined
  path is mandatory, as Phase 1 stated; it works.
- Query `how do plants make food` × 4 docs. Python load+score **0.22 s**, Rust **0.20 s**.

| Doc | Python | Rust | \|Δ\| |
|---:|---:|---:|---:|
| 0 photosynthesis | -3.018010 | -3.018009 | ~1e-6 |
| 1 TCP handshake | -11.150025 | -11.150026 | ~1e-6 |
| 2 quarterly revenue | -11.274961 | -11.274961 | ~0 |
| 3 cooking rice | -11.104557 | -11.104558 | ~1e-6 |

**Order identical [0, 3, 1, 2] both sides; max score diff 1.4e-06; Spearman ρ = 1.0 (n=4).**
Far inside the §8.2 rerank criterion (ρ ≥ 0.99) — but n=4 toy pairs, not 30×20.
Failure-backoff/fused-degrade behaviour is application code (`kb/search.py`), not
model code; unchanged by this probe.

## 4. PDF / document extraction — EXECUTED (Python extractor baseline) ✅

`reportlab` and `pymupdf` are **absent** from `backend/.venv` (`python-docx`  OK, `pypdf` OK),
so disposable PDFs were hand-written (minimal valid PDF-1.4 generator, scratch only).
All files under `scratch/ai_spike/files/`; extraction via the real
`app/services/text_extractor.extract()` / `extract_pdf_pages()`:

| File | Bytes | Result |
|---|---:|---|
| `text2p.pdf` (2 pp. plain text) | 986 | pages=**2**, page chars **[78, 49]**; `extract()` = 127 chars, exact expected lines joined by `\n\n`-equivalent page join (`\n` between non-empty pages; trailing `\n` per page stripped by `extract()`) |
| `table.pdf` (1 p., hand-aligned table text) | 702 | pages=**1**, page chars **[76]**; `extract()` = 75 chars: `Quarterly results table\nMetric   Q1   Q2\nRevenue  10    12\nCosts    4     5` — column spacing preserved as authored |
| `sample.docx` (paragraph + 2×2 table) | 36,768 | `extract()` = **51 chars**, paragraph text only: `Disposable DOCX heading paragraph for parity spike.` |
| `notes.md` | 58 | 57 chars verbatim (raw read) |
| `plain.txt` | 63 | 62 chars verbatim (raw read) |

**Findings (baseline for the Rust port):**
- PDF: `pypdf` path is per-page `extract_text()`, empty pages dropped in `extract()`,
  kept as `""` in `extract_pdf_pages()`; result `.strip()`ed; empty → `NoExtractableTextError`.
  A Rust extractor must reproduce page join + whitespace behaviour before any
  "better" engine swap (register R6: extractor change → `content_hash` churn → re-embed).
- DOCX: **table cells are silently dropped** — `extract()` joins `document.paragraphs`
  only. Verified independently with python-docx: file *contains* table
  `[["Item","Value"],["Revenue","42"]]`; extractor output contains none of it.
  This is current behaviour to match (or explicitly change-then-gate), not a bug found
  by this spike beyond confirming it on a controlled file.
- No Rust extractor was built in this spike (brief: "use backend venv text_extractor …
  compare output vs expectations"). These numbers are the executable baseline spec.

## 5. Provider detection + CPU fallback — RECORDED ✅

| Check | Result (this run) |
|---|---|
| `nvidia-smi` | RTX 3050 6GB Laptop, driver **595.104.02**, 6144 MiB |
| Python `ort.get_available_providers()` | `['TensorrtExecutionProvider', 'CUDAExecutionProvider', 'CPUExecutionProvider']` (1.28.0) |
| Python fastembed probe, CPU requested | **Silent degrade observed live:** `Failed to load …libonnxruntime_providers_cuda.so … libcublasLt.so.12: cannot open shared object file` + `Failed to create CUDAExecutionProvider. Require cuDNN 9.* and CUDA 12.*` → `Current providers: ['CPUExecutionProvider']`, embed still succeeded (0.17 s). Confirms Phase-1 §5 mechanism without `_preload_nvidia_libs()` in this probe path. |
| Rust probe | CPU only by construction (no CUDA EP requested; `ort-download-binaries` = CPU ORT build). No provider assertion API exercised. |
| App code paths (read) | Python `_get_fastembed`: providers `[CUDA, CPU]` + RTLD_GLOBAL preload of pip nvidia libs, best-effort. Rust port guidance stands: register CUDA with `error_on_failure()` and assert/expose the active provider at startup (register R2/D5) — **not yet implemented anywhere**. |

CPU fallback behaviour summary: without CUDA libs/preload, Python fastembed logs a
warning and runs CPU correctly (results above are CPU↔CPU). Throughput cost is the
prior-audit 14.5×/11.6× cliff — **not re-measured** here (would need the preload path;
`benchmark_gpu.py` remains off-limits). Rust-side CPU fallback is untested because
CUDA was never requested; the `disable_cpu_fallback` option exists in fastembed 7.8.2
user-defined opts if a loud-failure policy is wanted.

## 6. What remains before cutover (not executed here)

1. §8.2 proper: 200 real chunks cosine ≥0.9999 + norm ±1e-4 (expect pass given
   0.9999995 min here, but corpus texts are longer/CJK/code/math).
2. §8.3 graded eval: per-query top-10 equivalence on the 61-query set, Python vs Rust
   stack (the load-bearing gate; cosine is only a proxy).
3. Rust CUDA EP probe (`ep::CUDA`, driver 595/CUDA 13.2 vs ort rc.15 prebuilt CUDA ≥13.2)
   — or explicit decision to ship CPU-only / sidecar.
4. Rust extractor baseline diff against §4 numbers (incl. DOCX-table-drop decision).
5. Production `crates/embeddings` still does not exist in the workspace — these probes
   are scratch evidence (`scratch/ai_spike/rsprobe`, `hashprobe`), ready to lift.

## Artefacts (scratch only, outside repo)

- `~/.hermes/cache/scratch/ai_spike/py_hash.json`, `hashprobe/` (Rust hash crate)
- `py_embed.json`, `rs_embed.json`, `py_rerank.json`, `rsprobe/` (Rust BGE+rerank crate)
- `files/` (text2p.pdf, table.pdf, sample.docx, notes.md, plain.txt), `extract_result.json`
- This file is the **only** repo write.

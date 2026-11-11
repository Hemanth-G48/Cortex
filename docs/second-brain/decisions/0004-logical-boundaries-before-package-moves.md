# 0004 — Establish module boundaries logically before moving any files

Status: Accepted (2026-11-11)

## Context

`services/kb/` is 111 modules in one flat package, with 54 routers and 53 models alongside. A package layout by concern (`ingestion/`, `retrieval/`, `knowledge_graph/`, …) was proposed.

The model module documents that 225+ importers depend on the current flat surface. The test suite has 105 KB test files importing by current paths. The working tree had just been snapshotted after a long period of uncommitted changes.

## Decision

Do not move files now. Define the boundaries as a written mapping of existing modules to layers (see the target architecture), state the allowed dependency direction between layers, and move modules into packages one layer at a time later, each move as its own change with import shims.

New code written during this work goes into modules named for their layer's concern (`integrity.py`, `vector_index.py`, `grounding.py`) so they slot into the eventual packages without renaming.

## Why

- The defects found were in behaviour, not in file layout. Moving 111 files would have produced a very large diff with no change in correctness, and made the behavioural fixes hard to review.
- A move touches every import in 105 test files. Doing it in the same change as data-integrity fixes would make any regression impossible to attribute.
- The repository already has `import-linter` contracts in `pyproject.toml`. Layer rules can be enforced there before any file moves.

## Consequences

- The flat package remains hard to navigate for now.
- Boundaries are enforced by convention and review until the import-linter contracts are extended.
- The mapping document must be kept current, or it stops describing the code.

# Second Brain — Phase 1 Report

Date: 2026-11-11

**Status: complete.** The code is committed (`5cb725c` on branch `pre-cleanup-snapshot`, 44 files, not pushed) and the live database has been repaired. One action remains with the owner: revoke the GitHub token (see [Open actions](#open-actions)).

Related documents: [audit](./architecture-audit.md) · [target architecture](./target-architecture.md) · [roadmap](./implementation-roadmap.md) · [decisions](./decisions/README.md)

## Goal

Audit the Second Brain knowledge base, fix the defects that made search and AI answers unreliable, and repair the existing index without losing any notes.

## What the audit found

Measured read-only on the live database: 1,572 documents, 5,772 chunks, 377,193 graph edges.

| Problem | Scale |
|---|---|
| Vectors attached to the wrong text | 1,999 vectors across 627 documents |
| Edited notes lost their vectors permanently | 3 documents, 8 chunks |
| New notes were never embedded unless a reindex was run by hand | every ingest |
| False or repeated "duplicate" edges | 345,884 edges |
| Edges pointing at documents that no longer exist | 8,640 edges |
| AI answers built from 24-token snippets instead of the full passage | every answer |
| Deleted documents still appeared in search | all deleted documents |
| Semantic search decoded every stored vector on each query | about 210 ms and 34 MB per search |

Other findings:

- The answer reranker had a crash bug, and citations did not map back to the right sources.
- The folder watcher started a new scan for every file event.
- Failed documents were retried on every poll, and the reason for the failure was discarded.
- Background jobs ran inline whenever AI was disabled.
- Search had no filters.

The full list, with evidence, is in the [audit](./architecture-audit.md).

## What changed

### Indexing

- Scans and uploads embed what they ingest.
- Editing a note marks its embedding, tags and graph links as needing a refresh. The embedding is redone immediately.
- Failed documents store why they failed and are not retried on every poll. Fixing the file or running a scan by hand retries them.
- The folder watcher waits for edits to settle, runs one scan at a time and ignores noise directories.
- Uploads are checked for duplicates before the file is written.

### Search

- Vectors are held in a cached in-memory index. A hybrid search takes about 31 ms.
- Deleted documents no longer appear in results.
- Results can be filtered by folder, type, source and tag.
- Semantic hits below a relevance floor are dropped, so an off-topic query returns nothing instead of weak matches.
- Semantic results now carry a preview.

### AI answers

- Tutor, RAG and explain build their context from the full passage text through one shared module.
- The reranker crash, the citation mismatch and the double retrieval are fixed.

### Index integrity

- A read-only audit and an explicit repair, available from the API, the command line and a card on the Knowledge Health page.
- Repair re-derives data where it can and deletes only derived rows that point at nothing. It never deletes documents.
- Recording a duplicate no longer multiplies edges.
- One delete path removes a document's edges with it.

### Frontend

- Failed documents show their failure reason in the Knowledge Base list.
- Index integrity card on the Knowledge Health page: check on demand, repair after a confirmation.
- Folder and type filters on vault search, kept in the URL.

## Live database repair

Run on `backend/student_os.db` on 2026-11-11, at the owner's request.

| | Before | After |
|---|---|---|
| Documents | 1,572 | 1,572 |
| Chunks with a correct vector | 3,765 of 5,772 | 5,772 of 5,772 |
| Graph edges | 377,193 | 23,358 |
| Failing integrity checks | 6 of 8 | 0 of 8 |

- 2,007 chunks were re-embedded.
- The pre-repair database is kept at `backend/student_os.db.bak_pre_integrity_repair_20261111` (182 MB, git-ignored).
- No backend was running at the time.

The first attempt stopped partway. No data was lost: it had removed the bad edges and flagged the documents, then crashed before embedding. It exposed two defects that the earlier trial on a copy had hidden, because the app had already opened that copy:

1. The command-line tool did not add the new `last_error` column that the app adds at startup. Write commands now apply pending column migrations first; the read-only report does not touch the schema.
2. A rerun after an interrupted repair skipped documents that the first run had already flagged. Repair now picks those up.

Both have regression tests.

## Verification

| Check | Result |
|---|---|
| Backend, full suite on the committed code | 1,698 passed, 1 skipped, 0 failed |
| Backend before this work | 1,632 passed, 1 failed |
| New backend tests | 65, in `tests/test_kb_integrity.py` |
| Frontend typecheck | clean |
| Frontend Second Brain tests | 3 files, 10 tests, all pass |
| End to end over HTTP against a repaired copy | integrity, filtered search, off-topic search and tutor behaved as intended |
| Browser testing | not done |

Known test issues that this phase did not fix:

- `test_kb_observability::test_report_aggregates` was the one failure before this work. It passes now only because of the time of day: it compares a local date with UTC timestamps and will fail again when the two fall on different days.
- The whole frontend suite has 21 failing tests in seven files outside the Second Brain (analytics, browse, fitness hub, grades, habit tracker, today, unit). They predate this work and were left alone. (Corrected during Phase 2: this originally said six files and omitted `unit.test.tsx`.)

## Open actions

1. **Revoke the GitHub token.** A personal access token was stored in plain text in the `cortex` remote URL of both checkouts. It has been removed from both, and git still reaches the repository through the `gh` login. The token itself stays valid until it is revoked at GitHub → Settings → Developer settings → Personal access tokens. It is the same token `gh` uses, so run `gh auth login` again afterwards. It carries very broad scopes; give the replacement fewer.
2. **Push and branch.** Nothing is pushed. The work sits on `pre-cleanup-snapshot`, a name that no longer describes it; merge to `main` or rename the branch.
3. **Delete the backup** once the repaired index has been in use for a while.

## Remaining weaknesses

- After a note is edited, its tags and graph links stay stale until a reindex runs. This was left manual because that stage can spend LLM budget.
- `KnowledgeBase.tsx` is 1,530 lines and polls more than it needs to. The page has not been reviewed for duplicate controls or keyboard access.
- Vectors do not record which embedding model produced them, so a model change cannot be detected per vector.
- Documents longer than 60,000 extracted characters are truncated without any flag.
- Schema changes rely on hand-written additive column migrations; there is no schema version.
- Two checkouts of the project exist (`/mnt/DataSSD/projects/cortex/productivity_app` and `/home/hemanth/productivity_app`). The registered vault lives under the second one.

## Proposed for Phase 2

In priority order, from the [roadmap](./implementation-roadmap.md):

1. Split `KnowledgeBase.tsx`, poll only the jobs endpoint while a job runs, and review the page for duplicate controls and keyboard access.
2. Schedule the tag and graph reindex automatically for edited documents, within an LLM budget.
3. Record the embedding model per vector and reindex on a model change.
4. Flag truncated documents and raise the limit deliberately.
5. Add a schema version and a migration tool before any non-additive change.
6. Stream uploads with a size limit; retire the unused vector-store code.
7. Fix the date-boundary test and the 21 unrelated frontend test failures.

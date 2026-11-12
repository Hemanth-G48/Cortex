# 0006 — Automatic refresh derives only what the notes state

Status: Accepted (2026-11-11)

## Context

After Phase 1, editing a note re-embedded it at once but left its tags and graph links stale until someone pressed Reindex (audit C2 follow-up). Phase 2 set out to refresh them automatically, without unnecessary LLM calls and without losing existing data.

Reading the stages showed three things:

- The tag and concept stages call an LLM whenever one is configured. Without one they fall back to TF-IDF guesses. Automating them as they are would either spend the LLM budget on every edit or add guessed concepts and tag suggestions to every note. The first attempt at this milestone did the second: a note headed "Title" produced the concept "title" and the flashcard candidate "What is title?".
- Nothing ever removed a tag or an edge. A `[[wikilink]]` deleted from a note stayed in the graph for good.
- Rule tags are written by five features (inline tags, subject detection, daily notes, brain-dump drafts, triage) with the same provenance, so the tags a note's text is responsible for cannot be told apart from the others.

## Decision

**What runs automatically.** After a scan or upload, `lifecycle.schedule_refresh` queues a reindex job for the documents that are `tags_dirty` or `graph_dirty`. By default that job does only what a note states exactly:

| Stage | Automatic refresh | Manual reindex |
|---|---|---|
| Inline `#tags` and frontmatter tags | Added | Added |
| Tag suggestions (LLM, or TF-IDF guess) | Skipped | Run |
| New concepts (LLM, or TF-IDF guess) | Skipped | Run |
| `[[wikilink]]` and backlink edges | Added; edges of removed links deleted | Same |
| Mentions of concepts that already exist | Added or updated | Same |
| Whole-vault passes (shared concepts, near-duplicates) | Only when the job covers at least `KB_AUTO_REFRESH_GLOBAL_THRESHOLD` documents | Run |

`KB_AUTO_REFRESH_LLM=true` makes the automatic job behave like a manual reindex. `KB_AUTO_REFRESH=false` turns the automatic job off. With `KB_EMBED_ON_INGEST=false` the automatic job does not embed either.

**What is removed.** Only wikilink and backlink edges with `provenance = "rule"`, which one function writes. Tags and concept mentions are still only added. Manual edges are never removed, and an automatic pass that finds the same link no longer relabels a manual edge as automatic.

**Order within a stage.** New edges are written first, stale ones are deleted next, the dirty flag is cleared last, and all three are committed together. A failure rolls the stage back: the old edges and the flag remain, and the next run redoes it.

**Jobs.** `kb_jobs` gains a nullable `dedup_key`. While an automatic job is still queued, new documents are merged into it with an update conditional on `status = 'queued'`; a job a worker has already started is never changed, and one follow-up job is queued behind it. Reindex jobs run one at a time. At startup, interrupted jobs are re-dispatched as before, and `lifecycle.schedule_pending` queues a refresh for dirty documents that no job covers.

## Why

- An edit must not cost money or add guesses on its own. Exact derivations are free, repeatable and cannot be wrong about what the note says.
- The dirty flags and the job row are already in the database, so they are the persistent job state. No separate queue was added.
- Removing only what has a single, known producer keeps the rule "never delete what cannot be re-derived".

## Consequences

- After an edit, tags written in the note and links between notes are current within one background job. New concepts and tag suggestions for that note still need a manual reindex, or the LLM option.
- An automatic refresh clears `graph_dirty` and `tags_dirty` without running discovery. A later reindex of a source, which processes only dirty documents, will therefore skip those notes. With the default settings, "Reindex All" is the one action that runs discovery for them; the per-document "Reindex" button only re-ingests the note. A separate flag for discovery would remove this gap.
- A tag deleted from a note stays on the document. Fixing that needs a column on `kb_document_tags` that records which feature wrote the row.
- A concept mention stays after the concept's name leaves the note.
- A document whose refresh keeps failing is retried on each later scan that touches it and at each startup. There is no retry cap.

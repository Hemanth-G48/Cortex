# Cortex — Student Life OS

## Product Vision, Workflows, and Implementation Specification

**Purpose:** Define how Cortex should connect personal knowledge, academics, planning, daily journaling, fitness, and AI-assisted execution.

**Product principle:** Cortex is a local-first personal operating system that turns what I learn, what I need to do, and how I spend my time into a useful, reviewable plan.


## 1. Core product principles

1. **One connected system, not disconnected modules.** Notes, courses, deadlines, projects, calendar events, daily logs, fitness logs, and tasks should reference one another.

2. **My vault is the source of truth for my notes.** Cortex may copy/import notes into its managed knowledge store for indexing, but it must preserve the original files and their provenance.

3. **AI proposes; I approve.** AI may recommend tasks, roadmaps, flashcards, tags, summaries, and knowledge links. Anything that changes my reviewed knowledge or commits me to a plan must be reviewable and, where specified, require my approval.

4. **Distinguish exposure from mastery.** Reading a topic once does not mean I understand or can use it. Track separately: not encountered, imported, reviewed, studied, practised, and demonstrated mastery.

5. **Plan around reality.** Recommendations must consider class timetables, fixed events, deadlines, estimated effort, priority, energy/preferences if provided, and available time.

6. **Local-first and private by default.** Core notes, logs, search, and planning should work locally. Cloud AI and external integrations are optional, explicit, and configurable.

7. **No silent data loss or duplication.** Imports must be idempotent, updates traceable, and destructive actions confirmed.

8. **Build on the existing application.** Audit the current repository and reuse working components. Do not rebuild modules blindly or assume the features listed in the overview work correctly.


## 2. Information sources and boundaries

Cortex has several distinct sources of information:

### A. Study / Second Brain vault

My existing Obsidian-style vault contains notes made from documentation, books, tutorials, courses, and things I have learned or explored.

- Preserve the original note text and file structure unless I explicitly request changes.

- Import supported files such as Markdown and PDFs into Cortex's managed knowledge index.

- Store source path, title, content hash, import time, modification time, source type, and processing status.

- Detect changed, renamed, moved, and deleted files; provide a safe sync policy.

- Avoid creating duplicate notes or duplicate graph nodes on repeated imports.

- Keep citations/backlinks to the original source and file.

- Embeddings and graph data are derived indexes and must be rebuildable from source material.

### B. Academic data

Includes courses, subjects, semester timetable, assignments, exams, grades, syllabi, project requirements, and optional Google Classroom data.

- Imported data should retain source and last-sync metadata.

- Google Classroom integration must be optional and use authorised scopes only.

- Do not claim an assignment was submitted unless the source integration confirms it.

- Separate due dates, planned work dates, submission status, and grade status.

### C. Personal daily-life log

A separate personal journal/log captures what happened during the day, with timestamps and optional context.

- Examples: woke up, got out of bed, meals, attended or missed class and why, social activities, an event, or a photo with a short caption.

- The log should be quick to capture through a Telegram bot or the app.

- Preserve the original entry, timestamp, timezone, attachments, and capture source.

- AI may later classify and summarize entries, but should not rewrite the original record.

- Make sensitive personal entries private by default; do not send them to external AI providers unless explicitly configured.

### D. Fitness log

A dedicated Telegram bot or app form records workouts.

- Exercise, date/time, sets, reps, weight and units, duration, and optional notes.

- Support bodyweight exercises such as push-ups and pull-ups as well as weighted exercises.

- Store each set as structured data, not just free text.

- Display workout history, volume where meaningful, personal records, and progress.

- Fitness entries may appear in the daily timeline, but should remain queryable as structured fitness records.

### E. Manual goals and quick capture

I can create personal goals, tasks, deadlines, project ideas, and daily goals at any time.

- A quick-capture item starts as unprocessed inbox content.

- AI can suggest whether it is a task, goal, deadline, project, note, event, or question.

- I confirm uncertain classification and important dates before they affect my calendar or task plan.


## 3. Core entities and relationships

Use the existing database models where appropriate. First audit them; extend or migrate rather than creating parallel duplicates.

- **Source / Vault File:** original file, hash, metadata, ingestion state, version.

- **Note / Knowledge Item:** content or extracted representation, source reference, tags, concepts, citations, review status.

- **Concept:** canonical topic such as React hooks, HTTP caching, or SQL joins.

- **Knowledge Edge:** typed relationship between concepts/notes, with provenance and confidence.

- **Course / Subject / Domain:** academic course or wider learning domain.

- **Book / Resource / Chapter / Section:** resource structure and reading progress at section level where available.

- **Project:** outcome, scope, deadline, status, linked tasks, courses, notes, and required skills.

- **Goal:** desired outcome, target date, progress measure, and linked projects/tasks.

- **Task:** action, priority, estimated duration, due date, dependencies, status, source, and linked entities.

- **Calendar Event / Timetable Slot:** fixed or flexible time block, start/end, recurrence, location/notes if needed.

- **Study Session:** topic, linked task/course/note, duration, activity type, and self-assessed outcome.

- **Review Item:** new or changed knowledge awaiting human review.

- **Flashcard:** prompt, answer, source references, approval state, and review schedule.

- **Daily Log Entry:** original text, event time, capture time, attachments, tags, and optional AI annotations.

- **Workout / Exercise Set:** structured exercise session and set-level measurements.

- **Integration Sync Record:** provider, cursor/status, last successful sync, and errors.

- **AI Recommendation:** proposal, evidence/reasons, confidence, status (pending/accepted/rejected/expired), and any resulting entities.

Relationships must be navigable both ways. For example, a project should show its tasks, required skills, related notes, learning roadmap, and deadline; a note should show its course, concepts, sources, and related projects where applicable.


## 4. End-to-end workflows

### Workflow 1 — Importing and reviewing new knowledge

**Trigger:** I add a Markdown note, PDF, book/documentation extract, or course file to the vault or an observed folder.

1. Detect the new or changed file.

2. Create an ingestion job and show its status: queued, processing, indexed, needs attention, or failed.

3. Extract text and metadata where supported. Preserve a link to the original file.

4. Deduplicate using stable source identifiers and content hashes; handle changed files as new versions rather than duplicate notes.

5. Generate/update local embeddings and semantic-search indexes.

6. Extract candidate concepts, tags, citations, and knowledge-graph links with provenance.

7. Add the item to **Knowledge Review**. New notes must be visibly marked **Not reviewed** until I evaluate them.

8. In the review screen, let me:

   - Open the original source.

   - Read the imported/extracted content and inspect extraction quality.

   - Confirm/edit title, subject, domain, tags, and source metadata.

   - Accept, edit, or reject suggested concepts and graph links.

   - Mark the note reviewed, defer it, or exclude it from study recommendations.

   - Optionally generate flashcards, a study guide, or questions.

9. Flashcards generated from a note remain **Draft / Awaiting approval** until I inspect and approve them.

10. Approved cards enter the review queue. Rejected cards are not scheduled.

11. Keep an audit trail of my review decision and the source version it applies to.

**Important:** Reviewing a note means I checked its quality/organisation; it does not automatically mean I mastered its contents.

**Review states (suggested):** Not reviewed → In review → Reviewed, with separate states for Needs correction, Excluded, and Superseded. Avoid a single ambiguous boolean if multiple workflows need different states.

### Workflow 2 — Maintaining the knowledge graph

1. Create candidate concepts from ingested material.

2. Resolve synonyms and duplicate concepts carefully; do not merge solely because labels look similar.

3. Suggest typed relationships such as prerequisite-of, related-to, part-of, contrasts-with, or used-in.

4. Record which source(s) support each node and edge.

5. Surface uncertain links for review instead of presenting them as facts.

6. Allow navigation from a concept to source notes, courses, projects, flashcards, and study sessions.

7. Re-indexing must be repeatable and must not multiply nodes or edges.

8. Provide graph health checks for orphaned concepts, duplicate candidates, missing sources, and stale indexes.

### Workflow 3 — Turning a project or deadline into a learning roadmap

**Example:** I have a Full Stack project due soon and need to learn or revise React.

1. I create a project with outcome, deadline, importance, and any known requirements.

2. I add or import the rubric/specification and link relevant courses.

3. Cortex identifies likely required skills and concepts, showing the evidence used.

4. It compares required concepts with my knowledge base:

   - No relevant material found.

   - Material exists but is not reviewed.

   - Reviewed or previously encountered.

   - Practised, but confidence is uncertain.

   - Demonstrated mastery through practice or assessment.

5. It performs gap analysis and identifies prerequisite relationships.

6. It proposes a roadmap with ordered learning steps, estimated effort, recommended sources, practice tasks, and a way to verify understanding.

7. It reuses relevant existing notes rather than asking me to re-read everything.

8. I review/edit the roadmap and approve it.

9. Accepted roadmap steps become linked tasks or study sessions, not duplicated unconnected records.

10. Completion updates project progress and records evidence of learning.

Roadmap steps should distinguish **learn**, **revise**, **practise**, and **build/apply**. For a coding project, completing a tutorial alone is not proof that I can implement the skill.

### Workflow 4 — Book and resource gap analysis

**Goal:** When I finish one book and start a similar book, Cortex should recommend what to read next based on what I already covered.

1. Store a book/resource's table of contents and chapter/section hierarchy where possible.

2. Track progress at chapter/section level: not started, in progress, completed, skipped, or revisit.

3. Map sections to concepts, with source references and confidence.

4. When I add a new book, compare its concepts and sections with:

   - Sections I have read.

   - Notes I have reviewed.

   - Concepts I have practised or demonstrated.

   - Topics the new book covers in greater depth or from another perspective.

5. Classify recommendations:

   - Likely redundant / optional review.

   - Useful for filling a knowledge gap.

   - Important new material.

   - Advanced extension.

   - Prerequisite I should revisit.

6. Produce a proposed reading order with reasons and links to both books/notes.

7. Let me override the recommendation and track actual reading progress.

**Caution:** Similar titles or matching keywords are not enough to declare a section redundant. Show the evidence and uncertainty. Never mark a chapter as read merely because a related note exists.

### Workflow 5 — Subject/domain gap analysis and mastery

1. I select a course, subject, or domain.

2. Cortex builds a topic map from the syllabus, notes, books, projects, and other approved sources.

3. Display coverage and evidence separately:

   - Not covered.

   - Material available but not reviewed.

   - Reviewed/read.

   - Practised.

   - Assessed/mastered.

4. Identify missing prerequisites and weakly supported topics.

5. Recommend specific next actions: read a source, revise a note, answer questions, solve exercises, implement a mini-project, or take a mock test.

6. Let me record quiz results, confidence, and practice evidence.

7. Update mastery estimates only using explicit evidence and explain why they changed.

8. Refresh the roadmap when new notes, assessments, or deadlines arrive.

Do not present “a note exists” as proof of understanding. Do not invent knowledge that is absent from the indexed sources.

### Workflow 6 — Timetable-aware daily planning

**Inputs:** college timetable, calendar events, deadlines, project priorities, goals, task estimates, study roadmaps, and available time.

1. Import/enter the semester timetable, including recurring class slots and semester/date boundaries.

2. Validate timezone, weekdays, start/end times, and timetable exceptions/holidays.

3. Display today's fixed commitments and genuine free intervals.

4. Gather eligible tasks: upcoming deadlines, roadmap steps, overdue tasks, recurring goals, and manual priorities.

5. Rank candidate tasks using transparent factors:

   - Deadline urgency and consequences.

   - Project/course importance.

   - Dependencies and prerequisites.

   - Available interval length versus estimated duration.

   - User-set priority and preferences.

   - Recent progress and whether a task is already blocked.

6. Fit tasks into free intervals with buffers and realistic durations.

7. Avoid scheduling over classes, fixed events, sleep blocks, or existing commitments.

8. Show **Suggested plan** first. I can accept, reorder, edit, skip, or regenerate it.

9. Only approved tasks/time blocks are committed to the calendar. Never silently overwrite my schedule.

10. If a class runs late, I skip a session, or a task takes longer, offer a revised plan and explain what moved.

11. Provide a short “What should I do next?” view based on current time, next commitment, and the best feasible task.

12. At the end of the day, optionally compare the plan with actual activity and carry forward unfinished tasks intentionally.

The planner should optimise for feasible progress, not fill every free minute. Include breaks and configurable buffer time.

### Workflow 7 — Daily log through Telegram

**Example messages:**

- “Woke up at 7:40.”

- “Got out of bed at 7:55.”

- “Had lunch at 13:10.”

- “Missed the 2 PM class because I was finishing the assignment.”

- “Met friends after class.”

- A photo with a caption.

1. I send a message, photo, or supported attachment to my private bot.

2. Authenticate the sender against an explicit allowlist; ignore messages from unauthorised users.

3. Preserve the original message, attachment, Telegram message ID, capture time, and stated event time.

4. If a time is missing or ambiguous, ask a concise follow-up or mark it as approximate; do not silently invent timestamps.

5. Parse a proposed structured entry: event type, event time, text, tags, related class/project, and optional context.

6. Save it to a **Daily Inbox / Needs review** state when classification or time is uncertain. Simple entries can be saved immediately while retaining the original text.

7. Show the bot a confirmation with parsed details and allow correction.

8. Sync entries to the local daily log using idempotent message IDs.

9. In the app, display a chronological daily timeline and allow search/filtering.

10. Later, generate daily/weekly summaries, routine patterns, class-attendance summaries, or reflections from the stored records.

11. Keep AI interpretations separate from the original entries and allow correction/deletion.

Photos should be stored with a clear path, access control, and backup policy. Do not make face recognition or identify other people by default.

### Workflow 8 — Fitness tracking through a separate bot

**Example:** “Pull-ups: 3 sets, 8, 7, 6 reps.” Or “Bench press, 40 kg, 3 sets of 10.”

1. I send a workout message to a dedicated bot or use a structured app form.

2. Parse exercise, sets, reps, weight, unit, and time.

3. Ask for missing essential values only when needed; never invent a weight or number of reps.

4. Show the parsed workout for confirmation when ambiguous.

5. Save each set as structured records and deduplicate Telegram retries.

6. Link the workout to the date and optionally the daily timeline.

7. Display workout history, exercise-specific progression, total reps/volume where appropriate, and personal records.

8. Support edits and corrections without losing an audit trail.

9. Keep fitness analytics separate from unsupported medical or health claims.

### Workflow 9 — Google Classroom and academic sync

1. I explicitly connect Google Classroom through authorised OAuth.

2. Explain the data requested and allow disconnect/revoke.

3. Import available courses, assignments, due dates, announcements, and submission status where API permissions permit.

4. Keep provider IDs so repeated syncs update existing records instead of duplicating them.

5. Display last-sync time and any errors.

6. Clearly distinguish provider-confirmed status from my manual status.

7. Keep grades and private academic information local unless the integration necessarily retrieves them.

8. If an action such as submitting work is not supported, provide a link/instruction rather than claiming it was submitted.

### Workflow 10 — Goals, recurring habits, and daily intentions

1. I create longer-term goals and daily intentions.

2. Cortex can suggest milestones, recurring actions, and tasks based on the goal.

3. Recommendations remain proposals until accepted, especially when they add calendar commitments.

4. Daily goals are small, visible, and editable; they do not automatically become overdue penalties.

5. Track completion, streaks, and progress transparently. Allow missed days and archived habits without falsifying history.

6. Use actual available time and deadlines when suggesting daily goals.

7. At weekly review, show progress, unfinished items, bottlenecks, and a proposed reset.

### Workflow 11 — AI “What should I do next?”

At any point, Cortex should be able to answer:

- What is my next class or fixed event?

- How much usable time do I have before it?

- Which task is most useful to do in that interval?

- Is the task a prerequisite for a deadline or project?

- Which notes or sources should I open?

- What is the smallest meaningful next action?

- Why is this recommended, and what would be deprioritised if I choose it?

The answer should include a concrete action, estimated duration, source links, and a short rationale. If required data is missing, say what is missing instead of making up a schedule.


## 5. Review and approval model

Keep these states distinct; do not use one generic “completed” flag for all processes.

### Knowledge review

- Not reviewed

- In review

- Reviewed

- Needs correction

- Excluded

- Superseded

### AI-generated content

- Draft

- Awaiting approval

- Approved

- Rejected

- Archived

### Tasks and recommendations

- Proposed

- Accepted

- In progress

- Blocked

- Completed

- Skipped

- Cancelled

### Learning evidence

- Not encountered

- Material available

- Reviewed

- Practised

- Assessed

- Mastery demonstrated

- Needs revision

A note can be reviewed while its concepts remain unmastered. A task can be complete without proving mastery. A flashcard can be approved while its answer still needs spaced-repetition review.


## 6. Recommended navigation and screens

Prefer a coherent workflow over adding more disconnected pages.

1. **Today**

   - Next class/event, today's timetable, deadlines, approved plan, quick capture, and “What should I do next?”

2. **Inbox / Review**

   - New notes, unclassified captures, graph suggestions, draft flashcards, and AI proposals.

3. **Second Brain**

   - Vault files, search, note detail, concepts, knowledge graph, citations, ingestion jobs, and index health.

4. **Academics**

   - Courses, timetable, assignments, exams, grades, syllabus, study plans, and Classroom sync.

5. **Projects & Goals**

   - Project overview, deliverables, dependencies, required skills, roadmap, tasks, and linked notes.

6. **Learning**

   - Learning paths, subject/domain gap analysis, reading plans, flashcards, practice, mock tests, and mastery evidence.

7. **Calendar & Tasks**

   - Fixed events, flexible tasks, time blocks, priorities, dependencies, and schedule adjustments.

8. **Daily Journal**

   - Timeline, entries, attachments, daily/weekly summaries, and search.

9. **Fitness**

   - Workout capture, exercise history, set-level records, and progress.

10. **Weekly Review**

    - Accomplishments, unfinished work, deadlines, learning progress, routine observations, and next week's proposed plan.

11. **Settings & Integrations**

    - Vault paths, local embedding model, optional LLM provider, Telegram bots, Google Classroom, backups, privacy, and sync health.

Reuse existing routes/components after an audit. Merge duplicate screens and avoid multiple competing versions of the same task, schedule, or knowledge record.



Implementation guidelines:

1. Keep core capture, local search, review, and basic planning functional without an external LLM.

2. Treat embeddings, graph indexes, and AI summaries as rebuildable derived data.

3. Use background jobs for ingestion, PDF extraction, embedding, graph updates, and sync tasks; expose progress and retry controls.

4. Use stable IDs and database constraints to prevent duplicates.

5. Make import/sync operations idempotent.

6. Add schema migrations and safe backup/restore procedures before significant database changes.

7. Separate provider interfaces from application logic so models can be switched without rewriting workflows.

8. Use Pydantic validation for incoming bot/integration data and API requests.

9. Validate and sanitise uploads; set file-size/type limits and safe storage paths.

10. Secure Telegram webhook/bot handling, verify sender identity, protect tokens, and never log secrets.

11. Store timestamps consistently and display them in the configured local timezone.

12. Use explicit provenance for AI output: source IDs, source versions, prompt/task type where useful, provider/model, and generation time.

13. Provide user-visible error states, retries, logs, and health checks.

14. Add automated tests for import deduplication, state transitions, timetable conflicts, task scheduling, review approvals, Telegram retries, and sync reconciliation.

15. Do not add a new service/database/agent framework without a demonstrated need. Prefer the simplest design that meets requirements.


## 8. Privacy, reliability, and data safety

- Keep the vault and daily logs under user control.

- Do not modify or delete original vault files during ingestion.

- Provide a clear setting for whether external AI providers can receive note content.

- Keep API keys and bot tokens out of source control and logs.

- Provide local backups and test restore, not just backup creation.

- Handle file renames and deletions conservatively; show the proposed effect before removing indexed data.

- Keep original daily-log text separate from AI summaries or inferred patterns.

- Provide export of user-created data in documented formats.

- Make Google Classroom and Telegram integrations optional and disconnectable.

- Require confirmation before bulk deletion, destructive migrations, or overwriting reviewed content.

- Do not infer sensitive facts from journal entries and surface them as certain conclusions.



Cortex should help answer three connected questions:

1. **What do I know?** — Find my notes, sources, concepts, reading history, and demonstrated skills.

2. **What should I do?** — Understand my deadlines, projects, goals, timetable, free time, and next best action.

3. **What is happening in my life?** — Capture daily events and fitness activity, then review useful patterns from my own records.

The complete loop is:

**Capture → Organise → Review → Connect → Identify gaps → Plan → Act → Record evidence → Reflect → Improve the next plan.**

The system should be useful without forcing every interaction through AI. AI should make the workflows smarter, while the underlying records, review controls, and user decisions remain reliable and understandable.


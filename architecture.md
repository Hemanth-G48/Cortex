# Architecture — Student Life OS (Cortex)

> Derived solely from [`project.md`](./project.md). It describes the system at the level that document supports; nothing here was checked against the code. Where a statement is an inference rather than something `project.md` states outright, it is marked *(inferred)*.

## 1. Overview

Cortex is a single-owner, local-first productivity app for students. It combines academics, habits, wellbeing, and knowledge management in one place, built around a **Second Brain** knowledge base.

Architectural characteristics stated in `project.md`:

| Characteristic | What it means |
|---|---|
| **Local-first** | Data lives on the owner's machine: a SQLite database and an on-disk knowledge vault. |
| **Offline-capable AI** | Embeddings are computed locally with `fastembed`; no GPU or external API is needed for search. |
| **Single owner** | One profile, no login. There is no authentication or multi-tenancy layer. |
| **Optional cloud** | LLM providers, Google Classroom, and Gmail are opt-in; the core app works without them. |

## 2. System Context

```mermaid
flowchart LR
    User([Student / owner])

    subgraph Local["Local machine"]
        FE["Frontend<br/>React 19 + TypeScript + Vite<br/>:5173"]
        BE["Backend<br/>FastAPI<br/>:8000"]
        DB[("SQLite<br/>via SQLAlchemy")]
        Vault[("second_brain/<br/>Knowledge base /<br/>Obsidian vault")]
        Emb["fastembed<br/>local embeddings<br/>+ vector search"]
    end

    subgraph Optional["Optional external services"]
        LLM["LLM providers<br/>Ollama · LM Studio · OpenAI ·<br/>Anthropic · Google"]
        Google["Google Classroom<br/>Gmail"]
    end

    User --> FE
    FE -- "/api (proxied)" --> BE
    BE --> DB
    BE --> Vault
    BE --> Emb
    BE -. optional .-> LLM
    BE -. optional .-> Google
```

Ollama and LM Studio are themselves local runtimes; they are grouped under "optional" because the app does not require any LLM provider.

## 3. Components

### 3.1 Frontend — `frontend/`

- **Stack:** React 19, TypeScript, Vite.
- **Runs on:** `http://localhost:5173` in development.
- **Backend access:** all API calls go to `/api`, which the frontend dev server proxies to the backend. The browser therefore talks to a single origin.
- **Responsibilities:** every user-facing surface — pages, dashboards, widgets, and global UI such as Quick Capture, the Command Palette, keyboard shortcuts, and the notification center.

### 3.2 Backend — `backend/`

- **Stack:** FastAPI, SQLAlchemy, SQLite, Pydantic.
- **Runs on:** port `8000`.
- **Internal layering** (the four sub-packages named in `project.md`):

| Layer | Role *(inferred from conventional FastAPI usage)* |
|---|---|
| `routers` | HTTP endpoints; one group per feature area. |
| `services` | Business logic and background work (ingestion, embedding, graph building, health audits, integrations). |
| `models` | SQLAlchemy ORM models persisted to SQLite. |
| `schemas` | Pydantic request/response models that validate the API boundary. |

Request flow *(inferred)*: `router → schema validation → service → model / SQLite → schema → response`.

### 3.3 Persistence

Two stores, both local:

1. **SQLite** (through SQLAlchemy) — structured application data: courses, assignments, tasks, habits, goals, pomodoro sessions, mood/sleep logs, journal entries, RPG state, settings, the profile, and the knowledge base's index data.
2. **`second_brain/`** — the knowledge base as files on disk, usable as an Obsidian vault. Markdown notes, PDFs, and course documents live here and are the source material for ingestion.

### 3.4 AI and knowledge layer

- **Embeddings:** `fastembed`, run locally and offline.
- **Retrieval:** semantic (vector) search over all ingested material.
- **Generation (optional):** any OpenAI-compatible LLM provider — Ollama, LM Studio, OpenAI, Anthropic, or Google. The provider is configurable, and AI Chat streams its responses.

Search depends only on the local embedding path. Generative features (AI Chat, AI Tutor, study guides, flashcard generation) depend on a configured LLM provider *(inferred)*.

### 3.5 Supporting directories

- **`scripts/`** — helper scripts.
- **`start.sh`** — one-command dev startup: `./start.sh --install` installs dependencies and starts both processes; `./start.sh` starts them only.

## 4. Second Brain Pipeline

The knowledge base is the architectural centre of the app. `project.md` describes six capability groups, which form a pipeline:

```mermaid
flowchart TD
    Src["Sources<br/>Markdown · PDFs · course documents"]
    Ing["Ingestion<br/>folder watcher · ingest jobs ·<br/>re-indexing · backups"]
    Emb["Embedding<br/>fastembed (offline)"]
    Search["Search<br/>semantic / vector"]
    Graph["Knowledge Graph<br/>concepts · links · mindmaps ·<br/>related ideas"]
    Org["Organization<br/>tags · metadata · subjects/domains/folders ·<br/>categorization · de-duplication ·<br/>citations · sources · papers · triage"]
    Study["Study Tools<br/>AI tutoring · study guides · practice ·<br/>flashcard generation · reflections ·<br/>weekly review · mastery & focus tracking"]
    Maint["Maintenance<br/>health audits · quality checks · gap analysis ·<br/>recommendations · forecasts · observability ·<br/>Obsidian vault integration"]

    Src --> Ing --> Emb --> Search
    Ing --> Org
    Ing --> Graph
    Search --> Study
    Graph --> Study
    Org --> Study
    Maint -. audits .-> Ing
    Maint -. audits .-> Org
    Maint -. audits .-> Graph
```

The ordering of the stages is *(inferred)*; `project.md` lists the capabilities but not their dependencies.

- **Ingestion** is file-driven: a folder watcher notices new or changed material, ingest jobs process it, and re-indexing and backups keep the index recoverable.
- **Search** runs fully offline on local embeddings.
- **Maintenance** is a cross-cutting concern that inspects the other stages rather than a step in the main flow.

For the Second Brain as implemented (rather than as `project.md` describes it), see [`docs/second-brain/`](./docs/second-brain/): an evidence-based audit, the target architecture, the roadmap and the decision records.

## 5. Feature Domains

Each domain below is a slice through the whole stack: frontend pages, backend routers and services, and stored data.

| Domain | Capabilities |
|---|---|
| **Daily Workflows** | Today hub (schedule, deadlines, quick actions); Weekly Review / Weekly Reset; Learning Path Planner; automation Workflows; Brain Dump; Quick Capture & Command Palette |
| **Academics** | Courses & Timetable; Assignments, Exams, Grades; Subjects & Curriculum (incl. syllabus import); Study Plans & Quizzes; Flashcards (spaced repetition); Reading & Book Gaps; Analytics; AI Tutor, Practice, Mock Exams, Interview Prep, Skills; Note Quality; Google Classroom sync & Gmail widget |
| **Second Brain** | Ingestion; Search; Knowledge Graph; Organization; Study Tools; Maintenance (see §4) |
| **Productivity** | Tasks (incl. Eisenhower matrix); Schedule & Calendar; Habits (stats, streaks, reports, logs, archives); Goals; Pomodoro (history, settings); Notifications |
| **Wellness** | Fitness Hub & Fitness; Mood & Sleep; Journal; Life Areas |
| **Projects & RPG** | Projects; Quests; RPG System (character, XP/levels, quest centre, rewards, leaderboard, gamified habit tracker, RPG dashboard) |
| **Life Planner & Vault Dashboards** | Life Planner dashboard; Vault dashboards (habit reports, goal setting, grid design, database views) |
| **System** | AI Chat (streaming, configurable provider); Settings & Admin (app settings, profile setup, curriculum admin); Profile (single owner, no login) |

### Cross-domain links

Several features connect domains, and these are the main integration points:

- **Brain Dump / Quick Capture → Second Brain:** captured notes are filed into the vault.
- **Academics ↔ Second Brain:** course documents are ingested into the knowledge base; flashcards, study guides, practice, and tutoring are generated from it.
- **Habits ↔ RPG:** the gamified habit tracker ties habit activity to XP, levels, and rewards.
- **Projects ↔ Tasks ↔ Notes:** projects are managed alongside tasks and notes.
- **Weekly Review:** appears both as a daily-workflow ritual and as a Second Brain study tool.
- **Today / Life Planner dashboards:** aggregate schedule, deadlines, habits, and goals from other domains.

## 6. External Integrations

All are optional, and the app runs without them.

| Integration | Purpose |
|---|---|
| **LLM providers** (Ollama, LM Studio, OpenAI, Anthropic, Google) | Generative features through an OpenAI-compatible interface |
| **Google Classroom** | Sync of course data |
| **Gmail** | Gmail widget |
| **Obsidian** | The `second_brain/` directory doubles as an Obsidian vault |

## 7. Runtime and Deployment

- **Topology:** two local processes started by `start.sh` — backend on `:8000`, frontend on `:5173`.
- **Entry point:** the user opens `http://localhost:5173`; the frontend proxies `/api` to the backend.
- **Deployment model:** a development / self-hosted setup on a single machine. `project.md` describes no production build, containerization, or hosted deployment.

## 8. Security and Privacy Posture

- **No authentication.** The single-owner profile needs no login, so the app trusts whoever can reach it. This suits `localhost` use; exposing either port to a network would expose all data *(inferred)*.
- **Data stays local by default.** The database, vault, and embeddings are all on the machine.
- **Data leaves the machine only through optional integrations:** a cloud LLM provider (OpenAI, Anthropic, Google) receives the content sent to it, and Google Classroom / Gmail involve Google account access *(inferred)*. Choosing Ollama or LM Studio keeps generation local as well.

## 9. Repository Layout

```
productivity_app/
├── backend/          # FastAPI app (routers, services, models, schemas)
├── frontend/         # React 19 + TS + Vite app
├── second_brain/     # Knowledge base / Obsidian vault
├── scripts/          # Helper scripts
└── start.sh          # One-command dev startup
```

## 10. Not Covered by `project.md`

The source document does not specify the following, so this document does not either:

- Database schema, migrations, and where vector embeddings are stored
- API route structure and versioning
- Frontend state management, routing, and styling approach
- How background jobs (folder watcher, ingest jobs) are scheduled and run
- Testing strategy, CI, and build/production deployment
- Configuration and secrets handling for LLM providers and Google integrations

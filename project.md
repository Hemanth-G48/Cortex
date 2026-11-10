# Student Life OS (Cortex)

A productivity app that helps students manage academics, habits, wellbeing, and knowledge in one place.
FastAPI backend + React/TypeScript frontend, built around a local-first **Second Brain** knowledge base.

## Tech Stack

- **Backend:** FastAPI, SQLAlchemy, SQLite, Pydantic
- **Frontend:** React 19, TypeScript, Vite
- **AI / Knowledge:** local `fastembed` embeddings (offline, no GPU/API needed), vector search; optional OpenAI-compatible LLM providers (Ollama, LM Studio, OpenAI, Anthropic, Google)

## Features

### Daily Workflows
- **Today** — daily hub: schedule, deadlines, and quick actions
- **Weekly Review / Weekly Reset** — reflection, cleanup, and planning rituals
- **Learning Path Planner** — plan and track learning paths
- **Workflows** — automation workflows
- **Brain Dump** — quick capture that files notes into the vault
- **Quick Capture & Command Palette** — global capture, search, and keyboard shortcuts

### Academics
- **Courses & Timetable** — courses, schedules, course/domain/unit detail views
- **Assignments, Exams, Grades** — deadlines, exams, and grade tracking
- **Subjects & Curriculum** — browse curriculum, import syllabus
- **Study Plans & Quizzes** — structured study planning and self-testing
- **Flashcards** — spaced-repetition review queue
- **Reading & Book Gaps** — book tracker and gap analysis of reading coverage
- **Analytics** — study performance and progress dashboards
- **AI Tutor, Practice, Mock Exams, Interview Prep, Skills** — study aids
- **Note Quality** — review and improve note quality
- **Google Classroom sync & Gmail widget** (optional integrations)

### Second Brain (Knowledge Base)
- **Ingestion** — drop in Markdown notes, PDFs, and course documents; folder watcher, ingest jobs, re-indexing, backups
- **Search** — offline embeddings + semantic (vector) search over all your material
- **Knowledge Graph** — concepts, links, mindmaps, and related-idea navigation
- **Organization** — tags, metadata, subjects/domains/folders, categorization, de-duplication, citations, sources, papers, triage
- **Study Tools** — AI tutoring, study guides, practice, flashcards generation, reflections, weekly review, mastery & focus tracking
- **Maintenance** — health audits, quality checks, gap analysis, recommendations, forecasts, observability, Obsidian vault integration

### Productivity
- **Tasks** — including Eisenhower matrix
- **Schedule & Calendar** — daily schedule and events
- **Habits** — habit tracking with stats, streaks, reports, logs, and archives
- **Goals** — goal setting and tracking
- **Pomodoro** — focus timer with session history and settings
- **Notifications** — in-app notification center

### Wellness
- **Fitness Hub & Fitness** — workout tracking and dashboard
- **Mood & Sleep** — mood and sleep tracking
- **Journal** — journaling
- **Life Areas** — balance across life areas

### Projects & RPG
- **Projects** — manage projects alongside tasks and notes
- **Quests** — quests and missions
- **RPG System** — character, XP/levels, quest centre, rewards, leaderboard, gamified habit tracker, RPG dashboard

### Life Planner & Vault Dashboards
- **Life Planner dashboard** — combined planning view
- **Vault dashboards** — habit reports, goal setting, grid design, database views

### System
- **AI Chat** — in-app assistant (streaming, configurable provider)
- **Settings & Admin** — app settings, profile setup, curriculum admin
- **Profile** — single-owner profile (no login needed)

## Getting Started

```bash
./start.sh --install   # install deps and start backend (:8000) + frontend (:5173)
./start.sh             # start only (if already installed)
```

Open <http://localhost:5173>. The frontend proxies `/api` to the backend.

## Project Structure

```
productivity_app/
├── backend/          # FastAPI app (routers, services, models, schemas)
├── frontend/         # React 19 + TS + Vite app
├── second_brain/     # Knowledge base / Obsidian vault
├── scripts/          # Helper scripts
└── start.sh          # One-command dev startup
```

# Second Brain — Design Document

**Date:** 2026-10-14
**Status:** Draft (pending builder check)

---

## Intent

A second brain system that helps integrate knowledge and daily life more deeply. The user wants a dashboard-first tool that consolidates scattered deadlines and goals, learns their pace and patterns, and helps them decide what to do each day. The system has two zones: subject knowledge and daily log knowledge.

---

## Goals

- **Dashboard-first experience** — open it when deciding what to do, get an immediate answer
- **Consolidate deadlines and goals** — user inputs them manually; no external gathering needed
- **Smart task suggestions** — what to study, when, for how long, based on pace and existing knowledge
- **Automatic daily log** — Telegram bot captures messages, photos, videos; AI processes them into a structured daily log analyzing timings and context
- **Two distinct zones** — subject knowledge and daily log knowledge, both part of the second brain
- **Connections & discovery in the vault** — knowledge graph, semantic search, related notes for the daily log side
- **Opt-in export** — Anki and Markdown export, user decides what leaves the system

---

## Non-Goals

- **Calendar integration** — explicitly out of scope
- **Proactive notifications** — no push alerts; pull-based dashboard only
- **Mixed subject + daily log notes** — the two zones stay separate
- **Image/video understanding** — photos and videos are stored as memory artifacts only (photo of the day), not analyzed by AI
- **External deadline gathering** — no integration with email, Google Classrooms, or WhatsApp for pulling deadlines; user inputs them manually

---

## Anti-Goals

- **Manual journaling** — the daily log is fully automated via Telegram bot + AI
- **Generic task management** — not a generic to-do list; must know pace, schedule, and real life
- **Forced exports** — nothing leaves the system without explicit user action
- **AI analysis of photos/videos** — visual content is stored as-is, not processed

---

## Architecture Overview

### Zone 1: Subject Knowledge

Notes, flashcards, and study material — **created and edited in-app**. The user's primary reference for learning content. Exportable to Anki (opt-in, user decides what gets exported).

### Zone 2: Daily Log Knowledge (The Vault)

The life stream — Telegram-captured messages, photos, and videos. From this zone, the system learns:
- The user's studying pace (both self-reported and inferred from logs)
- Patterns in their daily life
- Goals and deadlines (user-inputted)

Photos and videos are stored as memory artifacts only — "photo of the day" — not analyzed by AI.

This zone also contains:
- Knowledge graph visualization (text-based)
- Semantic search (meaning-based, not just keywords)
- "Related notes" suggestions

### Daily Log Automation

The daily log writes itself:
1. User forwards messages, photos, and videos to a Telegram bot throughout the day
2. An AI agent processes the messages — analyzing timings and context
3. Output: a structured daily log with insights about the user's day

No manual journaling required.

### Dashboard

The primary interface. Pull-based — the user checks it when deciding what to do. Shows:
1. **Upcoming deadlines** — manually inputted by the user
2. **Daily goals** — manually inputted by the user (both habits and outcomes)
3. **What to do** — smart suggestions based on pace, schedule, and what's already been covered

### Telegram Bot

The input mechanism for the daily log. Receives:
- Messages (processed by AI for the daily log)
- Photos (stored as memory artifacts)
- Videos (stored as memory artifacts)

---

## Key Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Zone 1 content creation | In-app editor | User creates notes/flashcards in the app |
| Zone 1 export | Opt-in to Anki/Markdown | User decides what leaves the system |
| Input method | Telegram bot | Clean API, supports messages/photos/videos |
| Daily log creation | Fully automated (AI agent processes Telegram messages) | Zero manual effort |
| Photo/video handling | Stored as memory artifacts only | No AI analysis of visual content |
| Interaction model | Pull-based dashboard | User checks when deciding; no push notifications |
| Pace learning | Self-reported + inferred from logs | Both methods combined |
| Zone separation | Subject + daily log | Two distinct knowledge types, both in second brain |
| Calendar integration | Out of scope | Not needed |
| External deadline gathering | Out of scope | User inputs deadlines/goals manually |
| Daily goals input | Manual (user tells the system) | User defines habits and outcomes |
| Knowledge graph | Text-based only | No image/video understanding |

---

## Constraints

- Daily log must be fully automated (Telegram bot + AI agent)
- Dashboard must consolidate manually-inputted deadlines/goals
- Smart suggestions must adapt to user's real pace and life
- Two zones must remain separate but both accessible
- No proactive notifications
- Photos/videos stored as-is, not analyzed

---

## Open Questions for Builder

1. What tech stack should be used for the dashboard (web, desktop, mobile)?
2. What's the data storage model for the two zones?
3. How should the knowledge graph be computed — on-demand or pre-computed?
4. What's the Telegram bot architecture — polling, webhook, or long-polling?
5. What AI model should process the Telegram messages into daily logs?

---

## Success Metrics

- User opens the dashboard daily
- Daily log captures are fully automated (zero manual effort)
- Smart suggestions align with what the user actually needs to do
- Deadlines and goals are consolidated in one place

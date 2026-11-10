# Cortex — Dashboard UI/UX Audit, Simplification & Repair

**Date:** 2026-10-17 · **Scope:** the dashboard at `/` (+ shared components it needed).
**Repo state:** working tree only — nothing committed (owner commits).
**Method:** live app on `:5173` (backend `:8010`), puppeteer-core harness,
DOM/API-level assertions, before/after screenshots and metrics.
**Companion docs:** `docs/CORTEX_AUDIT_REPORT.md` (full-app audit), `docs/CORTEX_REPAIR_CHECKLIST.md`.

---

## 1. Original dashboard findings (before)

13 cards over **3.1 viewport-heights**, ~9 dashboard API calls per load (incl. the heavy
`kb/graph` + `kb/stats`), with these problems observed in the running app:

| # | Finding |
|---|---|
| 1 | **Three task lists**: "Recent Tasks" table, "Quick Tasks" mini-list, and stat tile — same data, different formats, none sorted by urgency. |
| 2 | **Duplicate enrollment empty-states**: "Not enrolled yet" card *and* "Not enrolled in a program" curriculum section — different CTAs ("Enroll" vs "Complete profile"). |
| 3 | **Full 60-course catalog grid** on the dashboard (belongs on /courses). |
| 4 | **Full week calendar** — every day column empty. |
| 5 | **AI Insights** wall of ~700 chars of raw markdown (`###`, `**`) cached since **Aug 11** (2 months stale), duplicating the same stats shown elsewhere. |
| 6 | **Radar chart** with no legend/scale — decorative vault stats. |
| 7 | **Next up** empty-state card ("import a syllabus…") taking prime space. |
| 8 | **Empty wrapper section** (rendered as blank space) where TodayCaptures returned null — and TodayCaptures itself **never showed data** (root cause in §6.4). |
| 9 | 5 stat tiles (Courses 60 / Pending 13 / 10/55 / 5 / 28%) — numbers without actions. |
| 10 | Today's schedule data existed (`/api/dailyschedule`: 3 blocks) but the dashboard showed only a "0/3" progress bar with no items. |

**Metrics:** textLen 2460 · height 2817px (3.1 pages) · 13 cards · 82 requests (~40 `/api/*`).

## 2. Widgets and controls inspected

Every dashboard element was traced to its implementation and data source:
BrainDumpWidget, DayProgressWidget, TodayCaptures, NextUpCard, AiInsightsCard,
EnrollmentBadge, CurriculumSection, RemindersList ("No reminders yet" → 3 seeded
reminders), MiniTodoList, AcademicCalendar, StudentRadarChart, stat tiles, courses
grid, recent-tasks table, both FABs, the Ctrl+K/Ctrl+Shift+A/Ctrl+Shift+K shortcuts,
and the shared Header/Sidebar shell.

## 3. Dashboard UI variants discovered + consolidation

Investigated what the app offers as "multiple dashboard UIs":

- **Theme switcher (9 themes)** — a **global appearance** feature applied app-wide
  (and several themes are leveraged per-page, e.g. the vault pages set their own
  `data-theme`). **Preserved untouched**, per the requirement to keep global/theme settings.
- **Vault Dashboard (`/vault`)** — a **separate, fully-built management console**
  (vault-styled tasks/habits/projects cockpit, Phase 48+). It is reached only via the
  sidebar, is not a runtime "choice" competing with `/`, and removing it would delete
  an entire feature — so it is **kept**, deliberately, as a distinct page.
- **Dashboard-layout selector (removed)** — the actual layout-variant machinery:
  - `/grid-design` page ("Dashboard Grid Columns", 1–4 columns),
  - the "▦ Change Grid (N)" control on the Vault dashboard,
  - `utils/vaultGrid.ts` (localStorage `vault-cols`),
  - sidebar entry "Grid Design" and two cross-links from the Fitness Hub
    ("Habit Grid Design" → the same page).
  The setting was consumed **in exactly one place** (`.vault-grid-fixed`, the Vault
  dashboard's main row) while its page claimed "applied across the app". **Removed
  entirely**: the Vault grid keeps its default 3 columns via the existing CSS
  fallback (`var(--vault-cols, 3)`), verified live (`gridTemplateColumns: 480px 480px 480px`).

Result: **one coherent default dashboard** at `/`; no layout-variant UI anywhere in the nav.

## 4. Final dashboard structure (and why)

```
1. Welcome card      — greeting + full date; live chips (overdue / due today /
                       past-due assignments / upcoming deadlines); primary action
                       [Open today's plan →] + quick links (Tasks · Assignments · Vault search)
2. Today's priorities — overdue + due-today tasks (top 6, priority then date-sorted),
                       inline checkbox complete, per-row due chips, "N open → manage"
3. Today's schedule   — today's planned blocks (time + activity + category + done strike,
                       "next" badge for the next upcoming block), "0 / 3 done",
                       [Open day planner →]
4. Deadlines          — upcoming assignments/exams (date-sorted, capped 6) or an honest
                       empty state + a "45 assignments still open past due" review row;
                       links to /assignments and /exams
5. Brain dump         — the existing autosaving capture card
6. Optional blocks    — Captured today (only when non-empty), Next up (only when a
                       recommendation exists), Enrollment, Reminders
```

**Reasoning:** the dashboard now answers "what should I do next?" from real data and
links out for management; everything else moved to (or already lived on) its dedicated
page. The FABs keep the two global actions (capture, chat) reachable from everywhere.

**Metrics after:** textLen ~1400 · height 1399px (**1.6 pages** — 48% shorter) ·
8 cards; dashboard-attributable API calls cut from ~9 to 4 (dropped: courses,
goals, `kb/graph`, `kb/stats`, `kb/today/overview`; added: `/api/dailyschedule`).

## 5. Floating action buttons — findings and decisions

| Button | Purpose (verified) | Decision |
|---|---|---|
| 🤖 `.ai-chat-fab` | Opens the Shiori chat panel (Ctrl+K toggles). Live-tested earlier in this engagement: message → real provider reply, history persists. | **Keep.** |
| ➕ `.fab` | Quick capture (Ctrl+Shift+A) → creates an assignment due today. | **Keep.** |

Both were re-tested this pass (open/close, keyboard) — still working, no overlap
(fixed in the earlier audit), no console errors. No changes needed.

## 6. Bugs discovered & root causes (fixed)

1. **`BrainDumpWidget` never rendered saved content in dev** — cleanup effect set
   `isMountedRef.current = false` but nothing set it back `true` on mount; under
   React StrictMode's dev double-mount the async load resolved against a
   permanently-false guard. (Observable in the user's normal `start.sh` dev setup:
   textarea empty while `GET /api/braindumps` had content.) **Fix:** reset the ref at
   effect start. Verified: textarea now shows the saved dump, status "✅ Synced".
2. **`TodayCaptures` same guard bug** — its data was silently discarded, which is why
   the "Captured today" area never appeared (the old dashboard even reserved an empty
   wrapper for it). Same fix; it now renders real content (today: the 3 schedule blocks).
3. **Mobile horizontal overflow (dashboard at 390px): 66px.** Flex/grid items default
   to `min-width: auto`, so nowrap chips/rows pushed `.main-content` and its children
   past the viewport (bisected empirically: grid items −31px, rest −35px; broad
   `min-width: 0` → exactly 390px, zero offenders). **Fix:** `min-width: 0` on the
   shared `.main-content` (safe, shrink-only) + scoped `@media (max-width: 768px)`
   `.dash-page * { min-width: 0 }`. Verified: `overflowX: 0` at 390×844.
4. **Layout-variant leftovers** (see §3) — removed.

Also verified-honest, not bugs: deadlines/exams genuinely have no upcoming dates
(real data is from a past semester), so the dashboard shows the true "no upcoming
deadlines" state + the past-due count instead of inventing content; reminders are
all dated 2026-08-16 (past) and render as such.

## 7. Files changed

| File | Change |
|---|---|
| `pages/Dashboard.tsx` | Rewritten: welcome/priorities/schedule/deadlines/brain-dump + optional blocks; local-timezone dates; error + retry; skeleton loading. |
| `components/kb/NextUpCard.tsx` | New `hideWhenEmpty` prop (dashboard hides the card when there's no recommendation); behaviour elsewhere unchanged. |
| `components/BrainDumpWidget.tsx` | StrictMode mount-guard fix (§6.1). |
| `components/kb/TodayCaptures.tsx` | StrictMode mount-guard fix (§6.2). |
| `pages/VaultDashboard.tsx` | Removed "Change Grid" control + grid-column state; grid is fixed 3-col via CSS default. |
| `components/widgets/NavLinks.tsx` | Removed "Grid Design" nav entry. |
| `components/fitnesshub/FhNavigation.tsx`, `FhQuickActions.tsx` | Removed the two stale "Habit Grid Design" links to the deleted page. |
| `App.tsx` | Removed `/grid-design` route + lazy import. |
| `pages/GridDesign.tsx`, `utils/vaultGrid.ts` | **Deleted** (the layout-variant selector; used everywhere else: nowhere). |
| `styles/theme.css` | `.main-content { min-width: 0 }`; `.dash-*` row/head/chip styles; scoped mobile min-width reset. |

Components **removed from the dashboard but kept in the library** (still functional,
no dead code deleted): `AiInsightsCard`, `DayProgressWidget`, `AcademicCalendar`,
`CurriculumSection`, `MiniTodoList` (still used by `/tasks`), `StudentRadarChart`.

## 8. Tests executed (all against the running app)

| Test | Result |
|---|---|
| `npm run build` (tsc + vite) | ✅ passes after every batch. |
| `npm run test` (vitest) | 139 passed / 25 failed — **identical to the pre-dashboard baseline** (pre-existing failures, none introduced). |
| `audit-harness/t-dash-after.mjs` — 18 checks: structure, welcome chips, disposable-task create → priorities render → inline complete (API-verified) → delete, schedule rows + done count, deadlines empty-state count matches API (45), brain-dump content match, enrollment/reminders, both FABs, reload ×2 (no duplicate sections, clean console/network), mobile 390px, `/vault` + `/fitness-hub` regressions | ✅ **18/18 passed** |
| Diag probes: StrictMode/content forensics; mobile overflow bisect | ✅ used to root-cause §6.1–6.3 |
| Screenshots | `audit-harness/evidence/dash/before-*.png`, `after-full.png`, `after-scroll-*.png`, `after-mobile.png` |

## 9. Remaining issues / not verified in this pass

- **Empty-data states** on priorities (`Nothing overdue or due today…`) were not
  exercised with a genuinely empty dataset (real data always has overdue items);
  the code path exists but is untested live.
- The **"next" schedule badge** was not exercised (all of today's blocks are already
  in the past at test time); logic is simple string comparison.
- **Dashboard error state** (backend down → banner + Retry) not re-run this pass
  (pattern unchanged from the audited baseline).
- `/vault` remains a **second, vault-styled console page**. If you want it unified
  into the main design language (or removed), that's a bigger product decision —
  say the word.
- `/grid-design` bookmarks now render an empty shell (the app has no catch-all 404 —
  pre-existing behavior for any unknown route).
- Sidebar widgets (6) + ThemeSwitcher unchanged; flagged previously as an owner-review
  item.

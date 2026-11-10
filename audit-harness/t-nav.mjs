// Route sweep: visit every registered route, record render state, console errors,
// failed requests, and any crash fallback. Batches via argv: start:end.
// NOTE: page.evaluate is the puppeteer page-context API (false-positive scan note).
import { launch, goto, sleep, shot, appendJsonl, EVIDENCE } from './lib.mjs';
import fs from 'node:fs';
import path from 'node:path';

const ROUTES = [
  '/', '/today', '/weekly-review', '/learning-planner', '/workflows',
  '/courses', '/tasks', '/schedule', '/assignments', '/exams',
  '/grades', '/flashcards', '/study-plans', '/quiz', '/import',
  '/analytics', '/settings', '/goals', '/notes', '/habits',
  '/pomodoro', '/fitness', '/journal', '/quests', '/projects',
  '/life-areas', '/character', '/rewards', '/missions', '/rpg-dashboard',
  '/vault', '/vault-database', '/habit-report', '/life-planner', '/quest-centre',
  '/habit-tracker', '/fitness-hub', '/reading', '/book-gaps', '/knowledge-base',
  '/knowledge-graph', '/vault-search', '/kb-insights', '/gap-analysis', '/tutor',
  '/practice', '/mocks', '/interview', '/skills', '/flashcard-review',
  '/leaderboard', '/quality', '/browse', '/subjects', '/admin', '/complete-profile',
];

const [startS, endS] = (process.argv[2] || '0:' + ROUTES.length).split(':');
const start = Number(startS);
const end = Math.min(Number(endS), ROUTES.length);
const only = process.argv[3] || null; // optional single route override

const { browser, page, diag } = await launch();
const results = [];

const targets = only ? [only] : ROUTES.slice(start, end);
let i = 0;
for (const route of targets) {
  i += 1;
  const c0 = diag.console.length;
  const p0 = diag.pageErrors.length;
  const f0 = diag.failedRequests.length;
  const b0 = diag.badResponses.length;
  let state = {};
  const t0 = Date.now();
  try {
    await goto(page, 'http://localhost:5173' + route, 2600);
    state = await page.evaluate(() => {
      const main = document.querySelector('main') || document.body;
      const text = (main.innerText || '').replace(/\s+/g, ' ').trim();
      const h = [...main.querySelectorAll('h1,h2')].map((x) => x.textContent.trim()).slice(0, 8);
      const crash = !!document.querySelector('[data-testid="route-error-boundary"]');
      const spinner = !!document.querySelector('.page-loader, .spinner, [class*="loading"]');
      const notMigrated = /not migrated|placeholder page|TODO/i.test(text.slice(0, 4000));
      const cards = main.querySelectorAll('.card, [class*="card"]').length;
      return {
        title: document.title,
        h,
        textLen: text.length,
        textHead: text.slice(0, 300),
        crash,
        spinner,
        notMigrated,
        cards,
        h1Count: main.querySelectorAll('h1').length,
      };
    });
  } catch (e) {
    state = { gotoError: String(e).slice(0, 300) };
  }
  const row = {
    route,
    ms: Date.now() - t0,
    ...state,
    consoleErrors: diag.console.slice(c0).filter((c) => c.type === 'error'),
    consoleWarnings: diag.console.slice(c0).filter((c) => c.type === 'warning').slice(0, 8),
    pageErrors: diag.pageErrors.slice(p0),
    failedRequests: diag.failedRequests.slice(f0),
    badResponses: diag.badResponses.slice(b0),
  };
  results.push(row);
  appendJsonl('nav-sweep.jsonl', row);
  const flag = row.crash || row.gotoError ? 'CRASH' : row.pageErrors?.length ? 'PAGEERR' : row.badResponses?.length ? 'BADRESP' : row.consoleErrors?.length ? 'CONSOLE' : 'ok';
  console.log(`[${i}/${targets.length}] ${route} -> ${flag} (${row.ms}ms, text ${row.textLen ?? '?'}, cards ${row.cards ?? '?'})`);
  if (flag !== 'ok') {
    console.log('   h:', JSON.stringify(row.h));
    if (row.crash) console.log('   CRASH FALLBACK RENDERED');
    for (const e of (row.pageErrors || []).slice(0, 2)) console.log('   PE:', e.text.slice(0, 200));
    for (const e of (row.consoleErrors || []).slice(0, 3)) console.log('   CE:', e.text.slice(0, 200));
    for (const e of (row.badResponses || []).slice(0, 5)) console.log('   BR:', e.status, e.url.slice(0, 140));
    for (const e of (row.failedRequests || []).slice(0, 3)) console.log('   FR:', e.error, e.url.slice(0, 140));
  }
}

// summary table
const summary = results.map((r) => ({ route: r.route, crash: !!r.crash, pe: r.pageErrors?.length || 0, ce: r.consoleErrors?.length || 0, br: r.badResponses?.length || 0, cards: r.cards, textLen: r.textLen }));
fs.writeFileSync(path.join(EVIDENCE, `nav-summary-${start}-${end}.json`), JSON.stringify(summary, null, 2));
console.log('SUMMARY:', JSON.stringify(summary));
await browser.close();
console.log('DONE');

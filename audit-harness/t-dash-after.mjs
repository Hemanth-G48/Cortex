// Dashboard-after verification: screenshots, inventory, interaction tests,
// metrics comparison vs the "before" run, mobile viewport, refresh stability,
// and shared-shell regression checks (vault page, fitness hub, nav).
// NOTE: page.evaluate is the puppeteer page-context API (false-positive scan note).
import { launch, goto, sleep, shot, fullShot, appendJsonl, EVIDENCE } from './lib.mjs';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.join(EVIDENCE, 'dash');
fs.mkdirSync(dir, { recursive: true });
const AFTER = 'dash-after.jsonl';
const stamp = Date.now();
const TASK_TITLE = `AUDIT-dash verify ${stamp}`;

let pass = 0; let fail = 0;
const record = (id, name, ok, detail) => {
  if (ok) pass += 1; else fail += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${name} — ${detail}`);
  appendJsonl(AFTER, { id, name, ok, detail: String(detail), ts: new Date().toISOString() });
};

async function api(method, p, body) {
  const res = await fetch(`http://localhost:8010${p}`, {
    method, headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text.slice(0, 300); }
  return { status: res.status, body: json };
}

const { browser, page, diag } = await launch({ viewport: { width: 1440, height: 900 } });
const apiCalls = [];
page.on('request', (r) => { if (r.url().includes('/api/')) apiCalls.push(r.url().replace(/^https?:\/\/[^/]+/, '')); });

try {
  // ── create disposable task (due today → appears in Today's priorities) ──
  const todayIso = new Date().toLocaleDateString('sv-SE');
  const created = await api('POST', '/api/tasks', {
    title: TASK_TITLE, priority_tag: 'High', status: 'Not started', user_id: 1, due_date: todayIso,
  });
  const taskId = created.body?.id;
  record('T0', 'disposable task created (due today)', created.status === 200 && !!taskId, `id=${taskId}`);

  // ── load dashboard ──
  apiCalls.length = 0;
  await goto(page, 'http://localhost:5173/', 3500);
  await sleep(2000);
  await fullShot(page, 'dash/after-full.png');
  for (const [i, frac] of [0, 0.5, 1].entries()) {
    await page.evaluate((f) => window.scrollTo(0, (document.documentElement.scrollHeight - window.innerHeight) * f), frac);
    await sleep(500);
    await shot(page, `dash/after-scroll-${i}.png`);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(300);

  const inv = await page.evaluate(() => {
    const main = document.querySelector('main') || document.body;
    return {
      textLen: main.innerText.length,
      scrollHeight: document.documentElement.scrollHeight,
      viewport: window.innerHeight,
      cards: main.querySelectorAll('.card, [class*="card"]').length,
      h2: [...main.querySelectorAll('h2')].map((h) => h.innerText.trim()),
      hasGridDesign: main.innerText.includes('Grid Design'),
    };
  });
  record('T1', 'dashboard structure (h2 sections)', inv.h2.length > 0 && inv.h2.length <= 6, JSON.stringify(inv.h2));
  fs.writeFileSync(path.join(dir, 'after-metrics.json'), JSON.stringify({ ...inv, apiCalls: [...new Set(apiCalls)].slice(0, 60) }, null, 1));
  console.log(`metrics: textLen=${inv.textLen} scrollHeight=${inv.scrollHeight} (${(inv.scrollHeight / inv.viewport).toFixed(1)} pages) cards=${inv.cards}`);
  console.log('unique API endpoints this load:', JSON.stringify([...new Set(apiCalls)]));

  // ── T2 welcome card ──
  const welcome = await page.evaluate(() => {
    const main = document.querySelector('main');
    return { text: main.innerText.slice(0, 400).replace(/\s+/g, ' ') };
  });
  record('T2', 'welcome shows greeting + date', /Good (morning|afternoon|evening),/.test(welcome.text), welcome.text.slice(0, 120));
  const chipTexts = await page.evaluate(() => [...document.querySelectorAll('.dash-chip')].slice(0, 6).map((c) => c.innerText));
  record('T3', 'summary chips render real counts', chipTexts.some((c) => /overdue|past due|upcoming|due today/.test(c)), JSON.stringify(chipTexts.slice(0, 5)));

  // ── T4 priorities: disposable task visible + completes ──
  const inPriorities = await page.evaluate((t) => {
    const rows = [...document.querySelectorAll('.dash-row')];
    const row = rows.find((r) => r.textContent.includes(t));
    if (!row) return { found: false };
    const titleLink = row.querySelector('a.dash-row-title');
    return { found: true, linkHref: titleLink?.getAttribute('href') ?? null };
  }, TASK_TITLE);
  record('T4', 'disposable task appears in priorities w/ link', inPriorities.found && inPriorities.linkHref === '/tasks', JSON.stringify(inPriorities));

  const clicked = await page.evaluate((t) => {
    const row = [...document.querySelectorAll('.dash-row')].find((r) => r.textContent.includes(t));
    if (!row) return false;
    row.querySelector('input[type="checkbox"]')?.click();
    return true;
  }, TASK_TITLE);
  let status = 'not-checked';
  for (let i = 0; i < 8 && status !== 'Completed'; i += 1) {
    await sleep(600);
    const tl = await api('GET', '/api/tasks');
    status = (Array.isArray(tl.body) ? tl.body : []).find((x) => x.id === taskId)?.status ?? 'missing';
  }
  record('T5', 'inline checkbox completes the task (persisted)', clicked && status === 'Completed', `clicked=${clicked} status=${status}`);

  // ── T6 schedule section ──
  const sched = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.page-section')];
    const s = cards.find((c) => c.querySelector('h2')?.innerText.includes("Today's schedule"));
    if (!s) return null;
    return { text: s.innerText.replace(/\s+/g, ' ').slice(0, 220), rows: s.querySelectorAll('.dash-row').length, link: s.querySelector('a')?.getAttribute('href') };
  });
  record('T6', 'schedule shows time+activity rows + done count + link', !!sched && sched.rows >= 1 && /\d+ \/ \d+ done/.test(sched.text) && sched.link === '/today', JSON.stringify(sched?.text?.slice(0, 150)));

  // ── T7 deadlines section ──
  const dl = await page.evaluate(() => {
    const s = [...document.querySelectorAll('.page-section')].find((c) => c.querySelector('h2')?.innerText.trim() === 'Deadlines');
    return s ? { text: s.innerText.replace(/\s+/g, ' ').slice(0, 200) } : null;
  });
  const allAssignments = await api('GET', '/api/assignments');
  const pastDue = (Array.isArray(allAssignments.body) ? allAssignments.body : []).filter((a) => a.status !== 'Completed' && a.due_date && a.due_date < todayIso).length;
  record('T7', 'deadlines honest empty state + past-due count matches API', !!dl && dl.text.includes('No upcoming deadlines') && dl.text.includes(`${pastDue} assignment`), `api pastDue=${pastDue}; "${dl?.text?.slice(0, 130)}"`);

  // ── T8 brain dump card ──
  const bd = await page.evaluate(() => {
    const ta = document.querySelector('textarea[placeholder="Dump your thoughts here…"]');
    return { present: !!ta, value: ta?.value ?? null };
  });
  const bdApi = await api('GET', '/api/braindumps');
  record('T8', 'brain dump renders with current vault content', bd.present && (bdApi.body?.content ?? '') === (bd.value ?? ''), `matches=${(bdApi.body?.content ?? '') === (bd.value ?? '')}`);

  // ── T9 enrollment + reminders ──
  const enr = await page.evaluate(() => document.querySelector('main').innerText.includes('Not enrolled yet'));
  const rem = await page.evaluate(() => {
    const s = [...document.querySelectorAll('.page-section')].find((c) => c.querySelector('h2')?.innerText.trim() === 'Reminders');
    return s ? s.innerText.replace(/\s+/g, ' ').slice(0, 120) : null;
  });
  record('T9', 'enrollment card + reminders render', enr && !!rem, `enr=${enr} rem="${rem?.slice(0, 80)}"`);

  // ── T10 FABs (both still work) ──
  await page.click('button.ai-chat-fab');
  await sleep(500);
  const chatOk = await page.evaluate(() => !!document.querySelector('button[aria-label="Close AI assistant"]'));
  await page.click('button[aria-label="Close AI assistant"]');
  await sleep(300);
  await page.keyboard.down('Control'); await page.keyboard.down('Shift'); await page.keyboard.press('a'); await page.keyboard.up('Shift'); await page.keyboard.up('Control');
  await sleep(400);
  const capOk = await page.evaluate(() => !!document.querySelector('.quick-capture'));
  await page.keyboard.press('Escape');
  await sleep(300);
  record('T10', 'both FABs still open/close', chatOk && capOk, `chat=${chatOk} capture=${capOk}`);

  // ── T11 refresh stability (2 reloads, no dup sections, clean console) ──
  diag.console.length = 0; diag.pageErrors.length = 0; diag.failedRequests.length = 0; diag.badResponses.length = 0;
  await page.reload({ waitUntil: 'domcontentloaded' }); await sleep(2600);
  await page.reload({ waitUntil: 'domcontentloaded' }); await sleep(2600);
  const dupCheck = await page.evaluate(() => {
    const h2s = [...document.querySelectorAll('main h2')].map((h) => h.innerText.trim());
    const prio = h2s.filter((h) => h === "Today's priorities").length;
    return { prio, total: h2s.length };
  });
  record('T11', 'reload x2: no duplicated sections', dupCheck.prio === 1, JSON.stringify(dupCheck));
  record('T12', 'reload x2: console/network clean', diag.pageErrors.length === 0 && diag.failedRequests.length === 0 && diag.badResponses.length === 0,
    `console=${diag.console.length} pageErrors=${diag.pageErrors.length} failed=${diag.failedRequests.length} bad=${diag.badResponses.length}`);

  // ── T13 mobile viewport ──
  await page.setViewport({ width: 390, height: 844 });
  await goto(page, 'http://localhost:5173/', 3000);
  await sleep(1500);
  const mobile = await page.evaluate(() => ({
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    hasPriorities: document.querySelector('main').innerText.includes("Today's priorities"),
    hasFab: !!document.querySelector('.fab') && !!document.querySelector('.ai-chat-fab'),
  }));
  await shot(page, 'dash/after-mobile.png');
  record('T13', 'mobile 390px: no horizontal overflow, sections intact', mobile.overflowX <= 2 && mobile.hasPriorities && mobile.hasFab, JSON.stringify(mobile));
  await page.setViewport({ width: 1440, height: 900 });

  // ── T14 shared-shell regressions ──
  diag.console.length = 0; diag.pageErrors.length = 0; diag.failedRequests.length = 0; diag.badResponses.length = 0;
  await goto(page, 'http://localhost:5173/vault', 3500);
  await sleep(1200);
  const vault = await page.evaluate(() => ({
    hasVault: document.body.innerText.includes('Vault Dashboard') || document.body.innerText.includes('Quick Actions'),
    hasGridCtl: document.body.innerText.includes('Change Grid'),
    gridCols: getComputedStyle(document.querySelector('.vault-grid.vault-grid-fixed') ?? document.body).gridTemplateColumns,
  }));
  record('T14', '/vault renders; Change Grid control gone; grid fixed at 3 cols',
    vault.hasVault && !vault.hasGridCtl && (vault.gridCols?.split(' ').length ?? 0) === 3, JSON.stringify(vault));

  await goto(page, 'http://localhost:5173/fitness-hub', 3000);
  await sleep(1000);
  const fh = await page.evaluate(() => !document.body.innerText.includes('Habit Grid Design') && document.body.innerText.length > 200);
  record('T15', '/fitness-hub renders, stale Grid Design link gone', fh, `ok=${fh}`);
  record('T16', 'shared routes: clean console', diag.pageErrors.length === 0 && diag.badResponses.length === 0,
    `pageErrors=${diag.pageErrors.length} bad=${diag.badResponses.length} failed=${diag.failedRequests.length}`);
  appendJsonl(AFTER, { id: 'DIAG', console: diag.console.slice(0, 30), pageErrors: diag.pageErrors.slice(0, 10), failedRequests: diag.failedRequests.slice(0, 20), badResponses: diag.badResponses.slice(0, 20), ts: new Date().toISOString() });

  // ── cleanup: delete disposable task ──
  const del = await api('DELETE', `/api/tasks/${taskId}`);
  record('T17', 'cleanup: disposable task deleted', del.status === 200, `status ${del.status}`);

  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
} finally {
  await browser.close();
}
process.exit(fail > 0 ? 1 : 0);

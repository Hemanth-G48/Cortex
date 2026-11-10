// Dashboard "before" evidence: full-page screenshot, scroll captures, DOM
// inventory of interactive elements, API-call profile, console diagnostics.
// Also captures the /vault dashboard for comparison.
import { launch, goto, sleep, shot, fullShot, EVIDENCE } from './lib.mjs';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.join(EVIDENCE, 'dash');
fs.mkdirSync(dir, { recursive: true });

const { browser, page, diag } = await launch({ viewport: { width: 1440, height: 900 } });
const apiCalls = [];
page.on('request', (r) => { if (r.url().includes('/api/')) apiCalls.push({ m: r.method(), u: r.url().replace(/^https?:\/\/[^/]+/, '').slice(0, 120), t: Date.now() }); });

const inventory = async (label) => {
  const inv = await page.evaluate(() => {
    const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const els = [...document.querySelectorAll('main button, main a, main input, main select, main textarea, main [role="button"], main summary')].filter(vis);
    const main = document.querySelector('main') || document.body;
    const sections = [...main.querySelectorAll(':scope > div > *')].map((x) => x.className || x.tagName).slice(0, 40);
    const cards = main.querySelectorAll('.card, [class*="card"]').length;
    return {
      textLen: main.innerText.length,
      scrollHeight: document.documentElement.scrollHeight,
      viewport: window.innerHeight,
      elementCount: els.length,
      interactive: els.slice(0, 120).map((el) => ({
        tag: el.tagName.toLowerCase(),
        text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 60),
        cls: (typeof el.className === 'string' ? el.className : '').slice(0, 50),
        href: el.getAttribute('href') || undefined,
      })),
      headings: [...main.querySelectorAll('h1,h2,h3')].map((h) => h.innerText.trim().slice(0, 60)).slice(0, 30),
      cards,
      sections,
      theme: document.documentElement.getAttribute('data-theme'),
    };
  });
  fs.writeFileSync(path.join(dir, `inventory-${label}.json`), JSON.stringify({ ...inv, apiCalls: apiCalls.slice(-60), diag: { console: diag.console.slice(0, 20), pageErrors: diag.pageErrors.slice(0, 10), failed: diag.failedRequests.slice(0, 20), bad: diag.badResponses.slice(0, 20) } }, null, 1));
  return inv;
};

try {
  // ── Dashboard / ──
  apiCalls.length = 0;
  await goto(page, 'http://localhost:5173/', 3500);
  await sleep(2500); // let all widgets settle (polls, insights)
  const t0 = Date.now();
  await fullShot(page, 'dash/before-full.png');
  const invDash = await inventory('dashboard');
  console.log('DASHBOARD /:', JSON.stringify({ textLen: invDash.textLen, scrollHeight: invDash.scrollHeight, viewport: invDash.viewport, elements: invDash.elementCount, cards: invDash.cards, headings: invDash.headings, theme: invDash.theme }, null, 1));
  console.log('scroll ratio (pages):', (invDash.scrollHeight / invDash.viewport).toFixed(1));
  console.log('API calls on load:', apiCalls.length, JSON.stringify(apiCalls.map((c) => c.u).slice(0, 40)));
  console.log('console errors:', JSON.stringify(diag.console.slice(0, 8)));
  console.log('failed requests:', JSON.stringify(diag.failedRequests.slice(0, 8)));

  // viewport captures at scroll positions for visual evidence
  for (const [i, frac] of [0, 0.25, 0.5, 0.75, 1].entries()) {
    await page.evaluate((f) => window.scrollTo(0, (document.documentElement.scrollHeight - window.innerHeight) * f), frac);
    await sleep(600);
    await shot(page, `dash/before-scroll-${i}.png`);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(300);

  // element order top-to-bottom (main children with classes) to understand layout
  const order = await page.evaluate(() => {
    const main = document.querySelector('main');
    if (!main) return [];
    return [...main.querySelectorAll('.page-section, .stat-grid, .dashboard-grid-2col')].slice(0, 30).map((el) => ({
      cls: (typeof el.className === 'string' ? el.className : '').slice(0, 40),
      h2: el.querySelector('h2')?.innerText.trim().slice(0, 40) ?? null,
      textHead: el.innerText.replace(/\s+/g, ' ').trim().slice(0, 90),
    }));
  });
  console.log('SECTION ORDER:', JSON.stringify(order, null, 1));

  // ── Vault dashboard /vault ──
  apiCalls.length = 0;
  diag.console.length = 0; diag.failedRequests.length = 0; diag.pageErrors.length = 0;
  await goto(page, 'http://localhost:5173/vault', 4000);
  await sleep(1500);
  await fullShot(page, 'dash/before-vault.png');
  const invVault = await inventory('vault');
  console.log('VAULT /vault:', JSON.stringify({ textLen: invVault.textLen, scrollHeight: invVault.scrollHeight, elements: invVault.elementCount, cards: invVault.cards, headings: invVault.headings.slice(0, 12), theme: invVault.theme }));
  console.log('VAULT API calls:', apiCalls.length, JSON.stringify(apiCalls.map((c) => c.u).slice(0, 30)));
  console.log('VAULT console errors:', JSON.stringify(diag.console.slice(0, 8)));
} finally {
  await browser.close();
}

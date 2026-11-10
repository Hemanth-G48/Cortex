// Exploratory pass: load the dashboard, inventory nav + FABs, exercise both FABs.
// NOTE: page.evaluate is the puppeteer page-context API (false-positive scan note).
import { launch, goto, sleep, shot, writeJson, BASE } from './lib.mjs';

const { browser, page, diag } = await launch();
await goto(page, BASE + '/', 4500);
await page.waitForSelector('a[href]', { timeout: 10000 }).catch(() => {});
console.log('TITLE:', await page.title());
console.log('URL:', page.url());

await shot(page, 'explore-home-initial');

// ── Nav inventory ──
const nav = await page.evaluate(() => {
  const links = [...document.querySelectorAll('a[href]')].map((a) => ({
    text: a.textContent.replace(/\s+/g, ' ').trim().slice(0, 70),
    href: a.getAttribute('href'),
  }));
  const sidebar = document.querySelector('.sidebar, aside, nav');
  return { links, sidebarExists: !!sidebar };
});
console.log('NAV:', JSON.stringify(nav, null, 1));

// ── FAB geometry ──
const fabs = await page.evaluate(() => {
  const out = [];
  for (const sel of ['.ai-chat-fab', '.fab', '.quick-capture', '.install-banner']) {
    const el = document.querySelector(sel);
    if (!el) {
      out.push({ sel, missing: true });
      continue;
    }
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const centerEl = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    out.push({
      sel,
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      zIndex: cs.zIndex,
      visible: cs.visibility === 'visible' && cs.display !== 'none',
      text: (el.textContent || '').trim().slice(0, 40),
      topElementAtCenter: centerEl ? `${centerEl.tagName}.${centerEl.className}`.slice(0, 80) : null,
      isTopAtCenter: centerEl === el || el.contains(centerEl),
    });
  }
  return out;
});
console.log('FABS:', JSON.stringify(fabs, null, 1));

// ── Click AI chat FAB (robot) — record what actually opens ──
const aiRect = fabs.find((f) => f.sel === '.ai-chat-fab')?.rect;
if (aiRect) {
  await page.mouse.click(aiRect.x + aiRect.w / 2, aiRect.y + aiRect.h / 2);
  await sleep(900);
  const afterAi = await page.evaluate(() => ({
    chatPanelOpen: !!document.querySelector('input[placeholder="Ask about your study life…"]'),
    quickCaptureOpen: !!document.querySelector('.quick-capture'),
    htmlClass: document.documentElement.className,
    bodyClass: document.body.className,
    bodyBg: getComputedStyle(document.body).backgroundColor,
  }));
  console.log('AFTER CLICK ai-chat-fab:', JSON.stringify(afterAi, null, 1));
  await shot(page, 'explore-fab-aichat');
  // close if open
  const closeBtn = await page.$('button[aria-label="Close AI assistant"]');
  if (closeBtn) await closeBtn.click();
  await sleep(400);
}

// ── Click QuickCapture FAB (+) ──
const qcRect = fabs.find((f) => f.sel === '.fab')?.rect;
if (qcRect) {
  await page.mouse.click(qcRect.x + qcRect.w / 2, qcRect.y + qcRect.h / 2);
  await sleep(900);
  const afterQc = await page.evaluate(() => ({
    chatPanelOpen: !!document.querySelector('input[placeholder="Ask about your study life…"]'),
    quickCaptureOpen: !!document.querySelector('.quick-capture'),
    focused: document.activeElement?.placeholder || document.activeElement?.tagName,
    htmlClass: document.documentElement.className,
    bodyClass: document.body.className,
  }));
  console.log('AFTER CLICK .fab:', JSON.stringify(afterQc, null, 1));
  await shot(page, 'explore-fab-quickcapture');
  await page.keyboard.press('Escape');
  await sleep(400);
}

// ── Dashboard content inventory (cards/titles) ──
const content = await page.evaluate(() => {
  const main = document.querySelector('main') || document.body;
  const headings = [...main.querySelectorAll('h1,h2,h3')].map((h) => h.textContent.trim().slice(0, 80)).slice(0, 60);
  return { headings };
});
console.log('DASH HEADINGS:', JSON.stringify(content, null, 1));

writeJson('explore-home.json', { diag, nav: nav.links, fabs });
console.log('CONSOLE ERRORS:', JSON.stringify(diag.console.slice(0, 25), null, 1));
console.log('PAGE ERRORS:', JSON.stringify(diag.pageErrors.slice(0, 10), null, 1));
console.log('FAILED REQUESTS:', JSON.stringify(diag.failedRequests.slice(0, 25), null, 1));
console.log('BAD RESPONSES:', JSON.stringify(diag.badResponses.slice(0, 40), null, 1));

await browser.close();
console.log('DONE');

// Distinguish: is /api/search slow only when requested from the browser page
// context, or was it one-off contention? Times page-context fetches, then the
// palette flow, then Node-side fetches (proxy + direct) for comparison.
import { launch, goto, sleep, BASE } from './lib.mjs';

const { browser, page } = await launch();
try {
  await goto(page, BASE + '/', 2600);

  // 1) page-context fetches to the same endpoint the palette uses
  const pageTimes = await page.evaluate(async () => {
    const out = [];
    for (let i = 0; i < 3; i += 1) {
      const t0 = performance.now();
      const res = await fetch('/api/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'react' }),
      });
      const txt = await res.text();
      out.push({ ms: Math.round(performance.now() - t0), status: res.status, bytes: txt.length });
    }
    return out;
  });
  console.log('page-context fetch times:', JSON.stringify(pageTimes));

  // 2) palette flow timing
  await page.keyboard.down('Control'); await page.keyboard.down('Shift'); await page.keyboard.press('k'); await page.keyboard.up('Shift'); await page.keyboard.up('Control');
  await sleep(400);
  const t0 = Date.now();
  await page.type('input[aria-label="Global search query"]', 'react');
  let at = -1;
  for (let i = 0; i < 30 && at < 0; i += 1) {
    await sleep(200);
    const n = await page.evaluate(() => document.querySelectorAll('[aria-label="Global search"] button').length);
    if (n > 0) at = Date.now() - t0;
  }
  console.log(`palette: results visible after ${at}ms`);
  await page.keyboard.press('Escape');
  await sleep(300);

  // 3) Node-side fetch times for comparison
  for (const [label, url] of [['proxy :5173', 'http://localhost:5173/api/search'], ['direct :8010', 'http://localhost:8010/api/search']]) {
    const times = [];
    for (let i = 0; i < 3; i += 1) {
      const s = Date.now();
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'react' }) });
      await res.text();
      times.push(Date.now() - s);
    }
    console.log(`node fetch ${label}:`, times.join('ms, ') + 'ms');
  }

  // 4) page-context fetches again (warm)
  const warm = await page.evaluate(async () => {
    const out = [];
    for (let i = 0; i < 3; i += 1) {
      const t0 = performance.now();
      const res = await fetch('/api/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'react' }) });
      await res.text();
      out.push(Math.round(performance.now() - t0));
    }
    return out;
  });
  console.log('page-context fetch times (round 2):', JSON.stringify(warm));
} finally {
  await browser.close();
}

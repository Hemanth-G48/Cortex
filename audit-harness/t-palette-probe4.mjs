// Localize the slow first browser search: correlate page fetch timing with
// the moment the backend's access-log line appears + backend liveness.
import { launch, goto, sleep, BASE } from './lib.mjs';
import fs from 'node:fs';

const LOG = '/home/hemanth/.hermes/cache/scratch/cortex/backend.log';
const logLines = () => fs.readFileSync(LOG, 'utf8').split('\n').length;
const searchLines = () => fs.readFileSync(LOG, 'utf8').split('\n').filter((l) => l.includes('POST /api/search')).length;

const { browser, page } = await launch();
try {
  await goto(page, BASE + '/', 2600);

  // fire the page-context fetch, and concurrently watch the backend log
  const beforeSearch = searchLines();
  const t0 = Date.now();
  const fetchP = page.evaluate(async () => {
    const t = performance.now();
    const res = await fetch('/api/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'react' }) });
    await res.text();
    return Math.round(performance.now() - t);
  });

  let logAt = -1;
  const health = [];
  while (Date.now() - t0 < 20000) {
    await sleep(100);
    if (logAt < 0 && searchLines() > beforeSearch) logAt = Date.now() - t0;
    // backend liveness during the window
    const h0 = Date.now();
    try { await fetch('http://localhost:8010/api/health'); } catch { /* ignore */ }
    health.push(Date.now() - h0);
    const done = await Promise.race([fetchP.then(() => true), sleep(1).then(() => false)]);
    if (done && logAt >= 0) break;
  }
  const browserMs = await fetchP;
  console.log(JSON.stringify({
    browserFetchMs: browserMs,
    backendLogLineAtMs: logAt,
    healthLatencyMin: Math.min(...health),
    healthLatencyMax: Math.max(...health),
    healthSamples: health.length,
  }, null, 1));
} finally {
  await browser.close();
}

// Empirical bisect of the remaining mobile overflow: try candidate min-width
// fixes one at a time and measure scrollWidth after each.
import { launch, goto, sleep } from './lib.mjs';

const { browser, page } = await launch({ viewport: { width: 390, height: 844 } });
try {
  await goto(page, 'http://localhost:5173/', 3200);
  await sleep(1500);

  const reload = async () => { await page.reload({ waitUntil: 'domcontentloaded' }); await sleep(2600); };
  const base = await page.evaluate(() => document.documentElement.scrollWidth);
  console.log('base scrollWidth:', base);

  // E1: grid items min-width:0
  await reload();
  const e1 = await page.evaluate(() => {
    document.querySelectorAll('.dashboard-grid-2col > *').forEach((e) => { e.style.minWidth = '0'; });
    return document.documentElement.scrollWidth;
  });
  console.log(`grid items min-width:0 -> ${e1} (delta ${e1 - base})`);

  // E2: all main descendants min-width:0
  await reload();
  const e2 = await page.evaluate(() => {
    document.querySelectorAll('main, main *').forEach((e) => { e.style.minWidth = '0'; });
    return document.documentElement.scrollWidth;
  });
  console.log(`all main descendants min-width:0 -> ${e2} (delta ${e2 - base})`);

  // E3: header children min-width:0
  await reload();
  const e3 = await page.evaluate(() => {
    document.querySelectorAll('.header, .header *').forEach((e) => { e.style.minWidth = '0'; });
    return document.documentElement.scrollWidth;
  });
  console.log(`header children min-width:0 -> ${e3} (delta ${e3 - base})`);

  // E4: hide user-badge
  await reload();
  const e4 = await page.evaluate(() => {
    const b = document.querySelector('.user-badge');
    if (b) b.style.display = 'none';
    return document.documentElement.scrollWidth;
  });
  console.log(`hide user-badge -> ${e4} (delta ${e4 - base})`);

  // Forensic: with the broad fix applied, list remaining offenders
  await reload();
  const winners = await page.evaluate(() => {
    [...document.querySelectorAll('main, main *')].forEach((e) => (e.style.minWidth = '0'));
    const vw = document.documentElement.clientWidth;
    const out = [];
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > vw + 1) {
        out.push({
          tag: el.tagName.toLowerCase(),
          cls: (typeof el.className === 'string' ? el.className : '').slice(0, 50),
          right: Math.round(r.right),
          width: Math.round(r.width),
        });
      }
    }
    return { scrollW: document.documentElement.scrollWidth, offenders: out.slice(0, 10) };
  });
  console.log('after broad min-width fix:', JSON.stringify(winners, null, 1));
} finally {
  await browser.close();
}

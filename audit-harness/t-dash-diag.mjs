// Diagnose T8 (brain dump value mismatch) and T13 (mobile overflow).
import { launch, goto, sleep } from './lib.mjs';

const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });
try {
  // ── T8 ──
  await goto(page, 'http://localhost:5173/', 3500);
  await sleep(2000);
  const bd = await page.evaluate(() => {
    const ta = document.querySelector('textarea[placeholder="Dump your thoughts here…"]');
    const card = ta?.closest('.card');
    return { value: ta?.value ?? null, cardText: card?.innerText.replace(/\s+/g, ' ').slice(0, 120) ?? null };
  });
  const apiRes = await fetch('http://localhost:8010/api/braindumps');
  const apiJson = await apiRes.json();
  console.log('T8 diagnose:', JSON.stringify({
    apiContent: apiJson.content === null ? null : `${String(apiJson.content).slice(0, 60)} (len ${String(apiJson.content).length})`,
    linked: apiJson.linked_document_id,
    textareaValue: bd.value === '' ? '(empty)' : `${String(bd.value).slice(0, 60)} (len ${bd.value.length})`,
    cardText: bd.cardText,
  }, null, 1));

  // ── T13 ──
  await page.setViewport({ width: 390, height: 844 });
  await goto(page, 'http://localhost:5173/', 3000);
  await sleep(1500);
  const offenders = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const out = [];
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > vw + 1) {
        out.push({
          tag: el.tagName.toLowerCase(),
          cls: (typeof el.className === 'string' ? el.className : '').slice(0, 60),
          right: Math.round(r.right),
          width: Math.round(r.width),
          text: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 50),
        });
      }
    }
    // keep only the outermost few offenders
    return { vw, scrollW: document.documentElement.scrollWidth, offenders: out.slice(0, 14) };
  });
  console.log('T13 offenders:', JSON.stringify(offenders, null, 1));
} finally {
  await browser.close();
}

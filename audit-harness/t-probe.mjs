// Probe: T2c Escape focus behavior, T7a back-nav timing, /knowledge-graph
// loading state. Read-only + one aborted request.
import { launch, goto, sleep, BASE } from './lib.mjs';

const { browser, page } = await launch();
try {
  // ── T2c probe: escape with button focus vs input focus ──
  await goto(page, BASE + '/', 2600);
  await page.keyboard.down('Control'); await page.keyboard.down('Shift'); await page.keyboard.press('a'); await page.keyboard.up('Shift'); await page.keyboard.up('Control');
  await sleep(400);
  await page.type('.quick-capture input[placeholder="Assignment name…"]', 'probe');
  await page.setRequestInterception(true);
  const aborter = (req) => { if (req.url().includes('/api/assignments')) req.abort(); else req.continue(); };
  page.on('request', aborter);
  await page.click('.quick-capture-submit');
  await sleep(800);
  console.log('activeElement after submit click:', await page.evaluate(() => document.activeElement ? `${document.activeElement.tagName}.${document.activeElement.className}` : 'none'));
  console.log('panel open before Esc:', await page.evaluate(() => !!document.querySelector('.quick-capture')));
  await page.keyboard.press('Escape');
  await sleep(400);
  console.log('panel open after Esc (button focus):', await page.evaluate(() => !!document.querySelector('.quick-capture')));
  const focusedNow = await page.evaluate(() => { document.querySelector('.quick-capture input')?.focus(); return document.activeElement?.tagName; });
  console.log('refocused:', focusedNow);
  await page.keyboard.press('Escape');
  await sleep(400);
  console.log('panel open after Esc (input focus):', await page.evaluate(() => !!document.querySelector('.quick-capture')));
  page.off('request', aborter);
  await page.setRequestInterception(false);

  // ── T7a probe: back-nav content timing ──
  await goto(page, BASE + '/tasks', 3000);
  await page.goto(BASE + '/courses', { waitUntil: 'domcontentloaded' });
  await sleep(2200);
  await page.evaluate(() => history.back());
  for (const w of [1000, 2000, 3000]) {
    await sleep(w);
    const txt = await page.evaluate(() => document.body.innerText.slice(0, 140).replace(/\s+/g, ' '));
    console.log(`after back +${w}ms:`, page.url(), '|', txt);
  }

  // ── knowledge-graph loading probe ──
  await goto(page, BASE + '/knowledge-graph', 1200);
  for (let i = 0; i < 10; i += 1) {
    await sleep(3000);
    const st = await page.evaluate(() => {
      const m = document.querySelector('main') || document.body;
      return { len: m.innerText.length, head: m.innerText.slice(0, 240).replace(/\s+/g, ' ') };
    });
    console.log(`kg +${(i + 1) * 3}s: len=${st.len} | ${st.head.slice(0, 150)}`);
    if (!st.head.includes('Loading graph')) { console.log('kg finished loading at ~' + (i + 1) * 3 + 's'); break; }
  }
  console.log('kg url:', page.url());
} finally {
  await browser.close();
}

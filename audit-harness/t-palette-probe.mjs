// Instrumented palette probe: measure typing → results timing in-browser,
// log the POST /api/search request/response around it.
import { launch, goto, sleep, BASE } from './lib.mjs';

const { browser, page } = await launch();
try {
  const net = [];
  page.on('request', (r) => { if (r.url().includes('/api/search')) net.push({ t: Date.now(), ev: 'req', method: r.method(), url: r.url(), post: r.postData()?.slice(0, 120) }); });
  page.on('response', async (r) => { if (r.url().includes('/api/search')) net.push({ t: Date.now(), ev: 'res', status: r.status() }); });

  await goto(page, BASE + '/', 2600);
  await page.keyboard.down('Control'); await page.keyboard.down('Shift'); await page.keyboard.press('k'); await page.keyboard.up('Shift'); await page.keyboard.up('Control');
  await sleep(400);
  console.log('palette open:', await page.evaluate(() => !!document.querySelector('[aria-label="Global search"]')));

  const t0 = Date.now();
  await page.type('input[aria-label="Global search query"]', 'react');
  console.log('typed; input value =', await page.evaluate(() => document.querySelector('input[aria-label="Global search query"]')?.value));

  for (let i = 0; i < 24; i += 1) {
    await sleep(250);
    const st = await page.evaluate(() => {
      const d = document.querySelector('[aria-label="Global search"]');
      return {
        val: d?.querySelector('input')?.value,
        buttons: d ? d.querySelectorAll('button').length : -1,
        loading: d ? d.innerText.includes('Searching…') : false,
        nomatch: d ? d.innerText.includes('No matches') : false,
      };
    });
    console.log(`+${Date.now() - t0}ms:`, JSON.stringify(st));
    if (st.buttons > 0 || st.nomatch) break;
  }
  console.log('net events:', JSON.stringify(net.map((n) => ({ ...n, t: n.t - t0 })), null, 1));
  // try Enter now
  await page.keyboard.press('Enter');
  await sleep(1000);
  console.log('url after enter:', page.url());
} finally {
  await browser.close();
}

// Verify FAB layout after the fix: side-by-side, both clickable, no occlusion.
// NOTE: page.evaluate is the puppeteer page-context API (false-positive scan note).
import { launch, goto, sleep, shot, BASE } from './lib.mjs';

const { browser, page, diag } = await launch();
await goto(page, BASE + '/', 4500);

const geo = await page.evaluate(() => {
  const a = document.querySelector('.ai-chat-fab')?.getBoundingClientRect();
  const b = document.querySelector('.fab')?.getBoundingClientRect();
  const overlap =
    a && b
      ? !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)
      : null;
  return { ai: a ? { x: a.x, y: a.y, w: a.width, h: a.height } : null, qc: b ? { x: b.x, y: b.y, w: b.width, h: b.height } : null, overlap };
});
console.log('GEOMETRY:', JSON.stringify(geo));
await shot(page, 'fab-final-closed');

// Open quick capture → robot must stay fully visible (no overlap with panel).
await page.click('.fab');
await sleep(700);
const state1 = await page.evaluate(() => {
  const robot = document.querySelector('.ai-chat-fab');
  const panel = document.querySelector('.quick-capture');
  const rr = robot?.getBoundingClientRect();
  const pr = panel?.getBoundingClientRect();
  const centerEl = rr ? document.elementFromPoint(rr.x + rr.width / 2, rr.y + rr.height / 2) : null;
  const overlap = rr && pr ? !(rr.right <= pr.left || pr.right <= rr.left || rr.bottom <= pr.top || pr.bottom <= rr.top) : null;
  return { panelOpen: !!panel, robotVisible: centerEl === robot || robot?.contains(centerEl), overlapWithPanel: overlap };
});
console.log('CAPTURE OPEN:', JSON.stringify(state1));
await shot(page, 'fab-final-capture-open');
await page.keyboard.press('Escape');
await sleep(400);

// Open AI chat → panel covers FABs (expected) and robot click works.
await page.click('.ai-chat-fab');
await sleep(700);
const state2 = await page.evaluate(() => ({
  chatOpen: !!document.querySelector('input[placeholder="Ask about your study life…"]'),
  quickOpen: !!document.querySelector('.quick-capture'),
}));
console.log('CHAT OPEN:', JSON.stringify(state2));
await shot(page, 'fab-final-chat-open');
await page.keyboard.press('Escape');
await sleep(200);
// Ctrl+K toggle also works
await page.keyboard.down('Control');
await page.keyboard.press('k');
await page.keyboard.up('Control');
await sleep(500);
const state3 = await page.evaluate(() => ({ chatOpen: !!document.querySelector('input[placeholder="Ask about your study life…"]') }));
console.log('AFTER CTRL+K:', JSON.stringify(state3));

console.log('DIAG badResponses:', JSON.stringify(diag.badResponses.slice(0, 5)));
console.log('DIAG pageErrors:', JSON.stringify(diag.pageErrors.slice(0, 5)));
await browser.close();
console.log('DONE');

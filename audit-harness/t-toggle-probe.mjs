// Probe: is the T5e checkbox result a test race (row missing at click time)
// or a real toggle bug? Creates a disposable task, clicks with a
// find-and-report step, polls the API, cleans up.
import { launch, goto, sleep, BASE } from './lib.mjs';

const stamp = Date.now();
const TITLE = `AUDIT toggle probe ${stamp}`;

async function api(method, path, body) {
  const res = await fetch(`http://localhost:8010${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text.slice(0, 200); }
  return { status: res.status, body: json };
}

const created = await api('POST', '/api/tasks', { title: TITLE, priority_tag: 'High', status: 'Not started', user_id: 1 });
console.log('created task:', created.status, created.body?.id);
const id = created.body?.id;

const { browser, page } = await launch();
try {
  await goto(page, BASE + '/tasks', 1500);
  // poll for the row to appear (up to 10s) — mirrors what the fixed test does
  let found = false;
  for (let i = 0; i < 20 && !found; i += 1) {
    await sleep(500);
    found = await page.evaluate((t) => [...document.querySelectorAll('label.task-row')].some((r) => r.textContent.includes(t)), TITLE);
    if (i < 4) console.log(`row check ${i}: found=${found}`);
  }
  console.log('row found after polling:', found);

  const clickResult = await page.evaluate((t) => {
    const row = [...document.querySelectorAll('label.task-row')].find((r) => r.textContent.includes(t));
    if (!row) return { rowFound: false };
    const cb = row.querySelector('input[type="checkbox"]');
    if (!cb) return { rowFound: true, checkboxFound: false };
    cb.click();
    return { rowFound: true, checkboxFound: true, checkedAfterClick: cb.checked };
  }, TITLE);
  console.log('click result:', JSON.stringify(clickResult));
  await sleep(600);
  const domChecked = await page.evaluate((t) => {
    const row = [...document.querySelectorAll('label.task-row, .task-done-section label.task-row')].find((r) => r.textContent.includes(t));
    return row ? row.querySelector('input[type="checkbox"]')?.checked : 'row-gone';
  }, TITLE);
  console.log('dom checkbox state after 600ms:', domChecked);

  for (let i = 0; i < 10; i += 1) {
    await sleep(700);
    const t = await api('GET', '/api/tasks');
    const row = (Array.isArray(t.body) ? t.body : []).find((x) => x.title === TITLE);
    console.log(`api poll ${i}: status=${row?.status ?? 'MISSING'}`);
    if (row?.status === 'Completed') break;
  }
} finally {
  await browser.close();
  if (id) {
    const del = await api('DELETE', `/api/tasks/${id}`);
    console.log('cleanup delete:', del.status);
  }
}

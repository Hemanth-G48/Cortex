// Shared harness helpers — puppeteer-core + system Chromium.
// NOTE: page.evaluate is the puppeteer page-context API (false-positive scan note).
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BASE = process.env.CORTEX_BASE || 'http://localhost:5173';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const EVIDENCE = path.join(__dirname, 'evidence');

export async function launch(opts = {}) {
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/chromium',
    headless: opts.headless !== false,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--window-size=1440,900'],
    defaultViewport: opts.viewport || { width: 1440, height: 900 },
  });
  const page = await browser.newPage();
  const diag = { console: [], pageErrors: [], failedRequests: [], badResponses: [] };
  page.on('console', (msg) => {
    const type = msg.type();
    if (type === 'error' || type === 'warning') {
      diag.console.push({ type, text: msg.text().slice(0, 500), url: page.url() });
    }
  });
  page.on('pageerror', (err) => diag.pageErrors.push({ text: String(err).slice(0, 800), url: page.url() }));
  page.on('requestfailed', (req) =>
    diag.failedRequests.push({ url: req.url().slice(0, 300), error: req.failure()?.errorText, page: page.url() }),
  );
  page.on('response', (res) => {
    const s = res.status();
    if (s >= 400) diag.badResponses.push({ url: res.url().slice(0, 300), status: s, page: page.url() });
  });
  return { browser, page, diag };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function goto(page, url, waitMs = 2500) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(waitMs);
}

export async function shot(page, name) {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  const p = path.join(EVIDENCE, name.endsWith('.png') ? name : `${name}.png`);
  await page.screenshot({ path: p, fullPage: false });
  return p;
}

export async function fullShot(page, name) {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  const p = path.join(EVIDENCE, name.endsWith('.png') ? name : `${name}.png`);
  await page.screenshot({ path: p, fullPage: true });
  return p;
}

export function writeJson(name, data) {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  fs.writeFileSync(path.join(EVIDENCE, name), JSON.stringify(data, null, 2));
}

export function appendJsonl(name, row) {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  fs.appendFileSync(path.join(EVIDENCE, name), JSON.stringify(row) + '\n');
}

// Fetch JSON directly from the backend (bypassing the UI) for verification.
export async function apiGet(pathname) {
  const res = await fetch(`http://localhost:8010${pathname}`);
  const text = await res.text();
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    return { status: res.status, body: text.slice(0, 500) };
  }
}

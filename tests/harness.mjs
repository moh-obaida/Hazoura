/**
 * Shared set-up for the browser tests: a temporary copy of the site with sample
 * questions, a server for it, and a browser.
 *
 * BROWSER_CHANNEL picks the browser (default "chrome"; "chromium" for the
 * Playwright build). PLAYWRIGHT_DIR points at a Playwright installed elsewhere.
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { serve } from '../tools/serve.mjs';

const require = createRequire(process.env.PLAYWRIGHT_DIR ? `${resolve(process.env.PLAYWRIGHT_DIR)}/` : import.meta.url);
export const { chromium } = require('playwright');

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const SHOTS = process.env.SHOTS && resolve(process.env.SHOTS);
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const channel = process.env.BROWSER_CHANNEL ?? 'chrome';
export const launchOptions = channel === 'chromium' ? {} : { channel };

const folders = [];
export function temporary(name) {
  const folder = mkdtempSync(join(tmpdir(), `hazoura-${name}-`));
  folders.push(folder);
  return folder;
}

export const data = {};
export const add = (category, question, answer, difficulty = 'easy', extra = {}) => {
  data[category] ??= [];
  data[category].push({ id: `${category}-${String(data[category].length + 1).padStart(6, '0')}`, question, answer, category, difficulty, ...extra });
};
add('riddles', 'ما الشيء الذي كلما أخذت منه كبر؟', 'الحفرة');
add('riddles', 'ما الشيء الذي له أسنان ولا يعض؟', 'المشط');
add('riddles', 'ما الشيء الذي يكتب ولا يقرأ؟', 'القلم');
add('riddles', 'ما الشيء الذي له عين واحدة ولا يرى؟', 'الإبرة', 'medium');
add('logic', 'رجلٌ نظر إلى صورة وقال: «ليس لي إخوة ولا أخوات، ووالد صاحب هذه الصورة هو ابن والدي». فصورة من ينظر إليها؟', 'صورة ابنه', 'hard', { explanation: 'ابن والد الرجل هو الرجل نفسه، لأنه لا إخوة له، فهو والد صاحب الصورة.' });
add('logic', 'إذا سبقت صاحب المركز الثاني في السباق، فما مركزك؟', 'الثاني', 'medium');
add('islamic', 'كم عدد أركان الإسلام؟', 'خمسة', 'easy', { source: 'صحيح البخاري' });
add('science', 'ما الغاز الذي تمتصه النباتات من الهواء في عملية البناء الضوئي؟', 'ثاني أكسيد الكربون');
add('mathematics', 'كم ضلعًا للمسدس؟', 'ستة');

export function writeQuestions(site) {
  for (const category of ['riddles', 'logic', 'general', 'islamic', 'history-geography', 'science', 'mathematics', 'wordplay']) {
    writeFileSync(join(site, 'questions', `${category}.json`), JSON.stringify(data[category] ?? []));
  }
}
export const everything = () => Object.values(data).flat();

export function makeSite() {
  const site = temporary('site');
  for (const item of ['index.html', 'manifest.webmanifest', 'sw.js', 'favicon.svg', 'assets', 'styles', 'scripts', 'admin', 'questions']) {
    cpSync(join(ROOT, item), join(site, item), { recursive: true });
  }
  writeQuestions(site);
  return site;
}

export async function start(site) {
  const server = await serve(site);
  return { server, url: `http://127.0.0.1:${server.address().port}/` };
}

export function createReport() {
  const problems = [];
  let passed = 0;
  return {
    watch(page) {
      page.setDefaultTimeout(10000);
      page.on('console', (m) => {
        if (!['error', 'warning'].includes(m.type())) return;
        // Noise made by the tests themselves: blocked workers, and the icon the
        // browser asks for when a test opens a bare file.
        if (m.text().includes('blocked by Playwright') || m.location().url.endsWith('/favicon.ico')) return;
        problems.push(`console ${m.type()}: ${m.text()}`);
      });
      page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
      page.on('response', (r) => r.status() >= 400 && problems.push(`${r.status()} ${r.url()}`));
    },
    async check(name, run) {
      try {
        await run();
        passed += 1;
        console.log(`ok    ${name}`);
      } catch (error) {
        problems.push(`${name}: ${error.message}`);
        console.log(`FAIL  ${name}\n      ${error.message}`);
      }
    },
    finish() {
      for (const folder of folders) rmSync(folder, { recursive: true, force: true });
      console.log(`\n${passed} checks passed`);
      if (problems.length) {
        console.log(`${problems.length} problems:\n${problems.join('\n')}`);
        process.exitCode = 1;
      } else {
        console.log('no console errors and no failed requests');
      }
      // A failed check may leave a browser open; do not hang on it.
      setTimeout(() => process.exit(), 3000).unref();
    },
  };
}

export const question = (page) => page.locator('#question').innerText();
export const settle = (page) => page.waitForFunction(() => !document.getElementById('card').hasAttribute('aria-busy'));
export async function open(page, url) {
  await page.goto(url);
  await settle(page);
  await page.waitForLoadState('networkidle');
}
export async function press(page, selector) {
  const before = await page.locator('#question').innerText();
  await page.click(selector);
  await page.waitForFunction((text) => document.getElementById('question').textContent !== text, before);
  return question(page);
}
export async function setting(page, name, value) {
  await page.click('#open-settings');
  await page.click(`label:has(input[name="${name}"][value="${value}"])`);
  await page.click('#settings [data-close]');
}
/** What is really in IndexedDB. */
export const stored = (page) =>
  page.evaluate(async () => {
    const db = await new Promise((done) => {
      const request = indexedDB.open('hazoura');
      request.onsuccess = () => done(request.result);
    });
    const all = (name, method = 'getAll') =>
      new Promise((done) => {
        const request = db.transaction(name).objectStore(name)[method]();
        request.onsuccess = () => done(request.result);
      });
    const history = await all('history');
    const [session] = await all('session');
    const result = {
      version: db.version,
      session,
      trail: history.find((r) => r.id === '@trail')?.ids ?? [],
      seen: history.filter((r) => r.id !== '@trail').map((r) => r.id).sort(),
      favorites: (await all('favorites')).map((f) => f.id),
      preferences: (await all('preferences'))[0],
      cycleKeys: await all('cycles', 'getAllKeys'),
    };
    db.close();
    return result;
  });

/** Waits until the save in flight has landed. */
export async function saved(page) {
  await page.waitForFunction(
    async () => {
      const db = await new Promise((done) => {
        const request = indexedDB.open('hazoura');
        request.onsuccess = () => done(request.result);
      });
      const record = await new Promise((done) => {
        const request = db.transaction('session').objectStore('session').get('current');
        request.onsuccess = () => done(request.result);
      });
      db.close();
      const shown = document.getElementById('question').textContent;
      const open = !document.getElementById('answer').hidden;
      return record?.current?.question === shown && record.revealed === open;
    },
    null,
    { polling: 50 },
  );
}

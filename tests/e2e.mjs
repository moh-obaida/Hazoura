/**
 * Drives the real site in a browser. Uses a temporary copy with sample
 * questions, so it never depends on (or touches) the real collection.
 *
 *   npm run test:e2e
 *   SHOTS=./shots npm run test:e2e   also saves screenshots
 *
 * BROWSER_CHANNEL picks the browser (default "chrome"; "chromium" for the
 * Playwright build).
 */
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { serve } from '../tools/serve.mjs';

const require = createRequire(process.env.PLAYWRIGHT_DIR ? `${resolve(process.env.PLAYWRIGHT_DIR)}/` : import.meta.url);
const { chromium } = require('playwright');

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SITE = mkdtempSync(join(tmpdir(), 'hazoura-e2e-'));
const SHOTS = process.env.SHOTS && resolve(process.env.SHOTS);
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

for (const item of ['index.html', 'manifest.webmanifest', 'sw.js', 'favicon.svg', 'assets', 'styles', 'scripts', 'questions']) {
  cpSync(join(ROOT, item), join(SITE, item), { recursive: true });
}

const data = {};
const add = (category, question, answer, difficulty = 'easy', extra = {}) => {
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

function writeQuestions() {
  for (const category of ['riddles', 'logic', 'general', 'islamic', 'history-geography', 'science', 'mathematics', 'wordplay']) {
    writeFileSync(join(SITE, 'questions', `${category}.json`), JSON.stringify(data[category] ?? []));
  }
}
writeQuestions();
const everything = () => Object.values(data).flat();

const server = await serve(SITE);
const URL_ = `http://127.0.0.1:${server.address().port}/`;
const channel = process.env.BROWSER_CHANNEL ?? 'chrome';
const browser = await chromium.launch(channel === 'chromium' ? {} : { channel });

const problems = [];
function watch(page) {
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(`console ${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('response', (r) => r.status() >= 400 && problems.push(`${r.status()} ${r.url()}`));
}

const question = (page) => page.locator('#question').innerText();
const settle = (page) => page.waitForFunction(() => !document.getElementById('card').hasAttribute('aria-busy'));
async function open(page) {
  await page.goto(URL_);
  await settle(page);
  await page.waitForLoadState('networkidle');
}
async function press(page, selector) {
  const before = await page.locator('#question').innerText();
  await page.click(selector);
  await page.waitForFunction((text) => document.getElementById('question').textContent !== text, before);
  return question(page);
}
async function setting(page, name, value) {
  await page.click('#open-settings');
  await page.click(`label:has(input[name="${name}"][value="${value}"])`);
  await page.click('#settings [data-close]');
}
const stored = (page, key) => page.evaluate((k) => JSON.parse(localStorage.getItem(`hazoura:${k}`)), key);

let passed = 0;
async function check(name, run) {
  try {
    await run();
    passed += 1;
    console.log(`ok    ${name}`);
  } catch (error) {
    problems.push(`${name}: ${error.message}`);
    console.log(`FAIL  ${name}\n      ${error.message}`);
  }
}

const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light', hasTouch: true });
const page = await context.newPage();
watch(page);

await check('first question appears, in Arabic right to left, with the answer hidden', async () => {
  await open(page);
  assert.equal(await page.getAttribute('html', 'lang'), 'ar');
  assert.equal(await page.getAttribute('html', 'dir'), 'rtl');
  assert.ok(everything().map((q) => q.question).includes(await question(page)));
  assert.equal(await page.isVisible('#answer'), false);
  assert.equal(await page.isDisabled('#previous'), true);
  assert.equal(await page.locator('#category option').count(), 9);
});

await check('reveal works from the button and from the card', async () => {
  const current = await question(page);
  await page.click('#reveal');
  assert.equal(await page.innerText('#answer-text'), everything().find((q) => q.question === current).answer);
  assert.equal(await page.getAttribute('#reveal', 'aria-expanded'), 'true');
  await page.click('#reveal');
  assert.equal(await page.isVisible('#answer'), false);
  await page.click('#question');
  assert.equal(await page.isVisible('#answer'), true);
});

await check('next hides the answer; previous returns; no repeat before the pool is used up', async () => {
  const first = await question(page);
  const seen = new Set([first]);
  const second = await press(page, '#next');
  assert.equal(await page.isVisible('#answer'), false);
  seen.add(second);
  assert.equal(await press(page, '#previous'), first);
  assert.equal(await press(page, '#next'), second);
  for (let i = 2; i < everything().length; i += 1) seen.add(await press(page, '#next'));
  assert.equal(seen.size, everything().length);
  const again = await press(page, '#next');
  assert.ok(seen.has(again), 'a new cycle starts once everything was shown');
});

await check('swiping the card moves forward and back without flipping it', async () => {
  const cdp = await context.newCDPSession(page);
  const swipe = async (distance) => {
    const box = await page.locator('#face').boundingBox();
    const y = box.y + box.height / 2;
    const x = box.x + box.width / 2 - distance / 2;
    const before = await question(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= 8; i += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (distance * i) / 8, y }] });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForFunction((text) => document.getElementById('question').textContent !== text, before);
    assert.equal(await page.isVisible('#answer'), false);
    return question(page);
  };
  const start = await question(page);
  await swipe(180);
  assert.equal(await swipe(-180), start);
});

await check('current question and history survive a refresh', async () => {
  const current = await question(page);
  const previous = await press(page, '#previous');
  await press(page, '#next');
  const history = (await stored(page, 'deck')).history;
  await page.reload();
  await settle(page);
  assert.equal(await question(page), current);
  assert.deepEqual((await stored(page, 'deck')).history, history);
  assert.equal(await press(page, '#previous'), previous);
});

await check('category filter', async () => {
  await page.selectOption('#category', 'logic');
  await page.waitForFunction(() => document.getElementById('card-category').textContent === 'ألغاز الذكاء والمنطق');
  for (let i = 0; i < 4; i += 1) {
    await press(page, '#next');
    assert.equal(await page.innerText('#card-category'), 'ألغاز الذكاء والمنطق');
  }
  await page.reload();
  await settle(page);
  assert.equal(await page.inputValue('#category'), 'logic');
  await page.selectOption('#category', 'all');
});

await check('difficulty filter, and a way out when nothing matches', async () => {
  await setting(page, 'difficulty', 'medium');
  for (let i = 0; i < 4; i += 1) {
    await press(page, '#next');
    assert.equal(await page.innerText('#card-difficulty'), 'متوسط');
  }
  await page.selectOption('#category', 'wordplay');
  await page.waitForSelector('#card.is-empty');
  assert.equal(await page.innerText('#reveal'), 'اعرض جميع المستويات');
  await page.click('#reveal');
  await page.waitForFunction(() => document.getElementById('reveal').textContent === 'اعرض جميع الحزازير');
  await page.click('#reveal');
  await page.waitForSelector('#card:not(.is-empty)');
  assert.equal(await page.inputValue('#category'), 'all');
});

await check('favorites persist, can be revealed, removed, and show an empty state', async () => {
  await page.click('#open-favorites');
  assert.match(await page.innerText('#favorites-note'), /لا توجد حزازير محفوظة/);
  await page.click('#favorites [data-close]');
  const saved = await question(page);
  await page.click('#favorite');
  assert.equal(await page.getAttribute('#favorite', 'aria-pressed'), 'true');
  assert.equal(await page.isVisible('#answer'), false, 'the heart must not reveal');
  await page.reload();
  await settle(page);
  assert.equal(await page.getAttribute('#favorite', 'aria-pressed'), 'true');
  await page.click('#open-favorites');
  await page.waitForSelector('.saved li');
  assert.equal(await page.innerText('.saved summary'), saved);
  assert.equal(await page.isVisible('.saved-answer'), false);
  await page.click('.saved summary');
  assert.equal(await page.isVisible('.saved-answer'), true);
  await page.click('.saved .remove');
  assert.match(await page.innerText('#favorites-note'), /لا توجد حزازير محفوظة/);
  await page.keyboard.press('Escape');
  assert.equal(await page.getAttribute('#favorite', 'aria-pressed'), 'false');
});

await check('reset asks first: cancel keeps history, yes clears it', async () => {
  const count = (await stored(page, 'deck')).history.length;
  assert.ok(count > 1);
  await page.click('#open-settings');
  await page.click('#reset');
  await page.click('#reset-no');
  assert.equal((await stored(page, 'deck')).history.length, count);
  await page.click('#reset');
  await page.click('#reset-yes');
  const deck = await stored(page, 'deck');
  assert.equal(deck.history.length, 1);
  assert.equal(deck.seen.length, 1);
  await page.click('#settings [data-close]');
});

await check('appearance and text size persist', async () => {
  const light = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await setting(page, 'mode', 'dark');
  await setting(page, 'text', 'large');
  await page.reload();
  await settle(page);
  assert.equal(await page.getAttribute('html', 'data-mode'), 'dark');
  assert.equal(await page.getAttribute('html', 'data-text'), 'large');
  assert.notEqual(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), light);
  await setting(page, 'mode', 'system');
  await setting(page, 'text', 'standard');
  assert.equal(await page.getAttribute('html', 'data-mode'), null);
});

await check('keyboard: space reveals, left is next, right is previous, focus is visible', async () => {
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('Space');
  assert.equal(await page.isVisible('#answer'), true);
  const first = await question(page);
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction((t) => document.getElementById('question').textContent !== t, first);
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction((t) => document.getElementById('question').textContent === t, first);
  await page.keyboard.press('Tab');
  assert.notEqual(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'none');
});

await check('the offline copy is complete and works with the network off', async () => {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await settle(page);
  await page.click('#open-settings');
  await page.waitForSelector('#offline:not([hidden])');
  await page.click('#settings [data-close]');
  await context.setOffline(true);
  try {
    await page.reload();
    await settle(page);
    await press(page, '#next');
    await page.click('#reveal');
    await page.selectOption('#category', 'islamic');
    await page.waitForFunction(() => document.getElementById('question').textContent === 'كم عدد أركان الإسلام؟');
    assert.equal(await page.evaluate(() => document.fonts.check('700 20px "Hazoura Plex"', 'حزورة')), true);
    await page.selectOption('#category', 'all');
  } finally {
    await context.setOffline(false);
  }
});

await check('newly added questions enter the pool before anything repeats', async () => {
  // Use up the current pool, then add one question.
  for (let i = 0; i < everything().length; i += 1) {
    const all = new Set((await stored(page, 'deck')).seen);
    if (everything().every((q) => all.has(q.id))) break;
    await press(page, '#next');
  }
  add('general', 'ما اللغة الرسمية في البرازيل؟', 'البرتغالية');
  writeQuestions();
  await page.reload(); // served from cache while the new copy downloads
  await settle(page);
  await page.waitForTimeout(800);
  await page.reload();
  await settle(page);
  await page.waitForTimeout(300);
  assert.equal(await press(page, '#next'), 'ما اللغة الرسمية في البرازيل؟');
});

await check('manifest and icons are valid and the site is installable', async () => {
  const cdp = await context.newCDPSession(page);
  const { errors, data: manifest } = await cdp.send('Page.getAppManifest');
  assert.deepEqual(errors, []);
  const parsed = JSON.parse(manifest);
  for (const icon of parsed.icons) {
    const size = await page.evaluate(async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return `${image.naturalWidth}x${image.naturalHeight}`;
    }, icon.src);
    assert.equal(size, icon.sizes);
  }
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  // A test profile is "incognito", which Chrome never offers to install.
  assert.deepEqual(installabilityErrors.filter((e) => e.errorId !== 'in-incognito'), []);
});

await check('a changed app version waits, then updates when accepted', async () => {
  const { appendFileSync } = await import('node:fs');
  appendFileSync(join(SITE, 'sw.js'), '\n// next version\n');
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await page.waitForSelector('#update:not([hidden])');
  await Promise.all([page.waitForEvent('load'), page.click('#apply-update')]);
  await settle(page);
  assert.equal(await page.isVisible('#update'), false);
});

await check('no sideways scroll and no clipped controls on small, medium and large screens', async () => {
  const sizes = [[320, 568], [360, 640], [390, 844], [768, 1024], [844, 390], [1280, 800], [1920, 1080]];
  for (const text of ['standard', 'large']) {
    await setting(page, 'text', text);
    await page.selectOption('#category', 'logic');
    await page.waitForFunction(() => document.getElementById('card-category').textContent === 'ألغاز الذكاء والمنطق');
    if ((await question(page)).length < 80) await press(page, '#next');
    await page.click('#reveal');
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      const bad = await page.evaluate(() => {
        const out = [];
        const root = document.documentElement;
        if (root.scrollWidth > root.clientWidth) out.push(`page ${root.scrollWidth} > ${root.clientWidth}`);
        for (const el of document.querySelectorAll('button, select, .card, .wordmark')) {
          const box = el.getBoundingClientRect();
          if (!box.width) continue;
          if (box.left < -1 || box.right > root.clientWidth + 1) out.push(`${el.id || el.className} off screen`);
          if (el.matches('button') && el.scrollWidth > el.clientWidth + 1) out.push(`${el.id} label overflows`);
          if (el.matches('button, select') && box.height < 44) out.push(`${el.id} is ${box.height}px tall`);
        }
        return out;
      });
      assert.deepEqual(bad, [], `${width}x${height} ${text}`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
  }
  await setting(page, 'text', 'standard');
  await page.selectOption('#category', 'all');
});

await context.close();

if (SHOTS) {
  const shoot = async (name, viewport, { scheme = 'light', steps = async () => {} } = {}) => {
    const ctx = await browser.newContext({ viewport, colorScheme: scheme, deviceScaleFactor: viewport.width < 600 ? 2 : 1, reducedMotion: 'reduce' });
    const p = await ctx.newPage();
    watch(p);
    await p.addInitScript(() => {
      // The same first card in every picture.
      Math.random = () => 0;
    });
    await open(p);
    await p.evaluate(() => document.fonts.ready);
    await steps(p);
    await p.screenshot({ path: join(SHOTS, `${name}.png`) });
    await ctx.close();
  };
  const phone = { width: 390, height: 844 };
  const desktop = { width: 1280, height: 800 };
  const reveal = async (p) => p.click('#reveal');
  await shoot('phone-question', phone);
  await shoot('phone-answer', phone, { steps: reveal });
  await shoot('phone-dark', phone, { scheme: 'dark' });
  await shoot('phone-dark-answer', phone, { scheme: 'dark', steps: reveal });
  await shoot('phone-settings', phone, { steps: async (p) => p.click('#open-settings') });
  await shoot('phone-favorites', phone, {
    steps: async (p) => {
      await p.click('#favorite');
      await press(p, '#next');
      await p.click('#favorite');
      await p.click('#open-favorites');
      await p.click('.saved li summary');
    },
  });
  await shoot('small-long-large', { width: 320, height: 568 }, {
    steps: async (p) => {
      await setting(p, 'text', 'large');
      await p.selectOption('#category', 'logic');
      await p.waitForFunction(() => document.getElementById('card-category').textContent === 'ألغاز الذكاء والمنطق');
      await p.click('#reveal');
    },
  });
  await shoot('desktop-question', desktop);
  await shoot('desktop-answer', desktop, { steps: reveal });
}

await browser.close();
server.close();
rmSync(SITE, { recursive: true, force: true });

console.log(`\n${passed} checks passed`);
if (problems.length) {
  console.log(`${problems.length} problems:\n${problems.join('\n')}`);
  process.exitCode = 1;
} else {
  console.log('no console errors and no failed requests');
}

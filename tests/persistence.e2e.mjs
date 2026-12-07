/** Does progress survive? Real browser, real IndexedDB. */
import assert from 'node:assert/strict';
import {
  add, chromium, createReport, data, everything, launchOptions, makeSite, open, press,
  question, saved, setting, settle, start, stored, temporary, writeQuestions,
} from './harness.mjs';

const SITE = makeSite();
const { server, url } = await start(SITE);
const browser = await chromium.launch(launchOptions);
const report = createReport();
const { watch, check } = report;

async function session(options = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, ...options });
  const page = await context.newPage();
  watch(page);
  return { context, page };
}

/** Everything a person would notice. */
const visible = (page) =>
  page.evaluate(() => ({
    question: document.getElementById('question').textContent,
    revealed: !document.getElementById('answer').hidden,
    favorite: document.getElementById('favorite').getAttribute('aria-pressed'),
    category: document.getElementById('category').value,
    canGoBack: !document.getElementById('previous').disabled,
    mode: document.documentElement.dataset.mode ?? null,
    text: document.documentElement.dataset.text ?? null,
  }));

/** Leaves a distinctive session behind. */
async function build(page) {
  await open(page, url);
  await page.selectOption('#category', 'riddles');
  await saved(page);
  await press(page, '#next');
  await press(page, '#next');
  await press(page, '#previous');
  await page.click('#favorite');
  await setting(page, 'mode', 'dark');
  await setting(page, 'text', 'large');
  await page.click('#reveal');
  await saved(page);
  return visible(page);
}

await check('closing the page and opening it again restores the exact card and answer', async () => {
  const { context, page } = await session();
  const before = await build(page);
  assert.equal(before.revealed, true);
  await page.close();
  const again = await context.newPage();
  watch(again);
  await open(again, url);
  assert.deepEqual(await visible(again), before);
  await press(again, '#next'); // forward history is still there
  await context.close();
});

await check('survives a full browser restart, and reopens offline', async () => {
  const profile = temporary('profile');
  const launch = () => chromium.launchPersistentContext(profile, { ...launchOptions, viewport: { width: 390, height: 844 } });
  let context = await launch();
  let page = context.pages()[0];
  watch(page);
  const before = await build(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  const kept = await stored(page);
  await context.close();

  context = await launch();
  page = context.pages()[0];
  watch(page);
  await open(page, url);
  // The saved card appears first; "previous" follows once its file is read.
  await page.waitForSelector('#previous:not([disabled])');
  assert.deepEqual(await visible(page), before);
  const after = await stored(page);
  assert.deepEqual(after.trail, kept.trail);
  assert.deepEqual(after.seen, kept.seen);
  assert.deepEqual(after.favorites, kept.favorites);
  await context.close();

  context = await launch();
  await context.setOffline(true);
  page = context.pages()[0];
  watch(page);
  await page.goto(url);
  await settle(page);
  await page.waitForSelector('#previous:not([disabled])');
  assert.deepEqual(await visible(page), before);
  await press(page, '#next');
  await context.close();
});

await check('collection updates keep progress, and a deleted current card is replaced', async () => {
  const { context, page } = await session({ serviceWorkers: 'block' });
  await open(page, url);
  for (let i = 0; i < 4; i += 1) await press(page, '#next');
  await saved(page);
  const kept = await stored(page);
  const removed = kept.trail.at(-1);
  const original = structuredClone(data);
  try {
    for (const [category, list] of Object.entries(data)) data[category] = list.filter((q) => q.id !== removed);
    add('wordplay', 'ما الكلمة التي تقرأ من الجهتين وتعني فاكهة؟', 'خوخ');
    writeQuestions(SITE);
    await page.reload();
    await settle(page);
    await page.waitForLoadState('networkidle');
    await saved(page);
    const now = await stored(page);
    assert.notEqual(now.session.current.id, removed);
    for (const id of kept.seen) if (id !== removed) assert.ok(now.seen.includes(id), `lost ${id}`);
    const left = everything().filter((q) => !now.seen.includes(q.id)).length;
    const shown = new Set();
    for (let i = 0; i < left; i += 1) shown.add(await press(page, '#next'));
    assert.equal(shown.size, left, 'every unseen question, the new one included, before a repeat');
    assert.ok(shown.has('ما الكلمة التي تقرأ من الجهتين وتعني فاكهة؟') || now.session.current.category === 'wordplay');
  } finally {
    for (const key of Object.keys(data)) delete data[key];
    Object.assign(data, original);
    writeQuestions(SITE);
    await context.close();
  }
});

/** Writes into the database from a page of the same site that is not the app. */
async function seed(page, version, stores) {
  await page.goto(`${url}favicon.svg`);
  await page.evaluate(
    ([v, contents]) =>
      new Promise((done, fail) => {
        const request = indexedDB.open('hazoura', v);
        request.onupgradeneeded = () => {
          const db = request.result;
          for (const name of ['session', 'preferences', 'cycles']) db.createObjectStore(name);
          for (const name of ['history', 'favorites']) db.createObjectStore(name, { keyPath: 'id' });
        };
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(Object.keys(contents), 'readwrite');
          for (const [name, records] of Object.entries(contents)) {
            for (const [key, value] of records) tx.objectStore(name).put(value, key ?? undefined);
          }
          tx.oncomplete = () => {
            db.close();
            done();
          };
          tx.onabort = () => fail(tx.error);
        };
      }),
    [version, stores],
  );
}

await check('a database from schema version 1 is upgraded with its progress intact', async () => {
  const { context, page } = await session();
  const card = data.riddles[1];
  await seed(page, 1, {
    session: [['current', { category: 'riddles', difficulty: 'all', revealed: true, cursor: 1, current: card }]],
    history: [[null, { id: '@trail', ids: [data.riddles[0].id, card.id] }], [null, { id: data.riddles[0].id }], [null, { id: card.id }]],
    favorites: [[null, { id: card.id, savedAt: 1 }]],
    preferences: [['appearance', { mode: 'dark', text: 'large' }]],
  });
  await open(page, url);
  assert.deepEqual(await visible(page), {
    question: card.question, revealed: true, favorite: 'true', category: 'riddles', canGoBack: true, mode: 'dark', text: 'large',
  });
  const now = await stored(page);
  assert.equal(now.version, 2);
  assert.ok(now.seen.includes(data.riddles[0].id));
  await context.close();
});

await check('damaged records are ignored, not fatal', async () => {
  const { context, page } = await session();
  await seed(page, 1, {
    session: [['current', { category: 42, difficulty: 'extreme', revealed: 'yes', cursor: 'x', current: { id: 5 } }]],
    history: [[null, { id: '@trail', ids: 'oops' }]],
    favorites: [[null, { id: 'gone-000001' }]],
    preferences: [['appearance', 'purple']],
    cycles: [['queue:all|all', 'not a list'], ['at:all|all', { position: -4 }]],
  });
  await open(page, url);
  assert.ok(everything().map((q) => q.question).includes(await question(page)));
  await press(page, '#next');
  await page.click('#open-favorites');
  await page.waitForFunction(() => document.getElementById('favorites-note').textContent !== '');
  await context.close();
});

await check('an interrupted save leaves the old state whole, and the next save catches up', async () => {
  const { context, page } = await session();
  await open(page, url);
  await press(page, '#next');
  await saved(page);
  const before = await stored(page);

  await page.evaluate(() => {
    const original = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function interrupted(...args) {
      const tx = original.apply(this, args);
      if (args[1] === 'readwrite') {
        IDBDatabase.prototype.transaction = original;
        queueMicrotask(() => tx.abort());
      }
      return tx;
    };
  });
  const missed = await press(page, '#next');
  await page.waitForTimeout(300);
  const during = await stored(page);
  assert.deepEqual(during.trail, before.trail);
  assert.deepEqual(during.seen, before.seen);
  assert.equal(during.session.current.id, before.session.current.id);

  await press(page, '#next');
  await saved(page);
  const after = await stored(page);
  const missedId = everything().find((q) => q.question === missed).id;
  assert.ok(after.seen.includes(missedId), 'the missed card is saved with the next one');
  assert.equal(after.trail.length, before.trail.length + 2);

  // Leaving in the middle of a save must give the old card or the new one.
  for (let i = 0; i < 4; i += 1) {
    await page.click('#next');
    await page.reload();
    await settle(page);
    await saved(page);
    const state = await stored(page);
    assert.equal(state.trail[state.session.cursor], state.session.current.id);
  }
  await context.close();
});

await check('two tabs share progress and favorites without repeats', async () => {
  const { context, page: one } = await session();
  await open(one, url);
  const two = await context.newPage();
  watch(two);
  await open(two, url);

  const shown = new Set([await question(one)]);
  for (let i = 0; i < 6; i += 1) {
    const tab = i % 2 ? two : one;
    const text = await press(tab, '#next');
    assert.ok(!shown.has(text), `repeated across tabs: ${text}`);
    shown.add(text);
    await saved(tab);
    await tab.waitForTimeout(150);
  }

  const card = await question(two);
  await two.click('#favorite');
  await one.waitForTimeout(300);
  await one.click('#open-favorites');
  await one.waitForSelector('.saved li');
  assert.equal(await one.innerText('.saved summary'), card);
  await one.click('#favorites [data-close]');

  // The last tab used decides where a new visit starts.
  const third = await context.newPage();
  watch(third);
  await open(third, url);
  assert.equal(await question(third), card);

  await third.click('#open-settings');
  await third.click('#reset');
  await third.click('#reset-yes');
  await third.waitForTimeout(400);
  assert.equal(await one.isDisabled('#previous'), true, 'other tabs forget their history too');
  await press(one, '#next');
  await saved(one);
  const state = await stored(one);
  assert.ok(state.seen.length <= 2);
  assert.equal(state.favorites.length, 1);
  await context.close();
});

await check('resetting history keeps favorites and preferences', async () => {
  const { context, page } = await session();
  await build(page);
  const before = await stored(page);
  await page.click('#open-settings');
  await page.click('#reset');
  await page.click('#reset-yes');
  await page.waitForTimeout(300);
  const after = await stored(page);
  assert.equal(after.trail.length, 1);
  assert.deepEqual(after.favorites, before.favorites);
  assert.deepEqual(after.preferences, before.preferences);
  assert.equal(after.session.category, 'riddles');
  assert.deepEqual(after.cycleKeys, []);
  await context.close();
});

await check('progress saved by the LocalStorage version is carried over', async () => {
  const { context, page } = await session();
  await page.goto(`${url}favicon.svg`);
  const card = data.riddles[2];
  await page.evaluate((q) => {
    localStorage.setItem('hazoura:deck', JSON.stringify({ seen: [q.id], history: [q.id], cursor: 0 }));
    localStorage.setItem('hazoura:favorites', JSON.stringify([q.id]));
    localStorage.setItem('hazoura:settings', JSON.stringify({ category: 'riddles', difficulty: 'all', mode: 'dark', text: 'standard' }));
    localStorage.setItem('hazoura:current', JSON.stringify(q));
  }, card);
  await open(page, url);
  assert.equal(await question(page), card.question);
  assert.equal(await page.getAttribute('#favorite', 'aria-pressed'), 'true');
  assert.equal(await page.getAttribute('html', 'data-mode'), 'dark');
  assert.equal(await page.evaluate(() => localStorage.getItem('hazoura:deck')), null);
  await context.close();
});

await check('with storage unavailable the cards still work', async () => {
  const { context, page } = await session();
  await context.addInitScript(() => {
    indexedDB.open = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
  });
  await open(page, url);
  await press(page, '#next');
  await page.click('#favorite');
  await page.click('#reveal');
  assert.equal(await page.isVisible('#answer'), true);
  await page.click('#open-favorites');
  await page.waitForSelector('.saved li');
  await context.close();
});

await browser.close();
server.close();
report.finish();

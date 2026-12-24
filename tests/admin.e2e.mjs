/** The admin page, and how its changes reach the card page. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  SHOTS, chromium, createReport, data, everything, launchOptions, makeSite, open, press,
  question, saved, start, stored, temporary,
} from './harness.mjs';
import { unzip } from '../admin/zip.js';
import { validate } from '../tools/validate-questions.mjs';
import { writeXlsx } from '../admin/xlsx.js';
import { readFiles } from '../admin/import.js';

const SITE = makeSite();
const { server, url } = await start(SITE);
const report = createReport();
const { watch, check } = report;
const profile = temporary('admin-profile');
const launch = () => chromium.launchPersistentContext(profile, { ...launchOptions, viewport: { width: 1200, height: 900 }, acceptDownloads: true });
let context = await launch();
let admin = context.pages()[0];
watch(admin);

const total = () => everything().length;
const digits = (text) => Number(text.replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/\D/g, ''));
const count = async () => digits(await admin.innerText('#total'));
const rows = () => admin.locator('#rows .row');
const row = (text) => admin.locator('#rows .row', { has: admin.locator('.row-question', { hasText: text }) });
async function openAdmin(page = admin) {
  await page.goto(`${url}admin/`);
  await page.waitForSelector('#add:not([disabled])');
}
async function search(text) {
  await admin.fill('#query', text);
  await admin.waitForTimeout(300);
}
async function filter(id, value) {
  await admin.selectOption(`#filter-${id}`, value);
  await admin.waitForTimeout(100);
}
async function fill(fields) {
  for (const [name, value] of Object.entries(fields)) {
    const field = admin.locator(`#editor [name="${name}"]`);
    if (name === 'category' || name === 'difficulty') await field.selectOption(value);
    else await field.fill(value);
  }
}
/** The toast may still be up from the last action, so wait on the count. */
const counted = (value) => admin.waitForFunction(
  (expected) => Number(document.getElementById('total').textContent.replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/\D/g, '')) === expected,
  value,
);
const closed = (id) => admin.waitForFunction((name) => !document.getElementById(name).open, id);

const NEW = 'ما الشيء الذي يمشي بلا قدمين ويبكي بلا عينين؟';

await check('/admin opens, shows the count, and the card page has no link to it', async () => {
  await admin.goto(`${url}admin`);
  await admin.waitForSelector('#add:not([disabled])');
  assert.equal(new URL(admin.url()).pathname, '/admin/');
  assert.equal(await count(), total());
  assert.equal(await rows().count(), total());
  const card = await context.newPage();
  watch(card);
  await open(card, url);
  assert.equal(await card.locator('a[href*="admin"]').count(), 0);
  await card.close();
});

await check('/admin without the slash is styled and working, online and offline', async () => {
  const styled = () => admin.evaluate(() => ({
    path: location.pathname,
    centred: getComputedStyle(document.querySelector('.admin')).maxWidth !== 'none',
    ready: !document.getElementById('add').disabled,
  }));
  const good = { path: '/admin/', centred: true, ready: true };
  await admin.goto(`${url}admin`);
  await admin.waitForSelector('#add:not([disabled])');
  assert.deepEqual(await styled(), good);
  await admin.evaluate(() => navigator.serviceWorker.register('../sw.js').then(() => navigator.serviceWorker.ready));
  await context.setOffline(true);
  try {
    await admin.goto(`${url}admin`);
    await admin.waitForSelector('#add:not([disabled])');
    assert.deepEqual(await styled(), good);
  } finally {
    await context.setOffline(false);
  }
});

await check('adding: required fields, religious source, live preview', async () => {
  await admin.click('#add');
  await admin.click('#save');
  assert.match(await admin.innerText('#editor-errors'), /السؤال ناقص/);
  await fill({ question: 'كم عدد الصلوات المفروضة في اليوم؟', answer: 'خمس', category: 'islamic' });
  await admin.click('#save');
  assert.match(await admin.innerText('#editor-errors'), /مصدر/);
  assert.equal(await admin.innerText('#preview-question'), 'كم عدد الصلوات المفروضة في اليوم؟');
  assert.equal(await admin.isVisible('#preview-answer'), false);
  await admin.click('#preview-flip');
  assert.equal(await admin.innerText('#preview-answer-text'), 'خمس');
  await admin.click('#editor [data-close]');

  await admin.click('#add');
  await fill({ question: NEW, answer: 'السحاب', category: 'wordplay', difficulty: 'medium', explanation: 'يمطر.' });
  await admin.click('#save');
  await closed('editor');
  assert.equal(await count(), total() + 1);
  assert.match(await rows().first().innerText(), /wordplay-000001/);
  assert.match(await rows().first().innerText(), /جديد غير منشور/);
  assert.match(await admin.innerText('#local'), /غير منشورة: ١/);
});

let card;
await check('the new question is playable at once on this device', async () => {
  card = await context.newPage();
  watch(card);
  await open(card, url);
  await card.selectOption('#category', 'wordplay');
  await card.waitForFunction((t) => document.getElementById('question').textContent === t, NEW);
});

await check('editing keeps the id and updates an open card page', async () => {
  await search('يبكي بلا عينين');
  assert.equal(await rows().count(), 1);
  await row(NEW).getByRole('button', { name: /^تعديل/ }).click();
  await fill({ answer: 'الغيمة' });
  await admin.click('#save');
  await closed('editor');
  assert.match(await rows().first().innerText(), /wordplay-000001/);
  await card.waitForFunction(() => document.getElementById('answer-text').textContent === 'الغيمة');
  await search('');
});

await check('duplicates: exact is refused, similar needs a second yes', async () => {
  await admin.click('#add');
  await fill({ question: 'ما الشَّيء الذى يمشي بلا قدمين ويبكي بلا عينين', answer: 'x', category: 'riddles' });
  await admin.click('#save');
  assert.match(await admin.innerText('#editor-errors'), /موجود من قبل/);
  await fill({ question: 'ما الشيء الذي يمشي بلا قدمين ويبكي بلا عينين أبدا؟', answer: 'الغيمة' });
  await admin.click('#save');
  assert.match(await admin.innerText('#editor-errors'), /مشابه/);
  await admin.click('#save');
  await closed('editor');
  await filter('status', 'duplicates');
  await admin.waitForSelector('.row-similar');
  assert.equal(await rows().count(), 2);
  await filter('status', 'all');
});

await check('deleting can be undone at once, or restored later', async () => {
  const before = await count();
  const text = data.riddles[1].question;
  await row(text).getByRole('button', { name: /^حذف/ }).click();
  await counted(before - 1);
  await admin.click('#undo');
  await counted(before);

  await row(text).getByRole('button', { name: /^حذف/ }).click();
  await counted(before - 1);
  await openAdmin();
  assert.equal(await count(), before - 1, 'a deletion survives a reload');
  await filter('status', 'deleted');
  await row(text).getByRole('button', { name: /^استعادة/ }).click();
  await admin.waitForTimeout(200);
  assert.equal(await rows().count(), 0);
  await filter('status', 'all');
  assert.equal(await count(), before);
});

await check('search and filters combine', async () => {
  await filter('category', 'logic');
  assert.equal(await rows().count(), data.logic.length);
  await filter('difficulty', 'hard');
  assert.equal(await rows().count(), 1);
  await filter('difficulty', 'all');
  await search('المركز الثاني');
  assert.equal(await rows().count(), 1);
  await search('لا يوجد هذا');
  assert.match(await admin.innerText('#empty'), /لا توجد أسئلة تطابق/);
  await search('');
  await filter('category', 'all');
});

await check('bulk edit, bulk delete, and undo', async () => {
  await filter('category', 'riddles');
  const many = await rows().count();
  await admin.check('#select-page');
  await admin.click('#bulk-edit');
  await admin.selectOption('#bulk-form [name="difficulty"]', 'hard');
  await admin.click('#bulk-form [type="submit"]');
  await closed('bulk-dialog');
  await filter('difficulty', 'hard');
  assert.equal(await rows().count(), many);

  await admin.check('#select-page');
  await admin.click('#bulk-edit');
  await admin.selectOption('#bulk-form [name="category"]', 'islamic');
  await admin.click('#bulk-form [type="submit"]');
  assert.match(await admin.innerText('#bulk-errors'), /مصدر/);
  await admin.click('#bulk-dialog [data-close]');

  await admin.click('#bulk-delete');
  await admin.waitForTimeout(200);
  assert.equal(await rows().count(), 0);
  await admin.click('#undo');
  await admin.waitForTimeout(300);
  assert.equal(await rows().count(), many);
  await filter('difficulty', 'all');
  await filter('category', 'all');
});

await check('importing reports what it will do before doing it', async () => {
  const before = await count();
  const file = [
    { question: 'ما الحيوان الذي يلقب بسفينة الصحراء؟', answer: 'الجمل', category: 'science', difficulty: 'easy' },
    { ...data.mathematics[0], answer: '٦' },
    data.science[0],
    { question: data.logic[1].question, answer: 'x', category: 'logic', difficulty: 'easy' },
    { question: 'بلا جواب', category: 'logic', difficulty: 'easy' },
  ];
  await admin.setInputFiles('#import-file', { name: 'batch.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
  await admin.waitForSelector('#import-dialog[open]');
  const numbers = await admin.locator('#import-summary strong').allInnerTexts();
  assert.deepEqual(numbers, ['١', '١', '١', '١', '١']);
  assert.equal(await count(), before, 'nothing changes before confirming');
  await admin.click('#import-apply');
  await closed('import-dialog');
  assert.equal(await count(), before + 1);

  await admin.setInputFiles('#import-file', { name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{oops') });
  await admin.waitForSelector('#import-dialog[open]');
  assert.match(await admin.innerText('#import-details'), /تعذّرت قراءة الملف/);
  assert.equal(await admin.isDisabled('#import-apply'), true);
  await admin.click('#import-dialog [data-close]');
});

await check('an Excel file: template, defaults for blank columns, row numbers, dropping and pasting', async () => {
  const before = await count();
  const [fromPage] = await Promise.all([admin.waitForEvent('download'), admin.click('#template-page')]);
  assert.equal(fromPage.suggestedFilename(), 'hazoura-template.xlsx');
  await admin.click('#import');
  const [template] = await Promise.all([admin.waitForEvent('download'), admin.click('#template-xlsx')]);
  assert.equal(template.suggestedFilename(), 'hazoura-template.xlsx');
  const empty = await readFiles([new File([readFileSync(await template.path())], 't.xlsx')], []);
  assert.deepEqual(empty.failures, []);

  const book = writeXlsx([{
    name: 'الأسئلة',
    rows: [
      ['السؤال', 'الإجابة', 'القسم', 'المستوى'],
      ['ما الكوكب الملقب بالكوكب الأحمر؟', 'المريخ', 'العلوم والطبيعة', 'سهل'],
      ['ما أكبر محيط في العالم؟', 'الهادئ', '', ''],
      ['ما عاصمة اليابان؟', 'طوكيو', 'قسم مجهول', 'سهل'],
    ],
  }]);
  const buffer = Buffer.from(await book.arrayBuffer());
  await admin.setInputFiles('#import-file', { name: 'list.xlsx', mimeType: book.type, buffer });
  await admin.waitForSelector('#import-summary li');
  const numbers = () => admin.locator('#import-summary strong').allInnerTexts();
  // No category chosen yet: that row waits, apart from the broken one.
  assert.deepEqual(await numbers(), ['١', '٠', '٠', '٠', '١', '١']);
  assert.equal(await admin.innerText('#import-apply'), 'استورد ١ واترك ١ بلا قسم');
  assert.match(await admin.innerText('#import-details'), /صف ٤: القسم غير معروف \(قسم مجهول\)/);
  assert.equal(await admin.isVisible('#import-category'), true);
  await admin.selectOption('#import-category', 'general');
  assert.deepEqual(await numbers(), ['٢', '٠', '٠', '٠', '١']);
  await admin.click('#import-apply');
  await closed('import-dialog');
  await counted(before + 2);

  // Dropped on the page, without opening anything first.
  await admin.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['[{"السؤال":"ما أطول نهر في العالم؟","الإجابة":"النيل","القسم":"معلومات عامة"}]'], 'drop.json'));
    for (const type of ['dragenter', 'dragover', 'drop']) document.body.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }));
  });
  await admin.waitForSelector('#import-apply:not([disabled])');
  await admin.click('#import-apply');
  await closed('import-dialog');
  await counted(before + 3);

  await admin.click('#import');
  await admin.click('#import-help summary');
  await admin.fill('#import-text', '[{"question":"كم عدد قارات العالم؟","answer":7,"category":"general","difficulty":"سهل"}]');
  await admin.click('#import-read');
  await admin.waitForSelector('#import-apply:not([disabled])');
  await admin.click('#import-apply');
  await closed('import-dialog');
  await counted(before + 4);
});

await check('changes survive a browser restart', async () => {
  const before = await count();
  const waiting = await admin.innerText('#local');
  await context.close();
  context = await launch();
  admin = context.pages()[0];
  watch(admin);
  await openAdmin();
  assert.equal(await count(), before);
  assert.equal(await admin.innerText('#local'), waiting);
});

await check('exported files replace the published ones without losing progress', async () => {
  card = await context.newPage();
  watch(card);
  await open(card, url);
  await card.selectOption('#category', 'all');
  await saved(card);
  for (let i = 0; i < 5; i += 1) await press(card, '#next');
  await card.click('#favorite');
  await saved(card);
  const kept = await stored(card);
  const shown = await question(card);
  await card.close();

  const expected = await count();
  await admin.click('#export');
  const [download] = await Promise.all([admin.waitForEvent('download'), admin.click('#export-zip')]);
  assert.equal(download.suggestedFilename(), 'hazoura-questions.zip');
  const files = await unzip(new Uint8Array(readFileSync(await download.path())).buffer);
  assert.ok(Object.keys(files).includes('questions/index.json'));
  for (const [path, text] of Object.entries(files)) writeFileSync(join(SITE, path), text);
  const result = validate(join(SITE, 'questions'));
  assert.deepEqual(result.errors, []);
  assert.equal(result.count, expected);

  const [single] = await Promise.all([
    admin.waitForEvent('download'),
    (async () => {
      await admin.selectOption('#export-category', 'wordplay');
      await admin.click('#export-one');
    })(),
  ]);
  assert.equal(single.suggestedFilename(), 'wordplay.json');
  assert.equal(readFileSync(await single.path(), 'utf8'), files['questions/wordplay.json']);
  await admin.click('#export-dialog [data-close]');

  // "Published": the admin now finds nothing left to publish.
  await openAdmin();
  assert.equal(await count(), expected);
  assert.match(await admin.innerText('#local'), /^التغييرات هنا/);

  card = await context.newPage();
  watch(card);
  await open(card, url);
  await card.waitForTimeout(500);
  assert.equal(await question(card), shown);
  const now = await stored(card);
  assert.deepEqual(now.trail, kept.trail);
  assert.deepEqual(now.seen, kept.seen);
  assert.deepEqual(now.favorites, kept.favorites);
  await press(card, '#next');
  await card.close();
});

await check('fits a phone, with large text, without sideways scroll', async () => {
  await admin.setViewportSize({ width: 360, height: 740 });
  for (const text of ['standard', 'large']) {
    await admin.evaluate((value) => {
      if (value === 'large') document.documentElement.dataset.text = 'large';
    }, text);
    await admin.check('#select-page');
    for (const dialog of [null, '#add', '#import', '#export', '#bulk-edit']) {
      if (dialog) await admin.click(dialog);
      const bad = await admin.evaluate(() => {
        const out = [];
        const root = document.documentElement;
        if (root.scrollWidth > root.clientWidth) out.push(`page ${root.scrollWidth} > ${root.clientWidth}`);
        for (const el of document.querySelectorAll('button, input, select, textarea')) {
          const box = el.getBoundingClientRect();
          if (box.width && (box.left < -1 || box.right > root.clientWidth + 1)) out.push(`${el.id || el.name || el.textContent} off screen`);
        }
        return out;
      });
      assert.deepEqual(bad, [], `${text} ${dialog}`);
      if (dialog) await admin.keyboard.press('Escape');
    }
    await admin.uncheck('#select-page');
  }
  await admin.evaluate(() => delete document.documentElement.dataset.text);
});

if (SHOTS) {
  const shot = (name) => admin.screenshot({ path: join(SHOTS, `${name}.png`) });
  await admin.emulateMedia({ reducedMotion: 'reduce' });
  await admin.setViewportSize({ width: 1200, height: 800 });
  await openAdmin();
  await row(data.riddles[0].question).getByRole('button', { name: /^تعديل/ }).click();
  await shot('admin-editor');
  await admin.click('#editor [data-close]');
  await row(data.riddles[1].question).getByRole('button', { name: /^حذف/ }).click();
  await admin.waitForSelector('#toast:not([hidden])');
  await admin.locator('#rows input').first().check();
  await shot('admin-list');
  await admin.setViewportSize({ width: 390, height: 844 });
  await openAdmin();
  await shot('admin-phone');
}
await context.close();

await check('100,000 questions: loads, searches, pages and edits quickly', async () => {
  const SIZE = 100000;
  const big = makeSite();
  const letters = 'بتثجحخدذرزسشصضطظعغفقكلمنهوي';
  let seed = 7;
  const random = (n) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  const words = Array.from({ length: 20000 }, () => Array.from({ length: 3 + random(4) }, () => letters[random(letters.length)]).join(''));
  const sentence = () => Array.from({ length: 6 }, () => words[random(words.length)]).join(' ');
  const { exportFiles } = await import('../admin/collection.js');
  const categories = JSON.parse(readFileSync(join(big, 'questions/index.json'), 'utf8')).categories;
  const questions = Array.from({ length: SIZE }, (_, i) => ({
    id: `general-${String(i + 1).padStart(6, '0')}`,
    question: `ما ${sentence()}؟`,
    answer: words[random(words.length)],
    category: categories[i % categories.length].id,
    difficulty: ['easy', 'medium', 'hard'][i % 3],
    ...(categories[i % categories.length].id === 'islamic' ? { source: 'اختبار' } : {}),
  }));
  const files = exportFiles(categories.map(({ id, name }) => ({ id, name })), questions);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(big, 'questions', name), text);

  const second = await start(big);
  const browser = await chromium.launch(launchOptions);
  const page = await browser.newPage();
  watch(page);
  page.setDefaultTimeout(60000);
  const time = async (label, run) => {
    const t = Date.now();
    await run();
    const ms = Date.now() - t;
    console.log(`      ${label}: ${ms} ms`);
    return ms;
  };
  try {
    assert.ok(await time('admin load', async () => {
      await page.goto(`${second.url}admin/`);
      await page.waitForSelector('#add:not([disabled])');
    }) < 15000);
    assert.equal(await page.locator('.row').count(), 50);
    assert.ok(await time('search', async () => {
      await page.fill('#query', questions[77777].question.slice(3, 20));
      await page.waitForFunction(() => document.querySelectorAll('.row').length < 50);
    }) < 2000);
    await page.fill('#query', '');
    await page.waitForFunction(() => document.querySelectorAll('.row').length === 50);
    assert.ok(await time('next page', () => page.click('#page-next')) < 1000);
    assert.ok(await time('delete one', async () => {
      await page.locator('.row').first().getByRole('button', { name: /^حذف/ }).click();
      await page.waitForSelector('#toast:not([hidden])');
    }) < 2000);
    await page.click('#undo');
    await page.check('#select-page');
    await page.click('#select-all');
    await time('delete all 100,000 in batches', async () => {
      await page.click('#bulk-delete');
      await page.waitForFunction(() => document.querySelectorAll('.row').length === 0, null, { timeout: 120000 });
    });
    await time('undo it', async () => {
      await page.click('#undo');
      await page.waitForFunction(() => document.querySelectorAll('.row').length === 50, null, { timeout: 120000 });
    });
    await time('duplicate scan', async () => {
      await page.selectOption('#filter-status', 'duplicates');
      await page.waitForFunction(() => !document.getElementById('rows').hasAttribute('aria-busy'), null, { timeout: 120000 });
    });

    const play = await browser.newPage();
    watch(play);
    play.setDefaultTimeout(60000);
    await time('card page first card', () => open(play, second.url));
    await time('card page, first "next" with everything loaded', () => press(play, '#next'));
    assert.ok(await time('card page, later "next"', () => press(play, '#next')) < 1000);
  } finally {
    await browser.close();
    second.server.close();
  }
});

server.close();
report.finish();

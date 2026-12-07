import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCollection, exportFiles } from '../admin/collection.js';
import { unzip, zip } from '../admin/zip.js';
import { validate } from '../tools/validate-questions.mjs';

const CATEGORIES = [{ id: 'riddles', name: 'حزازير' }, { id: 'islamic', name: 'دينية' }];
const q = (n, extra = {}) => ({
  id: `riddle-${String(n).padStart(6, '0')}`,
  question: `ما الشيء رقم ${n} الذي نسأل عنه؟`,
  answer: `جواب ${n}`,
  category: 'riddles',
  difficulty: 'easy',
  ...extra,
});

test('edits keep ids, deletions can be restored, publishing clears them', () => {
  const published = [q(1), q(2)];
  const collection = createCollection(CATEGORIES, published, new Map());
  collection.apply([collection.put({ ...q(1), answer: 'جديد' }), collection.put(q(3)), collection.remove('riddle-000002')]);
  assert.equal(collection.unpublished(), 3);
  assert.deepEqual([...collection.live()].map((x) => x.id), ['riddle-000001', 'riddle-000003']);
  assert.deepEqual(collection.filter({ status: 'deleted' }), ['riddle-000002']);
  assert.equal(collection.filter({})[0], 'riddle-000003', 'new ones are listed first');

  // The same edits against files that now contain them.
  const live = createCollection(CATEGORIES, [...collection.live()], new Map(collection.edits));
  assert.equal(live.redundant().length, 3);

  collection.apply([collection.restore('riddle-000002')]);
  assert.equal(collection.count(), 3);
  assert.equal(collection.edits.has('riddle-000002'), false);
});

test('a never published question can be deleted and restored', () => {
  const collection = createCollection(CATEGORIES, [], new Map());
  collection.apply([collection.put(q(1))]);
  collection.apply([collection.remove('riddle-000001')]);
  assert.equal(collection.unpublished(), 0);
  assert.deepEqual(collection.redundant(), []);
  collection.apply([collection.restore('riddle-000001')]);
  assert.equal(collection.count(), 1);
});

test('search ignores spelling variants and filters combine', () => {
  const collection = createCollection(CATEGORIES, [
    q(1, { question: 'أين تقع المَدِينَةُ؟' }),
    q(2, { difficulty: 'hard', answer: 'المدينه' }),
    q(3),
  ], new Map());
  assert.deepEqual(collection.filter({ query: 'المدينه' }), ['riddle-000001', 'riddle-000002']);
  assert.deepEqual(collection.filter({ query: 'المدينة', difficulty: 'hard' }), ['riddle-000002']);
  assert.deepEqual(collection.filter({ query: 'riddle-000003' }), ['riddle-000003']);
});

test('import sorts records into add, update, same, duplicate and invalid', () => {
  const collection = createCollection(CATEGORIES, [q(1), q(2)], new Map());
  let next = 100;
  const { id, ...noId } = q(50);
  const plan = collection.planImport([
    q(1), // unchanged
    { ...q(2), answer: 'آخر' }, // update
    noId, // add, gets an id
    q(60, { question: q(1).question }), // duplicate
    q(61, { category: 'islamic' }), // no source
    q(62, { extra: 'x' }),
    'nonsense',
  ], () => `riddle-000${next++}`);
  assert.equal(plan.same, 1);
  assert.deepEqual(plan.update.map((x) => x.id), ['riddle-000002']);
  assert.deepEqual(plan.add.map((x) => x.id), ['riddle-000100']);
  assert.equal(plan.duplicate.length, 1);
  assert.equal(plan.invalid.length, 3);
});

test('numbers of deleted questions are not handed out again', () => {
  const collection = createCollection(CATEGORIES, [q(1), q(7)], new Map());
  assert.equal(collection.nextNumber('riddle'), 8);
  assert.equal(collection.nextNumber('riddle', 20), 21);
});

test('large categories are split, and the exported folder passes validation', async () => {
  const questions = Array.from({ length: 300 }, (_, i) => q(i + 1, { question: `${'سؤال طويل '.repeat(8)}${'ا'.repeat(i % 7)} ${i}؟` }));
  const files = exportFiles(CATEGORIES, questions, 8000);
  const index = JSON.parse(files['index.json']);
  assert.ok(index.categories[0].files.length > 1);
  assert.equal(index.categories[1].file, 'islamic.json');
  assert.ok(Object.values(files).every((text) => Buffer.byteLength(text) <= 8000));

  const blob = zip(Object.fromEntries(Object.entries(files).map(([k, v]) => [`questions/${k}`, v])));
  const back = await unzip(await blob.arrayBuffer());
  assert.deepEqual(Object.keys(back).sort(), Object.keys(files).map((f) => `questions/${f}`).sort());

  const root = mkdtempSync(join(tmpdir(), 'hazoura-export-'));
  try {
    mkdirSync(join(root, 'questions'));
    for (const [path, text] of Object.entries(back)) writeFileSync(join(root, path), text);
    const result = validate(join(root, 'questions'));
    assert.deepEqual(result.errors, []);
    assert.equal(result.count, 300);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

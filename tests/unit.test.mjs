import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Deck, MAX_HISTORY } from '../scripts/questions.js';
import { normalize, validate } from '../tools/validate-questions.mjs';

const ALL = { category: 'all', difficulty: 'all' };
const make = (n, category = 'riddles', difficulty = 'easy', start = 1) =>
  Array.from({ length: n }, (_, i) => ({
    id: `${category}-${String(start + i).padStart(6, '0')}`,
    question: `سؤال ${category} ${start + i}`,
    answer: 'جواب',
    category,
    difficulty,
  }));

function deckOf(questions, saved) {
  const deck = new Deck(saved);
  deck.add(questions);
  return deck;
}

test('every question is shown once before any repeats', () => {
  const deck = deckOf(make(50));
  for (let cycle = 0; cycle < 3; cycle += 1) {
    const ids = new Set(Array.from({ length: 50 }, () => deck.next(ALL).id));
    assert.equal(ids.size, 50, `cycle ${cycle + 1}`);
  }
});

test('a new cycle does not start with what was just shown', () => {
  for (let run = 0; run < 200; run += 1) {
    const deck = deckOf(make(10));
    const first = Array.from({ length: 10 }, () => deck.next(ALL).id);
    assert.ok(!first.slice(-5).includes(deck.next(ALL).id));
  }
});

test('a pool of two alternates, and a pool of one still works', () => {
  const two = deckOf(make(2));
  let last = two.next(ALL).id;
  for (let i = 0; i < 20; i += 1) {
    const id = two.next(ALL).id;
    assert.notEqual(id, last);
    last = id;
  }
  const one = deckOf(make(1));
  assert.equal(one.next(ALL).id, one.next(ALL).id);
});

test('filters are respected, and another category keeps its progress', () => {
  const deck = deckOf([...make(5, 'riddles'), ...make(5, 'logic', 'hard')]);
  const logic = { category: 'logic', difficulty: 'all' };
  const riddles = { category: 'riddles', difficulty: 'all' };
  const seenLogic = [deck.next(logic), deck.next(logic)];
  assert.ok(seenLogic.every((q) => q.category === 'logic'));
  for (let i = 0; i < 12; i += 1) assert.equal(deck.next(riddles).category, 'riddles');
  assert.ok(seenLogic.every((q) => deck.seen.has(q.id)));
  assert.equal(deck.next({ category: 'all', difficulty: 'hard' }).difficulty, 'hard');
  assert.equal(deck.next({ category: 'riddles', difficulty: 'hard' }), null);
});

test('previous and next walk the same history', () => {
  const deck = deckOf(make(20));
  const shown = [deck.next(ALL).id, deck.next(ALL).id, deck.next(ALL).id];
  assert.equal(deck.previous(ALL).id, shown[1]);
  assert.equal(deck.previous(ALL).id, shown[0]);
  assert.equal(deck.previous(ALL), null);
  assert.equal(deck.next(ALL).id, shown[1]);
  assert.equal(deck.next(ALL).id, shown[2]);
  assert.ok(!shown.includes(deck.next(ALL).id));
});

test('saved state restores the current question, history and seen list', () => {
  const questions = make(30);
  const deck = deckOf(questions);
  for (let i = 0; i < 10; i += 1) deck.next(ALL);
  deck.previous(ALL);
  const restored = deckOf(questions, JSON.parse(JSON.stringify(deck.serialize())));
  assert.equal(restored.current().id, deck.current().id);
  assert.deepEqual([...restored.seen], [...deck.seen]);
  restored.next(ALL);
  const unseen = Array.from({ length: 20 }, () => restored.next(ALL).id);
  assert.ok(unseen.every((id) => !deck.seen.has(id)));
});

test('newly added questions come before any repeat', () => {
  const deck = deckOf(make(10));
  for (let i = 0; i < 10; i += 1) deck.next(ALL);
  deck.add(make(3, 'riddles', 'easy', 11));
  const ids = [deck.next(ALL).id, deck.next(ALL).id, deck.next(ALL).id].sort();
  assert.deepEqual(ids, ['riddles-000011', 'riddles-000012', 'riddles-000013']);
});

test('a partly loaded collection never starts a new cycle early', () => {
  const deck = deckOf(make(2));
  deck.next(ALL, false);
  deck.next(ALL, false);
  assert.equal(deck.next(ALL, false), null);
  assert.equal(deck.seen.size, 2);
});

test('history is capped and reset keeps the card on screen', () => {
  const deck = deckOf(make(MAX_HISTORY + 50));
  for (let i = 0; i < MAX_HISTORY + 20; i += 1) deck.next(ALL);
  assert.equal(deck.history.length, MAX_HISTORY);
  const current = deck.currentId;
  deck.reset();
  assert.equal(deck.currentId, current);
  assert.deepEqual([...deck.seen], [current]);
  assert.equal(deck.hasPrevious(ALL), false);
});

test('each filter keeps its own shuffled queue and position', () => {
  const deck = deckOf([...make(6), ...make(6, 'logic')]);
  const logic = { category: 'logic', difficulty: 'all' };
  deck.next(ALL);
  deck.next(logic);
  const saved = JSON.parse(JSON.stringify(deck.serialize()));
  assert.deepEqual(Object.keys(saved.cycles).sort(), ['all|all', 'logic|all']);
  const restored = deckOf([...make(6), ...make(6, 'logic')], saved);
  const { queue, position } = restored.cycles.get('all|all');
  const expected = queue.slice(position).find((id) => !restored.seen.has(id));
  assert.equal(restored.next(ALL).id, expected, 'the saved order is followed');
});

test('removed questions are passed over and new ones join the queue', () => {
  const deck = deckOf(make(10));
  const first = [deck.next(ALL).id, deck.next(ALL).id];
  const kept = make(10).filter((q, i) => i !== 5 && i !== 6);
  deck.replace([...kept, ...make(4, 'riddles', 'easy', 11)]);
  const remaining = deck.byId.size - first.filter((id) => deck.byId.has(id)).length;
  const rest = Array.from({ length: remaining }, () => deck.next(ALL).id);
  assert.equal(new Set(rest).size, remaining);
  assert.ok(rest.every((id) => !first.includes(id) && deck.byId.has(id)));
});

test('changes are handed to storage once, and again after a failed save', () => {
  const deck = deckOf(make(5));
  deck.next(ALL);
  const first = deck.takeChanges();
  assert.equal(first.added.length, 1);
  assert.equal(first.queues.length, 1);
  assert.deepEqual(deck.takeChanges().added, []);
  deck.retry(first);
  assert.deepEqual(deck.takeChanges().added, first.added);
});

test('damaged saved state is survivable', () => {
  const deck = deckOf(make(3), { seen: 'x', history: 7, cursor: 99 });
  assert.ok(deck.next(ALL));
});

test('normalisation folds spelling variants', () => {
  assert.equal(normalize('مَا هِيَ الأُمّـةُ؟'), normalize('ما هي الامه'));
});

test('validator reports each kind of problem', () => {
  const folder = mkdtempSync(join(tmpdir(), 'hazoura-'));
  const put = (file, data) => writeFileSync(join(folder, file), JSON.stringify(data));
  try {
    put('index.json', { categories: [
      { id: 'riddles', name: 'حزازير', file: 'riddles.json' },
      { id: 'islamic', name: 'دينية', file: 'islamic.json' },
    ] });
    const base = { id: 'riddle-000001', question: 'ما الشيء الذي كلما أخذت منه كبر؟', answer: 'الحفرة', category: 'riddles', difficulty: 'easy' };
    put('riddles.json', [
      base,
      { ...base, question: 'سؤال آخر مختلف تماما؟' },
      { ...base, id: 'riddle-000002', question: 'ما الشىء الذى كلما أخذت منه كَبُر' },
      { ...base, id: 'riddle-000003', question: 'من أنا؟', answer: ' ' },
      { ...base, id: 'riddle-000004', question: 'من هو؟', category: 'nope' },
      { ...base, id: 'riddle-000005', question: 'أين هو؟', difficulty: 'extreme' },
      { ...base, id: 'riddle-000006', question: 'ما الشيء الذي كلما أخذت منه كبر وزاد؟' },
    ]);
    put('islamic.json', [{ ...base, id: 'islamic-000001', category: 'islamic', question: 'كم عدد أركان الإسلام؟' }]);
    const { errors, warnings } = validate(folder);
    const all = errors.join('\n');
    for (const expected of ['duplicate id', 'duplicate question', 'non-empty', 'does not belong', 'invalid difficulty', 'need a "source"']) {
      assert.ok(all.includes(expected), `missing: ${expected}`);
    }
    assert.ok(warnings.some((w) => w.startsWith('near-duplicate')));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('the shipped question files are valid', () => {
  const { errors } = validate(new URL('../questions', import.meta.url).pathname);
  assert.deepEqual(errors, []);
});

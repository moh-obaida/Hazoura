/**
 * Question loading and the selection engine.
 *
 * Each filter combination keeps its own shuffled queue and position. A question
 * already shown under any filter is skipped, so nothing repeats until the pool
 * of the current filter is used up. New questions are shuffled into what is left
 * of a queue; deleted ones are passed over.
 */

import { DIFFICULTIES } from './text.js';

export { DIFFICULTIES };

export const MAX_HISTORY = 200;
const MAX_COOLDOWN = 30;

export function matches(question, filters) {
  if (!question) return false;
  if (filters.category !== 'all' && question.category !== filters.category) return false;
  if (filters.difficulty !== 'all' && question.difficulty !== filters.difficulty) return false;
  return true;
}

const noChanges = () => ({ cleared: false, added: new Set(), removed: new Set(), queues: new Set(), positions: new Set() });

export class Deck {
  constructor(saved, random = Math.random) {
    this.random = random;
    this.byId = new Map();
    this.version = 0; // bumps whenever the collection changes
    this.changes = noChanges(); // what still needs saving
    this.restore(saved);
  }

  /** Takes over saved progress (at start, or after another tab saved). */
  restore(saved) {
    this.seen = new Set(Array.isArray(saved?.seen) ? saved.seen : []);
    this.history = Array.isArray(saved?.history) ? saved.history.slice(-MAX_HISTORY) : [];
    const cursor = Number.isInteger(saved?.cursor) ? saved.cursor : this.history.length - 1;
    this.cursor = Math.max(-1, Math.min(cursor, this.history.length - 1));
    this.restoreCycles(saved?.cycles);
  }

  restoreCycles(cycles) {
    this.cycles = new Map();
    for (const [key, cycle] of Object.entries(cycles ?? {})) {
      if (!Array.isArray(cycle?.queue)) continue;
      const position = Number.isInteger(cycle.position) && cycle.position >= 0 ? cycle.position : 0;
      const round = Number.isInteger(cycle.round) && cycle.round > 0 ? cycle.round : 1;
      this.cycles.set(key, { queue: [...cycle.queue], position, round, version: -1 });
    }
  }

  add(questions) {
    for (const question of questions) this.byId.set(question.id, question);
    if (questions.length) this.version += 1;
  }

  replace(questions) {
    this.byId.clear();
    this.version += 1;
    this.add(questions);
  }

  get currentId() {
    return this.history[this.cursor] ?? null;
  }

  current() {
    return this.byId.get(this.currentId) ?? null;
  }

  pool(filters) {
    const pool = [];
    for (const question of this.byId.values()) {
      if (matches(question, filters)) pool.push(question);
    }
    return pool;
  }

  see(id) {
    this.seen.add(id);
    this.changes.removed.delete(id);
    this.changes.added.add(id);
  }

  unsee(id) {
    if (!this.seen.delete(id)) return;
    this.changes.added.delete(id);
    this.changes.removed.add(id);
  }

  /** A shuffled order, with what was shown most recently moved to the end. */
  order(ids) {
    const list = [...ids];
    for (let i = list.length - 1; i > 0; i -= 1) {
      const j = Math.floor(this.random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    const cooldown = Math.min(MAX_COOLDOWN, Math.floor(list.length / 2));
    const recent = new Set(cooldown ? this.history.slice(-cooldown) : []);
    if (list.length > 1) recent.add(this.currentId);
    return [...list.filter((id) => !recent.has(id)), ...list.filter((id) => recent.has(id))];
  }

  /**
   * Picks a question without moving the history. Returns null when nothing is
   * available: either no question matches, or the loaded part of the collection
   * is used up while more files are still on their way (`complete` false).
   */
  draw(filters, complete = true) {
    if (!complete) {
      // The saved queue is left alone until every file has arrived.
      const unseen = this.pool(filters).filter((q) => !this.seen.has(q.id) && q.id !== this.currentId);
      return unseen[Math.floor(this.random() * unseen.length)] ?? null;
    }

    const key = `${filters.category}|${filters.difficulty}`;
    const cycle = this.cycles.get(key) ?? { queue: [], position: 0, round: 1, version: -1 };

    if (cycle.version !== this.version) {
      cycle.version = this.version;
      if (cycle.position < cycle.queue.length) {
        const queued = new Set(cycle.queue);
        const added = this.pool(filters).filter((q) => !queued.has(q.id) && !this.seen.has(q.id));
        if (added.length) {
          const rest = cycle.queue.slice(cycle.position).concat(added.map((q) => q.id));
          cycle.queue = cycle.queue.slice(0, cycle.position).concat(this.order(rest));
          this.changes.queues.add(key);
        }
      }
    }

    const usable = (id) => id !== this.currentId && !this.seen.has(id) && matches(this.byId.get(id), filters);
    while (cycle.position < cycle.queue.length && !usable(cycle.queue[cycle.position])) cycle.position += 1;

    if (cycle.position >= cycle.queue.length) {
      const pool = this.pool(filters);
      if (!pool.length) return null;
      let unseen = pool.filter((q) => !this.seen.has(q.id));
      if (!unseen.length) {
        // A new round for this pool only; other filters keep their progress.
        for (const q of pool) this.unsee(q.id);
        unseen = pool;
        cycle.round += 1;
      }
      cycle.queue = this.order(unseen.map((q) => q.id));
      cycle.position = 0;
      this.changes.queues.add(key);
    }

    const id = cycle.queue[cycle.position];
    cycle.position += 1;
    this.cycles.set(key, cycle);
    this.changes.positions.add(key);
    return this.byId.get(id) ?? null;
  }

  show(question) {
    this.history.splice(this.cursor + 1);
    this.history.push(question.id);
    if (this.history.length > MAX_HISTORY) this.history.splice(0, this.history.length - MAX_HISTORY);
    this.cursor = this.history.length - 1;
    this.see(question.id);
    return question;
  }

  /** Index of the nearest history entry in `step` direction that fits the filters. */
  findInHistory(step, filters) {
    for (let i = this.cursor + step; i >= 0 && i < this.history.length; i += step) {
      if (matches(this.byId.get(this.history[i]), filters)) return i;
    }
    return -1;
  }

  next(filters, complete = true) {
    const index = this.findInHistory(1, filters);
    if (index !== -1) {
      this.cursor = index;
      return this.current();
    }
    const question = this.draw(filters, complete);
    return question ? this.show(question) : null;
  }

  previous(filters) {
    const index = this.findInHistory(-1, filters);
    if (index === -1) return null;
    this.cursor = index;
    return this.current();
  }

  hasPrevious(filters) {
    return this.findInHistory(-1, filters) !== -1;
  }

  /** Forgets what was seen; the card on screen stays. */
  reset() {
    const id = this.currentId;
    this.seen = new Set();
    this.cycles = new Map();
    this.history = id ? [id] : [];
    this.cursor = this.history.length - 1;
    this.changes = noChanges();
    this.changes.cleared = true;
    if (id) this.see(id);
  }

  /** Hands the unsaved changes to storage. */
  takeChanges() {
    const { cleared, added, removed, queues, positions } = this.changes;
    this.changes = noChanges();
    const pick = (keys, read) => [...keys].filter((k) => this.cycles.has(k)).map((k) => [k, read(this.cycles.get(k))]);
    return {
      cleared,
      added: [...added],
      removed: [...removed],
      queues: pick(queues, (c) => c.queue),
      positions: pick(positions, (c) => ({ position: c.position, round: c.round })),
    };
  }

  /** Puts changes back after a failed save, so the next save includes them. */
  retry(failed) {
    this.changes.cleared ||= failed.cleared;
    for (const id of failed.added) if (this.seen.has(id)) this.changes.added.add(id);
    for (const id of failed.removed) if (!this.seen.has(id)) this.changes.removed.add(id);
    for (const [key] of failed.queues) this.changes.queues.add(key);
    for (const [key] of failed.positions) this.changes.positions.add(key);
  }

  serialize() {
    const cycles = {};
    for (const [key, { queue, position, round }] of this.cycles) cycles[key] = { queue: [...queue], position, round };
    return { seen: [...this.seen], history: [...this.history], cursor: this.cursor, cycles };
  }
}

function isUsable(q) {
  return (
    q && typeof q.id === 'string' && typeof q.question === 'string' && typeof q.answer === 'string' &&
    typeof q.category === 'string' && DIFFICULTIES.includes(q.difficulty)
  );
}

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return response.json();
}

/** A category lives in one file, or in several when it is large. */
export const filesOf = (category) => category.files ?? [category.file];

/**
 * Loads category files on demand. Changes made on the admin page in this browser
 * ("edits", a Map by id) are laid over the published files.
 */
export function createLibrary(baseUrl, onQuestions) {
  let indexPromise = null;
  const requests = new Map();
  const published = new Map(); // category id -> its published questions
  let edits = new Map();

  const unedited = (list) => list.filter((q) => !edits.has(q.id));
  const local = () => [...edits.values()].filter((e) => e.op === 'put' && isUsable(e.question)).map((e) => e.question);

  function index() {
    indexPromise ??= getJson(new URL('index.json', baseUrl)).catch((error) => {
      indexPromise = null;
      throw error;
    });
    return indexPromise;
  }

  async function load(categoryId) {
    const { categories } = await index();
    const category = categories.find((c) => c.id === categoryId);
    if (!category) return;
    if (!requests.has(categoryId)) {
      const request = Promise.all(filesOf(category).map((file) => getJson(new URL(file, baseUrl))))
        .then((lists) => {
          const list = lists.flat().filter(isUsable);
          published.set(categoryId, list);
          onQuestions(unedited(list));
        })
        .catch((error) => {
          requests.delete(categoryId);
          throw error;
        });
      requests.set(categoryId, request);
    }
    return requests.get(categoryId);
  }

  /** Resolves true when every requested file arrived. */
  async function loadAll(categoryId = 'all') {
    const { categories } = await index();
    const wanted = categoryId === 'all' ? categories.map((c) => c.id) : [categoryId];
    const results = await Promise.allSettled(wanted.map(load));
    return results.every((r) => r.status === 'fulfilled');
  }

  /** Sets the local edits and returns the whole collection loaded so far. */
  function setEdits(next) {
    edits = next;
    return [...[...published.values()].flatMap(unedited), ...local()];
  }

  return { index, load, loadAll, setEdits };
}

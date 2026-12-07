/**
 * Question loading and the selection engine.
 *
 * The engine is a shuffle without replacement: every draw picks uniformly among
 * the questions not yet seen in the current cycle. That is the same order a
 * shuffled deck would give, and it absorbs filter changes and newly added
 * questions without a stored deck going stale.
 */

export const MAX_HISTORY = 200;
const MAX_COOLDOWN = 30;

export const DIFFICULTIES = ['easy', 'medium', 'hard'];

export function matches(question, filters) {
  if (!question) return false;
  if (filters.category !== 'all' && question.category !== filters.category) return false;
  if (filters.difficulty !== 'all' && question.difficulty !== filters.difficulty) return false;
  return true;
}

export class Deck {
  constructor(saved, random = Math.random) {
    this.random = random;
    this.byId = new Map();
    this.seen = new Set(Array.isArray(saved?.seen) ? saved.seen : []);
    this.history = Array.isArray(saved?.history) ? saved.history.slice(-MAX_HISTORY) : [];
    const cursor = Number.isInteger(saved?.cursor) ? saved.cursor : this.history.length - 1;
    this.cursor = Math.max(-1, Math.min(cursor, this.history.length - 1));
  }

  add(questions) {
    for (const question of questions) this.byId.set(question.id, question);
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

  /**
   * Picks a question without moving the history. Returns null when nothing is
   * available: either no question matches, or the loaded part of the collection
   * is used up while more files are still on their way (`complete` false).
   */
  draw(filters, complete = true) {
    const pool = this.pool(filters);
    if (!pool.length) return null;

    let unseen = pool.filter((q) => !this.seen.has(q.id));
    if (!unseen.length) {
      if (!complete) return null;
      // A new cycle for this pool only; other categories keep their progress.
      for (const q of pool) this.seen.delete(q.id);
      unseen = pool;
    }

    // Keep the most recently shown questions out of the start of a new cycle.
    const cooldown = Math.min(MAX_COOLDOWN, Math.floor(pool.length / 2));
    const recent = new Set(cooldown ? this.history.slice(-cooldown) : []);
    recent.add(this.currentId);

    let candidates = unseen.filter((q) => !recent.has(q.id));
    if (!candidates.length) candidates = unseen.filter((q) => q.id !== this.currentId);
    if (!candidates.length) candidates = unseen;

    return candidates[Math.floor(this.random() * candidates.length)];
  }

  show(question) {
    this.history.splice(this.cursor + 1);
    this.history.push(question.id);
    if (this.history.length > MAX_HISTORY) this.history.splice(0, this.history.length - MAX_HISTORY);
    this.cursor = this.history.length - 1;
    this.seen.add(question.id);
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
    this.seen = new Set(id ? [id] : []);
    this.history = id ? [id] : [];
    this.cursor = this.history.length - 1;
  }

  serialize() {
    return { seen: [...this.seen], history: this.history, cursor: this.cursor };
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

/** Loads category files on demand and remembers the ones that arrived. */
export function createLibrary(baseUrl, onQuestions) {
  let indexPromise = null;
  const files = new Map();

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
    if (!files.has(categoryId)) {
      const request = getJson(new URL(category.file, baseUrl))
        .then((list) => onQuestions(list.filter(isUsable)))
        .catch((error) => {
          files.delete(categoryId);
          throw error;
        });
      files.set(categoryId, request);
    }
    return files.get(categoryId);
  }

  /** Resolves true when every requested file arrived. */
  async function loadAll(categoryId = 'all') {
    const { categories } = await index();
    const wanted = categoryId === 'all' ? categories.map((c) => c.id) : [categoryId];
    const results = await Promise.allSettled(wanted.map(load));
    return results.every((r) => r.status === 'fulfilled');
  }

  return { index, load, loadAll };
}

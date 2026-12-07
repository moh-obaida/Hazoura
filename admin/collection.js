/**
 * The admin page's model of the collection: the published files with this
 * browser's edits laid over them. No page or database code here.
 */
import {
  DIFFICULTIES, MAX_FILE_BYTES, OPTIONAL, REQUIRED, normalize, problems,
} from '../scripts/text.js';

/** Fields in a fixed order, trimmed, with empty optional ones left out. */
export function canonical(input) {
  const q = {};
  for (const field of [...REQUIRED, ...OPTIONAL]) {
    const value = typeof input[field] === 'string' ? input[field].trim() : input[field];
    if (value !== undefined && value !== null && value !== '') q[field] = value;
  }
  return q;
}

export const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

export function createCollection(categories, published, edits) {
  const categoryIds = new Set(categories.map((c) => c.id));
  const base = new Map(published.map((q) => [q.id, q]));
  const items = new Map(); // id -> { q, status, text, answer, search }
  const byText = new Map(); // normalized question -> Set of ids
  const order = published.map((q) => q.id);
  const ordered = new Set(order);

  function unindex(id) {
    const old = items.get(id);
    if (!old) return;
    const group = byText.get(old.text);
    group?.delete(id);
    if (group && !group.size) byText.delete(old.text);
  }

  function refresh(id) {
    unindex(id);
    const edit = edits.get(id);
    const q = edit?.question ?? base.get(id);
    if (!q) {
      items.delete(id);
      return;
    }
    let status = 'published';
    if (edit?.op === 'delete') status = 'deleted';
    else if (edit) status = base.has(id) ? 'edited' : 'new';
    const text = normalize(q.question);
    const answer = normalize(q.answer);
    items.set(id, { q, status, text, answer, search: `${text} ${answer}` });
    if (status !== 'deleted') {
      if (!byText.has(text)) byText.set(text, new Set());
      byText.get(text).add(id);
    }
    if (!ordered.has(id)) {
      ordered.add(id);
      order.push(id);
    }
  }

  for (const id of order.slice()) refresh(id);
  for (const id of edits.keys()) refresh(id);

  /** Edit records that the published files already contain. */
  function redundant() {
    return [...edits.values()]
      .filter((e) => {
        if (e.op === 'put') return base.has(e.id) && same(base.get(e.id), e.question);
        return !e.local && !base.has(e.id);
      })
      .map((e) => e.id);
  }

  function apply(changes) {
    for (const [id, record] of changes) {
      if (record) edits.set(id, record);
      else edits.delete(id);
      refresh(id);
    }
  }

  // Each of these returns [id, record or null] pairs for `apply`.
  const put = (input) => {
    const q = canonical(input);
    if (base.has(q.id) && same(base.get(q.id), q)) return [q.id, null];
    return [q.id, { id: q.id, op: 'put', question: q, updatedAt: Date.now() }];
  };
  const remove = (id) => [id, { id, op: 'delete', question: items.get(id).q, local: !base.has(id), updatedAt: Date.now() }];
  const restore = (id) => put(items.get(id).q);

  /** Live (not deleted) questions in file order. */
  function* live() {
    for (const id of order) {
      const item = items.get(id);
      if (item && item.status !== 'deleted') yield item.q;
    }
  }

  function filter({ query = '', category = 'all', difficulty = 'all', status = 'all' }) {
    const words = normalize(query).split(' ').filter(Boolean);
    const ids = [];
    const added = []; // new questions are listed first, newest on top
    for (const id of order) {
      const item = items.get(id);
      if (!item) continue;
      const deleted = item.status === 'deleted';
      if (status === 'deleted' ? !deleted : deleted) continue;
      if (status === 'local' && item.status === 'published') continue;
      if (category !== 'all' && item.q.category !== category) continue;
      if (difficulty !== 'all' && item.q.difficulty !== difficulty) continue;
      if (words.length && !words.every((w) => item.search.includes(w)) && !id.includes(query.trim())) continue;
      (item.status === 'new' ? added : ids).push(id);
    }
    return added.reverse().concat(ids);
  }

  /** Another live question with the same text. */
  function duplicateOf(q) {
    for (const id of byText.get(normalize(q.question)) ?? []) if (id !== q.id) return id;
    return null;
  }

  const exactDuplicates = () => [...byText.values()].filter((g) => g.size > 1).map((g) => [...g]);

  function entries() {
    const list = [];
    for (const [id, item] of items) {
      if (item.status !== 'deleted') list.push({ id, text: item.text, answer: item.answer });
    }
    return list;
  }

  /** The next free number for new ids of a category. */
  function nextNumber(prefix, floor = 0) {
    let highest = floor;
    for (const id of [...items.keys(), ...edits.keys()]) {
      if (id.startsWith(`${prefix}-`)) {
        const number = Number(id.slice(prefix.length + 1));
        if (number > highest) highest = number;
      }
    }
    return highest + 1;
  }

  const faults = (q) => {
    const found = problems(q);
    if (q.category && !categoryIds.has(q.category)) found.push({ code: 'bad-category', field: 'category' });
    return found;
  };

  /**
   * Sorts imported records into what would happen to each. `newId(category)`
   * supplies ids for records without one.
   */
  function planImport(records, newId) {
    const plan = { add: [], update: [], same: 0, duplicate: [], invalid: [] };
    const texts = new Set();
    const ids = new Set();
    records.forEach((record, position) => {
      if (!record || typeof record !== 'object' || Array.isArray(record)) {
        plan.invalid.push({ position, faults: [{ code: 'not-object' }] });
        return;
      }
      const q = canonical(record);
      const unknown = Object.keys(record).filter((k) => !REQUIRED.includes(k) && !OPTIONAL.includes(k));
      const found = faults(q.id ? q : { ...q, id: 'new-000000' });
      if (unknown.length) found.push({ code: 'unknown-field', field: unknown[0] });
      if (found.length || ids.has(q.id)) {
        plan.invalid.push({ position, faults: found.length ? found : [{ code: 'repeated-id' }] });
        return;
      }
      const existing = q.id ? items.get(q.id) : null;
      if (existing && existing.status !== 'deleted' && same(existing.q, q)) {
        plan.same += 1;
        return;
      }
      const text = normalize(q.question);
      if (texts.has(text) || duplicateOf(q)) {
        plan.duplicate.push(q);
        return;
      }
      texts.add(text);
      const complete = q.id ? q : canonical({ ...q, id: newId(q.category) });
      ids.add(complete.id);
      (existing ? plan.update : plan.add).push(complete);
    });
    return plan;
  }

  return {
    items, edits, categories, apply, put, remove, restore, live, filter, faults,
    redundant, duplicateOf, exactDuplicates, entries, nextNumber, planImport,
    /** Changes the live website does not have yet. */
    unpublished: () => [...edits.values()].filter((e) => e.op === 'put' || !e.local).length,
    count: () => [...items.values()].filter((i) => i.status !== 'deleted').length,
  };
}

// ---------------------------------------------------------------- Export

const encoder = new TextEncoder();

function toJson(list) {
  return list.length ? `[\n${list.map((q) => `  ${JSON.stringify(canonical(q))}`).join(',\n')}\n]\n` : '[]\n';
}

/** Splits a category so that no file passes the size limit. */
function split(list, limit) {
  const parts = [[]];
  let size = 4;
  for (const q of list) {
    const bytes = encoder.encode(JSON.stringify(canonical(q))).length + 5;
    if (size + bytes > limit && parts.at(-1).length) {
      parts.push([]);
      size = 4;
    }
    parts.at(-1).push(q);
    size += bytes;
  }
  return parts;
}

/**
 * The files of the questions folder: `{ 'index.json': text, ... }`.
 */
export function exportFiles(categories, questions, limit = MAX_FILE_BYTES - 4096) {
  const grouped = new Map(categories.map((c) => [c.id, []]));
  for (const q of questions) grouped.get(q.category)?.push(q);

  const files = {};
  const index = categories.map(({ id, name }) => {
    const names = split(grouped.get(id), limit).map((part, i) => {
      const file = i ? `${id}-${i + 1}.json` : `${id}.json`;
      files[file] = toJson(part);
      return file;
    });
    return names.length > 1 ? { id, name, files: names } : { id, name, file: names[0] };
  });
  files['index.json'] = `{\n  "categories": [\n${index.map((c) => `    ${JSON.stringify(c)}`).join(',\n')}\n  ]\n}\n`;
  return files;
}

export { DIFFICULTIES };

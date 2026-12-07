/**
 * What counts as a well formed or repeated question. Shared by the command line
 * validator and the admin page so the two never disagree.
 */

export const DIFFICULTIES = ['easy', 'medium', 'hard'];
export const REQUIRED = ['id', 'question', 'answer', 'category', 'difficulty'];
export const OPTIONAL = ['explanation', 'source'];
export const SOURCE_REQUIRED = new Set(['islamic']);
export const ID_PATTERN = /^[a-z]+(-[a-z]+)*-\d{6}$/;
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
const NEAR_DUPLICATE = 0.78;

/** Folds the spelling differences that do not make two questions different. */
export function normalize(text) {
  return String(text)
    .normalize('NFKC')
    .replace(/[ً-ٰٟۖ-ۭـ]/g, '') // harakat and tatweel
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase();
}

/** The structural faults of one question, as `{ code, field }`. */
export function problems(q) {
  if (!q || typeof q !== 'object' || Array.isArray(q)) return [{ code: 'not-object' }];
  const found = [];
  for (const field of Object.keys(q)) {
    if (!REQUIRED.includes(field) && !OPTIONAL.includes(field)) found.push({ code: 'unknown-field', field });
  }
  for (const field of [...REQUIRED, ...OPTIONAL]) {
    if (!(field in q)) {
      if (REQUIRED.includes(field)) found.push({ code: 'missing', field });
    } else if (typeof q[field] !== 'string' || !q[field].trim()) {
      found.push({ code: 'empty', field });
    }
  }
  if ('difficulty' in q && !DIFFICULTIES.includes(q.difficulty)) found.push({ code: 'bad-difficulty', field: 'difficulty' });
  if (SOURCE_REQUIRED.has(q.category) && !q.source) found.push({ code: 'no-source', field: 'source' });
  if (typeof q.id === 'string' && q.id && !ID_PATTERN.test(q.id)) found.push({ code: 'bad-id', field: 'id' });
  if (typeof q.question === 'string' && q.question.trim() && !/\p{Script=Arabic}/u.test(q.question)) {
    found.push({ code: 'not-arabic', field: 'question' });
  }
  return found;
}

function bigrams(text) {
  const set = new Set();
  for (let i = 0; i < text.length - 1; i += 1) set.add(text.slice(i, i + 2));
  return set;
}

function similarity(a, b) {
  let shared = 0;
  for (const gram of a) if (b.has(gram)) shared += 1;
  return (2 * shared) / (a.size + b.size || 1);
}

const looksAlike = (score, sameAnswer) => score >= NEAR_DUPLICATE || (sameAnswer && score >= 0.6);

/**
 * Groups entries by their least common words, so that only plausible pairs are
 * compared. Entries are `{ id, text, answer }`, already normalized.
 * Yields now and then so a page stays responsive on large collections.
 */
export function* nearDuplicates(entries) {
  const frequency = new Map();
  const words = entries.map((e) => [...new Set(e.text.split(' '))]);
  for (const list of words) for (const w of list) frequency.set(w, (frequency.get(w) ?? 0) + 1);

  const groups = new Map();
  words.forEach((list, i) => {
    const keys = list
      .filter((w) => frequency.get(w) > 1 && frequency.get(w) <= 60)
      .sort((a, b) => frequency.get(a) - frequency.get(b))
      .slice(0, 3);
    for (const key of keys) {
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(i);
    }
  });

  const reported = new Set();
  let work = 0;
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const grams = members.map((i) => bigrams(entries[i].text));
    for (let a = 0; a < members.length; a += 1) {
      for (let b = a + 1; b < members.length; b += 1) {
        const one = entries[members[a]];
        const two = entries[members[b]];
        work += 1;
        if (work % 20000 === 0) yield null;
        if (one.text === two.text) continue; // exact duplicates are reported separately
        const score = similarity(grams[a], grams[b]);
        const sameAnswer = one.answer === two.answer;
        const key = `${members[a]}:${members[b]}`;
        if (looksAlike(score, sameAnswer) && !reported.has(key)) {
          reported.add(key);
          yield { a: one.id, b: two.id, score, sameAnswer };
        }
      }
    }
  }
}

/** The existing entry that reads most like a new one, if any is close. */
export function closestTo(entry, entries) {
  const rare = entry.text.split(' ').filter((w) => w.length > 2).sort((a, b) => b.length - a.length).slice(0, 4);
  const grams = bigrams(entry.text);
  let best = null;
  for (const other of entries) {
    if (other.id === entry.id || !rare.some((w) => other.text.includes(w))) continue;
    const score = similarity(grams, bigrams(other.text));
    if (looksAlike(score, other.answer === entry.answer) && score > (best?.score ?? 0)) best = { id: other.id, score };
  }
  return best;
}

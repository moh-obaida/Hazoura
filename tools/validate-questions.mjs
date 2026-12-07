#!/usr/bin/env node
/**
 * Checks the question files for structural problems.
 *
 *   node tools/validate-questions.mjs [questions-folder]
 *
 * Errors stop a release. Warnings are suspicious pairs for a person to review.
 * Passing says nothing about whether an answer is TRUE: facts need human review.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REQUIRED = ['id', 'question', 'answer', 'category', 'difficulty'];
const OPTIONAL = ['explanation', 'source'];
const DIFFICULTIES = ['easy', 'medium', 'hard'];
const SOURCE_REQUIRED = new Set(['islamic']);
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const NEAR_DUPLICATE = 0.78;

/** Folds the spelling differences that do not make two questions different. */
export function normalize(text) {
  return text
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

/** Pairs that share an uncommon word and read almost the same. */
function nearDuplicates(entries) {
  const words = new Map();
  entries.forEach((entry, i) => {
    for (const word of new Set(entry.normalized.split(' '))) {
      if (!words.has(word)) words.set(word, []);
      words.get(word).push(i);
    }
  });
  const pairs = new Set();
  for (const list of words.values()) {
    if (list.length > 60) continue;
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) pairs.add(`${list[i]}:${list[j]}`);
    }
  }
  const warnings = [];
  const grams = entries.map((e) => bigrams(e.normalized));
  for (const pair of pairs) {
    const [i, j] = pair.split(':').map(Number);
    if (entries[i].normalized === entries[j].normalized) continue;
    const score = similarity(grams[i], grams[j]);
    const sameAnswer = entries[i].answer === entries[j].answer;
    if (score >= NEAR_DUPLICATE || (sameAnswer && score >= 0.6)) {
      warnings.push(`near-duplicate (${score.toFixed(2)}${sameAnswer ? ', same answer' : ''}): ${entries[i].id} and ${entries[j].id}`);
    }
  }
  return warnings;
}

export function validate(folder) {
  const errors = [];
  const warnings = [];
  const entries = [];

  const parse = (file) => {
    try {
      return JSON.parse(readFileSync(join(folder, file), 'utf8'));
    } catch (error) {
      errors.push(`${file}: ${error.message}`);
      return null;
    }
  };

  const index = parse('index.json');
  if (!Array.isArray(index?.categories)) {
    errors.push('index.json: "categories" must be a list');
    return { errors, warnings, count: 0, perCategory: {} };
  }

  const perCategory = {};
  const ids = new Map();
  const texts = new Map();

  for (const { id: category, name, file } of index.categories) {
    if (!category || !name || !file) {
      errors.push('index.json: every category needs "id", "name" and "file"');
      continue;
    }
    perCategory[category] = 0;
    const list = parse(file);
    if (list === null) continue;
    if (!Array.isArray(list)) {
      errors.push(`${file}: must be a list of questions`);
      continue;
    }
    if (statSync(join(folder, file)).size > MAX_FILE_BYTES) errors.push(`${file}: larger than 2 MiB`);

    list.forEach((q, position) => {
      const where = `${file} #${position + 1}${q?.id ? ` (${q.id})` : ''}`;
      if (!q || typeof q !== 'object' || Array.isArray(q)) {
        errors.push(`${where}: not an object`);
        return;
      }
      let sound = true;
      const fail = (message) => {
        errors.push(`${where}: ${message}`);
        sound = false;
      };
      for (const key of Object.keys(q)) {
        if (!REQUIRED.includes(key) && !OPTIONAL.includes(key)) fail(`unknown field "${key}"`);
      }
      for (const key of [...REQUIRED, ...OPTIONAL]) {
        if (!(key in q)) {
          if (REQUIRED.includes(key)) fail(`missing "${key}"`);
        } else if (typeof q[key] !== 'string' || !q[key].trim()) {
          fail(`"${key}" must be non-empty text`);
        }
      }
      if (typeof q.category === 'string' && q.category !== category) {
        fail(`category "${q.category}" does not belong in ${file}`);
      }
      if ('difficulty' in q && !DIFFICULTIES.includes(q.difficulty)) fail(`invalid difficulty "${q.difficulty}"`);
      if (SOURCE_REQUIRED.has(category) && !q.source) fail('religious questions need a "source"');
      if (typeof q.id === 'string') {
        if (!/^[a-z]+(-[a-z]+)*-\d{6}$/.test(q.id)) fail('id must look like "riddle-000001"');
        if (ids.has(q.id)) fail(`duplicate id, first used in ${ids.get(q.id)}`);
        else ids.set(q.id, file);
      }
      if (typeof q.question === 'string' && q.question.trim()) {
        const normalized = normalize(q.question);
        if (!/\p{Script=Arabic}/u.test(q.question)) fail('question has no Arabic text');
        if (texts.has(normalized)) fail(`duplicate question of ${texts.get(normalized)}`);
        else texts.set(normalized, q.id);
        if (sound) {
          entries.push({ id: q.id, normalized, answer: normalize(q.answer) });
          perCategory[category] += 1;
        }
      }
    });
  }

  const listed = new Set(['index.json', ...index.categories.map((c) => c.file)]);
  for (const file of readdirSync(folder)) {
    if (file.endsWith('.json') && !listed.has(file)) warnings.push(`${file}: not listed in index.json, so it is never shown`);
  }

  warnings.push(...nearDuplicates(entries));
  return { errors, warnings, count: entries.length, perCategory };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const folder = process.argv[2] ?? fileURLToPath(new URL('../questions', import.meta.url));
  const { errors, warnings, count, perCategory } = validate(folder);
  for (const warning of warnings) console.log(`review  ${warning}`);
  for (const error of errors) console.log(`error   ${error}`);
  console.log(Object.entries(perCategory).map(([name, n]) => `${name}: ${n}`).join('\n'));
  console.log(`${count} valid questions, ${errors.length} errors, ${warnings.length} to review`);
  console.log('Structure only: this does not check that any answer is correct.');
  process.exitCode = errors.length ? 1 : 0;
}

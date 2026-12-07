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
import { MAX_FILE_BYTES, nearDuplicates, normalize, problems } from '../scripts/text.js';

export { normalize };

const MESSAGES = {
  'not-object': () => 'not an object',
  'unknown-field': (field) => `unknown field "${field}"`,
  missing: (field) => `missing "${field}"`,
  empty: (field) => `"${field}" must be non-empty text`,
  'bad-difficulty': (_, q) => `invalid difficulty "${q.difficulty}"`,
  'no-source': () => 'religious questions need a "source"',
  'bad-id': () => 'id must look like "riddle-000001"',
  'not-arabic': () => 'question has no Arabic text',
};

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

  const listed = new Set(['index.json']);
  for (const entry of index.categories) {
    const { id: category, name } = entry;
    const files = entry.files ?? (entry.file ? [entry.file] : []);
    if (!category || !name || !files.length) {
      errors.push('index.json: every category needs "id", "name" and "file" (or "files")');
      continue;
    }
    perCategory[category] = 0;
    for (const file of files) {
      listed.add(file);
      const list = parse(file);
      if (list === null) continue;
      if (!Array.isArray(list)) {
        errors.push(`${file}: must be a list of questions`);
        continue;
      }
      if (statSync(join(folder, file)).size > MAX_FILE_BYTES) errors.push(`${file}: larger than 2 MiB`);

      list.forEach((q, position) => {
        const where = `${file} #${position + 1}${q?.id ? ` (${q.id})` : ''}`;
        let sound = true;
        const fail = (message) => {
          errors.push(`${where}: ${message}`);
          sound = false;
        };
        const faults = problems(q);
        for (const { code, field } of faults) fail(MESSAGES[code](field, q));
        if (faults[0]?.code === 'not-object') return;
        if (typeof q.category === 'string' && q.category !== category) {
          fail(`category "${q.category}" does not belong in ${file}`);
        }
        if (typeof q.id === 'string') {
          if (ids.has(q.id)) fail(`duplicate id, first used in ${ids.get(q.id)}`);
          else ids.set(q.id, file);
        }
        if (typeof q.question === 'string' && q.question.trim()) {
          const text = normalize(q.question);
          if (texts.has(text)) fail(`duplicate question of ${texts.get(text)}`);
          else texts.set(text, q.id);
          if (sound) {
            entries.push({ id: q.id, text, answer: normalize(q.answer) });
            perCategory[category] += 1;
          }
        }
      });
    }
  }

  for (const file of readdirSync(folder)) {
    if (file.endsWith('.json') && !listed.has(file)) warnings.push(`${file}: not listed in index.json, so it is never shown`);
  }

  for (const pair of nearDuplicates(entries)) {
    if (pair) warnings.push(`near-duplicate (${pair.score.toFixed(2)}${pair.sameAnswer ? ', same answer' : ''}): ${pair.a} and ${pair.b}`);
  }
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

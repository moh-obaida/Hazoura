/**
 * Turns an Excel, JSON or ZIP file into question records. Forgiving about how
 * columns, categories and levels are written; what is still wrong is left for
 * the collection to report. No page code here.
 */
import { DIFFICULTIES, normalize } from '../scripts/text.js';
import { readXlsx, writeXlsx } from './xlsx.js';
import { unzip } from './zip.js';

/** Column headings and JSON keys that mean each field. */
const ALIASES = {
  id: ['id', 'المعرف', 'معرف', 'الرقم التعريفي'],
  question: ['question', 'q', 'السؤال', 'سؤال', 'نص السؤال', 'الحزورة', 'اللغز'],
  answer: ['answer', 'a', 'الإجابة', 'إجابة', 'الجواب', 'جواب', 'الحل'],
  category: ['category', 'القسم', 'قسم', 'التصنيف', 'الفئة'],
  difficulty: ['difficulty', 'level', 'المستوى', 'مستوى', 'الصعوبة', 'مستوى الصعوبة', 'درجة الصعوبة'],
  explanation: ['explanation', 'الشرح', 'شرح', 'التوضيح'],
  source: ['source', 'المصدر', 'مصدر', 'المرجع'],
};
const LEVELS = {
  easy: ['easy', 'سهل', 'سهلة', '1'],
  medium: ['medium', 'متوسط', 'متوسطة', 'وسط', '2'],
  hard: ['hard', 'صعب', 'صعبة', '3'],
};

const byWord = (table) => new Map(Object.entries(table).flatMap(([key, words]) => words.map((w) => [normalize(w), key])));
const FIELD_OF = byWord(ALIASES);
const LEVEL_OF = byWord(LEVELS);

/** "المصدر (للأسئلة الدينية) *" is still the source column. */
export const fieldOf = (heading) => FIELD_OF.get(normalize(String(heading).replace(/\([^)]*\)|（[^）]*）/g, ''))) ?? null;

function categoryFinder(categories) {
  const known = byWord(Object.fromEntries(categories.map((c) => [c.id, [c.id, c.name]])));
  if (categories.some((c) => c.id === 'riddles')) known.set('riddle', 'riddles');
  return (value) => known.get(normalize(value)) ?? null;
}

const text = (value) => (typeof value === 'number' || typeof value === 'boolean' ? String(value) : value);
const blank = (value) => value === undefined || value === null || (typeof value === 'string' && !value.trim());

/** One JSON object with its keys and values put the way the collection wants. */
function tidy(input, findCategory, ignored) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const record = {};
  for (const [key, raw] of Object.entries(input)) {
    const field = fieldOf(key);
    if (!field) {
      if (!blank(raw)) ignored.add(key);
      continue;
    }
    if (blank(raw)) continue;
    let value = text(raw);
    if (typeof value === 'string') {
      value = value.trim();
      if (field === 'category') value = findCategory(value) ?? value;
      if (field === 'difficulty') value = LEVEL_OF.get(normalize(value)) ?? value;
    }
    record[field] = value;
  }
  return record;
}

function fromJson(content, name, findCategory, ignored) {
  // Text copied from a chat often keeps its ``` fence.
  const clean = content.replace(/^\uFEFF/, '').trim().replace(/^```\w*\s*|\s*```$/g, '');
  const data = JSON.parse(clean);
  let list = Array.isArray(data) ? data : data?.questions;
  if (!Array.isArray(list) && Object.keys(data ?? {}).some((k) => fieldOf(k) === 'question')) list = [data]; // one question alone
  if (!Array.isArray(list)) {
    if (Array.isArray(data?.categories)) return []; // the index.json of an export
    throw new Error('no-questions');
  }
  return list.map((entry, i) => ({ record: tidy(entry, findCategory, ignored), at: { file: name, item: i + 1 } }));
}

/** Reads every sheet that has a question column and an answer column. */
async function fromSheets(buffer, name, findCategory, ignored) {
  const entries = [];
  let tables = 0;
  for (const sheet of await readXlsx(buffer)) {
    let columns = null;
    let start = 0;
    for (let i = 0; i < Math.min(sheet.rows.length, 10) && !columns; i += 1) {
      const found = sheet.rows[i].cells.map(fieldOf);
      if (found.includes('question') && found.includes('answer')) {
        columns = found;
        start = i + 1;
        sheet.rows[i].cells.forEach((heading, c) => {
          if (heading?.trim() && !found[c]) ignored.add(heading.trim());
        });
      }
    }
    if (!columns) continue;
    tables += 1;
    // A sheet named after a category fills in that column.
    const sheetCategory = findCategory(sheet.name);
    for (const row of sheet.rows.slice(start)) {
      const input = {};
      columns.forEach((field, c) => {
        if (field && !blank(row.cells[c])) input[field] ??= row.cells[c];
      });
      if (!Object.keys(input).length) continue;
      const record = tidy(input, findCategory, ignored);
      if (sheetCategory) record.category ??= sheetCategory;
      entries.push({ record, at: { file: name, sheet: sheet.name, row: row.number } });
    }
  }
  if (!tables) throw new Error('no-columns');
  return entries;
}

/**
 * `files` are File objects. Returns `{ entries, failures, ignored }`: each entry
 * is `{ record, at }`, each failure `{ file, reason }`.
 */
export async function readFiles(files, categories) {
  const findCategory = categoryFinder(categories);
  const entries = [];
  const failures = [];
  const ignored = new Set();
  for (const file of files) {
    const name = file.name;
    const lower = name.toLowerCase();
    try {
      let found = [];
      if (/\.(xlsx|xlsm)$/.test(lower)) {
        found = await fromSheets(await file.arrayBuffer(), name, findCategory, ignored);
      } else if (lower.endsWith('.zip')) {
        for (const [path, content] of Object.entries(await unzip(await file.arrayBuffer()))) {
          found = found.concat(fromJson(content, path, findCategory, ignored));
        }
      } else if (/\.(xls|csv|ods|numbers)$/.test(lower)) {
        throw new Error('other-format');
      } else {
        found = fromJson(await file.text(), name, findCategory, ignored);
      }
      for (const entry of found) entries.push(entry);
    } catch (error) {
      const reason = ['no-columns', 'no-questions', 'other-format'].includes(error.message) ? error.message : 'broken';
      failures.push({ file: name, reason });
    }
  }
  return { entries, failures, ignored: [...ignored] };
}

/**
 * Fills what a record leaves out. A record that names an existing question keeps
 * that question's category and level; otherwise the chosen defaults apply.
 */
export function complete(record, existing, defaults) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return record;
  const out = { ...record };
  for (const field of ['category', 'difficulty']) {
    const value = existing?.[field] ?? defaults[field];
    if (out[field] === undefined && value) out[field] = value;
  }
  return out;
}

/** An empty Excel file to fill in, with a second sheet that explains it. */
export function templateXlsx(categories) {
  const names = categories.map((c) => c.name);
  const levels = ['سهل', 'متوسط', 'صعب'];
  return writeXlsx([
    {
      name: 'الأسئلة',
      header: true,
      rows: [['السؤال', 'الإجابة', 'القسم', 'المستوى', 'الشرح', 'المصدر']],
      widths: [50, 28, 24, 12, 36, 24],
      lists: [{ column: 2, values: names }, { column: 3, values: levels }].filter((l) => l.values.join(',').length < 250),
    },
    {
      name: 'تعليمات',
      widths: [80],
      rows: [
        ['اكتب كل سؤال في صف من ورقة «الأسئلة»، ثم احفظ الملف واستورده من صفحة الإدارة.'],
        ['السؤال والإجابة مطلوبان. القسم والمستوى يمكن تركهما واختيارهما عند الاستيراد.'],
        [`المستوى: ${levels.join('، ')}.`],
        [`الأقسام: ${names.join('، ')}.`],
        ['المصدر مطلوب للأسئلة الدينية. الشرح اختياري.'],
        ['لا تغيّر أسماء الأعمدة في الصف الأول.'],
      ],
    },
  ]);
}

export function templateJson(categories) {
  const example = {
    question: 'ما الشيء الذي له أسنان ولا يعض؟',
    answer: 'المشط',
    category: categories[0]?.id ?? 'riddles',
    difficulty: DIFFICULTIES[0],
  };
  return `[\n  ${JSON.stringify(example)}\n]\n`;
}


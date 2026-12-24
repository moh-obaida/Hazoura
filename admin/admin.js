import * as storage from '../scripts/storage.js';
import { filesOf } from '../scripts/questions.js';
import { closestTo, nearDuplicates, normalize } from '../scripts/text.js';
import { canonical, createCollection, exportFiles, same } from './collection.js';
import { complete, readFiles, templateJson, templateXlsx } from './import.js';
import { zip } from './zip.js';

const PAGE_SIZE = 50;
const DIFFICULTY_NAMES = { easy: 'سهل', medium: 'متوسط', hard: 'صعب' };
const STATUS_NAMES = { new: 'جديد غير منشور', edited: 'معدّل غير منشور', deleted: 'محذوف' };
const FIELD_NAMES = {
  id: 'المعرّف', question: 'السؤال', answer: 'الإجابة', category: 'القسم',
  difficulty: 'المستوى', explanation: 'الشرح', source: 'المصدر',
};
const FAULTS = {
  'not-object': () => 'السجل ليس سؤالًا',
  'unknown-field': (f) => `حقل غير معروف: ${f}`,
  missing: (f) => `${FIELD_NAMES[f]} ناقص`,
  empty: (f) => `${FIELD_NAMES[f]} فارغ`,
  'bad-difficulty': () => 'المستوى غير صحيح',
  'bad-category': () => 'القسم غير معروف',
  'no-source': () => 'الأسئلة الدينية تحتاج إلى مصدر',
  'bad-id': () => 'المعرّف غير صحيح',
  'not-arabic': () => 'السؤال يخلو من العربية',
  'repeated-id': () => 'المعرّف مكرر في الملف',
};

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('ar-EG');
const n = (value) => number.format(value);
const describe = (faults) => faults.map((f) => FAULTS[f.code](f.field)).join('، ');

let collection;
let categoryNames;
let filtered = [];
let page = 0;
let duplicateNotes = new Map(); // id -> id it resembles
let undoChanges = null;
let editing = null; // id being edited, or null for a new question
let acknowledged = ''; // a near-duplicate the person chose to keep
let importPlan = null;
let imported = null; // what was read from the chosen files
let reading = 0;
const selected = new Set();

// ---------------------------------------------------------------- Loading

/** Asks for the newest published copy, not the one saved for offline play. */
async function getJson(file) {
  const response = await fetch(new URL(`../questions/${file}`, import.meta.url), { cache: 'no-store' });
  if (!response.ok) throw new Error(`${response.status} ${file}`);
  return response.json();
}

async function load() {
  const { categories } = await getJson('index.json');
  categoryNames = new Map(categories.map((c) => [c.id, c.name]));
  const lists = await Promise.all(categories.flatMap(filesOf).map(getJson));
  const edits = await storage.loadEdits();
  collection = createCollection(categories, lists.flat(), edits);

  // Edits that have since been published are no longer changes.
  const published = collection.redundant();
  if (published.length) {
    await storage.saveEdits([], published);
    collection.apply(published.map((id) => [id, null]));
  }
}

// ---------------------------------------------------------------- List

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}

const filters = () => ({
  query: $('query').value,
  category: $('filter-category').value,
  difficulty: $('filter-difficulty').value,
  status: $('filter-status').value,
});

let scan = 0;

/** Pairs of repeated or similar questions, computed without freezing the page. */
async function findDuplicates(current) {
  const pairs = [];
  for (const [first, ...rest] of collection.exactDuplicates()) {
    for (const other of rest) pairs.push([first, other]);
  }
  let slice = performance.now();
  for (const pair of nearDuplicates(collection.entries())) {
    if (pair) pairs.push([pair.a, pair.b]);
    if (performance.now() - slice > 30) {
      await new Promise((done) => setTimeout(done));
      if (current !== scan) return null;
      slice = performance.now();
    }
  }
  return pairs;
}

async function refresh({ keepPage = false } = {}) {
  const current = ++scan;
  const active = filters();
  if (!keepPage) page = 0;
  duplicateNotes = new Map();

  if (active.status === 'duplicates') {
    $('matches').textContent = 'جارٍ البحث عن المكرر…';
    $('rows').setAttribute('aria-busy', 'true');
    const pairs = await findDuplicates(current);
    if (current !== scan) return;
    for (const [a, b] of pairs) {
      duplicateNotes.set(a, b);
      duplicateNotes.set(b, a);
    }
    const allowed = new Set(collection.filter({ ...active, status: 'all' }));
    filtered = [...new Set(pairs.flat())].filter((id) => allowed.has(id));
  } else {
    filtered = collection.filter(active);
  }

  for (const id of selected) if (!filtered.includes(id)) selected.delete(id);
  render();
}

function row(id) {
  const { q, status } = collection.items.get(id);
  const check = element('input', { type: 'checkbox', checked: selected.has(id) });
  check.setAttribute('aria-label', `تحديد: ${q.question}`);
  check.addEventListener('change', () => {
    if (check.checked) selected.add(id);
    else selected.delete(id);
    renderSelection();
  });

  const other = duplicateNotes.get(id);
  const body = element('div', { className: 'row-body' },
    element('p', { className: 'row-question', textContent: q.question }),
    element('p', { className: 'row-answer', textContent: q.answer }),
    STATUS_NAMES[status] && element('p', { className: 'row-meta' }, element('strong', { textContent: STATUS_NAMES[status] })),
    other && element('p', { className: 'row-similar', textContent: `يشبه: ${collection.items.get(other).q.question} (${other})` }));
  const tags = element('p', { className: 'row-tags' },
    element('span', { textContent: categoryNames.get(q.category) ?? q.category }),
    element('span', { textContent: DIFFICULTY_NAMES[q.difficulty] }),
    element('bdi', { textContent: id }));

  const actions = element('div', { className: 'row-actions' });
  const action = (label, run) => {
    const button = element('button', { type: 'button', className: 'quiet', textContent: label });
    button.setAttribute('aria-label', `${label}: ${q.question}`);
    button.addEventListener('click', run);
    actions.append(button);
  };
  if (status === 'deleted') action('استعادة', () => restoreMany([id]));
  else {
    action('تعديل', () => openEditor(id));
    action('حذف', () => deleteMany([id]));
  }

  const item = element('li', { className: 'row' }, check, body, tags, actions);
  item.dataset.id = id;
  return item;
}

function render() {
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  page = Math.min(page, pages - 1);
  const visible = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  $('rows').replaceChildren(...visible.map(row));
  $('rows').removeAttribute('aria-busy');

  const empty = filtered.length === 0;
  $('empty').hidden = !empty;
  if (empty) {
    const { status } = filters();
    $('empty').textContent = collection.count() === 0 && status === 'all'
      ? 'لا توجد أسئلة بعد. أضف أول سؤال أو استورد ملفًا.'
      : { duplicates: 'لا توجد أسئلة مكررة أو متشابهة.', deleted: 'لا توجد أسئلة محذوفة.', local: 'كل التغييرات منشورة.' }[status]
        ?? 'لا توجد أسئلة تطابق البحث.';
  }

  $('total').textContent = `عدد الأسئلة: ${n(collection.count())}`;
  const waiting = collection.unpublished();
  $('local').textContent = waiting
    ? `تغييرات غير منشورة: ${n(waiting)}. محفوظة في هذا المتصفح فقط، ولن يراها زوار الموقع حتى تصدّر الملفات وتنشرها.`
    : 'التغييرات هنا تُحفظ في هذا المتصفح فقط. لا يراها زوار الموقع حتى تصدّر الملفات وتنشرها.';
  $('local').classList.toggle('waiting', waiting > 0);
  $('matches').textContent = `النتائج: ${n(filtered.length)}`;

  $('pages').hidden = pages === 1;
  $('page-label').textContent = `صفحة ${n(page + 1)} من ${n(pages)}`;
  $('page-previous').disabled = page === 0;
  $('page-next').disabled = page === pages - 1;
  renderSelection(visible);
}

function renderSelection(visible = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
  const all = $('select-page');
  const ticked = visible.filter((id) => selected.has(id)).length;
  all.disabled = visible.length === 0;
  all.checked = ticked > 0 && ticked === visible.length;
  all.indeterminate = ticked > 0 && ticked < visible.length;

  $('bulk').hidden = selected.size === 0;
  $('selected-count').textContent = `المحدد: ${n(selected.size)}`;
  $('select-all').hidden = selected.size === filtered.length;
  $('select-all').textContent = `حدد كل النتائج (${n(filtered.length)})`;
  const deleted = filters().status === 'deleted';
  $('bulk-edit').hidden = deleted;
  $('bulk-delete').hidden = deleted;
  $('bulk-restore').hidden = !deleted;
}

// ---------------------------------------------------------------- Changes

let toastTimer;
function toast(message, undoable = true) {
  $('toast-text').textContent = message;
  $('undo').hidden = !undoable;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $('toast').hidden = true;
  }, 12000);
}

async function write(changes) {
  const puts = changes.filter(([, record]) => record).map(([, record]) => record);
  const removals = changes.filter(([, record]) => !record).map(([id]) => id);
  await storage.saveEdits(puts, removals);
  collection.apply(changes);
}

/** Saves a set of changes, keeping what is needed to take them back. */
async function commit(changes, message) {
  const before = changes.map(([id]) => [id, collection.edits.get(id) ?? null]);
  if (changes.length > 2000) toast('جارٍ الحفظ…', false);
  try {
    await write(changes);
  } catch {
    toast('تعذّر الحفظ. قد تكون مساحة المتصفح ممتلئة أو التخزين معطلًا.', false);
    return false;
  }
  undoChanges = before;
  selected.clear();
  toast(message);
  await refresh({ keepPage: true });
  return true;
}

const deleteMany = (ids) => commit(ids.map(collection.remove), `حُذفت أسئلة: ${n(ids.length)}`);
const restoreMany = (ids) => commit(ids.map(collection.restore), `استُعيدت أسئلة: ${n(ids.length)}`);

async function undo() {
  if (!undoChanges) return;
  const changes = undoChanges;
  undoChanges = null;
  if (changes.length > 2000) toast('جارٍ التراجع…', false);
  await write(changes);
  $('toast').hidden = true;
  await refresh({ keepPage: true });
}

/** New ids never reuse a number, even one that was deleted and published. */
function idSource() {
  const issued = new Map();
  const next = (category) => {
    const prefix = category === 'riddles' ? 'riddle' : category;
    const value = issued.has(prefix) ? issued.get(prefix) + 1 : collection.nextNumber(prefix, floors.get(prefix) ?? 0);
    issued.set(prefix, value);
    return `${prefix}-${String(value).padStart(6, '0')}`;
  };
  next.remember = async () => {
    for (const [prefix, value] of issued) floors.set(prefix, Math.max(value, floors.get(prefix) ?? 0));
    await storage.writeMeta('ids', Object.fromEntries(floors));
  };
  return next;
}
let floors = new Map();

// ---------------------------------------------------------------- Editor

const form = () => $('editor-form').elements;

function readForm() {
  const q = {};
  for (const field of ['question', 'answer', 'category', 'difficulty', 'explanation', 'source']) q[field] = form()[field].value;
  return canonical({ id: editing ?? 'new-000000', ...q });
}

function preview() {
  const q = readForm();
  $('preview-question').textContent = q.question ?? 'نص السؤال';
  $('preview-answer-text').textContent = q.answer ?? 'الإجابة';
  $('preview-explanation').textContent = q.explanation ?? '';
  $('preview-source').textContent = q.source ? `المصدر: ${q.source}` : '';
  $('preview-category').textContent = categoryNames.get(q.category) ?? '';
  $('preview-difficulty').textContent = DIFFICULTY_NAMES[q.difficulty] ?? '';
}

function flipPreview(show) {
  $('preview-card').classList.toggle('is-revealed', show);
  $('preview-answer').hidden = !show;
  $('preview-flip').setAttribute('aria-expanded', String(show));
}

function openEditor(id = null) {
  editing = id;
  acknowledged = '';
  const q = id ? collection.items.get(id).q : {
    category: $('filter-category').value === 'all' ? [...categoryNames.keys()][0] : $('filter-category').value,
    difficulty: 'easy',
  };
  for (const field of ['question', 'answer', 'category', 'difficulty', 'explanation', 'source']) {
    form()[field].value = q[field] ?? '';
  }
  $('editor-title').textContent = id ? 'تعديل السؤال' : 'إضافة سؤال';
  $('editor-id').textContent = id ? `المعرّف: ${id}` : '';
  $('editor-errors').textContent = '';
  $('save').textContent = 'حفظ السؤال';
  flipPreview(false);
  preview();
  $('editor').showModal();
}

async function saveEditor(event) {
  event.preventDefault();
  const draft = readForm();
  const fail = (message) => {
    $('editor-errors').textContent = message;
  };

  const faults = collection.faults(draft);
  // A blank required field is simply missing from the draft.
  if (faults.length) return fail(describe(faults));

  const twin = collection.duplicateOf(draft);
  if (twin) return fail(`هذا السؤال موجود من قبل (${twin}).`);

  const textChanged = !editing || normalize(collection.items.get(editing).q.question) !== normalize(draft.question);
  const close = textChanged && closestTo(
    { id: draft.id, text: normalize(draft.question), answer: normalize(draft.answer) },
    collection.entries(),
  );
  if (close && acknowledged !== draft.question) {
    acknowledged = draft.question;
    $('save').textContent = 'احفظ رغم التشابه';
    return fail(`يوجد سؤال مشابه: ${collection.items.get(close.id).q.question}`);
  }

  if (editing && same(collection.items.get(editing).q, draft)) {
    $('editor').close();
    return;
  }

  const newId = idSource();
  const q = editing ? draft : { ...draft, id: newId(draft.category) };
  if (await commit([collection.put(q)], editing ? 'حُفظ التعديل' : 'أُضيف السؤال')) {
    if (!editing) await newId.remember();
    $('editor').close();
  } else {
    fail('تعذّر الحفظ.');
  }
}

// ---------------------------------------------------------------- Bulk edit

async function applyBulk(event) {
  event.preventDefault();
  const fields = $('bulk-form').elements;
  const patch = {};
  for (const field of ['category', 'difficulty', 'source']) {
    if (fields[field].value.trim()) patch[field] = fields[field].value.trim();
  }
  if (!Object.keys(patch).length) {
    $('bulk-errors').textContent = 'اختر تغييرًا واحدًا على الأقل.';
    return;
  }
  const updated = [...selected].map((id) => canonical({ ...collection.items.get(id).q, ...patch }));
  const broken = updated.filter((q) => collection.faults(q).length);
  if (broken.length) {
    $('bulk-errors').textContent = `تعذّر التطبيق على ${n(broken.length)}: ${describe(collection.faults(broken[0]))}.`;
    return;
  }
  if (await commit(updated.map(collection.put), `عُدّلت أسئلة: ${n(updated.length)}`)) $('bulk-dialog').close();
}

// ---------------------------------------------------------------- Import

const FAILURES = {
  broken: 'الملف تالف أو ليس بالصيغة التي يدل عليها اسمه.',
  'no-columns': 'لم أجد ورقة فيها عمودا «السؤال» و«الإجابة». نزّل النموذج وانسخ أسئلتك إليه.',
  'no-questions': 'ليس في الملف قائمة أسئلة.',
  'other-format': 'هذه الصيغة غير مدعومة. احفظ الملف بصيغة XLSX ثم أعد المحاولة.',
};
const SHOWN_FAULTS = 50;

const line = (text, className = '') => element('li', { textContent: text, className });

/** Where a record came from, as the person would find it in their file. */
function placeOf({ file, sheet, row, item }) {
  const parts = sheet ? [`صف ${n(row)}`] : [`السجل ${n(item)}`];
  if (sheet && new Set(imported.entries.map((e) => e.at.sheet)).size > 1) parts.push(`ورقة ${sheet}`);
  if (new Set(imported.entries.map((e) => e.at.file)).size > 1) parts.push(file);
  return parts.join('، ');
}

function openImport() {
  imported = null;
  importPlan = null;
  reading += 1;
  $('import-result').hidden = true;
  $('import-help').hidden = false;
  $('import-text').value = '';
  const current = $('filter-category').value;
  $('import-category').value = current === 'all' ? '' : current;
  $('import-difficulty').value = 'medium';
  if (!$('import-dialog').open) $('import-dialog').showModal();
}

async function readImport(files) {
  if (!$('import-dialog').open) openImport();
  const current = ++reading;
  importPlan = null;
  $('import-result').hidden = false;
  $('import-help').hidden = true;
  $('import-name').textContent = 'جارٍ قراءة الملف…';
  $('import-apply').disabled = true;
  const read = await readFiles(files, collection.categories);
  if (current !== reading) return;
  imported = { ...read, names: files.map((f) => f.name) };
  planImport();
}

const existingOf = (record) => (typeof record?.id === 'string' ? collection.items.get(record.id)?.q : null);

/** Works out, without saving, what importing would do. Runs again when a default changes. */
function planImport() {
  const { entries, failures, ignored, names } = imported;
  const defaults = { category: $('import-category').value, difficulty: $('import-difficulty').value };
  const newId = idSource();
  const records = entries.map(({ record }) => complete(record, existingOf(record), defaults));
  importPlan = { ...collection.planImport(records, newId), newId };
  const { add, update, same: unchanged, duplicate, invalid } = importPlan;

  $('import-name').textContent = entries.length ? `${names.join('، ')}: عدد الصفوف المقروءة ${n(entries.length)}` : names.join('، ');

  // Ask for a category or level only when some rows leave it out.
  const lacking = (field) => entries.filter(({ record }) => record && typeof record === 'object' && record[field] === undefined && !existingOf(record)).length;
  const noCategory = lacking('category');
  const noDifficulty = lacking('difficulty');
  $('import-defaults').hidden = !noCategory && !noDifficulty;
  $('import-category-field').hidden = !noCategory;
  $('import-difficulty-field').hidden = !noDifficulty;
  $('import-missing').textContent = [
    noCategory && `صفوف بلا قسم: ${n(noCategory)}`,
    noDifficulty && `صفوف بلا مستوى: ${n(noDifficulty)}`,
  ].filter(Boolean).join('، ');

  // Rows that only need a category are not broken: they wait for the choice.
  const waits = ({ faults }) => faults.every((f) => f.code === 'missing' && f.field === 'category');
  const waiting = invalid.filter(waits).length;
  const broken = invalid.filter((e) => !waits(e));

  // Empty lines are kept out of sight, so what needs attention stays on screen.
  const count = (label, value) => element('li', { hidden: value === 0 }, element('span', { textContent: label }), element('strong', { textContent: n(value) }));
  $('import-summary').hidden = entries.length === 0;
  $('import-summary').replaceChildren(
    count('أسئلة جديدة', add.length),
    count('تحديثات لأسئلة موجودة (تحل محلها)', update.length),
    count('مطابقة دون تغيير', unchanged),
    count('مكررة وستُتجاهل', duplicate.length),
    count('غير صالحة وستُتجاهل', broken.length),
    ...(waiting ? [count('تنتظر اختيار القسم', waiting)] : []),
  );

  const fault = ({ faults, position }) => {
    const record = records[position];
    return faults.map((f) => {
      const told = FAULTS[f.code](f.field);
      return f.code === 'bad-category' || f.code === 'bad-difficulty' ? `${told} (${record[f.field]})` : told;
    }).join('، ');
  };
  const details = [
    ...failures.map((f) => line(`تعذّرت قراءة الملف: ${f.file}. ${FAILURES[f.reason]}`, 'errors')),
    ...(entries.length || failures.length ? [] : [line('لم أجد أي صف فيه بيانات.', 'errors')]),
    ...(ignored.length ? [line(`تجاهلت الأعمدة غير المعروفة: ${ignored.join('، ')}`)] : []),
    ...broken.slice(0, SHOWN_FAULTS).map((e) => line(`${placeOf(entries[e.position].at)}: ${fault(e)}`, 'errors')),
    ...(broken.length > SHOWN_FAULTS ? [line(`وغير ذلك: ${n(broken.length - SHOWN_FAULTS)}`)] : []),
    ...update.slice(0, 5).map((q) => line(`سيُحدَّث ${q.id}: ${q.question}`)),
    ...duplicate.slice(0, 5).map((q) => line(`مكرر: ${q.question}`)),
  ];
  $('import-details').replaceChildren(...details);

  $('import-sample').hidden = add.length === 0;
  $('import-preview').replaceChildren(...add.slice(0, 3).map((q) => element('li', {},
    element('p', { className: 'row-question', textContent: q.question }),
    element('p', { className: 'row-answer', textContent: q.answer }),
    element('p', { className: 'row-meta', textContent: `${categoryNames.get(q.category)}، ${DIFFICULTY_NAMES[q.difficulty]}` }))));

  const total = add.length + update.length;
  $('import-apply').disabled = total === 0;
  let label = total ? `استورد الأسئلة (${n(total)})` : 'لا شيء لاستيراده';
  if (waiting) label = total ? `استورد ${n(total)} واترك ${n(waiting)} بلا قسم` : 'اختر قسمًا أولًا';
  $('import-apply').textContent = label;
}

async function applyImport() {
  const { add, update, newId } = importPlan;
  $('import-apply').disabled = true;
  const total = add.length + update.length;
  if (await commit([...add, ...update].map(collection.put), `استُوردت أسئلة: ${n(total)}`)) {
    await newId.remember();
    $('import-dialog').close();
  } else {
    $('import-apply').disabled = false;
  }
}

/** A file dropped anywhere on the page is an import. */
function wireDrop() {
  const hasFiles = (event) => event.dataTransfer?.types.includes('Files');
  const busy = () => document.querySelector('dialog[open]:not(#import-dialog)');
  let depth = 0;
  const show = (on) => {
    $('dropping').hidden = !on || $('import-dialog').open || Boolean(busy());
    $('drop').classList.toggle('over', on);
  };
  addEventListener('dragenter', (event) => {
    if (!hasFiles(event)) return;
    depth += 1;
    show(true);
  });
  addEventListener('dragleave', (event) => {
    if (!hasFiles(event)) return;
    depth -= 1;
    if (depth <= 0) show(false);
  });
  addEventListener('dragover', (event) => {
    if (hasFiles(event)) event.preventDefault(); // or the browser opens the file
  });
  addEventListener('drop', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    depth = 0;
    show(false);
    const files = [...event.dataTransfer.files];
    if (files.length && !busy()) readImport(files);
  });
}

// ---------------------------------------------------------------- Export

function download(name, blob) {
  const link = element('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

/** The files to publish, or null (with the reason shown) if any are invalid. */
function filesToPublish() {
  const questions = [...collection.live()];
  const broken = questions.filter((q) => collection.faults(q).length);
  $('export-errors').textContent = broken.length
    ? `أصلح ${n(broken.length)} من الأسئلة قبل التصدير، أولها ${broken[0].id}: ${describe(collection.faults(broken[0]))}.`
    : '';
  return broken.length ? null : exportFiles(collection.categories, questions);
}

function exportZip() {
  const files = filesToPublish();
  if (!files) return;
  const inFolder = Object.fromEntries(Object.entries(files).map(([name, text]) => [`questions/${name}`, text]));
  download('hazoura-questions.zip', zip(inFolder));
}

function exportCategory() {
  const files = filesToPublish();
  if (!files) return;
  const id = $('export-category').value;
  const index = JSON.parse(files['index.json']);
  const category = index.categories.find((c) => c.id === id);
  const names = filesOf(category);
  // A split category also needs the index that names its parts.
  if (names.length > 1) names.push('index.json');
  for (const name of names) download(name, new Blob([files[name]], { type: 'application/json' }));
}

// ---------------------------------------------------------------- Start

function wire() {
  let typing;
  $('query').addEventListener('input', () => {
    clearTimeout(typing);
    typing = setTimeout(refresh, 150);
  });
  for (const id of ['filter-category', 'filter-difficulty', 'filter-status']) {
    $(id).addEventListener('change', () => {
      selected.clear();
      refresh();
    });
  }
  const turn = (step) => {
    page += step;
    render();
    scrollTo({ top: 0 });
  };
  $('page-previous').addEventListener('click', () => turn(-1));
  $('page-next').addEventListener('click', () => turn(1));

  $('select-page').addEventListener('change', ({ target }) => {
    for (const id of filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
      if (target.checked) selected.add(id);
      else selected.delete(id);
    }
    render();
  });
  $('select-all').addEventListener('click', () => {
    for (const id of filtered) selected.add(id);
    render();
  });
  $('select-none').addEventListener('click', () => {
    selected.clear();
    render();
  });
  $('bulk-delete').addEventListener('click', () => deleteMany([...selected]));
  $('bulk-restore').addEventListener('click', () => restoreMany([...selected]));
  $('bulk-edit').addEventListener('click', () => {
    $('bulk-form').reset();
    $('bulk-errors').textContent = '';
    $('bulk-dialog').showModal();
  });
  $('bulk-form').addEventListener('submit', applyBulk);

  $('add').addEventListener('click', () => openEditor());
  $('editor-form').addEventListener('submit', saveEditor);
  $('editor-form').addEventListener('input', () => {
    preview();
    $('editor-errors').textContent = '';
  });
  $('preview-flip').addEventListener('click', () => flipPreview($('preview-answer').hidden));
  $('undo').addEventListener('click', undo);

  $('import').addEventListener('click', openImport);
  $('import-file').addEventListener('change', async ({ target }) => {
    const files = [...target.files];
    target.value = ''; // so the same file can be chosen again after a fix
    if (files.length) await readImport(files);
  });
  $('import-read').addEventListener('click', () => {
    const text = $('import-text').value;
    if (text.trim()) readImport([new File([text], 'نص-ملصق.json')]);
  });
  for (const id of ['import-category', 'import-difficulty']) $(id).addEventListener('change', () => imported && planImport());
  $('import-apply').addEventListener('click', applyImport);
  for (const id of ['template-page', 'template-xlsx']) {
    $(id).addEventListener('click', () => download('hazoura-template.xlsx', templateXlsx(collection.categories)));
  }
  $('template-json').addEventListener('click', () => download('hazoura-example.json', new Blob([templateJson(collection.categories)], { type: 'application/json' })));
  wireDrop();

  $('export').addEventListener('click', () => {
    $('export-errors').textContent = '';
    $('export-dialog').showModal();
  });
  $('export-zip').addEventListener('click', exportZip);
  $('export-one').addEventListener('click', exportCategory);

  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  }

  // Edits made in another admin tab.
  storage.onOtherTab(async (type) => {
    if (type !== 'edits') return;
    const latest = await storage.loadEdits();
    const ids = new Set([...latest.keys(), ...collection.edits.keys()]);
    collection.apply([...ids].map((id) => [id, latest.get(id) ?? null]));
    undoChanges = null;
    $('toast').hidden = true;
    await refresh({ keepPage: true });
  });
}

try {
  await load();
  floors = new Map(Object.entries((await storage.readMeta('ids')) ?? {}));
  for (const select of [$('filter-category'), form().category, $('bulk-form').elements.category, $('export-category'), $('import-category')]) {
    select.append(...[...categoryNames].map(([id, name]) => new Option(name, id)));
  }
  wire();
  for (const id of ['add', 'import', 'export', 'template-page']) $(id).disabled = false;
  await refresh();
  if (!(await storage.isAvailable())) {
    $('local').textContent = 'تخزين المتصفح معطل: ستضيع التغييرات عند إغلاق الصفحة. صدّر الملفات قبل ذلك.';
    $('local').classList.add('waiting');
  }
} catch {
  $('total').textContent = 'تعذّر تحميل الأسئلة. تحقق من الاتصال ثم أعد تحميل الصفحة.';
  $('rows').replaceChildren();
  $('rows').removeAttribute('aria-busy');
}

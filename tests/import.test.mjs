import { test } from 'node:test';
import assert from 'node:assert/strict';
import { complete, fieldOf, readFiles, templateJson, templateXlsx } from '../admin/import.js';
import { readXlsx, writeXlsx } from '../admin/xlsx.js';
import { zip } from '../admin/zip.js';

const CATEGORIES = [
  { id: 'riddles', name: 'حزازير وألغاز' },
  { id: 'science', name: 'العلوم والطبيعة' },
  { id: 'islamic', name: 'أسئلة دينية' },
];
const file = (name, content) => new File([content], name);
const records = async (...files) => (await readFiles(files, CATEGORIES)).entries.map((e) => e.record);

test('column names are recognised in Arabic and English', () => {
  assert.equal(fieldOf('الإجابة'), 'answer');
  assert.equal(fieldOf(' الاجابه '), 'answer');
  assert.equal(fieldOf('المصدر (للأسئلة الدينية)'), 'source');
  assert.equal(fieldOf('Difficulty'), 'difficulty');
  assert.equal(fieldOf('ملاحظات المراجع'), null);
});

test('an Excel sheet: header row found, names and levels translated, empty rows skipped', async () => {
  const book = writeXlsx([
    {
      name: 'أسئلتي',
      rows: [
        ['قائمة رمضان'],
        ['السؤال', 'الجواب', 'القسم', 'المستوى', 'ملاحظاتي'],
        ['ما الشيء الذي له أسنان ولا يعض؟', 'المشط', 'حزازير وألغاز', 'سهل', 'x'],
        ['', '', '', '', ''],
        ['كم عدد الكواكب؟', 'ثمانية <8> & "ثمان"', 'Science', '3', ''],
      ],
    },
    { name: 'تعليمات', rows: [['لا عمود هنا']] },
  ]);
  const read = await readFiles([file('list.xlsx', book)], CATEGORIES);
  assert.deepEqual(read.failures, []);
  assert.deepEqual(read.ignored, ['ملاحظاتي']);
  assert.deepEqual(read.entries.map((e) => e.at.row), [3, 5]);
  assert.deepEqual(read.entries.map((e) => e.record), [
    { question: 'ما الشيء الذي له أسنان ولا يعض؟', answer: 'المشط', category: 'riddles', difficulty: 'easy' },
    { question: 'كم عدد الكواكب؟', answer: 'ثمانية <8> & "ثمان"', category: 'science', difficulty: 'hard' },
  ]);
});

test('shared strings, rich text, numbers, gaps and a sheet named after a category', async () => {
  // The way Excel itself writes a workbook, with a namespace prefix.
  const book = zip({
    'xl/workbook.xml': '<x:workbook xmlns:x="m" xmlns:r="r"><x:sheets><x:sheet name="مخفية" state="hidden" sheetId="2" r:id="rId2"/><x:sheet name="العلوم والطبيعة" sheetId="1" r:id="rId1"/></x:sheets></x:workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="/xl/worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>السؤال</t></si><si><t>الإجابة</t></si><si><r><t>كم ضلعًا </t></r><r><rPr><b/></rPr><t xml:space="preserve">للمسدس؟</t></r><rPh sb="0" eb="1"><t>صوت</t></rPh></si></sst>',
    'xl/worksheets/sheet1.xml': '<x:worksheet xmlns:x="m"><x:sheetData><x:row r="1"><x:c r="A1" t="s"><x:v>0</x:v></x:c><x:c r="C1" t="s"><x:v>1</x:v></x:c></x:row><x:row r="2"/><x:row r="4"><x:c r="A4" t="s"><x:v>2</x:v></x:c><x:c r="B4"/><x:c r="C4"><x:v>6.0000000000000000</x:v></x:c></x:row></x:sheetData></x:worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c t="inlineStr"><is><t>secret</t></is></c></row></sheetData></worksheet>',
  });
  const buffer = await book.arrayBuffer();
  assert.deepEqual((await readXlsx(buffer)).map((s) => s.name), ['العلوم والطبيعة']);
  assert.deepEqual(await records(file('excel.xlsx', buffer)), [{ question: 'كم ضلعًا للمسدس؟', answer: '6', category: 'science' }]);
});

test('JSON: a list, {questions}, one object, other key names and a code fence', async () => {
  const one = { 'السؤال': 'كم ضلعًا للمربع؟', 'الإجابة': 4, 'القسم': 'العلوم والطبيعة', 'المستوى': 'متوسط', extra: 'x', explanation: ' ' };
  const want = { question: 'كم ضلعًا للمربع؟', answer: '4', category: 'science', difficulty: 'medium' };
  for (const data of [[one], { questions: [one] }, one]) {
    assert.deepEqual(await records(file('a.json', JSON.stringify(data))), [want]);
  }
  assert.deepEqual(await records(file('a.json', `\uFEFF\`\`\`json\n${JSON.stringify([one])}\n\`\`\``)), [want]);
  assert.deepEqual((await readFiles([file('a.json', JSON.stringify(one))], CATEGORIES)).ignored, ['extra']);
});

test('a ZIP of JSON files, its index skipped', async () => {
  const archive = zip({ 'questions/index.json': '{"categories":[]}', 'questions/riddles.json': '[{"question":"س","answer":"ج"}]' });
  assert.deepEqual(await records(file('q.zip', archive)), [{ question: 'س', answer: 'ج' }]);
});

test('files that cannot be imported say why', async () => {
  const read = await readFiles([
    file('a.json', '{oops'),
    file('b.xls', 'x'),
    file('c.xlsx', writeXlsx([{ name: 's', rows: [['اسم', 'رقم']] }])),
    file('d.json', '{"name":"x"}'),
  ], CATEGORIES);
  assert.deepEqual(read.entries, []);
  assert.deepEqual(read.failures.map((f) => f.reason), ['broken', 'other-format', 'no-columns', 'no-questions']);
});

test('defaults fill gaps, but an existing question keeps its own', () => {
  const defaults = { category: 'riddles', difficulty: 'medium' };
  assert.deepEqual(complete({ answer: 'x' }, null, defaults), { answer: 'x', ...defaults });
  assert.deepEqual(complete({ answer: 'x' }, { category: 'science', difficulty: 'hard' }, defaults), { answer: 'x', category: 'science', difficulty: 'hard' });
  assert.deepEqual(complete({ category: 'islamic' }, null, { category: '', difficulty: '' }), { category: 'islamic' });
  assert.equal(complete('text', null, defaults), 'text');
});

test('the templates: an empty Excel file and a JSON example that imports', async () => {
  const read = await readFiles([file('t.xlsx', templateXlsx(CATEGORIES))], CATEGORIES);
  assert.deepEqual([read.entries, read.failures], [[], []]);
  const [example] = await records(file('t.json', templateJson(CATEGORIES)));
  assert.equal(example.category, 'riddles');
});

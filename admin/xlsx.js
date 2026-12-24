/**
 * Just enough .xlsx (Excel, Google Sheets, LibreOffice) to read the cells of a
 * workbook and to write the import template. No page code here.
 */
import { unzip, zip } from './zip.js';

const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

// ---------------------------------------------------------------- Reading

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (text) => text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name) => {
  if (name[0] !== '#') return ENTITIES[name] ?? whole;
  const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});
/** Excel writes characters XML cannot hold as _x000D_ and the like. */
const unescapeCell = (text) => text.replace(/_x([0-9a-f]{4})_/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

const TOKEN = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<(\/?)([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<[?!][^>]*>|([^<]+)/g;

/** Walks an XML document. Tag names are given without their namespace prefix. */
function walk(xml, { open, close, text }) {
  for (const [, cdata, slash, tag, attributes, empty, plain] of xml.matchAll(TOKEN)) {
    if (tag) {
      const name = tag.slice(tag.indexOf(':') + 1);
      if (!slash) {
        const read = {};
        for (const [, key, a, b] of attributes.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) read[key] = decode(a ?? b);
        open?.(name, read);
      }
      if (slash || empty) close?.(name);
    } else if (plain !== undefined) text?.(decode(plain));
    else if (cdata !== undefined) text?.(cdata);
  }
}

/** The shared strings table. Phonetic guides (rPh) are not part of the text. */
function sharedStrings(xml) {
  const strings = [];
  let current = '';
  let inText = false;
  let phonetic = false;
  walk(xml, {
    open: (name) => {
      if (name === 'si') current = '';
      else if (name === 'rPh') phonetic = true;
      else if (name === 't') inText = !phonetic;
    },
    close: (name) => {
      if (name === 'si') strings.push(unescapeCell(current));
      else if (name === 'rPh') phonetic = false;
      else if (name === 't') inText = false;
    },
    text: (value) => {
      if (inText) current += value;
    },
  });
  return strings;
}

/** "C12" -> 2 */
function columnOf(reference) {
  let column = 0;
  for (const letter of reference.match(/^[A-Z]+/)?.[0] ?? '') column = column * 26 + letter.charCodeAt(0) - 64;
  return column - 1;
}

function cellValue(type, raw, strings) {
  if (type === 's') return strings[Number(raw)] ?? '';
  if (type === 'b') return raw === '1' ? 'TRUE' : 'FALSE';
  if (type === 'e') return '';
  if (type === 'str' || type === 'inlineStr') return unescapeCell(raw);
  // Numbers: drop the noise of binary fractions (0.1000000000000001).
  return raw !== '' && Number.isFinite(Number(raw)) ? String(Number(Number(raw).toPrecision(15))) : raw;
}

/** `[{ number, cells }]` for the rows of one sheet that hold something. */
function sheetRows(xml, strings) {
  const rows = [];
  let row = null;
  let rowNumber = 0;
  let column = -1;
  let type = 'n';
  let value = '';
  let reading = false;
  let phonetic = false;
  walk(xml, {
    open: (name, a) => {
      if (name === 'row') {
        rowNumber = Number(a.r) || rowNumber + 1;
        row = { number: rowNumber, cells: [] };
        column = -1;
      } else if (name === 'c') {
        column = a.r ? columnOf(a.r) : column + 1;
        type = a.t ?? 'n';
        value = '';
      } else if (name === 'rPh') phonetic = true;
      else if (name === 'v' || name === 't') reading = !phonetic;
    },
    close: (name) => {
      if (name === 'v' || name === 't') reading = false;
      else if (name === 'rPh') phonetic = false;
      else if (name === 'c' && row && column >= 0 && column < 200) row.cells[column] = cellValue(type, value, strings);
      else if (name === 'row' && row) {
        if (row.cells.some((cell) => cell?.trim())) rows.push(row);
        row = null;
      }
    },
    text: (text) => {
      if (reading) value += text;
    },
  });
  return rows;
}

const WORKBOOK_PART = /^xl\/(workbook\.xml|sharedStrings\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml)$/;

/** The visible sheets in workbook order: `[{ name, rows }]`. */
export async function readXlsx(buffer) {
  const files = await unzip(buffer, (path) => WORKBOOK_PART.test(path));
  if (!files['xl/workbook.xml']) throw new Error('not an xlsx file');

  const targets = new Map();
  walk(files['xl/_rels/workbook.xml.rels'] ?? '', {
    open: (name, a) => {
      if (name !== 'Relationship') return;
      targets.set(a.Id, a.Target.startsWith('/') ? a.Target.slice(1) : `xl/${a.Target}`);
    },
  });

  const sheets = [];
  walk(files['xl/workbook.xml'], {
    open: (name, a) => {
      if (name !== 'sheet' || (a.state && a.state !== 'visible')) return;
      // The id attribute is namespaced (r:id), unlike sheetId.
      const id = Object.entries(a).find(([key]) => key.endsWith(':id'))?.[1];
      sheets.push({ name: a.name ?? '', path: targets.get(id) });
    },
  });

  const strings = sharedStrings(files['xl/sharedStrings.xml'] ?? '');
  return sheets
    .filter((s) => files[s.path])
    .map((s) => ({ name: s.name, rows: sheetRows(files[s.path], strings) }));
}

// ---------------------------------------------------------------- Writing

const encode = (text) => String(text)
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

const columnName = (i) => String.fromCharCode(65 + i); // the template has few columns
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CONTENT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

function sheetXml({ rows, widths = [], header = false, lists = [] }) {
  const cells = (row, r) => row
    .map((value, i) => `<c r="${columnName(i)}${r + 1}" t="inlineStr"${header && r === 0 ? ' s="1"' : ' s="2"'}><is><t xml:space="preserve">${encode(value)}</t></is></c>`)
    .join('');
  const pane = header ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : '';
  const columns = widths.length
    ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" style="2" customWidth="1"/>`).join('')}</cols>`
    : '';
  // Drop-down lists, so category and level are picked rather than typed.
  const validations = lists.length
    ? `<dataValidations count="${lists.length}">${lists.map(({ column, values }) => `<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${columnName(column)}2:${columnName(column)}5000"><formula1>"${encode(values.join(','))}"</formula1></dataValidation>`).join('')}</dataValidations>`
    : '';
  return `${HEAD}<worksheet xmlns="${MAIN}"><sheetViews><sheetView rightToLeft="1" workbookViewId="0">${pane}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="18"/>${columns}<sheetData>${rows.map((row, r) => `<row r="${r + 1}">${cells(row, r)}</row>`).join('')}</sheetData>${validations}</worksheet>`;
}

const STYLES = `${HEAD}<styleSheet xmlns="${MAIN}"><fonts count="2"><font><sz val="12"/><name val="Arial"/></font><font><b/><sz val="12"/><color rgb="FFFFFFFF"/><name val="Arial"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF5B2C83"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" readingOrder="2"/></xf><xf numFmtId="49" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1" readingOrder="2"/></xf></cellXfs></styleSheet>`;

/** `sheets` is `[{ name, rows, widths?, header?, lists? }]`, every cell text. */
export function writeXlsx(sheets) {
  const files = {
    '[Content_Types].xml': `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CONTENT}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${CONTENT}.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${CONTENT}.worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels': `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>${sheets.map((s, i) => `<sheet name="${encode(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
  };
  sheets.forEach((sheet, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = sheetXml(sheet);
  });
  return new Blob([zip(files)], { type: MIME });
}

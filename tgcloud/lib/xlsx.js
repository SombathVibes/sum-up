// Editing an .xlsx at the XML level, ported from the lottery report tool's
// fill_day.py: the workbook is never round-tripped through a spreadsheet
// library (that drops the Data Validation extension and breaks tables), only
// existing cells are rewritten in xl/worksheets/*.xml, keeping their style,
// and Excel recalculates every formula on open (fullCalcOnLoad).

import { readZip, writeZip } from './zip.js';

const dec = new TextDecoder();
const enc = new TextEncoder();
const EPOCH = Date.UTC(1899, 11, 30);

/** Excel's day number for 'YYYY-MM-DD'. */
export const serial = (day) => Math.round((Date.parse(`${day}T00:00:00Z`) - EPOCH) / 86400000);

const escapeXml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unescapeXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&amp;/g, '&');

const styleOf = (attrs) => attrs.match(/ s="\d+"/)?.[0] ?? '';

/**
 * A sheet's XML cut into its rows, so finding or changing a cell only looks at
 * its own row: a whole month's Excel sets thousands of cells, and going through
 * the full sheet for each took seconds (a Worker run has very little CPU time).
 */
class Sheet {
  constructor(xml) {
    this.pieces = []; // the XML before the first row, then each row (the last with what follows)
    this.rows = new Map(); // row number → its piece
    this.changed = false;
    let at = 0;
    for (let next = xml.indexOf('<row '); next >= 0;) {
      this.pieces.push(xml.slice(at, next));
      at = next;
      const r = xml.slice(at, xml.indexOf('>', at)).match(/ r="(\d+)"/)?.[1];
      if (r && !this.rows.has(r)) this.rows.set(r, this.pieces.length);
      next = xml.indexOf('<row ', at + 5);
    }
    this.pieces.push(xml.slice(at));
  }

  /** A cell: { piece, from, to, attrs, xml }, or null when the sheet doesn't have it. */
  find(ref) {
    const piece = this.rows.get(ref.replace(/^[A-Z]+/, ''));
    if (piece === undefined) return null;
    const row = this.pieces[piece];
    const tag = `<c r="${ref}"`;
    const from = row.indexOf(tag);
    if (from < 0) return null;
    const close = row.indexOf('>', from);
    const alone = row[close - 1] === '/';
    const to = alone ? close + 1 : row.indexOf('</c>', close) + 4;
    return { piece, from, to, attrs: row.slice(from + tag.length, alone ? close - 1 : close), xml: row.slice(from, to) };
  }

  replace({ piece, from, to }, cell) {
    const row = this.pieces[piece];
    this.pieces[piece] = row.slice(0, from) + cell + row.slice(to);
    this.changed = true;
  }

  toString() { return this.pieces.join(''); }
}

const partOf = (target) => `xl/${target.replace(/^\//, '').replace(/^xl\//, '')}`;

export class Book {
  /** files: from readZip; workbook and rels: the XML naming the sheets. */
  constructor(files, workbook, rels) {
    this.files = files;
    this.workbook = workbook;
    this.sheets = new Map(); // part → Sheet, those loaded
    this.parts = new Map();
    for (const [, name, rid] of workbook.matchAll(/<sheet [^>]*name="([^"]+)"[^>]*r:id="(rId\d+)"/g)) {
      const rel = rels.match(new RegExp(`<Relationship [^>]*Id="${rid}"[^>]*Target="([^"]+)"`))
        ?? rels.match(new RegExp(`<Relationship [^>]*Target="([^"]+)"[^>]*Id="${rid}"`));
      this.parts.set(unescapeXml(name), partOf(rel[1]));
    }
  }

  static async open(bytes) {
    const files = await readZip(bytes);
    const text = async (part) => {
      const f = files.find((x) => x.name === part);
      if (!f) throw new Error(`xlsx: no part ${part}`);
      return dec.decode(await f.read());
    };
    return new Book(files, await text('xl/workbook.xml'), await text('xl/_rels/workbook.xml.rels'));
  }

  has(sheetName) { return this.parts.has(sheetName); }

  /** A sheet to edit with put() and the like; unpacked on first use. */
  async sheet(name) {
    const part = this.parts.get(name);
    if (!this.sheets.has(part)) {
      const f = this.files.find((x) => x.name === part);
      if (!f) throw new Error(`xlsx: no sheet ${name}`);
      this.sheets.set(part, new Sheet(dec.decode(await f.read())));
    }
    return this.sheets.get(part);
  }

  /** The workbook's bytes; parts that weren't changed are copied as they are. */
  async save() {
    const edited = new Map([...this.sheets].filter(([, s]) => s.changed).map(([part, s]) => [part, String(s)]));
    if (!this.workbook.includes('fullCalcOnLoad')) edited.set('xl/workbook.xml', this.workbook.replace(/<calcPr ([^>]*?)\/>/, '<calcPr $1 fullCalcOnLoad="1"/>'));
    return writeZip(this.files.map((f) => (edited.has(f.name) ? { name: f.name, bytes: enc.encode(edited.get(f.name)) } : f)));
  }
}

const filled = (cell) => /<v>[^<]|<is>/.test(cell.xml);

export const hasValue = (s, ref) => {
  const c = s.find(ref);
  return !!c && filled(c);
};

export function getNum(s, ref) {
  const c = s.find(ref);
  const v = c?.xml.match(/<v>([^<]*)<\/v>/);
  return v && !c.attrs.includes('t="s"') && !c.attrs.includes('t="str"') ? Number(v[1]) : null;
}

/** Number / text / null (blank) into an EXISTING cell of a sheet, keeping its style; never over a formula. */
export function put(s, ref, value) {
  const c = s.find(ref);
  if (!c && value == null) return;
  if (!c) throw new Error(`xlsx: cell ${ref} does not exist in the sheet`);
  if (c.xml.includes('<f')) throw new Error(`xlsx: refusing to overwrite formula cell ${ref}`);
  const st = styleOf(c.attrs);
  let cell;
  if (value == null) cell = `<c r="${ref}"${st}/>`;
  else if (typeof value === 'string') cell = `<c r="${ref}"${st} t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`;
  else cell = `<c r="${ref}"${st}><v>${value}</v></c>`;
  s.replace(c, cell);
}

/** An empty, non-formula cell becomes a formula (e.g. MainPage!BJ = -BI). */
export function putFormulaIfEmpty(s, ref, formula) {
  const c = s.find(ref);
  if (!c || c.xml.includes('<f') || filled(c)) return;
  s.replace(c, `<c r="${ref}"${styleOf(c.attrs)}><f>${formula}</f></c>`);
}

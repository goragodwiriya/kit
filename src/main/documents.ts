/**
 * Word, Excel and PowerPoint files as text that a model reads well: headings, lists and tables
 * as Markdown, cells with their places. Older and other kinds go through LibreOffice first.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {Zip, all, child, nodes, parse, relations, value, walk, type Node} from './zip.ts';
import {many, tr} from '../shared/words.ts';

export type PictureType = 'png' | 'jpg' | 'gif' | 'webp';
export interface Document {
  text: string;
  pictures: {name: string; type: PictureType; data: Buffer}[];
  /** What was too much, for the person and the model */
  left: string;
}

export const MAX_TEXT = 290_000;
export const MAX_PICTURES = 10;
/** Lines and small logos say nothing */
const MIN_PICTURE = 3000;
const MAX_PICTURE = 5_000_000;
/** What LibreOffice makes of the kinds that are not read here */
const OTHERS: Record<string, string> = {doc: 'docx', dot: 'docx', rtf: 'docx', odt: 'docx', ott: 'docx', wps: 'docx', xls: 'xlsx', xlsb: 'xlsx', xlt: 'xlsx', ods: 'xlsx', ppt: 'pptx', pps: 'pptx', odp: 'pptx'};
const KINDS = /\.(doc[xm]|dotx|xls[xm]|xltx|pp[ts]x|pptm|potx)$/i;

const extension = (name: string): string => /\.([^.]+)$/.exec(name)?.[1].toLowerCase() || '';
export const isDocument = (name: string): boolean => KINDS.test(name) || extension(name) in OTHERS;

export const pictureType = (data: Buffer): PictureType | null => {
  const head = data.subarray(0, 12);
  return head.subarray(0, 4).toString('hex') === '89504e47' ? 'png' : head.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'jpg'
    : head.subarray(0, 4).toString() === 'GIF8' ? 'gif' : head.subarray(0, 4).toString() === 'RIFF' && head.subarray(8).toString() === 'WEBP' ? 'webp' : null;
};

/** Pieces of text up to the size that is sent */
class Out {
  text = '';
  private size = 0;

  /** false: it does not fit any more */
  add(piece: string): boolean {
    this.size += Buffer.byteLength(piece);
    if (this.size > MAX_TEXT) return false;
    this.text += piece;
    return true;
  }
}

/** The pictures of a document, each once, in the order they appear */
class Pictures {
  readonly found: Document['pictures'] = [];
  more = 0;
  private readonly zip: Zip;
  private readonly known = new Map<string, string>();

  constructor(zip: Zip) {
    this.zip = zip;
  }

  /** What stands for it in the text */
  take(file: string | undefined): string {
    if (!file) return '';
    const known = this.known.get(file);
    if (known !== undefined) return known;
    const data = this.zip.bytes(file);
    const type = data && pictureType(data);
    let mark = '';
    if (type && data.length >= MIN_PICTURE && data.length <= MAX_PICTURE) {
      if (this.found.length < MAX_PICTURES) {
        const name = tr(`รูป ${this.found.length + 1}`, `Picture ${this.found.length + 1}`);
        this.found.push({name, type, data});
        mark = `[${name}]`;
      } else {
        this.more++;
      }
    }
    this.known.set(file, mark);
    return mark;
  }
}

const table = (rows: string[][]): string => {
  const width = Math.max(0, ...rows.map(r => r.length));
  if (!width) return '';
  const line = (cells: string[]): string => `| ${Array.from({length: width}, (_, i) => (cells[i] || '').replace(/\s*\n\s*/g, '<br>').replace(/\|/g, '\\|').trim()).join(' | ')} |\n`;
  return line(rows[0]) + `|${' --- |'.repeat(width)}\n` + rows.slice(1).map(line).join('');
};
const leftOf = (list: string[]): string => list.filter(Boolean).join(' · ');

// ---- Word -------------------------------------------------------------------
const letters = (n: number, from: string): string => {
  let s = '';
  for (let i = n; i > 0; i = Math.floor((i - 1) / from.length)) s = from[(i - 1) % from.length] + s;
  return s;
};
const roman = (n: number): string => ([[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']] as [number, string][])
  .reduce((s, [size, mark]) => {
    while (n >= size) {
      s += mark;
      n -= size;
    }
    return s;
  }, '');
const thaiDigits = (n: number): string => String(n).replace(/\d/g, d => String.fromCharCode(0xe50 + Number(d)));
const numbered = (n: number, format: string): string => {
  switch (format) {
    case 'lowerLetter': return letters(n, 'abcdefghijklmnopqrstuvwxyz');
    case 'upperLetter': return letters(n, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    case 'lowerRoman': return roman(n);
    case 'upperRoman': return roman(n).toUpperCase();
    case 'thaiLetters': return letters(n, 'กขคงจฉชซฌญฎฏฐฑฒณดตถทธนบปผฝพฟภมยรลวศษสหฬอฮ');
    case 'thaiNumbers': return thaiDigits(n);
    case 'decimalZero': return String(n).padStart(2, '0');
    case 'none': return '';
    default: return String(n);
  }
};

interface Level {
  start: number;
  format: string;
  text: string;
}
class Word {
  private readonly zip: Zip;
  private readonly pictures: Pictures;
  private readonly styles = new Map<string, {name: string; base: string; level: number; list?: Node}>();
  private readonly lists = new Map<string, {id: string; levels: Map<number, Level>}>();
  private readonly counts = new Map<string, number[]>();
  private links = new Map<string, {to: string; outside: boolean}>();
  /** Text boxes of the paragraph that is being read */
  private boxes: string[] = [];

  constructor(zip: Zip, pictures: Pictures) {
    this.zip = zip;
    this.pictures = pictures;
    for (const s of all(parse(zip.text('word/styles.xml')), 'w:style')) {
      const p = child(s, 'w:pPr');
      this.styles.set(s.at['w:styleId'], {name: value(s, 'w:name') || '', base: value(s, 'w:basedOn') || '', level: Number(value(p, 'w:outlineLvl') ?? -1), list: child(p, 'w:numPr')});
    }
    const xml = parse(zip.text('word/numbering.xml'));
    const levelsOf = (node: Node): [number, Level][] => all(node, 'w:lvl').map(l => [Number(l.at['w:ilvl']), {start: Number(value(l, 'w:start') ?? 1), format: value(l, 'w:numFmt') || 'decimal', text: value(l, 'w:lvlText') || ''}]);
    const kinds = new Map(all(xml, 'w:abstractNum').map(a => [a.at['w:abstractNumId'], levelsOf(a)]));
    for (const n of all(xml, 'w:num')) {
      const levels = new Map([...kinds.get(value(n, 'w:abstractNumId') || '') || [], ...levelsOf(n)]);
      const again = all(n, 'w:lvlOverride').some(o => child(o, 'w:startOverride'));
      for (const o of all(n, 'w:lvlOverride')) {
        const level = levels.get(Number(o.at['w:ilvl']));
        const start = value(o, 'w:startOverride');
        if (level && start) levels.set(Number(o.at['w:ilvl']), {...level, start: Number(start)});
      }
      this.lists.set(n.at['w:numId'], {id: again ? 'n' + n.at['w:numId'] : 'a' + value(n, 'w:abstractNumId'), levels});
    }
  }

  part(name: string, root: string): Node[] {
    this.links = relations(this.zip, name);
    return nodes(all(parse(this.zip.text(name)), root)[0]);
  }

  private heading(style: string | undefined, seen = 0): number {
    const s = style ? this.styles.get(style) : undefined;
    if (!s || seen > 10) return 0;
    const named = /^heading (\d)/i.exec(s.name);
    return named ? Number(named[1]) : /^title$/i.test(s.name) ? 1 : s.level >= 0 && s.level < 9 ? s.level + 1 : this.heading(s.base, seen + 1);
  }

  private listOf(p: Node | undefined, style: string | undefined): Node | undefined {
    const own = child(p, 'w:numPr');
    for (let s = style ? this.styles.get(style) : undefined, i = 0; !own && s && i < 10; s = this.styles.get(s.base), i++) if (s.list) return s.list;
    return own;
  }

  /** The number or bullet that Word draws before a paragraph */
  private mark(list: Node | undefined): {mark: string; level: number} | null {
    const found = this.lists.get(value(list, 'w:numId') || '');
    const at = Number(value(list, 'w:ilvl') ?? 0);
    const level = found?.levels.get(at);
    if (!found || !level) return null;
    const counts = this.counts.get(found.id) || [];
    this.counts.set(found.id, counts);
    counts[at] = (counts[at] ?? level.start - 1) + 1;
    counts.length = at + 1;
    if (level.format === 'bullet') return {mark: '- ', level: at};
    const text = level.text.replace(/%(\d)/g, (_, n) => {
      const i = Number(n) - 1;
      const of = found.levels.get(i);
      return of ? numbered(counts[i] ?? of.start, of.format) : '';
    });
    return {mark: text ? text + ' ' : '', level: at};
  }

  /** The text of runs, without what was deleted */
  private runs(node: Node): string {
    return nodes(node).map(n => {
      switch (n.name) {
        case 'w:t': case 'm:t': return n.has.filter(x => typeof x === 'string').join('');
        case 'w:tab': case 'w:ptab': return '\t';
        case 'w:br': return n.at['w:type'] === 'page' ? '' : '\n';
        case 'w:cr': return '\n';
        case 'w:noBreakHyphen': return '-';
        case 'w:footnoteReference': return `[^${n.at['w:id']}]`;
        case 'w:endnoteReference': return `[^e${n.at['w:id']}]`;
        case 'w:commentReference': return `[^c${n.at['w:id']}]`;
        case 'a:blip': return this.pictures.take(this.links.get(n.at['r:embed'])?.to);
        case 'v:imagedata': return this.pictures.take(this.links.get(n.at['r:id'])?.to);
        case 'w:txbxContent':
          this.boxes.push(this.blocks(nodes(n)));
          return '';
        case 'w:hyperlink': {
          const text = this.runs(n);
          const link = this.links.get(n.at['r:id']);
          return link?.outside && text && !text.includes(link.to) ? `[${text}](${link.to})` : text;
        }
        case 'w:pPr': case 'w:rPr': case 'w:del': case 'w:moveFrom': case 'w:instrText': case 'mc:Fallback': case 'w:sdtPr': return '';
        default: return this.runs(n);
      }
    }).join('');
  }

  private paragraph(p: Node): string {
    const about = child(p, 'w:pPr');
    const style = value(about, 'w:pStyle');
    const own = Number(value(about, 'w:outlineLvl') ?? 9);
    const heading = this.heading(style) || (own < 9 ? own + 1 : 0);
    const outer = this.boxes;
    this.boxes = [];
    const text = this.runs(p).replace(/[ \t]+\n/g, '\n').trimEnd();
    const boxes = this.boxes.map(b => b + '\n').join('');
    this.boxes = outer;
    if (!text.trim()) return boxes;
    const list = this.mark(this.listOf(about, style));
    if (heading) return `${'#'.repeat(Math.min(heading, 6))} ${list?.mark || ''}${text.replace(/\n/g, ' ').trim()}\n\n${boxes}`;
    return (list ? '  '.repeat(list.level) + list.mark + text.trimStart() + '\n' : text + '\n\n') + boxes;
  }

  private table(t: Node): string {
    return table(all(t, 'w:tr').map(row => all(row, 'w:tc').flatMap(cell => {
      const about = child(cell, 'w:tcPr');
      const merged = child(about, 'w:vMerge');
      const text = merged && merged.at['w:val'] !== 'restart' ? '' : this.blocks(nodes(cell)).trim().replace(/\n{2,}/g, '\n');
      return [text, ...Array<string>(Math.max(0, Math.min(60, Number(value(about, 'w:gridSpan') ?? 1) - 1))).fill('')];
    })));
  }

  /** One by one, so that a long document can be cut between them */
  * each(list: Node[]): Generator<string> {
    let listed = false;
    for (const n of list) {
      if (n.name === 'w:p') {
        const text = this.paragraph(n);
        const inList = /[^\n]\n$/.test(text);
        if (text) yield (listed && !inList ? '\n' : '') + text;
        if (text) listed = inList;
      } else if (n.name === 'w:tbl') {
        yield `${listed ? '\n' : ''}${this.table(n)}\n`;
        listed = false;
      } else if (!['w:del', 'w:moveFrom', 'mc:Fallback', 'w:sectPr', 'w:sdtPr'].includes(n.name)) {
        yield* this.each(nodes(n));
      }
    }
  }

  blocks(list: Node[]): string {
    return [...this.each(list)].join('');
  }

  /** Footnotes, endnotes and comments */
  notes(file: string, root: string, one: string, mark: string): string {
    return this.part(`word/${file}.xml`, root).filter(n => n.name === one && !n.at['w:type'])
      .map(n => `[^${mark}${n.at['w:id']}]: ${n.at['w:author'] ? `${tr(`ความเห็นของ ${n.at['w:author']}:`, `Comment by ${n.at['w:author']}:`)} ` : ''}${this.blocks(nodes(n)).trim().replace(/\s*\n\s*/g, ' ')}\n`).join('');
  }
}

const readWord = (zip: Zip): Document => {
  const pictures = new Pictures(zip);
  const word = new Word(zip, pictures);
  const main = [...relations(zip, '').values()].find(r => r.type === 'officeDocument')?.to || 'word/document.xml';
  const out = new Out();
  let whole = true;
  for (const piece of word.each(word.part(main, 'w:body'))) {
    whole = out.add(piece);
    if (!whole) break;
  }
  if (whole) {
    const around = new Set(zip.names.filter(n => /^word\/(header|footer)\d*\.xml$/.test(n)).map(n => word.blocks(word.part(n, n.includes('header') ? 'w:hdr' : 'w:ftr')).trim()).filter(t => /\p{L}{2}/u.test(t)));
    const notes = word.notes('footnotes', 'w:footnotes', 'w:footnote', '') + word.notes('endnotes', 'w:endnotes', 'w:endnote', 'e') + word.notes('comments', 'w:comments', 'w:comment', 'c');
    whole = out.add((notes && '\n' + notes) + [...around].map(t => `\n${tr(`หัวหรือท้ายกระดาษ: ${t.replace(/\s*\n\s*/g, ' / ')}`, `Header or footer: ${t.replace(/\s*\n\s*/g, ' / ')}`)}\n`).join(''));
  }
  return {text: out.text.trim().replace(/\n{3,}/g, '\n\n') + '\n', pictures: pictures.found, left: leftOf([whole ? '' : tr('เนื้อหาส่วนท้ายของเอกสาร', 'Text at the end of the document'), pictures.more ? tr(`อีก ${pictures.more} รูป`, many(pictures.more, 'more picture')) : ''])};
};

// ---- Excel ------------------------------------------------------------------
/** Formats that Excel has without naming them in the file */
const DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const styleKind = (id: number, code: string): '' | 'date' | 'percent' => {
  const bare = code.replace(/"[^"]*"|\\.|\[[^\]]*\]|_./g, '');
  return id === 9 || id === 10 || bare.includes('%') ? 'percent' : DATES.has(id) || /[dyhs]/i.test(bare) && !/general/i.test(bare) ? 'date' : '';
};
const dateOf = (n: number, from1904: boolean): string => {
  const time = new Date(Math.round((n + (from1904 ? 1462 : 0) - 25569) * 86400) * 1000);
  if (Number.isNaN(+time)) return String(n);
  const [day, clock] = time.toISOString().slice(0, 19).split('T');
  return n < 1 ? clock : clock === '00:00:00' ? day : `${day} ${clock}`;
};
const column = (name: string): number => [...name].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
const local = (name: string): string => name.slice(name.indexOf(':') + 1);

const readExcel = (zip: Zip): Document => {
  const main = zip.names.find(n => /^xl\/workbook\.xml$/i.test(n)) || 'xl/workbook.xml';
  const links = relations(zip, main);
  const book = parse(zip.text(main).replace(/<(\/?)\w+:/g, '<$1'));
  const from1904 = /^(1|true)$/.test(all(book, 'workbookPr')[0]?.at.date1904 || '');
  const strings: string[] = [];
  let text = '';
  let sounds = false;
  walk(zip.text([...links.values()].find(l => l.type === 'sharedStrings')?.to || ''), {
    open: name => {
      if (local(name) === 'si') text = '';
      if (local(name) === 'rPh') sounds = true;
    },
    close: name => {
      if (local(name) === 'si') strings.push(text.trim());
      if (local(name) === 'rPh') sounds = false;
    },
    text: t => {
      if (!sounds) text += t;
    }
  });
  const looks = parse(zip.text([...links.values()].find(l => l.type === 'styles')?.to || '').replace(/<(\/?)\w+:/g, '<$1'));
  const formats = new Map(all(looks, 'numFmt').map(f => [Number(f.at.numFmtId), f.at.formatCode || '']));
  const kinds = all(all(looks, 'cellXfs')[0], 'xf').map(x => styleKind(Number(x.at.numFmtId), formats.get(Number(x.at.numFmtId)) || ''));

  const out = new Out();
  const left: string[] = [];
  for (const sheet of all(book, 'sheet')) {
    const {name = '', state} = sheet.at;
    const file = links.get(sheet.at['r:id'] ?? sheet.at.id)?.to || '';
    if (!/worksheets\//.test(file)) continue; // a chart
    if (left.length) {
      left.push(tr(`ชีต ${name}`, `Sheet ${name}`));
      continue;
    }
    const rows: {at: number; cells: string[]}[] = [];
    let width = 0;
    let cell = {column: 0, type: '', look: '', value: '', formula: ''};
    let inside = '';
    let cells: string[] = [];
    let at = 0;
    let full = false;
    let bytes = 0;
    walk(zip.text(file), {
      open: (tag, a) => {
        const what = local(tag);
        if (what === 'row') {
          at = Number(a.r) || at + 1;
          cells = [];
          cell.column = 0;
        } else if (what === 'c') {
          cell = {column: a.r ? column(a.r.replace(/\d+$/, '')) : cell.column + 1, type: a.t || '', look: kinds[Number(a.s)] || '', value: '', formula: ''};
        }
        inside = what;
      },
      text: t => {
        if (inside === 'v' || inside === 't') cell.value += t;
        else if (inside === 'f') cell.formula += t;
      },
      close: tag => {
        const what = local(tag);
        inside = '';
        if (what === 'c') {
          const {type, look, formula} = cell;
          const number = Number(cell.value);
          const shown = type === 's' ? strings[number] ?? '' : type === 'b' ? (cell.value === '1' ? 'TRUE' : 'FALSE') : type || !cell.value || Number.isNaN(number) ? cell.value.trim()
            : look === 'date' ? dateOf(number, from1904) : look === 'percent' ? `${Number((number * 100).toPrecision(12))}%` : String(Number(number.toPrecision(15)));
          if (cell.column <= 1000) cells[cell.column - 1] = shown + (formula ? ` {=${formula.slice(0, 200)}}` : '');
        } else if (what === 'row' && cells.some(Boolean)) {
          bytes += Buffer.byteLength(cells.join(' | '));
          if (bytes > MAX_TEXT) {
            full = true;
            return false;
          }
          rows.push({at, cells});
          width = Math.max(width, cells.length);
        } else if (what === 'sheetData') {
          return false;
        }
      }
    });
    const head = `## ${tr('ชีต', 'Sheet')} ${name}${state && state !== 'visible' ? tr(' (ซ่อนไว้)', ' (hidden)') : ''}\n`;
    if (!rows.length) {
      out.add(head + `${tr('ว่าง', 'empty')}\n\n`);
      continue;
    }
    // Columns and rows as in Excel, so that the model can name a cell
    const used = Array.from({length: width}, (_, i) => i).filter(i => rows.some(r => r.cells[i]));
    const lines = table([['', ...used.map(i => letters(i + 1, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'))], ...rows.map(r => [String(r.at), ...used.map(i => r.cells[i] || '')])]).split('\n');
    let shown = 0;
    if (out.add(head + lines.slice(0, 2).join('\n') + '\n')) {
      for (const line of lines.slice(2, -1)) {
        if (!out.add(line + '\n')) {
          full = true;
          break;
        }
        shown++;
      }
    } else {
      full = true;
    }
    if (full) left.push(shown ? tr(`ชีต ${name} ตั้งแต่แถว ${rows[shown]?.at ?? rows.at(-1)!.at + 1}`, `Sheet ${name} from row ${rows[shown]?.at ?? rows.at(-1)!.at + 1}`) : tr(`ชีต ${name}`, `Sheet ${name}`));
    out.text += '\n';
  }
  return {text: out.text.trim() + '\n', pictures: [], left: leftOf([left.slice(0, 5).join(', ') + (left.length > 5 ? ` ${tr(`และอีก ${left.length - 5} ชีต`, `and ${many(left.length - 5, 'more sheet')}`)}` : '')])};
};

// ---- PowerPoint -------------------------------------------------------------
const lineOf = (p: Node): string => nodes(p).map(n => (n.name === 'a:br' ? '\n' : n.name === 'a:pPr' ? '' : n.name === 'a:t' ? n.has.filter(x => typeof x === 'string').join('') : lineOf(n))).join('');
const linesOf = (node: Node): string[] => all(node, 'a:p').map(p => {
  const level = Number(child(p, 'a:pPr')?.at.lvl || 0);
  const line = lineOf(p).trim();
  return line && '  '.repeat(level) + line;
}).filter(Boolean);

const readPowerPoint = (zip: Zip): Document => {
  const pictures = new Pictures(zip);
  const main = 'ppt/presentation.xml';
  const links = relations(zip, main);
  const out = new Out();
  const left: string[] = [];
  const slides = all(parse(zip.text(main)), 'p:sldId').map(s => links.get(s.at['r:id'])?.to).filter(f => f !== undefined);
  for (const [i, file] of slides.entries()) {
    const own = relations(zip, file);
    const slide = parse(zip.text(file));
    const hidden = child(slide, 'p:sld')?.at.show === '0';
    let title = '';
    const body: string[] = [];
    const read = (node: Node): void => {
      for (const n of nodes(node)) {
        if (n.name === 'p:sp') {
          const kind = all(child(n, 'p:nvSpPr'), 'p:ph')[0]?.at.type || '';
          const lines = linesOf(n);
          if (/title/i.test(kind) && !title && lines.length) title = lines.join(' ').trim();
          else if (!/^(dt|ftr|sldNum)$/.test(kind)) body.push(...lines);
        } else if (n.name === 'a:tbl') {
          body.push('\n' + table(all(n, 'a:tr').map(r => all(r, 'a:tc').map(c => linesOf(c).join('\n')))));
        } else if (n.name === 'a:blip') {
          body.push(pictures.take(own.get(n.at['r:embed'])?.to));
        } else if (n.name !== 'mc:Fallback') {
          read(n);
        }
      }
    };
    read(slide);
    const note = [...own.values()].find(r => r.type === 'notesSlide')?.to;
    const notes = !note ? [] : all(parse(zip.text(note)), 'p:sp').filter(s => all(s, 'p:ph')[0]?.at.type === 'body').flatMap(linesOf);
    if (!out.add(`## ${tr('สไลด์', 'Slide')} ${i + 1}${title ? `: ${title}` : ''}${hidden ? tr(' (ซ่อนไว้)', ' (hidden)') : ''}\n${body.filter(Boolean).map(l => l + '\n').join('')}${notes.length ? `${tr(`บันทึกผู้บรรยาย: ${notes.join(' / ')}`, `Speaker notes: ${notes.join(' / ')}`)}\n` : ''}\n`)) {
      left.push(tr(`สไลด์ ${i + 1}–${slides.length}`, `Slides ${i + 1}–${slides.length}`));
      break;
    }
  }
  return {text: out.text.trim() + '\n', pictures: pictures.found, left: leftOf([...left, pictures.more ? tr(`อีก ${pictures.more} รูป`, many(pictures.more, 'more picture')) : ''])};
};

// ---- All of them ------------------------------------------------------------
export const onPath = (program: string, PATH: string): boolean => PATH.split(path.delimiter).some(p => ['', ...(process.platform === 'win32' ? ['.exe', '.com'] : [])].some(end => fs.existsSync(path.join(p, program + end))));
export const hasOffice = (PATH: string): boolean => onPath('soffice', PATH);

/** Lets LibreOffice make another kind of a file. It starts anew, beside one that the person has open */
export const convert = async (data: Buffer | string, from: string, to: string, PATH: string, more: string[] = []): Promise<Buffer> => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-office-'));
  try {
    fs.writeFileSync(path.join(folder, `file.${from}`), data, {mode: 0o600});
    await promisify(execFile)('soffice', [`-env:UserInstallation=${pathToFileURL(path.join(folder, 'profile')).href}`, '--headless', '--norestore', ...more, '--convert-to', to, '--outdir', path.join(folder, 'out'), path.join(folder, `file.${from}`)],
      {env: {...process.env, PATH}, timeout: 120000});
    return fs.readFileSync(path.join(folder, 'out', `file.${to.split(':')[0]}`));
  } finally {
    fs.rmSync(folder, {recursive: true, force: true});
  }
};

/** @throws Error with a text for the person */
export const readDocument = async (name: string, data: Buffer, PATH = process.env.PATH!): Promise<Document> => {
  let kind = extension(name);
  const old = data.subarray(0, 4).toString('hex') === 'd0cf11e0'; // what Office wrote before 2007, and files with a password
  if (old && KINDS.test(name)) throw new Error(tr('ไฟล์นี้ใส่รหัสผ่านไว้ บันทึกเป็นไฟล์ที่ไม่มีรหัสผ่านก่อน', 'This file has a password. Save it without one first'));
  if (kind in OTHERS) {
    if (!hasOffice(PATH)) throw new Error(tr(`ไฟล์ .${kind} ต้องมี LibreOffice ในเครื่องจึงจะอ่านได้ หรือบันทึกเป็น .${OTHERS[kind]} ก่อน`, `Reading .${kind} files needs LibreOffice on this computer. Or save it as .${OTHERS[kind]} first`));
    data = await convert(data, kind, OTHERS[kind], PATH).catch(() => {
      throw new Error(tr('LibreOffice เปิดไฟล์นี้ไม่ได้ ไฟล์อาจเสียหรือใส่รหัสผ่านไว้', 'LibreOffice cannot open this file. It may be damaged or have a password'));
    });
    kind = OTHERS[kind];
  }
  try {
    const zip = new Zip(data);
    return kind.startsWith('d') ? readWord(zip) : kind.startsWith('x') ? readExcel(zip) : readPowerPoint(zip);
  } catch (e) {
    console.error(e);
    throw new Error(tr('เปิดไฟล์นี้ไม่ได้ ไฟล์อาจเสีย', 'This file cannot be opened. It may be damaged'));
  }
};

/** Text that is not in UTF-8 comes from an older Windows program: Thai, or UTF-16. null: it is no text */
export const readText = (data: Buffer): string | null => {
  const odd = (s: string): boolean => /[\0-\x08\x0e-\x1a\x1c-\x1f]/.test(s.slice(0, 100_000));
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data);
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be').decode(data);
  try {
    const text = new TextDecoder('utf-8', {fatal: true}).decode(data);
    return odd(text) ? null : text;
  } catch {}
  const text = new TextDecoder('windows-874').decode(data);
  return odd(data.toString('latin1')) || (text.match(/[\ufffd\x80-\x9f]/g)?.length || 0) > text.length / 50 ? null : text;
};

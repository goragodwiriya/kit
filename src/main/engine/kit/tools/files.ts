/** Read, Write, Edit and NotebookEdit */
import fs from 'node:fs';
import path from 'node:path';
import {structuredPatch} from 'diff';
import {z} from 'zod';
import type {Hunk} from '../../parts.ts';
import {kindOf} from '../../pictures.ts';
import {resolve, within} from '../../projects.ts';
import type {Block} from '../model.ts';
import {folderRule} from '../rules.ts';
import {instructionsNear} from '../settings.ts';
import {digest} from '../session.ts';
import {define, type May, type Output, type Place, type Tool} from './tool.ts';

const MAX_LINES = 2000;
const MAX_LINE = 2000;
/** Of one answer: some 25,000 tokens of code */
const MAX_TEXT = 90000;
const MAX_FILE = 30_000_000;
/** Base64 of a picture, and its longer side: more is not taken by every model */
const MAX_PICTURE = 3_500_000;
const TYPES: Record<string, string> = {png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp'};

// ---- Text in the letters of its file ---------------------------------------------
interface Text {
  text: string;
  encoding: 'utf-8' | 'utf-16le' | 'windows-874';
  bom: boolean;
  /** Its lines end as on Windows */
  crlf: boolean;
}
/** Thai files from before UTF-8 have one byte for a letter */
const thai = (): Map<string, number> => new Map(Array.from({length: 256}, (_, n): [string, number] => [new TextDecoder('windows-874').decode(Uint8Array.of(n)), n]));

/** null: it is no text */
export const textOf = (data: Buffer): Text | null => {
  const crlf = (text: string): boolean => (text.match(/\r\n/g)?.length || 0) > (text.match(/(?<!\r)\n/g)?.length || 0);
  const make = (encoding: Text['encoding'], from: number): Text => {
    const text = new TextDecoder(encoding, {fatal: encoding === 'utf-8', ignoreBOM: true}).decode(data.subarray(from));
    return {text, encoding, bom: from > 0, crlf: crlf(text)};
  };
  if (data[0] === 0xff && data[1] === 0xfe) return make('utf-16le', 2);
  if (data.subarray(0, 8000).includes(0)) return null;
  try {
    return make('utf-8', data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf ? 3 : 0);
  } catch {
    return make('windows-874', 0);
  }
};
const dataOf = (text: string, {encoding, bom}: Pick<Text, 'encoding' | 'bom'>): Buffer => {
  if (encoding === 'utf-16le') return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  if (encoding === 'utf-8') return Buffer.concat([bom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0), Buffer.from(text)]);
  const letters = thai();
  return Buffer.from([...text].map(c => {
    const n = letters.get(c);
    if (n === undefined) throw new Error(`The file is in the old Thai encoding windows-874, which has no "${c}". Leave that out, or convert the file to UTF-8 first.`);
    return n;
  }));
};

// ---- Places --------------------------------------------------------------------
export const placeOf = ({folder, session}: Place, given: string): string => path.resolve(session.state.cwd || folder, given.replace(/^~(?=[\\/]|$)/, process.env.HOME || process.env.USERPROFILE || '~'));

/** The file itself and where links lead: neither may be closed */
const shut = (place: Place, file: string): boolean => place.closed(file) || place.closed(resolve(file));
const CLOSED: May = {no: 'This file is closed to you: it holds passwords or keys. Do not work around that; ask the user when you need to know something from it.'};

export const mayRead = (place: Place, file: string): May => {
  if (shut(place, file)) return CLOSED;
  const real = resolve(file);
  return !place.reads || within(resolve(place.folder), real) || place.reads.some(f => within(resolve(f), real)) ? 'yes' : 'ask';
};

/** Files that decide what programs do here: a change of them is asked about in every mode */
const SENSITIVE = /(^|[\\/])(\.git|\.claude|\.vscode|\.idea|\.husky)[\\/]|(^|[\\/])(\.gitconfig|\.gitmodules|\.mcp\.json|\.(bash|zsh)(rc|_profile|env)|\.profile|\.npmrc)$/i;
const isSensitive = (place: Place, file: string): boolean => SENSITIVE.test(path.relative(resolve(place.folder), resolve(file))) || place.scripts.some(s => resolve(s) === resolve(file));

const mayEdit = (place: Place, file: string): May => {
  if (shut(place, file)) return CLOSED;
  if (place.mode() === 'plan') return {no: 'Nothing may be changed while you plan. Finish the plan and show it with ExitPlanMode.'};
  return place.mode() === 'acceptEdits' && within(resolve(place.folder), resolve(file)) && !isSensitive(place, file) ? 'yes' : 'ask';
};
const alwaysEdit = (place: Place, file: string): 'edits' | null => (within(resolve(place.folder), resolve(file)) && !isSensitive(place, file) ? 'edits' : null);

// ---- Changing ---------------------------------------------------------------------
const MISSING = 'Read it with the Read tool first';
/** Whether all of it stands in what a tool gave in this chat, such as a command with cat */
const printed = ({session}: Place, text: string): boolean => {
  const whole = text.replaceAll('\r\n', '\n').trim();
  const has = (content: string | Block[] | undefined): boolean => (typeof content === 'string' ? content.replaceAll('\r\n', '\n').includes(whole) : !!content?.some(b => has(b.text ?? b.content)));
  return session.entries.some(e => e.role === 'user' && e.content.some(b => b.type === 'tool_result' && has(b.content)));
};
/**
 * The text of a file that the model has read, and that nobody has changed since. part: what it wants to
 * replace; who knows that letter for letter has seen enough of the file. whole: it knows all of the file
 */
const known = (place: Place, file: string, part = ''): Text & {whole: boolean} | null => {
  const now = fs.statSync(file, {throwIfNoEntry: false});
  if (!now) return null;
  if (!now.isFile()) throw new Error(`${file} is no file.`);
  const data = fs.readFileSync(file);
  const text = textOf(data);
  if (!text) throw new Error(`${file} is no text file.`);
  const seen = place.session.state.seen[file];
  const whole = seen === digest(data) || !data.length || printed(place, text.text);
  if (!whole && seen) throw new Error(`${file} was changed since you read it, by the user, a command or a formatter. Read it again, then change it.`);
  if (!whole && !(part && text.text.replaceAll('\r\n', '\n').includes(part.replaceAll('\r\n', '\n')))) throw new Error(`You have not read ${file} yet. ${MISSING}, then change it.`);
  return {...text, whole};
};

const save = (place: Place, file: string, old: Text & {whole?: boolean} | null, after: string): Output => {
  const kind = old || {encoding: 'utf-8' as const, bom: false};
  const data = dataOf(old?.crlf ? after.replace(/\r?\n/g, '\r\n') : after, kind);
  place.keeper.keep(file);
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, data);
  if (old?.whole !== false) place.session.note({seen: {[file]: digest(data)}});
  const hunks: Hunk[] = old ? structuredPatch('a', 'b', old.text.replaceAll('\r\n', '\n'), after.replaceAll('\r\n', '\n'), '', '', {context: 3}).hunks : [];
  return {content: '', hunks, created: !old, written: after};
};

const plainQuotes = (text: string): string => text.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"');
const bareEnds = (text: string): string => text.split('\n').map(l => l.trimEnd()).join('\n');

/** What in the file stands for the text that the model wants to replace: models lose blanks at the end of lines, and change quotes */
const find = (text: string, wanted: string): {found: string; count: number} | null => {
  const count = (part: string): number => text.split(part).length - 1;
  if (text.includes(wanted)) return {found: wanted, count: count(wanted)};
  const numbered = wanted.split('\n');
  if (numbered.every(l => /^\s*\d+\t/.test(l))) return find(text, numbered.map(l => l.replace(/^\s*\d+\t/, '')).join('\n')); // copied with the numbers of the lines
  const quotes = plainQuotes(text).indexOf(plainQuotes(wanted));
  if (quotes >= 0) {
    const found = text.slice(quotes, quotes + wanted.length);
    return {found, count: plainQuotes(text).split(plainQuotes(wanted)).length - 1};
  }
  const lines = text.split('\n');
  const looked = bareEnds(wanted).split('\n');
  if (looked.length < 2) return null;
  const places = lines.flatMap((_, i) => (looked.every((l, n) => lines[i + n]?.trimEnd() === l) ? [i] : []));
  return places.length === 1 ? {found: lines.slice(places[0], places[0] + looked.length).join('\n'), count: 1} : null;
};
const nearest = (text: string, wanted: string): string => {
  const first = wanted.split('\n').map(l => l.trim()).filter(l => l.length > 5)[0];
  const lines = text.split('\n');
  const at = first ? lines.findIndex(l => l.includes(first)) : -1;
  return at < 0 ? '' : ` Something like its start is at line ${at + 1}:\n${lines.slice(at, at + Math.min(12, wanted.split('\n').length + 2)).map((l, i) => `${at + 1 + i}\t${l}`).join('\n')}`;
};

// ---- Notebooks -----------------------------------------------------------------------
interface Cell {
  id?: string;
  cell_type: string;
  source: string | string[];
  outputs?: any[];
  metadata?: object;
  execution_count?: number | null;
}
const sourceOf = (source: string | string[] = ''): string => (Array.isArray(source) ? source.join('') : source);
const showNotebook = (text: string): string => (JSON.parse(text).cells as Cell[]).map((c, i) => {
  const out = (c.outputs || []).map(o => sourceOf(o.text || o.data?.['text/plain'] || (o.ename ? `${o.ename}: ${o.evalue}` : ''))).join('\n').trim();
  return `<cell id="${c.id || `cell-${i}`}" type="${c.cell_type}">\n${sourceOf(c.source)}\n</cell>${out ? `\n<output>\n${out.slice(0, 5000)}\n</output>` : ''}`;
}).join('\n');

export const filesTools = (place: Place): Tool[] => {
  /** Instructions for just these files, when there are any that were not given yet */
  const near = (file: string): string => {
    if (!place.project) return '';
    const {text, told} = instructionsNear(place.folder, file, place.session.state.told, place.closed);
    if (!text) return '';
    place.session.note({told});
    return `\n\n<instructions>\nThe project has these instructions for work on such files:\n${text}\n</instructions>`;
  };
  const done = (file: string, output: Output, old: boolean): Output => ({...output, content: `${old ? 'Changed' : 'Created'} ${file}.${near(file)}`});
  const filePath = z.string().min(1).describe('Path of the file, best the whole one');

  const read = define('Read', `Reads a file of this computer. Gives its lines with their numbers, which are not part of the file, up to ${MAX_LINES} lines at once; for the rest of a long file use offset. Shows pictures (png, jpg, gif, webp) and notebooks (ipynb) too. For a folder use Glob. Read several files at once when you need them.`, {
    file_path: filePath,
    offset: z.number().int().min(0).optional().describe('Number of the first line, for a long file'),
    limit: z.number().int().min(1).optional().describe('How many lines')
  }, {
    reads: true,
    permit: ({file_path}) => mayRead(place, placeOf(place, file_path)),
    always: ({file_path}) => [{toolName: 'Read', ruleContent: folderRule(path.dirname(placeOf(place, file_path)))}],
    async run({file_path, offset = 1, limit = MAX_LINES}) {
      const file = placeOf(place, file_path);
      const stat = fs.statSync(file, {throwIfNoEntry: false});
      if (!stat) {
        const folder = path.dirname(file);
        const like = fs.existsSync(folder) ? fs.readdirSync(folder).filter(f => path.parse(f).name.toLowerCase() === path.parse(file).name.toLowerCase()) : [];
        throw new Error(`There is no ${file}.${like.length ? ` There is ${like.join(', ')} in that folder.` : ''}`);
      }
      if (stat.isDirectory()) throw new Error(`${file} is a folder. Use Glob to see what is in it.`);
      if (!stat.isFile()) throw new Error(`${file} is no normal file.`);
      if (stat.size > MAX_FILE) throw new Error(`The file has ${Math.round(stat.size / 1e6)} MB, which is too much to read. Search in it with Grep, or take a part of it with a command.`);
      const data = fs.readFileSync(file);
      const kind = kindOf(data);
      if (kind && kind !== 'svg') {
        let base64 = data.toString('base64');
        let type = TYPES[kind];
        const smaller = await place.shrink(base64);
        if (smaller) {
          base64 = smaller;
          type = smaller.startsWith('/9j/') ? 'image/jpeg' : 'image/png';
        } else if (base64.length > MAX_PICTURE * 1.4) {
          throw new Error('The picture is too large. Make a smaller copy with a command, and open that.');
        }
        return {content: [{type: 'image', source: {type: 'base64', media_type: type, data: base64}}]};
      }
      const found = textOf(data);
      if (!found) throw new Error(`${file} is no text file.`);
      place.session.note({seen: {[file]: digest(data)}});
      const text = /\.ipynb$/i.test(file) ? showNotebook(found.text) : found.text;
      const lines = text.replaceAll('\r\n', '\n').split('\n');
      if (lines.at(-1) === '') lines.pop();
      if (!lines.length) return {content: `The file is empty.${near(file)}`};
      const from = Math.max(1, offset);
      if (from > lines.length) throw new Error(`The file has only ${lines.length} lines.`);
      let size = 0;
      const shown: string[] = [];
      for (const [i, line] of lines.slice(from - 1, from - 1 + limit).entries()) {
        const one = `${from + i}\t${line.length > MAX_LINE ? line.slice(0, MAX_LINE) + ` [… ${line.length - MAX_LINE} more characters]` : line}`;
        size += one.length + 1;
        if (size > MAX_TEXT && shown.length) break;
        shown.push(one);
      }
      const last = from + shown.length - 1;
      const notes = [
        ...(last < lines.length ? [`Lines ${from} to ${last} of ${lines.length}. Read on with offset ${last + 1}.`] : []),
        ...(found.encoding === 'windows-874' ? ['The file is in the old Thai encoding windows-874, and stays in it when you change it with Edit.'] : [])
      ];
      return {content: shown.join('\n') + (notes.length ? `\n\n[${notes.join(' ')}]` : '') + near(file)};
    }
  });

  const edit = define('Edit', 'Replaces text in a file. old_string has to be exactly as in the file, with its indentation, without the numbers of the lines, and long enough that it is there only once; or set replace_all to change every place. Look at the file before. Change only what has to change, and use several small edits rather than one that repeats much of the file. An empty old_string makes a new file.', {
    file_path: filePath,
    old_string: z.string().describe('The text to replace'),
    new_string: z.string().describe('What stands there after that'),
    replace_all: z.boolean().optional().describe('Change every place where old_string is')
  }, {
    permit: ({file_path}) => mayEdit(place, placeOf(place, file_path)),
    always: ({file_path}) => alwaysEdit(place, placeOf(place, file_path)),
    async run({file_path, old_string, new_string, replace_all}) {
      const file = placeOf(place, file_path);
      if (/\.ipynb$/i.test(file)) throw new Error('Use NotebookEdit for a notebook.');
      const old = known(place, file, old_string);
      if (!old && old_string) throw new Error(`There is no ${file}.`);
      if (!old_string) {
        if (old?.text.trim()) throw new Error('The file is not empty: say with old_string what to replace.');
        return done(file, save(place, file, old, new_string), !!old);
      }
      if (old_string === new_string) throw new Error('old_string and new_string are the same.');
      const text = old!.text.replaceAll('\r\n', '\n');
      const wanted = old_string.replaceAll('\r\n', '\n');
      const hit = find(text, wanted);
      if (!hit) throw new Error(`old_string is not in ${file}. It has to be there letter for letter, with the same blanks.${nearest(text, wanted)}`);
      if (hit.count > 1 && !replace_all) throw new Error(`old_string is in the file ${hit.count} times. Add lines around it so that only one place fits, or set replace_all.`);
      const fresh = new_string.replaceAll('\r\n', '\n');
      const after = replace_all ? text.split(hit.found).join(fresh) : text.replace(hit.found, () => fresh);
      return done(file, save(place, file, old, after), true);
    }
  });

  const write = define('Write', 'Writes a whole file: a new one, or all of an old one, which you have to have seen whole before. Use Edit for changes in a file that exists. Make no files that nobody asked for, such as documents about what you did.', {
    file_path: filePath,
    content: z.string().describe('All that is in the file then')
  }, {
    permit: ({file_path}) => mayEdit(place, placeOf(place, file_path)),
    always: ({file_path}) => alwaysEdit(place, placeOf(place, file_path)),
    async run({file_path, content}) {
      const file = placeOf(place, file_path);
      const old = known(place, file);
      return done(file, save(place, file, old, content), !!old);
    }
  });

  const notebook = define('NotebookEdit', 'Changes one cell of a Jupyter notebook (ipynb): replaces what is in it, adds a cell after it, or deletes it. Read the notebook before, to know the ids of its cells.', {
    notebook_path: z.string().min(1).describe('Path of the notebook'),
    cell_id: z.string().optional().describe('The cell. To add one at the start, leave it out'),
    new_source: z.string().describe('What is in the cell then; empty to delete'),
    cell_type: z.enum(['code', 'markdown']).optional(),
    edit_mode: z.enum(['replace', 'insert', 'delete']).optional().describe('replace when left out')
  }, {
    permit: ({notebook_path}) => mayEdit(place, placeOf(place, notebook_path)),
    always: ({notebook_path}) => alwaysEdit(place, placeOf(place, notebook_path)),
    async run({notebook_path, cell_id, new_source, cell_type, edit_mode = 'replace'}) {
      const file = placeOf(place, notebook_path);
      const old = known(place, file);
      if (!old) throw new Error(`There is no ${file}.`);
      const book = JSON.parse(old.text) as {cells: Cell[]; nbformat: number; nbformat_minor: number};
      const at = cell_id === undefined ? -1 : book.cells.findIndex((c, i) => c.id === cell_id || `cell-${i}` === cell_id);
      if (at < 0 && (cell_id !== undefined || edit_mode !== 'insert')) throw new Error(`There is no cell ${cell_id ?? ''}. The cells are ${book.cells.map((c, i) => c.id || `cell-${i}`).join(', ')}.`);
      const source = new_source.split(/(?<=\n)/);
      if (edit_mode === 'delete') {
        book.cells.splice(at, 1);
      } else if (edit_mode === 'insert') {
        const type = cell_type || 'code';
        const ids = book.nbformat > 4 || (book.nbformat === 4 && book.nbformat_minor >= 5);
        book.cells.splice(at + 1, 0, {...(ids ? {id: digest(new_source + Date.now()).slice(0, 8)} : {}), cell_type: type, metadata: {}, source, ...(type === 'code' ? {execution_count: null, outputs: []} : {})});
      } else {
        const cell = book.cells[at];
        const type = cell_type || cell.cell_type;
        const {outputs, execution_count, ...rest} = cell;
        book.cells[at] = {...rest, cell_type: type, source, ...(type === 'code' ? {execution_count: null, outputs: []} : {})};
      }
      return done(file, save(place, file, old, JSON.stringify(book, null, /^\{\n( +|\t)/.exec(old.text)?.[1] || 1) + '\n'), true);
    }
  });
  return [read, edit, write, notebook];
};

/** A result with text that is too long for the model: its start and its end */
export const short = (text: string, max: number, whole = ''): string => {
  if (text.length <= max) return text;
  const start = Math.floor(max * 0.4);
  return `${text.slice(0, start)}\n\n[… ${text.length - max} characters left out${whole ? `. All of it is in ${whole}: search or read there` : ''} …]\n\n${text.slice(start - max)}`;
};
export const textBlocks = (content: string | Block[]): Block[] => (typeof content === 'string' ? [{type: 'text', text: content}] : content);
/** As text only */
export const plainOf = (content: string | Block[] = ''): string => textBlocks(content).map(b => (b.type === 'text' ? b.text : `[${b.type}]`)).join('\n');

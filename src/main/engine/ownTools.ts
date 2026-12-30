/** Tools that Kit gives the AI itself: read documents, search the web, find sample pictures and make new ones */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createSdkMcpServer, tool, type McpServerConfig} from '@anthropic-ai/claude-agent-sdk';
import {z} from 'zod';
import {isDocument, readDocument} from '../documents.ts';
import {SHAPES, type Wanted} from '../drawing.ts';
import {pdfText} from '../pdftext.ts';
import {kindOf} from './pictures.ts';
import {OWN} from './servers.ts';
import type {Stock} from './stock.ts';

export interface OwnToolsOptions {
  /** Folder that a path without one starts from */
  folder: string;
  PATH: string;
  /** Whether the model sees pictures */
  images: boolean;
  /** null: no documents in this chat */
  mayRead: ((file: string) => boolean) | null;
  /** null: not available, or switched off */
  search: ((text: string) => Promise<string>) | null;
  /** null: not in this chat */
  stock: Stock | null;
  /** null: not available, or switched off */
  draw: ((wanted: Wanted) => Promise<{data: Buffer; usd: number}>) | null;
  /** Keeps a made picture and gives its path. file: where the AI wants it, in a project */
  place: ((data: Buffer, kind: string, file: string) => string);
  /** A picture that the AI wants to change */
  mayTake: (file: string) => boolean;
  inProject: boolean;
}
type Content = {type: 'text'; text: string} | {type: 'image'; data: string; mimeType: string};

const MAX_FILE = 100_000_000;
const MAX_ANSWER = 60_000;
const PICTURES_AT_ONCE = 5;
export const READ_DOCUMENT = `mcp__${OWN}__read_document`;
export const WEB_SEARCH = `mcp__${OWN}__web_search`;
export const STOCK_PICTURES = `mcp__${OWN}__stock_pictures`;
export const CREATE_PICTURE = `mcp__${OWN}__create_picture`;
/** Made for one answer: a model that goes round in circles must not cost dollars */
const MAX_MADE = 10;
export const readsAsDocument = (file: string): boolean => /\.pdf$/i.test(file) || isDocument(file);

const pagesOf = (text: string | undefined, count: number): [number, number] => {
  const [, from, to] = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(text || '') || [];
  const first = Math.max(1, Math.min(Number(from) || 1, count));
  return [first, Math.max(first, Math.min(Number(to) || (from ? first : count), count))];
};
/** From one place of a long text to the next */
const part = (text: string, from: number): string => {
  const cut = text.slice(from, from + MAX_ANSWER);
  const end = from + cut.length;
  return cut + (end < text.length ? `\n\n[Characters ${from}-${end} of ${text.length}. Call again with offset ${end} for more.]` : '');
};

const readPdf = async (file: string, data: Buffer, o: OwnToolsOptions, pages: string | undefined, offset: number): Promise<Content[]> => {
  const texts = await pdfText(data, o.PATH);
  if (!texts) throw new Error('This PDF cannot be read: it is broken, has a password, or pdftotext (poppler-utils) is missing.');
  const [from, to] = pagesOf(pages, texts.length);
  const content: Content[] = [];
  const bare: number[] = [];
  let text = `${path.basename(file)}: pages ${from}-${to} of ${texts.length}\n`;
  for (let n = from; n <= to; n++) {
    const own = texts[n - 1].replace(/ {4,}/g, '   ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (own.replace(/\s/g, '').length < 20) bare.push(n);
    if (own) text += `\n--- page ${n} ---\n${own}\n`;
  }
  if (bare.length && !o.images) text += `\n[Pages without text, probably scanned: ${bare.join(', ')}. You cannot see pictures: tell the user to choose a model that can.]`;
  if (bare.length > PICTURES_AT_ONCE && o.images) text += `\n[Pages without text, shown as pictures below: ${bare.slice(0, PICTURES_AT_ONCE).join(', ')}. Ask for the others with pages: ${bare.slice(PICTURES_AT_ONCE).join(', ')}]`;
  content.push({type: 'text', text: part(text, offset)});
  if (o.images && bare.length) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-pages-'));
    try {
      for (const n of bare.slice(0, PICTURES_AT_ONCE)) {
        const name = path.join(folder, String(n));
        await promisify(execFile)('pdftoppm', ['-jpeg', '-singlefile', '-scale-to', '1600', '-f', String(n), '-l', String(n), file, name], {env: {...process.env, PATH: o.PATH}, windowsHide: true, timeout: 60000});
        content.push({type: 'text', text: `Page ${n}:`}, {type: 'image', data: fs.readFileSync(name + '.jpg').toString('base64'), mimeType: 'image/jpeg'});
      }
    } finally {
      fs.rmSync(folder, {recursive: true, force: true});
    }
  }
  return content;
};

export const ownTools = (o: OwnToolsOptions): Record<string, McpServerConfig> => {
  const attempt = async (work: () => Promise<Content[]>): Promise<{content: Content[]; isError?: boolean}> => {
    try {
      return {content: await work()};
    } catch (e) {
      return {content: [{type: 'text', text: (e as Error).message}], isError: true};
    }
  };
  const {search, mayRead, stock, draw} = o;
  let made = 0;
  const tools = [
    ...(mayRead ? [tool('read_document', 'Read a PDF, Word, Excel or PowerPoint file (also .doc .xls .ppt .rtf .odt .ods .odp) of this computer as text. Excel cells come with their row and column. Scanned PDF pages come as pictures.', {
      file_path: z.string().describe('Path of the file'),
      pages: z.string().optional().describe('Of a PDF: one page or a range, such as 3 or 10-20. All when left out'),
      offset: z.number().int().min(0).optional().describe('Where to go on in a long text')
    }, ({file_path, pages, offset = 0}) => attempt(async () => {
      const file = path.resolve(o.folder, file_path);
      if (!mayRead(file)) throw new Error('This file is closed to you.');
      if (!readsAsDocument(file)) throw new Error('Only for PDF, Word, Excel and PowerPoint files. Use Read for others.');
      const {size} = fs.statSync(file);
      if (size > MAX_FILE) throw new Error('The file is larger than 100 MB.');
      const data = fs.readFileSync(file);
      if (/\.pdf$/i.test(file)) return readPdf(file, data, o, pages, offset);
      const document = await readDocument(file, data, o.PATH);
      const types = {png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp'};
      return [
        {type: 'text', text: part(document.text + (document.left ? `\n[Left out: ${document.left}]` : ''), offset)},
        ...(!o.images || offset ? [] : document.pictures.slice(0, PICTURES_AT_ONCE).flatMap((p): Content[] => [{type: 'text', text: `${p.name}:`}, {type: 'image', data: p.data.toString('base64'), mimeType: types[p.type]}]))
      ];
    }), {annotations: {readOnlyHint: true}, alwaysLoad: true})] : []),
    ...(search ? [tool('web_search', 'Search the web. Gives what was found with the addresses of the pages. Use it for what is new, may have changed, or that you do not know for sure; open a page with WebFetch when you need more of it. Name the pages you used in your answer, as links.', {
      query: z.string().min(2).describe('What to look for, in the language that has the best pages about it')
    }, ({query}) => attempt(async () => [{type: 'text', text: await search(query)}]), {annotations: {readOnlyHint: true, openWorldHint: true}, alwaysLoad: true})] : []),
    ...(stock ? [tool('stock_pictures', `Finds sample photos and backgrounds on this computer that may be used freely, also in websites for customers. Use them for pages that need pictures, instead of placeholders or addresses of other websites: copy the file into the project. Gives path | size | title | categories; the user sees them. Categories: ${stock.categories.join(', ')}.`, {
      query: z.string().optional().describe('Words that say what the picture shows, Thai or English, such as: ร้านกาแฟ cafe'),
      category: z.string().optional()
    }, ({query = '', category = ''}) => attempt(async () => [{type: 'text', text: stock.tell(query, category)}]), {annotations: {readOnlyHint: true}, alwaysLoad: true})] : []),
    ...(draw ? [tool('create_picture', `Makes a picture with an image model, or changes pictures. It costs the user a few cents: use it when the user wants a picture made or changed${stock ? '; sample photos are free with stock_pictures' : ''}. The user sees the result at once.`, {
      prompt: z.string().min(3).describe('All that the picture shows: subject, style, light, colors, and text in it word for word'),
      shape: z.enum(SHAPES).optional().describe('Width to height; 1:1 when left out'),
      from: z.array(z.string()).max(4).optional().describe('Paths of pictures to change, or to take the look from'),
      ...(o.inProject ? {file: z.string().describe('Where to save it in the project, such as images/hero. The ending comes from the picture')} : {})
    }, ({prompt, shape = '1:1', from = [], ...rest}) => attempt(async () => {
      if (made >= MAX_MADE) throw new Error(`${MAX_MADE} pictures were made for this answer. Ask the user before you make more.`);
      const pictures = from.map(name => {
        const file = path.resolve(o.folder, name);
        if (!o.mayTake(file)) throw new Error(`${name} is closed to you.`);
        const data = fs.readFileSync(file);
        const kind = kindOf(data);
        if (!kind || kind === 'svg') throw new Error(`${name} is not a PNG, JPEG, WebP or GIF picture.`);
        return {data, kind};
      });
      made++;
      const {data, usd} = await draw({prompt, shape, from: pictures});
      const file = o.place(data, kindOf(data) || 'png', String((rest as {file?: string}).file || ''));
      return [{type: 'text', text: `Saved as ${file}${usd ? ` ($${usd.toFixed(3)})` : ''}. The user sees it.`}];
    }), {annotations: {readOnlyHint: false, openWorldHint: true}, alwaysLoad: true})] : [])
  ];
  return tools.length ? {[OWN]: createSdkMcpServer({name: OWN, version: '1.0.0', tools: tools as never, alwaysLoad: true})} : {};
};

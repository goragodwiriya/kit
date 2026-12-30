/** Tools that Kit gives the AI itself: read documents, and search the web */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createSdkMcpServer, tool, type McpServerConfig} from '@anthropic-ai/claude-agent-sdk';
import {z} from 'zod';
import {isDocument, readDocument} from '../documents.ts';
import {pdfText} from '../pdftext.ts';
import {OWN} from './servers.ts';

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
}
type Content = {type: 'text'; text: string} | {type: 'image'; data: string; mimeType: string};

const MAX_FILE = 100_000_000;
const MAX_ANSWER = 60_000;
const PICTURES_AT_ONCE = 5;
export const READ_DOCUMENT = `mcp__${OWN}__read_document`;
export const WEB_SEARCH = `mcp__${OWN}__web_search`;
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
        await promisify(execFile)('pdftoppm', ['-jpeg', '-singlefile', '-scale-to', '1600', '-f', String(n), '-l', String(n), file, name], {env: {PATH: o.PATH}, timeout: 60000});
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
  const {search, mayRead} = o;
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
    }, ({query}) => attempt(async () => [{type: 'text', text: await search(query)}]), {annotations: {readOnlyHint: true, openWorldHint: true}, alwaysLoad: true})] : [])
  ];
  return tools.length ? {[OWN]: createSdkMcpServer({name: OWN, version: '1.0.0', tools: tools as never, alwaysLoad: true})} : {};
};

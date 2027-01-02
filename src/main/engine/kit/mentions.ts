/** Files and folders that the person names as @path in a question: the model gets them with it, and does not have to open them first */
import fs from 'node:fs';
import path from 'node:path';
import type {Block} from './model.ts';
import {mayRead, placeOf} from './tools/files.ts';
import type {Place, Tool} from './tools/tool.ts';

const MAX_NAMED = 20;
const MAX_LISTED = 200;
const MAX_TEXT = 90000;
const PICTURE = /\.(png|jpe?g|gif|webp)$/i;
const TOO_LONG = '[Too long to come with the question. Open the parts that you need.]';

interface Named {
  file: string;
  from?: number;
  to?: number;
}
/** What a word may mean: as it is, without the signs of the sentence after it, or without the letters of another alphabet that follow (Thai has no blanks) */
const meanings = (word: string): string[] => {
  const bare = (text: string): string => text.replace(/[^\p{L}\p{M}\p{N}/]+$/u, '');
  return [...new Set([word, bare(word), bare(/^[\x21-\x7e]+/.exec(word)?.[0] || '')])];
};
const namedIn = (text: string, place: Place): Named[] => {
  const found = new Map<string, Named>();
  for (const [, quoted, word] of text.matchAll(/(?<![\w.+\-/@`])@(?:"([^"\n]+)"|([^\s"'`<>|]+))/g)) {
    for (const meaning of quoted ? [quoted] : meanings(word)) {
      const [, name, from, to] = /^(.*?)(?:#L(\d+)(?:-L?(\d+))?)?$/.exec(meaning)!;
      if (!/[\p{L}\p{N}]/u.test(name)) continue;
      const file = placeOf(place, name);
      if (!fs.existsSync(file)) continue;
      found.set(file + (from || ''), {file, ...(from ? {from: Number(from), to: Number(to || from)} : {})});
      break;
    }
  }
  return [...found.values()].slice(0, MAX_NAMED);
};

/**
 * read: the tool that opens files; shut: what the project keeps from the AI. Only what may be opened without
 * asking comes along: for anything else the model uses the tool, and the person is asked
 */
export const mentioned = async (text: string, place: Place, read: Tool, shut: (file: string) => boolean, window: number, signal: AbortSignal): Promise<Block[]> => {
  const blocks: Block[] = [];
  let room = Math.min(MAX_TEXT, window / 2);
  const add = (file: string, kind: string, words: string): void => {
    blocks.push({type: 'text', text: `<${kind} path="${file}">\n${words}\n</${kind}>`});
    room -= words.length;
  };
  for (const {file, from, to} of namedIn(text, place)) {
    if (mayRead(place, file) !== 'yes' || shut(file)) continue;
    const stat = fs.statSync(file);
    if (stat.isDirectory()) {
      const all = fs.readdirSync(file, {withFileTypes: true}).filter(f => !place.closed(path.join(file, f.name)) && !shut(path.join(file, f.name))).map(f => f.name + (f.isDirectory() ? '/' : '')).sort();
      add(file, 'folder', all.slice(0, MAX_LISTED).join('\n') + (all.length > MAX_LISTED ? `\n… and ${all.length - MAX_LISTED} more` : ''));
      continue;
    }
    if (!from && stat.size > room && !PICTURE.test(file)) { // not read at all, so that it does not count as read
      add(file, 'file', TOO_LONG);
      continue;
    }
    try {
      const {content} = await read.run(read.parse({file_path: file, ...(from ? {offset: from, limit: Math.max(1, to! - from + 1)} : {})}), {id: '', signal});
      if (typeof content !== 'string') blocks.push({type: 'text', text: `The picture ${file}:`}, ...content);
      else add(file, 'file', content.length <= room ? content : TOO_LONG);
    } catch {} // no text: the model finds out what it is
  }
  return blocks;
};

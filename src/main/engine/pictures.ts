/**
 * Pictures that the AI makes, looks at or mentions. The chat keeps a copy of its own: a screenshot is
 * soon written over, and a file of the project may go away.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pictureType} from '../documents.ts';

const MAX_SIZE = 15_000_000;
const EXTENSION = '\\.(?:png|jpe?g|gif|webp|svg)';
/** Paths of pictures in the text of a command or its output */
const IN_TEXT = new RegExp(`"([^"\\n]+${EXTENSION})"|'([^'\\n]+${EXTENSION})'|([^\\s"'\`()<>|;,=\\[\\]]+${EXTENSION})(?![\\w/])`, 'gi');
/** The lines of kit-look: a project folder may have spaces in its name */
const AS_LINE = new RegExp(`^(?:Screenshot: | {12})((?:/|[A-Z]:[\\\\/]).+${EXTENSION})\\r?$`, 'gim');
const IN_MARKDOWN = new RegExp(`!\\[([^\\]\\n]*)\\]\\(\\s*<?((?:file://)?[^)\\n>]+?${EXTENSION})>?(?:\\s+"[^"\\n]*")?\\s*\\)`, 'gi');

/** Keeps a file for a chat under a name that comes from what is in it */
export const keepFile = (home: string, data: Buffer, kind: string): string => {
  const name = `${createHash('sha256').update(data).digest('hex').slice(0, 32)}.${kind}`;
  const file = path.join(home, 'files', name);
  if (!fs.existsSync(file)) fs.writeFileSync(file, data, {mode: 0o600});
  return name;
};

export const kindOf = (data: Buffer): string | null => pictureType(data) || (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(data.subarray(0, 2000).toString()) ? 'svg' : null);

/** The name of the copy, null when it is no picture, too large, or older than `since` */
export const keepPicture = (home: string, file: string, since = 0): string | null => {
  try {
    const {size, mtimeMs, ctimeMs} = fs.statSync(file);
    if (size > MAX_SIZE || Math.max(mtimeMs, ctimeMs) < since) return null;
    const data = fs.readFileSync(file);
    const kind = kindOf(data);
    return kind && keepFile(home, data, kind);
  } catch {
    return null;
  }
};

export const picturesIn = (text: string, folder: string): string[] => {
  const lines = [...text.matchAll(AS_LINE)].map(m => m[1]);
  const others = [...text.replace(AS_LINE, '').matchAll(IN_TEXT)].map(m => (m[1] ?? m[2] ?? m[3]).replace(/^~(?=\/)/, os.homedir()));
  const there = (file: string): string => (process.platform === 'win32' ? file.replace(/^\/([a-z])(?=\/)/i, (_, drive: string) => drive.toUpperCase() + ':') : file); // Git Bash writes /c/Users
  return [...new Set([...lines, ...others].map(file => path.resolve(folder, there(file))))];
};

/** Pictures of this computer that an answer shows, as copies that the window can open. keep gives the name of the copy, or null */
export const withPictures = (text: string, keep: (file: string) => string | null): string => text.replace(IN_MARKDOWN, (all, title: string, at: string) => {
  if (/^https?:/i.test(at)) return all;
  let file = at.replace(/^file:\/\//, '');
  try {
    file = decodeURI(file);
  } catch {}
  const name = keep(file);
  return name ? `![${title}](files/${name})` : all;
});

/** Takes copies away that no chat has any more. Those of the last day stay: a question may be on its way */
export const sweepFiles = (home: string, used: Set<string>): void => {
  const folder = path.join(home, 'files');
  for (const name of fs.readdirSync(folder)) {
    const file = path.join(folder, name);
    if (/^[0-9a-f]{32}\.\w+$/.test(name) && !used.has(name) && fs.statSync(file).mtimeMs < Date.now() - 86400000) fs.rmSync(file, {force: true});
  }
};

/** Glob and Grep, with ripgrep. Files that are closed to the AI are left out of both */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {rgPath} from '@vscode/ripgrep';
import {z} from 'zod';
import {within} from '../../projects.ts';
import {folderRule} from '../rules.ts';
import {mayRead, placeOf, short} from './files.ts';
import {define, type Place, type Tool} from './tool.ts';

const MAX_FILES = 200;
const MAX_LINES = 250;
const MAX_TEXT = 40000;
const TIME_MS = 60000;

/** exit 1 is nothing found */
const ripgrep = (args: string[], cwd: string, signal: AbortSignal): Promise<string[]> => new Promise((resolve, reject) => {
  const child = spawn(rgPath, ['--no-config', ...args], {cwd, signal, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
  const chunks: Buffer[] = [];
  let size = 0;
  let wrong = '';
  const late = setTimeout(() => child.kill(), TIME_MS);
  child.stdout.on('data', (data: Buffer) => {
    size += data.length;
    if (size < 20_000_000) chunks.push(data);
    else child.kill();
  });
  child.stderr.on('data', data => {
    wrong = (wrong + data).slice(0, 2000);
  });
  child.on('error', reject);
  child.on('close', code => {
    clearTimeout(late);
    const lines = Buffer.concat(chunks).toString().split('\n');
    lines.pop();
    if (lines.length || code === 0 || code === 1) resolve(lines);
    else reject(new Error(code === null ? 'The search took too long. Search in a smaller folder, or for something rarer.' : wrong.trim() || 'The search failed.'));
  });
});

/** closed: as in Job. Patterns for ripgrep that leave these files out, seen from a folder */
const without = (closed: string[], root: string): string[] => closed.flatMap(p => {
  if (p.startsWith('**/')) return ['--iglob', `!${p}`];
  const whole = p.replace(/^~(?=\/)/, os.homedir()).replace(/[\\/]\*\*$/, '');
  return within(root, whole) && whole !== root ? ['--iglob', `!/${path.relative(root, whole).split(path.sep).join('/')}`] : [];
});

export const searchTools = (place: Place, closed: string[]): Tool[] => {
  const rootOf = (given?: string): string => placeOf(place, given || '.');
  /** Short, where it is in the project */
  const show = (root: string, file: string): string => {
    const whole = path.resolve(root, file);
    return within(place.folder, whole) ? path.relative(place.folder, whole) || '.' : whole;
  };
  const permit = ({path: given}: {path?: string}) => mayRead(place, rootOf(given));
  const always = ({path: given}: {path?: string}) => [{toolName: 'Read', ruleContent: folderRule(rootOf(given))}];

  const glob = define('Glob', `Finds files by their names, such as **/*.php or src/**/*.{ts,tsx}. Gives up to ${MAX_FILES} paths, those changed last first.`, {
    pattern: z.string().min(1).describe('** stands for any folders, * for anything in a name'),
    path: z.string().optional().describe('Folder to look in; the project when left out')
  }, {
    reads: true, permit, always,
    async run({pattern, path: given}, {signal}) {
      let root = rootOf(given);
      let wanted = pattern.replaceAll('\\', '/');
      if (path.isAbsolute(pattern)) {
        const fixed = wanted.split('/').slice(0, wanted.split('/').findIndex(p => /[*?{[]/.test(p)));
        root = fixed.join('/') || '/';
        wanted = wanted.slice(root.length).replace(/^\//, '') || '**';
        const may = mayRead(place, root);
        if (may !== 'yes') throw new Error('Give a folder outside of the project as path, and only the rest as pattern.');
      }
      if (!fs.statSync(root, {throwIfNoEntry: false})?.isDirectory()) throw new Error(`There is no folder ${root}.`);
      const list = (more: string[]) => ripgrep(['--files', '--hidden', '--glob', wanted.startsWith('/') ? wanted : `/${wanted}`, '--glob', '!.git', ...without(closed, root), ...more], root, signal);
      let found = await list([]);
      const ignored = !found.length;
      if (ignored) found = await list(['--no-ignore']);
      if (!found.length) return {content: 'No files found.'};
      const times = found.slice(0, 20000).map((file): [string, number] => [file, fs.statSync(path.join(root, file), {throwIfNoEntry: false})?.mtimeMs || 0]).sort((a, b) => b[1] - a[1]);
      return {content: times.slice(0, MAX_FILES).map(([file]) => show(root, file)).join('\n') + (found.length > MAX_FILES ? `\n[${MAX_FILES} of ${found.length}. Use a narrower pattern for the others.]` : '') + (ignored ? '\n[Only files that git ignores fit.]' : '')};
    }
  });

  const grep = define('Grep', 'Searches in files for a regular expression (of ripgrep). Use this and not grep or rg in a command. Gives the files that have it; with output_mode "content" the lines with their numbers, with "count" how often. Files that git ignores are left out, unless you name one as path.', {
    pattern: z.string().min(1).describe('Regular expression. Put \\ before signs such as ( { . that you mean as they are'),
    path: z.string().optional().describe('File or folder; the project when left out'),
    glob: z.string().optional().describe('Only files with such names: *.php, or *.{ts,tsx}'),
    type: z.string().optional().describe('Only files of this kind: php, js, ts, css, html, py ...'),
    output_mode: z.enum(['files_with_matches', 'content', 'count']).optional().describe('files_with_matches when left out'),
    '-i': z.boolean().optional().describe('Small and capital letters are the same'),
    '-n': z.boolean().optional().describe('Numbers of the lines, for content; on when left out'),
    '-A': z.number().int().min(0).optional().describe('So many lines after each, for content'),
    '-B': z.number().int().min(0).optional().describe('So many lines before each, for content'),
    '-C': z.number().int().min(0).optional().describe('So many lines before and after each, for content'),
    multiline: z.boolean().optional().describe('The expression may go over several lines'),
    head_limit: z.number().int().min(0).optional().describe(`At most so many lines of the result; ${MAX_LINES} when left out`),
    offset: z.number().int().min(0).optional().describe('Leave out so many lines of the result, to see those after them')
  }, {
    reads: true, permit, always,
    async run({pattern, path: given, glob: names, type, output_mode: mode = 'files_with_matches', multiline, head_limit, offset = 0, ...o}, {signal}) {
      const at = rootOf(given);
      const stat = fs.statSync(at, {throwIfNoEntry: false});
      if (!stat) throw new Error(`There is no ${at}.`);
      const root = stat.isDirectory() ? at : path.dirname(at);
      const around = (name: '-A' | '-B' | '-C'): string[] => (mode === 'content' && o[name] !== undefined ? [name, String(o[name])] : []);
      const lines = await ripgrep([
        '--hidden', '--color=never', '--no-messages', '--engine=auto', '--glob', '!.git', // auto: also (?!...)
        ...(mode === 'content' ? ['--no-heading', '--with-filename', o['-n'] === false ? '--no-line-number' : '--line-number', '--max-columns=600', '--max-columns-preview'] : mode === 'count' ? ['--count', '--with-filename'] : ['--files-with-matches', '--sortr=modified']),
        ...(o['-i'] ? ['--ignore-case'] : []), ...(multiline ? ['--multiline', '--multiline-dotall'] : []), ...around('-A'), ...around('-B'), ...around('-C'),
        ...(names ? names.split(/[\s,]+(?![^{]*\})/).filter(Boolean).flatMap(n => ['--glob', n]) : []), ...(type ? ['--type', type] : []), ...without(closed, root), // the last one counts
        '--regexp', pattern, '--', stat.isDirectory() ? './' : `./${path.basename(at)}`
      ], root, signal);
      const max = head_limit || (head_limit === 0 ? Infinity : MAX_LINES);
      const part = lines.slice(offset, offset + max);
      if (!part.length) return {content: offset && lines.length ? `There are only ${lines.length} lines.` : 'Nothing found.'};
      const inner = show(root, '.');
      const named = part.map(l => (l.startsWith('./') || l.startsWith('.\\') ? (inner === '.' ? '' : inner + path.sep) + l.slice(2) : l));
      const left = lines.length - offset - part.length;
      return {content: short(named.join('\n'), MAX_TEXT) + (left > 0 ? `\n[${left} more lines. Use offset ${offset + part.length}, or search for something narrower.]` : '')};
    }
  });
  return [glob, grep];
};

/**
 * What a project brings along that runs or allows something by itself: hooks, rules, names for the
 * environment, and skills that may do more. A project that came from somebody else would have all
 * rights of the person with the first question, so the person is asked before any of it is used,
 * and again when it has changed.
 */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import type {Grant} from '../../shared/types.ts';
import {tr} from '../../shared/words.ts';
import {withHead} from './kit/settings.ts';
import {within} from './projects.ts';
import {words} from './servers.ts';

export interface Grants {
  lines: Grant[];
  /** Files of the project that its hooks run */
  scripts: string[];
  /** The same as long as nothing of it changes */
  mark: string;
}

/** Settings that only say how something looks, or forbid */
const HARMLESS = new Set(['$schema', 'permissions', 'hooks', 'env', 'disableAllHooks', 'disableSkillShellExecution', 'attribution', 'includeCoAuthoredBy', 'language', 'outputStyle', 'model', 'cleanupPeriodDays', 'alwaysThinkingEnabled', 'effortLevel', 'spinnerTipsEnabled', 'respectGitignore', 'companyAnnouncements']);
/** What gives a skill or an agent more than the chat has */
const GIVES = ['allowed-tools', 'hooks', 'permissionMode', 'mcpServers'];
const MAX_TEXT = 2000;
const MAX_UNNAMED = 1_000_000;

const settingsOf = (folder: string): Record<string, any> => {
  try {
    const all = JSON.parse(fs.readFileSync(path.join(folder, '.claude/settings.json'), 'utf8'));
    return all && typeof all === 'object' ? all : {};
  } catch {
    return {};
  }
};
/** Not every file that a hook names: it may write into one each time. On some disks every file may be run, so that says nothing */
const isScript = (file: string): boolean => {
  try {
    const about = fs.statSync(file);
    return about.isFile() && (/\.(sh|bash|zsh|js|mjs|cjs|ts|mts|py|php|rb|pl|ps1|bat|cmd)$/i.test(file) || (about.size < MAX_UNNAMED && fs.readFileSync(file).subarray(0, 2).toString() === '#!'));
  } catch {
    return false; // a word of the command that is no file, or none that can be opened
  }
};
const textOf = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value) ?? '');
/** Long ones are shown with their end, and with how much is left out: something could hide there */
const shown = (text: string): string => (text.length <= MAX_TEXT ? text : `${text.slice(0, MAX_TEXT / 2)}\n… ${tr(`ตัดไว้ ${text.length - MAX_TEXT} ตัวอักษร ดูทั้งหมดในโฟลเดอร์ .claude`, `${text.length - MAX_TEXT} characters left out, all of it is in the folder .claude`)} …\n${text.slice(-MAX_TEXT / 2)}`);
const list = (value: unknown): any[] => (Array.isArray(value) ? value : []);

/** What the project forbids or wants to be asked about holds in any case */
export const limitsOf = (folder: string): {deny: string[]; ask: string[]} => {
  const {permissions = {}} = settingsOf(folder);
  return {deny: list(permissions.deny).filter(r => typeof r === 'string'), ask: list(permissions.ask).filter(r => typeof r === 'string')};
};

/** null: it brings nothing of that kind */
export const grantsOf = (folder: string): Grants | null => {
  const all = settingsOf(folder);
  const lines: Grant[] = [];
  const scripts = new Set<string>();
  const hooks = all.disableAllHooks ? [] : Object.entries(all.hooks || {}).flatMap(([when, groups]) => list(groups).flatMap(g => list(g?.hooks).map(h => ({when, matcher: g.matcher, h}))));
  for (const {when, matcher, h} of hooks) {
    const does = [h?.command ?? h?.prompt ?? h?.url ?? h, ...list(h?.args)].map(textOf).join(' ');
    lines.push({what: 'hook', text: `${when}${matcher ? ` (${textOf(matcher)})` : ''}: ${does}`});
    for (const word of words(does.replace(/"?\$\{?CLAUDE_PROJECT_DIR\}?"?/g, () => folder))) {
      const file = path.resolve(folder, word);
      if (within(folder, file) && isScript(file)) scripts.add(file);
    }
  }
  for (const rule of [...list(all.permissions?.allow), ...list(all.permissions?.additionalDirectories)]) lines.push({what: 'allow', text: textOf(rule)});
  for (const [name, value] of Object.entries(all.env || {})) lines.push({what: 'env', text: `${name}=${textOf(value)}`});
  for (const [name, value] of Object.entries(all)) if (!HARMLESS.has(name)) lines.push({what: 'other', text: `${name}: ${textOf(value)}`});
  for (const kind of ['skills', 'commands', 'agents']) {
    const where = path.join(folder, '.claude', kind);
    const files = fs.existsSync(where) ? fs.readdirSync(where, {recursive: true, encoding: 'utf8'}).filter(f => (kind === 'skills' ? path.basename(f) === 'SKILL.md' : f.endsWith('.md'))).sort() : [];
    for (const file of files) {
      let head: Record<string, string> = {};
      try {
        ({head} = withHead(fs.readFileSync(path.join(where, file), 'utf8')));
      } catch {} // a folder with such a name
      for (const name of GIVES) if (name in head) lines.push({what: 'skill', text: `${kind}/${file.replace(/[\\/]SKILL\.md$|\.md$/, '')}: ${name} ${head[name]}`});
    }
  }
  if (!lines.length) return null;
  const sum = createHash('sha256').update(JSON.stringify(lines));
  for (const file of [...scripts].sort()) {
    sum.update(path.relative(folder, file));
    try {
      sum.update(fs.readFileSync(file));
    } catch {}
  }
  return {lines: lines.map(l => ({...l, text: shown(l.text)})), scripts: [...scripts], mark: sum.digest('hex')};
};

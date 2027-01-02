/** What a project says itself: .claude/settings.json with its rules and hooks, its skills, its agents, and the files with instructions */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import type {Rule} from '../engine.ts';
import {within} from '../projects.ts';
import {fileFits, ruleOf} from './rules.ts';

const read = (file: string): string => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};
const filesIn = (folder: string): string[] => {
  try {
    return fs.readdirSync(folder).sort();
  } catch {
    return [];
  }
};

/** The lines between --- at the start of a file, as far as skills and agents use them */
export const withHead = (text: string): {head: Record<string, string>; body: string} => {
  const [all, lines] = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/.exec(text) || ['', ''];
  const head: Record<string, string> = {};
  let name = '';
  for (const line of lines.split(/\r?\n/)) {
    const [, key, value] = /^([\w-]+)\s*:\s*(.*)$/.exec(line) || [];
    if (key) {
      name = key;
      head[key] = /^[>|][+-]?$/.test(value) ? '' : value.replace(/^(["'])(.*)\1$/, '$2');
    } else if (name && line.trim()) {
      head[name] = (head[name] + (/^\s*-\s/.test(line) ? ', ' : ' ') + line.trim().replace(/^-\s+/, '').replace(/^(["'])(.*)\1$/, '$2')).replace(/^[, ]+/, '');
    }
  }
  return {head, body: text.slice(all.length).trim()};
};
const listOf = (text = ''): string[] => text.replace(/^\[|\]$/g, '').split(',').map(w => w.trim().replace(/^(["'])(.*)\1$/, '$2')).filter(Boolean);

// ---- Skills and agents ----------------------------------------------------------
export interface Skill {
  name: string;
  about: string;
  /** File with what to do */
  file: string;
  /** Only the person may call it */
  byHand: boolean;
}
/** .claude/skills/<name>/SKILL.md, and the older .claude/commands/<name>.md */
export const skillsOf = (folders: string[]): Skill[] => {
  const found = new Map<string, Skill>();
  const take = (name: string, file: string): void => {
    const text = read(file);
    if (!text || found.has(name)) return;
    const {head, body} = withHead(text);
    found.set(name, {name, file, about: (head.description || body.split('\n').find(l => l.trim()) || '').slice(0, 600), byHand: head['disable-model-invocation'] === 'true'});
  };
  for (const folder of folders) {
    for (const name of filesIn(path.join(folder, 'skills'))) take(name, path.join(folder, 'skills', name, 'SKILL.md'));
    const commands = path.join(folder, 'commands');
    for (const file of fs.existsSync(commands) ? fs.readdirSync(commands, {recursive: true, encoding: 'utf8'}) : []) {
      if (file.endsWith('.md')) take(file.slice(0, -3).split(path.sep).join(':'), path.join(commands, file));
    }
  }
  return [...found.values()];
};
/** What a skill says, with what was written after its name */
export const skillText = ({file}: Skill, words: string): string => {
  const {body} = withHead(read(file));
  const list = words.match(/"[^"]*"|'[^']*'|\S+/g)?.map(w => w.replace(/^(["'])(.*)\1$/, '$2')) || [];
  const used = /\$ARGUMENTS|\$\d/.test(body);
  const text = body.replace(/\$ARGUMENTS(?:\[(\d+)\])?|\$(\d)/g, (_, a, b) => (a ?? b) === undefined ? words : list[Number(a ?? b) - (a === undefined ? 1 : 0)] ?? '');
  return `Files that belong to it are in ${path.dirname(file)}\n\n${text}${words && !used ? `\n\nGiven with it: ${words}` : ''}`;
};

export interface Agent {
  name: string;
  about: string;
  prompt: string;
  /** null: all */
  tools: string[] | null;
  /** '' for that of the chat */
  model: string;
}
export const agentsOf = (folders: string[]): Agent[] => folders.flatMap(folder => filesIn(path.join(folder, 'agents')).filter(f => f.endsWith('.md')).map((file): Agent => {
  const {head, body} = withHead(read(path.join(folder, 'agents', file)));
  // Names such as sonnet mean models of one company, which the person may not use here
  return {name: head.name || file.slice(0, -3), about: head.description || '', prompt: body, tools: head.tools ? listOf(head.tools) : null, model: head.model?.includes('/') ? head.model : ''};
}));

// ---- Instructions -----------------------------------------------------------------
const MAX_TOLD = 60000;
const IMPORTS = 4;
const OWN = path.join(os.homedir(), '.claude');
type Closed = (file: string) => boolean;
/**
 * A file with instructions, and those it names as @path, which are read with it: only from its own folder and that
 * of the person, as a project that came from somebody else could name any file of this computer
 */
const instructionsIn = (folder: string, file: string, seen: Set<string>, closed: Closed, deep = 0): {file: string; text: string}[] => {
  const real = fs.existsSync(file) ? fs.realpathSync(file) : '';
  if (!real || seen.has(real) || !fs.statSync(real).isFile() || closed(real) || (deep && ![fs.realpathSync(folder), OWN].some(f => within(f, real)))) return [];
  seen.add(real);
  const text = read(file).replace(/<!--[\s\S]*?-->/g, '').trim();
  const named = deep >= IMPORTS ? [] : [...text.replace(/```[\s\S]*?```|`[^`\n]*`/g, '').matchAll(/(?:^|\s)@((?:~|\.{1,2})?\/?[\w.~/\\-]+)/g)].map(([, p]) => path.resolve(path.dirname(real), p.replace(/^~(?=\/)/, os.homedir()).replace(/[.,]$/, '')));
  return [...text ? [{file, text}] : [], ...named.flatMap(p => instructionsIn(folder, p, seen, closed, deep + 1))];
};
const NAMES = ['CLAUDE.md', '.claude/CLAUDE.md'];
const show = (list: {file: string; text: string}[]): string => list.map(({file, text}) => `From ${file}:\n${text.length > MAX_TOLD ? text.slice(0, MAX_TOLD) + '\n[…]' : text}`).join('\n\n');

/** Files in .claude/rules: for all of the project, or only for files that they name */
const rulesIn = (folder: string): {file: string; text: string; paths: string[]}[] => {
  const where = path.join(folder, '.claude/rules');
  return (fs.existsSync(where) ? fs.readdirSync(where, {recursive: true, encoding: 'utf8'}).sort() : []).filter(f => f.endsWith('.md')).map(f => {
    const file = path.join(where, f);
    const {head, body} = withHead(read(file));
    return {file, text: body, paths: listOf(head.paths)};
  }).filter(r => r.text);
};

/** What holds for every question: that of the person, of the folders above, and of the project */
export const instructionsFor = (folder: string, closed: Closed): string => {
  const seen = new Set<string>();
  const above: string[] = [];
  for (let at = folder; ; at = path.dirname(at)) {
    above.unshift(at);
    if (at === path.dirname(at)) break;
  }
  return show([...instructionsIn(os.homedir(), path.join(OWN, 'CLAUDE.md'), seen, closed), ...above.flatMap(at => NAMES.flatMap(name => instructionsIn(at, path.join(at, name), seen, closed))), ...rulesIn(folder).filter(r => !r.paths.length)]);
};

/** What holds only for this file, and was not told yet: of the folders between it and the project, and rules that name it */
export const instructionsNear = (folder: string, file: string, told: string[], closed: Closed): {text: string; told: string[]} => {
  const fresh: {file: string; text: string}[] = [];
  const inside = path.relative(folder, path.dirname(file));
  if (inside.startsWith('..') || path.isAbsolute(inside)) return {text: '', told};
  let at = folder;
  for (const part of inside.split(path.sep).filter(Boolean)) {
    at = path.join(at, part);
    for (const name of NAMES) {
      const found = path.join(at, name);
      if (!told.includes(found) && found !== file && fs.existsSync(found)) fresh.push(...instructionsIn(at, found, new Set(), closed));
    }
  }
  fresh.push(...rulesIn(folder).filter(r => r.paths.length && !told.includes(r.file) && r.paths.some(p => fileFits('/' + p.replace(/^\//, ''), file, folder))));
  return {text: show(fresh), told: fresh.length ? [...told, ...fresh.map(f => f.file)] : told};
};

// ---- Settings and hooks -------------------------------------------------------------
type When = 'SessionStart' | 'UserPromptSubmit' | 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure' | 'PreCompact' | 'SubagentStop' | 'Stop' | 'SessionEnd';
interface Hook {
  matcher?: string;
  hooks?: {type: string; command?: string; timeout?: number}[];
}
/** What a hook wants */
export interface Said {
  /** Why it must not go on, '' when it may */
  blocks: string;
  decision: 'allow' | 'ask' | 'deny' | '';
  reason: string;
  input: Record<string, unknown> | null;
  /** For the model */
  text: string;
}

export class Settings {
  readonly allow: Rule[];
  readonly ask: Rule[];
  readonly deny: Rule[];
  private readonly hooks: Partial<Record<When, Hook[]>>;
  private readonly folder: string;
  private readonly env: Record<string, string | undefined>;
  private readonly about: Record<string, unknown>;

  /** project: whether the settings of the folder count at all; about: told to every hook */
  constructor(folder: string, project: boolean, env: Record<string, string | undefined>, about: Record<string, unknown>) {
    let all: {permissions?: Record<string, unknown>; hooks?: Partial<Record<When, Hook[]>>; disableAllHooks?: boolean} = {};
    try {
      if (project) all = JSON.parse(read(path.join(folder, '.claude/settings.json')) || '{}');
    } catch {} // as if it were not there
    const rules = (name: string): Rule[] => (Array.isArray(all.permissions?.[name]) ? all.permissions[name] as unknown[] : []).filter(r => typeof r === 'string').map(ruleOf);
    this.allow = rules('allow');
    this.ask = rules('ask');
    this.deny = rules('deny');
    this.hooks = all.disableAllHooks ? {} : all.hooks || {};
    this.folder = folder;
    this.env = {...env, CLAUDE_PROJECT_DIR: folder};
    this.about = about;
  }

  /** Runs the hooks for something that happens; what: the name that their matcher looks at */
  async run(when: When, what: string, more: Record<string, unknown>, signal?: AbortSignal): Promise<Said> {
    const said: Said = {blocks: '', decision: '', reason: '', input: null, text: ''};
    const fitting = (Array.isArray(this.hooks[when]) ? this.hooks[when] : []).filter(({matcher}) => {
      try {
        return !matcher || matcher === '*' || new RegExp(`^(?:${matcher})$`).test(what);
      } catch {
        return false;
      }
    }).flatMap(h => h.hooks || []).filter(h => h.type === 'command' && h.command);
    const results = await Promise.all(fitting.map(h => this.one(h.command!, (h.timeout || 60) * 1000, {...this.about, hook_event_name: when, ...more}, signal)));
    for (const {code, out, err} of results) {
      if (code === 2) said.blocks ||= err.trim() || 'A hook of the project does not allow this.';
      if (code !== 0) continue;
      let json: any = null;
      try {
        json = JSON.parse(out);
      } catch {}
      if (!json || typeof json !== 'object') {
        if (['SessionStart', 'UserPromptSubmit'].includes(when)) said.text += out.trim() + '\n';
        continue;
      }
      const own = json.hookSpecificOutput || {};
      if (json.decision === 'block' || json.continue === false) said.blocks ||= json.reason || json.stopReason || 'A hook of the project does not allow this.';
      const decision = own.permissionDecision || (json.decision === 'approve' ? 'allow' : '');
      // The strictest counts
      if (['allow', 'ask', 'deny'].indexOf(decision) > ['allow', 'ask', 'deny'].indexOf(said.decision)) Object.assign(said, {decision, reason: own.permissionDecisionReason || json.reason || ''});
      if (own.updatedInput) said.input = own.updatedInput;
      if (own.additionalContext) said.text += own.additionalContext + '\n';
    }
    said.text = said.text.trim();
    return said;
  }

  private one(command: string, timeout: number, input: object, signal?: AbortSignal): Promise<{code: number; out: string; err: string}> {
    return new Promise(resolve => {
      const child = spawn(command, {shell: process.platform === 'win32' ? true : '/bin/bash', cwd: this.folder, env: this.env as NodeJS.ProcessEnv, timeout, signal, windowsHide: true});
      let out = '';
      let err = '';
      child.stdout.on('data', data => {
        out = (out + data).slice(0, 100000);
      });
      child.stderr.on('data', data => {
        err = (err + data).slice(0, 10000);
      });
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify(input));
      child.on('error', e => resolve({code: 1, out: '', err: e.message}));
      child.on('close', code => resolve({code: code ?? 1, out, err}));
    });
  }
}

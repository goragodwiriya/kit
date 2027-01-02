/** What a project says itself: .claude/settings.json with its rules and hooks, its skills, its agents, and the files with instructions */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {Mode} from '../../../shared/types.ts';
import type {Rule} from '../engine.ts';
import {within} from '../projects.ts';
import {commandsIn, fileFits, ruleFits, ruleOf, slashes} from './rules.ts';
import {BASH, kill, start, startBash} from './shells.ts';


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
/** Names of tools with commas or blanks between them: Read, Bash(git add *) */
const toolsIn = (text = ''): string[] => text.replace(/^\s*\[|\]\s*$/g, '').match(/[^\s,("']+(?:\((?:[^()]|\([^()]*\))*\))?/g) || [];
const listOf = (text = ''): string[] => text.replace(/^\[|\]$/g, '').split(',').map(w => w.trim().replace(/^(["'])(.*)\1$/, '$2')).filter(Boolean);

// ---- Skills and agents ----------------------------------------------------------
export interface Skill {
  name: string;
  about: string;
  /** File with what to do */
  file: string;
  /** Only the person may call it */
  byHand: boolean;
  /** A helper does what it says */
  forks: boolean;
  /** It has hooks of its own, which are not run here */
  hooks: boolean;
}
/** .claude/skills/<name>/SKILL.md, and the older .claude/commands/<name>.md */
export const skillsOf = (folders: string[]): Skill[] => {
  const found = new Map<string, Skill>();
  const take = (name: string, file: string): void => {
    const text = read(file);
    if (!text || found.has(name)) return;
    const {head, body} = withHead(text);
    found.set(name, {name, file, about: (head.description || body.split('\n').find(l => l.trim()) || '').slice(0, 600), byHand: head['disable-model-invocation'] === 'true', forks: head.context === 'fork', hooks: 'hooks' in head});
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
/** A skill that is called: what it says, with what was written after its name, and what holds while it is used */
export interface Opened {
  /** command: what it prints stands there, not the command itself */
  pieces: {text: string; command: boolean}[];
  /** What may be done without asking until the person says something new */
  lends: Rule[];
  /** Tools that may not be used until then */
  bars: Rule[];
  /** The helper that does it and sees nothing of the chat, null when the chat itself does */
  helper: string | null;
  /** For that helper, '' for the one of the chat */
  model: string;
}
/** A command stands at the start of a line or after a blank, or has a block of its own */
const COMMANDS = /^```!\s*\n([\s\S]*?)\n?^```[ \t]*$|(?<=^|\s)!`([^`\n]+)`/gm;

export const openSkill = ({file}: Skill, words: string, {folder, session}: {folder: string; session: string}): Opened => {
  const {head, body} = withHead(read(file));
  // With slashes, as bash takes a backslash for something else
  const places: Record<string, string> = {CLAUDE_SKILL_DIR: slashes(path.dirname(file)), CLAUDE_PROJECT_DIR: slashes(folder), CLAUDE_SESSION_ID: session};
  const placed = (text: string): string => text.replace(/\$\{(\w+)\}/g, (all, name: string) => places[name] ?? all);
  const list = words.match(/"[^"]*"|'[^']*'|\S+/g)?.map(w => w.replace(/^(["'])(.*)\1$/, '$2')) || [];
  const names = listOf(head.arguments?.replace(/[\s,]+/g, ','));
  let used = false;
  /** $ARGUMENTS for all, $0 or $ARGUMENTS[0] for the first, or a name of its own. A backslash before it leaves it as it is */
  const filled = (text: string): string => placed(text.replace(/((?<!\\)\\)?\$(?:ARGUMENTS\[(\d+)\]|(ARGUMENTS)\b|(\d+)|([A-Za-z_]\w*))/g, (all, kept, index, every, number, name) => {
    const at = name ? names.indexOf(name) : Number(index ?? number);
    if (name && at < 0) return all;
    if (kept) return all.slice(1);
    const value = every ? words : list[at] ?? (name ? '' : undefined);
    used ||= !!value;
    return value ?? all;
  }));
  const pieces: Opened['pieces'] = [];
  let from = 0;
  for (const {0: all, 1: block, 2: inline, index} of body.matchAll(COMMANDS)) {
    pieces.push({text: filled(body.slice(from, index)), command: false}, {text: filled(block ?? inline), command: true});
    from = index + all.length;
  }
  pieces.push({text: filled(body.slice(from)), command: false});
  if (words && !used) pieces.push({text: `\n\nGiven with it: ${words}`, command: false});
  return {
    pieces: [{text: `Files that belong to it are in ${path.dirname(file)}\n\n`, command: false}, ...pieces],
    lends: toolsIn(placed(head['allowed-tools'] || '')).map(ruleOf), bars: toolsIn(head['disallowed-tools']).map(ruleOf),
    helper: head.context === 'fork' ? head.agent || 'helper' : null, model: head.model?.includes('/') ? head.model : ''
  };
};

export interface Agent {
  name: string;
  about: string;
  prompt: string;
  /** null: all */
  tools: string[] | null;
  /** Of these, the ones that it does not get */
  without: string[];
  /** It has hooks of its own, which are not run here */
  hooks: boolean;
  /** '' for that of the chat */
  model: string;
}
export const agentsOf = (folders: string[]): Agent[] => folders.flatMap(folder => filesIn(path.join(folder, 'agents')).filter(f => f.endsWith('.md')).map((file): Agent => {
  const {head, body} = withHead(read(path.join(folder, 'agents', file)));
  // Names such as sonnet mean models of one company, which the person may not use here
  return {name: head.name || file.slice(0, -3), about: head.description || '', prompt: body, tools: head.tools ? toolsIn(head.tools) : null, without: toolsIn(head.disallowedTools), hooks: 'hooks' in head, model: head.model?.includes('/') ? head.model : ''};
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
/** Folders with the work of others. What is in there tells nobody how to work on this project */
export const FOREIGN = ['node_modules', 'bower_components', 'jspm_packages', 'vendor', 'third_party', 'site-packages', 'venv', '.venv', 'Pods', '.git'];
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
    if (FOREIGN.includes(part)) break;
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
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'PreCompact', 'SubagentStart', 'SubagentStop', 'Stop', 'SessionEnd'] as const;
type When = typeof EVENTS[number];
/** Where a model may be asked whether something is right */
const JUDGED: When[] = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'SubagentStop', 'Stop'];
/** Names of the environment that a project does not decide: they say what programs load, or are Kit's own */
const KEPT_ENV = /^(HOME|USERPROFILE|TMPDIR|TMP|TEMP|XDG_\w+|LD_\w+|DYLD_\w+|BASH_ENV|ENV|SHELLOPTS|BASHOPTS|GIT_CONFIG\w*|KIT_\w+|SystemRoot|ComSpec|ProgramData|(LOCAL)?APPDATA|PATHEXT|PSModulePath|ProgramFiles.*)$/i;
const NO = 'A hook of the project does not allow this.';
/** ms */
const LONGEST: Partial<Record<When, number>> = {UserPromptSubmit: 30_000, SessionEnd: 1500};
const LONGEST_COMMAND = 600_000;
const LONGEST_JUDGE = 30_000;

interface Handler {
  type: string;
  /** With args a program, else a line for the shell */
  command?: string;
  args?: string[];
  /** What a model is asked */
  prompt?: string;
  model?: string;
  /** Seconds */
  timeout?: number;
  /** A rule: only for such steps */
  if?: string;
  /** block: what it should have looked at does not happen when it fails */
  onFailure?: string;
  /** The model hears why, and goes on */
  continueOnBlock?: boolean;
}
interface Hook {
  matcher?: string;
  hooks?: Handler[];
}
/** What a hook says to a question that the person would be asked */
export interface Answered {
  allow: boolean;
  message: string;
  stop: boolean;
  input: Record<string, unknown> | null;
  rules: {behavior: string; rules: Rule[]}[];
  mode: Mode | '';
}
/** What a hook wants */
export interface Said {
  /** Why it must not go on, '' when it may */
  blocks: string;
  /** Why the answer ends with this, null when it does not */
  ends: string | null;
  decision: 'allow' | 'ask' | 'deny' | '';
  reason: string;
  input: Record<string, unknown> | null;
  answer: Answered | null;
  /** For the model */
  text: string;
}
/** Asks a model, and gives its words */
export type Judge = (question: string, model: string, signal: AbortSignal) => Promise<string>;

/** Names, or else a regular expression for any part of it */
const meant = (matcher: string | undefined, what: string): boolean => {
  if (!matcher || matcher === '*') return true;
  const names = what === 'Agent' ? [what, 'Task'] : [what]; // what it was called before
  if (/^[\w\s,|-]+$/.test(matcher)) return matcher.split(/[|,]/).some(m => names.includes(m.trim()));
  try {
    return names.some(n => new RegExp(matcher).test(n));
  } catch {
    return false;
  }
};

/** What a model said to the question of a hook, as a command would have written it */
const judgement = (when: When, text: string, goesOn: boolean): object => {
  let said: {ok?: unknown; reason?: unknown; impossible?: unknown} = {};
  try {
    said = JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0] || '{}');
  } catch {}
  const ok = String(said.ok).toLowerCase();
  // Nobody has looked at it: the person has to
  if (!['true', 'false'].includes(ok)) return when === 'PreToolUse' ? {hookSpecificOutput: {permissionDecision: 'ask'}} : {};
  if (ok === 'true' || (said.impossible === true && ['Stop', 'SubagentStop'].includes(when))) return {};
  const reason = String(said.reason || NO);
  const ends = goesOn || !['PreToolUse', 'PostToolUse'].includes(when) ? {} : {continue: false, stopReason: reason};
  return when === 'PreToolUse' ? {...ends, hookSpecificOutput: {permissionDecision: 'deny', permissionDecisionReason: reason}} : {...ends, decision: 'block', reason};
};

const answered = (given: any): Answered | null => {
  if (!['allow', 'deny'].includes(given?.behavior)) return null;
  const changes: any[] = Array.isArray(given.updatedPermissions) ? given.updatedPermissions : [];
  const mode = changes.findLast(c => c?.type === 'setMode')?.mode;
  return {
    allow: given.behavior === 'allow', message: String(given.message || NO), stop: given.interrupt === true, input: given.updatedInput || null,
    rules: changes.filter(c => c?.type === 'addRules' && Array.isArray(c.rules)).map(c => ({behavior: String(c.behavior), rules: c.rules.filter((r: any) => typeof r?.toolName === 'string')})),
    mode: ['default', 'acceptEdits', 'plan'].includes(mode) ? mode : ''
  };
};

export class Settings {
  readonly allow: Rule[];
  readonly ask: Rule[];
  readonly deny: Rule[];
  /** For the commands */
  readonly env: Record<string, string | undefined>;
  /** Commands in skills are not run */
  readonly noCommands: boolean;
  /** What the project wants and does not get here, for the person */
  readonly ignored: string[];
  private readonly hooks: Partial<Record<When, Hook[]>>;
  private readonly folder: string;
  private readonly about: Record<string, unknown>;
  private readonly judge: Judge;

  /** project: whether the settings of the folder count at all; trusted: also what they run and allow; about: told to every hook */
  constructor(folder: string, {project, trusted}: {project: boolean; trusted: boolean}, env: Record<string, string | undefined>, about: Record<string, unknown>, judge: Judge) {
    let all: {permissions?: Record<string, unknown>; hooks?: Record<string, Hook[]>; disableAllHooks?: boolean; env?: Record<string, unknown>; disableSkillShellExecution?: boolean} = {};
    try {
      if (project) all = JSON.parse(read(path.join(folder, '.claude/settings.json')) || '{}');
    } catch {} // as if it were not there
    if (!trusted) all = {disableSkillShellExecution: all.disableSkillShellExecution, permissions: {deny: all.permissions?.deny, ask: all.permissions?.ask}};
    const rules = (name: string): Rule[] => (Array.isArray(all.permissions?.[name]) ? all.permissions[name] as unknown[] : []).filter(r => typeof r === 'string').map(ruleOf);
    this.allow = rules('allow');
    this.ask = rules('ask');
    this.deny = rules('deny');
    this.noCommands = all.disableSkillShellExecution === true;
    this.hooks = all.disableAllHooks ? {} : all.hooks || {};
    this.folder = folder;
    const wanted = Object.entries(all.env || {}).filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value));
    const given = Object.fromEntries(wanted.filter(([name]) => !KEPT_ENV.test(name)).map(([name, value]) => [name, String(value)]));
    if (given.PATH && env.PATH) given.PATH = env.PATH.split(path.delimiter)[0] + path.delimiter + given.PATH; // the programs of Kit come first
    this.env = {...env, ...given};
    this.about = about;
    this.judge = judge;
    this.ignored = [...new Set([
      ...Object.entries(this.hooks).flatMap(([when, list]) => (Array.isArray(list) ? list : []).flatMap(h => h.hooks || []).filter(h => !this.runs(when as When, h)).map(h => `hook ${when} (${h.type})`)),
      ...wanted.filter(([name]) => KEPT_ENV.test(name)).map(([name]) => `env ${name}`)
    ])];
  }

  private runs(when: When, h: Handler): boolean {
    return EVENTS.includes(when) && (h.type === 'command' ? !!h.command : h.type === 'prompt' && !!h.prompt && JUDGED.includes(when));
  }

  listens(when: When): boolean {
    return !!this.hooks[when];
  }

  /** Runs the hooks for something that happens; what: the name that their matcher looks at */
  async run(when: When, what: string, more: Record<string, unknown>, signal?: AbortSignal): Promise<Said> {
    const said: Said = {blocks: '', ends: null, decision: '', reason: '', input: null, answer: null, text: ''};
    const step = more.tool_input as Record<string, unknown>;
    // A command that cannot be read well may be one of those
    const suits = (h: Handler): boolean => !h.if || (!!step && (ruleFits([ruleOf(h.if)], what, step, this.folder, false) || (ruleOf(h.if).toolName === what && typeof step.command === 'string' && !commandsIn(step.command))));
    const fitting = (Array.isArray(this.hooks[when]) ? this.hooks[when] : []).filter(({matcher}) => meant(matcher, what)).flatMap(h => h.hooks || []).filter(h => this.runs(when, h) && suits(h));
    const input = JSON.stringify({...this.about, hook_event_name: when, ...more});
    const results = await Promise.all(fitting.map(async h => {
      const ms = (h.timeout ?? 0) * 1000;
      if (h.type === 'command') return {...await this.one(h, Math.min(ms || LONGEST[when] || LONGEST_COMMAND, when === 'SessionEnd' ? 60_000 : Infinity), input, signal), h};
      const late = AbortSignal.timeout(ms || LONGEST_JUDGE);
      const question = h.prompt!.includes('$ARGUMENTS') ? h.prompt!.replace(/(\\)?\$ARGUMENTS/g, (all, kept) => (kept ? all.slice(1) : input)) : `${h.prompt}\n\n${input}`;
      const words = await this.judge(question, h.model || '', signal ? AbortSignal.any([signal, late]) : late).catch(() => '');
      return {code: 0, out: JSON.stringify(judgement(when, words, !!h.continueOnBlock)), err: '', h};
    }));
    for (const {code, out, err, h} of results) {
      const failed = ![0, 2].includes(code) && h.onFailure === 'block';
      if (code === 2 || failed) said.blocks ||= err.trim() || NO;
      if (failed) said.answer = {allow: false, message: err.trim() || NO, stop: false, input: null, rules: [], mode: ''};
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
      if (json.decision === 'block') said.blocks ||= json.reason || NO;
      if (json.continue === false) said.ends ||= String(json.stopReason || '');
      const decision = own.permissionDecision || (json.decision === 'approve' ? 'allow' : '');
      // The strictest counts
      if (['allow', 'ask', 'deny'].indexOf(decision) > ['allow', 'ask', 'deny'].indexOf(said.decision)) Object.assign(said, {decision, reason: own.permissionDecisionReason || json.reason || ''});
      if (!said.answer || said.answer.allow) said.answer = answered(own.decision) || said.answer;
      if (own.updatedInput) said.input = own.updatedInput;
      if (own.additionalContext) said.text += own.additionalContext + '\n';
    }
    said.text = said.text.trim();
    return said;
  }

  private one({command, args}: Handler, ms: number, input: string, signal?: AbortSignal): Promise<{code: number; out: string; err: string}> {
    return new Promise(resolve => {
      const env = {...this.env, CLAUDE_PROJECT_DIR: this.folder} as NodeJS.ProcessEnv;
      const placed = (text: string): string => text.replaceAll('${CLAUDE_PROJECT_DIR}', this.folder);
      const options = {cwd: this.folder, env};
      const child = Array.isArray(args) ? start(placed(command!), args.map(a => placed(String(a))), options)
        : BASH ? startBash(command!, options) : start('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command!], options);
      let out = '';
      let err = '';
      const done = (code: number, why = ''): void => {
        clearTimeout(clock);
        signal?.removeEventListener('abort', stop);
        resolve({code, out, err: err + why});
      };
      const end = (why: string): void => {
        kill(child, 'SIGKILL');
        out = '';
        done(1, why);
      };
      const stop = (): void => end('Stopped.');
      const clock = setTimeout(() => end(`The hook took longer than ${ms / 1000} seconds: ${command}`), ms);
      child.stdout!.on('data', data => {
        out = (out + data).slice(0, 100000);
      });
      child.stderr!.on('data', data => {
        err = (err + data).slice(0, 10000);
      });
      child.stdin!.on('error', () => {});
      child.stdin!.end(input);
      child.on('error', e => done(1, e.message));
      child.on('close', code => done(code ?? 1));
      child.on('exit', code => setTimeout(() => done(code ?? 1), 300)); // what it left running keeps the output open
      if (signal?.aborted) stop();
      signal?.addEventListener('abort', stop, {once: true});
    });
  }
}

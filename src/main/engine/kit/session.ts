/**
 * What the engine remembers of a chat: every message in the order in which it
 * came, and the files as they were before it changed them. Nothing is taken
 * out again: a chat that goes back goes on from an older message.
 *
 *   kit/<session>/chat.jsonl    the messages, each with the one it follows
 *   kit/<session>/files.jsonl   the questions, and the files that were changed after them
 *   kit/<session>/files/        those files, as they were
 */
import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import type {Block, Spoken} from './model.ts';

export interface Entry {
  id: string;
  parent: string;
  role: 'user' | 'assistant';
  content: Block[];
  /** It stands for all that came before */
  summary?: true;
  /** Length of the chat with it, as the provider counts */
  tokens?: number;
  /** The model that wrote it */
  by?: string;
  /** What changed in the state of the chat with this message */
  state?: Partial<State>;
}

/** What has to be known again with the next question */
export interface State {
  /** Files that the model has read, and what was in them */
  seen: Record<string, string>;
  /** Files with instructions that it was given on the way */
  told: string[];
  /** Tools of MCP servers that it has looked up */
  found: string[];
  /** Folder in which commands start */
  cwd: string;
  /** The mode and the day it was told of last */
  mode: string;
  day: string;
}

const SAFE = /^kit-[0-9a-f-]{36}$/;
const folderOf = (home: string, session: string): string => {
  if (!SAFE.test(session)) throw new Error('No such session');
  return path.join(home, session);
};
const linesOf = <T>(file: string): T[] => {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').flatMap(line => {
    try {
      return line ? [JSON.parse(line) as T] : [];
    } catch {
      return []; // Kit ended while it was written
    }
  });
};

export const digest = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex').slice(0, 32);

/** What was said so far, and what has to be known with it. This one is forgotten when it is over, as that of a subagent */
export class Talk {
  /** From the latest summary on */
  entries: Entry[] = [];
  readonly state: State = {seen: {}, told: [], found: [], cwd: '', mode: '', day: ''};
  protected changes: Partial<State> = {};

  get leaf(): string {
    return this.entries.at(-1)?.id || '';
  }

  /** Length of the chat as the provider counted it last, and the messages that came after that */
  get length(): {tokens: number; since: Entry[]} {
    const at = this.entries.findLastIndex(e => e.tokens);
    return {tokens: this.entries[at]?.tokens || 0, since: this.entries.slice(at + 1)};
  }

  /** Is kept with the next message */
  note(change: Partial<State>): void {
    const seen = {...this.state.seen, ...change.seen};
    Object.assign(this.state, change, {seen});
    Object.assign(this.changes, change, change.seen || this.changes.seen ? {seen: {...this.changes.seen, ...change.seen}} : {});
  }

  add(role: Entry['role'], content: Block[], more: Pick<Entry, 'summary' | 'tokens' | 'by'> = {}): Entry {
    const entry: Entry = {id: `k${randomUUID()}`, parent: this.leaf, role, content, ...more, ...(Object.keys(this.changes).length ? {state: this.changes} : {})};
    this.changes = {};
    if (more.summary) this.entries = [];
    this.entries.push(entry);
    return entry;
  }

  /** As this model gets them */
  messages(model: string): Spoken[] {
    return spoken(this.entries, model);
  }
}

/** The chat itself, which goes on with the next question */
export class Session extends Talk {
  readonly id: string;
  readonly folder: string;

  /** leaf: the message to go on from, '' to begin anew */
  constructor(home: string, id: string, leaf: string) {
    super();
    this.id = id || `kit-${randomUUID()}`;
    this.folder = folderOf(home, this.id);
    fs.mkdirSync(path.join(this.folder, 'files'), {recursive: true, mode: 0o700});
    const all = new Map(linesOf<Entry>(path.join(this.folder, 'chat.jsonl')).map(e => [e.id, e]));
    const chain: Entry[] = [];
    for (let e = all.get(leaf); e; e = all.get(e.parent)) chain.unshift(e);
    for (const {state} of chain) Object.assign(this.state, {...state, seen: {...this.state.seen, ...state?.seen}});
    this.entries = chain.slice(Math.max(0, chain.findLastIndex(e => e.summary)));
  }

  override add(...given: Parameters<Talk['add']>): Entry {
    const entry = super.add(...given);
    fs.appendFileSync(path.join(this.folder, 'chat.jsonl'), JSON.stringify(entry) + '\n', {mode: 0o600});
    return entry;
  }
}

/** Not what a model only thought */
export const isSaid = (b: Block): boolean => !/thinking$/.test(b.type);

/** Pictures of this many steps back are still sent: each costs as much as a page of text, with every request */
const MAX_PICTURES = 20;

/**
 * Messages in the form that every provider takes: the person and the model
 * in turns, and for every call of a tool its result, also when it was stopped
 */
export const spoken = (entries: Pick<Entry, 'role' | 'content' | 'by'>[], model: string): Spoken[] => {
  const list: Spoken[] = [];
  for (const {role, content: all, by} of entries) {
    const content = by === model ? all : all.filter(isSaid); // what one model thought, another one refuses
    if (!content.length) continue;
    const last = list.at(-1);
    if (last?.role === role) last.content = [...last.content, ...content];
    else list.push({role, content: [...content]});
  }
  if (list[0]?.role === 'assistant') list.unshift({role: 'user', content: [{type: 'text', text: '…'}]});
  const fixed: Spoken[] = [];
  for (const [i, message] of list.entries()) {
    if (message.role === 'assistant') {
      fixed.push(message);
      const calls = message.content.filter(b => b.type === 'tool_use').map(b => b.id);
      const next = list[i + 1];
      const missing = calls.filter(id => !next?.content.some(b => b.type === 'tool_result' && b.tool_use_id === id)).map((id): Block => ({type: 'tool_result', tool_use_id: id, content: 'This was stopped before it was done.', is_error: true}));
      if (missing.length && !next) fixed.push({role: 'user', content: missing});
      else if (missing.length) next.content = [...missing, ...next.content];
    } else {
      const before = fixed.at(-1)?.content.filter(b => b.type === 'tool_use').map(b => b.id) || [];
      const results = message.content.filter(b => b.type === 'tool_result' && before.includes(b.tool_use_id));
      const rest = message.content.filter(b => b.type !== 'tool_result');
      fixed.push({role: 'user', content: [...results, ...rest]}); // results have to come first
    }
  }
  let left = MAX_PICTURES;
  const older = (b: Block): Block => {
    if (b.type === 'image') return left-- > 0 ? b : {type: 'text', text: '[An older picture, no longer shown. Open it again when you need it.]'};
    return Array.isArray(b.content) ? {...b, content: b.content.toReversed().map(older).toReversed()} : b;
  };
  return fixed.toReversed().map(m => ({...m, content: m.content.toReversed().map(older).toReversed()})).toReversed();
};

// ---- Files as they were -------------------------------------------------------
type Kept = {question: string} | {file: string; was: string | null; mode?: number};

/** Keeps files before they are changed, for going back */
export class Keeper {
  private readonly folder: string;
  private readonly done = new Set<string>();

  constructor(session: Session, question: string) {
    this.folder = session.folder;
    this.write({question});
  }

  private write(line: Kept): void {
    fs.appendFileSync(path.join(this.folder, 'files.jsonl'), JSON.stringify(line) + '\n', {mode: 0o600});
  }

  /** Before the first change of a file after this question */
  keep(file: string): void {
    if (this.done.has(file)) return;
    this.done.add(file);
    const now = fs.statSync(file, {throwIfNoEntry: false});
    if (!now) return this.write({file, was: null});
    const data = fs.readFileSync(file);
    const name = digest(data);
    const copy = path.join(this.folder, 'files', name);
    if (!fs.existsSync(copy)) fs.writeFileSync(copy, data, {mode: 0o600});
    this.write({file, was: name, mode: now.mode & 0o777});
  }
}

/** Puts the files back to what they were before a question; dry: only tells which */
export const rewind = (home: string, session: string, question: string, dry: boolean): {files: string[]; skipped: number} => {
  const folder = folderOf(home, session);
  const list = path.join(folder, 'files.jsonl');
  const lines = linesOf<Kept>(list);
  const from = lines.findIndex(l => 'question' in l && l.question === question);
  const first = new Map<string, Extract<Kept, {file: string}>>();
  for (const line of from < 0 ? [] : lines.slice(from)) if ('file' in line && !first.has(line.file)) first.set(line.file, line);
  const files: string[] = [];
  let skipped = 0;
  for (const {file, was, mode} of first.values()) {
    const now = fs.lstatSync(file, {throwIfNoEntry: false});
    if (now && !now.isFile()) { // it may lead anywhere now
      skipped++;
      continue;
    }
    const old = was === null ? null : fs.readFileSync(path.join(folder, 'files', was));
    if (old === null ? !now : !!now && fs.readFileSync(file).equals(old)) continue;
    files.push(file);
    if (dry) continue;
    if (old === null) {
      fs.rmSync(file, {force: true});
    } else {
      fs.mkdirSync(path.dirname(file), {recursive: true});
      fs.writeFileSync(file, old, {mode});
    }
  }
  if (!dry && from >= 0) fs.writeFileSync(list, lines.slice(0, from).map(l => JSON.stringify(l) + '\n').join(''), {mode: 0o600});
  return {files, skipped};
};

export const forget = (home: string, session: string): void => {
  if (SAFE.test(session)) fs.rmSync(path.join(home, session), {recursive: true, force: true});
};

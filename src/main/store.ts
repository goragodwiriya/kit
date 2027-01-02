/** Everything that is kept: chats, their messages, what they cost, projects and settings (kit.db) */
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import type {ChatRow, Costs, EngineName, Message, Mode, Settings, Spent} from '../shared/types.ts';
import {tr} from '../shared/words.ts';

export interface StoredProject {
  path: string;
  name: string;
  mode: Mode;
  url: string;
  added: string;
}

/** What the next question of a chat needs, beside its row */
export interface Memory extends Past {
  /** Where it goes on after messages were taken back */
  at: string;
  rules: {toolName: string; ruleContent?: string}[];
  /** What engines did before another one went on, the oldest first */
  past: Past[];
}

/** What one engine knows of a chat */
export interface Past {
  /** '' until the first question */
  engine: EngineName | '';
  /** What the engine calls the chat */
  session: string;
  /** Turn of the first question that it got; '' where nobody wrote it down */
  first: string;
  /** Its latest message */
  leaf: string;
}

const MAX_TITLE = 120;
const noMemory = (): Memory => ({engine: '', session: '', first: '', at: '', leaf: '', rules: [], past: []});

export const DEFAULTS: Settings = {
  models: ['deepseek/deepseek-v4.1-flash-1214', 'subquadratic/subq-savant-1.5', 'anthropic/claude-sonnet-5.6'],
  model: 'deepseek/deepseek-v4.1-flash-1214',
  instructions: '',
  mode: 'read',
  theme: 'system',
  language: 'system',
  notify: true,
  webSearch: true,
  pictures: true,
  drawer: '',
  engine: 'claude',
  reviewer: '',
  hosts: [],
  sites: [],
  limit: 0,
  backup: '',
  mcpOff: [],
  mcpTrust: [],
  mcpFollow: {}
};

/** Before there were two engines, Claude Code did all the work */
const ROW = "id, project, title, model, mode, updated, COALESCE(json_extract(memory, '$.engine'), iif(json_extract(memory, '$.session') > '', 'claude', '')) AS engine";
/** Rows of the settings with something in them that nobody else may have */
const SECRET = "name = 'key' OR name LIKE 'secret:%'";

/** One line that names a chat */
export const titleOf = (text: string): string => {
  const line = [...text.replace(/\s+/g, ' ').trim()];
  return line.length > MAX_TITLE ? line.slice(0, MAX_TITLE - 1).join('').trimEnd() + '…' : line.join('');
};

export class Store {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA secure_delete = ON; -- a deleted chat or an old key is not left in the file
      CREATE TABLE IF NOT EXISTS chats (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, title TEXT NOT NULL, model TEXT NOT NULL, mode TEXT NOT NULL,
        memory TEXT NOT NULL DEFAULT '{}', updated TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS messages (
        chat TEXT NOT NULL REFERENCES chats (id) ON DELETE CASCADE, seq INTEGER NOT NULL, role TEXT NOT NULL, turn TEXT NOT NULL,
        body TEXT NOT NULL, PRIMARY KEY (chat, seq)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS costs (at TEXT NOT NULL, chat TEXT NOT NULL, turn TEXT NOT NULL, project TEXT NOT NULL, usd REAL NOT NULL, model TEXT NOT NULL DEFAULT '') STRICT;
      CREATE INDEX IF NOT EXISTS costs_chat ON costs (chat, turn);
      CREATE TABLE IF NOT EXISTS projects (path TEXT PRIMARY KEY, name TEXT NOT NULL, mode TEXT NOT NULL, url TEXT NOT NULL, added TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    `);
    if (!(this.db.prepare('PRAGMA table_info(costs)').all() as {name: string}[]).some(c => c.name === 'model')) { // before version 0.2
      this.all(() => this.db.exec(`ALTER TABLE costs ADD COLUMN model TEXT NOT NULL DEFAULT '';
        UPDATE costs SET model = COALESCE((SELECT json_extract(body, '$.model') FROM messages m WHERE m.chat = costs.chat AND m.turn = costs.turn AND role = 'assistant'), '')`));
    }
  }

  close(): void {
    this.db.close();
  }

  // ---- Copies ---------------------------------------------------------------
  /** Whether a file is a store, and whole */
  static isOne(file: string): boolean {
    try {
      const db = new DatabaseSync(file, {readOnly: true});
      try {
        db.prepare('SELECT id, project, title, memory FROM chats LIMIT 1').all();
        return Object.values(db.prepare('PRAGMA quick_check').get()!)[0] === 'ok';
      } finally {
        db.close();
      }
    } catch {
      return false;
    }
  }

  /** Everything but the keys, as it is now */
  copyTo(file: string): void {
    fs.rmSync(file, {force: true});
    this.db.prepare('VACUUM INTO ?').run(file);
    const copy = new DatabaseSync(file);
    try {
      copy.exec(`PRAGMA journal_mode = DELETE; PRAGMA secure_delete = ON; DELETE FROM settings WHERE ${SECRET}; VACUUM`);
    } finally {
      copy.close();
    }
  }

  /** The keys from another store, which nobody has open */
  takeKeys(file: string): void {
    this.db.prepare('ATTACH ? AS other').run(file);
    this.db.exec(`INSERT OR REPLACE INTO settings SELECT * FROM other.settings WHERE ${SECRET}; DETACH other`);
  }

  all(work: () => void): void {
    this.db.exec('BEGIN');
    try {
      work();
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // ---- Chats ----------------------------------------------------------------
  chats(): ChatRow[] {
    return this.db.prepare(`SELECT ${ROW} FROM chats ORDER BY updated DESC`).all() as unknown as ChatRow[];
  }

  chat(id: string): ChatRow | null {
    return (this.db.prepare(`SELECT ${ROW} FROM chats WHERE id = ?`).get(id) as unknown as ChatRow) || null;
  }

  saveChat(chat: ChatRow): void {
    this.db.prepare(`INSERT INTO chats (id, project, title, model, mode, updated) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET title = excluded.title, model = excluded.model, mode = excluded.mode, updated = excluded.updated`)
      .run(chat.id, chat.project, chat.title, chat.model, chat.mode, chat.updated);
  }

  /** What it cost stays: the money is spent */
  removeChat(id: string): void {
    this.db.prepare('DELETE FROM chats WHERE id = ?').run(id);
  }

  memory(id: string): Memory {
    const row = this.db.prepare('SELECT memory FROM chats WHERE id = ?').get(id) as {memory: string} | undefined;
    return {...noMemory(), ...(row ? JSON.parse(row.memory) : {})};
  }

  saveMemory(id: string, memory: Memory): void {
    this.db.prepare('UPDATE chats SET memory = ? WHERE id = ?').run(JSON.stringify(memory), id);
  }

  /** Ids of the chats with this text in their title or messages */
  search(text: string): string[] {
    const like = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
    // messages are JSON: a quote or line break is written there as in JSON
    const inJson = `%${JSON.stringify(text).slice(1, -1).replace(/[\\%_]/g, '\\$&')}%`;
    return (this.db.prepare(`SELECT id FROM chats WHERE title LIKE ? ESCAPE '\\'
      OR id IN (SELECT chat FROM messages WHERE body LIKE ? ESCAPE '\\')`).all(like, inJson) as {id: string}[]).map(r => r.id);
  }

  // ---- Messages -------------------------------------------------------------
  messages(chat: string): Message[] {
    const cost = new Map((this.db.prepare('SELECT turn, SUM(usd) AS usd FROM costs WHERE chat = ? GROUP BY turn').all(chat) as {turn: string; usd: number}[]).map(c => [c.turn, c.usd]));
    return (this.db.prepare('SELECT role, turn, body FROM messages WHERE chat = ? ORDER BY seq').all(chat) as {role: Message['role']; turn: string; body: string}[])
      .map(m => ({role: m.role, turn: m.turn, ...JSON.parse(m.body), ...(m.role === 'assistant' && cost.has(m.turn) ? {cost: cost.get(m.turn)} : {})}));
  }

  /** Add a message, or write the one of this turn anew */
  saveMessage(chat: string, message: Message): void {
    const {role, turn, cost: _, ...body} = message;
    const json = JSON.stringify(body);
    if (!this.db.prepare('UPDATE messages SET body = ? WHERE chat = ? AND turn = ? AND role = ?').run(json, chat, turn, role).changes) {
      this.db.prepare('INSERT INTO messages (chat, seq, role, turn, body) SELECT ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ? FROM messages WHERE chat = ?')
        .run(chat, role, turn, json, chat);
    }
  }

  /** Names of the files that messages have */
  files(): Set<string> {
    const used = new Set<string>();
    for (const {body} of this.db.prepare('SELECT body FROM messages').iterate() as Iterable<{body: string}>) {
      for (const [name] of body.matchAll(/\b[0-9a-f]{32}\.\w+/g)) used.add(name);
    }
    return used;
  }

  /** Forget a question and everything after it */
  takeBack(chat: string, turn: string): void {
    this.db.prepare('DELETE FROM messages WHERE chat = ? AND seq >= (SELECT MIN(seq) FROM messages WHERE chat = ? AND turn = ?)').run(chat, chat, turn);
  }

  // ---- Costs ----------------------------------------------------------------
  addCost(chat: string, turn: string, project: string, usd: number, model = '', at = new Date().toISOString()): void {
    this.db.prepare('INSERT INTO costs (at, chat, turn, project, usd, model) VALUES (?, ?, ?, ?, ?, ?)').run(at, chat, turn, project, usd, model);
  }

  /** Money by month, project and model */
  costs(): Costs {
    const by = (what: string, order: string): Costs['months'] => this.db.prepare(`SELECT ${what} AS name, SUM(usd) AS usd FROM costs GROUP BY 1 ORDER BY ${order} DESC LIMIT 100`).all() as unknown as Costs['months'];
    return {months: by("strftime('%Y-%m', at, 'localtime')", '1'), projects: by('project', '2'), models: by('model', '2')};
  }

  costOf(chat: string, turn: string): number {
    return (this.db.prepare('SELECT COALESCE(SUM(usd), 0) AS usd FROM costs WHERE chat = ? AND turn = ?').get(chat, turn) as {usd: number}).usd;
  }

  spent(now = new Date()): Record<string, Spent> {
    const month = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
    return Object.fromEntries((this.db.prepare('SELECT project, SUM(usd) AS total, SUM(CASE WHEN at >= ? THEN usd ELSE 0 END) AS month FROM costs GROUP BY project').all(month) as
      {project: string; total: number; month: number}[]).map(r => [r.project, {month: r.month, total: r.total}]));
  }

  /** All of this month */
  month(now = new Date()): number {
    return (this.db.prepare('SELECT COALESCE(SUM(usd), 0) AS usd FROM costs WHERE at >= ?').get(new Date(now.getFullYear(), now.getMonth(), 1).toISOString()) as {usd: number}).usd;
  }

  /** Why nothing more may be spent now, for the person; '' when it may */
  get spentUp(): string {
    const {limit} = this.settings();
    const month = limit ? this.month() : 0;
    return limit && month >= limit ? tr(`เดือนนี้ใช้ไป $${month.toFixed(2)} ครบวงเงิน $${limit} ที่ตั้งไว้แล้ว เพิ่มวงเงินได้ที่ ตั้งค่า → ค่าใช้จ่าย หรือใช้โมเดลที่รันในเครื่องนี้`, `You have spent $${month.toFixed(2)} this month and reached your limit of $${limit}. Raise it in Settings → Costs, or use a model on this computer`) : '';
  }

  // ---- Projects -------------------------------------------------------------
  projects(): StoredProject[] {
    return this.db.prepare('SELECT * FROM projects ORDER BY added').all() as unknown as StoredProject[];
  }

  saveProject(p: StoredProject): void {
    this.db.prepare('INSERT OR REPLACE INTO projects (path, name, mode, url, added) VALUES (?, ?, ?, ?, ?)').run(p.path, p.name, p.mode, p.url, p.added);
  }

  removeProject(folder: string): void {
    this.db.prepare('DELETE FROM projects WHERE path = ?').run(folder);
  }

  // ---- Settings -------------------------------------------------------------
  get(name: string): string {
    return (this.db.prepare('SELECT value FROM settings WHERE name = ?').get(name) as {value: string} | undefined)?.value ?? '';
  }

  set(name: string, value: string): void {
    this.db.prepare('INSERT OR REPLACE INTO settings (name, value) VALUES (?, ?)').run(name, value);
  }

  settings(): Settings {
    return {...DEFAULTS, ...JSON.parse(this.get('settings') || '{}')};
  }

  saveSettings(change: Partial<Settings>): Settings {
    const settings = {...this.settings(), ...change};
    this.set('settings', JSON.stringify(settings));
    return settings;
  }
}

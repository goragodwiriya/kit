/**
 * MCP servers: those the person has set up for Claude Code (~/.claude.json, read again for every
 * answer), and those added here, which are kept encrypted because they hold tokens.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {McpServerConfig, McpServerStatus, Options, Query, query as Ask} from '@anthropic-ai/claude-agent-sdk';
import {KEPT, type Server, type ServerState, type Settings} from '../../shared/types.ts';
import {Refused} from './projects.ts';

type Config = McpServerConfig & {type?: string; command?: string; args?: string[]; env?: Record<string, string>; url?: string; headers?: Record<string, string>};
const CHECK_MS = 25000;
/** Name of the tools that Kit itself brings */
export const OWN = 'kit';

export const claudeServers = (): Record<string, Config> => {
  try {
    return JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8')).mcpServers || {};
  } catch {
    return {};
  }
};

/** A command line as its words; quotes keep blanks together */
export const words = (line: string): string[] => [...line.matchAll(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)].map(([w]) => w.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b));
const line = (list: string[]): string => list.map(w => (/[\s"']|^$/.test(w) ? (w.includes('"') ? `'${w}'` : `"${w}"`) : w)).join(' ');
/** NAME=value or Name: value, one on a line */
const pairs = (text: string, old: Record<string, string> = {}): Record<string, string> => Object.fromEntries(text.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
  const [, name, value] = /^([\w.-]+)\s*[=:]\s*(.*)$/.exec(l) || [];
  if (!name) throw new Refused(`อ่านบรรทัดนี้ไม่ได้: ${l.slice(0, 40)} เขียนเป็น ชื่อ=ค่า บรรทัดละหนึ่งตัว`);
  return [name, value === KEPT ? old[name] ?? '' : value];
}));

export class Servers {
  private readonly secrets: {get(name: string): string; set(name: string, value: string): Promise<void>};
  private readonly settings: () => Settings;

  constructor(secrets: Servers['secrets'], settings: () => Settings) {
    this.secrets = secrets;
    this.settings = settings;
  }

  private own(): Record<string, Config> {
    return JSON.parse(this.secrets.get('mcp') || '{}');
  }

  /** For Claude Code: those that are switched on */
  configs(): Record<string, McpServerConfig> {
    const {mcpOff} = this.settings();
    return Object.fromEntries(Object.entries({...claudeServers(), ...this.own()}).filter(([name]) => name !== OWN && !mcpOff.includes(name)));
  }

  list(): Server[] {
    const {mcpOff, mcpTrust} = this.settings();
    const own = this.own();
    return Object.entries({...claudeServers(), ...own}).filter(([name]) => name !== OWN).map(([name, c]): Server => ({
      name,
      from: name in own ? 'kit' : 'claude',
      type: c.url ? (c.type === 'sse' ? 'sse' : 'http') : 'command',
      // The arguments of another program's servers may hold tokens
      what: c.url ? (name in own ? c.url : URL.parse(c.url)?.host || '') : name in own ? line([c.command!, ...c.args || []]) : path.basename(c.command || ''),
      secrets: name in own ? Object.keys((c.url ? c.headers : c.env) || {}).map(k => `${k}=${KEPT}`).join('\n') : '',
      on: !mcpOff.includes(name),
      trusted: mcpTrust.includes(name)
    }));
  }

  async save({was, name, type, what, secrets}: Pick<Server, 'name' | 'type' | 'what' | 'secrets'> & {was: string}): Promise<void> {
    const servers = this.own();
    const old = servers[was];
    if (!/^[\w-]{1,40}$/.test(name) || name === OWN) throw new Refused('ชื่อใช้ได้เฉพาะ a-z 0-9 - และ _');
    if (name !== was && (name in servers || name in claudeServers())) throw new Refused('มีเซิร์ฟเวอร์ชื่อนี้แล้ว');
    if (type === 'command') {
      const [command, ...args] = words(what);
      if (!command) throw new Refused('ใส่คำสั่งที่เปิดเซิร์ฟเวอร์');
      servers[name] = {type: 'stdio', command, args, env: pairs(secrets, old?.env)};
    } else {
      if (!/^https?:$/.test(URL.parse(what.trim())?.protocol || '')) throw new Refused('ที่อยู่ต้องขึ้นต้นด้วย https:// หรือ http://');
      servers[name] = {type, url: what.trim(), headers: pairs(secrets, old?.headers)};
    }
    if (was && was !== name) delete servers[was];
    await this.secrets.set('mcp', JSON.stringify(servers));
  }

  async remove(name: string): Promise<void> {
    const servers = this.own();
    delete servers[name];
    await this.secrets.set('mcp', JSON.stringify(servers));
  }

  /** Starts them as for an answer, but asks no model, so it costs nothing */
  async check(query: typeof Ask, options: Options): Promise<ServerState[]> {
    const {promise: finished, resolve: finish} = Promise.withResolvers<void>();
    const live: Query = query({
      prompt: (async function* () {
        await finished;
      })(),
      options: {...options, mcpServers: this.configs(), settingSources: []}
    });
    try {
      const end = Date.now() + CHECK_MS;
      let states: McpServerStatus[];
      do {
        states = await live.mcpServerStatus();
        if (!states.some(s => s.status === 'pending')) break;
        await new Promise(resolve => setTimeout(resolve, 300));
      } while (Date.now() < end);
      return states.map(s => ({
        name: s.name, state: s.status, error: (s.error || '').slice(0, 500),
        tools: (s.tools || []).map(t => ({name: t.name.replace(`mcp__${s.name}__`, ''), reads: t.annotations?.readOnly === true}))
      }));
    } finally {
      finish();
      live.close();
    }
  }
}

/** The server a tool belongs to, or '' */
export const serverOf = (tool: string): string => /^mcp__(.+?)__/.exec(tool)?.[1] || '';

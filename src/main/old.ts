/** Brings the key, projects and chats of the ai website over, once, when the person asks for it */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import type {Message, Mode, Part} from '../shared/types.ts';
import type {Store} from './store.ts';

interface OldMessage {
  role: 'user' | 'assistant';
  content: string;
  uid?: string;
  agent?: string;
  parts?: Part[];
  model?: string;
  cost?: number;
  cut?: boolean;
  steps?: {tool: string; about: string; error?: boolean}[];
}
export interface OldSite {
  key: string;
  /** Name on the site → id at OpenRouter */
  models: Record<string, string>;
  chats: {id: string; title: string; model: string; updated: string; messages: OldMessage[]}[];
}
interface OldAgent {
  session?: string;
  at?: string;
  leaf?: string;
  mode?: Mode;
  rules?: {toolName: string; ruleContent?: string}[];
  turns?: {id: string; after: string}[];
}

const AGENT = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share'), 'now-ai-agent');

/** The website beside this program, '' when it is not there */
export const findOld = (app: string): string => {
  const site = path.join(path.dirname(app), 'ai');
  return fs.existsSync(path.join(site, 'settings/database.php')) && fs.existsSync(path.join(site, 'Gcms/Gateway/ConversationStore.php')) ? site : '';
};

export const readOld = async (app: string, site: string): Promise<OldSite> => {
  const {stdout} = await promisify(execFile)('php', [path.join(app, 'scripts/old-site.php'), site], {maxBuffer: 200_000_000, timeout: 60000});
  return JSON.parse(stdout) as OldSite;
};

const json = <T>(file: string, none: T): T => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return none;
  }
};

export const bringOver = (o: {site: OldSite; store: Store; home: string; agent?: string}): {chats: number; projects: number} => {
  const {site, store, home, agent = AGENT} = o;
  const known = new Set(store.projects().map(p => p.path));
  const projects = json<{path: string; name: string; mode: Mode; url: string; added: string}[]>(path.join(agent, 'projects.json'), []).filter(p => !known.has(p.path));
  const chats = site.chats.filter(c => c.messages.length && !store.chat(c.id));
  // What Claude Code remembers of the chats in projects, and the files it can put back
  for (const folder of ['projects', 'file-history']) {
    const from = path.join(agent, 'claude', folder);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(home, 'claude', folder), {recursive: true, force: false});
  }
  // "Automatic" of the website is not that of OpenRouter, which may take an expensive model
  const modelOf = (name: string): string => (site.models[name] || '').replace(/^openrouter\/auto$/, '') || (name.includes('/') ? name : store.settings().model);
  store.all(() => {
    for (const p of projects) store.saveProject({path: p.path, name: p.name, mode: p.mode, url: p.url, added: p.added});
    for (const c of chats) {
      const project = c.messages[0].agent || '';
      const kept = json<OldAgent>(path.join(agent, 'chats', c.id + '.json'), {});
      store.saveChat({id: c.id, project, title: c.title, model: modelOf(c.model), mode: project ? kept.mode || 'default' : 'read', updated: new Date(c.updated).toISOString()});
      store.saveMemory(c.id, {session: kept.session || '', at: kept.at || '', leaf: kept.leaf || '', rules: kept.rules || []});
      let turn = '';
      for (const m of c.messages) {
        if (m.role === 'user') {
          turn = m.uid || randomUUID();
          store.saveMessage(c.id, {role: 'user', turn, text: m.content, after: kept.turns?.find(t => t.id === turn)?.after || ''});
        } else {
          const looked = (m.steps || []).map((s): Part => ({type: 'tool', kind: 'look', tool: s.tool, about: s.about, state: s.error ? 'error' : 'ok'}));
          const message: Message = {role: 'assistant', turn, parts: m.parts || [...looked, {type: 'text', text: m.content}], model: m.model && modelOf(m.model), ...(m.cut ? {cut: true} : {})};
          store.saveMessage(c.id, message);
          if (m.cost) store.addCost(c.id, turn, project, m.cost, new Date(c.updated).toISOString());
        }
      }
    }
  });
  return {chats: chats.length, projects: projects.length};
};

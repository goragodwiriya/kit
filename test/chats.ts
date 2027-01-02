/** The engine as the program sets it up, with a made-up model, for the tests of the chats */
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {after, before} from 'node:test';
import {structuredPatch} from 'diff';
import {Chats, type ChatsOptions} from '../src/main/engine/chats.ts';
import {ClaudeEngine} from '../src/main/engine/claude/engine.ts';
import {KitEngine} from '../src/main/engine/kit/engine.ts';
import {BASH} from '../src/main/engine/kit/shells.ts';
import {Logins} from '../src/main/engine/logins.ts';
import {claudeServers, Servers} from '../src/main/engine/servers.ts';
import {Relay} from '../src/main/relay.ts';
import {Store} from '../src/main/store.ts';
import type {Ask, Mode, News, Part, Reply} from '../src/shared/types.ts';
import {webSearch} from '../src/main/websearch.ts';
import {away, fakeModel, KIT, lastText, routeTo, temporary, WINDOWS, type Block, type FakeModel, type Say} from './model.ts';

export let dir: string;
export let model: FakeModel;
export let store: Store;
export let chats: Chats;
export let servers: Servers;
export const secret: Record<string, string> = {};
/** What a test changes */
export const set = {
  /** Opens a page of a service that the person signs in to */
  browse: (() => {}) as (url: string) => void,
  /** Tokens that the model can take in */
  window: 200000,
  draw: null as ReturnType<ChatsOptions['draw']>,
  browser: async (): Promise<void> => {}
};
export let relay: Relay;
let hear: (news: News) => void = () => {};

before(async () => {
  dir = temporary('kit-test-');
  model = await fakeModel(() => [{text: 'ok'}]);
  store = new Store(path.join(dir, 'kit.db'));
  store.saveSettings({engine: KIT ? 'kit' : 'claude', mcpOff: Object.keys(claudeServers())}); // those of the person stay out of the tests
  relay = new Relay({route: routeTo(model.url), spent: (tag, usd, by) => chats.spent(tag, usd, by), mcp: (name, request, response) => servers.pass(name, request, response)});
  await relay.start();
  const secrets = {get: (name: string) => secret[name] || '', set: async (name: string, value: string) => void (secret[name] = value)};
  servers = new Servers(secrets, () => store.settings(), new Logins(secrets, url => set.browse(url)));
  chats = new Chats({
    home: path.join(dir, 'home'), store, relay, servers, structuredPatch, engines: {claude: new ClaudeEngine({home: path.join(dir, 'home')}), kit: new KitEngine({home: path.join(dir, 'home')})}, tell: news => hear(news), about: () => ({window: set.window, images: true, tools: true}),
    root: path.join(import.meta.dirname, '..'), browser: () => set.browser(), draw: () => set.draw,
    search: () => (text, spent, found) => webSearch(text, {url: model.url, headers: {}, spent, found})
  });
});
after(async () => {
  await chats.close();
  relay.close();
  model.close();
  store.close();
  away(dir);
});

/** A project with one file */
export const project = (name: string, mode: Mode = 'acceptEdits', url = ''): string => {
  const folder = path.join(dir, name);
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'a.txt'), 'one\ntwo\n');
  return chats.projects.save({path: folder, name: '', mode, url}).path;
};

/** Ask, answer what it asks back, and wait until it is done. What a project brings along is trusted, and not among the questions, when a test says nothing about it */
export const talk = (o: {trust?: boolean; chat?: string; text?: string; project?: string; mode?: Mode; say: Say; reply?: (ask: Ask) => Omit<Reply, 'ask'>; live?: (chat: string) => void; doing?: (what: string) => void; again?: boolean}) => {
  const chat = o.chat || randomUUID();
  model.say = o.say;
  model.requests.length = 0;
  return new Promise<{chat: string; done: Extract<News, {type: 'done'}>; asks: Ask[]; parts: Part[]}>((resolve, reject) => {
    const asks: Ask[] = [];
    hear = news => {
      if (news.type === 'live' && news.ask?.kind === 'trust' && o.trust === undefined) {
        chats.get(chat).reply({ask: news.ask.id, allow: true});
      } else if (news.type === 'live' && news.ask && news.ask.id !== asks.at(-1)?.id) {
        asks.push(news.ask);
        chats.get(chat).reply({ask: news.ask.id, ...(news.ask.kind === 'trust' ? {allow: o.trust!} : o.reply ? o.reply(news.ask) : {allow: true})});
      }
      if (news.type === 'live') o.live?.(chat);
      if (news.type === 'live' && news.doing) o.doing?.(news.doing);
      if (news.type === 'done') resolve({chat, done: news, asks, parts: news.message?.parts || []});
    };
    try {
      if (o.again) chats.get(chat).retry({model: 'test/model', mode: o.mode || 'chat'});
      else chats.send({chat, turn: randomUUID(), text: o.text || 'hello', files: [], project: o.project || '', mode: o.mode || 'chat', model: 'test/model'});
    } catch (e) {
      reject(e);
    }
  });
};
/** First a tool, then words */
export const once = (tool: string, input: Record<string, unknown>): Say => {
  let used = false;
  return () => {
    if (used) return [{text: 'done'}];
    used = true;
    return [{tool, input}];
  };
};
/** One answer after another, and what the model was told before each is in model.requests */
export const play = (...answers: (Block[] | ReturnType<Say>)[]): Say => () => answers.shift() || [{text: 'done'}];
export const use = (tool: string, input: Record<string, unknown>): Block => ({tool, input});
/** What the model was told of its n-th step */
export const told = (n: number): string => lastText(model.requests[n + 1]);
export const put = (folder: string, files: Record<string, string>): void => {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), {recursive: true});
    fs.writeFileSync(path.join(folder, name), text);
  }
};

/** Ids of the programs of this computer that were started with this line. Only bash knows with what it started one on Windows */
export const started = (line: string): number[] => (WINDOWS
  ? execFileSync(BASH, ['-c', 'for d in /proc/[0-9]*; do echo "$(cat $d/winpid) $(tr "\\0" " " < $d/cmdline)"; done 2>/dev/null'], {encoding: 'utf8'})
  : execFileSync('ps', ['-eo', 'pid=,args='], {encoding: 'utf8'})
).split('\n').flatMap(l => {
  const [, pid, args = ''] = /^\s*(\d+) (.*?)\s*$/.exec(l) || [];
  return args.replace(/^\S*\//, '').replace('.exe ', ' ') === line ? [Number(pid)] : [];
});
/** Those that still run */
export const alive = (pids: number[]): number[] => pids.filter(pid => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
});
/** Waits for something, and says whether it came */
export const until = async (what: () => boolean, ms: number): Promise<boolean> => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 100))) if (what()) return true;
  return what();
};

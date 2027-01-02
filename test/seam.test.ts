/** What is between Kit and its engine: the chats work with any engine that keeps to engine.ts */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {after, before, test} from 'node:test';
import {structuredPatch} from 'diff';
import {Chats} from '../src/main/engine/chats.ts';
import type {Approval, Engine, Event, Host, Job, Said} from '../src/main/engine/engine.ts';
import {Logins} from '../src/main/engine/logins.ts';
import {claudeServers, Servers} from '../src/main/engine/servers.ts';
import {Relay} from '../src/main/relay.ts';
import {Store} from '../src/main/store.ts';
import type {Ask, Mode, News, Reply} from '../src/shared/types.ts';
import {away, routeTo, temporary} from './model.ts';

type Play = (job: Job, said: AsyncIterator<Said>, host: Host) => AsyncGenerator<Event>;
/** An engine that does what the test has written down */
class Played implements Engine {
  play: Play = async function* () {};
  jobs: Job[] = [];
  stopped = 0;
  forgotten: string[] = [];
  forget = (session: string): void => void this.forgotten.push(session);
  undone: {session: string; question: string; dry: boolean}[] = [];
  ready = async (): Promise<void> => {};
  fullAt = (window: number): number => window;
  start: Engine['start'] = (job, said, host) => {
    this.jobs.push(job);
    return {events: this.play(job, said[Symbol.asyncIterator](), host), stop: () => void this.stopped++};
  };
  rewind: Engine['rewind'] = async (job, question, dry) => {
    this.undone.push({session: job.session, question, dry});
    return {ok: true, error: '', files: [path.join(job.folder, 'a.txt')], skipped: 0};
  };
  check: Engine['check'] = async () => [];
}

let dir: string;
let store: Store;
let relay: Relay;
let chats: Chats;
const engine = new Played();
const other = new Played();
let hear: (news: News) => void = () => {};
before(async () => {
  dir = temporary('kit-seam-');
  store = new Store(path.join(dir, 'kit.db'));
  relay = new Relay({route: routeTo('http://127.0.0.1:9'), spent: () => {}, mcp: async () => {}});
  await relay.start();
  const secrets = {get: () => '', set: async () => {}};
  store.saveSettings({mcpOff: Object.keys(claudeServers())}); // those of the person stay out of the tests
  chats = new Chats({
    home: path.join(dir, 'home'), store, relay, engines: {claude: engine, kit: other}, servers: new Servers(secrets, () => store.settings(), new Logins(secrets, () => {})), structuredPatch, tell: news => hear(news),
    about: () => ({window: 1000, images: true, tools: true}), root: path.join(import.meta.dirname, '..'), browser: async () => {}, draw: () => null, search: () => null
  });
  const folder = path.join(dir, 'shop');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'a.txt'), 'one\n');
  chats.projects.save({path: folder, name: '', mode: 'default', url: ''});
});
after(async () => {
  await chats.close();
  relay.close();
  store.close();
  away(dir);
});

const talk = (play: Play, o: {chat?: string; project?: string; mode?: Mode; text?: string; reply?: (ask: Ask) => Omit<Reply, 'ask'>; live?: (chat: string) => void} = {}) => {
  const chat = o.chat || randomUUID();
  const turn = randomUUID();
  engine.play = play;
  other.play = play;
  return new Promise<{chat: string; turn: string; done: Extract<News, {type: 'done'}>; asks: Ask[]}>(resolve => {
    const asks: Ask[] = [];
    hear = news => {
      if (news.type === 'live' && news.ask && news.ask.id !== asks.at(-1)?.id) {
        asks.push(news.ask);
        chats.get(chat).reply({ask: news.ask.id, ...(o.reply?.(news.ask) || {allow: true})});
      }
      if (news.type === 'live') o.live?.(chat);
      if (news.type === 'done') resolve({chat, turn, done: news, asks});
    };
    chats.send({chat, turn, text: o.text || 'hello', files: [], project: o.project || '', mode: o.mode || 'chat', model: 'test/model'});
  });
};
const answered: Event = {type: 'answered', ok: true, error: ''};

test('an engine gets what it needs, and what it tells is shown, kept and gone on from', async () => {
  const play: Play = async function* (_, said) {
    const {value} = await said.next();
    yield {type: 'session', id: 'mine-1'};
    yield {type: 'begins', what: 'text'};
    yield {type: 'more', text: 'You said '};
    yield {type: 'more', text: value.content};
    yield {type: 'text', text: `You said **${value.content}**`};
    yield {type: 'leaf', id: 'leaf-1', tokens: 250};
    yield answered;
    assert.equal((await said.next()).done, true);
  };
  const {chat, done} = await talk(play);
  assert.equal(done.error, '');
  assert.deepEqual(done.message!.parts, [{type: 'text', text: 'You said **hello**'}]);
  assert.equal(done.message!.full, 25);
  const [job] = engine.jobs;
  assert.deepEqual([job.project, job.mode, job.model, job.window, job.session, job.sandbox, job.reviewer], [false, 'chat', 'test/model', 1000, '', null, null]);
  assert.ok(job.closed.includes('**/.env') && job.closed.includes('~/.ssh/**') && job.closed.includes(path.join(dir, 'home', 'kit.db')));
  assert.ok(!Object.values(job.env).includes(job.relay.password)); // commands must not find it
  await talk(play, {chat});
  assert.deepEqual([engine.jobs[1].session, engine.jobs[1].at], ['mine-1', '']);
  assert.notEqual(engine.jobs[1].relay.password, job.relay.password);
});

test('an engine asks before an edit, hears what was decided, and can put the files back', async () => {
  const project = path.join(dir, 'shop');
  const file = path.join(project, 'a.txt');
  const heard: Approval[] = [];
  const rules = [{toolName: 'Bash', ruleContent: 'npm test'}];
  const play: Play = async function* (_, said, host) {
    await said.next();
    yield {type: 'session', id: 'mine-2'};
    for (const step of [{id: 's1', tool: 'Edit', input: {file_path: file, old_string: 'one', new_string: 'two'}}, {id: 's2', tool: 'Deploy', input: {description: 'to the server'}}, {id: 's3', tool: 'Deploy', input: {description: 'again'}}]) {
      assert.equal(await host.before(step), null);
      yield {type: 'step', step, aside: false};
      heard.push(await host.approve({...step, signal: new AbortController().signal, always: step.id === 's1' ? {type: 'edits', show: []} : {type: 'rules', rules, show: ['Bash(npm test)']}, harmless: async () => false}));
      host.after(step.id, 'did', step.id === 's1');
      yield {type: 'result', id: step.id, result: {failed: !heard.at(-1)!.allow, output: 'did', pictures: [], ...(step.id === 's1' ? {hunks: [{oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-one', '+two']}]} : {})}};
    }
    yield {type: 'mode', mode: 'acceptEdits'};
    yield answered;
  };
  const {chat, turn, done, asks} = await talk(play, {project, mode: 'default', reply: ask => (ask.part === 2 ? {allow: false, reason: 'not today'} : {allow: true, always: true})});
  assert.deepEqual(asks.map(a => a.kind), ['edit', 'other', 'other']);
  assert.deepEqual(heard.map(h => h.allow), [true, true, false]);
  assert.equal((heard[0] as {mode?: Mode}).mode, 'acceptEdits');
  assert.deepEqual((heard[1] as {rules?: unknown}).rules, rules);
  assert.match((heard[2] as {message: string}).message, /not today/);
  assert.deepEqual(done.message!.parts!.map(p => p.state), ['ok', 'ok', 'denied']);
  assert.deepEqual(done.message!.parts![0].diff, ['@@ -1,1 +1,1 @@', '-one', '+two']);
  assert.equal(chats.get(chat).row.mode, 'acceptEdits');
  assert.deepEqual(await chats.get(chat).rewind({turn, dry: true}), {files: ['a.txt'], skipped: 0});
  assert.deepEqual(engine.undone, [{session: 'mine-2', question: turn, dry: true}]);
  await talk(async function* (_, said) {
    await said.next();
    yield {type: 'text', text: 'ok'};
    yield answered;
  }, {chat, project, mode: 'default'});
  assert.deepEqual(engine.jobs.at(-1)!.rules, rules); // approved for the whole chat
  await talk(async function* (_, said) {
    await said.next();
    yield answered;
  }, {project, mode: 'default'});
  assert.deepEqual(engine.jobs.at(-1)!.rules, []); // and for no other one
});

/** It works for one question, and its session and messages can be told apart */
const working = (name: string, heard: unknown[] = []): Play => async function* (job, said) {
  heard.push((await said.next()).value.content);
  const session = job.session || `${name}-${randomUUID()}`;
  yield {type: 'session', id: session};
  yield {type: 'text', text: `I am ${name}`};
  yield {type: 'leaf', id: randomUUID()};
  yield answered;
};

test('the engine that the person picks for a chat in which none has worked yet is the one that begins', async () => {
  const usual = store.settings().engine;
  store.saveSettings({engine: 'kit'});
  try {
    store.saveChat({id: 'empty', project: path.join(dir, 'shop'), title: 'Empty', model: 'm', mode: 'default', updated: new Date().toISOString()});
    assert.equal(chats.get('empty').use('claude').engine, 'claude');
  } finally {
    store.saveSettings({engine: usual});
    await chats.remove('empty');
  }
});

test('another engine goes on with a chat, and going back finds the one that did the work', async () => {
  const project = path.join(dir, 'shop');
  const heard: string[] = [];
  const turns: string[] = [];
  const say = async (name: string, text: string, chat?: string): Promise<string> => {
    const answer = await talk(working(name, heard), {chat, project, mode: 'default', text});
    assert.equal(answer.done.error, '');
    turns.push(answer.turn);
    return answer.chat;
  };
  const chat = await say('claude', 'first');
  await say('claude', 'second', chat);
  const first = engine.jobs.at(-1)!;
  assert.ok(first.session && first.leaf);
  assert.equal(chats.open(chat).chat.engine, 'claude');

  assert.equal(chats.get(chat).use('kit').engine, 'kit');
  chats.get(chat).use('claude'); // on second thought: it goes on where it was
  await say('claude', 'third', chat);
  assert.equal(engine.jobs.at(-1)!.session, first.session);
  assert.equal(heard.at(-1), 'third');

  chats.get(chat).use('kit');
  const before = engine.jobs.length;
  await say('kit', 'fourth', chat);
  await say('kit', 'fifth', chat);
  assert.equal(engine.jobs.length, before);
  const session = other.jobs.at(-1)!.session;
  assert.match(session, /^kit-/);
  assert.match(heard.at(-2)!, /User: first[\s\S]+You: I am claude[\s\S]+User: third[\s\S]+The user now writes:\nfourth$/); // it was told what was said
  assert.equal(heard.at(-1), 'fifth');
  assert.equal(store.chats().find(c => c.id === chat)!.engine, 'kit');

  assert.deepEqual(store.messages(chat).filter(m => m.role === 'assistant').map(m => m.engine), ['claude', 'claude', 'claude', 'kit', 'kit']); // every answer says who did it

  // The files: what the later one did goes back first, then that of the one before, up to the question
  engine.undone = [];
  other.undone = [];
  assert.deepEqual((await chats.get(chat).rewind({turn: turns[4], dry: true})).files, ['a.txt']);
  assert.deepEqual([other.undone, engine.undone], [[{session, question: turns[4], dry: true}], []]);
  other.undone = [];
  await chats.get(chat).rewind({turn: turns[1], dry: false});
  assert.deepEqual([other.undone, engine.undone], [[{session, question: turns[3], dry: false}], [{session: first.session, question: turns[1], dry: false}]]);
  assert.deepEqual(other.forgotten, [session]);

  // Kit's engine is still the chosen one. It was told nothing that is gone
  await say('kit', 'another second', chat);
  assert.match(heard.at(-1)!, /User: first[\s\S]+another second$/);
  assert.doesNotMatch(heard.at(-1)!, /third|fourth/);
  // Back to before that, and to the other engine: it knows its own first answer, and nothing later
  await chats.get(chat).rewind({turn: turns.at(-1)!, dry: false});
  chats.get(chat).use('claude');
  await say('claude', 'the last second', chat);
  assert.deepEqual([engine.jobs.at(-1)!.session, engine.jobs.at(-1)!.at, heard.at(-1)], [first.session, first.leaf, 'the last second']);

  await chats.remove(chat);
  assert.deepEqual(engine.forgotten, [first.session]);
  assert.equal(other.forgotten.length, 2);
});

test('a chat from before there were two engines goes on with Claude Code, and a new one with what is set', async () => {
  const old = await talk(working('claude'));
  const {engine: _, first: __, past: ___, ...was} = store.memory(old.chat);
  store.saveMemory(old.chat, was as ReturnType<Store['memory']>);
  (chats as unknown as {chats: Map<string, unknown>}).chats.delete(old.chat); // Kit started again
  store.saveSettings({engine: 'kit'});
  try {
    assert.equal(chats.list().find(c => c.id === old.chat)!.engine, 'claude');
    await talk(working('claude'), {chat: old.chat});
    assert.equal(engine.jobs.at(-1)!.session, was.session);
    await chats.get(old.chat).rewind({turn: old.turn, dry: false});
    assert.equal(store.chat(old.chat), null);
    assert.equal(engine.forgotten.at(-1), was.session);
    const fresh = await talk(working('kit'));
    assert.equal(chats.open(fresh.chat).chat.engine, 'kit');
  } finally {
    store.saveSettings({engine: 'claude'});
  }
});

test('an answer that broke off is taken out again, and what was done before it stays', async () => {
  const shown: (string | undefined)[][] = [];
  const {done} = await talk(async function* (_, said) {
    await said.next();
    yield {type: 'step', step: {id: 'x1', tool: 'Deploy', input: {}}, aside: false};
    yield {type: 'result', id: 'x1', result: {failed: false, output: 'did', pictures: []}};
    yield {type: 'leaf', id: 'l1'};
    yield {type: 'text', text: 'I will call <tool'};
    yield {type: 'step', step: {id: 'x2', tool: 'Deploy', input: {}}, aside: false};
    yield {type: 'again'};
    yield {type: 'again'};
    yield {type: 'begins', what: 'text'};
    yield {type: 'more', text: 'Done'};
    yield {type: 'text', text: 'Done.'};
    yield {type: 'leaf', id: 'l2'};
    yield {type: 'again'};
    yield answered;
  }, {live: chat => shown.push(chats.open(chat).live!.parts.map(p => p.text ?? p.id))});
  assert.deepEqual(done.message!.parts!.map(p => p.text ?? p.id), ['x1', 'Done.']);
});

test('an engine that fails, has nothing to say, or is told to stop', async () => {
  const failed = await talk(async function* (_, said) {
    await said.next();
    yield {type: 'text', text: 'so far'};
    throw new Error('out of order');
  });
  assert.equal(failed.done.message!.error, 'out of order');
  const silent = await talk(async function* (_, said) {
    await said.next();
    yield answered;
  });
  assert.match(silent.done.error, /ไม่ได้ตอบอะไร/);
  let end = (): void => {};
  const waiting = new Promise<void>(resolve => {
    end = resolve;
  });
  const {stopped} = engine;
  const {done} = await talk(async function* (_, said) {
    await said.next();
    yield {type: 'text', text: 'working'};
    await waiting;
  }, {live: chat => {
    void chats.get(chat).stop();
    end();
  }});
  assert.equal(engine.stopped, stopped + 1);
  assert.equal(done.message!.cut, true);
});

test('only the folder of the engine for Claude Code knows the Agent SDK', () => {
  const src = path.join(import.meta.dirname, '../src');
  const users = fs.readdirSync(src, {recursive: true, encoding: 'utf8'}).filter(f => f.endsWith('.ts') && /from '@anthropic-ai\/claude/.test(fs.readFileSync(path.join(src, f), 'utf8')));
  assert.deepEqual(users.map(f => path.dirname(f)).filter(f => f !== path.join('main', 'engine', 'claude')), []);
  assert.ok(users.length);
});

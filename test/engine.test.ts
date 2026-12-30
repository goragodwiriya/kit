import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {after, before, test} from 'node:test';
import {query} from '@anthropic-ai/claude-agent-sdk';
import {structuredPatch} from 'diff';
import {Chats} from '../src/main/engine/chats.ts';
import {Servers, claudeServers, words} from '../src/main/engine/servers.ts';
import {Relay} from '../src/main/relay.ts';
import {Store} from '../src/main/store.ts';
import {KEPT, type Ask, type Mode, type News, type Part, type Reply} from '../src/shared/types.ts';
import {webSearch} from '../src/main/websearch.ts';
import {docx} from './office.ts';
import {fakeModel, lastText, routeTo, type FakeModel, type Say} from './model.ts';

let dir: string;
let model: FakeModel;
let relay: Relay;
let store: Store;
let chats: Chats;
let servers: Servers;
let secret = '';
let hear: (news: News) => void = () => {};

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-test-'));
  model = await fakeModel(() => [{text: 'ok'}]);
  store = new Store(path.join(dir, 'kit.db'));
  relay = new Relay({route: routeTo(model.url), spent: (tag, usd, by) => chats.spent(tag, usd, by)});
  await relay.start();
  servers = new Servers({get: () => secret, set: async (_, value) => void (secret = value)}, () => store.settings());
  chats = new Chats({
    home: path.join(dir, 'home'), store, relay, servers, query, structuredPatch, tell: news => hear(news), about: () => ({window: 200000, images: true, tools: true}),
    search: () => (text, spent) => webSearch(text, {url: model.url, headers: {}, spent})
  });
});
after(async () => {
  await chats.close();
  relay.close();
  model.close();
  store.close();
  fs.rmSync(dir, {recursive: true, force: true});
});

const project = (name: string, mode: Mode = 'acceptEdits'): string => {
  const folder = path.join(dir, name);
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'a.txt'), 'one\ntwo\n');
  return chats.projects.save({path: folder, name: '', mode, url: ''}).path;
};

/** Ask, answer what it asks back, and wait until it is done */
const talk = (o: {chat?: string; text?: string; project?: string; mode?: Mode; say: Say; reply?: (ask: Ask) => Omit<Reply, 'ask'>; live?: (chat: string) => void; again?: boolean}) => {
  const chat = o.chat || randomUUID();
  model.say = o.say;
  model.requests.length = 0;
  return new Promise<{chat: string; done: Extract<News, {type: 'done'}>; asks: Ask[]; parts: Part[]}>((resolve, reject) => {
    const asks: Ask[] = [];
    hear = news => {
      if (news.type === 'live' && news.ask && news.ask.id !== asks.at(-1)?.id) {
        asks.push(news.ask);
        chats.get(chat).reply({ask: news.ask.id, ...(o.reply ? o.reply(news.ask) : {allow: true})});
      }
      if (news.type === 'live') o.live?.(chat);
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
const once = (tool: string, input: Record<string, unknown>): Say => {
  let used = false;
  return () => {
    if (used) return [{text: 'done'}];
    used = true;
    return [{tool, input}];
  };
};

test('a chat remembers, costs money, and its last question can be asked again or taken back', async () => {
  const {chat, done} = await talk({text: 'จำเลข 7 ไว้', say: () => [{text: 'จำแล้ว **7**'}]});
  assert.equal(done.error, '');
  assert.deepEqual(done.message!.parts, [{type: 'text', text: 'จำแล้ว **7**'}]);
  assert.equal(done.message!.cut, undefined);
  assert.equal(model.headers.at(-1)!.authorization, 'Bearer sk-secret');
  assert.ok(model.requests[0].tools.every((t: any) => ['WebFetch', 'DeferredToolPlaceholder', 'mcp__kit__web_search'].includes(t.name)));
  assert.equal(store.chat(chat)!.title, 'จำเลข 7 ไว้');

  await talk({chat, text: 'เลขอะไร', say: () => [{text: 'เลข 7'}]});
  assert.match(JSON.stringify(model.requests[0].messages), /จำแล้ว/);
  assert.equal(chats.open(chat).messages.length, 4);
  assert.ok(chats.open(chat).messages[3].cost! > 0);
  assert.ok(store.spent()[''].month > 0);

  await talk({chat, say: () => [{text: 'เจ็ด'}], again: true});
  assert.doesNotMatch(JSON.stringify(model.requests[0].messages), /เลข 7"/);
  const {messages} = chats.open(chat);
  assert.deepEqual(messages.map(m => m.text ?? m.parts![0].text), ['จำเลข 7 ไว้', 'จำแล้ว **7**', 'เลขอะไร', 'เจ็ด']);

  await chats.get(chat).rewind({turn: messages[2].turn, dry: false});
  await talk({chat, text: 'อย่างอื่น', say: () => [{text: 'ได้'}]});
  assert.doesNotMatch(JSON.stringify(model.requests[0].messages), /เลขอะไร/);
  assert.match(JSON.stringify(model.requests[0].messages), /จำแล้ว/);
  assert.deepEqual(store.search('อย่างอื่น'), [chat]);
  await chats.remove(chat);
  assert.throws(() => chats.open(chat), /ไม่พบแชตนี้/);
});

test('a chat without a project reads files, but not passwords, and changes nothing', async () => {
  const folder = project('reads');
  fs.writeFileSync(path.join(folder, '.env'), 'PASSWORD=hunter2');
  const read = await talk({mode: 'read', say: once('Read', {file_path: path.join(folder, 'a.txt')})});
  assert.match(lastText(model.requests.at(-1)), /two/);
  assert.equal(read.parts[0].state, 'ok');
  const secret = await talk({mode: 'read', say: once('Read', {file_path: path.join(folder, '.env')})});
  assert.equal(secret.parts[0].state, 'error');
  assert.doesNotMatch(JSON.stringify(model.requests), /hunter2/);
  await talk({mode: 'read', say: once('Write', {file_path: path.join(folder, 'new.txt'), content: 'x'})});
  assert.equal(fs.existsSync(path.join(folder, 'new.txt')), false);
});

test('documents are read, the web is searched and paid, and what the model cannot open is explained', async () => {
  const folder = project('documents');
  fs.writeFileSync(path.join(folder, 'งาน.docx'), docx());
  fs.writeFileSync(path.join(folder, 'งาน.pdf'), '%PDF-1.7');
  const steps = [[{tool: 'Read', input: {file_path: path.join(folder, 'งาน.pdf')}}], [{tool: 'mcp__kit__read_document', input: {file_path: path.join(folder, 'งาน.docx')}}], [{tool: 'mcp__kit__web_search', input: {query: 'ราคาปากกา'}}], [{text: 'done'}]];
  const {parts, chat, asks} = await talk({mode: 'read', say: () => steps.shift() as any});
  const sent = JSON.stringify(model.requests.at(-1));
  assert.match(sent, /Use mcp__kit__read_document/);
  assert.match(sent, /ข้อ 1\. หนึ่ง/);
  assert.match(sent, /"type":"image"/);
  assert.match(sent, /42 บาท[\s\S]+https:\/\/shop\.example\/pen/);
  assert.deepEqual(parts.slice(1, 3).map(p => [p.tool, p.about, p.state, p.kind]), [['Read', path.join(folder, 'งาน.docx'), 'ok', 'look'], ['WebSearch', 'ราคาปากกา', 'ok', 'look']]);
  assert.equal(asks.length, 0);
  assert.ok(store.costOf(chat, chats.open(chat).messages[0].turn) > 0.005);
  assert.ok(store.costs().models.some(m => m.name.startsWith('deepseek/')));
  assert.match(JSON.stringify(model.requests[0].system), /read_document/);
  store.saveSettings({webSearch: false});
  await talk({mode: 'chat', say: () => [{text: 'ok'}]});
  assert.ok(!JSON.stringify(model.requests[0].tools).includes('web_search'));
  store.saveSettings({webSearch: true});
});

test('MCP servers: kept encrypted, checked, asked about before they change something, and switched off', async () => {
  const mcpOff = Object.keys(claudeServers()); // those of the person stay out of the tests
  store.saveSettings({mcpOff});
  const server = path.join(import.meta.dirname, 'mcpserver.mjs');
  await servers.save({was: '', name: 'notes', type: 'command', what: `node "${server}"`, secrets: 'TOKEN=abc'});
  await assert.rejects(servers.save({was: '', name: 'notes', type: 'command', what: 'x', secrets: ''}), /มีเซิร์ฟเวอร์ชื่อนี้แล้ว/);
  await assert.rejects(servers.save({was: '', name: 'web', type: 'http', what: 'example.com', secrets: ''}), /https/);
  const shown = servers.list().find(s => s.name === 'notes')!;
  assert.deepEqual([shown.secrets, shown.from, shown.on], [`TOKEN=${KEPT}`, 'kit', true]);
  await servers.save({...shown, was: 'notes'});
  assert.equal(JSON.parse(secret).notes.env.TOKEN, 'abc');
  const [state] = (await chats.checkServers()).filter(s => s.name === 'notes');
  assert.deepEqual([state.state, state.tools.map(t => [t.name, t.reads])], ['connected', [['look', true], ['write', false]]]);

  const steps = (): Say => {
    const list = [[{tool: 'ToolSearch', input: {query: 'select:mcp__notes__look,mcp__notes__write'}}], [{tool: 'mcp__notes__look', input: {}}], [{tool: 'mcp__notes__write', input: {text: 'x'}}], [{text: 'done'}]];
    return () => list.shift() as any;
  };
  const asked = await talk({mode: 'read', say: steps(), reply: () => ({allow: false})});
  assert.deepEqual(asked.asks.length, 1);
  assert.match(JSON.stringify(model.requests.at(-1)), /looked with abc/);
  assert.doesNotMatch(JSON.stringify(model.requests.at(-1)), /written/);
  store.saveSettings({mcpTrust: ['notes']});
  const trusted = await talk({mode: 'read', say: steps()});
  assert.equal(trusted.asks.length, 0);
  assert.match(JSON.stringify(model.requests.at(-1)), /written/);
  store.saveSettings({mcpOff: [...mcpOff, 'notes']});
  assert.deepEqual(servers.configs(), {});
  await servers.remove('notes');
  assert.deepEqual(words(`npx -y "a b" --x='c d' e`), ['npx', '-y', 'a b', '--x=c d', 'e']);
});

test('a project: edits are made, shown as a diff and can be taken back', async () => {
  const folder = project('edits');
  const file = path.join(folder, 'a.txt');
  let step = 0;
  const {chat, parts, done} = await talk({project: folder, mode: 'acceptEdits', say: () => [
    [{tool: 'Read', input: {file_path: file}}], [{tool: 'Edit', input: {file_path: file, old_string: 'two', new_string: 'three'}}], [{text: 'done'}]
  ][step++] as ReturnType<Say> & any});
  assert.equal(done.error, '');
  assert.equal(fs.readFileSync(file, 'utf8'), 'one\nthree\n');
  const edit = parts.find(p => p.kind === 'edit')!;
  assert.equal(edit.about, 'a.txt');
  assert.ok(edit.diff!.includes('-two') && edit.diff!.includes('+three'));
  const {turn} = chats.open(chat).messages[0];
  assert.deepEqual((await chats.get(chat).rewind({turn, dry: true})).files, ['a.txt']);
  await chats.get(chat).rewind({turn, dry: false});
  assert.equal(fs.readFileSync(file, 'utf8'), 'one\ntwo\n');
  assert.equal(store.chat(chat), null);
});

test('a project: asking before edits, saying no with a reason, and commands', async () => {
  const folder = project('asks', 'default');
  const write = {file_path: path.join(folder, 'b.txt'), content: 'b'};
  const no = await talk({project: folder, mode: 'default', say: once('Write', write), reply: () => ({allow: false, reason: 'call it c.txt'})});
  assert.equal(no.asks[0].kind, 'edit');
  assert.equal(no.parts[0].state, 'denied');
  assert.match(lastText(model.requests.at(-1)), /call it c\.txt/);
  assert.equal(fs.existsSync(write.file_path), false);

  const yes = await talk({project: folder, mode: 'default', say: once('Write', write), reply: () => ({allow: true, always: true})});
  assert.equal(yes.asks[0].always!.type, 'edits');
  assert.equal(fs.readFileSync(write.file_path, 'utf8'), 'b');
  assert.equal(store.chat(yes.chat)!.mode, 'acceptEdits');

  const push = await talk({project: folder, mode: 'acceptEdits', say: once('Bash', {command: 'git push', description: 'Push'}), reply: () => ({allow: false})});
  assert.equal(push.asks[0].kind, 'run');
  const key = await talk({project: folder, mode: 'acceptEdits', say: once('Bash', {command: 'env', description: 'Show the environment'})});
  const odd = await talk({project: folder, mode: 'default', say: once('Bash', {command: `php -r '$rows = [["price" => 50], ["price" => 30]]; echo count($rows);' > /dev/null; touch made.txt`, description: 'Hard to read'})});
  if (chats.sandbox) {
    assert.deepEqual([key.asks.length, odd.asks.length], [0, 0]);
    assert.equal(fs.existsSync(path.join(folder, 'made.txt')), false); // while edits are asked about, commands change nothing there
  }
  assert.doesNotMatch(JSON.stringify(key), /sk-secret/);
});

test('a project: it asks back, and a plan is approved before anything changes', async () => {
  const folder = project('plans', 'plan');
  const question = {question: 'Which color?', header: 'Color', multiSelect: false, options: [{label: 'Red', description: 'r'}, {label: 'Blue', description: 'b'}]};
  const asked = await talk({project: folder, mode: 'default', say: once('AskUserQuestion', {questions: [question]}), reply: () => ({allow: true, answers: {'Which color?': 'Blue'}})});
  assert.equal(asked.asks[0].questions![0].options!.length, 2);
  assert.deepEqual(asked.parts[0].answers, [['Which color?', 'Blue']]);
  assert.match(lastText(model.requests.at(-1)), /Blue/);

  const file = path.join(folder, 'planned.txt');
  const notes = (request: any) => /[^\s"\\`]+\/claude\/plans\/[\w-]+\.md/.exec(JSON.stringify(request))![0]; // where Claude Code wants the plan
  const steps: Say[] = [
    request => [{tool: 'Write', input: {file_path: notes(request), content: '# Write the file'}}],
    () => [{tool: 'ExitPlanMode', input: {}}],
    () => [{tool: 'Write', input: {file_path: file, content: 'x'}}],
    () => [{text: 'done'}]
  ];
  const plan = await talk({project: folder, mode: 'plan', say: request => steps.shift()!(request), reply: ask => {
    assert.equal(fs.existsSync(file), false);
    return {allow: true, edits: ask.kind === 'plan'};
  }});
  assert.deepEqual(plan.asks.map(a => a.kind), ['plan']);
  assert.equal(plan.parts[0].plan, '# Write the file');
  assert.equal(fs.readFileSync(file, 'utf8'), 'x');
  assert.equal(store.chat(plan.chat)!.mode, 'acceptEdits');
});

test('stop, an error of the provider, and a folder that is no project', async () => {
  let stopped = false;
  const long = await talk({say: () => [{text: 'word '.repeat(2000)}], live: chat => {
    if (!stopped && chats.open(chat).live?.parts[0]?.text) {
      stopped = true;
      void chats.get(chat).stop();
    }
  }});
  assert.equal(long.done.message!.cut, true);
  assert.equal(long.done.error, '');
  assert.ok(long.parts[0].text!.length < 9000);

  const broken = await talk({say: () => ({status: 400, error: 'no such model'})});
  assert.equal(broken.done.message, null);
  assert.match(broken.done.error, /no such model/);
  assert.equal(chats.open(broken.chat).messages.length, 1);
  assert.throws(() => chats.send({chat: randomUUID(), turn: randomUUID(), text: 'x', files: [], project: '/nowhere', mode: 'default', model: 'm'}), /ไม่ได้อยู่ในรายการ/);
});

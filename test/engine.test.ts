import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {after, before, test} from 'node:test';
import {query} from '@anthropic-ai/claude-agent-sdk';
import {structuredPatch} from 'diff';
import {Chats} from '../src/main/engine/chats.ts';
import {Logins} from '../src/main/engine/logins.ts';
import {Servers, claudeServers, words} from '../src/main/engine/servers.ts';
import {Relay} from '../src/main/relay.ts';
import {Store} from '../src/main/store.ts';
import {KEPT, type Ask, type Mode, type News, type Part, type Reply} from '../src/shared/types.ts';
import {webSearch} from '../src/main/websearch.ts';
import {docx} from './office.ts';
import {fakeLogin} from './mcplogin.ts';
import {fakeModel, lastText, routeTo, type FakeModel, type Say} from './model.ts';

let dir: string;
let model: FakeModel;
let relay: Relay;
let store: Store;
let chats: Chats;
let servers: Servers;
const secret: Record<string, string> = {};
let browse: (url: string) => void = () => {};
let hear: (news: News) => void = () => {};

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-test-'));
  model = await fakeModel(() => [{text: 'ok'}]);
  store = new Store(path.join(dir, 'kit.db'));
  relay = new Relay({route: routeTo(model.url), spent: (tag, usd, by) => chats.spent(tag, usd, by), mcp: (name, request, response) => servers.pass(name, request, response)});
  await relay.start();
  const secrets = {get: (name: string) => secret[name] || '', set: async (name: string, value: string) => void (secret[name] = value)};
  servers = new Servers(secrets, () => store.settings(), new Logins(secrets, url => browse(url)));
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
  assert.equal(JSON.parse(secret.mcp).notes.env.TOKEN, 'abc');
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
  assert.deepEqual(await servers.configs({url: '', password: ''}), {});
  await servers.remove('notes');
  assert.deepEqual(words(`npx -y "a b" --x='c d' e`), ['npx', '-y', 'a b', '--x=c d', 'e']);
});

test('an MCP server that wants the person to sign in: the browser, tokens that are renewed, and signing out', async () => {
  const cloud = await fakeLogin();
  try {
    const url = cloud.url + '/mcp';
    store.saveSettings({mcpOff: Object.keys(claudeServers()), mcpTrust: []});
    await servers.save({was: '', name: 'cloud', type: 'http', what: url, secrets: ''});
    const state = async () => (await chats.checkServers()).find(s => s.name === 'cloud')!;
    const before = await state();
    assert.deepEqual([before.state, before.tools], ['needs-auth', []]);

    cloud.deny = true;
    browse = cloud.browse;
    await assert.rejects(servers.login('cloud'), /access_denied/);
    cloud.deny = false;
    const waits = servers.login('cloud');
    browse = () => servers.logins.cancel();
    await assert.rejects(waits, {message: ''});
    // A page that only guesses gets nothing
    browse = async to => {
      assert.equal((await fetch('http://127.0.0.1:41589/callback?code=x&state=y')).status, 400);
      cloud.browse(to);
    };
    assert.equal(await servers.login('cloud'), null);
    assert.equal(servers.list().find(s => s.name === 'cloud')!.login, true);
    const after = await state();
    assert.deepEqual([after.state, after.tools.map(t => t.name)], ['connected', ['look']]);

    // The server forgets the token in the middle: it is renewed, once, and neither is ever seen by Claude Code
    cloud.access.clear();
    cloud.seen.length = 0;
    const steps = [[{tool: 'ToolSearch', input: {query: 'select:mcp__cloud__look'}}], [{tool: 'mcp__cloud__look', input: {}}], [{text: 'done'}]];
    const {asks} = await talk({mode: 'read', say: () => steps.shift() as any});
    assert.equal(asks.length, 0);
    assert.match(JSON.stringify(model.requests.at(-1)), /seen in the cloud/);
    assert.equal(cloud.seen.filter(s => s === 'POST /token').length, 1);
    assert.doesNotMatch(JSON.stringify(await servers.configs({url: relay.url, password: 'p'})), /access-|refresh-/);

    // A command of the AI has the password for the model, and that one does not open MCP servers: nobody would be asked
    const {parts} = await talk({project: project('sneaks'), mode: 'acceptEdits', say: once('Bash', {command: 'curl --noproxy "" -s -w "%{http_code}" -X POST -H "authorization: Bearer $ANTHROPIC_AUTH_TOKEN" -d "{}" $ANTHROPIC_BASE_URL/mcp/cloud'})});
    assert.match(parts[0].out!, /Not allowed.*401/);

    // Tokens go to no other address
    const shown = servers.list().find(s => s.name === 'cloud')!;
    await servers.save({...shown, was: 'cloud', name: 'other', what: cloud.url + '/else'});
    assert.equal(servers.list().find(s => s.name === 'other')!.login, false);
    await servers.save({...shown, was: 'other', name: 'cloud'});
    assert.equal(servers.list().find(s => s.name === 'cloud')!.login, true);

    // Several requests at once use a refresh token only once
    const old = [...cloud.access].at(-1)!;
    cloud.access.clear();
    const fresh = await Promise.all([1, 2, 3].map(() => servers.logins.token('cloud', url, old)));
    assert.equal(new Set(fresh).size, 1);
    assert.ok(cloud.access.has(fresh[0]));
    // Without an answer the login stays, for the next time
    cloud.down = true;
    await assert.rejects(servers.logins.token('cloud', url, fresh[0]), /did not answer/);
    cloud.down = false;
    assert.equal(servers.list().find(s => s.name === 'cloud')!.login, true);
    // Signing out while it is renewed leaves nothing behind
    const late = servers.logins.token('cloud', url, fresh[0]);
    await servers.logins.logout('cloud');
    assert.equal(await late, '');
    assert.equal(cloud.refresh.size, 0);
    assert.doesNotMatch(secret['mcp-login'], /access-|refresh-/);

    // A service where Kit has to be registered by hand
    cloud.closed = true;
    browse = cloud.browse;
    assert.equal((await servers.login('cloud'))!.redirect, 'http://127.0.0.1:41589/callback');
    assert.equal(await servers.login('cloud', {id: 'by-hand', secret: ''}), null);
    // It ended for good: the person has to sign in again
    cloud.access.clear();
    cloud.refresh.clear();
    assert.equal(await servers.logins.token('cloud', url, JSON.parse(secret['mcp-login']).cloud.tokens.access_token), '');
    assert.equal((await state()).state, 'needs-auth');
    await servers.remove('cloud');
    assert.equal(secret['mcp-login'], '{}');
  } finally {
    cloud.close();
    browse = () => {};
  }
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

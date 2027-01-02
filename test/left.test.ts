/** Programs that a command has left running: they are seen, they can be ended, and nobody else's are */
import './kit.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import {beforeEach, test} from 'node:test';
import {LeftPrograms} from '../src/main/engine/left.ts';
import {KitEngine} from '../src/main/engine/kit/engine.ts';
import {BASH} from '../src/main/engine/kit/shells.ts';
import {slashes} from '../src/main/engine/kit/rules.ts';
import {alive, chats, dir, play, project, started, store, talk, told, until, use} from './chats.ts';
import {WINDOWS} from './model.ts';

beforeEach(() => void Object.assign(chats, {sandbox: false}));

const leave = (name: string, command: string, tool = 'Bash') => talk({project: project(name), say: play([use(tool, {command, description: 'x'})])});
const idsIn = (programs: string): number[] => [...programs.matchAll(/\((\d+)\)/g)].map(([, pid]) => Number(pid));

test('a program in the background is shown, the AI hears of it, and it ends when the person says so', async () => {
  const {chat} = await leave('server', 'sleep 44 & echo up');
  const [left, ...more] = chats.left.shown;
  assert.equal(more.length, 0);
  assert.equal(left.chat, chat);
  assert.equal(left.command, 'sleep 44 & echo up');
  assert.match(told(0), /^up\n\[Still running in the background: .*sleep \(\d+\)\. What it prints goes to .+\.txt\. The user sees this/);
  const [pid] = started('sleep 44');
  assert.ok(idsIn(left.programs).includes(pid), left.programs);
  await chats.left.end(left.id);
  assert.deepEqual(chats.left.shown, []);
  assert.deepEqual(alive([pid]), []);
  await chats.left.end(left.id); // a second click
});

test('also a program that is none of bash, and all that it has started', async () => {
  const script = "const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio: 'ignore'}); require('fs').writeFileSync('child', String(c.pid)); setInterval(() => {}, 1000)";
  const {chat} = await leave('native', `"${slashes(process.execPath)}" -e "${script}" > out.txt 2>&1 & sleep 2; cat child`);
  const child = Number(/^\d+/.exec(told(0))![0]);
  const [left] = chats.left.shown;
  assert.ok(left && left.chat === chat, 'it is seen');
  assert.deepEqual(alive([child]), [child]);
  await chats.left.end(left.id);
  const still = alive([child, ...idsIn(left.programs)]);
  still.forEach(pid => process.kill(pid, 'SIGKILL'));
  assert.deepEqual(still, []);
});

test('a server that prints goes on after the answer, and the AI can read what it says', async () => {
  const {chat} = await leave('prints', `"${slashes(process.execPath)}" -e "let n = 0; setInterval(() => console.log('line ' + ++n), 200)" & sleep 1; echo up`);
  const [left] = chats.left.shown;
  assert.match(told(0), /line 1[\s\S]*up/);
  const log = /What it prints goes to (.+?\.txt)\./.exec(told(0))?.[1] || '';
  await new Promise(resolve => setTimeout(resolve, 2500)); // the engine is gone by now
  const going = alive(idsIn(left.programs)).length;
  await chats.left.endOf(chat);
  assert.ok(going, 'it goes on');
  const lines = fs.readFileSync(log, 'utf8').split('\n').length;
  fs.rmSync(log);
  assert.ok(lines > 10, String(lines));
});

test('it is no longer shown when it has ended by itself, and a deleted chat leaves nothing running', async () => {
  await leave('short', 'sleep 3 & echo up');
  assert.equal(chats.left.shown.length, 1);
  assert.ok(await until(() => !chats.left.shown.length, 15000));
  assert.equal(store.get('left'), '[]');

  const {chat} = await leave('gone', 'sleep 45 & echo up');
  const pids = started('sleep 45');
  assert.equal(pids.length, 1);
  await chats.remove(chat);
  assert.deepEqual(chats.left.shown, []);
  assert.deepEqual(alive(pids), []);
});

test('a project that leaves the list leaves nothing running, and its chats stay', async () => {
  const {chat} = await leave('away', 'sleep 52 & echo up');
  const pids = started('sleep 52');
  assert.equal(pids.length, 1);
  await chats.removeProject(chats.get(chat).row.project);
  assert.deepEqual(chats.left.shown.filter(l => l.chat === chat), []);
  assert.deepEqual(alive(pids), []);
  assert.ok(chats.list().some(c => c.id === chat));
});

test('Kit finds it again when it starts, but takes no other program for it that has the same id now', async () => {
  const engines = {claude: chats.o.engines.claude, kit: new KitEngine({home: dir})};
  await leave('again', 'sleep 46 & echo up');
  const [pid] = started('sleep 46');
  const next = new LeftPrograms(store, engines, () => {});
  await new Promise(resolve => setTimeout(resolve, 1500));
  assert.equal(next.shown.length, 1);
  await next.end(next.shown[0].id);
  next.close();
  assert.deepEqual(alive([pid]), []);
  await until(() => !chats.left.shown.length, 10000);

  const other = spawn(BASH, ['-c', 'sleep 47'], {stdio: 'ignore'});
  await until(() => !!started('sleep 47').length, 5000);
  store.set('left', JSON.stringify([{id: 'x', chat: 'y', engine: 'kit', command: 'old', group: other.pid, programs: [{pid: other.pid, name: 'sleep', since: Date.now() - 3_600_000}]}]));
  const later = new LeftPrograms(store, engines, () => {});
  await later.end('x');
  assert.deepEqual(later.shown, []);
  later.close();
  assert.deepEqual(alive([other.pid!]), [other.pid]);
  for (const pid of [...started('sleep 47'), other.pid!]) if (alive([pid]).length) process.kill(pid, 'SIGKILL');
});

test('in the sandbox it ends with the command', {skip: process.platform !== 'linux'}, async () => {
  Object.assign(chats, {sandbox: true});
  await leave('held', 'sleep 48 & echo up');
  assert.doesNotMatch(told(0), /Still running/);
  assert.deepEqual(chats.left.shown, []);
  assert.deepEqual(started('sleep 48'), []);
});

test('PowerShell: what goes wrong is told in words', {skip: !WINDOWS}, async () => {
  await leave('errors', "Write-Error 'it is broken'; Get-Item not-here; 'a \"quoted\" word'; 'up'", 'PowerShell');
  assert.match(told(0).replace(/\s+/g, ''), /itisbroken.*not-here/); // it breaks its lines where a window would end
  assert.match(told(0), /^a "quoted" word\r?\nup\r?$/m);
  assert.doesNotMatch(told(0), /CLIXML|<Objs/);
});

test('PowerShell: what it has started for itself', {skip: !WINDOWS}, async () => {
  await leave('power', "Start-Process powershell.exe -WindowStyle Hidden -ArgumentList '-NoProfile','-Command','Start-Sleep 49'; 'up'", 'PowerShell');
  assert.match(told(0), /^up\s+\[Still running in the background: powershell \(\d+\)/);
  const [left] = chats.left.shown;
  const pids = idsIn(left.programs);
  assert.deepEqual(alive(pids), pids);
  await chats.left.end(left.id);
  assert.deepEqual(alive(pids), []);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {after, before, test} from 'node:test';
import type {News} from '../src/shared/types.ts';
import {Terminals} from '../src/main/terminals.ts';
import {Git} from '../src/main/git.ts';
import {Workspace} from '../src/main/workspace.ts';
import {away, temporary, WINDOWS} from './model.ts';

const repo = new Git(process.env.PATH!, async file => fs.rmSync(file));
const work = new Workspace(repo);
let dir: string;
let shop: string;
const ODD = WINDOWS ? 'b [x].txt' : 'b [x]*.txt'; // characters that mean something to git
const git = (...args: string[]): string => execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {encoding: 'utf8'});
const put = (file: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(shop, file)), {recursive: true});
  fs.writeFileSync(path.join(shop, file), text);
};

before(() => {
  dir = temporary('kit-work-');
  shop = path.join(dir, 'shop'); // in a repository, not the whole of it
  put('cart.php', 'one\ntwo\n');
  put('ภาพ/สินค้า 1.txt', 'x\n');
});
after(() => {
  away(dir);
  if (WINDOWS) setTimeout(() => process.exit(), 2000).unref(); // a terminal that has ended keeps the program there; Kit itself quits
});

test('files are listed, found, read and written, but none outside the project', async () => {
  fs.mkdirSync(path.join(shop, 'node_modules/lib'), {recursive: true});
  fs.writeFileSync(path.join(shop, 'node_modules/lib/cart.js'), '');
  assert.deepEqual(work.list(shop, '').map(e => e.name), ['node_modules', 'ภาพ', 'cart.php']);
  assert.deepEqual(work.list(shop, 'ภาพ'), [{name: 'สินค้า 1.txt', folder: false}]);
  assert.deepEqual(await work.find(shop, 'CART'), ['cart.php']);
  assert.deepEqual(await work.find(shop, 'ภาพ txt'), ['ภาพ/สินค้า 1.txt']);

  const {text, seen} = work.read(shop, 'cart.php');
  assert.equal(text, 'one\ntwo\n');
  const next = work.write(shop, 'cart.php', 'one\r\nthree\n', seen);
  assert.equal(work.read(shop, 'cart.php').seen, next);
  assert.equal(work.write(shop, 'cart.php', 'mine', seen), null, 'it was changed meanwhile');
  assert.equal(work.read(shop, 'cart.php').text, 'one\r\nthree\n');
  assert.equal(work.write(shop, 'cart.php', 'x', ''), null, 'a new file does not replace one');
  assert.ok(work.write(shop, 'cart.php', 'one\ntwo\n', null));
  assert.ok(work.write(shop, 'new/deep/file.js', '', ''));

  fs.writeFileSync(path.join(dir, 'other.txt'), 'other');
  fs.symlinkSync(path.join(dir, 'other.txt'), path.join(shop, 'link.txt'));
  for (const file of ['../other.txt', 'link.txt']) {
    assert.throws(() => work.read(shop, file), /นอกโฟลเดอร์/);
    assert.throws(() => work.write(shop, file, 'x', null), /นอกโฟลเดอร์/);
  }
  fs.unlinkSync(path.join(shop, 'link.txt'));
  put('photo.bin', 'a\0b');
  assert.throws(() => work.read(shop, 'photo.bin'), /UTF-8/);
  fs.unlinkSync(path.join(shop, 'photo.bin'));
  assert.throws(() => work.write(shop, 'ภาพ', 'x', null), /โฟลเดอร์/);
});

test('git: what has changed, the difference, and a commit of only the chosen files', async () => {
  assert.equal(await repo.state(shop), null);
  git('init', '-q', '-b', 'main');
  for (const [name, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['core.hooksPath', path.join(dir, 'hooks')]]) git('config', name, value);
  fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n');
  const first = (await repo.state(shop))!;
  assert.deepEqual([first.branch, first.log], ['main', []]);
  assert.deepEqual(first.changed.map(c => c.path).sort(), ['cart.php', 'new/deep/file.js', 'ภาพ/สินค้า 1.txt'].sort(), 'without what is outside or ignored');
  assert.deepEqual(await repo.diff(shop, {file: 'cart.php'}), ['@@ -0,0 +1,2 @@', '+one', '+two']);
  await repo.commit(shop, first.changed.map(c => c.path), 'แรก "สุด"\n\nmore');

  put('cart.php', 'one\n2\n');
  put(ODD, 'b\n');
  put('b [x]y.txt', 'b\n');
  fs.unlinkSync(path.join(shop, 'ภาพ/สินค้า 1.txt'));
  const now = (await repo.state(shop))!;
  assert.deepEqual(now.changed.map(c => `${c.what} ${c.path}`).sort(), ['changed cart.php', 'deleted ภาพ/สินค้า 1.txt', 'new ' + ODD, 'new b [x]y.txt'].sort());
  assert.equal(now.log[0].title, 'แรก "สุด"');
  assert.deepEqual(await repo.diff(shop, {file: 'cart.php'}), ['@@ -1,2 +1,2 @@', ' one', '-two', '+2']);

  git('add', 'shop/cart.php'); // staged by the person, but not chosen
  const id = await repo.commit(shop, [ODD, 'ภาพ/สินค้า 1.txt'], 'two files');
  assert.deepEqual((await repo.state(shop))!.changed.map(c => c.path).sort(), ['b [x]y.txt', 'cart.php']);
  const shown = await repo.diff(shop, {commit: id});
  assert.deepEqual(shown.filter(l => /^@@ shop/.test(l)).length, 2);
  assert.ok(shown.includes('+b') && !shown.some(l => l.startsWith('+++')));

  fs.writeFileSync(path.join(dir, 'outside.txt'), 'x');
  await repo.work(shop, {do: 'stash'});
  assert.deepEqual((await repo.state(shop))!.changed, []);
  assert.ok(fs.existsSync(path.join(dir, 'outside.txt')), 'what is not of the project stays');
  await repo.work(shop, {do: 'unstash', id: 'stash@{0}'});
  assert.deepEqual((await repo.state(shop))!.changed.map(c => c.path).sort(), ['b [x]y.txt', 'cart.php']);

  fs.mkdirSync(path.join(dir, 'hooks'));
  fs.writeFileSync(path.join(dir, 'hooks/pre-commit'), '#!/bin/sh\necho "the hook says no" >&2\nexit 1\n', {mode: 0o755});
  await assert.rejects(repo.commit(shop, ['cart.php'], 'x'), /the hook says no/);
  await assert.rejects(repo.commit(shop, ['../.gitignore'], 'x'), /นอกโฟลเดอร์/);
  await assert.rejects(repo.diff(shop, {commit: '--output=x'}), /ไม่พบ commit/);
});

test('a terminal runs in the folder of the project, waits for the window, and ends', {skip: WINDOWS && 'the shell is another one'}, async () => {
  let out = '';
  let size = 0;
  let ended = '';
  const terminals = new Terminals({PATH: process.env.PATH!, tell: (news: News) => {
    if (news.type === 'terminal') {
      out = (out + news.data).slice(-20000);
      size += news.data.length;
    } else if (news.type === 'terminalEnd') ended = news.project;
  }});
  const until = async (ready: () => unknown, what: string): Promise<void> => {
    for (let i = 0; i < 200 && !ready(); i++) await new Promise(r => setTimeout(r, 25));
    assert.ok(ready(), what);
  };
  terminals.open(shop, 80, 24);
  terminals.type(shop, 'echo "at $PWD $((6*7))"; stty size\r');
  await until(() => out.includes(`at ${shop} 42`) && out.includes('24 80'), 'it answers');
  terminals.open(shop, 100, 30);
  terminals.type(shop, 'stty size; sleep 30\r');
  await until(() => out.includes('30 100') && terminals.busy(shop) === 'sleep', 'it has the new size, and says what runs');
  assert.deepEqual(terminals.running, ['sleep']);
  terminals.type(shop, '\x03');
  await until(() => !terminals.busy(shop), 'Ctrl+C');

  terminals.shown(shop, size);
  size = 0;
  terminals.type(shop, 'yes | head -c 3000000; echo; echo the-end\r');
  await until(() => size > 400_000, 'much output');
  await new Promise(r => setTimeout(r, 300));
  assert.ok(size < 1_000_000 && !out.includes('\nthe-end'), 'it waits for the window');
  const reading = setInterval(() => terminals.shown(shop, 500_000), 5);
  await until(() => /\nthe-end/.test(out), 'it goes on');
  clearInterval(reading);
  terminals.type(shop, 'exit\r');
  await until(() => ended === shop, 'it ends');
  terminals.close();
});

test('a terminal on Windows', {skip: !WINDOWS}, async () => {
  let out = '';
  let ended = '';
  const terminals = new Terminals({PATH: process.env.PATH!, tell: (news: News) => {
    if (news.type === 'terminal') out += news.data;
    else if (news.type === 'terminalEnd') ended = news.project;
  }});
  const until = async (ready: () => unknown, what: string): Promise<void> => {
    for (let i = 0; i < 600 && !ready(); i++) await new Promise(r => setTimeout(r, 25));
    assert.ok(ready(), `${what}: ${out}`);
  };
  terminals.open(shop, 200, 24);
  terminals.type(shop, 'echo "at $PWD $(6*7)"\r');
  await until(() => out.includes(`at ${shop} 42`), 'it answers');
  terminals.type(shop, 'exit\r');
  await until(() => ended === shop, 'it ends');
  terminals.close();
});

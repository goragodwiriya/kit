import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {after, before, test} from 'node:test';
import {Git} from '../src/main/git.ts';
import type {GitWork} from '../src/shared/types.ts';
import {away, temporary, WINDOWS} from './model.ts';

const gone: string[] = [];
const git = new Git(process.env.PATH!, async file => {
  gone.push(path.basename(file));
  fs.rmSync(file);
});
let dir: string;
/** Two people with a copy each, and the server between them */
let mine: string;
let other: string;
let server: string;
const at = (folder: string, ...args: string[]): string => execFileSync('git', ['-C', folder, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
const put = (folder: string, file: string, text: string): void => fs.writeFileSync(path.join(folder, file), text);
const read = (folder: string, file: string): string => fs.readFileSync(path.join(folder, file), 'utf8').replaceAll('\r\n', '\n');
const known = (folder: string): void => {
  for (const [name, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['core.hooksPath', path.join(dir, 'hooks')], ['core.autocrlf', 'false']]) at(folder, 'config', name, value);
};
const work = (w: GitWork, folder = mine): Promise<string> => git.work(folder, w);
const all = async (folder: string, message: string): Promise<string> => git.commit(folder, (await git.state(folder))!.changed.map(c => c.path), message);

before(() => {
  dir = temporary('kit-git-');
  [mine, other, server] = ['mine', 'other', 'server.git'].map(name => path.join(dir, name));
  fs.mkdirSync(mine);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', server]);
});
after(() => away(dir));

test('a folder begins to use git, is connected to a server and pushed there for the first time', async () => {
  put(mine, 'menu.txt', 'one\ntwo\nthree\n');
  put(mine, '.env', 'PASSWORD=x\n');
  await work({do: 'init'});
  known(mine);
  if (at(mine, 'branch', '--show-current') !== 'main') at(mine, 'branch', '-m', 'main');
  assert.deepEqual((await git.state(mine))!.changed.map(c => c.path), ['.gitignore', 'menu.txt'], 'the file with passwords stays out');
  await assert.rejects(work({do: 'push'}), /ยังไม่มี commit/);
  await all(mine, 'first');
  await assert.rejects(work({do: 'push'}), /ยังไม่ได้ต่อ/);
  await assert.rejects(work({do: 'remote', url: '--upload-pack=x'}), /ที่อยู่ไม่ถูกต้อง/);
  await assert.rejects(work({do: 'remote', url: path.join(dir, 'nothing.git')}));
  assert.deepEqual((await git.state(mine))!.remotes, [], 'a wrong address is not kept');
  await work({do: 'remote', url: server});
  const before = (await git.state(mine))!;
  assert.deepEqual([before.remotes, before.upstream, before.log[0].out], [['origin'], '', true]);
  assert.match(await work({do: 'push'}), /origin\/main/);
  const now = (await git.state(mine))!;
  assert.deepEqual([now.upstream, now.ahead, now.log[0].out], ['origin/main', 0, false]);
  execFileSync('git', ['clone', '-q', server, other]);
  known(other);
});

test('push says what to do when the server is ahead, pull brings the commits in', async () => {
  put(other, 'news.txt', 'x\n');
  await all(other, 'news');
  await work({do: 'push'}, other);
  put(mine, 'mine.txt', 'x\n');
  await all(mine, 'mine');
  await assert.rejects(work({do: 'push'}), /กด Pull ก่อน[\s\S]*rejected/);
  assert.match(await work({do: 'fetch'}), /1 commit/);
  const behind = (await git.state(mine))!;
  assert.deepEqual([behind.ahead, behind.behind], [1, 1]);
  assert.match(await work({do: 'pull'}), /2 commit/); // theirs, and the one that joins them
  assert.ok(fs.existsSync(path.join(mine, 'news.txt')));
  await work({do: 'push'});
  assert.match(await work({do: 'pull'}), /ไม่มีอะไรใหม่/);
  assert.match(await work({do: 'pull'}, other), /2 commit/);
});

test('both changed the same line: it is told, can be given up, and finished when no mark is left', async () => {
  put(other, 'menu.txt', 'one\nTHEIRS\nthree\n');
  await all(other, 'theirs');
  await work({do: 'push'}, other);
  put(mine, 'menu.txt', 'one\nMINE\nthree\n');
  await all(mine, 'mine too');
  await assert.rejects(work({do: 'pull'}), /ตรงที่เดียวกัน[\s\S]*CONFLICT/);
  const met = (await git.state(mine))!;
  assert.deepEqual([met.doing, met.changed[0]], ['merge', {path: 'menu.txt', what: 'conflict'}]);
  await work({do: 'abort'});
  assert.equal(read(mine, 'menu.txt'), 'one\nMINE\nthree\n');
  assert.equal((await git.state(mine))!.doing, '');
  await assert.rejects(work({do: 'pull'}), /CONFLICT/);
  await assert.rejects(work({do: 'continue'}), /menu\.txt ยังมีเครื่องหมาย/);
  put(mine, 'menu.txt', 'one\nBOTH\nthree\n');
  await work({do: 'continue'});
  const done = (await git.state(mine))!;
  assert.deepEqual([done.doing, done.changed, done.behind], ['', [], 0]);
  await work({do: 'push'});
});

test('branches are made, switched, brought in, and taken from the server', async () => {
  await assert.rejects(work({do: 'switch', branch: 'new menu', isNew: true}), /ชื่อ branch/);
  await work({do: 'switch', branch: 'new-menu', isNew: true});
  put(mine, 'menu.txt', 'new\n');
  await all(mine, 'new menu');
  assert.match(await work({do: 'push'}), /origin\/new-menu/);
  await work({do: 'switch', branch: 'main'});
  assert.match(read(mine, 'menu.txt'), /BOTH/);
  put(mine, 'menu.txt', 'not committed\n');
  await assert.rejects(work({do: 'switch', branch: 'new-menu'}), /จะถูกทับ/);
  await work({do: 'discard', files: ['menu.txt']});
  await assert.rejects(work({do: 'switch', branch: '--detach'}), /ไม่พบ branch/);
  await work({do: 'merge', branch: 'new-menu'});
  assert.equal(read(mine, 'menu.txt'), 'new\n');

  await work({do: 'fetch'}, other);
  const list = await git.branches(other);
  assert.deepEqual(list.map(b => [b.remote, b.name, b.now]), [['', 'main', true], ['origin', 'new-menu', false]]);
  await work({do: 'switch', branch: 'origin/new-menu'}, other);
  assert.deepEqual([(await git.state(other))!.branch, (await git.state(other))!.upstream], ['new-menu', 'origin/new-menu']);
});

test('changes are put aside and come back; others are thrown away; the last commit is undone until it was pushed', async () => {
  await work({do: 'push'});
  put(mine, 'menu.txt', 'later\n');
  put(mine, 'fresh.txt', 'x\n');
  await work({do: 'stash'});
  const calm = (await git.state(mine))!;
  assert.deepEqual([calm.changed, calm.stashes.length], [[], 1]);
  assert.ok(!fs.existsSync(path.join(mine, 'fresh.txt')));
  await assert.rejects(work({do: 'unstash', id: '--index'}), /ไม่พบ/);
  await work({do: 'unstash', id: calm.stashes[0].id});
  assert.equal(read(mine, 'menu.txt'), 'later\n');

  put(mine, 'keep.txt', 'x\n');
  at(mine, 'add', 'fresh.txt');
  fs.rmSync(path.join(mine, 'news.txt'));
  await assert.rejects(work({do: 'discard', files: ['../server.git/HEAD']}), /นอกโฟลเดอร์/);
  await work({do: 'discard', files: ['menu.txt', 'fresh.txt', 'news.txt']});
  assert.deepEqual((await git.state(mine))!.changed, [{path: 'keep.txt', what: 'new'}]);
  assert.deepEqual([read(mine, 'menu.txt'), gone], ['new\n', ['fresh.txt']]);

  await all(mine, 'too early\n\nwith more');
  assert.equal(await work({do: 'uncommit'}), 'too early\n\nwith more');
  assert.deepEqual((await git.state(mine))!.changed, [{path: 'keep.txt', what: 'new'}]);
  await assert.rejects(work({do: 'uncommit'}), /push ไปแล้ว/);
});

test('one command at a time, and it can be stopped', {skip: WINDOWS && 'the hook of the test is a shell script'}, async () => {
  fs.mkdirSync(path.join(dir, 'hooks'), {recursive: true});
  fs.writeFileSync(path.join(dir, 'hooks/pre-push'), '#!/bin/sh\nexec sleep 20\n', {mode: 0o755});
  await all(mine, 'slow');
  const began = Date.now();
  const pushing = work({do: 'push'}).then(() => 'pushed', (e: Error) => e.message);
  await new Promise(r => setTimeout(r, 400));
  await assert.rejects(work({do: 'fetch'}), /ยังทำคำสั่งก่อนหน้า/);
  git.stop(mine);
  assert.match(await pushing, /^หยุดแล้ว/);
  assert.ok(Date.now() - began < 5000);
  fs.rmSync(path.join(dir, 'hooks/pre-push'));
  await work({do: 'push'});
});

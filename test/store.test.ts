import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import {BEFORE, Backups} from '../src/main/backup.ts';
import {Store} from '../src/main/store.ts';
import {away, temporary} from './model.ts';

test('what was replaced or deleted is gone from the file too', t => {
  const dir = temporary('kit-store-');
  t.after(() => away(dir));
  const file = path.join(dir, 'kit.db');
  let store = new Store(file);
  store.set('key', 'plain:a-secret-key-of-someone');
  store.close();
  assert.ok(fs.readFileSync(file).includes('a-secret-key'));
  store = new Store(file);
  store.set('key', 'safe:xxxx');
  assert.equal(store.get('key'), 'safe:xxxx');
  store.close();
  assert.deepEqual(fs.readdirSync(dir), ['kit.db']);
  assert.equal(fs.readFileSync(file).includes('a-secret-key'), false);
});

test('the money of this month and its limit', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  store.addCost('a', 'b', '', 3, 'm');
  store.addCost('a', 'b', '/p', 1.5, 'm');
  store.addCost('a', 'b', '', 50, 'm', '2020-01-01T00:00:00.000Z');
  assert.equal(store.month(), 4.5);
  assert.equal(store.spentUp, '');
  store.saveSettings({limit: 4.6});
  assert.equal(store.spentUp, '');
  store.saveSettings({limit: 4.5});
  assert.match(store.spentUp, /ใช้ไป \$4\.50 ครบวงเงิน \$4\.5/);
});

test('a copy of everything but the keys, every day, and the way back', async t => {
  const dir = temporary('kit-store-');
  t.after(() => away(dir));
  const home = path.join(dir, 'home');
  const disk = path.join(dir, 'disk');
  for (const folder of ['files', 'claude/projects/-p', 'kit/kit-1']) fs.mkdirSync(path.join(home, folder), {recursive: true});
  fs.mkdirSync(disk);
  fs.writeFileSync(path.join(home, 'files/a.png'), 'picture');
  fs.writeFileSync(path.join(home, 'claude/projects/-p/s.jsonl'), 'one');
  fs.writeFileSync(path.join(home, 'kit/kit-1/chat.jsonl'), 'own');
  let store = new Store(path.join(home, 'kit.db'));
  const chat = {project: '', model: 'm', mode: 'chat' as const, updated: '2026-12-30'};
  store.saveChat({id: '1', title: 'เก่า', ...chat});
  store.set('key', 'plain:sk-or-secret');
  store.set('secret:mcp', 'plain:mcp-secret');
  const backups = new Backups(home, store, () => {});
  assert.throws(() => backups.choose(path.join(home, 'files')), /ที่เก็บข้อมูลของ Kit เอง/);
  await assert.rejects(backups.make(), /เลือกโฟลเดอร์/);
  backups.choose(disk);
  await backups.make();
  const to = path.join(disk, 'Kit');
  const today = new Date().toLocaleDateString('sv');
  assert.deepEqual(backups.state, {folder: to, last: today, count: 1, error: ''});
  const file = path.join(to, `kit-${today}.db`);
  const copy = fs.readFileSync(file);
  assert.ok(copy.includes('เก่า'));
  assert.ok(!copy.includes('sk-or-secret') && !copy.includes('mcp-secret'));
  assert.equal(fs.readFileSync(path.join(to, 'files/a.png'), 'utf8'), 'picture');
  assert.deepEqual(fs.readdirSync(to).sort(), ['files', 'kit', `kit-${today}.db`, 'sessions']);
  assert.equal(fs.readFileSync(path.join(to, 'kit/kit-1/chat.jsonl'), 'utf8'), 'own');

  // Only the latest days stay, what has changed is copied again
  for (let day = 10; day < 30; day++) fs.copyFileSync(file, path.join(to, `kit-2020-01-${day}.db`));
  fs.writeFileSync(path.join(home, 'claude/projects/-p/s.jsonl'), 'one two');
  await backups.make();
  assert.equal(backups.state.count, 14);
  assert.equal(fs.readFileSync(path.join(to, 'sessions/-p/s.jsonl'), 'utf8'), 'one two');

  // Back to it: the chats are those of the copy, the keys those of now, and what was there is kept
  store.removeChat('1');
  store.saveChat({id: '2', title: 'ใหม่', ...chat});
  store.set('key', 'plain:sk-or-now');
  fs.rmSync(path.join(home, 'files/a.png'));
  fs.writeFileSync(path.join(dir, 'x.db'), 'no database');
  assert.throws(() => backups.order(path.join(dir, 'x.db')), /ไม่ใช่ข้อมูลสำรอง/);
  backups.order(file);
  store.close();
  await Backups.restore(home);
  store = new Store(path.join(home, 'kit.db'));
  assert.deepEqual(store.chats().map(c => c.title), ['เก่า']);
  assert.equal(store.get('key'), 'plain:sk-or-now');
  assert.equal(fs.readFileSync(path.join(home, 'files/a.png'), 'utf8'), 'picture');
  store.close();
  const old = new Store(path.join(home, BEFORE));
  assert.deepEqual(old.chats().map(c => c.title), ['ใหม่']);
  old.close();
  await Backups.restore(home); // nothing is ordered any more
  assert.ok(!fs.existsSync(path.join(home, 'restore.json')));

  // The disk is not there
  store = new Store(path.join(home, 'kit.db'));
  fs.renameSync(disk, disk + '-away');
  const later = new Backups(home, store, () => {});
  await assert.rejects(later.make(), /ดิสก์อาจไม่ได้ต่ออยู่/);
  assert.match(later.state.error, /ไม่ได้ต่ออยู่/);
  assert.equal(fs.existsSync(disk), false);
  store.close();
});

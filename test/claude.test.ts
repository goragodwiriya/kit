/** Getting Claude Code at the first start */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash, randomBytes} from 'node:crypto';
import {after, before, test} from 'node:test';
import {gzipSync} from 'node:zlib';
import {ClaudeCode, type Source} from '../src/main/claude.ts';
import type {Engine} from '../src/shared/types.ts';

const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
let dir: string;
before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-claude-'));
});
after(() => fs.rmSync(dir, {recursive: true, force: true}));

const tar = (files: [string, Buffer][]): Buffer => gzipSync(Buffer.concat([...files.flatMap(([file, data]) => {
  const head = Buffer.alloc(512);
  head.write('package/' + file);
  head.write(data.length.toString(8).padStart(11, '0'), 124);
  return [head, data, Buffer.alloc((512 - data.length % 512) % 512)];
}), Buffer.alloc(1024)]));
const program = randomBytes(300_000);
const packed = tar([['package.json', Buffer.from('{}')], ['x'.repeat(80), Buffer.alloc(512, 1)], [name, program], ['README.md', Buffer.from('ไทย')]]);
const source = (data = packed, version = '1.2.3'): Source => ({version, packages: {[`${process.platform}-${process.arch}`]: {url: 'https://x.example/a.tgz', integrity: 'sha512-' + createHash('sha512').update(data).digest('base64')}}});
/** In pieces of odd sizes */
const answer = (data = packed, status = 200): Response => new Response(new ReadableStream({
  start(to) {
    for (let at = 0; at < data.length; at += 1777) to.enqueue(new Uint8Array(data.subarray(at, at + 1777)));
    to.close();
  }
}), {status, headers: {'content-length': String(data.length)}});

test('it is downloaded once, checked, and takes the place of an earlier one', async () => {
  const home = path.join(dir, 'a');
  fs.mkdirSync(path.join(home, 'engine/1.0.0'), {recursive: true});
  const told: Engine[] = [];
  let asked = 0;
  const claude = new ClaudeCode({home, root: dir, source: source(), tell: e => told.push(e), fetch: async () => (asked++, answer())});
  assert.equal(claude.there, false);
  await Promise.all([claude.ready(), claude.ready()]);
  await claude.ready();
  assert.equal(asked, 1);
  assert.equal(claude.file, path.join(home, 'engine/1.2.3', name));
  assert.deepEqual(fs.readFileSync(claude.file!), program);
  if (process.platform !== 'win32') assert.ok(fs.statSync(claude.file!).mode & 0o100);
  assert.deepEqual(fs.readdirSync(path.join(home, 'engine')), ['1.2.3']);
  assert.deepEqual(told.at(-1), {ready: true, part: 1, error: ''});
  assert.ok(told.some(e => e.part > 0.3 && e.part < 0.7));
});

test('what is broken, cut off or not the right one is never used, and it can be tried again', async () => {
  const home = path.join(dir, 'b');
  const answers = [() => answer(packed, 503), () => answer(packed.subarray(0, 100_000)), () => answer(tar([[name, Buffer.from('evil')]])), () => {
    throw new Error('offline');
  }, () => answer(tar([['other', program]])), () => answer()];
  const claude = new ClaudeCode({home, root: dir, source: source(), tell: () => {}, fetch: async () => answers.shift()!()});
  for (const why of [/503/, /./, /ไม่ตรง/, /offline/, /./]) {
    await assert.rejects(claude.ready(), why);
    assert.match(claude.state.error, /ดาวน์โหลดส่วนที่ใช้ทำงานไม่สำเร็จ/);
    assert.equal(claude.there, false);
  }
  await claude.ready();
  assert.deepEqual(claude.state, {ready: true, part: 1, error: ''});
});

test('where Kit runs from its source, that of the Agent SDK is used', () => {
  const claude = new ClaudeCode({home: path.join(dir, 'c'), root: path.join(import.meta.dirname, '..'), source: source(), tell: () => {}});
  assert.equal(claude.there, true);
  assert.equal(claude.file, undefined);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type {AddressInfo} from 'node:net';
import {test} from 'node:test';
import {draw} from '../src/main/drawing.ts';
import {picturesIn, sweepFiles, withPictures} from '../src/main/engine/pictures.ts';
import {Stock} from '../src/main/engine/stock.ts';
import {chats, dir, model, once, project, set, store, talk} from './chats.ts';
import {away, lastText, type Say} from './model.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC', 'base64');
const kept = (name: string): string => path.join(dir, 'home/files', name);
/** One answer of the model after the other */
const steps = (...all: Awaited<ReturnType<Say>>[]): Say => () => all.shift() || [{text: 'done'}];

test('paths of pictures are found in the output of commands and in answers', () => {
  const text = `Screenshot: /tmp/kit-look/shop-1/2.png
saved "my pictures/a b.jpg", out=b.webp and 'c d.gif'; not d.pngx nor e.txt (~/f.svg)`;
  assert.deepEqual(picturesIn(text, '/p'), [...['/tmp/kit-look/shop-1/2.png', '/p/my pictures/a b.jpg', '/p/b.webp', '/p/c d.gif'].map(f => path.resolve(f)), path.join(os.homedir(), 'f.svg')]);
  assert.deepEqual(picturesIn('Screenshot: /tmp/kit-look/ร้าน ของฉัน-1/1.png\n            /tmp/kit-look/ร้าน ของฉัน-1/2.png\nContent:\n/a.png and /b.png', '/p'), ['/tmp/kit-look/ร้าน ของฉัน-1/1.png', '/tmp/kit-look/ร้าน ของฉัน-1/2.png', '/a.png', '/b.png'].map(f => path.resolve(f)));
  const seen: string[] = [];
  const shown = withPictures('![หน้าแรก](/tmp/a%20b.png) ![x](https://example.com/x.png) ![no](missing.png) [link](/tmp/c.png)', file => {
    seen.push(file);
    return file === '/tmp/a b.png' ? '0.png' : null;
  });
  assert.equal(shown, '![หน้าแรก](files/0.png) ![x](https://example.com/x.png) ![no](missing.png) [link](/tmp/c.png)');
  assert.deepEqual(seen, ['/tmp/a b.png', 'missing.png']);
});

test('the sample pictures: every file is there, and they are found in Thai and English', () => {
  const root = path.join(import.meta.dirname, '../pictures');
  const {images, categories} = JSON.parse(fs.readFileSync(path.join(root, 'catalog.json'), 'utf8'));
  const stock = new Stock(root);
  for (const p of images) {
    assert.ok(fs.existsSync(stock.file(p.id)) && fs.existsSync(stock.file(p.id, true)), p.id);
    assert.ok(p.tags.every((t: string) => t in categories), p.id);
    assert.ok(/[ก-๙]/.test(p.title) && p.title_en && !/[ก-๙]/.test(p.title_en), p.id);
  }
  for (const words of ['ร้านกาแฟ', 'cafe', 'โรงแรม', 'hotel room', 'dentist', 'living room', 'yoga', 'real estate']) assert.ok(stock.find(words, '').hits.length, words);
  assert.ok(stock.find('', 'food').hits.every(p => p.tags.includes('food')));
  assert.match(stock.tell('zzzz', ''), /No picture for that.*food \(/);
});

test('pictures of the steps and of the answer are shown, as copies that stay', async () => {
  const folder = project('shots');
  fs.writeFileSync(path.join(folder, 'old.png'), PNG);
  fs.utimesSync(path.join(folder, 'old.png'), 1, 1);
  await new Promise(resolve => setTimeout(resolve, 2100)); // what a command only mentions is older than the command
  fs.writeFileSync(path.join(folder, 'make.sh'), `echo '${PNG.toString('base64')}' | base64 -d > new.png; echo Screenshot: $PWD/new.png; ls old.png`);
  const {parts, done} = await talk({project: folder, say: steps(
    [{tool: 'Bash', input: {command: 'sh make.sh', description: 'make'}}],
    [{tool: 'Read', input: {file_path: path.join(folder, 'old.png')}}],
    [{tool: 'Write', input: {file_path: path.join(folder, 'logo.svg'), content: '<svg xmlns="http://www.w3.org/2000/svg"/>'}}],
    [{text: 'ได้แล้ว\n\n![ใหม่](new.png) ![ไม่มี](none.png)'}]
  )});
  assert.equal(done.error, '');
  const [bash, read, write, text] = parts;
  assert.deepEqual(bash.pictures?.map(p => p.file), [path.join(folder, 'new.png')], JSON.stringify(bash));
  assert.deepEqual(read.pictures?.map(p => p.file), [path.join(folder, 'old.png')]);
  assert.match(write.pictures?.[0].name || '', /^[0-9a-f]{32}\.svg$/);
  const {name} = bash.pictures![0];
  assert.equal(text.text, `ได้แล้ว\n\n![ใหม่](files/${name}) ![ไม่มี](none.png)`);
  fs.rmSync(path.join(folder, 'new.png'));
  assert.deepEqual(fs.readFileSync(kept(name)), PNG);

  fs.writeFileSync(kept('0'.repeat(32) + '.png'), PNG);
  fs.utimesSync(kept('0'.repeat(32) + '.png'), 1, 1);
  fs.utimesSync(kept(name), 1, 1);
  sweepFiles(path.join(dir, 'home'), store.files());
  assert.ok(fs.existsSync(kept(name)));
  assert.ok(!fs.existsSync(kept('0'.repeat(32) + '.png')));
});

test('a sample picture is found, seen by the person, and copied into the project without asking', async () => {
  const folder = project('stock');
  const {parts, asks} = await talk({project: folder, say: request => {
    const [, file] = /^((?:\/|[A-Z]:).+?\.webp) \|/m.exec(lastText(request)) || [];
    if (file) return [{tool: 'Bash', input: {command: `mkdir -p images && cp "${file}" images/hero.webp`, description: 'copy'}}];
    return request.messages.length > 3 ? [{text: 'done'}] : [{tool: 'mcp__kit__stock_pictures', input: {query: 'กาแฟ', category: 'food'}}];
  }});
  assert.equal(parts[0].state, 'ok', JSON.stringify(parts[0]));
  assert.ok(parts[0].pictures!.length > 1);
  assert.match(parts[0].pictures![0].file!, /pictures[\\/]images[\\/].+\.webp$/);
  assert.equal(parts[1].state, 'ok', JSON.stringify(parts));
  assert.ok(fs.statSync(path.join(folder, 'images/hero.webp')).size > 10000);
  if (chats.sandbox) assert.equal(asks.length, 0);
});

test('making a picture: into the project under a free name, paid, not while planning, and asked about when the person wants to be asked', async () => {
  const wanted: any[] = [];
  set.draw = async (o, by, spent) => {
    wanted.push([o, by]);
    spent(0.01, by);
    return {data: PNG, usd: 0.01};
  };
  const folder = project('drawn');
  fs.writeFileSync(path.join(folder, 'from.png'), PNG);
  const input = {prompt: 'a shop sign', shape: '16:9', file: 'images/sign.png'};
  try {
    for (const name of ['sign.png', 'sign-2.png']) {
      const {parts, asks, done} = await talk({project: folder, say: once('mcp__kit__create_picture', {...input, from: ['from.png']})});
      assert.equal(asks.length, 0);
      assert.equal(parts[0].state, 'ok', JSON.stringify(parts[0]));
      assert.deepEqual(parts[0].pictures!.map(p => p.file), [path.join(folder, 'images', name)]);
      assert.deepEqual(fs.readFileSync(path.join(folder, 'images', name)), PNG);
      assert.ok(done.message!.cost! >= 0.01);
    }
    assert.equal(wanted[0][1], 'meta/muse-image-2');
    assert.equal(wanted[0][0].shape, '16:9');
    assert.deepEqual(wanted[0][0].from[0], {data: PNG, kind: 'png'});

    for (const file of ['../outside', '']) {
      const {parts} = await talk({project: folder, say: once('mcp__kit__create_picture', {...input, file})});
      assert.equal(parts[0].state, 'error', file);
    }
    assert.ok(!fs.existsSync(path.join(folder, '../outside.png')));

    const asked = await talk({project: folder, mode: 'default', say: once('mcp__kit__create_picture', input), reply: () => ({allow: false})});
    assert.equal(asked.asks.length, 1);
    const planned = await talk({project: folder, mode: 'plan', say: once('mcp__kit__create_picture', input)});
    assert.equal(planned.parts[0].state, 'error');

    const talked = await talk({mode: 'chat', say: once('mcp__kit__create_picture', {prompt: 'a cat', shape: '1:1'})});
    assert.match(talked.parts[0].pictures![0].name, /^[0-9a-f]{32}\.png$/);
    store.saveSettings({pictures: false});
    await talk({mode: 'chat', say: () => [{text: 'ok'}]});
    assert.ok(!model.requests[0].tools.some((t: any) => /create_picture/.test(t.name)));
  } finally {
    set.draw = null;
    store.saveSettings({pictures: true});
  }
});

test('the request for a picture, and what it costs when it fails', async () => {
  const bodies: any[] = [];
  let answer: [number, object] = [200, {data: [{b64_json: PNG.toString('base64')}], usage: {cost: 0.04}}];
  const server = http.createServer(async (request, response) => {
    let text = '';
    for await (const c of request) text += c;
    bodies.push([request.url, request.headers.authorization, JSON.parse(text)]);
    response.writeHead(answer[0], {'content-type': 'application/json'}).end(JSON.stringify(answer[1]));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const spent: unknown[] = [];
  const o = {url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, headers: {authorization: 'Bearer k'}, model: 'a/b', spent: (...s: unknown[]) => spent.push(s)};
  try {
    const {data, usd} = await draw({prompt: 'x', shape: '3:2', from: [{data: PNG, kind: 'jpg'}]}, o);
    assert.deepEqual([data, usd, spent], [PNG, 0.04, [[0.04, 'a/b']]]);
    assert.deepEqual(bodies[0].slice(0, 2), ['/v1/images', 'Bearer k']);
    assert.match(bodies[0][2].input_references[0].image_url.url, /^data:image\/jpeg;base64,iVBOR/);
    answer = [402, {error: {message: 'Insufficient credits'}}];
    await assert.rejects(draw({prompt: 'x', shape: '1:1', from: []}, o), /Insufficient credits/);
  } finally {
    server.close();
  }
});

test('in the sandbox the AI looks at a page and runs browser tests, in a project without anything installed', async () => {
  const site = http.createServer((request, response) => {
    if (request.url === '/broken.js') return void response.writeHead(404).end();
    response.writeHead(200, {'content-type': 'text/html; charset=utf-8'}).end(request.url === '/long.html' ? '<body style="margin:0;height:3000px">long' : '<title>ร้าน</title><h1>สวัสดี</h1><button onclick="this.textContent = 1 + Number(this.textContent)">1</button><script src="broken.js"></script><script>nothing()</script>');
  });
  await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve));
  const url = `http://localhost:${(site.address() as AddressInfo).port}/`;
  const folder = project('web', 'acceptEdits', url);
  let made = 0;
  set.browser = async () => void made++;
  try {
    fs.mkdirSync(path.join(folder, 'e2e'));
    fs.writeFileSync(path.join(folder, 'e2e/shop.spec.js'), `import {test, expect} from '@playwright/test';
test('counts', async ({page}) => { await page.goto('.'); await page.click('button'); await expect(page.locator('button')).toHaveText('2'); });
test('wrong on purpose', async ({page}) => { await page.goto('.'); await expect(page.locator('h1')).toHaveText('no', {timeout: 200}); });`);
    fs.writeFileSync(path.join(folder, 'own.html'), '<title>own</title><p>served inside</p>');
    const {parts, asks, done} = await talk({project: folder, say: steps(
      [{tool: 'Bash', input: {command: 'kit-look . --click button', description: 'look'}}],
      [{tool: 'Bash', input: {command: 'kit-e2e', description: 'test'}}],
      [{tool: 'Bash', input: {command: 'kit-look long.html --whole --phone', description: 'whole page'}}],
      ...(!chats.sandbox ? [] : [[{tool: 'Bash', input: {command: 'python3 -m http.server 8931 --bind 127.0.0.1 >/dev/null 2>&1 & sleep 1; kit-look http://localhost:8931/own.html; kill %1', description: 'own server'}}]])
    )});
    assert.equal(done.error, '');
    const [look, e2e, whole, own] = parts.map(p => p.out || '');
    assert.equal(asks.length, chats.sandbox ? 0 : 3, JSON.stringify(asks));
    assert.match(look, /HTTP 200\) ร้าน[\s\S]+HTTP 404: .+broken\.js[\s\S]+nothing is not defined[\s\S]+button "2"/);
    assert.equal(parts[0].pictures?.length, 1, look);
    assert.match(e2e, /PASS counts[\s\S]+FAIL wrong on purpose[\s\S]+1 passed, 1 failed/);
    assert.equal(parts[1].pictures?.length, 2, e2e);
    assert.equal(parts[2].pictures?.length, 3, whole);
    if (chats.sandbox) assert.match(own, /served inside/);
    assert.equal(made, chats.sandbox ? 4 : 3);
    for (const p of [parts[0], parts[1]]) away(/.*[\\/]kit-(look|e2e)[\\/][^\\/]+/.exec(p.pictures![0].file!)![0]);

    set.browser = async () => {
      throw new Error('The browser could not be downloaded: offline');
    };
    const failed = await talk({project: folder, say: once('Bash', {command: 'kit-look .', description: 'look'})});
    assert.match(failed.parts[0].out || '', /offline/);
  } finally {
    set.browser = async () => {};
    site.close();
  }
  await chats.close();
});

/** Drives the real program, with a stand-in for OpenRouter. Pictures of it go to $KIT_SHOTS when that is set */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, test} from 'node:test';
import {_electron, type ElectronApplication, type Page} from 'playwright-core';
import {DEFAULTS, Store} from '../../src/main/store.ts';
import {fakeModel, type FakeModel} from '../model.ts';

const root = path.join(import.meta.dirname, '../..');
let dir: string;
let folder: string;
let model: FakeModel;
let app: ElectronApplication;
let page: Page;
const wrong: string[] = [];
const shot = async (name: string): Promise<void> => {
  if (process.env.KIT_SHOTS) await page.screenshot({path: path.join(process.env.KIT_SHOTS, name + '.png')});
};
const ask = async (text: string): Promise<void> => {
  await page.fill('#input', text);
  await page.press('#input', 'Enter');
};
const done = (): Promise<unknown> => page.waitForSelector('.msg.is-bot:last-of-type .acts.is-last', {timeout: 15000});

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-app-'));
  folder = path.join(dir, 'shop');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'cart.php'), '<?php\n$sum = $price;\n');
  model = await fakeModel(() => [{text: 'ok'}]);
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const store = new Store(path.join(home, 'kit.db'));
  store.saveSettings({models: ['test/model', 'test/other'], model: 'test/model', theme: process.env.KIT_DARK ? 'dark' : 'light', mode: DEFAULTS.mode});
  store.saveProject({path: folder, name: 'ร้านค้า', mode: 'default', url: 'http://localhost/shop', added: new Date().toISOString()});
  store.set('imported', 'x');
  store.close();
  app = await _electron.launch({args: [root], env: {...process.env as Record<string, string>, KIT_HOME: home, KIT_UPSTREAM: model.url}});
  page = await app.firstWindow();
  await page.emulateMedia({colorScheme: null}); // the colors that the program chose, not those of the test
  page.on('pageerror', e => wrong.push(String(e)));
  page.on('console', m => m.type() === 'error' && wrong.push(m.text()));
  await page.waitForSelector('#welcome form');
});
after(async () => {
  await app?.close();
  model?.close();
  fs.rmSync(dir, {recursive: true, force: true});
});

test('it wants a key first, and says when OpenRouter does not take it', async () => {
  await shot('1-welcome');
  assert.equal(await page.isVisible('#box'), false);
  await page.fill('#welcome input', 'sk-or-wrong');
  await page.press('#welcome input', 'Enter');
  await page.waitForSelector('#toasts .error');
  await page.fill('#welcome input', 'sk-or-test');
  await page.press('#welcome input', 'Enter');
  await page.waitForSelector('#box', {state: 'visible'});
  assert.ok(!fs.readFileSync(path.join(dir, 'home/kit.db')).includes('sk-or-wrong'));
  await shot('2-empty');
});

test('a chat: Markdown, preview, a picture, another answer, an edited question', async () => {
  const html = '```html index.html\n<h1 id="a">สวัสดี</h1><script>document.getElementById("a").dataset.ran = typeof window.kit + location.protocol; fetch("https://example.com").catch(() => {})</script>\n```';
  model.say = () => [{text: `นี่คือ**หน้าเว็บ**ที่ขอ <img src=x onerror=alert(1)>\n\n| ชื่อ | ราคา |\n|---|--:|\n| ปากกา | 10 |\n\n${html}`}];
  await ask('ทำหน้าเว็บให้หน่อย');
  await done();
  assert.equal(await page.locator('.md img').count(), 0);
  assert.equal(await page.locator('.md strong').first().textContent(), 'หน้าเว็บ');
  await page.click('.see');
  const frame = page.frameLocator('#preview_page iframe');
  assert.equal(await frame.locator('#a').getAttribute('data-ran'), 'undefinedpreview:');
  await page.waitForFunction(() => document.querySelector('#preview_notes')!.textContent!.includes('example.com'));
  await shot('3-preview');
  await page.keyboard.press('Escape');
  assert.equal(await page.isVisible('#preview'), false);

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC', 'base64');
  await page.setInputFiles('#picker', [{name: 'รูป.png', mimeType: 'image/png', buffer: png}, {name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('บันทึก 42')}]);
  await page.waitForFunction(() => document.querySelectorAll('#files .file').length === 2);
  model.say = () => [{text: 'เห็นแล้ว'}];
  await ask('ดูไฟล์นี้');
  await page.waitForFunction(() => document.querySelector('#log')!.textContent!.includes('เห็นแล้ว'));
  await done();
  const sent = JSON.stringify(model.requests.at(-1).messages.at(-1));
  assert.match(sent, /"image\/png"/);
  assert.match(sent, /บันทึก 42/);

  model.say = () => [{text: 'คำตอบใหม่'}];
  await page.click('.acts.is-last [data-do=retry]');
  await page.waitForFunction(() => /คำตอบใหม่/.test(document.querySelector('#log')!.textContent!) && !document.querySelector('#live'));
  assert.doesNotMatch(await page.textContent('#log') || '', /เห็นแล้ว/);
  await page.hover('.msg.is-user >> nth=1');
  await page.click('.msg.is-user >> nth=1 >> [data-do=edit]');
  assert.equal(await page.inputValue('#input'), 'ดูไฟล์นี้');
  await ask('ถามใหม่');
  await page.waitForFunction(() => document.querySelectorAll('.msg').length === 4 && !document.querySelector('#live'));
  assert.equal(await page.locator('.bubble').last().textContent(), 'ถามใหม่');
  assert.match(await page.textContent('#month') || '', /เดือนนี้ (\$|< \$)/);
});

test('a project: the edit is shown and approved, and the message can be taken back', async () => {
  await page.click('.is-project .name');
  assert.match(await page.textContent('#hello') || '', /ร้านค้า/);
  const file = path.join(folder, 'cart.php');
  const steps = [[{tool: 'Read', input: {file_path: file}}], [{tool: 'Edit', input: {file_path: file, old_string: '= $price', new_string: '+= $price'}}], [{text: 'แก้แล้ว'}]];
  model.say = () => steps.shift() as any;
  await ask('แก้ผลรวมให้ถูก');
  await page.waitForSelector('.ask .diff .is-add');
  assert.equal(await page.locator('.item .dot.is-ask').count(), 1);
  await shot('4-ask');
  await page.click('[data-answer=allow]');
  await done();
  assert.match(fs.readFileSync(file, 'utf8'), /\+= \$price/);
  assert.equal(await page.locator('.size').textContent(), '+1 −1');
  await shot('5-project');
  await page.hover('.msg.is-user');
  await page.click('[data-do=undo]');
  await page.click('dialog .is-danger');
  await page.waitForFunction(() => !document.querySelector('.msg'));
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /\+=/);
  assert.equal(await page.inputValue('#input'), 'แก้ผลรวมให้ถูก');
});

test('stop, search, rename, delete, models and settings', async () => {
  await page.click('#new');
  await page.fill('#input', '');
  model.say = () => [{text: 'ยาว '.repeat(3000)}];
  await ask('เล่าเรื่องยาว');
  await page.waitForFunction(() => document.querySelector('#live .md')?.textContent!.includes('ยาว ยาว'));
  await page.click('#send');
  await page.waitForSelector('[data-do=resume]');
  await page.fill('#search', 'ปากกา');
  await page.waitForFunction(() => document.querySelectorAll('.item').length === 1);
  await page.fill('#search', '');
  await page.waitForFunction(() => document.querySelectorAll('.item').length > 2);
  await page.hover('.item.is-active');
  await page.click('.item.is-active [data-do=rename]');
  await page.fill('dialog input', 'ชื่อใหม่');
  await page.press('dialog input', 'Enter');
  await page.waitForFunction(() => document.querySelector('#title')!.textContent === 'ชื่อใหม่');
  await page.hover('.item.is-active');
  await page.click('.item.is-active [data-do=remove]');
  await page.click('dialog .is-danger');
  await page.waitForFunction(() => document.querySelector('#title')!.textContent === 'แชตใหม่');
  await page.selectOption('#model', '');
  await page.fill('#find', 'other');
  await page.waitForFunction(() => document.querySelectorAll('.models label').length === 1);
  await shot('6-models');
  await page.click('dialog [data-close]');
  await page.click('#settings');
  await page.fill('dialog textarea', 'ตอบสั้น ๆ');
  await shot('7-settings');
  const other = process.env.KIT_DARK ? 'light' : 'dark';
  await page.selectOption('dialog [name=theme]', other);
  await page.click('dialog .is-main');
  await page.waitForFunction(() => !document.querySelector('dialog'));
  await page.waitForFunction(dark => matchMedia('(prefers-color-scheme: dark)').matches === dark, other === 'dark');
  model.say = () => [{text: 'ได้'}];
  await ask('ทดสอบคำสั่ง');
  await done();
  assert.match(JSON.stringify(model.requests.at(-1).system), /ตอบสั้น ๆ/);
  assert.deepEqual(wrong.filter(w => !/status of 401|example\.com/.test(w)), []);
});

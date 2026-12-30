/** Drives the real program, with a stand-in for OpenRouter. Pictures of it go to $KIT_SHOTS when that is set */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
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
  store.close();
  app = await _electron.launch({args: [root], env: {...process.env as Record<string, string>, KIT_HOME: home, KIT_UPSTREAM: model.url}});
  page = await app.firstWindow();
  page.setDefaultTimeout(10000);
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

test('a PDF file: its text, and a picture of a page without text', async () => {
  const print = (html: string): Promise<Buffer> => app.evaluate(async ({BrowserWindow}, page) => {
    const window = new BrowserWindow({show: false});
    await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page));
    const data = await window.webContents.printToPDF({pageSize: 'A5'});
    window.destroy();
    return data.toString('base64');
  }, html).then(data => Buffer.from(data, 'base64'));
  const words = 'ใบเสนอราคา บริษัท น้ำทิพย์ จำกัด รวมทั้งสิ้น 1,250 บาท';
  const pdf = await print(`<p style="font:20px 'Noto Sans Thai'">${words}</p><p style="break-before:page">Second page with enough words to read</p>`
    + '<div style="break-before:page"><svg width="300" height="200"><rect width="300" height="200" fill="teal"/></svg></div>');
  await page.click('#new');
  await page.setInputFiles('#picker', [{name: 'ราคา.pdf', mimeType: 'application/pdf', buffer: pdf}]);
  await page.waitForFunction(() => document.querySelectorAll('#files .file:not(.is-reading)').length === 2 && !document.querySelector('.is-reading'));
  model.say = () => [{text: 'อ่านแล้ว'}];
  await ask('ราคาเท่าไร');
  await done();
  const content = model.requests.at(-1).messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : []));
  const text = content.map((c: any) => c.text || '').join('');
  assert.ok(text.replace(/\s+/g, '').includes(words.replace(/\s+/g, '')), text);
  assert.match(text, /<file name="ราคา\.pdf">\n--- หน้า 1 ---[\s\S]+--- หน้า 2 ---\nSecond page/);
  assert.equal(content.filter((c: any) => c.type === 'image').length, 1);
  await page.setInputFiles('#picker', [{name: 'bad.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 broken')}]);
  await page.waitForFunction(() => /bad\.pdf: เปิด PDF นี้ไม่ได้/.test(document.querySelector('#toasts')!.textContent!));
});

test('beside a chat in a project: files, git and a terminal', async () => {
  const git = (...args: string[]): string => execFileSync('git', ['-C', folder, ...args], {encoding: 'utf8'});
  const file = path.join(folder, 'cart.php');
  git('init', '-q', '-b', 'main');
  for (const [name, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['core.hooksPath', '/dev/null']]) git('config', name, value);
  git('add', '-A');
  git('commit', '-q', '-m', 'แรก');
  await page.click('#new');
  assert.equal(await page.locator('#top [data-tool]:visible').count(), 0);
  await page.click('.is-project .name');

  await page.click('#top [data-tool=files]');
  await page.fill('#file_find', 'cart');
  await page.click('#tree [data-file="cart.php"]');
  await page.waitForSelector('.cm-content');
  assert.match(await page.textContent('.cm-content') || '', /\$sum = \$price/);
  await page.click('.cm-line >> nth=1');
  await page.keyboard.press('End');
  await page.keyboard.type(' // ของฉัน');
  await page.waitForSelector('#edit_name .dot');
  await shot('8-editor');
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => !document.querySelector('#edit_name .dot'));
  assert.equal(fs.readFileSync(file, 'utf8'), '<?php\n$sum = $price; // ของฉัน\n');

  // The AI changes the file that is open: shown at once, but what the person has not saved is never lost
  const change = async (from: string, to: string): Promise<void> => {
    const steps = [[{tool: 'Read', input: {file_path: file}}], [{tool: 'Edit', input: {file_path: file, old_string: from, new_string: to}}], [{text: 'แก้แล้ว'}]];
    model.say = () => steps.shift() as any;
    await page.selectOption('#mode', 'acceptEdits');
    await ask('แก้ให้หน่อย');
    await done();
  };
  await change('= $price', '+= $price');
  await page.waitForFunction(() => document.querySelector('.cm-content')!.textContent!.includes('+= $price'));
  await page.click('.cm-line >> nth=0');
  await page.keyboard.press('End');
  await page.keyboard.type(' // เพิ่ม');
  await change('+= $price', '+= 2 * $price');
  await page.waitForSelector('#edit_note [data-note=load]');
  await page.click('#edit_save');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /เพิ่ม/);
  assert.match(await page.textContent('.cm-content') || '', /เพิ่ม/);
  await page.click('[data-note=load]');
  await page.waitForFunction(() => document.querySelector('.cm-content')!.textContent!.includes('2 * $price'));
  assert.equal(await page.isVisible('#edit_note'), false);
  await page.keyboard.press('Control+a');
  await page.click('.cm-line >> nth=1');
  await page.keyboard.press('Shift+Home');
  await page.click('#edit_quote');
  assert.match(await page.inputValue('#input'), /^cart\.php บรรทัด 2:\n```php\n\$sum/);
  await page.fill('#input', '');

  await page.click('#tools header [data-tool=git]');
  await page.click('.changes summary span');
  await page.waitForSelector('.changes .is-add');
  await page.fill('#tool_git textarea', 'แก้ผลรวม');
  await shot('9-git');
  await page.click('[data-git=commit]');
  await page.waitForFunction(() => document.querySelector('.commits')!.textContent!.includes('แก้ผลรวม') && !document.querySelector('.changes details'));
  assert.equal(git('log', '-1', '--format=%s').trim(), 'แก้ผลรวม');

  await page.keyboard.press('Control+`');
  await page.waitForSelector('.xterm-rows');
  await page.keyboard.type('echo "ผล $((6*7)) $PWD"; echo ${KIT_HOME:-none}\r');
  await page.waitForFunction(at => document.querySelector('.xterm-rows')!.textContent!.includes(`ผล 42 ${at}`), folder);
  await page.waitForFunction(() => document.querySelector('.xterm-rows')!.textContent!.includes('none'));
  await shot('10-terminal');
  await page.click('#terminal_quote');
  assert.match(await page.inputValue('#input'), /^ผลในเทอร์มินัล:\n```\n[\s\S]*ผล 42/);
  await page.fill('#input', '');
  // Closing the program asks first when something would be lost
  await page.click('#tools header [data-tool=files]');
  await page.click('.cm-line >> nth=1');
  await page.keyboard.type('x');
  await page.waitForSelector('#edit_name .dot');
  await page.click('#tools header [data-tool=terminal]');
  await page.click('.xterm-screen');
  await page.keyboard.type('sleep 20\r');
  await page.waitForTimeout(300);
  const asked = await app.evaluate(({dialog, BrowserWindow}) => {
    const {showMessageBoxSync} = dialog;
    let detail = '';
    dialog.showMessageBoxSync = (...args: any[]) => {
      detail = args.at(-1).detail;
      return 0;
    };
    BrowserWindow.getAllWindows()[0].close();
    dialog.showMessageBoxSync = showMessageBoxSync;
    return detail;
  });
  assert.match(asked, /ยังไม่ได้บันทึก 1 ไฟล์[\s\S]+sleep/);
  await page.keyboard.press('Control+c');
  await page.click('#tools header [data-tool=files]');
  await page.click('#edit_back');
  await page.click('dialog .is-danger');
  await page.waitForSelector('#tree [data-file]');
  await page.click('#tools header [data-tool=terminal]');
  await page.keyboard.press('Control+`');
  assert.equal(await page.isVisible('#tools'), false);
  await page.keyboard.press('Control+`');
  await page.waitForSelector('#tools', {state: 'visible'});
  await page.click('#new');
  assert.equal(await page.isVisible('#tools'), false);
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

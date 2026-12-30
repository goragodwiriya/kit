/** Drives the real program: pictures in the chat, a chat that gets long, the review, and a folder from the file manager */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {after, before, test} from 'node:test';
import electron from 'electron';
import {root, start, type Started} from './start.ts';

let kit: Started;
let {dir, folder, model, app, page, wrong, environment, shot, ask, done} = {} as Started;

before(async () => {
  kit = await start(true, 'ร้าน ใหม่');
  ({dir, folder, model, app, page, wrong, environment, shot, ask, done} = kit);
});
after(() => kit?.close());

test('Kit is opened with a folder: a new one becomes a project, a known one is opened at once', async () => {
  await page.waitForSelector('dialog[open]');
  assert.match(await page.textContent('dialog[open]') || '', /ร้าน ใหม่/);
  await shot('p1-new-folder');
  await page.click('dialog[open] [type=submit]');
  await page.waitForFunction(() => /ร้าน ใหม่/.test(document.querySelector('#hello')!.textContent!));
  const again = (at: string): Promise<unknown> => promisify(execFile)(electron as unknown as string, [root, at], {env: environment, timeout: 15000});
  await again(folder);
  await page.waitForFunction(() => /ร้านค้า/.test(document.querySelector('#hello')!.textContent!));
  assert.equal(await page.locator('dialog[open]').count(), 0);
  await again(path.join(folder, 'cart.php')); // a file is no project
  assert.equal(await page.locator('dialog[open]').count(), 0);
});

test('sample pictures and made ones are shown, large ones too, and can be saved and asked about', async () => {
  model.picture = fs.readFileSync(path.join(root, 'pictures/images/coffee-studio.webp'));
  const steps = [
    [{tool: 'mcp__kit__stock_pictures', input: {query: 'กาแฟ'}}],
    [{tool: 'mcp__kit__create_picture', input: {prompt: 'ป้ายร้าน', shape: '16:9', file: 'images/sign'}}],
    [{text: 'ได้แล้ว\n\n![ป้ายร้าน](images/sign.webp)\n\nดู **รูป** ข้างบน'}]
  ];
  model.say = () => steps.shift() as any;
  await page.selectOption('#mode', 'acceptEdits');
  await ask('ทำรูปป้ายร้าน');
  await done();
  assert.equal(model.drawn[0].model, 'meta/muse-image-2');
  assert.ok(fs.existsSync(path.join(folder, 'images/sign.webp')));
  assert.ok(await page.locator('.pictures').first().locator('img').count() > 3);
  const seen = await page.locator('#log img').evaluateAll(all => Promise.all(all.map(async i => {
    await (i as HTMLImageElement).decode();
    return (i as HTMLImageElement).naturalWidth;
  })));
  assert.ok(seen.every(w => w > 100), seen.join());
  assert.equal(await page.locator('.md img').getAttribute('alt'), 'ป้ายร้าน');
  await shot('p2-pictures');

  // The chat follows when it becomes longer before the window has told that it was moved, and stays where the person moves it
  const grow = () => page.evaluate(() => {
    const scroller = document.querySelector('#scroll')!;
    const add = () => Object.assign(document.querySelector('#log')!.appendChild(document.createElement('i')), {style: 'display:block;height:600px'});
    add();
    scroller.scrollTop = scroller.scrollHeight;
    add();
    return new Promise(resolve => setTimeout(resolve, 200));
  });
  await grow();
  assert.ok(await page.isHidden('#down'));
  await page.evaluate(() => (document.querySelector('#scroll')!.scrollTop -= 700));
  await page.waitForSelector('#down', {state: 'visible'});
  await page.click('#down');
  await page.waitForSelector('#down', {state: 'hidden'});
  await page.evaluate(() => document.querySelectorAll('#log > i').forEach(i => i.remove()));

  await page.locator('.pictures button').last().click();
  await page.waitForSelector('dialog[open] .picture');
  assert.match(await page.textContent('dialog[open] .path') || '', /images\/sign\.webp$/);
  await shot('p3-large');
  const saved = path.join(dir, 'saved.webp');
  await app.evaluate(({dialog}, filePath) => {
    dialog.showSaveDialog = async () => ({canceled: false, filePath}) as any;
  }, saved);
  await page.click('dialog[open] [data-save]');
  await page.waitForSelector('#toasts :text("บันทึกแล้ว")');
  assert.deepEqual(fs.readFileSync(saved), model.picture);
  await page.click('dialog[open] [data-use]');
  assert.equal(await page.locator('#files .file').count(), 1);
  model.say = () => [{text: 'เห็นแล้ว'}];
  await ask('ใครอยู่ในรูป');
  await page.waitForFunction(() => /เห็นแล้ว/.test(document.querySelector('#log')!.textContent!) && !document.querySelector('#live'));
  assert.match(JSON.stringify(model.requests.at(-1).messages.at(-1)), /"image\/webp"/);
});

test('finished work is reviewed at the press of a button, and a long chat is made shorter', async () => {
  assert.equal(await page.locator('[data-do=review]').count(), 0);
  const file = path.join(folder, 'cart.php');
  const steps = [[{tool: 'Read', input: {file_path: file}}], [{tool: 'Edit', input: {file_path: file, old_string: '= $price', new_string: '+= $price'}}], [{text: 'แก้แล้ว'}]];
  model.say = () => steps.shift() as any;
  model.tokens = 100000;
  await ask('แก้ผลรวม');
  await page.waitForSelector('[data-do=review]');
  assert.match(await page.textContent('#full') || '', /ความจำแชต 60%/);
  await shot('p4-review');

  let reviewed: any = null;
  model.tokens = 10;
  model.say = request => {
    if (request.tools.some((t: any) => t.name === 'Edit') && !reviewed) return [{tool: 'Agent', input: {subagent_type: 'reviewer', description: 'ตรวจ', prompt: 'ตรวจ cart.php'}}];
    if (!request.tools.some((t: any) => t.name === 'Edit')) {
      reviewed = request;
      return [{text: 'พบ 1 ข้อ'}];
    }
    return [{text: 'ตรวจแล้ว'}];
  };
  await page.click('[data-do=review]');
  await page.waitForFunction(() => /ตรวจแล้ว/.test(document.querySelector('#log')!.textContent!) && !document.querySelector('#live'));
  assert.match(JSON.stringify(reviewed.system), /You review the work of another engineer/);
  assert.equal(await page.locator('[data-do=review]').count(), 0);
  assert.equal(await page.isVisible('#full'), false);

  model.tokens = 100000;
  model.say = () => [{text: 'ยาวแล้ว'}];
  await ask('ต่อ');
  await page.waitForSelector('#full', {state: 'visible'});
  model.tokens = 10;
  model.say = () => [{text: '<summary>สรุป</summary>'}];
  await page.click('#full');
  await page.waitForFunction(() => /ย่อแชตเป็นสรุปให้โมเดลอ่านต่อแล้ว/.test(document.querySelector('#log')!.textContent!) && !document.querySelector('#live'));
  assert.equal(await page.locator('.bubble').last().textContent(), 'ย่อแชตนี้');
  assert.equal(await page.isVisible('#full'), false);
  await shot('p5-shorter');
});

test('settings: who makes pictures, who reviews, and the browser for tests', async () => {
  await page.click('#settings');
  await page.click('.is-settings nav [data-section=tools]');
  await page.selectOption('[name=drawer]', 'google/gemini-nano-banana-3');
  await page.selectOption('[name=reviewer]', 'test/other');
  await page.uncheck('[name=pictures]');
  await shot('p6-tools');
  await page.waitForTimeout(200);
  const settings = await page.evaluate(() => (window as any).kit.call('state', null).then((s: any) => s.settings ?? s.value?.settings));
  assert.deepEqual([settings.drawer, settings.reviewer, settings.pictures], ['google/gemini-nano-banana-3', 'test/other', false]);
  await page.click('.is-settings nav [data-section=about]');
  await page.waitForSelector(':text("เบราว์เซอร์สำหรับทดสอบหน้าเว็บ")');
  await shot('p7-about');
  assert.deepEqual(wrong, []);
});

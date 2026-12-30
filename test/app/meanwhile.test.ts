/** Drives the real program: writing while the AI works, the monthly limit, and copies of the data */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {after, before, test} from 'node:test';
import {Store} from '../../src/main/store.ts';
import {start, type Started} from './start.ts';

let kit: Started;
let {dir, model, app, page, wrong, shot, ask, done} = {} as Started;
const sleep = {tool: 'Bash', input: {command: 'sleep 2; echo ok', description: 'x'}};

before(async () => {
  kit = await start(true);
  ({dir, model, app, page, wrong, shot, ask, done} = kit);
});
after(() => kit?.close());

test('what is written while it works is sent to it', async () => {
  await page.click('.is-project .name');
  await page.selectOption('#mode', 'acceptEdits');
  const steps = [[sleep], [{text: 'ทำเป็นสีเขียวแล้ว'}]];
  model.say = () => steps.shift() as any;
  await ask('ทำปุ่มสั่งซื้อ');
  await page.waitForSelector('#live .is-run');
  assert.ok(await page.isVisible('#stop') && !await page.isVisible('#send'));
  await page.fill('#input', 'ขอเป็นสีเขียวนะ');
  assert.ok(await page.isVisible('#stop') && await page.isVisible('#send'));
  await page.press('#input', 'Enter');
  await page.waitForSelector('#live .said small');
  assert.equal(await page.inputValue('#input'), '');
  await shot('20-meanwhile');
  await done();
  assert.equal(await page.textContent('.msg.is-bot:last-of-type .said'), 'ขอเป็นสีเขียวนะ');
  assert.match(JSON.stringify(model.requests.at(-1).messages), /ขอเป็นสีเขียวนะ/);
  await shot('21-read');
});

test('stopped before it was read, it can be sent again', async () => {
  model.say = () => [{tool: 'Bash', input: {command: 'sleep 20', description: 'x'}}];
  await ask('อีกงาน');
  await page.waitForSelector('#live .is-run');
  await ask('ลืมบอกไป');
  await page.waitForSelector('#live .said');
  await page.click('#stop');
  await page.waitForSelector('.said [data-do=again]');
  model.say = () => [{text: 'รับทราบ'}];
  await page.click('.said [data-do=again]');
  await done();
  assert.equal(await page.locator('.bubble').last().textContent(), 'ลืมบอกไป');
  assert.deepEqual(wrong, []);
});

test('the limit of the month', async () => {
  await page.click('#month');
  await page.waitForSelector('dialog [name=limit]');
  await page.fill('dialog [name=limit]', '0.001');
  await page.press('dialog [name=limit]', 'Tab');
  await page.waitForFunction(() => document.querySelector('#month')!.className === 'is-over');
  await shot('22-limit');
  await page.click('dialog [data-close]');
  const before = model.requests.length;
  await page.fill('#input', 'ถามต่อ');
  await page.press('#input', 'Enter');
  await page.waitForFunction(() => /ครบวงเงิน \$0\.001/.test(document.querySelector('#toasts')!.textContent!));
  assert.equal(await page.inputValue('#input'), 'ถามต่อ');
  assert.equal(model.requests.length, before);
  await page.click('#month');
  await page.fill('dialog [name=limit]', '');
  await page.press('dialog [name=limit]', 'Tab');
  await page.waitForFunction(() => document.querySelector('#month')!.className === '');

  // Reached in the middle of an answer
  const spent = await page.evaluate(async () => Object.values((await (window as any).kit.call('state', null)).spent as Record<string, {month: number}>).reduce((sum, s) => sum + s.month, 0));
  await page.fill('dialog [name=limit]', String(spent + 0.0005));
  await page.press('dialog [name=limit]', 'Tab');
  await page.waitForFunction(() => document.querySelector('#month')!.className === 'is-near');
  await page.click('dialog [data-close]');
  model.say = () => [{tool: 'Bash', input: {command: 'echo ok', description: 'x'}}];
  await page.press('#input', 'Enter');
  await page.waitForSelector('.problem');
  assert.match(await page.textContent('.problem') || '', /^เดือนนี้ใช้ไป \$/);
  await shot('23-reached');
  await page.click('#month');
  await page.fill('dialog [name=limit]', '');
  await page.press('dialog [name=limit]', 'Tab');
  await page.waitForFunction(() => document.querySelector('#month')!.className === '');
});

test('copies of the data', async () => {
  await page.click('[data-section=backup]');
  await page.waitForSelector('dialog [data-do=choose]');
  const disk = path.join(dir, 'disk');
  fs.mkdirSync(disk);
  await app.evaluate(({dialog}, folder) => {
    dialog.showOpenDialog = (async () => ({canceled: false, filePaths: [folder]})) as never;
  }, disk);
  await page.click('dialog [data-do=choose]');
  await page.waitForSelector('dialog [data-do=now]');
  await shot('24-backup');
  const file = path.join(disk, 'Kit', `kit-${new Date().toLocaleDateString('sv')}.db`);
  assert.ok(!fs.readFileSync(file).includes('sk-or-test'));
  const copy = new Store(file);
  assert.equal(copy.chats().length, 1);
  copy.close();
  fs.renameSync(disk, disk + '-away');
  await page.click('dialog [data-do=now]');
  await page.waitForSelector('dialog .warning');
  assert.match(await page.textContent('dialog .warning') || '', /ดิสก์อาจไม่ได้ต่ออยู่/);
  assert.deepEqual(wrong, []);
});

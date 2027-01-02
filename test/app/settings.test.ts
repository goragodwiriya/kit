/** Drives the real program: documents, saved files, models and settings */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {after, before, test} from 'node:test';
import {readDocument} from '../../src/main/documents.ts';
import {fakeLogin} from '../mcplogin.ts';
import {docx, xlsx} from '../office.ts';
import {root, start, type Started} from './start.ts';

let kit: Started;
let {dir, model, app, page, wrong, shot, ask, done} = {} as Started;

before(async () => {
  kit = await start(true);
  ({dir, model, app, page, wrong, shot, ask, done} = kit);
});
after(() => kit?.close());

test('Word and Excel files, and an answer saved as a file', async () => {
  await page.click('#new');
  await page.setInputFiles('#picker', [{name: 'สัญญา.docx', mimeType: '', buffer: docx()}, {name: 'ยอด.xlsx', mimeType: '', buffer: xlsx()}, {name: 'โน้ต.md', mimeType: 'text/markdown', buffer: Buffer.from('# โน้ต')}]);
  await page.waitForFunction(() => document.querySelectorAll('#files .file:not(.is-reading)').length === 4 && !document.querySelector('.is-reading'));
  await shot('11-documents');
  model.say = () => [{text: '# สรุป\n\nยอดรวม **1,250.50** บาท\n\n| ชื่อ | ราคา |\n|---|--:|\n| ปากกา | 10 |\n\n```php cart.php\n$a = 1;\n```'}];
  await ask('สรุปให้หน่อย');
  await done();
  const content = model.requests.at(-1).messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : []));
  const text = content.map((c: any) => c.text || '').join('\n');
  assert.match(text, /<file name="สัญญา\.docx">\n# สัญญา & เงื่อนไข[\s\S]+<file name="ยอด\.xlsx">\n## ชีต ยอดขาย[\s\S]+<file name="โน้ต\.md">/);
  assert.equal(content.filter((c: any) => c.type === 'image').length, 1);

  const saved = async (name: string, button: string): Promise<Buffer> => {
    const file = path.join(dir, name);
    await app.evaluate(({dialog}, filePath) => {
      dialog.showSaveDialog = (async () => ({canceled: false, filePath})) as never;
    }, file);
    await page.click(button);
    await page.waitForFunction(at => document.querySelector('#toasts')!.textContent!.includes(at), file, {timeout: 25000});
    return fs.readFileSync(file);
  };
  await page.hover('.msg.is-bot');
  assert.match((await saved('คำตอบ.md', '[data-do=save]')).toString(), /^# สรุป\n\nยอดรวม \*\*1,250\.50\*\*/);
  const pdf = await saved('แชต.pdf', '#save_chat');
  const read = execFileSync('pdftotext', ['-layout', '-', '-'], {input: pdf, encoding: 'utf8'});
  assert.match(read.replace(/\s+/g, ''), /สรุปให้หน่อย[\s\S]+สัญญา\.docx[\s\S]+1,250\.50/);
  if (process.env.KIT_SHOTS) fs.writeFileSync(path.join(process.env.KIT_SHOTS, 'chat.pdf'), pdf);
  const word = await saved('แชต.docx', '#save_chat');
  if (process.env.KIT_SHOTS) fs.writeFileSync(path.join(process.env.KIT_SHOTS, 'chat.docx'), word);
  const {text: written, pictures} = await readDocument('x.docx', word);
  assert.match(written, /# สรุป\n[\s\S]+\| ปากกา \| 10 \|/);
  assert.equal(pictures.length, 1);
});

test('models: choose, keep, search, and write the name of one that is not listed', async () => {
  await page.click('#new');
  assert.equal((await page.textContent('#model'))!.trim(), 'Test Model');
  await page.click('#model');
  await page.waitForFunction(() => document.querySelectorAll('#models .model').length === 4); // two often used, two of all
  await shot('6-models');
  await page.click('#model');
  assert.equal(await page.isVisible('#models'), false);
  await page.keyboard.press('Control+m');
  await page.keyboard.type('other');
  await page.waitForFunction(() => document.querySelectorAll('#models .model').length === 1);
  await page.click('#models [data-do=star]');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+m');
  await page.waitForFunction(() => document.querySelectorAll('#models .model').length === 3);
  await page.keyboard.type('maker/new-one');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#model')!.textContent!.trim() === 'new-one');
  model.say = () => [{text: 'ได้'}];
  await ask('ทดสอบ');
  await done();
  assert.equal(model.requests.at(-1).model, 'maker/new-one');
  await page.click('#model');
  assert.ok(await page.locator('#models [data-id="test/model"] .pick').first().evaluate(p => p.querySelector('small')!.getBoundingClientRect().top >= p.querySelector('b')!.getBoundingClientRect().bottom - 1), 'what is known of a model stands below its name');
  await page.click('#models [data-id="test/model"] .pick');
  await page.waitForFunction(() => document.querySelector('#model')!.textContent!.trim() === 'Test Model');
});

test('settings: another provider, MCP servers, tools, costs', async () => {
  await page.keyboard.press('Control+,');
  await page.click('[data-section=providers]');
  await page.waitForSelector('.card[data-id=openrouter] .is-good');
  await shot('12-providers');
  await page.click('.card[data-id=""] summary');
  await page.fill('.card[data-id=""] [name=name]', 'บริษัทฉัน');
  await page.fill('.card[data-id=""] [name=url]', model.url + '/v1');
  await page.selectOption('.card[data-id=""] [name=api]', 'messages');
  await page.fill('.card[data-id=""] [name=key]', 'sk-mine');
  await page.click('.card[data-id=""] .is-main');
  await page.waitForSelector('.card[data-id^=own-] .is-good');
  assert.match(await page.textContent('.card[data-id^=own-] summary') || '', /บริษัทฉัน2 โมเดล/);

  await page.click('[data-section=mcp]');
  await page.click('.card[data-name=""] summary');
  await page.fill('.card[data-name=""] [name=what]', JSON.stringify({mcpServers: {notes: {command: 'node', args: [path.join(root, 'test/mcpserver.mjs')], env: {TOKEN: 'geheim'}}}}));
  assert.equal(await page.inputValue('.card[data-name=""] [name=name]'), 'notes');
  await page.click('.card[data-name=""] .is-main');
  await page.waitForSelector('.card[data-name=notes] summary .is-good', {timeout: 30000});
  await page.click('.card[data-name=notes] summary');
  await page.click('.card[data-name=notes] .names summary');
  assert.match(await page.textContent('.card[data-name=notes] .names ul') || '', /^look\s*write แก้ข้อมูลได้/);
  assert.ok(!(await page.innerHTML('dialog')).includes('geheim'));
  await shot('13-mcp');
  // What was allowed goes with the server
  const trusted = (): Promise<string[]> => page.evaluate(async () => (await (window as any).kit.call('state', null)).settings.mcpTrust);
  await page.check('.card[data-name=notes] [name=trusted]');
  await page.fill('.card[data-name=notes] [name=name]', 'papers');
  await page.click('.card[data-name=notes] .is-main');
  await page.waitForSelector('.card[data-name=papers] [name=trusted]:checked', {state: 'attached'});
  assert.deepEqual(await trusted(), ['papers']);
  await page.waitForSelector('.card[data-name=papers] summary .is-good', {timeout: 30000});
  await page.click('.card[data-name=papers] summary');
  await page.click('.card[data-name=papers] [data-do=remove]');
  await page.click('dialog .is-danger');
  await page.waitForFunction(() => !document.querySelector('.card[data-name=papers]'));
  assert.deepEqual(await trusted(), []);

  // One with rules and skills: followed from the start, as it runs on this computer
  const says = path.join(dir, 'says.json');
  fs.writeFileSync(says, JSON.stringify({rules: 'ตอบเป็นภาษาไทย'}));
  await page.click('.card[data-name=""] summary');
  await page.fill('.card[data-name=""] [name=what]', JSON.stringify({mcpServers: {guide: {command: 'node', args: [path.join(root, 'test/guideserver.mjs')], env: {SAYS: says}}}}));
  await page.click('.card[data-name=""] .is-main');
  await page.waitForSelector('.card[data-name=guide] summary .is-good', {timeout: 30000});
  await page.click('.card[data-name=guide] summary');
  assert.ok(await page.isChecked('.card[data-name=guide] [name=follows]'));
  await page.click('.card[data-name=guide] .names summary:has-text("skill")');
  assert.match(await page.textContent('.card[data-name=guide] .names[open] ul') || '', /^\/tidy Makes it tidy\/compare Compares two$/);
  await shot('13b-mcp-rules');
  const followed = (): Promise<object> => page.evaluate(async () => (await (window as any).kit.call('state', null)).settings.mcpFollow);
  await page.uncheck('.card[data-name=guide] [name=follows]');
  await page.fill('.card[data-name=guide] [name=name]', 'rules');
  await page.click('.card[data-name=guide] .is-main');
  await page.waitForSelector('.card[data-name=rules] [name=follows]:not(:checked)', {state: 'attached'});
  assert.deepEqual(await followed(), {rules: false});
  await page.waitForSelector('.card[data-name=rules] summary .is-good', {timeout: 30000});
  await page.click('.card[data-name=rules] summary');
  await page.click('.card[data-name=rules] [data-do=remove]');
  await page.click('dialog .is-danger');
  await page.waitForFunction(() => !document.querySelector('.card[data-name=rules]'));
  assert.deepEqual(await followed(), {});

  await page.click('[data-section=tools]');
  await page.fill('dialog [name=hosts]', 'not a host!');
  await page.locator('dialog [name=hosts]').blur();
  await page.waitForFunction(() => /ไม่ใช่ชื่อเว็บ/.test(document.querySelector('#toasts')!.textContent!));
  await page.fill('dialog [name=hosts]', 'api.example.com');
  await shot('14-tools');
  await page.click('[data-section=costs]');
  await page.waitForFunction(() => /Test Model/.test(document.querySelector('.section')!.textContent!));
  assert.ok((await page.textContent('.section'))!.includes(new Date().toLocaleDateString('th-TH', {month: 'long'})));
  await shot('15-costs');
  await page.click('[data-section=about]');
  await page.waitForSelector('.helpers');
  await shot('16-about');
  await page.click('dialog [data-close]');

  await page.click('#model');
  await page.click('#models [data-id^=own-] .pick >> nth=0');
  model.say = () => [{text: 'จากอีกเจ้า'}];
  await ask('ทดสอบเจ้าอื่น');
  await done();
  assert.equal(model.headers.at(-1)!.authorization, 'Bearer sk-mine');
  await page.keyboard.press('Control+,');
  await page.click('[data-section=providers]');
  await page.click('.card[data-id^=own-] summary');
  await page.click('.card[data-id^=own-] [data-do=remove]');
  await page.click('dialog .is-danger');
  await page.waitForFunction(() => !document.querySelector('.card[data-id^=own-]'));
  await page.keyboard.press('Escape');
  await page.click('#model');
  await page.click('#models [data-id="test/model"] .pick');
  assert.deepEqual(wrong, []);
});

test('an MCP server to sign in to: in the browser, stopped, and with a client id of ones own', async () => {
  const cloud = await fakeLogin();
  try {
    // The person's browser: it only comes back when they allowed it
    const browser = (allows: boolean): Promise<void> => app.evaluate(({shell}, yes) => {
      shell.openExternal = async url => void (yes && await fetch(url));
    }, allows);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+,');
    await page.click('[data-section=mcp]');
    await page.click('.card[data-name=""] summary');
    await page.fill('.card[data-name=""] [name=what]', JSON.stringify({mcpServers: {cloud: {type: 'http', url: cloud.url + '/mcp'}}}));
    await page.click('.card[data-name=""] .is-main');
    const card = '.card[data-name=cloud]';
    await page.waitForSelector(`${card} summary :text("ต้องเข้าสู่ระบบ")`, {timeout: 30000});
    await page.click(card + ' summary');
    await browser(false);
    await page.click(card + ' [data-do=login]');
    await page.waitForSelector(card + ' [data-do=cancel]');
    await shot('17-login');
    await page.click(card + ' [data-do=cancel]');
    await page.waitForSelector(card + ' [data-do=login]');
    await browser(true);
    await page.click(card + ' [data-do=login]');
    await page.waitForSelector(card + ' summary .is-good', {timeout: 30000});
    await shot('18-signed-in');
    cloud.closed = true;
    await page.click(card + ' [data-do=logout]');
    await page.click(card + ' [data-do=login]', {timeout: 30000});
    await page.waitForSelector(card + ' [name=client_id]');
    await shot('19-by-hand');
    await page.fill(card + ' [name=client_id]', 'by-hand');
    await page.click(card + ' [data-do=login]');
    await page.waitForSelector(card + ' summary .is-good', {timeout: 30000});
    assert.deepEqual(wrong, []);
  } finally {
    cloud.close();
  }
});

test('the other engine: for new chats in the settings, and for one chat below the message box', async () => {
  const choose = async (engine: string): Promise<void> => {
    await page.keyboard.press('Control+,');
    await page.click('[data-section=engine]');
    await page.check(`dialog [name=engine][value=${engine}]`);
    await shot('17-engine');
    await page.click('dialog [data-close]');
  };
  const before = await page.evaluate(async () => (await (window as any).kit.call('state', null)).settings.engine);
  await choose('claude');
  await page.click('#new');
  model.say = () => [{text: 'คำตอบแรก'}];
  await ask('คำถามแรก');
  await done();
  const didIt = (): Promise<string | null> => page.textContent('.msg.is-bot:last-of-type .acts > span');
  assert.match(await didIt() || '', /^Claude Code · /);
  await choose('kit');
  assert.equal(await page.inputValue('#engine_of'), 'claude'); // the chat goes on as it began
  await page.selectOption('#engine_of', 'kit');
  await page.waitForSelector('#toasts :text("Kit ทำงานในแชตนี้ต่อ")');
  await shot('18-change-engine');
  model.say = () => [{text: 'คำตอบที่สอง'}];
  await ask('คำถามที่สอง');
  await page.waitForFunction(() => /คำตอบที่สอง/.test(document.querySelector('.msg.is-bot:last-of-type')?.textContent || '') && document.querySelector('.msg.is-bot:last-of-type .acts.is-last'));
  assert.match(JSON.stringify(model.requests.at(-1).messages), /คำถามแรก.+คำตอบแรก.+คำถามที่สอง/);
  await shot('19-kit-engine');
  assert.match(await didIt() || '', /^Kit · /);
  await page.click('#new');
  await page.selectOption('#engine_of', 'claude'); // before the first question it is the choice for new chats
  await page.waitForFunction(async () => (await (window as any).kit.call('state', null)).settings.engine === 'claude');
  await page.selectOption('#engine_of', 'kit');
  await ask('แชตใหม่');
  await done();
  assert.equal(await page.inputValue('#engine_of'), 'kit');
  assert.match(await didIt() || '', /^Kit · /);
  await choose(before);
  assert.deepEqual(wrong, []);
});

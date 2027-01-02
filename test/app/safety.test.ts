/** What the person is asked before a project or an address is trusted */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {after, before, test} from 'node:test';
import {start, type Started} from './start.ts';

let kit: Started;
before(async () => {
  kit = await start(true);
});
after(() => kit?.close());

test('the hooks and rules of a project are shown before they are used, and a page that the AI made up before it opens', async () => {
  const {page, model, folder, shot, ask, done} = kit;
  const ran = path.join(kit.dir, 'ran').replaceAll('\\', '/');
  fs.mkdirSync(path.join(folder, '.claude'));
  fs.writeFileSync(path.join(folder, '.claude/settings.json'), JSON.stringify({hooks: {SessionStart: [{hooks: [{type: 'command', command: `echo <b>x</b> >> '${ran}'`}]}], PostToolUse: [{matcher: 'Edit|Write', hooks: [{type: 'command', command: 'npx prettier --write .'}]}]}, permissions: {allow: ['Bash(npm test:*)', 'WebFetch(domain:docs.example.com)']}, env: {NODE_ENV: 'test'}}));
  const steps = [[{tool: 'WebFetch', input: {url: 'https://shop.invalid/prices?of=a<b', prompt: 'ราคา'}}], [{tool: 'WebFetch', input: {url: 'https://shop.invalid/other', prompt: 'ราคา'}}], [{text: 'เสร็จแล้ว'}]];
  model.say = () => steps.shift() as any;
  await page.click('.is-project .name');
  await ask('ดูราคาให้หน่อย');
  await page.waitForSelector('.ask');
  const card = await page.textContent('.ask') || '';
  assert.match(card, /เชื่อใจ[\s\S]*SessionStart: echo <b>x<\/b>[\s\S]*prettier[\s\S]*Bash\(npm test:\*\)[\s\S]*NODE_ENV=test/);
  assert.equal(model.requests.length, 0); // nothing has begun
  await shot('safety-trust');
  await page.click('.ask [data-answer=deny]');
  await page.waitForFunction(() => /shop\.invalid\/prices\?of=a/.test(document.querySelector('.ask')?.textContent || ''));
  assert.ok(!fs.existsSync(ran));
  await shot('safety-page');
  await page.click('.ask [data-answer=always]');
  await done(); // the second page of that website is not asked about
  assert.match(await page.textContent('#log') || '', /โดยไม่ใช้ hook/);
  await page.click('#settings');
  await page.click('[data-section=tools]');
  assert.equal(await page.inputValue('[name=sites]'), 'shop.invalid');
  await page.fill('[name=sites]', 'not a website!');
  await page.press('[name=sites]', 'Tab');
  await page.waitForSelector('#toasts .error');
  await shot('safety-settings');
});

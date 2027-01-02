/**
 * Drives an installed Kit: node test/packed.mjs <the program>. It has to work on a computer without Node.js and
 * without anything of this folder, so it is a program of its own and not one of the tests. A stand-in answers for
 * OpenRouter; Claude Code and the browser are really downloaded.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {away, fakeModel, temporary, WINDOWS} from './model.ts';

const [program] = process.argv.slice(2);
const dir = temporary('kit-packed-');
const folder = path.join(dir, 'ร้าน ของฉัน');
fs.mkdirSync(folder);
fs.writeFileSync(path.join(folder, 'index.html'), '<!DOCTYPE html><html lang="th"><meta charset="utf-8"><title>ร้าน</title><h1>ร้านค้า</h1><script>nothing()</script>');
// A computer without Node.js: what is called node here only fails
const none = path.join(dir, 'none');
fs.mkdirSync(none);
if (!WINDOWS) fs.writeFileSync(path.join(none, 'node'), '#!/bin/sh\necho "no node" >&2\nexit 99\n', {mode: 0o755});
const began = Date.now();
const say = text => console.log(`${((Date.now() - began) / 1000).toFixed(1).padStart(6)} s  ${text}`);
const model = await fakeModel(() => [{text: 'ok'}]);
const home = path.join(dir, 'home');
const app = await _electron.launch({
  executablePath: path.resolve(program), args: [folder, ...(process.env.KIT_NO_SANDBOX ? ['--no-sandbox'] : [])],
  env: {...process.env, KIT_HOME: home, KIT_LANG: 'th', KIT_UPSTREAM: model.url, PATH: none + path.delimiter + process.env.PATH, KIT_OLLAMA: model.url + '/none', PLAYWRIGHT_BROWSERS_PATH: process.env.KIT_BROWSERS || path.join(dir, 'browsers')}
});
let failed = true;
const page = await app.firstWindow();
const shots = process.env.KIT_SHOTS;
const shot = async name => shots && await page.screenshot({path: path.join(shots, `${process.platform}-${name}.png`)});
try {
  const wrong = [];
  page.setDefaultTimeout(20000);
  page.on('pageerror', e => wrong.push(String(e)));
  // It was opened with a folder: the dialog for a new project is there
  say(JSON.stringify(await app.evaluate(() => process.argv)));
  await page.waitForSelector('dialog [name=name]');
  assert.equal(await page.inputValue('dialog [name=name]'), 'ร้าน ของฉัน');
  await page.click('dialog [type=submit]');
  say('opened with a folder');
  await page.fill('#welcome input', 'sk-or-test');
  await page.press('#welcome input', 'Enter');
  await page.waitForSelector('#box', {state: 'visible'});
  await shot('1');
  await page.waitForFunction(() => document.querySelector('#engine').hidden || /ไม่สำเร็จ/.test(document.querySelector('#engine').textContent), null, {timeout: 240000});
  assert.ok(!await page.isVisible('#engine'), await page.textContent('#engine'));
  say('Claude Code was downloaded');
  const {sandbox, platform} = await page.evaluate(() => window.kit.call('state', null));
  say(`${platform}, sandbox: ${sandbox}`);
  assert.equal(sandbox, platform === 'linux');

  /** Asks for steps, allows what is asked about, and gives the text of the answer */
  const work = async (question, ...steps) => {
    const bots = await page.locator('.msg.is-bot').count();
    model.say = () => [steps.shift() || {text: 'เสร็จแล้ว'}];
    await page.fill('#input', question);
    await page.press('#input', 'Enter');
    let asks = 0;
    const until = Date.now() + 240000;
    for (;;) {
      assert.ok(Date.now() < until, 'it takes too long: ' + await page.textContent('#log'));
      if (await page.locator('[data-answer=allow]:enabled').count()) {
        asks++;
        await page.click('[data-answer=allow]').catch(() => {});
      }
      if (!await page.locator('#live').count() && await page.locator('.msg.is-bot').count() > bots) break;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    const text = await page.locator('.msg.is-bot').last().textContent();
    say(`${question}: ${asks} approvals`);
    return {text, asks};
  };
  const shell = WINDOWS ? process.env.KIT_SHELL || 'Bash' : 'Bash';
  const file = path.join(folder, 'index.html');
  await work('แก้ไฟล์', {tool: 'Read', input: {file_path: file}}, {tool: 'Edit', input: {file_path: file, old_string: '<h1>ร้านค้า', new_string: '<h1>ร้านกาแฟ'}});
  assert.match(fs.readFileSync(file, 'utf8'), /ร้านกาแฟ/);
  await shot('2');
  // More than a change of a file in the project: without a sandbox it is asked about
  const run = await work('รันคำสั่ง', {tool: shell, input: {command: shell === 'PowerShell' ? 'Set-Content made.txt made; (Get-Process -Id $PID).Id' : 'git init -q .; echo made > made.txt', description: 'x'}});
  assert.ok(fs.existsSync(path.join(folder, 'made.txt')), run.text);
  assert.equal(run.asks > 0, !sandbox);
  const look = await work('ดูหน้าเว็บ', {tool: shell, input: {command: `kit-look "${new URL('file:///' + file.replace(/\\/g, '/').replace(/^\//, '')).href}"`, description: 'x', timeout: 200000}});
  assert.match(look.text, /ร้านกาแฟ/);
  assert.match(look.text, /nothing is not defined/);
  await page.locator('.pictures img').last().waitFor();
  await shot('3');
  fs.mkdirSync(path.join(folder, 'e2e'));
  fs.writeFileSync(path.join(folder, 'e2e/a.spec.js'), `import {test, expect} from '@playwright/test';\ntest('the shop', async ({page}) => {\n  await page.goto(${JSON.stringify(new URL('file:///' + file.replace(/\\/g, '/').replace(/^\//, '')).href)});\n  await expect(page.locator('h1')).toHaveText('ร้านกาแฟ');\n});\n`);
  const tests = await work('รันเทสต์', {tool: shell, input: {command: 'kit-e2e', description: 'x', timeout: 200000}});
  assert.match(tests.text, /1 passed|1 of 1|ok/i);
  const stock = await work('หารูปกาแฟ', {tool: 'mcp__kit__stock_pictures', input: {query: 'กาแฟ'}});
  assert.ok(await page.locator('.pictures.is-many img').count() > 0, stock.text);
  await shot('4');

  // Kit's own engine goes on with this chat: it starts a process of its own, with the sandbox and the search that came along
  await page.evaluate(async () => window.kit.call('useEngine', {id: (await window.kit.call('state', null)).chats[0].id, engine: 'kit'}));
  await work('แก้อีกที', {tool: 'Read', input: {file_path: file}}, {tool: 'Edit', input: {file_path: file, old_string: '<h1>ร้านกาแฟ', new_string: '<h1>ร้านหนังสือ'}});
  assert.match(fs.readFileSync(file, 'utf8'), /ร้านหนังสือ/);
  const again = await work('รันอีกที', {tool: shell, input: {command: shell === 'PowerShell' ? 'Set-Content own.txt own; (Get-Process -Id $PID).Id' : 'git status --short; echo own > own.txt', description: 'x'}});
  assert.ok(fs.existsSync(path.join(folder, 'own.txt')), again.text);
  assert.equal(again.asks > 0, !sandbox);
  await work('ค้นหา', {tool: 'Grep', input: {pattern: 'ร้านหนังสือ'}});
  assert.match(JSON.stringify(model.requests.at(-1).messages.at(-1)), /index\.html/);
  const seen = await work('ดูหน้าเว็บอีกที', {tool: shell, input: {command: `kit-look "${new URL('file:///' + file.replace(/\\/g, '/').replace(/^\//, '')).href}"`, description: 'x', timeout: 200000}});
  assert.match(seen.text, /ร้านหนังสือ/);
  await shot('5-own-engine');

  // The terminal of the project
  await page.keyboard.press('Control+`');
  await page.waitForSelector('#terminal .xterm-screen');
  await new Promise(resolve => setTimeout(resolve, WINDOWS ? 6000 : 1500));
  await page.locator('#terminal textarea').focus();
  await page.keyboard.type('echo typed > typed.txt\n');
  for (let i = 0; i < 100 && !fs.existsSync(path.join(folder, 'typed.txt')); i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(fs.existsSync(path.join(folder, 'typed.txt')), 'the terminal does nothing');
  await shot('6');
  say('the terminal works');
  assert.deepEqual(wrong, []);
  failed = false;
} catch (e) {
  console.error(e);
  await shot('failed').catch(() => {});
} finally {
  await app.evaluate(({dialog}) => {
    dialog.showMessageBoxSync = () => 1;
  }).catch(() => {});
  await app.close().catch(() => {});
  model.close();
  away(dir);
}
say(failed ? 'FAILED' : 'all of it works');
process.exit(failed ? 1 : 0);

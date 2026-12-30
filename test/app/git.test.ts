/** The Git panel of the real program, with a server and another person who works on the same files */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {after, before, test} from 'node:test';
import {start, type Started} from './start.ts';

let kit: Started;
let {dir, folder, page, wrong, shot} = {} as Started;
let server: string;
let other: string;
const git = (at: string, ...args: string[]): string => execFileSync('git', ['-C', at, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
const known = (at: string): void => {
  for (const [name, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['core.hooksPath', path.join(dir, 'hooks')], ['core.autocrlf', 'false'], ['pull.rebase', 'false']]) git(at, 'config', name, value);
};
const put = (at: string, text: string, file = 'cart.php'): void => fs.writeFileSync(path.join(at, file), text);
const read = (file = 'cart.php'): string => fs.readFileSync(path.join(folder, file), 'utf8').replaceAll('\r\n', '\n');
const top = (text: string): Promise<unknown> => page.waitForFunction(t => document.querySelector('#tool_git .top')?.textContent!.includes(t) && !document.querySelector('#tool_git .is-busy'), text);
const more = async (what: string): Promise<void> => {
  await page.click('[data-git=more]');
  await page.click(`dialog [data-do=${what}]`);
};
/** Kit looks again when its window comes to the front */
const look = (): Promise<unknown> => page.evaluate(() => window.dispatchEvent(new Event('focus')));

before(async () => {
  kit = await start(true);
  ({dir, folder, page, wrong, shot} = kit);
  [server, other] = [path.join(dir, 'server.git'), path.join(dir, 'other')];
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', server]);
  await page.click('.is-project .name');
  await page.click('#top [data-tool=git]');
});
after(() => kit?.close());

test('begin with git, connect to a server, and push for the first time', async () => {
  await page.click('[data-git=init]');
  await page.click('dialog .is-main');
  await page.waitForSelector('.changes [data-file="cart.php"]');
  assert.doesNotMatch(await page.textContent('#note') || '', /git/);
  known(folder);
  if (git(folder, 'branch', '--show-current') !== 'main') git(folder, 'branch', '-m', 'main');
  assert.equal(await page.isVisible('[data-git=both]'), false);
  await page.fill('#tool_git textarea', 'แรก');
  await page.click('[data-git=commit]');
  await page.waitForFunction(() => document.querySelectorAll('.commits details').length === 1);
  await page.click('[data-git=connect]');
  await page.fill('dialog [name=url]', path.join(dir, 'nothing.git'));
  await page.press('dialog [name=url]', 'Enter');
  await page.waitForSelector('.is-problem');
  await page.click('[data-git=close]');
  await page.click('[data-git=connect]');
  await page.fill('dialog [name=url]', server);
  await page.press('dialog [name=url]', 'Enter');
  await top('ยังไม่มีบนเซิร์ฟเวอร์');
  await page.click('[data-git=push]');
  await page.click('dialog .is-main');
  await top('ตรงกับ origin/main');
  assert.equal(git(server, 'log', '-1', '--format=%s', 'main'), 'แรก');
  execFileSync('git', ['clone', '-q', server, other]);
  known(other);
});

test('pull, commit and push, and a push that is refused', async () => {
  put(other, '<?php\n$sum = $price;\n$tax = 7;\n');
  git(other, 'commit', '-qam', 'ภาษี');
  git(other, 'push', '-q');
  await page.click('[data-git=refresh]');
  await top('ตามหลัง origin/main 1 commit');
  await shot('30-git-behind');
  await page.click('[data-git=pull]');
  await top('ตรงกับ origin/main');
  assert.match(read(), /\$tax = 7/);

  put(folder, 'ใหม่\n', 'note.txt');
  await look();
  await page.waitForSelector('.changes [data-file="note.txt"]');
  await page.fill('#tool_git textarea', 'เพิ่มบันทึก');
  await page.click('[data-git=both]');
  await page.waitForFunction(() => document.querySelectorAll('.commits details').length === 3);
  await top('ตรงกับ origin/main');
  assert.equal(git(server, 'log', '-1', '--format=%s', 'main'), 'เพิ่มบันทึก');

  git(other, 'pull', '-q');
  put(other, '<?php\n$sum = $price * 2;\n$tax = 7;\n');
  git(other, 'commit', '-qam', 'คูณสอง');
  git(other, 'push', '-q');
  put(folder, '<?php\n$sum = $price * 3;\n$tax = 7;\n');
  await look();
  await page.waitForSelector('.changes [data-file="cart.php"]');
  await page.fill('#tool_git textarea', 'คูณสาม');
  await page.click('[data-git=both]');
  await page.waitForSelector('.is-problem');
  assert.match(await page.textContent('.is-problem') || '', /Pull/);
  await shot('31-git-refused');
  await page.click('[data-git=ask]');
  assert.match(await page.inputValue('#input'), /rejected/);
  await page.fill('#input', '');
});

test('both sides changed the same line: solve it, or give up', async () => {
  await page.click('[data-git=pull]');
  await page.waitForSelector('.top .note [data-git=abort]');
  assert.equal(await page.locator('.is-problem').count(), 0, 'told once');
  await shot('32-git-conflict');
  assert.equal(await page.isDisabled('[data-git=commit]'), true);
  await page.click('[data-git=solve]');
  assert.match(await page.inputValue('#input'), /cart\.php/);
  await page.fill('#input', '');
  await page.click('[data-git=abort]');
  await page.click('dialog .is-main, dialog .is-danger');
  await page.waitForFunction(() => !document.querySelector('.top .note'));
  assert.equal(read(), '<?php\n$sum = $price * 3;\n$tax = 7;\n');
  await page.click('[data-git=pull]');
  await page.waitForSelector('.top .note [data-git=continue]');
  await page.click('[data-git=continue]');
  await page.waitForSelector('.is-problem'); // not solved yet
  put(folder, '<?php\n$sum = $price * 6;\n$tax = 7;\n');
  await look();
  await page.click('[data-git=continue]');
  await page.waitForFunction(() => !document.querySelector('.top .note'));
  await page.click('[data-git=push]');
  await top('ตรงกับ origin/main');
  assert.equal(git(server, 'show', 'main:cart.php'), '<?php\n$sum = $price * 6;\n$tax = 7;');
});

test('branches: make one, switch, and merge it', async () => {
  await page.click('[data-git=branches]');
  await page.fill('dialog [name=branch]', 'เมนู ใหม่');
  await page.press('dialog [name=branch]', 'Enter');
  await page.waitForSelector('.is-problem'); // no name for a branch
  await page.click('[data-git=branches]');
  await page.fill('dialog [name=branch]', 'menu');
  await page.press('dialog [name=branch]', 'Enter');
  await page.waitForFunction(() => document.querySelector('.branch b')?.textContent === 'menu');
  put(folder, 'เมนู\n', 'menu.txt');
  await look();
  await page.waitForSelector('.changes [data-file="menu.txt"]');
  await page.fill('#tool_git textarea', 'เมนู');
  await page.click('[data-git=commit]');
  await page.waitForFunction(() => !document.querySelector('.changes details'));
  await page.click('[data-git=branches]');
  await shot('33-git-branches');
  await page.click('dialog [data-branch=main] [data-do=switch]');
  await page.waitForFunction(() => document.querySelector('.branch b')?.textContent === 'main');
  assert.equal(fs.existsSync(path.join(folder, 'menu.txt')), false);
  await page.click('[data-git=branches]');
  await page.click('dialog [data-branch=menu] [data-do=merge]');
  await page.click('dialog .is-main');
  await top('ยังไม่ได้ push 1 commit');
  assert.equal(read('menu.txt'), 'เมนู\n');
});

test('put changes aside and bring them back, undo a commit, discard changes', async () => {
  await more('uncommit');
  await page.click('dialog .is-main');
  await page.waitForSelector('.changes [data-file="menu.txt"]');
  assert.equal(await page.inputValue('#tool_git textarea'), 'เมนู');
  await page.click('[data-git=more]');
  await shot('34-git-more');
  await page.click('dialog [data-do=stash]');
  await page.waitForFunction(() => !document.querySelector('.changes details'));
  assert.equal(fs.existsSync(path.join(folder, 'menu.txt')), false);
  await more('unstash');
  await page.waitForSelector('.changes [data-file="menu.txt"]');
  assert.equal(read('menu.txt'), 'เมนู\n');
  put(folder, '<?php\n');
  await look();
  await page.waitForSelector('.changes [data-file="cart.php"]');
  await page.uncheck('.changes [data-file="menu.txt"] input');
  await more('discard');
  await page.click('dialog .is-danger');
  await page.waitForFunction(() => document.querySelectorAll('.changes details').length === 1);
  assert.match(read(), /\* 6/);
  assert.equal(read('menu.txt'), 'เมนู\n');
  assert.deepEqual(wrong, []);
});

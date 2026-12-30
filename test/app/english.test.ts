/** The same program on a computer in English: nothing on its screens is in Thai, and the language can be changed at any time */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {after, before, test} from 'node:test';
import {planFile, type Say} from '../model.ts';
import {start, type Started} from './start.ts';

let kit: Started;
let {dir, folder, model, app, page, wrong, shot, ask, done} = {} as Started;

before(async () => {
  kit = await start(false, '', 'en-US');
  ({dir, folder, model, app, page, wrong, shot, ask, done} = kit);
});
after(() => kit?.close());

/** Every text, label and hint that is on the page; the names of other languages are written in them */
const thai = (): Promise<string[]> => page.evaluate(() => {
  const found = new Set<string>();
  for (const el of document.querySelectorAll<HTMLElement>('body *')) {
    if (el.closest('[lang=th], option[value=th], script, style')) continue;
    const texts = [...[...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent!), ...['title', 'placeholder', 'aria-label', 'alt'].map(a => el.getAttribute(a) || ''), (el as HTMLInputElement).value ?? ''];
    for (const t of texts) if (/[\u0e00-\u0e7f]/.test(String(t))) found.add(String(t).trim().slice(0, 100));
  }
  return [...found];
});
const english = async (where: string): Promise<void> => {
  assert.deepEqual(await thai(), [], where);
  await shot('en-' + where);
};
/** After a change of the language the window starts again */
const inLanguage = (lang: string): Promise<unknown> => page.waitForFunction(l => document.documentElement.lang === l && !!document.querySelector('#hello')?.textContent, lang);
const menu = (): Promise<string> => app.evaluate(({Menu}) => {
  const labels = (m: Electron.Menu | undefined): string[] => m?.items.flatMap(i => [i.label, ...labels(i.submenu)]) || [];
  return labels(Menu.getApplicationMenu()!).join(' ');
});

test('it begins in the language of the computer, and the other one is a click away', async () => {
  // The project was given a Thai name by the test
  await page.evaluate(async at => (window as any).kit.call('saveProject', {path: at, name: 'Shop', mode: 'default', url: 'http://localhost/shop'}), folder);
  await page.reload().catch(() => {});
  await inLanguage('en');
  await page.waitForSelector('#welcome form', {state: 'visible'});
  await english('1-welcome');
  assert.doesNotMatch(await menu(), /[\u0e00-\u0e7f]/);
  await page.click('#welcome [data-do=language]');
  await inLanguage('th');
  assert.match(await page.textContent('#welcome') || '', /วางคีย์/);
  assert.match(await menu(), /แก้ไข/);
  await page.click('#welcome [data-do=language]');
  await inLanguage('en');
  await page.fill('#welcome input', 'sk-or-wrong');
  await page.press('#welcome input', 'Enter');
  await page.waitForSelector('#toasts .error');
  await english('2-wrong-key');
  await page.fill('#welcome input', 'sk-or-test');
  await page.press('#welcome input', 'Enter');
  await page.waitForSelector('#box', {state: 'visible'});
  await english('3-empty');
});

test('a new language keeps what is on the screen', async () => {
  model.say = () => [{text: 'Good morning'}];
  await ask('Hello');
  await done();
  await english('4-chat');
  await page.setInputFiles('#picker', [{name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('42')}]);
  await page.waitForSelector('#files .file');
  await page.fill('#input', 'half a thought');
  await page.click('#settings');
  await page.selectOption('dialog [name=language]', 'th');
  await inLanguage('th');
  await page.waitForSelector('dialog.is-settings [name=language]');
  assert.equal(await page.inputValue('dialog [name=language]'), 'th');
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('#input'), 'half a thought');
  assert.match(await page.textContent('#files') || '', /note\.txt/);
  assert.match(await page.textContent('#log') || '', /Good morning/);
  assert.match(await page.getAttribute('#settings', 'title') || '', /ตั้งค่า/);
  await page.click('#settings');
  await page.selectOption('dialog [name=language]', 'system');
  await inLanguage('en');
  await page.waitForSelector('dialog.is-settings [name=language]');
  await page.keyboard.press('Escape');
  await page.fill('#input', '');
  await page.click('#files [data-remove]');
});

test('settings, models and the project', async () => {
  await page.click('#settings');
  for (const section of ['general', 'providers', 'mcp', 'tools', 'costs', 'backup', 'about']) {
    await page.click(`[data-section=${section}]`);
    await page.waitForSelector('.section > *');
    await page.waitForTimeout(150);
    await page.evaluate(() => document.querySelectorAll<HTMLDetailsElement>('.section details').forEach(d => (d.open = true)));
    await english('5-' + section);
  }
  await page.click('[data-section=tools]');
  await page.fill('dialog [name=hosts]', 'not a host!');
  await page.locator('dialog [name=hosts]').blur();
  await page.waitForFunction(() => /not a website/.test(document.querySelector('#toasts')!.textContent!));
  await page.fill('dialog [name=hosts]', '');
  await page.locator('dialog [name=hosts]').blur();
  await page.click('dialog [data-close]');
  await page.click('#model');
  await page.waitForSelector('#models .model');
  await english('6-models');
  await page.keyboard.press('Escape');
  await page.hover('.is-project');
  await page.click('.is-project [data-do=settings]');
  await page.waitForSelector('dialog[open]');
  await english('7-project');
  await page.keyboard.press('Escape');
});

test('work in a project: reading, an edit, a command, a question, a plan, and what goes wrong', async () => {
  await page.click('.is-project .name');
  await english('8-project-empty');
  const file = path.join(folder, 'cart.php');
  const steps: any[] = [
    [{tool: 'Read', input: {file_path: file}}, {tool: 'Grep', input: {pattern: 'sum', path: folder}}],
    [{tool: 'Edit', input: {file_path: file, old_string: '= $price', new_string: '+= $price'}}],
    [{tool: 'Bash', input: {command: 'git push', description: 'Send the commits'}}],
    [{tool: 'AskUserQuestion', input: {questions: [{question: 'Which color?', header: 'Color', multiSelect: false, options: [{label: 'Blue', description: 'Calm'}, {label: 'Red', description: 'Loud'}]}]}}],
    [{text: 'Done'}]
  ];
  model.say = () => steps.shift();
  await ask('Fix the sum');
  await page.waitForSelector('.ask .diff');
  await english('9-ask-edit');
  await page.click('[data-answer=allow]');
  await page.waitForFunction(() => /git push/.test(document.querySelector('.ask')?.textContent || ''));
  await english('10-ask-run');
  await page.click('[data-answer=deny]');
  await page.waitForFunction(() => /Which color/.test(document.querySelector('.ask')?.textContent || ''));
  await english('11-ask-question');
  await page.click('.ask input >> nth=0');
  await page.click('[data-answer=allow]');
  await done();
  await page.evaluate(() => document.querySelectorAll<HTMLDetailsElement>('#log details').forEach(d => (d.open = true)));
  await english('12-done');

  model.say = () => ({status: 402, error: 'Insufficient credits'});
  await ask('Again');
  await page.waitForSelector('.problem', {timeout: 15000});
  assert.match(await page.textContent('.problem') || '', /^The credit at OpenRouter/, 'without what Claude Code writes before it');
  await english('13-problem');
  await page.selectOption('#mode', 'plan');
  const plan: Say[] = [request => [{tool: 'Write', input: {file_path: planFile(request), content: '1. Add the tax'}}], () => [{tool: 'ExitPlanMode', input: {}}], () => [{text: 'Good'}]];
  model.say = request => plan.shift()!(request);
  await ask('Plan the tax');
  await page.waitForSelector('.ask', {timeout: 15000});
  await english('14-ask-plan');
  await page.click('[data-answer=deny]');
  await done();
});

test('files, git and the terminal', async () => {
  const git = (...args: string[]): string => execFileSync('git', ['-C', folder, ...args], {encoding: 'utf8'});
  await page.click('#top [data-tool=files]');
  await page.click('#tree [data-file="cart.php"]');
  await page.waitForSelector('.cm-content');
  await english('15-editor');
  // Unsaved work is not lost without a question
  await page.click('.cm-line >> nth=1');
  await page.keyboard.type('x');
  await page.waitForSelector('#edit_name .dot');
  await page.click('#settings');
  await page.selectOption('dialog [name=language]', 'th');
  await page.waitForFunction(() => document.querySelectorAll('dialog[open]').length === 2);
  await english('16-unsaved');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector<HTMLSelectElement>('dialog [name=language]')?.value === 'system');
  await page.keyboard.press('Escape');
  await page.click('#edit_save');
  await page.click('#edit_back');

  await page.click('#tools header [data-tool=git]');
  await page.waitForSelector('[data-git=init]');
  await english('17-no-git');
  await page.click('[data-git=init]');
  await english('18-git-init');
  await page.click('dialog .is-main');
  await page.waitForSelector('.changes details');
  for (const [name, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['core.hooksPath', path.join(dir, 'hooks')]]) git('config', name, value);
  await page.fill('#tool_git textarea', 'First');
  await english('19-git');
  await page.click('[data-git=commit]');
  await page.waitForSelector('.commits details');
  for (const what of ['branches', 'more', 'connect']) {
    await page.click(`[data-git=${what}]`);
    await page.waitForSelector('dialog[open]');
    await english('20-git-' + what);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('dialog'));
  }
  await page.click('#tools header [data-tool=terminal]');
  await page.waitForSelector('.xterm-rows');
  await english('21-terminal');
  // What the terminal has shown is there again in the other language
  await page.click('.xterm-screen');
  await page.keyboard.type('echo "sum $((6*7))"\r');
  await page.waitForFunction(() => document.querySelector('.xterm-rows')!.textContent!.includes('sum 42'));
  await page.click('#settings');
  await page.selectOption('dialog [name=language]', 'th');
  await inLanguage('th');
  await page.waitForSelector('dialog.is-settings [name=language]');
  await page.keyboard.press('Escape');
  await page.click('#top [data-tool=terminal]');
  await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent!.includes('sum 42'));
  assert.ok(fs.readFileSync(path.join(folder, 'cart.php'), 'utf8').includes('+='));
  assert.deepEqual(wrong.filter(w => !/status of 401/.test(w)), []);
});

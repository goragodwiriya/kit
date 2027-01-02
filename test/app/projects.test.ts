/** The list of projects in the real window: a new chat in one, and one that is taken off the list */
import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {start, type Started} from './start.ts';

let kit: Started;
before(async () => {
  kit = await start(true);
});
after(() => kit?.close());

test('a new chat in the project that is open: beside its name, and above the chat', async () => {
  const {page} = kit;
  await page.mouse.move(700, 300);
  assert.ok(await page.isVisible('.is-project [data-do=project].is-kept')); // without pointing at it
  await page.click('.is-project [data-do=project].is-kept');
  assert.equal(await page.isVisible('#new_here'), false); // it is a new one
  await kit.ask('คำถามแรก');
  await kit.done();
  assert.equal(await page.innerText('#new_here'), 'แชตใหม่ในโปรเจ็ค');
  await kit.shot('new-here');
  await page.click('#top [data-tool=files]'); // little room is left: the name of the chat needs it more
  await page.waitForSelector('#new_here span', {state: 'hidden'});
  assert.ok(await page.evaluate(() => document.querySelector('#top')!.scrollWidth <= document.querySelector('#top')!.clientWidth));
  await page.click('#tools_close');
  await page.click('#new_here');
  assert.equal(await page.innerText('#title'), 'ร้านค้า · แชตใหม่');
  await kit.ask('คำถามที่สอง');
  await kit.done();
  assert.equal(await page.locator('#list .item.is-in').count(), 2);

  // Outside of a project the button of the list is enough, until the list is hidden
  await page.click('#new');
  await kit.ask('เรื่องอื่น');
  await kit.done();
  assert.equal(await page.isVisible('#new_here'), false);
  await page.keyboard.press('Control+b');
  assert.equal(await page.innerText('#new_here'), 'แชตใหม่');
  await page.click('#new_here');
  assert.equal(await page.innerText('#title'), 'แชตใหม่');
  await page.keyboard.press('Control+b');
});

test('a project that is removed leaves the list; its chats are found, and come back with it', async () => {
  const {page} = kit;
  await page.click('#list .item.is-in [data-do=open]');
  await page.hover('.is-project');
  await page.click('.is-project [data-do=settings]');
  await page.click('dialog [data-extra]');
  await kit.shot('remove-project');
  await page.click('dialog .is-main');
  await page.waitForSelector('.is-project', {state: 'detached'});
  assert.equal(await page.locator('#list .item.is-in').count(), 0);
  assert.equal(await page.innerText('#title'), 'แชตใหม่');
  await kit.shot('removed-project');

  await page.fill('#search', 'คำถามแรก');
  await page.click('#list .item.is-in [data-do=open]');
  await page.fill('#search', '');
  await page.waitForFunction(() => document.querySelectorAll('#list .item.is-in').length === 2); // all of the list again
  await page.click('.is-project [data-do=back]'); // it is there as long as its chat is open
  await page.click('dialog .is-main');
  await page.waitForSelector('.is-project [data-do=settings]', {state: 'attached'});
  await page.click('#new');
  assert.equal(await page.locator('.is-project').count(), 1);
  assert.equal(await page.locator('#list .item.is-in').count(), 2);
  assert.deepEqual(kit.wrong, []);
});

/** A program that the AI has left running, in the real window */
import '../kit.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {after, before, test} from 'node:test';
import {start, type Started} from './start.ts';

let kit: Started;
before(async () => {
  kit = await start(true);
});
after(() => kit?.close());

test('it stands above the box of its chat with a button that ends it, and the chat is marked in the list', async () => {
  const {page, model} = kit;
  const sleeps = (): string => execFileSync('sh', ['-c', 'pgrep -fc "^sleep 51$" || true'], {encoding: 'utf8'}).trim();
  let asked = false;
  model.say = () => {
    if (asked) return [{text: 'The server is up'}];
    asked = true;
    return [{tool: 'Bash', input: {command: 'sleep 51 > server.log 2>&1 &\necho up', description: 'Start the server', dangerouslyDisableSandbox: true}}];
  };
  await page.click('.is-project .name');
  await kit.ask('เปิดเซิร์ฟเวอร์ให้ที');
  await page.click('[data-answer=allow]');
  await page.waitForSelector('#left p');
  await kit.done();
  assert.match(await page.innerText('#left'), /ยังรันอยู่เบื้องหลัง: sleep 51 > server\.log 2>&1 & echo up/);
  assert.match((await page.getAttribute('#left span', 'title'))!, /sleep \(\d+\)/);
  assert.equal(await page.locator('#list .item.is-active .dot.is-left').count(), 1);
  assert.equal(sleeps(), '1');
  await kit.shot('left');

  await page.click('#new');
  await page.waitForSelector('#left', {state: 'hidden'}); // it belongs to the other chat
  await page.click('#list .item.is-in [data-do="open"]');
  await page.click('#left button');
  await page.waitForSelector('#left', {state: 'hidden'});
  assert.equal(await page.locator('#list .dot.is-left').count(), 0);
  assert.equal(sleeps(), '0');
  assert.deepEqual(kit.wrong, []);
});

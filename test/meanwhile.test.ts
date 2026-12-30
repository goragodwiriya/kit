/** What the person says while the AI works */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {chats, model, project, store, talk} from './chats.ts';
import type {Block, Say} from './model.ts';

const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const has = (request: any, text: string): boolean => JSON.stringify(request.messages).includes(text);
const sleep = (seconds: number): Block => ({tool: 'Bash', input: {command: `sleep ${seconds}; echo slept`, description: 'x'}});
/** Says it once, as soon as `when` holds */
const meanwhile = (text: string, when: (chat: string) => boolean): {live: (chat: string) => void; given: () => boolean | undefined} => {
  let given: boolean | undefined;
  return {given: () => given, live: chat => {
    if (given === undefined && when(chat)) given = chats.get(chat).say(text, []);
  }};
};
const steps = (...list: Block[]): Say => () => [list.shift() || {text: 'ไม่มีแล้ว'}];
const runs = (chat: string): boolean => chats.get(chat).live!.parts.some(p => p.kind === 'run' && p.state === 'run');

test('it reads that with its next step, and the answer goes on', async () => {
  const folder = project('steps');
  const say = meanwhile('ใช้สีเขียวด้วย', runs);
  const {done, parts, chat} = await talk({project: folder, say: steps(sleep(1), {text: 'ได้ สีเขียว'}), live: say.live});
  assert.equal(say.given(), true);
  assert.equal(done.error, '');
  assert.deepEqual(parts.map(p => [p.type, p.state]), [['tool', 'ok'], ['said', 'ok'], ['text', undefined]]);
  assert.equal(model.requests.length, 2);
  assert.ok(!has(model.requests[0], 'ใช้สีเขียวด้วย') && has(model.requests[1], 'ใช้สีเขียวด้วย'));
  assert.deepEqual(store.search('ใช้สีเขียวด้วย'), [chat]);
  // It knows that in the next question too, and the whole can be taken back
  await talk({chat, project: folder, text: 'ต่อ', say: steps({text: 'ok'})});
  assert.ok(has(model.requests[0], 'ใช้สีเขียวด้วย'));
  await chats.get(chat).rewind({turn: chats.open(chat).messages[0].turn, dry: false});
  assert.throws(() => chats.open(chat), /ไม่พบแชตนี้/);
});

test('said during the last words, it gets an answer of its own', async () => {
  const say = meanwhile('แล้วพรุ่งนี้ล่ะ', chat => chats.get(chat).live!.parts.some(p => p.type === 'text' && p.text!.length > 20));
  const list = [{text: 'วันนี้ฝนตก '.repeat(40)}, {text: 'พรุ่งนี้แดดออก'}];
  const {done, parts} = await talk({say: () => [list.shift()!], live: say.live});
  assert.equal(done.error, '');
  assert.deepEqual(parts.map(p => p.type), ['text', 'said', 'text']);
  assert.equal(parts[1].state, 'ok');
  assert.equal(parts[2].text, 'พรุ่งนี้แดดออก');
  assert.equal(parts[0].text, 'วันนี้ฝนตก '.repeat(40));
});

test('stopped before it was read: it is not answered, and nothing is lost', async () => {
  const folder = project('stops');
  const say = meanwhile('ยังไม่ได้อ่าน', runs);
  let stopping: Promise<void> | undefined;
  const {done, parts} = await talk({project: folder, say: steps(sleep(20), {text: 'ไม่ควรถึงตรงนี้'}), live: chat => {
    say.live(chat);
    if (say.given()) stopping ||= wait(300).then(() => chats.get(chat).stop());
  }});
  await stopping;
  assert.equal(done.message!.cut, true);
  assert.deepEqual(parts.map(p => [p.type, p.state]), [['tool', 'error'], ['said', 'stopped']]);
  assert.equal(parts[1].text, 'ยังไม่ได้อ่าน');
  await wait(500);
  assert.equal(model.requests.length, 1);
});

test('too late, or while the chat is summed up: it has to be a question of its own', async () => {
  const {chat} = await talk({say: steps({text: 'จบ'})});
  assert.equal(chats.get(chat).say('ช้าไป', []), false);
  const say = meanwhile('ระหว่างย่อ', () => true);
  await talk({chat, text: '/compact', live: say.live, say: async () => {
    await wait(500); // the window hears of it before it is over
    return [{text: '<summary>สรุป</summary>'}];
  }});
  assert.equal(say.given(), false);
});

test('while it waits for approval: read after that', async () => {
  const folder = project('asks', 'default');
  let given = false;
  const {parts, done} = await talk({project: folder, mode: 'default', say: steps({tool: 'Write', input: {file_path: folder + '/b.txt', content: 'x'}}, {text: 'เขียนแล้ว'}), reply: () => {
    given = chats.running[0].say('ชื่อไฟล์ผิดนะ', []);
    return {allow: true};
  }});
  assert.equal(given, true);
  assert.equal(done.error, '');
  assert.ok(has(model.requests[1], 'ชื่อไฟล์ผิดนะ'));
  assert.equal(parts.find(p => p.type === 'said')!.state, 'ok');
});

/** A long chat becomes a summary before the model is full: when that happens is decided by Claude Code, so this shows a new version that does it otherwise */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {model, project, set, talk} from './chats.ts';
import {lastText, type Say} from './model.ts';

const says: Say = async request => {
  if (!/summary/i.test(lastText(request))) return [{text: 'ตอบแล้ว'}];
  await new Promise(resolve => setTimeout(resolve, 300)); // long enough to be seen
  return [{text: '<summary>เราคุยเรื่องร้านค้า</summary>'}];
};
const notes = (parts: {type: string; text?: string}[]): string => parts.filter(p => p.type === 'note').map(p => p.text).join('\n');

for (const [window, short, long] of [[1000000, 150000, 180000], [128000, 80000, 105000], [32000, 15000, 29000]] as const) {
  test(`a model that takes in ${window} tokens`, async () => {
    set.window = window;
    const folder = project(`p${window}`);
    model.tokens = short;
    const {chat, done} = await talk({project: folder, say: says});
    assert.ok(done.message!.full! > 50 && done.message!.full! < 95, String(done.message!.full));
    model.tokens = long;
    const second = await talk({chat, project: folder, say: says});
    assert.equal(notes(second.parts), '', 'too early');
    assert.ok(second.done.message!.full! >= 90, String(second.done.message!.full));
    model.tokens = 10;
    const doing = new Set<string>();
    const third = await talk({chat, project: folder, text: 'ต่อเลย', say: says, doing: what => doing.add(what)});
    assert.equal(third.done.error, '');
    assert.match(notes(third.parts), /ถูกย่อเป็นสรุป/);
    assert.ok(doing.has('compact'), [...doing].join());
    assert.match(JSON.stringify(model.requests.at(-1).messages), /เราคุยเรื่องร้านค้า/);
    assert.ok(third.done.message!.full! < 10);
  });
}

test('the person makes it shorter, also in a chat without a project', async () => {
  set.window = 200000;
  model.tokens = 90000;
  const {chat, done} = await talk({mode: 'chat', text: 'ร้านของฉันชื่อ บ้านสวน', say: says});
  assert.equal(done.message!.full, 54);
  model.tokens = 10;
  const compacted = await talk({chat, mode: 'chat', text: '/compact', say: says});
  assert.equal(compacted.done.error, '');
  assert.match(notes(compacted.parts), /ย่อแชตเป็นสรุปให้โมเดลอ่านต่อแล้ว/);
  await talk({chat, mode: 'chat', text: 'ต่อ', say: says});
  assert.match(JSON.stringify(model.requests.at(-1).messages), /เราคุยเรื่องร้านค้า/);
});

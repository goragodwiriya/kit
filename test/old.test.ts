import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {bringOver, type OldSite} from '../src/main/old.ts';
import {Store} from '../src/main/store.ts';

test('chats of the website come over once, with their sessions, projects and costs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-old-'));
  const agent = path.join(dir, 'agent');
  fs.mkdirSync(path.join(agent, 'chats'), {recursive: true});
  fs.mkdirSync(path.join(agent, 'claude/projects/-x'), {recursive: true});
  fs.writeFileSync(path.join(agent, 'claude/projects/-x/s1.jsonl'), '{}');
  fs.writeFileSync(path.join(agent, 'projects.json'), JSON.stringify([{path: '/x', name: 'X', mode: 'plan', url: '', added: '2026-12-29T00:00:00Z'}]));
  fs.writeFileSync(path.join(agent, 'chats/b.json'), JSON.stringify({session: 's1', at: '', leaf: 'l9', mode: 'acceptEdits', rules: [{toolName: 'Bash'}], turns: [{id: 't1', after: ''}, {id: 't2', after: 'l1'}]}));
  const site: OldSite = {key: '', models: {flash: 'deep/flash', auto: 'openrouter/auto'}, chats: [
    {id: 'a', title: 'A', model: 'auto', updated: '2026-12-28 10:00:00.5+07', messages: [{role: 'user', content: 'hi'}, {role: 'assistant', content: 'hello', model: 'flash', cost: 0.25, steps: [{tool: 'kb find', about: 'x'}]}]},
    {id: 'b', title: 'B', model: 'flash', updated: '2026-12-30 10:00:00+07', messages: [{role: 'user', content: 'one', uid: 't1', agent: '/x'}, {role: 'assistant', content: '', parts: [{type: 'text', text: 'done'}]}, {role: 'user', content: 'two', uid: 't2', agent: '/x'}]}
  ]};
  const store = new Store(path.join(dir, 'kit.db'));
  const home = path.join(dir, 'home');
  assert.deepEqual(bringOver({site, store, home, agent}), {chats: 2, projects: 1});
  assert.deepEqual(bringOver({site, store, home, agent}), {chats: 0, projects: 0});
  assert.deepEqual(store.chats().map(c => [c.id, c.project, c.mode, c.model]), [['b', '/x', 'acceptEdits', 'deep/flash'], ['a', '', 'read', store.settings().model]]);
  const [question, answer] = store.messages('a');
  assert.equal(question.turn, answer.turn);
  assert.equal(answer.cost, 0.25);
  assert.deepEqual(answer.parts!.map(p => p.kind || p.type), ['look', 'text']);
  assert.equal(store.messages('b')[2].after, 'l1');
  assert.deepEqual(store.memory('b'), {session: 's1', at: '', leaf: 'l9', rules: [{toolName: 'Bash'}]});
  assert.ok(fs.existsSync(path.join(home, 'claude/projects/-x/s1.jsonl')));
  store.close();
  fs.rmSync(dir, {recursive: true});
});

/** What the MCP servers of the person say about how to work: Kit asks for it itself, for either engine */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {beforeEach, test} from 'node:test';
import {NO_GUIDANCE, rulesText, skillCalled, valuesFor} from '../src/main/engine/guide.ts';
import type {Skill} from '../src/shared/types.ts';
import {chats, dir, model, project, servers, set, store, talk} from './chats.ts';
import {KIT} from './model.ts';

let file: string;
const says = (now: object): void => fs.writeFileSync(file, JSON.stringify({rules: 'RULE-ONE: answer in Thai', ...now}));
/** What the server noted since the test began */
const log = (): string[] => (fs.existsSync(file + '.log') ? fs.readFileSync(file + '.log', 'utf8').split('\n') : []);
const asked = (): string[] => log().filter(l => l.startsWith('asked ')).map(l => l.slice(6));
const system = (n = 0): string => JSON.stringify(model.requests[n].system);
const names = (n = 0): string[] => (model.requests[n].tools || []).map((t: {name: string}) => t.name);
const ok = () => [{text: 'ok'}];

beforeEach(async () => {
  file = path.join(dir, 'says.json');
  says({});
  fs.rmSync(file + '.log', {force: true});
  store.saveSettings({mcpFollow: {}});
  set.window = 200000;
  if (servers.list().every(s => s.name !== 'guide')) await servers.save({was: '', name: 'guide', type: 'command', what: `"${process.execPath}" "${path.join(import.meta.dirname, 'guideserver.mjs')}"`, secrets: `SAYS=${file}`});
});

test('the rules of the server are there before the model is asked, and come before the files of the project', async () => {
  const folder = project('ruled');
  fs.writeFileSync(path.join(folder, 'CLAUDE.md'), 'FILE-RULE: answer in Latin');
  const {chat, parts, asks} = await talk({project: folder, say: ok});
  assert.deepEqual(asked(), ['ruled']);
  assert.match(system(), /main rules of the user, from their own server \\"guide\\"[\s\S]+CLAUDE\.md[\s\S]+these rules hold[\s\S]+RULE-ONE: answer in Thai/);
  assert.match(JSON.stringify(model.requests[0]), /FILE-RULE/);
  assert.deepEqual(parts.map(p => [p.tool ?? p.text, p.about, p.state, p.out]), [['guide project_context', 'ruled', 'ok', 'RULE-ONE: answer in Thai'], ['ok', undefined, undefined, undefined]]);
  assert.equal(asks.length, 0);

  // The same chat keeps them, which keeps the prompt the same; a new one asks again
  const first = system();
  says({rules: 'RULE-TWO'});
  const next = await talk({chat, project: folder, say: ok});
  assert.equal(system(), first);
  assert.deepEqual(next.parts.map(p => p.text), ['ok']);
  await talk({project: folder, say: ok});
  assert.match(system(), /RULE-TWO/);
  assert.deepEqual(asked(), ['ruled', 'ruled']);
});

test('a skill of the server: called by the person, and opened by the model', async () => {
  const folder = project('skilled');
  const typed = await talk({project: folder, text: '/tidy the cellar', say: ok});
  assert.match(JSON.stringify(model.requests[0].messages), /I call the skill tidy with: the cellar[\s\S]+Tidy it: the cellar\. SKILL-TIDY/);
  assert.equal(chats.open(typed.chat).messages[0].text, '/tidy the cellar');
  await talk({project: folder, text: '/guide:compare "a b" c d', say: ok});
  assert.match(JSON.stringify(model.requests[0].messages), /SKILL-COMPARE \{\\"one\\":\\"a b\\",\\"other\\":\\"c d\\"\}/);

  const steps = [[{tool: 'mcp__kit__skill', input: {skill: 'tidy', args: 'the attic'}}, {tool: 'mcp__kit__skill', input: {skill: 'sing'}}], [{text: 'done'}]];
  const {parts, asks} = await talk({project: folder, say: () => steps.shift() as any});
  assert.match(JSON.stringify(model.requests[0].tools), /- tidy: Makes it tidy\\n- compare: Compares two/);
  assert.match(JSON.stringify(model.requests[1].messages), /Tidy it: the attic\. SKILL-TIDY/);
  assert.match(JSON.stringify(model.requests[1].messages), /There is no skill sing\. There are tidy, compare/);
  assert.equal(asks.length, 0);
  assert.deepEqual(parts.slice(1, 3).map(p => [p.tool, p.state]), [['Skill', 'ok'], ['Skill', 'error']]);
  const [state] = (await chats.checkServers()).filter(s => s.name === 'guide');
  assert.deepEqual([state.state, state.skills!.map(s => s.name)], ['connected', ['tidy', 'compare']]);
});

test('who is followed: servers of this computer, unless the person says otherwise; never in a plain chat', async () => {
  await servers.save({was: '', name: 'far', type: 'http', what: 'https://mcp.example.com/mcp', secrets: ''});
  await servers.save({was: '', name: 'near', type: 'http', what: 'http://localhost:1/mcp', secrets: ''});
  const followed = (): string[] => servers.list().filter(s => s.from === 'kit' && s.follows).map(s => s.name);
  assert.deepEqual(followed(), ['guide', 'near']);
  store.saveSettings({mcpFollow: {guide: false, far: true}});
  assert.deepEqual(followed(), ['far', 'near']);
  await servers.remove('far');
  await servers.remove('near');

  const folder = project('free');
  const {parts} = await talk({project: folder, say: ok});
  assert.deepEqual(asked(), []);
  assert.doesNotMatch(system(), /RULE-ONE/);
  assert.ok(!names().includes('mcp__kit__skill'));
  assert.equal(parts.length, 1);
  await talk({project: folder, text: '/tidy it', say: ok}); // the person may still call it
  assert.match(JSON.stringify(model.requests[0].messages), /SKILL-TIDY/);

  store.saveSettings({mcpFollow: {}});
  await talk({mode: 'read', say: ok}); // no project, so no rules for one
  assert.deepEqual(asked(), []);
  assert.ok(names().includes('mcp__kit__skill'));
  await talk({mode: 'chat', text: '/tidy it', say: ok});
  assert.doesNotMatch(JSON.stringify(model.requests[0]), /SKILL-TIDY|mcp__kit__skill/);
});

test('rules that cannot be had: the person sees it, the model says it, and the next question asks again', async () => {
  const folder = project('unruled');
  says({broken: true});
  const {chat, parts} = await talk({project: folder, say: ok});
  assert.deepEqual([parts[0].tool, parts[0].state], ['guide project_context', 'error']);
  assert.match(system(), /could not be asked \(Error: no rules today\)/);
  says({});
  const next = await talk({chat, project: folder, say: ok});
  assert.equal(next.parts[0].state, 'ok');
  says({gone: true});
  const gone = await talk({project: folder, say: ok});
  assert.deepEqual([gone.parts[0].state, /The database is away/.test(gone.parts[0].out!)], ['error', true]);
  // One that never had rules is only a server that does not start
  await servers.save({was: 'guide', name: 'other', type: 'command', what: servers.list().find(s => s.name === 'guide')!.what, secrets: `SAYS=${file}`});
  assert.deepEqual((await talk({project: folder, say: ok})).parts.map(p => p.text), ['ok']);
  await servers.save({was: 'other', name: 'guide', type: 'command', what: servers.list().find(s => s.name === 'other')!.what, secrets: `SAYS=${file}`});
});

test('a server with nothing to say is started for that only once a day, or after the settings were looked at', async () => {
  const folder = project('quiet');
  says({quiet: true});
  store.set('guides', '{}');
  const starts = async (): Promise<number> => {
    const before = log().filter(l => l === 'start').length;
    await talk({project: folder, say: ok});
    return log().filter(l => l === 'start').length - before;
  };
  assert.equal(await starts(), 2); // once by Kit, once by the engine
  assert.equal(await starts(), 1);
  await chats.checkServers();
  assert.equal(await starts(), 2);
  store.set('guides', store.get('guides')!.replace(/"at":\d+/, '"at":1'));
  assert.equal(await starts(), 2);
  store.set('guides', '{}');
});

test('an answer with only the rules in it is none: the question goes back into the box, or the error is told', async () => {
  const folder = project('silent');
  const failed = await talk({project: folder, say: () => ({status: 400, error: 'No such thing'})});
  assert.equal(failed.done.message, null);
  assert.match(failed.done.error, /No such thing/);
  says({slow: 2000});
  const stopped = await talk({project: folder, say: ok, doing: what => what === 'rules' && void chats.running[0]?.stop()});
  assert.deepEqual([stopped.done.message, stopped.done.error, model.requests.length], [null, '', 0]);
  says({});
  const again = await talk({chat: failed.chat, project: folder, say: ok});
  assert.deepEqual(again.parts.map(p => p.tool ?? p.text), ['guide project_context', 'ok']);
});

test('long rules are cut to what the model takes in, and helpers get them too', {skip: !KIT && 'only of Kit’s own engine'}, async () => {
  const folder = project('helped');
  says({rules: 'RULE-ONE ' + 'x'.repeat(40000) + ' RULE-LAST'});
  set.window = 32000;
  await talk({project: folder, say: ok});
  assert.match(system(), /RULE-ONE[\s\S]+cut here: read the rest/);
  assert.doesNotMatch(system(), /RULE-LAST/);
  set.window = 200000;
  const steps = [[{tool: 'Agent', input: {subagent_type: 'helper', description: 'x', prompt: 'Do it'}}], [{text: 'did it'}], [{text: 'done'}]];
  await talk({project: folder, say: () => steps.shift() as any});
  assert.match(system(1), /one part of the work of another engineer[\s\S]+RULE-LAST/);
});

test('names of skills and what is given with them', () => {
  const skill = (name: string, takes: string[] = ['args'], server = 'kb'): Skill => ({name, server, about: '', takes});
  const skills = [skill('review'), skill('review', [], 'other'), skill('new-skill')];
  assert.deepEqual(skillCalled('/review', skills), {skill: skills[0], said: ''});
  assert.equal(skillCalled('/other:review x', skills)!.skill, skills[1]);
  assert.equal(skillCalled(' /new-skill a\nb ', skills)!.said, 'a\nb');
  for (const text of ['review', '/home/me/review', '/unknown x', 'see /review']) assert.equal(skillCalled(text, skills), null);
  assert.deepEqual(valuesFor(skill('a'), ' all of "it" '), {args: 'all of "it"'});
  assert.deepEqual(valuesFor(skill('a', ['x', 'y']), 'one'), {x: 'one'});
  assert.deepEqual(valuesFor(skill('a', []), 'one'), {});
  assert.equal(rulesText(NO_GUIDANCE, 1000), '');
});

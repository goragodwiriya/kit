/** What .claude of a project says to Kit's own engine: hooks, agents, skills and environment, and files that the person names */
import './kit.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import {alive, chats, dir, model, play, project, put, servers, started, store, talk, told, until, use} from './chats.ts';
import {lastText, type Say} from './model.ts';

const SETTINGS = '.claude/settings.json';
const write = (folder: string, name = 'n.txt') => use('Write', {file_path: path.join(folder, name), content: 'n'});
const has = (folder: string, name: string): boolean => fs.existsSync(path.join(folder, name));
const command = (line: string, more = {}) => ({hooks: [{type: 'command', command: line, ...more}]});
const says = (output: object): string => `echo '${JSON.stringify(output)}'`;
const allOf = (request: any): string => JSON.stringify(request);
const noted = (folder: string): string[] => (has(folder, 'log') ? fs.readFileSync(path.join(folder, 'log'), 'utf8').trim().split('\n') : []);
/** The model of the chat answers one after another; what a hook asks it is answered by judge */
const judged = (judge: string, ...answers: Parameters<typeof play>): {say: Say; asked: string[]} => {
  const asked: string[] = [];
  const next = play(...answers);
  return {asked, say: r => {
    if (!/^You check one thing/.test(r.system[0].text)) return next(r);
    asked.push(lastText(r));
    return [{text: judge}];
  }};
};

test('a hook asks a model: no ends the answer, or is told to the model', async () => {
  const folder = project('judge');
  const ask = (more = {}) => ({PreToolUse: [{matcher: 'Write', hooks: [{type: 'prompt', prompt: 'Is this right? $ARGUMENTS It costs \\$ARGUMENTS', ...more}]}]});
  put(folder, {[SETTINGS]: JSON.stringify({hooks: ask()})});
  const no = judged('```json\n{"ok": false, "reason": "no new files"}\n```', [write(folder)], [{text: 'went on'}]);
  const ended = await talk({project: folder, say: no.say});
  assert.match(no.asked[0], /^Is this right\? \{.*"tool_name":"Write".*\} It costs \$ARGUMENTS$/);
  assert.equal(ended.done.message!.error, 'no new files');
  assert.deepEqual(ended.parts.map(p => [p.tool, p.state, p.out]), [['Write', 'error', 'no new files']]);

  put(folder, {[SETTINGS]: JSON.stringify({hooks: ask({continueOnBlock: true})})});
  const on = await talk({chat: ended.chat, project: folder, say: judged('{"ok": false, "reason": "no new files"}', [write(folder)], [{text: 'went on'}]).say});
  assert.equal(on.done.message!.error, undefined);
  assert.equal(on.parts.at(-1)!.text, 'went on');
  assert.ok(!has(folder, 'n.txt'));

  const yes = await talk({project: folder, say: judged('{"ok": true}', [write(folder)]).say});
  assert.equal(yes.asks.length, 0);
  assert.ok(has(folder, 'n.txt'));
  // It said nothing that can be read: nobody has looked at it, so the person does
  const odd = await talk({project: folder, reply: () => ({allow: false}), say: judged('I am not sure', [write(folder, 'odd.txt')]).say});
  assert.equal(odd.asks.length, 1);
  assert.ok(!has(folder, 'odd.txt'));

  put(folder, {[SETTINGS]: JSON.stringify({hooks: {Stop: [{hooks: [{type: 'prompt', prompt: 'All done?'}]}]}})});
  let n = 0;
  const stop = await talk({project: folder, say: r => (/^You check/.test(r.system[0].text) ? [{text: n++ ? '{"ok": true}' : '{"ok": false, "reason": "the tests are missing"}'}] : [{text: 'I am done'}])});
  assert.equal(n, 2);
  assert.match(allOf(model.requests), /All done\?[^"]*\{[^}]*last_assistant_message[\s\S]*not done: the tests are missing/);
  assert.equal(stop.done.message!.error, undefined);
});

test('which hooks run: by name, by expression and by rule; what they cannot do is said', async () => {
  const folder = project('which');
  const log = (name: string) => command(`echo ${name} >> log`);
  put(folder, {
    [SETTINGS]: JSON.stringify({
      env: {SHOP: 'pens', COUNT: 3, LD_PRELOAD: './x.so'},
      hooks: {
        PreToolUse: [
          {matcher: 'Edit, Write', ...log('list')}, {matcher: 'rite', ...log('part-of-a-name')}, {matcher: '.*rite$', ...log('expression')}, {matcher: '^Edit', ...log('other')},
          {matcher: 'Bash', hooks: [{type: 'command', if: 'Bash(git push *)', command: 'echo "no pushing" >&2; exit 2'}]},
          {matcher: 'Read', hooks: [{type: 'command', command: process.execPath, args: ['${CLAUDE_PROJECT_DIR}/gone.js'], onFailure: 'block'}]},
          {matcher: 'Glob', hooks: [{type: 'command', command: process.execPath, args: ['${CLAUDE_PROJECT_DIR}/gone.js']}]},
          {matcher: 'Grep', hooks: [{type: 'http', url: 'http://localhost:9'}]}
        ],
        PermissionRequest: [log('asked')], Notification: [log('never')], Stop: [command(says({continue: false, stopReason: 'enough for today'}))]
      }
    }),
    '.claude/skills/guarded/SKILL.md': '---\nname: guarded\ndescription: x\nhooks:\n  PreToolUse:\n    - matcher: Bash\n---\nx'
  });
  const {asks, done, parts} = await talk({project: folder, say: play([write(folder)], [use('Bash', {command: 'echo "$SHOP $COUNT [$LD_PRELOAD]"'}), use('Bash', {command: 'true && git push origin'}), use('Read', {file_path: 'a.txt'}), use('Glob', {pattern: '*.txt'})], [{text: 'done'}])});
  // Without a sandbox the person is asked about the first command, and only then a hook hears of it
  assert.equal(asks.length, chats.sandbox ? 0 : 1);
  assert.deepEqual(noted(folder).sort(), [...asks.map(() => 'asked'), 'expression', 'list']); // they run side by side
  assert.match(told(1), /pens 3 \[\][\s\S]*no pushing[\s\S]*Cannot find module[\s\S]*n\.txt/);
  assert.equal(done.message!.error, 'enough for today');
  const note = parts.find(p => p.type === 'note')!.text!;
  for (const name of ['hook PreToolUse (http)', 'hook Notification (command)', 'env LD_PRELOAD', 'hooks: guarded']) assert.ok(note.includes(name), name);
  assert.ok(!note.includes('SHOP'));
});

test('hooks that answer for the person: they allow and forbid, but not what Kit itself wants to be asked', async () => {
  const folder = project('answers', 'default');
  const decide = (decision: object) => command(says({hookSpecificOutput: {hookEventName: 'PermissionRequest', decision}}));
  put(folder, {[SETTINGS]: JSON.stringify({hooks: {PermissionRequest: [
    {matcher: 'Write', ...decide({behavior: 'allow', updatedPermissions: [{type: 'addRules', behavior: 'allow', rules: [{toolName: 'Edit', ruleContent: '/a.txt'}]}]})},
    {matcher: 'NotebookEdit', ...decide({behavior: 'deny', message: 'no notebooks here'})}, {matcher: 'Bash|AskUserQuestion', ...decide({behavior: 'allow'})}
  ]}}), 'b.ipynb': '{"cells":[{"id":"x","cell_type":"code","source":[]}],"nbformat":4,"nbformat_minor":5}', 'keep/k.txt': 'k'});
  const question = {questions: [{question: 'Blue?', options: [{label: 'yes'}, {label: 'no'}]}]};
  const {asks} = await talk({project: folder, mode: 'default', reply: () => ({allow: false}), say: play(
    [write(folder), use('Read', {file_path: 'a.txt'}), use('Read', {file_path: 'b.ipynb'})],
    [use('Edit', {file_path: 'a.txt', old_string: 'one', new_string: 'three'}), use('NotebookEdit', {notebook_path: 'b.ipynb', cell_id: 'x', new_source: 'y'}), use('Bash', {command: 'rm -rf keep', dangerouslyDisableSandbox: true}), use('AskUserQuestion', question)]
  )});
  assert.ok(has(folder, 'n.txt'));
  assert.match(fs.readFileSync(path.join(folder, 'a.txt'), 'utf8'), /^three/);
  assert.match(told(1), /no notebooks here/);
  assert.ok(has(folder, 'keep/k.txt'));
  assert.deepEqual(asks.map(a => a.kind), ['run', 'question']);
});

test('a slow hook does not keep the person waiting, and whoever answers first decides', async () => {
  const folder = project('slow', 'default');
  const allow = says({hookSpecificOutput: {decision: {behavior: 'allow'}}});
  put(folder, {[SETTINGS]: JSON.stringify({hooks: {PermissionRequest: [command(`sleep 43; ${allow}`)]}})});
  const began = Date.now();
  let hook: number[] = [];
  const {asks} = await talk({project: folder, mode: 'default', say: play([write(folder)]), reply: () => {
    hook = started('sleep 43');
    return {allow: true};
  }});
  assert.equal(asks.length, 1);
  assert.ok(has(folder, 'n.txt') && Date.now() - began < 15000);
  // Nobody waits for it any more, so it ends with the answer
  assert.equal(hook.length, 1);
  assert.ok(await until(() => !alive(hook).length, 5000), 'the hook still runs');
});

test('hooks at the start and the end, also of helpers', async () => {
  const folder = project('ends');
  put(folder, {
    '.claude/agents/poet.md': '---\nname: poet\ndescription: Writes poems\ndisallowedTools: Write, Bash(git push *), mcp__notes\n---\nYou write poems.',
    [SETTINGS]: JSON.stringify({hooks: {
      SessionStart: [{matcher: 'startup|resume', ...command('echo start >> log; echo The sprint ends on Friday')}, {matcher: 'compact', ...command('echo short >> log; echo The sprint is short')}],
      SessionEnd: [command('echo end >> log')],
      SubagentStart: [{matcher: 'poet', ...command(says({hookSpecificOutput: {additionalContext: 'Poems rhyme here'}}))}, {matcher: 'Explore', ...command('echo explore >> log')}],
      SubagentStop: [{matcher: 'poet', ...command('if [ -e seen ]; then exit 0; fi; touch seen; echo "it does not rhyme" >&2; exit 2')}]
    }})
  });
  const was = store.settings();
  await servers.save({was: '', name: 'notes', type: 'command', what: `${process.execPath} ${path.join(import.meta.dirname, 'mcpserver.mjs')}`, secrets: ''});
  try {
    const {chat} = await talk({project: folder, say: play(
      [use('Agent', {description: 'x', prompt: 'about shops', subagent_type: 'poet'})], [{text: 'Roses are red'}], [{text: 'Roses are red, shops are not dead'}],
      [use('Agent', {description: 'x', prompt: 'find it', subagent_type: 'explore'})], [{text: 'found'}]
    )});
    const poet = model.requests[1];
    assert.match(lastText(poet), /Poems rhyme here[\s\S]*about shops/);
    const names: string[] = poet.tools.map((t: any) => t.name);
    assert.ok(names.includes('Read') && names.includes('Edit') && !names.some(n => ['Write', 'Bash'].includes(n) || n.startsWith('mcp__notes')), names.join());
    assert.ok(model.requests[0].tools.some((t: any) => t.name === 'mcp__notes__look'));
    assert.match(lastText(model.requests[2]), /it does not rhyme/);
    assert.match(lastText(model.requests[3]), /shops are not dead/);
    assert.deepEqual(noted(folder), ['start', 'explore', 'end']);

    await talk({chat, project: folder, text: 'go on', say: play()});
    assert.equal(allOf(model.requests[0].messages).split('ends on Friday').length, 2); // said again, and there only once
    await talk({chat, project: folder, text: '/compact', say: play([{text: '<summary>poems</summary>'}])});
    await talk({chat, project: folder, text: 'go on', say: play()});
    assert.match(allOf(model.requests[0].messages), /poems[\s\S]*The sprint is short[\s\S]*ends on Friday/);
    assert.deepEqual(noted(folder).slice(3), ['start', 'end', 'start', 'short', 'end', 'start', 'end']);
  } finally {
    await servers.remove('notes');
    store.saveSettings({mcpOff: was.mcpOff, mcpTrust: was.mcpTrust});
  }
});

test('a helper uses the tools of servers that it has looked up', async () => {
  const folder = project('lookup');
  const file = path.join(dir, 'lots.mjs');
  const tools = Array.from({length: 120}, (_, i) => ({name: `tool_${i}`, description: `Does number ${i}. ${'It has much to say about that. '.repeat(10)}`, inputSchema: {type: 'object', properties: {}}, annotations: {readOnlyHint: true}}));
  fs.writeFileSync(file, fs.readFileSync(path.join(import.meta.dirname, 'mcpserver.mjs'), 'utf8').replace(/const tools = [\s\S]*?\n\];/, () => `const tools = ${JSON.stringify(tools)};`).replace("'written'", "'did ' + params.name"));
  const was = store.settings();
  await servers.save({was: '', name: 'lots', type: 'command', what: `${process.execPath} ${file}`, secrets: ''});
  try {
    await talk({project: folder, say: play([use('Agent', {description: 'x', prompt: 'do it', subagent_type: 'helper'})], [use('ToolSearch', {query: 'select:mcp__lots__tool_7'})], [use('mcp__lots__tool_7', {})], [{text: 'it did'}])});
    assert.match(told(2), /did tool_7/);
  } finally {
    await servers.remove('lots');
    store.saveSettings({mcpOff: was.mcpOff, mcpTrust: was.mcpTrust});
  }
});

test('files that the person names come with the question', async () => {
  const folder = project('named');
  put(folder, {
    'src/long.txt': Array.from({length: 40}, (_, i) => `line-${i + 1}-here`).join('\n'), 'my notes.txt': 'notes-of-mine', 'แผน.txt': 'the-thai-plan', 'src/CLAUDE.md': 'In src nothing is public.',
    'huge.txt': 'huge-text '.repeat(20000), '.env': 'KEY=geheim', 'private/p.txt': 'geheim', 'pic.png': 'x', [SETTINGS]: JSON.stringify({permissions: {deny: ['Read(./private/**)']}})
  });
  fs.writeFileSync(path.join(folder, 'pic.png'), model.picture);
  const {asks} = await talk({project: folder, say: play([use('Edit', {file_path: 'a.txt', old_string: 'one', new_string: 'three'})]),
    text: 'อธิบาย@a.txtหน่อย, and (@src/long.txt#L3-4). See @"my notes.txt" @แผน.txt @src @huge.txt @.env @private/p.txt @private @pic.png me@gone.txt @media @/ @nothing.js'});
  const [first] = model.requests;
  const text = lastText(first);
  assert.match(text, /1\tone\n2\ttwo[\s\S]*3\tline-3-here\n4\tline-4-here\n[\s\S]*nothing is public[\s\S]*notes-of-mine[\s\S]*the-thai-plan[\s\S]*CLAUDE\.md\nlong\.txt\n[\s\S]*Too long/);
  assert.doesNotMatch(text, /line-5-here|huge-text|geheim|p\.txt\n/);
  assert.equal(first.messages.at(-1).content.filter((c: any) => c.type === 'image').length, 1);
  assert.match(text, /\nอธิบาย@a\.txtหน่อย[^\n]*$/);
  assert.match(told(0), /Changed/); // it has read the file
  assert.equal(asks.length, 0);

  await talk({text: `see @${path.join(folder, 'a.txt')}`, mode: 'read', say: play()});
  assert.match(lastText(model.requests[0]), /three/);
  await talk({text: `see @${path.join(folder, 'a.txt')}`, say: play()}); // a chat that opens no files
  assert.doesNotMatch(lastText(model.requests[0]), /three/);
});

test('commands in a skill: what they print stands in it', async () => {
  const folder = project('printed');
  const skill = (name: string, body: string, head = ''): Record<string, string> => ({[`.claude/skills/${name}/SKILL.md`]: `---\nname: ${name}\ndescription: about ${name}\n${head}---\n${body}`});
  put(folder, {
    ...skill('state', 'Now: !`echo "n=$((40+2))"` KEY=!`echo no` and $0 of $1, not \\$1.00\n```!\necho first\ncat ${CLAUDE_SKILL_DIR}/more.txt\n```\nNone: !`grep nothing a.txt` End.'),
    '.claude/skills/state/more.txt': 'from-its-folder', ...skill('named', 'Fix $issue on $branch.', 'arguments: [issue, branch]\n'), ...skill('bad', 'x !`echo oh; exit 3` y'), ...skill('wipe', 'x !`rm -rf src` y'), 'src/a.js': 'x'
  });
  const {parts} = await talk({project: folder, text: '/state "red pens" \'!`echo sneaky`\'', say: play([{text: 'Half an ans'}, {lost: true}], [use('Skill', {skill: 'named', args: '12 main'}), use('Skill', {skill: 'bad'})])});
  const text = lastText(model.requests[0]);
  assert.match(text, /Now: n=42 KEY=!`echo no` and red pens of !`echo sneaky`, not \$1\.00\nfirst\nfrom-its-folder\nNone: {2}End\./);
  assert.doesNotMatch(text, /Given with it/);
  assert.deepEqual(parts.map(p => p.command).filter(Boolean).slice(0, 3), ['echo "n=$((40+2))"', `echo first\ncat ${folder.replaceAll('\\', '/')}/.claude/skills/state/more.txt`, 'grep nothing a.txt']);
  assert.match(told(1), /Fix 12 on main\.[\s\S]*was not opened[\s\S]*oh\n\[Exit code 3\]/);

  const wipe = await talk({project: folder, text: '/wipe', reply: () => ({allow: false}), say: play()}); // the person is asked as always
  assert.equal(wipe.asks.length, 1);
  assert.match(wipe.done.message!.error!, /was not opened/);
  assert.ok(has(folder, 'src/a.js') && !model.requests.length);

  put(folder, {[SETTINGS]: '{"disableSkillShellExecution": true}'});
  await talk({project: folder, text: '/state', say: play()});
  assert.match(lastText(model.requests[0]), /do not let skills run commands/);
});

test('what a skill lends and takes away holds until the next question', async () => {
  const folder = project('lent', 'default');
  const other = path.join(dir, 'elsewhere.txt');
  put(folder, {
    '.claude/skills/tidy/SKILL.md': '---\nname: tidy\ndescription: tidies\nallowed-tools: Write Edit(a.txt), Bash\ndisallowed-tools: WebFetch\n---\nTidy up.',
    '.claude/skills/hand/SKILL.md': '---\nname: hand\ndescription: by hand\ndisable-model-invocation: true\n---\nBy hand.'
  });
  const no = () => ({allow: false});
  const {chat, asks} = await talk({project: folder, mode: 'default', reply: no, text: '/tidy', say: play(
    [write(folder), use('Read', {file_path: 'a.txt'}), use('Skill', {skill: 'hand'})],
    [use('Edit', {file_path: 'a.txt', old_string: 'one', new_string: 'three'}), use('Write', {file_path: path.join(folder, SETTINGS), content: '{}'}), use('Write', {file_path: other, content: 'x'}), use('Bash', {command: 'touch out', dangerouslyDisableSandbox: true}), use('WebFetch', {url: 'https://example.com', prompt: 'what'})]
  )});
  assert.ok(has(folder, 'n.txt') && fs.readFileSync(path.join(folder, 'a.txt'), 'utf8').startsWith('three'));
  assert.match(told(0), /no skill hand that you may open/);
  assert.match(told(1), /does not allow WebFetch/);
  assert.deepEqual([has(folder, SETTINGS), fs.existsSync(other), has(folder, 'out')], [false, false, false]);
  assert.equal(asks.length, 3);
  const next = await talk({chat, project: folder, mode: 'default', reply: no, text: 'more', say: play([write(folder, 'm.txt')])});
  assert.equal(next.asks.length, 1);
});

test('without a sandbox a skill lends single commands, but not all of them', async () => {
  const folder = project('loose', 'default');
  const skill = (name: string, tools: string): Record<string, string> => ({[`.claude/skills/${name}/SKILL.md`]: `---\nname: ${name}\ndescription: x\nallowed-tools: ${tools}\n---\nx`});
  put(folder, {...skill('all', 'Bash, PowerShell'), ...skill('one', 'Bash(touch in*)')});
  const was = chats.sandbox;
  Object.assign(chats, {sandbox: false});
  try {
    const run = (text: string, ...files: string[]) => talk({project: folder, mode: 'default', text, reply: () => ({allow: false}), say: play(files.map(f => use('Bash', {command: `touch ${f}`})))});
    assert.equal((await run('/all', 'out')).asks.length, 1);
    assert.equal((await run('/one', 'inside', 'out')).asks.length, 1);
    assert.deepEqual([has(folder, 'inside'), has(folder, 'out')], [true, false]);
  } finally {
    Object.assign(chats, {sandbox: was});
  }
});

test('a skill that a helper does: it sees nothing of the chat, and only its answer comes back', async () => {
  const folder = project('forks', 'default');
  put(folder, {'.claude/skills/far/SKILL.md': '---\nname: far\ndescription: looks far\ncontext: fork\nagent: Explore\nallowed-tools: Read\nmodel: test/other\n---\nLook far for $ARGUMENTS.'});
  const byModel = await talk({project: folder, mode: 'default', text: 'the secret plan', say: play([use('Skill', {skill: 'far', args: 'pens'})], [use('Read', {file_path: 'a.txt'})], [{text: 'pens are in a.txt'}], [{text: 'done'}])});
  const [, helper] = model.requests;
  assert.match(lastText(helper), /Look far for pens\.$/);
  assert.equal(helper.model, 'test/other');
  assert.doesNotMatch(allOf(helper), /the secret plan/);
  assert.ok(!helper.tools.some((t: any) => t.name === 'Write'));
  assert.match(lastText(model.requests[3]), /^pens are in a\.txt$/);
  assert.equal(byModel.parts[0].inner!.count, 1);

  const byHand = await talk({project: folder, mode: 'default', text: '/far ink', say: play([{text: 'no ink'}], [{text: 'There is none'}])});
  assert.match(lastText(model.requests[1]), /skill far\. A helper has done[\s\S]*no ink/);
  assert.deepEqual(byHand.parts.map(p => p.tool || p.text), ['Skill', 'There is none']);
  // A helper sends no others: it gets the text
  await talk({project: folder, mode: 'default', say: play([use('Agent', {description: 'x', prompt: 'go', subagent_type: 'helper'})], [use('Skill', {skill: 'far', args: 'it'})], [{text: 'ok'}])});
  assert.match(told(1), /Look far for it\./);
});

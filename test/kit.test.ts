/** What only Kit's own engine has to prove: the tests that it shares with Claude Code are in *.kit.test.ts */
import './kit.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {test} from 'node:test';
import {refusalOf, markdownOf} from '../src/main/engine/kit/tools/web.ts';
import {commandsIn, fileFits, folderRule, onlyLooks, ruleFits, ruleForCommand, ruleOf, textOf} from '../src/main/engine/kit/rules.ts';
import {alive, chats, dir, model, once, play, project, put, relay, servers, started, store, talk, told, until, use} from './chats.ts';
import {lastText, WINDOWS, type Block} from './model.ts';

const edit = (file: string, old_string: string, new_string: string, more = {}): Block => use('Edit', {file_path: file, old_string, new_string, ...more});
const sandboxed = {skip: WINDOWS || process.platform !== 'linux' ? 'there is no sandbox here' : false};

test('rules: what a command does, what only looks, and what "do not ask again" allows', () => {
  const words = (line: string) => commandsIn(line)?.commands.map(c => c.words.join(' '));
  assert.deepEqual(words('npm test && git commit -m "a; b" | tail -5; ls # no'), ['npm test', 'git commit -m a; b', 'tail -5', 'ls']);
  assert.equal(commandsIn('ls > a.txt')!.writes, true);
  assert.equal(commandsIn('ls > /dev/null 2>&1')!.writes, false);
  for (const odd of ['echo $(rm x)', 'echo `rm x`', 'for f in *; do rm $f; done', 'eval x', 'A=1 ls', '$X', 'cat <<E\nx\nE', '(rm x)', 'echo "a', 'if true; then rm x; fi']) assert.equal(commandsIn(odd), null, odd);

  const folder = path.resolve('/work/shop');
  for (const line of ['ls -la', 'git status', 'git diff HEAD~1 -- src', 'cat a.txt | head -3', 'cd src && ls', 'wc -l src/a.js']) assert.ok(onlyLooks(line, folder), line);
  for (const line of ['rm a', 'cat ../other/a', 'cat /etc/passwd', 'cat ~/.ssh/id', 'cat .e*', 'sort -o a b', 'git log --output=x', 'git push', 'ls > x', 'cat $HOME/x', 'find . -delete', 'sed -i s/a/b/ a', 'git diff --ext-diff']) assert.ok(!onlyLooks(line, folder), line);

  const allows = (rule: string, line: string) => ruleFits([ruleOf(rule)], 'Bash', {command: line}, folder, true);
  assert.ok(allows('Bash(npm test:*)', 'npm test -- a.js') && allows('Bash(npm run *)', 'npm run build') && allows('Bash(npm test:*)', 'npm test | tail -3'));
  assert.ok(!allows('Bash(npm test:*)', 'npm test; rm -rf x') && !allows('Bash(npm test:*)', 'npm tests') && !allows('Bash(npm test:*)', 'npm test > x') && !allows('Bash(npm test:*)', 'npm test $(rm x)'));
  const forbids = (line: string) => ruleFits([ruleOf('Bash(git push:*)')], 'Bash', {command: line}, folder, false);
  assert.ok(forbids('git push') && forbids('ls && git push origin') && forbids('x=$(git push)') && !forbids('git status'));
  assert.deepEqual(ruleForCommand('Bash', 'npm test -- x && git status', folder)!.map(textOf), ['Bash(npm test:*)']);
  assert.deepEqual(ruleForCommand('Bash', 'node x.js', folder)!.map(textOf), ['Bash(node x.js)']);

  if (WINDOWS) return;
  assert.ok(fileFits('src/**', '/work/shop/src/a/b.js', folder) && fileFits('*.env', '/work/shop/a/b.env', folder) && fileFits('//etc/**', '/etc/x', folder) && fileFits('~/notes/*.md', path.join(os.homedir(), 'notes/a.md'), folder));
  assert.ok(!fileFits('/src/**', '/work/shop/lib/src/a.js', folder) && !fileFits('src/**', '/work/other/src/a', folder));
  assert.ok(fileFits(folderRule('/tmp/x'), '/tmp/x/y/z', folder) && !fileFits(folderRule('/tmp/x'), '/tmp/xy', folder));
});

test('files: read before they are changed, in their own letters, and only where they may be', async () => {
  const folder = project('files');
  const at = (name: string): string => path.join(folder, name);
  put(folder, {'win.txt': 'one\r\ntwo\r\n', 'twice.txt': 'x = 1\nx = 1\n', 'quotes.txt': 'say “hi” now\n', '.env': 'KEY=geheim\n', 'settings/database.php': 'geheim'});
  fs.writeFileSync(at('thai.txt'), Buffer.from([0xca, 0xc7, 0xd1, 0xca, 0xb4, 0xd5, 0x0a])); // สวัสดี as one byte for each letter
  const reads = ['a.txt', 'win.txt', 'twice.txt', 'quotes.txt', 'thai.txt', '.env'].map(f => use('Read', {file_path: at(f)}));
  let n = 0;
  const {parts, asks} = await talk({project: folder, say: () => {
    n++;
    if (n === 1) return [use('Write', {file_path: at('a.txt'), content: 'uno'}), edit(at('a.txt'), 'onw', 'uno')];
    if (n === 2) return reads;
    if (n === 3) return [edit(at('win.txt'), 'two', 'zwei\ndrei'), edit(at('twice.txt'), 'x = 1', 'x = 2'), edit(at('quotes.txt'), 'say "hi"', 'say "ho"'), edit(at('thai.txt'), 'สวัสดี', 'สวัสดีครับ'), use('Grep', {pattern: 'geheim', glob: '.env*', output_mode: 'content'}), use('Glob', {pattern: 'settings/*'})];
    if (n === 4) {
      fs.writeFileSync(at('a.txt'), 'changed by the person\n');
      return [edit(at('a.txt'), 'changed', 'lost'), edit(at('twice.txt'), 'x = 1', 'x = 2', {replace_all: 'true'}), use('Write', {file_path: at('new/deep.txt'), content: 'fresh'}), edit(at('thai.txt'), 'ครับ', '→')];
    }
    return [{text: 'done'}];
  }});
  assert.equal(asks.length, 0);
  assert.match(told(0), /not read .*a\.txt yet[\s\S]+not read .*a\.txt yet/);
  assert.match(told(1), /1\tone\n2\ttwo[\s\S]+สวัสดี[\s\S]+windows-874[\s\S]+closed to you/);
  assert.doesNotMatch(JSON.stringify(model.requests.map(r => r.messages)), /KEY=geheim|database\.php/);
  assert.match(told(2), /in the file 2 times/);
  assert.match(told(3), /changed since you read it[\s\S]+Changed .*twice\.txt[\s\S]+Created .*deep\.txt[\s\S]+has no "→"/);
  assert.equal(fs.readFileSync(at('win.txt'), 'utf8'), 'one\r\nzwei\r\ndrei\r\n');
  assert.equal(fs.readFileSync(at('twice.txt'), 'utf8'), 'x = 2\nx = 2\n');
  assert.equal(fs.readFileSync(at('quotes.txt'), 'utf8'), 'say "ho" now\n');
  assert.equal(new TextDecoder('windows-874').decode(fs.readFileSync(at('thai.txt'))), 'สวัสดีครับ\n');
  assert.equal(fs.readFileSync(at('a.txt'), 'utf8'), 'changed by the person\n');
  assert.equal(parts.filter(p => p.kind === 'edit' && p.state === 'ok').length, 5);
});

test('files: outside of the project, and what decides what programs do there, is asked about in every mode', async () => {
  const folder = project('outside');
  const other = path.join(dir, 'other.txt');
  const link = path.join(folder, 'link');
  if (!WINDOWS) fs.symlinkSync(dir, link);
  const {asks} = await talk({project: folder, say: play([use('Write', {file_path: other, content: 'x'}), use('Write', {file_path: path.join(folder, '.claude/settings.json'), content: '{}'}), ...(WINDOWS ? [] : [use('Write', {file_path: path.join(link, 'through.txt'), content: 'x'})])]), reply: () => ({allow: false})});
  assert.equal(asks.length, WINDOWS ? 2 : 3);
  assert.ok(asks.every(a => !a.always));
  assert.ok(!fs.existsSync(other) && !fs.existsSync(path.join(dir, 'through.txt')) && !fs.existsSync(path.join(folder, '.claude/settings.json')));
});

test('a notebook: its cells are read, changed, added and deleted', async () => {
  const folder = project('book');
  const file = path.join(folder, 'a.ipynb');
  fs.writeFileSync(file, JSON.stringify({cells: [{cell_type: 'code', id: 'aa', metadata: {}, source: ['1 + 1'], outputs: [{output_type: 'execute_result', data: {'text/plain': ['2']}}], execution_count: 1}, {cell_type: 'markdown', id: 'bb', metadata: {}, source: ['# x']}], metadata: {}, nbformat: 4, nbformat_minor: 5}, null, 1));
  const change = (more: object): Block => use('NotebookEdit', {notebook_path: file, new_source: '', ...more});
  await talk({project: folder, say: play([use('Read', {file_path: file})], [change({cell_id: 'aa', new_source: '2 + 2\n3'}), change({cell_id: 'aa', new_source: 'between', cell_type: 'markdown', edit_mode: 'insert'}), change({cell_id: 'bb', edit_mode: 'delete'})])});
  assert.match(told(0), /<cell id="aa" type="code">\n2\t1 \+ 1\n3\t<\/cell>\n4\t<output>\n5\t2/);
  const {cells} = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(cells.map((c: any) => [c.cell_type, c.source.join(''), c.outputs]), [['code', '2 + 2\n3', []], ['markdown', 'between', undefined]]);
});

test('the sandbox holds commands: what they write, read and reach, and it cannot be written away', sandboxed, async () => {
  const folder = project('cage');
  const outside = path.join(os.homedir(), `.kit-test-${process.pid}`);
  const run = (command: string): Block => use('Bash', {command, description: 'x'});
  const nap = `30.${process.pid}`; // no other program sleeps as long
  const {asks} = await talk({project: folder, say: play(
    [run('echo in > in.txt; pwd; mkdir -p sub; cd sub')],
    [run('pwd; cd /')],
    [run(`touch ${outside}; echo "code $?"`)],
    [run('mkdir -p .claude; echo "{}" > .claude/settings.json; echo x > .mcp.json; ls -A .claude')],
    [run(`cat ${path.join(dir, 'home/kit.db')} ${path.join(dir, 'home')}/kit.db-wal`)],
    [run('env | sort; cat /proc/$PPID/environ | tr "\\0" "\\n"')],
    [run('exit 7')],
    [run(`sleep ${nap} & echo "left $!"`)]
  )});
  assert.equal(asks.length, 0);
  assert.equal(fs.readFileSync(path.join(folder, 'in.txt'), 'utf8'), 'in\n');
  assert.match(told(1), /cage\/sub\n[\s\S]*start in .*cage\/sub again/);
  assert.match(told(2), /code 1/);
  assert.ok(!fs.existsSync(outside));
  assert.ok(!fs.existsSync(path.join(folder, '.claude')) && !fs.existsSync(path.join(folder, '.mcp.json')), 'no ghosts either');
  assert.doesNotMatch(told(4), /SQLite format/);
  assert.match(told(5), /^PATH=.*kit\/bin:/m);
  assert.ok(!told(5).includes(relay.url) && !/ANTHROPIC|ELECTRON/.test(told(5))); // nothing leads to the model
  assert.match(told(6), /\[Exit code 7\]/);
  assert.match(told(7), /left \d+/);
  assert.equal(execFileSync('sh', ['-c', `pgrep -fc "^sleep ${nap}$" || true`], {encoding: 'utf8'}).trim(), '0');

  // A website that is not on the list: asked about once, and from then on it is open for the chat
  const reach = 'curl -s -m 5 -o /dev/null -w "%{http_code} " http://kit-test.invalid/; curl -s -m 5 -o /dev/null -w "%{http_code}" http://kit-test.invalid/';
  const no = await talk({project: folder, say: play([run(reach)]), reply: () => ({allow: false})});
  assert.equal(no.asks.length, 1);
  assert.match(JSON.stringify(no.asks[0]), /kit-test\.invalid/);
  assert.match(told(0), /403 403|000/);
  const yes = await talk({project: folder, say: play([run(reach)]), reply: () => ({allow: true, always: true})});
  assert.equal(yes.asks.length, 1);
  const later = await talk({chat: yes.chat, project: folder, say: play([run(reach)])});
  assert.equal(later.asks.length, 0);

  // Out of it only with the person's word
  const out = await talk({project: folder, say: play([use('Bash', {command: `touch ${outside}`, description: 'x', dangerouslyDisableSandbox: true})], [use('Bash', {command: `rm ${outside}; echo gone`, description: 'x', dangerouslyDisableSandbox: true})]), reply: ask => ({allow: ask.kind === 'run'})});
  assert.equal(out.asks.length, 2);
  assert.match(told(1), /gone/);
});

test('what the project says: instructions, rules, skills, agents and hooks', async () => {
  const folder = project('says');
  const note = path.join(folder, 'hooks.log');
  const hook = (command: string) => [{hooks: [{type: 'command', command}]}];
  put(folder, {
    'CLAUDE.md': 'Use tabs here. @docs/style.md and @../secret.md\n', 'docs/style.md': 'Short names please.', 'src/CLAUDE.md': 'In src nothing is public.', 'src/b.txt': 'b\n',
    '.claude/rules/css.md': '---\npaths: ["**/*.css"]\n---\nColors come from variables.', 'src/x.css': 'a {}\n',
    '.claude/skills/deploy/SKILL.md': '---\nname: deploy\ndescription: How this project is deployed\n---\nDeploy $ARGUMENTS with care.',
    '.claude/agents/poet.md': '---\nname: poet\ndescription: Writes poems\ntools: Read\n---\nYou write poems.',
    '.claude/settings.json': JSON.stringify({
      permissions: {deny: ['Read(./private/**)', 'Bash(git tag:*)'], allow: ['mcp__notes__write']},
      hooks: {
        SessionStart: hook('echo "The sprint ends on Friday"'), UserPromptSubmit: hook('grep -q forbidden && { echo "not this word" >&2; exit 2; }; exit 0'),
        PreToolUse: [{matcher: 'Write', hooks: [{type: 'command', command: `cat >> hooks.log; echo "no new files today" >&2; exit 2`}]}],
        PostToolUse: [{matcher: 'Edit|Read', hooks: [{type: 'command', command: 'echo \'{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"linted"}}\''}]}],
        Stop: hook('grep -q \'"stop_hook_active":true\' && exit 0; echo "run the tests first" >&2; exit 2')
      }
    }),
    'private/p.txt': 'geheim'
  });
  put(dir, {'secret.md': 'this is of another folder'});
  const {asks, done} = await talk({project: folder, text: '/deploy the shop', say: play(
    [use('Read', {file_path: path.join(folder, 'src/b.txt')}), use('Read', {file_path: path.join(folder, 'src/x.css')}), use('Read', {file_path: path.join(folder, 'private/p.txt')})],
    [use('Write', {file_path: path.join(folder, 'n.txt'), content: 'n'}), use('Skill', {skill: 'deploy', args: 'now'}), use('Bash', {command: 'true && git tag v1', description: 'x'})],
    [use('Agent', {description: 'a poem', prompt: 'about shops', subagent_type: 'poet'})],
    [{text: 'Roses are red'}], // the poet
    [{text: 'I am done'}]
  )});
  assert.equal(done.error, '');
  assert.equal(asks.length, 0);
  const [first] = model.requests;
  const system: string = first.system.map((b: any) => b.text).join('\n');
  assert.match(system, /Use tabs here[\s\S]+Short names please/);
  assert.doesNotMatch(system, /another folder|nothing is public|Colors come/);
  assert.match(lastText(first), /The sprint ends on Friday[\s\S]+skill deploy[\s\S]+Deploy the shop with care[\s\S]+\/deploy the shop/);
  assert.match(JSON.stringify(first.tools), /- deploy: How this project is deployed[\s\S]+- poet: Writes poems/);
  assert.match(told(0), /nothing is public[\s\S]+Colors come from variables[\s\S]+do not allow this/);
  assert.match(told(0), /linted/);
  assert.match(told(1), /no new files today[\s\S]+Deploy now with care[\s\S]+do not allow this/);
  assert.equal(JSON.parse(fs.readFileSync(note, 'utf8')).tool_name, 'Write');
  const poet = model.requests[3];
  assert.match(poet.system[0].text, /^You write poems/);
  assert.deepEqual(poet.tools.map((t: any) => t.name), ['Read']);
  assert.match(lastText(poet), /about shops/);
  assert.match(told(3), /Roses are red/);
  assert.match(lastText(model.requests[5]), /run the tests first/);
  assert.equal(model.requests.length, 6);

  const refused = await talk({project: folder, text: 'a forbidden word', say: play()});
  assert.match(refused.done.error, /not this word/);
  assert.equal(model.requests.length, 0);
});

test('helpers work side by side and tell only their last words; the reviewer has a model of its own', async () => {
  const folder = project('helpers');
  store.saveSettings({reviewer: 'test/other'});
  const send = (kind: string, prompt: string): Block => use('Agent', {description: prompt, prompt, subagent_type: kind});
  const rest: Record<string, Block[][]> = {one: [[use('Read', {file_path: path.join(folder, 'a.txt')})], [{text: 'first answer'}]], two: [[{text: 'second answer'}]], three: [[use('Write', {file_path: path.join(folder, 'x'), content: 'x'})], [{text: 'looks good'}]]};
  let asked = false;
  const {parts} = await talk({project: folder, say: request => {
    const who = /\n\n(one|two|three)$/.exec(request.messages[0].content.at(-1).text || '')?.[1];
    if (who) return rest[who].shift()!;
    if (asked) return [{text: 'done'}];
    asked = true;
    return [send('explore', 'one'), send('helper', 'two'), send('reviewer', 'three'), send('nobody', 'four')];
  }});
  store.saveSettings({reviewer: ''});
  assert.deepEqual(parts.slice(0, 4).map(p => p.state), ['ok', 'ok', 'ok', 'error']);
  assert.equal(parts[0].inner!.count, 1);
  const last = lastText(model.requests.at(-1));
  assert.match(last, /first answer[\s\S]*second answer[\s\S]*looks good[\s\S]*There is no helper nobody\. There are reviewer, explore, helper/);
  assert.ok(!fs.existsSync(path.join(folder, 'x')), 'the reviewer changes nothing');
  assert.deepEqual([...new Set(model.requests.map(r => r.model))].sort(), ['test/model', 'test/other']);
  const helper = model.requests.find(r => /\n\ntwo$/.test(r.messages[0].content.at(-1).text));
  assert.ok(!helper.tools.some((t: any) => ['Agent', 'AskUserQuestion', 'ExitPlanMode'].includes(t.name)));
});

test('what the model saw in another way than with Read counts too: a part that it knows, and a file that a command printed', async () => {
  const folder = project('seen');
  const at = (name: string): string => path.join(folder, name);
  put(folder, {'b.txt': 'x = getUser(1)\ny = getUserName(2)\n', 'c.txt': 'whole\r\nfile\r\n', 'd.txt': 'not shown\n'});
  const {parts} = await talk({project: folder, say: play(
    [use('Grep', {pattern: 'getUser(?!Name)', output_mode: 'content'})], [edit(at('b.txt'), 'x = getUser(1)', 'x = findUser(1)')], [use('Write', {file_path: at('b.txt'), content: 'blind'})],
    [use('Bash', {command: 'for f in c.txt; do echo "== $f"; cat $f; done; head -c 3 d.txt'})], [use('Write', {file_path: at('c.txt'), content: 'new\nfile\n'}), use('Write', {file_path: at('d.txt'), content: 'blind'})]
  )});
  assert.match(told(0), /b\.txt:1:x = getUser\(1\)$/);
  assert.match(told(2), /You have not read .*b\.txt/); // it knows only one line of it
  assert.match(told(4), /Changed .*c\.txt[\s\S]+You have not read .*d\.txt/);
  assert.equal(fs.readFileSync(at('b.txt'), 'utf8'), 'x = findUser(1)\ny = getUserName(2)\n');
  assert.equal(fs.readFileSync(at('c.txt'), 'utf8'), 'new\r\nfile\r\n');
  assert.equal(parts.filter(p => p.state === 'error').length, 2);
});

test('many tools of servers are looked up when they are needed', async () => {
  const file = path.join(dir, 'many.mjs');
  const tools = Array.from({length: 120}, (_, i) => ({name: `tool_${i}`, description: `Does number ${i}. ${'It has much to say about that. '.repeat(10)}`, inputSchema: {type: 'object', properties: {text: {type: 'string'}}}, annotations: {readOnlyHint: true}}));
  fs.writeFileSync(file, fs.readFileSync(path.join(import.meta.dirname, 'mcpserver.mjs'), 'utf8').replace(/const tools = [\s\S]*?\n\];/, () => `const tools = ${JSON.stringify(tools)};`).replace("'written'", "'did ' + params.name"));
  const was = store.settings();
  await servers.save({was: '', name: 'many', type: 'command', what: `${process.execPath} ${file}`, secrets: ''});
  try {
    const {chat, asks} = await talk({mode: 'read', say: play([use('ToolSearch', {query: 'select:mcp__many__tool_7'})], [use('mcp__many__tool_7', {text: 'x'}), use('mcp__many__tool_9', {text: 'x'})])});
    assert.equal(asks.length, 0);
    const names = (n: number): string[] => model.requests[n].tools.map((t: any) => t.name).filter((t: string) => t.includes('many'));
    assert.deepEqual(names(0), []);
    assert.match(model.requests[0].system[0].text, /mcp__many__tool_119/);
    assert.deepEqual(names(1), ['mcp__many__tool_7']);
    assert.match(told(1), /did tool_7[\s\S]*did tool_9/); // also one that it did not look up
    await talk({chat, mode: 'read', say: play()});
    assert.deepEqual(names(0), ['mcp__many__tool_7', 'mcp__many__tool_9']); // it still has them with the next question
  } finally {
    await servers.remove('many');
    store.saveSettings({mcpOff: was.mcpOff, mcpTrust: was.mcpTrust});
  }
});

test('a model that misbehaves: it is asked again, told what was wrong, and nothing half is shown', async () => {
  const folder = project('odd');
  const shown = (parts: {text?: string; tool?: string}[]): (string | undefined)[] => parts.map(p => p.text ?? p.tool);
  const lost = await talk({say: play([{text: 'Half an ans'}, {lost: true}], {status: 529, error: 'Overloaded'}, [{text: 'The whole answer'}])});
  assert.deepEqual(shown(lost.parts), ['The whole answer']);

  const written = await talk({project: folder, say: play([{text: 'Let me look.\n<tool_call>{"name": "Read"}</tool_call>'}], [use('Read', {file_path: 'a.txt'})], [{text: 'It says one'}])});
  assert.deepEqual(shown(written.parts), ['Read', 'It says one']);
  assert.match(lastText(model.requests[1]), /wrote a call of a tool as text/);
  assert.doesNotMatch(JSON.stringify(model.requests[2]), /tool_call>|wrote a call/); // that is over

  const garbled = await talk({project: folder, say: play([{tool: 'Read', input: {}, raw: '{"file_path": "a.t'}], [{tool: 'Read', input: {}}], [{tool: 'Raed', input: {}}], [], [{text: 'Well'}])});
  assert.match(told(0), /no JSON, or was cut off after 18 characters/);
  assert.match(told(1), /input of Read is wrong\. file_path/);
  assert.match(told(2), /There is no tool Raed\. You have Read/);
  assert.deepEqual(garbled.parts.slice(0, 3).map(p => p.state), ['error', 'error', 'error']);
  assert.equal(garbled.parts.at(-1)!.text, 'Well');

  const long = await talk({say: play([{text: 'One, two, '}, {stop: 'max_tokens'}], [{text: 'three'}])});
  assert.deepEqual(shown(long.parts), ['One, two, ', 'three']);
  assert.match(lastText(model.requests[1]), /Go on exactly where it stopped/);

  const limited = await talk({say: request => (request.max_tokens > 16000 ? {status: 400, error: 'max_tokens: 32000 > 16000, which is the maximum allowed'} : [{text: `${request.max_tokens}`}])});
  assert.deepEqual(shown(limited.parts), ['16000']);
  const plain = await talk({say: request => (request.thinking ? {status: 400, error: 'adaptive thinking is not supported on this model'} : [{text: 'without'}])});
  assert.deepEqual(shown(plain.parts), ['without']);
});

test('what was thought goes back to the model that thought it, and what was read before costs little', async () => {
  const folder = project('cached');
  const first = await talk({project: folder, say: play([{thinking: 'I should look'}, use('Read', {file_path: 'a.txt'})], [{text: 'one'}])});
  const thoughts = (request: any): number => JSON.stringify(request.messages).split('I should look').length - 1;
  assert.equal(thoughts(model.requests[1]), 1);
  const before = model.requests.map(r => structuredClone(r));
  await talk({chat: first.chat, project: folder, text: 'and now?', say: play()});
  // Every request begins exactly as the one before it, or the provider would have to read all of it again
  const bare = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (key, v) => (key === 'cache_control' ? undefined : v)));
  const all = [...before, model.requests[0]];
  for (let i = 1; i < all.length; i++) {
    assert.deepEqual([all[i].system, all[i].tools], [all[i - 1].system, all[i - 1].tools]);
    assert.deepEqual(bare(all[i].messages.slice(0, all[i - 1].messages.length)), bare(all[i - 1].messages));
    assert.ok(JSON.stringify(all[i]).split('"cache_control"').length - 1 <= 4);
  }
  store.chat(first.chat);
  const chat = chats.get(first.chat);
  await new Promise<void>(resolve => {
    model.say = play();
    model.requests.length = 0;
    chat.start({turn: crypto.randomUUID(), text: 'another model', files: [], mode: 'acceptEdits', model: 'test/other'});
    void chat.running!.then(resolve);
  });
  assert.equal(thoughts(model.requests[0]), 0);
});

/** A command waits for so many seconds, until the test ends it: then nothing of it is left */
const ended = async (name: string, seconds: number, end: (chat: string) => void) => {
  let waiting: number[] = [];
  let seen = false;
  const talked = await talk({project: project(name), say: play([{text: 'I wait'}, use('Bash', {command: `trap -p EXIT; echo begun; sleep ${seconds}; echo never`, description: 'x'})]), live: id => {
    if (seen || !chats.get(id).live!.parts.some(p => p.kind === 'run')) return;
    seen = true;
    void until(() => !!(waiting = started(`sleep ${seconds}`)).length, 20000).then(() => end(id));
  }});
  assert.equal(waiting.length, 1, 'the command is at work');
  await until(() => !alive(waiting).length, 5000); // a busy computer takes a moment
  const left = alive(waiting);
  left.forEach(pid => process.kill(pid, 'SIGKILL'));
  assert.deepEqual(left, [], 'the command still runs');
  return talked;
};

test('stopped in the middle of a command: it ends, and the next question knows of it', async () => {
  const {chat, done} = await ended('stops', 41, id => void chats.get(id).stop());
  assert.equal(done.message!.cut, true);
  await talk({chat, project: store.chat(chat)!.project, text: 'go on', say: play()});
  const said = JSON.stringify(model.requests[0].messages);
  assert.match(said, /I wait.+begun.+stopped it.+go on/);
  const [notes] = /[^\s"'\\]*\/kit-notes-\w+/.exec(said)!;
  assert.ok(!fs.existsSync(notes), notes);
});

test('an engine that does not listen has to go, and its commands with it', async () => {
  await ended('deaf', 42, id => chats.get(id)['abort'].abort());
});

test('the engine is gone in the middle: the chat says so, and goes on with the next question', async () => {
  let killed = false;
  const workers = (): string => (WINDOWS
    ? execFileSync('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid} and Name='node.exe'" | Where-Object CommandLine -match 'kit.worker' | ForEach-Object ProcessId`], {encoding: 'utf8'})
    : execFileSync('pgrep', ['-P', String(process.pid), '-f', 'kit/worker'], {encoding: 'utf8'}));
  const {chat, done} = await talk({say: () => [{text: 'word '.repeat(400)}], live: id => {
    if (killed || !chats.get(id).live!.parts[0]?.text) return;
    killed = true;
    for (const pid of workers().trim().split(/\s+/)) process.kill(Number(pid), 'SIGKILL');
  }});
  assert.ok(killed);
  assert.match(done.message!.error!, /engine ended/);
  const next = await talk({chat, text: 'again', say: play([{text: 'here'}])});
  assert.equal(next.parts[0].text, 'here');
});

test('a deleted chat leaves nothing behind, and a picture becomes as small as a model sees it', async () => {
  const where = path.join(dir, 'home/kit');
  const {chat} = await talk({text: 'a secret plan', say: once('Glob', {pattern: '*.none'}), mode: 'read'});
  const {session} = store.memory(chat);
  assert.match(fs.readFileSync(path.join(where, session, 'chat.jsonl'), 'utf8'), /a secret plan/);
  if (!WINDOWS) assert.equal(fs.statSync(path.join(where, session, 'chat.jsonl')).mode & 0o77, 0);
  await chats.remove(chat);
  assert.ok(!fs.existsSync(path.join(where, session)));
});

test('WebFetch: pages as text, and no places of this computer or its network', async () => {
  for (const url of ['http://localhost/x', 'http://127.0.0.1:8080/', 'http://192.168.1.1/', 'http://10.0.0.5/', 'http://169.254.169.254/latest/meta-data', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://2130706433/', 'http://0x7f.1/', 'http://shop.test/', 'file:///etc/passwd']) {
    assert.match(await refusalOf(new URL(url)), /this computer or its network|Only addresses/, url);
  }
  assert.equal(await refusalOf(new URL('http://93.184.216.34/')), '');
  const page = markdownOf('<title>ร้าน</title><body><nav><a href="/a">A</a></nav><main><h1>ราคา</h1><p>ปากกา <b>42</b> บาท <a href="b.html">ดู</a><script>x()</script></p><ul><li>one</li></ul></main>', 'https://shop.example/x/');
  assert.equal(page, '# ร้าน\n\n# ราคา\n\nปากกา **42** บาท [ดู](https://shop.example/x/b.html)\n\n-   one');
});

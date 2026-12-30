import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type {AddressInfo} from 'node:net';
import {after, before, test} from 'node:test';
import {Providers} from '../src/main/providers.ts';
import {Meter, Relay} from '../src/main/relay.ts';
import {Store} from '../src/main/store.ts';
import {fromChat, plain, problem, toChat, together} from '../src/main/translate.ts';

type Answer = {status?: number; json?: unknown; lines?: unknown[]};
let answer: (path: string, body: any, headers: http.IncomingHttpHeaders) => Answer;
let asked: {path: string; body: any; headers: http.IncomingHttpHeaders}[] = [];
let server: http.Server;
let url: string;
let dir: string;
let store: Store;
let providers: Providers;
let relay: Relay;
const keys: Record<string, string> = {};
const spent: [number, string][] = [];
const priced = (id: string, more = {}) => ({id, name: `Maker: ${id}`, context_length: 500000, pricing: {prompt: '0.000002', completion: '0.00001', input_cache_read: '0.0000002'}, supported_parameters: ['tools'], architecture: {input_modalities: ['text'], output_modalities: ['text']}, endpoints: ['/api/v1/messages'], ...more});

before(async () => {
  server = http.createServer(async (request, response) => {
    let text = '';
    for await (const c of request) text += c;
    const body = text ? JSON.parse(text) : null;
    asked.push({path: request.url!, body, headers: request.headers});
    const {status = 200, json, lines} = answer(request.url!, body, request.headers);
    response.writeHead(status, {'content-type': lines ? 'text/event-stream' : 'application/json'});
    response.end(lines ? lines.map(l => `data: ${JSON.stringify(l)}\n\n`).join('') + 'data: [DONE]\n\n' : JSON.stringify(json));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-providers-'));
  store = new Store(path.join(dir, 'kit.db'));
  const secrets = {get: (n: string) => keys[n] || '', set: async (n: string, v: string) => void (keys[n] = v)};
  providers = new Providers(store, secrets, {openrouter: url + '/or', ollama: url + '/ollama', deepseek: url + '/ds/anthropic', openai: url + '/oa'});
  relay = new Relay({route: id => providers.route(id), spent: (_, usd, model) => spent.push([usd, model])});
  await relay.start();
});
after(() => {
  relay.close();
  server.close();
  server.closeAllConnections();
  store.close();
  fs.rmSync(dir, {recursive: true, force: true});
});
const lists = (path: string, headers: http.IncomingHttpHeaders): Answer | null => {
  if (path === '/or/v1/models') return {json: {data: [priced('openai/gpt-9.1'), priced('openai/gpt-9.1:batch', {endpoints: ['/api/v1/chat/completions']}), priced('x/no-tools', {supported_parameters: []})]}};
  if (path === '/oa/models') return headers.authorization === 'Bearer good' ? {json: {data: [{id: 'gpt-9-1-2026-10-01', created: 1790000000}, {id: 'gpt-9.1-codex'}, {id: 'text-embedding-4'}, {id: 'brand-new'}]}} : {status: 401, json: {}};
  if (path === '/ollama/api/tags') return {json: {models: [{name: 'qwen3:8b', details: {context_length: 40960}, capabilities: ['completion', 'tools']}, {name: 'nomic', capabilities: ['embedding']}, {name: 'old:latest', capabilities: ['completion']}]}};
  if (path === '/ollama/api/generate') return {json: {}};
  if (path === '/ollama/api/ps') return {json: {models: [{name: 'qwen3:8b', context_length: 4096}]}};
  return null;
};
const post = async (model: string, more: object = {}): Promise<{status: number; text: string}> => {
  const password = relay.open('tag');
  const r = await fetch(relay.url + '/v1/messages', {method: 'POST', headers: {authorization: `Bearer ${password}`, 'anthropic-beta': 'new-things'}, body: JSON.stringify({model, max_tokens: 8000, stream: true, messages: [{role: 'user', content: 'hi'}], ...more})});
  return {status: r.status, text: await r.text()};
};

test('models of several providers, with prices from OpenRouter, and only those that can chat', async () => {
  answer = (path, _, headers) => lists(path, headers) || {status: 404, json: {}};
  await assert.rejects(providers.save({id: 'openai', key: 'bad'}), /ไม่รับคีย์/);
  assert.equal(keys.openai, undefined);
  assert.equal(providers.ready('openai/gpt-9.1'), false);
  assert.throws(() => providers.route('openai/gpt-9.1'), /ยังไม่ได้ใส่คีย์ของ OpenRouter/);
  await providers.models();
  const saved = await providers.save({id: 'openai', key: ' good '});
  assert.deepEqual([saved.hasKey, saved.count, keys.openai], [true, 2, 'good']);
  const list = await providers.models();
  assert.deepEqual(list.map(m => [m.id, m.input, m.output, m.window, m.tools]), [
    ['openai/gpt-9.1', 2, 10, 500000, true], ['openai::gpt-9-1-2026-10-01', 2, 10, 500000, true], ['openai::brand-new', null, null, 128000, true],
    ['ollama::qwen3:8b', 0, 0, 40960, true], ['ollama::old:latest', 0, 0, 32768, false]
  ]);
  assert.deepEqual([providers.ready('ollama::qwen3:8b'), providers.route('openai::gpt-9-1-2026-10-01').price!.cacheRead], [true, 2e-7]);
  await providers.save({id: 'openai', key: ''});
  assert.throws(() => providers.route('openai::brand-new'), /ยังไม่ได้ใส่คีย์ของ OpenAI/);
  keys.openai = 'good';
  await providers.models();
});

test('an address of ones own: checked, corrected, and never a key over plain http outside', async () => {
  answer = (path, _, headers) => lists(path, headers) || (path === '/own/v1/models' ? {status: 404, json: {}} : {status: 500, json: {}});
  await assert.rejects(providers.save({id: '', name: 'x', url: 'http://api.example.com/v1', api: 'chat', key: 'k'}), /https/);
  await assert.rejects(providers.save({id: '', name: 'x', url: 'ftp://localhost/', api: 'chat'}), /https/);
  const own = await providers.save({id: '', name: 'ของฉัน', url: url + '/own/v1/chat/completions', api: 'chat', key: 'mine'});
  assert.deepEqual([own.url, own.own, own.count], [url + '/own/v1', true, 0]);
  assert.equal(providers.route(own.id + '::my-model').url, url + '/own/v1');
  assert.ok(!store.get('providers').includes('mine'));
  await providers.remove(own.id);
  assert.throws(() => providers.route(own.id + '::my-model'), /ไม่มีผู้ให้บริการนี้/);
});

test('Chat Completions: the request is translated, tried again without what is not known, and paid by tokens', async () => {
  asked = [];
  answer = (path, body, headers) => {
    if (path !== '/oa/chat/completions') return lists(path, headers) || {status: 404, json: {}};
    if (body.stream_options) return {status: 400, json: {error: {message: 'Unrecognized request argument supplied: stream_options'}}};
    return {lines: [
      {id: 'c1', choices: [{delta: {reasoning_content: 'hm'}}]}, {id: 'c1', choices: [{delta: {content: 'สวัส'}}]}, {id: 'c1', choices: [{delta: {content: 'ดี'}}]},
      {id: 'c1', choices: [{delta: {tool_calls: [{index: 0, id: 'a', function: {name: 'Read', arguments: '{"file'}}]}}]}, {id: 'c1', choices: [{delta: {tool_calls: [{index: 0, function: {arguments: '":"x"}'}}, {index: 1, id: 'b', function: {name: 'Glob', arguments: '{}'}}]}, finish_reason: 'tool_calls'}]},
      {id: 'c1', choices: [], usage: {prompt_tokens: 1000, completion_tokens: 100, prompt_tokens_details: {cached_tokens: 400}}}
    ]};
  };
  const {status, text} = await post('openai::gpt-9-1-2026-10-01');
  assert.equal(status, 200);
  const list = text.split('\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6)));
  const message = await together((async function* () {
    yield* list;
  })());
  assert.deepEqual(message.content, [{type: 'thinking', thinking: 'hm', signature: ''}, {type: 'text', text: 'สวัสดี'}, {type: 'tool_use', id: 'a', name: 'Read', input: {file: 'x'}}, {type: 'tool_use', id: 'b', name: 'Glob', input: {}}]);
  assert.equal(message.stop_reason, 'tool_use');
  assert.equal(asked.length, 2);
  assert.deepEqual([asked[1].headers.authorization, asked[1].headers['anthropic-beta'], asked[1].body.model], ['Bearer good', undefined, 'gpt-9-1-2026-10-01']);
  for (let i = 0; !spent.length && i < 200; i++) await new Promise(resolve => setTimeout(resolve, 5));
  const [[usd, by]] = spent.splice(0);
  assert.ok(Math.abs(usd - (600 * 2e-6 + 400 * 2e-7 + 100 * 1e-5)) < 1e-9);
  assert.equal(by, 'openai::gpt-9-1-2026-10-01');
  await post('openai::gpt-9-1-2026-10-01');
  assert.equal(asked.length, 3); // it is known now
  spent.length = 0;

  answer = () => ({status: 400, json: {error: {message: "This model's maximum context length is 8192 tokens"}}});
  assert.match((await post('openai::brand-new')).text, /"message":"prompt is too long/);
});

test('a program on this computer: free, plain requests, and it says so when the text does not fit', async () => {
  asked = [];
  answer = (path, _, headers) => lists(path, headers) || {lines: [{type: 'message_start', message: {id: 'm', usage: {input_tokens: 5}}}, {type: 'message_delta', usage: {output_tokens: 3}}]};
  const system = [{type: 'text', text: 'Be brief', cache_control: {type: 'ephemeral'}}];
  const tools = [{name: 'DeferredToolPlaceholder', input_schema: {}, defer_loading: true}, {name: 'Read', description: 'r', input_schema: {type: 'object'}, defer_loading: true}];
  assert.equal((await post('ollama::qwen3:8b', {system, tools, metadata: {user_id: 'me'}, thinking: {type: 'adaptive'}})).status, 200);
  const {body, headers} = asked.at(-1)!;
  assert.deepEqual(body, {model: 'qwen3:8b', max_tokens: 8000, stream: true, system: 'Be brief', messages: [{role: 'user', content: [{type: 'text', text: 'hi'}]}], tools: [{name: 'Read', description: 'r', input_schema: {type: 'object'}}], thinking: {type: 'enabled', budget_tokens: 4000}});
  assert.equal(headers.authorization, undefined);
  assert.deepEqual(spent, []);
  const long = await post('ollama::qwen3:8b', {system: 'x'.repeat(40000)});
  assert.equal(long.status, 400);
  assert.match(long.text, /4,096 โทเค็น/);
  await post('ollama::old:latest', {tools, messages: [{role: 'user', content: 'a'}, {role: 'assistant', content: [{type: 'tool_use', id: 't', name: 'Read', input: {}}]}, {role: 'user', content: [{type: 'tool_result', tool_use_id: 't', content: 'text'}]}]});
  assert.equal(asked.at(-1)!.body.tools, undefined);
  assert.deepEqual(asked.at(-1)!.body.messages.map((m: any) => m.content[0].text), ['a', '[Used Read: {}]', '[Result: text]']);
});

test('the conversation in the words of others', () => {
  const body = plain({model: 'm', max_tokens: 100, system: 'S', messages: [
    {role: 'user', content: 'one'}, {role: 'system', content: 'note'},
    {role: 'assistant', content: [{type: 'thinking', thinking: 't', signature: 's'}, {type: 'text', text: 'two'}, {type: 'tool_use', id: 'toolu_0123456789', name: 'Look', input: {a: 1}}]},
    {role: 'user', content: [{type: 'text', text: 'more'}, {type: 'tool_result', tool_use_id: 'toolu_0123456789', content: [{type: 'tool_reference', tool_name: 'X'}, {type: 'image', source: {type: 'base64', media_type: 'image/png', data: 'AA'}}]}]}
  ], tools: [{name: 'Look', description: 'd', input_schema: {type: 'object', $schema: 'x', additionalProperties: false, properties: {additionalProperties: {type: 'string', const: 'q'}}}}], tool_choice: {type: 'any'}}, {tools: true, images: true, thinking: false});
  const openai = toChat(body, 'https://api.openai.com/v1', new Map());
  assert.deepEqual(openai.messages, [
    {role: 'system', content: 'S'}, {role: 'user', content: 'one\n\nnote'},
    {role: 'assistant', content: 'two', tool_calls: [{id: 'toolu_0123456789', type: 'function', function: {name: 'Look', arguments: '{"a":1}'}}]},
    {role: 'tool', tool_call_id: 'toolu_0123456789', content: 'The tool X can be used now.'},
    {role: 'user', content: [{type: 'image_url', image_url: {url: 'data:image/png;base64,AA'}}, {type: 'text', text: 'more'}]}
  ]);
  assert.equal(openai.tool_choice, 'required');
  const google = toChat(body, 'https://generativelanguage.googleapis.com/v1beta/openai', new Map());
  assert.deepEqual(google.tools[0].function.parameters, {type: 'object', properties: {additionalProperties: {type: 'string', enum: ['q']}}});
  assert.equal(google.messages[2].tool_calls[0].extra_content.google.thought_signature, 'skip_thought_signature_validator');
  const kept = toChat(body, 'https://generativelanguage.googleapis.com/v1beta/openai', new Map([['toolu_0123456789', {google: {thought_signature: 'real'}}]]));
  assert.equal(kept.messages[2].tool_calls[0].extra_content.google.thought_signature, 'real');
  const mistral = toChat(body, 'https://api.mistral.ai/v1', new Map());
  assert.match(mistral.messages[2].tool_calls[0].id, /^[a-z\d]{9}$/);
  assert.equal(mistral.messages[2].tool_calls[0].id, mistral.messages[3].tool_call_id);
  assert.equal(mistral.stream_options, undefined);
  assert.equal(problem(429, '{"error":{"message":"slow down"}}').error.type, 'rate_limit_error');
});

test('several calls with the same number, and an answer that breaks off', async () => {
  const signatures = new Map();
  const list = [];
  for await (const e of fromChat((async function* () {
    yield {id: 'x', choices: [{delta: {tool_calls: [{index: 0, id: 'a', function: {name: 'One', arguments: '{}'}, extra_content: {google: {thought_signature: 'sig'}}}, {index: 0, id: 'b', function: {name: 'Two', arguments: '{}'}}]}, finish_reason: 'stop'}]};
  })(), 'm', signatures)) list.push(e);
  assert.deepEqual(list.filter(e => e.type === 'content_block_start').map(e => e.content_block.name), ['One', 'Two']);
  assert.equal(list.at(-2)!.delta.stop_reason, 'tool_use');
  assert.deepEqual(signatures.get('a'), {google: {thought_signature: 'sig'}});
  const meter = new Meter({input: 1e-6, output: 1e-5, cacheRead: 0, cacheWrite: 0}, 4000);
  meter.read(new TextEncoder().encode('data: {"type":"message_start","message":{"id":"m","usage":{"input_tokens":0}}}\n'));
  meter.end();
  assert.equal(meter.cost, 0.001); // a guess from the size of the request
});

import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {Meter, Relay, type Price} from '../src/main/relay.ts';
import {fakeModel, routeTo, type FakeModel} from './model.ts';

let model: FakeModel;
let relay: Relay;
const costs: [string, number][] = [];
before(async () => {
  model = await fakeModel(() => [{text: 'long '.repeat(400)}]);
  relay = new Relay({route: routeTo(model.url), spent: (tag, usd) => costs.push([tag, usd])});
  await relay.start();
});
after(() => {
  relay.close();
  model.close();
});
const post = (password: string, o: RequestInit = {}, path = '/v1/messages') => fetch(relay.url + path, {method: 'POST', headers: {authorization: `Bearer ${password}`, 'x-app': 'secret name', ...o.headers}, body: '{"model":"m","messages":[]}', signal: o.signal});

test('only who has a password of now gets through, and only to the messages', async () => {
  const password = relay.open('a');
  assert.equal((await post('wrong')).status, 401);
  assert.equal((await post(password, {headers: {origin: 'https://evil.example'}})).status, 401);
  assert.equal((await post(password, {}, '/v1/key')).status, 404);
  // One password for the model, another one for MCP servers
  assert.equal((await post(password, {}, '/mcp/x')).status, 401);
  assert.equal((await post(relay.open(''))).status, 401);
  assert.equal(model.requests.length, 0);
  const answer = await post(password);
  assert.equal(answer.status, 200);
  await answer.text();
  assert.equal(model.headers[0].authorization, 'Bearer sk-secret');
  assert.equal(model.headers[0]['x-app'], undefined);
  assert.deepEqual(costs, [['a', 0.001]]);
  relay.shut(password);
  assert.equal((await post(password)).status, 401);
});

test('little credit: a shorter answer is asked for, and then the person is told', async () => {
  const {say} = model;
  const password = relay.open('c');
  const long = (): Promise<Response> => fetch(relay.url + '/v1/messages', {method: 'POST', headers: {authorization: `Bearer ${password}`}, body: '{"model":"m","max_tokens":32000,"messages":[]}'});
  model.say = request => (request.max_tokens > 10000 ? {status: 402, error: 'exceeds your available credits'} : [{text: 'ok'}]);
  assert.equal((await long()).status, 200);
  assert.equal(model.requests.at(-1).max_tokens, 8000);
  model.say = () => ({status: 402, error: 'exceeds your available credits'});
  const answer = await long();
  assert.equal(answer.status, 400);
  assert.match(await answer.text(), /เครดิตของ Test ไม่พอ/);
  model.say = say;
  relay.shut(password);
});

test('nothing that costs money is sent when the limit is reached', async () => {
  let up = '';
  let price: Price | null = null;
  const strict = new Relay({route: name => routeTo(model.url, {price, told: !price})(name), refuse: () => up, spent: () => {}});
  await strict.start();
  try {
    const password = strict.open('d');
    const ask = (): Promise<Response> => fetch(strict.url + '/v1/messages', {method: 'POST', headers: {authorization: `Bearer ${password}`}, body: '{"model":"m","messages":[]}'});
    assert.equal((await ask()).status, 200);
    up = 'ครบวงเงิน';
    const before = model.requests.length;
    const answer = await ask();
    assert.equal(answer.status, 400);
    assert.match(await answer.text(), /ครบวงเงิน/);
    price = {input: 1, output: 1, cacheRead: 0, cacheWrite: 0};
    assert.equal((await ask()).status, 400);
    assert.equal(model.requests.length, before);
    price = {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}; // free
    assert.equal((await ask()).status, 200);
  } finally {
    strict.close();
  }
});

test('what a broken off answer cost is asked for afterwards', async () => {
  costs.length = 0;
  const stop = new AbortController();
  const answer = await post(relay.open('b'), {signal: stop.signal});
  await answer.body!.getReader().read();
  stop.abort();
  const end = Date.now() + 6000;
  while (!costs.length && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(costs, [['b', 0.5]]);
});

test('the meter reads answers in pieces, and those that are not a stream', () => {
  const stream = new Meter();
  const bytes = new TextEncoder().encode('data: {"type":"message_start","message":{"id":"gen-1"}}\n\ndata: {"type":"content_block_delta","delta":{"text":"\\"cost\\": 9 ไทย"}}\n\ndata: {"type":"message_delta","usage":{"cost":0.02}}\n\n');
  for (const byte of bytes) stream.read(Uint8Array.of(byte));
  stream.end();
  assert.deepEqual([stream.id, stream.cost], ['gen-1', 0.02]);
  const whole = new Meter();
  whole.read(new TextEncoder().encode('{"type":"message","id":"gen-2","usage":{"cost":0}}'));
  whole.end();
  assert.deepEqual([whole.id, whole.cost], ['gen-2', 0]);
});

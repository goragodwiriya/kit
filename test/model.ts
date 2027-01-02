/** A stand-in for OpenRouter: answers with what the test has written down, in the format of the Messages API */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type {AddressInfo} from 'node:net';
import type {Route} from '../src/main/relay.ts';

export const WINDOWS = process.platform === 'win32';
/** A folder of its own. That for temporary files is in AppData on Windows, where Kit takes no project from */
export const temporary = (name: string): string => fs.realpathSync.native(fs.mkdtempSync(path.join(WINDOWS ? os.homedir() : os.tmpdir(), name)));
/** Windows lets nobody delete what a program that just ended still holds */
export const away = (dir: string): void => fs.rmSync(dir, {recursive: true, force: true, maxRetries: 10, retryDelay: 200});
/** Which engine does the work: the same tests are for both of them */
export const KIT = process.env.KIT_ENGINE === 'kit';
/** Where Claude Code wants the plan */
const planFile = (request: any): string => JSON.parse(`"${(WINDOWS ? /[A-Z]:(?:\\\\[^\\"\s`]+)*\\\\claude\\\\plans\\\\[\w-]+\.md/ : /[^\s"\\`]+\/claude\/plans\/[\w-]+\.md/).exec(JSON.stringify(request))![0]}"`);
/** The model shows its plan. Claude Code has it written into a file before */
export const planWith = (plan: string): Say[] => (KIT ? [() => [{tool: 'ExitPlanMode', input: {plan}}]] : [
  request => [{tool: 'Write', input: {file_path: planFile(request), content: plan}}],
  () => [{tool: 'ExitPlanMode', input: {}}]
]);

/** raw: the input as it is written, when that is no JSON. stop: why it ended. lost: the line breaks here */
export type Block = {text: string} | {tool: string; input: Record<string, unknown>; raw?: string} | {thinking: string} | {stop: string} | {lost: true};
/** How the relay reaches it as OpenRouter */
export const routeTo = (url: string, change: Partial<Route> = {}) => (model: string): Route => ({name: 'Test', model, api: 'messages', url, headers: {authorization: 'Bearer sk-secret'}, native: true, told: true, images: true, tools: true, price: null, ...change});

export type Say = (request: any) => Block[] | {status: number; error: string} | Promise<Block[]>;

export interface FakeModel {
  url: string;
  requests: any[];
  searches: any[];
  /** Asked for pictures, and what it gives for each */
  drawn: any[];
  picture: Buffer;
  headers: http.IncomingHttpHeaders[];
  say: Say;
  /** Size of the conversation, as it tells */
  tokens: number;
  close(): void;
}

export const fakeModel = async (say: Say): Promise<FakeModel> => {
  let calls = 0;
  const server = http.createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const c of request) chunks.push(c as Buffer);
    if (request.url === '/v1/chat/completions') { // the web search
      const body = JSON.parse(Buffer.concat(chunks).toString());
      fake.searches.push(body);
      response.writeHead(200, {'content-type': 'application/json'});
      response.end(JSON.stringify({choices: [{message: {content: 'พบว่าราคา 42 บาท', annotations: [{type: 'url_citation', url_citation: {url: 'https://shop.example/pen', title: 'ปากกา', content: 'ราคา 42 บาท'}}]}}], usage: {cost: 0.005}}));
      return;
    }
    if (request.url!.startsWith('/v1/models')) {
      response.writeHead(200, {'content-type': 'application/json'});
      const entry = {context_length: 1000000, pricing: {prompt: '0.0000003', completion: '0.0000012'}, supported_parameters: ['tools'], architecture: {input_modalities: ['text', 'image'], output_modalities: ['text']}};
      response.end(JSON.stringify({data: [['test/model', 'Test Model'], ['test/other', 'Other Model']].map(([id, name]) => ({id, name, ...entry}))}));
      return;
    }
    if (request.url === '/v1/key') {
      response.writeHead(request.headers.authorization === 'Bearer sk-or-test' ? 200 : 401, {'content-type': 'application/json'});
      response.end('{"data":{"usage":1.5,"limit_remaining":null}}');
      return;
    }
    if (request.url === '/v1/images') {
      fake.drawn.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.writeHead(200, {'content-type': 'application/json'});
      response.end(JSON.stringify({data: [{b64_json: fake.picture.toString('base64')}], usage: {cost: 0.01}}));
      return;
    }
    if (request.url!.startsWith('/v1/generation')) {
      response.writeHead(200, {'content-type': 'application/json'});
      response.end('{"data":{"total_cost":0.5}}');
      return;
    }
    if (!request.url!.startsWith('/v1/messages')) {
      response.writeHead(404).end();
      return;
    }
    const body = JSON.parse(Buffer.concat(chunks).toString());
    fake.requests.push(body);
    fake.headers.push(request.headers);
    const blocks = await fake.say(body);
    if (!Array.isArray(blocks)) {
      response.writeHead(blocks.status, {'content-type': 'application/json'});
      response.end(JSON.stringify({type: 'error', error: {type: 'invalid_request_error', message: blocks.error}}));
      return;
    }
    const id = `gen-${++calls}`;
    response.writeHead(200, {'content-type': 'text/event-stream'});
    const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({type, ...data})}\n\n`);
    send('message_start', {message: {id, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: {input_tokens: fake.tokens, output_tokens: 0}}});
    let stop = blocks.some(b => 'tool' in b) ? 'tool_use' : 'end_turn';
    for (const [index, block] of blocks.entries()) {
      if ('stop' in block) {
        ({stop} = block);
        continue;
      }
      if ('lost' in block) return void response.destroy();
      if ('thinking' in block) {
        send('content_block_start', {index, content_block: {type: 'thinking', thinking: ''}});
        send('content_block_delta', {index, delta: {type: 'thinking_delta', thinking: block.thinking}});
        send('content_block_delta', {index, delta: {type: 'signature_delta', signature: 'signed'}});
      } else if ('text' in block) {
        send('content_block_start', {index, content_block: {type: 'text', text: ''}});
        for (const text of block.text.match(/[\s\S]{1,20}/g) || []) {
          if (response.destroyed) return;
          send('content_block_delta', {index, delta: {type: 'text_delta', text}});
          await new Promise(resolve => setTimeout(resolve, 5));
        }
      } else {
        send('content_block_start', {index, content_block: {type: 'tool_use', id: `toolu_${calls}_${index}`, name: block.tool, input: {}}});
        send('content_block_delta', {index, delta: {type: 'input_json_delta', partial_json: block.raw ?? JSON.stringify(block.input)}});
      }
      send('content_block_stop', {index});
    }
    send('message_delta', {delta: {stop_reason: stop, stop_sequence: null}, usage: {input_tokens: fake.tokens, output_tokens: 5, cost: 0.001}});
    send('message_stop', {});
    response.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const fake: FakeModel = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests: [],
    searches: [],
    drawn: [],
    picture: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNkoAJgHDVkVMOoBgAJ8wAL1xLqHQAAAABJRU5ErkJggg==', 'base64'),
    headers: [],
    say,
    tokens: 10,
    close: () => {
      server.close();
      server.closeAllConnections();
    }
  };
  return fake;
};

/** The text of the latest thing the person or a tool said, without what Claude Code puts around it */
export const lastText = (request: any): string => {
  const {content} = request.messages.at(-1);
  if (typeof content === 'string') return content;
  return content.map((c: any) => c.text ?? (typeof c.content === 'string' ? c.content : (c.content || []).map((x: any) => x.text).join(''))).join('\n');
};

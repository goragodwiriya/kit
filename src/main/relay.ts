/**
 * Stands between Claude Code and the provider of the model, on 127.0.0.1. Claude Code and the
 * commands it runs only ever see a password for one answer, never a key, and what every request
 * cost is known, also of subagents and stopped answers. Providers that do not understand all
 * that Claude Code says get it in their own words (translate.ts).
 */
import http from 'node:http';
import {randomBytes} from 'node:crypto';
import type {AddressInfo} from 'node:net';
import type {Api} from '../shared/types.ts';
import {events, fromChat, plain, problem, toChat, together, withoutTools, type Signatures} from './translate.ts';
import {tr} from '../shared/words.ts';

const PATHS = new Set(['/v1/messages', '/v1/messages/count_tokens']);
/** Of a request; the rest is about the connection or would tell who is asking */
const PASS_ON = ['content-type', 'anthropic-version', 'anthropic-beta', 'accept'];
/** When to ask what a broken off request cost: OpenRouter knows it a moment later */
const ASK_AFTER_MS = [3000, 10000, 30000];

/** USD for one token */
export interface Price {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** Where the requests for a model go */
export interface Route {
  /** Of the provider, for messages */
  name: string;
  /** As the provider calls it */
  model: string;
  api: Api;
  url: string;
  headers: Record<string, string>;
  /** Understands everything that Claude Code sends */
  native: boolean;
  /** It tells itself what a request cost */
  told: boolean;
  images: boolean;
  tools: boolean;
  /** null: nobody knows, so nothing is counted */
  price: Price | null;
  /** Tokens that fit, of a program that does not say so when it is too much; 0: not known */
  limit?: () => Promise<number>;
}

interface Usage {
  cost?: number;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

export interface RelayOptions {
  /** @throws Error with a text for the person */
  route: (model: string) => Route;
  /** Passes a request on to an MCP server that the person signed in to */
  mcp?: (server: string, request: http.IncomingMessage, response: http.ServerResponse) => Promise<void>;
  /** Why this may not cost anything now, '' when it may */
  refuse?: () => string;
  /** cost in USD of one request made with a password that open() gave for `tag` */
  spent: (tag: string, usd: number, model: string) => void;
}

/** A shorter answer that is asked for when the credit is not enough for the longest one */
const SHORT = 8000;

/** Asking again would not help: this is told to the person */
class Hopeless extends Error {}
/** Before the words of Kit itself, so that they are known among those of a provider. Claude Code takes out signs that nobody sees */
export const OWN = 'Kit: ';

/** Whether a request to it costs money, as far as anybody knows */
export const costs = ({told, price}: Route): boolean => (price ? price.input + price.output > 0 : told);

/** What a model turned out not to know, learned from its refusals */
interface Lacks {
  tools?: true;
  images?: true;
  thinking?: true;
  usage?: true;
}

export class Relay {
  private readonly o: RelayOptions;
  private readonly tags = new Map<string, string>();
  private readonly lacks = new Map<string, Lacks>();
  private readonly signatures: Signatures = new Map();
  private readonly server: http.Server;

  constructor(o: RelayOptions) {
    this.o = o;
    this.server = http.createServer((request, response) => {
      this.handle(request, response).catch(e => {
        if (response.headersSent) response.destroy();
        else fail(response, e instanceof Hopeless ? 400 : 502, OWN + (e instanceof Error ? e.message : String(e)));
      });
    });
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject).listen(0, '127.0.0.1', resolve);
    });
  }

  close(): void {
    this.server.close();
    this.server.closeAllConnections();
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  /**
   * A password for the requests of one answer. Give it back with shut(). Without a tag it is for the MCP servers, and
   * for nothing else; one with a tag is only for the model. Commands of the AI see that one in their environment:
   * they must not reach MCP servers with it, since nobody would be asked
   */
  open(tag: string): string {
    const password = randomBytes(24).toString('base64url');
    this.tags.set(password, tag);
    return password;
  }

  shut(password: string): void {
    this.tags.delete(password);
  }

  private async handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const tag = this.tags.get(String(request.headers.authorization).replace(/^Bearer /, ''));
    if (tag === undefined || request.headers.origin !== undefined) {
      return fail(response, 401, 'Not allowed');
    }
    const url = new URL(request.url || '/', 'http://relay');
    const [, server] = /^\/mcp\/([^/]+)$/.exec(url.pathname) || [];
    if (!tag !== !!server) return fail(response, 401, 'Not allowed');
    if (server && this.o.mcp) return this.o.mcp(decodeURIComponent(server), request, response);
    if (request.method !== 'POST' || !PATHS.has(url.pathname)) {
      return fail(response, 404, 'Not found');
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    let route: Route;
    try {
      route = this.o.route(body.model);
    } catch (e) {
      return fail(response, 400, (e as Error).message);
    }
    const no = costs(route) && this.o.refuse?.();
    if (no) return fail(response, 400, OWN + no);
    if (!route.native && url.pathname !== '/v1/messages') {
      return fail(response, 404, 'Not found'); // Claude Code makes its own guess then
    }
    const gone = new AbortController();
    response.on('close', () => gone.abort());
    const {answer, size} = await this.ask(route, body, url, request.headers, gone.signal);
    const meter = new Meter(route.told ? null : route.price, size);
    const write = async (chunk: Uint8Array): Promise<void> => {
      meter.read(chunk);
      if (!response.write(chunk)) await new Promise(resolve => response.once('drain', resolve).once('close', resolve));
    };
    try {
      if (route.api === 'chat' && answer.ok) {
        await this.translate(answer, body, response, write);
      } else {
        response.writeHead(answer.status, {
          'content-type': answer.headers.get('content-type') || 'application/json',
          ...(answer.headers.get('retry-after') ? {'retry-after': answer.headers.get('retry-after')!} : {})
        });
        for await (const chunk of answer.body || []) await write(chunk);
      }
      response.end();
    } catch (e) {
      if (!gone.signal.aborted) throw e;
    } finally {
      meter.end();
      if (meter.cost !== null) {
        if (meter.cost > 0) this.o.spent(tag, meter.cost, body.model);
      } else if (meter.id && route.told) {
        void this.askCost(tag, meter.id, route, body.model);
      }
    }
  }

  /** Sends it, and again without what the model says it does not know */
  private async ask(route: Route, body: any, url: URL, headers: http.IncomingHttpHeaders, signal: AbortSignal): Promise<{answer: Response; size: number}> {
    const key = `${route.url} ${route.model}`;
    for (let tries = 0; ; tries++) {
      const lacks = this.lacks.get(key) || {};
      const has = {tools: route.tools && !lacks.tools, images: route.images && !lacks.images, thinking: !lacks.thinking};
      let send: any;
      if (route.native) {
        send = {...body, model: route.model};
      } else {
        send = {...plain(body, has), model: route.model};
        if (!has.tools) send = withoutTools(send);
        if (route.api === 'chat') send = toChat(send, route.url, this.signatures);
        if (lacks.usage) delete send.stream_options;
      }
      const text = JSON.stringify(send);
      const fits = await route.limit?.();
      if (fits && text.length / 4 > fits) throw new Hopeless(tr(`${route.name} ตั้งให้โมเดลอ่านได้ครั้งละ ${fits.toLocaleString('en')} โทเค็น แต่ข้อความนี้ยาวราว ${Math.round(text.length / 4).toLocaleString('en')} ตั้งค่า OLLAMA_CONTEXT_LENGTH ให้มากขึ้นแล้วเปิด ${route.name} ใหม่ หรือใช้โมเดลอื่น`, `${route.name} lets the model read ${fits.toLocaleString('en')} tokens at a time, but this message has about ${Math.round(text.length / 4).toLocaleString('en')}. Set OLLAMA_CONTEXT_LENGTH higher and start ${route.name} again, or use another model`));
      const answer = await fetch(route.url + (route.api === 'chat' ? '/chat/completions' : url.pathname + (route.native ? url.search : '')), {
        method: 'POST',
        headers: {
          ...Object.fromEntries(PASS_ON.filter(name => headers[name] && (route.native || name !== 'anthropic-beta') && (route.api === 'messages' || name === 'content-type')).map(name => [name, String(headers[name])])),
          ...route.headers
        },
        body: text,
        signal
      }).catch(e => {
        if (signal.aborted) throw e;
        const {code} = (e as {cause?: {code?: string}}).cause || {};
        throw new Error(tr(`ต่อ ${route.name} ไม่ได้${code ? ` (${code})` : ''}`, `Could not reach ${route.name}${code ? ` (${code})` : ''}`));
      });
      if (answer.ok) return {answer, size: text.length};
      const said = await answer.text();
      if (answer.status === 402 && body.max_tokens > SHORT) {
        body = {...body, max_tokens: SHORT};
        continue;
      }
      if (answer.status === 402) throw new Hopeless(tr(`เครดิตของ ${route.name} ไม่พอสำหรับโมเดลนี้ เติมเครดิต เลือกโมเดลที่ถูกกว่า หรือรอให้แชตอื่นที่ทำงานอยู่เสร็จก่อน`, `The credit at ${route.name} is not enough for this model. Add credit, choose a cheaper model, or wait until the other chats are done`));
      const lacking = tries > 3 || ![400, 404, 422, 500].includes(answer.status) ? null : missing(said, route, has, send);
      if (!lacking) {
        const after = answer.headers.get('retry-after');
        return {
          answer: new Response(route.native ? said : JSON.stringify(problem(answer.status, said)), {status: answer.status, headers: {'content-type': 'application/json', ...(after ? {'retry-after': after} : {})}}),
          size: 0
        };
      }
      // A signature is about this conversation, the rest about the model
      if (route.native) body = {...body, messages: withoutThoughts(body.messages)};
      else this.lacks.set(key, {...lacks, [lacking]: true});
    }
  }

  private async translate(answer: Response, body: any, response: http.ServerResponse, write: (chunk: Uint8Array) => Promise<void>): Promise<void> {
    const whole = answer.headers.get('content-type')?.includes('application/json');
    const chunks = whole ? (async function* () {
      const json = await answer.json() as any;
      yield {...json, choices: (json.choices || []).map((c: any) => ({...c, delta: c.message}))};
    })() : events(answer.body as unknown as AsyncIterable<Uint8Array>);
    const list = fromChat(chunks, body.model, this.signatures);
    const encoder = new TextEncoder();
    if (!body.stream) {
      const message = await together(list);
      response.writeHead(200, {'content-type': 'application/json'});
      await write(encoder.encode(JSON.stringify(message)));
      return;
    }
    response.writeHead(200, {'content-type': 'text/event-stream'});
    try {
      for await (const event of list) await write(encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
    } catch (e) {
      if (response.destroyed) throw e;
      await write(encoder.encode(`event: error\ndata: ${JSON.stringify({type: 'error', error: {type: 'api_error', message: (e as Error).message}})}\n\n`));
    }
  }

  /** The stream ended before it told the cost */
  private async askCost(tag: string, id: string, route: Route, model: string): Promise<void> {
    for (const wait of ASK_AFTER_MS) {
      await new Promise(resolve => setTimeout(resolve, wait).unref());
      try {
        const answer = await fetch(`${route.url}/v1/generation?id=${encodeURIComponent(id)}`, {headers: route.headers});
        const cost = answer.ok ? ((await answer.json()) as {data?: {total_cost?: number}}).data?.total_cost : undefined;
        if (typeof cost === 'number') {
          if (cost > 0) this.o.spent(tag, cost, model);
          return;
        }
      } catch {}
    }
  }
}

const withoutThoughts = (messages: any[]): any[] => messages.map(m => (m.role === 'assistant' && Array.isArray(m.content) ? {...m, content: m.content.filter((b: any) => !/thinking$/.test(b.type))} : m)).filter(m => m.content.length);

/** What a refusal is about, when the request can do without it */
const missing = (said: string, route: Route, has: {tools: boolean; images: boolean; thinking: boolean}, sent: any): keyof Lacks | null => {
  const thoughts = sent.messages.some((m: any) => m.role === 'assistant' && Array.isArray(m.content) && m.content.some((b: any) => /thinking$/.test(b.type)));
  if (route.native) return thoughts && /signature|thinking/i.test(said) ? 'thinking' : null;
  if (sent.stream_options && /stream_options/.test(said)) return 'usage';
  if (has.thinking && (sent.thinking || thoughts) && /think|reasoning|signature/i.test(said)) return 'thinking';
  if (sent.tools && /tool|function/i.test(said) && /support/i.test(said)) return 'tools';
  return has.images && /image|vision|multimodal|modalit/i.test(said) && /support|image_url|invalid|expected/i.test(said) ? 'images' : null;
};

/** Finds the id and the cost in an answer while it passes by. Without a cost in it, the tokens are counted */
export class Meter {
  id = '';
  cost: number | null = null;
  private readonly price: Price | null;
  /** Characters of the request, for an answer that ended before it told the tokens */
  private readonly size: number;
  private used: Usage = {};
  private written = 0;
  private rest = '';
  private readonly decoder = new TextDecoder();

  constructor(price: Price | null = null, size = 0) {
    this.price = price;
    this.size = size;
  }

  read(chunk: Uint8Array): void {
    this.rest += this.decoder.decode(chunk, {stream: true});
    const lines = this.rest.split('\n');
    this.rest = lines.pop()!;
    for (const line of lines) this.line(line);
  }

  end(): void {
    this.line(this.rest);
    this.rest = '';
    const {price, used} = this;
    if (this.cost !== null || !price || !this.id) return;
    const input = used.input_tokens || used.cache_read_input_tokens ? used.input_tokens || 0 : this.size / 4;
    this.cost = input * price.input + (used.cache_read_input_tokens || 0) * price.cacheRead + (used.cache_creation_input_tokens || 0) * price.cacheWrite + Math.max(used.output_tokens || 0, this.written / 4) * price.output;
  }

  private line(line: string): void {
    const json = line.startsWith('data:') ? line.slice(5) : line;
    if (!/^\s*\{/.test(json)) return;
    if (this.price && /"content_block_delta"/.test(json)) this.written += Math.max(0, json.length - 100);
    if (!/"(id|cost|usage)"/.test(json)) return;
    try {
      const event = JSON.parse(json) as {id?: string; type?: string; usage?: Usage; message?: {id?: string; usage?: Usage}};
      this.id ||= event.message?.id || (event.type === 'message' && event.id) || '';
      const usage = event.usage || event.message?.usage;
      if (!usage) return;
      if (typeof usage.cost === 'number') this.cost = usage.cost;
      for (const [name, n] of Object.entries(usage)) if (typeof n === 'number' && n > 0) this.used[name as keyof Usage] = n;
      if (event.type === 'message_delta') this.written = 0; // told now
    } catch {}
  }
}

const fail = (response: http.ServerResponse, status: number, message: string): void => {
  response.writeHead(status, {'content-type': 'application/json'});
  response.end(JSON.stringify({type: 'error', error: {type: 'api_error', message}}));
};

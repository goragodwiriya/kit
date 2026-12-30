/**
 * Stands between Claude Code and OpenRouter, on 127.0.0.1. Claude Code and the
 * commands it runs only ever see a password for one answer, never the key, and
 * what every request cost is known, also of subagents and stopped answers.
 */
import http from 'node:http';
import {randomBytes} from 'node:crypto';
import type {AddressInfo} from 'node:net';

const PATHS = new Set(['/v1/messages', '/v1/messages/count_tokens']);
/** Of a request; the rest is about the connection or would tell who is asking */
const PASS_ON = ['content-type', 'anthropic-version', 'anthropic-beta', 'accept'];
/** When to ask what a broken off request cost: OpenRouter knows it a moment later */
const ASK_AFTER_MS = [3000, 10000, 30000];

interface Usage {
  cost?: number;
}

export interface RelayOptions {
  key: () => string;
  /** cost in USD of one request made with a password that open() gave for `tag` */
  spent: (tag: string, usd: number) => void;
  upstream?: string;
}

export class Relay {
  private readonly o: RelayOptions;
  private readonly upstream: string;
  private readonly tags = new Map<string, string>();
  private readonly server: http.Server;

  constructor(o: RelayOptions) {
    this.o = o;
    this.upstream = o.upstream || 'https://openrouter.ai/api';
    this.server = http.createServer((request, response) => {
      this.handle(request, response).catch(e => {
        if (response.headersSent) response.destroy();
        else fail(response, 502, e instanceof Error ? reasonOf(e) : String(e));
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

  /** A password for the requests of one answer. Give it back with shut() */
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
    if (request.method !== 'POST' || !PATHS.has(url.pathname)) {
      return fail(response, 404, 'Not found');
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const gone = new AbortController();
    response.on('close', () => gone.abort());
    const answer = await fetch(this.upstream + url.pathname + url.search, {
      method: 'POST',
      headers: {
        ...Object.fromEntries(PASS_ON.filter(name => request.headers[name]).map(name => [name, String(request.headers[name])])),
        authorization: `Bearer ${this.o.key()}`
      },
      body: Buffer.concat(chunks),
      signal: gone.signal
    });
    response.writeHead(answer.status, {
      'content-type': answer.headers.get('content-type') || 'application/json',
      ...(answer.headers.get('retry-after') ? {'retry-after': answer.headers.get('retry-after')!} : {})
    });
    const meter = new Meter();
    try {
      for await (const chunk of answer.body || []) {
        meter.read(chunk);
        if (!response.write(chunk)) await new Promise(resolve => response.once('drain', resolve).once('close', resolve));
      }
      response.end();
    } catch (e) {
      if (!gone.signal.aborted) throw e;
    } finally {
      meter.end();
      if (meter.cost !== null) {
        if (meter.cost > 0) this.o.spent(tag, meter.cost);
      } else if (meter.id) {
        void this.askCost(tag, meter.id);
      }
    }
  }

  /** The stream ended before it told the cost */
  private async askCost(tag: string, id: string): Promise<void> {
    for (const wait of ASK_AFTER_MS) {
      await new Promise(resolve => setTimeout(resolve, wait).unref());
      try {
        const answer = await fetch(`${this.upstream}/v1/generation?id=${encodeURIComponent(id)}`, {headers: {authorization: `Bearer ${this.o.key()}`}});
        const cost = answer.ok ? ((await answer.json()) as {data?: {total_cost?: number}}).data?.total_cost : undefined;
        if (typeof cost === 'number') {
          if (cost > 0) this.o.spent(tag, cost);
          return;
        }
      } catch {}
    }
  }
}

/** Finds the id and the cost in an answer while it passes by */
export class Meter {
  id = '';
  cost: number | null = null;
  private rest = '';
  private readonly decoder = new TextDecoder();

  read(chunk: Uint8Array): void {
    this.rest += this.decoder.decode(chunk, {stream: true});
    const lines = this.rest.split('\n');
    this.rest = lines.pop()!;
    for (const line of lines) this.line(line);
  }

  end(): void {
    this.line(this.rest);
    this.rest = '';
  }

  private line(line: string): void {
    const json = line.startsWith('data:') ? line.slice(5) : line;
    if (!/^\s*\{/.test(json) || !/"(id|cost)"/.test(json)) return;
    try {
      const event = JSON.parse(json) as {id?: string; type?: string; usage?: Usage; message?: {id?: string; usage?: Usage}};
      this.id ||= event.message?.id || (event.type === 'message' && event.id) || '';
      const cost = event.usage?.cost ?? event.message?.usage?.cost;
      if (typeof cost === 'number') this.cost = cost;
    } catch {}
  }
}

const fail = (response: http.ServerResponse, status: number, message: string): void => {
  response.writeHead(status, {'content-type': 'application/json'});
  response.end(JSON.stringify({type: 'error', error: {type: 'api_error', message}}));
};

const reasonOf = (e: Error): string => {
  const {cause} = e as {cause?: {code?: string}};
  return cause?.code ? `ต่อ OpenRouter ไม่ได้ (${cause.code})` : e.message;
};

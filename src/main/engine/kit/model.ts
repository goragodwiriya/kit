/** Asks the model, through the relay, in the words of the Messages API */
import {events} from '../../translate.ts';

/** A piece of a message. What a provider puts into one goes back to it as it came */
export interface Block {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: any;
  tool_use_id?: string;
  content?: string | Block[];
  is_error?: boolean;
  source?: {type: 'base64'; media_type: string; data: string};
  [more: string]: unknown;
}
export interface Spoken {
  role: 'user' | 'assistant';
  content: Block[];
}
export interface ToolText {
  name: string;
  description: string;
  input_schema: object;
}

export interface Question {
  url: string;
  password: string;
  model: string;
  system: string;
  tools: ToolText[];
  messages: Spoken[];
  /** Tokens of the longest answer */
  longest: number;
  signal: AbortSignal;
}

export interface Answer {
  content: Block[];
  /** Calls whose input came as something that is no JSON, by id: what came */
  garbled: Map<string, string>;
  /** end_turn, tool_use, max_tokens ... */
  stop: string;
  /** Of the whole conversation with this answer; 0: the provider does not tell */
  tokens: number;
}

/** What is heard while the model writes */
export interface Ears {
  begins: (type: string, name?: string) => void;
  more: (text: string) => void;
  ends: (block: Block) => void;
  /** It broke off: what was heard is void */
  again: () => void;
}

const TRIES = 4;
const WAIT_MS = [1000, 3000, 8000];

/** The provider said no, or nothing that makes sense */
export class Refusal extends Error {
  readonly status: number;
  /** ms to wait before it makes sense to ask again */
  readonly after: number;

  constructor(message: string, status = 0, after = 0) {
    super(message);
    this.status = status;
    this.after = after;
  }

  /** The conversation does not fit into the model */
  get tooLong(): boolean {
    return this.status === 413 || /prompt is too long|too many (input )?tokens|context[ _-]?(length|window|size)|maximum (context|prompt)|exceeds? .{0,40}(context|token)|reduce the length/i.test(this.message);
  }

  get passes(): boolean {
    return !this.tooLong && (this.status === 0 || [408, 409, 425, 429].includes(this.status) || this.status >= 500);
  }
}

/** What models turned out not to take, learned from their refusals */
const thoughtless = new Set<string>();
const shortest = new Map<string, number>();
const SHORT = 8192;

/** Marks up to where the provider may keep what it has read: the same start is cheaper the next time */
const marked = (messages: Spoken[]): Spoken[] => {
  const ends = [messages.length - 1, messages.findLastIndex((m, i) => i < messages.length - 1 && m.role === 'user')];
  return messages.map((m, i) => {
    const at = ends.includes(i) ? m.content.findLastIndex(b => !/thinking$/.test(b.type)) : -1;
    return at < 0 ? m : {...m, content: m.content.map((b, n) => (n === at ? {...b, cache_control: {type: 'ephemeral'}} : b))};
  });
};

const bodyOf = ({model, system, tools, messages, longest}: Question): object => ({
  model, max_tokens: Math.min(longest, shortest.get(model) || longest), stream: true,
  system: [{type: 'text', text: system, cache_control: {type: 'ephemeral'}}],
  messages: marked(!thoughtless.has(model) ? messages : messages.map(m => ({...m, content: m.content.filter(b => !/thinking$/.test(b.type))})).filter(m => m.content.length)),
  ...(tools.length ? {tools} : {}),
  ...(thoughtless.has(model) ? {} : {thinking: {type: 'adaptive'}})
});

/** A JSON object, also one with what weak models add: a fence around it, or nothing at all */
const objectOf = (text: string): Record<string, unknown> | null => {
  for (const attempt of [text || '{}', text.replace(/^\s*```(json)?|```\s*$/g, '')]) {
    try {
      const value: unknown = JSON.parse(attempt);
      if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
    } catch {}
  }
  return null;
};

const once = async (q: Question, ears: Ears): Promise<Answer> => {
  const response = await fetch(`${q.url}/v1/messages`, {
    method: 'POST', signal: q.signal, body: JSON.stringify(bodyOf(q)),
    headers: {'content-type': 'application/json', accept: 'text/event-stream', 'anthropic-version': '2023-06-01', authorization: `Bearer ${q.password}`}
  });
  if (!response.ok || !response.body) {
    const said = await response.text();
    let message = said;
    try {
      const {error} = JSON.parse(said);
      message = error?.message || (typeof error === 'string' ? error : said);
    } catch {}
    throw new Refusal(message.trim() || `HTTP ${response.status}`, response.status, Number(response.headers.get('retry-after')) * 1000 || 0);
  }
  const blocks: Block[] = [];
  const written: string[] = [];
  const garbled: Answer['garbled'] = new Map();
  const used = {input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0};
  const count = (usage: Partial<typeof used> = {}): void => {
    for (const name of Object.keys(used) as (keyof typeof used)[]) if (Number(usage?.[name]) > 0) used[name] = Number(usage[name]);
  };
  let stop = '';
  let whole = false;
  for await (const event of events(response.body as unknown as AsyncIterable<Uint8Array>) as AsyncIterable<any>) {
    if (event.type === 'message_start') {
      count(event.message?.usage);
    } else if (event.type === 'content_block_start') {
      blocks[event.index] = {...event.content_block};
      written[event.index] = '';
      ears.begins(event.content_block.type, event.content_block.name);
    } else if (event.type === 'content_block_delta') {
      const block = blocks[event.index];
      const {delta} = event;
      if (!block) continue;
      if (delta.type === 'text_delta') {
        block.text = (block.text || '') + delta.text;
        ears.more(delta.text);
      } else if (delta.type === 'thinking_delta') {
        block.thinking = String(block.thinking || '') + delta.thinking;
      } else if (delta.type === 'signature_delta') {
        block.signature = String(block.signature || '') + delta.signature;
      } else if (delta.type === 'input_json_delta') {
        written[event.index] += delta.partial_json;
      }
    } else if (event.type === 'content_block_stop') {
      const block = blocks[event.index];
      if (block?.type === 'tool_use') {
        const text = written[event.index];
        const input = text || !block.input ? objectOf(text) : block.input;
        if (!input) garbled.set(block.id!, text);
        block.input = input || {};
      }
      if (block) ears.ends(block);
    } else if (event.type === 'message_delta') {
      stop = event.delta?.stop_reason || stop;
      count(event.usage);
    } else if (event.type === 'message_stop') {
      whole = true;
    } else if (event.type === 'error') {
      throw new Refusal(event.error?.message || 'The model broke off', event.error?.type === 'invalid_request_error' ? 400 : 0);
    }
  }
  if (!whole && !stop) throw new Refusal('The answer broke off');
  return {
    content: blocks.filter(b => b && (b.type !== 'text' || b.text?.trim())), garbled, stop,
    tokens: used.input_tokens + used.cache_read_input_tokens + used.cache_creation_input_tokens + used.output_tokens
  };
};

/** @throws Refusal with the words of the provider */
export const ask = async (q: Question, ears: Ears): Promise<Answer> => {
  for (let tries = 1; ; tries++) {
    let heard = false;
    const hear = <A extends unknown[]>(tell: (...a: A) => void) => (...a: A): void => {
      heard = true;
      tell(...a);
    };
    try {
      return await once(q, {begins: hear(ears.begins), more: hear(ears.more), ends: hear(ears.ends), again: ears.again});
    } catch (e) {
      if (q.signal.aborted) throw e;
      const refusal = e instanceof Refusal ? e : new Refusal(((e as {cause?: Error}).cause || (e as Error)).message);
      if (heard) ears.again();
      if (refusal.status === 400 && !refusal.tooLong && /thinking|adaptive|signature/i.test(refusal.message) && !thoughtless.has(q.model)) {
        thoughtless.add(q.model);
        continue;
      }
      if (refusal.status === 400 && !refusal.tooLong && /max_(completion_|output_)?tokens/i.test(refusal.message) && q.longest > SHORT && !shortest.has(q.model)) {
        const named = refusal.message.match(/\d[\d,]{3,}/g)?.map(n => Number(n.replaceAll(',', ''))).filter(n => n < q.longest) || [];
        shortest.set(q.model, Math.max(...named, SHORT));
        continue;
      }
      if (!refusal.passes || tries >= TRIES) throw refusal;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, Math.min(refusal.after || WAIT_MS[tries - 1], 60000));
        q.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(refusal);
        }, {once: true});
      });
    }
  }
};

/** Some four characters for a token in English, far fewer in Thai. Pictures count for themselves */
export const guessTokens = (value: unknown): number => {
  let pictures = 0;
  const text = JSON.stringify(value, (key, v) => {
    if (key !== 'source') return v;
    pictures++;
    return 0;
  }) || '';
  const thai = text.match(/[\u0E00-\u0E7F]/g)?.length || 0;
  return Math.round((text.length - thai) / 3.8 + thai / 1.6 + pictures * 1500);
};

/**
 * Claude Code speaks the Messages API of Anthropic, with its newest parts. Here a request becomes one that
 * other companies understand: the plain Messages API, or Chat Completions, the API of OpenAI that most of them have.
 */
import {createHash, randomUUID} from 'node:crypto';

type Any = Record<string, any>;
interface Block extends Any {
  type: string;
}

const textOf = (content: unknown): string => (typeof content === 'string' ? content : ((content || []) as Block[]).map(b => b.text || '').filter(Boolean).join('\n\n'));
const blocksOf = (content: unknown): Block[] => (typeof content === 'string' ? [{type: 'text', text: content}] : (content || []) as Block[]);

/** Only what the Messages API had from the start */
export const plain = (body: Any, o: {tools: boolean; images: boolean; thinking: boolean}): Any => {
  const {context_management, output_config, metadata, betas, thinking, system, messages, tools, tool_choice, ...rest} = body;
  const block = (b: Block): Block[] => {
    const {cache_control, ...kept} = b;
    if (b.type === 'tool_result') {
      const content = blocksOf(b.content).flatMap(block);
      return [{type: 'tool_result', tool_use_id: b.tool_use_id, content: content.length ? content : [{type: 'text', text: '(nothing)'}], ...(b.is_error ? {is_error: true} : {})}];
    }
    if (b.type === 'image' && !o.images) return [{type: 'text', text: '[A picture. You cannot see pictures: say so, and that another model can.]'}];
    if (b.type === 'tool_reference') return [{type: 'text', text: `The tool ${b.tool_name} can be used now.`}];
    if (b.type === 'text' || b.type === 'image' || b.type === 'tool_use') return b.type === 'text' && !b.text ? [] : [kept as Block];
    return (b.type === 'thinking' && o.thinking) ? [kept as Block] : [];
  };
  const said: {role: string; content: Block[]}[] = [];
  for (const m of messages as {role: string; content: unknown}[]) {
    const role = m.role === 'assistant' ? 'assistant' : 'user'; // what the program says in the middle comes as "system"
    const content = blocksOf(m.content).flatMap(block);
    if (!content.length) continue;
    if (said.at(-1)?.role === role) said.at(-1)!.content.push(...content);
    else said.push({role, content});
  }
  // The results of tools have to come first
  for (const m of said) if (m.role === 'user') m.content.sort((a, b) => Number(b.type === 'tool_result') - Number(a.type === 'tool_result'));
  const known = !o.tools ? [] : ((tools || []) as Any[]).filter(t => t.input_schema && t.name !== 'DeferredToolPlaceholder').map(({name, description, input_schema}) => ({name, description, input_schema}));
  return {
    ...rest,
    ...(system ? {system: textOf(system)} : {}),
    messages: said,
    ...(known.length ? {tools: known, ...(tool_choice ? {tool_choice} : {})} : {}),
    ...(o.thinking && thinking && thinking.type !== 'disabled' && rest.max_tokens > 2048 ? {thinking: {type: 'enabled', budget_tokens: Math.min(16000, Math.floor(rest.max_tokens / 2))}} : {})
  };
};

/** Without the tools the conversation has used, when a model without tools goes on with it */
const told = (b: Block): string => (b.type === 'tool_use' ? `[Used ${b.name}: ${JSON.stringify(b.input)}]` : `[Result: ${textOf(b.content)}]`);
export const withoutTools = (body: Any): Any => ({...body, messages: body.messages.map((m: Any) => ({...m, content: m.content.map((b: Block) => (b.type === 'tool_use' || b.type === 'tool_result' ? {type: 'text', text: told(b)} : b))}))});

/** What Gemini wants back with a tool call that it made, by the id of the call */
export type Signatures = Map<string, unknown>;
const GOOGLE_ONLY = new Set(['$schema', '$id', '$comment', 'additionalProperties', 'unevaluatedProperties', 'propertyNames', 'patternProperties', 'exclusiveMinimum', 'exclusiveMaximum', 'contentEncoding', 'examples']);
const simpler = (schema: unknown, isMap = false): unknown => (Array.isArray(schema) ? schema.map(s => simpler(s)) : schema && typeof schema === 'object'
  ? Object.fromEntries(Object.entries(schema).filter(([k]) => isMap || !GOOGLE_ONLY.has(k)).map(([k, v]) => (k === 'const' && !isMap ? ['enum', [v]] : [k, simpler(v, k === 'properties' && !isMap)])))
  : schema);

/** @param body a plain() one */
export const toChat = (body: Any, url: string, signatures: Signatures): Any => {
  const google = /\bgoogleapis\.com\b/.test(url);
  const mistral = /\bmistral\.ai\b/.test(url);
  const idOf = (id: string): string => (mistral ? (/^[a-zA-Z0-9]{9}$/.test(id) ? id : createHash('sha256').update(id).digest('hex').slice(0, 9)) : /^[\w-]{1,40}$/.test(id) ? id : 'call_' + createHash('sha256').update(id).digest('hex').slice(0, 24));
  const parts = (blocks: Block[]): unknown => (blocks.every(b => b.type === 'text') ? blocks.map(b => b.text).join('\n\n')
    : blocks.map(b => (b.type === 'text' ? {type: 'text', text: b.text} : {type: 'image_url', image_url: {url: b.source.type === 'base64' ? `data:${b.source.media_type};base64,${b.source.data}` : b.source.url}})));
  const messages: Any[] = body.system ? [{role: 'system', content: body.system}] : [];
  for (const m of body.messages as {role: string; content: Block[]}[]) {
    if (m.role === 'assistant') {
      const calls = m.content.filter(b => b.type === 'tool_use');
      const text = m.content.filter(b => b.type === 'text').map(b => b.text).join('\n\n');
      if (!text && !calls.length) continue;
      messages.push({
        role: 'assistant', content: text || null,
        ...(calls.length ? {tool_calls: calls.map((b, i) => ({
          id: idOf(b.id), type: 'function', function: {name: b.name, arguments: JSON.stringify(b.input ?? {})},
          // Only the first of several calls has one; for a call that another model made Google names this text
          ...(google && (signatures.has(b.id) || i === 0) ? {extra_content: signatures.get(b.id) ?? {google: {thought_signature: 'skip_thought_signature_validator'}}} : {})
        }))} : {})
      });
      continue;
    }
    const pictures: Block[] = [];
    for (const b of m.content.filter(x => x.type === 'tool_result')) {
      const seen = (b.content as Block[]).filter(c => c.type === 'image');
      pictures.push(...seen);
      messages.push({role: 'tool', tool_call_id: idOf(b.tool_use_id), content: (b.is_error ? 'Error: ' : '') + (textOf(b.content) || (seen.length ? 'The picture follows.' : '(nothing)'))});
    }
    const rest = [...pictures, ...m.content.filter(x => x.type !== 'tool_result')];
    if (rest.length) messages.push({role: 'user', content: parts(rest)});
  }
  const choice = body.tool_choice?.type;
  return {
    model: body.model,
    messages,
    stream: true,
    ...(mistral ? {} : {stream_options: {include_usage: true}}),
    ...(body.tools ? {
      tools: body.tools.map((t: Any) => ({type: 'function', function: {name: t.name, description: t.description, parameters: google ? simpler(t.input_schema) : t.input_schema}})),
      ...(choice && choice !== 'auto' ? {tool_choice: choice === 'any' ? 'required' : choice === 'tool' ? {type: 'function', function: {name: body.tool_choice.name}} : 'none'} : {})
    } : {})
  };
};

/** The lines "data: …" of a stream as objects */
export async function* events(stream: AsyncIterable<Uint8Array>): AsyncGenerator<Any> {
  const decoder = new TextDecoder();
  let rest = '';
  const read = (line: string): Any | null => {
    const json = /^data:\s*(\{.*)$/.exec(line.trimEnd())?.[1];
    return json ? JSON.parse(json) : null;
  };
  for await (const chunk of stream) {
    rest += decoder.decode(chunk, {stream: true});
    const lines = rest.split('\n');
    rest = lines.pop()!;
    for (const line of lines) {
      const event = read(line);
      if (event) yield event;
    }
  }
  const last = read(rest);
  if (last) yield last;
}

/** A stream of Chat Completions as events of the Messages API */
export async function* fromChat(chunks: AsyncIterable<Any>, model: string, signatures: Signatures): AsyncGenerator<Any> {
  let index = -1;
  let open: {type: 'text' | 'thinking' | 'tool'; id?: string; at?: number} | null = null;
  let finish = '';
  let used: Any | null = null;
  let tools = 0;
  let id = '';
  const start = (type: 'text' | 'thinking', block: Any): Any[] => (open?.type === type ? [] : [...end(), (open = {type}, {type: 'content_block_start', index: ++index, content_block: block})]);
  const end = (): Any[] => {
    const was = open;
    open = null;
    return was ? [{type: 'content_block_stop', index}] : [];
  };
  for await (const chunk of chunks) {
    if (chunk.error) throw new Error(typeof chunk.error === 'string' ? chunk.error : chunk.error.message || JSON.stringify(chunk.error));
    if (!id) {
      id = chunk.id || randomUUID();
      yield {type: 'message_start', message: {id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: {input_tokens: 0, output_tokens: 0}}};
    }
    used = chunk.usage || used;
    const choice = chunk.choices?.[0];
    if (!choice) continue;
    const delta = choice.delta || {};
    const thought = delta.reasoning_content || delta.reasoning;
    if (typeof thought === 'string' && thought) {
      yield* start('thinking', {type: 'thinking', thinking: '', signature: ''});
      yield {type: 'content_block_delta', index, delta: {type: 'thinking_delta', thinking: thought}};
    }
    const text = typeof delta.content === 'string' ? delta.content : textOf(delta.content);
    if (text) {
      yield* start('text', {type: 'text', text: ''});
      yield {type: 'content_block_delta', index, delta: {type: 'text_delta', text}};
    }
    for (const call of delta.tool_calls || []) {
      const at: number = call.index ?? 0;
      const now = open as {type: string; id?: string; at?: number} | null;
      if (now?.type !== 'tool' || now.at !== at || (call.id && call.id !== now.id)) {
        if (!call.function?.name) throw new Error('The model sent its tool calls mixed up');
        yield* end();
        const own: string = call.id || `call_${randomUUID().replace(/-/g, '')}`;
        open = {type: 'tool', id: own, at};
        tools++;
        yield {type: 'content_block_start', index: ++index, content_block: {type: 'tool_use', id: own, name: call.function.name, input: {}}};
      }
      if (call.extra_content) {
        signatures.set((open as unknown as {id: string}).id, call.extra_content);
        if (signatures.size > 5000) signatures.delete(signatures.keys().next().value!);
      }
      const input = call.function?.arguments;
      const json = typeof input === 'string' ? input : input ? JSON.stringify(input) : '';
      if (json) yield {type: 'content_block_delta', index, delta: {type: 'input_json_delta', partial_json: json}};
    }
    finish = choice.finish_reason || finish;
  }
  if (!id) throw new Error('The answer was empty');
  yield* end();
  const cached = used?.prompt_tokens_details?.cached_tokens || 0;
  yield {
    type: 'message_delta', delta: {stop_reason: finish === 'length' ? 'max_tokens' : tools ? 'tool_use' : 'end_turn', stop_sequence: null},
    usage: {input_tokens: Math.max(0, (used?.prompt_tokens || 0) - cached), cache_read_input_tokens: cached, cache_creation_input_tokens: 0, output_tokens: used?.completion_tokens || 0, ...(typeof used?.cost === 'number' ? {cost: used.cost} : {})}
  };
  yield {type: 'message_stop'};
}

/** The events put together, for who did not ask for a stream */
export const together = async (list: AsyncIterable<Any>): Promise<Any> => {
  let message: Any = {};
  let json = '';
  for await (const e of list) {
    if (e.type === 'message_start') {
      message = e.message;
    } else if (e.type === 'content_block_start') {
      message.content.push(e.content_block);
      json = '';
    } else if (e.type === 'content_block_delta') {
      const block = message.content.at(-1);
      if (e.delta.type === 'text_delta') block.text += e.delta.text;
      else if (e.delta.type === 'thinking_delta') block.thinking += e.delta.thinking;
      else json += e.delta.partial_json;
    } else if (e.type === 'content_block_stop') {
      const block = message.content.at(-1);
      if (block.type === 'tool_use') block.input = JSON.parse(json || '{}');
    } else if (e.type === 'message_delta') {
      message = {...message, ...e.delta, usage: e.usage};
    }
  }
  return message;
};

/** The error of any company, in words that Claude Code knows: too long a conversation gets a summary then */
export const problem = (status: number, answer: string): Any => {
  let message = answer.slice(0, 1000);
  try {
    const json = JSON.parse(answer);
    const error = (Array.isArray(json) ? json[0] : json).error ?? json;
    message = String(typeof error === 'string' ? error : error.message ?? error.detail ?? json.message ?? message);
  } catch {}
  if (/context.{0,20}(length|window|limit)|maximum context|too many (input )?tokens|exceed\w* .{0,40}token|input.{0,20}too long|prompt.{0,20}too long/i.test(message)) message = `prompt is too long: ${message}`;
  const type = {400: 'invalid_request_error', 401: 'authentication_error', 402: 'billing_error', 403: 'permission_error', 404: 'not_found_error', 413: 'request_too_large', 429: 'rate_limit_error', 529: 'overloaded_error'}[status] || (status < 500 ? 'invalid_request_error' : 'api_error');
  return {type: 'error', error: {type, message}};
};

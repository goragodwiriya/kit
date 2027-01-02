/** What Claude Code tells, in the words of engine.ts */
import type {SDKMessage} from '@anthropic-ai/claude-agent-sdk';
import type {Mode} from '../../../shared/types.ts';
import {OWN} from '../../relay.ts';
import type {Event, Result} from '../engine.ts';
import type {Input} from '../parts.ts';
import {isNote} from './options.ts';

const MODES: Mode[] = ['default', 'acceptEdits', 'plan'];

/** An error without what Claude Code writes before the words of Kit */
const wordsOf = (error: string): string => error.trim().replace(new RegExp(`(API Error: \\d+ )?${OWN}`), '');

/** did: what the tool itself gives beside the text for the model */
const resultOf = (block: {content?: unknown; is_error?: boolean}, did: unknown): Result => {
  const content = typeof block.content === 'string' ? [{type: 'text', text: block.content}] : Array.isArray(block.content) ? block.content : [];
  const more: Record<string, any> = did && typeof did === 'object' ? did : {};
  return {
    failed: !!block.is_error,
    output: content.map(c => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n').replace(/<\/?tool_use_error>/g, ''),
    pictures: content.filter(c => c.type === 'image' && c.source?.type === 'base64').map(c => c.source.data),
    hunks: more.structuredPatch,
    created: more.type === 'create',
    ...(typeof more.content === 'string' ? {written: more.content} : {}),
    answers: more.answers
  };
};

/** home: the folder of its own notes */
export function* eventsOf(message: SDKMessage, home: string): Generator<Event> {
  const {type, command_uuid: said, state} = message as {type: string; command_uuid?: string; state?: string}; // not in the types of the SDK
  if (type === 'command_lifecycle') {
    if (state !== 'queued') yield {type: 'heard', id: said!, read: state !== 'cancelled'};
  } else if (message.type === 'stream_event') {
    const {event} = message;
    if (message.parent_tool_use_id) return;
    if (event.type === 'content_block_start') {
      const block = event.content_block;
      if (block.type === 'tool_use') yield {type: 'begins', what: 'tool', tool: block.name};
      else yield {type: 'begins', what: block.type === 'text' || block.type === 'thinking' ? block.type : ''};
    } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      yield {type: 'more', text: event.delta.text};
    }
  } else if (message.type === 'assistant') {
    const inner = message.parent_tool_use_id;
    const {content, model, usage} = message.message;
    if (message.error || model === '<synthetic>') {
      yield {type: 'trouble', text: wordsOf(content.map(c => (c.type === 'text' ? c.text : '')).join(' '))};
      return;
    }
    for (const block of content) {
      if (block.type === 'tool_use') {
        const input = (block.input || {}) as Input;
        yield inner ? {type: 'inner', of: inner, tool: block.name, input}
          : {type: 'step', step: {id: block.id, tool: block.name, input}, aside: isNote(home, input.file_path)};
      } else if (block.type === 'text' && !inner) {
        yield {type: 'text', text: block.text};
      }
    }
    if (!inner) yield {type: 'leaf', id: message.uuid, tokens: (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.output_tokens || 0)};
  } else if (message.type === 'user' && !message.parent_tool_use_id && message.uuid) {
    yield {type: 'leaf', id: message.uuid};
    for (const block of Array.isArray(message.message.content) ? message.message.content : []) {
      if (block.type === 'tool_result') yield {type: 'result', id: block.tool_use_id, result: resultOf(block, message.tool_use_result)};
    }
  } else if (message.type === 'system' && message.subtype === 'init') {
    yield {type: 'session', id: message.session_id};
  } else if (message.type === 'system' && message.subtype === 'status') {
    yield {type: 'summing', on: message.status === 'compacting'};
    if (message.compact_result === 'failed') {
      yield {type: 'unsummed', short: message.compact_error === 'too_few_groups', error: wordsOf(message.compact_error || '')};
    }
    if (MODES.includes(message.permissionMode as Mode)) yield {type: 'mode', mode: message.permissionMode as Mode};
  } else if (message.type === 'system' && message.subtype === 'compact_boundary') {
    const {trigger, pre_tokens: before, post_tokens: after} = message.compact_metadata;
    yield {type: 'summed', auto: trigger === 'auto', before, after: after || 0};
  } else if (message.type === 'result') {
    yield {type: 'answered', ok: !message.is_error, error: !message.is_error ? '' : message.subtype === 'success' ? message.result : message.errors.join('\n')};
  }
}

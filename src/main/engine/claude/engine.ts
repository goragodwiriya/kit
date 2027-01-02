/** Claude Code as an engine of Kit, through the Claude Agent SDK. Nothing outside of this folder knows the SDK */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {query, type CanUseTool, type Query, type SDKUserMessage} from '@anthropic-ai/claude-agent-sdk';
import type {ServerState} from '../../../shared/types.ts';
import type {Content, Engine, Event, Host, Job, Said, Turn} from '../engine.ts';
import {sweep} from '../sandbox.ts';
import {serverOf} from '../servers.ts';
import {eventsOf} from './events.ts';
import {environment, fullAt, optionsOf, sandboxOf, standing, withEnv} from './options.ts';

const CHECK_MS = 25000;
const EDITS = ['Edit', 'Write', 'NotebookEdit'];

export interface ClaudeEngineOptions {
  /** Folder of the app */
  home: string;
  /** Claude Code itself: ready() waits until it is there; left out: the Agent SDK knows */
  program?: {ready: () => Promise<void>; readonly file: string | undefined};
}

export class ClaudeEngine implements Engine {
  readonly fullAt = fullAt;
  private readonly program: ClaudeEngineOptions['program'];
  /** Its settings, its memory of the chats, and its notes */
  private readonly home: string;

  constructor({home, program}: ClaudeEngineOptions) {
    this.program = program;
    this.home = path.join(home, 'claude');
    fs.mkdirSync(this.home, {recursive: true, mode: 0o700});
    // The person's own instructions for Claude Code hold here too; permissions, hooks and login do not
    const link = path.join(this.home, 'CLAUDE.md');
    const own = path.join(os.homedir(), '.claude', 'CLAUDE.md');
    if (!fs.existsSync(link) && fs.existsSync(own)) {
      fs.rmSync(link, {force: true});
      if (process.platform !== 'win32') fs.symlinkSync(own, link);
    }
    if (process.platform === 'win32' && fs.existsSync(own)) fs.copyFileSync(own, link); // links are for administrators there
  }

  async ready(): Promise<void> {
    await this.program?.ready();
  }

  start(job: Job, said: AsyncIterable<Said>, host: Host, signal: AbortSignal): Turn {
    const abortController = new AbortController();
    if (signal.aborted) abortController.abort();
    signal.addEventListener('abort', () => abortController.abort(), {once: true});
    let stderr = '';
    const prompt = async function* (): AsyncGenerator<SDKUserMessage> {
      await null; // until live is there
      if (job.sandbox) await live.applyFlagSettings(sandboxOf(job.mode, job));
      let first = true;
      // It stays open to the end: otherwise there would be nobody to ask for approval
      for await (const {id, content} of said) {
        yield {type: 'user', uuid: id as SDKUserMessage['uuid'], session_id: '', parent_tool_use_id: null, message: {role: 'user', content: messageOf(content)}, ...(first ? {} : {priority: 'next'})};
        first = false;
      }
    };
    let servers: ServerState[] | null = null;
    const harmless = async (tool: string): Promise<boolean> => {
      try {
        servers ||= await statesOf(live);
        return servers.find(s => s.name === serverOf(tool))?.tools.find(t => tool === `mcp__${serverOf(tool)}__${t.name}`)?.reads === true;
      } catch {
        return false;
      }
    };
    const canUseTool: CanUseTool = async (tool, input, {toolUseID: id, signal: gone, suppressAlwaysAllowRule, suggestions}) => {
      const answer = await host.approve({id, tool, input, signal: gone, always: suppressAlwaysAllowRule ? null : standing(suggestions), harmless: () => harmless(tool)});
      if (!answer.allow) return {behavior: 'deny', message: answer.message, interrupt: !!answer.stop};
      return {behavior: 'allow', updatedInput: answer.input, ...(answer.rules || answer.mode ? {updatedPermissions: [
        ...(answer.rules ? [{type: 'addRules' as const, rules: answer.rules, behavior: 'allow' as const, destination: 'session' as const}] : []),
        ...(answer.mode ? [{type: 'setMode' as const, mode: answer.mode as 'default' | 'acceptEdits' | 'plan', destination: 'session' as const}] : [])
      ]} : {})};
    };
    const live: Query = query({
      prompt: prompt(),
      options: {
        ...optionsOf(job, this.home, this.program?.file),
        abortController,
        stderr: data => {
          stderr = (stderr + data).slice(-2000);
        },
        canUseTool,
        hooks: {
          PreToolUse: [{
            timeout: 900, // the browser may have to be downloaded
            hooks: [async event => {
              if (event.hook_event_name !== 'PreToolUse') return {};
              const input = (event.tool_input || {}) as Record<string, unknown>;
              let verdict = await host.before({id: event.tool_use_id, tool: event.tool_name, input});
              // Only for what stays in the sandbox: the same names would lead a program outside of it to what commands have left there
              if (job.sandbox && event.tool_name === 'Bash' && !input.dangerouslyDisableSandbox && !(verdict && 'decision' in verdict)) {
                const now = verdict?.input || input;
                verdict = {input: {...now, command: withEnv(String(now.command), job.sandbox.env)}};
              }
              return !verdict ? {} : {hookSpecificOutput: {hookEventName: 'PreToolUse' as const, ...('input' in verdict ? {updatedInput: verdict.input} : {permissionDecision: verdict.decision, permissionDecisionReason: verdict.reason})}};
            }]
          }],
          PostToolUse: [{
            hooks: [async event => {
              if (event.hook_event_name === 'PostToolUse') host.after(event.tool_use_id, event.tool_response, EDITS.includes(event.tool_name));
              return {};
            }]
          }],
          PostToolUseFailure: [{
            hooks: [async event => {
              if (event.hook_event_name === 'PostToolUseFailure') host.after(event.tool_use_id, event.error, false);
              return {};
            }]
          }]
        }
      }
    });
    const {home} = this;
    const events = async function* (): AsyncGenerator<Event> {
      let answered = false;
      try {
        for await (const message of live) {
          for (const event of eventsOf(message, home)) {
            if (event.type === 'answered') answered = true;
            if (event.type === 'mode' && job.sandbox) live.applyFlagSettings(sandboxOf(event.mode, job)).catch(e => console.error(e));
            yield event;
          }
        }
      } catch (e) {
        throw new Error(stderr.trim() || (e as Error).message);
      } finally {
        if (job.sandbox) sweep(job.folder);
      }
      if (!answered) yield {type: 'answered', ok: false, error: stderr.trim()};
    };
    return {
      events: events(),
      // Otherwise the model would go on with what the person said meanwhile
      stop: () => void (live as {interrupt(o: {cancelQueued: boolean}): Promise<unknown>}).interrupt({cancelQueued: true}).catch(() => {})
    };
  }

  async rewind(job: Job, question: string, dry: boolean): ReturnType<Engine['rewind']> {
    return idle(finished => query({prompt: finished, options: {...optionsOf(job, this.home, this.program?.file), resumeSessionAt: undefined, mcpServers: {}, permissionMode: 'default'}}), async live => {
      let did = await live.rewindFiles(question, {dryRun: true});
      if (!dry && did.canRewind && did.filesChanged?.length) {
        did = {...did, ...await live.rewindFiles(question), filesChanged: did.filesChanged};
      }
      const {canRewind, error = '', filesChanged: files = [], skippedLinks: skipped = 0} = did;
      return {ok: canRewind || /no file checkpoint|not found/i.test(error), error, files, skipped}; // nothing was changed then
    });
  }

  async check(job: Parameters<Engine['check']>[0]): Promise<ServerState[]> {
    return idle(finished => query({prompt: finished, options: {
      pathToClaudeCodeExecutable: this.program?.file, cwd: job.folder, tools: [], strictMcpConfig: true, settings: {disableAutoMode: 'disable'}, settingSources: [],
      env: environment(this.home, job), mcpServers: job.servers as NonNullable<Parameters<typeof query>[0]['options']>['mcpServers']
    }}), async live => {
      const end = Date.now() + CHECK_MS;
      for (;;) {
        const states = await statesOf(live);
        if (!states.some(s => s.state === 'pending') || Date.now() >= end) return states;
        await new Promise(resolve => setTimeout(resolve, 300));
      }
    });
  }
}

const messageOf = (content: string | Content[]): SDKUserMessage['message']['content'] => (typeof content === 'string' ? content : content.map(c => (c.type === 'text' ? c
  : {type: 'image' as const, source: {type: 'base64' as const, media_type: c.mimeType as 'image/png', data: c.data}})));

const statesOf = async (live: Query): Promise<ServerState[]> => (await live.mcpServerStatus()).map(s => ({
  name: s.name, state: s.status, error: (s.error || '').slice(0, 500),
  tools: (s.tools || []).map(t => ({name: t.name.replace(`mcp__${s.name}__`, ''), reads: t.annotations?.readOnly === true}))
}));

/** Claude Code without a question, for as long as the work with it takes */
const idle = async <T>(open: (prompt: AsyncIterable<SDKUserMessage>) => Query, work: (live: Query) => Promise<T>): Promise<T> => {
  const {promise: finished, resolve: finish} = Promise.withResolvers<void>();
  const live = open((async function* () {
    await finished;
  })());
  try {
    return await work(live);
  } finally {
    finish();
    live.close();
  }
};

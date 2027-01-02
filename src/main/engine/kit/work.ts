/**
 * The engine at work on one answer: it asks the model, runs the tools that the
 * model calls, and goes on until the model has nothing more to do.
 */
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import type {Approval, Content, Event, Rule, Said, Standing} from '../engine.ts';
import type {Input} from '../parts.ts';
import {sweep} from '../sandbox.ts';
import {startServers, type McpServer} from './mcp.ts';
import {mentioned} from './mentions.ts';
import {ask, guessTokens, Refusal, type Answer, type Block, type Ears, type ToolText} from './model.ts';
import {ABOUT_DATA, CALL_HINT, CUT_HINT, HELPERS, JUDGE_PROMPT, MODE_NOTES, PAGE_PROMPT, SILENT_HINT, SUMMARY_PROMPT, summaryText, WORK_PROMPT, WRITTEN_CALL} from './prompts.ts';
import {closedTo, commandsIn, ruleFits, ruleOf, textOf} from './rules.ts';
import {Keeper, Session, spoken, Talk, type Entry} from './session.ts';
import {agentsOf, instructionsFor, openSkill, Settings, skillsOf, type Agent, type Answered, type Skill} from './settings.ts';
import {filesTools, plainOf, short, textBlocks} from './tools/files.ts';
import {searchTools} from './tools/search.ts';
import {Cage, looked, OUTPUTS, shellTools} from './tools/shell.ts';
import {agentTool, askTool, planTools, searchTool, serverTool, skillTool} from './tools/talk.ts';
import type {May, Output, Place, Tool} from './tools/tool.ts';
import {webTools} from './tools/web.ts';
import type {Call, Calls, WireJob} from './wire.ts';

/** More than this is not sent with a request, also when the model could read more: every request sends the whole chat again */
const MAX_WINDOW = 200000;
const SMALL_WINDOW = 100000;
/** Tokens at which a chat is summed up. What is left is for the next steps and for the summary itself */
export const fullAt = (window: number): number => (window < SMALL_WINDOW ? window * 0.72 : Math.min(window, MAX_WINDOW) - 33000);
/** OpenRouter holds back what the longest answer would cost */
const LONGEST = 32000;
/** Part of a full chat that stays as it is when the rest is summed up */
const STAYS = 0.12;
const SERVERS_MS = 15_000;
/** More tokens than this for the tools of servers, and they are looked up when they are needed */
const MAX_TOOLS = 8000;
const MAX_RESULT = 100_000;
const AT_ONCE = 8;
/** A helper that does not come to an end */
const MAX_ROUNDS = 80;
const EDITS = ['Edit', 'Write', 'NotebookEdit'];
/** What a helper cannot do: only the chat itself talks to the person */
const ONLY_CHAT = ['Agent', 'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode'];
/** So long a hook may think before the person is asked what it may answer */
const HOOK_FIRST_MS = 1000;
/** They end with 1 when they find nothing, or a difference */
const FINDS = /^(grep|rg|find|diff|cmp|test|\[)$|^git (grep|diff)$/;
/** Hooks of a project know the helpers by the names that Claude Code gives its own */
const KNOWN_AS: Record<string, string> = {explore: 'Explore', helper: 'general-purpose'};

/** The way to Kit */
export interface Link {
  tell: (event: Event) => void;
  call: <C extends Call>(name: C, body: Calls[C][0], signal?: AbortSignal) => Promise<Calls[C][1]>;
}

/** What the person says, in its order */
export class Inbox {
  private readonly waiting: Said[] = [];
  private closed = false;
  private wake = (): void => {};

  put(said: Said): void {
    this.waiting.push(said);
    this.wake();
  }

  close(): void {
    this.closed = true;
    this.wake();
  }

  /** All that is there now */
  take(): Said[] {
    return this.waiting.splice(0);
  }

  async next(): Promise<Said | null> {
    while (!this.waiting.length && !this.closed) {
      await new Promise<void>(resolve => {
        this.wake = resolve;
      });
    }
    return this.waiting.shift() || null;
  }
}

/** Who thinks: the chat itself, or a helper */
interface Mind {
  talk: Talk;
  model: string;
  window: number;
  system: string;
  tools: () => Tool[];
  /** The step that sent this helper, '' for the chat itself */
  of: string;
  /** Added to the next request only */
  hint: string;
  /** What kind of helper it is, for hooks; '' for the chat itself */
  kind: string;
  /** Skills that are used now let it do this without asking, and keep it from that */
  lent: Rule[];
  barred: Rule[];
  /** A hook ended the answer, for this reason */
  ends: string | null;
}

class Stopped extends Error {}

const wordsOf = (content: Block[]): string => content.filter(b => b.type === 'text').map(b => b.text).join('\n\n').trim();
/** Whether a list of tools, as agents have it, means this one: by its name, or by its server */
const names = (list: string[], tool: string): boolean => list.some(entry => {
  const {toolName: name} = ruleOf(entry);
  return name === tool || (name.startsWith('mcp__') && tool.startsWith(name.endsWith('*') ? name.slice(0, -1) : name + '__'));
});
const longestFor = (window: number): number => (window < SMALL_WINDOW ? Math.round(window / 8) : LONGEST);

export class Work {
  private readonly job: WireJob;
  private readonly link: Link;
  private readonly inbox: Inbox;
  private readonly session: Session;
  private readonly settings: Settings;
  private readonly servers: McpServer[];
  private readonly cage: Cage | null;
  private readonly closed: (file: string) => boolean;
  private readonly rules: Rule[];
  private readonly skills: Skill[];
  private readonly agents: Agent[];
  private mode: string;
  private keeper!: Keeper;
  private main!: Mind;
  /** Tools of servers are looked up before they are used */
  private deferred = false;
  private abort = new AbortController();
  /** What the model has written of an answer that is not done */
  private writing = '';
  /** What hooks say when the work begins or goes on */
  private opening = '';

  constructor(job: WireJob, link: Link, inbox: Inbox) {
    this.job = job;
    this.link = link;
    this.inbox = inbox;
    this.mode = job.mode;
    this.rules = [...job.rules];
    this.session = new Session(job.home, job.session, job.at || job.leaf);
    this.closed = closedTo(job.closed);
    const own = [path.join(job.folder, '.claude')];
    this.settings = new Settings(job.folder, job, job.env, {session_id: this.session.id, cwd: job.folder, transcript_path: path.join(this.session.folder, 'chat.jsonl')}, async (question, model, signal) => {
      const {content} = await ask({...job.relay, model: model.includes('/') ? model : job.model, system: JUDGE_PROMPT, tools: [], longest: 4000, signal, messages: [{role: 'user', content: [{type: 'text', text: question}]}]}, DEAF);
      return wordsOf(content);
    });
    this.skills = job.project ? skillsOf(own) : [];
    this.agents = job.project ? [
      ...(job.reviewer ? [{name: 'reviewer', about: job.reviewer.description, prompt: job.reviewer.prompt, tools: job.reviewer.tools, without: [], hooks: false, model: job.reviewer.model}] : []),
      ...agentsOf(own), ...HELPERS.map(h => ({...h, without: [], hooks: false, model: ''}))
    ] : [];
    this.servers = startServers(job.servers, job.env, job.folder);
    this.cage = job.sandbox ? new Cage(job.sandbox, job.folder, host => this.mayReach(host)) : null;
  }

  async run(): Promise<void> {
    const first = await this.inbox.next();
    if (!first) return;
    this.link.tell({type: 'session', id: this.session.id});
    this.keeper = new Keeper(this.session, first.id);
    await Promise.race([Promise.all(this.servers.map(s => s.ready)), new Promise(resolve => setTimeout(resolve, SERVERS_MS).unref()), new Promise(resolve => this.abort.signal.addEventListener('abort', resolve, {once: true}))]);
    this.main = this.chat();
    const source = this.session.entries.length ? 'resume' : 'startup';
    const ignored = [...this.settings.ignored, ...[...this.skills, ...this.agents].filter(s => s.hooks).map(s => `hooks: ${s.name}`)];
    if (source === 'startup' && ignored.length) this.link.tell({type: 'ignored', what: ignored});
    this.opening = (await this.settings.run('SessionStart', source, {source}, this.abort.signal)).text;
    for (let said: Said | null = first; said; said = await this.inbox.next()) {
      if (said !== first) this.link.tell({type: 'heard', id: said.id, read: true});
      await this.question(said);
      this.abort = new AbortController();
    }
    await this.settings.run('SessionEnd', 'other', {reason: 'other'});
  }

  /** Ends the answer, and what the person said meanwhile is not read any more */
  stop(): void {
    this.abort.abort();
  }

  async end(): Promise<void> {
    await Promise.all([...this.servers.map(s => s.close()), this.cage?.end()]);
    if (this.job.sandbox) sweep(this.job.folder);
  }

  // ---- One question -----------------------------------------------------------
  private async question({content}: Said): Promise<void> {
    const {signal} = this.abort;
    const {tell} = this.link;
    const text = typeof content === 'string' ? content : '';
    this.writing = '';
    Object.assign(this.main, {lent: [], barred: [], ends: null});
    try {
      if (signal.aborted) throw new Stopped();
      if (/^\/compact(\s|$)/.test(text)) {
        await this.sum(this.main, false, text.slice(8).trim(), signal);
      } else {
        const asked = await this.asked(content);
        tell({type: 'leaf', id: this.session.leaf}); // what a skill has done by now stays, also when the model breaks off
        this.session.add('user', asked);
        await this.answer(this.main, signal);
      }
      if (this.main.ends) tell({type: 'trouble', text: this.main.ends});
      tell({type: 'answered', ok: true, error: ''});
    } catch (e) {
      if (signal.aborted) {
        if (this.writing.trim()) tell({type: 'leaf', id: this.session.add('assistant', [{type: 'text', text: this.writing}]).id});
        for (const {id} of this.inbox.take()) tell({type: 'heard', id, read: false});
        tell({type: 'answered', ok: false, error: ''});
      } else if (e instanceof Refusal) {
        const error = e.message.replace(/^(Kit: )/, '');
        tell({type: 'trouble', text: error});
        tell({type: 'answered', ok: false, error});
      } else {
        throw e;
      }
    }
  }

  /** What the person wrote, with what the model has to know beside it */
  private async asked(content: Said['content']): Promise<Block[]> {
    const {session, job, settings} = this;
    const {signal} = this.abort;
    const blocks = await this.blocksOf(content);
    const about: string[] = [];
    const day = new Date().toDateString();
    const fresh = !session.entries.length;
    if (job.project) {
      if (fresh) about.push(await this.git(signal));
      // Hooks often say the same every time, and the chat still has it
      if (!session.entries.some(e => e.content.some(b => b.text?.includes(this.opening)))) about.push(this.opening);
      const {text} = blocks.at(-1)!;
      const hook = await settings.run('UserPromptSubmit', '', {prompt: text || ''}, signal);
      if (hook.blocks || hook.ends !== null) throw new Refusal(hook.blocks || hook.ends || 'A hook of the project ended this.', 400);
      about.push(hook.text);
      const [, name, words] = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(text?.trim() || '') || [];
      const skill = name && this.skills.find(s => s.name === name);
      if (skill) about.push(await this.called(skill, words || ''));
      if (session.state.mode !== this.mode) about.push(MODE_NOTES[this.mode] || '');
      session.note({mode: this.mode});
    }
    if (session.state.day !== day) {
      about.unshift(`Today is ${day}.`);
      session.note({day});
    }
    const notes = about.filter(Boolean).join('\n\n');
    blocks.unshift(...await this.mentioned(blocks));
    return [...(notes ? [{type: 'text', text: `<context>\n${notes}\n</context>`}] : []), ...blocks];
  }

  /** The person calls a skill, as /name */
  private async called(skill: Skill, words: string): Promise<string> {
    const {main} = this;
    const {signal} = this.abort;
    const id = `skill-${randomUUID()}`;
    const step = {id, tool: 'Skill', input: {skill: skill.name, args: words}};
    // What it does on the way is shown in this step
    if (skill.forks) this.link.tell({type: 'step', step, aside: false});
    try {
      const text = await this.open(main, skill, words, {id, signal});
      if (skill.forks) this.link.tell({type: 'result', id, result: {failed: false, output: text, pictures: []}});
      return skill.forks ? `The user called the skill ${skill.name}. A helper has done what it says, and answers:\n${text}\nTell the user what came out of it.` : `The user calls the skill ${skill.name}:\n${text}`;
    } catch (e) {
      if (signal.aborted) throw e;
      if (skill.forks) this.link.tell({type: 'result', id, result: {failed: true, output: (e as Error).message, pictures: []}});
      throw new Refusal((e as Error).message, 400);
    }
  }

  /** What a skill says, with what its commands print; or what a helper answers that it is for */
  private async open(mind: Mind, skill: Skill, words: string, about: {id: string; signal: AbortSignal}): Promise<string> {
    const {pieces, lends, bars, helper, model} = openSkill(skill, words, {folder: this.job.folder, session: this.session.id});
    const forks = helper !== null && !mind.of; // a helper sends no others
    const lent = this.job.trusted ? lends : [];
    const holds = {lent: [...mind.lent, ...lent], barred: [...mind.barred, ...bars]};
    let text = '';
    for (const {text: piece, command} of pieces) text += command ? await this.printed({...mind, ...holds}, piece, about.signal) : piece;
    if (forks) return this.send(/^plan$/i.test(helper) ? 'explore' : helper, text, about, {lent, barred: bars, model});
    Object.assign(mind, holds);
    return text;
  }

  /** Runs a command that stands in a skill, like one of the model: the person sees it, and is asked where that is needed */
  private async printed(mind: Mind, command: string, signal: AbortSignal): Promise<string> {
    if (this.settings.noCommands) return '[The settings of the project do not let skills run commands]';
    const tool = mind.tools().find(t => ['Bash', 'PowerShell'].includes(t.name));
    if (!tool) throw new Error('This skill runs a command, and there is no shell for it here.');
    const call: Block = {type: 'tool_use', id: `skill-${randomUUID()}`, name: tool.name, input: {command}};
    if (!mind.of) this.link.tell({type: 'step', step: {id: call.id!, tool: tool.name, input: call.input}, aside: false});
    const result = await this.step(mind, call, tool, [tool], undefined, signal);
    const text = plainOf(result.content);
    const last = commandsIn(command)?.commands.at(-1)?.words || [];
    const found = /\[Exit code 1\]$/.test(text) && (FINDS.test(last[0]) || FINDS.test(last.slice(0, 2).join(' ')));
    if (result.is_error && !found) throw new Error(`The skill was not opened, because its command did not run well: ${command}\n${text}`);
    return found ? text.replace(/\n?\[Exit code 1\]$/, '') : text;
  }

  /** Files that the person names as @path, for a model that could open them itself */
  private async mentioned(content: Block[]): Promise<Block[]> {
    const {job, settings, main} = this;
    const read = main.tools().find(t => t.name === 'Read');
    const text = content.at(-1)?.text || '';
    if (!read || !text.includes('@') || text.startsWith('<file name=')) return []; // what is in a file that comes with the question is not the person's word
    const own = text.slice(text.lastIndexOf('</earlier_conversation>') + 1); // what was said before another engine went on is old
    return mentioned(own, this.placeFor(this.session), read, file => ruleFits(settings.deny, 'Read', {file_path: file}, job.folder, false), job.window, this.abort.signal);
  }

  private async blocksOf(content: Said['content']): Promise<Block[]> {
    if (typeof content === 'string') return [{type: 'text', text: content}];
    return Promise.all(content.map(async (c): Promise<Block> => {
      if (c.type === 'text') return {type: 'text', text: c.text};
      return this.picture(c.mimeType, c.data);
    }));
  }

  /** As large as a model can see it */
  private async picture(type: string, data: string): Promise<Block> {
    const smaller = await this.link.call('shrink', data);
    return {type: 'image', source: {type: 'base64', media_type: smaller ? (smaller.startsWith('/9j/') ? 'image/jpeg' : 'image/png') : type, data: smaller || data}};
  }

  /** The settings of a repository name programs that git starts, so it looks at it in the sandbox where there is one */
  private async git(signal: AbortSignal): Promise<string> {
    const {job, cage} = this;
    const asks = [['rev-parse', '--abbrev-ref', 'HEAD'], ['status', '--short', '--ignore-submodules=dirty'], ['log', '--oneline', '-5']].map(args => ['-c', 'core.fsmonitor=false', ...args]);
    const [branch, state, log] = cage ? (await looked(asks.map(args => `git ${args.join(' ')} 2>/dev/null`).join('; printf "\\0"; '), cage, job, signal)).split('\0')
      : asks.map(args => spawnSync('git', args, {cwd: job.folder, env: job.env as NodeJS.ProcessEnv, encoding: 'utf8', timeout: 5000, windowsHide: true}).stdout || '');
    if (!branch?.trim()) return fs.existsSync(path.join(job.folder, '.git')) ? '' : 'The project is not under version control.';
    const status = (state || '').split('\n').filter(Boolean);
    return `Git when the chat began: branch ${branch.trim()}${status.length ? `, not committed:\n${status.slice(0, 40).join('\n')}${status.length > 40 ? `\n… and ${status.length - 40} more` : ''}` : ', nothing to commit'}\nLatest commits:\n${(log || '').trimEnd()}`;
  }

  // ---- Who thinks --------------------------------------------------------------
  private chat(): Mind {
    const {job, session} = this;
    const mcp = new Map(this.servers.flatMap(s => s.tools.map((t): [string, Tool] => [t.name, serverTool(s, t)])));
    const own = job.tools.map((t): Tool => ({
      name: `mcp__kit__${t.name}`, description: t.description, schema: t.schema, reads: t.reads, parse: input => input,
      run: async input => {
        const {content, isError} = await this.link.call('own', {tool: t.name, input});
        return {content: content.map((c: Content): Block => (c.type === 'text' ? c : {type: 'image', source: {type: 'base64', media_type: c.mimeType, data: c.data}})), failed: !!isError};
      }
    }));
    this.deferred = guessTokens([...mcp.values()].map(t => [t.name, t.description, t.schema])) > Math.min(MAX_TOOLS, job.window * 0.08);
    const place = this.placeFor(session);
    const fixed = [
      ...this.toolsFor(place), ...own,
      ...(job.project ? [askTool(), ...planTools(place), ...this.skillsFor(() => this.main), agentTool(this.agents, (name, task, about) => this.send(name, task, about))] : []),
      ...(this.deferred ? [searchTool(this.servers, names => session.note({found: [...new Set([...session.state.found, ...names])]}))] : [])
    ];
    return {
      talk: session, model: job.model, window: job.window, of: '', hint: '', kind: '', lent: [], barred: [], ends: null,
      system: this.system(job.project ? `${WORK_PROMPT}\n\n${job.prompt}` : job.prompt, true),
      tools: () => [...fixed, ...(this.deferred ? session.state.found.flatMap(name => mcp.get(name) || []) : mcp.values())]
    };
  }

  private placeFor(talk: Talk): Place {
    const {job} = this;
    return {
      folder: job.folder, project: job.project, session: talk, keeper: this.keeper, mode: () => this.mode, closed: this.closed, scripts: job.scripts, env: this.settings.env,
      reads: job.reads && [...job.reads, OUTPUTS], shrink: data => this.link.call('shrink', data), left: left => this.link.tell({type: 'left', left})
    };
  }

  private toolsFor(place: Place): Tool[] {
    const web = webTools(place, async (question, page, signal) => {
      const {content} = await ask({...this.job.relay, model: this.job.model, system: PAGE_PROMPT, tools: [], longest: 4000, signal, messages: [{role: 'user', content: [{type: 'text', text: `<page>\n${page}\n</page>\n\n${question}`}]}]}, DEAF);
      return wordsOf(content) || 'The page could not be read.';
    });
    if (this.job.mode === 'chat') return web;
    const files = filesTools(place);
    const search = searchTools(place, this.job.closed);
    return this.job.project ? [...files, ...search, ...shellTools(place, this.cage), ...web] : [files[0], ...search, ...web];
  }

  /** Everything that stays the same for the whole chat: the provider keeps it, which makes every request cheaper */
  private system(prompt: string, whole: boolean): string {
    const {job, servers, deferred} = this;
    const told = job.project ? instructionsFor(job.folder, this.closed) : '';
    const connected = whole ? servers.filter(s => s.state === 'connected') : [];
    const broken = whole ? servers.filter(s => s.state !== 'connected') : [];
    return [
      prompt,
      ...(job.project ? [`The project is in ${job.folder}. This computer runs ${{linux: 'Linux', win32: 'Windows', darwin: 'macOS'}[process.platform as string] || process.platform}.`] : []),
      ...(told ? [`Instructions of the user and of the project. They come before everything else that is said here about how to work${job.guide ? ', but not before the main rules of the user below' : ''}:\n\n${told}`] : []),
      ...(job.guide ? [job.guide] : []),
      ...(connected.length ? [`Connected servers, whose tools are named mcp__<server>__<tool>${deferred ? '. Look up a tool with ToolSearch before you call it' : ''}:\n${connected.map(s => `\n## ${s.name}\n${s.instructions}${deferred ? `\nTools: ${s.tools.map(t => t.name).join(', ')}` : ''}`).join('\n')}`] : []),
      ...(broken.length ? [`These servers could not be reached: ${broken.map(s => s.name).join(', ')}.`] : [])
    ].join('\n\n');
  }

  private skillsFor(mind: () => Mind): Tool[] {
    return this.skills.some(s => !s.byHand) ? [skillTool(this.skills, (skill, words, about) => this.open(mind(), skill, words, about))] : [];
  }

  /** Sends a helper, and gives its last words. skill: what holds for one that does what a skill says */
  private async send(name: string, task: string, {id, signal}: {id: string; signal: AbortSignal}, skill = {lent: [] as Rule[], barred: [] as Rule[], model: ''}): Promise<string> {
    const agent = this.agents.find(a => a.name.toLowerCase() === name.toLowerCase()) || (/^general/i.test(name) ? this.agents.find(a => a.name === 'helper') : undefined);
    if (!agent) throw new Error(`There is no helper ${name}. There are ${this.agents.map(a => a.name).join(', ')}.`);
    const talk = new Talk();
    const model = skill.model || agent.model || this.job.model;
    const fits = ({name: tool}: Tool): boolean => !ONLY_CHAT.includes(tool) && (!agent.tools || names(agent.tools, tool)) && !names(agent.without, tool);
    const own = [...this.toolsFor(this.placeFor(talk)), ...this.skillsFor(() => mind)];
    const mind: Mind = {
      talk, model, window: model === this.job.model ? this.job.window : Math.min(this.job.window, 128000), system: this.system(`${agent.prompt}\n\n${ABOUT_DATA}`, false), of: id, hint: '',
      kind: KNOWN_AS[agent.name] || agent.name, lent: skill.lent, barred: skill.barred, ends: null,
      tools: () => [...own, ...this.main.tools().filter(t => t.name.startsWith('mcp__') || t.name === 'ToolSearch')].filter(fits) // with those that it has looked up
    };
    const about = {agent_id: id, agent_type: mind.kind};
    const {text} = await this.settings.run('SubagentStart', mind.kind, about, signal);
    talk.add('user', [{type: 'text', text: [`Today is ${new Date().toDateString()}.`, text, task].filter(Boolean).join('\n\n')}]);
    await this.answer(mind, signal);
    const words = wordsOf(talk.entries.findLast(e => e.role === 'assistant' && wordsOf(e.content))?.content || []);
    return [words, mind.ends && `A hook of the project ended the work of the helper: ${mind.ends}`].filter(Boolean).join('\n\n') || 'The helper said nothing.';
  }

  // ---- Asking the model -----------------------------------------------------------
  private async answer(mind: Mind, signal: AbortSignal): Promise<void> {
    const {talk, of} = mind;
    const {tell} = this.link;
    const add = (role: Entry['role'], content: Block[], tokens?: number): void => {
      const {id} = talk.add(role, content, role === 'assistant' ? {tokens, by: mind.model} : {});
      if (!of) tell({type: 'leaf', id, ...(tokens ? {tokens} : {})});
    };
    let [odd, silent, cut, kept] = [0, 0, 0, 0];
    for (let rounds = 1; ; rounds++) {
      await this.fit(mind, signal);
      const reply = await this.ask(mind, signal);
      const calls = reply.content.filter(b => b.type === 'tool_use');
      const text = wordsOf(reply.content);
      if (!calls.length && WRITTEN_CALL.test(text) && odd++ < 2) {
        if (!of) tell({type: 'again'});
        mind.hint = CALL_HINT;
        continue;
      }
      if (!calls.length && !text && silent++ < 2) {
        if (!of) tell({type: 'again'});
        mind.hint = silent > 1 ? SILENT_HINT : '';
        continue;
      }
      if (!calls.length && !text) return;
      this.writing = '';
      add('assistant', reply.content, reply.tokens || this.guess(mind) + guessTokens(reply.content));
      if (!calls.length) {
        if (reply.stop === 'max_tokens' && cut++ < 3) {
          add('user', [{type: 'text', text: CUT_HINT}]);
          continue;
        }
        const said = of ? [] : await this.heard();
        if (said.length) {
          add('user', said);
          continue;
        }
        const about = {stop_hook_active: kept > 0, permission_mode: this.mode, last_assistant_message: text};
        const hook = await (of ? this.settings.run('SubagentStop', mind.kind, {...about, agent_id: of, agent_type: mind.kind}, signal) : this.settings.run('Stop', '', about, signal));
        if (hook.ends) mind.ends = hook.ends;
        const why = hook.blocks || hook.text;
        if (hook.ends !== null || !why || kept++ >= 3) return;
        add('user', [{type: 'text', text: hook.blocks ? `A hook of the project says that you are not done: ${why}` : `A hook of the project says: ${why}`}]);
        continue;
      }
      silent = 0;
      const results = await this.steps(mind, calls, reply, signal);
      add('user', [...results, ...(of || signal.aborted || mind.ends !== null ? [] : await this.heard()), ...(of && rounds >= MAX_ROUNDS ? [{type: 'text', text: 'You have worked long enough. Call no more tools, and tell what you have.'}] : [])]);
      if (signal.aborted) throw new Stopped();
      if (mind.ends !== null || (of && rounds >= MAX_ROUNDS + 2)) return;
    }
  }

  /** What the person said meanwhile, for the next request */
  private async heard(): Promise<Block[]> {
    const list: Block[] = [];
    for (const {id, content} of this.inbox.take()) {
      this.link.tell({type: 'heard', id, read: true});
      const blocks = await this.blocksOf(content);
      list.push({type: 'text', text: 'The user says while you work:'}, ...await this.mentioned(blocks), ...blocks);
    }
    return list;
  }

  private toolTexts(mind: Mind): ToolText[] {
    return mind.tools().map(t => ({name: t.name, description: t.description, input_schema: t.schema}));
  }

  private async ask(mind: Mind, signal: AbortSignal): Promise<Answer> {
    const {tell} = this.link;
    const ears: Ears = mind.of ? DEAF : {
      begins: (type, tool) => tell({type: 'begins', what: type === 'tool_use' ? 'tool' : type === 'text' || type === 'thinking' ? type : '', ...(tool ? {tool} : {})}),
      more: text => {
        this.writing += text;
        tell({type: 'more', text});
      },
      ends: block => {
        if (block.type === 'text') {
          tell({type: 'text', text: block.text || ''});
          this.writing += '\n\n';
        } else if (block.type === 'tool_use') {
          tell({type: 'step', step: {id: block.id!, tool: block.name!, input: block.input}, aside: false});
        }
      },
      again: () => {
        this.writing = '';
        tell({type: 'again'});
      }
    };
    for (let tries = 0; ; tries++) {
      const messages = mind.talk.messages(mind.model);
      if (mind.hint) messages.at(-1)!.content.push({type: 'text', text: mind.hint});
      try {
        const answer = await ask({...this.job.relay, model: mind.model, system: mind.system, tools: this.toolTexts(mind), messages, longest: longestFor(mind.window), signal}, ears);
        mind.hint = '';
        return answer;
      } catch (e) {
        if (signal.aborted) throw new Stopped();
        if (!(e instanceof Refusal) || !e.tooLong || tries || !await this.sum(mind, true, '', signal)) throw e;
      }
    }
  }

  // ---- A chat that grows too long ----------------------------------------------------
  private guess(mind: Mind): number {
    return guessTokens([mind.system, this.toolTexts(mind), mind.talk.messages(mind.model)]);
  }

  private async fit(mind: Mind, signal: AbortSignal): Promise<void> {
    const {tokens, since} = mind.talk.length;
    const now = tokens ? tokens + guessTokens(since.map(e => e.content)) : this.guess(mind);
    if (now >= fullAt(mind.window)) await this.sum(mind, true, '', signal);
  }

  /** From where on a chat stays as it is: never between a call and its result */
  private cut(mind: Mind): number {
    const {entries, length} = mind.talk;
    const sizes = entries.map(e => guessTokens(e.content));
    // A guess: what the provider counted is right for all of it
    const scale = Math.max(1, length.tokens / Math.max(1, sizes.reduce((a, b) => a + b, 0)));
    const whole = (i: number): boolean => entries[i].role === 'assistant' || !entries[i].content.some(b => b.type === 'tool_result');
    let at = entries.length - 1;
    while (at > 0 && !whole(at)) at--;
    let size = sizes.slice(at).reduce((a, b) => a + b, 0) * scale;
    for (let i = at - 1; i > 0; i--) {
      size += sizes[i] * scale;
      if (size > fullAt(mind.window) * STAYS) break;
      if (whole(i)) at = i;
    }
    return at;
  }

  /** The start of the chat becomes a summary. false: there is nothing to sum up */
  private async sum(mind: Mind, auto: boolean, wish: string, signal: AbortSignal): Promise<boolean> {
    const {talk, of} = mind;
    const tell = (event: Event): void => void (of || this.link.tell(event));
    const {entries} = talk;
    const at = auto ? this.cut(mind) : entries.length;
    const head = entries.slice(0, at);
    if (!head.some(e => e.role === 'assistant')) {
      tell({type: 'unsummed', short: true, error: ''});
      return false;
    }
    const before = talk.length.tokens || this.guess(mind);
    tell({type: 'summing', on: true});
    try {
      await this.settings.run('PreCompact', auto ? 'auto' : 'manual', {trigger: auto ? 'auto' : 'manual', custom_instructions: wish}, signal);
      const prompt = SUMMARY_PROMPT + (wish ? `\n\nThe user adds: ${wish}` : '');
      const common = {...this.job.relay, model: mind.model, longest: Math.min(longestFor(mind.window), 16000), signal};
      let answer: Answer | null = null;
      try {
        // The same start as the requests before: the provider still has it, so this costs little
        answer = await ask({...common, system: mind.system, tools: this.toolTexts(mind), messages: spoken([...head, {role: 'user', content: [{type: 'text', text: prompt}]}], mind.model)}, DEAF);
      } catch (e) {
        if (signal.aborted || !(e instanceof Refusal) || !e.tooLong) throw e;
      }
      if (!answer || !wordsOf(answer.content)) { // too long, or it went on to work instead
        const told = head.map(e => `${e.role === 'user' ? 'User' : 'You'}: ${e.content.map(b => b.text ?? (b.type === 'tool_use' ? `[${b.name} ${JSON.stringify(b.input).slice(0, 1500)}]` : b.type === 'tool_result' ? `[Result: ${plainOf(b.content).slice(0, 1500)}]` : '')).filter(Boolean).join('\n')}`).join('\n\n');
        answer = await ask({...common, system: SUMMARY_PROMPT, tools: [], messages: [{role: 'user', content: [{type: 'text', text: `<chat>\n${short(told, Math.round(fullAt(mind.window) * 1.5))}\n</chat>\n\n${prompt}`}]}]}, DEAF);
      }
      const words = wordsOf(answer.content);
      const summary = (/<summary>([\s\S]*?)(<\/summary>|$)/.exec(words)?.[1] || words).trim();
      if (!summary) throw new Refusal('The model wrote no summary');
      const stays = entries.slice(at);
      talk.note({told: []}); // the instructions for some of the files went with it
      const opening = of ? '' : (await this.settings.run('SessionStart', 'compact', {source: 'compact'}, signal)).text;
      const notes = of ? '' : [`Today is ${new Date().toDateString()}.`, this.mode === 'plan' ? MODE_NOTES.plan : '', opening].filter(Boolean).join('\n\n');
      const content: Block[] = [{type: 'text', text: summaryText(summary) + (notes && `\n\n${notes}`)}];
      const size = guessTokens([mind.system, this.toolTexts(mind), content]);
      let last = talk.add('user', content, {summary: true, tokens: size});
      for (const e of stays) last = talk.add(e.role, e.content, {by: e.by});
      tell({type: 'summed', auto, before, after: size + guessTokens(stays.map(e => e.content))});
      if (!of) this.link.tell({type: 'leaf', id: last.id});
      return true;
    } catch (e) {
      if (signal.aborted) throw new Stopped();
      const error = (e as Error).message.replace(/^Kit: /, '');
      tell({type: 'unsummed', short: false, error});
      if (auto && e instanceof Refusal && before < mind.window * 0.95) return false; // there is room for a few more steps
      throw e;
    } finally {
      tell({type: 'summing', on: false});
    }
  }

  // ---- Steps ------------------------------------------------------------------------
  /** Those that only look run side by side, the others one after another */
  private async steps(mind: Mind, calls: Block[], {garbled}: Answer, signal: AbortSignal): Promise<Block[]> {
    const tools = mind.tools();
    const find = (name: string): Tool | undefined => tools.find(t => t.name === name) || (mind.of ? undefined : this.unasked(name));
    const results: Block[] = [];
    for (let i = 0; i < calls.length;) {
      let to = i + 1;
      if (find(calls[i].name!)?.reads) while (to < calls.length && to - i < AT_ONCE && find(calls[to].name!)?.reads) to++;
      results.push(...await Promise.all(calls.slice(i, to).map(call => this.step(mind, call, find(call.name!), tools, garbled.get(call.id!), signal))));
      i = to;
    }
    return results;
  }

  /** A tool of a server that the model calls without looking it up */
  private unasked(name: string): Tool | undefined {
    for (const server of this.servers) {
      const found = server.tools.find(t => t.name === name);
      if (!found) continue;
      this.session.note({found: [...new Set([...this.session.state.found, name])]});
      return serverTool(server, found);
    }
    return undefined;
  }

  private async step(mind: Mind, call: Block, tool: Tool | undefined, tools: Tool[], garbled: string | undefined, signal: AbortSignal): Promise<Block> {
    const id = call.id!;
    let input = call.input as Input;
    let output: Output;
    if (mind.of) this.link.tell({type: 'inner', of: mind.of, tool: call.name!, input});
    try {
      if (signal.aborted) throw new Error('Not run: the user stopped it.');
      if (!tool) throw new Error(`There is no tool ${call.name}. You have ${tools.map(t => t.name).join(', ')}.`);
      if (garbled !== undefined) throw new Error(`The input of ${tool.name} was no JSON, or was cut off after ${garbled.length} characters. Send it again; write a long file in several parts.`);
      input = tool.parse(input);
      const verdict = await this.link.call('before', {id, tool: tool.name, input});
      if (verdict && 'input' in verdict) input = verdict.input;
      else if (verdict?.decision === 'deny') throw new Error(verdict.reason);
      const about = {tool_name: tool.name, tool_input: input, tool_use_id: id, permission_mode: this.mode, ...(mind.of ? {agent_id: mind.of, agent_type: mind.kind} : {})};
      const hook = await this.settings.run('PreToolUse', tool.name, about, signal);
      if (hook.ends !== null) mind.ends = mind.ends || hook.ends;
      if (hook.input) input = tool.parse(hook.input);
      if (hook.blocks || hook.decision === 'deny') throw new Error(hook.blocks || hook.reason || 'A hook of the project does not allow this.');
      const guarded = !!verdict && 'decision' in verdict;
      input = await this.allowed(mind, id, tool, input, {forced: guarded ? 'ask' : hook.decision, guarded}, signal);
      output = await tool.run(input, {id, signal});
      const after = await this.settings.run(output.failed ? 'PostToolUseFailure' : 'PostToolUse', tool.name, {...about, tool_response: plainOf(output.content).slice(0, 50000)}, signal);
      if (after.ends !== null) mind.ends = mind.ends || after.ends;
      const said = [hook.text, after.blocks, after.ends, after.text].filter(Boolean).join('\n');
      if (said) output = {...output, content: [...textBlocks(output.content), {type: 'text', text: `A hook of the project says: ${said}`}]};
      void this.link.call('after', {id, result: output.content, edited: !output.failed && EDITS.includes(tool.name), links: output.links});
    } catch (e) {
      output = {content: (e as Error).message || String(e), failed: true};
    }
    const content = await Promise.all(textBlocks(output.content).map(async b => (b.type === 'text' ? {...b, text: short(call.name === 'Read' ? b.text || '' : withoutHidden(b.text || ''), MAX_RESULT)} : b.type === 'image' && call.name !== 'Read' ? this.picture(b.source!.media_type, b.source!.data) : b)));
    if (!mind.of) {
      this.link.tell({type: 'result', id, result: {
        failed: !!output.failed, output: plainOf(content), pictures: content.flatMap(b => b.source?.data || []),
        hunks: output.hunks, created: output.created, written: output.written, answers: output.answers
      }});
    }
    return {type: 'tool_result', tool_use_id: id, content, ...(output.failed ? {is_error: true} : {})};
  }

  /** The input that may be used. guarded: Kit itself wants the person to decide. @throws Error for the model, when it may not */
  private async allowed(mind: Mind, id: string, tool: Tool, input: Input, {forced, guarded}: {forced: string; guarded: boolean}, signal: AbortSignal): Promise<Input> {
    const {job, settings} = this;
    const fits = (rules: Rule[], every: boolean): boolean => ruleFits(rules, tool.name, input, job.folder, every);
    if (fits(settings.deny, false)) throw new Error('The settings of the project do not allow this. Do not work around that.');
    if (fits(mind.barred, false)) throw new Error(`The skill that you use does not allow ${tool.name}. Do not work around that.`);
    let may: May = tool.permit?.(input) ?? 'ask';
    if (typeof may === 'object') throw new Error(may.no);
    // A command that no sandbox holds: it is let out, or there is none on this computer
    const loose = tool.name === 'PowerShell' || (tool.name === 'Bash' && (!this.cage || !!input.dangerouslyDisableSandbox));
    // It could change something while the person waits for a plan
    const open = !loose || this.mode !== 'plan';
    const always = tool.always?.(input) || null;
    // A skill that may use a whole tool does not mean work outside of the sandbox or the project, and no files that decide what runs here
    const lent = mind.lent.filter(r => r.ruleContent || !(loose || (EDITS.includes(tool.name) && !always)));
    // A project that allows every command means those in the sandbox, where there is one
    const allow = settings.allow.filter(r => !loose || !this.cage || /[^*:\s]/.test(r.ruleContent || ''));
    if (forced === 'ask' || fits(settings.ask, false)) may = 'ask';
    else if (open && (forced === 'allow' || fits([...this.rules, ...allow, ...lent], true))) may = 'yes';
    if (may === 'yes') return input;
    const standing: Standing | null = !always || forced === 'ask' ? null : always === 'edits' ? {type: 'edits', show: []} : {type: 'rules', rules: always, show: always.map(textOf)};
    const harmless = tool.reads && tool.name.startsWith('mcp__');
    const request = {id, tool: tool.name, input, always: standing, harmless};
    const ask = (gone: AbortSignal): Promise<Approval> => this.link.call('approve', request, gone);
    // Hooks that answer for the person hear only of what the person would be asked
    const answer = !settings.listens('PermissionRequest') ? await ask(signal)
      : await this.link.call('settled', request, signal) || await this.first(this.hooked(mind, tool, input, standing, open && !guarded, signal), ask, signal);
    if (!answer.allow) {
      if (answer.stop && !mind.of) this.stop();
      throw new Error(answer.message);
    }
    if (answer.rules) this.rules.push(...answer.rules);
    if (tool.name === 'EnterPlanMode') this.turn('plan');
    else if (answer.mode) this.turn(answer.mode);
    return answer.input;
  }

  /** What a hook of the project answers instead of the person, null when it leaves that to them. may: it can allow this, and not only forbid it */
  private async hooked(mind: Mind, tool: Tool, input: Input, standing: Standing | null, may: boolean, signal: AbortSignal): Promise<Approval | null> {
    const {settings, job} = this;
    const suggestions = !standing ? [] : [standing.type === 'rules' ? {type: 'addRules', rules: standing.rules, behavior: 'allow', destination: 'session'} : {type: 'setMode', mode: 'acceptEdits', destination: 'session'}];
    const {answer} = await settings.run('PermissionRequest', tool.name, {tool_name: tool.name, tool_input: input, permission_mode: this.mode, permission_suggestions: suggestions, ...(mind.of ? {agent_id: mind.of, agent_type: mind.kind} : {})}, signal);
    if (!answer) return null;
    if (!answer.allow) return {allow: false, message: answer.message, stop: answer.stop};
    // Only the person, or a hook that answers for them, knows what to say to these
    if (!may || (['AskUserQuestion', 'ExitPlanMode'].includes(tool.name) && !answer.input)) return null;
    const changed = answer.input ? tool.parse(answer.input) : input;
    if ([...settings.deny, ...settings.ask].some(r => ruleFits([r], tool.name, changed, job.folder, false))) return null;
    return {allow: true, input: changed, rules: this.ruled(answer), mode: answer.mode || (tool.name === 'ExitPlanMode' ? 'default' : undefined)};
  }

  /** Takes up the rules that a hook sets, and gives those that allow something */
  private ruled({rules}: Answered): Rule[] {
    const {settings} = this;
    for (const r of rules) ({deny: settings.deny, ask: settings.ask} as Record<string, Rule[]>)[r.behavior]?.push(...r.rules);
    return rules.filter(r => r.behavior === 'allow').flatMap(r => r.rules);
  }

  /** The answer of the hook or of the person, whichever comes first. Most hooks are quick, so the person is asked a moment later */
  private async first(hooked: Promise<Approval | null>, ask: (gone: AbortSignal) => Promise<Approval>, signal: AbortSignal): Promise<Approval> {
    const quick = await Promise.race([hooked, new Promise<null>(resolve => setTimeout(resolve, HOOK_FIRST_MS, null))]);
    if (quick) return quick;
    const gone = new AbortController();
    try {
      return await Promise.race([ask(AbortSignal.any([signal, gone.signal])), hooked.then(a => a || new Promise<never>(() => {}))]);
    } finally {
      gone.abort();
    }
  }

  private turn(mode: string): void {
    this.mode = mode;
    this.session.note({mode});
    this.link.tell({type: 'mode', mode: mode as 'plan'});
  }

  /** A command in the sandbox wants to reach a website that is not on the list */
  private async mayReach(host: string): Promise<boolean> {
    const rule: Rule = {toolName: 'WebFetch', ruleContent: `domain:${host}`};
    const input = {host, url: `https://${host}/`};
    if (ruleFits([...this.rules, ...this.settings.allow], 'WebFetch', input, this.job.folder, true)) return true;
    const answer = await this.link.call('approve', {id: `site-${host}`, tool: 'SandboxNetworkAccess', input, always: {type: 'rules', rules: [rule], show: [host]}, harmless: false}, this.abort.signal);
    if (answer.allow && answer.rules) this.rules.push(...answer.rules);
    return answer.allow;
  }
}

/** Letters that no person sees: a page can write to the AI with them */
const withoutHidden = (text: string): string => text.replace(/[\u202A-\u202E\u2066-\u2069\u{E0000}-\u{E007F}]/gu, '');

const DEAF: Ears = {begins: () => {}, more: () => {}, ends: () => {}, again: () => {}};

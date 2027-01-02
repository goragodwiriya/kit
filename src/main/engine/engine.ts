/**
 * What Kit wants of an engine. An engine asks the model, runs the tools and
 * remembers the chat. All else is Kit's own, in chats.ts: what the window
 * shows, approvals, money, limits, and what the model is told about Kit.
 *
 * Tools and their inputs have the names that parts.ts knows, whichever engine
 * runs them: Bash {command}, Read {file_path}, mcp__<server>__<tool> ...
 */
import type {z} from 'zod';
import type {Mode, ServerState} from '../../shared/types.ts';
import type {Memory} from '../store.ts';
import type {Hunk, Input} from './parts.ts';
import type {SandboxRules} from './sandbox.ts';

/** What may be done without asking again, such as {toolName: 'Bash', ruleContent: 'npm test:*'} */
export type Rule = Memory['rules'][number];

/** Text, or text and pictures (base64) */
export type Content = {type: 'text'; text: string} | {type: 'image'; data: string; mimeType: string};

/** An MCP server, as in ~/.claude.json */
export interface ServerConfig {
  type?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
}

/** A tool that Kit brings itself. The model knows it as mcp__kit__<name> */
export interface OwnTool {
  name: string;
  description: string;
  input: z.ZodRawShape;
  /** It changes nothing */
  reads: boolean;
  /** It goes out to the internet */
  web?: boolean;
  run: (input: any) => Promise<{content: Content[]; isError?: boolean}>;
}

/** Everything an engine has to know for one turn */
export interface Job {
  folder: string;
  /** The folder is a project, where files are changed; else it is only a place to be */
  project: boolean;
  mode: Mode;
  model: string;
  /** Tokens the model can take in */
  window: number;
  /** Where the model is reached, as the Messages API of Anthropic. The password is good for this turn */
  relay: {url: string; password: string};
  /** What the engine called this chat before, '' for a new one; at: go on from this message, '' for the latest */
  session: string;
  at: string;
  /** The latest message that Kit heard of, '' for none: what came after it was never answered */
  leaf: string;
  /** What the model is told. In a project this comes after the engine's own words about working on code */
  prompt: string;
  /** The main rules of the person, '' for none. They come before files with instructions, and hold for helpers too */
  guide: string;
  /** Approved for this chat before */
  rules: Rule[];
  /** Folders outside of the project that are read without asking, null for the whole computer */
  reads: string[] | null;
  /** Files that stay closed: with their whole path, from the home folder (~/), or wherever they are (two stars and a slash first) */
  closed: string[];
  /** The person lets the project run its hooks, and allow what its settings allow. What those forbid holds in any case */
  trusted: boolean;
  /** Files of the project that run outside of the sandbox, such as the scripts of its hooks: every change is asked about */
  scripts: string[];
  /** null: commands run with all rights of the person, so each is asked about */
  sandbox: SandboxRules | null;
  servers: Record<string, ServerConfig>;
  tools: OwnTool[];
  /** Another pair of eyes, which the model may call as the agent "reviewer" */
  reviewer: {description: string; prompt: string; tools: string[]; model: string} | null;
  /** For the commands: nothing else of Kit's own environment reaches them */
  env: Record<string, string | undefined>;
}

/** What the person says, in the order in which it comes. The first is the question */
export interface Said {
  id: string;
  content: string | Content[];
}

export interface Step {
  id: string;
  tool: string;
  input: Input;
}

/** ask: also when a rule would allow it. reason is for the model */
export type Verdict = {decision: 'ask' | 'deny'; reason: string} | {input: Input} | null;

export interface Request extends Step {
  /** Gone when the engine no longer waits for the answer */
  signal: AbortSignal;
  /** What "do not ask again" would allow, null when it has to be asked every time */
  always: Standing | null;
  /** Whether the MCP server says that this tool changes nothing */
  harmless: () => Promise<boolean>;
}
export type Standing = {type: 'rules'; rules: Rule[]; show: string[]} | {type: 'edits'; show: string[]};

/** stop: the turn ends with it. rules and mode hold from now on */
export type Approval = {allow: false; message: string; stop?: boolean} | {allow: true; input: Input; rules?: Rule[]; mode?: Mode};

/** What the engine asks Kit */
export interface Host {
  /** Before every step, also of a subagent and also when it needs no approval */
  before: (step: Step) => Promise<Verdict>;
  /** After every step that ran. edited: it changed a file. links: addresses in a page that it opened, as the website wrote them */
  after: (id: string, result: unknown, edited: boolean, links?: string[]) => void;
  /** What Kit says to a request without asking the person, null when it would ask. approve() does this first as well */
  settled: (request: Request) => Promise<Approval | null>;
  /** The event of the step has to come first, or the person sees it as that of a subagent */
  approve: (request: Request) => Promise<Approval>;
}

export type Event =
  /** From now on the engine knows the chat by this name */
  | {type: 'session'; id: string}
  /** What the person said meanwhile was read by the model, or never will be */
  | {type: 'heard'; id: string; read: boolean}
  /** The model begins with something; '' is nothing to show */
  | {type: 'begins'; what: 'text' | 'thinking' | 'tool' | ''; tool?: string}
  /** All since the latest leaf is void: the answer broke off, and the model is asked once more */
  | {type: 'again'}
  /** More of the text that has begun */
  | {type: 'more'; text: string}
  /** A whole text, also of one that came in pieces */
  | {type: 'text'; text: string}
  /** aside: on the engine's own notes, nothing the person has to see */
  | {type: 'step'; step: Step; aside: boolean}
  /** A subagent does something; of: the step that called it */
  | {type: 'inner'; of: string; tool: string; input: Input}
  | {type: 'result'; id: string; result: Result}
  /** The chat can go on from here later; tokens: how long it is now, when that is known */
  | {type: 'leaf'; id: string; tokens?: number}
  /** The engine changed the mode, such as after a plan */
  | {type: 'mode'; mode: Mode}
  /** It makes a summary of the chat, or no longer does */
  | {type: 'summing'; on: boolean}
  /** auto: the person did not ask for it */
  | {type: 'summed'; auto: boolean; before: number; after: number}
  /** short: there is too little to sum up */
  | {type: 'unsummed'; short: boolean; error: string}
  /** The project wants this, and the engine cannot do it: names of hooks and of settings */
  | {type: 'ignored'; what: string[]}
  /** A command has left programs running, where no sandbox ends them with it */
  | {type: 'left'; left: LeftRunning}
  /** The model could not be asked, or a hook ended the answer; the text is for the person */
  | {type: 'trouble'; text: string}
  /** The question is answered, or that failed. When the person said more meanwhile, it goes on */
  | {type: 'answered'; ok: boolean; error: string};

/** An id is given to another program later, so it counts only with the time when it began (ms) */
export interface Program {
  pid: number;
  name: string;
  since: number;
}
export interface LeftRunning {
  command: string;
  /** What the engine knows them by, beside their ids */
  group: number;
  programs: Program[];
}

export interface Result {
  failed: boolean;
  /** What the model reads */
  output: string;
  /** Pictures in it, base64 */
  pictures: string[];
  /** Of an edit */
  hunks?: Hunk[];
  created?: boolean;
  /** Of an edit without hunks: the whole new text */
  written?: string;
  /** What the person answered, by question */
  answers?: Record<string, string>;
}

/** One question and everything done about it */
export interface Turn {
  /** Ends when nobody says more and all is answered. Throws when the engine itself fails */
  events: AsyncIterable<Event>;
  /** Ends what it does, and forgets what the person said meanwhile */
  stop: () => void;
}

export interface Engine {
  /** Waits until it can work: it may have to be downloaded */
  ready: () => Promise<void>;
  /** signal: give up at once, when stop() was not enough */
  start: (job: Job, said: AsyncIterable<Said>, host: Host, signal: AbortSignal) => Turn;
  /** Tokens at which it makes a summary of a chat, for a model with this window */
  fullAt: (window: number) => number;
  /** Puts the files back to what they were before a question; dry: only tells which. error: why not, for the person */
  rewind: (job: Job, question: string, dry: boolean) => Promise<{ok: boolean; error: string; files: string[]; skipped: number}>;
  /** Starts the MCP servers to see what they can do; asks no model */
  check: (job: Pick<Job, 'folder' | 'servers' | 'relay' | 'env'>) => Promise<ServerState[]>;
  /** For an engine that tells of programs left running: which of them still do, and ending them, which gives those that go on all the same */
  still?: (left: LeftRunning) => Promise<Program[]>;
  endLeft?: (left: LeftRunning) => Promise<Program[]>;
  /** The chat was deleted: nothing of it has to stay */
  forget?: (session: string) => void;
}

/** What the window and the engine say to each other */
import type {Language} from './words.ts';

/** Projects: ask first, work on its own, plan first. Chats without a project: only talk, or also read this computer */
export type Mode = 'default' | 'acceptEdits' | 'plan' | 'chat' | 'read';

/** site: a command wants to reach a website; page: the AI wants to open one; trust: the project brings hooks and rules */
export type PartKind = 'look' | 'edit' | 'run' | 'other' | 'site' | 'page' | 'question' | 'plan' | 'trust';
export type PartState = 'run' | 'ask' | 'ok' | 'error' | 'denied' | 'stopped';

/** One text, tool call or note of an answer, or what the person said meanwhile. Of that, state is `run` until the model has read it, `stopped` when it never did */
export interface Part {
  type: 'text' | 'tool' | 'note' | 'said';
  text?: string;
  files?: Attachment[];
  id?: string;
  tool?: string;
  kind?: PartKind;
  about?: string;
  /** The file it is about, with its whole path */
  file?: string;
  state?: PartState;
  command?: string;
  diff?: string[];
  isNew?: boolean;
  plan?: string;
  out?: string;
  answers?: [string, string][];
  /** What the person said when they did not allow it */
  reason?: string;
  /** Pictures it made or looked at: copies in the files folder, and where the real one is */
  pictures?: {name: string; title: string; file?: string}[];
  /** What a subagent does */
  inner?: {count: number; last: string};
}

export interface Question {
  question: string;
  multiSelect?: boolean;
  options?: {label: string; description?: string}[];
}

/** What a project brings along that runs or allows something by itself */
export interface Grant {
  what: 'hook' | 'allow' | 'env' | 'skill' | 'other';
  text: string;
}

/** The engine waits for the person */
export interface Ask {
  id: string;
  /** Number of the part it is about, -1: of a subagent, see what */
  part: number;
  kind: PartKind;
  what?: Part;
  questions?: Question[];
  /** sites: that website, in every chat */
  always?: {type: 'rules' | 'edits' | 'sites'; show: string[]};
  /** Of a page: all of its address */
  address?: string;
  /** Of a project that is to be trusted */
  grants?: Grant[];
  /** It leaves the folder of the project, or the sandbox */
  outside?: boolean;
}

export interface Reply {
  ask: string;
  allow: boolean;
  always?: boolean;
  /** Approve a plan and the edits it needs */
  edits?: boolean;
  reason?: string;
  answers?: Record<string, string>;
}

/** A picture or text file that goes with a question; name is that of the copy in the files folder */
export interface Attachment {
  name: string;
  title: string;
  kind: 'image' | 'text';
}

export interface Message {
  role: 'user' | 'assistant';
  turn: string;
  text?: string;
  files?: Attachment[];
  /** Of a question: the message of the session it came after */
  after?: string;
  parts?: Part[];
  model?: string;
  /** Of an answer: what did the work */
  engine?: EngineName;
  error?: string;
  /** Not finished: stopped, or the program was closed */
  cut?: boolean;
  cost?: number;
  /** How much of what the model can remember the chat takes, in percent. At 100 its start becomes a summary */
  full?: number;
}

/** What does the work: Claude Code by Anthropic, or Kit's own engine */
export type EngineName = 'claude' | 'kit';

export interface ChatRow {
  id: string;
  /** Folder of its project, or '' */
  project: string;
  title: string;
  model: string;
  mode: Mode;
  /** '' before the first question */
  engine?: EngineName | '';
  updated: string;
  /** Works right now, or waits for an answer of the person */
  state?: 'run' | 'ask';
}

export interface Live {
  parts: Part[];
  doing: string;
  ask: Ask | null;
}

export interface OpenChat {
  chat: ChatRow;
  messages: Message[];
  live: Live | null;
}

export interface FolderLook {
  exists: boolean;
  git: boolean;
  /** VS Code sends changed files to a server by itself */
  uploads: boolean;
  /** It has settings of Claude Code, which can allow commands */
  settings: boolean;
}

export interface Project extends FolderLook {
  path: string;
  name: string;
  mode: Mode;
  url: string;
  added: string;
}

export interface Spent {
  month: number;
  total: number;
}

export interface Model {
  /** That of its provider, with "provider::" before it when that is not OpenRouter */
  id: string;
  provider: string;
  name: string;
  /** USD for a million tokens, null when nobody told */
  input: number | null;
  output: number | null;
  window: number;
  images: boolean;
  /** Without them it can only talk */
  tools: boolean;
  /** Intelligence index of Artificial Analysis, 0: not measured */
  score: number;
  /** Day it came out, or '' */
  since: string;
}

/** The two APIs that model providers have: that of Anthropic, and that of OpenAI */
export type Api = 'messages' | 'chat';

export interface Provider {
  id: string;
  name: string;
  api: Api;
  url: string;
  /** Page where keys are made */
  keys: string;
  hasKey: boolean;
  /** On this computer: needs no key and costs nothing */
  local: boolean;
  /** Added by the person */
  own: boolean;
  /** Models that can be used now */
  count: number;
  /** Why the list of its models did not come */
  problem: string;
}

/** An MCP server. Values of env and headers never go to the window: what stays KEPT there is not changed */
export interface Server {
  name: string;
  /** Where it comes from: Claude Code of this computer, or added here */
  from: 'claude' | 'kit';
  type: 'command' | 'http' | 'sse';
  /** The program with its arguments, or the address */
  what: string;
  /** NAME=value lines */
  secrets: string;
  on: boolean;
  /** Its tools may be used without asking, also those that change something */
  trusted: boolean;
  /** Its rules come before the files with instructions, and the AI may open its skills by itself */
  follows: boolean;
  /** The person signed in to it */
  login: boolean;
}
export const KEPT = '••••••••';

export interface ServerState {
  name: string;
  state: 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled';
  error: string;
  tools: {name: string; reads: boolean}[];
  skills?: Skill[];
}
/** A way of working that an MCP server has written down, called as /name */
export interface Skill {
  name: string;
  server: string;
  about: string;
  /** Names of the values that it takes */
  takes: string[];
}

export interface Costs {
  /** By month as 2026-12, the latest first */
  months: {name: string; usd: number}[];
  projects: {name: string; usd: number}[];
  models: {name: string; usd: number}[];
}

/** What of this computer the program can use, and where its things are */
export interface About {
  version: string;
  home: string;
  /** Instructions for Claude Code that hold here too, or '' */
  instructions: string;
  sandbox: boolean;
  office: boolean;
  poppler: boolean;
  /** The browser of kit-look and kit-e2e was downloaded */
  browser: boolean;
  /** Whether keys are kept in the keyring of the desktop */
  keyring: boolean;
}

/** Claude Code, which is downloaded when Kit starts for the first time */
export interface Engine {
  ready: boolean;
  /** How much of it is here, 0 to 1 */
  part: number;
  error: string;
}

export interface Backup {
  folder: string;
  /** Day of the latest copy as 2026-12-30, or '' */
  last: string;
  count: number;
  /** Why the latest try did not work */
  error: string;
}

export type Theme = 'system' | 'light' | 'dark';

export interface Settings {
  models: string[];
  model: string;
  /** For every answer */
  instructions: string;
  /** Mode of new chats without a project */
  mode: 'chat' | 'read';
  theme: Theme;
  /** Of the screens; the AI answers in the language it is written to */
  language: Language | 'system';
  /** Tell when an answer is ready or waits, while the window is behind others */
  notify: boolean;
  /** The AI may search the web, through OpenRouter */
  webSearch: boolean;
  /** The AI may make pictures, through OpenRouter; drawer: the model that makes them, '' for the usual one */
  pictures: boolean;
  drawer: string;
  /** What does the work in new chats */
  engine: EngineName;
  /** Model that looks at finished work when the person asks for it, '' for that of the chat */
  reviewer: string;
  /** More websites that commands in the sandbox may reach */
  hosts: string[];
  /** Websites of which the AI opens every page without asking */
  sites: string[];
  /** USD in a month: when that much is spent, nothing more is sent to models that cost money. 0: no limit */
  limit: number;
  /** Folder that gets a copy of everything every day, '' for none */
  backup: string;
  /** Names of MCP servers that are switched off, and of those that need no approval */
  mcpOff: string[];
  mcpTrust: string[];
  /** Whose rules and skills are followed, by name. Those not in here: when they run on this computer or in the network of the person */
  mcpFollow: Record<string, boolean>;
}

/** Programs that a command of the AI has left running in the background */
export interface Left {
  id: string;
  chat: string;
  command: string;
  /** Their names and ids, for the person */
  programs: string;
}

export interface State {
  /** There is a provider to talk to */
  ready: boolean;
  settings: Settings;
  projects: Project[];
  chats: ChatRow[];
  /** By folder; '' = chats without a project */
  spent: Record<string, Spent>;
  /** Whether commands can run in a sandbox here */
  sandbox: boolean;
  backup: Backup;
  engine: Engine;
  /** Of all chats */
  left: Left[];
  platform: string;
}

/** In a folder of a project */
export interface Entry {
  name: string;
  folder: boolean;
}

export interface TextFile {
  text: string;
  /** Stands for what the file held; goes back with the changed text, so that nobody's changes are lost */
  seen: string;
}

export interface Changed {
  /** From the folder of the project */
  path: string;
  what: 'new' | 'changed' | 'deleted' | 'conflict';
}

export interface GitState {
  branch: string;
  upstream: string;
  /** Commits that only this side has, and only the other */
  ahead: number;
  behind: number;
  /** Not committed yet */
  changed: Changed[];
  /** How many more there are */
  more: number;
  /** out: no server has it yet */
  log: {id: string; title: string; at: string; by: string; out: boolean}[];
  /** Names of the servers it is connected to */
  remotes: string[];
  /** Changes that were put aside, the latest first */
  stashes: {id: string; title: string; at: string}[];
  /** Two lines of commits are being made one, and wait for the person */
  doing: '' | 'merge' | 'rebase';
}

export interface Branch {
  name: string;
  /** The server that has it, '' for one of this computer */
  remote: string;
  at: string;
  /** Of its latest commit */
  title: string;
  now: boolean;
}

/** branch: name, with "remote/" before it for one that only a server has. remote (push): where a branch goes that is on none */
export type GitWork =
  | {do: 'init' | 'fetch' | 'pull' | 'stash' | 'uncommit' | 'continue' | 'abort'}
  | {do: 'push'; remote?: string}
  | {do: 'remote'; url: string}
  | {do: 'switch'; branch: string; isNew?: boolean}
  | {do: 'merge'; branch: string}
  | {do: 'unstash'; id: string}
  | {do: 'discard'; files: string[]};

/** Told to the window without being asked */
export type News =
  | {type: 'live'; id: string; count: number; parts: [number, Part][]; doing: string; ask: Ask | null; mode: Mode}
  | {type: 'done'; id: string; message: Message | null; error: string; mode: Mode}
  | {type: 'chat'; chat: ChatRow}
  /** usd: what this answer has cost so far */
  | {type: 'spent'; id: string; turn: string; usd: number; spent: Record<string, Spent>}
  | {type: 'backup'; backup: Backup}
  | {type: 'engine'; engine: Engine}
  | {type: 'left'; left: Left[]}
  /** Changed by an answer of the person in a chat */
  | {type: 'settings'; settings: Settings}
  | {type: 'terminal'; project: string; data: string}
  | {type: 'terminalEnd'; project: string};

export interface SendBody {
  chat: string;
  turn: string;
  text: string;
  files: Attachment[];
  project: string;
  mode: Mode;
  model: string;
}

/** Every action the window can ask for: what it sends and what it gets */
export interface Actions {
  state: [null, State];
  open: [{id: string}, OpenChat];
  send: [SendBody, ChatRow];
  /** Tells the AI something while it works. false: it has just finished, so this has to be a question of its own */
  say: [{id: string; text: string; files: Attachment[]}, boolean];
  /** Ask the last question again */
  retry: [{id: string; model: string; mode: Mode}, ChatRow];
  answer: [Reply & {id: string}, null];
  stop: [{id: string}, null];
  /** Ends programs that the AI has left running */
  endLeft: [{id: string}, null];
  rewind: [{id: string; turn: string; dry: boolean}, {files: string[]; skipped: number}];
  rename: [{id: string; title: string}, ChatRow];
  /** Another engine goes on with a chat: it reads what was said, but not what the steps gave */
  useEngine: [{id: string; engine: EngineName}, ChatRow];
  remove: [{id: string}, null];
  search: [{text: string}, string[]];
  /** folder: this one, without asking the person for it */
  pickFolder: [{from: string; folder?: string}, (FolderLook & {path: string; name: string; refused: string; known: string}) | null];
  /** The folder that Kit was opened with, once; '' when there is none */
  askedFolder: [null, string];
  saveProject: [{path: string; name: string; mode: Mode; url: string}, Project];
  removeProject: [{path: string}, null];
  settings: [Partial<Settings>, Settings];
  /** Credit: what OpenRouter tells about its key */
  providers: [null, {list: Provider[]; credit: {used: number; left: number | null} | null}];
  /** Adds or changes one. key: '' takes it away, undefined leaves it */
  saveProvider: [{id: string; key?: string; name?: string; url?: string; api?: Api}, Provider];
  removeProvider: [{id: string}, null];
  models: [{refresh?: boolean}, Model[]];
  servers: [null, Server[]];
  /** was: its name before, '' for a new one */
  saveServer: [Pick<Server, 'name' | 'type' | 'what' | 'secrets'> & {was: string}, null];
  removeServer: [{name: string}, null];
  /**
   * Opens the browser and waits until the person allowed it. Not null: the service wants Kit to be
   * registered by hand first, with this address, and gives a client id for it
   */
  loginServer: [{name: string; client?: {id: string; secret: string}}, {redirect: string; why: string} | null];
  cancelLogin: [null, null];
  logoutServer: [{name: string}, null];
  /** Starts the MCP servers and asks for their tools */
  checkServers: [null, ServerState[]];
  costs: [null, Costs];
  about: [null, About];
  backup: [null, Backup];
  /** Asks for a folder and makes the first copy; null when the person changed their mind. off: no more copies */
  chooseBackup: [{off?: boolean}, Backup | null];
  makeBackup: [null, Backup];
  /** Asks for a copy and starts Kit again with it; null when the person changed their mind */
  restoreBackup: [null, null];
  /** Tries again to download Claude Code */
  getEngine: [null, null];
  /** Downloads the browser for tests now */
  getBrowser: [null, null];
  /** Models that make pictures */
  drawers: [null, {id: string; name: string; about: string}[]];
  /** Saves a picture of a chat where the person says; null when they changed their mind */
  savePicture: [{name: string; title: string}, string | null];
  /** note: what of the file was left out. pictures: whether the model can see those of a document */
  attach: [{title: string; data: Uint8Array; pictures: boolean}, {files: Attachment[]; note: string}];
  /** Saves an answer or a chat where the person says; null when they changed their mind */
  save: [{name: string; markdown: string; html: string}, string | null];
  /** Text of each page, null when this computer has no program for it */
  pdfText: [{data: Uint8Array}, string[] | null];
  openPath: [{path: string; how: 'code' | 'folder'}, null];
  /** pictures: those that the chat shows, by the name of their file, and the name of the copy in the files folder */
  preview: [{html: string; pictures: Record<string, string>}, string];
  /** Files of a project; every path is from its folder */
  folder: [{project: string; folder: string}, Entry[]];
  findFiles: [{project: string; text: string}, string[]];
  readFile: [{project: string; file: string}, TextFile];
  /** seen: that of readFile, '' for a new file, null to write anyway. Gives the new one, null when the file was changed meanwhile */
  writeFile: [{project: string; file: string; text: string; seen: string | null}, string | null];
  /** How many files the person has changed and not saved: asked about before the program closes */
  unsaved: [{count: number}, null];
  /** null: the project does not use git */
  git: [{project: string}, GitState | null];
  gitDiff: [{project: string; file?: string; commit?: string}, string[]];
  commit: [{project: string; files: string[]; message: string}, string];
  branches: [{project: string}, Branch[]];
  /** A command of git; gives what to tell the person */
  gitWork: [{project: string; work: GitWork}, string];
  gitStop: [{project: string}, null];
  /** Opens the terminal of a project, or changes its size */
  terminal: [{project: string; cols: number; rows: number}, null];
  type: [{project: string; data: string}, null];
  /** So many characters of the terminal were shown */
  shown: [{project: string; count: number}, null];
}

export type Action = keyof Actions;

export interface Bridge {
  call<A extends Action>(action: A, body: Actions[A][0]): Promise<Actions[A][1]>;
  listen(hear: (news: News) => void): void;
  /** The person clicked a notification of this chat */
  onShow(show: (id: string) => void): void;
  /** Kit was opened with a folder while it runs: ask for it with askedFolder */
  onFolder(come: () => void): void;
}

/** What the window and the engine say to each other */

/** Projects: ask first, work on its own, plan first. Chats without a project: only talk, or also read this computer */
export type Mode = 'default' | 'acceptEdits' | 'plan' | 'chat' | 'read';

export type PartKind = 'look' | 'edit' | 'run' | 'other' | 'site' | 'question' | 'plan';
export type PartState = 'run' | 'ask' | 'ok' | 'error' | 'denied' | 'stopped';

/** One text, tool call or note of an answer */
export interface Part {
  type: 'text' | 'tool' | 'note';
  text?: string;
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
  /** What a subagent does */
  inner?: {count: number; last: string};
}

export interface Question {
  question: string;
  multiSelect?: boolean;
  options?: {label: string; description?: string}[];
}

/** The engine waits for the person */
export interface Ask {
  id: string;
  /** Number of the part it is about, -1: of a subagent, see what */
  part: number;
  kind: PartKind;
  what?: Part;
  questions?: Question[];
  always?: {type: 'rules' | 'edits'; show: string[]};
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
  error?: string;
  /** Not finished: stopped, or the program was closed */
  cut?: boolean;
  cost?: number;
}

export interface ChatRow {
  id: string;
  /** Folder of its project, or '' */
  project: string;
  title: string;
  model: string;
  mode: Mode;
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
  id: string;
  name: string;
  /** USD for a million tokens */
  input: number;
  output: number;
  window: number;
  images: boolean;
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
}

export interface State {
  hasKey: boolean;
  settings: Settings;
  projects: Project[];
  chats: ChatRow[];
  /** By folder; '' = chats without a project */
  spent: Record<string, Spent>;
  /** Whether commands can run in a sandbox here */
  sandbox: boolean;
  /** The ai website whose chats can be brought over, '' when there is none or it was done */
  old: string;
}

/** Told to the window without being asked */
export type News =
  | {type: 'live'; id: string; count: number; parts: [number, Part][]; doing: string; ask: Ask | null; mode: Mode}
  | {type: 'done'; id: string; message: Message | null; error: string; mode: Mode}
  | {type: 'chat'; chat: ChatRow}
  /** usd: what this answer has cost so far */
  | {type: 'spent'; id: string; turn: string; usd: number; spent: Record<string, Spent>};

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
  /** Ask the last question again */
  retry: [{id: string; model: string; mode: Mode}, ChatRow];
  answer: [Reply & {id: string}, null];
  stop: [{id: string}, null];
  rewind: [{id: string; turn: string; dry: boolean}, {files: string[]; skipped: number}];
  rename: [{id: string; title: string}, ChatRow];
  remove: [{id: string}, null];
  search: [{text: string}, string[]];
  pickFolder: [{from: string}, (FolderLook & {path: string; name: string; refused: string; known: string}) | null];
  saveProject: [{path: string; name: string; mode: Mode; url: string}, Project];
  removeProject: [{path: string}, null];
  settings: [Partial<Settings>, Settings];
  key: [{key: string}, null];
  models: [{refresh?: boolean}, Model[]];
  attach: [{title: string; data: Uint8Array}, Attachment];
  openPath: [{path: string; how: 'code' | 'folder'}, null];
  importOld: [null, {chats: number; projects: number; key: boolean}];
  preview: [{html: string}, string];
}

export type Action = keyof Actions;

export interface Bridge {
  call<A extends Action>(action: A, body: Actions[A][0]): Promise<Actions[A][1]>;
  listen(hear: (news: News) => void): void;
  /** The person clicked a notification of this chat */
  onShow(show: (id: string) => void): void;
}

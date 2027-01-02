/**
 * The chats. A turn is one question and everything the engine does about it.
 * It runs here, whichever chat the window shows, and waits for the person's
 * approval as long as it takes.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import type {structuredPatch as StructuredPatch} from 'diff';
import type {Ask as Waiting, Attachment, ChatRow, EngineName, Live, Message, Mode, News, OpenChat, Part, Reply, SendBody, ServerState} from '../../shared/types.ts';
import type {Relay} from '../relay.ts';
import {drawers, type Wanted} from '../drawing.ts';
import {Addresses, addressesIn, hostOf} from './addresses.ts';
import {titleOf, type Memory, type Past, type Store} from '../store.ts';
import {Circles, SAME_AGAIN} from './circles.ts';
import type {Approval, Content, Engine, Event, Job, Request, Result, Said, Step, Turn, Verdict} from './engine.ts';
import {ABOUT_DATA} from './kit/prompts.ts';
import {CREATE_PICTURE, READ_DOCUMENT, STOCK_PICTURES, WEB_SEARCH, ownTools, readsAsDocument} from './ownTools.ts';
import {OWN_NAMES, PRIVATE_FILES, SECRET_FILES, SHELLS, clip, describe, finishPart, guard, loses, plannedDiff, removes, visible} from './parts.ts';
import {keepFile, keepPicture, kindOf, picturesIn, withPictures} from './pictures.ts';
import {Projects, Refused, resolve, within} from './projects.ts';
import {serverOf, type Servers} from './servers.ts';
import {askServers, KEPT_MS, NO_GUIDANCE, openSkill, RULES_TOOL, rulesText, skillCalled, skillsOfServers, skillTool, type Guidance, type Met} from './guide.ts';
import {LeftPrograms} from './left.ts';
import {gitEnvironment, leavesSandbox, reachLocalhost, sandboxRules, sandboxWorks} from './sandbox.ts';
import {Stock} from './stock.ts';
import {grantsOf, type Grants} from './trust.ts';
import {tr} from '../../shared/words.ts';

const MAX_RUNNING = 3;
const MAX_PARTS = 500;
/** An approval nobody gives ends the turn after this time: it holds a process of some 300 MB */
const MAX_ASK_MS = 12 * 3600 * 1000;
/** Changes that come close together reach the window together */
const GATHER_MS = 60;
const SAVE_MS = 1000;
/** Of a chat that the engine does not know, as told with the next question */
const MAX_EARLIER = 60000;
/** Shown with one step */
const MAX_PICTURES = 12;
const BROWSER_COMMAND = /\bkit-(look|e2e)\b/;
const PROJECT_MODES: Mode[] = ['default', 'acceptEdits', 'plan'];
const WINDOWS = process.platform === 'win32';
/** What a program needs there to work at all */
const WINDOWS_NAMES = ['SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'USERNAME', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE'];
/** Where kit-look and kit-e2e put their pictures. The AI opens them without asking, also where there is no sandbox */
const SHOTS = ['kit-look', 'kit-e2e'].map(tool => path.join(WINDOWS ? resolve(os.tmpdir()) : '/tmp', tool));
const PICTURE = /\.(png|jpe?g|gif|webp)$/i;

const PROJECT_PROMPT = `You work through a chat app on the user's computer, not in a terminal. The app shows your text as Markdown, every tool call with its diff or output, and asks the user to approve edits and commands.
Before you act on a request that can be understood in clearly different ways, ask with AskUserQuestion. Decide small things yourself and say what you chose. When you are done, say in a few sentences what changed and what you checked, and what you could not check.
Do not run a command again whose output you already have.
To show the user a picture of this computer, write ![title](/path/to/picture.png) in your text.
Only when the user asks for a review: call the agent "reviewer" once, with the task as the user wrote it and the names of all files that changed. Check in the code what it reports, fix what is really wrong, and tell the user what it found, what you fixed and what you left and why.
Files that hold passwords and keys (such as settings/database.php, settings/config.php, .env, wp-config.php, .vscode/sftp.json, *.key) are closed to you: do not work around that. grep -r and rg in a command are refused because they would print those: search folders with Grep.
${ABOUT_DATA}`;
const DOCUMENTS_PROMPT = `
PDF, Word, Excel and PowerPoint files are opened with ${READ_DOCUMENT}, not with Read or a command.`;
const BROWSER_PROMPT = `
\`kit-look <address>\` opens a page in a browser and prints its content, script errors, failed requests and the path of a screenshot (--phone, --whole for the whole page in readable pieces, --click <selector>, --wait <selector>). \`kit-e2e\` runs the Playwright tests in e2e/*.spec.js of the project. Both are ready to use, also in the sandbox: install nothing, and put no Playwright into the project. \`kit-look .\` opens the website of the project. Look at a page after you changed it. Write tests when the user wants them or the project has them; page.goto('.') opens the website of the project. It works with the user's real data: ask before a test changes or deletes what was there.`;
const REVIEWER = {
  description: 'Looks at finished work with fresh eyes and finds what is really wrong. Give it the task as the user wrote it, and the names of all files that changed.',
  tools: ['Read', 'Glob', 'Grep', 'Bash'],
  prompt: `You review the work of another engineer. Change nothing. Read the task, then all that was changed (git diff, or the files themselves), and the code around it as far as you need it.
Look for what does not do what the task says, for cases that were forgotten, for things that happen at the same time or in another order, for errors that nobody sees, and for ways to misuse it: input that is not checked or escaped, passwords and tokens that reach the wrong place, requests that anybody can send.
List only real problems, the most serious first: where, what happens, and exactly how to fix it. Say so when there are none.`
};
const SANDBOX_PROMPT = `
Commands run in a sandbox, without asking the user. There they can read this computer, but change only the project folder and /tmp, and reach only websites of this computer (http://localhost/..., http://<name>.test/) and package registries. Database servers do not work in it, nor browsers other than that of kit-look and kit-e2e. In plan mode, and when the user wants to be asked before edits, commands cannot change the project folder either. Files such as .zshrc, .ripgreprc or .vscode that ls shows in the project as devices belong to the sandbox: leave them out.
Work inside the sandbox. Use dangerouslyDisableSandbox only for a command that cannot work in it: the user has to approve it.`;
const NO_GIT_PROMPT = `
The project is no git repository yet. git init works only outside of the sandbox.`;
const TALK_PROMPT = `You are the user's personal assistant in a chat app on their own computer. Answer in the language the user writes in, directly and to the point.
The app shows your text as Markdown. Put code in fenced blocks with their language, and the file name after it when it belongs in a file. The app can run a complete HTML page or an SVG drawing from such a block, so give a page as one block with its styles and scripts inside, unless the user wants separate files.
Say so when you are not sure, instead of guessing.
${ABOUT_DATA}`;
const PICTURE_PROMPT = `
To show the user a picture of this computer, write ![title](/path/to/picture.png) in your text.`;
const READ_PROMPT = `
You can read the files of this computer, and use the connected tools; the user is asked before one of them changes something. Look things up instead of guessing how the user's own code works. Files that hold passwords are closed to you: do not work around that.
You cannot change files or run commands here. For that the user starts a chat in one of the projects of the app.`;

export interface ChatsOptions {
  /** Folder of the app, outside of every project */
  home: string;
  store: Store;
  relay: Relay;
  engines: Record<EngineName, Engine>;
  structuredPatch: typeof StructuredPatch;
  tell: (news: News) => void;
  /** Tokens a model can take in, whether it sees pictures, and whether it can use tools */
  about: (model: string) => {window: number; images: boolean; tools: boolean};
  servers: Servers;
  /** Searches the web; null while there is no key for it. found: the pages that the search itself gave */
  search: () => ((text: string, spent: (usd: number, model: string) => void, found: (addresses: string[]) => void) => Promise<string>) | null;
  /** Makes a picture; null while there is no key for it */
  draw: () => ((wanted: Wanted, model: string, spent: (usd: number, model: string) => void) => Promise<{data: Buffer; usd: number}>) | null;
  /** Folder of the program, with the commands for the AI and the sample pictures */
  root: string;
  /** Makes sure that the browser for tests is there */
  browser: () => Promise<void>;
  /** PATH of the person's shell: started from the desktop, the app itself has a poor one */
  path?: string;
}

export class Chats {
  readonly o: ChatsOptions;
  readonly projects: Projects;
  readonly sandbox = sandboxWorks();
  readonly left: LeftPrograms;
  private readonly stock: Stock;
  private readonly chats = new Map<string, Chat>();

  constructor(o: ChatsOptions) {
    this.o = o;
    this.projects = new Projects(o.store, o.home);
    this.stock = new Stock(path.join(o.root, 'pictures'));
    this.left = new LeftPrograms(o.store, o.engines, left => o.tell({type: 'left', left}));
    for (const folder of ['talk', 'files']) fs.mkdirSync(path.join(o.home, folder), {recursive: true, mode: 0o700});
  }

  get(id: string): Chat {
    let chat = this.chats.get(id);
    if (!chat) {
      const row = this.o.store.chat(id);
      if (!row) throw new Refused(tr('ไม่พบแชตนี้', 'This chat is gone'));
      chat = new Chat(this, row);
      this.chats.set(id, chat);
    }
    return chat;
  }

  list(): ChatRow[] {
    return this.o.store.chats().map(row => ({...row, state: this.chats.get(row.id)?.state}));
  }

  open(id: string): OpenChat {
    const chat = this.get(id);
    const messages = this.o.store.messages(id);
    const {live} = chat;
    if (live && messages.at(-1)?.role === 'assistant') messages.pop();
    messages.forEach(m => m.parts?.forEach(endPart)); // the program ended in the middle of it
    return {chat: chat.shown, messages, live};
  }

  send(body: SendBody): ChatRow {
    if (!/^[0-9a-f-]{36}$/.test(body.chat) || !/^[0-9a-f-]{36}$/.test(body.turn) || !(body.text.trim() || body.files.length)) {
      throw new Refused(tr('พิมพ์ข้อความก่อน', 'Write a message first'));
    }
    if (!body.model) throw new Refused(tr('เลือกโมเดลก่อน', 'Choose a model first'));
    const known = this.o.store.chat(body.chat);
    const project = known ? known.project : body.project;
    if (project && !this.o.about(body.model).tools) throw new Refused(tr('โมเดลนี้ใช้เครื่องมือไม่ได้ จึงคุยได้อย่างเดียว เลือกโมเดลอื่นสำหรับงานในโปรเจ็ค', 'This model cannot use tools, so it can only talk. Choose another one to work in a project'));
    if (project) {
      const found = this.projects.find(project);
      if (!found) throw new Refused(tr('โฟลเดอร์นี้ไม่ได้อยู่ในรายการโปรเจ็คแล้ว', 'This folder is no longer on the list of projects'));
      if (!found.exists) throw new Refused(tr('ไม่พบโฟลเดอร์ของโปรเจ็คนี้แล้ว', 'The folder of this project is gone'));
    }
    if (!this.chats.get(body.chat)?.running && this.running.length >= MAX_RUNNING) {
      throw new Refused(tr('มีแชตที่กำลังทำงานอยู่ 3 แชตแล้ว รอให้เสร็จหรือกดหยุดสักแชตก่อน', 'Three chats are working already. Wait until one is done, or stop one'));
    }
    if (known) {
      if (this.get(body.chat).running) throw new Refused(tr('แชตนี้ยังทำงานอยู่', 'This chat is still working'));
    } else {
      this.o.store.saveChat({id: body.chat, project, title: titleOf(body.text) || body.files[0].title, model: body.model, mode: body.mode, updated: new Date().toISOString()});
    }
    return this.get(body.chat).start(body);
  }

  get running(): Chat[] {
    return [...this.chats.values()].filter(c => c.running);
  }

  rename(id: string, title: string): ChatRow {
    const chat = this.get(id);
    chat.row.title = titleOf(title) || chat.row.title;
    this.o.store.saveChat(chat.row);
    return chat.shown;
  }

  async remove(id: string): Promise<void> {
    const chat = this.get(id);
    await chat.stop();
    chat.forgetAll();
    this.chats.delete(id);
    this.o.store.removeChat(id);
    await this.left.endOf(id);
  }

  /** Take a project off the list; its files and its chats stay */
  /** Its chats stay, but what they have left running would be seen nowhere */
  async removeProject(folder: string): Promise<void> {
    if (this.running.some(c => c.row.project === folder)) {
      throw new Refused(tr('แชตของโปรเจ็คนี้ยังทำงานอยู่', 'A chat of this project is still working'));
    }
    this.o.store.removeProject(folder);
    this.o.store.set(trustOf(folder), '');
    await Promise.all(this.list().filter(c => c.project === folder).map(c => this.left.endOf(c.id)));
  }

  async close(): Promise<void> {
    await Promise.all(this.running.map(c => c.stop()));
    this.left.close();
  }

  /** What the relay tells: tag is that of Chat.run() */
  spent(tag: string, usd: number, model: string): void {
    const [chat, turn, project] = tag.split('\n');
    this.o.store.addCost(chat, turn, project, usd, model);
    this.o.tell({type: 'spent', id: chat, turn, usd: this.o.store.costOf(chat, turn), spent: this.o.store.spent()});
  }

  /** Starts the MCP servers to see which of them work and what they can do */
  async checkServers(): Promise<ServerState[]> {
    const {engines, store, relay, servers, home} = this.o;
    const engine = engines[store.settings().engine];
    await engine.ready();
    const password = relay.open('');
    try {
      const folder = path.join(home, 'talk');
      const env = this.environment();
      const configs = await servers.configs({url: relay.url, password});
      const [states, skills] = await Promise.all([engine.check({folder, servers: configs, relay: {url: relay.url, password: 'none'}, env}), skillsOfServers(configs, env, folder)]);
      // Those with nothing to say are asked again with the next chat: they may be others now
      store.set('guides', JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(store.get('guides') || '{}') as Met).filter(([, m]) => m.rules || m.skills))));
      return states.map(s => ({...s, skills: skills[s.name] || []}));
    } finally {
      relay.shut(password);
    }
  }

  environment(): Job['env'] {
    return {
      ...Object.fromEntries(['HOME', 'USER', 'LANG', 'LC_ALL', 'SHELL', 'TMPDIR', 'XDG_RUNTIME_DIR', 'XDG_CACHE_HOME', 'PLAYWRIGHT_BROWSERS_PATH', 'SSH_AUTH_SOCK', ...(WINDOWS ? WINDOWS_NAMES : [])].filter(k => process.env[k]).map(k => [k, process.env[k]])),
      PATH: this.o.path || process.env.PATH,
      KIT_NODE: process.execPath // for kit-look and kit-e2e: there may be no other
    };
  }

  /** password: for the model; servers: of this answer, and what they said about how to work */
  job(chat: Chat, password: string, servers: Job['servers'], guidance: Guidance): Job {
    const {o, sandbox} = this;
    const {project, mode, model} = chat.row;
    const {memory, folder} = chat;
    const {instructions, hosts, webSearch, pictures, drawer, reviewer} = o.store.settings();
    const {window, images} = o.about(model);
    const search = webSearch ? o.search() : null;
    const draw = pictures ? o.draw() : null;
    const tools = ownTools({
      folder, images, PATH: o.path || process.env.PATH!,
      mayRead: mode === 'chat' ? null : file => chat.mayRead(file),
      search: search && (text => search(text, (usd, by) => this.spent(chat.tag, usd, by), found => chat.addresses.add(found))),
      stock: mode === 'chat' ? null : this.stock,
      draw: draw && (wanted => draw(wanted, drawer || drawers()[0].id, (usd, by) => this.spent(chat.tag, usd, by))),
      place: (data, kind, file) => chat.place(data, kind, file),
      mayTake: file => chat.mayShow(file),
      inProject: !!project
    });
    const skills = guidance.skills.filter(s => s.followed);
    if (skills.length) tools.push(skillTool(skills, (skill, said) => openSkill(skill, said, servers, this.environment(), folder)));
    const database = ['kit.db', 'kit.db-wal', 'kit.db-shm'].map(f => path.join(o.home, f));
    const append = instructions ? `\n\nInstructions of the user for every answer:\n${instructions}` : '';
    const inSandbox = project && sandbox;
    const url = project && this.projects.find(project)?.url;
    const projects = this.projects.list().map(p => `- ${p.name}: ${p.path}`).join('\n');
    return {
      folder, project: !!project, mode, model, window, tools,
      relay: {url: o.relay.url, password},
      session: memory.session,
      at: memory.at,
      leaf: memory.leaf,
      prompt: project
        ? PROJECT_PROMPT + DOCUMENTS_PROMPT + BROWSER_PROMPT + (url ? `\nThe website of the project: ${url}` : '') + (sandbox ? SANDBOX_PROMPT + (fs.existsSync(path.join(folder, '.git')) ? '' : NO_GIT_PROMPT) : '') + append
        : TALK_PROMPT + PICTURE_PROMPT + (mode === 'read' ? READ_PROMPT + DOCUMENTS_PROMPT + (projects ? `\nThe projects of the user:\n${projects}` : '') : '') + `\nToday is ${new Date().toDateString()}.` + append,
      guide: rulesText(guidance, window),
      rules: memory.rules,
      // What a command may read in the sandbox may be read with the other tools too
      reads: inSandbox || mode === 'read' ? null : SHOTS,
      closed: [...SECRET_FILES, ...PRIVATE_FILES, ...database],
      trusted: chat.trusted,
      scripts: chat.grants?.scripts || [],
      sandbox: inSandbox ? sandboxRules(folder, database, hosts, chat.grants?.scripts) : null,
      servers,
      reviewer: project ? {...REVIEWER, model: reviewer || model} : null,
      env: {
        ...this.environment(),
        ...(inSandbox ? gitEnvironment(o.home, folder) : {}),
        ...(project ? {PATH: path.join(o.root, 'bin') + path.delimiter + (o.path || process.env.PATH), KIT_URL: url || ''} : {})
      }
    };
  }
}

/** Under this name the store has what the person trusts in a project */
const trustOf = (folder: string): string => `trust:${folder}`;

/** What the person says in one turn, in the order in which it comes */
class Inbox {
  private readonly waiting: Said[] = [];
  private closed = false;
  private wake = (): void => {};

  put(message: Said): void {
    this.waiting.push(message);
    this.wake();
  }

  close(): void {
    this.closed = true;
    this.wake();
  }

  async* [Symbol.asyncIterator](): AsyncGenerator<Said> {
    for (;;) {
      while (this.waiting.length) yield this.waiting.shift()!;
      if (this.closed) return;
      await new Promise<void>(resolve => {
        this.wake = resolve;
      });
    }
  }
}

interface Asked {
  show: Waiting;
  done: Promise<void>;
  reply: (value: Omit<Reply, 'ask'> & {stop?: boolean}) => void;
}

class Chat {
  readonly row: ChatRow;
  memory: Memory;
  running: Promise<void> | null = null;
  private readonly owner: Chats;
  private answer: Message | null = null;
  /** The person asked for a summary of the chat */
  private byHand = false;
  /** Names this chat and its turn to who counts the money */
  tag = '';
  private stopped = false;
  private turn: Turn | null = null;
  private abort = new AbortController();
  private asked: Asked | null = null;
  /** Pages that the AI may open: it did not make up their addresses */
  readonly addresses = new Addresses();
  /** What the project brings along, and whether the person lets it */
  grants: Grants | null = null;
  trusted = false;
  /** What they did not trust in this chat, so that they are not asked with every question */
  private refused = '';
  /** They said no to a command that removes something. Models then try it in smaller steps */
  private keeps = false;
  /** Takes what the person says meanwhile; null when it is too late for this turn */
  private inbox: Inbox | null = null;
  /** Of that, what the model has not read yet, by id */
  private readonly unread = new Map<string, Part>();
  private circles = new Circles();
  private doing = '';
  /** Parts since the latest message that the chat can go on from */
  private readonly fresh = new Set<Part>();
  /** Numbers of the parts the window does not have yet */
  private news = new Set<number>();
  /** When each tool call began */
  private readonly begun = new Map<string, number>();
  /** What the servers of the person said about how to work, and when */
  private guided = {at: 0, of: '', now: NO_GUIDANCE};
  /** Shows that in the answer. It is nothing that the model did */
  private ruled: Part[] = [];
  private telling: NodeJS.Timeout | null = null;
  private saving: NodeJS.Timeout | null = null;

  constructor(owner: Chats, row: ChatRow) {
    this.owner = owner;
    this.row = row;
    this.memory = owner.o.store.memory(row.id);
  }

  get folder(): string {
    return this.row.project || path.join(this.owner.o.home, 'talk');
  }

  get state(): ChatRow['state'] {
    return this.asked ? 'ask' : this.running ? 'run' : undefined;
  }

  get shown(): ChatRow {
    return {...this.row, engine: this.memory.engine, state: this.state};
  }

  private get engine(): Engine {
    return this.engineOf(this.memory);
  }

  private engineOf({engine}: Past): Engine {
    return this.owner.o.engines[engine || 'claude'];
  }

  get live(): Live | null {
    return this.running && this.answer ? {parts: this.parts, doing: this.doing, ask: this.asked?.show || null} : null;
  }

  private get parts(): Part[] {
    return this.answer!.parts!;
  }

  /** Whether a file is in the folder of the project, also when a link leads out of it */
  private owns(file: unknown): boolean {
    try {
      return within(resolve(this.folder), resolve(path.resolve(this.folder, String(file))));
    } catch {
      return false;
    }
  }

  /** Whether Kit's own tools may open this file: what the commands of this chat may read too */
  mayRead(file: string): boolean {
    let real: string;
    try {
      real = fs.realpathSync.native(file);
    } catch {
      return true; // it is not there, which the tool says itself
    }
    const closed = [this.owner.o.home, ...PRIVATE_FILES.map(f => path.join(os.homedir(), f.replace(/^~\/|\/\*\*$/g, '')))];
    return !closed.some(p => within(p, real)) && (!this.row.project || this.owner.sandbox || this.owns(real) || SHOTS.some(p => within(resolve(p), real)));
  }

  /** Whether a picture may be shown or changed: also one that came with this program or is kept for a chat */
  mayShow(file: string): boolean {
    return path.dirname(file) === path.join(this.owner.o.home, 'files') || this.mayRead(file);
  }

  /** Where a picture goes that the AI made: into the project, or among the files of the chats */
  place(data: Buffer, kind: string, wanted: string): string {
    const {home} = this.owner.o;
    if (!this.row.project) return path.join(home, 'files', keepFile(home, data, kind));
    const name = path.resolve(this.folder, wanted).replace(/\.\w{2,5}$/, '');
    if (!wanted || !within(this.folder, name) || name === this.folder || !this.owns(name)) throw new Error('Choose a place in the folder of the project.');
    let file = `${name}.${kind}`;
    for (let n = 2; fs.existsSync(file); n++) file = `${name}-${n}.${kind}`;
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, data);
    return file;
  }

  /** The pictures that a finished step made or looked at, for the window */
  private showPictures(part: Part, {output: text, pictures: seen}: Result): void {
    const {home} = this.owner.o;
    const pictures: NonNullable<Part['pictures']> = [];
    const add = (name: string | null, title: string, file?: string): void => {
      if (name && pictures.length < MAX_PICTURES && !pictures.some(p => p.name === name)) pictures.push({name, title: title.slice(0, 200), ...(file ? {file} : {})});
    };
    for (const picture of seen) {
      const data = Buffer.from(picture, 'base64');
      const kind = kindOf(data);
      add(kind && keepFile(home, data, kind), part.about || part.tool!, part.tool === 'Read' && part.file && PICTURE.test(part.file) ? part.file : undefined);
    }
    if (part.tool === OWN_NAMES.stock_pictures) {
      for (const [, file, title] of text.matchAll(/^(.+?) \| \d+x\d+ \| (.+?)(?: \/ .+)? \|/gm)) add(keepPicture(home, file.replace(/images(?=[^\\/]*[\\/][^\\/]*$)/, 'thumbs')), title, file);
    } else if (part.kind === 'run' || part.tool === OWN_NAMES.create_picture) {
      const since = part.kind === 'run' ? (this.begun.get(part.id!) || Date.now()) - 1000 : 0;
      for (const file of picturesIn(`${part.command || ''}\n${text}`, this.folder)) {
        if (this.mayShow(file)) add(keepPicture(home, file, since), path.basename(file), file);
      }
    } else if (part.kind === 'edit' && part.file && /\.svg$/i.test(part.file)) {
      add(keepPicture(home, part.file), path.basename(part.file), part.file);
    }
    if (pictures.length) part.pictures = pictures;
  }

  // ---- Keeping it and telling the window ------------------------------------
  private save(): void {
    if (this.saving) clearTimeout(this.saving);
    this.saving = null;
    const {store} = this.owner.o;
    store.all(() => {
      store.saveChat(this.row);
      store.saveMemory(this.row.id, this.memory);
      if (this.answer?.parts?.length) store.saveMessage(this.row.id, this.answer);
    });
  }

  /** Something the window shows has changed; i: the part, -1 for the rest */
  private changed(i = -1): void {
    if (i >= 0) this.news.add(i);
    this.saving ||= setTimeout(() => this.save(), SAVE_MS);
    this.telling ||= setTimeout(() => this.tell(), GATHER_MS);
  }

  private tell(): void {
    if (this.telling) clearTimeout(this.telling);
    this.telling = null;
    if (!this.live) return;
    const parts = [...this.news].filter(i => this.parts[i]).map((i): [number, Part] => [i, this.parts[i]]);
    this.news.clear();
    this.owner.o.tell({type: 'live', id: this.row.id, count: this.parts.length, parts, doing: this.doing, ask: this.asked?.show || null, mode: this.row.mode});
  }

  private tellState(): void {
    this.owner.o.tell({type: 'chat', chat: this.shown});
  }

  // ---- A turn ---------------------------------------------------------------
  start(body: Pick<SendBody, 'turn' | 'text' | 'files' | 'mode' | 'model'>): ChatRow {
    const {store} = this.owner.o;
    const {id, project} = this.row;
    const modes: Mode[] = project ? PROJECT_MODES : ['chat', 'read'];
    this.row.mode = modes.includes(body.mode) ? body.mode : modes[1];
    this.row.model = body.model;
    this.row.updated = new Date().toISOString();
    const last = store.messages(id).at(-1);
    const {memory} = this;
    if (last?.role === 'user') { // it never got an answer
      store.takeBack(id, last.turn);
      if (memory.first === last.turn) memory.first = body.turn;
    }
    memory.engine ||= memory.session ? 'claude' : store.settings().engine;
    if (!memory.session) memory.first = body.turn;
    const earlier = memory.session ? '' : this.earlier();
    store.saveMessage(id, {role: 'user', turn: body.turn, text: body.text, files: body.files.length ? body.files : undefined, after: memory.leaf});
    // What is in the store while it runs is what is left when the program ends in the middle
    const answer: Message = {role: 'assistant', turn: body.turn, parts: [], model: body.model, engine: memory.engine, cut: true};
    this.answer = answer;
    this.stopped = false;
    this.abort = new AbortController();
    this.news.clear();
    this.fresh.clear();
    this.begun.clear();
    this.ruled = [];
    const url = project && this.owner.projects.find(project)?.url;
    this.addresses.add([...url ? [url] : [], ...addressesIn([store.settings().instructions, ...this.questions.map(m => m.text || '')].join('\n'))]);
    this.running = this.run(body, answer, earlier).catch((e: Error) => {
      answer.error ||= e.message || String(e);
    }).finally(() => this.finish(answer));
    this.save();
    return this.shown;
  }

  private finish(answer: Message): void {
    const {store, tell} = this.owner.o;
    const {id, mode} = this.row;
    this.unread.clear();
    if (this.silent) { // what was asked of the servers is shown with the next answer
      answer.parts = [];
      this.guided.at = 0;
    }
    this.parts.forEach(endPart);
    if (!this.stopped && !answer.error) delete answer.cut;
    this.running = null;
    this.turn = null;
    this.asked = null;
    this.doing = '';
    if (this.telling) clearTimeout(this.telling);
    this.telling = null;
    this.save();
    this.answer = null;
    const message = answer.parts!.length ? store.messages(id).at(-1)! : null;
    if (!message && this.stopped) { // stopped before the first word: the question goes back into the box
      this.forgetFrom(answer.turn);
    }
    tell({type: 'done', id, message, error: message ? '' : answer.error || '', mode});
    if (store.chat(id)) this.tellState();
  }

  /** What was said in a chat that the engine has no session of: another one did the work, or it came from the website that Kit follows */
  private earlier(): string {
    const text = this.owner.o.store.messages(this.row.id).map(m => `${m.role === 'user' ? 'User' : 'You'}: ${m.text ?? (m.parts || []).filter(p => p.type === 'text').map(p => p.text).join('\n\n')}`).join('\n\n');
    return text ? `This chat goes on from an earlier one. What was said there:\n<earlier_conversation>\n${text.length > MAX_EARLIER ? '…' + text.slice(-MAX_EARLIER) : text}\n</earlier_conversation>\n\nThe user now writes:\n` : '';
  }

  private content(text: string, files: Attachment[]): Said['content'] {
    if (!files.length) return text;
    const types: Record<string, string> = {jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp'};
    const read = (f: Attachment): Buffer => fs.readFileSync(path.join(this.owner.o.home, 'files', path.basename(f.name)));
    return [
      ...files.map((f): Content => (f.kind === 'image'
        ? {type: 'image', mimeType: types[f.name.split('.').pop()!], data: read(f).toString('base64')}
        : {type: 'text', text: `<file name="${f.title.replace(/"/g, "'")}">\n${read(f)}\n</file>`})),
      ...(this.owner.o.store.settings().pictures && files.some(f => f.kind === 'image')
        ? [{type: 'text' as const, text: `[For create_picture these pictures are: ${files.filter(f => f.kind === 'image').map(f => path.join(this.owner.o.home, 'files', path.basename(f.name))).join(', ')}]`}] : []),
      ...(text.trim() ? [{type: 'text' as const, text}] : [])
    ];
  }

  /** The person says something while it works: the model reads it with its next step. false: too late, it has finished */
  say(text: string, files: Attachment[]): boolean {
    if (!this.inbox || this.stopped) return false;
    const id = randomUUID();
    const part: Part = {type: 'said', text, ...(files.length ? {files} : {}), state: 'run'};
    this.unread.set(id, part);
    this.addresses.add(addressesIn(text));
    this.push(part);
    this.inbox.put({id, content: this.content(text, files)});
    return true;
  }

  private async run(body: Pick<SendBody, 'turn' | 'text' | 'files'>, answer: Message, earlier: string): Promise<void> {
    const {owner, engine} = this;
    const {relay} = owner.o;
    const inbox = new Inbox();
    const finish = (): void => {
      this.inbox = null;
      inbox.close();
    };
    this.circles = new Circles();
    this.byHand = body.text.startsWith('/compact');
    if (!this.byHand) this.inbox = inbox;
    const question: Said = {id: body.turn, content: this.content(earlier + body.text, body.files)};
    inbox.put(question);
    this.tag = [this.row.id, body.turn, this.row.project].join('\n');
    const password = relay.open(this.tag);
    const toolsPassword = relay.open('');
    let result: Extract<Event, {type: 'answered'}> | null = null;
    const text = {part: -1};
    try {
      // The person does not have to wait for a download that they stopped
      await Promise.race([engine.ready(), new Promise(resolve => this.abort.signal.addEventListener('abort', resolve, {once: true}))]);
      if (this.stopped) return;
      await this.trust();
      if (this.stopped) return;
      const servers = this.row.mode === 'chat' ? {} : await owner.o.servers.configs({url: relay.url, password: toolsPassword});
      const guidance = this.byHand ? this.guided.now : await this.guidance(servers);
      if (this.stopped) return;
      const called = this.byHand ? null : skillCalled(body.text, guidance.skills);
      if (called) {
        const {skill, said} = called;
        const text = await openSkill(skill, said, servers, owner.environment(), this.folder);
        question.content = this.content(`${earlier}I call the skill ${skill.name}${said ? ` with: ${said}` : ''}. Follow it:\n<skill name="${skill.name}">\n${text}\n</skill>`, body.files);
      }
      this.turn = engine.start(owner.job(this, password, servers, guidance), inbox, {
        before: step => this.before(answer, step),
        after: (id, did, edited, links) => {
          this.circles.after(id, did, edited);
          if (links) this.addresses.add(links);
        },
        settled: request => this.settled(request),
        approve: request => this.approve(request)
      }, this.abort.signal);
      for await (const event of this.turn.events) {
        this.take(answer, event, text);
        if (event.type === 'answered') {
          if (result && !result.ok && event.ok) delete answer.error; // it went on with what the person said meanwhile
          result = event;
          if (!this.unread.size || this.stopped) finish();
        }
      }
    } catch (e) {
      if (!this.stopped && !result) throw new Error(clip((e as Error).message, 600));
    } finally {
      finish();
      relay.shut(password);
      relay.shut(toolsPassword);
    }
    if (this.stopped) return;
    if (!result?.ok) {
      answer.error ||= clip(result?.error, 600) || tr('ไม่ได้คำตอบจากโมเดล ลองใหม่อีกครั้ง', 'No answer came from the model. Try again');
    } else if (this.silent) {
      answer.error ||= tr('โมเดลไม่ได้ตอบอะไรกลับมา ลองใหม่ หรือเปลี่ยนโมเดล', 'The model answered nothing. Try again, or choose another model');
    }
  }

  /** Asks whether the hooks and rules of the project may be used, when they are new or have changed. Without that it works, but not with them */
  private async trust(): Promise<void> {
    const {row, folder, owner} = this;
    const {store} = owner.o;
    this.grants = row.project ? grantsOf(folder) : null;
    const {grants} = this;
    this.trusted = !grants || store.get(trustOf(folder)) === grants.mark;
    if (!grants || this.trusted || this.byHand || this.refused === grants.mark) return;
    const reply = await this.wait({id: randomUUID(), part: -1, kind: 'trust', what: {type: 'tool', kind: 'trust'}, grants: grants.lines.map(l => ({...l, text: visible(l.text)}))}, this.abort.signal);
    this.trusted = reply.allow;
    this.changed();
    this.tellState();
    if (reply.allow) {
      store.set(trustOf(folder), grants.mark);
    } else if (!this.stopped) {
      this.refused = grants.mark;
      const note: Part = {type: 'note', text: tr('แชตนี้ทำงานโดยไม่ใช้ hook และกฎอนุญาตที่มากับโปรเจ็ค', 'This chat works without the hooks and the rules that the project brings along')};
      this.ruled.push(note);
      this.push(note);
    }
  }

  /** Nothing came from the model yet */
  private get silent(): boolean {
    return this.parts.every(p => this.ruled.includes(p));
  }

  /** Asks the servers of the person how to work here. What they say may be different every time, so a chat keeps it for a while */
  private async guidance(servers: Job['servers']): Promise<Guidance> {
    const {owner, row, memory, guided, folder} = this;
    if (!Object.keys(servers).length) return NO_GUIDANCE;
    const {store} = owner.o;
    const follows = (name: string): boolean => owner.o.servers.follows(name);
    const of = JSON.stringify(Object.keys(servers).map(name => [name, follows(name)]));
    if (memory.session && guided.of === of && guided.at > Date.now() - KEPT_MS) return guided.now;
    const met: Met = JSON.parse(store.get('guides') || '{}');
    const gone = new Promise<Guidance>(resolve => this.abort.signal.addEventListener('abort', () => resolve(NO_GUIDANCE), {once: true}));
    this.doing = 'rules';
    this.changed();
    const project = row.project ? path.basename(row.project) : '';
    const now = await Promise.race([askServers(servers, {follows, met, project, folder, env: owner.environment()}), gone]);
    this.doing = '';
    if (this.stopped) return now;
    for (const {server, text, error} of now.rules) {
      const part: Part = {...describe(`mcp__${server}__${RULES_TOOL}`, {project}, folder), id: randomUUID(), state: 'run'};
      finishPart(part, {failed: !!error, output: error || text, pictures: []});
      part.out = clip(error || text, 8000); // what holds here is worth a look
      this.ruled.push(part);
      this.push(part);
    }
    this.addresses.add(now.rules.flatMap(r => addressesIn(r.text)));
    store.set('guides', JSON.stringify({...met, ...now.met}));
    this.guided = {at: now.rules.some(r => r.error) ? 0 : Date.now(), of, now};
    return now;
  }

  /** What Kit says before a step runs */
  private async before(answer: Message, {id, tool, input}: Step): Promise<Verdict> {
    const {circles, row, owner} = this;
    if (circles.before(id, tool, input, row.mode === 'plan')) {
      if (circles.hopeless && !answer.error) {
        answer.error = tr('โมเดลทำขั้นเดิมซ้ำไปมา ระบบจึงหยุดงานนี้ บอกทางไปต่อ หรือลองเปลี่ยนโมเดล', 'The model did the same step again and again, so Kit stopped it. Tell it how to go on, or try another model');
        this.turn?.stop();
      }
      return {decision: 'deny', reason: SAME_AGAIN};
    }
    if (tool === 'Read') {
      const file = String(input.file_path);
      if (readsAsDocument(file) && !/\.(rtf|csv)$/i.test(file)) return {decision: 'deny', reason: `Read cannot open this kind of file. Use ${READ_DOCUMENT} with the same file_path.`};
      if (PICTURE.test(file) && !owner.o.about(row.model).images) return {decision: 'deny', reason: 'You cannot see pictures. Tell the user to choose a model that can, or go on without it.'};
    }
    if (!SHELLS.has(tool)) return null;
    const found = this.guard(input.command);
    if (found) return found;
    if (BROWSER_COMMAND.test(String(input.command))) {
      this.doing = 'browser';
      this.changed();
      try {
        await owner.o.browser();
      } catch (e) {
        return {decision: 'deny', reason: (e as Error).message};
      } finally {
        this.doing = '';
      }
    }
    const command = row.project && owner.sandbox && !input.dangerouslyDisableSandbox && reachLocalhost(String(input.command));
    return command ? {input: {...input, command}} : null;
  }

  /** fresh: of an answer that may still break off */
  private push(part: Part, fresh = false): number {
    if (fresh) this.fresh.add(part);
    if (this.parts.length >= MAX_PARTS) {
      this.parts.shift();
      this.parts.forEach((_, i) => this.news.add(i));
    }
    this.parts.push(part);
    this.changed(this.parts.length - 1);
    return this.parts.length - 1;
  }

  /** Something that the engine tells. text: the part of the text that it writes now */
  private take(answer: Message, event: Event, text: {part: number}): void {
    const {parts, memory} = this;
    switch (event.type) {
      case 'session':
        memory.session = event.id;
        memory.at = '';
        break;
      case 'heard': {
        const part = this.unread.get(event.id);
        if (!part) return;
        this.unread.delete(event.id);
        part.state = event.read ? 'ok' : 'stopped';
        this.circles = new Circles(); // the same step may be what the person wants now
        this.changed(parts.indexOf(part));
        break;
      }
      case 'begins':
        this.doing = event.what === 'tool' ? describe(event.tool!, {}, this.folder).tool : event.what === 'thinking' ? 'thinking' : '';
        text.part = event.what === 'text' ? this.push({type: 'text', text: ''}, true) : -1;
        this.changed();
        break;
      case 'again': {
        const first = parts.findIndex(p => this.fresh.has(p));
        if (first < 0) return;
        const left = parts.filter(p => !this.fresh.has(p));
        parts.splice(0, parts.length, ...left);
        for (let i = first; i < parts.length; i++) this.news.add(i);
        this.fresh.clear();
        text.part = -1;
        this.changed();
        break;
      }
      case 'more':
        if (parts[text.part]?.type !== 'text') return;
        parts[text.part].text += event.text;
        this.changed(text.part);
        break;
      case 'text':
        if (parts[text.part]?.type === 'text') {
          parts[text.part].text = this.pictured(event.text);
          this.changed(text.part);
        } else if (event.text.trim()) {
          this.push({type: 'text', text: this.pictured(event.text)}, true);
        }
        text.part = -1;
        break;
      case 'step': {
        const {id, tool, input} = event.step;
        this.doing = '';
        if (event.aside) return;
        this.begun.set(id, Date.now());
        this.push({...describe(tool, input, this.folder), id, state: 'run'}, true);
        break;
      }
      case 'inner': {
        const i = parts.findIndex(p => p.id === event.of);
        if (i < 0) return;
        const did = describe(event.tool, event.input, this.folder);
        parts[i].inner = {count: (parts[i].inner?.count || 0) + 1, last: `${did.tool} ${did.about}`.slice(0, 300)};
        this.changed(i);
        break;
      }
      case 'result': {
        const i = parts.findIndex(p => p.id === event.id);
        if (i < 0) return;
        finishPart(parts[i], event.result);
        if (parts[i].state === 'ok' || parts[i].kind === 'run') this.showPictures(parts[i], event.result); // failed tests have pictures too
        this.changed(i);
        break;
      }
      case 'leaf':
        memory.leaf = event.id;
        this.fresh.clear();
        if (event.tokens !== undefined) this.isFull(answer, event.tokens);
        break;
      case 'mode':
        if (this.row.project) this.row.mode = event.mode;
        break;
      case 'left':
        this.owner.left.add(this.row.id, memory.engine as EngineName, event.left);
        break;
      case 'summing':
        if (event.on || this.doing === 'compact') this.doing = event.on ? 'compact' : '';
        this.changed();
        break;
      case 'summed': {
        const {auto, before, after} = event;
        this.doing = '';
        this.push({type: 'note', text: tr(`${auto ? 'แชตยาวแล้ว ส่วนต้นจึงถูกย่อเป็นสรุปให้โมเดลอ่านต่อ' : 'ย่อแชตเป็นสรุปให้โมเดลอ่านต่อแล้ว'}${after ? ` (จาก ${before.toLocaleString('en')} เหลือ ${after.toLocaleString('en')} โทเค็น)` : ''} ข้อความเดิมยังอยู่ให้คุณอ่านครบ`, `${auto ? 'The chat is long, so its start became a summary for the model' : 'The chat became a summary for the model'}${after ? ` (from ${before.toLocaleString('en')} to ${after.toLocaleString('en')} tokens)` : ''}. You can still read all of the old messages`)});
        this.isFull(answer, after);
        break;
      }
      case 'unsummed': {
        const {short, error} = event;
        if (short && !this.byHand) return; // it tries again after the next answers, which is nothing to tell
        this.push({type: 'note', text: tr(`ย่อแชตไม่สำเร็จ: ${short ? 'แชตยังมีคำถามน้อยเกินกว่าจะย่อได้' : clip(error, 300)}`, `The chat could not be shortened: ${short ? 'the chat has too few questions to be shortened' : clip(error, 300)}`)});
        break;
      }
      case 'ignored':
        this.push({type: 'note', text: tr(`เครื่องยนต์ของ Kit ยังไม่รองรับสิ่งเหล่านี้ที่โปรเจ็คตั้งไว้ใน .claude จึงข้ามไป: ${clip(event.what.join(', '), 600)}`, `Kit's engine does not know these settings of the project in .claude yet and leaves them out: ${clip(event.what.join(', '), 600)}`)});
        break;
      case 'trouble':
        answer.error = clip(event.text, 600);
        break;
      case 'answered': // run() goes on from it
    }
  }

  private isFull(answer: Message, tokens: number): void {
    answer.full = Math.min(100, Math.round(tokens / this.engine.fullAt(this.owner.o.about(this.row.model).window) * 100));
  }

  /** The text with the pictures of this computer that it shows */
  private pictured(text: string): string {
    return withPictures(text, name => {
      const file = path.resolve(this.folder, name);
      return this.mayShow(file) ? keepPicture(this.owner.o.home, file) : null;
    });
  }

  // ---- Approval -------------------------------------------------------------
  private guard(command: unknown): ReturnType<typeof guard> {
    return guard(command) || (this.keeps && command && removes(String(command)) ? {decision: 'ask', reason: 'The user has said no to removing something in this chat'} : null);
  }

  /** What needs no answer of the person, or must not be */
  private async settled({tool, input, harmless}: Request): Promise<Approval | null> {
    const {sandbox} = this.owner;
    const inside = sandbox && tool === 'Bash' && !input.dangerouslyDisableSandbox && !this.guard(input.command);
    // An engine may ask about a command that it cannot read well, and while it plans about every one; the sandbox holds them all
    const server = serverOf(tool);
    if (tool === 'WebFetch') {
      const {sites, hosts} = this.owner.o.store.settings();
      return this.addresses.opens(String(input.url), [...sites, ...hosts]) ? {allow: true, input} : null;
    }
    if (tool === CREATE_PICTURE && this.row.mode === 'plan') return {allow: false, message: 'Not while you plan.'};
    if ([WEB_SEARCH, READ_DOCUMENT, STOCK_PICTURES].includes(tool) || (tool === CREATE_PICTURE && this.row.mode !== 'default') || (inside && !leavesSandbox(this.folder))
      || (server && (this.owner.o.store.settings().mcpTrust.includes(server) || await harmless()))) {
      return {allow: true, input};
    }
    if (!this.row.project && !server) {
      return {allow: false, message: 'This chat cannot change files or run commands. Say what you wanted to do, and that the user can start a chat in a project for it.'};
    }
    return null;
  }

  /** The engine wants to do something that needs approval */
  private async approve(request: Request): Promise<Approval> {
    const settled = await this.settled(request);
    if (settled) return settled;
    const {id, tool, input, signal, always: suggested} = request;
    const {sandbox} = this.owner;
    const i = this.parts.findIndex(p => p.id === id);
    const part = i >= 0 ? this.parts[i] : describe(tool, input, this.folder);
    const address = tool === 'WebFetch' ? String(input.url) : '';
    if (part.kind === 'look') part.kind = 'other';
    const {command} = part;
    if (command) part.command = visible(String(input.command)); // all of it: what was left out could be what matters
    if (part.kind === 'edit') part.diff = plannedDiff(tool, input, this.owner.o.structuredPatch);
    const outside = part.kind === 'edit' && !this.owns(input.file_path ?? input.notebook_path);
    part.state = 'ask';
    const kept = part.kind === 'edit' && this.grants?.scripts.includes(path.resolve(this.folder, String(input.file_path ?? input.notebook_path)));
    const always: Waiting['always'] | null = address ? {type: 'sites', show: [hostOf(address)]} : outside || kept || ['question', 'plan'].includes(part.kind!) || this.guard(input.command) ? null : suggested;
    const show: Waiting = {
      id: randomUUID(),
      part: i,
      kind: address ? 'page' : part.kind!,
      ...(address ? {address: visible(address)} : {}),
      ...(i < 0 ? {what: part} : {}), // of a subagent
      ...(part.kind === 'question' ? {questions: input.questions} : {}),
      ...(always ? {always: {type: always.type, show: always.show}} : {}),
      ...(outside || (sandbox && part.kind === 'run') ? {outside: true} : {})
    };
    const reply = await this.wait(show, signal);
    if (command) part.command = command;
    if (command && removes(String(input.command)) && (reply.allow || loses(String(input.command)))) this.keeps = !reply.allow;
    part.state = reply.allow ? 'run' : reply.stop ? 'stopped' : 'denied';
    if (!reply.allow && reply.reason) part.reason = clip(reply.reason, 1000);
    this.changed(i);
    this.tellState();
    if (!reply.allow) {
      return {
        allow: false,
        stop: reply.stop,
        message: reply.reason ? `The user did not allow this and says: ${reply.reason}` : 'The user did not allow this. Do not try to do it another way. Ask what to do instead, or go on without it.'
      };
    }
    if (reply.always && address) {
      const {store, tell} = this.owner.o;
      const {sites} = store.settings();
      tell({type: 'settings', settings: store.saveSettings({sites: [...new Set([...sites, hostOf(address)])]})});
    }
    const lasting = reply.always && always?.type === 'rules' && suggested?.type === 'rules' ? suggested.rules : null;
    if (lasting) this.memory.rules.push(...lasting);
    const mode = part.kind === 'plan' ? (reply.edits ? 'acceptEdits' : 'default') : reply.always && always?.type === 'edits' ? 'acceptEdits' : undefined;
    return {
      allow: true,
      input: part.kind === 'question' ? {...input, answers: reply.answers || {}}
        : sandbox && part.kind === 'run' ? {...input, dangerouslyDisableSandbox: true} : input,
      ...(lasting ? {rules: lasting} : {}),
      ...(mode ? {mode} : {})
    };
  }

  /** Shows a question to the person, and waits for the answer as long as it takes */
  private async wait(show: Waiting, signal: AbortSignal): Promise<Parameters<Asked['reply']>[0]> {
    while (this.asked) await this.asked.done; // one at a time
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve({allow: false, stop: true}), MAX_ASK_MS);
      const {promise: done, resolve: ended} = Promise.withResolvers<void>();
      this.asked = {show, done, reply: value => {
        clearTimeout(timer);
        this.asked = null;
        resolve(value);
        ended();
      }};
      signal.addEventListener('abort', () => this.asked?.show === show && this.asked.reply({allow: false, stop: true}), {once: true});
      if (this.stopped) this.asked.reply({allow: false, stop: true});
      this.changed(show.part);
      this.tellState();
    });
  }

  reply(body: Reply): void {
    if (!this.asked || this.asked.show.id !== body.ask) {
      throw new Refused(tr('เรื่องนี้ตอบไปแล้ว', 'This was answered already'));
    }
    const answers: Record<string, string> = {};
    for (const q of this.asked.show.questions || []) {
      const value = body.answers?.[q.question]?.trim();
      if (value) answers[q.question] = value.slice(0, 4000);
    }
    this.asked.reply({allow: body.allow, always: body.always, edits: body.edits, reason: body.reason?.trim(), answers});
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.stopped = true;
    this.asked?.reply({allow: false, stop: true});
    const {abort} = this;
    const late = setTimeout(() => abort.abort(), 5000);
    this.turn?.stop();
    await this.running;
    clearTimeout(late);
  }

  // ---- Going back -----------------------------------------------------------
  /** Forget a question and what follows it, here and in the session; an empty chat goes away */
  private forgetFrom(turn: string): void {
    const {store} = this.owner.o;
    const {id} = this.row;
    this.goBackTo(turn);
    store.takeBack(id, turn);
    store.saveMemory(id, this.memory);
    if (!store.messages(id).length) void this.owner.remove(id);
  }

  private get questions(): Message[] {
    return this.owner.o.store.messages(this.row.id).filter(m => m.role === 'user');
  }

  /** What engines did in this chat, the oldest first */
  private get worked(): Past[] {
    const {memory} = this;
    const {engine, session, leaf, past} = memory;
    if (!session) return past;
    memory.first ||= this.questions.findLast(m => !m.after)?.turn || ''; // before there were two engines nobody wrote it down
    return [...past, {engine: engine || 'claude', session, first: memory.first, leaf}];
  }

  /** The memory as it was before a question */
  private goBackTo(turn: string): void {
    const {memory, questions} = this;
    const nth = (wanted: string): number => questions.findIndex(m => m.turn === wanted);
    const at = nth(turn);
    const {worked} = this;
    const past = worked.filter(p => nth(p.first) < at);
    if (past.length && memory.first !== turn && !worked.some(p => p.first === turn)) { // in the middle of what one did
      const last = past.at(-1)!;
      last.leaf = questions[at].after || '';
      if (!last.leaf) past.pop();
    }
    for (const p of worked) if (!past.includes(p)) this.engineOf(p).forget?.(p.session);
    Object.assign(memory, {past, session: '', first: '', leaf: '', at: ''});
    this.goOn();
  }

  /** The engine that did the latest work here goes on with what it knows; another one reads what was said */
  private goOn(): void {
    const {memory} = this;
    const last = memory.past.at(-1);
    if (!memory.session && last?.engine === (memory.engine || 'claude')) Object.assign(memory, last, {at: last.leaf, past: memory.past.slice(0, -1)});
  }

  forgetAll(): void {
    for (const p of this.worked) this.engineOf(p).forget?.(p.session);
  }

  /** From the next question on another engine does the work */
  use(engine: EngineName): ChatRow {
    if (this.running) throw new Refused(tr('แชตนี้ยังทำงานอยู่', 'This chat is still working'));
    if (!Object.hasOwn(this.owner.o.engines, engine)) throw new Refused('Not allowed');
    const {memory} = this;
    if (engine !== (memory.engine || (memory.session ? 'claude' : ''))) { // '': no engine has worked here yet
      Object.assign(memory, {past: this.worked, engine, session: '', first: '', leaf: '', at: ''});
      this.goOn();
      this.save();
    }
    return this.shown;
  }

  /** Ask the last question again. In a project it goes on from what was done, elsewhere the last answer never was */
  retry({model, mode}: {model: string; mode: Mode}): ChatRow {
    if (this.running) throw new Refused(tr('แชตนี้ยังทำงานอยู่', 'This chat is still working'));
    const {store} = this.owner.o;
    const question = store.messages(this.row.id).findLast(m => m.role === 'user');
    if (!question) throw new Refused(tr('ไม่มีคำถามให้ลองใหม่', 'There is no question to try again'));
    const turn = randomUUID();
    if (!this.row.project) this.goBackTo(question.turn);
    else if (this.memory.first === question.turn) this.memory.first = turn;
    store.takeBack(this.row.id, question.turn);
    return this.start({turn, text: question.text || '', files: question.files || [], model, mode});
  }

  /**
   * Put the files back to what they were before a question, and forget what was
   * said from there on. dry: only tell which files that would change.
   */
  async rewind({turn, dry}: {turn: string; dry: boolean}): Promise<{files: string[]; skipped: number}> {
    if (this.running) throw new Refused(tr('แชตนี้ยังทำงานอยู่', 'This chat is still working'));
    if (!this.owner.o.store.messages(this.row.id).some(m => m.turn === turn)) throw new Refused(tr('ไม่พบข้อความนี้แล้ว', 'This message is gone'));
    const files = new Set<string>();
    let skipped = 0;
    if (this.row.project) {
      const turns = this.questions.map(m => m.turn);
      const at = turns.indexOf(turn);
      for (const p of this.worked.toReversed()) { // the latest changes go back first
        const from = turns.indexOf(p.first);
        const engine = this.engineOf(p);
        await engine.ready();
        const back = await engine.rewind({...this.owner.job(this, 'none', {}, NO_GUIDANCE), session: p.session}, from > at ? p.first : turn, dry);
        if (!back.ok) throw new Refused(back.error || tr('คืนไฟล์ไม่สำเร็จ', 'The files could not go back'));
        back.files.forEach(f => files.add(f));
        skipped += back.skipped;
        if (from <= at) break;
      }
    }
    if (!dry) this.forgetFrom(turn);
    return {files: [...files].map(f => path.relative(this.folder, f)), skipped};
  }
}

const endPart = (part: Part): void => {
  if (part.state === 'run' || part.state === 'ask') part.state = 'stopped';
};

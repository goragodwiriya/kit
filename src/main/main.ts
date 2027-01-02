/** The program: one window, and the engine behind it */
import fs from 'node:fs';
import path from 'node:path';
import {execFile, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {BrowserWindow, Menu, Notification, app, dialog, ipcMain, nativeImage, nativeTheme, net, protocol, safeStorage, shell} from 'electron';
import {structuredPatch} from 'diff';
import type {About, Action, Actions, Attachment, News, State} from '../shared/types.ts';
import {Backups} from './backup.ts';
import {Browser} from './browser.ts';
import {ClaudeCode} from './claude.ts';
import {MAX_PICTURES, convert, hasOffice, isDocument, onPath, pictureType, readDocument, readText} from './documents.ts';
import {draw, drawers} from './drawing.ts';
import {Git} from './git.ts';
import {Chats} from './engine/chats.ts';
import {ClaudeEngine} from './engine/claude/engine.ts';
import {KitEngine} from './engine/kit/engine.ts';
import {clip} from './engine/parts.ts';
import {keepFile, sweepFiles} from './engine/pictures.ts';
import {Refused, look, resolve} from './engine/projects.ts';
import {Logins} from './engine/logins.ts';
import {Servers} from './engine/servers.ts';
import {pdfText} from './pdftext.ts';
import {PROVIDER_IDS, Providers} from './providers.ts';
import {Relay, costs} from './relay.ts';
import {Secrets} from './secrets.ts';
import {Store} from './store.ts';
import {Terminals} from './terminals.ts';
import {webSearch} from './websearch.ts';
import {Workspace} from './workspace.ts';
import {language, languageOf, many, speak, spoken, tr, type Language} from '../shared/words.ts';

const MAX_TEXT = 300_000;
const MAX_IMAGE = 5_000_000;
const MAX_DOCUMENT = 100_000_000;
const TEXT = ';charset=utf-8';
/** More than this a model does not see, and some refuse it */
const MAX_SEEN = 1568;
const MAX_SENT = 3_500_000;
const KINDS: Record<string, string> = {html: 'text/html' + TEXT, js: 'text/javascript' + TEXT, css: 'text/css' + TEXT, svg: 'image/svg+xml' + TEXT, png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', txt: 'text/plain' + TEXT, wasm: 'application/wasm'};
/** wasm: decoders for pictures in PDF files */
const PAGE_CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-src preview:; base-uri 'none'; form-action 'none'";
/** A page written by a model: libraries may load from https; nothing it does reaches this program or another server */
const PREVIEW_CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob: https:; style-src 'unsafe-inline' data: https:; img-src preview: data: blob: https:; "
  + "font-src data: https:; media-src data: blob: https:; worker-src blob: data:; form-action 'none'";
/** What is made into a PDF: nothing in it runs or loads */
const PRINT_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";

const WINDOWS = process.platform === 'win32';
const root = app.getAppPath();
const home = process.env.KIT_HOME || app.getPath('userData');
app.setPath('userData', home);
fs.mkdirSync(home, {recursive: true, mode: 0o700});
protocol.registerSchemesAsPrivileged([{scheme: 'app', privileges: {standard: true, secure: true, supportFetchAPI: true}}, {scheme: 'preview', privileges: {standard: true, secure: true}}]);
if (!app.requestSingleInstanceLock()) app.exit();
if (WINDOWS) app.setAppUserModelId('io.github.goragodwiriya.kit'); // as in electron-builder.yml: notifications need it

let window: BrowserWindow | null = null;
const previews = new Map<string, {html: string; pictures: Record<string, string>}>();
let printing = '';
/** The folder that Kit was opened with, until the window asks for it */
let asked = '';
/** From the file manager: the program is started with a folder */
const folderOf = (args: string[]): string => {
  const folders = args.slice(1).filter(a => path.isAbsolute(a) && fs.statSync(a, {throwIfNoEntry: false})?.isDirectory());
  if (folders.length && path.resolve(folders[0]) === path.resolve(root)) folders.shift(); // the program itself
  return folders.at(-1) || '';
};

/** PATH as in the person's terminal: started from the desktop, a program does not have nvm or ~/.local/bin in it */
const shellPath = async (): Promise<string> => {
  if (WINDOWS) { // LibreOffice does not put itself there
    const office = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'LibreOffice\\program');
    return [process.env.PATH, fs.existsSync(office) ? office : ''].filter(Boolean).join(path.delimiter);
  }
  try {
    const {stdout} = await promisify(execFile)(process.env.SHELL || '/bin/bash', ['-ilc', 'printf "\\n<<%s>>" "$PATH"'], {timeout: 5000});
    return /<<(.+)>>/.exec(stdout)?.[1] || process.env.PATH!;
  } catch {
    return process.env.PATH!;
  }
};

/** A picture for a model, base64; null: it is small enough, or of a kind that cannot be made smaller here */
const smaller = (data: string): string | null => {
  const picture = nativeImage.createFromBuffer(Buffer.from(data, 'base64'));
  const {width, height} = picture.getSize();
  const part = MAX_SEEN / Math.max(width, height);
  if (picture.isEmpty() || (part >= 1 && data.length < MAX_SENT)) return null;
  const made = part < 1 ? picture.resize({width: Math.max(1, Math.round(width * part)), height: Math.max(1, Math.round(height * part)), quality: 'best'}) : picture;
  const png = made.toPNG().toString('base64');
  return png.length < MAX_SENT ? png : made.toJPEG(85).toString('base64');
};

/** Not every home has these folders */
const placeOf = (what: 'pictures' | 'documents' | 'downloads'): string => {
  try {
    return app.getPath(what);
  } catch {
    return app.getPath('home');
  }
};
/** The language of this computer */
const spokenHere = (): Language => languageOf(process.env.KIT_LANG ? [process.env.KIT_LANG] : app.getPreferredSystemLanguages());

const start = async (): Promise<void> => {
  speak(spokenHere()); // until the settings are open
  await Backups.restore(home);
  const store = new Store(path.join(home, 'kit.db'));
  const speakAsSet = (): void => speak(store.settings().language === 'system' ? spokenHere() : store.settings().language as Language);
  speakAsSet();
  fs.chmodSync(path.join(home, 'kit.db'), 0o600);
  const secrets = new Secrets(store);
  await secrets.load([...PROVIDER_IDS, ...Providers.ownIds(store), 'mcp', 'mcp-login']);
  const providers = new Providers(store, secrets, {openrouter: process.env.KIT_UPSTREAM, ollama: process.env.KIT_OLLAMA});
  const servers = new Servers(secrets, () => store.settings(), new Logins(secrets, url => openWeb(url)));
  const backups = new Backups(home, store, backup => tell({type: 'backup', backup}));
  /** What Kit itself pays for: searches and pictures */
  const mayPay = (): void => {
    if (store.spentUp) throw new Error(store.spentUp);
  };
  const relay = new Relay({route: model => providers.route(model), refuse: () => store.spentUp, spent: (tag, usd, model) => chats.spent(tag, usd, model), mcp: (name, request, response) => servers.pass(name, request, response)});
  await relay.start();
  const PATH = await shellPath();
  const browser = new Browser(root);
  const claude = new ClaudeCode({home, root, source: JSON.parse(fs.readFileSync(path.join(root, 'dist/claude.json'), 'utf8')), tell: state => tell({type: 'engine', engine: state}), fetch: (url, o) => net.fetch(url as string, o)});
  const chats = new Chats({
    home, store, relay, servers, structuredPatch, engines: {claude: new ClaudeEngine({home, program: claude}), kit: new KitEngine({home, shrink: smaller})}, tell: news => tell(news), path: PATH,
    about: id => ({window: 128000, images: true, tools: true, ...providers.model(id)}),
    search: () => {
      if (!secrets.get('openrouter')) return null;
      const {url, headers} = providers.route('');
      return async (text, spent, found) => {
        mayPay();
        return webSearch(text, {url, headers, spent, found});
      };
    },
    draw: () => {
      if (!secrets.get('openrouter')) return null;
      const {url, headers} = providers.route('');
      return async (wanted, model, spent) => {
        mayPay();
        return draw(wanted, {url, headers, model, spent});
      };
    },
    root, browser: () => browser.ready()
  });
  const git = new Git(PATH, file => shell.trashItem(file));
  const workspace = new Workspace(git);
  const terminals = new Terminals({PATH: path.join(root, 'bin') + path.delimiter + PATH, tell: news => tell(news)});
  let unsaved = 0;

  // ---- The window -----------------------------------------------------------
  const tell = (news: News): void => {
    if (!window || window.isDestroyed()) return;
    window.webContents.send('news', news);
    if (!window.isFocused() && Notification.isSupported() && store.settings().notify) notify(news);
  };
  const notify = (news: News): void => {
    const waits = news.type === 'chat' && news.chat.state === 'ask';
    if (!waits && news.type !== 'done') return;
    const chat = store.chat(waits ? news.chat.id : (news as {id: string}).id);
    if (!chat) return;
    const note = new Notification({title: waits ? tr('AI รอคำตอบจากคุณ', 'The AI waits for your answer') : news.type === 'done' && (news.error || news.message?.error) ? tr('ทำงานไม่สำเร็จ', 'It did not work') : tr('ทำเสร็จแล้ว', 'Done'), body: chat.title});
    note.on('click', () => {
      window?.show();
      window?.webContents.send('show', chat.id);
    });
    note.show();
  };

  const file = (name: string, folder: string, csp = PAGE_CSP): Response => {
    try {
      return new Response(new Uint8Array(fs.readFileSync(path.join(folder, path.basename(name)))), {headers: {'content-type': (KINDS[name.split('.').pop()!] || 'application/octet-stream'), 'content-security-policy': csp}});
    } catch {
      return new Response('', {status: 404});
    }
  };
  protocol.handle('app', request => {
    const {pathname} = new URL(request.url);
    if (pathname === '/print') return new Response(printing, {headers: {'content-type': KINDS.html, 'content-security-policy': PRINT_CSP}});
    if (pathname === '/') return new Response(spoken(fs.readFileSync(path.join(root, 'dist/ui/index.html'), 'utf8')), {headers: {'content-type': KINDS.html, 'content-security-policy': PAGE_CSP}});
    return pathname.startsWith('/files/') ? file(pathname, path.join(home, 'files')) : file(pathname, path.join(root, 'dist/ui'));
  });
  protocol.handle('preview', request => {
    const {hostname, pathname} = new URL(request.url);
    const {html, pictures} = previews.get(hostname) || {};
    if (html && pathname !== '/') { // a picture that the page names: of those that come with Kit, or of its chat
      const name = path.basename(decodeURIComponent(pathname));
      const own = file(name, path.join(root, 'pictures/images'));
      return own.ok || !Object.hasOwn(pictures!, name) ? own : file(pictures![name], path.join(home, 'files'));
    }
    return new Response(html ?? '', {status: html === undefined ? 404 : 200, headers: {'content-type': 'text/html;charset=utf-8', 'content-security-policy': PREVIEW_CSP, 'referrer-policy': 'no-referrer'}});
  });

  /** Hidden until Alt is pressed; its keys always work */
  const drawMenu = (): void => Menu.setApplicationMenu(Menu.buildFromTemplate([
    {label: tr('แก้ไข', 'Edit'), submenu: [{role: 'undo', label: tr('เลิกทำ', 'Undo')}, {role: 'redo', label: tr('ทำซ้ำ', 'Redo')}, {type: 'separator'}, {role: 'cut', label: tr('ตัด', 'Cut')}, {role: 'copy', label: tr('คัดลอก', 'Copy')}, {role: 'paste', label: tr('วาง', 'Paste')}, {role: 'selectAll', label: tr('เลือกทั้งหมด', 'Select all')}]},
    {label: tr('มุมมอง', 'View'), submenu: [{role: 'resetZoom', label: tr('ขนาดปกติ', 'Normal size')}, {role: 'zoomIn', label: tr('ขยาย', 'Larger'), accelerator: 'CmdOrCtrl+='}, {role: 'zoomOut', label: tr('ย่อ', 'Smaller')}, {role: 'togglefullscreen', label: tr('เต็มจอ', 'Full screen')}, {type: 'separator'}, {role: 'toggleDevTools', label: tr('เครื่องมือนักพัฒนา', 'Developer tools')}]},
    {label: tr('โปรแกรม', 'Program'), submenu: [{role: 'quit', label: tr('ออก', 'Quit')}]}
  ]));
  const openWeb = (url: string): void => {
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
  };
  const open = (): void => {
    const bounds = JSON.parse(store.get('window') || '{}');
    const made = new BrowserWindow({
      width: 1240, height: 820, ...bounds, minWidth: 480, minHeight: 420, title: 'Kit', icon: path.join(root, 'assets/icon.png'), autoHideMenuBar: true, show: false,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#0f1b20' : '#ffffff',
      webPreferences: {preload: path.join(root, 'dist/preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false}
    });
    window = made;
    made.once('ready-to-show', () => {
      if (bounds.maximized) made.maximize();
      made.show();
    });
    made.on('close', event => {
      const leftNames = (): string => chats.left.shown.map(l => clip(l.command.replace(/\s+/g, ' '), 60)).join(', ');
      store.set('window', JSON.stringify({...made.getNormalBounds(), maximized: made.isMaximized()}));
      const lost = [
        chats.running.length ? tr(`AI ยังทำงานอยู่ ${chats.running.length} แชต งานจะหยุดกลางทาง เปิดมาแล้วสั่งให้ทำต่อได้`, `The AI is still working in ${many(chats.running.length, 'chat')}. The work stops halfway; you can tell it to go on later`) : '',
        unsaved ? tr(`มีไฟล์ที่แก้แล้วยังไม่ได้บันทึก ${unsaved} ไฟล์ การแก้จะหาย`, `${many(unsaved, 'edited file')} not saved: the changes are lost`) : '',
        terminals.running.length ? tr(`เทอร์มินัลยังรันอยู่: ${terminals.running.join(', ')}`, `Still running in the terminal: ${terminals.running.join(', ')}`) : '',
        chats.left.shown.length ? tr(`โปรแกรมที่ AI เปิดทิ้งไว้จะรันต่อหลังปิด Kit: ${leftNames()} เปิด Kit อีกครั้งเพื่อปิดโปรแกรมได้`, `What the AI has left running goes on when Kit is closed: ${leftNames()}. Open Kit again to end it`) : ''
      ].filter(Boolean);
      if (lost.length && dialog.showMessageBoxSync(made, {type: 'question', message: tr('ปิด Kit เลยไหม', 'Close Kit?'), detail: lost.join('\n'), buttons: [tr('ยังไม่ปิด', 'Stay'), tr('ปิดเลย', 'Close')], defaultId: 0, cancelId: 0}) === 0) {
        event.preventDefault();
        backups.forget();
      }
    });
    made.on('closed', () => {
      window = null;
    });
    const {webContents} = made;
    webContents.setWindowOpenHandler(({url}) => {
      openWeb(url);
      return {action: 'deny'};
    });
    webContents.on('will-frame-navigate', event => {
      if (event.isMainFrame || !event.url.startsWith('preview:')) event.preventDefault();
    });
    webContents.on('context-menu', (_, at) => {
      const items: Electron.MenuItemConstructorOptions[] = [
        ...(at.linkURL ? [{label: tr('คัดลอกลิงก์', 'Copy the link'), click: () => webContents.executeJavaScript(`navigator.clipboard.writeText(${JSON.stringify(at.linkURL)})`)}] : []),
        ...(at.isEditable ? [{role: 'cut' as const, label: tr('ตัด', 'Cut')}] : []),
        ...(at.selectionText || at.isEditable ? [{role: 'copy' as const, label: tr('คัดลอก', 'Copy')}] : []),
        ...(at.isEditable ? [{role: 'paste' as const, label: tr('วาง', 'Paste')}] : []),
        ...(at.isEditable || at.selectionText ? [{role: 'selectAll' as const, label: tr('เลือกทั้งหมด', 'Select all')}] : [])
      ];
      if (items.length) Menu.buildFromTemplate(items).popup({window: made});
    });
    void made.loadURL('app://kit/');
  };

  // ---- What the window can ask for ------------------------------------------
  const keep = (title: string, data: Buffer, kind: string): Attachment => {
    return {name: keepFile(home, data, kind), title: title.slice(0, 200), kind: kind === 'txt' ? 'text' : 'image'};
  };
  const attach = async (title: string, data: Buffer, pictures: boolean): Promise<Actions['attach'][1]> => {
    const type = pictureType(data);
    if (type) {
      if (data.length > MAX_IMAGE) throw new Refused(tr(`${title}: รูปใหญ่เกินไป (ไม่เกิน 5 MB)`, `${title}: this picture is too large (5 MB at most)`));
      return {files: [keep(title, data, type)], note: ''};
    }
    if (isDocument(title)) {
      if (data.length > MAX_DOCUMENT) throw new Refused(tr(`${title}: ไฟล์ใหญ่เกินไป (ไม่เกิน 100 MB)`, `${title}: this file is too large (100 MB at most)`));
      const document = await readDocument(title, data, PATH).catch((e: Error) => {
        throw new Refused(`${title}: ${e.message}`);
      });
      const shown = pictures ? document.pictures.slice(0, MAX_PICTURES) : [];
      const left = [document.left, !pictures && document.pictures.length ? tr(`รูปในไฟล์ ${document.pictures.length} รูป เพราะโมเดลที่เลือกดูรูปไม่ได้`, `${many(document.pictures.length, 'picture')} in the file, because the chosen model cannot see pictures`) : ''].filter(Boolean).join(' · ');
      if (!document.text.trim() && !shown.length) throw new Refused(tr(`${title}: ไม่มีข้อความในไฟล์นี้`, `${title}: there is no text in this file`));
      return {
        files: [keep(title, Buffer.from(document.text + (left ? `\n${tr(`[ไม่ได้แนบ: ${left}]`, `[Left out: ${left}]`)}\n` : '')), 'txt'), ...shown.map(p => keep(`${title} ${p.name}`, p.data, p.type))],
        note: left && tr(`${title}: ไม่ได้แนบ ${left}`, `${title}: left out: ${left}`)
      };
    }
    if (data.length > MAX_TEXT) throw new Refused(tr(`${title}: ไฟล์ข้อความยาวเกินไป (ไม่เกิน 300 KB) ถ้าไฟล์อยู่ในเครื่องนี้ บอกที่อยู่ของไฟล์ให้ AI อ่านทีละส่วนได้`, `${title}: this text file is too long (300 KB at most). If it is on this computer, tell the AI where, and it can read it in parts`));
    const text = readText(data);
    if (text === null) throw new Refused(tr(`${title}: อ่านไฟล์ชนิดนี้ไม่ได้ แนบได้ทั้งรูปภาพ PDF Word Excel PowerPoint และไฟล์ข้อความ`, `${title}: this kind of file cannot be read. You can attach pictures, PDF, Word, Excel, PowerPoint and text files`));
    return {files: [keep(title, Buffer.from(text), 'txt')], note: ''};
  };

  /** An answer or a chat as a file: the kind follows the name that the person gives it */
  const save = async ({name, markdown, html}: Actions['save'][0]): Promise<string | null> => {
    const office = hasOffice(PATH);
    const kinds = [{name: 'PDF', extensions: ['pdf']}, ...(office ? [{name: 'Word', extensions: ['docx']}] : []), {name: 'Markdown', extensions: ['md']}];
    const {canceled, filePath} = await dialog.showSaveDialog(window!, {
      title: tr(`บันทึกเป็น ${kinds.map(k => k.name).join(', ')}`, `Save as ${kinds.map(k => k.name).join(', ')}`), filters: kinds,
      defaultPath: path.join(store.get('saved') || placeOf('documents'), name.replace(/[/\\:*?"<>|\0-\x1f]+/g, ' ').trim().slice(0, 80) + '.pdf')
    });
    if (canceled || !filePath) return null;
    const kind = path.extname(filePath).toLowerCase();
    if (kind !== '.md' && kind !== '.pdf' && !(kind === '.docx' && office)) throw new Refused(tr(`ลงท้ายชื่อไฟล์ด้วย ${kinds.map(k => '.' + k.extensions[0]).join(' ')}`, `End the file name with ${kinds.map(k => '.' + k.extensions[0]).join(' ')}`));
    let data: Buffer | string = markdown.replace(/\]\(files\/(?=[0-9a-f]{32}\.)/g, () => `](${path.join(home, 'files')}/`);
    if (kind !== '.md') {
      const css = fs.readFileSync(path.join(root, 'dist/ui/print.css'), 'utf8');
      const page = `<!DOCTYPE html><html lang="${language()}"><head><meta charset="utf-8"><title>${path.basename(filePath, kind).replace(/[&<>]/g, ' ')}</title><style>${css}</style></head><body>${html}</body></html>`
        .replace(/src="files\/([\w.]+)"/g, (_, f: string) => `src="data:${KINDS[f.split('.').pop()!]};base64,${fs.readFileSync(path.join(home, 'files', path.basename(f))).toString('base64')}"`);
      data = kind === '.docx' ? await convert(page, 'html', 'docx:MS Word 2007 XML', PATH, ['--writer', '--infilter=HTML (StarWriter)']) : await print(page);
    }
    fs.writeFileSync(filePath, data);
    store.set('saved', path.dirname(filePath));
    return filePath;
  };
  const print = async (page: string): Promise<Buffer> => {
    printing = page;
    const hidden = new BrowserWindow({show: false, webPreferences: {sandbox: true, contextIsolation: true, javascript: false}});
    try {
      await hidden.loadURL('app://kit/print');
      return await hidden.webContents.printToPDF({pageSize: 'A4', printBackground: true, generateTaggedPDF: true, margins: {top: 0.7, bottom: 0.7, left: 0.7, right: 0.7}});
    } finally {
      hidden.destroy();
      printing = '';
    }
  };
  const about = async (): Promise<About> => {
    const instructions = path.join(app.getPath('home'), '.claude', 'CLAUDE.md');
    return {
      version: app.getVersion(), home, instructions: fs.existsSync(instructions) ? instructions : '', sandbox: chats.sandbox, office: hasOffice(PATH), browser: browser.there,
      poppler: onPath('pdftotext', PATH), keyring: await safeStorage.isAsyncEncryptionAvailable()
    };
  };
  const projectAt = (folder: string): string => {
    if (!chats.projects.find(folder)?.exists) throw new Refused(tr('ไม่พบโฟลเดอร์ของโปรเจ็คนี้ หรือไม่ได้อยู่ในรายการแล้ว', 'The folder of this project is gone, or it is no longer on the list'));
    return folder;
  };

  /** @throws when the model cannot be asked now */
  const ready = (model: string): void => {
    if (costs(providers.route(model)) && store.spentUp) throw new Refused(store.spentUp);
  };

  const actions: {[A in Action]: (body: Actions[A][0]) => Actions[A][1] | Promise<Actions[A][1]>} = {
    state: (): State => ({ready: providers.ready(store.settings().model), settings: store.settings(), projects: chats.projects.list(), chats: chats.list(), spent: store.spent(), sandbox: chats.sandbox, backup: backups.state, engine: claude.state, left: chats.left.shown, platform: process.platform}),
    open: ({id}) => chats.open(id),
    send: body => {
      ready(body.model);
      return chats.send(body);
    },
    say: ({id, text, files}) => chats.get(id).say(text, files),
    retry: ({id, ...body}) => {
      ready(body.model);
      return chats.get(id).retry(body);
    },
    answer: ({id, ...reply}) => (chats.get(id).reply(reply), null),
    stop: async ({id}) => (await chats.get(id).stop(), null),
    endLeft: async ({id}) => (await chats.left.end(id), null),
    rewind: ({id, ...body}) => chats.get(id).rewind(body),
    rename: ({id, title}) => chats.rename(id, title),
    useEngine: ({id, engine}) => chats.get(id).use(engine),
    remove: async ({id}) => (await chats.remove(id), null),
    search: ({text}) => store.search(text),
    askedFolder: () => {
      const folder = asked;
      asked = '';
      return folder;
    },
    pickFolder: async ({from, folder: given}) => {
      const {canceled, filePaths} = given ? {canceled: false, filePaths: [given]} : await dialog.showOpenDialog(window!, {title: tr('เลือกโฟลเดอร์ของโปรเจ็ค', 'Choose the folder of the project'), defaultPath: from || store.get('folder') || undefined, properties: ['openDirectory', 'createDirectory']});
      if (canceled) return null;
      const folder = resolve(filePaths[0]);
      store.set('folder', path.dirname(folder));
      return {path: folder, name: path.basename(folder), ...look(folder), refused: chats.projects.refusal(folder), known: chats.projects.find(folder)?.name || ''};
    },
    saveProject: body => chats.projects.save(body),
    removeProject: async ({path: folder}) => {
      if (terminals.busy(folder)) throw new Refused(tr(`เทอร์มินัลของโปรเจ็คนี้ยังรัน ${terminals.busy(folder)} อยู่`, `${terminals.busy(folder)} still runs in the terminal of this project`));
      await chats.removeProject(folder);
      terminals.end(folder);
      return null;
    },
    settings: change => {
      if (change.limit !== undefined && !(change.limit >= 0 && change.limit <= 100_000)) throw new Refused(tr('วงเงินต้องเป็นตัวเลขตั้งแต่ 0', 'The limit has to be a number from 0'));
      const wrong = [...change.hosts || [], ...change.sites || []].find(h => !/^(\*\.)?[a-z\d-]+(\.[a-z\d-]+)+$/i.test(h));
      if (wrong) throw new Refused(tr(`“${wrong}” ไม่ใช่ชื่อเว็บ เขียนแบบ example.com หรือ *.example.com`, `“${wrong}” is not a website. Write it like example.com or *.example.com`));
      const settings = store.saveSettings(change);
      if (change.engine === 'claude') void claude.ready().catch(() => {}); // the window tells it
      nativeTheme.themeSource = settings.theme;
      const before = language();
      speakAsSet();
      if (language() !== before) {
        drawMenu();
        unsaved = 0; // the window has asked about them
        terminals.again();
        setTimeout(() => window?.webContents.reload()); // after this answer
      }
      return settings;
    },
    providers: async () => ({credit: await providers.credit(), list: providers.list()}),
    saveProvider: body => providers.save(body),
    removeProvider: async ({id}) => (await providers.remove(id), null),
    models: ({refresh}) => providers.models(refresh),
    servers: () => servers.list(),
    saveServer: async body => (await servers.save(body), null),
    removeServer: async ({name}) => (await servers.remove(name), null),
    checkServers: () => chats.checkServers(),
    loginServer: async ({name, client}) => {
      const hand = await servers.login(name, client);
      if (!hand) window?.show(); // the browser is before it now
      return hand;
    },
    cancelLogin: () => (servers.logins.cancel(), null),
    logoutServer: async ({name}) => (await servers.logins.logout(name), null),
    costs: () => store.costs(),
    about,
    backup: () => backups.state,
    chooseBackup: async ({off}) => {
      const {canceled, filePaths} = off ? {canceled: false, filePaths: ['']} : await dialog.showOpenDialog(window!, {title: tr('เลือกที่เก็บข้อมูลสำรอง ควรเป็นอีกดิสก์', 'Choose where the backup goes, best on another disk'), properties: ['openDirectory', 'createDirectory']});
      if (canceled) return null;
      backups.choose(filePaths[0]);
      if (!off) await backups.make();
      return backups.state;
    },
    makeBackup: async () => (await backups.make(), backups.state),
    restoreBackup: async () => {
      const {folder} = backups.state;
      const {canceled, filePaths} = await dialog.showOpenDialog(window!, {title: tr('เลือกข้อมูลสำรองที่จะกลับไปใช้', 'Choose the backup to go back to'), defaultPath: folder || undefined, filters: [{name: tr('ข้อมูลสำรองของ Kit', 'Backup of Kit'), extensions: ['db']}], properties: ['openFile']});
      if (canceled) return null;
      backups.order(filePaths[0]);
      app.relaunch();
      app.quit();
      return null;
    },
    getEngine: async () => (await claude.ready(), null),
    getBrowser: async () => (await browser.ready(), null),
    drawers,
    savePicture: async ({name, title}) => {
      const from = path.join(home, 'files', path.basename(name));
      const kind = path.extname(from);
      const {canceled, filePath} = await dialog.showSaveDialog(window!, {title: tr('บันทึกรูป', 'Save the picture'), defaultPath: path.join(store.get('saved') || placeOf('pictures'), (title.replace(/\.\w{2,5}$/, '').replace(/[/\\:*?"<>|\0-\x1f]+/g, ' ').trim().slice(0, 80) || tr('รูป', 'Picture')) + kind)});
      if (canceled || !filePath) return null;
      const to = path.extname(filePath) ? filePath : filePath + kind;
      fs.copyFileSync(from, to);
      store.set('saved', path.dirname(to));
      return to;
    },
    attach: ({title, data, pictures}) => attach(title, Buffer.from(data), pictures),
    save,
    pdfText: ({data}) => pdfText(data, PATH),
    openPath: ({path: wanted, how}) => {
      if (!fs.existsSync(wanted)) throw new Refused(tr('ไม่พบไฟล์นี้แล้ว', 'This file is gone'));
      const folder = fs.statSync(wanted).isDirectory() ? wanted : path.dirname(wanted);
      if (how === 'folder') {
        void shell.openPath(folder);
      } else {
        if (WINDOWS && onPath('code.cmd', chats.o.path!)) { // a program can only start real programs there
          void shell.openExternal('vscode://file/' + encodeURI(wanted.replaceAll('\\', '/')));
          return null;
        }
        spawn('code', folder === wanted ? [wanted] : ['-g', wanted], {env: {...process.env, PATH: chats.o.path}, stdio: 'ignore', detached: true})
          .on('error', () => shell.openPath(folder)).unref();
      }
      return null;
    },
    preview: ({html, pictures}) => {
      const id = createHash('sha256').update(JSON.stringify([html, pictures])).digest('hex').slice(0, 32);
      previews.delete(id);
      previews.set(id, {html, pictures});
      if (previews.size > 20) previews.delete(previews.keys().next().value!);
      return `preview://${id}/`;
    },
    folder: ({project, folder}) => workspace.list(projectAt(project), folder),
    findFiles: ({project, text}) => workspace.find(projectAt(project), text),
    readFile: ({project, file}) => workspace.read(projectAt(project), file),
    writeFile: ({project, file, text, seen}) => workspace.write(projectAt(project), file, text, seen),
    unsaved: ({count}) => {
      unsaved = count;
      return null;
    },
    git: ({project}) => git.state(projectAt(project)),
    gitDiff: ({project, ...what}) => git.diff(projectAt(project), what),
    commit: ({project, files, message}) => git.commit(projectAt(project), files, message),
    branches: ({project}) => git.branches(projectAt(project)),
    gitWork: ({project, work}) => git.work(projectAt(project), work),
    gitStop: ({project}) => (git.stop(project), null),
    terminal: ({project, cols, rows}) => (terminals.open(projectAt(project), cols, rows), null),
    type: ({project, data}) => (terminals.type(project, data), null),
    shown: ({project, count}) => (terminals.shown(project, count), null)
  };
  ipcMain.handle('call', async (event, action: Action, body: any) => {
    if (event.senderFrame !== window?.webContents.mainFrame || !Object.hasOwn(actions, action)) return {error: 'Not allowed'};
    try {
      return {value: await (actions[action] as (body: unknown) => unknown)(body)};
    } catch (e) {
      if (!(e instanceof Refused)) console.error(action, e);
      return {error: (e as Error).message};
    }
  });

  nativeTheme.themeSource = store.settings().theme;
  drawMenu();
  asked = folderOf(process.argv);
  open();

  if (store.settings().engine === 'claude') void claude.ready().catch(() => {}); // the window tells it
  backups.start();
  const sweeping = setTimeout(() => sweepFiles(home, store.files()), 10000);

  app.on('second-instance', (_, args) => {
    asked = folderOf(args) || asked;
    if (asked) window?.webContents.send('folder');
    if (window?.isMinimized()) window.restore();
    window?.show();
  });
  let state: 'open' | 'closing' | 'closed' = 'open';
  app.on('before-quit', event => {
    if (state === 'closed') return;
    event.preventDefault();
    if (window) { // it asks first when something is still running; when it is gone, this comes again
      window.close();
    } else if (state === 'open') {
      state = 'closing';
      clearTimeout(sweeping);
      backups.stop();
      terminals.close();
      void chats.close().finally(() => {
        relay.close();
        store.close();
        state = 'closed';
        app.quit();
      });
    }
  });
};

app.on('window-all-closed', () => app.quit());
app.whenReady().then(start).catch(e => {
  console.error(e);
  dialog.showErrorBox(tr('Kit เปิดไม่ได้', 'Kit cannot start'), String(e?.message || e));
  app.exit(1);
});

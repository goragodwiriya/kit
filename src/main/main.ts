/** The program: one window, and the engine behind it */
import fs from 'node:fs';
import path from 'node:path';
import {execFile, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {BrowserWindow, Menu, Notification, app, dialog, ipcMain, nativeTheme, protocol, safeStorage, shell} from 'electron';
import {query} from '@anthropic-ai/claude-agent-sdk';
import {structuredPatch} from 'diff';
import type {Action, Actions, Attachment, News, State} from '../shared/types.ts';
import {Catalog} from './catalog.ts';
import {Chats} from './engine/chats.ts';
import {Refused, look, resolve} from './engine/projects.ts';
import {pdfText} from './pdftext.ts';
import {Relay} from './relay.ts';
import {Store} from './store.ts';
import {Terminals} from './terminals.ts';
import {Workspace} from './workspace.ts';

const MAX_TEXT = 300_000;
const MAX_IMAGE = 5_000_000;
const TEXT = ';charset=utf-8';
const KINDS: Record<string, string> = {html: 'text/html' + TEXT, js: 'text/javascript' + TEXT, css: 'text/css' + TEXT, svg: 'image/svg+xml' + TEXT, png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', txt: 'text/plain' + TEXT, wasm: 'application/wasm'};
/** wasm: decoders for pictures in PDF files */
const PAGE_CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-src preview:; base-uri 'none'; form-action 'none'";
/** A page written by a model: libraries may load from https; nothing it does reaches this program or another server */
const PREVIEW_CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob: https:; style-src 'unsafe-inline' data: https:; img-src data: blob: https:; "
  + "font-src data: https:; media-src data: blob: https:; worker-src blob: data:; form-action 'none'";

const root = app.getAppPath();
const home = process.env.KIT_HOME || app.getPath('userData');
const upstream = process.env.KIT_UPSTREAM || undefined;
app.setPath('userData', home);
fs.mkdirSync(home, {recursive: true, mode: 0o700});
protocol.registerSchemesAsPrivileged([{scheme: 'app', privileges: {standard: true, secure: true, supportFetchAPI: true}}, {scheme: 'preview', privileges: {standard: true, secure: true}}]);
if (!app.requestSingleInstanceLock()) app.exit();

let window: BrowserWindow | null = null;
const previews = new Map<string, string>();

/** PATH as in the person's terminal: started from the desktop, a program does not have nvm or ~/.local/bin in it */
const shellPath = async (): Promise<string> => {
  try {
    const {stdout} = await promisify(execFile)(process.env.SHELL || '/bin/bash', ['-ilc', 'printf "\\n<<%s>>" "$PATH"'], {timeout: 5000});
    return /<<(.+)>>/.exec(stdout)?.[1] || process.env.PATH!;
  } catch {
    return process.env.PATH!;
  }
};

const start = async (): Promise<void> => {
  const store = new Store(path.join(home, 'kit.db'));
  fs.chmodSync(path.join(home, 'kit.db'), 0o600);
  const catalog = new Catalog(store, upstream);

  // ---- The key: in the keyring of the desktop, where there is one -----------
  const saveKey = async (value: string): Promise<void> => {
    const safe = value && await safeStorage.isAsyncEncryptionAvailable();
    store.set('key', safe ? 'safe:' + (await safeStorage.encryptStringAsync(value)).toString('base64') : value && 'plain:' + value);
  };
  const loadKey = async (): Promise<string> => {
    const kept = store.get('key');
    if (kept.startsWith('safe:')) {
      const {result, shouldReEncrypt} = await safeStorage.decryptStringAsync(Buffer.from(kept.slice(5), 'base64'));
      if (shouldReEncrypt) await saveKey(result);
      return result;
    }
    const value = kept.replace(/^plain:/, '');
    if (value) await saveKey(value); // there may be a keyring now
    return value;
  };
  let key = await loadKey().catch(() => ''); // another keyring: the person has to give it again
  const checkKey = async (value: string): Promise<void> => {
    const answer = await fetch((upstream || 'https://openrouter.ai/api') + '/v1/key', {headers: {authorization: `Bearer ${value}`}, signal: AbortSignal.timeout(15000)}).catch(() => {
      throw new Refused('ต่อ OpenRouter ไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองใหม่');
    });
    if (answer.status === 401 || answer.status === 403) throw new Refused('OpenRouter ไม่รับคีย์นี้ ตรวจว่าคัดลอกมาครบ');
  };

  const relay = new Relay({key: () => key, spent: (tag, usd) => chats.spent(tag, usd), upstream});
  await relay.start();
  const PATH = await shellPath();
  const chats = new Chats({home, store, relay, query, structuredPatch, tell: news => tell(news), windowOf: id => catalog.windowOf(id), path: PATH});
  const workspace = new Workspace(PATH);
  const terminals = new Terminals({PATH, tell: news => tell(news)});
  let unsaved = 0;

  // ---- The window -----------------------------------------------------------
  const tell = (news: News): void => {
    if (!window || window.isDestroyed()) return;
    window.webContents.send('news', news);
    if (!window.isFocused() && Notification.isSupported()) notify(news);
  };
  const notify = (news: News): void => {
    const waits = news.type === 'chat' && news.chat.state === 'ask';
    if (!waits && news.type !== 'done') return;
    const chat = store.chat(waits ? news.chat.id : (news as {id: string}).id);
    if (!chat) return;
    const note = new Notification({title: waits ? 'AI รอคำตอบจากคุณ' : news.type === 'done' && (news.error || news.message?.error) ? 'ทำงานไม่สำเร็จ' : 'ทำเสร็จแล้ว', body: chat.title});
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
    return pathname.startsWith('/files/') ? file(pathname, path.join(home, 'files')) : file(pathname === '/' ? 'index.html' : pathname, path.join(root, 'dist/ui'));
  });
  protocol.handle('preview', request => {
    const html = previews.get(new URL(request.url).hostname);
    return new Response(html ?? '', {status: html === undefined ? 404 : 200, headers: {'content-type': 'text/html;charset=utf-8', 'content-security-policy': PREVIEW_CSP, 'referrer-policy': 'no-referrer'}});
  });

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
      store.set('window', JSON.stringify({...made.getNormalBounds(), maximized: made.isMaximized()}));
      const lost = [
        chats.running.length ? `AI ยังทำงานอยู่ ${chats.running.length} แชต งานจะหยุดกลางทาง เปิดมาแล้วสั่งให้ทำต่อได้` : '',
        unsaved ? `มีไฟล์ที่แก้แล้วยังไม่ได้บันทึก ${unsaved} ไฟล์ การแก้จะหาย` : '',
        terminals.running.length ? `เทอร์มินัลยังรันอยู่: ${terminals.running.join(', ')}` : ''
      ].filter(Boolean);
      if (lost.length && dialog.showMessageBoxSync(made, {type: 'question', message: 'ปิด Kit เลยไหม', detail: lost.join('\n'), buttons: ['ยังไม่ปิด', 'ปิดเลย'], defaultId: 0, cancelId: 0}) === 0) event.preventDefault();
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
        ...(at.linkURL ? [{label: 'คัดลอกลิงก์', click: () => webContents.executeJavaScript(`navigator.clipboard.writeText(${JSON.stringify(at.linkURL)})`)}] : []),
        ...(at.isEditable ? [{role: 'cut' as const, label: 'ตัด'}] : []),
        ...(at.selectionText || at.isEditable ? [{role: 'copy' as const, label: 'คัดลอก'}] : []),
        ...(at.isEditable ? [{role: 'paste' as const, label: 'วาง'}] : []),
        ...(at.isEditable || at.selectionText ? [{role: 'selectAll' as const, label: 'เลือกทั้งหมด'}] : [])
      ];
      if (items.length) Menu.buildFromTemplate(items).popup({window: made});
    });
    void made.loadURL('app://kit/');
  };

  // ---- What the window can ask for ------------------------------------------
  const image = (data: Buffer): string => {
    const head = data.subarray(0, 12);
    return head.subarray(0, 4).toString('hex') === '89504e47' ? 'png' : head.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'jpg'
      : head.subarray(0, 4).toString() === 'GIF8' ? 'gif' : head.subarray(0, 4).toString() === 'RIFF' && head.subarray(8).toString() === 'WEBP' ? 'webp' : '';
  };
  const attach = (title: string, data: Buffer): Attachment => {
    const type = image(data);
    if (data.length > (type ? MAX_IMAGE : MAX_TEXT)) throw new Refused(`${title}: ไฟล์ใหญ่เกินไป (รูปไม่เกิน 5 MB ข้อความไม่เกิน 300 KB)`);
    if (!type) {
      try {
        if (new TextDecoder('utf-8', {fatal: true}).decode(data).includes('\0')) throw new Error();
      } catch {
        throw new Refused(`${title}: แนบได้เฉพาะรูปภาพ (PNG, JPEG, GIF, WebP) PDF และไฟล์ข้อความ`);
      }
    }
    const name = `${createHash('sha256').update(data).digest('hex').slice(0, 32)}.${type || 'txt'}`;
    fs.writeFileSync(path.join(home, 'files', name), data, {mode: 0o600});
    return {name, title: title.slice(0, 200), kind: type ? 'image' : 'text'};
  };
  const projectAt = (folder: string): string => {
    if (!chats.projects.find(folder)?.exists) throw new Refused('ไม่พบโฟลเดอร์ของโปรเจ็คนี้ หรือไม่ได้อยู่ในรายการแล้ว');
    return folder;
  };

  const actions: {[A in Action]: (body: Actions[A][0]) => Actions[A][1] | Promise<Actions[A][1]>} = {
    state: (): State => ({hasKey: !!key, settings: store.settings(), projects: chats.projects.list(), chats: chats.list(), spent: store.spent(), sandbox: chats.sandbox}),
    open: ({id}) => chats.open(id),
    send: body => {
      if (!key) throw new Refused('ใส่คีย์ OpenRouter ในหน้าตั้งค่าก่อน');
      return chats.send(body);
    },
    retry: ({id, ...body}) => chats.get(id).retry(body),
    answer: ({id, ...reply}) => (chats.get(id).reply(reply), null),
    stop: async ({id}) => (await chats.get(id).stop(), null),
    rewind: ({id, ...body}) => chats.get(id).rewind(body),
    rename: ({id, title}) => chats.rename(id, title),
    remove: async ({id}) => (await chats.remove(id), null),
    search: ({text}) => store.search(text),
    pickFolder: async ({from}) => {
      const {canceled, filePaths} = await dialog.showOpenDialog(window!, {title: 'เลือกโฟลเดอร์ของโปรเจ็ค', defaultPath: from || store.get('folder') || undefined, properties: ['openDirectory', 'createDirectory']});
      if (canceled) return null;
      const folder = resolve(filePaths[0]);
      store.set('folder', path.dirname(folder));
      return {path: folder, name: path.basename(folder), ...look(folder), refused: chats.projects.refusal(folder), known: chats.projects.find(folder)?.name || ''};
    },
    saveProject: body => chats.projects.save(body),
    removeProject: ({path: folder}) => {
      if (terminals.busy(folder)) throw new Refused(`เทอร์มินัลของโปรเจ็คนี้ยังรัน ${terminals.busy(folder)} อยู่`);
      chats.removeProject(folder);
      terminals.end(folder);
      return null;
    },
    settings: change => {
      const settings = store.saveSettings(change);
      nativeTheme.themeSource = settings.theme;
      return settings;
    },
    key: async ({key: value}) => {
      if (value) await checkKey(value);
      await saveKey(value);
      key = value;
      return null;
    },
    models: ({refresh}) => catalog.list(refresh),
    attach: ({title, data}) => attach(title, Buffer.from(data)),
    pdfText: ({data}) => pdfText(data, PATH),
    openPath: ({path: wanted, how}) => {
      if (!fs.existsSync(wanted)) throw new Refused('ไม่พบไฟล์นี้แล้ว');
      const folder = fs.statSync(wanted).isDirectory() ? wanted : path.dirname(wanted);
      if (how === 'folder') {
        void shell.openPath(folder);
      } else {
        spawn('code', folder === wanted ? [wanted] : ['-g', wanted], {env: {...process.env, PATH: chats.o.path}, stdio: 'ignore', detached: true})
          .on('error', () => shell.openPath(folder)).unref();
      }
      return null;
    },
    preview: ({html}) => {
      const id = createHash('sha256').update(html).digest('hex').slice(0, 32);
      previews.delete(id);
      previews.set(id, html);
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
    git: ({project}) => workspace.state(projectAt(project)),
    gitDiff: ({project, ...what}) => workspace.diff(projectAt(project), what),
    commit: ({project, files, message}) => workspace.commit(projectAt(project), files, message),
    terminal: ({project, cols, rows}) => (terminals.open(projectAt(project), cols, rows), null),
    type: ({project, data}) => (terminals.type(project, data), null),
    shown: ({project, count}) => (terminals.shown(project, count), null)
  };
  ipcMain.handle('call', async (event, action: Action, body: any) => {
    if (event.senderFrame !== window?.webContents.mainFrame || !Object.hasOwn(actions, action)) return {error: 'Not allowed'};
    try {
      return {value: await (actions[action] as (body: unknown) => unknown)(body)};
    } catch (e) {
      if (!(e instanceof Refused)) console.error(e);
      return {error: (e as Error).message};
    }
  });

  nativeTheme.themeSource = store.settings().theme;
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {label: 'แก้ไข', submenu: [{role: 'undo', label: 'เลิกทำ'}, {role: 'redo', label: 'ทำซ้ำ'}, {type: 'separator'}, {role: 'cut', label: 'ตัด'}, {role: 'copy', label: 'คัดลอก'}, {role: 'paste', label: 'วาง'}, {role: 'selectAll', label: 'เลือกทั้งหมด'}]},
    {label: 'มุมมอง', submenu: [{role: 'resetZoom', label: 'ขนาดปกติ'}, {role: 'zoomIn', label: 'ขยาย', accelerator: 'CmdOrCtrl+='}, {role: 'zoomOut', label: 'ย่อ'}, {role: 'togglefullscreen', label: 'เต็มจอ'}, {type: 'separator'}, {role: 'toggleDevTools', label: 'เครื่องมือนักพัฒนา'}]},
    {label: 'โปรแกรม', submenu: [{role: 'quit', label: 'ออก'}]}
  ]));
  open();
  void catalog.list().catch(() => {});

  app.on('second-instance', () => {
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
  dialog.showErrorBox('Kit เปิดไม่ได้', String(e?.message || e));
  app.exit(1);
});

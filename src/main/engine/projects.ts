/** Folders of this computer that the person has made projects. The engine changes files in no other folder. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {FolderLook, Mode, Project} from '../../shared/types.ts';
import type {Store} from '../store.ts';
import {tr} from '../../shared/words.ts';

const MODES: Mode[] = ['default', 'acceptEdits', 'plan'];
const WINDOWS = process.platform === 'win32';
const SYSTEM = WINDOWS ? /^[a-z]:\\(windows|program files|programdata|\$recycle\.bin|recovery)[^\\]*(\\|$)|^\\\\\.|\\appdata(\\|$)/i : /^\/(bin|boot|dev|etc|lib\w*|proc|root|run|sbin|snap|sys|usr|var(?!\/www\/))(\/|$)/;

/** An error whose text is meant for the person */
export class Refused extends Error {}

/** Whether a file or folder is in a folder, or is that folder */
export const within = (folder: string, file: string): boolean => {
  const way = path.relative(folder, file);
  return way !== '..' && !way.startsWith('..' + path.sep) && !path.isAbsolute(way);
};

const isFolder = (p: string): boolean => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** The same place with links followed, as far as it exists */
export const resolve = (given: string): string => {
  let there = path.resolve(given);
  const missing: string[] = [];
  while (!fs.existsSync(there) && there !== path.dirname(there)) {
    missing.unshift(path.basename(there));
    there = path.dirname(there);
  }
  return path.join(fs.existsSync(there) ? fs.realpathSync.native(there) : there, ...missing);
};

/** What the person should know about a folder */
export const look = (folder: string): FolderLook => {
  let git = folder;
  while (!fs.existsSync(path.join(git, '.git')) && git !== path.dirname(git)) git = path.dirname(git);
  let sftp = '';
  try {
    sftp = fs.readFileSync(path.join(folder, '.vscode', 'sftp.json'), 'utf8');
  } catch {}
  return {
    exists: isFolder(folder),
    git: fs.existsSync(path.join(git, '.git')),
    uploads: /"(autoUpload|uploadOnSave)"\s*:\s*true/.test(sftp),
    settings: fs.existsSync(path.join(folder, '.claude', 'settings.json'))
  };
};

export class Projects {
  private readonly store: Store;
  private readonly home: string;

  /** @param home where Kit keeps its own files */
  constructor(store: Store, home: string) {
    this.store = store;
    this.home = home;
  }

  list(): Project[] {
    return this.store.projects().map(p => ({...p, ...look(p.path)}));
  }

  find(folder: string): Project | null {
    return this.list().find(p => p.path === folder) || null;
  }

  /** Why the engine must not work in this folder, '' when it may */
  refusal(folder: string): string {
    const home = os.homedir();
    if (folder.split(path.sep).filter(Boolean).length < 2 || SYSTEM.test(folder)) return tr('โฟลเดอร์นี้เป็นของระบบ เลือกโฟลเดอร์อื่น', 'This folder belongs to the system. Choose another one');
    if (within(folder, home)) return tr('เลือกโฟลเดอร์ที่อยู่ในโฟลเดอร์ส่วนตัว ไม่ใช่ทั้งก้อน', 'Choose a folder inside your home folder, not all of it');
    if (folder.split(path.sep).some(name => name.startsWith('.')) || within(this.home, folder) || within(folder, this.home)) {
      return tr('โฟลเดอร์ซ่อนเก็บค่าตั้งและรหัสผ่าน เลือกโฟลเดอร์อื่น', 'Hidden folders keep settings and passwords. Choose another one');
    }
    if (!isFolder(folder)) return tr('ไม่มีโฟลเดอร์นี้', 'There is no such folder');
    try {
      fs.accessSync(folder, fs.constants.W_OK | fs.constants.X_OK);
    } catch {
      return tr('คุณไม่มีสิทธิ์เขียนในโฟลเดอร์นี้', 'You may not write in this folder');
    }
    return '';
  }

  /** Add a folder, or change the name, permissions or web address of one */
  save(body: {path: string; name: string; mode: Mode; url: string}): Project {
    const known = this.find(body.path);
    const folder = known ? known.path : resolve(body.path);
    const url = body.url.trim();
    if (url && !/^https?:\/\/[^\s/"'<>]+[^\s"'<>]*$/i.test(url)) {
      throw new Refused(tr('ที่อยู่เว็บต้องขึ้นต้นด้วย http:// หรือ https://', 'The address of the website has to start with http:// or https://'));
    }
    const refusal = known ? '' : this.refusal(folder);
    if (refusal) throw new Refused(refusal);
    this.store.saveProject({
      path: folder,
      name: body.name.trim().slice(0, 100) || path.basename(folder),
      mode: MODES.includes(body.mode) ? body.mode : 'acceptEdits',
      url,
      added: known?.added || new Date().toISOString()
    });
    return this.find(folder)!;
  }
}

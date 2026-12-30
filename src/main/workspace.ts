/** The files of a project, as the person sees and changes them without the AI */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import type {Entry, TextFile} from '../shared/types.ts';
import {Refused, resolve, within} from './engine/projects.ts';
import type {Git} from './git.ts';
import {tr} from '../shared/words.ts';

const MAX_FILE = 2_000_000;
const MAX_HITS = 100;
const MAX_WALK = 30_000;

const hash = (data: Buffer): string => createHash('sha256').update(data).digest('hex');
/** A file of the project, also behind links */
const inside = (project: string, file: string): string => {
  const place = resolve(path.join(project, file));
  if (!within(project, place)) throw new Refused(tr('ไฟล์นี้อยู่นอกโฟลเดอร์ของโปรเจ็ค', 'This file is outside the folder of the project'));
  return place;
};

export class Workspace {
  private readonly git: Git;

  constructor(git: Git) {
    this.git = git;
  }

  list(project: string, folder: string): Entry[] {
    const place = inside(project, folder);
    const isFolder = (e: fs.Dirent): boolean => e.isDirectory() || (e.isSymbolicLink() && !!fs.statSync(path.join(place, e.name), {throwIfNoEntry: false})?.isDirectory());
    return fs.readdirSync(place, {withFileTypes: true}).filter(e => e.name !== '.git').map(e => ({name: e.name, folder: isFolder(e)}))
      .sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name, 'en', {numeric: true}));
  }

  /** Files whose path has all these words, the best first */
  async find(project: string, text: string): Promise<string[]> {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const files = await this.git.run(project, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).then(out => out.split('\0').filter(Boolean), () => this.walk(project));
    const at = (file: string): number => (words.every(w => path.basename(file).toLowerCase().includes(w)) ? 0 : 1);
    return [...new Set(files)].filter(f => words.every(w => f.toLowerCase().includes(w)))
      .sort((a, b) => at(a) - at(b) || a.length - b.length || a.localeCompare(b)).slice(0, MAX_HITS);
  }

  private walk(project: string): string[] {
    const files: string[] = [];
    const folders = [''];
    for (let folder = folders.shift(); folder !== undefined && files.length < MAX_WALK; folder = folders.shift()) {
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(path.join(project, folder), {withFileTypes: true});
      } catch {}
      for (const e of entries) {
        if (e.isFile()) files.push(path.posix.join(folder, e.name));
        else if (e.isDirectory() && !['.git', 'node_modules'].includes(e.name)) folders.push(path.posix.join(folder, e.name));
      }
    }
    return files;
  }

  read(project: string, file: string): TextFile {
    const place = inside(project, file);
    const stat = fs.statSync(place, {throwIfNoEntry: false});
    if (!stat?.isFile()) throw new Refused(tr('ไม่พบไฟล์นี้แล้ว', 'This file is gone'));
    if (stat.size > MAX_FILE) throw new Refused(tr('ไฟล์นี้ใหญ่เกินไป (เกิน 2 MB) เปิดใน VS Code แทน', 'This file is too large (more than 2 MB). Open it in VS Code instead'));
    const data = fs.readFileSync(place);
    try {
      const text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(data);
      if (!text.includes('\0')) return {text, seen: hash(data)};
    } catch {}
    throw new Refused(tr('ไฟล์นี้ไม่ใช่ข้อความ UTF-8 จึงแก้ในนี้ไม่ได้', 'This file is not UTF-8 text, so it cannot be edited here'));
  }

  /**
   * @param seen what read() said of the file, '' for a new one, null to write whatever is there now
   * @returns what read() would say now; null when somebody else has changed the file, and nothing was written
   */
  write(project: string, file: string, text: string, seen: string | null): string | null {
    const place = inside(project, file);
    if (place === project || fs.statSync(place, {throwIfNoEntry: false})?.isDirectory()) throw new Refused(tr('ชื่อนี้เป็นโฟลเดอร์', 'This is the name of a folder'));
    const there = fs.existsSync(place) ? hash(fs.readFileSync(place)) : '';
    if (seen !== null && there !== seen) return null;
    const data = Buffer.from(text);
    fs.mkdirSync(path.dirname(place), {recursive: true});
    fs.writeFileSync(place, data);
    return hash(data);
  }
}

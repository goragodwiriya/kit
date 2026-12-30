/** What the person sees and changes in a project without the AI: its files, and what git knows about them */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import type {Changed, Entry, GitState, TextFile} from '../shared/types.ts';
import {Refused, resolve, within} from './engine/projects.ts';

const MAX_FILE = 2_000_000;
const MAX_HITS = 100;
const MAX_WALK = 30_000;
const MAX_CHANGED = 300;
const MAX_LINES = 3000;
/** What git compares with while there is no commit yet */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

const hash = (data: Buffer): string => createHash('sha256').update(data).digest('hex');
/** A file of the project, also behind links */
const inside = (project: string, file: string): string => {
  const place = resolve(path.join(project, file));
  if (!within(project, place)) throw new Refused('ไฟล์นี้อยู่นอกโฟลเดอร์ของโปรเจ็ค');
  return place;
};

export class Workspace {
  private readonly env: NodeJS.ProcessEnv;

  /** @param PATH that of the person's terminal */
  constructor(PATH: string) {
    this.env = {...process.env, PATH, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat'};
  }

  // ---- Files ------------------------------------------------------------------
  list(project: string, folder: string): Entry[] {
    const place = inside(project, folder);
    const isFolder = (e: fs.Dirent): boolean => e.isDirectory() || (e.isSymbolicLink() && !!fs.statSync(path.join(place, e.name), {throwIfNoEntry: false})?.isDirectory());
    return fs.readdirSync(place, {withFileTypes: true}).filter(e => e.name !== '.git').map(e => ({name: e.name, folder: isFolder(e)}))
      .sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name, 'en', {numeric: true}));
  }

  /** Files whose path has all these words, the best first */
  async find(project: string, text: string): Promise<string[]> {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const files = await this.git(project, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).then(out => out.split('\0').filter(Boolean), () => this.walk(project));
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
    if (!stat?.isFile()) throw new Refused('ไม่พบไฟล์นี้แล้ว');
    if (stat.size > MAX_FILE) throw new Refused('ไฟล์นี้ใหญ่เกินไป (เกิน 2 MB) เปิดใน VS Code แทน');
    const data = fs.readFileSync(place);
    try {
      const text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(data);
      if (!text.includes('\0')) return {text, seen: hash(data)};
    } catch {}
    throw new Refused('ไฟล์นี้ไม่ใช่ข้อความ UTF-8 จึงแก้ในนี้ไม่ได้');
  }

  /**
   * @param seen what read() said of the file, '' for a new one, null to write whatever is there now
   * @returns what read() would say now; null when somebody else has changed the file, and nothing was written
   */
  write(project: string, file: string, text: string, seen: string | null): string | null {
    const place = inside(project, file);
    if (place === project || fs.statSync(place, {throwIfNoEntry: false})?.isDirectory()) throw new Refused('ชื่อนี้เป็นโฟลเดอร์');
    const there = fs.existsSync(place) ? hash(fs.readFileSync(place)) : '';
    if (seen !== null && there !== seen) return null;
    const data = Buffer.from(text);
    fs.mkdirSync(path.dirname(place), {recursive: true});
    fs.writeFileSync(place, data);
    return hash(data);
  }

  // ---- Git --------------------------------------------------------------------
  private git(folder: string, args: string[], o: {input?: string; also?: number} = {}): Promise<string> {
    return new Promise((done, failed) => {
      const child = spawn('git', ['--literal-pathspecs', '-c', 'core.quotePath=false', '-c', 'color.ui=false', ...args], {cwd: folder, env: this.env, stdio: 'pipe'});
      const out: Buffer[] = [];
      const said: Buffer[] = [];
      child.stdout.on('data', d => out.push(d));
      child.stderr.on('data', d => said.push(d));
      child.on('error', () => failed(new Refused('ไม่พบโปรแกรม git ในเครื่องนี้')));
      child.on('close', code => {
        const text = Buffer.concat(out).toString();
        if (code === 0 || code === o.also) done(text);
        else failed(new Refused((Buffer.concat(said).toString().trim() || text.trim() || `git จบด้วยรหัส ${code}`).slice(-1500)));
      });
      child.stdin.on('error', () => {}); // it ended before it read everything
      child.stdin.end(o.input ?? '');
    });
  }

  /** null when the folder is not in a git repository */
  async state(project: string): Promise<GitState | null> {
    const root = await this.git(project, ['rev-parse', '--show-toplevel']).then(out => out.replace(/\n$/, ''), () => '');
    if (!root) return null;
    const [status, log] = await Promise.all([
      this.git(root, ['status', '--porcelain=v2', '--branch', '-z', '--no-renames', '--untracked-files=all', '--', project]),
      this.git(root, ['log', '-20', '--format=%h%x1f%s%x1f%cI%x1f%an', ...(project === root ? [] : ['--', project])]).catch(() => '') // no commit yet
    ]);
    const git: GitState = {branch: '', upstream: '', ahead: 0, behind: 0, changed: [], more: 0, log: log.split('\n').filter(Boolean).map(line => {
      const [id, title, at, by] = line.split('\x1f');
      return {id, title, at, by};
    })};
    for (const line of status.split('\0')) {
      const [kind, second] = line.split(' ', 2);
      if (kind === '#') {
        const value = line.split(' ').slice(2);
        if (second === 'branch.head') git.branch = value.join(' ');
        else if (second === 'branch.upstream') git.upstream = value.join(' ');
        else if (second === 'branch.ab') [git.ahead, git.behind] = value.map(n => Math.abs(Number(n)));
      } else if (kind) {
        const file = line.split(' ').slice(({'1': 8, u: 10} as Record<string, number>)[kind] ?? 1).join(' ');
        const what: Changed['what'] = kind === 'u' ? 'conflict' : kind === '?' || second.includes('A') ? 'new' : second.includes('D') ? 'deleted' : 'changed';
        git.changed.push({path: path.relative(project, path.join(root, file)).replaceAll(path.sep, '/'), what});
      }
    }
    git.more = Math.max(0, git.changed.length - MAX_CHANGED);
    git.changed.length -= git.more;
    return git;
  }

  /** What has changed in a file since the last commit, or everything that a commit has changed */
  async diff(project: string, what: {file?: string; commit?: string}): Promise<string[]> {
    const plain = ['--no-ext-diff', '--no-renames'];
    let out: string;
    if (what.commit) {
      if (!/^[0-9a-f]{4,64}$/.test(what.commit)) throw new Refused('ไม่พบ commit นี้');
      out = await this.git(project, ['show', '--format=', ...plain, what.commit, '--', project]);
    } else {
      const file = this.named(project, what.file || '');
      const base = await this.git(project, ['rev-parse', '--verify', '-q', 'HEAD']).then(() => 'HEAD', () => EMPTY_TREE);
      out = await this.git(project, ['diff', ...plain, base, '--', file]);
      if (!out && fs.existsSync(file)) out = await this.git(project, ['diff', ...plain, '--no-index', '--', '/dev/null', file], {also: 1}); // git does not know it yet
    }
    const lines: string[] = [];
    let head = false;
    for (const line of out.replace(/\n$/, '').split('\n')) {
      if (line.startsWith('diff --git ')) {
        head = true;
        if (what.commit) lines.push(`@@ ${/ b\/(.*)$/.exec(line)?.[1] ?? line.slice(11)}`);
      } else if (head && /^(@@|Binary files )/.test(line)) {
        head = false;
      }
      if (!head) lines.push(line.startsWith('Binary files ') ? '@@ ไม่ใช่ไฟล์ข้อความ' : line.slice(0, 2000));
      if (lines.length > MAX_LINES) {
        lines.push(`… (แสดง ${MAX_LINES} บรรทัดแรก)`);
        break;
      }
    }
    return lines.filter((line, i) => line || i);
  }

  /** The name as git has it: links are not followed, and the file may be gone */
  private named(project: string, file: string): string {
    const place = path.resolve(project, file);
    if (place === project || !within(project, place)) throw new Refused('ไฟล์นี้อยู่นอกโฟลเดอร์ของโปรเจ็ค');
    return place;
  }

  /** Only these files; what else has been staged stays staged. Gives the id of the commit */
  async commit(project: string, files: string[], message: string): Promise<string> {
    if (!message.trim()) throw new Refused('เขียนข้อความ commit ก่อน');
    if (!files.length) throw new Refused('เลือกอย่างน้อยหนึ่งไฟล์');
    const input = files.map(f => this.named(project, f)).join('\0');
    const those = ['--pathspec-from-file=-', '--pathspec-file-nul'];
    await this.git(project, ['add', '-A', ...those], {input});
    await this.git(project, ['commit', '-m', message.trim(), ...those], {input});
    return (await this.git(project, ['rev-parse', '--short', 'HEAD'])).trim();
  }
}

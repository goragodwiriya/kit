/** What git knows about a project, and the commands that the person gives it in the panel beside the chat */
import fs from 'node:fs';
import path from 'node:path';
import {spawn, type ChildProcess} from 'node:child_process';
import type {Branch, Changed, GitState, GitWork} from '../shared/types.ts';
import {many, tr} from '../shared/words.ts';
import {Refused, within} from './engine/projects.ts';

const MAX_CHANGED = 300;
const MAX_LINES = 3000;
/** Hooks may run tests; a server that does not answer is given up earlier */
const LONGEST_MS = 15 * 60_000;
/** What git compares with while there is no commit yet */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
/** Commands that only read take every path as it is written. Not set for the others: their hooks, and git itself, would inherit it */
const READS = ['status', 'log', 'diff', 'show', 'ls-files'];
/** They look into repositories inside of this one, whose own settings name programs for git to run */
const DEEP = ['status', 'diff', 'show'];
const THOSE = ['--pathspec-from-file=-', '--pathspec-file-nul'];
const IGNORED = ['node_modules/', '.env', '.env.*', '!.env.example', '.DS_Store', 'Thumbs.db'];
/** What git leaves in a file where two changes meet */
const MARKS = /^(<{7}|>{7}) /m;

/** The words of git say what is wrong, but not always what to do */
const advice = (said: string): string => {
  if (/^CONFLICT /m.test(said)) return tr('มีไฟล์ที่ทั้งสองฝั่งแก้ตรงที่เดียวกัน เลือกว่าจะเอาแบบไหนก่อน', 'Both sides changed the same places in some files. Decide which one to keep first.');
  if (/\((fetch first|non-fast-forward)\)/.test(said)) return tr('บนเซิร์ฟเวอร์มี commit ที่เครื่องนี้ยังไม่มี กด Pull ก่อน แล้ว Push ใหม่', 'The server has commits that this computer does not. Pull first, then push again.');
  if (/could not read (Username|Password)|Authentication failed|Permission denied \(publickey|Host key verification failed|ssh_askpass|terminal prompts disabled/i.test(said)) {
    return tr('เข้าสู่ระบบของเซิร์ฟเวอร์ git ไม่ได้ สั่ง git push ในเทอร์มินัลหนึ่งครั้งเพื่อใส่รหัส ถ้าใช้ GitHub สั่ง gh auth login ได้เลย', 'Could not sign in to the git server. Run git push once in the terminal to enter your password. With GitHub, gh auth login does it.');
  }
  if (/would be overwritten by|cannot pull with rebase|commit your changes or stash/i.test(said)) return tr('การแก้ที่ยังไม่ได้ commit จะถูกทับ commit หรือพักไว้ (stash) ก่อน', 'This would overwrite changes that are not committed. Commit or stash them first.');
  if (/Please tell me who you are|unable to auto-detect email/i.test(said)) return tr('git ยังไม่รู้ว่าคุณคือใคร สั่งสองบรรทัดนี้ในเทอร์มินัลครั้งเดียว: git config --global user.name "ชื่อ" และ git config --global user.email "อีเมล"', 'Git does not know who you are yet. Run these two once in the terminal: git config --global user.name "Name" and git config --global user.email "email"');
  if (/Could not resolve host|Connection (timed out|refused|reset)|unable to access|Operation too slow/i.test(said)) return tr('ต่อเซิร์ฟเวอร์ git ไม่ได้ ตรวจที่อยู่และอินเทอร์เน็ต', 'Could not reach the git server. Check its address and your internet connection.');
  return '';
};

const WINDOWS = process.platform === 'win32';
const end = (child: ChildProcess): void => {
  if (WINDOWS) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {stdio: 'ignore', windowsHide: true}).on('error', () => child.kill());
    return;
  }
  try {
    process.kill(-child.pid!);
  } catch {} // it has just ended
};

export class Git {
  private readonly env: NodeJS.ProcessEnv;
  private readonly trash: (file: string) => Promise<void>;
  /** Projects where a command of the person runs: one at a time */
  private readonly working = new Map<string, ChildProcess | null>();

  /** @param PATH that of the person's terminal. trash: puts a file where it can be taken back from */
  constructor(PATH: string, trash: (file: string) => Promise<void>) {
    this.trash = trash;
    this.env = {
      ...process.env, PATH, GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat', LANGUAGE: 'en',
      // Nobody can answer here: no editor, and a question for a password only in a window of its own
      GIT_TERMINAL_PROMPT: '0', SSH_ASKPASS_REQUIRE: 'force', GIT_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no',
      GIT_HTTP_LOW_SPEED_LIMIT: '1', GIT_HTTP_LOW_SPEED_TIME: '60'
    };
  }

  /** @throws Refused with advice in the first line, when there is some, and what git said. of: the project whose person can stop it */
  run(folder: string, args: string[], o: {input?: string; also?: number; of?: string} = {}): Promise<string> {
    return new Promise((done, failed) => {
      // A group of its own: what git starts, such as a hook, ends with it, and nothing asks for a password in a terminal behind Kit
      const child = spawn('git', [...(READS.includes(args[0]) ? ['--literal-pathspecs', '-c', 'core.fsmonitor=false'] : []), '-c', 'core.quotePath=false', '-c', 'color.ui=false', args[0], ...(DEEP.includes(args[0]) ? ['--ignore-submodules=dirty'] : []), ...args.slice(1)], {cwd: folder, env: this.env, stdio: 'pipe', detached: !WINDOWS, windowsHide: true});
      const out: Buffer[] = [];
      const said: Buffer[] = [];
      if (o.of) this.working.set(o.of, child);
      const longest = setTimeout(() => end(child), LONGEST_MS);
      child.stdout.on('data', d => out.push(d));
      child.stderr.on('data', d => said.push(d));
      child.on('error', () => {
        clearTimeout(longest);
        failed(new Refused(tr('ไม่พบโปรแกรม git ในเครื่องนี้', 'Git is not installed on this computer')));
      });
      child.on('close', (code, signal) => {
        clearTimeout(longest);
        if (o.of && this.working.has(o.of)) this.working.set(o.of, null);
        const text = Buffer.concat(out).toString();
        if (code === 0 || code === o.also) {
          done(text);
          return;
        }
        const words = Buffer.concat(said).toString().trim();
        const help = signal ? tr('หยุดแล้ว', 'Stopped') : advice(`${text}\n${words}`);
        const all = (/^CONFLICT /m.test(text) ? text.trim() : words || text.trim()) || (signal ? '' : tr(`git จบด้วยรหัส ${code}`, `git ended with code ${code}`));
        failed(new Refused([help, all.slice(-1500)].filter(Boolean).join('\n')));
      });
      child.stdin.on('error', () => {}); // it ended before it read everything
      child.stdin.end(o.input ?? '');
    });
  }

  private root(project: string): Promise<string> {
    return this.run(project, ['rev-parse', '--show-toplevel']).then(out => out.replace(/\n$/, ''), () => '');
  }

  /** null when the folder is not in a git repository */
  async state(project: string): Promise<GitState | null> {
    const root = await this.root(project);
    if (!root) return null;
    const lines = (args: string[]): Promise<string[]> => this.run(root, args).then(out => out.split('\n').filter(Boolean), () => []);
    const [status, log, out, remotes, stashes, [folder]] = await Promise.all([
      this.run(root, ['status', '--porcelain=v2', '--branch', '-z', '--no-renames', '--untracked-files=all', '--', project]),
      lines(['log', '-20', '--format=%h%x1f%s%x1f%cI%x1f%an', ...(project === root ? [] : ['--', project])]), // none while there is no commit
      lines(['log', '-200', '--format=%h', 'HEAD', '--not', '--remotes']),
      lines(['remote']), lines(['stash', 'list', '--format=%gd%x1f%gs%x1f%cI']), lines(['rev-parse', '--absolute-git-dir'])
    ]);
    const has = (name: string): boolean => fs.existsSync(path.join(folder, name));
    const git: GitState = {
      branch: '', upstream: '', ahead: 0, behind: 0, changed: [], more: 0, remotes,
      doing: has('MERGE_HEAD') ? 'merge' : has('rebase-merge') || has('rebase-apply') ? 'rebase' : '',
      stashes: stashes.map(line => {
        const [id, title, at] = line.split('\x1f');
        return {id, title, at};
      }),
      log: log.map(line => {
        const [id, title, at, by] = line.split('\x1f');
        return {id, title, at, by, out: !!remotes.length && out.includes(id)};
      })
    };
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
    git.changed.sort((a, b) => Number(b.what === 'conflict') - Number(a.what === 'conflict'));
    git.more = Math.max(0, git.changed.length - MAX_CHANGED);
    git.changed.length -= git.more;
    return git;
  }

  /** What has changed in a file since the last commit, or everything that a commit has changed */
  async diff(project: string, what: {file?: string; commit?: string}): Promise<string[]> {
    const plain = ['--no-ext-diff', '--no-renames'];
    let out: string;
    if (what.commit) {
      if (!/^[0-9a-f]{4,64}$/.test(what.commit)) throw new Refused(tr('ไม่พบ commit นี้', 'There is no such commit'));
      out = await this.run(project, ['show', '--format=', ...plain, what.commit, '--', project]);
    } else {
      const file = this.named(project, what.file || '');
      const base = await this.hasCommit(project) ? 'HEAD' : EMPTY_TREE;
      out = await this.run(project, ['diff', ...plain, base, '--', file]);
      if (!out && fs.existsSync(file)) out = await this.run(project, ['diff', ...plain, '--no-index', '--', '/dev/null', file], {also: 1}); // git does not know it yet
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
      if (!head) lines.push(line.startsWith('Binary files ') ? `@@ ${tr('ไม่ใช่ไฟล์ข้อความ', 'not a text file')}` : line.slice(0, 2000));
      if (lines.length > MAX_LINES) {
        lines.push(tr(`… (แสดง ${MAX_LINES} บรรทัดแรก)`, `… (the first ${MAX_LINES} lines)`));
        break;
      }
    }
    return lines.filter((line, i) => line || i);
  }

  private hasCommit(project: string, what = 'HEAD'): Promise<boolean> {
    return this.run(project, ['rev-parse', '--verify', '-q', what]).then(() => true, () => false);
  }

  /** The name as git has it: links are not followed, and the file may be gone */
  private named(project: string, file: string): string {
    const place = path.resolve(project, file);
    if (place === project || !within(project, place)) throw new Refused(tr('ไฟล์นี้อยู่นอกโฟลเดอร์ของโปรเจ็ค', 'This file is outside the folder of the project'));
    return place;
  }

  private list(project: string, files: string[]): string {
    if (!files.length) throw new Refused(tr('เลือกอย่างน้อยหนึ่งไฟล์', 'Choose at least one file'));
    return files.map(f => ':(literal)' + this.named(project, f)).join('\0');
  }

  /** Only these files; what else has been staged stays staged. Gives the id of the commit */
  async commit(project: string, files: string[], message: string): Promise<string> {
    if (!message.trim()) throw new Refused(tr('เขียนข้อความ commit ก่อน', 'Write a commit message first'));
    const input = this.list(project, files);
    await this.run(project, ['add', '-A', ...THOSE], {input});
    await this.run(project, ['commit', '-m', message.trim(), ...THOSE], {input});
    return (await this.run(project, ['rev-parse', '--short', 'HEAD'])).trim();
  }

  /** Those of this computer, then those that only a server has, the latest first */
  async branches(project: string): Promise<Branch[]> {
    const [out, remotes] = await Promise.all([
      this.run(project, ['for-each-ref', '--sort=-committerdate', '--format=%(HEAD)%1f%(refname)%1f%(committerdate:iso-strict)%1f%(contents:subject)', 'refs/heads', 'refs/remotes']),
      this.run(project, ['remote']).then(list => list.split('\n').filter(Boolean))
    ]);
    const all = out.split('\n').filter(Boolean).map(line => {
      const [head, ref, at, title] = line.split('\x1f');
      const [, kind, rest] = /^refs\/(heads|remotes)\/(.*)$/.exec(ref)!;
      const remote = kind === 'heads' ? '' : remotes.find(r => rest.startsWith(r + '/')) || '';
      return {name: remote ? rest.slice(remote.length + 1) : rest, remote, at, title, now: head === '*'};
    });
    const here = new Set(all.filter(b => !b.remote).map(b => b.name));
    return [...all.filter(b => !b.remote), ...all.filter(b => b.remote && b.name !== 'HEAD' && !here.has(b.name))];
  }

  /** Ends the command that runs for this project */
  stop(project: string): void {
    const child = this.working.get(project);
    if (child) end(child);
  }

  /** Does it, and tells how it went. Of uncommit: the message of the commit that is gone */
  async work(project: string, work: GitWork): Promise<string> {
    if (this.working.has(project)) throw new Refused(tr('git ยังทำคำสั่งก่อนหน้าไม่เสร็จ', 'Git is still busy with the last command'));
    this.working.set(project, null);
    try {
      return await this.one(project, work);
    } finally {
      this.working.delete(project);
    }
  }

  private async one(project: string, work: GitWork): Promise<string> {
    const git = (...args: string[]): Promise<string> => this.run(project, args, {of: project});
    if (work.do === 'init') {
      const chosen = await git('config', 'init.defaultBranch').catch(() => '');
      await git(...(chosen ? [] : ['-c', 'init.defaultBranch=main']), 'init');
      const ignore = path.join(project, '.gitignore');
      if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, IGNORED.join('\n') + '\n');
      return tr('เริ่มใช้ git แล้ว', 'The project uses git now');
    }
    const now = await this.state(project);
    if (!now) throw new Refused(tr('โปรเจ็คนี้ไม่ได้ใช้ git', 'This project does not use git'));
    const branch = async (name: string): Promise<Branch> => {
      const found = (await this.branches(project)).find(b => (b.remote ? `${b.remote}/${b.name}` : b.name) === name);
      if (!found) throw new Refused(tr(`ไม่พบ branch ${name}`, `There is no branch ${name}`));
      return found;
    };
    const news = async (before: string): Promise<string> => {
      const count = Number(await git('rev-list', '--count', ...(before ? [`${before}..HEAD`] : ['HEAD'])));
      return count ? tr(`ได้มา ${count} commit`, `Got ${many(count, 'commit')}`) : tr('ไม่มีอะไรใหม่', 'Nothing new');
    };
    const head = (): Promise<string> => git('rev-parse', '--verify', '-q', 'HEAD').then(out => out.trim(), () => '');

    if (work.do === 'fetch') {
      await git('fetch', '--all');
      const {behind} = (await this.state(project))!;
      return behind ? tr(`บนเซิร์ฟเวอร์มีใหม่ ${behind} commit`, `${many(behind, 'new commit')} on the server`) : tr('ไม่มีอะไรใหม่บนเซิร์ฟเวอร์', 'Nothing new on the server');
    }
    if (work.do === 'pull') {
      if (!now.upstream) throw new Refused(tr('branch นี้ยังไม่มีบนเซิร์ฟเวอร์ Push ก่อน', 'This branch is not on the server yet. Push it first.'));
      const before = await head();
      // How two lines of commits become one is the choice of the person; without one, git would only ask
      const chosen = await git('config', '--get-regexp', '^(pull\\.(rebase|ff)|branch\\..*\\.rebase)$').catch(() => '');
      await git('pull', ...(chosen ? [] : ['--no-rebase']));
      return news(before);
    }
    if (work.do === 'push') {
      if (now.branch === '(detached)') throw new Refused(tr('ตอนนี้ไม่ได้อยู่บน branch สร้าง branch ก่อน', 'You are not on a branch now. Make one first.'));
      if (!await head()) throw new Refused(tr('ยังไม่มี commit ให้ push', 'There is no commit to push yet'));
      if (now.upstream) {
        await git('push');
        return tr(`push ไป ${now.upstream} แล้ว`, `Pushed to ${now.upstream}`);
      }
      const remote = now.remotes.includes(work.remote || '') ? work.remote! : now.remotes[0];
      if (!remote) throw new Refused(tr('ยังไม่ได้ต่อกับเซิร์ฟเวอร์ git', 'This project is not connected to a git server yet'));
      await git('push', '-u', remote, 'HEAD');
      return tr(`push ไป ${remote}/${now.branch} แล้ว`, `Pushed to ${remote}/${now.branch}`);
    }
    if (work.do === 'remote') {
      const url = work.url.trim();
      if (!/^(https?|ssh|git|file):\/\/\S+$|^[\w.-]+@[\w.-]+:\S+$|^(\/|[A-Za-z]:[\\/])/.test(url)) throw new Refused(tr('ที่อยู่ไม่ถูกต้อง เขียนแบบ https://github.com/ชื่อ/โปรเจ็ค.git', 'That is not an address. Write it like https://github.com/name/project.git'));
      await git('remote', 'add', 'origin', url);
      await git('fetch', 'origin').catch(async e => { // a wrong address would only be found with the first push
        await git('remote', 'remove', 'origin');
        throw e;
      });
      return tr('ต่อกับเซิร์ฟเวอร์แล้ว', 'Connected to the server');
    }
    if (work.do === 'switch') {
      if (work.isNew) {
        await git('check-ref-format', '--branch', work.branch).catch(() => {
          throw new Refused(tr('ชื่อ branch ใช้ไม่ได้ ห้ามมีเว้นวรรคและเครื่องหมาย ~ ^ : ? * [ \\', 'A branch cannot have this name: no spaces and none of ~ ^ : ? * [ \\'));
        });
        await git('switch', '-c', work.branch);
      } else {
        const to = await branch(work.branch);
        await git('switch', ...(to.remote ? ['--track'] : []), work.branch);
      }
      return tr(`อยู่บน ${(await this.state(project))!.branch} แล้ว`, `On ${(await this.state(project))!.branch} now`);
    }
    if (work.do === 'merge') {
      await branch(work.branch);
      const before = await head();
      await git('merge', '--no-edit', work.branch);
      return news(before);
    }
    if (work.do === 'stash') {
      const whole = (await this.root(project)) === project;
      await git('stash', 'push', '--include-untracked', ...(whole ? [] : ['--', ':(literal)' + project]));
      return tr('พักการแก้ไว้แล้ว', 'The changes are stashed');
    }
    if (work.do === 'unstash') {
      if (!now.stashes.some(s => s.id === work.id)) throw new Refused(tr('ไม่พบสิ่งที่พักไว้นี้แล้ว', 'This stash is gone'));
      await git('stash', 'pop', work.id);
      return tr('เอาการแก้ที่พักไว้กลับมาแล้ว', 'The stashed changes are back');
    }
    if (work.do === 'discard') {
      this.list(project, work.files);
      const those = now.changed.filter(c => work.files.includes(c.path));
      const fresh = those.filter(c => c.what === 'new').map(c => c.path);
      const old = those.filter(c => c.what !== 'new').map(c => c.path);
      if (old.length) await this.run(project, ['restore', '--source=HEAD', '--staged', '--worktree', ...THOSE], {input: this.list(project, old)});
      if (fresh.length) {
        for (const file of fresh.map(f => this.named(project, f))) if (fs.lstatSync(file, {throwIfNoEntry: false})) await this.trash(file);
        await this.run(project, ['rm', '-q', '-f', '--cached', '--ignore-unmatch', ...THOSE], {input: this.list(project, fresh)});
      }
      return tr(`ทิ้งการแก้ ${those.length} ไฟล์แล้ว`, `Discarded the changes of ${many(those.length, 'file')}`);
    }
    if (work.do === 'uncommit') {
      const id = await head();
      if (!id || !now.log[0] || !id.startsWith(now.log[0].id)) throw new Refused(tr('commit ล่าสุดไม่ใช่ของโปรเจ็คนี้', 'The last commit is not one of this project'));
      if ((await git('branch', '-r', '--contains', 'HEAD')).trim()) throw new Refused(tr('commit ล่าสุด push ไปแล้ว ถ้าถอนออก เครื่องอื่นจะไม่ตรงกัน ให้แก้แล้ว commit ใหม่แทน', 'The last commit was pushed, and others may have it. Change it with a new commit instead.'));
      const message = (await git('log', '-1', '--format=%B')).trim();
      if (await this.hasCommit(project, 'HEAD^')) await git('reset', '--soft', 'HEAD^');
      else await git('update-ref', '-d', 'HEAD');
      return message;
    }
    if (!now.doing) throw new Refused(tr('ไม่มีการรวมที่ค้างอยู่', 'There is no merge to finish'));
    if (work.do === 'abort') {
      await git(now.doing, '--abort');
      return tr('กลับไปก่อนเริ่มรวมแล้ว', 'Back to before the merge');
    }
    const met = now.changed.filter(c => c.what === 'conflict').map(c => this.named(project, c.path));
    const open = met.find(file => fs.statSync(file, {throwIfNoEntry: false})?.isFile() && MARKS.test(fs.readFileSync(file, 'utf8')));
    if (open) throw new Refused(tr(`${path.basename(open)} ยังมีเครื่องหมาย <<<<<<< หรือ >>>>>>> อยู่ แก้ให้เหลือแบบที่ต้องการก่อน`, `${path.basename(open)} still has the marks <<<<<<< or >>>>>>>. Leave only what you want there first.`));
    if (met.length) await this.run(project, ['add', '-A', ...THOSE], {input: this.list(project, met)});
    await (now.doing === 'merge' ? git('commit', '--no-edit') : git('rebase', '--continue'));
    return tr('รวมเสร็จแล้ว', 'The merge is done');
  }
}

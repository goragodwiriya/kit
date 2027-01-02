/**
 * A copy of all chats and settings in another folder, once a day, best on another disk. Keys and
 * sign-ins are left out: such a folder can often be read by anybody.
 *
 *   kit-2026-12-30.db         one for each day
 *   files/, sessions/, kit/   what the chats show, and what each engine remembers of them; only grows
 */
import fs from 'node:fs';
import path from 'node:path';
import type {Backup} from '../shared/types.ts';
import {Refused, resolve, within} from './engine/projects.ts';
import {Store} from './store.ts';
import {tr} from '../shared/words.ts';

const KEEP = 14;
const NAME = 'Kit';
const HOUR = 3600_000;
const OF_A_DAY = /^kit-(\d{4}-\d\d-\d\d)\.db$/;
/** Tells the next start of Kit which copy to go back to */
const ORDER = 'restore.json';
/** Folders of Kit, and what they are called in the copy */
const MORE = [['files', 'files'], ['claude/projects', 'sessions'], ['kit', 'kit']];
/** The person can go back again after that */
export const BEFORE = 'kit-before-restore.db';

const today = (): string => new Date().toLocaleDateString('sv'); // 2026-12-30
/** What is new or changed, from one folder into another */
const bring = async (from: string, to: string): Promise<void> => {
  if (!fs.existsSync(from)) return;
  await fs.promises.cp(from, to, {
    recursive: true, preserveTimestamps: true,
    filter: (source, target) => {
      const old = fs.statSync(target, {throwIfNoEntry: false});
      const now = fs.statSync(source);
      return now.isDirectory() || !old || old.size !== now.size || Math.abs(old.mtimeMs - now.mtimeMs) > 2000; // some disks count in steps of two seconds
    }
  });
};

export class Backups {
  private readonly home: string;
  private readonly store: Store;
  private readonly tell: (state: Backup) => void;
  private readonly timer: NodeJS.Timeout[] = [];

  /** tell: after every daily try */
  constructor(home: string, store: Store, tell: (state: Backup) => void) {
    this.home = home;
    this.store = store;
    this.tell = tell;
  }

  /** Looks from time to time whether that of today is there: Kit may run for days, and the disk may come later */
  start(): void {
    this.timer.push(setTimeout(() => this.daily(), 60_000), setInterval(() => this.daily(), HOUR));
  }

  stop(): void {
    this.timer.forEach(clearTimeout);
  }

  get state(): Backup {
    const {backup: folder} = this.store.settings();
    const days = folder ? this.days(folder) : [];
    return {folder, last: days.at(-1) || '', count: days.length, error: folder && this.store.get('backup-error')};
  }

  /** Where the copies go, '' for none. Kit makes a folder of its own there */
  choose(chosen: string): void {
    if (chosen) {
      const inside = resolve(chosen);
      if (within(resolve(this.home), inside)) throw new Refused(tr('โฟลเดอร์นี้เป็นที่เก็บข้อมูลของ Kit เอง เลือกที่อื่น ถ้าได้ควรเป็นอีกดิสก์', 'Kit keeps its own data in this folder. Choose another place, best on another disk'));
      chosen = path.basename(inside) === NAME ? inside : path.join(inside, NAME);
      try {
        fs.mkdirSync(chosen, {recursive: true, mode: 0o700});
        fs.accessSync(chosen, fs.constants.W_OK);
      } catch {
        throw new Refused(tr(`เขียนลง ${chosen} ไม่ได้ เลือกโฟลเดอร์อื่น`, `Cannot write to ${chosen}. Choose another folder`));
      }
    }
    this.store.saveSettings({backup: chosen});
    this.store.set('backup-error', '');
  }

  /** @throws Refused with a text for the person */
  async make(): Promise<void> {
    const {backup: folder} = this.store.settings();
    if (!folder) throw new Refused(tr('เลือกโฟลเดอร์สำรองก่อน', 'Choose a folder for the backup first'));
    try {
      // Never made here: where a disk is missing, its folder would be on the wrong one
      if (!fs.existsSync(folder)) throw new Refused(tr(`ไม่พบ ${folder} ดิสก์อาจไม่ได้ต่ออยู่`, `There is no ${folder}. The disk may not be connected`));
      const file = path.join(folder, `kit-${today()}.db`);
      this.store.copyTo(file + '.new');
      fs.renameSync(file + '.new', file);
      for (const [own, name] of MORE) await bring(path.join(this.home, own), path.join(folder, name));
      for (const day of this.days(folder).slice(0, -KEEP)) fs.rmSync(path.join(folder, `kit-${day}.db`), {force: true});
      this.store.set('backup-error', '');
    } catch (e) {
      const why = e instanceof Refused ? e.message : tr(`สำรองข้อมูลไม่สำเร็จ: ${(e as Error).message}`, `The backup did not work: ${(e as Error).message}`);
      this.store.set('backup-error', why);
      throw new Refused(why);
    }
  }

  private async daily(): Promise<void> {
    const {folder, last} = this.state;
    if (!folder || last === today()) return;
    await this.make().catch(() => {}); // what went wrong is in the state
    this.tell(this.state);
  }

  private days(folder: string): string[] {
    try {
      return fs.readdirSync(folder).flatMap(name => OF_A_DAY.exec(name)?.[1] || []).sort();
    } catch {
      return [];
    }
  }

  /** Before the store is opened again: that copy takes its place. @throws Refused when the file is none */
  order(file: string): void {
    if (!Store.isOne(file)) throw new Refused(tr('ไฟล์นี้ไม่ใช่ข้อมูลสำรองของ Kit', 'This file is not a backup of Kit'));
    fs.writeFileSync(path.join(this.home, ORDER), JSON.stringify({file}));
  }

  /** Kit does not start again after all */
  forget(): void {
    fs.rmSync(path.join(this.home, ORDER), {force: true});
  }

  /** When Kit starts: goes back to the copy that was ordered. The keys stay those of now */
  static async restore(home: string): Promise<void> {
    const order = path.join(home, ORDER);
    if (!fs.existsSync(order)) return;
    const {file} = JSON.parse(fs.readFileSync(order, 'utf8')) as {file: string};
    fs.rmSync(order);
    if (!Store.isOne(file)) return;
    const now = path.join(home, 'kit.db');
    const made = now + '.new';
    fs.copyFileSync(file, made);
    fs.chmodSync(made, 0o600);
    const store = new Store(made);
    store.takeKeys(now);
    store.close();
    fs.rmSync(path.join(home, BEFORE), {force: true});
    fs.renameSync(now, path.join(home, BEFORE));
    for (const rest of ['-wal', '-shm']) fs.rmSync(now + rest, {force: true});
    fs.renameSync(made, now);
    for (const [own, name] of MORE) await bring(path.join(path.dirname(file), name), path.join(home, own));
  }
}

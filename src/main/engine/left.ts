/** Programs that commands of the AI have left running. Their chat shows them until they end, also after Kit was closed */
import {randomUUID} from 'node:crypto';
import type {EngineName, Left} from '../../shared/types.ts';
import {tr} from '../../shared/words.ts';
import type {Store} from '../store.ts';
import type {Engine, LeftRunning, Program} from './engine.ts';
import {clip} from './parts.ts';
import {Refused} from './projects.ts';

const LOOK_MS = 3000;

/** Whether there is any program with this id */
export const exists = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'; // that of somebody else
  }
};

interface Kept extends LeftRunning {
  id: string;
  chat: string;
  /** Whose command it was */
  engine: EngineName;
}

export class LeftPrograms {
  private list: Kept[];
  private clock: NodeJS.Timeout | null = null;
  private closed = false;
  private readonly store: Store;
  private readonly engines: Record<EngineName, Engine>;
  private readonly tell: (left: Left[]) => void;

  constructor(store: Store, engines: Record<EngineName, Engine>, tell: (left: Left[]) => void) {
    this.store = store;
    this.engines = engines;
    this.tell = tell;
    this.list = JSON.parse(store.get('left') || '[]');
    if (this.list.length) void this.look(true); // the computer may have been switched off since
  }

  get shown(): Left[] {
    return this.list.map(({id, chat, command, programs}) => ({id, chat, command: clip(command.trim(), 300), programs: programs.map(p => `${p.name} (${p.pid})`).join(', ')}));
  }

  add(chat: string, engine: EngineName, left: LeftRunning): void {
    this.list.push({...left, id: randomUUID(), chat, engine});
    this.changed();
  }

  /** @throws Refused when it goes on all the same */
  async end(id: string): Promise<void> {
    const kept = this.list.find(k => k.id === id);
    if (!kept) return; // it has just ended
    const programs = await this.engines[kept.engine].endLeft!(kept);
    this.found(kept, programs);
    if (programs.length) throw new Refused(tr(`ปิดไม่ได้: ${programs.map(p => `${p.name} (${p.pid})`).join(', ')} อาจรันด้วยสิทธิ์ของผู้ใช้อื่น`, `Could not end ${programs.map(p => `${p.name} (${p.pid})`).join(', ')}: it may run with the rights of another user`));
  }

  /** The chat goes away, and with it the place where they are shown */
  async endOf(chat: string): Promise<void> {
    await Promise.all(this.list.filter(k => k.chat === chat).map(k => this.end(k.id).catch(() => {})));
    if (this.list.some(k => k.chat === chat)) {
      this.list = this.list.filter(k => k.chat !== chat);
      this.changed();
    }
  }

  /** They go on. Kit finds them again when it starts */
  close(): void {
    this.closed = true;
    if (this.clock) clearTimeout(this.clock);
  }

  /** all: also those of which every id is still there */
  private async look(all = false): Promise<void> {
    for (const kept of [...this.list]) {
      if (all || !kept.programs.every(p => exists(p.pid))) this.found(kept, await this.engines[kept.engine].still!(kept));
    }
    this.wait();
  }

  private wait(): void {
    if (this.clock) clearTimeout(this.clock);
    this.clock = this.list.length && !this.closed ? setTimeout(() => void this.look(), LOOK_MS) : null;
    this.clock?.unref();
  }

  private found(kept: Kept, programs: Program[]): void {
    if (!this.list.includes(kept)) return;
    kept.programs = programs;
    if (!programs.length) this.list = this.list.filter(k => k !== kept);
    this.changed();
  }

  private changed(): void {
    if (this.closed) return;
    this.store.set('left', JSON.stringify(this.list));
    this.tell(this.shown);
    this.wait();
  }
}

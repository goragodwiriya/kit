/** One terminal for each project, with the shell and all the rights of the person. The AI does not see or use it */
import path from 'node:path';
import {spawn, type IPty} from '@lydell/node-pty';
import type {News} from '../shared/types.ts';

/** Characters that the window has not shown yet: more than HIGH, and the program waits until there are LOW */
const HIGH = 400_000;
const LOW = 50_000;

const WINDOWS = process.platform === 'win32';

interface Terminal {
  pty: IPty;
  behind: number;
  waits: boolean;
}

export class Terminals {
  private readonly all = new Map<string, Terminal>();
  private readonly shell = WINDOWS ? 'powershell.exe' : process.env.SHELL || '/bin/bash';
  private readonly env: Record<string, string>;
  private readonly tell: (news: News) => void;

  constructor(o: {PATH: string; tell: (news: News) => void}) {
    const own = Object.entries(process.env).filter(([name, value]) => value !== undefined && !/^(ELECTRON_|KIT_|CHROME_|NODE_ENV$)/.test(name)) as [string, string][];
    this.env = {...Object.fromEntries(own), PATH: o.PATH, KIT_NODE: process.execPath, COLORTERM: 'truecolor', TERM_PROGRAM: 'Kit'};
    this.tell = o.tell;
  }

  /** Start it, or tell the one that runs how large it is now */
  open(project: string, cols: number, rows: number): void {
    const size = {cols: Math.max(2, Math.floor(cols)), rows: Math.max(1, Math.floor(rows))};
    const known = this.all.get(project);
    if (known) {
      known.pty.resize(size.cols, size.rows);
      return;
    }
    const pty = spawn(this.shell, [], {name: 'xterm-256color', ...size, cwd: project, env: this.env});
    const terminal: Terminal = {pty, behind: 0, waits: false};
    this.all.set(project, terminal);
    pty.onData(data => {
      terminal.behind += data.length;
      if (terminal.behind > HIGH && !terminal.waits) {
        terminal.waits = true;
        pty.pause();
      }
      this.tell({type: 'terminal', project, data});
    });
    pty.onExit(() => {
      if (this.all.get(project) !== terminal) return;
      this.all.delete(project);
      this.tell({type: 'terminalEnd', project});
    });
  }

  type(project: string, data: string): void {
    this.all.get(project)?.pty.write(data);
  }

  /** The window has shown this many characters */
  shown(project: string, count: number): void {
    const terminal = this.all.get(project);
    if (!terminal) return;
    terminal.behind = Math.max(0, terminal.behind - count);
    if (terminal.waits && terminal.behind < LOW) {
      terminal.waits = false;
      terminal.pty.resume();
    }
  }

  /** What runs in the terminal of this project, '' when the shell waits for a command */
  busy(project: string): string {
    if (WINDOWS) return ''; // nobody knows it there
    const name = this.all.get(project)?.pty.process || '';
    return path.basename(name) === path.basename(this.shell) ? '' : name;
  }

  get running(): string[] {
    return [...this.all.keys()].map(project => this.busy(project)).filter(Boolean);
  }

  end(project: string): void {
    const terminal = this.all.get(project);
    this.all.delete(project);
    terminal?.pty.kill();
  }

  close(): void {
    for (const project of [...this.all.keys()]) this.end(project);
  }
}

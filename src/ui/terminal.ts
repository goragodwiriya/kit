/** Shows the terminals of the projects. Loaded when the first one is opened */
import {FitAddon} from '@xterm/addon-fit';
import {Terminal, type ITheme} from '@xterm/xterm';
import {tr} from '../shared/words.ts';

interface Shell {
  box: HTMLElement;
  term: Terminal;
  fit: FitAddon;
  ended: boolean;
}
export interface Wire {
  open(project: string, cols: number, rows: number): Promise<unknown>;
  type(project: string, data: string): void;
  shown(project: string, count: number): void;
}

const COLORS: Record<'dark' | 'light', ITheme> = {
  dark: {background: '#0f1b20', foreground: '#e6eef0', cursor: '#58bccd', selectionBackground: '#0b728588', black: '#26383f', brightBlack: '#93a7ae'},
  light: {
    background: '#ffffff', foreground: '#0a2e38', cursor: '#0b7285', cursorAccent: '#ffffff', selectionBackground: '#0b728544', black: '#0a2e38', red: '#c92a2a', green: '#0a7d55', yellow: '#8a5a00', blue: '#0b5fa5',
    magenta: '#a3297a', cyan: '#0b7285', white: '#5b7178', brightBlack: '#5b7178', brightRed: '#c92a2a', brightGreen: '#0a7d55', brightYellow: '#8a5a00', brightBlue: '#0b5fa5', brightMagenta: '#a3297a', brightCyan: '#0b7285', brightWhite: '#0a2e38'
  }
};
const darkness = matchMedia('(prefers-color-scheme: dark)');

export class Terminals {
  private readonly all = new Map<string, Shell>();
  private readonly parent: HTMLElement;
  private readonly wire: Wire;
  private now = '';

  constructor(parent: HTMLElement, wire: Wire) {
    this.parent = parent;
    this.wire = wire;
    new ResizeObserver(() => this.fit()).observe(parent);
    darkness.addEventListener('change', () => this.all.forEach(s => (s.term.options.theme = COLORS[darkness.matches ? 'dark' : 'light'])));
  }

  async show(project: string, focus: boolean): Promise<void> {
    this.now = project;
    let shell = this.all.get(project);
    if (!shell) {
      const box = document.createElement('div');
      const term = new Terminal({fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--mono'), fontSize: 13, lineHeight: 1.25, scrollback: 10000, theme: COLORS[darkness.matches ? 'dark' : 'light']});
      const fit = new FitAddon();
      term.loadAddon(fit);
      const made: Shell = {box, term, fit, ended: false};
      shell = made;
      this.all.set(project, made);
      this.parent.replaceChildren(box);
      term.open(box);
      term.onData(data => {
        if (!made.ended) {
          this.wire.type(project, data);
        } else if (data === '\r') {
          made.ended = false;
          term.reset();
          void this.wire.open(project, term.cols, term.rows);
        }
      });
      term.attachCustomKeyEventHandler(event => {
        if (event.ctrlKey && event.shiftKey && event.code === 'KeyC') {
          if (event.type === 'keydown' && term.hasSelection()) void navigator.clipboard.writeText(term.getSelection());
          event.preventDefault();
          return false;
        }
        return !(event.ctrlKey && event.code === 'Backquote'); // closes the panel
      });
      fit.fit();
      await this.wire.open(project, term.cols, term.rows);
      term.onResize(({cols, rows}) => !made.ended && void this.wire.open(project, cols, rows));
    } else if (this.parent.firstChild !== shell.box) {
      this.parent.replaceChildren(shell.box);
    }
    this.fit();
    if (focus) shell.term.focus();
  }

  private fit(): void {
    const shell = this.all.get(this.now);
    if (shell && this.parent.clientWidth > 40 && this.parent.clientHeight > 40) shell.fit.fit();
  }

  data(project: string, data: string): void {
    this.all.get(project)?.term.write(data, () => this.wire.shown(project, data.length));
  }

  ended(project: string): void {
    const shell = this.all.get(project);
    if (!shell) return;
    shell.ended = true;
    shell.term.write(`\r\n${tr('\x1b[2mเทอร์มินัลปิดแล้ว กด Enter เพื่อเปิดใหม่\x1b[0m\r', '\x1b[2mThe terminal has ended. Press Enter to open it again\x1b[0m\r')}\n`);
  }

  /** What is selected, else what is on the screen now */
  get text(): string {
    const term = this.all.get(this.now)?.term;
    if (!term) return '';
    if (term.hasSelection()) return term.getSelection();
    const {active} = term.buffer;
    return Array.from({length: term.rows}, (_, i) => active.getLine(active.baseY + i)?.translateToString(true) || '').join('\n');
  }
}

/** The panel beside a chat in a project: its files, what git says has changed, and a terminal */
import type {Bridge, Changed, Entry, GitState, News} from '../shared/types.ts';
import {diffHtml, draw} from './blocks.ts';
import {$, ask, confirm, esc, icon, toast} from './dom.ts';
import type {Editor} from './editor.ts';
import type {Terminals} from './terminal.ts';

export type Tool = 'files' | 'git' | 'terminal';
interface Hooks {
  call: Bridge['call'];
  run(work: Promise<unknown>): void;
  /** Put this into the box of the chat */
  quote(text: string): void;
  /** The panel was opened or closed */
  shown(): void;
}
/** The file that is open in a project */
interface Opened {
  file: string;
  state: Editor['state'];
  /** What the file held when it was read or written last */
  text: string;
  seen: string;
  dirty: boolean;
}
interface Tree {
  entries: Map<string, Entry[]>;
  open: Set<string>;
}

const WHAT: Record<Changed['what'], string> = {new: 'ใหม่', changed: 'แก้', deleted: 'ลบ', conflict: 'ชนกัน'};
const fence = (text: string, lang = ''): string => {
  const ticks = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map(m => m[0].length + 1)));
  return `${ticks}${lang}\n${text.replace(/\n+$/, '')}\n${ticks}\n`;
};

export class Tools {
  /** Folder of the project the panel shows, '' while it is closed */
  project = '';
  tool: Tool = 'files';
  /** The one it showed before it was closed */
  private last = '';
  private readonly o: Hooks;
  private readonly trees = new Map<string, Tree>();
  private readonly files = new Map<string, Opened>();
  private editor: Editor | null = null;
  private terminals: Terminals | null = null;
  private changes: GitState | null = null;
  private finding = 0;

  constructor(o: Hooks) {
    this.o = o;
    const {run} = o;
    $('tools').querySelectorAll<HTMLElement>('header [data-tool]').forEach(b => (b.onclick = () => run(this.show(this.project, b.dataset.tool as Tool))));
    $('tools_close').onclick = () => this.close();
    $('tools').addEventListener('keydown', e => {
      if (e.key !== 'Escape' || (e.target as Element).closest('#terminal, #editor, dialog')) return;
      e.stopPropagation();
      this.close();
    });
    let typing: ReturnType<typeof setTimeout>;
    $('file_find').addEventListener('input', () => {
      clearTimeout(typing);
      typing = setTimeout(() => run(this.drawFiles()), 150);
    });
    $('file_new').onclick = () => run(this.create());
    $('tree').addEventListener('click', e => {
      const button = (e.target as Element).closest<HTMLElement>('button');
      if (button?.dataset.file) run(this.edit(button.dataset.file));
      else if (button?.dataset.folder) run(this.fold(button.dataset.folder));
    });
    $('edit_back').onclick = () => run(this.leave().then(left => (left ? this.show(this.project, 'files') : undefined)));
    $('edit_save').onclick = () => run(this.save());
    $('edit_code').onclick = () => run(o.call('openPath', {path: `${this.project}/${this.files.get(this.project)!.file}`, how: 'code'}));
    $('edit_quote').onclick = () => {
      const {file} = this.files.get(this.project)!;
      const part = this.editor!.selection;
      o.quote(part ? `${file} บรรทัด ${part.from}${part.to > part.from ? `–${part.to}` : ''}:\n${fence(part.text, file.split('.').pop())}` : `ไฟล์ ${file}: `);
    };
    $('edit_note').addEventListener('click', e => {
      const what = (e.target as HTMLElement).dataset.note;
      if (what === 'load') run(this.load(this.files.get(this.project)!.file));
      else if (what === 'write') run(this.save(true));
    });
    $('terminal_quote').onclick = () => {
      const text = this.terminals?.text.trim();
      if (text) o.quote(`ผลในเทอร์มินัล:\n${fence(text)}`);
    };
    this.listenGit();
    window.addEventListener('focus', () => this.refresh());
  }

  /** Files with changes that are not saved */
  private tellUnsaved(): void {
    void this.o.call('unsaved', {count: [...this.files.values()].filter(f => f.dirty).length});
  }

  // ---- Opening and closing ------------------------------------------------------
  async show(project: string, tool = this.tool, focus = true): Promise<void> {
    if (!project) {
      this.close();
      return;
    }
    this.keep();
    if (project !== this.last) {
      this.last = project;
      this.changes = null;
      $('tool_git').textContent = '';
      $<HTMLInputElement>('file_find').value = '';
    }
    this.project = project;
    this.tool = tool;
    const file = tool === 'files' ? this.files.get(project) : undefined;
    $('tools').hidden = false;
    $('tools_name').textContent = project.split(/[\\/]/).pop()!;
    $('tools').querySelectorAll('header [data-tool]').forEach(b => b.setAttribute('aria-pressed', String((b as HTMLElement).dataset.tool === tool)));
    $('tool_files').hidden = tool !== 'files' || !!file;
    $('tool_edit').hidden = !file;
    $('tool_git').hidden = tool !== 'git';
    $('tool_terminal').hidden = tool !== 'terminal';
    this.o.shown();
    if (file) {
      this.editor!.show(file.state);
      this.drawEdit();
      await this.look();
    } else if (tool === 'files') {
      await this.drawFiles();
    } else if (tool === 'git') {
      await this.drawGit();
    } else {
      await this.openTerminal(focus);
    }
  }

  close(): void {
    if (!this.project) return;
    this.keep();
    this.project = '';
    $('tools').hidden = true;
    this.o.shown();
  }

  toggle(project: string, tool: Tool): Promise<void> | void {
    return this.project && this.tool === tool ? this.close() : this.show(project, tool);
  }

  /** The files may have changed: the AI is done, or the person comes back from another program */
  refresh(project = this.project): void {
    const tree = this.trees.get(project);
    if (tree) tree.entries.clear();
    if (!project || project !== this.project) return;
    if (this.tool === 'git') this.o.run(this.drawGit());
    else if (this.tool === 'files') this.o.run(this.files.has(project) ? this.look() : this.drawFiles());
  }

  // ---- Files ----------------------------------------------------------------------
  private async drawFiles(): Promise<void> {
    const {project} = this;
    const text = $<HTMLInputElement>('file_find').value.trim();
    const turn = ++this.finding;
    let html: string;
    if (text) {
      const found = await this.o.call('findFiles', {project, text});
      html = found.map(f => {
        const at = f.lastIndexOf('/') + 1;
        return `<button type="button" data-file="${esc(f)}" title="${esc(f)}">${icon('file')}<span>${esc(f.slice(at))} <small>${esc(f.slice(0, at))}</small></span></button>`;
      }).join('') || '<p>ไม่พบไฟล์ที่มีชื่อนี้</p>';
    } else {
      let tree = this.trees.get(project);
      if (!tree) this.trees.set(project, tree = {entries: new Map(), open: new Set()});
      const {entries, open} = tree;
      const branch = async (folder: string): Promise<string> => {
        if (!entries.has(folder)) entries.set(folder, await this.o.call('folder', {project, folder}).catch(() => []));
        const rows = await Promise.all(entries.get(folder)!.map(async e => {
          const path = folder ? `${folder}/${e.name}` : e.name;
          if (!e.folder) return `<button type="button" data-file="${esc(path)}">${icon('file')}<span>${esc(e.name)}</span></button>`;
          const isOpen = open.has(path);
          return `<button type="button" data-folder="${esc(path)}" aria-expanded="${isOpen}">${icon('chevron')}<span>${esc(e.name)}</span></button>${isOpen ? `<div>${await branch(path)}</div>` : ''}`;
        }));
        return rows.join('');
      };
      html = await branch('') || '<p>โฟลเดอร์นี้ยังไม่มีไฟล์</p>';
    }
    if (turn !== this.finding || project !== this.project) return;
    const at = (document.activeElement as HTMLElement)?.dataset?.folder;
    $('tree').innerHTML = html;
    if (at) $('tree').querySelector<HTMLElement>(`[data-folder="${CSS.escape(at)}"]`)?.focus();
  }

  private async fold(folder: string): Promise<void> {
    const {open} = this.trees.get(this.project)!;
    if (!open.delete(folder)) open.add(folder);
    await this.drawFiles();
  }

  private async create(): Promise<void> {
    const {project} = this;
    const file = await ask<string>({
      title: 'ไฟล์ใหม่', ok: 'สร้าง', body: '<label>ชื่อไฟล์ จากโฟลเดอร์ของโปรเจ็ค<input name="file" maxlength="500" placeholder="เช่น modules/shop/cart.php" autofocus></label>',
      read: async form => {
        const name = String(new FormData(form).get('file')).trim().replace(/^\/+/, '');
        if (!name || name.endsWith('/')) throw new Error('ใส่ชื่อไฟล์');
        if (await this.o.call('writeFile', {project, file: name, text: '', seen: ''}) === null) throw new Error('มีไฟล์ชื่อนี้อยู่แล้ว');
        return name;
      }
    });
    if (!file) return;
    this.trees.get(project)?.entries.clear();
    await this.edit(file);
  }

  // ---- The editor -------------------------------------------------------------------
  /** Keep what is in the editor, before it shows something else */
  private keep(): void {
    const file = this.files.get(this.project);
    if (file && this.editor && !$('tool_edit').hidden) file.state = this.editor.state;
  }

  /** Ask before changes are lost. false: the person wants to stay */
  private async leave(): Promise<boolean> {
    const file = this.files.get(this.project);
    if (!file) return true;
    if (file.dirty && !await confirm('ยังไม่ได้บันทึก', `ทิ้งการแก้ใน ${file.file} หรือไม่`, 'ทิ้งการแก้', true)) return false;
    this.files.delete(this.project);
    $('tool_edit').hidden = true;
    this.tellUnsaved();
    return true;
  }

  /** Open a file of the project in the editor */
  async edit(file: string, project = this.project): Promise<void> {
    if (project !== this.project) await this.show(project, 'files');
    if (this.files.get(project)?.file !== file) {
      if (!await this.leave()) return;
      await this.load(file);
    }
    await this.show(project, 'files');
    this.editor!.focus();
  }

  private async load(file: string): Promise<void> {
    const {project} = this;
    const [{Editor: Make}, {text, seen}] = await Promise.all([import('./editor.ts'), this.o.call('readFile', {project, file})]);
    this.editor ||= new Make($('editor'), {changed: () => this.changed(), save: () => this.o.run(this.save())});
    const known = this.files.get(project);
    if (known?.file === file) { // the same file again: what it holds now
      Object.assign(known, {text, seen});
      this.editor.replace(text);
      this.changed();
      this.note('');
    } else {
      this.files.set(project, {file, state: this.editor.make(file, text), text, seen, dirty: false});
    }
  }

  private changed(): void {
    const file = this.files.get(this.project);
    if (!file) return;
    const dirty = this.editor!.text() !== file.text;
    if (dirty === file.dirty) return;
    file.dirty = dirty;
    this.drawEdit();
    this.tellUnsaved();
  }

  private drawEdit(): void {
    const {file, dirty} = this.files.get(this.project)!;
    $('edit_name').innerHTML = `${dirty ? '<i class="dot is-ask" title="ยังไม่ได้บันทึก"></i>' : ''}${esc(file)}`;
    $('edit_name').title = file;
    $<HTMLButtonElement>('edit_save').disabled = !dirty;
  }

  private note(html: string): void {
    $('edit_note').hidden = !html;
    $('edit_note').innerHTML = html;
  }

  /** Has somebody else, such as the AI, changed the file? */
  private async look(): Promise<void> {
    const {project} = this;
    const file = this.files.get(project)!;
    const there = await this.o.call('readFile', {project, file: file.file}).catch(() => null);
    if (this.files.get(project) !== file || project !== this.project) return;
    if (!there) this.note('ไม่พบไฟล์นี้แล้ว ถ้าบันทึก ไฟล์จะถูกสร้างใหม่ <button type="button" class="btn" data-note="write">สร้างใหม่</button>');
    else if (there.seen === file.seen) this.note('');
    else if (file.dirty) this.noteChanged();
    else await this.load(file.file);
  }

  private noteChanged(): void {
    this.note('ไฟล์นี้ถูกแก้จากที่อื่นหลังจากที่คุณเปิด <button type="button" class="btn" data-note="load">ใช้ของใหม่ ทิ้งที่แก้</button> <button type="button" class="btn" data-note="write">บันทึกทับ</button>');
  }

  private async save(anyway = false): Promise<void> {
    const {project} = this;
    const file = this.files.get(project);
    if (!file || !(file.dirty || anyway)) return;
    const text = this.editor!.text();
    const seen = await this.o.call('writeFile', {project, file: file.file, text, seen: anyway ? null : file.seen});
    if (seen === null) {
      this.noteChanged();
      return;
    }
    Object.assign(file, {text, seen});
    if (project !== this.project) {
      file.dirty = false;
      this.tellUnsaved();
      return;
    }
    this.note('');
    this.changed();
  }

  // ---- Git --------------------------------------------------------------------------
  private listenGit(): void {
    const box = $('tool_git');
    const {run} = this.o;
    box.innerHTML = '';
    box.addEventListener('toggle', e => {
      const row = e.target as HTMLDetailsElement;
      if (row.open && row.dataset.file !== undefined) run(this.drawDiff(row));
      else if (row.open && row.dataset.commit) run(this.drawDiff(row));
    }, true);
    box.addEventListener('change', () => this.drawCommit());
    box.addEventListener('input', () => this.drawCommit());
    box.addEventListener('click', e => {
      const what = (e.target as Element).closest<HTMLElement>('[data-git]')?.dataset.git;
      const {quote} = this.o;
      if (what === 'refresh') run(this.drawGit());
      else if (what === 'commit') run(this.commit());
      else if (what === 'check') quote('ตรวจการแก้ไขที่ยังไม่ได้ commit ว่ามีบั๊กหรือสิ่งที่ลืมไหม');
      else if (what === 'let') quote(`commit ${this.chosen().length === this.changes!.changed.length ? 'การแก้ไขทั้งหมดที่ยังไม่ได้ commit' : 'เฉพาะไฟล์เหล่านี้: ' + this.chosen().join(', ')} เขียนข้อความให้ตามแบบของ commit ก่อน ๆ`);
      else if (what === 'open') run(this.edit((e.target as Element).closest<HTMLElement>('details')!.dataset.file!));
      else if (what === 'all') {
        const boxes = [...box.querySelectorAll<HTMLInputElement>('summary input')];
        const on = boxes.some(b => !b.checked);
        boxes.forEach(b => (b.checked = on));
        this.drawCommit();
      }
    });
  }

  private chosen(): string[] {
    return [...$('tool_git').querySelectorAll<HTMLInputElement>('summary input:checked')].map(b => b.value);
  }

  private async drawGit(): Promise<void> {
    const {project} = this;
    const git = await this.o.call('git', {project});
    if (project !== this.project) return;
    this.changes = git;
    const box = $('tool_git');
    if (!git) {
      box.innerHTML = '<p class="comment">โปรเจ็คนี้ไม่ได้ใช้ git ถ้าต้องการเริ่มใช้ พิมพ์ <code>git init</code> ในเทอร์มินัล</p>';
      return;
    }
    if (!box.querySelector('.changes')) {
      box.innerHTML = '<div class="row branch"></div><div class="changes"></div><textarea rows="2" maxlength="5000" placeholder="ข้อความ commit" aria-label="ข้อความ commit"></textarea>'
        + `<div class="row"><button type="button" class="btn is-main" data-git="commit"></button><button type="button" class="btn" data-git="let">ให้ AI commit ให้</button><button type="button" class="btn" data-git="check">ให้ AI ตรวจ</button></div><h3>commit ล่าสุด</h3><div class="commits"></div>`;
    }
    const away = [git.ahead ? `ยังไม่ได้ push ${git.ahead} commit` : '', git.behind ? `ตามหลัง ${git.upstream} ${git.behind} commit` : ''].filter(Boolean).join(' · ');
    box.querySelector('.branch')!.innerHTML = `<span class="grow">${icon('git')} <b>${esc(git.branch === '(detached)' ? 'ไม่ได้อยู่บน branch' : git.branch)}</b> <small>${esc(away)}</small></span>`
      + (git.changed.length > 1 ? '<button type="button" class="btn" data-git="all">เลือกทั้งหมด / ไม่เลือก</button>' : '') + `<button type="button" class="tool" data-git="refresh" title="อ่านใหม่">${icon('refresh')}</button>`;
    // draw() keeps what has not changed as it is: also what is open and what is chosen. By name, as files come and go in the middle
    const off = new Set([...box.querySelectorAll<HTMLInputElement>('summary input:not(:checked)')].map(b => b.value));
    const open = new Set([...box.querySelectorAll<HTMLElement>('.changes details[open]')].map(d => d.dataset.file));
    draw(box.querySelector('.changes')!, git.changed.length ? [...git.changed.map(c => `<details data-file="${esc(c.path)}"><summary><input type="checkbox" value="${esc(c.path)}" aria-label="เลือก ${esc(c.path)}" checked><i class="is-${c.what}">${WHAT[c.what]}</i><span>${esc(c.path)}</span></summary><div></div></details>`),
      ...(git.more ? [`<p class="comment">และอีก ${git.more} ไฟล์ ซึ่งไม่ได้แสดง</p>`] : [])] : ['<p class="comment">ไม่มีการแก้ไขที่ยังไม่ได้ commit</p>']);
    for (const row of box.querySelectorAll<HTMLDetailsElement>('.changes details')) {
      row.querySelector('input')!.checked = !off.has(row.dataset.file!);
      const was = row.open;
      row.open = open.has(row.dataset.file);
      if (row.open && was) this.o.run(this.drawDiff(row)); // the others are drawn when they open
    }
    draw(box.querySelector('.commits')!, git.log.map(c => `<details data-commit="${esc(c.id)}"><summary><code>${esc(c.id)}</code><span>${esc(c.title)}</span><small title="${esc(c.by)}">${new Date(c.at).toLocaleString('th', {day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'})}</small></summary><div></div></details>`));
    this.drawCommit();
  }

  private drawCommit(): void {
    const button = $('tool_git').querySelector<HTMLButtonElement>('[data-git=commit]');
    if (!button) return;
    const count = this.chosen().length;
    button.textContent = count ? `Commit ${count} ไฟล์` : 'Commit';
    button.disabled = !count || !$('tool_git').querySelector('textarea')!.value.trim();
    $('tool_git').querySelectorAll<HTMLButtonElement>('[data-git=let], [data-git=check]').forEach(b => (b.disabled = !count));
  }

  private async drawDiff(row: HTMLDetailsElement): Promise<void> {
    const {file, commit} = row.dataset;
    const lines = await this.o.call('gitDiff', {project: this.project, file, commit});
    const there = file && this.changes?.changed.find(c => c.path === file)?.what !== 'deleted';
    row.lastElementChild!.innerHTML = (there ? '<p><button type="button" class="btn" data-git="open">เปิดไฟล์</button></p>' : '') + diffHtml(lines);
  }

  private async commit(): Promise<void> {
    const {project} = this;
    const box = $('tool_git').querySelector('textarea')!;
    const button = $('tool_git').querySelector<HTMLButtonElement>('[data-git=commit]')!;
    button.disabled = true;
    try {
      const id = await this.o.call('commit', {project, files: this.chosen(), message: box.value});
      box.value = '';
      toast(`commit แล้ว: ${id}`);
    } finally {
      if (project === this.project) await this.drawGit();
    }
  }

  // ---- Terminal -----------------------------------------------------------------------
  private async openTerminal(focus: boolean): Promise<void> {
    const {call, run} = this.o;
    const {Terminals: Make} = await import('./terminal.ts');
    this.terminals ||= new Make($('terminal'), {
      open: (project, cols, rows) => call('terminal', {project, cols, rows}),
      type: (project, data) => run(call('type', {project, data})),
      shown: (project, count) => void call('shown', {project, count})
    });
    await this.terminals.show(this.project, focus);
  }

  hear(news: News): void {
    if (news.type === 'terminal') this.terminals?.data(news.project, news.data);
    else if (news.type === 'terminalEnd') this.terminals?.ended(news.project);
  }
}

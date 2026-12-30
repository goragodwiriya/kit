/** The Git part of the panel: what has changed, the last commits, and the commands that are used every day */
import type {Branch, Bridge, Changed, GitState, GitWork} from '../shared/types.ts';
import {locale, many, tr} from '../shared/words.ts';
import {diffHtml, draw} from './blocks.ts';
import {$, ask, confirm, esc, icon, toast, type Icon} from './dom.ts';

interface Hooks {
  call: Bridge['call'];
  run(work: Promise<unknown>): void;
  quote(text: string): void;
  risks(project: string): string[];
  /** Folder of the project the panel shows */
  project(): string;
  edit(file: string): void;
  terminal(): void;
  /** Whether the project uses git, as it is now */
  uses(project: string, git: boolean): void;
  /** Files or commits are others now: draw again */
  changed(project: string): void;
}

const WHAT: Record<Changed['what'], string> = {new: tr('ใหม่', 'new'), changed: tr('แก้', 'edited'), deleted: tr('ลบ', 'deleted'), conflict: tr('ชนกัน', 'conflict')};
const when = (at: string): string => new Date(at).toLocaleString(locale(), {day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'});

export class GitView {
  private readonly o: Hooks;
  private readonly box = $('tool_git');
  private state: GitState | null = null;
  /** By project: the command that runs, and why the last one did not work */
  private readonly busy = new Map<string, string>();
  private readonly problems = new Map<string, string>();
  /** By project: the command that did not work began the merge that the panel tells about */
  private readonly met = new Set<string>();

  constructor(o: Hooks) {
    this.o = o;
    const {box} = this;
    box.addEventListener('toggle', e => {
      const row = e.target as HTMLDetailsElement;
      if (row.open && (row.dataset.file !== undefined || row.dataset.commit)) o.run(this.drawDiff(row));
    }, true);
    box.addEventListener('change', () => this.drawCommit());
    box.addEventListener('input', () => this.drawCommit());
    box.addEventListener('click', e => {
      const button = (e.target as Element).closest<HTMLElement>('[data-git]');
      if (button) o.run(Promise.resolve(this.press(button.dataset.git!, button)));
    });
  }

  /** Another project is shown */
  clear(): void {
    this.state = null;
    this.box.textContent = '';
  }

  private press(what: string, button: HTMLElement): void | Promise<unknown> {
    const {quote, project} = this.o;
    const {state} = this;
    if (what === 'refresh') return this.do(state?.remotes.length ? {do: 'fetch'} : null, tr('ดูของใหม่บนเซิร์ฟเวอร์', 'Looking for news on the server'));
    if (what === 'init') return this.init();
    if (what === 'connect') return this.connect();
    if (what === 'branches') return this.branches();
    if (what === 'pull') return this.pull();
    if (what === 'push') return this.push();
    if (what === 'more') return this.more();
    if (what === 'commit') return this.commit();
    if (what === 'both') return this.commit().then(done => (done ? this.push() : undefined));
    if (what === 'continue') return this.do({do: 'continue'}, tr('รวมต่อ', 'Finishing the merge'));
    if (what === 'abort') return this.abort();
    if (what === 'stop') return this.o.call('gitStop', {project: project()});
    if (what === 'terminal') return this.o.terminal();
    if (what === 'open') return this.o.edit(button.closest<HTMLElement>('details')!.dataset.file!);
    if (what === 'close') {
      this.problems.delete(project());
      this.drawTop();
    } else if (what === 'ask') {
      quote(tr(`คำสั่ง git นี้ไม่สำเร็จ ดูให้หน่อยว่าเพราะอะไรและควรทำอย่างไร:\n\`\`\`\n${this.problems.get(project())}\n\`\`\`\n`, `This git command failed. Find out why, and what to do:\n\`\`\`\n${this.problems.get(project())}\n\`\`\`\n`));
    } else if (what === 'solve') {
      const files = state!.changed.filter(c => c.what === 'conflict').map(c => c.path).join(', ');
      quote(tr(`แก้ที่ชนกันในไฟล์เหล่านี้ ให้ได้สิ่งที่ทั้งสองฝั่งต้องการครบ แล้วบอกว่าเลือกอะไรเพราะอะไร ยังไม่ต้อง commit: ${files}`, `Solve the conflicts in these files so that what both sides wanted is there, and tell me what you chose and why. Do not commit yet: ${files}`));
    } else if (what === 'check') {
      quote(tr('ตรวจการแก้ไขที่ยังไม่ได้ commit ว่ามีบั๊กหรือสิ่งที่ลืมไหม', 'Check the changes that are not committed yet for bugs and for things I forgot'));
    } else if (what === 'let') {
      const files = this.chosen();
      quote(files.length === state!.changed.length ? tr('commit การแก้ไขทั้งหมดที่ยังไม่ได้ commit เขียนข้อความให้ตามแบบของ commit ก่อน ๆ', 'Commit all changes that are not committed yet, with a message like those of the commits before')
        : tr(`commit เฉพาะไฟล์เหล่านี้: ${files.join(', ')} เขียนข้อความให้ตามแบบของ commit ก่อน ๆ`, `Commit only these files: ${files.join(', ')} with a message like those of the commits before`));
    } else if (what === 'all') {
      const boxes = [...this.box.querySelectorAll<HTMLInputElement>('summary input')];
      const on = boxes.some(b => !b.checked);
      boxes.forEach(b => (b.checked = on));
      this.drawCommit();
    }
  }

  // ---- Commands ----------------------------------------------------------------
  /** Runs a command; what went wrong stays in the panel. null: only look again. Gives what git told, null when it did not work */
  private async do(work: GitWork | null, name: string): Promise<string | null> {
    const project = this.o.project();
    if (this.busy.has(project)) return null;
    this.problems.delete(project);
    this.met.delete(project);
    try {
      if (!work) return '';
      this.busy.set(project, name);
      this.drawTop();
      const told = await this.o.call('gitWork', {project, work});
      if (work.do !== 'uncommit') toast(told);
      return told;
    } catch (e) {
      this.problems.set(project, (e as Error).message);
      if (['pull', 'merge', 'unstash'].includes(work!.do)) this.met.add(project);
      return null;
    } finally {
      this.busy.delete(project);
      this.o.changed(project);
    }
  }

  /** Asks before files change, when there is something to say. false: better not */
  private async sure(title: string, text: string, ok: string, danger = false): Promise<boolean> {
    const all = [text, ...this.o.risks(this.o.project())].filter(Boolean);
    return !all.length || confirm(title, all.join(' '), ok, danger);
  }

  private async init(): Promise<void> {
    const text = tr('git จำทุกรุ่นที่ commit ไว้ในโฟลเดอร์นี้ จึงย้อนกลับได้เสมอ ถ้ายังไม่มี .gitignore Kit สร้างให้ เพื่อกัน node_modules และไฟล์รหัสผ่าน .env ไม่ให้ติดไป', 'Git remembers every version that you commit in this folder, so you can always go back. If there is no .gitignore yet, Kit makes one that keeps node_modules and .env files with passwords out.');
    if (await confirm(tr('เริ่มใช้ git กับโปรเจ็คนี้', 'Use git for this project'), text, tr('เริ่มใช้', 'Start'))) await this.do({do: 'init'}, tr('เริ่มใช้ git', 'Starting git'));
  }

  private async connect(): Promise<void> {
    const url = await ask<string>({
      title: tr('ต่อกับเซิร์ฟเวอร์ git', 'Connect to a git server'), ok: tr('ต่อ', 'Connect'),
      body: `<p>${tr('สร้าง repo เปล่าที่ GitHub, GitLab หรือเซิร์ฟเวอร์ของคุณ แล้ววางที่อยู่ที่นี่', 'Make an empty repository on GitHub, GitLab or a server of your own, and paste its address here.')} <a href="https://github.com/new" target="_blank">${tr('สร้างที่ GitHub', 'Make one on GitHub')}</a></p>`
        + `<label>${tr('ที่อยู่', 'Address')}<input name="url" maxlength="1000" placeholder="https://github.com/name/project.git" autofocus></label>`,
      read: form => String(new FormData(form).get('url')).trim() || undefined
    });
    if (url) await this.do({do: 'remote', url}, tr('ต่อกับเซิร์ฟเวอร์', 'Connecting to the server'));
  }

  private async pull(): Promise<void> {
    if (await this.sure('Pull', '', 'Pull')) await this.do({do: 'pull'}, 'Pull');
  }

  private async push(): Promise<void> {
    const {branch, upstream, remotes} = this.state!;
    let remote = remotes.includes('origin') ? 'origin' : remotes[0];
    if (!upstream) {
      const chosen = await ask<string>({
        title: tr(`Push branch ${branch} ครั้งแรก`, `Push the branch ${branch} for the first time`), ok: 'Push',
        body: `<p>${esc(tr(`branch นี้ยังไม่มีบนเซิร์ฟเวอร์ Kit สร้างให้และส่ง commit ทั้งหมดขึ้นไป`, 'The server does not have this branch yet. Kit makes it there and sends all of its commits.'))}</p>`
          + `<label>${tr('เซิร์ฟเวอร์', 'Server')}<select name="remote">${remotes.map(r => `<option${r === remote ? ' selected' : ''}>${esc(r)}</option>`).join('')}</select></label>`,
        read: form => String(new FormData(form).get('remote'))
      });
      if (!chosen) return;
      remote = chosen;
    }
    await this.do({do: 'push', remote}, 'Push');
  }

  private async abort(): Promise<void> {
    if (await this.sure(tr('ยกเลิกการรวม', 'Give up the merge'), tr('ทุกไฟล์จะกลับเป็นแบบก่อนเริ่มรวม สิ่งที่แก้ระหว่างรวมหายไป', 'All files go back to what they were before the merge. What you changed since then is lost.'), tr('ยกเลิกการรวม', 'Give up the merge'), true)) {
      await this.do({do: 'abort'}, tr('ยกเลิกการรวม', 'Giving up the merge'));
    }
  }

  private async branches(): Promise<void> {
    const list = await this.o.call('branches', {project: this.o.project()});
    const nameOf = (b: Branch): string => (b.remote ? `${b.remote}/${b.name}` : b.name);
    const row = (b: Branch): string => `<div class="pick" data-branch="${esc(nameOf(b))}"><button type="button" data-do="switch"${b.now ? ' disabled' : ''}>${icon(b.now ? 'check' : b.remote ? 'globe' : 'branch')}<span><b>${esc(nameOf(b))}</b><small>${esc(`${when(b.at)} · ${b.title}`)}</small></span></button>`
      + (b.now ? '' : `<button type="button" class="btn" data-do="merge" title="${esc(tr(`เอา commit ของ ${nameOf(b)} เข้ามาใน ${this.state!.branch}`, `Bring the commits of ${nameOf(b)} into ${this.state!.branch}`))}">${tr('รวมเข้ามา', 'Merge')}</button>`) + '</div>';
    const work = await ask<GitWork>({
      title: 'Branch', ok: tr('สร้าง branch ใหม่', 'Make a new branch'),
      body: (list.length > 8 ? `<input type="search" placeholder="${tr('ค้นหา branch', 'Find a branch')}" aria-label="${tr('ค้นหา branch', 'Find a branch')}" autofocus>` : '') + `<div class="picks">${list.map(row).join('')}</div>`
        + `<label>${tr('branch ใหม่ เริ่มจากตรงนี้ การแก้ที่ยังไม่ได้ commit ตามไปด้วย', 'A new branch from here; changes that are not committed come along')}<input name="branch" maxlength="200" placeholder="${tr('เช่น new-menu', 'such as new-menu')}"></label>`,
      read: form => {
        const branch = String(new FormData(form).get('branch')).trim();
        if (!branch) throw new Error(tr('ใส่ชื่อ branch ใหม่', 'Write the name of the new branch'));
        return {do: 'switch', branch, isNew: true};
      },
      ready: (form, close) => {
        form.querySelector('.picks')!.addEventListener('click', e => {
          const what = (e.target as Element).closest<HTMLElement>('[data-do]')?.dataset.do;
          if (what) close({do: what as 'switch' | 'merge', branch: (e.target as Element).closest<HTMLElement>('.pick')!.dataset.branch!});
        });
        form.querySelector('[type=search]')?.addEventListener('input', e => {
          const text = (e.target as HTMLInputElement).value.trim().toLowerCase();
          form.querySelectorAll<HTMLElement>('.pick').forEach(p => (p.hidden = !p.dataset.branch!.toLowerCase().includes(text)));
        });
      }
    });
    if (work?.do === 'merge') {
      const text = tr(`เอา commit ของ ${work.branch} เข้ามาใน ${this.state!.branch}`, `Bring the commits of ${work.branch} into ${this.state!.branch}.`);
      if (await this.sure(tr('รวม branch', 'Merge a branch'), text, tr('รวมเข้ามา', 'Merge'))) await this.do(work, tr('รวม branch', 'Merging'));
    } else if (work?.do === 'switch' && (work.isNew || await this.sure(tr('เปลี่ยน branch', 'Switch the branch'), '', tr('เปลี่ยน', 'Switch')))) {
      await this.do(work, tr('เปลี่ยน branch', 'Switching the branch'));
    }
  }

  /** What is not needed every day, each with a word on what it does */
  private async more(): Promise<void> {
    const {changed, stashes, remotes, log, doing} = this.state!;
    const files = this.chosen();
    const choices: [string, Icon, string, string, boolean][] = [
      ['stash', 'inward', tr('พักการแก้ไว้ (stash)', 'Put the changes aside (stash)'), tr('เก็บทุกอย่างที่ยังไม่ได้ commit ไว้ก่อน แล้วเอากลับมาทีหลังได้', 'Everything that is not committed is kept away, and you can bring it back later'), !!changed.length && !doing && !!log.length],
      ['unstash', 'outward', tr('เอาที่พักไว้กลับมา', 'Bring back what was put aside'), stashes.length ? tr(`มี ${stashes.length} ชุด`, `${many(stashes.length, 'set')} of changes`) : tr('ยังไม่มีอะไรพักไว้', 'Nothing was put aside'), !!stashes.length && !doing],
      ['uncommit', 'undo', tr('ถอน commit ล่าสุด', 'Undo the last commit'), tr('ไฟล์ยังเหมือนเดิม กลับมาเป็นการแก้ที่ยังไม่ได้ commit ใช้ได้เมื่อยังไม่ได้ push', 'Files stay as they are and count as not committed again. Only while it is not pushed'), !!log.length && !doing],
      ['discard', 'trash', tr(`ทิ้งการแก้ของไฟล์ที่เลือก (${files.length})`, `Discard the changes of the chosen files (${files.length})`), tr('กลับไปเป็นแบบ commit ล่าสุด', 'Back to what they were in the last commit'), !!files.length && !doing],
      ['connect', 'plug', tr('ต่อกับเซิร์ฟเวอร์ git', 'Connect to a git server'), tr('GitHub, GitLab หรือเซิร์ฟเวอร์ของคุณ เพื่อ push และ pull', 'GitHub, GitLab or a server of your own, to push and pull'), !remotes.length]
    ];
    const what = await ask<string>({
      title: tr('คำสั่ง Git', 'Git commands'),
      body: `<div class="picks">${choices.filter(([id]) => id !== 'connect' || !remotes.length).map(([id, sign, name, about, on]) => `<div class="pick"><button type="button" data-do="${id}"${on ? '' : ' disabled'}>${icon(sign)}<span><b>${name}</b><small>${about}</small></span></button></div>`).join('')}</div>`,
      ready: (form, close) => form.querySelector('.picks')!.addEventListener('click', e => {
        const chosen = (e.target as Element).closest<HTMLElement>('[data-do]')?.dataset.do;
        if (chosen) close(chosen);
      })
    });
    if (what === 'connect') await this.connect();
    else if (what === 'stash') {
      if (await this.sure(tr('พักการแก้ไว้', 'Put the changes aside'), '', tr('พักไว้', 'Put aside'))) await this.do({do: 'stash'}, 'Stash');
    } else if (what === 'unstash') await this.unstash();
    else if (what === 'uncommit') {
      if (!await confirm(tr('ถอน commit ล่าสุด', 'Undo the last commit'), `${log[0].id} ${log[0].title}`, tr('ถอน commit', 'Undo the commit'))) return;
      const message = await this.do({do: 'uncommit'}, tr('ถอน commit', 'Undoing the commit'));
      const text = this.box.querySelector('textarea');
      if (message && text && !text.value.trim()) text.value = message;
    } else if (what === 'discard') {
      const [some, fresh] = [files.slice(0, 12).join(', ') + (files.length > 12 ? ' …' : ''), changed.some(c => c.what === 'new' && files.includes(c.path))];
      const text = tr(`การแก้ในไฟล์เหล่านี้หายไปและเรียกคืนไม่ได้: ${some}${fresh ? ' ส่วนไฟล์ใหม่ย้ายไปถังขยะ' : ''}`, `The changes in these files are lost and cannot be brought back: ${some}${fresh ? '. New files go to the trash.' : ''}`);
      if (await this.sure(tr('ทิ้งการแก้', 'Discard changes'), text, tr('ทิ้งการแก้', 'Discard'), true)) await this.do({do: 'discard', files}, tr('ทิ้งการแก้', 'Discarding'));
    }
  }

  private async unstash(): Promise<void> {
    const {stashes} = this.state!;
    const risks = this.o.risks(this.o.project());
    const id = stashes.length === 1 && !risks.length ? stashes[0].id : await ask<string>({
      title: tr('เอาที่พักไว้กลับมา', 'Bring back what was put aside'), ok: tr('เอากลับมา', 'Bring back'),
      body: `${risks.map(r => `<p class="warning">${esc(r)}</p>`).join('')}<label>${tr('ที่พักไว้', 'Put aside')}<select name="id">${stashes.map(s => `<option value="${esc(s.id)}">${esc(`${when(s.at)} · ${s.title}`)}</option>`).join('')}</select></label>`,
      read: form => String(new FormData(form).get('id'))
    });
    if (id) await this.do({do: 'unstash', id}, tr('เอาที่พักไว้กลับมา', 'Bringing back the changes'));
  }

  private chosen(): string[] {
    return [...this.box.querySelectorAll<HTMLInputElement>('summary input:checked')].map(b => b.value);
  }

  /** false: there was no commit */
  private async commit(): Promise<boolean> {
    const project = this.o.project();
    const message = this.box.querySelector('textarea')!;
    this.box.querySelectorAll<HTMLButtonElement>('[data-git=commit], [data-git=both]').forEach(b => (b.disabled = true));
    this.problems.delete(project);
    try {
      const id = await this.o.call('commit', {project, files: this.chosen(), message: message.value});
      message.value = '';
      toast(tr(`commit แล้ว: ${id}`, `Committed: ${id}`));
      return project === this.o.project();
    } catch (e) {
      this.problems.set(project, (e as Error).message);
      return false;
    } finally {
      if (project === this.o.project()) await this.draw();
    }
  }

  // ---- Drawing -------------------------------------------------------------------
  async draw(): Promise<void> {
    const project = this.o.project();
    const state = await this.o.call('git', {project});
    this.o.uses(project, !!state);
    if (project !== this.o.project()) return;
    this.state = state;
    const {box} = this;
    if (!state) {
      box.innerHTML = `<p class="comment">${tr('โปรเจ็คนี้ยังไม่ได้ใช้ git ซึ่งจำทุกรุ่นของไฟล์ไว้ให้ย้อนกลับได้', 'This project does not use git yet, which remembers every version of the files so that you can go back.')}</p><div class="top"></div><div class="row"><button type="button" class="btn is-main" data-git="init">${tr('เริ่มใช้ git', 'Use git')}</button></div>`;
      this.drawTop();
      return;
    }
    if (!box.querySelector('.changes')) {
      box.innerHTML = '<div class="top"></div><div class="row what"></div><div class="changes"></div>'
        + `<textarea rows="2" maxlength="5000" placeholder="${tr('ข้อความ commit', 'Commit message')}" aria-label="${tr('ข้อความ commit', 'Commit message')}"></textarea><div class="row">`
        + `<button type="button" class="btn is-main" data-git="commit"></button><button type="button" class="btn" data-git="both">${tr('Commit และ Push', 'Commit and push')}</button><button type="button" class="btn" data-git="let">${tr('ให้ AI commit ให้', 'Let the AI commit')}</button><button type="button" class="btn" data-git="check">${tr('ให้ AI ตรวจ', 'Let the AI check')}</button>`
        + `</div><h3>${tr('commit ล่าสุด', 'Last commits')}</h3><div class="commits"></div>`;
    }
    this.drawTop();
    const {changed, more} = state;
    box.querySelector('.what')!.innerHTML = `<b class="grow">${changed.length ? tr(`ยังไม่ได้ commit ${changed.length + more} ไฟล์`, `${many(changed.length + more, 'file')} not committed`) : ''}</b>`
      + (changed.length > 1 ? `<button type="button" class="btn" data-git="all">${tr('เลือกทั้งหมด / ไม่เลือก', 'All / none')}</button>` : '');
    // draw() keeps what has not changed as it is: also what is open and what is chosen. By name, as files come and go in the middle
    const off = new Set([...box.querySelectorAll<HTMLInputElement>('summary input:not(:checked)')].map(b => b.value));
    const open = new Set([...box.querySelectorAll<HTMLElement>('.changes details[open]')].map(d => d.dataset.file));
    draw(box.querySelector('.changes')!, changed.length ? [...changed.map(c => `<details data-file="${esc(c.path)}"><summary><input type="checkbox" value="${esc(c.path)}" aria-label="${esc(tr(`เลือก ${c.path}`, `Choose ${c.path}`))}" checked><i class="is-${c.what}">${WHAT[c.what]}</i><span>${esc(c.path)}</span></summary><div></div></details>`),
      ...(more ? [`<p class="comment">${tr(`และอีก ${more} ไฟล์ ซึ่งไม่ได้แสดง`, `and ${many(more, 'more file')} not shown here`)}</p>`] : [])] : [`<p class="comment">${tr('ไม่มีการแก้ไขที่ยังไม่ได้ commit', 'Everything is committed')}</p>`]);
    for (const row of box.querySelectorAll<HTMLDetailsElement>('.changes details')) {
      row.querySelector('input')!.checked = !off.has(row.dataset.file!);
      const was = row.open;
      row.open = open.has(row.dataset.file);
      if (row.open && was) this.o.run(this.drawDiff(row)); // the others are drawn when they open
    }
    draw(box.querySelector('.commits')!, state.log.map(c => `<details data-commit="${esc(c.id)}"><summary>${c.out ? `<i class="is-out" title="${tr('ยังไม่ได้ push', 'Not pushed yet')}">${icon('arrowUp')}</i>` : ''}<code>${esc(c.id)}</code><span>${esc(c.title)}</span><small title="${esc(c.by)}">${when(c.at)}</small></summary><div></div></details>`));
    this.drawCommit();
  }

  /** The branch with its commands, what runs, what went wrong, and a merge that waits */
  private drawTop(): void {
    const top = this.box.querySelector('.top');
    if (!top) return;
    const project = this.o.project();
    const busy = this.busy.get(project);
    const {state} = this;
    const met = state?.changed.filter(c => c.what === 'conflict').length || 0;
    const problem = met && this.met.has(project) ? '' : this.problems.get(project);
    const off = busy ? ' disabled' : '';
    const command = (what: string, sign: Icon, text: string, title: string, on = true, main = false): string => `<button type="button" class="btn${main ? ' is-wanted' : ''}" data-git="${what}" title="${esc(title)}"${on ? off : ' disabled'}>${icon(sign)}${text}</button>`;
    let html = '';
    if (state) {
      const {branch, upstream, ahead, behind, remotes, doing, log} = state;
      const away = !remotes.length ? '' : !upstream ? tr('branch นี้ยังไม่มีบนเซิร์ฟเวอร์', 'The server does not have this branch yet')
        : [ahead ? tr(`ยังไม่ได้ push ${ahead} commit`, `${many(ahead, 'commit')} to push`) : '', behind ? tr(`ตามหลัง ${upstream} ${behind} commit`, `${many(behind, 'commit')} behind ${upstream}`) : ''].filter(Boolean).join(' · ') || tr(`ตรงกับ ${upstream}`, `Same as ${upstream}`);
      html += `<div class="row branch"><button type="button" class="btn" data-git="branches" title="${tr('เปลี่ยน สร้าง หรือรวม branch', 'Switch, make or merge branches')}"${log.length ? off : ' disabled'}>${icon('branch')}<b>${esc(branch === '(detached)' ? tr('ไม่ได้อยู่บน branch', 'not on a branch') : branch)}</b>${icon('chevronDown')}</button><span class="grow"></span>`
        + (remotes.length ? command('pull', 'inward', `Pull${behind ? ` ${behind}` : ''}`, tr('เอา commit ใหม่จากเซิร์ฟเวอร์มารวม', 'Bring in new commits from the server'), !!upstream && !doing, !!behind)
          + command('push', 'outward', `Push${ahead ? ` ${ahead}` : ''}`, tr('ส่ง commit ขึ้นเซิร์ฟเวอร์', 'Send your commits to the server'), !doing && !!log.length && (!upstream || !!ahead), !!ahead)
          : command('connect', 'plug', tr('ต่อกับเซิร์ฟเวอร์', 'Connect to a server'), tr('GitHub, GitLab หรือเซิร์ฟเวอร์ของคุณ เพื่อ push และ pull', 'GitHub, GitLab or a server of your own, to push and pull')))
        + `<button type="button" class="tool" data-git="refresh" title="${remotes.length ? tr('ดูของใหม่บนเซิร์ฟเวอร์ (fetch)', 'Look for news on the server (fetch)') : tr('อ่านใหม่', 'Read again')}"${off}>${icon('refresh')}</button><button type="button" class="tool" data-git="more" title="${tr('คำสั่งอื่น', 'More commands')}"${off}>${icon('more')}</button></div>`
        + (away ? `<p class="comment">${esc(away)}</p>` : '');
      if (doing || met) {
        html += `<div class="note"><p>${met ? tr(`มี ${met} ไฟล์ที่ทั้งสองฝั่งแก้ตรงที่เดียวกัน เปิดไฟล์แล้วเลือกว่าจะเอาแบบไหน`, `Both sides changed the same places in ${many(met, 'file')}. Open them and decide which one to keep.`) : tr('ไม่มีที่ชนกันแล้ว กดรวมต่อเพื่อจบ', 'No conflicts are left. Finish the merge.')}</p><div class="row">`
          + (met ? `<button type="button" class="btn" data-git="solve"${off}>${tr('ให้ AI แก้ที่ชนกัน', 'Let the AI solve them')}</button>` : '')
          + (doing ? `<button type="button" class="btn is-main" data-git="continue"${off}>${tr('แก้เสร็จแล้ว รวมต่อ', 'All solved: finish the merge')}</button><button type="button" class="btn" data-git="abort"${off}>${tr('ยกเลิกการรวม', 'Give up the merge')}</button>` : '') + '</div></div>';
      }
    }
    if (busy) html += `<div class="note is-busy"><span class="dots"><i></i><i></i><i></i></span><span class="grow">${esc(busy)}</span><button type="button" class="btn" data-git="stop">${tr('หยุด', 'Stop')}</button></div>`;
    if (problem) {
      const [first, ...rest] = problem.split('\n');
      html += `<div class="note is-problem"><button type="button" class="tool" data-git="close" title="${tr('ปิด', 'Close')}">${icon('x')}</button><p>${esc(first)}</p>${rest.length ? `<pre>${esc(rest.join('\n'))}</pre>` : ''}`
        + `<div class="row"><button type="button" class="btn" data-git="ask">${tr('ถาม AI', 'Ask the AI')}</button><button type="button" class="btn" data-git="terminal">${tr('เปิดเทอร์มินัล', 'Open the terminal')}</button></div></div>`;
    }
    top.innerHTML = html;
    this.drawCommit();
  }

  private drawCommit(): void {
    const button = this.box.querySelector<HTMLButtonElement>('[data-git=commit]');
    if (!button || !this.state) return;
    const count = this.chosen().length;
    const off = !!this.state.doing || this.busy.has(this.o.project());
    button.textContent = count ? tr(`Commit ${count} ไฟล์`, `Commit ${many(count, 'file')}`) : 'Commit';
    const both = this.box.querySelector<HTMLButtonElement>('[data-git=both]')!;
    both.hidden = !this.state.remotes.length;
    button.disabled = both.disabled = off || !count || !this.box.querySelector('textarea')!.value.trim();
    this.box.querySelectorAll<HTMLButtonElement>('[data-git=let], [data-git=check]').forEach(b => (b.disabled = !count));
  }

  private async drawDiff(row: HTMLDetailsElement): Promise<void> {
    const {file, commit} = row.dataset;
    const lines = await this.o.call('gitDiff', {project: this.o.project(), file, commit});
    const there = file && this.state?.changed.find(c => c.path === file)?.what !== 'deleted';
    row.lastElementChild!.innerHTML = (there ? `<p><button type="button" class="btn" data-git="open">${tr('เปิดไฟล์', 'Open the file')}</button></p>` : '') + diffHtml(lines);
  }
}

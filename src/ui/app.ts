/** The window: the list of chats, the chat that is open, and the box to write in */
import type {Attachment, Bridge, ChatRow, EngineName, FolderLook, Left, Live, Message, Mode, Model, News, Project, Provider, Reply, Settings, State} from '../shared/types.ts';
import {attachedHtml, blocksOf, draw} from './blocks.ts';
import {$, ask, confirm, esc, icon, toast, usd, type Icon} from './dom.ts';
import {markdown} from './markdown.ts';
import {Picker, partsOf} from './models.ts';
import {previewBuild, previewFile, previewKind} from './preview.ts';
import {ENGINES, bestOf, openSettings, type Section} from './settings.ts';
import {Tools, type Tool} from './tools.ts';
import {language, locale, many, tr} from '../shared/words.ts';

const {kit} = window as unknown as {kit: Bridge};
const {call} = kit;
/** For what the person started: an error is shown, not thrown */
const run = (work: Promise<unknown>): void => {
  work.catch((e: Error) => e.message && toast(e.message, 'error')); // without words: the person stopped it
};

const MODES: Record<Mode, string> = {
  read: tr('อ่านโค้ดและข้อมูลในเครื่อง', 'Read code and data on this computer'), chat: tr('แชตอย่างเดียว', 'Only chat'),
  acceptEdits: tr('ทำงานเอง ถามเฉพาะที่จำเป็น', 'On its own, asks when needed'), default: tr('ถามก่อนแก้ไฟล์และรันคำสั่ง', 'Asks before edits and commands'), plan: tr('วางแผนก่อน', 'Plans first')
};
const TALK: Mode[] = ['read', 'chat'];
const WORK: Mode[] = ['acceptEdits', 'default', 'plan'];
const IDEAS = [tr('อธิบายว่าโค้ดนี้ทำอะไร:', 'Explain what this code does:'), tr('หาบั๊กในโค้ดนี้:', 'Find the bugs in this code:'), tr('เขียนหน้าเว็บที่', 'Write a web page that'), tr('ช่วยเรียบเรียงข้อความนี้:', 'Rewrite this text more clearly:')];
const WORK_IDEAS = [tr('อธิบายโครงสร้างของโปรเจ็คนี้', 'Explain how this project is built'), tr('ตรวจการแก้ไขที่ยังไม่ได้ commit', 'Check the changes that are not committed yet'), tr('หาและแก้บั๊กนี้:', 'Find and fix this bug:'), tr('เพิ่มความสามารถนี้:', 'Add this feature:')];
const drawEngine = (): void => {
  const {ready, part, error} = state.engine;
  $('engine').hidden = ready || (state.settings.engine === 'kit' && !part && !error); // a chat may still need it
  $('engine').innerHTML = error ? `<span>${esc(error)}</span><button type="button" class="btn">${tr('ลองใหม่', 'Try again')}</button>`
    : `<span>${tr(`กำลังดาวน์โหลดส่วนที่ใช้ทำงาน (Claude Code ของ Anthropic) ครั้งแรกครั้งเดียว ${Math.round(part * 100)}%`, `Downloading the part that does the work (Claude Code by Anthropic), only this once: ${Math.round(part * 100)}%`)}</span><progress value="${part}"></progress>`;
};
/** Claude Code knows it as a command: the chat becomes a summary */
const COMPACT = '/compact';
/** The question behind the button, in both languages: a chat can have both of them */
const REVIEWS = ['ให้ reviewer ตรวจงานที่ทำในแชตนี้ด้วยสายตาใหม่ แล้วแก้ข้อที่เป็นปัญหาจริง', 'Have the reviewer check the work done in this chat with fresh eyes, then fix what is really wrong'] as const;
/** Percent of its memory from which a chat shows how full it is */
const SHOW_FULL = 50;
/** Part of the monthly limit from which its color warns */
const NEAR = 0.8;
/** Without a new copy of the data for so long, it is told */
const LATE_MS = 3 * 86400_000;
const PREVIEW_SANDBOX = 'allow-scripts allow-forms allow-modals'; // never allow-same-origin; without allow-forms no submit event fires

interface Chat {
  /** '' until the first question is sent */
  id: string;
  project: string;
  mode: Mode;
  messages: Message[];
  live: Live | null;
  error: string;
}

let state: State;
let models: Model[] = [];
let providers: Provider[] = [];
let now: Chat;
let editing: Message | null = null;
let files: Attachment[] = [];
/** Names of files that are being read: the question waits for them */
let reading: string[] = [];
/** Follow the answer while the reader is at the bottom */
let stick = true;
let found: Set<string> | null = null;
const unfolded = new Set<string>(JSON.parse(localStorage.getItem('unfolded') || '[]'));
const input = $<HTMLTextAreaElement>('input');
const log = $('log');
const scroller = $('scroll');
const modeSelect = $<HTMLSelectElement>('mode');
const enginePick = $<HTMLSelectElement>('engine_of');

const projectOf = (path: string): Project | undefined => state.projects.find(p => p.path === path);
const nameOf = (path: string): string => projectOf(path)?.name || path.split(/[\\/]/).pop()!;
const modelName = (id: string): string => {
  const known = models.find(m => m.id === id);
  return known ? partsOf(known)[1] : id.split('/').pop()!.replace(/^.*::/, '');
};
/** From the folder of the project, '' when the file is not in it */
const fromProject = (file: string): string => (now.project && file.startsWith(now.project) && /[\\/]/.test(file[now.project.length]) ? file.slice(now.project.length + 1).replaceAll('\\', '/') : '');
const textOf = (m: Message): string => m.text ?? (m.parts || []).filter(p => p.type === 'text').map(p => p.text).join('\n\n');

// ---- The list -----------------------------------------------------------------
const groupOf = (value: string): string => {
  const days = (new Date().setHours(0, 0, 0, 0) - +new Date(value)) / 86400000;
  return days <= 0 ? tr('วันนี้', 'Today') : days <= 1 ? tr('เมื่อวาน', 'Yesterday') : days <= 7 ? tr('7 วันที่ผ่านมา', 'Last 7 days') : tr('เก่ากว่านั้น', 'Older');
};
/** Programs that the AI has left running are shown in their chat, and it is marked in the list */
const leftIn = (chat: string): Left[] => state.left.filter(l => l.chat === chat);
const dotHtml = (c: ChatRow): string => {
  const what = c.state || (leftIn(c.id).length ? 'left' : '');
  return what && `<i class="dot is-${what}" title="${what === 'ask' ? tr('รอคำตอบจากคุณ', 'Waits for your answer') : what === 'run' ? tr('กำลังทำงาน', 'Working') : tr('มีโปรแกรมที่ AI เปิดทิ้งไว้', 'The AI has left a program running')}"></i>`;
};
const itemHtml = (c: ChatRow): string => `<div class="item${c.id === now.id ? ' is-active' : ''}${c.project ? ' is-in' : ''}" data-id="${c.id}">`
  + `<button type="button" class="name" data-do="open" title="${esc(c.title)}">${dotHtml(c)}${esc(c.title)}</button>`
  + `<button type="button" class="tool" data-do="rename" title="${tr('เปลี่ยนชื่อ', 'Rename')}">${icon('pencil')}</button><button type="button" class="tool" data-do="remove" title="${tr('ลบ', 'Delete')}">${icon('trash')}</button></div>`;
const projectHtml = (path: string, chats: ChatRow[]): string => {
  const open = unfolded.has(path) || !!found;
  const spent = state.spent[path];
  const known = !!projectOf(path);
  const waits = !open && (chats.some(c => c.state === 'ask') ? 'ask' : chats.some(c => c.state) ? 'run' : chats.some(c => leftIn(c.id).length) ? 'left' : '');
  return `<div class="item is-project${path === now.project && !now.id ? ' is-active' : ''}" data-path="${esc(path)}">`
    + `<button type="button" class="tool fold" data-do="fold" aria-expanded="${open}" title="${tr(`แชตของ ${esc(nameOf(path))}`, `Chats of ${esc(nameOf(path))}`)}">${icon('chevron')}</button>`
    + `<button type="button" class="name" data-do="${known ? 'project' : 'fold'}" title="${esc(path)}">${waits ? `<i class="dot is-${waits}"></i>` : ''}${esc(nameOf(path))}</button>`
    + (spent?.total ? `<span class="spent" title="${tr(`เดือนนี้ ${usd(spent.month)} · ทั้งหมด ${usd(spent.total)}`, `This month ${usd(spent.month)} · in all ${usd(spent.total)}`)}">${usd(spent.total)}</span>` : '')
    + (known ? `<button type="button" class="tool" data-do="settings" title="${tr('ตั้งค่าโปรเจ็ค', 'Project settings')}">${icon('settings')}</button><button type="button" class="tool is-kept" data-do="project" title="${tr('แชตใหม่ในโปรเจ็คนี้', 'New chat in this project')}">${icon('plus')}</button>`
      : `<button type="button" class="tool is-kept" data-do="back" title="${tr('เพิ่มโปรเจ็คนี้กลับเข้ารายการ', 'Put this project back on the list')}">${icon('undo')}</button>`) + '</div>'
    + (open ? chats.map(itemHtml).join('') || `<p class="is-in">${tr('ยังไม่มีแชต', 'No chats yet')}</p>` : '');
};
/** Those on the list and those only a chat knows, the one with the latest chat first */
const projectPaths = (): string[] => {
  const at = new Map(state.projects.map(p => [p.path, p.added]));
  for (const c of state.chats) {
    if (c.project && c.updated > (at.get(c.project) || '')) at.set(c.project, c.updated);
  }
  return [...at.keys()].sort((a, b) => at.get(b)!.localeCompare(at.get(a)!));
};
const drawList = (): void => {
  const chats = found ? state.chats.filter(c => found!.has(c.id)) : state.chats;
  // One that was removed from the list shows up only for a chat of it: when it is found, or open
  const paths = projectPaths().filter(path => (found ? chats.some(c => c.project === path) : projectOf(path) || path === now.project));
  let html = found && !chats.length ? `<p>${tr('ไม่พบแชตที่มีคำนี้', 'No chat has these words')}</p>` : '';
  if (!found || paths.length) {
    html += `<h2>${tr(`โปรเจ็ค${found ? '' : `<button type="button" class="tool" data-do="add" title="เพิ่มโปรเจ็ค">${icon('plus')}</button>`}`, `Projects${found ? '' : `<button type="button" class="tool" data-do="add" title="Add a project">${icon('plus')}</button>`}`)}</h2>`
      + (paths.map(path => projectHtml(path, chats.filter(c => c.project === path))).join('') || `<p>${tr('เพิ่มโฟลเดอร์ในเครื่องนี้ แล้ว AI จะทำงานกับไฟล์จริงในนั้น', 'Add a folder of this computer, and the AI works with the real files in it')}</p>`);
  }
  let group = '';
  for (const c of chats.filter(chat => !chat.project)) {
    const g = groupOf(c.updated);
    if (g !== group) html += `<h2>${g}</h2>`;
    group = g;
    html += itemHtml(c);
  }
  $('list').innerHTML = html;
  const row = state.chats.find(c => c.id === now.id);
  $('title').textContent = (now.project ? nameOf(now.project) + ' · ' : '') + (row ? row.title : tr('แชตใหม่', 'New chat'));
  const inside = projectOf(now.project);
  $('new').title = inside ? tr('แชตใหม่ที่ไม่ได้อยู่ในโปรเจ็ค', 'New chat outside a project') : 'Ctrl+N';
  $('new_here').hidden = !now.id;
  $('new_here').classList.toggle('is-inside', !!inside);
  $('new_here').innerHTML = `${icon('plus')}<span>${inside ? tr('แชตใหม่ในโปรเจ็ค', 'New chat in the project') : tr('แชตใหม่', 'New chat')}</span>`;
  $('new_here').title = `${inside ? tr(`แชตใหม่ใน ${inside.name}`, `New chat in ${inside.name}`) : tr('แชตใหม่', 'New chat')} (Ctrl+N)`;
  drawPick();
  drawFoot();
};
/** What does the work in the open chat, or will do it in a new one */
const drawPick = (): void => {
  const row = state.chats.find(c => c.id === now.id);
  enginePick.value = row?.engine || state.settings.engine;
  enginePick.disabled = !!now.live;
  enginePick.parentElement!.classList.toggle('is-kit', enginePick.value === 'kit');
  enginePick.title = row?.engine ? tr('เครื่องยนต์ที่ทำงานในแชตนี้ เปลี่ยนแล้วมีผลตั้งแต่ข้อความหน้า', 'The engine that does the work in this chat. A change counts from your next message')
    : tr('เครื่องยนต์ที่จะทำงานในแชตใหม่', 'The engine that does the work in new chats');
};
const changeEngine = async (engine: EngineName): Promise<void> => {
  const row = state.chats.find(c => c.id === now.id);
  if (!row?.engine) {
    await saveSettings({engine});
    if (!row) return;
  }
  listed(await call('useEngine', {id: row.id, engine}));
  if (row.engine) toast(tr(`ตั้งแต่ข้อความหน้า ${ENGINES[engine]} ทำงานในแชตนี้ต่อ มันได้อ่านข้อความที่คุยกันมา แต่ไม่เห็นไฟล์และผลคำสั่งที่เปิดไว้`, `From your next message on ${ENGINES[engine]} does the work in this chat. It reads what was said, but not the files and outputs that were opened`));
};
const drawFoot = (): void => {
  const all = Object.values(state.spent);
  const month = all.reduce((sum, s) => sum + s.month, 0);
  const {limit} = state.settings;
  $('month').textContent = tr(`เดือนนี้ ${usd(month)}${limit ? ` จาก $${limit}` : ''}`, `This month ${usd(month)}${limit ? ` of $${limit}` : ''}`);
  $('month').title = tr(`ค่าใช้จ่าย AI ทั้งหมด ${usd(all.reduce((sum, s) => sum + s.total, 0))} · กดเพื่อดูรายละเอียดและตั้งวงเงิน`, `All AI costs ${usd(all.reduce((sum, s) => sum + s.total, 0))} · click for details and a limit`);
  $('month').className = !limit || month < limit * NEAR ? '' : month < limit ? 'is-near' : 'is-over';
  const {folder, last, error} = state.backup;
  const late = !!folder && !!error && (!last || +new Date() - +new Date(last) > LATE_MS);
  $('late').hidden = !late;
  $('late').textContent = last ? tr(`ยังไม่ได้สำรองข้อมูลตั้งแต่ ${new Date(last).toLocaleDateString(locale(), {day: 'numeric', month: 'short'})}`, `No backup since ${new Date(last).toLocaleDateString(locale(), {day: 'numeric', month: 'short'})}`) : tr('สำรองข้อมูลไม่สำเร็จ', 'The backup did not work');
  $('late').title = error;
};
const listed = (chat: ChatRow): void => {
  state.chats = [chat, ...state.chats.filter(c => c.id !== chat.id)].sort((a, b) => b.updated.localeCompare(a.updated));
  drawList();
};

// ---- Messages -------------------------------------------------------------------
const nodes = new WeakMap<Element, Message>();
const messageHtml = (m: Message, isLast: boolean): string => {
  const tool = (what: string, name: Icon, title: string): string => `<button type="button" class="tool" data-do="${what}" title="${title}">${icon(name)}</button>`;
  if (m.role === 'user') {
    return attachedHtml(m.files) + (m.text ? `<div class="bubble">${esc(m.text === COMPACT ? tr('ย่อแชตนี้', 'Shorten this chat') : m.text)}</div>` : '')
      + `<div class="acts">${tool('copy', 'copy', tr('คัดลอก', 'Copy'))}${now.project ? tool('undo', 'undo', tr('ย้อนกลับไปก่อนข้อความนี้', 'Go back to before this message')) : tool('edit', 'pencil', tr('แก้ไขแล้วถามใหม่', 'Edit and ask again'))}</div>`;
  }
  return `<div class="work"></div><div class="acts${isLast ? ' is-last' : ''}">${tool('copy', 'copy', tr('คัดลอก', 'Copy'))}${tool('save', 'download', tr('บันทึกเป็น PDF Word หรือ Markdown', 'Save as PDF, Word or Markdown'))}${isLast && !now.project ? tool('retry', 'refresh', tr('ตอบใหม่', 'Answer again')) : ''}`
    + (isLast && now.project && edited() ? `<button type="button" class="tool is-named" data-do="review" title="${esc(reviewTitle())}">${tr(`${icon('review')}ตรวจงาน`, `${icon('review')}Check the work`)}</button>` : '')
    + `<span>${esc([m.engine && ENGINES[m.engine], m.model && modelName(m.model), m.cost ? '$' + m.cost.toFixed(m.cost < 0.01 ? 5 : 3) : ''].filter(Boolean).join(' · '))}</span></div>`;
};
/** Whether files were changed after the last review */
const edited = (): boolean => {
  const last = now.messages.findLastIndex(m => (REVIEWS as readonly (string | undefined)[]).includes(m.text));
  return now.messages.slice(last + 2).some(m => m.parts?.some(p => p.kind === 'edit' && p.state === 'ok')); // what the review itself led to is done
};
const reviewTitle = (): string => tr(`ให้ AI อีกตัวที่ไม่เห็นแชตนี้ ตรวจงานด้วยสายตาใหม่ แล้วแก้ข้อที่ผิดจริง · ตรวจด้วย ${modelName(state.settings.reviewer || state.settings.model)}`, `Another AI that does not see this chat checks the work with fresh eyes, then what is really wrong is fixed · Checked by ${modelName(state.settings.reviewer || state.settings.model)}`);
const follow = (): void => {
  if (stick) scroller.scrollTop = scroller.scrollHeight;
};
const drawLog = (): void => {
  log.textContent = '';
  now.messages.forEach((m, i) => {
    const div = document.createElement('div');
    div.className = 'msg ' + (m.role === 'user' ? 'is-user' : 'is-bot');
    div.innerHTML = messageHtml(m, i === now.messages.length - 1 && !now.live);
    if (m.role === 'assistant') draw(div.querySelector('.work')!, blocksOf(m.parts || [], null));
    nodes.set(div, m);
    log.append(div);
  });
  if (now.live) {
    log.insertAdjacentHTML('beforeend', '<div class="msg is-bot" id="live"><div class="work"></div></div>');
    drawLive();
  }
  const last = now.live ? null : now.messages.at(-1);
  const problem = now.error || last?.error || (last?.cut ? tr('คำตอบนี้ยังไม่จบ', 'This answer is not finished') : last?.role === 'user' && !editing ? tr('คำถามนี้ยังไม่ได้รับคำตอบ', 'This question has no answer yet') : '');
  if (problem) {
    log.insertAdjacentHTML('beforeend', `<div class="problem"><span>${esc(problem)}</span>`
      + (last?.cut ? `<button type="button" class="btn" data-do="resume">${tr('ทำต่อ', 'Go on')}</button>` : '')
      + (now.project && last?.cut ? '' : `<button type="button" class="btn" data-do="retry">${tr('ลองใหม่', 'Try again')}</button>`) + '</div>');
  }
  document.body.classList.toggle('is-empty', !now.messages.length && !now.live);
  offerPreviews();
  drawBox();
  follow();
};
const drawLive = (): void => {
  const work = document.querySelector('#live .work');
  if (work && now.live) draw(work, blocksOf(now.live.parts, now.live));
};
let painting = 0;
const paint = (): void => {
  painting ||= requestAnimationFrame(() => {
    painting = 0;
    drawLive();
    follow();
  });
};

// ---- The box --------------------------------------------------------------------
const folderNotes = (folder: FolderLook, isNew: boolean): string[] => [
  folder.uploads ? tr('ถ้าเปิดโปรเจ็คนี้ใน VS Code อยู่ ไฟล์ที่ AI แก้จะถูกอัปโหลดขึ้นเซิร์ฟเวอร์จริงเองทันที', 'If this project is open in VS Code, the files that the AI edits go to the live server at once') : '',
  isNew && folder.exists && !folder.git ? tr('โฟลเดอร์นี้ไม่ได้ใช้ git สิ่งที่คำสั่งแก้หรือลบจะเรียกคืนไม่ได้', 'This folder does not use git: what commands change or delete cannot be brought back') : '',
  isNew && folder.settings ? tr('โฟลเดอร์นี้มีค่าตั้งของ Claude Code เอง (.claude/settings.json) ถ้ามี hook หรือกฎที่อนุญาตเอง Kit จะให้คุณดูก่อนใช้', 'This folder has its own Claude Code settings (.claude/settings.json). When they have hooks or rules that allow something, Kit shows them to you before it uses them') : ''
].filter(Boolean);
/** While the AI works, what is written goes to it too */
const drawSend = (): void => {
  const send = $<HTMLButtonElement>('send');
  const empty = !input.value.trim() && !files.length;
  $('stop').hidden = !now.live;
  send.hidden = !!now.live && empty;
  send.disabled = empty || !!reading.length;
  send.title = now.live ? tr('ส่งให้ AI อ่านระหว่างทำงาน (Enter)', 'Send it to the AI while it works (Enter)') : tr('ส่ง (Enter)', 'Send (Enter)');
};
const drawLeft = (): void => {
  const list = leftIn(now.id);
  $('left').hidden = !list.length;
  $('left').innerHTML = list.map(l => `<p><i class="dot is-left"></i><span title="${esc(`${l.command}\n${l.programs}`)}">${tr('ยังรันอยู่เบื้องหลัง', 'Still runs in the background')}: <code>${esc(l.command.replace(/\s+/g, ' '))}</code></span><button type="button" class="btn" data-end="${l.id}">${tr('ปิดโปรแกรม', 'End it')}</button></p>`).join('');
};
const drawBox = (): void => {
  drawLeft();
  drawPick();
  const project = projectOf(now.project);
  const working = !!now.live;
  drawSend();
  $('editing').hidden = !editing;
  $('files').innerHTML = files.map((f, i) => `<span class="file">${f.kind === 'image' ? `<img src="files/${esc(f.name)}" alt="">` : icon('file')}${esc(f.title)}<button type="button" class="tool" data-remove="${i}" title="${tr('เอาออก', 'Remove')}">${icon('x')}</button></span>`).join('')
    + reading.map(name => `<span class="file is-reading"><span class="dots"><i></i><i></i><i></i></span>${tr(`กำลังอ่าน ${esc(name)}`, `Reading ${esc(name)}`)}</span>`).join('');
  modeSelect.innerHTML = (now.project ? WORK : TALK).map(m => `<option value="${m}">${MODES[m]}</option>`).join('');
  modeSelect.value = now.mode;
  const {model} = state.settings;
  $('model').innerHTML = `<span>${esc(modelName(model))}</span>${icon('chevronDown')}`;
  const inside = !!now.project;
  const full = working ? 0 : now.messages.findLast(m => m.role === 'assistant')?.full || 0;
  $('full').hidden = full < SHOW_FULL;
  $('full').textContent = tr(`ความจำแชต ${full}%`, `Chat memory ${full}%`);
  $('full').title = tr('เมื่อเต็ม ส่วนต้นของแชตจะถูกย่อเป็นสรุปเอง กดเพื่อย่อตอนนี้ คำตอบต่อไปจะถูกลงและเร็วขึ้น แต่ AI จะจำรายละเอียดได้น้อยลง', 'When it is full, the start of the chat becomes a summary by itself. Click to do that now: the next answers get cheaper and faster, but the AI remembers fewer details');
  $('hello').textContent = inside ? tr(`จะทำอะไรใน ${nameOf(now.project)} ดี`, `What shall we do in ${nameOf(now.project)}?`) : tr('วันนี้ให้ช่วยเรื่องอะไรดี', 'What can I help you with today?');
  input.placeholder = working ? tr('พิมพ์บอกเพิ่มระหว่างที่ AI ทำงานได้', 'You can add something while the AI works') : inside ? tr('บอกสิ่งที่อยากให้ทำ', 'Say what you want done') : tr('ถามอะไรก็ได้', 'Ask anything');
  const notes = !inside ? [] : !project ? [tr('โฟลเดอร์นี้ไม่ได้อยู่ในรายการโปรเจ็คแล้ว เพิ่มกลับเข้ามาก่อนจึงจะทำต่อได้', 'This folder is no longer on the list of projects. Add it again to go on')] : !project.exists ? [tr('ไม่พบโฟลเดอร์ของโปรเจ็คนี้แล้ว', 'The folder of this project is gone')] : folderNotes(project, !now.messages.length);
  $('note').hidden = !notes.length;
  $('note').innerHTML = notes.map(esc).join('<br>');
  $('save_chat').hidden = !now.messages.length;
  $('open_code').hidden = $('open_folder').hidden = !project?.exists;
  $('open_web').hidden = !project?.url;
  $('top').querySelectorAll<HTMLElement>('[data-tool], .gap').forEach(b => (b.hidden = !project?.exists));
  if (!project?.exists) tools.close();
  $('suggest').innerHTML = (inside ? WORK_IDEAS : IDEAS).map(text => `<button type="button">${text}</button>`).join('');
  $('projects').innerHTML = inside ? '' : `<span>${tr('ทำงานกับไฟล์จริง:', 'Work with real files:')}</span>` + projectPaths().filter(projectOf).slice(0, 4).map(path => `<button type="button" data-path="${esc(path)}" title="${esc(path)}">${icon('folder')}${esc(nameOf(path))}</button>`).join('')
    + `<button type="button" data-path="">${tr(`${icon('plus')}เพิ่มโปรเจ็ค`, `${icon('plus')}Add a project`)}</button>`;
  $('welcome').hidden = state.ready;
  if ($('box').hidden && state.ready) requestAnimationFrame(grow); // what is hidden has no height
  $('box').hidden = !state.ready;
};
const grow = (): void => {
  input.style.height = 'auto';
  const height = input.scrollHeight;
  input.style.height = Math.min(height, 260) + 'px';
  input.style.overflowY = height > 260 ? 'auto' : 'hidden'; // a part of a pixel would give it a scrollbar
  drawSend();
};
const fill = (text: string): void => {
  input.value = text;
  grow();
  input.focus();
};
/** Into the box, after what is already written there */
const quote = (text: string): void => {
  fill((input.value.trim() ? input.value.trimEnd() + '\n\n' : '') + text);
  input.setSelectionRange(input.value.length, input.value.length);
  input.scrollTop = input.scrollHeight;
};
const seesPictures = (): boolean => models.find(m => m.id === state.settings.model)?.images !== false;
const keep = async (title: string, data: Uint8Array): Promise<void> => {
  const kept = await call('attach', {title, data, pictures: seesPictures()});
  files.push(...kept.files);
  if (kept.note) toast(kept.note, 'error');
};
const attachPdf = async (file: File): Promise<void> => {
  if (file.size > 50_000_000) throw new Error(tr(`${file.name}: PDF ใหญ่เกินไป (ไม่เกิน 50 MB)`, `${file.name}: this PDF is too large (50 MB at most)`));
  const {readPdf} = await import('./pdf.ts');
  const data = new Uint8Array(await file.arrayBuffer());
  const pdf = await readPdf(data, await call('pdfText', {data})).catch((e: Error) => {
    throw new Error(`${file.name}: ${e.message}`);
  });
  const text = pdf.text + (pdf.left.length ? `${tr(`[ไม่ได้แนบหน้า ${pdf.left.join(', ')} เพราะยาวเกินไป]`, `[Pages ${pdf.left.join(', ')} are left out: too long]`)}\n` : '');
  if (text) await keep(file.name, new TextEncoder().encode(text));
  for (const {page, data} of pdf.pictures) await keep(tr(`${file.name} หน้า ${page}.jpg`, `${file.name} page ${page}.jpg`), new Uint8Array(await data.arrayBuffer()));
  if (pdf.left.length) toast(tr(`${file.name}: แนบได้ ${pdf.pages - pdf.left.length} จาก ${pdf.pages} หน้า เพราะยาวเกินไป`, `${file.name}: attached ${pdf.pages - pdf.left.length} of ${pdf.pages} pages, the rest is too long`), 'error');
};
const attach = async (list: Iterable<File>): Promise<void> => {
  for (const file of list) {
    const name = file.name || tr('รูปที่วาง', 'Pasted picture');
    reading.push(name);
    drawBox();
    try {
      if (file.type === 'application/pdf' || /\.pdf$/i.test(name)) await attachPdf(file);
      else await keep(name, new Uint8Array(await (await smaller(file)).arrayBuffer()));
    } finally {
      reading = reading.toSpliced(reading.indexOf(name), 1);
      drawBox();
    }
  }
  input.focus();
};
/** A photo with more pixels than a model looks at only costs more; and models know only four kinds of pictures */
const smaller = async (file: File): Promise<Blob> => {
  const MAX = 2000;
  if (!file.type.startsWith('image/') || /^image\/(gif|svg\+xml)$/.test(file.type)) return file;
  const known = /^image\/(png|jpeg|webp)$/.test(file.type);
  const picture = await createImageBitmap(file).catch(() => {
    throw new Error(tr(`${file.name}: เปิดรูปชนิดนี้ไม่ได้ บันทึกเป็น PNG หรือ JPEG ก่อน`, `${file.name}: this kind of picture cannot be opened. Save it as PNG or JPEG first`));
  });
  const scale = Math.min(1, MAX / Math.max(picture.width, picture.height));
  if (scale === 1 && known) return file;
  const canvas = new OffscreenCanvas(Math.round(picture.width * scale), Math.round(picture.height * scale));
  canvas.getContext('2d')!.drawImage(picture, 0, 0, canvas.width, canvas.height);
  return canvas.convertToBlob({type: known ? file.type : 'image/png', quality: 0.9});
};

// ---- Asking -----------------------------------------------------------------------
/** Its answer was just ending when more was written: that becomes the next question */
let later: Chat | null = null;
/** What was sent leaves the box */
const sent = (text: string, attached: Attachment[]): void => {
  if (text === input.value.trim()) input.value = '';
  files = files === attached ? [] : files;
  grow();
  stick = true;
};
const send = async (text = input.value.trim(), attached = files): Promise<void> => {
  if (reading.length || (!text && !attached.length)) return;
  const chat = now;
  if (attached.some(f => f.kind === 'image') && !seesPictures()) {
    throw new Error(tr('โมเดลนี้ดูรูปไม่ได้ เลือกโมเดลอื่น หรือเอารูปออกก่อน', 'This model cannot see pictures. Choose another one, or remove the pictures first'));
  }
  if (chat.live) {
    if (await call('say', {id: chat.id, text, files: attached})) {
      if (chat !== now) return;
      sent(text, attached);
      drawBox();
      return;
    }
    if (chat.live) {
      later = chat;
      return;
    }
  }
  if (editing) {
    await call('rewind', {id: chat.id, turn: editing.turn, dry: false});
    chat.messages.length = chat.messages.indexOf(editing);
    if (!chat.messages.length) chat.id = '';
    editing = null;
  }
  const turn = crypto.randomUUID();
  const row = await call('send', {chat: chat.id || crypto.randomUUID(), turn, text, files: attached, project: chat.project, mode: chat.mode, model: state.settings.model});
  chat.id = row.id;
  if (chat.messages.at(-1)?.role === 'user') chat.messages.pop(); // it never got an answer
  chat.messages.push({role: 'user', turn, text, files: attached});
  chat.live = {parts: [], doing: '', ask: null};
  chat.error = '';
  listed(row);
  if (chat !== now) return;
  sent(text, attached);
  drawLog();
};
const retry = async (): Promise<void> => {
  const {id} = now;
  if (now.live || !id) return;
  listed(await call('retry', {id, model: state.settings.model, mode: now.mode}));
  await open(id);
};
const undo = async (m: Message): Promise<void> => {
  const chat = now;
  if (chat.live) return;
  const plan = await call('rewind', {id: chat.id, turn: m.turn, dry: true});
  const back = plan.files.length ? tr(`ไฟล์เหล่านี้จะกลับเป็นแบบก่อนข้อความนี้ การแก้ในไฟล์หลังจากนั้นหายทั้งหมด รวมที่คุณแก้เอง: ${plan.files.join(', ')}`, `These files go back to what they were before this message. Everything changed in them since then is lost, also what you changed yourself: ${plan.files.join(', ')}`) : tr('ไม่มีไฟล์ที่ต้องย้อน', 'No files have to go back');
  if (!await confirm(tr('ย้อนกลับไปก่อนข้อความนี้', 'Go back to before this message'), tr(`ข้อความนี้และทุกอย่างหลังจากนี้จะถูกลบออกจากแชต commit ที่ทำไปแล้วและสิ่งที่คำสั่งเปลี่ยนไปจะไม่ถูกย้อน ${back}`, `This message and everything after it is deleted from the chat. Commits, and what commands have changed, stay as they are. ${back}`), tr('ย้อนกลับ', 'Go back'), true)) return;
  const done = await call('rewind', {id: chat.id, turn: m.turn, dry: false});
  if (done.skipped) toast(tr(`จำนวนไฟล์ที่ย้อนไม่ได้: ${done.skipped}`, `Files that could not go back: ${done.skipped}`), 'error');
  chat.messages.length = chat.messages.indexOf(m);
  chat.error = '';
  if (!chat.messages.length) {
    state.chats = state.chats.filter(c => c.id !== chat.id);
    chat.id = '';
  }
  drawList();
  if (chat === now) {
    drawLog();
    files = m.files || [];
    fill(m.text || '');
    drawBox();
  }
};
const answer = async (card: Element, what: string): Promise<void> => {
  const {live, id} = now;
  if (!live?.ask) return;
  const answers: Record<string, string> = {};
  card.querySelectorAll('fieldset').forEach(set => {
    const chosen = [...set.querySelectorAll<HTMLInputElement>(':checked')].map(box => box.value).concat(set.querySelector<HTMLInputElement>('.other')!.value.trim() || []);
    if (chosen.length) answers[set.dataset.question!] = chosen.join(', ');
  });
  if (what === 'allow' && live.ask.kind === 'question' && !Object.keys(answers).length) throw new Error(tr('เลือกคำตอบก่อน', 'Choose an answer first'));
  const buttons = card.querySelectorAll('button');
  buttons.forEach(b => (b.disabled = true));
  const reply: Reply = {ask: live.ask.id, allow: what !== 'deny', always: what === 'always', edits: what === 'edits', reason: what === 'deny' ? card.querySelector<HTMLInputElement>('.reason')?.value : '', answers};
  stick = true;
  await call('answer', {id, ...reply}).catch(e => {
    buttons.forEach(b => (b.disabled = false));
    throw e;
  });
};
kit.listen((news: News) => {
  if (news.type === 'terminal' || news.type === 'terminalEnd') {
    tools.hear(news);
    return;
  }
  if (news.type === 'done' || (news.type === 'live' && news.parts.some(([, p]) => p.kind === 'edit' && p.state === 'ok'))) {
    tools.refresh(state.chats.find(c => c.id === news.id)?.project);
  }
  if (news.type === 'backup') {
    state.backup = news.backup;
    drawFoot();
  } else if (news.type === 'engine') {
    state.engine = news.engine;
    drawEngine();
  } else if (news.type === 'left') {
    state.left = news.left;
    drawLeft();
    drawList();
  } else if (news.type === 'settings') {
    state.settings = news.settings;
  } else if (news.type === 'chat') {
    listed(news.chat);
  } else if (news.type === 'spent') {
    state.spent = news.spent;
    const m = now.id === news.id && now.messages.find(x => x.turn === news.turn && x.role === 'assistant');
    if (m) {
      m.cost = news.usd;
      if (!now.live) drawLog();
    }
    drawList();
  } else if (news.id === now.id && news.type === 'live' && now.live) {
    now.live.parts.length = news.count;
    for (const [i, part] of news.parts) now.live.parts[i] = part;
    now.live.doing = news.doing;
    now.live.ask = news.ask;
    if (now.mode !== news.mode) { // "all edits in this chat", or a plan was approved
      now.mode = news.mode;
      drawBox();
    }
    paint();
  } else if (news.type === 'done') {
    if (news.id !== now.id) return;
    now.live = null;
    now.mode = news.mode;
    now.error = news.error;
    if (news.message) {
      now.messages.push(news.message);
    } else if (!news.error) { // stopped before the first word: the question goes back into the box
      const question = now.messages.pop();
      if (!now.messages.length) {
        state.chats = state.chats.filter(c => c.id !== now.id);
        now.id = '';
        drawList();
      }
      if (question && !input.value.trim()) {
        files = question.files || [];
        fill(question.text || '');
      }
    }
    drawLog();
    if (later === now) run(send());
    later = null;
  }
});

// ---- Switching --------------------------------------------------------------------
const show = (chat: Chat): void => {
  now = chat;
  editing = null;
  stick = true;
  closePreview();
  if (tools.project && tools.project !== chat.project) run(tools.show(chat.project, tools.tool, false));
  if (chat.project) unfolded.add(chat.project);
  drawList();
  drawLog();
  input.focus();
};
const blank = (project = ''): void => show({id: '', project, mode: project ? projectOf(project)?.mode || 'default' : state.settings.mode, messages: [], live: null, error: ''});
/** In the project that is open, if it still is on the list */
const blankHere = (): void => blank(projectOf(now.project) ? now.project : '');
let opening = '';
const open = async (id: string): Promise<void> => {
  opening = id;
  const {chat, messages, live} = await call('open', {id});
  if (opening !== id) return;
  if (chat.model !== state.settings.model) state.settings.model = chat.model;
  show({id, project: chat.project, mode: chat.mode, messages, live, error: ''});
};
kit.onShow(id => run(open(id)));

// ---- Projects -----------------------------------------------------------------------
const editProject = async (project: Project | null, folder?: string): Promise<void> => {
  const picked = project ? null : await call('pickFolder', {from: '', folder});
  if (!project && !picked) return;
  if (picked?.refused) throw new Error(picked.refused);
  if (picked?.known) {
    blank(picked.path);
    return;
  }
  const {path} = (project || picked)!;
  const spent = state.spent[path] || {month: 0, total: 0};
  const mode = project?.mode || 'acceptEdits';
  const saved = await ask<Project>({
    title: project ? tr('ตั้งค่าโปรเจ็ค', 'Project settings') : tr('เพิ่มโปรเจ็ค', 'Add a project'),
    ok: project ? tr('บันทึก', 'Save') : tr('เพิ่มโปรเจ็ค', 'Add a project'),
    extra: project ? `<button type="button" class="btn" data-extra>${tr('เอาออกจากรายการ', 'Remove from the list')}</button>` : '',
    body: `<p class="path">${esc(path)}</p>${folderNotes((project || picked)!, true).map(n => `<p class="warning">${esc(n)}</p>`).join('')}`
      + `<label>${tr('ชื่อ', 'Name')}<input name="name" maxlength="100" value="${esc(project?.name || picked!.name)}" autofocus></label>`
      + `<label>${tr('สิทธิ์ของแชตใหม่', 'Rights of new chats')}<select name="mode">${WORK.map(m => `<option value="${m}"${m === mode ? ' selected' : ''}>${MODES[m]}</option>`).join('')}</select></label>`
      + `<label>${tr('ที่อยู่เว็บ (ไม่บังคับ)', 'Address of the website (optional)')}<input name="url" type="text" maxlength="500" placeholder="http://" value="${esc(project?.url)}"></label>`
      + (project ? `<p class="comment">${tr(`ค่าใช้จ่าย AI เดือนนี้ ${usd(spent.month)} · ทั้งหมด ${usd(spent.total)} รวมคำตอบที่กดหยุดหรือย้อนกลับ และแชตที่ลบไปแล้ว`, `AI costs this month ${usd(spent.month)} · in all ${usd(spent.total)}, including answers that were stopped or taken back, and deleted chats`)}</p>` : ''),
    read: form => {
      const data = new FormData(form);
      return call('saveProject', {path, name: String(data.get('name')), mode: data.get('mode') as Mode, url: String(data.get('url'))});
    },
    ready: (form, close) => form.querySelector('[data-extra]')?.addEventListener('click', () => {
      close(null);
      run((async () => {
        const runs = state.chats.some(c => c.project === path && leftIn(c.id).length) ? tr(' โปรแกรมที่ AI เปิดทิ้งไว้ในโปรเจ็คนี้จะถูกปิด', ' What the AI left running in it is ended.') : '';
        if (!await confirm(tr('เอาออกจากรายการ', 'Remove from the list'), tr(`เอา ${nameOf(path)} ออกจากรายการหรือไม่ ไฟล์และแชตไม่ถูกลบ: แชตยังค้นเจอจากช่องค้นหา และกลับมาครบเมื่อเพิ่มโฟลเดอร์นี้อีกครั้ง${runs}`, `Remove ${nameOf(path)} from the list? Its files and chats are not deleted: the search still finds the chats, and they all come back when you add this folder again.${runs}`), tr('เอาออก', 'Remove'))) return;
        await call('removeProject', {path});
        state.projects = state.projects.filter(p => p.path !== path);
        if (now.project === path) blank();
        drawList();
        drawBox();
      })());
    })
  });
  if (!saved) return;
  state.projects = [...state.projects.filter(p => p.path !== saved.path), saved];
  if (project || (now.project === saved.path && now.id)) {
    drawList();
    drawBox();
  } else {
    blank(saved.path);
  }
};

/** Kit was opened with a folder, from the file manager */
const openFolder = async (): Promise<void> => {
  const folder = await call('askedFolder', null);
  if (!folder) return;
  document.querySelectorAll('dialog').forEach(box => box.close());
  await editProject(null, folder);
};
kit.onFolder(() => run(openFolder()));

// ---- Models and settings ------------------------------------------------------------
/** What is on the screen, for the window that starts again in another language */
interface Back {
  chat: string;
  project: string;
  mode: Mode;
  text: string;
  files: Attachment[];
  editing: number;
  settings: boolean;
}
const goBack = async (): Promise<void> => {
  const back: Back | null = JSON.parse(sessionStorage.getItem('back') || 'null');
  sessionStorage.removeItem('back');
  if (!back) return;
  if (back.chat) await open(back.chat);
  else blank(back.project);
  now.mode = back.mode;
  editing = now.messages[back.editing] || null;
  files = back.files;
  drawLog();
  fill(back.text);
  drawBox();
  if (back.settings) settings();
};
const saveSettings = async (change: Partial<Settings>): Promise<void> => {
  if (change.language) {
    if (tools.unsaved && !await confirm(tr('ยังไม่ได้บันทึก', 'Not saved'), tr('เปลี่ยนภาษาแล้วหน้าต่างจะเริ่มใหม่ การแก้ในไฟล์ที่ยังไม่ได้บันทึกจะหาย', 'The window starts again in the other language. Changes in files that are not saved are lost.'), tr('ทิ้งการแก้', 'Discard the changes'), true)) return;
    sessionStorage.setItem('back', JSON.stringify({chat: now.id, project: now.project, mode: now.mode, text: input.value, files, editing: editing ? now.messages.indexOf(editing) : -1, settings: !!document.querySelector('dialog.is-settings')} satisfies Back));
  }
  state.settings = await call('settings', change);
  drawBox();
  drawEngine();
  drawList();
};
const loadModels = async (refresh = false): Promise<void> => {
  models = await call('models', {refresh});
  ({list: providers} = await call('providers', null));
};
/** After a change of the providers. added: the one that can be used now, which the chosen model may not be from */
const providersChanged = async (added?: Provider): Promise<void> => {
  await loadModels(true).catch(e => toast(e.message, 'error'));
  const from = models.find(m => m.id === state.settings.model)?.provider;
  const usable = providers.some(p => p.id === from && (p.hasKey || p.own || p.local));
  const best = added && !usable && bestOf(models, added.id);
  if (best) await choose(best.id);
  state.ready = (await call('state', null)).ready;
  drawBox();
};
const choose = (id: string): Promise<void> => saveSettings({model: id, models: state.settings.models.includes(id) ? state.settings.models : [id, ...state.settings.models]});
const picker = new Picker({
  button: $('model'),
  models: () => models,
  providers: () => providers,
  settings: () => state.settings,
  save: async change => saveSettings(change).catch(e => toast(e.message, 'error')),
  refresh: () => loadModels(true).catch(e => toast(e.message, 'error')),
  addProvider: () => settings('providers')
});
const settings = (section?: Section): void => openSettings({call, run, state: () => state, save: saveSettings, changed: providersChanged, modelName, projectName: nameOf}, section);
const drawWelcome = (): void => {
  const local = providers.find(p => p.local && p.count);
  const [other, itsName] = language() === 'th' ? ['en', 'English'] as const : ['th', 'ภาษาไทย'] as const;
  $('welcome').innerHTML = `<p>${tr('วางคีย์ OpenRouter เพื่อเริ่มใช้ คีย์เดียวคุยได้กับหลายร้อยโมเดล และเก็บไว้ในเครื่องนี้เท่านั้น', 'Paste an OpenRouter key to start. One key works with hundreds of models, and it stays on this computer.')} <a href="https://openrouter.ai/keys" target="_blank">${tr('สร้างคีย์', 'Get a key')}</a></p>`
    + `<form><input type="password" name="key" autocomplete="off" placeholder="sk-or-…" aria-label="${tr('คีย์ OpenRouter', 'OpenRouter key')}"><button class="btn is-main">${tr('เริ่มใช้', 'Start')}</button></form>`
    + `<p class="row"><button type="button" class="btn" data-do="others">${tr('ใช้คีย์ของเจ้าอื่น', 'Use a key of another provider')}</button>${local ? `<button type="button" class="btn" data-do="local">${tr(`ใช้โมเดลในเครื่องนี้ (${esc(local.name)} ${local.count} โมเดล)`, `Use a model on this computer (${esc(local.name)}: ${many(local.count, 'model')})`)}</button>` : ''}<span class="grow"></span><button type="button" class="link" data-do="language" lang="${other}">${itsName}</button></p>`;
  $('welcome').querySelector('form')!.addEventListener('submit', e => {
    e.preventDefault();
    const key = String(new FormData(e.target as HTMLFormElement).get('key')).trim();
    run((async () => {
      if (!key) throw new Error(tr('วางคีย์ก่อน', 'Paste a key first'));
      await providersChanged(await call('saveProvider', {id: 'openrouter', key}));
      input.focus();
    })());
  });
  $('welcome').querySelector<HTMLElement>('[data-do=language]')!.onclick = () => run(saveSettings({language: other}));
  $('welcome').querySelector<HTMLElement>('[data-do=others]')!.onclick = () => settings('providers');
  $('welcome').querySelector<HTMLElement>('[data-do=local]')?.addEventListener('click', () => run(choose(bestOf(models, local!.id)!.id).then(() => providersChanged())));
};

/** A picture as large as the window, with what can be done with it */
const showPicture = async (name: string, title: string, file = ''): Promise<void> => {
  await ask({
    title: title || tr('รูป', 'Picture'), wide: true, body: `<img class="picture" src="files/${esc(name)}" alt="${esc(title)}">${file ? `<p class="path">${esc(file)}</p>` : ''}`,
    extra: `<button type="button" class="btn" data-save>${tr('บันทึกรูป', 'Save the picture')}</button><button type="button" class="btn" data-use>${tr('แนบถาม AI', 'Ask the AI about it')}</button>${file ? `<button type="button" class="btn" data-folder>${tr('เปิดโฟลเดอร์', 'Open the folder')}</button>` : ''}`,
    ready: (form, close) => {
      form.querySelector<HTMLElement>('[data-save]')!.onclick = () => run(call('savePicture', {name, title}).then(at => at && toast(tr(`บันทึกแล้วที่ ${at}`, `Saved: ${at}`))));
      form.querySelector<HTMLElement>('[data-folder]')?.addEventListener('click', () => run(call('openPath', {path: file, how: 'folder'})));
      const use = form.querySelector<HTMLElement>('[data-use]')!;
      use.hidden = name.endsWith('.svg');
      use.onclick = () => {
        if (!files.some(f => f.name === name)) files.push({name, title: title || tr('รูป', 'Picture'), kind: 'image'});
        close(null);
        drawBox();
        input.focus();
      };
    }
  });
};

// ---- Saving as a file ------------------------------------------------------------------
/** Markdown as HTML without the buttons of code blocks */
const printable = (text: string): string => {
  const box = document.createElement('div');
  box.innerHTML = markdown(text);
  for (const block of box.querySelectorAll<HTMLElement>('.md-code')) {
    const name = block.dataset.file;
    block.querySelector('.md-code-head')?.remove();
    if (name) block.insertAdjacentHTML('beforebegin', `<p class="file">${esc(name)}</p>`);
  }
  return box.innerHTML;
};
const saveFile = async (name: string, list: Message[]): Promise<void> => {
  const whole = list.length > 1;
  const told = (m: Message): string => (!whole ? textOf(m) : (m.parts || []).filter(p => p.type === 'text' || p.type === 'said').map(p => (p.type === 'said' ? `> ${tr(`**บอกเพิ่ม:** ${p.text!.replace(/\n/g, '\n> ')}`, `**Added:** ${p.text!.replace(/\n/g, '\n> ')}`)}` : p.text)).join('\n\n'));
  const html = list.map(m => (m.role === 'assistant' ? printable(told(m)) : `<div class="asked">${esc(m.text)}</div>`
    + (m.files || []).map(f => (f.kind === 'image' ? `<p><img src="files/${esc(f.name)}" alt="${esc(f.title)}"></p>` : `<p class="file">${tr(`ไฟล์แนบ: ${esc(f.title)}`, `Attached file: ${esc(f.title)}`)}</p>`)).join(''))).join('\n');
  const text = list.map(m => (m.role === 'assistant' ? told(m) : `${tr('**คำถาม**', '**Question**')}\n\n${m.text || ''}${(m.files || []).map(f => `\n\n${tr(`ไฟล์แนบ: ${f.title}`, `Attached file: ${f.title}`)}`).join('')}`)).join('\n\n---\n\n');
  const file = await call('save', {name, markdown: (whole ? `# ${name}\n\n` : '') + text + '\n', html: (whole ? `<h1>${esc(name)}</h1>` : '') + html});
  if (file) toast(tr(`บันทึกแล้วที่ ${file}`, `Saved: ${file}`));
};

// ---- Preview -------------------------------------------------------------------------
interface Shown {
  target: HTMLElement;
  blocks: HTMLElement[];
}
const offered = new WeakMap<Element, Shown>();
let previewed: Shown | null = null;
/**
 * A button on every page and drawing of a finished answer. An answer that only brings a new stylesheet or script
 * gets it there, showing the page that uses the file. Nothing runs before the button is pressed.
 */
const offerPreviews = (): void => {
  const blocks: HTMLElement[] = [];
  const pages: HTMLElement[] = [];
  for (const node of log.querySelectorAll('.msg:not(#live)')) {
    const own = [...node.querySelectorAll<HTMLElement>('.md-code')];
    const shown = own.filter(b => previewKind(b));
    blocks.push(...own);
    pages.unshift(...shown.filter(b => previewKind(b) === 'html'));
    const known = [...blocks];
    for (const block of own) {
      const part = !shown.length && block.dataset.file && /^(css|javascript)$/.test(block.dataset.lang!);
      const target = part ? pages.find(page => previewBuild(page, known).used.includes(block)) : shown.includes(block) ? block : undefined;
      if (target) {
        offered.set(block, {target, blocks: known});
        block.querySelector('.md-code-head span')!.insertAdjacentHTML('afterend', `<button type="button" class="see" data-do="preview">${tr(`${icon('play')}ดูตัวอย่าง`, `${icon('play')}Preview`)}</button>`);
      }
    }
  }
};
const note = (text: string): void => {
  const notes = $('preview_notes');
  if (notes.childElementCount < 3 && ![...notes.children].some(p => p.textContent === text)) {
    notes.insertAdjacentHTML('beforeend', `<p>${esc(text)}</p>`);
  }
};
const showPart = (part: string): void => {
  for (const button of $('preview').querySelectorAll<HTMLElement>('[data-part]')) {
    button.setAttribute('aria-pressed', String(button.dataset.part === part));
    $('preview_' + button.dataset.part).hidden = button.dataset.part !== part;
  }
};
const runPreview = async (what: Shown): Promise<void> => {
  const built = previewBuild(what.target, what.blocks);
  previewed = what;
  tools.close();
  $('preview').hidden = false;
  $('preview_name').textContent = what.target.dataset.file || tr('ตัวอย่าง', 'Preview');
  $('preview_notes').textContent = '';
  built.missing.forEach(ref => note(tr(`หน้านี้ต้องใช้ ${ref} ซึ่งไม่มีในแชตนี้`, `This page needs ${ref}, which is not in this chat`)));
  $('preview_code').innerHTML = built.used.map(b => b.outerHTML).join('');
  $('preview_code').querySelectorAll('.see').forEach(b => b.remove());
  showPart('page');
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', PREVIEW_SANDBOX);
  frame.title = tr('ตัวอย่าง', 'Preview');
  const pictures = [...log.querySelectorAll<HTMLElement>('[data-do=picture]')].map(p => [(p.dataset.path || p.title).split(/[\\/]/).pop()!, p.dataset.name!]);
  frame.src = await call('preview', {html: built.html, pictures: Object.fromEntries(pictures)});
  if (previewed === what) $('preview_page').replaceChildren(frame);
};
window.addEventListener('message', e => {
  const frame = $('preview_page').querySelector('iframe');
  if (!previewed || !frame || e.source !== frame.contentWindow || !e.data?.preview) return;
  const text = String(e.data.text);
  const page = e.data.preview === 'link' && previewFile(text, previewed.blocks);
  if (page && previewKind(page) === 'html') {
    run(runPreview({target: page, blocks: previewed.blocks}));
    return;
  }
  const about: Record<string, string> = {missing: `${tr('ไม่มีไฟล์นี้ในแชต:', 'Not in this chat:')} `, error: `${tr('โค้ดมีข้อผิดพลาด:', 'The code has an error:')} `, load: `${tr('โหลดไม่ได้:', 'Could not load:')} `, blocked: `${tr('ตัวอย่างไม่อนุญาตให้เชื่อมต่อกับ', 'The preview may not connect to')} `, link: `${tr('ตัวอย่างไม่เปิดลิงก์ไปที่อื่น:', 'The preview does not open links to other places:')} `};
  if (about[e.data.preview]) note(about[e.data.preview] + text);
});
const closePreview = (): void => {
  previewed = null;
  $('preview_page').textContent = '';
  $('preview').hidden = true;
};

// ---- Beside the chat --------------------------------------------------------------------
const tools = new Tools({
  call, run, quote,
  risks: project => [
    state.chats.some(c => c.project === project && c.state) ? tr('AI ยังทำงานอยู่ในโปรเจ็คนี้ ไฟล์จะเปลี่ยนระหว่างที่มันทำ', 'The AI is still working in this project, and its files would change meanwhile.') : '',
    projectOf(project)?.uploads ? tr('ถ้าเปิดโปรเจ็คนี้ใน VS Code อยู่ ไฟล์ที่เปลี่ยนจะถูกอัปโหลดขึ้นเซิร์ฟเวอร์จริงทันที', 'If this project is open in VS Code, every changed file goes to the live server at once.') : ''
  ].filter(Boolean),
  uses: (project, git) => {
    const folder = projectOf(project);
    if (!folder || folder.git === git) return;
    folder.git = git;
    drawBox();
  },
  shown: () => {
    if (tools.project) closePreview();
    $('top').querySelectorAll<HTMLElement>('[data-tool]').forEach(b => b.setAttribute('aria-pressed', String(!!tools.project && b.dataset.tool === tools.tool)));
  }
});
const toggleTool = (tool: Tool): void => {
  if (projectOf(now.project)?.exists) run(Promise.resolve(tools.toggle(now.project, tool)));
};
/** The left edge of a panel can be dragged */
const setWide = (width: number): void => document.documentElement.style.setProperty('--panel', `${Math.round(width)}px`);
const makeGrip = (panel: HTMLElement): void => {
  const grip = document.createElement('i');
  grip.className = 'grip';
  grip.onpointerdown = down => {
    grip.setPointerCapture(down.pointerId);
    const {right} = panel.getBoundingClientRect();
    grip.onpointermove = e => setWide(Math.max(320, Math.min(right - e.clientX, window.innerWidth - 420)));
    grip.onpointerup = grip.onpointercancel = () => {
      grip.onpointermove = null;
      localStorage.setItem('panel', String(panel.offsetWidth));
    };
  };
  panel.prepend(grip);
};

// ---- Events ---------------------------------------------------------------------------
const copy = async (text: string): Promise<void> => {
  await navigator.clipboard.writeText(text);
  toast(tr('คัดลอกแล้ว', 'Copied'));
};
const stop = (): void => {
  if (now.live) run(call('stop', {id: now.id}));
};
const setSide = (isOpen: boolean): void => {
  document.body.classList.toggle('is-side-closed', !isOpen);
  localStorage.setItem('side', isOpen ? '' : 'closed');
};
const listen = (): void => {
  for (const el of document.querySelectorAll<HTMLElement>('[data-icon]')) el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon as Icon));
  setSide(localStorage.getItem('side') !== 'closed');
  $('side_hide').onclick = () => setSide(false);
  $('side_show').onclick = () => setSide(true);
  document.querySelectorAll<HTMLElement>('.panel').forEach(makeGrip);
  if (Number(localStorage.getItem('panel'))) setWide(Number(localStorage.getItem('panel')));
  $('top').querySelectorAll<HTMLElement>('[data-tool]').forEach(b => (b.onclick = () => toggleTool(b.dataset.tool as Tool)));
  $('new').onclick = () => blank();
  $('new_here').onclick = blankHere;
  $('settings').onclick = () => settings();
  $('month').onclick = () => settings('costs');
  $('late').onclick = () => settings('backup');
  enginePick.onchange = () => run(changeEngine(enginePick.value as EngineName).finally(drawPick));
  $('left').onclick = e => {
    const button = (e.target as Element).closest('button');
    if (!button) return;
    button.disabled = true;
    run(call('endLeft', {id: button.dataset.end!}).finally(drawLeft));
  };
  $('engine').onclick = e => (e.target as Element).closest('button') && run(call('getEngine', null));
  $('save_chat').onclick = () => run(saveFile(state.chats.find(c => c.id === now.id)?.title || tr('แชต', 'Chat'), now.messages));
  $('open_code').onclick = () => run(call('openPath', {path: now.project, how: 'code'}));
  $('open_folder').onclick = () => run(call('openPath', {path: now.project, how: 'folder'}));
  $('open_web').onclick = () => window.open(projectOf(now.project)!.url);
  input.addEventListener('input', grow);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      run(send());
    }
  });
  input.addEventListener('paste', e => {
    if (!e.clipboardData?.files.length) return;
    e.preventDefault();
    run(attach([...e.clipboardData.files]));
  });
  $('full').onclick = () => run(send(COMPACT, []));
  $('send').onclick = () => run(send());
  $('stop').onclick = stop;
  $('attach').onclick = () => $('picker').click();
  $<HTMLInputElement>('picker').onchange = e => {
    const picker = e.target as HTMLInputElement;
    run(attach([...picker.files!]).finally(() => (picker.value = '')));
  };
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', e => {
    e.preventDefault();
    if (e.dataTransfer?.files.length && state.ready) run(attach([...e.dataTransfer.files]));
  });
  $('files').addEventListener('click', e => {
    const button = (e.target as Element).closest<HTMLElement>('[data-remove]');
    if (!button) return;
    files = files.filter((_, i) => i !== Number(button.dataset.remove));
    drawBox();
  });
  modeSelect.onchange = () => {
    now.mode = modeSelect.value as Mode;
    if (now.mode === 'chat' || now.mode === 'read') run(call('settings', {mode: now.mode}).then(s => (state.settings = s)));
  };
  $('cancel_edit').onclick = () => {
    editing = null;
    files = [];
    fill('');
    drawLog();
  };
  $('suggest').addEventListener('click', e => {
    const button = (e.target as Element).closest('button');
    if (button) fill(button.textContent + ' ');
  });
  $('projects').addEventListener('click', e => {
    const path = (e.target as Element).closest('button')?.dataset.path;
    if (path) blank(path);
    else if (path === '') run(editProject(null));
  });
  let searching: ReturnType<typeof setTimeout>;
  $<HTMLInputElement>('search').addEventListener('input', e => {
    clearTimeout(searching);
    const text = (e.target as HTMLInputElement).value.trim();
    searching = setTimeout(async () => {
      found = text ? new Set(await call('search', {text})) : null;
      drawList();
    }, 200);
  });
  let at = 0;
  scroller.addEventListener('scroll', () => {
    const low = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
    if (low) stick = true;
    else if (scroller.scrollTop < at) stick = false; // the person went up; when only the chat became longer it follows
    at = scroller.scrollTop;
    $('down').hidden = stick;
  });
  log.addEventListener('load', follow, true); // pictures have their height only now
  $('down').onclick = () => {
    stick = true;
    follow();
  };
  $('list').addEventListener('click', e => {
    const button = (e.target as Element).closest<HTMLElement>('[data-do]');
    if (!button) return;
    const {id, path = ''} = (button.parentElement as HTMLElement).dataset;
    const chat = state.chats.find(c => c.id === id);
    const what = button.dataset.do;
    if (what === 'add') run(editProject(null));
    else if (what === 'project') blank(path);
    else if (what === 'settings') run(editProject(projectOf(path)!));
    else if (what === 'back') run(editProject(null, path));
    else if (what === 'fold') {
      if (!unfolded.delete(path)) unfolded.add(path);
      localStorage.setItem('unfolded', JSON.stringify([...unfolded]));
      drawList();
      $('list').querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"] .fold`)!.focus();
    } else if (chat && what === 'open') run(open(chat.id));
    else if (chat && what === 'rename') run(rename(chat));
    else if (chat && what === 'remove') run(remove(chat));
  });
  document.addEventListener('click', e => {
    const button = (e.target as Element).closest<HTMLElement>('[data-md]');
    if (!button) return;
    const code = button.closest('.md-code')!.querySelector('code')!.textContent;
    if (button.dataset.md === 'copy') {
      run(copy(code));
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([code + '\n'], {type: 'text/plain;charset=utf-8'}));
    a.download = button.dataset.name!;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  log.addEventListener('click', e => {
    const button = (e.target as Element).closest<HTMLElement>('[data-do]');
    if (!button) return;
    const what = button.dataset.do;
    const m = nodes.get(button.closest('.msg')!)!;
    if (what === 'answer') run(answer(button.closest('.ask')!, button.dataset.answer!));
    else if (what === 'code') {
      e.preventDefault(); // it is in the line that opens the diff
      run(call('openPath', {path: button.dataset.path!, how: 'code'}));
    } else if (what === 'show') {
      e.preventDefault();
      const file = fromProject(button.dataset.path!);
      if (file) run(tools.edit(file, now.project));
      else toast(tr('ไฟล์นี้อยู่นอกโฟลเดอร์ของโปรเจ็ค เปิดใน VS Code แทน', 'This file is outside the folder of the project. Open it in VS Code instead'), 'error');
    } else if (what === 'undo') run(undo(m));
    else if (what === 'again') {
      const {text = '', files: attached = []} = m.parts![Number(button.dataset.part)];
      run(send(text, attached));
    } else if (what === 'picture') run(showPicture(button.dataset.name!, button.title, button.dataset.path));
    else if (what === 'review') run(send(tr(...REVIEWS), []));
    else if (what === 'retry') run(retry());
    else if (what === 'resume') run(send(tr('ทำต่อ', 'Go on'), []));
    else if (what === 'copy') run(copy(textOf(m)));
    else if (what === 'save') run(saveFile(/^#+ (.+)$/m.exec(textOf(m))?.[1].replace(/[*`_]/g, '') || state.chats.find(c => c.id === now.id)?.title || tr('คำตอบ', 'Answer'), [m]));
    else if (what === 'preview') run(runPreview(offered.get(button.closest('.md-code')!)!));
    else if (what === 'edit' && !now.live) {
      editing = m;
      files = m.files || [];
      fill(m.text || '');
      drawLog();
    }
  });
  $('preview_close').onclick = closePreview;
  $('preview_run').onclick = () => previewed && run(runPreview(previewed));
  $('preview').querySelectorAll<HTMLElement>('[data-part]').forEach(b => (b.onclick = () => showPart(b.dataset.part!)));
  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || document.querySelector('dialog, #models:popover-open')) return;
    const place = (e.target as Element).closest('#terminal, #editor')?.id;
    if (e.ctrlKey && e.code === 'Backquote') {
      e.preventDefault();
      toggleTool('terminal');
      return;
    }
    if (place === 'terminal') return; // its programs have keys of their own
    if (e.key === 'Escape') {
      if (place) return;
      if (previewed) closePreview();
      else if (editing) $('cancel_edit').click();
      else stop();
    } else if (e.ctrlKey && !e.altKey && !e.shiftKey && ['n', 'k', 'b', 'e', 'g', 'm', ','].includes(e.key.toLowerCase())) {
      e.preventDefault();
      if (e.key === 'n') blankHere();
      else if (e.key === 'e') toggleTool('files');
      else if (e.key === 'g') toggleTool('git');
      else if (e.key === 'm') state.ready && picker.open();
      else if (e.key === ',') settings();
      else if (e.key === 'b') setSide(document.body.classList.contains('is-side-closed'));
      else {
        setSide(true);
        $('search').focus();
      }
    }
  });
};
const rename = async (chat: ChatRow): Promise<void> => {
  const title = await ask<string>({title: tr('เปลี่ยนชื่อแชต', 'Rename the chat'), body: `<label>${tr('ชื่อแชต', 'Name of the chat')}<input name="title" maxlength="120" value="${esc(chat.title)}" autofocus></label>`, ok: tr('บันทึก', 'Save'), read: form => String(new FormData(form).get('title')).trim() || undefined});
  if (title) listed(await call('rename', {id: chat.id, title}));
};
const remove = async (chat: ChatRow): Promise<void> => {
  if (!await confirm(tr('ลบแชต', 'Delete the chat'), tr(`ลบ “${chat.title}” หรือไม่ ลบแล้วเรียกคืนไม่ได้`, `Delete “${chat.title}”? It cannot be brought back.`), tr('ลบ', 'Delete'), true)) return;
  await call('remove', {id: chat.id});
  state.chats = state.chats.filter(c => c.id !== chat.id);
  if (now.id === chat.id) blank(now.project);
  else drawList();
};

state = await call('state', null);
listen();
blank();
drawEngine();
drawWelcome();
await loadModels().catch(e => toast(e.message, 'error'));
drawWelcome();
drawBox();
run(goBack().then(openFolder));

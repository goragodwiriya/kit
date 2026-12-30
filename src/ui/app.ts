/** The window: the list of chats, the chat that is open, and the box to write in */
import type {Attachment, Bridge, ChatRow, FolderLook, Live, Message, Mode, Model, News, Project, Reply, State} from '../shared/types.ts';
import {blocksOf, draw} from './blocks.ts';
import {$, ask, confirm, esc, icon, toast, type Icon} from './dom.ts';
import {previewBuild, previewFile, previewKind} from './preview.ts';
import {Tools, type Tool} from './tools.ts';

const {kit} = window as unknown as {kit: Bridge};
const {call} = kit;
/** For what the person started: an error is shown, not thrown */
const run = (work: Promise<unknown>): void => {
  work.catch((e: Error) => toast(e.message, 'error'));
};

const MODES: Record<Mode, string> = {
  read: 'อ่านโค้ดและข้อมูลในเครื่อง', chat: 'แชตอย่างเดียว',
  acceptEdits: 'ทำงานเอง ถามเฉพาะที่จำเป็น', default: 'ถามก่อนแก้ไฟล์และรันคำสั่ง', plan: 'วางแผนก่อน'
};
const TALK: Mode[] = ['read', 'chat'];
const WORK: Mode[] = ['acceptEdits', 'default', 'plan'];
const IDEAS = ['อธิบายว่าโค้ดนี้ทำอะไร:', 'หาบั๊กในโค้ดนี้:', 'เขียนหน้าเว็บที่', 'ช่วยเรียบเรียงข้อความนี้:'];
const WORK_IDEAS = ['อธิบายโครงสร้างของโปรเจ็คนี้', 'ตรวจการแก้ไขที่ยังไม่ได้ commit', 'หาและแก้บั๊กนี้:', 'เพิ่มความสามารถนี้:'];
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
const modelSelect = $<HTMLSelectElement>('model');

const projectOf = (path: string): Project | undefined => state.projects.find(p => p.path === path);
const nameOf = (path: string): string => projectOf(path)?.name || path.split('/').pop()!;
const modelName = (id: string): string => models.find(m => m.id === id)?.name.replace(/^[^:]+: /, '') || id.split('/').pop()!;
const usd = (n: number): string => (n >= 0.01 ? '$' + n.toFixed(2) : n > 0 ? '< $0.01' : '$0');
/** From the folder of the project, '' when the file is not in it */
const fromProject = (file: string): string => (now.project && file.startsWith(now.project + '/') ? file.slice(now.project.length + 1) : '');
const textOf = (m: Message): string => m.text ?? (m.parts || []).filter(p => p.type === 'text').map(p => p.text).join('\n\n');

// ---- The list -----------------------------------------------------------------
const groupOf = (value: string): string => {
  const days = (new Date().setHours(0, 0, 0, 0) - +new Date(value)) / 86400000;
  return days <= 0 ? 'วันนี้' : days <= 1 ? 'เมื่อวาน' : days <= 7 ? '7 วันที่ผ่านมา' : 'เก่ากว่านั้น';
};
const itemHtml = (c: ChatRow): string => `<div class="item${c.id === now.id ? ' is-active' : ''}${c.project ? ' is-in' : ''}" data-id="${c.id}">`
  + `<button type="button" class="name" data-do="open" title="${esc(c.title)}">${c.state ? `<i class="dot is-${c.state}" title="${c.state === 'ask' ? 'รอคำตอบจากคุณ' : 'กำลังทำงาน'}"></i>` : ''}${esc(c.title)}</button>`
  + `<button type="button" class="tool" data-do="rename" title="เปลี่ยนชื่อ">${icon('pencil')}</button><button type="button" class="tool" data-do="remove" title="ลบ">${icon('trash')}</button></div>`;
const projectHtml = (path: string, chats: ChatRow[]): string => {
  const open = unfolded.has(path) || !!found;
  const spent = state.spent[path];
  const waits = !open && (chats.some(c => c.state === 'ask') ? 'ask' : chats.some(c => c.state) ? 'run' : '');
  return `<div class="item is-project${path === now.project && !now.id ? ' is-active' : ''}" data-path="${esc(path)}">`
    + `<button type="button" class="tool fold" data-do="fold" aria-expanded="${open}" title="แชตของ ${esc(nameOf(path))}">${icon('chevron')}</button>`
    + `<button type="button" class="name" data-do="project" title="${esc(path)}">${waits ? `<i class="dot is-${waits}"></i>` : ''}${esc(nameOf(path))}</button>`
    + (spent?.total ? `<span class="spent" title="เดือนนี้ ${usd(spent.month)} · ทั้งหมด ${usd(spent.total)}">${usd(spent.total)}</span>` : '')
    + `<button type="button" class="tool" data-do="project" title="แชตใหม่ในโปรเจ็คนี้">${icon('plus')}</button>`
    + (projectOf(path) ? `<button type="button" class="tool" data-do="settings" title="ตั้งค่าโปรเจ็ค">${icon('settings')}</button>` : '') + '</div>'
    + (open ? chats.map(itemHtml).join('') || '<p class="is-in">ยังไม่มีแชต</p>' : '');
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
  const paths = projectPaths().filter(path => !found || chats.some(c => c.project === path));
  let html = found && !chats.length ? '<p>ไม่พบแชตที่มีคำนี้</p>' : '';
  if (!found || paths.length) {
    html += `<h2>โปรเจ็ค${found ? '' : `<button type="button" class="tool" data-do="add" title="เพิ่มโปรเจ็ค">${icon('plus')}</button>`}</h2>`
      + (paths.map(path => projectHtml(path, chats.filter(c => c.project === path))).join('') || '<p>เพิ่มโฟลเดอร์ในเครื่องนี้ แล้ว AI จะทำงานกับไฟล์จริงในนั้น</p>');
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
  $('title').textContent = (now.project ? nameOf(now.project) + ' · ' : '') + (row ? row.title : 'แชตใหม่');
  const all = Object.values(state.spent);
  $('month').textContent = `เดือนนี้ ${usd(all.reduce((sum, s) => sum + s.month, 0))}`;
  $('month').title = `ค่าใช้จ่าย AI ทั้งหมด ${usd(all.reduce((sum, s) => sum + s.total, 0))}`;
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
    const attached = (m.files || []).map(f => (f.kind === 'image' ? `<img src="files/${esc(f.name)}" alt="${esc(f.title)}" title="${esc(f.title)}">` : `<span class="file">${icon('file')}${esc(f.title)}</span>`)).join('');
    return (attached ? `<div class="attached">${attached}</div>` : '') + (m.text ? `<div class="bubble">${esc(m.text)}</div>` : '')
      + `<div class="acts">${tool('copy', 'copy', 'คัดลอก')}${now.project ? tool('undo', 'undo', 'ย้อนกลับไปก่อนข้อความนี้') : tool('edit', 'pencil', 'แก้ไขแล้วถามใหม่')}</div>`;
  }
  return `<div class="work"></div><div class="acts${isLast ? ' is-last' : ''}">${tool('copy', 'copy', 'คัดลอก')}${isLast && !now.project ? tool('retry', 'refresh', 'ตอบใหม่') : ''}`
    + `<span>${esc([m.model && modelName(m.model), m.cost ? '$' + m.cost.toFixed(m.cost < 0.01 ? 5 : 3) : ''].filter(Boolean).join(' · '))}</span></div>`;
};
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
  const problem = now.error || last?.error || (last?.cut ? 'คำตอบนี้ยังไม่จบ' : last?.role === 'user' && !editing ? 'คำถามนี้ยังไม่ได้รับคำตอบ' : '');
  if (problem) {
    log.insertAdjacentHTML('beforeend', `<div class="problem"><span>${esc(problem)}</span>`
      + (last?.cut ? '<button type="button" class="btn" data-do="resume">ทำต่อ</button>' : '')
      + (now.project && last?.cut ? '' : '<button type="button" class="btn" data-do="retry">ลองใหม่</button>') + '</div>');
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
  folder.uploads ? 'ถ้าเปิดโปรเจ็คนี้ใน VS Code อยู่ ไฟล์ที่ AI แก้จะถูกอัปโหลดขึ้นเซิร์ฟเวอร์จริงเองทันที' : '',
  isNew && folder.exists && !folder.git ? 'โฟลเดอร์นี้ไม่ได้ใช้ git สิ่งที่คำสั่งแก้หรือลบจะเรียกคืนไม่ได้' : '',
  isNew && folder.settings ? 'โฟลเดอร์นี้มีค่าตั้งของ Claude Code เอง (.claude/settings.json) ซึ่งอนุญาตให้รันคำสั่งโดยไม่ถามได้ ใช้เฉพาะเมื่อไว้ใจที่มา' : ''
].filter(Boolean);
const drawBox = (): void => {
  const project = projectOf(now.project);
  const working = !!now.live;
  const send = $<HTMLButtonElement>('send');
  send.innerHTML = icon(working ? 'stop' : 'arrowUp');
  send.title = working ? 'หยุด (Esc)' : 'ส่ง (Enter)';
  send.disabled = !working && (!!reading.length || (!input.value.trim() && !files.length));
  send.classList.toggle('is-stop', working);
  $('editing').hidden = !editing;
  $('files').innerHTML = files.map((f, i) => `<span class="file">${f.kind === 'image' ? `<img src="files/${esc(f.name)}" alt="">` : icon('file')}${esc(f.title)}<button type="button" class="tool" data-remove="${i}" title="เอาออก">${icon('x')}</button></span>`).join('')
    + reading.map(name => `<span class="file is-reading"><span class="dots"><i></i><i></i><i></i></span>กำลังอ่าน ${esc(name)}</span>`).join('');
  modeSelect.innerHTML = (now.project ? WORK : TALK).map(m => `<option value="${m}">${MODES[m]}</option>`).join('');
  modeSelect.value = now.mode;
  const {model} = state.settings;
  const shown = state.settings.models.includes(model) ? state.settings.models : [model, ...state.settings.models];
  modelSelect.innerHTML = shown.map(id => `<option value="${esc(id)}">${esc(modelName(id))}</option>`).join('') + '<option value="">เลือกโมเดลอื่น…</option>';
  modelSelect.value = model;
  const inside = !!now.project;
  $('hello').textContent = inside ? `จะทำอะไรใน ${nameOf(now.project)} ดี` : 'วันนี้ให้ช่วยเรื่องอะไรดี';
  input.placeholder = inside ? 'บอกสิ่งที่อยากให้ทำ' : 'ถามอะไรก็ได้';
  const notes = !inside ? [] : !project ? ['โฟลเดอร์นี้ไม่ได้อยู่ในรายการโปรเจ็คแล้ว เพิ่มกลับเข้ามาก่อนจึงจะทำต่อได้'] : !project.exists ? ['ไม่พบโฟลเดอร์ของโปรเจ็คนี้แล้ว'] : folderNotes(project, !now.messages.length);
  $('note').hidden = !notes.length;
  $('note').innerHTML = notes.map(esc).join('<br>');
  $('open_code').hidden = $('open_folder').hidden = !project?.exists;
  $('open_web').hidden = !project?.url;
  $('top').querySelectorAll<HTMLElement>('[data-tool], .gap').forEach(b => (b.hidden = !project?.exists));
  if (!project?.exists) tools.close();
  $('suggest').innerHTML = (inside ? WORK_IDEAS : IDEAS).map(text => `<button type="button">${text}</button>`).join('');
  $('projects').innerHTML = inside ? '' : '<span>ทำงานกับไฟล์จริง:</span>' + projectPaths().filter(projectOf).slice(0, 4).map(path => `<button type="button" data-path="${esc(path)}" title="${esc(path)}">${icon('folder')}${esc(nameOf(path))}</button>`).join('')
    + `<button type="button" data-path="">${icon('plus')}เพิ่มโปรเจ็ค</button>`;
  $('welcome').hidden = state.hasKey;
  $('box').hidden = !state.hasKey;
};
const grow = (): void => {
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 260) + 'px';
  $<HTMLButtonElement>('send').disabled = !now.live && (!!reading.length || (!input.value.trim() && !files.length));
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
const attachPdf = async (file: File): Promise<void> => {
  if (file.size > 50_000_000) throw new Error(`${file.name}: PDF ใหญ่เกินไป (ไม่เกิน 50 MB)`);
  const {readPdf} = await import('./pdf.ts');
  const data = new Uint8Array(await file.arrayBuffer());
  const pdf = await readPdf(data, await call('pdfText', {data})).catch((e: Error) => {
    throw new Error(`${file.name}: ${e.message}`);
  });
  const text = pdf.text + (pdf.left.length ? `[ไม่ได้แนบหน้า ${pdf.left.join(', ')} เพราะยาวเกินไป]\n` : '');
  if (text) files.push(await call('attach', {title: file.name, data: new TextEncoder().encode(text)}));
  for (const {page, data} of pdf.pictures) files.push(await call('attach', {title: `${file.name} หน้า ${page}.jpg`, data: new Uint8Array(await data.arrayBuffer())}));
  if (pdf.left.length) toast(`${file.name}: แนบได้ ${pdf.pages - pdf.left.length} จาก ${pdf.pages} หน้า เพราะยาวเกินไป`, 'error');
};
const attach = async (list: Iterable<File>): Promise<void> => {
  for (const file of list) {
    const name = file.name || 'รูปที่วาง';
    reading.push(name);
    drawBox();
    try {
      if (file.type === 'application/pdf' || /\.pdf$/i.test(name)) await attachPdf(file);
      else files.push(await call('attach', {title: name, data: new Uint8Array(await (await smaller(file)).arrayBuffer())}));
    } finally {
      reading = reading.toSpliced(reading.indexOf(name), 1);
      drawBox();
    }
  }
  input.focus();
};
/** A photo with more pixels than a model looks at only costs more */
const smaller = async (file: File): Promise<Blob> => {
  const MAX = 2000;
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return file;
  const picture = await createImageBitmap(file);
  const scale = MAX / Math.max(picture.width, picture.height);
  if (scale >= 1) return file;
  const canvas = new OffscreenCanvas(Math.round(picture.width * scale), Math.round(picture.height * scale));
  canvas.getContext('2d')!.drawImage(picture, 0, 0, canvas.width, canvas.height);
  return canvas.convertToBlob({type: file.type, quality: 0.9});
};

// ---- Asking -----------------------------------------------------------------------
const send = async (text = input.value.trim(), attached = files): Promise<void> => {
  if (now.live || reading.length || (!text && !attached.length)) return;
  const chat = now;
  if (attached.some(f => f.kind === 'image') && models.find(m => m.id === state.settings.model)?.images === false) {
    throw new Error('โมเดลนี้ดูรูปไม่ได้ เลือกโมเดลอื่นก่อน');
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
  if (text === input.value.trim()) input.value = '';
  files = files === attached ? [] : files;
  grow();
  stick = true;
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
  const back = plan.files.length ? `ไฟล์เหล่านี้จะกลับเป็นแบบก่อนข้อความนี้ การแก้ในไฟล์หลังจากนั้นหายทั้งหมด รวมที่คุณแก้เอง: ${plan.files.join(', ')}` : 'ไม่มีไฟล์ที่ต้องย้อน';
  if (!await confirm('ย้อนกลับไปก่อนข้อความนี้', `ข้อความนี้และทุกอย่างหลังจากนี้จะถูกลบออกจากแชต commit ที่ทำไปแล้วและสิ่งที่คำสั่งเปลี่ยนไปจะไม่ถูกย้อน ${back}`, 'ย้อนกลับ', true)) return;
  const done = await call('rewind', {id: chat.id, turn: m.turn, dry: false});
  if (done.skipped) toast(`จำนวนไฟล์ที่ย้อนไม่ได้: ${done.skipped}`, 'error');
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
  if (what === 'allow' && live.ask.kind === 'question' && !Object.keys(answers).length) throw new Error('เลือกคำตอบก่อน');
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
  if (news.type === 'chat') {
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
const editProject = async (project: Project | null, from = ''): Promise<void> => {
  const picked = project ? null : await call('pickFolder', {from});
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
    title: project ? 'ตั้งค่าโปรเจ็ค' : 'เพิ่มโปรเจ็ค',
    ok: project ? 'บันทึก' : 'เพิ่มโปรเจ็ค',
    extra: project ? '<button type="button" class="btn" data-extra>เอาออกจากรายการ</button>' : '',
    body: `<p class="path">${esc(path)}</p>${folderNotes((project || picked)!, true).map(n => `<p class="warning">${esc(n)}</p>`).join('')}`
      + `<label>ชื่อ<input name="name" maxlength="100" value="${esc(project?.name || picked!.name)}" autofocus></label>`
      + `<label>สิทธิ์ของแชตใหม่<select name="mode">${WORK.map(m => `<option value="${m}"${m === mode ? ' selected' : ''}>${MODES[m]}</option>`).join('')}</select></label>`
      + `<label>ที่อยู่เว็บ (ไม่บังคับ)<input name="url" type="text" maxlength="500" placeholder="http://" value="${esc(project?.url)}"></label>`
      + (project ? `<p class="comment">ค่าใช้จ่าย AI เดือนนี้ ${usd(spent.month)} · ทั้งหมด ${usd(spent.total)} รวมคำตอบที่กดหยุดหรือย้อนกลับ และแชตที่ลบไปแล้ว</p>` : ''),
    read: form => {
      const data = new FormData(form);
      return call('saveProject', {path, name: String(data.get('name')), mode: data.get('mode') as Mode, url: String(data.get('url'))});
    },
    ready: (form, close) => form.querySelector('[data-extra]')?.addEventListener('click', () => {
      close(null);
      run((async () => {
        if (!await confirm('เอาออกจากรายการ', 'เอาโปรเจ็คนี้ออกจากรายการหรือไม่ ไฟล์และแชตของโปรเจ็คยังอยู่ครบ', 'เอาออก')) return;
        await call('removeProject', {path});
        state.projects = state.projects.filter(p => p.path !== path);
        if (now.project === path && !now.id) blank();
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

// ---- Settings -----------------------------------------------------------------------
const price = (n: number): string => '$' + n.toFixed(2);
const pickModels = async (): Promise<void> => {
  models = await call('models', {refresh: true});
  const chosen = new Set(state.settings.models);
  const done = await ask<string[]>({
    title: 'โมเดลที่ใช้', ok: 'บันทึก', wide: true,
    body: '<label>ค้นหา<input type="search" id="find" autofocus placeholder="เช่น deepseek, claude, gemini"></label><p class="comment">ราคาเป็นดอลลาร์ต่อหนึ่งล้านโทเค็น (ส่งเข้า / ตอบกลับ) เลือกตัวที่ต้องการให้อยู่ในรายการ</p><div class="models"></div>',
    read: () => {
      if (!chosen.size) throw new Error('เลือกอย่างน้อยหนึ่งโมเดล');
      return [...chosen];
    },
    ready: form => {
      const box = form.querySelector('.models')!;
      const find = form.querySelector<HTMLInputElement>('#find')!;
      const fillIn = (): void => {
        const words = find.value.toLowerCase().split(/\s+/).filter(Boolean);
        const hits = models.filter(m => (words.length ? words.every(w => (m.name + ' ' + m.id).toLowerCase().includes(w)) : chosen.has(m.id)));
        box.innerHTML = hits.slice(0, 100).map(m => `<label><input type="checkbox" value="${esc(m.id)}"${chosen.has(m.id) ? ' checked' : ''}><span><b>${esc(m.name)}</b><small>${esc(m.id)}${m.images ? ' · ดูรูปได้' : ''}</small></span><span class="price">${price(m.input)} / ${price(m.output)}</span></label>`).join('')
          || '<p>ไม่พบโมเดลที่ตรงกับคำค้น</p>';
      };
      find.addEventListener('input', fillIn);
      box.addEventListener('change', e => {
        const {value, checked} = e.target as HTMLInputElement;
        if (checked) chosen.add(value);
        else chosen.delete(value);
      });
      fillIn();
    }
  });
  if (done) {
    const added = done.find(id => !state.settings.models.includes(id));
    const model = added || (done.includes(state.settings.model) ? state.settings.model : done[0]);
    state.settings = await call('settings', {models: done, model});
  }
  drawBox();
};
const saveKey = async (key: string): Promise<void> => {
  if (!key.trim()) throw new Error('วางคีย์ก่อน');
  await call('key', {key: key.trim()});
  state.hasKey = true;
};
const editSettings = async (): Promise<void> => {
  const {settings} = state;
  const saved = await ask<State['settings']>({
    title: 'ตั้งค่า', ok: 'บันทึก',
    body: `<label>คำสั่งที่ใช้กับทุกคำตอบ<textarea name="instructions" rows="4" maxlength="10000" placeholder="เช่น ใช้ PHP 8 กับ Kotchasan เขียนคอมเมนต์เป็นภาษาไทย">${esc(settings.instructions)}</textarea></label>`
      + `<label>คีย์ OpenRouter<input name="key" type="password" autocomplete="off" placeholder="${state.hasKey ? 'ใส่ไว้แล้ว วางคีย์ใหม่ถ้าต้องการเปลี่ยน' : 'sk-or-…'}"></label>`
      + `<label>สี<select name="theme">${[['system', 'ตามเครื่อง'], ['light', 'สว่าง'], ['dark', 'มืด']].map(([v, text]) => `<option value="${v}"${v === settings.theme ? ' selected' : ''}>${text}</option>`).join('')}</select></label>`
      + '<p><button type="button" class="btn" data-models>เลือกโมเดลที่ใช้</button></p>'
      + (state.sandbox ? '' : '<p class="warning">เครื่องนี้ใช้ sandbox ไม่ได้ (ต้องมี bubblewrap กับ socat) AI จึงต้องถามก่อนรันคำสั่งแทบทุกคำสั่ง</p>'),
    read: async form => {
      const data = new FormData(form);
      if (String(data.get('key')).trim()) await saveKey(String(data.get('key')));
      return call('settings', {instructions: String(data.get('instructions')).trim(), theme: data.get('theme') as State['settings']['theme']});
    },
    ready: (form, close) => {
      form.querySelector('[data-models]')!.addEventListener('click', () => {
        close(null);
        run(pickModels());
      });
    }
  });
  if (saved) state.settings = saved;
  drawBox();
};
const drawWelcome = (): void => {
  $('welcome').innerHTML = '<p>Kit คุยกับโมเดลผ่าน OpenRouter วางคีย์ของคุณเพื่อเริ่มใช้ คีย์เก็บไว้ในเครื่องนี้เท่านั้น <a href="https://openrouter.ai/keys" target="_blank">สร้างคีย์</a></p>'
    + '<form><input type="password" name="key" autocomplete="off" placeholder="sk-or-…" aria-label="คีย์ OpenRouter"><button class="btn is-main">เริ่มใช้</button></form>';
  $('welcome').querySelector('form')!.addEventListener('submit', e => {
    e.preventDefault();
    run(saveKey(String(new FormData(e.target as HTMLFormElement).get('key'))).then(() => {
      drawBox();
      input.focus();
    }));
  });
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
        block.querySelector('.md-code-head span')!.insertAdjacentHTML('afterend', `<button type="button" class="see" data-do="preview">${icon('play')}ดูตัวอย่าง</button>`);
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
  $('preview_name').textContent = what.target.dataset.file || 'ตัวอย่าง';
  $('preview_notes').textContent = '';
  built.missing.forEach(ref => note(`หน้านี้ต้องใช้ ${ref} ซึ่งไม่มีในแชตนี้`));
  $('preview_code').innerHTML = built.used.map(b => b.outerHTML).join('');
  $('preview_code').querySelectorAll('.see').forEach(b => b.remove());
  showPart('page');
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', PREVIEW_SANDBOX);
  frame.title = 'ตัวอย่าง';
  frame.src = await call('preview', {html: built.html});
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
  const about: Record<string, string> = {error: 'โค้ดมีข้อผิดพลาด: ', load: 'โหลดไม่ได้: ', blocked: 'ตัวอย่างไม่อนุญาตให้เชื่อมต่อกับ ', link: 'ตัวอย่างไม่เปิดลิงก์ไปที่อื่น: '};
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
  toast('คัดลอกแล้ว');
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
  $('settings').onclick = () => run(editSettings());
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
  $('send').onclick = () => (now.live ? stop() : run(send()));
  $('attach').onclick = () => $('picker').click();
  $<HTMLInputElement>('picker').onchange = e => {
    const picker = e.target as HTMLInputElement;
    run(attach([...picker.files!]).finally(() => (picker.value = '')));
  };
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', e => {
    e.preventDefault();
    if (e.dataTransfer?.files.length && state.hasKey) run(attach([...e.dataTransfer.files]));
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
  modelSelect.onchange = () => {
    if (modelSelect.value) run(call('settings', {model: modelSelect.value}).then(s => (state.settings = s)));
    else run(pickModels().finally(drawBox));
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
  scroller.addEventListener('scroll', () => {
    stick = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
    $('down').hidden = stick;
  });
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
      else toast('ไฟล์นี้อยู่นอกโฟลเดอร์ของโปรเจ็ค เปิดใน VS Code แทน', 'error');
    } else if (what === 'undo') run(undo(m));
    else if (what === 'retry') run(retry());
    else if (what === 'resume') run(send('ทำต่อ', []));
    else if (what === 'copy') run(copy(textOf(m)));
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
    if (e.defaultPrevented || document.querySelector('dialog')) return;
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
    } else if (e.ctrlKey && !e.altKey && !e.shiftKey && ['n', 'k', 'b', 'e', 'g'].includes(e.key.toLowerCase())) {
      e.preventDefault();
      if (e.key === 'n') blank(now.project);
      else if (e.key === 'e') toggleTool('files');
      else if (e.key === 'g') toggleTool('git');
      else if (e.key === 'b') setSide(document.body.classList.contains('is-side-closed'));
      else {
        setSide(true);
        $('search').focus();
      }
    }
  });
};
const rename = async (chat: ChatRow): Promise<void> => {
  const title = await ask<string>({title: 'เปลี่ยนชื่อแชต', body: `<label>ชื่อแชต<input name="title" maxlength="120" value="${esc(chat.title)}" autofocus></label>`, ok: 'บันทึก', read: form => String(new FormData(form).get('title')).trim() || undefined});
  if (title) listed(await call('rename', {id: chat.id, title}));
};
const remove = async (chat: ChatRow): Promise<void> => {
  if (!await confirm('ลบแชต', `ลบ “${chat.title}” หรือไม่ ลบแล้วเรียกคืนไม่ได้`, 'ลบ', true)) return;
  await call('remove', {id: chat.id});
  state.chats = state.chats.filter(c => c.id !== chat.id);
  if (now.id === chat.id) blank(now.project);
  else drawList();
};

state = await call('state', null);
listen();
drawWelcome();
blank();
models = await call('models', {}).catch(() => []);
drawBox();

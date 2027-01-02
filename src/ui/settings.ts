/** The settings: everything is kept as soon as it is changed */
import type {About, Actions, Backup, Bridge, EngineName, Model, Provider, Server, ServerState, Settings, State} from '../shared/types.ts';
import {confirm, esc, icon, toast, usd, type Icon} from './dom.ts';
import {locale, many, tr} from '../shared/words.ts';

export type Section = 'general' | 'engine' | 'providers' | 'mcp' | 'tools' | 'costs' | 'backup' | 'about';
export interface SettingsOptions {
  call: Bridge['call'];
  run: (work: Promise<unknown>) => void;
  state: () => State;
  save: (change: Partial<Settings>) => Promise<void>;
  /** Providers changed: load the models again. added: the one that can be used now */
  changed: (added?: Provider) => Promise<void>;
  modelName: (id: string) => string;
  projectName: (path: string) => string;
}

export const ENGINES: Record<EngineName, string> = {claude: 'Claude Code', kit: 'Kit'};
const SECTIONS: [Section, string, Icon][] = [['general', tr('ทั่วไป', 'General'), 'settings'], ['engine', tr('เครื่องยนต์', 'Engine'), 'engine'], ['providers', tr('ผู้ให้บริการโมเดล', 'Model providers'), 'key'], ['mcp', 'MCP', 'plug'], ['tools', tr('เครื่องมือของ AI', 'Tools of the AI'), 'wrench'], ['costs', tr('ค่าใช้จ่าย', 'Costs'), 'wallet'], ['backup', tr('ข้อมูลสำรอง', 'Backup'), 'backup'], ['about', tr('เกี่ยวกับ Kit', 'About Kit'), 'info']];
const SHORTCUTS = [['Ctrl+N', tr('แชตใหม่', 'New chat')], ['Ctrl+K', tr('ค้นหาในแชต', 'Search the chats')], ['Ctrl+B', tr('ซ่อนหรือแสดงรายการแชต', 'Hide or show the list of chats')], ['Ctrl+M', tr('เลือกโมเดล', 'Choose a model')], ['Ctrl+,', tr('ตั้งค่า', 'Settings')], ['Ctrl+E', tr('ไฟล์ของโปรเจ็ค', 'Files of the project')], ['Ctrl+G', tr('การแก้ไขและ commit', 'Changes and commits')], ['Ctrl+`', tr('เทอร์มินัล', 'Terminal')], ['Esc', tr('หยุดคำตอบ', 'Stop the answer')]];
const SERVER_STATE: Record<ServerState['state'], string> = {connected: tr('เชื่อมแล้ว', 'Connected'), failed: tr('เชื่อมไม่ได้', 'Cannot connect'), 'needs-auth': tr('ต้องเข้าสู่ระบบ', 'Needs a sign-in'), pending: tr('ยังไม่ตอบ', 'No answer yet'), disabled: tr('ปิดอยู่', 'Off')};

const WHY_NO_SANDBOX = (platform: string): string => (platform === 'win32' ? tr('บน Windows ยังไม่มี sandbox', 'Windows has no sandbox yet.') : tr('เครื่องนี้ใช้ sandbox ไม่ได้ ต้องติดตั้ง bubblewrap กับ socat และระบบต้องอนุญาตให้ใช้', 'The sandbox does not work on this computer: it needs bubblewrap and socat, and a system that allows it.'));
const options = (list: [string, string][], now: string): string => list.map(([v, text]) => `<option value="${v}"${v === now ? ' selected' : ''}>${text}</option>`).join('');
const check = (name: string, on: boolean, text: string, about = ''): string => `<label class="switch"><input type="checkbox" name="${name}"${on ? ' checked' : ''}><span>${text}${about ? `<small>${about}</small>` : ''}</span></label>`;

export const openSettings = (o: SettingsOptions, first: Section = 'general'): void => {
  const {call, run} = o;
  const box = document.createElement('dialog');
  box.className = 'is-settings';
  box.innerHTML = `<nav><h2>${tr('ตั้งค่า', 'Settings')}</h2>${SECTIONS.map(([id, text, i]) => `<button type="button" data-section="${id}">${icon(i)}${text}</button>`).join('')}</nav>`
    + `<div class="grow"><header><h2></h2><button type="button" class="tool" data-close title="${tr('ปิด (Esc)', 'Close (Esc)')}">${icon('x')}</button></header><div class="section"></div></div>`;
  let now: Section = first;
  /** A new element for every section, so that what listens to the old one goes with it */
  const fresh = (html: string): HTMLElement => {
    const section = document.createElement('div');
    section.className = 'section';
    section.innerHTML = html;
    box.querySelector('.section')!.replaceWith(section);
    return section;
  };
  const show = (section: Section): void => {
    now = section;
    box.querySelectorAll<HTMLElement>('[data-section]').forEach(b => b.setAttribute('aria-current', String(b.dataset.section === section)));
    box.querySelector('header h2')!.textContent = SECTIONS.find(([id]) => id === section)![1];
    fresh('');
    run(Promise.resolve(draw[section]()));
  };
  /** Whether the person is still there after something was waited for */
  const still = (section: Section): boolean => box.isConnected && now === section;

  const general = async (): Promise<void> => {
    const {settings} = o.state();
    const about = await call('about', null);
    if (!still('general')) return;
    const at = fresh(`<label>${tr('คำสั่งที่ใช้กับทุกคำตอบ', 'Instructions for every answer')}<textarea name="instructions" rows="5" maxlength="10000" placeholder="${tr('เช่น ตอบสั้น ๆ ใช้ PHP 8 กับ Kotchasan', 'Such as: Keep answers short. I use PHP 8.')}">${esc(settings.instructions)}</textarea></label>`
      + (about.instructions ? `<p class="comment">${tr('ในโปรเจ็ค AI อ่าน', 'In projects the AI also reads')} <code>${esc(about.instructions)}</code> ${tr('ด้วย ซึ่งเป็นไฟล์เดียวกับที่ Claude Code ใช้', 'which Claude Code uses too')} <button type="button" class="link" data-open>${tr('เปิดไฟล์', 'Open the file')}</button></p>` : '')
      + `<label>${tr('แชตใหม่ที่ไม่ได้อยู่ในโปรเจ็ค', 'New chats outside a project')}<select name="mode">${options([['read', tr('อ่านไฟล์ในเครื่องและใช้ MCP ได้', 'Can read files on this computer and use MCP')], ['chat', tr('แชตอย่างเดียว ประหยัดกว่า', 'Only chat, cheaper')]], settings.mode)}</select></label>`
      + `<label>${tr('สี', 'Colors')}<select name="theme">${options([['system', tr('ตามเครื่อง', 'Like the computer')], ['light', tr('สว่าง', 'Light')], ['dark', tr('มืด', 'Dark')]], settings.theme)}</select></label>`
      + `<label>${tr('ภาษา', 'Language')}<select name="language">${options([['system', tr('ตามเครื่อง', 'Like the computer')], ['th', 'ไทย'], ['en', 'English']], settings.language)}</select></label>`
      + `<p class="comment">${tr('ภาษาของหน้าจอ ส่วน AI ตอบเป็นภาษาที่คุณพิมพ์', 'For the screens. The AI answers in the language you write in')}</p>`
      + check('notify', settings.notify, tr('แจ้งเตือนเมื่อทำเสร็จหรือรอคำตอบ', 'Tell me when it is done or waits for an answer'), tr('เฉพาะตอนที่หน้าต่าง Kit ไม่ได้อยู่ข้างหน้า', 'Only while the window of Kit is not in front')));
    at.addEventListener('change', e => {
      const field = e.target as HTMLInputElement;
      run(o.save({[field.name]: field.type === 'checkbox' ? field.checked : field.value.trim()}).then(() => {
        if (field.name === 'language') field.value = o.state().settings.language; // the person may have said no
      }));
    });
    at.querySelector('[data-open]')?.addEventListener('click', () => run(call('openPath', {path: about.instructions, how: 'code'})));
  };

  const engine = (): void => {
    const choice = (name: EngineName, text: string, about: string): string => `<label class="switch"><input type="radio" name="engine" value="${name}"${o.state().settings.engine === name ? ' checked' : ''}><span>${text}<small>${about}</small></span></label>`;
    const at = fresh(`<p>${tr('เครื่องยนต์คือส่วนที่คุยกับโมเดล แก้ไฟล์ และรันคำสั่ง แชตใหม่ใช้ตัวที่เลือกไว้ที่นี่', 'The engine talks to the model, edits files and runs commands. New chats use the one that you choose here')}</p>`
      + choice('claude', 'Claude Code', tr('ของ Anthropic ผ่านงานจริงมามากกว่า', 'By Anthropic. It has done more real work'))
      + choice('kit', tr('Kit (ทดลอง)', 'Kit (trial)'), tr('เครื่องยนต์ของ Kit เอง ทำได้เหมือนกัน แต่ผ่านงานจริงมาน้อยกว่า', 'Kit’s own engine. It does the same things, but has done less real work'))
      + `<p class="comment">${tr('แชตที่มีอยู่แล้วใช้เครื่องยนต์เดิมต่อ ชื่อของมันอยู่ใต้ช่องพิมพ์ข้างโมเดล กดที่ชื่อเพื่อเปลี่ยนเฉพาะแชตนั้น และใต้ทุกคำตอบบอกไว้ว่าตัวไหนทำ', 'Chats that you already have stay with theirs. Its name is below the message box, beside the model: click it to change that chat alone. Below every answer you see which one did it')}</p>`);
    at.addEventListener('change', e => run(o.save({engine: (e.target as HTMLInputElement).value as EngineName})));
  };

  // ---- Providers --------------------------------------------------------------
  const providers = async (open = ''): Promise<void> => {
    const {list, credit} = await call('providers', null);
    if (!still('providers')) return;
    const usable = (p: Provider): boolean => p.hasKey || p.own || (p.local && p.count > 0);
    const status = (p: Provider): string => (p.problem && !p.local ? `<span class="is-error">${esc(p.problem)}</span>` : usable(p) ? `<span class="is-good">${p.count ? tr(`${p.count} โมเดล`, many(p.count, 'model')) : tr('พร้อมใช้', 'Ready')}</span>` : `<span>${p.local ? tr('ไม่ได้เปิดอยู่', 'Not running') : tr('ยังไม่ได้ใส่คีย์', 'No key yet')}</span>`);
    const keyField = (p?: Provider): string => `<label>${tr(`คีย์ API${p?.own === false ? '' : ' (ถ้ามี)'}`, `API key${p?.own === false ? '' : ' (if there is one)'}`)}<input name="key" type="password" autocomplete="off" placeholder="${p?.hasKey ? tr('ใส่ไว้แล้ว วางคีย์ใหม่ถ้าต้องการเปลี่ยน', 'A key is set. Paste a new one to change it') : tr('วางคีย์ที่นี่', 'Paste the key here')}"></label>`;
    const ownFields = (p?: Provider): string => `<label>${tr('ชื่อ', 'Name')}<input name="name" maxlength="60" value="${esc(p?.name)}" placeholder="${tr('เช่น Together', 'Such as Together')}"></label><label>${tr('ที่อยู่ API', 'API address')}<input name="url" value="${esc(p?.url)}" placeholder="https://api.example.com/v1" required></label>`
      + `<label>${tr('รูปแบบ API', 'Kind of API')}<select name="api">${options([['chat', tr('เข้ากันได้กับ OpenAI (Chat Completions)', 'Works like OpenAI (Chat Completions)')], ['messages', tr('เข้ากันได้กับ Anthropic (Messages)', 'Works like Anthropic (Messages)')]], p?.api || 'chat')}</select></label>`;
    const card = (p: Provider): string => `<details class="card" data-id="${esc(p.id)}"${p.id === open ? ' open' : ''}><summary>${icon('chevron')}<b>${esc(p.name)}</b>${status(p)}</summary><form>`
      + (p.local ? `<p class="comment">${tr('รันโมเดลในเครื่องนี้ ไม่เสียเงินและข้อมูลไม่ออกจากเครื่อง Kit หาเจอเองเมื่อโปรแกรมเปิดอยู่ที่', 'Runs models on this computer: free, and nothing leaves it. Kit finds it by itself while it runs at')} <code>${esc(p.url)}</code>${p.id === 'ollama' ? ` ${tr('ปกติ Ollama ให้โมเดลอ่านได้ครั้งละ 4,096 โทเค็น พอสำหรับคุย ถ้าจะให้อ่านไฟล์หรือทำงานในโปรเจ็ค ตั้ง', 'Ollama normally lets a model read 4,096 tokens at a time, which is enough to talk. To read files or work in a project, set')} <code>OLLAMA_CONTEXT_LENGTH=32768</code> ${tr('ขึ้นไปก่อนเปิด Ollama', 'or more before you start Ollama')}` : ''}</p>` : (p.own ? ownFields(p) : '') + keyField(p))
      + (p.id === 'openrouter' && credit ? `<p class="comment">${tr(`คีย์นี้ใช้ไปแล้ว ${usd(credit.used)}${credit.left === null ? '' : ` เหลือให้ใช้อีก ${usd(credit.left)}`}`, `This key has used ${usd(credit.used)}${credit.left === null ? '' : `, ${usd(credit.left)} left`}`)}</p>` : '')
      + `<div class="row">${p.local ? `<button class="btn">${tr('ตรวจอีกครั้ง', 'Check again')}</button>` : `<button class="btn is-main">${tr('บันทึก', 'Save')}</button>`}${p.keys ? `<a href="${esc(p.keys)}" target="_blank">${tr('สร้างคีย์', 'Get a key')}</a>` : ''}<span class="grow"></span>`
      + (p.own ? `<button type="button" class="btn" data-do="remove">${tr('เอาออก', 'Remove')}</button>` : p.hasKey ? `<button type="button" class="btn" data-do="forget">${tr('ลบคีย์', 'Delete the key')}</button>` : '') + '</div></form></details>';
    const at = fresh(`<p class="comment">${tr('OpenRouter คีย์เดียวใช้ได้หลายร้อยโมเดล ถ้ามีคีย์ของเจ้าอื่นหรือรันโมเดลเอง ใช้ร่วมกันได้ โมเดลทั้งหมดรวมอยู่ในปุ่มเลือกโมเดลใต้ช่องพิมพ์ คีย์เก็บในเครื่องนี้และไม่ถูกส่งให้ AI', 'One OpenRouter key works with hundreds of models. Keys of other providers and models of your own can be used beside it. All models are behind the model button under the message box. Keys stay on this computer and never go to the AI.')}</p>`
      + [...list].sort((a, b) => Number(usable(b)) - Number(usable(a))).map(card).join('')
      + `<details class="card" data-id=""${open === 'new' ? ' open' : ''}><summary>${icon('plus')}<b>${tr('เพิ่มผู้ให้บริการอื่น', 'Add another provider')}</b></summary><form>${ownFields()}${keyField()}<div class="row"><button class="btn is-main">${tr('เพิ่ม', 'Add')}</button></div></form></details>`);
    at.addEventListener('submit', e => {
      e.preventDefault();
      const form = e.target as HTMLFormElement;
      const button = form.querySelector<HTMLButtonElement>('button:not([type])')!;
      const {id} = form.closest<HTMLElement>('.card')!.dataset;
      const p = list.find(x => x.id === id);
      const text = (name: string): string | undefined => form.querySelector<HTMLInputElement>(`[name=${name}]`)?.value.trim();
      const key = text('key');
      button.disabled = true;
      run((async () => {
        if (p?.local) {
          await o.changed();
        } else {
          if (p && !p.own && !key) throw new Error(tr('วางคีย์ก่อน', 'Paste a key first'));
          const saved = await call('saveProvider', {id: id!, name: text('name'), url: text('url'), api: text('api') as Provider['api'], ...(key || !p ? {key: key || ''} : {})});
          await o.changed(saved);
          toast(tr(`ใช้ ${saved.name} ได้แล้ว${saved.count ? ` มี ${saved.count} โมเดล` : ` พิมพ์ชื่อโมเดลในช่องค้นหาของปุ่มเลือกโมเดล`}`, `${saved.name} is ready${saved.count ? ` with ${many(saved.count, 'model')}` : `. Type the name of a model into the search box of the model button`}`));
        }
        await providers(id);
      })().finally(() => (button.disabled = false)));
    });
    at.addEventListener('click', e => {
      const what = (e.target as Element).closest<HTMLElement>('[data-do]')?.dataset.do;
      const p = list.find(x => x.id === (e.target as Element).closest<HTMLElement>('.card')?.dataset.id);
      if (!what || !p) return;
      run((async () => {
        if (!await confirm(what === 'remove' ? tr('เอาผู้ให้บริการออก', 'Remove the provider') : tr('ลบคีย์', 'Delete the key'), tr(`${what === 'remove' ? `เอา ${p.name} ออกพร้อมคีย์` : `ลบคีย์ของ ${p.name} ออกจากเครื่องนี้`}หรือไม่ แชตเดิมยังอยู่ครบ`, `${what === 'remove' ? `Remove ${p.name} and its key` : `Delete the key of ${p.name} from this computer`}? Your chats stay.`), what === 'remove' ? tr('เอาออก', 'Remove') : tr('ลบคีย์', 'Delete the key'), true)) return;
        await (what === 'remove' ? call('removeProvider', {id: p.id}) : call('saveProvider', {id: p.id, key: ''}));
        await o.changed();
        await providers();
      })());
    });
  };

  // ---- MCP ---------------------------------------------------------------------
  let states: ServerState[] = [];
  /** The server whose page is open in the browser now */
  let waiting = '';
  /** Services where Kit has to be registered by hand, with the address to come back to */
  const hands = new Map<string, string>();
  const signIn = (s: Server, state?: ServerState): string => {
    const hand = hands.get(s.name);
    if (waiting === s.name) return `<div class="row"><span class="grow">${tr('รอคุณอนุญาตในเบราว์เซอร์…', 'Waiting for you to allow it in the browser…')}</span><button type="button" class="btn" data-do="cancel">${tr('ยกเลิก', 'Cancel')}</button></div>`;
    if (s.login && state?.state !== 'needs-auth') return `<div class="row"><span class="grow">${tr('เข้าสู่ระบบแล้ว token เก็บแบบเข้ารหัสในเครื่องนี้ และไม่ถูกส่งให้ AI', 'Signed in. The token is kept encrypted on this computer and never goes to the AI')}</span><button type="button" class="btn" data-do="logout">${tr('ออกจากระบบ', 'Sign out')}</button></div>`;
    if (state?.state !== 'needs-auth') return '';
    return (hand ? `<p>${tr('บริการนี้ไม่ให้ Kit ลงทะเบียนเอง สร้าง OAuth app ในหน้าตั้งค่าของบริการ ใส่ที่อยู่กลับ (redirect หรือ callback URL) เป็น', 'This service does not let Kit register itself. Make an OAuth app in the settings of the service, with this address to come back to (redirect or callback URL):')} <code>${esc(hand)}</code> ${tr('แล้วนำค่ามาใส่ที่นี่', 'and put its values here')}</p>`
      + `<label>Client ID<input name="client_id" autocomplete="off"></label><label>${tr('Client secret (ถ้าบริการให้มา)', 'Client secret (if the service gives one)')}<input name="client_secret" type="password" autocomplete="off"></label>` : '')
      + `<div class="row"><span class="grow">${hand ? '' : tr('เปิดเบราว์เซอร์ให้คุณอนุญาต แล้วกลับมาที่นี่เอง', 'Your browser opens so that you can allow it, then you come back here')}</span><button type="button" class="btn is-main" data-do="login">${tr('เข้าสู่ระบบ', 'Sign in')}</button></div>`;
  };
  const login = async (name: string, client?: {id: string; secret: string}): Promise<void> => {
    waiting = name;
    await mcp(false);
    try {
      const hand = await call('loginServer', {name, client});
      if (hand) hands.set(name, hand.redirect);
      else {
        hands.delete(name);
        states = states.filter(s => s.name !== name);
        toast(tr(`เข้าสู่ระบบ ${name} แล้ว`, `Signed in to ${name}`));
      }
    } finally {
      if (waiting === name) waiting = '';
      if (still('mcp')) await mcp();
    }
    if (!hands.has(name)) await checkAll();
  };
  const serverForm = (s?: Server): string => `<form data-was="${esc(s?.name)}"><label>${tr('ชื่อ', 'Name')}<input name="name" maxlength="40" value="${esc(s?.name)}" placeholder="${tr('เช่น github', 'Such as github')}" required></label>`
    + `<label>${tr('ชนิด', 'Kind')}<select name="type">${options([['command', tr('โปรแกรมในเครื่อง (stdio)', 'Program on this computer (stdio)')], ['http', tr('ที่อยู่เว็บ (HTTP)', 'Web address (HTTP)')], ['sse', tr('ที่อยู่เว็บแบบเก่า (SSE)', 'Old kind of web address (SSE)')]], s?.type || 'command')}</select></label>`
    + `<label><span data-what></span><textarea name="what" rows="2" required>${esc(s?.what)}</textarea></label><label><span data-secrets></span><textarea name="secrets" rows="2">${esc(s?.secrets)}</textarea></label>`
    + `<div class="row"><button class="btn is-main">${s ? tr('บันทึก', 'Save') : tr('เพิ่ม', 'Add')}</button><span class="grow"></span>${s ? `<button type="button" class="btn" data-do="remove">${tr('เอาออก', 'Remove')}</button>` : ''}</div></form>`;
  const label = (form: HTMLFormElement): void => {
    const command = form.querySelector<HTMLSelectElement>('[name=type]')!.value === 'command';
    form.querySelector('[data-what]')!.textContent = command ? tr('คำสั่งที่เปิดเซิร์ฟเวอร์ (หรือวาง JSON จากคู่มือของเซิร์ฟเวอร์)', 'Command that starts the server (or paste the JSON from its manual)') : tr('ที่อยู่', 'Address');
    form.querySelector('[data-secrets]')!.textContent = (command ? tr('ตัวแปรแวดล้อม', 'Environment variables') : 'Header') + tr(` บรรทัดละหนึ่งตัว ${command ? 'ชื่อ=ค่า' : 'เช่น Authorization=Bearer …'} (เก็บแบบเข้ารหัส)`, `, one on each line: ${command ? 'NAME=value' : 'such as Authorization=Bearer …'} (kept encrypted)`);
    form.querySelector<HTMLTextAreaElement>('[name=what]')!.placeholder = command ? 'npx -y @modelcontextprotocol/server-filesystem /home/me/notes' : 'https://example.com/mcp';
  };
  /** What was allowed goes with the server, not to another one that gets its name later */
  const renamed = async (was: string, name = ''): Promise<void> => {
    const {mcpOff, mcpTrust} = o.state().settings;
    const now = (names: string[]): string[] => names.flatMap(n => (n !== was ? [n] : name ? [name] : []));
    if (was && was !== name && [...mcpOff, ...mcpTrust].includes(was)) await o.save({mcpOff: now(mcpOff), mcpTrust: now(mcpTrust)});
    const {[was]: follows, ...mcpFollow} = o.state().settings.mcpFollow;
    if (was && was !== name && follows !== undefined) await o.save({mcpFollow: {...mcpFollow, ...(name ? {[name]: follows} : {})}});
  };
  /** What the manuals of MCP servers tell to put into a file of settings */
  const fromJson = (form: HTMLFormElement, text: string): boolean => {
    try {
      const json = JSON.parse(text);
      const servers = json.mcpServers || json.servers || (json.command || json.url ? {'': json} : json);
      const [[name, s]] = Object.entries<any>(servers);
      if (!s.command && !s.url) return false;
      const set = (field: string, value: string): void => {
        form.querySelector<HTMLInputElement>(`[name=${field}]`)!.value = value;
      };
      if (name) set('name', name);
      set('type', s.command ? 'command' : s.type === 'sse' ? 'sse' : 'http');
      set('what', s.url || [s.command, ...s.args || []].map((w: string) => (/[\s"']/.test(w) ? (w.includes('"') ? `'${w}'` : `"${w}"`) : w)).join(' '));
      set('secrets', Object.entries(s.env || s.headers || {}).map(([k, v]) => `${k}=${v}`).join('\n'));
      label(form);
      return true;
    } catch {
      return false;
    }
  };
  const mcp = async (checking = true): Promise<void> => {
    const servers = await call('servers', null);
    if (!still('mcp')) return;
    const card = (s: Server): string => {
      const state = states.find(x => x.name === s.name);
      const shown = !s.on ? `<span>${tr('ปิดอยู่', 'Off')}</span>` : state ? `<span class="${state.state === 'connected' ? 'is-good' : 'is-error'}">${SERVER_STATE[state.state]}${state.tools.length ? ` ${tr(`· ${state.tools.length} เครื่องมือ`, `· ${many(state.tools.length, 'tool')}`)}` : ''}</span>` : `<span>${checking ? tr('กำลังตรวจ…', 'Checking…') : ''}</span>`;
      return `<details class="card" data-name="${esc(s.name)}"><summary>${icon('chevron')}<b>${esc(s.name)}</b>${shown}</summary><div>`
        + (s.on && state?.error && state.state !== 'needs-auth' ? `<p class="warning">${esc(state.error)}</p>` : '') + (s.on ? signIn(s, state) : '')
        + check('on', s.on, tr('เปิดใช้', 'Use it')) + check('trusted', s.trusted, tr('ใช้ได้ทุกเครื่องมือโดยไม่ต้องถาม', 'All tools may be used without asking'), tr('ถ้าไม่เลือก เครื่องมือที่แก้ข้อมูลได้จะถามก่อนทุกครั้ง', 'Otherwise tools that can change something ask every time'))
        + check('follows', s.follows, tr('เป็นแหล่งกฎและ skill ของงาน', 'Rules and skills for the work come from it'), tr('Kit ขอกฎของโปรเจ็คจากเครื่องมือ project_context ก่อนเริ่มตอบ ให้มาก่อนไฟล์อย่าง CLAUDE.md และ AI เปิด skill ของเซิร์ฟเวอร์นี้เองได้', 'Before an answer Kit asks its tool project_context for the rules of the project, which come before files such as CLAUDE.md, and the AI may open its skills by itself'))
        + (state?.skills?.length ? `<details class="names"><summary>${tr(`skill ${state.skills.length} ตัว เรียกในแชตด้วย /ชื่อ`, `${many(state.skills.length, 'skill')}, called in a chat as /name`)}</summary><ul>${state.skills.map(k => `<li><code>/${esc(k.name)}</code> ${esc(k.about)}</li>`).join('')}</ul></details>` : '')
        + (state?.tools.length ? `<details class="names"><summary>${tr(`เครื่องมือ ${state.tools.length} ตัว`, many(state.tools.length, 'tool'))}</summary><ul>${state.tools.map(t => `<li><code>${esc(t.name)}</code>${t.reads ? '' : ` <i>${tr('แก้ข้อมูลได้', 'Can change data')}</i>`}</li>`).join('')}</ul></details>` : '')
        + (s.from === 'claude' ? `<p class="comment">${tr(`${esc(s.what)} · มาจากการตั้งค่าของ Claude Code (`, `${esc(s.what)} · from the settings of Claude Code (`)}<code>~/.claude.json</code>${tr(') แก้ด้วยคำสั่ง', '), changed with the command')} <code>claude mcp</code></p>` : serverForm(s)) + '</div></details>';
    };
    const open = [...box.querySelectorAll<HTMLElement>('.card[open]')].map(c => c.dataset.name);
    const at = fresh(`<p class="comment">${tr('MCP ต่อ AI เข้ากับโปรแกรมและบริการอื่น เช่น ฐานความรู้ GitHub หรือปฏิทิน ใช้ได้ในโปรเจ็คและในแชตแบบ “อ่านโค้ดและข้อมูลในเครื่อง”', 'MCP connects the AI to other programs and services, such as a knowledge base, GitHub or a calendar. It works in projects and in chats that may “Read code and data on this computer”.')}</p>`
      + (servers.map(card).join('') || `<p>${tr('ยังไม่มีเซิร์ฟเวอร์', 'No servers yet')}</p>`) + `<details class="card" data-name=""><summary>${icon('plus')}<b>${tr('เพิ่มเซิร์ฟเวอร์ MCP', 'Add an MCP server')}</b></summary><div>${serverForm()}</div></details>`
      + (servers.length ? `<div class="row"><button type="button" class="btn" data-do="check">${tr('ตรวจอีกครั้ง', 'Check again')}</button></div>` : ''));
    at.querySelectorAll<HTMLDetailsElement>('.card').forEach(c => (c.open = open.includes(c.dataset.name)));
    at.querySelectorAll('form').forEach(label);
    at.addEventListener('change', e => {
      const field = e.target as HTMLInputElement;
      if (field.name === 'type') label(field.form!);
      const name = field.closest<HTMLElement>('.card')!.dataset.name!;
      const {mcpOff, mcpTrust} = o.state().settings;
      const without = (names: string[]): string[] => names.filter(n => n !== name);
      if (field.name === 'trusted') run(o.save({mcpTrust: field.checked ? [...without(mcpTrust), name] : without(mcpTrust)}));
      if (field.name === 'follows') run(o.save({mcpFollow: {...o.state().settings.mcpFollow, [name]: field.checked}}));
      if (field.name === 'on') run(o.save({mcpOff: field.checked ? without(mcpOff) : [...without(mcpOff), name]}).then(() => mcp().then(checkAll)));
    });
    at.addEventListener('input', e => {
      const field = e.target as HTMLTextAreaElement;
      if (field.name === 'what' && field.value.trim().startsWith('{')) fromJson(field.form!, field.value);
    });
    at.addEventListener('submit', e => {
      e.preventDefault();
      const form = e.target as HTMLFormElement;
      const data = Object.fromEntries(new FormData(form)) as Record<string, string>;
      run(call('saveServer', {was: form.dataset.was!, name: data.name.trim(), type: data.type as Server['type'], what: data.what, secrets: data.secrets}).then(async () => {
        states = states.filter(s => s.name !== data.name.trim());
        hands.delete(form.dataset.was!);
        await renamed(form.dataset.was!, data.name.trim());
        await mcp();
        box.querySelector<HTMLDetailsElement>('.card[data-name=""]')!.open = false; // drawn anew meanwhile
        await checkAll();
      }));
    });
    at.addEventListener('click', e => {
      const button = (e.target as Element).closest<HTMLElement>('[data-do]');
      if (!button) return;
      const name = button.closest<HTMLElement>('.card')?.dataset.name || '';
      const field = (id: string): string => button.closest('.card')!.querySelector<HTMLInputElement>(`[name=${id}]`)?.value.trim() || '';
      const id = field('client_id');
      if (button.dataset.do === 'check') run(mcp().then(checkAll));
      else if (button.dataset.do === 'login' && hands.has(name) && !id) toast(tr('ใส่ Client ID ก่อน', 'Enter the client ID first'), 'error');
      else if (button.dataset.do === 'login') run(login(name, id ? {id, secret: field('client_secret')} : undefined));
      else if (button.dataset.do === 'cancel') run(call('cancelLogin', null));
      else if (button.dataset.do === 'logout') run(call('logoutServer', {name}).then(() => mcp()).then(checkAll));
      else run(confirm(tr('เอาเซิร์ฟเวอร์ออก', 'Remove the server'), tr(`เอา ${name} ออกพร้อมค่าตั้งหรือไม่`, `Remove ${name} and its settings?`), tr('เอาออก', 'Remove'), true).then(async yes => {
        if (!yes) return;
        await call('removeServer', {name});
        await renamed(name);
        await mcp(false);
      }));
    });
  };
  const checkAll = async (): Promise<void> => {
    states = await call('checkServers', null);
    if (!still('mcp')) return;
    // What the person is writing meanwhile stays
    if (box.querySelector('.section :is(input:not([type=checkbox]), textarea):focus')) toast(tr('ตรวจเซิร์ฟเวอร์ MCP เสร็จแล้ว', 'The MCP servers are checked'));
    else await mcp(false);
  };

  // ---- The rest ------------------------------------------------------------------
  const tools = async (): Promise<void> => {
    const {settings, sandbox} = o.state();
    const drawers = await call('drawers', null);
    if (!still('tools')) return;
    const reviewers: [string, string][] = [['', tr('โมเดลเดียวกับแชต', 'The model of the chat')], ...[...new Set([settings.reviewer, ...settings.models])].filter(Boolean).map((id): [string, string] => [id, o.modelName(id)])];
    const at = fresh(check('webSearch', settings.webSearch, tr('ค้นเว็บได้', 'Search the web'), tr('AI ค้นเองเมื่อต้องใช้ข้อมูลใหม่ ครั้งละราว $0.006 ผ่าน OpenRouter จึงต้องมีคีย์ OpenRouter แม้จะคุยกับโมเดลของเจ้าอื่น', 'The AI searches when it needs news. About $0.006 each time through OpenRouter, so it needs an OpenRouter key even when you talk to a model of another provider'))
      + check('pictures', settings.pictures, tr('สร้างและแก้รูปได้', 'Make and edit pictures'), tr('เมื่อคุณขอรูป AI สร้างผ่าน OpenRouter และแสดงในแชต ในโปรเจ็คบันทึกเป็นไฟล์ให้ด้วย ส่วนรูปตัวอย่างในคลังของ Kit ใช้ได้ฟรีเสมอ', 'When you ask for a picture, the AI makes it through OpenRouter and shows it in the chat; in a project it is also saved as a file. The sample pictures that come with Kit are always free'))
      + `<label>${tr('โมเดลที่สร้างรูป', 'Model that makes pictures')}<select name="drawer">${options(drawers.map((d): [string, string] => [d.id, `${d.name} · ${d.about}`]), settings.drawer || drawers[0].id)}</select></label>`
      + `<h3>${tr('ตรวจงาน', 'Checking the work')}</h3><label>${tr('โมเดลที่ตรวจเมื่อกดปุ่ม “ตรวจงาน”', 'Model that checks when you click “Check the work”')}<select name="reviewer">${options(reviewers, settings.reviewer)}</select></label>`
      + `<p class="comment">${tr('แค่ให้ AI ตัวใหม่ที่ไม่เห็นแชตเดิมตรวจซ้ำก็เจอข้อผิดร้ายแรงได้แล้ว แม้ใช้โมเดลเดียวกัน ถ้าเป็นงานสำคัญ เช่น การเข้าสู่ระบบหรือการเงิน เลือกโมเดลที่เก่งกว่าจะเจอครบกว่า รายการนี้คือโมเดลที่ติดดาวไว้', 'A new AI that does not see the chat finds serious mistakes even with the same model. For important work, such as sign-ins or money, a smarter model finds more of them. This list has the models with a star')}</p>`
      + `<h3>${tr('คำสั่งในโปรเจ็ค', 'Commands in projects')}</h3><p>${sandbox ? tr('คำสั่งที่ AI รันอยู่ใน sandbox: อ่านเครื่องได้ แก้ได้เฉพาะโฟลเดอร์ของโปรเจ็คกับ /tmp และต่อได้เฉพาะเว็บในเครื่องกับแหล่งแพ็กเกจ', 'Commands of the AI run in a sandbox: they can read this computer, change only the folder of the project and /tmp, and connect only to websites on this computer and to package sources') : `<span class="warning">${tr(`${WHY_NO_SANDBOX(o.state().platform)} AI จึงถามก่อนรันคำสั่งแทบทุกคำสั่ง`, `${WHY_NO_SANDBOX(o.state().platform)} So the AI asks before almost every command`)}</span>`}</p>`
      + `<label>${tr('เว็บอื่นที่คำสั่งใน sandbox ต่อได้ บรรทัดละหนึ่งเว็บ', 'More websites that commands in the sandbox may reach, one on each line')}<textarea name="hosts" rows="4" placeholder="api.example.com&#10;*.example.com">${esc(settings.hosts.join('\n'))}</textarea></label>`
      + `<p class="comment">${tr('เว็บที่รับไฟล์ได้ ทำให้คำสั่งส่งไฟล์ในเครื่องออกไปได้ ใส่เฉพาะที่จำเป็น', 'A website that takes files lets commands send files of this computer away. Add only what you need')}</p>`
      + `<h3>${tr('เปิดหน้าเว็บ', 'Opening web pages')}</h3><p>${tr('AI เปิดได้เองเมื่อที่อยู่มาจากคุณ ผลค้นเว็บ หรือเว็บเอกสารที่รู้จัก เครื่องยนต์ของ Kit ตามลิงก์ในหน้าที่เปิดแล้วได้ด้วย ที่อยู่อื่นที่ AI เขียนเองจะถามก่อน เพราะข้อมูลในเครื่องอาจติดไปกับที่อยู่ได้', 'The AI opens an address by itself when it comes from you, a search, or a known website with documentation. With Kit’s own engine it also follows links on a page that was opened. Others, which it wrote itself, are asked about: they could carry data of this computer away')}</p>`
      + `<label>${tr('เว็บที่เปิดได้ทุกหน้าโดยไม่ถาม บรรทัดละหนึ่งเว็บ', 'Websites of which every page is opened without asking, one on each line')}<textarea name="sites" rows="4" placeholder="docs.example.com">${esc(settings.sites.join('\n'))}</textarea></label>`);
    at.addEventListener('change', e => {
      const field = e.target as HTMLInputElement;
      run(o.save(['hosts', 'sites'].includes(field.name) ? {[field.name]: [...new Set(field.value.split(/[\s,]+/).filter(Boolean))]} : {[field.name]: field.type === 'checkbox' ? field.checked : field.value}));
    });
  };
  const costs = async (): Promise<void> => {
    const all: Actions['costs'][1] = await call('costs', null);
    if (!still('costs')) return;
    const table = (title: string, rows: {name: string; usd: number}[], name: (id: string) => string): string => `<h3>${title}</h3><table>${rows.map(r => `<tr><td>${esc(name(r.name))}</td><td>${usd(r.usd)}</td></tr>`).join('')}</table>`;
    const {limit} = o.state().settings;
    const at = fresh(`<label>${tr('วงเงินต่อเดือน (ดอลลาร์)', 'Limit for each month (US dollars)')}<input name="limit" type="number" min="0" step="any" value="${limit || ''}" placeholder="${tr('ไม่จำกัด', 'No limit')}"></label>`
      + `<p class="comment">${tr('เมื่อใช้ครบ Kit หยุดส่งคำขอที่มีค่าใช้จ่าย ทั้งแชต ค้นเว็บ และสร้างรูป จนกว่าจะขึ้นเดือนใหม่หรือเพิ่มวงเงิน คำขอที่ส่งไปแล้วเรียกคืนไม่ได้ จึงอาจเกินได้เล็กน้อย โมเดลในเครื่องและโมเดลฟรีใช้ต่อได้', 'When it is spent, Kit sends nothing more that costs money (chats, web searches, pictures) until the next month or until you raise it. What was already sent cannot be taken back, so it may go over by a little. Models on this computer and free models go on working')}</p>`
      + (!all.months.length ? `<p>${tr('ยังไม่มีค่าใช้จ่าย', 'No costs yet')}</p>` : table(tr('ตามเดือน', 'By month'), all.months, m => new Date(m + '-01T00:00').toLocaleDateString(locale(), {month: 'long', year: 'numeric'}))
      + table(tr('ตามโปรเจ็ค', 'By project'), all.projects, p => (p ? o.projectName(p) : tr('แชตทั่วไป', 'Other chats'))) + table(tr('ตามโมเดล', 'By model'), all.models, m => (m ? o.modelName(m) : tr('ไม่ทราบ (แชตที่ลบไปแล้ว)', 'Unknown (deleted chats)')))
      + `<p class="comment">${tr('รวมคำตอบที่กดหยุดหรือย้อนกลับ และแชตที่ลบไปแล้ว OpenRouter บอกยอดจริงของทุกครั้ง เจ้าอื่นคิดจากจำนวนโทเค็นกับราคาที่รู้ จึงเป็นค่าประมาณ โมเดลที่ไม่ทราบราคาไม่ได้นับ', 'Includes answers that were stopped or taken back, and deleted chats. OpenRouter tells the real cost of each request. For other providers it is an estimate from the tokens and the known price; models without a known price are not counted')}</p>`));
    at.addEventListener('change', e => run(o.save({limit: Number((e.target as HTMLInputElement).value) || 0})));
  };
  const backup = async (): Promise<void> => {
    const b: Backup = await call('backup', null);
    if (!still('backup')) return;
    o.state().backup = b;
    const day = (d: string): string => new Date(d).toLocaleDateString(locale(), {day: 'numeric', month: 'long', year: 'numeric'});
    const at = fresh(`<p class="comment">${tr('สำเนาแชต ค่าใช้จ่าย ค่าตั้ง และรูปทั้งหมด วันละครั้งเมื่อเปิด Kit อยู่ เก็บย้อนหลัง 14 วัน เลือกโฟลเดอร์ที่อยู่คนละดิสก์หรือซิงก์ขึ้นคลาวด์ จึงจะช่วยเมื่อดิสก์เสีย', 'A copy of all chats, costs, settings and pictures, once a day while Kit is open, kept for 14 days. Choose a folder on another disk or one that syncs to the cloud: only then it helps when the disk fails')}</p>`
      + (b.folder ? `<p class="path">${esc(b.folder)}</p>${b.error ? `<p class="warning">${esc(b.error)}</p>` : ''}<p>${b.last ? tr(`ล่าสุด ${day(b.last)} · มี ${b.count} วัน`, `Last copy ${day(b.last)} · ${many(b.count, 'day')} kept`) : tr('ยังไม่มีสำเนา', 'No copy yet')}</p>` : `<p>${tr('ยังไม่ได้เปิดใช้', 'Not in use')}</p>`)
      + `<div class="row"><button type="button" class="btn${b.folder ? '' : ' is-main'}" data-do="choose">${b.folder ? tr('เปลี่ยนโฟลเดอร์', 'Change the folder') : tr('เลือกโฟลเดอร์', 'Choose a folder')}</button>`
      + (b.folder ? `<button type="button" class="btn" data-do="now">${tr('สำรองตอนนี้', 'Back up now')}</button><button type="button" class="btn" data-do="off">${tr('เลิกสำรอง', 'Stop the backups')}</button>` : '') + `<button type="button" class="btn" data-do="restore">${tr('กู้คืนจากสำเนา…', 'Restore from a copy…')}</button></div>`
      + `<p class="comment">${tr('ในสำเนาไม่มีคีย์ API ค่าตั้งของ MCP และการเข้าสู่ระบบ เพราะโฟลเดอร์แบบนี้มักเปิดอ่านได้หลายคน แต่ข้อความในแชตอ่านได้ตามปกติ', 'Copies hold no API keys, MCP settings or sign-ins, as other people can often open such a folder. The text of your chats can be read there')}</p>`);
    at.addEventListener('click', e => {
      const what = (e.target as Element).closest<HTMLElement>('[data-do]')?.dataset.do;
      const again = (): Promise<void> | false => still('backup') && backup();
      if (what === 'choose') run(call('chooseBackup', {}).then(done => done && toast(tr('สำรองข้อมูลแล้ว', 'Backed up'))).finally(again));
      else if (what === 'now') run(call('makeBackup', null).then(() => toast(tr('สำรองข้อมูลแล้ว', 'Backed up'))).finally(again));
      else if (what === 'off') run(call('chooseBackup', {off: true}).finally(again));
      else if (what === 'restore') run(confirm(tr('กู้คืนจากสำเนา', 'Restore from a copy'), tr('แชตและค่าตั้งที่มีตอนนี้จะถูกแทนที่ด้วยของในสำเนา แล้ว Kit จะเปิดใหม่ คีย์ API ยังอยู่ ของเดิมเก็บไว้ที่ kit-before-restore.db ในโฟลเดอร์ข้อมูลของ Kit', 'The chats and settings of now are replaced with those of the copy, and Kit starts again. API keys stay. What you have now is kept as kit-before-restore.db in the data folder of Kit'), tr('เลือกสำเนา', 'Choose a copy')).then(yes => yes && call('restoreBackup', null)));
    });
  };
  const about = async (): Promise<void> => {
    const a: About = await call('about', null);
    if (!still('about')) return;
    const has = (on: boolean, text: string, without: string): string => `<li class="${on ? 'is-good' : 'is-missing'}">${icon(on ? 'check' : 'x')}<span>${text}${on ? '' : `<small>${without}</small>`}</span></li>`;
    const at = fresh(`<p><b>Kit ${esc(a.version)}</b></p><p class="comment">${tr('แชต ค่าตั้ง และไฟล์ที่แนบเก็บที่', 'Chats, settings and attached files are kept in')} <code>${esc(a.home)}</code> <button type="button" class="link" data-open>${tr('เปิดโฟลเดอร์', 'Open the folder')}</button></p>`
      + `<h3>${tr('โปรแกรมช่วยในเครื่องนี้', 'Helpers on this computer')}</h3><ul class="helpers">` + has(a.sandbox, tr('Sandbox สำหรับคำสั่ง', 'Sandbox for commands'), WHY_NO_SANDBOX(o.state().platform) + ` ${tr('AI จึงถามก่อนรันคำสั่งแทบทุกคำสั่ง', 'So the AI asks before almost every command')}`) + has(a.poppler, 'Poppler', tr('ภาษาไทยใน PDF บางไฟล์อ่านไม่ครบ ติดตั้ง Poppler (บน Linux ชื่อ poppler-utils)', 'Some Thai text in PDF files is read incompletely. Install Poppler (on Linux: poppler-utils)'))
      + has(a.office, 'LibreOffice', tr('เปิดไฟล์ .doc .xls .ppt .odt .rtf และบันทึกเป็น Word ไม่ได้ (.docx .xlsx .pptx อ่านได้ปกติ)', 'Cannot open .doc .xls .ppt .odt .rtf or save as Word (.docx .xlsx .pptx can be read)')) 
      + has(a.browser, tr('เบราว์เซอร์สำหรับทดสอบหน้าเว็บ', 'Browser for testing web pages'), `${tr('ดาวน์โหลดเองเมื่อ AI ใช้ครั้งแรก (ราว 120 MB)', 'Downloads itself when the AI needs it for the first time (about 120 MB)')} <button type="button" class="link" data-browser>${tr('ดาวน์โหลดตอนนี้', 'Download it now')}</button>`) + has(a.keyring, tr('Keyring ของเดสก์ท็อป', 'Keyring of the desktop'), tr('คีย์ API เก็บเป็นข้อความธรรมดาที่อ่านได้เฉพาะบัญชีของคุณ', 'API keys are kept as plain text that only your account can read')) + '</ul>'
      + `<h3>${tr('ปุ่มลัด', 'Shortcuts')}</h3><table>${SHORTCUTS.map(([key, text]) => `<tr><td><kbd>${key}</kbd></td><td>${text}</td></tr>`).join('')}</table>`);
    at.querySelector<HTMLElement>('[data-browser]')?.addEventListener('click', e => {
      (e.target as HTMLElement).replaceWith(tr('กำลังดาวน์โหลด…', 'Downloading…'));
      run(call('getBrowser', null).finally(() => still('about') && about()));
    });
    at.querySelector<HTMLElement>('[data-open]')!.onclick = () => run(call('openPath', {path: a.home, how: 'folder'}));
  };
  const draw: Record<Section, () => void | Promise<void>> = {general, engine, providers: () => providers(), mcp: () => mcp().then(checkAll), tools, costs, backup, about};

  box.addEventListener('click', e => {
    const target = e.target as Element;
    const section = target.closest<HTMLElement>('[data-section]')?.dataset.section as Section | undefined;
    if (section) show(section);
    if (target.closest('[data-close]')) box.close();
  });
  // A text that still has the focus is kept too
  box.addEventListener('cancel', () => (document.activeElement as HTMLElement | null)?.blur());
  box.addEventListener('close', () => {
    if (waiting) run(call('cancelLogin', null));
    box.remove();
  });
  document.body.append(box);
  box.showModal();
  show(first);
};
/** The best that a provider has, for the first question to it */
export const bestOf = (models: Model[], provider: string): Model | undefined => models.filter(m => m.provider === provider).sort((a, b) => Number(b.tools) - Number(a.tools) || b.score - a.score || b.since.localeCompare(a.since))[0];

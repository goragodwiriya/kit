/** The settings: everything is kept as soon as it is changed */
import type {About, Actions, Backup, Bridge, Model, Provider, Server, ServerState, Settings, State} from '../shared/types.ts';
import {confirm, esc, icon, toast, usd, type Icon} from './dom.ts';

export type Section = 'general' | 'providers' | 'mcp' | 'tools' | 'costs' | 'backup' | 'about';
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

const SECTIONS: [Section, string, Icon][] = [['general', 'ทั่วไป', 'settings'], ['providers', 'ผู้ให้บริการโมเดล', 'key'], ['mcp', 'MCP', 'plug'], ['tools', 'เครื่องมือของ AI', 'wrench'], ['costs', 'ค่าใช้จ่าย', 'wallet'], ['backup', 'ข้อมูลสำรอง', 'backup'], ['about', 'เกี่ยวกับ Kit', 'info']];
const SHORTCUTS = [['Ctrl+N', 'แชตใหม่'], ['Ctrl+K', 'ค้นหาในแชต'], ['Ctrl+B', 'ซ่อนหรือแสดงรายการแชต'], ['Ctrl+M', 'เลือกโมเดล'], ['Ctrl+,', 'ตั้งค่า'], ['Ctrl+E', 'ไฟล์ของโปรเจ็ค'], ['Ctrl+G', 'การแก้ไขและ commit'], ['Ctrl+`', 'เทอร์มินัล'], ['Esc', 'หยุดคำตอบ']];
const SERVER_STATE: Record<ServerState['state'], string> = {connected: 'เชื่อมแล้ว', failed: 'เชื่อมไม่ได้', 'needs-auth': 'ต้องเข้าสู่ระบบ', pending: 'ยังไม่ตอบ', disabled: 'ปิดอยู่'};

const WHY_NO_SANDBOX = (platform: string): string => (platform === 'win32' ? 'บน Windows ยังไม่มี sandbox' : 'เครื่องนี้ใช้ sandbox ไม่ได้ ต้องติดตั้ง bubblewrap กับ socat และระบบต้องอนุญาตให้ใช้');
const options = (list: [string, string][], now: string): string => list.map(([v, text]) => `<option value="${v}"${v === now ? ' selected' : ''}>${text}</option>`).join('');
const check = (name: string, on: boolean, text: string, about = ''): string => `<label class="switch"><input type="checkbox" name="${name}"${on ? ' checked' : ''}><span>${text}${about ? `<small>${about}</small>` : ''}</span></label>`;

export const openSettings = (o: SettingsOptions, first: Section = 'general'): void => {
  const {call, run} = o;
  const box = document.createElement('dialog');
  box.className = 'is-settings';
  box.innerHTML = `<nav><h2>ตั้งค่า</h2>${SECTIONS.map(([id, text, i]) => `<button type="button" data-section="${id}">${icon(i)}${text}</button>`).join('')}</nav>`
    + `<div class="grow"><header><h2></h2><button type="button" class="tool" data-close title="ปิด (Esc)">${icon('x')}</button></header><div class="section"></div></div>`;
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
    const at = fresh(`<label>คำสั่งที่ใช้กับทุกคำตอบ<textarea name="instructions" rows="5" maxlength="10000" placeholder="เช่น ตอบสั้น ๆ ใช้ PHP 8 กับ Kotchasan">${esc(settings.instructions)}</textarea></label>`
      + (about.instructions ? `<p class="comment">ในโปรเจ็ค AI อ่าน <code>${esc(about.instructions)}</code> ด้วย ซึ่งเป็นไฟล์เดียวกับที่ Claude Code ใช้ <button type="button" class="link" data-open>เปิดไฟล์</button></p>` : '')
      + `<label>แชตใหม่ที่ไม่ได้อยู่ในโปรเจ็ค<select name="mode">${options([['read', 'อ่านไฟล์ในเครื่องและใช้ MCP ได้'], ['chat', 'แชตอย่างเดียว ประหยัดกว่า']], settings.mode)}</select></label>`
      + `<label>สี<select name="theme">${options([['system', 'ตามเครื่อง'], ['light', 'สว่าง'], ['dark', 'มืด']], settings.theme)}</select></label>`
      + check('notify', settings.notify, 'แจ้งเตือนเมื่อทำเสร็จหรือรอคำตอบ', 'เฉพาะตอนที่หน้าต่าง Kit ไม่ได้อยู่ข้างหน้า'));
    at.addEventListener('change', e => {
      const field = e.target as HTMLInputElement;
      run(o.save({[field.name]: field.type === 'checkbox' ? field.checked : field.value.trim()}));
    });
    at.querySelector('[data-open]')?.addEventListener('click', () => run(call('openPath', {path: about.instructions, how: 'code'})));
  };

  // ---- Providers --------------------------------------------------------------
  const providers = async (open = ''): Promise<void> => {
    const {list, credit} = await call('providers', null);
    if (!still('providers')) return;
    const usable = (p: Provider): boolean => p.hasKey || p.own || (p.local && p.count > 0);
    const status = (p: Provider): string => (p.problem && !p.local ? `<span class="is-error">${esc(p.problem)}</span>` : usable(p) ? `<span class="is-good">${p.count ? `${p.count} โมเดล` : 'พร้อมใช้'}</span>` : `<span>${p.local ? 'ไม่ได้เปิดอยู่' : 'ยังไม่ได้ใส่คีย์'}</span>`);
    const keyField = (p?: Provider): string => `<label>คีย์ API${p?.own === false ? '' : ' (ถ้ามี)'}<input name="key" type="password" autocomplete="off" placeholder="${p?.hasKey ? 'ใส่ไว้แล้ว วางคีย์ใหม่ถ้าต้องการเปลี่ยน' : 'วางคีย์ที่นี่'}"></label>`;
    const ownFields = (p?: Provider): string => `<label>ชื่อ<input name="name" maxlength="60" value="${esc(p?.name)}" placeholder="เช่น Together"></label><label>ที่อยู่ API<input name="url" value="${esc(p?.url)}" placeholder="https://api.example.com/v1" required></label>`
      + `<label>รูปแบบ API<select name="api">${options([['chat', 'เข้ากันได้กับ OpenAI (Chat Completions)'], ['messages', 'เข้ากันได้กับ Anthropic (Messages)']], p?.api || 'chat')}</select></label>`;
    const card = (p: Provider): string => `<details class="card" data-id="${esc(p.id)}"${p.id === open ? ' open' : ''}><summary>${icon('chevron')}<b>${esc(p.name)}</b>${status(p)}</summary><form>`
      + (p.local ? `<p class="comment">รันโมเดลในเครื่องนี้ ไม่เสียเงินและข้อมูลไม่ออกจากเครื่อง Kit หาเจอเองเมื่อโปรแกรมเปิดอยู่ที่ <code>${esc(p.url)}</code>${p.id === 'ollama' ? ' ปกติ Ollama ให้โมเดลอ่านได้ครั้งละ 4,096 โทเค็น พอสำหรับคุย ถ้าจะให้อ่านไฟล์หรือทำงานในโปรเจ็ค ตั้ง <code>OLLAMA_CONTEXT_LENGTH=32768</code> ขึ้นไปก่อนเปิด Ollama' : ''}</p>` : (p.own ? ownFields(p) : '') + keyField(p))
      + (p.id === 'openrouter' && credit ? `<p class="comment">คีย์นี้ใช้ไปแล้ว ${usd(credit.used)}${credit.left === null ? '' : ` เหลือให้ใช้อีก ${usd(credit.left)}`}</p>` : '')
      + `<div class="row">${p.local ? '<button class="btn">ตรวจอีกครั้ง</button>' : '<button class="btn is-main">บันทึก</button>'}${p.keys ? `<a href="${esc(p.keys)}" target="_blank">สร้างคีย์</a>` : ''}<span class="grow"></span>`
      + (p.own ? '<button type="button" class="btn" data-do="remove">เอาออก</button>' : p.hasKey ? '<button type="button" class="btn" data-do="forget">ลบคีย์</button>' : '') + '</div></form></details>';
    const at = fresh('<p class="comment">OpenRouter คีย์เดียวใช้ได้หลายร้อยโมเดล ถ้ามีคีย์ของเจ้าอื่นหรือรันโมเดลเอง ใช้ร่วมกันได้ โมเดลทั้งหมดรวมอยู่ในปุ่มเลือกโมเดลใต้ช่องพิมพ์ คีย์เก็บในเครื่องนี้และไม่ถูกส่งให้ AI</p>'
      + [...list].sort((a, b) => Number(usable(b)) - Number(usable(a))).map(card).join('')
      + `<details class="card" data-id=""${open === 'new' ? ' open' : ''}><summary>${icon('plus')}<b>เพิ่มผู้ให้บริการอื่น</b></summary><form>${ownFields()}${keyField()}<div class="row"><button class="btn is-main">เพิ่ม</button></div></form></details>`);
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
          if (p && !p.own && !key) throw new Error('วางคีย์ก่อน');
          const saved = await call('saveProvider', {id: id!, name: text('name'), url: text('url'), api: text('api') as Provider['api'], ...(key || !p ? {key: key || ''} : {})});
          await o.changed(saved);
          toast(`ใช้ ${saved.name} ได้แล้ว${saved.count ? ` มี ${saved.count} โมเดล` : ' พิมพ์ชื่อโมเดลในช่องค้นหาของปุ่มเลือกโมเดล'}`);
        }
        await providers(id);
      })().finally(() => (button.disabled = false)));
    });
    at.addEventListener('click', e => {
      const what = (e.target as Element).closest<HTMLElement>('[data-do]')?.dataset.do;
      const p = list.find(x => x.id === (e.target as Element).closest<HTMLElement>('.card')?.dataset.id);
      if (!what || !p) return;
      run((async () => {
        if (!await confirm(what === 'remove' ? 'เอาผู้ให้บริการออก' : 'ลบคีย์', `${what === 'remove' ? `เอา ${p.name} ออกพร้อมคีย์` : `ลบคีย์ของ ${p.name} ออกจากเครื่องนี้`}หรือไม่ แชตเดิมยังอยู่ครบ`, what === 'remove' ? 'เอาออก' : 'ลบคีย์', true)) return;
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
    if (waiting === s.name) return '<div class="row"><span class="grow">รอคุณอนุญาตในเบราว์เซอร์…</span><button type="button" class="btn" data-do="cancel">ยกเลิก</button></div>';
    if (s.login && state?.state !== 'needs-auth') return '<div class="row"><span class="grow">เข้าสู่ระบบแล้ว token เก็บแบบเข้ารหัสในเครื่องนี้ และไม่ถูกส่งให้ AI</span><button type="button" class="btn" data-do="logout">ออกจากระบบ</button></div>';
    if (state?.state !== 'needs-auth') return '';
    return (hand ? `<p>บริการนี้ไม่ให้ Kit ลงทะเบียนเอง สร้าง OAuth app ในหน้าตั้งค่าของบริการ ใส่ที่อยู่กลับ (redirect หรือ callback URL) เป็น <code>${esc(hand)}</code> แล้วนำค่ามาใส่ที่นี่</p>`
      + '<label>Client ID<input name="client_id" autocomplete="off"></label><label>Client secret (ถ้าบริการให้มา)<input name="client_secret" type="password" autocomplete="off"></label>' : '')
      + `<div class="row"><span class="grow">${hand ? '' : 'เปิดเบราว์เซอร์ให้คุณอนุญาต แล้วกลับมาที่นี่เอง'}</span><button type="button" class="btn is-main" data-do="login">เข้าสู่ระบบ</button></div>`;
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
        toast(`เข้าสู่ระบบ ${name} แล้ว`);
      }
    } finally {
      if (waiting === name) waiting = '';
      if (still('mcp')) await mcp();
    }
    if (!hands.has(name)) await checkAll();
  };
  const serverForm = (s?: Server): string => `<form data-was="${esc(s?.name)}"><label>ชื่อ<input name="name" maxlength="40" value="${esc(s?.name)}" placeholder="เช่น github" required></label>`
    + `<label>ชนิด<select name="type">${options([['command', 'โปรแกรมในเครื่อง (stdio)'], ['http', 'ที่อยู่เว็บ (HTTP)'], ['sse', 'ที่อยู่เว็บแบบเก่า (SSE)']], s?.type || 'command')}</select></label>`
    + `<label><span data-what></span><textarea name="what" rows="2" required>${esc(s?.what)}</textarea></label><label><span data-secrets></span><textarea name="secrets" rows="2">${esc(s?.secrets)}</textarea></label>`
    + `<div class="row"><button class="btn is-main">${s ? 'บันทึก' : 'เพิ่ม'}</button><span class="grow"></span>${s ? '<button type="button" class="btn" data-do="remove">เอาออก</button>' : ''}</div></form>`;
  const label = (form: HTMLFormElement): void => {
    const command = form.querySelector<HTMLSelectElement>('[name=type]')!.value === 'command';
    form.querySelector('[data-what]')!.textContent = command ? 'คำสั่งที่เปิดเซิร์ฟเวอร์ (หรือวาง JSON จากคู่มือของเซิร์ฟเวอร์)' : 'ที่อยู่';
    form.querySelector('[data-secrets]')!.textContent = (command ? 'ตัวแปรแวดล้อม' : 'Header') + ` บรรทัดละหนึ่งตัว ${command ? 'ชื่อ=ค่า' : 'เช่น Authorization=Bearer …'} (เก็บแบบเข้ารหัส)`;
    form.querySelector<HTMLTextAreaElement>('[name=what]')!.placeholder = command ? 'npx -y @modelcontextprotocol/server-filesystem /home/me/notes' : 'https://example.com/mcp';
  };
  /** What was allowed goes with the server, not to another one that gets its name later */
  const renamed = async (was: string, name = ''): Promise<void> => {
    const {mcpOff, mcpTrust} = o.state().settings;
    const now = (names: string[]): string[] => names.flatMap(n => (n !== was ? [n] : name ? [name] : []));
    if (was && was !== name && [...mcpOff, ...mcpTrust].includes(was)) await o.save({mcpOff: now(mcpOff), mcpTrust: now(mcpTrust)});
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
      const shown = !s.on ? '<span>ปิดอยู่</span>' : state ? `<span class="${state.state === 'connected' ? 'is-good' : 'is-error'}">${SERVER_STATE[state.state]}${state.tools.length ? ` · ${state.tools.length} เครื่องมือ` : ''}</span>` : `<span>${checking ? 'กำลังตรวจ…' : ''}</span>`;
      return `<details class="card" data-name="${esc(s.name)}"><summary>${icon('chevron')}<b>${esc(s.name)}</b>${shown}</summary><div>`
        + (s.on && state?.error && state.state !== 'needs-auth' ? `<p class="warning">${esc(state.error)}</p>` : '') + (s.on ? signIn(s, state) : '')
        + check('on', s.on, 'เปิดใช้') + check('trusted', s.trusted, 'ใช้ได้ทุกเครื่องมือโดยไม่ต้องถาม', 'ถ้าไม่เลือก เครื่องมือที่แก้ข้อมูลได้จะถามก่อนทุกครั้ง')
        + (state?.tools.length ? `<details class="names"><summary>เครื่องมือ ${state.tools.length} ตัว</summary><ul>${state.tools.map(t => `<li><code>${esc(t.name)}</code>${t.reads ? '' : ' <i>แก้ข้อมูลได้</i>'}</li>`).join('')}</ul></details>` : '')
        + (s.from === 'claude' ? `<p class="comment">${esc(s.what)} · มาจากการตั้งค่าของ Claude Code (<code>~/.claude.json</code>) แก้ด้วยคำสั่ง <code>claude mcp</code></p>` : serverForm(s)) + '</div></details>';
    };
    const open = [...box.querySelectorAll<HTMLElement>('.card[open]')].map(c => c.dataset.name);
    const at = fresh('<p class="comment">MCP ต่อ AI เข้ากับโปรแกรมและบริการอื่น เช่น ฐานความรู้ GitHub หรือปฏิทิน ใช้ได้ในโปรเจ็คและในแชตแบบ “อ่านโค้ดและข้อมูลในเครื่อง”</p>'
      + (servers.map(card).join('') || '<p>ยังไม่มีเซิร์ฟเวอร์</p>') + `<details class="card" data-name=""><summary>${icon('plus')}<b>เพิ่มเซิร์ฟเวอร์ MCP</b></summary><div>${serverForm()}</div></details>`
      + (servers.length ? '<div class="row"><button type="button" class="btn" data-do="check">ตรวจอีกครั้ง</button></div>' : ''));
    at.querySelectorAll<HTMLDetailsElement>('.card').forEach(c => (c.open = open.includes(c.dataset.name)));
    at.querySelectorAll('form').forEach(label);
    at.addEventListener('change', e => {
      const field = e.target as HTMLInputElement;
      if (field.name === 'type') label(field.form!);
      const name = field.closest<HTMLElement>('.card')!.dataset.name!;
      const {mcpOff, mcpTrust} = o.state().settings;
      const without = (names: string[]): string[] => names.filter(n => n !== name);
      if (field.name === 'trusted') run(o.save({mcpTrust: field.checked ? [...without(mcpTrust), name] : without(mcpTrust)}));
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
        at.querySelector<HTMLDetailsElement>('.card[data-name=""]')!.open = false;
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
      else if (button.dataset.do === 'login' && hands.has(name) && !id) toast('ใส่ Client ID ก่อน', 'error');
      else if (button.dataset.do === 'login') run(login(name, id ? {id, secret: field('client_secret')} : undefined));
      else if (button.dataset.do === 'cancel') run(call('cancelLogin', null));
      else if (button.dataset.do === 'logout') run(call('logoutServer', {name}).then(() => mcp()).then(checkAll));
      else run(confirm('เอาเซิร์ฟเวอร์ออก', `เอา ${name} ออกพร้อมค่าตั้งหรือไม่`, 'เอาออก', true).then(async yes => {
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
    if (box.querySelector('.section :is(input:not([type=checkbox]), textarea):focus')) toast('ตรวจเซิร์ฟเวอร์ MCP เสร็จแล้ว');
    else await mcp(false);
  };

  // ---- The rest ------------------------------------------------------------------
  const tools = async (): Promise<void> => {
    const {settings, sandbox} = o.state();
    const drawers = await call('drawers', null);
    if (!still('tools')) return;
    const reviewers: [string, string][] = [['', 'โมเดลเดียวกับแชต'], ...[...new Set([settings.reviewer, ...settings.models])].filter(Boolean).map((id): [string, string] => [id, o.modelName(id)])];
    const at = fresh(check('webSearch', settings.webSearch, 'ค้นเว็บได้', 'AI ค้นเองเมื่อต้องใช้ข้อมูลใหม่ ครั้งละราว $0.006 ผ่าน OpenRouter จึงต้องมีคีย์ OpenRouter แม้จะคุยกับโมเดลของเจ้าอื่น')
      + check('pictures', settings.pictures, 'สร้างและแก้รูปได้', 'เมื่อคุณขอรูป AI สร้างผ่าน OpenRouter และแสดงในแชต ในโปรเจ็คบันทึกเป็นไฟล์ให้ด้วย ส่วนรูปตัวอย่างในคลังของ Kit ใช้ได้ฟรีเสมอ')
      + `<label>โมเดลที่สร้างรูป<select name="drawer">${options(drawers.map((d): [string, string] => [d.id, `${d.name} · ${d.about}`]), settings.drawer || drawers[0].id)}</select></label>`
      + `<h3>ตรวจงาน</h3><label>โมเดลที่ตรวจเมื่อกดปุ่ม “ตรวจงาน”<select name="reviewer">${options(reviewers, settings.reviewer)}</select></label>`
      + '<p class="comment">แค่ให้ AI ตัวใหม่ที่ไม่เห็นแชตเดิมตรวจซ้ำก็เจอข้อผิดร้ายแรงได้แล้ว แม้ใช้โมเดลเดียวกัน ถ้าเป็นงานสำคัญ เช่น การเข้าสู่ระบบหรือการเงิน เลือกโมเดลที่เก่งกว่าจะเจอครบกว่า รายการนี้คือโมเดลที่ติดดาวไว้</p>'
      + `<h3>คำสั่งในโปรเจ็ค</h3><p>${sandbox ? 'คำสั่งที่ AI รันอยู่ใน sandbox: อ่านเครื่องได้ แก้ได้เฉพาะโฟลเดอร์ของโปรเจ็คกับ /tmp และต่อได้เฉพาะเว็บในเครื่องกับแหล่งแพ็กเกจ' : `<span class="warning">${WHY_NO_SANDBOX(o.state().platform)} AI จึงถามก่อนรันคำสั่งแทบทุกคำสั่ง</span>`}</p>`
      + `<label>เว็บอื่นที่คำสั่งใน sandbox ต่อได้ บรรทัดละหนึ่งเว็บ<textarea name="hosts" rows="4" placeholder="api.example.com&#10;*.example.com">${esc(settings.hosts.join('\n'))}</textarea></label>`
      + '<p class="comment">เว็บที่รับไฟล์ได้ ทำให้คำสั่งส่งไฟล์ในเครื่องออกไปได้ ใส่เฉพาะที่จำเป็น</p>');
    at.addEventListener('change', e => {
      const field = e.target as HTMLInputElement;
      run(o.save(field.name === 'hosts' ? {hosts: [...new Set(field.value.split(/[\s,]+/).filter(Boolean))]} : {[field.name]: field.type === 'checkbox' ? field.checked : field.value}));
    });
  };
  const costs = async (): Promise<void> => {
    const all: Actions['costs'][1] = await call('costs', null);
    if (!still('costs')) return;
    const table = (title: string, rows: {name: string; usd: number}[], name: (id: string) => string): string => `<h3>${title}</h3><table>${rows.map(r => `<tr><td>${esc(name(r.name))}</td><td>${usd(r.usd)}</td></tr>`).join('')}</table>`;
    const {limit} = o.state().settings;
    const at = fresh(`<label>วงเงินต่อเดือน (ดอลลาร์)<input name="limit" type="number" min="0" step="any" value="${limit || ''}" placeholder="ไม่จำกัด"></label>`
      + '<p class="comment">เมื่อใช้ครบ Kit หยุดส่งคำขอที่มีค่าใช้จ่าย ทั้งแชต ค้นเว็บ และสร้างรูป จนกว่าจะขึ้นเดือนใหม่หรือเพิ่มวงเงิน คำขอที่ส่งไปแล้วเรียกคืนไม่ได้ จึงอาจเกินได้เล็กน้อย โมเดลในเครื่องและโมเดลฟรีใช้ต่อได้</p>'
      + (!all.months.length ? '<p>ยังไม่มีค่าใช้จ่าย</p>' : table('ตามเดือน', all.months, m => new Date(m + '-01T00:00').toLocaleDateString('th-TH', {month: 'long', year: 'numeric'}))
      + table('ตามโปรเจ็ค', all.projects, p => (p ? o.projectName(p) : 'แชตทั่วไป')) + table('ตามโมเดล', all.models, m => (m ? o.modelName(m) : 'ไม่ทราบ (แชตที่ลบไปแล้ว)'))
      + '<p class="comment">รวมคำตอบที่กดหยุดหรือย้อนกลับ และแชตที่ลบไปแล้ว OpenRouter บอกยอดจริงของทุกครั้ง เจ้าอื่นคิดจากจำนวนโทเค็นกับราคาที่รู้ จึงเป็นค่าประมาณ โมเดลที่ไม่ทราบราคาไม่ได้นับ</p>'));
    at.addEventListener('change', e => run(o.save({limit: Number((e.target as HTMLInputElement).value) || 0})));
  };
  const backup = async (): Promise<void> => {
    const b: Backup = await call('backup', null);
    if (!still('backup')) return;
    o.state().backup = b;
    const day = (d: string): string => new Date(d).toLocaleDateString('th-TH', {day: 'numeric', month: 'long', year: 'numeric'});
    const at = fresh('<p class="comment">สำเนาแชต ค่าใช้จ่าย ค่าตั้ง และรูปทั้งหมด วันละครั้งเมื่อเปิด Kit อยู่ เก็บย้อนหลัง 14 วัน เลือกโฟลเดอร์ที่อยู่คนละดิสก์หรือซิงก์ขึ้นคลาวด์ จึงจะช่วยเมื่อดิสก์เสีย</p>'
      + (b.folder ? `<p class="path">${esc(b.folder)}</p>${b.error ? `<p class="warning">${esc(b.error)}</p>` : ''}<p>${b.last ? `ล่าสุด ${day(b.last)} · มี ${b.count} วัน` : 'ยังไม่มีสำเนา'}</p>` : '<p>ยังไม่ได้เปิดใช้</p>')
      + `<div class="row"><button type="button" class="btn${b.folder ? '' : ' is-main'}" data-do="choose">${b.folder ? 'เปลี่ยนโฟลเดอร์' : 'เลือกโฟลเดอร์'}</button>`
      + (b.folder ? '<button type="button" class="btn" data-do="now">สำรองตอนนี้</button><button type="button" class="btn" data-do="off">เลิกสำรอง</button>' : '') + '<button type="button" class="btn" data-do="restore">กู้คืนจากสำเนา…</button></div>'
      + '<p class="comment">ในสำเนาไม่มีคีย์ API ค่าตั้งของ MCP และการเข้าสู่ระบบ เพราะโฟลเดอร์แบบนี้มักเปิดอ่านได้หลายคน แต่ข้อความในแชตอ่านได้ตามปกติ</p>');
    at.addEventListener('click', e => {
      const what = (e.target as Element).closest<HTMLElement>('[data-do]')?.dataset.do;
      const again = (): Promise<void> | false => still('backup') && backup();
      if (what === 'choose') run(call('chooseBackup', {}).then(done => done && toast('สำรองข้อมูลแล้ว')).finally(again));
      else if (what === 'now') run(call('makeBackup', null).then(() => toast('สำรองข้อมูลแล้ว')).finally(again));
      else if (what === 'off') run(call('chooseBackup', {off: true}).finally(again));
      else if (what === 'restore') run(confirm('กู้คืนจากสำเนา', 'แชตและค่าตั้งที่มีตอนนี้จะถูกแทนที่ด้วยของในสำเนา แล้ว Kit จะเปิดใหม่ คีย์ API ยังอยู่ ของเดิมเก็บไว้ที่ kit-before-restore.db ในโฟลเดอร์ข้อมูลของ Kit', 'เลือกสำเนา').then(yes => yes && call('restoreBackup', null)));
    });
  };
  const about = async (): Promise<void> => {
    const a: About = await call('about', null);
    if (!still('about')) return;
    const has = (on: boolean, text: string, without: string): string => `<li class="${on ? 'is-good' : 'is-missing'}">${icon(on ? 'check' : 'x')}<span>${text}${on ? '' : `<small>${without}</small>`}</span></li>`;
    const at = fresh(`<p><b>Kit ${esc(a.version)}</b></p><p class="comment">แชต ค่าตั้ง และไฟล์ที่แนบเก็บที่ <code>${esc(a.home)}</code> <button type="button" class="link" data-open>เปิดโฟลเดอร์</button></p>`
      + '<h3>โปรแกรมช่วยในเครื่องนี้</h3><ul class="helpers">' + has(a.sandbox, 'Sandbox สำหรับคำสั่ง', WHY_NO_SANDBOX(o.state().platform) + ' AI จึงถามก่อนรันคำสั่งแทบทุกคำสั่ง') + has(a.poppler, 'Poppler', 'ภาษาไทยใน PDF บางไฟล์อ่านไม่ครบ ติดตั้ง Poppler (บน Linux ชื่อ poppler-utils)')
      + has(a.office, 'LibreOffice', 'เปิดไฟล์ .doc .xls .ppt .odt .rtf และบันทึกเป็น Word ไม่ได้ (.docx .xlsx .pptx อ่านได้ปกติ)') 
      + has(a.browser, 'เบราว์เซอร์สำหรับทดสอบหน้าเว็บ', 'ดาวน์โหลดเองเมื่อ AI ใช้ครั้งแรก (ราว 120 MB) <button type="button" class="link" data-browser>ดาวน์โหลดตอนนี้</button>') + has(a.keyring, 'Keyring ของเดสก์ท็อป', 'คีย์ API เก็บเป็นข้อความธรรมดาที่อ่านได้เฉพาะบัญชีของคุณ') + '</ul>'
      + `<h3>ปุ่มลัด</h3><table>${SHORTCUTS.map(([key, text]) => `<tr><td><kbd>${key}</kbd></td><td>${text}</td></tr>`).join('')}</table>`);
    at.querySelector<HTMLElement>('[data-browser]')?.addEventListener('click', e => {
      (e.target as HTMLElement).replaceWith('กำลังดาวน์โหลด…');
      run(call('getBrowser', null).finally(() => still('about') && about()));
    });
    at.querySelector<HTMLElement>('[data-open]')!.onclick = () => run(call('openPath', {path: a.home, how: 'folder'}));
  };
  const draw: Record<Section, () => void | Promise<void>> = {general, providers: () => providers(), mcp: () => mcp().then(checkAll), tools, costs, backup, about};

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

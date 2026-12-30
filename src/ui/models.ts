/** The list of models, over the button that shows the chosen one: those used often first, then all */
import type {Model, Provider, Settings} from '../shared/types.ts';
import {esc, icon} from './dom.ts';
import {many, tr} from '../shared/words.ts';

export interface PickerOptions {
  button: HTMLButtonElement;
  models: () => Model[];
  providers: () => Provider[];
  settings: () => Settings;
  save: (change: Partial<Settings>) => Promise<void>;
  /** Asks the providers again */
  refresh: () => Promise<void>;
  addProvider: () => void;
}

const ORDERS = {score: tr('เก่งที่สุดก่อน', 'Smartest first'), price: tr('ถูกที่สุดก่อน', 'Cheapest first'), since: tr('ใหม่ที่สุดก่อน', 'Newest first'), name: tr('ตามชื่อ', 'By name')};
type Order = keyof typeof ORDERS;

export const priceOf = (m: Model): string => {
  const one = (n: number): string => '$' + (n >= 100 ? n.toFixed(0) : n >= 0.1 || n === 0 ? n.toFixed(2) : n.toPrecision(1));
  return m.input === null || m.output === null ? tr('ไม่ทราบราคา', 'Price unknown') : m.input || m.output ? `${one(m.input)} / ${one(m.output)}` : tr('ฟรี', 'Free');
};
/** "Anthropic: Claude Sonnet 5.6": who made it, and its name */
export const partsOf = (m: Model): [maker: string, name: string] => {
  const [, maker, name] = /^([^:]{2,40}): (.+)$/.exec(m.name) || [];
  return maker && m.provider === 'openrouter' ? [maker, name] : ['', m.name];
};
const size = (n: number): string => (n >= 1e6 ? tr(`${Math.round(n / 1e5) / 10} ล้าน`, `${Math.round(n / 1e5) / 10} M`) : n.toLocaleString('en')) + ` ${tr('โทเค็น', 'tokens')}`;
/** An answer is about a fifth of what is sent */
const cost = (m: Model): number => (m.input === null || m.output === null ? Infinity : m.input + m.output / 5);

export class Picker {
  private readonly o: PickerOptions;
  private readonly box = document.createElement('div');
  private readonly find: HTMLInputElement;
  private readonly list: HTMLElement;
  private order = (localStorage.getItem('order') as Order) || 'score';
  private from = '';
  private readonly only = new Set<string>();

  constructor(o: PickerOptions) {
    this.o = o;
    const {box} = this;
    box.id = 'models';
    box.popover = 'auto';
    box.innerHTML = `<div class="row"><label class="search">${icon('search')}<input type="search" autofocus placeholder="${tr('ค้นหาโมเดล', 'Find a model')}" aria-label="${tr('ค้นหาโมเดล', 'Find a model')}"></label>`
      + `<select aria-label="${tr('เรียงตาม', 'Sort by')}">${Object.entries(ORDERS).map(([v, text]) => `<option value="${v}">${text}</option>`).join('')}</select>`
      + `<button type="button" class="tool" data-do="refresh" title="${tr('โหลดรายชื่อใหม่', 'Load the list again')}">${icon('refresh')}</button></div><div class="chips"></div><div class="list"></div>`
      + `<footer><span class="comment">${tr('ราคาต่อล้านโทเค็น: ส่งเข้า / ตอบกลับ', 'Price for a million tokens: in / out')}</span><button type="button" class="btn" data-do="add">${tr(`${icon('plus')}เพิ่มเจ้าอื่น`, `${icon('plus')}Add a provider`)}</button></footer>`;
    document.body.append(box);
    this.find = box.querySelector('input')!;
    this.list = box.querySelector('.list')!;
    const order = box.querySelector('select')!;
    order.value = this.order;
    order.onchange = () => {
      this.order = order.value as Order;
      localStorage.setItem('order', this.order);
      this.draw();
    };
    o.button.popoverTargetElement = box;
    box.addEventListener('beforetoggle', e => (e as ToggleEvent).newState === 'open' && this.prepare());
    this.find.oninput = () => this.draw();
    box.addEventListener('click', e => {
      const button = (e.target as Element).closest<HTMLElement>('[data-do]');
      if (button) void this.act(button.dataset.do!, button);
    });
    box.addEventListener('keydown', e => this.key(e));
  }

  open(): void {
    this.box.showPopover();
  }

  private prepare(): void {
    this.find.value = '';
    this.draw();
    const {top, right} = this.o.button.getBoundingClientRect();
    const room = top - 20;
    const height = Math.min(620, room > 340 ? room : window.innerHeight - 24); // a low window: over the button
    this.box.style.height = `${height}px`;
    this.box.style.top = `${Math.max(12, top - 8 - height)}px`;
    this.box.style.right = `${Math.max(12, window.innerWidth - right)}px`;
  }

  private async act(what: string, button: HTMLElement): Promise<void> {
    const {o} = this;
    const id = button.closest<HTMLElement>('[data-id]')?.dataset.id || '';
    if (what === 'pick') {
      this.box.hidePopover();
      await o.save({model: id});
    } else if (what === 'star') {
      const {models} = o.settings();
      await o.save({models: models.includes(id) ? models.filter(m => m !== id) : [...models, id]});
      const at = this.list.scrollTop;
      this.draw();
      this.list.scrollTop = at;
      this.list.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"] .star`)?.focus({preventScroll: true});
    } else if (what === 'refresh') {
      button.classList.add('is-busy');
      await o.refresh().finally(() => button.classList.remove('is-busy'));
      this.draw();
    } else if (what === 'add') {
      this.box.hidePopover();
      o.addProvider();
    } else if (what === 'from') {
      this.from = button.dataset.from!;
      this.draw();
    } else if (!this.only.delete(what)) {
      this.only.add(what);
      this.draw();
    } else {
      this.draw();
    }
  }

  private key(e: KeyboardEvent): void {
    const picks = [...this.list.querySelectorAll<HTMLElement>('[data-do=pick]')];
    const at = picks.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      e.preventDefault(); // the first one would only empty the search
      this.box.hidePopover();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = at + (e.key === 'ArrowDown' ? 1 : -1);
      (next < 0 ? this.find : picks[Math.min(next, picks.length - 1)])?.focus();
    } else if (e.key === 'Enter' && document.activeElement === this.find) {
      e.preventDefault();
      picks[0]?.click();
    }
  }

  private row(m: Model): string {
    const {model, models} = this.o.settings();
    const [maker, name] = partsOf(m);
    const about = [maker, size(m.window), m.images ? tr('ดูรูปได้', 'Sees pictures') : '', m.tools ? '' : tr('คุยอย่างเดียว', 'Only talks'), m.score ? tr(`คะแนน ${Math.round(m.score)}`, `Score ${Math.round(m.score)}`) : '', m.since && this.order === 'since' ? new Date(m.since).toLocaleDateString('th-TH', {day: 'numeric', month: 'short', year: 'numeric'}) : ''].filter(Boolean).join(' · ');
    const starred = models.includes(m.id);
    return `<div class="model${m.id === model ? ' is-now' : ''}" data-id="${esc(m.id)}"><button type="button" class="tool star" data-do="star" aria-pressed="${starred}" title="${starred ? tr('เอาออกจากที่ใช้ประจำ', 'Remove from favorites') : tr('เก็บไว้ในที่ใช้ประจำ', 'Add to favorites')}">${icon('star')}</button>`
      + `<button type="button" class="pick" data-do="pick" title="${esc(m.id)}"><b>${esc(name)}</b><small>${esc(about)}</small></button><span class="price">${priceOf(m)}</span></div>`;
  }

  draw(): void {
    const {o, only, from} = this;
    const all = o.models();
    const {models: starred} = o.settings();
    const words = this.find.value.toLowerCase().split(/\s+/).filter(Boolean);
    const providers = o.providers().filter(p => all.some(m => m.provider === p.id));
    const chip = (what: string, text: string, on: boolean, more = ''): string => `<button type="button" data-do="${what}" aria-pressed="${on}"${more}>${esc(text)}</button>`;
    this.box.querySelector('.chips')!.innerHTML = chip('images', tr('ดูรูปได้', 'Sees pictures'), only.has('images')) + chip('free', tr('ฟรี', 'Free'), only.has('free'))
      + (providers.length > 1 ? '<i></i>' + [{id: '', name: tr('ทุกเจ้า', 'All providers')}, ...providers].map(p => chip('from', p.name, from === p.id, ` data-from="${esc(p.id)}"`)).join('') : '');
    const by: Record<Order, (a: Model, b: Model) => number> = {
      score: (a, b) => b.score - a.score || b.since.localeCompare(a.since), price: (a, b) => cost(a) - cost(b) || b.score - a.score, since: (a, b) => b.since.localeCompare(a.since), name: (a, b) => partsOf(a)[1].localeCompare(partsOf(b)[1])
    };
    const hits = all.filter(m => words.every(w => `${m.name} ${m.id}`.toLowerCase().includes(w)) && (!only.has('images') || m.images) && (!only.has('free') || (m.input === 0 && m.output === 0)) && (!from || m.provider === from)).sort(by[this.order]);
    let html = '';
    if (!words.length && !only.size && !from) {
      const often = starred.map(id => all.find(m => m.id === id)).filter(m => m !== undefined);
      if (often.length) html += `<h3>${tr('ใช้ประจำ', 'Favorites')}</h3>${often.map(m => this.row(m)).join('')}`;
    }
    for (const p of providers) {
      const own = hits.filter(m => m.provider === p.id);
      if (own.length) html += `<h3>${esc(p.name)} <small>${tr(`${own.length} โมเดล${p.local ? ' · อยู่ในเครื่องนี้ ไม่เสียเงิน' : !p.hasKey && !p.own ? ' · ยังไม่ได้ใส่คีย์' : ''}`, `${many(own.length, 'model')}${p.local ? ' · on this computer, free' : !p.hasKey && !p.own ? ' · no key yet' : ''}`)}</small></h3>${own.map(m => this.row(m)).join('')}`;
    }
    // Some providers have no list, and a new model may not be in it yet
    const typed = this.find.value.trim();
    if (!hits.length && /^[\w./:@-]{2,}$/.test(typed)) {
      html += o.providers().filter(p => !p.local && (p.hasKey || p.own)).map(p => `<div class="model" data-id="${esc(p.id === 'openrouter' ? typed : `${p.id}::${typed}`)}"><button type="button" class="pick" data-do="pick"><b>${tr(`ใช้ชื่อ ${esc(typed)}`, `Use the name ${esc(typed)}`)}</b><small>${tr(`ไม่อยู่ในรายการของ ${esc(p.name)}`, `Not on the list of ${esc(p.name)}`)}</small></button></div>`).join('');
    }
    this.list.innerHTML = html || `<p class="comment">${tr('ไม่พบโมเดลที่ตรงกับที่ค้น', 'No model matches')}</p>`;
  }
}

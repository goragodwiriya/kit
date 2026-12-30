/**
 * An answer as a list of HTML blocks: its text, one line per edit and command
 * that opens to the diff or output, and one line for everything looked up in a row.
 */
import type {Ask, Attachment, Live, Part} from '../shared/types.ts';
import {esc, icon} from './dom.ts';
import {markdown} from './markdown.ts';

const STATE = {run: '', ask: '', ok: icon('check'), error: icon('x'), denied: icon('ban'), stopped: icon('ban')};
const DOING: Record<string, string> = {thinking: 'กำลังคิด', compact: 'แชตยาวแล้ว กำลังย่อส่วนต้นเป็นสรุป', browser: 'กำลังเตรียมเบราว์เซอร์สำหรับทดสอบ (ครั้งแรกดาวน์โหลดราว 120 MB)'};
const dots = '<span class="dots"><i></i><i></i><i></i></span>';

export const diffHtml = (lines: string[]): string => `<pre class="diff">${lines.map(l => `<span class="${l.startsWith('@@') || l.startsWith('… (') ? 'is-at' : l[0] === '+' ? 'is-add' : l[0] === '-' ? 'is-del' : ''}">${esc(l) || ' '}</span>`).join('')}</pre>`;
const bodyOf = (p: Part): string => (p.command ? `<pre>${esc(p.command)}</pre>` : '')
  + (p.diff?.length ? diffHtml(p.diff) : '')
  + (p.plan ? `<div class="md">${markdown(p.plan)}</div>` : '')
  + (p.answers || []).map(([q, a]) => `<p>${esc(q)}<br><b>${esc(a)}</b></p>`).join('')
  + (p.out ? `<pre${p.state === 'error' ? ' class="is-error"' : ''}>${esc(p.out)}</pre>` : '')
  + (p.reason ? `<p>คุณบอกว่า: ${esc(p.reason)}</p>` : '');
const titleOf = (p: Part): string => {
  const name = p.kind === 'edit' ? (p.isNew ? 'สร้างไฟล์' : 'แก้ไฟล์') : p.kind === 'plan' ? 'แผน' : p.kind === 'question' ? 'คำถาม' : p.kind === 'run' ? '' : p.tool;
  return (name ? `<b>${esc(name)}</b> ` : '') + esc(p.about);
};
const picturesHtml = (parts: Part[]): string => {
  const all = [...new Map(parts.flatMap(p => p.pictures || []).map(p => [p.name, p])).values()]; // each once, also when it was found twice
  return all.length ? `<div class="pictures${all.length > 2 ? ' is-many' : ''}">${all.map(p => `<button type="button" data-do="picture" data-name="${esc(p.name)}" data-path="${esc(p.file)}" title="${esc(p.title)}"><img src="files/${esc(p.name)}" alt="${esc(p.title)}"></button>`).join('')}</div>` : '';
};
export const attachedHtml = (files: Attachment[] = []): string => (!files.length ? '' : `<div class="attached">${files.map(f => (f.kind === 'image'
  ? `<img src="files/${esc(f.name)}" alt="${esc(f.title)}" title="${esc(f.title)}" data-do="picture" data-name="${esc(f.name)}">` : `<span class="file">${icon('file')}${esc(f.title)}</span>`)).join('')}</div>`);
/** What the person said while the AI worked */
const saidHtml = (p: Part, i: number, live: boolean): string => `<div class="said">${attachedHtml(p.files)}${p.text ? `<div class="bubble">${esc(p.text)}</div>` : ''}`
  + (p.state === 'run' ? '<small>AI จะอ่านเมื่อจบขั้นที่ทำอยู่</small>' : p.state === 'stopped' ? `<small>AI ยังไม่ได้อ่าน${live ? '' : ` <button type="button" class="link" data-do="again" data-part="${i}">ส่งอีกครั้ง</button>`}</small>` : '') + '</div>';
const look = (p: Part): string => `<code>${esc(p.tool)}</code> ${esc(p.about)}`;

export const blocksOf = (parts: Part[], live: Live | null): string[] => {
  const blocks: string[] = [];
  const ask = live?.ask;
  const end = parts.at(-1);
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.type === 'text') {
      if (p.text!.trim()) blocks.push(`<div class="md">${markdown(p.text!)}</div>`);
    } else if (p.type === 'said') {
      blocks.push(saidHtml(p, i, !!live));
    } else if (p.type === 'note') {
      blocks.push(`<p class="did">${esc(p.text)}</p>`);
    } else if (p.kind === 'look') {
      const looked = [p];
      while (parts[i + 1]?.kind === 'look') looked.push(parts[++i]);
      const last = looked.at(-1)!;
      const now = live && i === parts.length - 1 && last.state === 'run';
      blocks.push(`<details class="looked${now ? ' is-now' : ''}"><summary>${now || looked.length === 1 ? look(last) : `ค้นข้อมูลในเครื่อง ${looked.length} ครั้ง`}</summary>`
        + `<ol>${looked.map(s => `<li${s.state === 'error' ? ' class="is-error"' : ''}>${look(s)}</li>`).join('')}</ol></details>`);
      const pictures = picturesHtml(looked);
      if (pictures) blocks.push(pictures);
    } else if (ask?.part !== i) {
      const count = (sign: string): number => (p.diff || []).filter(l => l[0] === sign).length;
      const size = p.kind === 'edit' && p.state === 'ok' && p.diff?.length ? `<span class="size"><i>+${count('+')}</i> <u>−${count('-')}</u></span>` : '';
      const file = p.kind === 'edit' && p.file && p.state === 'ok' ? `<button type="button" class="tool" data-do="show" data-path="${esc(p.file)}" title="เปิดในแผงข้างแชต">${icon('file')}</button><button type="button" class="tool" data-do="code" data-path="${esc(p.file)}" title="เปิดใน VS Code">${icon('code')}</button>` : '';
      const inner = p.inner && live && p.state === 'run' ? ` <span>${esc(p.inner.last)}</span>` : '';
      const body = bodyOf(p);
      const head = `<span class="state is-${p.state}">${STATE[p.state!]}</span><span class="what">${titleOf(p)}${inner}</span>${size}${file}`;
      blocks.push(body ? `<details class="did"${p.kind === 'plan' ? ' open' : ''}><summary>${head}</summary>${body}</details>` : `<div class="did"><div>${head}</div></div>`);
      const pictures = picturesHtml([p]);
      if (pictures) blocks.push(pictures);
    }
  }
  if (ask) {
    blocks.push(askHtml(ask, ask.what || parts[ask.part] || {type: 'tool'}));
  } else if (live && (end?.type === 'said' || !end?.text)) {
    blocks.push(`<div class="doing">${dots}${DOING[live.doing] || (live.doing ? `กำลังเตรียม ${esc(live.doing)}` : '')}</div>`);
  }
  return blocks;
};

/** The engine waits for the person: may it do this, which answer, is the plan good */
const askHtml = (ask: Ask, p: Part): string => {
  const button = (what: string, text: string, main = false): string => `<button type="button" class="btn${main ? ' is-main' : ''}" data-do="answer" data-answer="${what}">${text}</button>`;
  const reason = (text: string): string => `<input type="text" class="reason" maxlength="1000" placeholder="${text}" aria-label="${text}">`;
  let head: string;
  let body = bodyOf(p);
  let foot: string;
  if (ask.kind === 'question') {
    head = 'AI ขอถาม';
    body = (ask.questions || []).map((q, i) => `<fieldset data-question="${esc(q.question)}"><legend>${esc(q.question)}</legend>`
      + (q.options || []).map(o => `<label><input type="${q.multiSelect ? 'checkbox' : 'radio'}" name="ask_${esc(ask.id)}_${i}" value="${esc(o.label)}"><span><b>${esc(o.label)}</b> ${esc(o.description)}</span></label>`).join('')
      + '<input type="text" class="other" maxlength="2000" placeholder="คำตอบอื่น" aria-label="คำตอบอื่น"></fieldset>').join('');
    foot = button('allow', 'ส่งคำตอบ', true) + button('deny', 'ข้าม');
  } else if (ask.kind === 'plan') {
    head = 'ทำตามแผนนี้ไหม';
    foot = button('edits', 'ทำเลย', true) + button('allow', 'ทำเลย แต่ถามก่อนแก้ทุกครั้ง') + button('deny', 'ปรับแผน') + reason('อยากให้ปรับแผนตรงไหน');
  } else {
    head = ask.kind === 'edit' ? 'ให้ AI แก้ไฟล์นี้ไหม' : ask.kind === 'run' ? 'ให้ AI รันคำสั่งนี้ไหม' : ask.kind === 'site' ? 'ให้คำสั่งติดต่อเว็บนี้ได้ไหม' : `ให้ AI ใช้ ${esc(p.tool)} ไหม`;
    const {always} = ask;
    foot = button('allow', 'อนุญาต', true)
      + (always ? button('always', always.type === 'edits' ? 'อนุญาต และแก้ไฟล์ได้เลยทั้งแชตนี้' : 'อนุญาต และไม่ต้องถามอีกในแชตนี้') : '')
      + button('deny', 'ไม่อนุญาต') + reason('ถ้าไม่อนุญาต บอกเหตุผลหรือสิ่งที่ให้ทำแทน')
      + (always?.show.length ? `<p class="comment">จะไม่ถามอีกสำหรับ: ${esc(always.show.join(', '))}</p>` : '');
    const warning = ask.kind === 'run' ? 'คำสั่งนี้ย้อนคืนไม่ได้ หรือต้องใช้มากกว่าโฟลเดอร์ของโปรเจ็ค ถ้าอนุญาตจะรันด้วยสิทธิ์เต็มของคุณ' : 'ไฟล์นี้อยู่นอกโฟลเดอร์ของโปรเจ็ค';
    body = `<p>${titleOf(p)}</p>${ask.outside ? `<p class="outside">${warning}</p>` : ''}${body}`;
  }
  return `<div class="ask" data-ask="${esc(ask.id)}" role="group" aria-label="${head}"><strong>${head}</strong>${body}<div class="ask-foot">${foot}</div></div>`;
};

type Drawn = Element & {source?: string; open?: boolean};
/** Bring the elements in box up to date with the blocks; what has not changed stays as it is, also what is typed there */
export const draw = (box: Element, blocks: string[]): void => {
  blocks.forEach((html, i) => {
    const old = box.children[i] as Drawn | undefined;
    if (old?.source === html) return;
    const holder = document.createElement('div');
    holder.innerHTML = html;
    const fresh = holder.firstElementChild as Drawn;
    fresh.source = html;
    if (old) {
      if (old.open && fresh.localName === 'details') fresh.open = true;
      old.replaceWith(fresh);
    } else {
      box.append(fresh);
    }
  });
  while (box.children.length > blocks.length) box.lastElementChild!.remove();
};

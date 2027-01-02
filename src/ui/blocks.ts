/**
 * An answer as a list of HTML blocks: its text, one line per edit and command
 * that opens to the diff or output, and one line for everything looked up in a row.
 */
import type {Ask, Attachment, Grant, Live, Part} from '../shared/types.ts';
import {esc, icon} from './dom.ts';
import {markdown} from './markdown.ts';
import {many, tr} from '../shared/words.ts';

const STATE = {run: '', ask: '', ok: icon('check'), error: icon('x'), denied: icon('ban'), stopped: icon('ban')};
const DOING: Record<string, string> = {thinking: tr('กำลังคิด', 'Thinking'), rules: tr('กำลังขอกฎและ skill จากเซิร์ฟเวอร์ MCP', 'Asking the MCP servers for rules and skills'), compact: tr('แชตยาวแล้ว กำลังย่อส่วนต้นเป็นสรุป', 'The chat is long: its start is becoming a summary'), browser: tr('กำลังเตรียมเบราว์เซอร์สำหรับทดสอบ (ครั้งแรกดาวน์โหลดราว 120 MB)', 'Getting the browser for tests ready (the first time it downloads about 120 MB)')};
const dots = '<span class="dots"><i></i><i></i><i></i></span>';

export const diffHtml = (lines: string[]): string => `<pre class="diff">${lines.map(l => `<span class="${l.startsWith('@@') || l.startsWith('… (') ? 'is-at' : l[0] === '+' ? 'is-add' : l[0] === '-' ? 'is-del' : ''}">${esc(l) || ' '}</span>`).join('')}</pre>`;
const bodyOf = (p: Part): string => (p.command ? `<pre>${esc(p.command)}</pre>` : '')
  + (p.diff?.length ? diffHtml(p.diff) : '')
  + (p.plan ? `<div class="md">${markdown(p.plan)}</div>` : '')
  + (p.answers || []).map(([q, a]) => `<p>${esc(q)}<br><b>${esc(a)}</b></p>`).join('')
  + (p.out ? `<pre${p.state === 'error' ? ' class="is-error"' : ''}>${esc(p.out)}</pre>` : '')
  + (p.reason ? `<p>${tr(`คุณบอกว่า: ${esc(p.reason)}`, `You said: ${esc(p.reason)}`)}</p>` : '');
const titleOf = (p: Part): string => {
  const name = p.kind === 'edit' ? (p.isNew ? tr('สร้างไฟล์', 'New file') : tr('แก้ไฟล์', 'Edit')) : p.kind === 'plan' ? tr('แผน', 'Plan') : p.kind === 'question' ? tr('คำถาม', 'Question') : p.kind === 'run' ? '' : p.tool;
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
  + (p.state === 'run' ? `<small>${tr('AI จะอ่านเมื่อจบขั้นที่ทำอยู่', 'The AI reads it after the step it is at')}</small>` : p.state === 'stopped' ? `<small>${tr(`AI ยังไม่ได้อ่าน${live ? '' : ` <button type="button" class="link" data-do="again" data-part="${i}">ส่งอีกครั้ง</button>`}`, `The AI has not read this${live ? '' : ` <button type="button" class="link" data-do="again" data-part="${i}">Send again</button>`}`)}</small>` : '') + '</div>';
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
      blocks.push(`<details class="looked${now ? ' is-now' : ''}"><summary>${now || looked.length === 1 ? look(last) : tr(`ค้นข้อมูลในเครื่อง ${looked.length} ครั้ง`, `Looked things up ${many(looked.length, 'time')}`)}</summary>`
        + `<ol>${looked.map(s => `<li${s.state === 'error' ? ' class="is-error"' : ''}>${look(s)}</li>`).join('')}</ol></details>`);
      const pictures = picturesHtml(looked);
      if (pictures) blocks.push(pictures);
    } else if (ask?.part !== i) {
      const count = (sign: string): number => (p.diff || []).filter(l => l[0] === sign).length;
      const size = p.kind === 'edit' && p.state === 'ok' && p.diff?.length ? `<span class="size"><i>+${count('+')}</i> <u>−${count('-')}</u></span>` : '';
      const file = p.kind === 'edit' && p.file && p.state === 'ok' ? `<button type="button" class="tool" data-do="show" data-path="${esc(p.file)}" title="${tr('เปิดในแผงข้างแชต', 'Open beside the chat')}">${icon('file')}</button><button type="button" class="tool" data-do="code" data-path="${esc(p.file)}" title="${tr('เปิดใน VS Code', 'Open in VS Code')}">${icon('code')}</button>` : '';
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
    blocks.push(`<div class="doing">${dots}${DOING[live.doing] || (live.doing ? tr(`กำลังเตรียม ${esc(live.doing)}`, `Preparing ${esc(live.doing)}`) : '')}</div>`);
  }
  return blocks;
};

const GRANTS: Record<Grant['what'], string> = {
  hook: tr('รันเองด้วยสิทธิ์เต็มของคุณ นอก sandbox', 'Run by themselves with all of your rights, outside of the sandbox'), allow: tr('ทำได้โดยไม่ถามคุณ', 'Done without asking you'),
  env: tr('ตัวแปรที่ส่งให้คำสั่ง', 'Variables for the commands'), skill: tr('skill และ agent ที่ได้สิทธิ์เพิ่ม', 'Skills and agents that get more rights'), other: tr('ค่าตั้งอื่นที่มีผลกับ Claude Code', 'Other settings that Claude Code follows')
};
const grantsHtml = (grants: Grant[]): string => (Object.keys(GRANTS) as Grant['what'][]).map(what => {
  const lines = grants.filter(g => g.what === what);
  return lines.length ? `<p>${GRANTS[what]}</p><pre>${lines.map(g => esc(g.text)).join('\n')}</pre>` : '';
}).join('');

/** The engine waits for the person: may it do this, which answer, is the plan good */
const askHtml = (ask: Ask, p: Part): string => {
  const button = (what: string, text: string, main = false): string => `<button type="button" class="btn${main ? ' is-main' : ''}" data-do="answer" data-answer="${what}">${text}</button>`;
  const reason = (text: string): string => `<input type="text" class="reason" maxlength="1000" placeholder="${text}" aria-label="${text}">`;
  let head: string;
  let body = bodyOf(p);
  let foot: string;
  if (ask.kind === 'question') {
    head = tr('AI ขอถาม', 'The AI has a question');
    body = (ask.questions || []).map((q, i) => `<fieldset data-question="${esc(q.question)}"><legend>${esc(q.question)}</legend>`
      + (q.options || []).map(o => `<label><input type="${q.multiSelect ? 'checkbox' : 'radio'}" name="ask_${esc(ask.id)}_${i}" value="${esc(o.label)}"><span><b>${esc(o.label)}</b> ${esc(o.description)}</span></label>`).join('')
      + `<input type="text" class="other" maxlength="2000" placeholder="${tr('คำตอบอื่น', 'Another answer')}" aria-label="${tr('คำตอบอื่น', 'Another answer')}"></fieldset>`).join('');
    foot = button('allow', tr('ส่งคำตอบ', 'Answer'), true) + button('deny', tr('ข้าม', 'Skip'));
  } else if (ask.kind === 'plan') {
    head = tr('ทำตามแผนนี้ไหม', 'Follow this plan?');
    foot = button('edits', tr('ทำเลย', 'Do it'), true) + button('allow', tr('ทำเลย แต่ถามก่อนแก้ทุกครั้ง', 'Do it, but ask before every edit')) + button('deny', tr('ปรับแผน', 'Change the plan')) + reason(tr('อยากให้ปรับแผนตรงไหน', 'What should be different in the plan'));
  } else if (ask.kind === 'trust') {
    head = tr('เชื่อใจสิ่งที่มากับโปรเจ็คนี้ไหม', 'Trust what comes with this project?');
    body = `<p>${tr('ไฟล์ใน .claude ของโปรเจ็คนี้ขอรันหรืออนุญาตสิ่งเหล่านี้เอง ถ้าโปรเจ็คมาจากคนอื่น อ่านก่อนตอบ Kit จะถามอีกครั้งเมื่อมีการเปลี่ยน', 'The files in .claude of this project want to run or allow these by themselves. If the project comes from somebody else, read them first. Kit asks again when they change')}</p>${grantsHtml(ask.grants || [])}`;
    foot = button('allow', tr('เชื่อใจและใช้', 'Trust and use them'), true) + button('deny', tr('ทำงานต่อโดยไม่ใช้', 'Work without them'));
  } else if (ask.kind === 'page') {
    head = tr('ให้ AI เปิดหน้าเว็บนี้ไหม', 'Let the AI open this page?');
    body = `<pre>${esc(ask.address)}</pre><p>${tr('AI เขียนที่อยู่นี้เอง ไม่ได้มาจากคุณหรือผลค้นเว็บ ดูก่อนว่าไม่มีข้อมูลของคุณติดไปกับที่อยู่', 'The AI wrote this address itself: it does not come from you or from a search. Check that none of your data goes with it')}</p>`;
    foot = button('allow', tr('เปิดหน้านี้', 'Open it'), true) + button('always', tr(`เปิด ${esc(ask.always?.show[0])} ได้ตลอด`, `Always open ${esc(ask.always?.show[0])}`)) + button('deny', tr('ไม่อนุญาต', 'Do not allow')) + reason(tr('ถ้าไม่อนุญาต บอกเหตุผลหรือสิ่งที่ให้ทำแทน', 'If not: why, or what to do instead'));
  } else {
    head = ask.kind === 'edit' ? tr('ให้ AI แก้ไฟล์นี้ไหม', 'Let the AI edit this file?') : ask.kind === 'run' ? tr('ให้ AI รันคำสั่งนี้ไหม', 'Let the AI run this command?') : ask.kind === 'site' ? tr('ให้คำสั่งติดต่อเว็บนี้ได้ไหม', 'Let commands connect to this website?') : tr(`ให้ AI ใช้ ${esc(p.tool)} ไหม`, `Let the AI use ${esc(p.tool)}?`);
    const {always} = ask;
    foot = button('allow', tr('อนุญาต', 'Allow'), true)
      + (always ? button('always', always.type === 'edits' ? tr('อนุญาต และแก้ไฟล์ได้เลยทั้งแชตนี้', 'Allow, and all edits in this chat') : tr('อนุญาต และไม่ต้องถามอีกในแชตนี้', 'Allow, and do not ask again in this chat')) : '')
      + button('deny', tr('ไม่อนุญาต', 'Do not allow')) + reason(tr('ถ้าไม่อนุญาต บอกเหตุผลหรือสิ่งที่ให้ทำแทน', 'If not: why, or what to do instead'))
      + (always?.show.length ? `<p class="comment">${tr(`จะไม่ถามอีกสำหรับ: ${esc(always.show.join(', '))}`, `Not asked again for: ${esc(always.show.join(', '))}`)}</p>` : '');
    const warning = ask.kind === 'run' ? tr('คำสั่งนี้ย้อนคืนไม่ได้ หรือต้องใช้มากกว่าโฟลเดอร์ของโปรเจ็ค ถ้าอนุญาตจะรันด้วยสิทธิ์เต็มของคุณ', 'This command cannot be undone, or it needs more than the folder of the project. If you allow it, it runs with all of your rights') : tr('ไฟล์นี้อยู่นอกโฟลเดอร์ของโปรเจ็ค', 'This file is outside the folder of the project');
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

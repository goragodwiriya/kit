/** Small helpers of the window: escaping, icons, messages and dialogs */
import arrowDown from 'lucide-static/icons/arrow-down.svg';
import arrowLeft from 'lucide-static/icons/arrow-left.svg';
import arrowUp from 'lucide-static/icons/arrow-up.svg';
import branch from 'lucide-static/icons/git-branch.svg';
import backup from 'lucide-static/icons/database-backup.svg';
import ban from 'lucide-static/icons/ban.svg';
import check from 'lucide-static/icons/check.svg';
import chevron from 'lucide-static/icons/chevron-right.svg';
import chevronDown from 'lucide-static/icons/chevron-down.svg';
import code from 'lucide-static/icons/square-code.svg';
import copy from 'lucide-static/icons/copy.svg';
import download from 'lucide-static/icons/download.svg';
import engine from 'lucide-static/icons/engine.svg';
import file from 'lucide-static/icons/file-text.svg';
import files from 'lucide-static/icons/folder-tree.svg';
import folder from 'lucide-static/icons/folder.svg';
import git from 'lucide-static/icons/git-compare.svg';
import globe from 'lucide-static/icons/globe.svg';
import inward from 'lucide-static/icons/arrow-down-to-line.svg';
import info from 'lucide-static/icons/info.svg';
import key from 'lucide-static/icons/key-round.svg';
import more from 'lucide-static/icons/ellipsis.svg';
import outward from 'lucide-static/icons/arrow-up-from-line.svg';
import paperclip from 'lucide-static/icons/paperclip.svg';
import pencil from 'lucide-static/icons/pencil.svg';
import play from 'lucide-static/icons/play.svg';
import plug from 'lucide-static/icons/plug.svg';
import plus from 'lucide-static/icons/plus.svg';
import quote from 'lucide-static/icons/message-square-quote.svg';
import refresh from 'lucide-static/icons/refresh-cw.svg';
import review from 'lucide-static/icons/search-check.svg';
import search from 'lucide-static/icons/search.svg';
import settings from 'lucide-static/icons/settings.svg';
import shield from 'lucide-static/icons/shield.svg';
import side from 'lucide-static/icons/panel-left.svg';
import star from 'lucide-static/icons/star.svg';
import stop from 'lucide-static/icons/square.svg';
import terminal from 'lucide-static/icons/square-terminal.svg';
import trash from 'lucide-static/icons/trash-2.svg';
import undo from 'lucide-static/icons/undo-2.svg';
import wallet from 'lucide-static/icons/wallet.svg';
import wrench from 'lucide-static/icons/wrench.svg';
import x from 'lucide-static/icons/x.svg';
import {tr} from '../shared/words.ts';

const ICONS = {arrowDown, arrowLeft, arrowUp, backup, ban, branch, check, chevron, chevronDown, code, copy, download, engine, file, files, folder, git, globe, info, inward, key, more, outward, paperclip, pencil, play, plug, plus, quote, refresh, review, search, settings, shield, side, star, stop, terminal, trash, undo, wallet, wrench, x};
export type Icon = keyof typeof ICONS;

export const esc = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
export const icon = (name: Icon): string => ICONS[name].replace(/<!--[\s\S]*?-->\s*/, '').replace(/\s*(width|height)="24"/g, '').replace(/\s+/g, ' ').replace('<svg', '<svg aria-hidden="true"').trim();
export const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

/** USD, short */
export const usd = (n: number): string => (n >= 0.01 ? '$' + n.toFixed(2) : n > 0 ? '< $0.01' : '$0');

/** A message that goes away by itself */
export const toast = (text: string, style: '' | 'error' = ''): void => {
  const p = document.createElement('p');
  p.textContent = text;
  p.className = style;
  p.onclick = () => p.remove();
  const box = $('toasts');
  box.append(p);
  for (const old of [...box.querySelectorAll('p:not(.error)')].slice(0, -2)) old.remove(); // quick work does not cover the window with them
  // Shown anew it comes before a dialog that was opened later
  if (box.matches(':popover-open')) box.hidePopover();
  box.showPopover();
  setTimeout(() => p.remove(), style ? 8000 : 2500);
};

export interface DialogOptions<T> {
  title: string;
  body: string;
  /** Text of the main button; without one the dialog only has a close button */
  ok?: string;
  danger?: boolean;
  /** More buttons on the left: data-extra="name" */
  extra?: string;
  wide?: boolean;
  /** Reads the form. Throw an Error to keep the dialog open and show why; undefined keeps it open */
  read?: (form: HTMLFormElement) => T | undefined | Promise<T | undefined>;
  ready?: (form: HTMLFormElement, close: (value: T | null) => void) => void;
}

/** Shows a dialog and gives what read() returned, null when it was closed */
export const ask = <T>(o: DialogOptions<T>): Promise<T | null> => new Promise(resolve => {
  const box = document.createElement('dialog');
  box.className = o.wide ? 'is-wide' : '';
  box.innerHTML = `<form method="dialog"><header><h2>${esc(o.title)}</h2><button type="button" class="tool" data-close title="${tr('ปิด', 'Close')}">${icon('x')}</button></header>`
    + `<div class="dialog-body">${o.body}</div><p class="dialog-error" role="alert" hidden></p>`
    + `<footer>${o.extra || ''}<span></span>${o.ok ? `<button type="button" class="btn" data-close>${tr('ยกเลิก', 'Cancel')}</button><button type="submit" class="btn ${o.danger ? 'is-danger' : 'is-main'}">${esc(o.ok)}</button>` : `<button type="button" class="btn" data-close>${tr('ปิด', 'Close')}</button>`}</footer></form>`;
  const form = box.querySelector('form')!;
  let result: T | null = null;
  const close = (value: T | null): void => {
    result = value;
    box.close();
  };
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector<HTMLButtonElement>('[type=submit]');
    const error = form.querySelector<HTMLElement>('.dialog-error')!;
    if (!button || button.disabled) return;
    button.disabled = true;
    error.hidden = true;
    try {
      const value = o.read ? await o.read(form) : true as T;
      if (value !== undefined) close(value);
    } catch (e) {
      error.textContent = (e as Error).message;
      error.hidden = false;
    }
    button.disabled = false;
  });
  box.addEventListener('click', event => {
    if ((event.target as Element).closest('[data-close]')) close(null);
  });
  box.addEventListener('close', () => {
    box.remove();
    resolve(result);
  });
  document.body.append(box);
  o.ready?.(form, close);
  box.showModal();
  (form.querySelector<HTMLElement>('[autofocus]') || form.querySelector<HTMLElement>('[type=submit]'))?.focus();
});

export const confirm = async (title: string, text: string, ok: string, danger = false): Promise<boolean> => (await ask<boolean>({title, body: `<p>${esc(text)}</p>`, ok, danger})) === true;

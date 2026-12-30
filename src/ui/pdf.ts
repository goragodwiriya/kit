/**
 * Reads a PDF file here in the window, where a broken or bad one can do no harm: the text of its pages, and
 * a picture of each page that has none, such as scanned ones. Loaded when needed
 */
import {GlobalWorkerOptions, getDocument, type PDFPageProxy} from 'pdfjs-dist';
import {tr} from '../shared/words.ts';

GlobalWorkerOptions.workerSrc = 'pdfworker.js';
const MAX_BYTES = 290_000;
const MAX_PICTURES = 10;
const PICTURE_SIZE = 1600;

export interface Pdf {
  pages: number;
  /** Text of the pages, with their numbers; '' when they have none */
  text: string;
  pictures: {page: number; data: Blob}[];
  /** Pages that were too much */
  left: number[];
}

/** Thai marks that some fonts keep in places of their own, one after the other from U+F700 */
const THAI = 'ฐิีึื่้๊๋์่้๊๋์ญัํ็่้๊๋์ฺุู';
/** Without Poppler. Characters that the file does not name come as U+0000 */
const textOf = async (page: PDFPageProxy): Promise<string> => {
  const {items} = await page.getTextContent();
  return items.map(item => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join('').replace(/[\uf700-\uf71a]/g, c => THAI[c.charCodeAt(0) - 0xf700]);
};
const tidy = (text: string): string => text.replace(/\0/g, '').replace(/ {4,}/g, '   ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/^\s*\n|\s+$/g, '');
const pictureOf = async (page: PDFPageProxy): Promise<Blob> => {
  const plain = page.getViewport({scale: 1});
  const viewport = page.getViewport({scale: Math.min(4, PICTURE_SIZE / Math.max(plain.width, plain.height))});
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({canvas, viewport}).promise;
  return new Promise((done, failed) => canvas.toBlob(blob => (blob ? done(blob) : failed(new Error(tr('วาดหน้า PDF ไม่ได้', 'This PDF page could not be drawn')))), 'image/jpeg', 0.85));
};

/** @param known text of the pages, when Poppler could read it: it knows more about Thai */
export const readPdf = async (data: Uint8Array, known: string[] | null): Promise<Pdf> => {
  const task = getDocument({data, wasmUrl: new URL('./', location.href).href, verbosity: 0});
  try {
    const pdf = await task.promise.catch((e: Error) => {
      throw new Error(e.name === 'PasswordException' ? tr('PDF นี้ใส่รหัสผ่านไว้ บันทึกเป็นไฟล์ที่ไม่มีรหัสผ่านก่อน', 'This PDF has a password. Save it without one first') : tr('เปิด PDF นี้ไม่ได้ ไฟล์อาจเสีย', 'This PDF cannot be opened. The file may be damaged'));
    });
    const done: Pdf = {pages: pdf.numPages, text: '', pictures: [], left: []};
    let size = 0;
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const raw = known?.[n - 1] ?? await textOf(page);
      const text = tidy(raw);
      const part = text && `${tr(`--- หน้า ${n} ---`, `--- Page ${n} ---`)}\n${text}\n\n`;
      const bytes = new TextEncoder().encode(part).length;
      const bare = raw.includes('\0') || text.replace(/\s/g, '').length < 20; // a scan, a drawing, or only a page number
      if (size + bytes > MAX_BYTES || (bare && done.pictures.length === MAX_PICTURES)) {
        done.left.push(n);
      } else {
        size += bytes;
        done.text += part;
        if (bare) done.pictures.push({page: n, data: await pictureOf(page)});
      }
      page.cleanup();
    }
    return done;
  } finally {
    await task.destroy();
  }
};

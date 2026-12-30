/** Reads zip files, which is what Word, Excel and PowerPoint files are, and the XML in them */
import {inflateRawSync} from 'node:zlib';

/** What one file in it may unpack to, and all together: a small zip can hold a very large file */
const MAX_FILE = 100_000_000;
const MAX_ALL = 300_000_000;

export class Zip {
  private readonly data: Buffer;
  private readonly files = new Map<string, {at: number; size: number; packed: boolean}>();
  private left = MAX_ALL;

  constructor(data: Buffer) {
    this.data = data;
    const end = data.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
    if (end < 0) throw new Error('Not a zip file');
    let at = data.readUInt32LE(end + 16);
    for (let n = data.readUInt16LE(end + 10); n > 0; n--) {
      if (data.readUInt32LE(at) !== 0x02014b50) throw new Error('Broken zip file');
      const [name, extra, comment] = [28, 30, 32].map(o => data.readUInt16LE(at + o));
      this.files.set(data.toString('utf8', at + 46, at + 46 + name).replace(/^\//, ''), {at: data.readUInt32LE(at + 42), size: data.readUInt32LE(at + 20), packed: data.readUInt16LE(at + 10) !== 0});
      at += 46 + name + extra + comment;
    }
  }

  get names(): string[] {
    return [...this.files.keys()];
  }

  bytes(name: string): Buffer | null {
    const file = this.files.get(name);
    if (!file) return null;
    const from = file.at + 30 + this.data.readUInt16LE(file.at + 26) + this.data.readUInt16LE(file.at + 28);
    const packed = this.data.subarray(from, from + file.size);
    const plain = file.packed ? inflateRawSync(packed, {maxOutputLength: Math.max(1, Math.min(MAX_FILE, this.left))}) : packed;
    this.left -= plain.length;
    return plain;
  }

  text(name: string): string {
    const data = this.bytes(name);
    if (!data) return '';
    return data[0] === 0xff && data[1] === 0xfe ? data.toString('utf16le', 2) : data.toString('utf8').replace(/^\ufeff/, '');
  }
}

export interface Node {
  /** With its prefix: w:p */
  name: string;
  at: Record<string, string>;
  has: (Node | string)[];
}

const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[?!][^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)/g;
const NAMED: Record<string, string> = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"};
const plain = (s: string): string => (s.includes('&') ? s.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
  const code = hex ? parseInt(hex, 16) : dec ? Number(dec) : -1;
  return code >= 0 ? (code <= 0x10ffff ? String.fromCodePoint(code) : '') : NAMED[name] ?? all;
}) : s);
const attributes = (s: string): Record<string, string> => {
  const at: Record<string, string> = {};
  for (const [, name, a, b] of s.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) at[name] = plain(a ?? b);
  return at;
};

/** Walk through XML without keeping it. tell gives false to stop */
export const walk = (xml: string, tell: {open?: (name: string, at: Record<string, string>) => boolean | void; close?: (name: string) => boolean | void; text?: (text: string) => void}): void => {
  for (const [, data, closed, opened, rest, text] of xml.matchAll(TOKEN)) {
    if (opened) {
      const empty = rest.endsWith('/');
      if (tell.open?.(opened, attributes(rest)) === false || (empty && tell.close?.(opened) === false)) return;
    } else if (closed) {
      if (tell.close?.(closed) === false) return;
    } else if (text !== undefined || data !== undefined) {
      tell.text?.(data ?? plain(text));
    }
  }
};

export const parse = (xml: string): Node => {
  const root: Node = {name: '', at: {}, has: []};
  const stack = [root];
  walk(xml, {
    open: (name, at) => {
      const node: Node = {name, at, has: []};
      stack.at(-1)!.has.push(node);
      stack.push(node);
    },
    close: name => {
      if (stack.length > 1 && stack.at(-1)!.name === name) stack.pop();
    },
    text: text => {
      stack.at(-1)!.has.push(text);
    }
  });
  return root;
};

export const nodes = (node: Node | undefined): Node[] => (node?.has || []).filter(n => typeof n !== 'string');
export const child = (node: Node | undefined, name: string): Node | undefined => nodes(node).find(n => n.name === name);
/** All of this name below it, in order */
export const all = (node: Node | undefined, name: string): Node[] => nodes(node).flatMap(n => (n.name === name ? [n] : all(n, name)));
/** Attribute of a child: <w:pPr><w:numPr w:val="…"> */
export const value = (node: Node | undefined, name: string, at = 'w:val'): string | undefined => child(node, name)?.at[at];

/** Relations of a part of an Office file: id to the file, or the address when it is outside */
export const relations = (zip: Zip, part: string): Map<string, {to: string; type: string; outside: boolean}> => {
  const folder = part.slice(0, part.lastIndexOf('/') + 1);
  return new Map(all(parse(zip.text(`${folder}_rels/${part.slice(folder.length)}.rels`)), 'Relationship').map(r => {
    const outside = r.at.TargetMode === 'External';
    const to = outside ? r.at.Target : decodeURI(new URL(r.at.Target, `file:///${folder}`).pathname).slice(1);
    return [r.at.Id, {to, type: r.at.Type?.split('/').pop() || '', outside}];
  }));
};

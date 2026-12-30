/**
 * Claude Code, the program that works on the files. It belongs to Anthropic and does not come with Kit: the first
 * start gets it from the npm registry, as `npm install` of the Agent SDK would, and checks it against the
 * number that this version of Kit was built with.
 */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createGunzip} from 'node:zlib';
import type {Engine} from '../shared/types.ts';
import {tr} from '../shared/words.ts';

/** Without any news for so long, a download has failed */
const QUIET_MS = 60_000;
const BLOCK = 512;

/** Written by build.mjs from package-lock.json */
export interface Source {
  version: string;
  packages: Record<string, {url: string; integrity: string}>;
}

export class ClaudeCode {
  private readonly home: string;
  private readonly source: Source;
  private readonly tell: (engine: Engine) => void;
  private readonly get: typeof fetch;
  private readonly platform = `${process.platform}-${process.arch}`;
  /** With the Agent SDK, where Kit runs from its source */
  private readonly beside: string;
  private getting: Promise<void> | null = null;
  private part = 0;
  private error = '';

  constructor(o: {home: string; root: string; source: Source; tell: (engine: Engine) => void; fetch?: typeof fetch}) {
    this.home = path.join(o.home, 'engine');
    this.source = o.source;
    this.tell = o.tell;
    this.get = o.fetch || fetch;
    this.beside = path.join(o.root, 'node_modules/@anthropic-ai', `claude-agent-sdk-${this.platform}`, this.name);
  }

  private get name(): string {
    return process.platform === 'win32' ? 'claude.exe' : 'claude';
  }

  private get own(): string {
    return path.join(this.home, this.source.version, this.name);
  }

  /** Where it is; undefined: the Agent SDK finds it itself */
  get file(): string | undefined {
    return fs.existsSync(this.beside) ? undefined : this.own;
  }

  get there(): boolean {
    return fs.existsSync(this.file || this.beside);
  }

  get state(): Engine {
    return {ready: this.there, part: this.part, error: this.error};
  }

  /** Gets it when it is not there. @throws Error with a text for the person */
  ready(): Promise<void> {
    if (this.there) return Promise.resolve();
    return this.getting ||= this.download().then(() => {
      this.error = '';
    }, e => {
      this.error = tr(`ดาวน์โหลดส่วนที่ใช้ทำงานไม่สำเร็จ: ${(e as Error).message}`, `The part that does the work could not be downloaded: ${(e as Error).message}`);
      throw new Error(this.error);
    }).finally(() => {
      this.getting = null;
      this.tell(this.state);
    });
  }

  private async download(): Promise<void> {
    const from = this.source.packages[this.platform];
    if (!from) throw new Error(tr(`ยังไม่มีสำหรับเครื่องแบบ ${this.platform}`, `There is none for this kind of computer yet: ${this.platform}`));
    this.part = 0;
    this.error = '';
    this.tell(this.state);
    const quiet = new AbortController();
    let timer = setTimeout(() => quiet.abort(new Error(tr('อินเทอร์เน็ตไม่ตอบ', 'The internet does not answer'))), QUIET_MS);
    const made = this.own + '.new';
    try {
      const answer = await this.get(from.url, {signal: quiet.signal});
      if (!answer.ok || !answer.body) throw new Error(`HTTP ${answer.status}`);
      const size = Number(answer.headers.get('content-length')) || 0;
      const [kind, wanted] = from.integrity.split(/-(.*)/s);
      const hash = createHash(kind);
      let got = 0;
      const {tell} = this;
      const state = (): Engine => this.state;
      const count = async function* (body: AsyncIterable<Uint8Array>, moved: (part: number) => void): AsyncGenerator<Uint8Array> {
        for await (const chunk of body) {
          clearTimeout(timer);
          timer = setTimeout(() => quiet.abort(new Error(tr('อินเทอร์เน็ตไม่ตอบ', 'The internet does not answer'))), QUIET_MS);
          hash.update(chunk);
          got += chunk.length;
          if (size) moved(got / size);
          yield chunk;
        }
      };
      let shown = 0;
      const chunks = count(answer.body as unknown as AsyncIterable<Uint8Array>, part => {
        this.part = part;
        if (part - shown < 0.01) return;
        shown = part;
        tell(state());
      });
      fs.rmSync(path.dirname(this.own), {recursive: true, force: true});
      fs.mkdirSync(path.dirname(this.own), {recursive: true});
      await unpack(chunks, `package/${this.name}`, made);
      if (hash.digest('base64') !== wanted) throw new Error(tr('ไฟล์ที่ได้ไม่ตรงกับที่ควรเป็น', 'The file that came is not the one it should be'));
      fs.renameSync(made, this.own);
      for (const old of fs.readdirSync(this.home)) {
        if (old !== this.source.version) fs.rmSync(path.join(this.home, old), {recursive: true, force: true}); // of earlier versions of Kit
      }
    } finally {
      clearTimeout(timer);
      fs.rmSync(made, {force: true});
    }
  }
}

/** Writes one file of a .tar.gz, and reads the rest to its end */
const unpack = async (packed: AsyncIterable<Uint8Array>, wanted: string, to: string): Promise<void> => {
  const gunzip = createGunzip();
  const feeding = (async () => {
    for await (const chunk of packed) if (!gunzip.write(chunk)) await new Promise(resolve => gunzip.once('drain', resolve).once('close', resolve));
    gunzip.end();
  })();
  feeding.catch(e => gunzip.destroy(e));
  let rest: Buffer = Buffer.alloc(0);
  /** Of the file that is being read: how much of it, and of what fills its last block, is still to come */
  let left = 0;
  let fill = 0;
  let out: number | null = null;
  let found = false;
  try {
    for await (const chunk of gunzip as AsyncIterable<Buffer>) {
      let data = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      rest = Buffer.alloc(0);
      while (data.length) {
        if (left || fill) {
          const some = data.subarray(0, left || fill);
          if (left) {
            if (out !== null) fs.writeSync(out, some);
            left -= some.length;
            if (!left && out !== null) {
              fs.closeSync(out);
              out = null;
            }
          } else {
            fill -= some.length;
          }
          data = data.subarray(some.length);
          continue;
        }
        if (data.length < BLOCK) {
          rest = Buffer.from(data);
          break;
        }
        const text = (from: number, length: number): string => data.toString('utf8', from, from + length).replace(/\0.*$/s, '');
        left = parseInt(text(124, 12), 8) || 0;
        fill = (BLOCK - left % BLOCK) % BLOCK;
        if (text(0, 100) === wanted) {
          found = true;
          out = fs.openSync(to, 'w', 0o755);
        }
        data = data.subarray(BLOCK);
      }
    }
    await feeding;
  } finally {
    if (out !== null) fs.closeSync(out);
  }
  if (!found || left) throw new Error(tr('ไฟล์ที่ได้ไม่ครบ', 'The file did not come completely'));
};

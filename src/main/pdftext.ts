/** The text of each page of a PDF file by pdftotext of Poppler, null when it is not there or cannot read the file */
import {spawn} from 'node:child_process';

export const pdfText = (data: Uint8Array, PATH: string): Promise<string[] | null> => new Promise(done => {
  const child = spawn('pdftotext', ['-q', '-layout', '-enc', 'UTF-8', '-', '-'], {env: {...process.env, PATH}, windowsHide: true, timeout: 60000, stdio: ['pipe', 'pipe', 'ignore']});
  const out: Buffer[] = [];
  child.stdout.on('data', d => out.push(d));
  child.on('error', () => done(null));
  child.on('close', code => done(code === 0 ? Buffer.concat(out).toString().split('\f').slice(0, -1) : null));
  child.stdin.on('error', () => {}); // it ended before it read everything
  child.stdin.end(data);
});

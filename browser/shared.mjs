/** What kit-look and kit-e2e have in common */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';

/** Ports on which something listens on this side: a server that the same command started in the sandbox */
const portsHere = () => ['/proc/net/tcp', '/proc/net/tcp6'].flatMap(file => {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').slice(1).map(line => line.trim().split(/\s+/)).filter(words => words[3] === '0A').map(words => parseInt(words[1].split(':')[1], 16));
  } catch {
    return [];
  }
});

/** In the sandbox a proxy is the only way out, also to the websites of this computer */
export const proxy = () => {
  if (!process.env.SANDBOX_RUNTIME || !process.env.HTTP_PROXY) return undefined;
  const at = new URL(process.env.HTTP_PROXY);
  const inside = [...new Set(portsHere())].flatMap(port => [`localhost:${port}`, `127.0.0.1:${port}`]);
  return {server: at.origin, username: decodeURIComponent(at.username), password: decodeURIComponent(at.password), bypass: ['<-loopback>', ...inside].join(',')};
};

/** A folder for the pictures of this project: outside of it, so that nobody commits or uploads them */
export const pictures = tool => path.join(process.platform === 'win32' ? fs.realpathSync.native(os.tmpdir()) : '/tmp', tool, `${path.basename(process.cwd())}-${createHash('sha256').update(process.cwd()).digest('hex').slice(0, 8)}`);

const short = text => String(text).replace(/\s+/g, ' ').slice(0, 300);
/** Collects what goes wrong in a page without anybody seeing it */
export const watch = page => {
  const problems = [];
  const add = text => {
    if (problems.length < 20 && !problems.includes(text)) problems.push(text);
  };
  page.on('pageerror', e => add(`script error: ${short(e.message)}`));
  page.on('console', m => m.type() === 'error' && !/^Failed to load resource/.test(m.text()) && add(`console: ${short(m.text())}`));
  page.on('response', r => r.status() >= 400 && add(`HTTP ${r.status()}: ${short(r.url())}`));
  page.on('requestfailed', r => r.failure()?.errorText !== 'net::ERR_ABORTED' && add(`${r.failure()?.errorText}: ${short(r.url())}`));
  return problems;
};

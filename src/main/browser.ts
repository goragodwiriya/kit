/** The browser of kit-look and kit-e2e: a small one without a window, which works in the sandbox. It is downloaded when it is first needed */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const NAME = 'chromium-headless-shell';
const WAIT_MS = 10 * 60000;

export class Browser {
  private readonly packages: string;
  private getting: Promise<void> | null = null;

  constructor(root: string) {
    this.packages = path.join(root, 'node_modules/playwright-core');
  }

  /** Whether it is on this computer */
  get there(): boolean {
    const {browsers} = JSON.parse(fs.readFileSync(path.join(this.packages, 'browsers.json'), 'utf8')) as {browsers: {name: string; revision: string}[]};
    const cache = process.platform === 'win32' ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData/Local') : process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
    const all = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(cache, 'ms-playwright');
    return fs.existsSync(path.join(all, `${NAME.replace(/-/g, '_')}-${browsers.find(b => b.name === NAME)!.revision}`, 'INSTALLATION_COMPLETE'));
  }

  /** Downloads it when it is missing, some 120 MB */
  ready(): Promise<void> {
    if (this.there) return Promise.resolve();
    return this.getting ||= promisify(execFile)(process.execPath, [path.join(this.packages, 'cli.js'), 'install', NAME], {env: {...process.env, ELECTRON_RUN_AS_NODE: '1'}, timeout: WAIT_MS, maxBuffer: 1e7})
      .then(() => {}, (e: Error & {stderr?: string}) => {
        throw new Error(`The browser could not be downloaded: ${(e.stderr || e.message).trim().slice(-300)}`);
      }).finally(() => (this.getting = null));
  }
}

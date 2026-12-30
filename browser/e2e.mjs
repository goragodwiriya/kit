/** kit-e2e: runs the Playwright tests in e2e/ of this folder; the project itself needs nothing installed */
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

const args = process.argv.slice(2);
if (args.includes('--help') || !fs.existsSync(process.env.KIT_E2E_DIR || 'e2e')) {
  console.log(`kit-e2e [file or part of its name]... [-g <title>] [--workers <n>] and other options of "playwright test"
Runs the tests in e2e/*.spec.js (or .ts) of this folder, with a browser that is already there. They import {test, expect} from '@playwright/test'.
page.goto('.') opens the website of the project${process.env.KIT_URL ? ` (${process.env.KIT_URL})` : ', when KIT_URL holds its address'}. Every test ends with a screenshot; script errors and failed requests of the page are told too.`);
  process.exit(2);
}
const {status} = spawnSync(process.execPath, [path.join(import.meta.dirname, '../node_modules/@playwright/test/cli.js'), 'test', '--config', path.join(import.meta.dirname, 'config.mjs'), ...args], {stdio: 'inherit'});
process.exit(status ?? 1);

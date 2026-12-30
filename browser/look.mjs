/** kit-look: opens a page as a browser does, and tells what is on it and what went wrong */
import fs from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {chromium, devices} from 'playwright-core';
import {pictures, proxy, watch} from './shared.mjs';

const {values: o, positionals: [address]} = parseArgs({allowPositionals: true, options: {phone: {type: 'boolean'}, whole: {type: 'boolean'}, dark: {type: 'boolean'}, wait: {type: 'string'}, click: {type: 'string', multiple: true}, out: {type: 'string'}}});
if (!address) {
  console.log(`kit-look <address> [--phone] [--dark] [--whole] [--wait <selector>] [--click <selector>]... [--out <file.png>]
Opens the page in a browser and prints its title, its content as a screen reader sees it, script errors and failed requests, and the path of a screenshot.
--whole: the screenshot shows the whole page, not only the first screen. --click: clicked before that, one after the other`);
  process.exit(2);
}
const MAX_TEXT = 8000;
const url = new URL(address, process.env.KIT_URL || undefined).href;
const browser = await chromium.launch({proxy: proxy()});
try {
  const page = await (await browser.newContext({...(o.phone ? devices['Pixel 7'] : {viewport: {width: 1280, height: 800}}), colorScheme: o.dark ? 'dark' : 'light', locale: 'th-TH', ignoreHTTPSErrors: true})).newPage();
  const problems = watch(page);
  const answer = await page.goto(url, {timeout: 30000});
  const calm = () => page.waitForLoadState('networkidle', {timeout: 5000}).catch(() => {}); // some pages never are
  await calm();
  for (const what of o.click || []) {
    await page.click(what, {timeout: 5000});
    await calm();
  }
  if (o.wait) await page.waitForSelector(o.wait, {timeout: 10000});
  const file = path.resolve(o.out || path.join(pictures('kit-look'), `${new Date().toISOString().replace(/\D/g, '').slice(0, 17)}.png`));
  fs.mkdirSync(path.dirname(file), {recursive: true});
  await page.screenshot({path: file, fullPage: !!o.whole});
  const text = await page.locator('body').ariaSnapshot();
  console.log(`${page.url()} (HTTP ${answer?.status()}) ${await page.title()}`);
  console.log(problems.length ? `Problems:\n${problems.map(p => '- ' + p).join('\n')}` : 'Problems: none');
  console.log(`Screenshot: ${file}\nContent:\n${text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + `\n… (${text.length - MAX_TEXT} more characters)` : text}`);
} catch (e) {
  console.error(e.message.split('\nCall log')[0]);
  process.exitCode = 1;
} finally {
  await browser.close();
}

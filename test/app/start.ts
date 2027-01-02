/** Starts the real program with a stand-in for OpenRouter. Pictures of it go to $KIT_SHOTS when that is set */
import fs from 'node:fs';
import path from 'node:path';
import {_electron, type ElectronApplication, type Page} from 'playwright-core';
import {claudeServers} from '../../src/main/engine/servers.ts';
import {DEFAULTS, Store} from '../../src/main/store.ts';
import {away, fakeModel, KIT, temporary, type FakeModel} from '../model.ts';

export const root = path.join(import.meta.dirname, '../..');

export interface Started {
  dir: string;
  /** Of a project that is on the list */
  folder: string;
  model: FakeModel;
  app: ElectronApplication;
  page: Page;
  /** With which it runs */
  environment: Record<string, string>;
  /** What went wrong in the window */
  wrong: string[];
  shot: (name: string) => Promise<void>;
  ask: (text: string) => Promise<void>;
  done: () => Promise<unknown>;
  close: () => Promise<void>;
}

/** The windows of several tests lie on each other: those below would be drawn only now and then */
const AWAKE = ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'];

const ready = async (app: ElectronApplication, wrong: string[], sign: string): Promise<Page> => {
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  await page.emulateMedia({colorScheme: null}); // the colors that the program chose, not those of the test
  page.on('pageerror', e => wrong.push(String(e)));
  page.on('console', m => m.type() === 'error' && wrong.push(m.text()));
  await page.waitForSelector(sign, {state: 'visible'});
  return page;
};

/** hasKey: a key was given before. opened: a folder in the folder of the test that Kit is started with. language: of the computer */
export const start = async (hasKey: boolean, opened = '', language = 'th'): Promise<Started> => {
  const dir = temporary('kit-app-');
  if (opened) fs.mkdirSync(path.join(dir, opened));
  const folder = path.join(dir, 'shop');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'cart.php'), '<?php\n$sum = $price;\n');
  const model = await fakeModel(() => [{text: 'ok'}]);
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const store = new Store(path.join(home, 'kit.db'));
  store.saveSettings({models: ['test/model', 'test/other'], model: 'test/model', engine: KIT ? 'kit' : 'claude', mcpOff: Object.keys(claudeServers()), theme: process.env.KIT_DARK ? 'dark' : 'light', mode: DEFAULTS.mode});
  store.saveProject({path: folder, name: 'ร้านค้า', mode: 'default', url: 'http://localhost/shop', added: new Date().toISOString()});
  if (hasKey) store.set('key', 'plain:sk-or-test');
  store.close();
  const environment = {...process.env as Record<string, string>, KIT_HOME: home, KIT_LANG: language, KIT_UPSTREAM: model.url, KIT_OLLAMA: model.url + '/none'};
  const app = await _electron.launch({args: [root, ...(opened ? [path.join(dir, opened)] : []), ...AWAKE], env: environment}).catch(e => {
    model.close(); // or the test would wait for it forever
    throw e;
  });
  const wrong: string[] = [];
  const page = await ready(app, wrong, hasKey ? '#box' : '#welcome form').catch(e => {
    console.error('Kit did not start:', e, wrong);
    app.process().kill();
    model.close();
    throw e;
  });
  return {
    dir, folder, model, app, page, wrong, environment,
    shot: async name => {
      if (process.env.KIT_SHOTS) await page.screenshot({path: path.join(process.env.KIT_SHOTS, name + '.png')}).catch(e => console.error(name, String(e).slice(0, 200))); // only to look at
    },
    ask: async text => {
      await page.fill('#input', text);
      await page.press('#input', 'Enter');
    },
    done: () => page.waitForSelector('.msg.is-bot:last-of-type .acts.is-last', {timeout: 15000}),
    close: async () => {
      // After a test that failed something may still run, and Kit would wait for a person
      await app.evaluate(({dialog}) => {
        dialog.showMessageBoxSync = () => 1;
      }).catch(() => {});
      await app.close();
      model.close();
      away(dir);
    }
  };
};

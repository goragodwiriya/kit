import path from 'node:path';
import {pictures, proxy} from './shared.mjs';

const {KIT_URL, KIT_E2E_DIR} = process.env;
export default {
  testDir: path.resolve(KIT_E2E_DIR || 'e2e'),
  outputDir: pictures('kit-e2e'),
  // Tests find '@playwright/test' here, and not in the project
  tsconfig: path.join(import.meta.dirname, 'tsconfig.json'),
  reporter: [[path.join(import.meta.dirname, 'reporter.mjs')]],
  workers: 2,
  timeout: 30000,
  use: {baseURL: KIT_URL && KIT_URL.replace(/\/?$/, '/'), proxy: proxy(), screenshot: 'on', locale: 'th-TH', viewport: {width: 1280, height: 800}, ignoreHTTPSErrors: true, actionTimeout: 10000}
};

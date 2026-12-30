import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {Store} from '../src/main/store.ts';

test('what was replaced or deleted is gone from the file too', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-store-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const file = path.join(dir, 'kit.db');
  let store = new Store(file);
  store.set('key', 'plain:a-secret-key-of-someone');
  store.close();
  assert.ok(fs.readFileSync(file).includes('a-secret-key'));
  store = new Store(file);
  store.set('key', 'safe:xxxx');
  assert.equal(store.get('key'), 'safe:xxxx');
  store.close();
  assert.deepEqual(fs.readdirSync(dir), ['kit.db']);
  assert.equal(fs.readFileSync(file).includes('a-secret-key'), false);
});

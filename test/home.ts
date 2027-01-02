/** Imported first: a home folder that the test makes up, so that it can put files with passwords there */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after} from 'node:test';
import {away, WINDOWS} from './model.ts';

// Not in /tmp, where commands in the sandbox may write
const home = fs.realpathSync.native(fs.mkdtempSync(path.join(WINDOWS ? os.homedir() : '/var/tmp', 'kit-home-')));
Object.assign(process.env, {HOME: home, USERPROFILE: home});
delete process.env.XDG_CACHE_HOME;
fs.mkdirSync(`${home}/.cache`);
after(() => away(home));

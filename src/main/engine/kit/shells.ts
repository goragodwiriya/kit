/** The shells of this computer, and ending what was started in them */
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync, type ChildProcess} from 'node:child_process';

const WINDOWS = process.platform === 'win32';

/** Git for Windows brings a bash; without it there is only PowerShell */
const bashOfWindows = (): string => [process.env.KIT_BASH, process.env.CLAUDE_CODE_GIT_BASH_PATH, ...['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'].map(name => process.env[name] && path.join(process.env[name]!, name === 'LOCALAPPDATA' ? 'Programs' : '', 'Git/bin/bash.exe'))].find(f => f && fs.existsSync(f)) || '';
/** '' when there is none */
export const BASH = WINDOWS ? bashOfWindows() : ['/bin/bash', '/usr/bin/bash', '/bin/sh'].find(f => fs.existsSync(f))!;

/** With all that it started: it has to lead a group of its own (detached) where there are such */
export const kill = (child: ChildProcess, signal: NodeJS.Signals): void => {
  if (child.pid === undefined) return;
  if (WINDOWS) child.exitCode === null && spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], {windowsHide: true, stdio: 'ignore'});
  else try {
    process.kill(-child.pid, signal);
  } catch {} // it has just ended
};

/** The shells of this computer, and the programs that the engine starts: what still runs when it ends, ends with it */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {spawn, spawnSync, type ChildProcess, type SpawnOptions} from 'node:child_process';
import {slashes} from './rules.ts';

const WINDOWS = process.platform === 'win32';

/** Git for Windows brings a bash; without it there is only PowerShell */
const bashOfWindows = (): string => [process.env.KIT_BASH, process.env.CLAUDE_CODE_GIT_BASH_PATH, ...['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'].map(name => process.env[name] && path.join(process.env[name]!, name === 'LOCALAPPDATA' ? 'Programs' : '', 'Git/bin/bash.exe'))].find(f => f && fs.existsSync(f)) || '';
/** '' when there is none */
export const BASH = WINDOWS ? bashOfWindows() : ['/bin/bash', '/usr/bin/bash', '/bin/sh'].find(f => fs.existsSync(f))!;

const running = new Set<ChildProcess>();
/** On Windows: the note in which a bash says which group it leads */
const leaders = new WeakMap<ChildProcess, string>();
/** For the notes that commands leave for the engine. A command that is stopped may still write one, so they go together */
let notes = '';
/** A file for one of them, as bash writes it */
export const noteFile = (): string => {
  notes ||= fs.mkdtempSync(path.join(WINDOWS ? os.tmpdir() : '/tmp', 'kit-notes-'));
  return slashes(path.join(notes, randomBytes(8).toString('hex')));
};

/** A program that leads a group of its own, where there are such */
export const start = (file: string, args: string[], options: SpawnOptions): ChildProcess => {
  const child = spawn(file, args, {...options, detached: !WINDOWS, windowsHide: true});
  running.add(child);
  for (const over of ['exit', 'error']) child.on(over, () => running.delete(child));
  return child;
};

/** A line in bash */
export const startBash = (line: string, options: SpawnOptions): ChildProcess => {
  if (!WINDOWS) return start(BASH, ['-c', line], options);
  const note = noteFile();
  const child = start(BASH, ['-c', `echo $$ >| "${note}"; ${line}`], options);
  leaders.set(child, note);
  return child;
};

/** The group of a program that start() began; 0 when it is not known, or there is none */
export const leaderOf = (child: ChildProcess): number => {
  if (!WINDOWS) return child.pid || 0;
  try {
    return Number(fs.readFileSync(leaders.get(child) || '', 'utf8')) || 0;
  } catch {
    return 0; // it has not come that far
  }
};
/**
 * For a bash on Windows: prints the ids that Windows has for the programs of a group, but for its leader.
 * Windows loses sight of what bash has started, as the program between them is gone; bash does not
 */
export const membersLine = (leader: string): string => `for d in /proc/[0-9]*; do g=; w=; read -r g < $d/pgid; [ "$g" = ${leader} ] && [ "$d" != /proc/${leader} ] && { read -r w < $d/winpid; echo $w; }; done 2>/dev/null`;
const membersOf = (child: ChildProcess): number[] => {
  const leader = leaderOf(child);
  return leader ? (spawnSync(BASH, ['-c', membersLine(String(leader))], {encoding: 'utf8', windowsHide: true, timeout: 5000}).stdout || '').split(/\s+/).filter(Boolean).map(Number) : [];
};

/** With all that it started. On Windows there is no signal that a program could hear */
export const kill = (child: ChildProcess, signal: NodeJS.Signals): void => {
  if (child.pid === undefined) return;
  if (!WINDOWS) {
    try {
      process.kill(-child.pid, signal);
    } catch {} // it has just ended
    return;
  }
  // Once more for what was started meanwhile
  for (let round = 0; round < 3; round++) {
    const left = [...(!round && child.exitCode === null ? [child.pid] : []), ...membersOf(child)];
    if (!left.length) return;
    spawnSync('taskkill', ['/t', '/f', ...left.flatMap(pid => ['/pid', String(pid)])], {windowsHide: true, stdio: 'ignore'});
  }
};

/** What still runs when the engine ends, and what it left */
export const killAll = (): void => {
  running.forEach(child => kill(child, 'SIGKILL'));
  try {
    if (notes) fs.rmSync(notes, {recursive: true, force: true, maxRetries: 3, retryDelay: 100});
  } catch {} // Windows keeps what a program still holds
};

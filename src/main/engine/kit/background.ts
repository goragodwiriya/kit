/** Programs that a command has left running in the background. Those in the sandbox end with it */
import {execFile, type ChildProcess} from 'node:child_process';
import type {LeftRunning, Program} from '../engine.ts';
import {exists} from '../left.ts';
import {BASH, leaderOf, membersLine} from './shells.ts';

const WINDOWS = process.platform === 'win32';
/** ms that two looks at the same program may differ about when it began, as the clock is set now and then */
const SAME_MS = 5000;

/** What a program prints, also when it says that something went wrong */
const said = (file: string, args: string[]): Promise<string> => new Promise(resolve => {
  const child = execFile(file, args, {encoding: 'utf8', windowsHide: true, timeout: 20_000, maxBuffer: 20_000_000, env: {...process.env, LC_ALL: 'C'}}, (_, out) => resolve(out || ''));
  child.stdin?.end(); // PowerShell would wait for it
});
const numbers = (text: string): number[] => text.split(/\s+/).map(Number).filter(n => n > 0);

/** Programs with these ids, and all of the group. null: the computer did not say */
const look = async (pids: number[], group: number): Promise<(Program & {inGroup: boolean})[] | null> => {
  if (!WINDOWS) {
    const list = await said('ps', ['-eo', 'pid=,pgid=,stat=,lstart=,comm=']);
    return !list ? null : list.split('\n').flatMap(line => {
      const [, pid, leader, state, began, name] = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d+)\s+(.*?)\s*$/.exec(line) || [];
      const inGroup = Number(leader) === group;
      return !pid || state.startsWith('Z') || !(inGroup || pids.includes(Number(pid))) ? [] : [{pid: Number(pid), name, since: Date.parse(began), inGroup}];
    });
  }
  const members = group && BASH ? numbers(await said(BASH, ['-c', membersLine(String(group))])) : [];
  const all = [...new Set([...pids, ...members])];
  if (!all.length) return [];
  // Not Get-Process: for a command out of a module PowerShell may look through all modules of the computer first
  const line = `foreach ($id in ${all.join()}) { try { $p = [Diagnostics.Process]::GetProcessById($id); "$id $([DateTimeOffset]::new($p.StartTime).ToUnixTimeMilliseconds()) $($p.ProcessName)" } catch {} }; 'all'`;
  const list = await said('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', line]);
  return !/^all\s*$/m.test(list) ? null : list.split('\n').flatMap(text => {
    const [, pid, since, name] = /^(\d+) (\d+) (.*?)\s*$/.exec(text) || [];
    return pid ? [{pid: Number(pid), name, since: Number(since), inGroup: members.includes(Number(pid))}] : [];
  });
};

/** What this shell has left, now that it has ended. pids: those that it has told itself, as Windows forgets who started them */
export const leftBy = async (shell: ChildProcess, command: string, pids: number[]): Promise<LeftRunning | null> => {
  const group = leaderOf(shell);
  if (WINDOWS) {
    if (!pids.length) return null;
  } else {
    try {
      process.kill(-group, 0);
    } catch {
      return null;
    }
  }
  const programs = (await look(pids, group) || []).map(({pid, name, since}) => ({pid, name, since}));
  return programs.length ? {command, group, programs} : null;
};

/** Which of them still run, with what they have started since. Ids are given to other programs later, so a group counts only while one of its known programs is in it */
export const still = async ({programs, group}: LeftRunning): Promise<Program[]> => {
  const known = (p: Program): boolean => programs.some(q => q.pid === p.pid && Math.abs(q.since - p.since) < SAME_MS);
  const found = await look(programs.map(p => p.pid), group);
  if (!found) return programs.filter(p => exists(p.pid));
  const ours = found.some(p => p.inGroup && known(p));
  return found.filter(p => known(p) || (ours && p.inGroup)).map(({pid, name, since}) => ({pid, name, since}));
};

/** Ends them, and gives those that did not let it */
export const endLeft = async (left: LeftRunning): Promise<Program[]> => {
  let programs = await still(left);
  for (let round = 0; programs.length && round < 3; round++) {
    if (WINDOWS) await said('taskkill', ['/t', '/f', ...programs.flatMap(p => ['/pid', String(p.pid)])]);
    else for (const {pid} of programs) try {
      process.kill(pid, round ? 'SIGKILL' : 'SIGTERM');
    } catch {} // it has just ended, or belongs to somebody else
    for (let i = 0; i < 20 && programs.length; i++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      if (!programs.some(p => exists(p.pid))) break;
    }
    programs = await still({...left, programs});
  }
  return programs;
};

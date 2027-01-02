/** Bash, and PowerShell on Windows. Where there is a sandbox, commands run in it unless the person lets one out */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import type {ChildProcess, SpawnOptions} from 'node:child_process';
import {rgPath} from '@vscode/ripgrep';
import {z} from 'zod';
import type {Job} from '../../engine.ts';
import {within} from '../../projects.ts';
import {leftBy} from '../background.ts';
import {onlyLooks, ruleForCommand} from '../rules.ts';
import {BASH, kill, membersLine, noteFile, start, startBash} from '../shells.ts';
import {short} from './files.ts';
import {define, type Place, type Tool} from './tool.ts';

const WINDOWS = process.platform === 'win32';
const MAX_TEXT = 30000;
const MAX_KEPT = 20_000_000;
const USUAL_MS = 120_000;
const LONGEST_MS = 600_000;
/** Long outputs go here whole. The AI may read it without asking */
export const OUTPUTS = path.join(WINDOWS ? fs.realpathSync.native(os.tmpdir()) : '/tmp', 'kit-output');
const outputFile = (): string => {
  fs.mkdirSync(OUTPUTS, {recursive: true, mode: 0o700});
  return path.join(OUTPUTS, `${randomBytes(6).toString('hex')}.txt`);
};

// ---- The sandbox ----------------------------------------------------------------
type Sandbox = typeof import('@anthropic-ai/sandbox-runtime')['SandboxManager'];

/** One for each process: this is why every answer has a process of its own */
export class Cage {
  private readonly rules: NonNullable<Job['sandbox']>;
  private readonly folder: string;
  private readonly ask: (host: string) => Promise<boolean>;
  private ready: Promise<Sandbox> | null = null;
  /** Hosts that were asked about, so that one command with many requests asks once */
  private readonly asked = new Map<string, Promise<boolean>>();
  /** While the person is asked, no time of a command runs out */
  waits = 0;

  /** ask: whether commands may reach a website that is not in the rules */
  constructor(rules: NonNullable<Job['sandbox']>, folder: string, ask: (host: string) => Promise<boolean>) {
    this.rules = rules;
    this.folder = folder;
    this.ask = ask;
  }

  private config(edits: boolean) {
    const {hosts, write, closed, keep} = this.rules;
    return {
      network: {allowedDomains: hosts, deniedDomains: []},
      // What is in .claude runs outside of the sandbox, or says what may: a command must not write itself out of it
      filesystem: {denyRead: closed, allowRead: [], allowWrite: [...(edits ? [this.folder] : []), ...write], denyWrite: edits ? [path.join(this.folder, '.claude'), ...keep] : [this.folder]},
      ripgrep: {command: rgPath} // it looks for more files of this kind in the folder
    };
  }

  /** @throws when it does not start: the command then does not run at all */
  private start(): Promise<Sandbox> {
    return this.ready ||= (async () => {
      process.env.CLAUDE_CODE_TMPDIR = '/tmp'; // it asks this for the folder of temporary files
      const {SandboxManager} = await import('@anthropic-ai/sandbox-runtime');
      await SandboxManager.initialize(this.config(true), async ({host}) => {
        const answer = this.asked.get(host) || (async () => {
          this.waits++;
          try {
            return await this.ask(host);
          } finally {
            this.waits--;
          }
        })();
        this.asked.set(host, answer);
        const may = await answer;
        if (!may) setTimeout(() => this.asked.delete(host), 5000); // the next command may ask again
        return may;
      });
      return SandboxManager;
    })();
  }

  /** The command that runs this one inside. edits: it may change the project */
  async wrap(command: string, edits: boolean, signal: AbortSignal): Promise<string> {
    const manager = await this.start();
    return manager.wrapWithSandbox(command, '/bin/bash', this.config(edits), signal, {commandId: randomBytes(18).toString('base64url'), commandText: command.slice(0, 200)});
  }

  /** Only for what runs in it */
  get env(): Record<string, string> {
    return this.rules.env;
  }

  async tidy(): Promise<void> {
    (await this.ready)?.cleanupAfterCommand();
  }

  async end(): Promise<void> {
    await (await this.ready?.catch(() => null))?.reset();
  }
}

// ---- Running ----------------------------------------------------------------------
/** What a file holds, as far as it is kept */
const startOf = (name: string): string => {
  const file = fs.openSync(name, 'r');
  try {
    const all = Buffer.alloc(Math.min(fs.fstatSync(file).size, MAX_KEPT));
    return all.subarray(0, fs.readSync(file, all, 0, all.length, 0)).toString();
  } finally {
    fs.closeSync(file);
  }
};
/** A single & that puts something into the background */
const BEHIND = /(^|[^&>|<\\])&(?![&>\d])/m;

interface Ran {
  out: string;
  code: number | null;
  /** Its time was over */
  late: boolean;
}
/** into: a file for what it prints. What goes on in the background could not print any more when the engine, which listens, has ended */
const run = (begin: (options: SpawnOptions) => ChildProcess, o: {cwd: string; env: Place['env']; ms: number; signal: AbortSignal; waits: () => boolean; into: string}): Promise<Ran> => new Promise((resolve, reject) => {
  const file = o.into ? fs.openSync(o.into, 'w', 0o600) : null;
  const child = begin({cwd: o.cwd, env: o.env as NodeJS.ProcessEnv, stdio: ['ignore', file ?? 'pipe', file ?? 'pipe']});
  if (file !== null) fs.closeSync(file); // the command has its own
  const chunks: Buffer[] = [];
  let size = 0;
  const hear = (data: Buffer): void => {
    size += data.length;
    if (size < MAX_KEPT) chunks.push(data);
  };
  child.stdout?.on('data', hear);
  child.stderr?.on('data', hear);
  let done = false;
  let late = false;
  let left = o.ms;
  const clock = setInterval(() => {
    if (!o.waits()) left -= 250;
    if (left > 0 || late) return;
    late = true;
    stop();
  }, 250);
  let stopped = false;
  const stop = (): void => {
    stopped = true;
    kill(child, 'SIGTERM');
    setTimeout(() => done || kill(child, 'SIGKILL'), 2000).unref();
  };
  const end = (): void => {
    clearInterval(clock);
    o.signal.removeEventListener('abort', stop);
  };
  if (o.signal.aborted) stop();
  o.signal.addEventListener('abort', stop, {once: true});
  const finish = (code: number | null): void => {
    if (done) return;
    done = true;
    end();
    if (stopped) kill(child, 'SIGKILL'); // what it started may not have listened
    resolve({out: o.into ? startOf(o.into) : Buffer.concat(chunks).toString(), code, late});
  };
  child.on('error', e => {
    end();
    reject(e);
  });
  if (!o.into) child.on('close', finish);
  // A program that it left running in the background keeps the output open, and may still have something to say
  child.on('exit', code => setTimeout(() => finish(code), 300));
});

/** Runs something of Kit itself that only looks, in the sandbox where there is one. Gives what it prints, '' when it fails */
export const looked = async (line: string, cage: Cage | null, {folder: cwd, env}: Pick<Place, 'folder' | 'env'>, signal: AbortSignal): Promise<string> => {
  try {
    const held = cage ? await cage.wrap(line, false, signal) : line;
    return (await run(options => startBash(held, options), {cwd, env, ms: 5000, signal, waits: () => false, into: ''})).out;
  } catch {
    return '';
  } finally {
    await cage?.tidy().catch(() => {});
  }
};

/** cage: null where there is no sandbox */
export const shellTools = (place: Place, cage: Cage | null): Tool[] => {
  const perform = async (tool: 'Bash' | 'PowerShell', {command, timeout, dangerouslyDisableSandbox: outside}: {command: string; timeout?: number; dangerouslyDisableSandbox?: boolean}, signal: AbortSignal) => {
    const {session, folder} = place;
    const cwd = session.state.cwd && fs.existsSync(session.state.cwd) ? session.state.cwd : folder;
    const inside = tool === 'Bash' && cage && !outside ? cage : null;
    // Where the next command starts
    const left = noteFile();
    const ms = Math.min(timeout || USUAL_MS, LONGEST_MS);
    let ran: Ran;
    let shell: ChildProcess;
    const into = tool === 'Bash' && !inside && BEHIND.test(command) ? outputFile() : '';
    try {
      const o = {cwd, env: inside ? {...place.env, ...inside.env} : place.env, ms, signal, waits: () => !!cage?.waits, into};
      if (tool === 'PowerShell') {
        const note = `'${left.replaceAll("'", "''")}'`;
        // What it starts for itself goes on without it
        const began = /\b(start|saps)/i.test(command) ? ` + @(([wmisearcher]"select ProcessId from Win32_Process where ParentProcessId=$PID and Name<>'conhost.exe'").Get() | ForEach-Object { $_.ProcessId })` : '';
        // Nothing of Kit's own needs a module, and those that nearly every command needs are named: to find one, PowerShell may look through all modules of the computer
        const line = `$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; Import-Module "$PSHOME\\Modules\\Microsoft.PowerShell.Management", "$PSHOME\\Modules\\Microsoft.PowerShell.Utility" -ErrorAction SilentlyContinue; try {
${command}
} finally { [IO.File]::WriteAllLines(${note}, [string[]](@($PWD.ProviderPath)${began})) }; exit $LASTEXITCODE`;
        // Not as -EncodedCommand: what goes wrong would be told as XML
        ran = await run(options => (shell = start('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', line], options)), o);
      } else {
        // The command stays as it is, so that its own line numbers and quotes are right in what it says
        const line = `exec 2>&1\ntrap '${WINDOWS ? `{ set +eu; pwd -P; ${membersLine('$$')}; }` : 'pwd -P'} >| "${left}"' EXIT\n${command}`;
        const held = inside ? await inside.wrap(line, place.mode() === 'acceptEdits', signal) : line;
        ran = await run(options => (shell = startBash(held, options)), o);
      }
    } finally {
      await inside?.tidy();
    }
    const {out, code, late} = ran;
    let moved = '';
    let pids: number[] = [];
    try {
      const note = fs.readFileSync(left, 'utf8').replace(/^\uFEFF/, '').trim();
      fs.rmSync(left, {force: true});
      const now = WINDOWS ? note.split(/\r?\n/)[0] : note;
      if (WINDOWS) pids = note.split(/\r?\n/).slice(1).map(Number).filter(n => n > 0);
      const place = WINDOWS ? path.resolve(now.replace(/^\/([a-z])(?=\/)/i, '$1:')) : now;
      const stays = within(fs.realpathSync.native(folder), place);
      if (stays && place !== cwd) session.note({cwd: place === fs.realpathSync.native(folder) ? '' : place});
      if (!stays) moved = `\n[Commands start in ${cwd} again.]`;
    } catch {}
    let whole = '';
    const text = out.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, '').replace(/^.*\r(?!\n)/gm, '').replace(/\s+$/, '');
    if (text.length > MAX_TEXT) {
      whole = outputFile();
      fs.writeFileSync(whole, text, {mode: 0o600});
    }
    const said = short(text, MAX_TEXT, whole);
    const running = inside || signal.aborted || late ? null : await leftBy(shell!, command, pids);
    if (running) place.left(running);
    else if (into) try {
      fs.rmSync(into, {force: true, maxRetries: 3, retryDelay: 100});
    } catch {} // Windows keeps what a program still holds
    if (signal.aborted) return {content: `${said}\n[The user stopped it.]`.trim(), failed: true};
    if (late) return {content: `${said}\n[Stopped after ${ms / 1000} seconds. Give a longer timeout, up to ${LONGEST_MS}, when it really needs more.]`.trim(), failed: true};
    const still = running ? `\n[Still running in the background: ${running.programs.map(p => `${p.name} (${p.pid})`).join(', ')}.${into ? ` What it prints goes to ${into}.` : ''} The user sees this, and can end it.]` : '';
    return {content: (said || (code ? '' : '(no output)')) + (code ? `${said ? '\n' : ''}[Exit code ${code}]` : '') + still + moved, failed: !!code};
  };
  const shape = {
    command: z.string().min(1),
    description: z.string().optional().describe('What it does, in a few words in the language of the user, who sees this'),
    timeout: z.number().min(1).optional().describe(`Milliseconds until it is stopped; ${USUAL_MS} when left out, at most ${LONGEST_MS}`)
  };
  const make = (tool: 'Bash' | 'PowerShell', description: string): Tool => define(tool, description, {...shape, ...(cage && tool === 'Bash' ? {dangerouslyDisableSandbox: z.boolean().optional().describe('Run it outside of the sandbox, with all rights of the user, who is asked before')} : {})}, {
    permit: input => (!cage && tool === 'Bash' && onlyLooks(input.command, place.folder, place.session.state.cwd || place.folder) ? 'yes' : 'ask'),
    always: input => ruleForCommand(tool, input.command, place.folder),
    run: (input, {signal}) => perform(tool, input as Parameters<typeof perform>[1], signal)
  });
  const how = 'Gives what it prints, and its exit code when that is not 0. The next command starts in the folder where this one ended; variables are not kept. Nobody can type into it: use the flags that make a program ask nothing. Put paths with blanks in quotes. To read, search and change files use the tools for that, not cat, grep, find or sed.';
  const background = `What you start in the background with & ${cage ? 'ends with the command. Outside of the sandbox it ' : ''}goes on running, and the user sees that: end it yourself when only you needed it.`;
  return [
    ...(BASH ? [make('Bash', `Runs a command in bash. ${how} ${background}`)] : []),
    ...(WINDOWS ? [make('PowerShell', `Runs a command in Windows PowerShell. ${how} What you start with Start-Process goes on running, and the user sees that: end it yourself when only you needed it.`)] : [])
  ];
};

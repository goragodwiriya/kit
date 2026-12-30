/**
 * The sandbox that commands run in (bubblewrap, started by Claude Code). They
 * read this computer, but change only the folder of the project and /tmp, and
 * reach only the websites listed here. What stays inside needs no approval;
 * what the person approves runs outside of it, with all rights of the person.
 *
 * It keeps mistakes small, it does not hold a program that wants to get out: a
 * website of this computer runs what is written into its folder.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import type {Settings} from '@anthropic-ai/claude-agent-sdk';
import type {Mode} from '../../shared/types.ts';
import {PRIVATE_FILES} from './parts.ts';
import {within} from './projects.ts';

/** Websites of this computer, and where packages and web libraries come from; no place that takes uploads */
const HOSTS = ['localhost', '127.0.0.1', '*.test', 'registry.npmjs.org', 'packagist.org', 'repo.packagist.org', 'codeload.github.com',
  'raw.githubusercontent.com', 'cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'unpkg.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];
const SECRETS = ['settings/database.php', 'settings/config.php', '.env', '.vscode/sftp.json'];
/** What the sandbox puts into the folder while a command runs, so that nobody writes them; git add would stumble over them */
const GHOSTS = ['.bash_profile', '.bashrc', '.claude', '.gitconfig', '.gitmodules', '.idea', '.mcp.json', '.profile', '.ripgreprc', '.vscode', '.zprofile', '.zshrc',
  ...['.cc-writes', 'agents', 'commands', 'hooks', 'launch.json', 'loop.md', 'output-styles', 'routines', 'scheduled_tasks.json', 'settings.local.json', 'skills', 'workflows'].map(name => '.claude/' + name)];

/** Whether commands can run in it here. Without it every command is asked about */
export function sandboxWorks(): boolean {
  if (process.platform !== 'linux') return false;
  try {
    execFileSync('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-net', '--unshare-pid', 'true'], {stdio: 'ignore', timeout: 5000});
    execFileSync('socat', ['-V'], {stdio: 'ignore', timeout: 5000});
    return true;
  } catch {
    return false;
  }
}

const folders = (where: string): string[] => {
  try {
    return fs.readdirSync(where, {withFileTypes: true}).filter(f => f.isDirectory() && f.name !== 'node_modules' && f.name !== '.git').map(f => path.join(where, f.name));
  } catch {
    return [];
  }
};

/** Passwords of the projects beside this one: a script finds them without naming them */
function secretsOfOthers(folder: string): string[] {
  const root = path.dirname(folder);
  return folders(root).filter(p => !within(folder, p) && !within(p, folder))
    .flatMap(p => [p, ...folders(p)]).flatMap(p => SECRETS.map(s => path.join(p, s))).filter(f => fs.existsSync(f));
}

/** sandbox in the settings of Claude Code. closed: more files that no command may read; hosts: more websites it may reach */
export function sandboxSettings(folder: string, closed: string[], hosts: string[] = []): Settings['sandbox'] {
  const own = (p: string): string => path.join(os.homedir(), p);
  return {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    network: {allowedDomains: [...HOSTS, ...hosts]},
    filesystem: {
      allowWrite: ['/tmp', ...['.npm', '.cache'].map(own).filter(p => fs.existsSync(p))],
      denyRead: [...PRIVATE_FILES.map(f => own(f.replace(/^~\/|\/\*\*$/g, ''))).filter(p => fs.existsSync(p)), ...secretsOfOthers(folder), ...closed]
    }
  };
}

/** Only a chat that may edit without asking may change the project with a command */
export const sandboxOf = (mode: Mode, folder: string): Settings => ({sandbox: {filesystem: {denyWrite: mode === 'acceptEdits' ? [] : [folder]}}});

/** Whether settings in the folder let commands run outside of the sandbox without saying so */
export const leavesSandbox = (folder: string): boolean => ['settings.json', 'settings.local.json'].some(name => {
  try {
    return fs.readFileSync(path.join(folder, '.claude', name), 'utf8').includes('"excludedCommands"');
  } catch {
    return false;
  }
});

/** Environment that keeps the files of the sandbox out of git, beside what the person has git ignore */
export function gitEnvironment(home: string, folder: string): Record<string, string> {
  let ignored = path.join(os.homedir(), '.config/git/ignore');
  try {
    ignored = execFileSync('git', ['config', '--global', '--type=path', '--get', 'core.excludesFile'], {encoding: 'utf8', timeout: 5000}).trim() || ignored;
  } catch {}
  const lines = [fs.existsSync(ignored) ? fs.readFileSync(ignored, 'utf8') : '', ...GHOSTS.filter(name => !fs.existsSync(path.join(folder, name))).map(name => '/' + name)];
  const file = path.join(home, 'ignore', createHash('sha256').update(folder).digest('hex').slice(0, 16));
  fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return {GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.excludesFile', GIT_CONFIG_VALUE_0: file};
}

/** Empty folders that Claude Code leaves in a project where commands have run */
export function sweep(folder: string): void {
  for (const name of ['.claude/.cc-writes', '.claude', '.git/glab-cli', '.git/NOTES_MERGE_WORKTREE']) {
    try {
      fs.rmdirSync(path.join(folder, name));
    } catch {}
  }
}

/**
 * localhost is the sandbox itself: a server that the command starts. An address
 * without a port means the web server of this computer, which is reached
 * through the proxy of the sandbox. Returns the command to run instead.
 */
export function reachLocalhost(command: string): string | null {
  return /\bhttps?:\/\/(localhost|127\.0\.0\.1)(?![\w.:-])/.test(command) && !/\b(localhost|127\.0\.0\.1):\d/.test(command)
    ? 'unset no_proxy NO_PROXY; ' + command : null;
}

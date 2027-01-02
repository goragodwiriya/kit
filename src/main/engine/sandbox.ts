/**
 * The sandbox that commands run in (bubblewrap, started by the engine). They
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
import {PRIVATE_FILES} from './parts.ts';
import {within} from './projects.ts';

/** Websites of this computer, and where packages and web libraries come from; no place that takes uploads */
const HOSTS = ['localhost', '127.0.0.1', '*.test', 'registry.npmjs.org', 'packagist.org', 'repo.packagist.org', 'codeload.github.com',
  'raw.githubusercontent.com', 'cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'unpkg.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];
const SECRETS = ['settings/database.php', 'settings/config.php', 'application/config/database.php', 'wp-config.php', '.env', '.npmrc', 'auth.json', '.htpasswd', '.vscode/sftp.json', 'sftp-config.json'];
const KEYS = /\.(key|pem|ppk|p12|pfx|jks|keystore|kdbx)$|^id_(rsa|ecdsa|ed25519)$|^\.env\.(?!example$)/i;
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

const inside = (where: string): fs.Dirent[] => {
  try {
    return fs.readdirSync(where, {withFileTypes: true});
  } catch {
    return [];
  }
};
const folders = (where: string): string[] => inside(where).filter(f => f.isDirectory() && f.name !== 'node_modules' && f.name !== '.git').map(f => path.join(where, f.name));

/** Passwords of the projects beside this one: a script finds them without naming them */
function secretsOfOthers(folder: string): string[] {
  const root = path.dirname(folder);
  return folders(root).filter(p => !within(folder, p) && !within(p, folder))
    .flatMap(p => [p, ...folders(p)]).flatMap(at => {
      // Looking for each of them by its name takes twice as long
      const all = inside(at);
      const there = new Set(all.map(f => f.name));
      return [...all.filter(f => f.isFile() && KEYS.test(f.name)).map(f => path.join(at, f.name)), ...SECRETS.filter(s => there.has(s.split('/')[0])).map(s => path.join(at, s)).filter(f => fs.existsSync(f))];
    });
}

/**
 * Where commands in the sandbox keep what they download. Not in the folders of the person: npx and others
 * start programs from there, so what a command leaves there would later run outside of the sandbox.
 */
function store(): {folder: string; env: Record<string, string>} {
  const cache = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  const folder = path.join(cache, 'kit-sandbox');
  fs.mkdirSync(path.join(folder, 'npm'), {recursive: true, mode: 0o700});
  // These only have to be read, and are large. The browser of kit-look may come later
  const there = Object.entries({PLAYWRIGHT_BROWSERS_PATH: 'ms-playwright', CYPRESS_CACHE_FOLDER: 'Cypress', HF_HOME: 'huggingface'}).filter(([name, at]) => name.startsWith('PLAYWRIGHT') || fs.existsSync(path.join(cache, at)));
  return {folder, env: {npm_config_cache: path.join(folder, 'npm'), XDG_CACHE_HOME: folder, ...Object.fromEntries(there.map(([name, at]) => [name, process.env[name] || path.join(cache, at)]))}};
}

export interface SandboxRules {
  /** Websites that commands reach without asking */
  hosts: string[];
  /** Folders that they change, beside that of the project when the mode lets them */
  write: string[];
  /** Files and folders that they cannot read */
  closed: string[];
  /** Files that they cannot change, also when they are not there */
  keep: string[];
  /** For them only */
  env: Record<string, string>;
}

/** closed: more files that no command may read; hosts: more websites it may reach; scripts: of hooks, which run outside */
export function sandboxRules(folder: string, closed: string[], hosts: string[] = [], scripts: string[] = []): SandboxRules {
  const own = (p: string): string => path.join(os.homedir(), p);
  const git = path.join(folder, '.git');
  const {folder: kept, env} = store();
  return {
    hosts: [...HOSTS, ...hosts],
    write: ['/tmp', kept],
    env,
    // The settings of a repository name programs that git runs, also when only Kit or the person looks at it. Those of one that is there are kept by the sandbox itself
    keep: [...scripts, ...(fs.existsSync(git) ? [] : [git])],
    closed: [...PRIVATE_FILES.map(f => own(f.replace(/^~\/|\/\*\*$/g, ''))).filter(p => fs.existsSync(p)), ...secretsOfOthers(folder), ...closed]
  };
}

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

/** What the sandbox leaves in a project where commands have run: empty folders, and an empty file in the place of a repository */
export function sweep(folder: string): void {
  const git = path.join(folder, '.git');
  if (fs.statSync(git, {throwIfNoEntry: false})?.isFile() && !fs.statSync(git).size) fs.rmSync(git, {force: true});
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

/**
 * How the window shows what the engine does: one part per text and per tool.
 * Every part is small enough to be stored with the chat.
 */
import fs from 'node:fs';
import path from 'node:path';
import type {structuredPatch as StructuredPatch} from 'diff';
import type {Part, PartKind, Question} from '../../shared/types.ts';
import type {Result} from './engine.ts';
import {OWN} from './servers.ts';

export type Input = Record<string, any>;
export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

export const MAX_OUTPUT = 4000;
export const MAX_DIFF = 400;
const MAX_ABOUT = 300;
const MAX_COMMAND = 4000;

/** Files that hold passwords and keys, wherever they are, and as they appear in a command */
export const SECRET_FILES = ['**/settings/database.php', '**/settings/config.php', '**/application/config/database.php', '**/wp-config.php', '**/.env', '**/.env.*', '**/.vscode/sftp.json', '**/sftp-config.json', '**/.ftpconfig', '**/.htpasswd', '**/.netrc', '**/.claude/.credentials.json',
  '**/id_rsa', '**/id_ecdsa', '**/id_ed25519', ...['key', 'pem', 'ppk', 'p12', 'pfx', 'jks', 'keystore', 'kdbx'].map(type => `**/*.${type}`)];
/** Logins and keys of the person's own programs, out of reach as well */
export const PRIVATE_FILES = ['~/.ssh/**', '~/.gnupg/**', '~/.pgpass', '~/.my.cnf', '~/.claude.json', '~/.claude/.credentials.json', '~/.git-credentials', '~/.aws/**', '~/.docker/config.json',
  '~/.npmrc', '~/.yarnrc', '~/.yarnrc.yml', '~/.netrc', '~/_netrc', '~/.pypirc', '~/.composer/auth.json', '~/.cargo/credentials', '~/.cargo/credentials.toml', '~/.gem/credentials', '~/.m2/settings.xml', '~/.gradle/gradle.properties',
  '~/.kube/**', '~/.azure/**', '~/.terraform.d/credentials.tfrc.json', '~/.vault-token', '~/.s3cfg', '~/.boto', '~/.password-store/**', '~/.bash_history', '~/.zsh_history', '~/.mysql_history', '~/.psql_history', '~/.python_history', '~/.node_repl_history',
  '~/.codex/auth.json', '~/.gemini/oauth_creds.json', '~/.mozilla/**', '~/.thunderbird/**', '~/snap/firefox/**', '~/snap/chromium/**', '~/snap/thunderbird/**', '~/.local/share/keyrings/**', '~/.local/share/kwalletd/**', '~/.local/share/opencode/auth.json',
  ...['gh', 'glab-cli', 'hub', 'gcloud', 'doctl', 'rclone', 'filezilla', 'lftp', 'google-chrome', 'google-chrome-beta', 'chromium', 'BraveSoftware', 'vivaldi', 'opera', 'microsoft-edge', 'Claude', 'Slack', 'discord', 'Signal', 'Bitwarden'].map(f => `~/.config/${f}/**`), '~/.config/composer/auth.json',
  ...['Code', 'Code - Insiders', 'VSCodium', 'Cursor'].map(f => `~/.config/${f}/User/globalStorage/**`),
  ...['org.mozilla.firefox', 'org.mozilla.Thunderbird', 'com.google.Chrome', 'org.chromium.Chromium', 'com.brave.Browser', 'org.filezillaproject.Filezilla'].map(f => `~/.var/app/${f}/**`),
  ...(process.platform !== 'win32' ? [] : ['Local/Google/Chrome', 'Local/Chromium', 'Local/BraveSoftware', 'Local/Vivaldi', 'Local/Microsoft/Edge', 'Local/Microsoft/Credentials', 'Roaming/Microsoft/Credentials', 'Roaming/Microsoft/Protect', 'Roaming/Microsoft/Windows/PowerShell/PSReadLine', 'Roaming/Mozilla', 'Roaming/Thunderbird', 'Roaming/Opera Software',
    'Roaming/gnupg', 'Roaming/GitHub CLI', 'Roaming/FileZilla', 'Roaming/gcloud', 'Roaming/rclone', 'Roaming/Composer/auth.json', 'Roaming/Claude', 'Roaming/Slack', 'Roaming/discord', 'Roaming/Code/User/globalStorage', 'Roaming/Cursor/User/globalStorage'].map(f => `~/AppData/${f}/**`))];
const SECRET_IN_COMMAND = /settings[\\/](database|config)\.php|settings\/\S*[*?[]|\bcd\s+\S*settings\b|(^|[\s/'"=<])\.env(\.|\b)|sftp(-config)?\.json|\.credentials\.json|\.claude\.json|\.ssh\b|\.pgpass|\.my\.cnf|wp-config\.php|\.ftpconfig|\.htpasswd|\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.gnupg|\.aws\b|\.kube\b|\.azure\b|\.docker[\\/]config|\.vault-token|rclone\.conf|composer[\\/]auth\.json|\.(bash|zsh|mysql|psql)_history|\bid_(rsa|ecdsa|ed25519)\b|[\w-]\.(pem|ppk|p12|pfx|jks|keystore|kdbx)\b/;

/** Work that is lost for good, or leaves this computer: asked about also where commands need no approval */
const LOSES = [
  /\bgit(\s+-[cC]\s+\S+|\s+--?[\w-]+(=\S+)?)*\s+(push|clean|rebase|restore|filter-branch|reset\b[^|;&\n]*--(hard|merge|keep)|checkout\b[^|;&\n]*\s(--|-f|--force|\.)(\s|$)|switch\b[^|;&\n]*\s(-f|--force|--discard-changes)\b|branch\b[^|;&\n]*\s(-D|--delete)\b|stash\s+(drop|clear))/,
  /\bfind\b[^;&\n]*\s-(delete\b|exec(dir)?\s+rm\b)/,
  /\bxargs\b[^;&|\n]*\brm\b/,
  /\b(remove-item|ri|rmdir|rd|del|erase)\b[^|;&\n]*\s[-/](r|s)/i // PowerShell and cmd
];
const REMOVES_FOLDER = /\brm\s+([^|;&\n]*\s)?(-\w*[rR]\w*|--recursive)(?=\s|$)[^|;&\n]*/g;
const onlyTemporary = (rm: string): boolean => {
  const what = rm.split(/\s+/).slice(1).filter(word => word && !/^(-|\d?>)/.test(word));
  return what.length > 0 && what.every(word => /^["']?\/tmp\/[^"'/]/.test(word) && !word.includes('..'));
};
export const loses = (command: string): boolean => LOSES.some(way => way.test(command)) || (command.match(REMOVES_FOLDER) || []).some(rm => !onlyTemporary(rm));

/** Every way to remove something, also a single file, which is not asked about as a rule */
export const removes = (command: string): boolean => /\b(rm|rmdir|unlink|shred|truncate|trash(-put)?|mv|del|erase|rd|ri|remove-item|move-item|rmtree|rmSync|unlinkSync|os\.remove|fs\.rm)\b|\s-delete\b|\bgit\b[^|;&\n]*\sclean\b/i.test(command);

const RECURSIVE_SEARCH = /\bgrep\b[^|;&]*\s(-[a-zA-Z]*[rR]|--recursive|--dereference-recursive)|(^|[|;&\s])rg\s/;

/**
 * Many commands run without asking. This keeps such a command from printing
 * passwords and from destroying work by accident; it cannot stop one that
 * hides what it does.
 */
export function guard(given: unknown): {decision: 'ask' | 'deny'; reason: string} | null {
  const command = String(given);
  if (SECRET_IN_COMMAND.test(command)) {
    return {decision: 'ask', reason: 'This command names a file that holds passwords'};
  }
  if (loses(command)) {
    return {decision: 'ask', reason: 'This cannot be taken back'};
  }
  return RECURSIVE_SEARCH.test(command)
    ? {decision: 'deny', reason: 'Search folders with the Grep tool: it leaves out the files that hold passwords. Nothing of this command was run.'} : null;
}

/** Letters that nobody sees, or that turn the order of others around: what the person reads before they allow it has to be what runs */
export const visible = (s: string): string => s.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu, c => `<U+${c.codePointAt(0)!.toString(16).toUpperCase()}>`);

const text = (value: unknown, max: number): string => {
  const s = typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value);
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
};

/** The start and the end of a long output */
export function clip(value: unknown, max = MAX_OUTPUT): string {
  const s = String(value ?? '');
  if (s.length <= max) return s;
  const half = Math.floor(max / 2);
  return s.slice(0, half) + `\n… (${s.length - 2 * half}) …\n` + s.slice(-half);
}

/** Lines of a unified diff, cut to MAX_DIFF */
export function patchLines(hunks: Hunk[] = []): string[] {
  const lines: string[] = [];
  for (const h of hunks) {
    lines.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`, ...h.lines.filter(l => !l.startsWith('\\')));
  }
  const cut = lines.length - MAX_DIFF;
  return (cut > 0 ? [...lines.slice(0, MAX_DIFF), `… (${cut}) …`] : lines).map(l => text(l, 500));
}

const readFile = (file: string): string | null => {
  try {
    return fs.statSync(file).size > 2_000_000 ? null : fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

/** What an edit is going to change, before it is made */
export function plannedDiff(tool: string, input: Input, structuredPatch: typeof StructuredPatch): string[] {
  if (tool === 'NotebookEdit') {
    return patchLines([{oldStart: 1, oldLines: 0, newStart: 1, newLines: 0, lines: String(input.new_source ?? '').split('\n').map(l => '+' + l)}]);
  }
  const old = readFile(input.file_path);
  let after = String(input.content ?? '');
  if (old === null) return [];
  if (tool === 'Edit') {
    const from = String(input.old_string ?? '');
    const to = String(input.new_string ?? '');
    // Without a match the engine will refuse the edit itself
    after = from === '' ? to : input.replace_all ? old.split(from).join(to) : old.replace(from, () => to);
  }
  return patchLines(structuredPatch('a', 'b', old, after, '', '', {context: 3}).hunks);
}

/** What the window calls Kit's own tools */
export const OWN_NAMES: Record<string, string> = {web_search: 'WebSearch', read_document: 'Read', stock_pictures: 'StockPictures', create_picture: 'CreatePicture', skill: 'Skill'};
/** PowerShell: on Windows without Git Bash */
export const SHELLS = new Set(['Bash', 'PowerShell']);
const LOOK = new Set(['Read', 'Grep', 'Glob', 'LS', 'WebFetch', 'ToolSearch']);
const EDIT = new Set(['Edit', 'Write', 'NotebookEdit']);

export function describe(tool: string, given: unknown, cwd: string): Part & {kind: PartKind; about: string; tool: string} {
  const input: Input = given && typeof given === 'object' ? given : {};
  const file = (f: unknown): string => {
    const p = String(f ?? '');
    const inside = path.relative(cwd, p);
    return inside && !inside.startsWith('..') && !path.isAbsolute(inside) ? inside : p;
  };
  const part: ReturnType<typeof describe> = {type: 'tool', tool, kind: LOOK.has(tool) ? 'look' : EDIT.has(tool) ? 'edit' : 'other', about: ''};
  const whole = input.file_path ?? input.notebook_path;
  if (whole) part.file = text(whole, 1000);
  if (SHELLS.has(tool)) {
    part.kind = 'run';
    part.about = text(input.description || input.command, MAX_ABOUT);
    part.command = visible(text(input.command, MAX_COMMAND));
  } else if (EDIT.has(tool)) {
    part.about = text(file(input.file_path ?? input.notebook_path), MAX_ABOUT);
  } else if (tool === 'Read') {
    part.about = text(file(input.file_path) + (input.offset ? `:${input.offset}` : ''), MAX_ABOUT);
  } else if (tool === 'Grep' || tool === 'Glob') {
    part.about = text([input.pattern, input.path && file(input.path)].filter(Boolean).join('  '), MAX_ABOUT);
  } else if (tool === 'SandboxNetworkAccess') {
    part.kind = 'site';
    part.tool = '';
    part.about = text(input.host, MAX_ABOUT);
  } else if (tool === 'AskUserQuestion') {
    part.kind = 'question';
    part.about = text((input.questions || []).map((q: Question) => q.question).join(' / '), MAX_ABOUT);
  } else if (tool === 'ExitPlanMode') {
    part.kind = 'plan';
    part.plan = clip(input.plan, 20000);
  } else {
    const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
    if (mcp) {
      part.tool = mcp[1] !== OWN ? `${mcp[1]} ${mcp[2]}` : OWN_NAMES[mcp[2]];
      part.kind = part.tool === OWN_NAMES.create_picture ? 'other' : 'look';
    }
    part.about = mcp?.[1] === OWN && input.file_path ? text(file(input.file_path) + (input.pages ? `:${input.pages}` : ''), MAX_ABOUT) : text(input.description ?? input.url ?? input.prompt ?? (input.query || input.category) ?? input.skill
      ?? Object.values(input).filter(v => ['string', 'number'].includes(typeof v)).join(' '), MAX_ABOUT);
  }
  return part;
}

/** Put the result of a tool into its part */
export function finishPart(part: Part, result: Result): void {
  part.state = result.failed ? (['denied', 'stopped'].includes(part.state!) ? part.state : 'error') : 'ok';
  if (part.state === 'error') {
    part.out = clip(result.output);
  } else if (part.state === 'ok' && part.kind === 'edit') {
    const lines = patchLines(result.hunks);
    const {written} = result;
    part.diff = lines.length ? lines : written !== undefined
      ? patchLines([{oldStart: 0, oldLines: 0, newStart: 1, newLines: written.split('\n').length, lines: written.replace(/\n$/, '').split('\n').map(l => '+' + l)}])
      : part.diff;
    part.isNew = result.created || undefined;
  } else if (part.state === 'ok' && part.kind === 'run') {
    part.out = clip(result.output);
  } else if (part.state === 'ok' && part.kind === 'question') {
    part.answers = Object.entries(result.answers || {}).map(([q, a]) => [text(q, MAX_ABOUT), text(a, 1000)]);
  }
}

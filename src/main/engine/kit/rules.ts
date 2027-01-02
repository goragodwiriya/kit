/**
 * What may be done without asking. Rules are written as in .claude/settings.json,
 * which projects already have: Bash(npm test:*), Edit(src/**), WebFetch(domain:example.com), mcp__notes
 */
import os from 'node:os';
import path from 'node:path';
import type {Rule} from '../engine.ts';
import {within} from '../projects.ts';

const WINDOWS = process.platform === 'win32';

// ---- Files --------------------------------------------------------------------
/** ** any folders, * and ? within a name */
const globRegex = (glob: string): RegExp => new RegExp('^' + glob.replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/g, sign => (
  sign === '**/' ? '(?:.*/)?' : sign === '**' ? '.*' : sign === '*' ? '[^/]*' : sign === '?' ? '[^/]' : '\\' + sign)) + '$', WINDOWS ? 'i' : '');
export const slashes = (file: string): string => (WINDOWS ? file.replaceAll('\\', '/') : file);
/** A folder stands for all that is in it */
const fits = (glob: string, file: string): boolean => globRegex(slashes(glob)).test(slashes(file)) || globRegex(slashes(glob).replace(/\/+$/, '') + '/**').test(slashes(file));

/** //: from the root of the disk, ~/: the home folder, /: the project, else: from the project or anywhere in it */
export const fileFits = (pattern: string, file: string, folder: string): boolean => {
  if (pattern.startsWith('//')) return fits(pattern.startsWith('//**') ? pattern.slice(2) : WINDOWS ? pattern.slice(2).replace(/^([a-z])\//i, '$1:/') : pattern.slice(1), file);
  if (pattern.startsWith('~/')) return fits(path.join(os.homedir(), pattern.slice(2)), file);
  if (!within(folder, file)) return false;
  const inside = path.relative(folder, file);
  const own = pattern.replace(/^\.?\//, '');
  return fits(own, inside) || (!pattern.startsWith('/') && !own.includes('/') && fits('**/' + own, inside));
};

/** A folder outside of the project with all that is in it, as a rule */
export const folderRule = (folder: string): string => `/${slashes(folder).replace(/^([A-Za-z]):/, (_, drive: string) => '/' + drive.toLowerCase())}/**`;

/** closed: as in Job, whole paths, ~/ or anywhere */
export const closedTo = (closed: string[]): ((file: string) => boolean) => {
  const tests = closed.map(p => (p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p).replace(/(.)[\\/]\*\*$/, '$1'));
  return file => tests.some(p => fits(p, file));
};

// ---- Commands -----------------------------------------------------------------
export interface Command {
  text: string;
  words: string[];
}

/** The simple commands in a line of shell, and whether it writes into a file. null: it has more than this can read */
export const commandsIn = (line: string): {commands: Command[]; writes: boolean} | null => {
  const commands: Command[] = [];
  let words: string[] = [];
  let word: string | null = null;
  let text = '';
  let writes = false;
  /** The next word is where output goes */
  let into: '' | 'in' | 'out' = '';
  const endWord = (): void => {
    if (word === null) return;
    if (!into) words.push(word);
    else if (into === 'out' && word !== '/dev/null') writes = true;
    into = '';
    word = null;
  };
  const end = (): boolean => {
    endWord();
    if (into) return false;
    if (words.length) commands.push({text: text.trim(), words});
    words = [];
    text = '';
    return true;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    const two = line.slice(i, i + 2);
    if (c === '\\') {
      if (i + 1 >= line.length) return null;
      if (line[i + 1] !== '\n') word = (word ?? '') + line[i + 1];
      text += line.slice(i, i + 2);
      i++;
    } else if (c === "'") {
      const close = line.indexOf("'", i + 1);
      if (close < 0) return null;
      word = (word ?? '') + line.slice(i + 1, close);
      text += line.slice(i, close + 1);
      i = close;
    } else if (c === '"') {
      let j = i + 1;
      let inside = '';
      for (; j < line.length && line[j] !== '"'; j++) {
        if (line[j] === '`' || line.slice(j, j + 2) === '$(') return null;
        if (line[j] === '\\' && /["\\$`]/.test(line[j + 1] || '')) j++;
        inside += line[j];
      }
      if (j >= line.length) return null;
      word = (word ?? '') + inside;
      text += line.slice(i, j + 1);
      i = j;
    } else if (c === '`' || two === '$(' || two === '<<' || two === '<(' || two === '>(' || c === '(' || c === ')') {
      return null;
    } else if (two === '&&' || two === '||' || c === ';' || c === '|' || c === '\n' || (c === '&' && line[i + 1] !== '>')) {
      if (c === '&' && two !== '&&' && /[<>]$/.test(text)) return null;
      if (!end()) return null;
      if (two === '&&' || two === '||' || two === '|&') i++;
    } else if (c === '>' || c === '<' || (c === '&' && line[i + 1] === '>')) {
      const number = word !== null && /^\d$/.test(word) && /\d$/.test(text);
      if (number) word = null;
      endWord();
      let sign = '';
      while (/[<>&|]/.test(line[i] || '')) sign += line[i++];
      text += sign;
      if (/^>&$/.test(sign) && /^(\d|-)/.test(line.slice(i))) { // 2>&1
        text += line[i];
        continue;
      }
      i--;
      into = sign.startsWith('<') ? 'in' : 'out';
    } else if (/\s/.test(c)) {
      endWord();
      text += c;
    } else if (c === '#' && word === null) {
      const next = line.indexOf('\n', i);
      if (next < 0) break;
      i = next - 1;
    } else {
      word = (word ?? '') + c;
      text += c;
    }
  }
  if (!end()) return null;
  // Words of the shell that change what follows, and names that are set for a command
  return commands.some(({words: [first]}) => /^(if|then|else|elif|fi|for|while|until|do|done|case|esac|function|select|time|coproc|\{|\}|\[\[|!|eval|exec|source|\.|\w+=.*)$|\$/.test(first)) ? null : {commands, writes};
};

/** Look at something, and can do nothing else */
const LOOKS = /^(ls|pwd|echo|printf|wc|head|tail|cat|nl|stat|du|df|date|whoami|uname|which|basename|dirname|realpath|readlink|cmp|diff|true|test|sort|uniq|cut|tr|grep|cd)$/;
const GIT_LOOKS = /^(status|diff|log|show|rev-parse|ls-files|blame|describe|shortlog)$/;
/** Whether a command only looks at files of the folder; for where there is no sandbox to hold it */
export const onlyLooks = (line: string, folder: string, cwd = folder): boolean => {
  const read = commandsIn(line);
  return !!read && !read.writes && !line.includes('<') && read.commands.every(({words: [name, ...rest]}) => {
    if (name === 'git' ? !GIT_LOOKS.test(rest[0]) || rest.some(w => /^(--output|--ext-diff|--textconv|-O|--open-files)/.test(w)) : !LOOKS.test(name)) return false;
    if (name === 'sort' && rest.some(w => /^(-\w*o|--output|--compress)/.test(w))) return false;
    if (name === 'date' && rest.some(w => /^(-s|--set)/.test(w))) return false;
    // A pattern may stand for a file with passwords
    return rest.every(w => (name === 'ls' || !/[*?[{]/.test(w)) && !/^~|\$/.test(w) && !/=~|=\//.test(w) && within(folder, path.resolve(cwd, w.replace(/^-.*/, ''))));
  });
};

const commandFits = (content: string, text: string): boolean => {
  if (content === text || content === '*') return true;
  if (content.endsWith(':*')) return text === content.slice(0, -2) || text.startsWith(content.slice(0, -2) + ' ');
  return content.includes('*') && new RegExp('^' + content.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/ \*$/, '( .*)?').replace(/\*/g, '.*') + '$', 's').test(text);
};

// ---- Rules --------------------------------------------------------------------
/** Tool, or Tool(content) */
export const ruleOf = (text: string): Rule => {
  const [, toolName = text, ruleContent] = /^([^(]+)\((.*)\)$/s.exec(text.trim()) || [];
  return ruleContent && ruleContent !== '*' ? {toolName, ruleContent} : {toolName};
};
export const textOf = (rule: Rule): string => (rule.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : rule.toolName);

const EDITS = ['Edit', 'Write', 'NotebookEdit'];
const READS = ['Read', 'Grep', 'Glob'];
const SHELLS = ['Bash', 'PowerShell'];

export const hostFits = (pattern: string, host: string): boolean => pattern === host || (pattern.startsWith('*.') && host.endsWith(pattern.slice(1)));

/** every: all commands of a line have to fit, to allow it; else one is enough, to forbid it */
export const ruleFits = (rules: Rule[], tool: string, input: Record<string, any>, folder: string, every: boolean): boolean => {
  if (SHELLS.includes(tool)) {
    const own = rules.filter(r => r.toolName === tool);
    if (own.some(r => !r.ruleContent)) return true;
    const line = String(input.command ?? '').trim();
    const contents = own.map(r => r.ruleContent!);
    if (contents.includes(line)) return true;
    const read = commandsIn(line);
    if (every) return !!contents.length && !!read && !read.writes && read.commands.length > 0 && read.commands.every(c => contents.some(r => commandFits(r, c.text)) || onlyLooks(c.text, folder));
    return contents.some(r => commandFits(r, line) || (read ? read.commands.some(c => commandFits(r, c.text)) : line.includes(r.replace(/:?\*.*$/s, ''))));
  }
  return rules.some(({toolName, ruleContent}) => {
    if (tool.startsWith('mcp__')) return toolName === tool || toolName === tool.split('__').slice(0, 2).join('__') || (toolName.endsWith('*') && tool.startsWith(toolName.slice(0, -1)));
    const same = toolName === tool || (toolName === 'Edit' && EDITS.includes(tool)) || (toolName === 'Read' && READS.includes(tool)) || (toolName === 'Task' && tool === 'Agent');
    if (!same) return false;
    if (!ruleContent) return true;
    if (tool === 'WebFetch') return hostFits(ruleContent.replace(/^domain:/, ''), URL.parse(String(input.url))?.hostname || '');
    if (tool === 'Agent') return ruleContent === input.subagent_type;
    if (tool === 'Skill') return commandFits(ruleContent, String(input.skill ?? ''));
    const file = input.file_path ?? input.notebook_path ?? input.path ?? '';
    return fileFits(ruleContent, path.resolve(folder, String(file)), folder);
  });
};

/** Programs whose second word says what they do; the rest of the line may change */
const WITH_VERB = /^(npm (test|ci|install|run [\w:.-]+)|(yarn|pnpm) (test|install|run [\w:.-]+|[\w:-]+)|composer (install|update|require|dump-autoload|test|run-script [\w:.-]+|validate)|git (add|commit|fetch|pull|merge|tag|stash|mv)|php artisan [\w:-]+|(cargo|go) (build|test|check|vet|fmt|clippy)|make [\w.-]+|vendor\/bin\/[\w.-]+|npx (tsc|eslint|prettier|vitest|jest|playwright test))(?= |$)/;
/** What "do not ask again" would allow for a command: the narrowest rule that is of use */
export const ruleForCommand = (tool: string, line: string, folder: string): Rule[] | null => {
  const whole = line.trim();
  const read = tool === 'Bash' ? commandsIn(whole) : null;
  if (!read || read.writes) return whole.length > 300 || whole.includes('\n') ? null : [{toolName: tool, ruleContent: whole}];
  const rules = new Set(read.commands.filter(c => !onlyLooks(c.text, folder)).map(c => {
    const verb = WITH_VERB.exec(c.text)?.[0];
    return verb ? verb + ':*' : c.text;
  }));
  return rules.size && rules.size < 6 ? [...rules].map(ruleContent => ({toolName: tool, ruleContent})) : rules.size ? null : [{toolName: tool, ruleContent: whole}];
};

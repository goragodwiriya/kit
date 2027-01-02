/** What one turn is, in the settings of Claude Code */
import path from 'node:path';
import {createSdkMcpServer, tool, type McpServerConfig, type Options, type PermissionRuleValue, type PermissionUpdate, type Settings} from '@anthropic-ai/claude-agent-sdk';
import type {Mode} from '../../../shared/types.ts';
import type {Job, OwnTool, Standing} from '../engine.ts';
import {ABOUT_DATA} from '../kit/prompts.ts';
import {closedTo} from '../kit/rules.ts';
import {FOREIGN, instructionsFor} from '../kit/settings.ts';
import {OWN} from '../servers.ts';
import {limitsOf} from '../trust.ts';

const WINDOWS = process.platform === 'win32';
/** More than this is not sent with a request, also when the model could read more: every request sends the whole chat again */
const MAX_WINDOW = 200000;
/** Claude Code takes no smaller number for when to sum up a chat */
const SMALL_WINDOW = 100000;
/** Tokens at which Claude Code sums up a chat, as measured */
export const fullAt = (window: number): number => (window < SMALL_WINDOW ? window * 0.72 : Math.min(window, MAX_WINDOW) - 33000);

const PROJECT_TOOLS = ['Task', 'AskUserQuestion', 'Bash', ...(WINDOWS ? ['PowerShell'] : []), 'Edit', 'EnterPlanMode', 'ExitPlanMode', 'Glob', 'Grep', 'NotebookEdit', 'Read', 'Skill', 'ToolSearch', 'WebFetch', 'Write'];
const TOOLS: Partial<Record<Mode, string[]>> = {chat: ['WebFetch'], read: ['Glob', 'Grep', 'Read', 'ToolSearch', 'WebFetch']};

/** A file as the rules of Claude Code write it */
const ruleFile = (file: string): string => (WINDOWS ? '//' + file.replace(/^([A-Za-z]):/, (_, drive: string) => drive.toLowerCase()).replaceAll('\\', '/') : '/' + file);
const closedFile = (file: string): string => (file.startsWith('**/') ? '//' + file : file.startsWith('~/') ? file : ruleFile(file));
const ruleText = (rule: PermissionRuleValue): string => (rule.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : rule.toolName);

/**
 * What "do not ask again" would allow, taken from the suggestions of Claude
 * Code: the narrowest one. Null when it must be asked every time.
 */
export function standing(list: PermissionUpdate[] = []): Standing | null {
  const rules = list.flatMap(s => (s.type === 'addRules' && s.behavior === 'allow' ? s.rules : []));
  if (rules.length) {
    return {type: 'rules', rules, show: rules.map(ruleText)};
  }
  if (list.some(s => s.type === 'addDirectories')) {
    return null; // all edits of this chat could then change files outside of the project
  }
  return list.some(s => s.type === 'setMode' && s.mode === 'acceptEdits') ? {type: 'edits', show: []} : null;
}

/** Only a chat that may edit without asking may change the project with a command */
export const sandboxOf = (mode: Mode, {folder, sandbox}: Pick<Job, 'folder' | 'sandbox'>): Settings => ({sandbox: {filesystem: {denyWrite: mode === 'acceptEdits' ? sandbox!.keep : [folder]}}});
/** A command that gets names for the environment which nothing else here may see */
export const withEnv = (command: string, env: Record<string, string>): string => `export ${Object.entries(env).map(([name, value]) => `${name}='${value.replaceAll("'", "'\\''")}'`).join(' ')}; ${command}`;

const sandboxSettings = ({hosts, write, closed}: NonNullable<Job['sandbox']>): Settings['sandbox'] => ({
  enabled: true,
  autoAllowBashIfSandboxed: true,
  network: {allowedDomains: hosts},
  filesystem: {allowWrite: write, denyRead: closed}
});

const ownServer = (tools: OwnTool[]): Record<string, McpServerConfig> => (tools.length ? {[OWN]: createSdkMcpServer({
  name: OWN, version: '1.0.0', alwaysLoad: true,
  tools: tools.map(t => tool(t.name, t.description, t.input, t.run, {annotations: {readOnlyHint: t.reads, ...(t.web ? {openWorldHint: true} : {})}, alwaysLoad: true})) as never
})} : {});

/** What Claude Code itself finds in its environment. home: the folder of its own notes and memory */
export const environment = (home: string, {env, relay}: Pick<Job, 'env' | 'relay'>): Record<string, string | undefined> => ({
  ...env,
  ...Object.fromEntries((WINDOWS ? ['CLAUDE_CODE_GIT_BASH_PATH', 'CLAUDE_CODE_USE_POWERSHELL_TOOL'] : []).filter(k => process.env[k]).map(k => [k, process.env[k]])),
  CLAUDE_CONFIG_DIR: home,
  ANTHROPIC_BASE_URL: relay.url,
  ANTHROPIC_AUTH_TOKEN: relay.password,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
  CLAUDE_CODE_MAX_RETRIES: '3',
  // OpenRouter holds back what the longest answer would cost: with 128,000 tokens $2.56 for each request to Opus
  CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32000',
  DISABLE_AUTOUPDATER: '1'
});

export const optionsOf = (job: Job, home: string, program: string | undefined): Options => {
  const {project, mode, model, window, session, at, guide, sandbox, reviewer, folder} = job;
  // Claude Code reads the files with instructions only together with the hooks and rules, which the person does not trust here
  const strange = project && !job.trusted;
  const told = strange ? instructionsFor(folder, closedTo(job.closed)) : '';
  const limits = strange ? limitsOf(folder) : {deny: [], ask: []};
  const prompt = [job.prompt, told && `Instructions of the user and of the project:\n\n${told}`, guide].filter(Boolean).join('\n\n');
  const small = window < SMALL_WINDOW;
  return {
    pathToClaudeCodeExecutable: program,
    cwd: job.folder,
    model,
    permissionMode: project ? (mode as 'default' | 'acceptEdits' | 'plan') : 'default',
    ...(session ? {resume: session, ...(at ? {resumeSessionAt: at} : {})} : {}),
    systemPrompt: project ? {type: 'preset', preset: 'claude_code', append: prompt} : prompt,
    settingSources: !project ? [] : strange ? ['user'] : ['user', 'project'],
    settings: {
      ...(sandbox ? {sandbox: sandboxSettings(sandbox)} : {}),
      permissions: {
        // Claude Code itself forgets what was approved when a turn ends
        allow: [...(job.reads ? job.reads.map(f => `Read(${ruleFile(f)}/**)`) : ['Read(//**)']), ...job.rules.map(ruleText)],
        deny: [...job.closed.map(closedFile).flatMap(f => [`Read(${f})`, `Edit(${f})`]), ...limits.deny],
        ask: [...job.scripts.map(f => `Edit(${ruleFile(f)})`), ...limits.ask]
      },
      disableAutoMode: 'disable',
      autoMemoryEnabled: false,
      ...(project ? {claudeMdExcludes: FOREIGN.map(name => `${folder.replaceAll('\\', '/')}/**/${name}/**`)} : {}),
      cleanupPeriodDays: 36500,
      skipWebFetchPreflight: true,
      attribution: {commit: '', pr: ''},
      // Every request sends the whole conversation again
      ...(small ? {} : {autoCompactWindow: Math.min(window, MAX_WINDOW)})
    },
    settingsDelivery: 'initialize',
    tools: TOOLS[mode] || PROJECT_TOOLS,
    mcpServers: {...job.servers as Record<string, McpServerConfig>, ...ownServer(job.tools)},
    strictMcpConfig: true,
    includePartialMessages: true,
    enableFileCheckpointing: project,
    ...(reviewer ? {agents: {reviewer: {...reviewer, prompt: [reviewer.prompt, ABOUT_DATA, guide].filter(Boolean).join('\n\n')}}} : {}),
    env: {
      ...environment(home, job),
      // Without these it never sums up a chat with a small model, and the chat ends when the model is full
      ...(small ? {CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(Math.round(window * 0.9)), CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(Math.round(window / 8))} : {}),
      ANTHROPIC_DEFAULT_HAIKU_MODEL: model
    }
  };
};

/** Its own notes, such as the plan */
export const isNote = (home: string, file: unknown): boolean => !!file && String(file).startsWith(home + path.sep);

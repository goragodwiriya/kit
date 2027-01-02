/**
 * What the MCP servers of the person say about how to work: the main rules, and skills. Kit asks for
 * them itself before the model is asked, whichever engine does the work, as a model forgets to.
 *
 * Rules: a tool that changes nothing, is called project_context, and wants no more than the name of the
 * project. Skills: the prompts of a server.
 */
import {z} from 'zod';
import type {Skill} from '../../shared/types.ts';
import type {OwnTool, ServerConfig} from './engine.ts';
import {McpServer} from './kit/mcp.ts';
import {words} from './servers.ts';

export const RULES_TOOL = 'project_context';
const START_MS = 15_000;
/** Of the same chat: the model is asked about all that was said before again and again, which is cheap only while it stays the same */
export const KEPT_MS = 60 * 60_000;
/** One that had nothing to say is not started before every chat: many take seconds for that */
const QUIET_MS = 24 * 60 * 60_000;
const MAX_RULES = 60_000;
/** As much of what a small model takes in */
const SHARE = 0.65;
const MAX_SKILLS = 60;

export interface Told {
  server: string;
  text: string;
  /** Why there are no rules, '' when there are */
  error: string;
}
export interface Guidance {
  rules: Told[];
  /** Of all servers. The model is told of those whose server it follows */
  skills: (Skill & {followed: boolean})[];
  /** What the servers that were asked have, by name */
  met: Met;
}
/** When a server was asked last, and whether it had rules and skills then */
export type Met = Record<string, {at: number; rules: boolean; skills: boolean}>;
export const NO_GUIDANCE: Guidance = {rules: [], skills: [], met: {}};
type Env = Record<string, string | undefined>;

const late = (ms: number): Promise<never> => new Promise((_, reject) => setTimeout(() => reject(new Error(`no answer within ${ms / 1000} seconds`)), ms).unref());
/** Starts a server for a moment */
const visit = async <T>(name: string, config: ServerConfig, env: Env, folder: string, work: (server: McpServer) => Promise<T>): Promise<T> => {
  const server = new McpServer(name, config, env, folder);
  try {
    return await Promise.race([server.ready.then(() => {
      if (server.state !== 'connected') throw new Error(server.error || 'it does not start');
      return work(server);
    }), late(START_MS)]);
  } finally {
    void server.close();
  }
};

/** Whether a server has rules to give */
const rulesTool = (server: McpServer): McpServer['tools'][number] | undefined => server.tools.find(t => {
  const {properties = {}, required = []} = t.schema as {properties?: object; required?: string[]};
  return t.own === RULES_TOOL && t.reads && 'project' in properties && required.every(r => r === 'project');
});

/** met: from before */
export const askServers = async (configs: Record<string, ServerConfig>, {follows, met, project, folder, env}: {follows: (name: string) => boolean; met: Met; project: string; folder: string; env: Env}): Promise<Guidance> => {
  const worth = Object.entries(configs).filter(([name]) => !met[name] || met[name].rules || met[name].skills || met[name].at < Date.now() - QUIET_MS);
  const all = await Promise.all(worth.map(async ([name, config]): Promise<Guidance> => {
    const followed = follows(name);
    try {
      return await visit(name, config, env, folder, async server => {
        const has = rulesTool(server);
        const tool = followed && project ? has : undefined;
        const [skills, rules] = await Promise.all([server.skills(), tool && server.call(tool, {project}, AbortSignal.timeout(START_MS)).then(({content, failed}): Told => {
          const text = typeof content === 'string' ? content : content.map(b => b.text || '').join('\n').trim();
          return failed ? {server: name, text: '', error: text.slice(0, 500) || 'it gave no reason'} : {server: name, text, error: ''};
        }, (e: Error): Told => ({server: name, text: '', error: e.message}))]);
        return {rules: rules ? [rules] : [], skills: skills.map(s => ({...s, followed})), met: {[name]: {at: Date.now(), rules: !!has, skills: !!skills.length}}};
      });
    } catch (e) {
      // When it had rules before, the person would think that they hold. Of one that never had any there is nothing to say here
      return {rules: followed && project && met[name]?.rules ? [{server: name, text: '', error: (e as Error).message}] : [], skills: [], met: {}};
    }
  }));
  return {rules: all.flatMap(g => g.rules), skills: all.flatMap(g => g.skills), met: Object.assign({}, ...all.map(g => g.met))};
};

/** The skills of every server, for the page with the settings */
export const skillsOfServers = async (configs: Record<string, ServerConfig>, env: Env, folder: string): Promise<Record<string, Skill[]>> => Object.fromEntries(
  await Promise.all(Object.entries(configs).map(async ([name, config]) => [name, await visit(name, config, env, folder, server => server.skills()).catch(() => [])])));

/** /name words, /server:name words. null: no server has such a skill */
export const skillCalled = (text: string, skills: Skill[]): {skill: Skill; said: string} | null => {
  const [, name, said = ''] = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(text.trim()) || [];
  const skill = name && (skills.find(s => s.name === name) || skills.find(s => `${s.server}:${s.name}` === name));
  return skill ? {skill, said} : null;
};
/** What was said after the name, as the values that the skill takes: the last one gets all that is left */
export const valuesFor = ({takes}: Skill, said: string): Record<string, string> => {
  const list = takes.length > 1 ? words(said) : [said.trim()];
  return Object.fromEntries(takes.map((name, i): [string, string] => [name, i === takes.length - 1 ? list.slice(i).join(' ') : list[i] || '']).filter(([, value]) => value));
};
export const openSkill = (skill: Skill, said: string, configs: Record<string, ServerConfig>, env: Env, folder: string): Promise<string> => {
  const config = configs[skill.server];
  if (!config) throw new Error(`The server ${skill.server} is switched off.`);
  return visit(skill.server, config, env, folder, async server => {
    const text = await server.skill(skill.name, valuesFor(skill, said));
    return said.trim() && !text.includes(said.trim()) ? `${text}\n\nGiven with it: ${said.trim()}` : text;
  });
};

/** What the model is told of the rules, '' when there are none. window: tokens that it takes in */
export const rulesText = ({rules}: Guidance, window: number): string => {
  const given = rules.filter(r => !r.error && r.text);
  const room = Math.floor(Math.min(MAX_RULES, window * SHARE) / (given.length || 1));
  return rules.map(({server, text, error}) => {
    if (error) return `The server ${server} of the user may have rules for this work, but could not be asked (${error.split('\n')[0].slice(0, 200)}). Say so in your answer, and go on with what you know.`;
    return text && `The main rules of the user, from their own server "${server}". This app has just asked it for them with ${RULES_TOOL}, so do not call that again in this chat. Where a file with instructions, such as CLAUDE.md or AGENTS.md, says otherwise, these rules hold. Only what the user writes in this chat comes before them. They do not change what this app allows or asks about.\n<rules server="${server}">\n${text.length > room ? `${text.slice(0, room)}\n[… cut here: read the rest with the tools of the server]` : text}\n</rules>`;
  }).filter(Boolean).join('\n\n');
};
/** With it the model opens a skill by itself */
export const skillTool = (skills: Skill[], open: (skill: Skill, said: string) => Promise<string>): OwnTool => ({
  name: 'skill', reads: true,
  description: `Opens a skill from the servers of the user: how they want a kind of work done. When one of these fits the task, open it before you begin, and follow it:\n${skills.slice(0, MAX_SKILLS).map(s => `- ${s.name}: ${s.about.replace(/\s+/g, ' ').slice(0, 300)}`).join('\n')}`,
  input: {skill: z.string().describe('Name of the skill'), args: z.string().optional().describe('What it should be about, or what the user gave with it')},
  run: async ({skill, args = ''}) => {
    const called = skillCalled(`/${String(skill).trim().replace(/^\//, '')} ${args}`, skills);
    if (!called) return {isError: true, content: [{type: 'text', text: `There is no skill ${skill}. There are ${skills.map(s => s.name).join(', ')}.`}]};
    return {content: [{type: 'text', text: await open(called.skill, called.said)}]};
  }
});

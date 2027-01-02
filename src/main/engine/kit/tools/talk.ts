/** Tools that are about the work itself: ask the person, plan, use a skill, look up tools, send a helper */
import {z} from 'zod';
import type {McpServer, ServerTool} from '../mcp.ts';
import type {Skill} from '../settings.ts';
import {define, type Output, type Place, type Tool} from './tool.ts';

export const askTool = (): Tool => define('AskUserQuestion', 'Asks the user up to four questions, each with answers to choose from; the user can also write another answer. Use it when the work depends on something that only the user can decide. Do not ask what you can find out, or what has an obvious answer.', {
  questions: z.array(z.object({
    question: z.string().min(1).describe('The whole question'),
    header: z.string().optional().describe('One or two words for it'),
    options: z.array(z.object({label: z.string().min(1), description: z.string().optional().describe('What it means to choose this')})).min(2).max(6).describe('Put the one that you would take first'),
    multiSelect: z.boolean().optional().describe('Several answers can be chosen')
  })).min(1).max(4),
  answers: z.record(z.string(), z.string()).optional().describe('Leave this out: the user fills it in')
}, {
  async run({questions, answers = {}}) {
    return {answers, content: questions.map(({question}) => `${question}\n→ ${answers[question] || '(no answer: decide yourself, and say what you chose)'}`).join('\n\n')};
  }
});

export const planTools = (place: Place): Tool[] => [
  define('EnterPlanMode', 'Asks the user whether you should make a plan first. Use it before large work, or when there are ways to do it that differ much and the user should choose. Not for small or clear tasks.', {
    reason: z.string().optional().describe('Why a plan is good here, in a few words in the language of the user')
  }, {
    permit: () => (place.mode() === 'plan' ? {no: 'You are planning already.'} : 'ask'),
    run: async () => ({content: 'The user agrees. Plan now, change nothing, and show the plan with ExitPlanMode.'})
  }),
  define('ExitPlanMode', 'Shows the user your plan, when it is complete. The user approves it, or says what should be different. Only while you plan.', {
    plan: z.string().min(1).describe('The whole plan, in Markdown')
  }, {
    permit: () => (place.mode() === 'plan' ? 'ask' : {no: 'You are not planning. Do the work.'}),
    run: async () => ({content: `The user approves the plan. Begin with it now, and do all of it.${place.mode() === 'acceptEdits' ? ' You may change files of the project without asking for each.' : ''}`})
  })
];

/** open: what the skill says, or what a helper did with it */
export const skillTool = (skills: Skill[], open: (skill: Skill, words: string, about: {id: string; signal: AbortSignal}) => Promise<string>): Tool => define('Skill', `Opens the instructions of a skill, which say how something is done here. When one of these fits the task, open it before you begin:\n${skills.filter(s => !s.byHand).map(s => `- ${s.name}: ${s.about}`).join('\n')}`, {
  skill: z.string().min(1).describe('Name of the skill'),
  args: z.string().optional().describe('What it should work on')
}, {
  reads: true,
  permit: () => 'yes',
  async run({skill: name, args = ''}, about) {
    const mine = skills.filter(s => !s.byHand);
    const skill = mine.find(s => s.name === name.replace(/^\//, ''));
    if (!skill) throw new Error(`There is no skill ${name} that you may open. There are ${mine.map(s => s.name).join(', ')}.`);
    return {content: await open(skill, args, about)};
  }
});

/** find: the names that were looked up, which the model can call from then on */
export const searchTool = (servers: McpServer[], find: (names: string[]) => void): Tool => define('ToolSearch', 'Looks up tools of the connected servers, which are named in your instructions, so that you can call them. Write "select:" and names to get exactly those, or words that say what you need.', {
  query: z.string().min(1).describe('select:mcp__notes__look,mcp__notes__write or: read notes'),
  max_results: z.number().int().min(1).max(20).optional().describe('5 when left out')
}, {
  reads: true,
  permit: () => 'yes',
  async run({query, max_results: max = 5}) {
    const all = servers.flatMap(s => s.tools);
    const names = /^\s*select:(.*)$/s.exec(query)?.[1].split(',').map(n => n.trim()).filter(Boolean);
    const words = query.toLowerCase().split(/[\s,_]+/).filter(w => w.length > 1);
    const score = (t: ServerTool): number => words.reduce((sum, w) => sum + (t.name.toLowerCase().includes(w) ? 3 : 0) + (t.description.toLowerCase().includes(w) ? 1 : 0), 0);
    const found = names ? names.flatMap(n => all.find(t => t.name === n || t.own === n) || [])
      : all.map((t): [ServerTool, number] => [t, score(t)]).filter(([, n]) => n).sort((a, b) => b[1] - a[1]).slice(0, max).map(([t]) => t);
    if (!found.length) return {content: `No tool fits. There are:\n${all.map(t => t.name).join('\n')}`, failed: !!names};
    find(found.map(t => t.name));
    return {content: `You can call these now:\n\n${found.map(t => `${t.name}\n${t.description}\nInput: ${JSON.stringify(t.schema)}`).join('\n\n')}`};
  }
});

export const serverTool = (server: McpServer, t: ServerTool): Tool => ({
  name: t.name, description: t.description, schema: t.schema, reads: t.reads, parse: input => input,
  always: () => [{toolName: t.name}],
  run: (input, {signal}): Promise<Output> => server.call(t, input, signal)
});

/** send: a helper does what it is told, and gives its last words */
export const agentTool = (agents: {name: string; about: string}[], send: (name: string, task: string, about: {id: string; signal: AbortSignal}) => Promise<string>): Tool => define('Agent', `Sends a helper that works on its own and comes back with an answer. It sees nothing of this chat. Several can work at once, when their work has nothing to do with each other. Helpers:\n${agents.map(a => `- ${a.name}: ${a.about}`).join('\n')}`, {
  description: z.string().min(1).describe('The task in a few words in the language of the user, who sees this'),
  prompt: z.string().min(1).describe('The whole task, with everything that the helper has to know, and what it should answer'),
  subagent_type: z.string().describe('Name of the helper')
}, {
  reads: true,
  permit: () => 'yes',
  async run({prompt, subagent_type: name}, about) {
    return {content: await send(name, prompt, about)};
  }
});

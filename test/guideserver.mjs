// An MCP server with rules for projects and with skills, for the tests. What it says is in the file SAYS: {rules, broken, gone, slow, quiet}.
// Beside it in SAYS.log is a line for every start, and for every project that it was asked about; several may run at once
import fs from 'node:fs';
import readline from 'node:readline';

const says = () => JSON.parse(fs.readFileSync(process.env.SAYS, 'utf8'));
if (says().gone) {
  console.error('The database is away');
  process.exit(1);
}
fs.appendFileSync(process.env.SAYS + '.log', 'start\n');
const {quiet} = says();
const tools = quiet ? [] : [{name: 'project_context', description: 'Rules', inputSchema: {type: 'object', properties: {project: {type: 'string'}, limit: {type: 'integer'}}, required: ['project']}, annotations: {readOnlyHint: true}}];
const skills = {tidy: 'Tidy it: $ARGUMENTS. SKILL-TIDY', compare: 'Compare them. SKILL-COMPARE'};
const prompts = [{name: 'tidy', description: 'Makes it tidy', arguments: [{name: 'args'}]}, {name: 'compare', description: 'Compares two', arguments: [{name: 'one', required: true}, {name: 'other'}]}];
const answer = (method, params) => {
  if (method === 'initialize') return {protocolVersion: params.protocolVersion, capabilities: {tools: {}, prompts: {}}, serverInfo: {name: 'guide', version: '1'}};
  if (method === 'tools/list') return {tools};
  if (method === 'prompts/list') return {prompts: quiet ? [] : prompts};
  if (method === 'prompts/get') return {messages: [{role: 'user', content: {type: 'text', text: skills[params.name].replace('$ARGUMENTS', params.arguments.args || 'all') + (params.name === 'compare' ? ` ${JSON.stringify(params.arguments)}` : '')}}]};
  if (method !== 'tools/call') return {};
  const {rules, broken} = says();
  fs.appendFileSync(process.env.SAYS + '.log', `asked ${params.arguments.project}\n`);
  return broken ? {isError: true, content: [{type: 'text', text: 'Error: no rules today'}]} : {content: [{type: 'text', text: rules}]};
};
readline.createInterface({input: process.stdin}).on('line', line => {
  const {id, method, params} = JSON.parse(line);
  const wait = method === 'tools/call' ? says().slow || 0 : 0;
  if (id !== undefined) setTimeout(() => console.log(JSON.stringify({jsonrpc: '2.0', id, result: answer(method, params)})), wait);
});

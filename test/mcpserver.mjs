// A small MCP server for the tests: one tool that only looks, and one that changes something
import readline from 'node:readline';

const tools = [
  {name: 'look', description: 'Looks', inputSchema: {type: 'object', properties: {}}, annotations: {readOnlyHint: true}},
  {name: 'write', description: 'Writes', inputSchema: {type: 'object', properties: {text: {type: 'string'}}}}
];
readline.createInterface({input: process.stdin}).on('line', line => {
  const {id, method, params} = JSON.parse(line);
  if (id === undefined) return;
  const result = method === 'initialize' ? {protocolVersion: params.protocolVersion, capabilities: {tools: {}}, serverInfo: {name: 'notes', version: '1'}}
    : method === 'tools/list' ? {tools} : method === 'tools/call' ? {content: [{type: 'text', text: params.name === 'look' ? `looked with ${process.env.TOKEN}` : 'written'}]} : {};
  console.log(JSON.stringify({jsonrpc: '2.0', id, result}));
});

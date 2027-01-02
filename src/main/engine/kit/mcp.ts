/** The MCP servers of one answer: what they can do, and calling it */
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {SSEClientTransport} from '@modelcontextprotocol/sdk/client/sse.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type {Transport} from '@modelcontextprotocol/sdk/shared/transport.js';
import type {ServerState} from '../../../shared/types.ts';
import type {ServerConfig} from '../engine.ts';
import type {Block} from './model.ts';
import type {Output} from './tools/tool.ts';

const START_MS = 30_000;
/** Some make a video before they answer */
const CALL_MS = 30 * 60_000;

export interface ServerTool {
  /** As the model knows it: mcp__<server>__<tool> */
  name: string;
  server: string;
  own: string;
  description: string;
  schema: object;
  reads: boolean;
}
const safe = (name: string): string => name.replace(/[^\w-]/g, '_');

export class McpServer {
  readonly name: string;
  private readonly config: ServerConfig;
  private readonly env: Record<string, string | undefined>;
  private client: Client | null = null;
  state: ServerState['state'] = 'pending';
  error = '';
  /** What it says about itself, for the model */
  instructions = '';
  tools: ServerTool[] = [];
  /** Done when it is known whether it works */
  readonly ready: Promise<void>;

  constructor(name: string, config: ServerConfig, env: Record<string, string | undefined>, folder: string) {
    this.name = name;
    this.config = config;
    this.env = env;
    this.ready = this.start(folder).catch(e => {
      this.error = [this.error.trim(), String((e as Error).message || e)].filter(Boolean).join('\n').slice(-500);
      this.state = (e as {code?: number}).code === 401 || (e as Error).name === 'UnauthorizedError' || /\b401\b|unauthorized/i.test(this.error) ? 'needs-auth' : 'failed';
      return this.close();
    });
  }

  private transport(folder: string): Transport {
    const {type, command, args = [], env, url, headers} = this.config;
    if (!url) {
      const expand = (text: string): string => text.replace(/\$\{(\w+)(?::-([^}]*))?\}/g, (_, name: string, other = '') => process.env[name] ?? other);
      const transport = new StdioClientTransport({
        command: expand(command || ''), args: args.map(expand), cwd: folder, stderr: 'pipe',
        env: Object.fromEntries(Object.entries({...this.env, ...Object.fromEntries(Object.entries(env || {}).map(([k, v]) => [k, expand(v)]))}).filter((e): e is [string, string] => e[1] !== undefined))
      });
      transport.stderr?.on('data', data => {
        if (this.state === 'pending') this.error = (this.error + data).slice(-500);
      });
      return transport;
    }
    const at = new URL(url);
    return (type === 'sse' ? new SSEClientTransport(at, {requestInit: {headers}}) : new StreamableHTTPClientTransport(at, {requestInit: {headers}})) as Transport;
  }

  private async start(folder: string): Promise<void> {
    const client = new Client({name: 'Kit', version: '1'}, {capabilities: {}});
    this.client = client;
    await client.connect(this.transport(folder), {timeout: START_MS});
    this.instructions = client.getInstructions()?.slice(0, 4000) || '';
    if (client.getServerCapabilities()?.tools) {
      let cursor: string | undefined;
      do {
        const page = await client.listTools({cursor}, {timeout: START_MS});
        this.tools.push(...page.tools.map((t): ServerTool => ({
          name: `mcp__${safe(this.name)}__${safe(t.name)}`, server: this.name, own: t.name,
          description: (t.description || t.title || t.name).slice(0, 4000), schema: t.inputSchema, reads: t.annotations?.readOnlyHint === true
        })));
        cursor = page.nextCursor;
      } while (cursor);
    }
    this.error = '';
    this.state = 'connected';
  }

  async call({own}: ServerTool, input: Record<string, unknown>, signal: AbortSignal): Promise<Output> {
    const result = await this.client!.callTool({name: own, arguments: input}, undefined, {signal, timeout: CALL_MS, resetTimeoutOnProgress: true, onprogress: () => {}});
    const content = (result.content as any[] || []).flatMap((c): Block[] => {
      if (c.type === 'text') return [{type: 'text', text: c.text}];
      if (c.type === 'image') return [{type: 'image', source: {type: 'base64', media_type: c.mimeType, data: c.data}}];
      if (c.type === 'resource' && c.resource?.text) return [{type: 'text', text: `${c.resource.uri}:\n${c.resource.text}`}];
      return [{type: 'text', text: c.type === 'resource_link' ? `${c.name || ''} ${c.uri}`.trim() : `[${c.type}: cannot be shown here]`}];
    });
    if (!content.length && result.structuredContent) content.push({type: 'text', text: JSON.stringify(result.structuredContent)});
    return {content: content.length ? content : '(no answer)', failed: !!result.isError};
  }

  get shown(): ServerState {
    return {name: this.name, state: this.state, error: this.error.slice(0, 500), tools: this.tools.map(t => ({name: t.own, reads: t.reads}))};
  }

  async close(): Promise<void> {
    const {client} = this;
    this.client = null;
    await client?.close().catch(() => {});
  }
}

export const startServers = (configs: Record<string, ServerConfig>, env: Record<string, string | undefined>, folder: string): McpServer[] => Object.entries(configs).map(([name, config]) => new McpServer(name, config, env, path.resolve(folder)));

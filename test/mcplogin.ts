/** An MCP server on the web that wants the person to sign in, with the service that they sign in to */
import http from 'node:http';
import {createHash, randomUUID} from 'node:crypto';
import type {AddressInfo} from 'node:net';

export interface FakeLogin {
  url: string;
  /** Kit cannot register itself */
  closed: boolean;
  /** Seconds that an access token is good for */
  seconds: number;
  access: Set<string>;
  refresh: Set<string>;
  /** Paths that were asked for */
  seen: string[];
  /** What the person's browser does with the address it is given */
  browse: (url: string) => void;
  deny: boolean;
  /** The service does not answer as it should */
  down: boolean;
  close(): void;
}

export const fakeLogin = async (): Promise<FakeLogin> => {
  const codes = new Map<string, {challenge: string; client: string; redirect: string}>();
  const clients = new Map<string, string[]>([['by-hand', ['http://127.0.0.1:41589/callback']]]);
  const server = http.createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const c of request) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString();
    const {pathname, searchParams: q} = new URL(request.url!, fake.url);
    fake.seen.push(`${request.method} ${pathname}`);
    const say = (status: number, value: unknown, headers = {}): void => void response.writeHead(status, {'content-type': 'application/json', ...headers}).end(JSON.stringify(value));
    if (pathname === '/.well-known/oauth-protected-resource/mcp') return say(200, {resource: fake.url + '/mcp', authorization_servers: [fake.url], scopes_supported: ['notes']});
    if (pathname === '/.well-known/oauth-authorization-server') {
      return say(200, {
        issuer: fake.url, authorization_endpoint: fake.url + '/authorize', token_endpoint: fake.url + '/token', revocation_endpoint: fake.url + '/revoke', response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
        ...(fake.closed ? {} : {registration_endpoint: fake.url + '/register'})
      });
    }
    if (pathname === '/register') {
      const id = randomUUID();
      const {redirect_uris} = JSON.parse(body);
      clients.set(id, redirect_uris);
      return say(201, {client_id: id, redirect_uris});
    }
    if (pathname === '/authorize') {
      const client = q.get('client_id')!;
      const redirect = q.get('redirect_uri')!;
      if (!clients.get(client)?.includes(redirect) || q.get('resource') !== fake.url + '/mcp' || q.get('scope') !== 'notes') return say(400, {error: 'bad'});
      const to = new URL(redirect);
      to.searchParams.set('state', q.get('state')!);
      to.searchParams.set('iss', fake.url);
      if (fake.deny) {
        to.searchParams.set('error', 'access_denied');
      } else {
        const code = randomUUID();
        codes.set(code, {challenge: q.get('code_challenge')!, client, redirect});
        to.searchParams.set('code', code);
      }
      response.writeHead(302, {location: to.href}).end();
      return;
    }
    if (pathname === '/token' && fake.down) return void response.writeHead(503).end();
    if (pathname === '/token') {
      const f = new URLSearchParams(body);
      if (f.get('grant_type') === 'refresh_token') {
        if (!fake.refresh.delete(f.get('refresh_token')!)) return say(400, {error: 'invalid_grant'});
      } else {
        const code = codes.get(f.get('code')!);
        codes.delete(f.get('code')!);
        if (!code || createHash('sha256').update(f.get('code_verifier')!).digest('base64url') !== code.challenge || f.get('redirect_uri') !== code.redirect) return say(400, {error: 'invalid_grant'});
      }
      const tokens = {access_token: 'access-' + randomUUID(), refresh_token: 'refresh-' + randomUUID(), token_type: 'Bearer', expires_in: fake.seconds};
      fake.access.add(tokens.access_token);
      fake.refresh.add(tokens.refresh_token);
      return say(200, tokens);
    }
    if (pathname === '/revoke') {
      fake.refresh.delete(new URLSearchParams(body).get('token')!);
      return say(200, {});
    }
    if (pathname === '/mcp') return void response.writeHead(307, {location: '/mcp/'}).end();
    if (pathname !== '/mcp/') return say(404, {});
    if (!fake.access.has(String(request.headers.authorization).replace('Bearer ', ''))) {
      return say(401, {error: 'invalid_token'}, {'www-authenticate': `Bearer resource_metadata="${fake.url}/.well-known/oauth-protected-resource/mcp", scope="notes"`});
    }
    if (request.method !== 'POST') return void response.writeHead(405).end();
    const {id, method, params} = JSON.parse(body);
    if (id === undefined) return void response.writeHead(202).end();
    say(200, {jsonrpc: '2.0', id, result: method === 'initialize' ? {protocolVersion: params.protocolVersion, capabilities: {tools: {}}, serverInfo: {name: 'cloud', version: '1'}}
      : method === 'tools/list' ? {tools: [{name: 'look', description: 'Looks', inputSchema: {type: 'object', properties: {}}, annotations: {readOnlyHint: true}}]}
        : method === 'tools/call' ? {content: [{type: 'text', text: 'seen in the cloud'}]} : {}}, {'mcp-session-id': 's1'});
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const fake: FakeLogin = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, closed: false, seconds: 3600, access: new Set(), refresh: new Set(), seen: [], deny: false, down: false,
    browse: url => void fetch(url).then(r => r.text()), // follows it back, as a browser does
    close: () => {
      server.close();
      server.closeAllConnections();
    }
  };
  return fake;
};

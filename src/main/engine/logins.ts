/**
 * Signing in to MCP servers, with OAuth as MCP describes it: the person allows it in their browser,
 * and the tokens stay here, encrypted. Claude Code reaches such a server through the relay, which
 * adds a token that is still good to every request and never tells it to anybody.
 */
import http from 'node:http';
import https from 'node:https';
import {randomBytes} from 'node:crypto';
import type {AddressInfo} from 'node:net';
import {auth, extractWWWAuthenticateParams, type OAuthClientProvider, type OAuthDiscoveryState} from '@modelcontextprotocol/sdk/client/auth.js';
import type {OAuthError} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type {OAuthClientInformationMixed, OAuthTokens} from '@modelcontextprotocol/sdk/shared/auth.js';
import {Refused} from './projects.ts';
import {tr} from '../../shared/words.ts';

/** Where the browser comes back to. A person who registers Kit at a service has to write it there, so it stays the same */
const PORT = 41589;
const PERSON_MS = 5 * 60000;
const ANSWER_MS = 20000;
/** Renewed when it is good for less than this */
const SOON_MS = 60000;
const HELLO = JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-11-25', capabilities: {}, clientInfo: {name: 'Kit', version: '1'}}});

interface Login {
  /** What it is for: tokens are never sent to another address */
  url: string;
  port: number;
  client?: OAuthClientInformationMixed;
  /** The person registered Kit there themselves, so it cannot be done again by itself */
  given?: true;
  tokens?: OAuthTokens;
  /** When the access token ends, 0 when nobody said so */
  until?: number;
  found?: OAuthDiscoveryState;
}
export interface Client {
  id: string;
  secret: string;
}

const redirectOf = (port: number): string => `http://127.0.0.1:${port}/callback`;
const PAGE = (text: string): string => `<!DOCTYPE html><html lang="th"><meta charset="utf-8"><title>Kit</title><body style="margin:20vh auto;max-width:28rem;padding:0 1rem;font:1.2rem/1.6 system-ui,sans-serif;text-align:center">${text}</body></html>`;

export class Logins {
  private readonly secrets: {get(name: string): string; set(name: string, value: string): Promise<void>};
  private readonly browse: (url: string) => void;
  private kept: Record<string, Login> | null = null;
  private writing: Promise<void> = Promise.resolve();
  private waiting: AbortController | null = null;
  private readonly renewing = new Map<Login, Promise<string>>();

  constructor(secrets: Logins['secrets'], browse: (url: string) => void) {
    this.secrets = secrets;
    this.browse = browse;
  }

  private get all(): Record<string, Login> {
    return this.kept ||= JSON.parse(this.secrets.get('mcp-login') || '{}');
  }

  private of(name: string, url: string): Login | undefined {
    const login = Object.hasOwn(this.all, name) ? this.all[name] : undefined;
    return login?.url === url ? login : undefined;
  }

  /** One after the other: the last one written has everything */
  private write(): Promise<void> {
    return (this.writing = this.writing.catch(() => {}).then(() => this.secrets.set('mcp-login', JSON.stringify(this.all))));
  }

  has(name: string, url: string): boolean {
    return !!this.of(name, url)?.tokens;
  }

  /**
   * Opens the browser and waits for the person. Gives null when it is done; otherwise the service
   * wants Kit to be registered by hand, with this address to come back to.
   */
  async login(name: string, url: string, headers: Record<string, string>, given?: Client): Promise<{redirect: string; why: string} | null> {
    this.cancel();
    const waiting = this.waiting = new AbortController();
    const {signal} = waiting;
    const old = this.of(name, url);
    const login: Login = given ? {url, port: PORT, client: {client_id: given.id, ...(given.secret ? {client_secret: given.secret} : {})}, given: true}
      : {url, port: PORT, ...(old?.given ? {client: old.client, given: true} : {})}; // a service may have forgotten a client that registered itself
    const state = randomBytes(24).toString('base64url');
    const {promise: allowed, resolve, reject} = Promise.withResolvers<string>();
    allowed.catch(() => {});
    signal.addEventListener('abort', () => reject(new Refused('')), {once: true});
    const patience = setTimeout(() => reject(new Refused(tr('รอนานเกินไป กดเข้าสู่ระบบอีกครั้ง', 'This took too long. Sign in again'))), PERSON_MS);
    const server = http.createServer((request, response) => {
      const {pathname, searchParams: said} = new URL(request.url || '/', 'http://kit');
      const show = (status: number, text: string): void => void response.writeHead(status, {'content-type': 'text/html;charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'referrer-policy': 'no-referrer', connection: 'close'}).end(PAGE(text));
      if (pathname !== '/callback' || said.get('state') !== state) return show(400, tr('หน้านี้ใช้ไม่ได้แล้ว กลับไปกดเข้าสู่ระบบใน Kit อีกครั้ง', 'This page is no longer valid. Go back to Kit and sign in again'));
      const issuer = login.found?.authorizationServerMetadata?.issuer;
      const code = said.get('code');
      if (said.has('iss') && issuer && said.get('iss') !== issuer) reject(new Refused(tr('คำตอบไม่ได้มาจากบริการที่ถามไป จึงไม่ใช้', 'The answer did not come from the service that was asked, so it is not used')));
      else if (code) resolve(code);
      else reject(new Refused(tr(`บริการไม่อนุญาต: ${(said.get('error_description') || said.get('error') || 'ไม่ได้บอกเหตุผล').slice(0, 300)}`, `The service did not allow it: ${(said.get('error_description') || said.get('error') || 'No reason was given').slice(0, 300)}`)));
      show(code ? 200 : 400, code ? tr('กลับไปที่ Kit ได้เลย ปิดหน้านี้ได้', 'Go back to Kit. You can close this page') : tr('ยังไม่ได้เข้าสู่ระบบ กลับไปดูที่ Kit', 'You are not signed in. Go back to Kit to see why'));
    });
    const listen = (port: number): Promise<void> => new Promise((done, no) => void server.once('error', no).listen(port, '127.0.0.1', () => done()));
    try {
      await listen(login.port).catch(() => {
        if (login.given) throw new Refused(tr(`พอร์ต ${login.port} มีโปรแกรมอื่นใช้อยู่ ปิดโปรแกรมนั้นก่อน`, `Another program uses the port ${login.port}. Close it first`));
        return listen(0);
      });
      login.port = (server.address() as AddressInfo).port;
      const fetchFn: typeof fetch = (to, init) => fetch(to, {...init, signal: AbortSignal.any([signal, AbortSignal.timeout(ANSWER_MS)])});
      const probe = await fetchFn(url, {method: 'POST', headers: {...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream'}, body: HELLO});
      void probe.body?.cancel().catch(() => {});
      const about = {serverUrl: url, fetchFn, ...extractWWWAuthenticateParams(probe)};
      const provider = this.provider(login, state, to => this.browse(String(to)));
      delete login.found; // it may have moved
      try {
        await auth(provider, about);
      } catch (e) {
        if (signal.aborted || login.client) throw e;
        if (!(login as Login).found?.authorizationServerMetadata) throw new Refused(tr('เซิร์ฟเวอร์นี้ไม่บอกวิธีเข้าสู่ระบบ ดูคู่มือของเซิร์ฟเวอร์แล้วใส่ token ใน Header แทน', 'This server does not say how to sign in. See its manual, and put a token into a header instead'));
        return {redirect: redirectOf(PORT), why: (e as Error).message.slice(0, 300)};
      }
      await auth(provider, {...about, authorizationCode: await allowed});
      this.all[name] = login;
      await this.write();
      return null;
    } catch (e) {
      if (signal.aborted) throw new Refused('');
      throw e instanceof Refused ? e : new Refused(tr(`เข้าสู่ระบบไม่ได้: ${((e as Error).message || (e as OAuthError).errorCode || 'ไม่ได้บอกเหตุผล').slice(0, 300)}`, `Could not sign in: ${((e as Error).message || (e as OAuthError).errorCode || 'No reason was given').slice(0, 300)}`));
    } finally {
      clearTimeout(patience);
      server.close();
      if (this.waiting === waiting) this.waiting = null;
    }
  }

  cancel(): void {
    this.waiting?.abort();
  }

  /** Forgets it, and tells the service so when it wants to know */
  async logout(name: string): Promise<void> {
    if (!Object.hasOwn(this.all, name)) return;
    const login = this.all[name];
    delete this.all[name];
    await this.write();
    await this.revoke(login);
  }

  private async revoke({tokens, client, found}: Login): Promise<void> {
    const to = (found?.authorizationServerMetadata as {revocation_endpoint?: string} | undefined)?.revocation_endpoint;
    const token = tokens?.refresh_token || tokens?.access_token;
    if (!to || !token || !client) return;
    const body = new URLSearchParams({token, client_id: client.client_id});
    if (client.client_secret) body.set('client_secret', client.client_secret);
    await fetch(to, {method: 'POST', body, signal: AbortSignal.timeout(5000)}).catch(() => {});
  }

  async rename(was: string, name: string): Promise<void> {
    if (was === name || !Object.hasOwn(this.all, was)) return;
    this.all[name] = this.all[was];
    delete this.all[was];
    await this.write();
  }

  /**
   * A token that is still good, '' when the person has to sign in again. refused: one that the server did not take.
   * @throws Error when it cannot be renewed just now
   */
  async token(name: string, url: string, refused = ''): Promise<string> {
    const login = this.of(name, url);
    if (!login?.tokens) return '';
    const {access_token, refresh_token} = login.tokens;
    const good = refused ? access_token !== refused : !login.until || login.until - Date.now() > SOON_MS;
    if (good) return access_token;
    if (!refresh_token) return refused ? '' : access_token;
    // A refresh token is often good for one time only
    let work = this.renewing.get(login);
    if (!work) {
      work = this.renew(login).finally(() => this.renewing.delete(login));
      this.renewing.set(login, work);
    }
    try {
      const next = await work;
      return next === refused ? '' : next;
    } catch (e) {
      if (refused || login.until! < Date.now()) throw e;
      return access_token;
    }
  }

  private async renew(login: Login): Promise<string> {
    const next: Login = {...login};
    const provider = this.provider(next, '', () => {
      throw new Error('The person has to sign in');
    });
    const fetchFn: typeof fetch = (to, init) => fetch(to, {...init, signal: AbortSignal.timeout(ANSWER_MS)});
    await auth(provider, {serverUrl: login.url, fetchFn}).catch(() => {});
    const name = Object.keys(this.all).find(n => this.all[n] === login);
    if (!name) { // signed out meanwhile
      if (next.tokens !== login.tokens) await this.revoke(next);
      return '';
    }
    // Neither new tokens nor a refusal, which takes the old ones away: the login is still good
    if (next.tokens === login.tokens) throw new Error('The login of this MCP server could not be renewed: the service did not answer. Try again later.');
    this.all[name] = next;
    await this.write();
    return next.tokens?.access_token || '';
  }

  private provider(login: Login, state: string, redirect: (url: URL) => void): OAuthClientProvider {
    let verifier = '';
    return {
      redirectUrl: redirectOf(login.port),
      clientMetadata: {client_name: 'Kit', redirect_uris: [redirectOf(login.port)], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none'},
      state: () => state,
      clientInformation: () => login.client,
      saveClientInformation: client => void (login.client = client),
      tokens: () => login.tokens,
      saveTokens: tokens => {
        login.tokens = tokens;
        login.until = tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : 0;
      },
      redirectToAuthorization: redirect,
      saveCodeVerifier: text => void (verifier = text),
      codeVerifier: () => verifier,
      discoveryState: () => login.found,
      saveDiscoveryState: found => void (login.found = found),
      invalidateCredentials: what => {
        if (what === 'all' || what === 'tokens') delete login.tokens;
        if ((what === 'all' || what === 'client') && !login.given) delete login.client;
        if (what === 'all' || what === 'discovery') delete login.found;
      }
    };
  }

  /** Passes a request of Claude Code on to the server, with a token */
  async pass(name: string, url: string, headers: Record<string, string>, request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const own = Object.fromEntries(Object.entries(request.headers).filter(([h]) => /^(content-type|accept|last-event-id|mcp-.+)$/.test(h)));
    const configured = Object.fromEntries(Object.entries(headers).map(([h, value]) => [h.toLowerCase(), value]));
    const ask = (token: string, to = new URL(url), hops = 0): Promise<http.IncomingMessage> => new Promise((resolve, reject) => {
      const sent = (to.protocol === 'https:' ? https : http).request(to, {method: request.method, headers: {...own, ...configured, authorization: `Bearer ${token}`}}, answer => {
        // Many servers send /mcp on to /mcp/
        const next = [307, 308].includes(answer.statusCode!) && answer.headers.location ? new URL(answer.headers.location, to) : null;
        if (!next || next.origin !== to.origin || hops > 2) return resolve(answer);
        answer.resume();
        ask(token, next, hops + 1).then(resolve, reject);
      });
      sent.on('error', reject);
      response.on('close', () => sent.destroy());
      sent.end(Buffer.concat(chunks));
    });
    const token = await this.token(name, url);
    let answer = await ask(token);
    if (answer.statusCode === 401) {
      const next = await this.token(name, url, token);
      if (next) {
        answer.resume();
        answer = await ask(next);
      }
    }
    response.writeHead(answer.statusCode!, Object.fromEntries(Object.entries(answer.headers).filter(([h]) => /^(content-type|content-encoding|cache-control|mcp-.+)$/.test(h))));
    response.flushHeaders();
    answer.on('error', () => response.destroy()).pipe(response);
  }
}

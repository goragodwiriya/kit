/** Kit's own engine. It works in a process of its own for every answer, and asks Kit for everything that is Kit's */
import fs from 'node:fs';
import path from 'node:path';
import {fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import type {ServerState} from '../../../shared/types.ts';
import type {Engine, Event, Host, Job, Said, Turn} from '../engine.ts';
import {endLeft, still} from './background.ts';
import {startServers} from './mcp.ts';
import {forget, rewind} from './session.ts';
import {parser, schemaOf} from './tools/tool.ts';
import type {Call, Calls, Down, Up, WireJob} from './wire.ts';
import {fullAt} from './work.ts';

const WINDOWS = process.platform === 'win32';
const CHECK_MS = 25_000;
/** Beside the program when it is built, else the source itself */
const WORKER = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url));

export interface KitEngineOptions {
  /** Folder of the app */
  home: string;
  /** Makes a picture smaller that is too large for a model; base64. null: it is small enough, or that is not possible */
  shrink?: (data: string) => string | null;
}

export class KitEngine implements Engine {
  readonly fullAt = fullAt;
  readonly still = still;
  readonly endLeft = endLeft;
  private readonly home: string;
  private readonly shrink: NonNullable<KitEngineOptions['shrink']>;

  constructor({home, shrink}: KitEngineOptions) {
    this.home = path.join(home, 'kit');
    this.shrink = shrink || (() => null);
    fs.mkdirSync(this.home, {recursive: true, mode: 0o700});
  }

  async ready(): Promise<void> {}

  start(job: Job, said: AsyncIterable<Said>, host: Host, signal: AbortSignal): Turn {
    const child = fork(WORKER, [], {
      cwd: job.folder, env: {...job.env, ELECTRON_RUN_AS_NODE: '1'} as NodeJS.ProcessEnv, execArgv: [], serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true
    });
    const send = (down: Down): void => {
      if (child.connected) child.send(down, () => {}); // it may just have ended
    };
    const heard: Up[] = [];
    let wake = (): void => {};
    const hear = (up: Up): void => {
      heard.push(up);
      wake();
    };
    let stderr = '';
    child.stderr!.on('data', data => {
      stderr = (stderr + data).slice(-2000);
    });
    child.on('message', hear as (message: unknown) => void);
    child.on('error', e => hear({type: 'end', error: e.message}));
    child.on('exit', code => hear({type: 'end', error: signal.aborted ? '' : stderr.trim() || `The engine ended (${code})`}));
    const kill = (): void => {
      // It ends what it started before it goes. Windows has no signal for that, but it hears when Kit hangs up
      if (!WINDOWS) child.kill();
      else if (child.connected) child.disconnect();
      setTimeout(() => child.kill('SIGKILL'), WINDOWS ? 8000 : 1500).unref();
    };
    if (signal.aborted) kill();
    signal.addEventListener('abort', kill, {once: true});

    const tools: WireJob['tools'] = job.tools.map(({name, description, input, reads}) => ({name, description, reads, schema: schemaOf(input)}));
    send({type: 'job', job: {...job, tools, home: this.home}});
    void (async () => {
      for await (const s of said) send({type: 'said', said: s});
      send({type: 'closed'});
    })();

    const waiting = new Map<number, AbortController>();
    const {shrink} = this;
    const calls: {[C in Call]: (body: Calls[C][0], gone: AbortSignal) => Promise<Calls[C][1]>} = {
      before: step => host.before(step),
      after: async ({id, result, edited, links}) => (host.after(id, result, edited, links), null),
      settled: ({harmless, ...request}, gone) => host.settled({...request, signal: gone, harmless: async () => harmless}),
      approve: ({harmless, ...request}, gone) => host.approve({...request, signal: gone, harmless: async () => harmless}),
      own: async ({tool: name, input}) => {
        const tool = job.tools.find(t => t.name === name)!;
        return tool.run(parser(name, tool.input)(input as Record<string, unknown>));
      },
      shrink: async data => shrink(data)
    };
    const answer = async ({n, name, body}: Extract<Up, {type: 'call'}>): Promise<void> => {
      const gone = new AbortController();
      waiting.set(n, gone);
      try {
        const value = await calls[name](body as never, gone.signal);
        await new Promise(setImmediate); // what the person said before this has to arrive before it
        send({type: 'reply', n, value});
      } catch (e) {
        send({type: 'reply', n, error: (e as Error).message || String(e)});
      } finally {
        waiting.delete(n);
      }
    };
    const events = async function* (): AsyncGenerator<Event> {
      try {
        for (;;) {
          while (!heard.length) {
            await new Promise<void>(resolve => {
              wake = resolve;
            });
          }
          const up = heard.shift()!;
          if (up.type === 'event') {
            yield up.event;
          } else if (up.type === 'call') {
            void answer(up);
          } else if (up.type === 'gone') {
            waiting.get(up.n)?.abort();
          } else {
            if (up.error) throw new Error(up.error);
            return;
          }
        }
      } finally {
        waiting.forEach(gone => gone.abort());
        signal.removeEventListener('abort', kill);
        if (child.exitCode === null) setTimeout(kill, 1000).unref(); // it ends itself
      }
    };
    return {events: events(), stop: () => send({type: 'stop'})};
  }

  async rewind(job: Job, question: string, dry: boolean): ReturnType<Engine['rewind']> {
    return {ok: true, error: '', ...rewind(this.home, job.session, question, dry)};
  }

  async check({folder, servers, env}: Parameters<Engine['check']>[0]): Promise<ServerState[]> {
    const list = startServers(servers, env, folder);
    await Promise.race([Promise.all(list.map(s => s.ready)), new Promise(resolve => setTimeout(resolve, CHECK_MS).unref())]);
    const states = list.map(s => s.shown);
    await Promise.all(list.map(s => s.close()));
    return states;
  }

  forget(session: string): void {
    forget(this.home, session);
  }
}

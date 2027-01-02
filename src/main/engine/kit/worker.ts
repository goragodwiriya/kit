/** The process in which the engine works on one answer. It ends with it, or when Kit goes away */
import {killAll} from './tools/shell.ts';
import type {Down, Up} from './wire.ts';
import {Inbox, Work} from './work.ts';

const send = (up: Up): void => {
  if (process.connected) process.send!(up);
};
const replies = new Map<number, {resolve: (value: any) => void; reject: (e: Error) => void}>();
let calls = 0;
const inbox = new Inbox();
let work: Work | null = null;

const leave = (code = 0): void => {
  killAll();
  process.exit(code);
};
process.on('disconnect', () => leave());
process.on('SIGTERM', () => leave());

process.on('message', (down: Down) => {
  if (down.type === 'said') {
    inbox.put(down.said);
  } else if (down.type === 'closed') {
    inbox.close();
  } else if (down.type === 'stop') {
    work?.stop();
  } else if (down.type === 'reply') {
    const waiting = replies.get(down.n);
    replies.delete(down.n);
    if (down.error !== undefined) waiting?.reject(new Error(down.error));
    else waiting?.resolve(down.value);
  } else {
    void (async () => {
      let error = '';
      try {
        work = new Work(down.job, {
          tell: event => send({type: 'event', event}),
          call: (name, body, signal) => new Promise((resolve, reject) => {
            const n = ++calls;
            replies.set(n, {resolve, reject});
            send({type: 'call', n, name, body});
            signal?.addEventListener('abort', () => replies.has(n) && send({type: 'gone', n}), {once: true});
          })
        }, inbox);
        await work.run();
      } catch (e) {
        console.error(e);
        error = (e as Error).message || String(e);
      }
      killAll();
      await Promise.race([work?.end().catch(() => {}), new Promise(resolve => setTimeout(resolve, 2000))]);
      process.send!({type: 'end', error} satisfies Up, () => leave());
    })();
  }
});

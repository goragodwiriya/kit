/** What Kit and its engine send each other: the engine works in a process of its own, one for every answer */
import type {Approval, Content, Event, Job, Request, Said, Step, Verdict} from '../engine.ts';

/** A tool of Kit itself, which runs on Kit's side */
export interface WireTool {
  name: string;
  description: string;
  schema: object;
  reads: boolean;
}

export type WireJob = Omit<Job, 'tools'> & {
  tools: WireTool[];
  /** Folder for what the engine remembers */
  home: string;
};

type WireRequest = Omit<Request, 'signal' | 'harmless'> & {harmless: boolean};

/** What the engine asks Kit, and what it gets */
export interface Calls {
  before: [Step, Verdict];
  after: [{id: string; result: unknown; edited: boolean; links?: string[]}, null];
  settled: [WireRequest, Approval | null];
  approve: [WireRequest, Approval];
  own: [{tool: string; input: unknown}, {content: Content[]; isError?: boolean}];
  /** A picture that is too large for a model; base64, null when it cannot be made smaller */
  shrink: [string, string | null];
}
export type Call = keyof Calls;

export type Down = {type: 'job'; job: WireJob} | {type: 'said'; said: Said} | {type: 'closed'} | {type: 'stop'} | {type: 'reply'; n: number; value?: unknown; error?: string};
export type Up = {type: 'event'; event: Event} | {type: 'call'; n: number; name: Call; body: unknown}
  /** It no longer waits for the reply */
  | {type: 'gone'; n: number}
  /** error: the engine itself failed */
  | {type: 'end'; error: string};

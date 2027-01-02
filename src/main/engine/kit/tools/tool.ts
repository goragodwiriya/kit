/** What every tool of the engine is, and where it works */
import {z} from 'zod';
import type {LeftRunning, Rule} from '../../engine.ts';
import type {Hunk, Input} from '../../parts.ts';
import type {Block} from '../model.ts';
import type {Keeper, Talk} from '../session.ts';

export interface Output {
  /** For the model: text, or text and pictures */
  content: string | Block[];
  failed?: boolean;
  /** Of an edit */
  hunks?: Hunk[];
  created?: boolean;
  written?: string;
  answers?: Record<string, string>;
  /** Addresses in a page, as the website wrote them */
  links?: string[];
}

/** What permit() says: go on, ask the person, or no, with a reason for the model */
export type May = 'yes' | 'ask' | {no: string};

export interface Tool {
  name: string;
  description: string;
  schema: object;
  /** Changes nothing: several may run at once */
  reads: boolean;
  /** @throws Error for the model, which says what is wrong with its input */
  parse: (input: Input) => Input;
  /** Left out: Kit decides */
  permit?: (input: Input) => May;
  /** What "do not ask again" would allow; null: has to be asked every time */
  always?: (input: Input) => Rule[] | 'edits' | null;
  run: (input: Input, about: {id: string; signal: AbortSignal}) => Promise<Output>;
}

/** Where the tools of one chat work */
export interface Place {
  /** Folder of the project, or where a chat without one is */
  folder: string;
  project: boolean;
  session: Talk;
  keeper: Keeper;
  /** default, acceptEdits, plan; chat and read without a project */
  mode: () => string;
  /** Files that nobody may open here */
  closed: (file: string) => boolean;
  /** Files that run outside of the sandbox, such as scripts of hooks: a change of them is asked about in every mode */
  scripts: string[];
  /** Folders outside of the project that are read without asking, null for all */
  reads: string[] | null;
  env: Record<string, string | undefined>;
  /** Makes a picture smaller, null when that is not possible */
  shrink: (data: string) => Promise<string | null>;
  /** A command has left programs running: the person has to see them */
  left: (left: LeftRunning) => void;
}

const problemsOf = (error: z.ZodError): string => error.issues.slice(0, 5).map(i => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
/** Models often write numbers, lists and true as text */
const mended = (input: Input, error: z.ZodError): Input => {
  const copy = structuredClone(input);
  for (const {path: way} of error.issues) {
    let at: any = copy;
    for (const key of way.slice(0, -1)) at = at?.[key as string];
    const key = way.at(-1) as string;
    const value = at?.[key];
    if (typeof value !== 'string') {
      if (value === null) delete at[key]; // not given
      continue;
    }
    try {
      at[key] = JSON.parse(value.trim().toLowerCase() === 'true' ? 'true' : value.trim().toLowerCase() === 'false' ? 'false' : value);
    } catch {}
  }
  return copy;
};

export const schemaOf = (shape: z.ZodRawShape): object => {
  const {$schema, ...schema} = z.toJSONSchema(z.object(shape), {io: 'input'}) as Record<string, unknown>;
  return schema;
};

export const parser = (name: string, shape: z.ZodRawShape) => (input: Input): Input => {
  const type = z.object(shape);
  let read = type.safeParse(input);
  if (!read.success) read = type.safeParse(mended(input, read.error));
  if (!read.success) throw new Error(`The input of ${name} is wrong. ${problemsOf(read.error)}`);
  return read.data;
};

export const define = <S extends z.ZodRawShape>(name: string, description: string, shape: S, more: {
  reads?: boolean;
  permit?: (input: z.infer<z.ZodObject<S>>) => May;
  always?: (input: z.infer<z.ZodObject<S>>) => Rule[] | 'edits' | null;
  run: (input: z.infer<z.ZodObject<S>>, about: {id: string; signal: AbortSignal}) => Promise<Output>;
}): Tool => ({name, description, schema: schemaOf(shape), parse: parser(name, shape), reads: !!more.reads, ...more as Pick<Tool, 'permit' | 'always' | 'run'>});

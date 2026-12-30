/** Makes pictures through OpenRouter */
import {tr} from '../shared/words.ts';

const WAIT_MS = 180_000;

/** The first is the default. Tried on 2026-12-30 with a shop sign in Thai: each of them wrote it right */
export const drawers = (): {id: string; name: string; about: string}[] => [
  {id: 'meta/muse-image-2', name: 'Muse Image 2', about: tr('ราว $0.01 ต่อรูป', 'About $0.01 a picture')},
  {id: 'google/gemini-nano-banana-3', name: 'Nano Banana 3', about: tr('ราว $0.04 ต่อรูป แก้รูปเดิมได้แม่น', 'About $0.04 a picture, precise when it edits one')},
  {id: 'openai/gpt-image-2.6-flare', name: 'GPT Image 2.6', about: tr('ราว $0.06 ต่อรูป', 'About $0.06 a picture')}
];
export const SHAPES = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3'] as const;

export interface Wanted {
  prompt: string;
  shape: string;
  /** Pictures to change, or to take the look from */
  from: {data: Buffer; kind: string}[];
}
interface Made {
  data?: {b64_json?: string}[];
  usage?: {cost?: number};
  error?: {message?: string};
}

export const draw = async ({prompt, shape, from}: Wanted, o: {url: string; headers: Record<string, string>; model: string; spent: (usd: number, model: string) => void}): Promise<{data: Buffer; usd: number}> => {
  const answer = await fetch(o.url + '/v1/images', {
    method: 'POST',
    headers: {'content-type': 'application/json', ...o.headers},
    body: JSON.stringify({
      model: o.model, prompt, aspect_ratio: shape,
      ...(from.length ? {input_references: from.map(p => ({type: 'image_url', image_url: {url: `data:image/${p.kind === 'jpg' ? 'jpeg' : p.kind};base64,${p.data.toString('base64')}`}}))} : {})
    }),
    signal: AbortSignal.timeout(WAIT_MS)
  });
  const made = await answer.json().catch(() => ({})) as Made;
  const usd = made.usage?.cost || 0;
  if (usd) o.spent(usd, o.model);
  const picture = made.data?.[0]?.b64_json;
  if (!answer.ok || !picture) throw new Error(`No picture was made: ${made.error?.message || `HTTP ${answer.status}`}`);
  return {data: Buffer.from(picture, 'base64'), usd};
};

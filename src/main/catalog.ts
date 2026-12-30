/** The models of OpenRouter that can use tools, with their prices. Kept for a day; the list needs no key */
import type {Model} from '../shared/types.ts';
import type {Store} from './store.ts';

const KEEP_MS = 24 * 3600 * 1000;

interface Entry {
  id: string;
  name: string;
  context_length?: number;
  pricing?: {prompt?: string; completion?: string};
  supported_parameters?: string[];
  architecture?: {input_modalities?: string[]; output_modalities?: string[]};
}

export class Catalog {
  private readonly store: Store;
  private readonly url: string;
  private kept: {at: number; models: Model[]};

  constructor(store: Store, upstream = 'https://openrouter.ai/api') {
    this.store = store;
    this.url = upstream + '/v1/models';
    this.kept = JSON.parse(store.get('models') || '{"at":0,"models":[]}');
  }

  async list(refresh = false): Promise<Model[]> {
    if (refresh || !this.kept.models.length || Date.now() - this.kept.at > KEEP_MS) {
      try {
        const answer = await fetch(this.url, {signal: AbortSignal.timeout(15000)});
        if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
        this.kept = {at: Date.now(), models: read(((await answer.json()) as {data: Entry[]}).data)};
        this.store.set('models', JSON.stringify(this.kept));
      } catch (e) {
        if (!this.kept.models.length) throw new Error(`โหลดรายชื่อโมเดลไม่ได้: ${(e as Error).message}`);
      }
    }
    return this.kept.models;
  }

  windowOf(id: string): number {
    return this.kept.models.find(m => m.id === id)?.window || 128000;
  }
}

export const read = (entries: Entry[]): Model[] => entries
  .filter(m => m.supported_parameters?.includes('tools') && (m.architecture?.output_modalities || ['text']).includes('text') && Number(m.pricing?.prompt) >= 0)
  .map(m => ({
    id: m.id,
    name: m.name,
    input: Number(m.pricing!.prompt) * 1e6,
    output: Number(m.pricing!.completion) * 1e6,
    window: m.context_length || 128000,
    images: !!m.architecture?.input_modalities?.includes('image')
  }))
  .sort((a, b) => a.name.localeCompare(b.name));

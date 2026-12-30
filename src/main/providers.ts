/**
 * Who the models come from: OpenRouter, other companies with a key of their own, programs on this
 * computer such as Ollama, and any address that speaks one of the two APIs. Their lists of models
 * are kept for a day; what a model costs and can do is told by OpenRouter, whose list needs no key.
 */
import type {Api, Model, Provider} from '../shared/types.ts';
import {Refused} from './engine/projects.ts';
import type {Route} from './relay.ts';
import type {Store} from './store.ts';
import {tr} from '../shared/words.ts';

/** Nothing can be asked of this provider: it is not there, or does not take the key */
class Unusable extends Refused {}

interface Known {
  id: string;
  name: string;
  api: Api;
  url: string;
  /** Where the list of its models is, when not at the usual place */
  list?: string;
  keys?: string;
  /** Its name in the ids of OpenRouter */
  vendor?: string;
  local?: boolean;
  own?: boolean;
}
interface Prices {
  /** USD for a token that was read from, or written to, the cache */
  cacheRead?: number;
  cacheWrite?: number;
}
type Kept = Model & Prices;

const KNOWN: Known[] = [
  {id: 'openrouter', name: 'OpenRouter', api: 'messages', url: 'https://openrouter.ai/api', keys: 'https://openrouter.ai/keys'},
  {id: 'anthropic', name: 'Anthropic (Claude)', api: 'messages', url: 'https://api.anthropic.com', keys: 'https://platform.claude.com/settings/keys', vendor: 'anthropic'},
  {id: 'openai', name: 'OpenAI (GPT)', api: 'chat', url: 'https://api.openai.com/v1', keys: 'https://platform.openai.com/api-keys', vendor: 'openai'},
  {id: 'google', name: 'Google (Gemini)', api: 'chat', url: 'https://generativelanguage.googleapis.com/v1beta/openai', keys: 'https://aistudio.google.com/apikey', vendor: 'google'},
  {id: 'deepseek', name: 'DeepSeek', api: 'messages', url: 'https://api.deepseek.com/anthropic', list: 'https://api.deepseek.com/models', keys: 'https://platform.deepseek.com/api_keys', vendor: 'deepseek'},
  {id: 'zai', name: 'Z.ai (GLM)', api: 'messages', url: 'https://api.z.ai/api/anthropic', keys: 'https://z.ai/manage-apikey/apikey-list', vendor: 'z-ai'},
  {id: 'moonshot', name: 'Moonshot (Kimi)', api: 'messages', url: 'https://api.moonshot.ai/anthropic', list: 'https://api.moonshot.ai/v1/models', keys: 'https://platform.moonshot.ai/console/api-keys', vendor: 'moonshotai'},
  {id: 'minimax', name: 'MiniMax', api: 'messages', url: 'https://api.minimax.io/anthropic', keys: 'https://platform.minimax.io', vendor: 'minimax'},
  {id: 'xai', name: 'xAI (Grok)', api: 'chat', url: 'https://api.x.ai/v1', keys: 'https://console.x.ai', vendor: 'x-ai'},
  {id: 'mistral', name: 'Mistral', api: 'chat', url: 'https://api.mistral.ai/v1', keys: 'https://console.mistral.ai/api-keys', vendor: 'mistralai'},
  {id: 'groq', name: 'Groq', api: 'chat', url: 'https://api.groq.com/openai/v1', keys: 'https://console.groq.com/keys'},
  {id: 'ollama', name: 'Ollama', api: 'messages', url: 'http://127.0.0.1:11434', local: true},
  {id: 'lmstudio', name: 'LM Studio', api: 'chat', url: 'http://127.0.0.1:1234/v1', local: true}
];
export const PROVIDER_IDS = KNOWN.map(p => p.id);
const KEEP_MS = 24 * 3600 * 1000;
const WAIT_MS = 15000;
const NO_CHAT = /embed|whisper|tts|audio|realtime|transcri|speech|image|imagen|dall-e|sora|veo|lyria|moderation|rerank|ocr|guard|aqa|babbage|davinci/i;
/** OpenAI has these only in a third API */
const NO_CHAT_OPENAI = /codex|-pro\b|deep-research/i;
export const NETWORK_OF_ONES_OWN = /^(localhost|\[::1\]|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)|\.(local|test|lan|internal)$/;

export const splitId = (id: string): [provider: string, model: string] => {
  const at = id.indexOf('::');
  return at < 0 ? ['openrouter', id] : [id.slice(0, at), id.slice(at + 2)];
};
/** claude-sonnet-5-6-20261001 and claude-sonnet-5.6 are the same */
const bare = (id: string): string => id.toLowerCase().replace(/[._]/g, '-').replace(/-(\d{8}|\d{4}-\d\d-\d\d|\d{4}|latest|preview)$/, '');

interface Entry {
  id: string;
  name?: string;
  display_name?: string;
  created?: number;
  context_length?: number;
  context_window?: number;
  max_input_tokens?: number;
  pricing?: Record<string, string>;
  supported_parameters?: string[];
  /** Batches, which take hours, have no Messages */
  endpoints?: string[];
  architecture?: {input_modalities?: string[]; output_modalities?: string[]};
  benchmarks?: {artificial_analysis?: {intelligence_index?: number}};
}
const dayOf = (seconds: unknown): string => (typeof seconds === 'number' && seconds > 1e9 ? new Date(seconds * 1000).toISOString().slice(0, 10) : '');

/** The list of OpenRouter: those that can use tools and answer with text */
export const readOpenRouter = (entries: Entry[]): Kept[] => entries
  .filter(m => (!m.endpoints || m.endpoints.includes('/api/v1/messages')) && m.supported_parameters?.includes('tools') && (m.architecture?.output_modalities || ['text']).includes('text') && Number(m.pricing?.prompt) >= 0)
  .map(m => ({
    id: m.id,
    provider: 'openrouter',
    name: m.name || m.id,
    input: Number(m.pricing!.prompt) * 1e6,
    output: Number(m.pricing!.completion) * 1e6,
    window: m.context_length || 128000,
    images: !!m.architecture?.input_modalities?.includes('image'),
    tools: true,
    score: m.benchmarks?.artificial_analysis?.intelligence_index || 0,
    since: dayOf(m.created),
    ...(m.pricing!.input_cache_read ? {cacheRead: Number(m.pricing!.input_cache_read)} : {}),
    ...(m.pricing!.input_cache_write ? {cacheWrite: Number(m.pricing!.input_cache_write)} : {})
  }));

interface OllamaEntry {
  name: string;
  modified_at?: string;
  size?: number;
  details?: {parameter_size?: string; context_length?: number};
  capabilities?: string[];
}

export class Providers {
  private readonly store: Store;
  private readonly secrets: {get(name: string): string; set(name: string, value: string): Promise<void>};
  private readonly known: Known[];
  private kept: Record<string, {at: number; models: Kept[]}>;
  private readonly problems = new Map<string, string>();
  private readonly limits = new Map<string, {at: number; tokens: number}>();

  /** instead: other addresses, for tests */
  constructor(store: Store, secrets: Providers['secrets'], instead: Record<string, string | undefined> = {}) {
    this.store = store;
    this.secrets = secrets;
    this.known = KNOWN.map(p => (instead[p.id] ? {...p, url: instead[p.id]!} : p));
    this.kept = JSON.parse(store.get('catalog') || '{}');
    if (store.get('models')) store.set('models', ''); // the list of an older version
  }

  private own(): Known[] {
    return (JSON.parse(this.store.get('providers') || '[]') as Known[]).map(p => ({...p, own: true}));
  }

  private all(): Known[] {
    return [...this.known, ...this.own()];
  }

  private find(id: string): Known {
    const p = this.all().find(x => x.id === id);
    if (!p) throw new Refused(tr('ไม่มีผู้ให้บริการนี้ในการตั้งค่าแล้ว เลือกโมเดลอื่น', 'This provider is no longer in the settings. Choose another model'));
    return p;
  }

  /** Whether a question can go to it now */
  private usable(p: Known): boolean {
    return !!this.secrets.get(p.id) || (p.local ? !!this.kept[p.id]?.models.length : !!p.own);
  }

  private shown(p: Known): Provider {
    return {id: p.id, name: p.name, api: p.api, url: p.url, keys: p.keys || '', hasKey: !!this.secrets.get(p.id), local: !!p.local, own: !!p.own, count: this.usable(p) ? this.kept[p.id]?.models.length || 0 : 0, problem: this.problems.get(p.id) || ''};
  }

  list(): Provider[] {
    return this.all().map(p => this.shown(p));
  }

  /** Someone to talk to: a key, a provider the person added, or a program here that they chose a model of */
  ready(model: string): boolean {
    return this.all().some(p => (p.local ? splitId(model)[0] === p.id : this.usable(p)));
  }

  private headers(p: Known, key = this.secrets.get(p.id)): Record<string, string> {
    return !key ? {} : p.id === 'anthropic' ? {'x-api-key': key} : {authorization: `Bearer ${key}`};
  }

  private async fetch(p: Known, url: string, key?: string): Promise<any> {
    const answer = await fetch(url, {headers: {...this.headers(p, key), ...(p.id === 'anthropic' ? {'anthropic-version': '2023-06-01'} : {})}, signal: AbortSignal.timeout(p.local ? 2000 : WAIT_MS)}).catch(() => {
      throw new Unusable(p.local ? tr(`${p.name} ไม่ได้เปิดอยู่`, `${p.name} is not running`) : tr(`ต่อ ${p.name} ไม่ได้ ตรวจที่อยู่และอินเทอร์เน็ต`, `Could not reach ${p.name}. Check the address and your internet connection`));
    });
    if (!answer.ok) {
      // Google says 400 to a wrong key
      const text = answer.status === 400 ? await answer.text() : '';
      if (answer.status === 401 || answer.status === 403 || /api.?key/i.test(text)) throw new Unusable(tr(`${p.name} ไม่รับคีย์นี้ ตรวจว่าคัดลอกมาครบ`, `${p.name} does not accept this key. Check that you copied all of it`));
      throw new Refused(tr(`${p.name} ตอบกลับว่า HTTP ${answer.status}`, `${p.name} answered HTTP ${answer.status}`));
    }
    return answer.json().catch(() => {
      throw new Refused(tr(`${p.name} ไม่ได้ส่งรายชื่อโมเดลกลับมา`, `${p.name} did not send a list of models`));
    });
  }

  private async fetchModels(p: Known, key?: string): Promise<Kept[]> {
    if (p.id === 'openrouter') return readOpenRouter((await this.fetch({...p, name: 'OpenRouter'}, p.url + '/v1/models', '')).data);
    const about = {provider: p.id, input: p.local ? 0 : null, output: p.local ? 0 : null};
    if (p.id === 'ollama') {
      return ((await this.fetch(p, p.url + '/api/tags')).models as OllamaEntry[]).filter(m => !m.capabilities || m.capabilities.includes('completion')).map(m => ({
        ...about, id: `ollama::${m.name}`, name: m.name.replace(/:latest$/, ''), window: m.details?.context_length || 32768,
        images: !!m.capabilities?.includes('vision'), tools: m.capabilities?.includes('tools') ?? true, score: 0, since: ''
      }));
    }
    const {data} = await this.fetch(p, p.list || (p.api === 'messages' ? p.url + '/v1/models?limit=1000' : p.url + '/models'), key);
    if (!Array.isArray(data)) throw new Refused(tr(`${p.name} ไม่ได้ส่งรายชื่อโมเดลกลับมา`, `${p.name} did not send a list of models`));
    const same = new Map(!p.vendor ? [] : (this.kept.openrouter?.models || []).filter(m => m.id.startsWith(p.vendor + '/') && !m.id.includes(':')).map(m => [bare(m.id.slice(p.vendor!.length + 1)), m]));
    return (data as Entry[]).map(m => ({...m, id: m.id.replace(/^models\//, '')})).filter(m => !NO_CHAT.test(m.id) && !(p.id === 'openai' && NO_CHAT_OPENAI.test(m.id))).map(m => {
      const like = same.get(bare(m.id));
      return {
        window: 128000, images: true, tools: true, score: 0, ...like, ...about,
        ...(like && !p.local ? {input: like.input, output: like.output} : {}),
        id: `${p.id}::${m.id}`, name: m.display_name || m.name || m.id,
        ...(m.context_length || m.context_window || m.max_input_tokens ? {window: (m.context_length || m.context_window || m.max_input_tokens)!} : {}),
        since: like?.since || dayOf(m.created)
      };
    });
  }

  private async load(p: Known, refresh: boolean): Promise<void> {
    const kept = this.kept[p.id];
    if (!refresh && !p.local && kept?.models.length && Date.now() - kept.at < KEEP_MS && kept.models[0].since !== undefined) return;
    try {
      this.kept[p.id] = {at: Date.now(), models: await this.fetchModels(p)};
      this.problems.delete(p.id);
    } catch (e) {
      this.problems.set(p.id, (e as Error).message);
      if (p.local) delete this.kept[p.id];
    }
  }

  /** The models of everyone that can be used, and always those of OpenRouter */
  async models(refresh = false): Promise<Model[]> {
    const others = this.all().filter(p => p.id !== 'openrouter' && (p.local || this.usable(p)));
    await this.load(this.known[0], refresh); // the others look up prices in it
    await Promise.all(others.map(p => this.load(p, refresh)));
    this.store.set('catalog', JSON.stringify(this.kept));
    const list = [this.known[0], ...others].flatMap(p => this.kept[p.id]?.models || []);
    if (!list.length) throw new Refused(tr(`โหลดรายชื่อโมเดลไม่ได้: ${this.problems.get('openrouter')}`, `The list of models could not be loaded: ${this.problems.get('openrouter')}`));
    return list;
  }

  model(id: string): Kept | undefined {
    return this.kept[splitId(id)[0]]?.models.find(m => m.id === id);
  }

  /** Ollama silently leaves out the start of what does not fit, and only tells how much fits once the model is loaded */
  private async limit(p: Known, id: string, name: string): Promise<number> {
    const known = this.limits.get(id);
    if (known && Date.now() - known.at < 300_000) return known.tokens;
    try {
      const ask = async (path: string, body?: object): Promise<any> => (await fetch(p.url + path, {...(body ? {method: 'POST', body: JSON.stringify(body)} : {}), signal: AbortSignal.timeout(120_000)})).json();
      await ask('/api/generate', {model: name});
      const tokens = ((await ask('/api/ps')).models as {name: string; context_length?: number}[]).find(m => m.name === name)?.context_length || 0;
      this.limits.set(id, {at: Date.now(), tokens});
      return tokens;
    } catch {
      return 0;
    }
  }

  windowOf(id: string): number {
    return this.model(id)?.window || 128000;
  }

  /** What the relay needs to know to ask this model. @throws Refused */
  route(id: string): Route {
    const [provider, name] = splitId(id);
    const p = this.find(provider);
    if (!this.secrets.get(p.id) && !p.local && !p.own) throw new Refused(tr(`ยังไม่ได้ใส่คีย์ของ ${p.name} ใส่ในหน้าตั้งค่า หรือเลือกโมเดลอื่น`, `There is no key for ${p.name} yet. Add it in the settings, or choose another model`));
    const model = this.model(id);
    return {
      name: p.name, model: name, api: p.api, url: p.url, headers: this.headers(p),
      native: p.id === 'openrouter' || p.id === 'anthropic',
      told: p.id === 'openrouter',
      ...(p.id === 'ollama' ? {limit: () => this.limit(p, id, name)} : {}),
      images: model?.images ?? true,
      tools: model?.tools ?? true,
      price: model && model.input !== null && model.output !== null ? {
        input: model.input / 1e6, output: model.output / 1e6, cacheRead: model.cacheRead ?? model.input / 1e6, cacheWrite: model.cacheWrite ?? model.input / 1e6
      } : null
    };
  }

  async save(o: {id: string; key?: string; name?: string; url?: string; api?: Api}): Promise<Provider> {
    const old = this.all().find(p => p.id === o.id);
    let p = old;
    if (!old || old.own) {
      const api = o.api || old?.api || 'chat';
      const url = (o.url ?? old?.url ?? '').trim().replace(/\/+$/, '').replace(api === 'chat' ? /\/chat\/completions$/ : /(\/v1)?(\/messages)?$/, '');
      const where = URL.parse(url);
      if (!where || !/^https?:$/.test(where.protocol)) throw new Refused(tr('ที่อยู่ API ต้องขึ้นต้นด้วย https:// หรือ http://', 'The API address has to start with https:// or http://'));
      if (where.protocol === 'http:' && !NETWORK_OF_ONES_OWN.test(where.hostname)) throw new Refused(tr('ที่อยู่นอกเครือข่ายของคุณต้องเป็น https:// ไม่อย่างนั้นคนอื่นอ่านคีย์ได้ระหว่างทาง', 'An address outside your network has to start with https://, or others could read the key on its way'));
      const name = (o.name ?? old?.name ?? '').trim().slice(0, 60) || where.hostname;
      p = {id: old?.id || 'own-' + Date.now().toString(36), name, api, url, own: true};
    }
    const key = o.key === undefined ? this.secrets.get(p!.id) : o.key.trim();
    if (!key && o.key !== undefined && !p!.own && !old?.local) {
      await this.forget(p!.id);
      return this.shown(p!);
    }
    if (p!.id === 'openrouter') await this.fetch(p!, p!.url + '/v1/key', key);
    const models = await this.fetchModels(p!, key).catch(e => {
      if (p!.id === 'openrouter' || (p!.own && !(e instanceof Unusable))) return []; // some have no list: the person writes the id of a model
      throw e;
    });
    if (p!.own) this.store.set('providers', JSON.stringify([...this.own().filter(x => x.id !== p!.id), p].map(({own, ...x}: any) => x)));
    if (o.key !== undefined) await this.secrets.set(p!.id, key);
    if (models.length) this.kept[p!.id] = {at: Date.now(), models};
    this.problems.delete(p!.id);
    this.store.set('catalog', JSON.stringify(this.kept));
    return this.shown(p!);
  }

  private async forget(id: string): Promise<void> {
    await this.secrets.set(id, '');
    if (id !== 'openrouter') delete this.kept[id];
    this.problems.delete(id);
    this.store.set('catalog', JSON.stringify(this.kept));
  }

  async remove(id: string): Promise<void> {
    this.store.set('providers', JSON.stringify(this.own().filter(p => p.id !== id).map(({own, ...p}) => p)));
    await this.forget(id);
  }

  /** Ids of those the person added, whose keys have to be loaded too */
  static ownIds(store: Store): string[] {
    return (JSON.parse(store.get('providers') || '[]') as Known[]).map(p => p.id);
  }

  /** What was used with the key of OpenRouter, and what is left when it has a limit */
  async credit(): Promise<{used: number; left: number | null} | null> {
    if (!this.secrets.get('openrouter')) return null;
    try {
      const {data} = await this.fetch(this.known[0], this.known[0].url + '/v1/key');
      return {used: data.usage || 0, left: data.limit_remaining ?? null};
    } catch {
      return null;
    }
  }
}

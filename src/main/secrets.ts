/** Keys and passwords: encrypted with the keyring of the desktop where there is one, in the settings of the store */
import {safeStorage} from 'electron';
import type {Store} from './store.ts';

/** The key of OpenRouter has the oldest name */
const rowOf = (name: string): string => (name === 'openrouter' ? 'key' : 'secret:' + name);

export class Secrets {
  private readonly store: Store;
  private readonly known = new Map<string, string>();

  constructor(store: Store) {
    this.store = store;
  }

  /** Once, before anything else: reading them takes a moment */
  async load(names: string[]): Promise<void> {
    for (const name of names) {
      const kept = this.store.get(rowOf(name));
      if (!kept) continue;
      try {
        if (kept.startsWith('safe:')) {
          const {result, shouldReEncrypt} = await safeStorage.decryptStringAsync(Buffer.from(kept.slice(5), 'base64'));
          this.known.set(name, result);
          if (shouldReEncrypt) await this.set(name, result);
        } else {
          await this.set(name, kept.replace(/^plain:/, '')); // there may be a keyring now
        }
      } catch {} // another keyring: the person has to give it again
    }
  }

  get(name: string): string {
    return this.known.get(name) || '';
  }

  async set(name: string, value: string): Promise<void> {
    const safe = value && await safeStorage.isAsyncEncryptionAvailable();
    this.store.set(rowOf(name), safe ? 'safe:' + (await safeStorage.encryptStringAsync(value)).toString('base64') : value && 'plain:' + value);
    this.known.set(name, value);
  }
}

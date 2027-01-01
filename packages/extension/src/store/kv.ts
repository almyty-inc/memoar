/** A small key-value store: `chrome.storage.local` in the extension, a map in tests. */
export interface Kv {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  remove(keys: string[]): Promise<void>;
  /** Every key starting with `prefix`. */
  keys(prefix: string): Promise<string[]>;
}

export class MemoryKv implements Kv {
  readonly data = new Map<string, unknown>();

  get<T>(key: string): Promise<T | undefined> {
    const value = this.data.get(key);
    return Promise.resolve(value === undefined ? undefined : (structuredClone(value) as T));
  }

  set(key: string, value: unknown): Promise<void> {
    this.data.set(key, structuredClone(value));
    return Promise.resolve();
  }

  remove(keys: string[]): Promise<void> {
    for (const key of keys) this.data.delete(key);
    return Promise.resolve();
  }

  keys(prefix: string): Promise<string[]> {
    return Promise.resolve([...this.data.keys()].filter((key) => key.startsWith(prefix)));
  }
}

type Area = Pick<chrome.storage.StorageArea, "get" | "set" | "remove"> & { getKeys?: () => Promise<string[]> };

/** `storage.local` of either browser family. */
export class ExtensionKv implements Kv {
  constructor(private readonly area: Area) {}

  async get<T>(key: string): Promise<T | undefined> {
    const found = await this.area.get(key);
    return found[key] as T | undefined;
  }

  async set(key: string, value: unknown): Promise<void> {
    await this.area.set({ [key]: value });
  }

  async remove(keys: string[]): Promise<void> {
    if (keys.length > 0) await this.area.remove(keys);
  }

  /** `getKeys` where the browser has it (Chrome 130), else every item read once. */
  async keys(prefix: string): Promise<string[]> {
    const all = typeof this.area.getKeys === "function" ? await this.area.getKeys() : Object.keys(await this.area.get(null));
    return all.filter((key) => key.startsWith(prefix));
  }
}

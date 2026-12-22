export interface ResponseCache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}

export class NoopCache implements ResponseCache {
  async get(): Promise<string | null> {
    return null;
  }

  async set(): Promise<void> {
    // no-op
  }
}

interface CacheEntry {
  value: string;
  expiresAt: number;
}

export class MemoryLruCache implements ResponseCache {
  private readonly store = new Map<string, CacheEntry>();
  private readonly maxEntries: number;

  constructor(maxEntries = 500) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  async get(key: string): Promise<string | null> {
    const entry = this.store.get(key);
    if (!entry) return null;

    if (Date.now() >= entry.expiresAt) {
      this.store.delete(key);
      return null;
    }

    // Refresh insertion order for LRU eviction.
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    if (ttlSeconds <= 0) return;

    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }

    this.store.set(key, {
      value,
      expiresAt: Date.now() + ttlSeconds * 1000,
    });
  }
}

interface WorkerCacheLike {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

export class WorkerCacheAdapter implements ResponseCache {
  private readonly cacheNameUrlBase = 'https://cache.l4d2workshop.internal/';

  private toCacheRequest(key: string): Request {
    return new Request(`${this.cacheNameUrlBase}${encodeURIComponent(key)}`, {
      method: 'GET',
    });
  }

  private getCacheStorage(): WorkerCacheLike | null {
    const globalCaches = (globalThis as { caches?: { default?: WorkerCacheLike } }).caches;
    return globalCaches?.default ?? null;
  }

  async get(key: string): Promise<string | null> {
    const cache = this.getCacheStorage();
    if (!cache) return null;

    const response = await cache.match(this.toCacheRequest(key));
    if (!response) return null;
    return response.text();
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    if (ttlSeconds <= 0) return;
    const cache = this.getCacheStorage();
    if (!cache) return;

    const response = new Response(value, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': `public, max-age=${Math.floor(ttlSeconds)}`,
      },
    });
    await cache.put(this.toCacheRequest(key), response);
  }
}

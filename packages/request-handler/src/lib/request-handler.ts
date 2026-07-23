interface Options<TData, TInput extends Record<string, unknown>> {
  requestAsync: (input: TInput) => Promise<TData>;
  cacheTtlMs?: number;
  maxCacheEntries?: number;
  getCacheKey?: (input: TInput) => string;
  fallbackToStaleOnError?: boolean;
}

type CacheEntry<TData> = { data: TData; timestamp: Date; expiresAt: number };

const DEFAULT_MAX_CACHE_ENTRIES = 100;
const DEFAULT_TTL_MS = 10_000;

const evictExpired = <TData>(cache: Map<string, CacheEntry<TData>>, preservedKey?: string) => {
  const now = Date.now();
  for (const [key, entry] of cache) {
    if (key !== preservedKey && now >= entry.expiresAt) cache.delete(key);
  }
};

export const createRequestHandler = <TData, TInput extends Record<string, unknown>>(
  options: Options<TData, TInput>,
) => {
  const cache = new Map<string, CacheEntry<TData>>();
  const inflight = new Map<string, Promise<CacheEntry<TData>>>();
  let cacheGeneration = 0;

  return {
    invalidateCache: () => {
      cacheGeneration += 1;
      cache.clear();
      inflight.clear();
    },
    handler: (input: TInput) => ({
      async getDataAsync(): Promise<{ data: TData; timestamp: Date }> {
        const ttl = options.cacheTtlMs ?? DEFAULT_TTL_MS;
        const maxCacheEntries = options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES;
        const cacheEnabled = ttl > 0 && maxCacheEntries > 0;
        const key = options.getCacheKey?.(input) ?? JSON.stringify(input);

        const cached = cacheEnabled ? cache.get(key) : undefined;
        if (cached && Date.now() < cached.expiresAt) {
          return { data: cached.data, timestamp: cached.timestamp };
        }
        evictExpired(cache, options.fallbackToStaleOnError && cached ? key : undefined);

        const existing = inflight.get(key);
        if (existing) return existing;

        const requestGeneration = cacheGeneration;
        let promise: Promise<CacheEntry<TData>>;
        promise = options
          .requestAsync(input)
          .then((data) => {
            const entry: CacheEntry<TData> = { data, timestamp: new Date(), expiresAt: Date.now() + ttl };
            if (cacheEnabled && requestGeneration === cacheGeneration && cache.size >= maxCacheEntries) {
              const oldest = cache.keys().next().value;
              if (oldest) cache.delete(oldest);
            }
            if (cacheEnabled && requestGeneration === cacheGeneration) cache.set(key, entry);
            if (inflight.get(key) === promise) inflight.delete(key);
            return entry;
          })
          .catch((err) => {
            if (inflight.get(key) === promise) inflight.delete(key);
            if (options.fallbackToStaleOnError && cached) {
              return cached;
            }
            throw err;
          });

        inflight.set(key, promise);
        return promise;
      },
    }),
  };
};

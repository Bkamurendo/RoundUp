import { useCallback, useEffect, useState } from 'react';
import { ApiError, NETWORK_ERROR } from './api-client';
import { readCache, writeCache } from './cache';

/**
 * Load data for a screen. With `cacheKey`, the last good copy is shown immediately and kept when
 * the network fails (offline-tolerant, low-data: one request per open/refresh, no polling).
 */
export function useLoad<T>(loader: () => Promise<T>, cacheKey?: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [offlineSince, setOfflineSince] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    if (cacheKey) {
      const cached = await readCache<T>(cacheKey);
      if (cached) setData((d) => d ?? cached.value);
    }
    try {
      const fresh = await loader();
      setData(fresh);
      setError(null);
      setOfflineSince(null);
      if (cacheKey) await writeCache(cacheKey, fresh);
    } catch (err) {
      if (err instanceof ApiError && err.code === NETWORK_ERROR && cacheKey) {
        const cached = await readCache<T>(cacheKey);
        if (cached) setOfflineSince(cached.savedAt);
      }
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setLoading(false);
    }
  }, [cacheKey]);

  useEffect(() => {
    void load();
  }, [load]);

  return { data, error, loading, reload: load, offlineSince };
}

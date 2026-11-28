import { createHash } from 'node:crypto';

interface CacheEntry<T> {
  value: T;
  createdAt: number;
  expiresAt: number;
}

const DEFAULT_TTL_MS = 10 * 60 * 1000; // 10 minutos
const MAX_CACHE_ENTRIES = 500;

class StatisticsCacheStore {
  private readonly store = new Map<string, CacheEntry<unknown>>();
  private readonly lotteryEpoch = new Map<number, number>();

  private getEpoch(lotteryId: number): number {
    return this.lotteryEpoch.get(lotteryId) ?? 0;
  }

  public buildKey(params: {
    lotteryId: number;
    datasetVersion: string;
    endpoint: string;
    queryKey: Record<string, unknown>;
  }): string {
    const epoch = this.getEpoch(params.lotteryId);
    const qHash = createHash('sha256')
      .update(JSON.stringify(params.queryKey))
      .digest('hex')
      .slice(0, 16);
    return `${params.lotteryId}:e${epoch}:${params.datasetVersion}:${params.endpoint}:${qHash}`;
  }

  public get<T>(key: string): T | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return entry.value as T;
  }

  public set<T>(key: string, value: T, ttlMs = DEFAULT_TTL_MS): void {
    if (this.store.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey) this.store.delete(oldestKey);
    }
    const now = Date.now();
    this.store.set(key, {
      value,
      createdAt: now,
      expiresAt: now + ttlMs,
    });
  }

  public invalidateLottery(lotteryId: number): void {
    this.lotteryEpoch.set(lotteryId, this.getEpoch(lotteryId) + 1);
    const prefix = `${lotteryId}:`;
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
      }
    }
  }

  public clearAll(): void {
    this.store.clear();
    this.lotteryEpoch.clear();
  }

  public stats() {
    return {
      entriesCount: this.store.size,
      maxEntries: MAX_CACHE_ENTRIES,
    };
  }
}

export const statisticsCache = new StatisticsCacheStore();

export function invalidateStatisticsCache(lotteryId: number): void {
  statisticsCache.invalidateLottery(lotteryId);
}

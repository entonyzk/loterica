import type { ClientRateLimitInfo, IncrementResponse, Options, Store } from 'express-rate-limit';
import { createPool } from '../../../src/db/index.ts';

export class RateLimitStoreError extends Error {
  public readonly statusCode = 503;
  public readonly code = 'RATE_LIMIT_STORAGE_UNAVAILABLE';

  constructor(message = 'Armazenamento compartilhado de rate limiting indisponível.', options?: ErrorOptions) {
    super(message, options);
    this.name = 'RateLimitStoreError';
  }
}

export interface RateLimitQueryResult<T> {
  rows: T[];
  rowCount?: number | null;
}

export interface RateLimitDbExecutor {
  query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<RateLimitQueryResult<T>>;
}

export interface PgRateLimitStoreOptions {
  prefix: string;
  windowMs?: number;
  executor?: RateLimitDbExecutor;
}

/**
 * Store compartilhado PostgreSQL compatível com `express-rate-limit@8.7.4`.
 * - Incremento e reinício de janela 100% atômicos via `INSERT ... ON CONFLICT`.
 * - `localKeys = false` para sinalizar armazenamento distribuído entre instâncias.
 * - Em falha do PostgreSQL, lança `RateLimitStoreError` (fail-closed, nunca libera tráfego).
 */
export class PgRateLimitStore implements Store {
  public readonly localKeys = false;
  public readonly prefix: string;
  private windowMs: number;
  private readonly executorFactory: () => RateLimitDbExecutor;

  constructor(options: PgRateLimitStoreOptions) {
    if (!options.prefix || !options.prefix.trim()) {
      throw new Error('PgRateLimitStore requer um prefixo não vazio.');
    }
    this.prefix = options.prefix;
    this.windowMs = Math.max(1, Math.floor(options.windowMs ?? 60_000));
    this.executorFactory = options.executor
      ? () => options.executor!
      : () => createPool();
  }

  public init(options: Options): void {
    if (Number.isFinite(options.windowMs) && options.windowMs > 0) {
      this.windowMs = Math.max(1, Math.floor(options.windowMs));
    }
  }

  private fullKey(key: string): string {
    return `${this.prefix}${key}`;
  }

  public async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    try {
      const db = this.executorFactory();
      const res = await db.query<{ hits: number; reset_time: Date | string }>(
        `SELECT hits, reset_time
         FROM rate_limit_buckets
         WHERE key = $1 AND reset_time > NOW()`,
        [this.fullKey(key)]
      );
      const row = res.rows[0];
      if (!row) return undefined;
      return {
        totalHits: Number(row.hits),
        resetTime: row.reset_time instanceof Date ? row.reset_time : new Date(row.reset_time),
      };
    } catch (error) {
      throw new RateLimitStoreError(
        'Armazenamento compartilhado de rate limiting indisponível.',
        { cause: error }
      );
    }
  }

  public async increment(key: string): Promise<IncrementResponse> {
    try {
      const db = this.executorFactory();
      const res = await db.query<{ hits: number; reset_time: Date | string }>(
        `INSERT INTO rate_limit_buckets (key, hits, reset_time, updated_at)
         VALUES ($1, 1, NOW() + ($2::double precision * INTERVAL '1 millisecond'), NOW())
         ON CONFLICT (key) DO UPDATE SET
           hits = CASE
             WHEN rate_limit_buckets.reset_time <= NOW() THEN 1
             ELSE rate_limit_buckets.hits + 1
           END,
           reset_time = CASE
             WHEN rate_limit_buckets.reset_time <= NOW()
               THEN NOW() + ($2::double precision * INTERVAL '1 millisecond')
             ELSE rate_limit_buckets.reset_time
           END,
           updated_at = NOW()
         RETURNING hits, reset_time`,
        [this.fullKey(key), this.windowMs]
      );

      const row = res.rows[0];
      if (!row) {
        throw new Error('Empty RETURNING from rate_limit_buckets upsert.');
      }

      return {
        totalHits: Number(row.hits),
        resetTime: row.reset_time instanceof Date ? row.reset_time : new Date(row.reset_time),
      };
    } catch (error) {
      throw new RateLimitStoreError(
        'Armazenamento compartilhado de rate limiting indisponível.',
        { cause: error }
      );
    }
  }

  public async decrement(key: string): Promise<void> {
    try {
      const db = this.executorFactory();
      await db.query(
        `UPDATE rate_limit_buckets
         SET hits = GREATEST(hits - 1, 0),
             updated_at = NOW()
         WHERE key = $1 AND reset_time > NOW()`,
        [this.fullKey(key)]
      );
    } catch (error) {
      throw new RateLimitStoreError(
        'Armazenamento compartilhado de rate limiting indisponível.',
        { cause: error }
      );
    }
  }

  public async resetKey(key: string): Promise<void> {
    try {
      const db = this.executorFactory();
      await db.query('DELETE FROM rate_limit_buckets WHERE key = $1', [this.fullKey(key)]);
    } catch (error) {
      throw new RateLimitStoreError(
        'Armazenamento compartilhado de rate limiting indisponível.',
        { cause: error }
      );
    }
  }

  public async resetAll(): Promise<void> {
    try {
      const db = this.executorFactory();
      const escapedPrefix = this.prefix.replace(/[\\%_]/g, (ch) => `\\${ch}`);
      await db.query("DELETE FROM rate_limit_buckets WHERE key LIKE $1 ESCAPE '\\'", [
        `${escapedPrefix}%`,
      ]);
    } catch (error) {
      throw new RateLimitStoreError(
        'Armazenamento compartilhado de rate limiting indisponível.',
        { cause: error }
      );
    }
  }

  public async cleanupExpired(batchSize = 500): Promise<number> {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(batchSize)));
    const db = this.executorFactory();
    const res = await db.query(
      `WITH expired AS (
         SELECT key
         FROM rate_limit_buckets
         WHERE reset_time <= NOW()
         ORDER BY reset_time ASC, key ASC
         LIMIT $1
       )
       DELETE FROM rate_limit_buckets b
       USING expired e
       WHERE b.key = e.key`,
      [safeLimit]
    );
    return Number(res.rowCount ?? 0);
  }
}

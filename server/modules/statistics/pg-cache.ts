import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { createPool } from '../../../src/db/index.ts';
import { ETAPA_551C_LOCK_KEYS, ETAPA_551C_LOCK_NAMESPACE } from '../shared-state/advisory-locks.ts';

export const DEFAULT_STATS_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutos
export const MAX_STATS_CACHE_ENTRIES = 500;

export interface StatisticsCacheKeyDescriptor {
  key: string;
  lotteryId: number;
  epoch: number;
}

export interface PgStatisticsCacheOptions {
  defaultTtlMs?: number;
  maxEntries?: number;
  poolFactory?: () => Pick<Pool, 'connect' | 'query'>;
}

function hashQueryKey(queryKey: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(queryKey)).digest('hex').slice(0, 16);
}

/**
 * Cache estatístico compartilhado no PostgreSQL (`statistics_cache_epochs` + `statistics_cache_entries`).
 * - Epoch compartilhado por modalidade: invalidação é transacional e imediatamente visível por todas as instâncias.
 * - Limite global de 500 entradas e TTL de 10 minutos.
 * - Leituras sempre conferem `expires_at > NOW()` e `epoch` atual para nunca servir dados obsoletos.
 * - Cache nunca substitui a fonte de verdade: falhas de leitura/escrita viram cache miss; falha de invalidação propaga erro.
 */
export class PgStatisticsCacheStore {
  private readonly defaultTtlMs: number;
  private readonly maxEntries: number;
  private readonly poolFactory: () => Pick<Pool, 'connect' | 'query'>;

  constructor(options: PgStatisticsCacheOptions = {}) {
    this.defaultTtlMs = Math.max(1_000, Math.floor(options.defaultTtlMs ?? DEFAULT_STATS_CACHE_TTL_MS));
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? MAX_STATS_CACHE_ENTRIES));
    this.poolFactory = options.poolFactory ?? (() => createPool());
  }

  public async getEpoch(lotteryId: number): Promise<number> {
    const pool = this.poolFactory();
    const res = await pool.query<{ epoch: string | number }>(
      'SELECT epoch FROM statistics_cache_epochs WHERE lottery_type_id = $1',
      [lotteryId]
    );
    return Number(res.rows[0]?.epoch ?? 0);
  }

  public buildKeyWithEpoch(params: {
    lotteryId: number;
    epoch: number;
    datasetVersion: string;
    endpoint: string;
    queryKey: Record<string, unknown>;
  }): StatisticsCacheKeyDescriptor {
    const qHash = hashQueryKey(params.queryKey);
    return {
      key: `${params.lotteryId}:e${params.epoch}:${params.datasetVersion}:${params.endpoint}:${qHash}`,
      lotteryId: params.lotteryId,
      epoch: params.epoch,
    };
  }

  public async get<T>(descriptor: StatisticsCacheKeyDescriptor): Promise<T | null> {
    try {
      const pool = this.poolFactory();
      const res = await pool.query<{
        payload: T;
        entry_epoch: string | number;
        current_epoch: string | number | null;
        is_expired: boolean;
      }>(
        `SELECT
           e.payload,
           e.epoch AS entry_epoch,
           ep.epoch AS current_epoch,
           (e.expires_at <= NOW()) AS is_expired
         FROM statistics_cache_entries e
         LEFT JOIN statistics_cache_epochs ep ON ep.lottery_type_id = e.lottery_type_id
         WHERE e.cache_key = $1`,
        [descriptor.key]
      );

      const row = res.rows[0];
      if (!row) return null;

      const currentEpoch = Number(row.current_epoch ?? 0);
      const entryEpoch = Number(row.entry_epoch);
      if (row.is_expired || entryEpoch !== currentEpoch || entryEpoch !== descriptor.epoch) {
        await pool
          .query('DELETE FROM statistics_cache_entries WHERE cache_key = $1', [descriptor.key])
          .catch(() => undefined);
        return null;
      }

      return row.payload;
    } catch (error) {
      console.warn(
        '[statistics-cache] Shared cache read failed (treating as miss):',
        error instanceof Error ? error.message : String(error)
      );
      return null;
    }
  }

  public async set<T>(
    descriptor: StatisticsCacheKeyDescriptor,
    value: T,
    ttlMs: number = this.defaultTtlMs
  ): Promise<boolean> {
    const safeTtlMs = Math.max(1_000, Math.floor(ttlMs));
    let client: PoolClient;
    try {
      client = await this.poolFactory().connect();
    } catch (error) {
      console.warn(
        '[statistics-cache] Shared cache write skipped (DB unavailable):',
        error instanceof Error ? error.message : String(error)
      );
      return false;
    }

    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [
        ETAPA_551C_LOCK_NAMESPACE,
        ETAPA_551C_LOCK_KEYS.STATISTICS_CACHE,
      ]);

      // Impede gravar entrada calculada sobre epoch já invalidado por outra instância.
      const epRes = await client.query<{ epoch: string | number }>(
        'SELECT epoch FROM statistics_cache_epochs WHERE lottery_type_id = $1',
        [descriptor.lotteryId]
      );
      const currentEpoch = Number(epRes.rows[0]?.epoch ?? 0);
      if (descriptor.epoch !== currentEpoch) {
        await client.query('ROLLBACK');
        return false;
      }

      await client.query('DELETE FROM statistics_cache_entries WHERE expires_at <= NOW()');

      const countRes = await client.query<{ cnt: string }>(
        'SELECT COUNT(*)::text AS cnt FROM statistics_cache_entries WHERE cache_key <> $1',
        [descriptor.key]
      );
      const existingOthers = Number(countRes.rows[0]?.cnt ?? 0);
      if (existingOthers >= this.maxEntries) {
        const excess = existingOthers - this.maxEntries + 1;
        await client.query(
          `WITH oldest AS (
             SELECT cache_key
             FROM statistics_cache_entries
             WHERE cache_key <> $1
             ORDER BY created_at ASC, cache_key ASC
             LIMIT $2
           )
           DELETE FROM statistics_cache_entries c
           USING oldest o
           WHERE c.cache_key = o.cache_key`,
          [descriptor.key, excess]
        );
      }

      await client.query(
        `INSERT INTO statistics_cache_entries (
           cache_key, lottery_type_id, epoch, payload, created_at, expires_at
         ) VALUES (
           $1, $2, $3, $4::jsonb, NOW(), NOW() + ($5::double precision * INTERVAL '1 millisecond')
         )
         ON CONFLICT (cache_key) DO UPDATE SET
           epoch = EXCLUDED.epoch,
           payload = EXCLUDED.payload,
           created_at = NOW(),
           expires_at = EXCLUDED.expires_at`,
        [descriptor.key, descriptor.lotteryId, currentEpoch, JSON.stringify(value), safeTtlMs]
      );

      await client.query('COMMIT');
      return true;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      console.warn(
        '[statistics-cache] Shared cache write failed:',
        error instanceof Error ? error.message : String(error)
      );
      return false;
    } finally {
      client.release();
    }
  }

  /**
   * Invalidação transacional compartilhada: incrementa o epoch da modalidade
   * e remove suas entradas de cache atomicamente. Falhas propagam erro.
   */
  public async invalidateLottery(lotteryId: number): Promise<number> {
    const client = await this.poolFactory().connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [
        ETAPA_551C_LOCK_NAMESPACE,
        ETAPA_551C_LOCK_KEYS.STATISTICS_CACHE,
      ]);

      const epRes = await client.query<{ epoch: string | number }>(
        `INSERT INTO statistics_cache_epochs (lottery_type_id, epoch, updated_at)
         VALUES ($1, 1, NOW())
         ON CONFLICT (lottery_type_id) DO UPDATE SET
           epoch = statistics_cache_epochs.epoch + 1,
           updated_at = NOW()
         RETURNING epoch`,
        [lotteryId]
      );
      await client.query('DELETE FROM statistics_cache_entries WHERE lottery_type_id = $1', [
        lotteryId,
      ]);

      await client.query('COMMIT');
      return Number(epRes.rows[0]?.epoch ?? 1);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  public async cleanupExpired(batchSize = 500): Promise<number> {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(batchSize)));
    const pool = this.poolFactory();
    const res = await pool.query(
      `WITH expired AS (
         SELECT cache_key
         FROM statistics_cache_entries
         WHERE expires_at <= NOW()
         ORDER BY expires_at ASC, cache_key ASC
         LIMIT $1
       )
       DELETE FROM statistics_cache_entries c
       USING expired e
       WHERE c.cache_key = e.cache_key`,
      [safeLimit]
    );
    return Number(res.rowCount ?? 0);
  }
}

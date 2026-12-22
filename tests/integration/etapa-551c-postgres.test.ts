import fs from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '../../src/db/index.ts';
import { PgSimulationConcurrencyGuard } from '../../server/modules/shared-state/pg-concurrency-guard.ts';
import { PgRateLimitStore } from '../../server/modules/shared-state/pg-rate-limit-store.ts';
import { PgSimulationReceiptStore } from '../../server/modules/simulation-persistence/pg-receipt-store.ts';
import { PgStatisticsCacheStore } from '../../server/modules/statistics/pg-cache.ts';
import { runRetentionJob } from '../../server/modules/simulation-persistence/retention-job.ts';
import { assertExclusiveDisposableTestDatabase } from './test-db-guard.ts';

describe('Etapa 5.5.1-C — Integração real PostgreSQL (F-01 e F-10)', () => {
  beforeAll(async () => {
    await assertExclusiveDisposableTestDatabase();
    const pool = createPool();
    const migrationSql = await fs.readFile(
      path.resolve('drizzle/0005_etapa551c_shared_state_and_retention.sql'),
      'utf8'
    );
    // Executa duas vezes para comprovar idempotência da migração 0005.
    await pool.query(migrationSql);
    await pool.query(migrationSql);
  });

  it('valida concorrência compartilhada, rate limiting atômico e cache por epoch no PostgreSQL real', async () => {
    const pool = createPool();
    const scopeUid = `test-551c-${Date.now()}`;

    const guardA = new PgSimulationConcurrencyGuard({
      scope: 'simulations',
      maxGlobal: 4,
      maxPerUser: 1,
      poolFactory: () => pool,
      enableHeartbeat: false,
    });
    const guardB = new PgSimulationConcurrencyGuard({
      scope: 'simulations',
      maxGlobal: 4,
      maxPerUser: 1,
      poolFactory: () => pool,
      enableHeartbeat: false,
    });

    const a1 = await guardA.tryAcquire(scopeUid);
    expect(a1.ok).toBe(true);
    expect(await guardB.tryAcquire(scopeUid)).toEqual({ ok: false, reason: 'user' });
    if (a1.ok) {
      await guardA.release(scopeUid, a1.lease);
    }

    const rlA = new PgRateLimitStore({ prefix: 'test551c-a:', windowMs: 60_000, executor: pool });
    const rlB = new PgRateLimitStore({ prefix: 'test551c-a:', windowMs: 60_000, executor: pool });
    const r1 = await rlA.increment('k1');
    const r2 = await rlB.increment('k1');
    expect(r1.totalHits).toBe(1);
    expect(r2.totalHits).toBe(2);
    await rlA.resetAll();

    const lotteryRes = await pool.query<{ id: number }>('SELECT id FROM lottery_types LIMIT 1');
    if (lotteryRes.rows[0]) {
      const lotteryId = lotteryRes.rows[0].id;
      const cacheA = new PgStatisticsCacheStore({ poolFactory: () => pool });
      const cacheB = new PgStatisticsCacheStore({ poolFactory: () => pool });
      const epoch = await cacheA.getEpoch(lotteryId);
      const desc = cacheA.buildKeyWithEpoch({
        lotteryId,
        epoch,
        datasetVersion: 'it-v1',
        endpoint: 'overview',
        queryKey: { t: Date.now() },
      });
      expect(await cacheA.set(desc, { ok: true })).toBe(true);
      expect(await cacheB.get(desc)).toEqual({ ok: true });
      await cacheB.invalidateLottery(lotteryId);
      expect(await cacheA.get(desc)).toBeNull();
    }

    const receiptStore = new PgSimulationReceiptStore({ poolFactory: () => pool });
    const stats = await receiptStore.getStats();
    expect(stats.maxEntries).toBe(200);
    expect(stats.maxTotalBytes).toBe(32 * 1024 * 1024);

    const retentionRes = await runRetentionJob({
      jobType: 'ephemeral_state_cleanup',
      triggeredBy: 'cli_cron',
      batchSize: 100,
      maxBatches: 5,
      poolFactory: () => pool,
    });
    expect(['completed', 'partial', 'skipped_already_running']).toContain(retentionRes.status);
  });
});

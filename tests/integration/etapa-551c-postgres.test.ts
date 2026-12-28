import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertTestDatabaseReady } from '../../src/db/index.ts';
import * as dbUsers from '../../src/db/users.ts';
import { adminAuth } from '../../src/lib/firebase-admin.ts';
import { createMathRouter } from '../../server/modules/math-bridge/router.ts';
import { PgSimulationConcurrencyGuard } from '../../server/modules/shared-state/pg-concurrency-guard.ts';
import { PgRateLimitStore } from '../../server/modules/shared-state/pg-rate-limit-store.ts';
import { PgSimulationReceiptStore } from '../../server/modules/simulation-persistence/pg-receipt-store.ts';
import type { SimulationExecutionReceipt } from '../../server/modules/simulation-persistence/receipt-store.ts';
import { PgStatisticsCacheStore } from '../../server/modules/statistics/pg-cache.ts';
import { runRetentionJob } from '../../server/modules/simulation-persistence/retention-job.ts';
import { assertExclusiveDisposableTestDatabase } from './test-db-guard.ts';

function makeTestReceipt(params: {
  engineExecutionId: string;
  userId: number;
  uid: string;
  estimatedBytes?: number;
}): SimulationExecutionReceipt {
  const now = new Date();
  return {
    userId: params.userId,
    uid: params.uid,
    simulationKind: 'monte_carlo',
    engineExecutionId: params.engineExecutionId,
    lotteryId: 1,
    lotteryCode: 'mega-sena',
    ruleVersionId: 1,
    ruleVersionNumber: 1,
    tariffVersionId: null,
    tariffSnapshot: null,
    costAvailable: false,
    referenceDateUtc: now,
    contractVersion: '5.3.1',
    method: 'monte_carlo',
    iterationsCount: 1000,
    randomSeed: '42',
    derivedSeeds: null,
    rawParameters: { chosenCount: 6 },
    normalizedParameters: { chosenCount: 6 },
    resultPayload: { mean: 1.0 },
    resultPayloadSha256: 'a'.repeat(64),
    resultPayloadBytes: 64,
    canonicalizationVersion: 'rfc8785-jcs-v1',
    deterministicResultSha256: 'b'.repeat(64),
    deterministicHashVersion: 'v1',
    summaryResults: { mean: 1.0 },
    engineVersion: '5.3.1',
    scenarioLabVersion: null,
    pythonVersion: '3.12.0',
    pythonImplementation: 'CPython',
    rngAlgorithm: 'PCG64',
    rngGeneratorId: 'numpy-pcg64',
    reproducibilitySignature: 'c'.repeat(64),
    reproducibilityLevel: 'exact',
    durationMs: 10,
    executedAtUtc: now,
    createdAtMs: now.getTime(),
    expiresAtMs: now.getTime() + 600_000,
    estimatedBytes: params.estimatedBytes ?? 128,
  };
}

describe('Etapa 5.5.1-C — Integração real PostgreSQL com duas conexões independentes (F-01 e F-10)', () => {
  let poolA: Pool;
  let poolB: Pool;
  let testUserId = 0;
  let testUid = '';
  let testLotteryId = 0;
  const createdSimIds: number[] = [];
  const createdRunIds: string[] = [];

  beforeAll(async () => {
    await assertExclusiveDisposableTestDatabase();
    const creds = assertTestDatabaseReady();

    // Duas instâncias de pool completamente independentes para validar compartilhamento real.
    poolA = new Pool({
      host: creds.host,
      user: creds.user,
      password: creds.password,
      database: creds.database,
      max: 4,
    });
    poolB = new Pool({
      host: creds.host,
      user: creds.user,
      password: creds.password,
      database: creds.database,
      max: 4,
    });

    const migrationSql = await fs.readFile(
      path.resolve('drizzle/0005_etapa551c_shared_state_and_retention.sql'),
      'utf8'
    );
    // Executa duas vezes para comprovar idempotência da migração 0005.
    await poolA.query(migrationSql);
    await poolA.query(migrationSql);

    testUid = `uid-it-551c-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
    const userRes = await poolA.query<{ id: number }>(
      `INSERT INTO users (uid, name, email, status, role)
       VALUES ($1, 'Integration Test 551C', $2, 'active', 'user')
       RETURNING id`,
      [testUid, `${testUid}@example.test`]
    );
    testUserId = Number(userRes.rows[0].id);

    const lotteryRes = await poolA.query<{ id: number }>(
      'SELECT id FROM lottery_types ORDER BY id ASC LIMIT 1'
    );
    if (lotteryRes.rows[0]) {
      testLotteryId = Number(lotteryRes.rows[0].id);
    }
  });

  afterAll(async () => {
    if (poolA) {
      if (createdSimIds.length > 0) {
        await poolA
          .query('DELETE FROM simulations WHERE id = ANY($1::int[])', [createdSimIds])
          .catch(() => undefined);
      }
      if (createdRunIds.length > 0) {
        await poolA
          .query('DELETE FROM retention_job_runs WHERE id = ANY($1::uuid[])', [createdRunIds])
          .catch(() => undefined);
        await poolA
          .query(
            "DELETE FROM audit_logs WHERE target_entity = 'simulations' AND target_id = ANY($1::text[])",
            [createdRunIds]
          )
          .catch(() => undefined);
      }
      if (testUserId > 0) {
        await poolA.query('DELETE FROM users WHERE id = $1', [testUserId]).catch(() => undefined);
      }
      await poolA.end().catch(() => undefined);
    }
    if (poolB) {
      await poolB.end().catch(() => undefined);
    }
  });

  it('valida concorrência simultânea, limites global/usuário, renovação e expiração de leases entre duas instâncias', async () => {
    const scopeUid1 = `${testUid}-u1`;
    const scopeUid2 = `${testUid}-u2`;
    const scopeUid3 = `${testUid}-u3`;

    const guardA = new PgSimulationConcurrencyGuard({
      scope: 'simulations',
      maxGlobal: 2,
      maxPerUser: 1,
      leaseTtlMs: 30_000,
      instanceId: 'it-instance-a',
      poolFactory: () => poolA,
      enableHeartbeat: false,
    });
    const guardB = new PgSimulationConcurrencyGuard({
      scope: 'simulations',
      maxGlobal: 2,
      maxPerUser: 1,
      leaseTtlMs: 30_000,
      instanceId: 'it-instance-b',
      poolFactory: () => poolB,
      enableHeartbeat: false,
    });

    // Aquisição simultânea do mesmo usuário -> apenas 1 vence.
    const [r1, r2] = await Promise.all([guardA.tryAcquire(scopeUid1), guardB.tryAcquire(scopeUid1)]);
    const winners = [r1, r2].filter((r) => r.ok);
    const losers = [r1, r2].filter((r) => !r.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toEqual([{ ok: false, reason: 'user' }]);

    const firstLease = winners[0].ok ? winners[0].lease : undefined;
    expect(firstLease).toBeDefined();

    // Segundo usuário ocupa a 2ª vaga global; terceiro é bloqueado pelo limite global.
    const u2 = await guardB.tryAcquire(scopeUid2);
    expect(u2.ok).toBe(true);
    expect(await guardA.tryAcquire(scopeUid3)).toEqual({ ok: false, reason: 'global' });

    // Renovação estende TTL e mantém saúde 'healthy'.
    expect(await guardA.renewLease(firstLease!)).toBe(true);
    expect(firstLease!.health).toBe('healthy');
    expect(firstLease!.isProtected).toBe(true);

    // Expiração do lease no PostgreSQL marca 'lost' e libera a vaga para o terceiro usuário.
    await poolB.query(
      "UPDATE concurrency_leases SET acquired_at = NOW() - INTERVAL '2 seconds', heartbeat_at = NOW() - INTERVAL '2 seconds', expires_at = NOW() - INTERVAL '1 second' WHERE id = $1",
      [firstLease!.leaseId]
    );
    expect(await guardA.renewLease(firstLease!)).toBe(false);
    expect(firstLease!.health).toBe('lost');
    expect(firstLease!.signal.aborted).toBe(true);

    const u3 = await guardB.tryAcquire(scopeUid3);
    expect(u3.ok).toBe(true);

    if (u2.ok) await guardB.release(scopeUid2, u2.lease);
    if (u3.ok) await guardB.release(scopeUid3, u3.lease);
    await guardA.release(scopeUid1, firstLease);
  });

  it('persiste e recupera recibos entre processos independentes e aplica limites globais LRU', async () => {
    const storeA = new PgSimulationReceiptStore({
      maxEntries: 2,
      maxTotalBytes: 256,
      ttlMs: 600_000,
      poolFactory: () => poolA,
    });
    const storeB = new PgSimulationReceiptStore({
      maxEntries: 2,
      maxTotalBytes: 256,
      ttlMs: 600_000,
      poolFactory: () => poolB,
    });

    const id1 = `it-rcpt-${crypto.randomUUID()}`;
    const id2 = `it-rcpt-${crypto.randomUUID()}`;
    const id3 = `it-rcpt-${crypto.randomUUID()}`;

    expect((await storeA.record(makeTestReceipt({ engineExecutionId: id1, userId: testUserId, uid: testUid, estimatedBytes: 120 }))).stored).toBe(true);
    const recoveredByB = await storeB.lookupForUser(id1, testUserId, testUid);
    expect(recoveredByB.status).toBe('found');

    await storeA.record(makeTestReceipt({ engineExecutionId: id2, userId: testUserId, uid: testUid, estimatedBytes: 120 }));
    await storeB.record(makeTestReceipt({ engineExecutionId: id3, userId: testUserId, uid: testUid, estimatedBytes: 120 }));

    // Limite global de 2 entradas -> id1 (menos recente) deve ter sido evictado.
    expect((await storeA.lookupForUser(id1, testUserId, testUid)).status).toBe('not_found');
    expect((await storeA.lookupForUser(id2, testUserId, testUid)).status).toBe('found');
    expect((await storeA.lookupForUser(id3, testUserId, testUid)).status).toBe('found');

    const stats = await storeB.getStats();
    expect(stats.maxEntries).toBe(2);
    expect(stats.maxTotalBytes).toBe(256);

    // F-14: o descarte PostgreSQL exige o trio exato (executionId, userId, uid).
    const scopedId = `it-rcpt-scope-${crypto.randomUUID()}`;
    await storeA.record(makeTestReceipt({
      engineExecutionId: scopedId,
      userId: testUserId,
      uid: testUid,
    }));
    expect(await storeB.deleteForUser(scopedId, testUserId + 1, testUid)).toBe(false);
    expect(await storeB.deleteForUser(scopedId, testUserId, `${testUid}-wrong`)).toBe(false);
    expect((await storeA.lookupForUser(scopedId, testUserId, testUid)).status).toBe('found');
    expect(await storeB.deleteForUser(scopedId, testUserId, testUid)).toBe(true);
    expect((await storeA.lookupForUser(scopedId, testUserId, testUid)).status).toBe('not_found');

    await poolA.query(
      'DELETE FROM simulation_execution_receipts WHERE engine_execution_id = ANY($1::text[])',
      [[id1, id2, id3]]
    );
  });

  it('compartilha rate limiting simultâneo e invalidação de cache por epoch entre duas conexões', async () => {
    const prefix = `it551c-${Date.now()}:`;
    const rlA = new PgRateLimitStore({ prefix, windowMs: 60_000, executor: poolA });
    const rlB = new PgRateLimitStore({ prefix, windowMs: 60_000, executor: poolB });

    const hits = await Promise.all([
      rlA.increment('shared-ip'),
      rlB.increment('shared-ip'),
      rlA.increment('shared-ip'),
      rlB.increment('shared-ip'),
    ]);
    expect(hits.map((h) => h.totalHits).sort((a, b) => a - b)).toEqual([1, 2, 3, 4]);
    await rlA.resetAll();

    if (testLotteryId > 0) {
      const cacheA = new PgStatisticsCacheStore({ poolFactory: () => poolA });
      const cacheB = new PgStatisticsCacheStore({ poolFactory: () => poolB });
      const epoch = await cacheA.getEpoch(testLotteryId);
      const desc = cacheA.buildKeyWithEpoch({
        lotteryId: testLotteryId,
        epoch,
        datasetVersion: 'it-v1',
        endpoint: 'overview',
        queryKey: { t: Date.now() },
      });
      expect(await cacheA.set(desc, { ok: true })).toBe(true);
      expect(await cacheB.get(desc)).toEqual({ ok: true });
      await cacheB.invalidateLottery(testLotteryId);
      expect(await cacheA.get(desc)).toBeNull();
    }
  });

  it('executa soft-delete, preserva legados NULL e quarentena 30d, purga pós-quarentena, recupera runs interrompidos e é idempotente', async () => {
    if (testLotteryId <= 0) return;

    const insertSim = async (opts: { status: string; deletedAtExpr: string; retentionExpr: string }) => {
      const res = await poolA.query<{ id: number }>(
        `INSERT INTO simulations (
           user_id, lottery_type_id, public_id, simulation_kind, execution_origin,
           method, iterations_count, parameters, random_seed, status,
           deleted_at, retention_expires_at
         ) VALUES (
           $1, $2, $3, 'legacy_unknown', 'legacy',
           'monte_carlo', 100, '{}'::jsonb, '1', $4,
           ${opts.deletedAtExpr}, ${opts.retentionExpr}
         ) RETURNING id`,
        [testUserId, testLotteryId, crypto.randomUUID(), opts.status]
      );
      const id = Number(res.rows[0].id);
      createdSimIds.push(id);
      return id;
    };

    const expiredId = await insertSim({
      status: 'completed',
      deletedAtExpr: 'NULL',
      retentionExpr: "NOW() - INTERVAL '5 days'",
    });
    const legacyNullId = await insertSim({
      status: 'completed',
      deletedAtExpr: 'NULL',
      retentionExpr: 'NULL',
    });
    const quarantine15dId = await insertSim({
      status: 'deleted',
      deletedAtExpr: "NOW() - INTERVAL '15 days'",
      retentionExpr: "NOW() - INTERVAL '60 days'",
    });
    const purge31dId = await insertSim({
      status: 'deleted',
      deletedAtExpr: "NOW() - INTERVAL '31 days'",
      retentionExpr: "NOW() - INTERVAL '90 days'",
    });

    // Simula execução anterior interrompida com contadores já confirmados.
    const orphanRunId = crypto.randomUUID();
    createdRunIds.push(orphanRunId);
    await poolA.query(
      `INSERT INTO retention_job_runs (
         id, job_type, status, triggered_by, batch_size, max_batches,
         batches_processed, soft_deleted_count, purged_count, ephemeral_cleaned_count, started_at
       ) VALUES ($1, 'full_cycle', 'running', 'cli_cron', 500, 50, 2, 5, 1, 0, NOW() - INTERVAL '1 hour')`,
      [orphanRunId]
    );

    const run1 = await runRetentionJob({
      jobType: 'full_cycle',
      triggeredBy: 'cli_cron',
      batchSize: 50,
      maxBatches: 10,
      poolFactory: () => poolB,
    });
    expect(run1.status).toBe('completed');
    if (run1.status === 'completed') {
      createdRunIds.push(run1.runId);
      expect(run1.recoveredInterruptedRuns).toBeGreaterThanOrEqual(1);
    }

    // Verifica estado final das 4 simulações de teste.
    const check = await poolA.query<{ id: number; status: string; deleted_at: Date | null }>(
      'SELECT id, status, deleted_at FROM simulations WHERE id = ANY($1::int[])',
      [[expiredId, legacyNullId, quarantine15dId, purge31dId]]
    );
    const byId = new Map(check.rows.map((r) => [Number(r.id), r]));
    expect(byId.get(expiredId)?.status).toBe('deleted');
    expect(byId.get(expiredId)?.deleted_at).not.toBeNull();
    expect(byId.get(legacyNullId)?.status).toBe('completed');
    expect(byId.get(legacyNullId)?.deleted_at).toBeNull();
    expect(byId.get(quarantine15dId)?.status).toBe('deleted');
    expect(byId.has(purge31dId)).toBe(false);

    // Verifica recuperação da execução interrompida e preservação dos contadores.
    const orphanRes = await poolA.query<{
      status: string;
      finished_at: Date | null;
      soft_deleted_count: number;
      error_summary: string | null;
    }>(
      'SELECT status, finished_at, soft_deleted_count, error_summary FROM retention_job_runs WHERE id = $1',
      [orphanRunId]
    );
    expect(orphanRes.rows[0].status).toBe('failed');
    expect(orphanRes.rows[0].finished_at).not.toBeNull();
    expect(Number(orphanRes.rows[0].soft_deleted_count)).toBe(5);
    expect(orphanRes.rows[0].error_summary).toContain('INTERRUPTED_RUN_RECOVERED');

    // Privacidade estrita nos audit_logs gravados.
    const auditRes = await poolA.query<{ actor_uid: string | null; ip_address: string | null }>(
      "SELECT actor_uid, ip_address FROM audit_logs WHERE target_entity = 'simulations' AND target_id = ANY($1::text[])",
      [createdRunIds]
    );
    for (const row of auditRes.rows) {
      expect(row.actor_uid).toBeNull();
      expect(row.ip_address).toBeNull();
    }

    // Reexecução imediata deve ser idempotente (nenhuma recuperação duplicada, nenhum registro extra alterado).
    const run2 = await runRetentionJob({
      jobType: 'full_cycle',
      triggeredBy: 'cli_cron',
      batchSize: 50,
      maxBatches: 10,
      poolFactory: () => poolA,
    });
    expect(run2.status).toBe('completed');
    if (run2.status === 'completed') {
      createdRunIds.push(run2.runId);
      expect(run2.recoveredInterruptedRuns).toBe(0);
      expect(run2.softDeletedCount).toBe(0);
      expect(run2.purgedCount).toBe(0);
    }
  });

  it('F-01 PG real: desconexão prematura cancela chamada Python, segura lease até encerrar e bloqueia segunda conexão', async () => {
    const scopeUid = `${testUid}-disconnect`;
    const guardA = new PgSimulationConcurrencyGuard({
      scope: 'python_math',
      maxGlobal: 4,
      maxPerUser: 1,
      leaseTtlMs: 30_000,
      instanceId: 'it-disconnect-a',
      poolFactory: () => poolA,
      enableHeartbeat: false,
    });
    const guardB = new PgSimulationConcurrencyGuard({
      scope: 'python_math',
      maxGlobal: 4,
      maxPerUser: 1,
      leaseTtlMs: 30_000,
      instanceId: 'it-disconnect-b',
      poolFactory: () => poolB,
      enableHeartbeat: false,
    });

    const prevUrl = process.env.MATH_ENGINE_URL;
    const prevToken = process.env.MATH_ENGINE_INTERNAL_TOKEN;
    process.env.MATH_ENGINE_URL = 'http://pg-disconnect-test.invalid';
    process.env.MATH_ENGINE_INTERNAL_TOKEN = 'test-internal-service-token-1234567890-abcdef';

    const originalFetch = globalThis.fetch;
    let startedResolve!: () => void;
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });
    let abortedResolve!: () => void;
    const aborted = new Promise<void>((resolve) => {
      abortedResolve = resolve;
    });
    let finishCleanup!: () => void;
    const cleanupGate = new Promise<void>((resolve) => {
      finishCleanup = resolve;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('http://pg-disconnect-test.invalid/')) {
        startedResolve();
        init?.signal?.addEventListener('abort', () => abortedResolve(), { once: true });
        await cleanupGate;
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      }
      return originalFetch(input, init);
    });
    vi.spyOn(adminAuth, 'verifyIdToken').mockResolvedValue({
      uid: scopeUid,
      email: `${scopeUid}@example.test`,
    } as never);
    vi.spyOn(dbUsers, 'getOrCreateUser').mockResolvedValue({
      id: testUserId,
      uid: scopeUid,
      name: 'PG Disconnect Test',
      email: `${scopeUid}@example.test`,
      status: 'active',
      role: 'user',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const app = express();
    app.use(express.json());
    app.use(
      '/api/math',
      createMathRouter(
        {
          findLotteryById: async () => null,
          findLotteryByCode: async () => null,
          findRuleVersionsByLotteryId: async () => [],
          findTariffVersionsByLotteryId: async () => [],
        },
        { concurrencyGuard: guardA }
      )
    );
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('failed to bind test server');

    try {
      const bodyStr = JSON.stringify({ mode: 'free', universeSize: 60, drawnCount: 6, chosenCount: 6 });
      const clientReq = http.request({
        hostname: '127.0.0.1',
        port: address.port,
        path: '/api/math/python/theoretical',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(bodyStr),
          Authorization: 'Bearer valid-token',
        },
      });
      clientReq.on('error', () => undefined);
      clientReq.write(bodyStr);
      clientReq.end();

      await started;
      clientReq.destroy();
      await aborted;

      // Segunda conexão PostgreSQL independente permanece bloqueada até o término real do cancelamento.
      expect(await guardB.tryAcquire(scopeUid)).toEqual({ ok: false, reason: 'user' });

      finishCleanup();
      await vi.waitFor(
        async () => {
          const snap = await guardB.getSnapshot();
          expect(snap.activeGlobal).toBe(0);
        },
        { timeout: 3_000 }
      );

      const second = await guardB.tryAcquire(scopeUid);
      expect(second.ok).toBe(true);
      if (second.ok) await guardB.release(scopeUid, second.lease);
    } finally {
      finishCleanup();
      vi.restoreAllMocks();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (prevUrl === undefined) delete process.env.MATH_ENGINE_URL;
      else process.env.MATH_ENGINE_URL = prevUrl;
      if (prevToken === undefined) delete process.env.MATH_ENGINE_INTERNAL_TOKEN;
      else process.env.MATH_ENGINE_INTERNAL_TOKEN = prevToken;
    }
  });

  it('F-10 PG real: falha em audit_logs faz rollback da recuperação entre duas conexões e retry conclui sem duplicidade', async () => {
    const orphanRunId = crypto.randomUUID();
    createdRunIds.push(orphanRunId);
    await poolA.query(
      `INSERT INTO retention_job_runs (
         id, job_type, status, triggered_by, batch_size, max_batches,
         batches_processed, soft_deleted_count, purged_count, ephemeral_cleaned_count, started_at
       ) VALUES ($1, 'full_cycle', 'running', 'cli_cron', 500, 50, 2, 11, 3, 0, NOW() - INTERVAL '2 hours')`,
      [orphanRunId]
    );

    const fnName = `fn_fail_audit_it_${Date.now()}`;
    const trigName = `trg_fail_audit_it_${Date.now()}`;
    await poolA.query(`
      CREATE OR REPLACE FUNCTION ${fnName}() RETURNS trigger AS $$
      BEGIN
        IF NEW.operation = 'RETENTION_JOB_RECOVERED' AND NEW.target_id = '${orphanRunId}' THEN
          RAISE EXCEPTION 'IT_SIMULATED_AUDIT_FAILURE';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);
    await poolA.query(`
      CREATE TRIGGER ${trigName}
      BEFORE INSERT ON audit_logs
      FOR EACH ROW EXECUTE FUNCTION ${fnName}();
    `);

    try {
      await expect(
        runRetentionJob({
          jobType: 'ephemeral_state_cleanup',
          triggeredBy: 'cli_cron',
          poolFactory: () => poolB,
        })
      ).rejects.toThrow('IT_SIMULATED_AUDIT_FAILURE');

      // Verifica em poolA (outra conexão) que houve rollback integral.
      const afterFail = await poolA.query<{ status: string; finished_at: Date | null }>(
        'SELECT status, finished_at FROM retention_job_runs WHERE id = $1',
        [orphanRunId]
      );
      expect(afterFail.rows[0].status).toBe('running');
      expect(afterFail.rows[0].finished_at).toBeNull();

      const auditsAfterFail = await poolA.query<{ cnt: string }>(
        "SELECT COUNT(*)::text AS cnt FROM audit_logs WHERE operation = 'RETENTION_JOB_RECOVERED' AND target_id = $1",
        [orphanRunId]
      );
      expect(Number(auditsAfterFail.rows[0].cnt)).toBe(0);
    } finally {
      await poolA.query(`DROP TRIGGER IF EXISTS ${trigName} ON audit_logs`).catch(() => undefined);
      await poolA.query(`DROP FUNCTION IF EXISTS ${fnName}()`).catch(() => undefined);
    }

    // Retry após restaurar audit_logs recupera em uma única transação e gera 1 auditoria.
    const retryRun = await runRetentionJob({
      jobType: 'ephemeral_state_cleanup',
      triggeredBy: 'cli_cron',
      poolFactory: () => poolB,
    });
    expect(retryRun.status).toBe('completed');
    if (retryRun.status === 'completed') {
      createdRunIds.push(retryRun.runId);
      expect(retryRun.recoveredInterruptedRuns).toBeGreaterThanOrEqual(1);
    }

    const afterRetry = await poolA.query<{ status: string; soft_deleted_count: number; purged_count: number }>(
      'SELECT status, soft_deleted_count, purged_count FROM retention_job_runs WHERE id = $1',
      [orphanRunId]
    );
    expect(afterRetry.rows[0].status).toBe('failed');
    expect(Number(afterRetry.rows[0].soft_deleted_count)).toBe(11);
    expect(Number(afterRetry.rows[0].purged_count)).toBe(3);

    const auditsAfterRetry = await poolA.query<{ cnt: string }>(
      "SELECT COUNT(*)::text AS cnt FROM audit_logs WHERE operation = 'RETENTION_JOB_RECOVERED' AND target_id = $1",
      [orphanRunId]
    );
    expect(Number(auditsAfterRetry.rows[0].cnt)).toBe(1);
  });
});

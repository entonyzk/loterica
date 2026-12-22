import http from 'node:http';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Pool, PoolClient } from 'pg';
import {
  ConcurrencyStorageError,
  PgSimulationConcurrencyGuard,
} from '../../server/modules/shared-state/pg-concurrency-guard.ts';
import {
  PgRateLimitStore,
  RateLimitStoreError,
} from '../../server/modules/shared-state/pg-rate-limit-store.ts';
import {
  PgSimulationReceiptStore,
  ReceiptStorageError,
} from '../../server/modules/simulation-persistence/pg-receipt-store.ts';
import type { SimulationExecutionReceipt } from '../../server/modules/simulation-persistence/receipt-store.ts';
import { PgStatisticsCacheStore } from '../../server/modules/statistics/pg-cache.ts';
import { createMathRouter } from '../../server/modules/math-bridge/router.ts';
import { SimulationHistoryError, saveSimulationToHistory } from '../../server/modules/simulation-persistence/history-service.ts';
import * as dbUsers from '../../src/db/users.ts';
import { adminAuth } from '../../src/lib/firebase-admin.ts';

/**
 * Fake PostgreSQL em memória que compartilha estado entre múltiplas "instâncias"
 * da aplicação e suporta relógio controlável e injeção de falhas explícitas.
 */
class FakeSharedPostgres {
  public nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
  public failNext = false;
  public failMessage = 'Simulated PostgreSQL connection refused';

  public leases = new Map<
    string,
    { id: string; scope: string; uid: string; instance_id: string; acquired_at: Date; heartbeat_at: Date; expires_at: Date }
  >();

  public receipts = new Map<
    string,
    {
      engine_execution_id: string;
      user_id: number;
      uid: string;
      payload_json: unknown;
      estimated_bytes: number;
      created_at: Date;
      expires_at: Date;
      last_accessed_at: Date;
    }
  >();

  public rateLimits = new Map<string, { key: string; hits: number; reset_time: Date; updated_at: Date }>();
  public statsEpochs = new Map<number, number>();
  public statsEntries = new Map<
    string,
    { cache_key: string; lottery_type_id: number; epoch: number; payload: unknown; created_at: Date; expires_at: Date }
  >();

  private tickSeq = 0;

  private checkFailure() {
    if (this.failNext) {
      throw new Error(this.failMessage);
    }
  }

  private now(): Date {
    return new Date(this.nowMs);
  }

  private monotonicNow(): Date {
    this.tickSeq += 1;
    return new Date(this.nowMs + this.tickSeq);
  }

  public advanceMs(ms: number) {
    this.nowMs += ms;
  }

  public async query<T = Record<string, unknown>>(
    text: string,
    values: unknown[] = []
  ): Promise<{ rows: T[]; rowCount: number }> {
    const sql = text.replace(/\s+/g, ' ').trim();
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
      return { rows: [], rowCount: 0 };
    }
    this.checkFailure();
    if (sql.startsWith('SELECT pg_advisory_xact_lock')) {
      return { rows: [], rowCount: 0 };
    }

    // --- concurrency_leases ---
    if (sql.startsWith('DELETE FROM concurrency_leases WHERE scope = $1 AND expires_at <= NOW()')) {
      const scope = String(values[0]);
      let removed = 0;
      for (const [id, row] of this.leases) {
        if (row.scope === scope && row.expires_at.getTime() <= this.nowMs) {
          this.leases.delete(id);
          removed += 1;
        }
      }
      return { rows: [], rowCount: removed };
    }
    if (
      sql.startsWith(
        'SELECT COUNT(*)::text AS cnt FROM concurrency_leases WHERE scope = $1 AND uid = $2 AND expires_at > NOW()'
      )
    ) {
      const [scope, uid] = [String(values[0]), String(values[1])];
      let cnt = 0;
      for (const row of this.leases.values()) {
        if (row.scope === scope && row.uid === uid && row.expires_at.getTime() > this.nowMs) cnt += 1;
      }
      return { rows: [{ cnt: String(cnt) } as unknown as T], rowCount: 1 };
    }
    if (
      sql.startsWith(
        'SELECT COUNT(*)::text AS cnt FROM concurrency_leases WHERE scope = $1 AND expires_at > NOW()'
      )
    ) {
      const scope = String(values[0]);
      let cnt = 0;
      for (const row of this.leases.values()) {
        if (row.scope === scope && row.expires_at.getTime() > this.nowMs) cnt += 1;
      }
      return { rows: [{ cnt: String(cnt) } as unknown as T], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO concurrency_leases')) {
      const [id, scope, uid, instanceId, ttlMs] = [
        String(values[0]),
        String(values[1]),
        String(values[2]),
        String(values[3]),
        Number(values[4]),
      ];
      const now = this.now();
      const expiresAt = new Date(this.nowMs + ttlMs);
      this.leases.set(id, {
        id,
        scope,
        uid,
        instance_id: instanceId,
        acquired_at: now,
        heartbeat_at: now,
        expires_at: expiresAt,
      });
      return { rows: [{ expires_at: expiresAt } as unknown as T], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE concurrency_leases SET heartbeat_at = NOW()')) {
      const [id, uid, scope, ttlMs] = [
        String(values[0]),
        String(values[1]),
        String(values[2]),
        Number(values[3]),
      ];
      const row = this.leases.get(id);
      if (!row || row.uid !== uid || row.scope !== scope || row.expires_at.getTime() <= this.nowMs) {
        return { rows: [], rowCount: 0 };
      }
      row.heartbeat_at = this.now();
      row.expires_at = new Date(this.nowMs + ttlMs);
      return { rows: [{ expires_at: row.expires_at } as unknown as T], rowCount: 1 };
    }
    if (sql.startsWith('DELETE FROM concurrency_leases WHERE id = $1 AND uid = $2 AND scope = $3')) {
      const [id, uid, scope] = [String(values[0]), String(values[1]), String(values[2])];
      const row = this.leases.get(id);
      if (row && row.uid === uid && row.scope === scope) {
        this.leases.delete(id);
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('COUNT(DISTINCT uid)::text AS active_users FROM concurrency_leases')) {
      const scope = String(values[0]);
      const users = new Set<string>();
      let global = 0;
      for (const row of this.leases.values()) {
        if (row.scope === scope && row.expires_at.getTime() > this.nowMs) {
          global += 1;
          users.add(row.uid);
        }
      }
      return {
        rows: [{ active_global: String(global), active_users: String(users.size) } as unknown as T],
        rowCount: 1,
      };
    }

    // --- simulation_execution_receipts ---
    if (sql === 'DELETE FROM simulation_execution_receipts WHERE expires_at <= NOW()') {
      let removed = 0;
      for (const [id, row] of this.receipts) {
        if (row.expires_at.getTime() <= this.nowMs) {
          this.receipts.delete(id);
          removed += 1;
        }
      }
      return { rows: [], rowCount: removed };
    }
    if (
      sql.startsWith(
        'SELECT user_id, uid, estimated_bytes FROM simulation_execution_receipts WHERE engine_execution_id = $1'
      )
    ) {
      const row = this.receipts.get(String(values[0]));
      if (!row) return { rows: [], rowCount: 0 };
      return {
        rows: [{ user_id: row.user_id, uid: row.uid, estimated_bytes: row.estimated_bytes } as unknown as T],
        rowCount: 1,
      };
    }
    if (sql.startsWith('DELETE FROM simulation_execution_receipts WHERE engine_execution_id = $1 AND expires_at <= NOW()')) {
      const id = String(values[0]);
      const row = this.receipts.get(id);
      if (row && row.expires_at.getTime() <= this.nowMs) {
        this.receipts.delete(id);
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('DELETE FROM simulation_execution_receipts WHERE engine_execution_id = $1')) {
      const existed = this.receipts.delete(String(values[0]));
      return { rows: [], rowCount: existed ? 1 : 0 };
    }
    if (sql.startsWith('SELECT COUNT(*)::text AS cnt, COALESCE(SUM(estimated_bytes), 0)::text AS total_bytes FROM simulation_execution_receipts')) {
      const onlyValid = sql.includes('WHERE expires_at > NOW()');
      let cnt = 0;
      let total = 0;
      for (const row of this.receipts.values()) {
        if (!onlyValid || row.expires_at.getTime() > this.nowMs) {
          cnt += 1;
          total += row.estimated_bytes;
        }
      }
      return { rows: [{ cnt: String(cnt), total_bytes: String(total) } as unknown as T], rowCount: 1 };
    }
    if (sql.startsWith('SELECT engine_execution_id, estimated_bytes FROM simulation_execution_receipts ORDER BY last_accessed_at ASC')) {
      const sorted = Array.from(this.receipts.values()).sort((a, b) => {
        const dt = a.last_accessed_at.getTime() - b.last_accessed_at.getTime();
        if (dt !== 0) return dt;
        const ct = a.created_at.getTime() - b.created_at.getTime();
        if (ct !== 0) return ct;
        return a.engine_execution_id.localeCompare(b.engine_execution_id);
      });
      return {
        rows: sorted.map((r) => ({
          engine_execution_id: r.engine_execution_id,
          estimated_bytes: r.estimated_bytes,
        })) as unknown as T[],
        rowCount: sorted.length,
      };
    }
    if (sql.startsWith('DELETE FROM simulation_execution_receipts WHERE engine_execution_id = ANY($1::text[])')) {
      const ids = (values[0] as string[]) ?? [];
      let removed = 0;
      for (const id of ids) {
        if (this.receipts.delete(id)) removed += 1;
      }
      return { rows: [], rowCount: removed };
    }
    if (sql.startsWith('INSERT INTO simulation_execution_receipts')) {
      const [id, userId, uid, payloadRaw, estimatedBytes, ttlMs] = [
        String(values[0]),
        Number(values[1]),
        String(values[2]),
        String(values[3]),
        Number(values[4]),
        Number(values[5]),
      ];
      const ts = this.monotonicNow();
      this.receipts.set(id, {
        engine_execution_id: id,
        user_id: userId,
        uid,
        payload_json: JSON.parse(payloadRaw),
        estimated_bytes: estimatedBytes,
        created_at: ts,
        expires_at: new Date(this.nowMs + ttlMs),
        last_accessed_at: ts,
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('FROM simulation_execution_receipts WHERE engine_execution_id = $1') && sql.includes('AS is_expired')) {
      const row = this.receipts.get(String(values[0]));
      if (!row) return { rows: [], rowCount: 0 };
      return {
        rows: [
          {
            user_id: row.user_id,
            uid: row.uid,
            payload_json: row.payload_json,
            estimated_bytes: row.estimated_bytes,
            created_at: row.created_at,
            expires_at: row.expires_at,
            is_expired: row.expires_at.getTime() <= this.nowMs,
          } as unknown as T,
        ],
        rowCount: 1,
      };
    }
    if (sql.startsWith('UPDATE simulation_execution_receipts SET last_accessed_at = NOW()')) {
      const [id, userId] = [String(values[0]), Number(values[1])];
      const row = this.receipts.get(id);
      if (row && row.user_id === userId) {
        row.last_accessed_at = this.monotonicNow();
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }

    // --- rate_limit_buckets ---
    if (sql.startsWith('SELECT hits, reset_time FROM rate_limit_buckets WHERE key = $1 AND reset_time > NOW()')) {
      const row = this.rateLimits.get(String(values[0]));
      if (!row || row.reset_time.getTime() <= this.nowMs) return { rows: [], rowCount: 0 };
      return { rows: [{ hits: row.hits, reset_time: row.reset_time } as unknown as T], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO rate_limit_buckets')) {
      const [key, windowMs] = [String(values[0]), Number(values[1])];
      const existing = this.rateLimits.get(key);
      if (!existing || existing.reset_time.getTime() <= this.nowMs) {
        const next = {
          key,
          hits: 1,
          reset_time: new Date(this.nowMs + windowMs),
          updated_at: this.now(),
        };
        this.rateLimits.set(key, next);
        return { rows: [{ hits: next.hits, reset_time: next.reset_time } as unknown as T], rowCount: 1 };
      }
      existing.hits += 1;
      existing.updated_at = this.now();
      return { rows: [{ hits: existing.hits, reset_time: existing.reset_time } as unknown as T], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE rate_limit_buckets SET hits = GREATEST(hits - 1, 0)')) {
      const row = this.rateLimits.get(String(values[0]));
      if (row && row.reset_time.getTime() > this.nowMs) {
        row.hits = Math.max(row.hits - 1, 0);
        row.updated_at = this.now();
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('DELETE FROM rate_limit_buckets WHERE key = $1')) {
      return { rows: [], rowCount: this.rateLimits.delete(String(values[0])) ? 1 : 0 };
    }
    if (sql.startsWith('DELETE FROM rate_limit_buckets WHERE key LIKE $1')) {
      const pattern = String(values[0]).replace(/%$/, '').replace(/\\([%_\\])/g, '$1');
      let removed = 0;
      for (const k of Array.from(this.rateLimits.keys())) {
        if (k.startsWith(pattern)) {
          this.rateLimits.delete(k);
          removed += 1;
        }
      }
      return { rows: [], rowCount: removed };
    }

    // --- statistics_cache_epochs / entries ---
    if (sql.startsWith('SELECT epoch FROM statistics_cache_epochs WHERE lottery_type_id = $1')) {
      const lotteryId = Number(values[0]);
      if (!this.statsEpochs.has(lotteryId)) return { rows: [], rowCount: 0 };
      return { rows: [{ epoch: this.statsEpochs.get(lotteryId)! } as unknown as T], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO statistics_cache_epochs')) {
      const lotteryId = Number(values[0]);
      const next = (this.statsEpochs.get(lotteryId) ?? 0) + 1;
      this.statsEpochs.set(lotteryId, next);
      return { rows: [{ epoch: next } as unknown as T], rowCount: 1 };
    }
    if (sql.startsWith('DELETE FROM statistics_cache_entries WHERE lottery_type_id = $1')) {
      const lotteryId = Number(values[0]);
      let removed = 0;
      for (const [k, v] of this.statsEntries) {
        if (v.lottery_type_id === lotteryId) {
          this.statsEntries.delete(k);
          removed += 1;
        }
      }
      return { rows: [], rowCount: removed };
    }
    if (sql.startsWith('DELETE FROM statistics_cache_entries WHERE expires_at <= NOW()')) {
      let removed = 0;
      for (const [k, v] of this.statsEntries) {
        if (v.expires_at.getTime() <= this.nowMs) {
          this.statsEntries.delete(k);
          removed += 1;
        }
      }
      return { rows: [], rowCount: removed };
    }
    if (sql.startsWith('DELETE FROM statistics_cache_entries WHERE cache_key = $1')) {
      return { rows: [], rowCount: this.statsEntries.delete(String(values[0])) ? 1 : 0 };
    }
    if (sql.includes('FROM statistics_cache_entries e LEFT JOIN statistics_cache_epochs ep')) {
      const row = this.statsEntries.get(String(values[0]));
      if (!row) return { rows: [], rowCount: 0 };
      return {
        rows: [
          {
            payload: row.payload,
            entry_epoch: row.epoch,
            current_epoch: this.statsEpochs.get(row.lottery_type_id) ?? 0,
            is_expired: row.expires_at.getTime() <= this.nowMs,
          } as unknown as T,
        ],
        rowCount: 1,
      };
    }
    if (sql.startsWith('SELECT COUNT(*)::text AS cnt FROM statistics_cache_entries WHERE cache_key <> $1')) {
      const excludeKey = String(values[0]);
      let cnt = 0;
      for (const k of this.statsEntries.keys()) {
        if (k !== excludeKey) cnt += 1;
      }
      return { rows: [{ cnt: String(cnt) } as unknown as T], rowCount: 1 };
    }
    if (sql.startsWith('WITH oldest AS ( SELECT cache_key FROM statistics_cache_entries')) {
      const [excludeKey, excess] = [String(values[0]), Number(values[1])];
      const candidates = Array.from(this.statsEntries.values())
        .filter((v) => v.cache_key !== excludeKey)
        .sort((a, b) => a.created_at.getTime() - b.created_at.getTime() || a.cache_key.localeCompare(b.cache_key))
        .slice(0, excess);
      for (const c of candidates) {
        this.statsEntries.delete(c.cache_key);
      }
      return { rows: [], rowCount: candidates.length };
    }
    if (sql.startsWith('INSERT INTO statistics_cache_entries')) {
      const [key, lotteryId, epoch, payloadRaw, ttlMs] = [
        String(values[0]),
        Number(values[1]),
        Number(values[2]),
        String(values[3]),
        Number(values[4]),
      ];
      const ts = this.monotonicNow();
      this.statsEntries.set(key, {
        cache_key: key,
        lottery_type_id: lotteryId,
        epoch,
        payload: JSON.parse(payloadRaw),
        created_at: ts,
        expires_at: new Date(this.nowMs + ttlMs),
      });
      return { rows: [], rowCount: 1 };
    }

    throw new Error(`Unhandled fake SQL: ${sql}`);
  }

  public asPool(): Pick<Pool, 'connect' | 'query'> {
    const queryFn = ((text: string, values?: unknown[]) => this.query(text, values)) as Pool['query'];
    return {
      query: queryFn,
      connect: async () =>
        ({
          query: queryFn,
          release: () => undefined,
        }) as unknown as PoolClient,
    };
  }
}

function makeReceipt(overrides: Partial<SimulationExecutionReceipt> = {}): SimulationExecutionReceipt {
  const now = new Date('2026-06-01T12:00:00.000Z');
  return {
    userId: 101,
    uid: 'uid-alice',
    simulationKind: 'monte_carlo',
    engineExecutionId: 'exec-1',
    lotteryId: 1,
    lotteryCode: 'mega-sena',
    ruleVersionId: 10,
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
    resultPayloadBytes: 128,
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
    durationMs: 25,
    executedAtUtc: now,
    createdAtMs: now.getTime(),
    expiresAtMs: now.getTime() + 600_000,
    estimatedBytes: 100,
    ...overrides,
  };
}

async function startTestServer(app: express.Express) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to start test HTTP server');
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('Etapa 5.5.1-C (F-01) — Estado compartilhado via PostgreSQL', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('compartilha leases de concorrência entre duas instâncias e respeita limites global/usuário e owner-scoped release', async () => {
    const fakeDb = new FakeSharedPostgres();
    const instanceA = new PgSimulationConcurrencyGuard({
      scope: 'simulations',
      maxGlobal: 2,
      maxPerUser: 1,
      leaseTtlMs: 90_000,
      instanceId: 'instance-a',
      poolFactory: () => fakeDb.asPool(),
      enableHeartbeat: false,
      nowFn: () => fakeDb.nowMs,
    });
    const instanceB = new PgSimulationConcurrencyGuard({
      scope: 'simulations',
      maxGlobal: 2,
      maxPerUser: 1,
      leaseTtlMs: 90_000,
      instanceId: 'instance-b',
      poolFactory: () => fakeDb.asPool(),
      enableHeartbeat: false,
      nowFn: () => fakeDb.nowMs,
    });

    const a1 = await instanceA.tryAcquire('user-1');
    expect(a1.ok).toBe(true);
    if (!a1.ok) return;
    expect(a1.lease.health).toBe('healthy');
    expect(a1.lease.isProtected).toBe(true);

    // Mesmo usuário em outra instância deve ser bloqueado.
    const b1SameUser = await instanceB.tryAcquire('user-1');
    expect(b1SameUser).toEqual({ ok: false, reason: 'user' });

    // Outro usuário ocupa a segunda vaga global.
    const b2 = await instanceB.tryAcquire('user-2');
    expect(b2.ok).toBe(true);
    if (!b2.ok) return;

    // Terceiro usuário atinge limite global.
    const a3 = await instanceA.tryAcquire('user-3');
    expect(a3).toEqual({ ok: false, reason: 'global' });

    // Tentar liberar o lease de user-1 usando um leaseId forjado/errado não remove a vaga ativa.
    await instanceB.release('user-1', { ...a1.lease, leaseId: '00000000-0000-0000-0000-000000000000' });
    expect((await instanceA.getSnapshot()).activeGlobal).toBe(2);

    // Após "reinicialização" (nova instância), o lease ainda é enxergado.
    const restarted = new PgSimulationConcurrencyGuard({
      scope: 'simulations',
      maxGlobal: 2,
      maxPerUser: 1,
      poolFactory: () => fakeDb.asPool(),
      enableHeartbeat: false,
      nowFn: () => fakeDb.nowMs,
    });
    expect((await restarted.getSnapshot()).activeGlobal).toBe(2);

    // Expiração do TTL permite retomada automática da vaga abandonada.
    fakeDb.advanceMs(95_000);
    expect(await instanceA.renewLease(a1.lease)).toBe(false);
    expect(a1.lease.health).toBe('lost');
    expect(a1.lease.lossReason).toBe('LEASE_EXPIRED_OR_REMOVED');
    expect(a1.lease.isProtected).toBe(false);
    expect(a1.lease.signal.aborted).toBe(true);
    const a3AfterExpiry = await instanceA.tryAcquire('user-3');
    expect(a3AfterExpiry.ok).toBe(true);
    if (a3AfterExpiry.ok) {
      await instanceA.release('user-3', a3AfterExpiry.lease);
    }
  });

  it('renova leases ativos via heartbeat e encerra o timer na liberação', async () => {
    vi.useFakeTimers();
    const fakeDb = new FakeSharedPostgres();
    const guard = new PgSimulationConcurrencyGuard({
      scope: 'python_math',
      maxGlobal: 6,
      maxPerUser: 2,
      leaseTtlMs: 10_000,
      heartbeatIntervalMs: 2_000,
      poolFactory: () => fakeDb.asPool(),
      enableHeartbeat: true,
      nowFn: () => fakeDb.nowMs,
    });
    const renewSpy = vi.spyOn(guard, 'renewLease');

    const acquired = await guard.tryAcquire('user-hb');
    expect(acquired.ok).toBe(true);
    if (!acquired.ok) return;

    await vi.advanceTimersByTimeAsync(2_100);
    expect(renewSpy).toHaveBeenCalledTimes(1);
    expect(acquired.lease.health).toBe('healthy');
    expect(acquired.lease.isProtected).toBe(true);
    expect(acquired.lease.consecutiveHeartbeatFailures).toBe(0);

    await guard.release('user-hb', acquired.lease);
    expect(acquired.lease.isReleased).toBe(true);
    expect(acquired.lease.health).toBe('released');
    await vi.advanceTimersByTimeAsync(6_000);
    expect(renewSpy).toHaveBeenCalledTimes(1);
  });

  it('diferencia falha transitória de perda confirmada, recupera após falha e esgota retentativas com cancelamento', async () => {
    vi.useFakeTimers();
    const fakeDb = new FakeSharedPostgres();
    const guard = new PgSimulationConcurrencyGuard({
      scope: 'python_math',
      maxGlobal: 6,
      maxPerUser: 2,
      leaseTtlMs: 20_000,
      heartbeatIntervalMs: 2_000,
      maxConsecutiveHeartbeatFailures: 2,
      renewalSafetyMarginMs: 3_000,
      poolFactory: () => fakeDb.asPool(),
      enableHeartbeat: true,
      nowFn: () => fakeDb.nowMs,
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const acquired = await guard.tryAcquire('user-transient');
    expect(acquired.ok).toBe(true);
    if (!acquired.ok) return;
    const lostEvents: string[] = [];
    acquired.lease.onLost((reason) => lostEvents.push(reason));

    // 1) Falha transitória única -> estado 'degraded', não protegido, sem abortar prematuramente.
    fakeDb.failNext = true;
    await vi.advanceTimersByTimeAsync(2_100);
    expect(acquired.lease.health).toBe('degraded');
    expect(acquired.lease.isProtected).toBe(false);
    expect(acquired.lease.isLost).toBe(false);
    expect(acquired.lease.consecutiveHeartbeatFailures).toBe(1);
    expect(acquired.lease.lastHeartbeatError).toContain('Simulated PostgreSQL');
    expect(acquired.lease.signal.aborted).toBe(false);

    // 2) Recuperação após falha transitória -> volta a 'healthy' e zera contador.
    fakeDb.failNext = false;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(acquired.lease.health).toBe('healthy');
    expect(acquired.lease.isProtected).toBe(true);
    expect(acquired.lease.consecutiveHeartbeatFailures).toBe(0);
    expect(acquired.lease.lastHeartbeatError).toBeNull();
    expect(acquired.lease.signal.aborted).toBe(false);

    // 3) Duas falhas transitórias consecutivas atingem o limite -> 'lost' + AbortSignal.
    fakeDb.failNext = true;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(acquired.lease.health).toBe('degraded');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(acquired.lease.health).toBe('lost');
    expect(acquired.lease.lossReason).toBe('HEARTBEAT_CONNECTION_EXHAUSTED');
    expect(acquired.lease.isLost).toBe(true);
    expect(acquired.lease.isProtected).toBe(false);
    expect(acquired.lease.signal.aborted).toBe(true);
    expect(lostEvents).toEqual(['HEARTBEAT_CONNECTION_EXHAUSTED']);
    expect(() => acquired.lease.assertHealthy()).toThrow(/Limite de 2 falhas/);

    // 4) Falha próxima ao vencimento do TTL cancela imediatamente mesmo na 1ª falha.
    fakeDb.failNext = false;
    const nearExpiry = await guard.tryAcquire('user-margin');
    expect(nearExpiry.ok).toBe(true);
    if (!nearExpiry.ok) return;
    fakeDb.advanceMs(18_000); // restam 2s < safetyMarginMs (3s)
    fakeDb.failNext = true;
    await expect(guard.renewLease(nearExpiry.lease)).rejects.toBeInstanceOf(ConcurrencyStorageError);
    expect(nearExpiry.lease.health).toBe('lost');
    expect(nearExpiry.lease.lossReason).toBe('LEASE_TTL_ELAPSED_WITHOUT_RENEWAL');
    expect(nearExpiry.lease.signal.aborted).toBe(true);

    // 5) Liberação idempotente após cancelamento não lança erro.
    fakeDb.failNext = false;
    await guard.release('user-transient', acquired.lease);
    await guard.release('user-transient', acquired.lease);
    expect(acquired.lease.isReleased).toBe(true);
    expect(acquired.lease.health).toBe('lost');
    expect(errorSpy).toHaveBeenCalled();
  });

  it('detecta remoção externa do lease, aborta chamada HTTP matemática em voo e libera de forma idempotente sem afetar outra execução', async () => {
    const fakeDb = new FakeSharedPostgres();
    const guard = new PgSimulationConcurrencyGuard({
      scope: 'python_math',
      maxGlobal: 4,
      maxPerUser: 1,
      leaseTtlMs: 30_000,
      heartbeatIntervalMs: 1_000,
      poolFactory: () => fakeDb.asPool(),
      enableHeartbeat: false,
      nowFn: () => fakeDb.nowMs,
    });

    // Outro usuário ocupa outra vaga; jamais pode ser liberada pelo release da alice.
    const other = await guard.tryAcquire('uid-bob');
    expect(other.ok).toBe(true);

    const prevUrl = process.env.MATH_ENGINE_URL;
    const prevToken = process.env.MATH_ENGINE_INTERNAL_TOKEN;
    let markPythonRequestArrived!: () => void;
    const pythonRequestArrived = new Promise<void>((resolve) => {
      markPythonRequestArrived = resolve;
    });
    const slowPythonServer = http.createServer((_req, res) => {
      markPythonRequestArrived();
      // Mantém a conexão aberta para simular operação matemática longa.
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const timer = setTimeout(() => {
        res.end(JSON.stringify({ ok: true }));
      }, 5_000);
      _req.on('close', () => clearTimeout(timer));
    });
    await new Promise<void>((resolve) => slowPythonServer.listen(0, '127.0.0.1', resolve));
    const slowAddr = slowPythonServer.address();
    if (!slowAddr || typeof slowAddr === 'string') throw new Error('slow server error');
    process.env.MATH_ENGINE_URL = `http://127.0.0.1:${slowAddr.port}`;
    process.env.MATH_ENGINE_INTERNAL_TOKEN = 'test-internal-service-token-1234567890-abcdef';

    vi.spyOn(adminAuth, 'verifyIdToken').mockResolvedValue({
      uid: 'uid-alice',
      email: 'alice@example.com',
    } as never);
    vi.spyOn(dbUsers, 'getOrCreateUser').mockResolvedValue({
      id: 1,
      uid: 'uid-alice',
      name: 'Alice',
      email: 'alice@example.com',
      status: 'active',
      role: 'user',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const acquiredLeases: Array<import('../../server/modules/shared-state/pg-concurrency-guard.ts').ConcurrencyLeaseHandle> = [];
    const wrappedGuard = {
      async tryAcquire(uid: string) {
        const res = await guard.tryAcquire(uid);
        if (res.ok) acquiredLeases.push(res.lease);
        return res;
      },
      release: (uid: string, lease?: import('../../server/modules/shared-state/pg-concurrency-guard.ts').ConcurrencyLeaseHandle) =>
        guard.release(uid, lease),
      getSnapshot: () => guard.getSnapshot(),
    };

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
        { concurrencyGuard: wrappedGuard }
      )
    );
    const srv = await startTestServer(app);
    try {
      const fetchPromise = fetch(`${srv.baseUrl}/api/math/python/theoretical`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid-token',
        },
        body: JSON.stringify({
          mode: 'free',
          universeSize: 60,
          drawnCount: 6,
          chosenCount: 6,
        }),
      });

      // Aguarda deterministicamente a requisição HTTP atingir o motor Python simulado (em voo).
      await Promise.race([
        pythonRequestArrived,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Requisição não chegou ao servidor Python simulado a tempo.')), 2_000)
        ),
      ]);
      expect(acquiredLeases.length).toBe(1);
      const aliceLease = acquiredLeases[0];
      expect(aliceLease.isReleased).toBe(false);

      // Remove externamente o lease da alice no banco.
      fakeDb.leases.delete(aliceLease.leaseId);
      const renewed = await guard.renewLease(aliceLease);
      expect(renewed).toBe(false);
      expect(aliceLease.health).toBe('lost');
      expect(aliceLease.lossReason).toBe('LEASE_EXPIRED_OR_REMOVED');
      expect(aliceLease.signal.aborted).toBe(true);

      const res = await fetchPromise;
      expect(res.status).toBe(503);
      const body = (await res.json()) as { error: string; reason: string };
      expect(body.error).toBe('CONCURRENCY_LEASE_LOST');
      expect(body.reason).toBe('LEASE_EXPIRED_OR_REMOVED');

      // Liberação repetida após cancelamento é idempotente e preserva o lease do bob.
      await guard.release('uid-alice', aliceLease);
      await guard.release('uid-alice', aliceLease);
      expect(aliceLease.isReleased).toBe(true);
      expect((await guard.getSnapshot()).activeGlobal).toBe(1);
      if (other.ok) {
        expect(fakeDb.leases.has(other.lease.leaseId)).toBe(true);
        await guard.release('uid-bob', other.lease);
      }
      expect((await guard.getSnapshot()).activeGlobal).toBe(0);
    } finally {
      await srv.close();
      await new Promise<void>((resolve) => slowPythonServer.close(() => resolve()));
      if (prevUrl === undefined) delete process.env.MATH_ENGINE_URL;
      else process.env.MATH_ENGINE_URL = prevUrl;
      if (prevToken === undefined) delete process.env.MATH_ENGINE_INTERNAL_TOKEN;
      else process.env.MATH_ENGINE_INTERNAL_TOKEN = prevToken;
    }
  });

  it('falha explicitamente com 503 (nunca bypass) quando PostgreSQL de concorrência está indisponível', async () => {
    const fakeDb = new FakeSharedPostgres();
    fakeDb.failNext = true;
    const guard = new PgSimulationConcurrencyGuard({
      scope: 'python_math',
      maxGlobal: 6,
      maxPerUser: 2,
      poolFactory: () => fakeDb.asPool(),
      enableHeartbeat: false,
    });

    await expect(guard.tryAcquire('user-1')).rejects.toBeInstanceOf(ConcurrencyStorageError);

    vi.spyOn(adminAuth, 'verifyIdToken').mockResolvedValue({
      uid: 'uid-alice',
      email: 'alice@example.com',
    } as never);
    vi.spyOn(dbUsers, 'getOrCreateUser').mockResolvedValue({
      id: 1,
      uid: 'uid-alice',
      name: 'Alice',
      email: 'alice@example.com',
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
        { concurrencyGuard: guard }
      )
    );
    const srv = await startTestServer(app);
    try {
      const res = await fetch(`${srv.baseUrl}/api/math/python/theoretical`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid-token',
        },
        body: JSON.stringify({
          mode: 'free',
          universeSize: 60,
          drawnCount: 6,
          chosenCount: 6,
        }),
      });
      expect(res.status).toBe(503);
      const body = (await res.json()) as { error: string };
      expect(body.error).toBe('CONCURRENCY_STORAGE_UNAVAILABLE');
    } finally {
      await srv.close();
    }
  });

  it('persiste recibos entre instâncias, impõe LRU (contagem e bytes), TTL de 10 min e isolamento estrito entre usuários', async () => {
    const fakeDb = new FakeSharedPostgres();
    const storeA = new PgSimulationReceiptStore({
      maxEntries: 3,
      maxTotalBytes: 250,
      ttlMs: 600_000,
      poolFactory: () => fakeDb.asPool(),
    });
    const storeB = new PgSimulationReceiptStore({
      maxEntries: 3,
      maxTotalBytes: 250,
      ttlMs: 600_000,
      poolFactory: () => fakeDb.asPool(),
    });

    // Store A grava, Store B (outra instância) lê.
    expect((await storeA.record(makeReceipt({ engineExecutionId: 'r1', estimatedBytes: 100 }))).stored).toBe(true);
    const fromB = await storeB.lookupForUser('r1', 101, 'uid-alice');
    expect(fromB.status).toBe('found');

    // Outro usuário não consegue ler nem sobrescrever.
    const mismatch = await storeB.lookupForUser('r1', 202, 'uid-bob');
    expect(mismatch.status).toBe('owner_mismatch');
    await expect(
      storeB.record(makeReceipt({ engineExecutionId: 'r1', userId: 202, uid: 'uid-bob', estimatedBytes: 100 }))
    ).rejects.toBeInstanceOf(ReceiptStorageError);

    // LRU por bytes: r1 (100) + r2 (100) = 200; leitura em r1 torna r2 o menos recente.
    await storeA.record(makeReceipt({ engineExecutionId: 'r2', estimatedBytes: 100 }));
    await storeB.lookupForUser('r1', 101, 'uid-alice');
    await storeA.record(makeReceipt({ engineExecutionId: 'r3', estimatedBytes: 100 }));

    expect((await storeB.lookupForUser('r2', 101, 'uid-alice')).status).toBe('not_found');
    expect((await storeB.lookupForUser('r1', 101, 'uid-alice')).status).toBe('found');
    expect((await storeB.lookupForUser('r3', 101, 'uid-alice')).status).toBe('found');

    // Recibo acima do limite total de bytes é rejeitado explicitamente.
    const tooLarge = await storeA.record(makeReceipt({ engineExecutionId: 'big', estimatedBytes: 300 }));
    expect(tooLarge.stored).toBe(false);
    if (!tooLarge.stored) {
      expect(tooLarge.reason).toBe('RECEIPT_TOO_LARGE');
    }

    // Leitura LRU não estende expires_at (expira após 10 min).
    fakeDb.advanceMs(600_001);
    expect((await storeB.lookupForUser('r1', 101, 'uid-alice')).status).toBe('expired');

    // Falha do banco propaga ReceiptStorageError e vira 503 em saveSimulationToHistory.
    fakeDb.failNext = true;
    await expect(storeA.record(makeReceipt({ engineExecutionId: 'fail-1' }))).rejects.toBeInstanceOf(
      ReceiptStorageError
    );
    await expect(
      saveSimulationToHistory(
        { id: 101, uid: 'uid-alice' },
        { engineExecutionId: 'fail-1' },
        { receiptStore: storeA }
      )
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof SimulationHistoryError && err.statusCode === 503
    );
  });

  it('compartilha rate limiting entre instâncias com prefixos isolados e falha fechada (503) em erro do store', async () => {
    const fakeDb = new FakeSharedPostgres();
    const generalStoreA = new PgRateLimitStore({ prefix: 'general:', windowMs: 60_000, executor: fakeDb });
    const generalStoreB = new PgRateLimitStore({ prefix: 'general:', windowMs: 60_000, executor: fakeDb });
    const simStore = new PgRateLimitStore({ prefix: 'sim:', windowMs: 60_000, executor: fakeDb });

    expect(generalStoreA.localKeys).toBe(false);

    const h1 = await generalStoreA.increment('ip:1');
    const h2 = await generalStoreB.increment('ip:1');
    expect(h1.totalHits).toBe(1);
    expect(h2.totalHits).toBe(2);

    await simStore.increment('ip:1');
    await generalStoreA.decrement('ip:1');
    expect((await generalStoreB.get('ip:1'))?.totalHits).toBe(1);

    // resetAll escopado ao prefixo não afeta chaves de outro limiter.
    await generalStoreA.resetAll();
    expect(await generalStoreB.get('ip:1')).toBeUndefined();
    expect((await simStore.get('ip:1'))?.totalHits).toBe(1);

    // Expiração da janela reinicia o contador em 1.
    fakeDb.advanceMs(61_000);
    expect((await simStore.increment('ip:1')).totalHits).toBe(1);

    // passOnStoreError: false direciona falha do PostgreSQL ao handler 503 (sem bypass).
    const app = express();
    app.use(
      rateLimit({
        windowMs: 60_000,
        max: 5,
        passOnStoreError: false,
        store: generalStoreA,
      })
    );
    app.get('/ping', (_req, res) => res.json({ ok: true }));
    app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      if (err instanceof RateLimitStoreError) {
        return res.status(err.statusCode).json({ error: err.code });
      }
      return res.status(500).json({ error: 'OTHER' });
    });

    const srv = await startTestServer(app);
    try {
      fakeDb.failNext = true;
      const res = await fetch(`${srv.baseUrl}/ping`);
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: 'RATE_LIMIT_STORAGE_UNAVAILABLE' });
    } finally {
      await srv.close();
    }
  });

  it('sincroniza cache estatístico entre instâncias com invalidação transacional por epoch e rejeição de escrita obsoleta', async () => {
    const fakeDb = new FakeSharedPostgres();
    const cacheA = new PgStatisticsCacheStore({ maxEntries: 2, poolFactory: () => fakeDb.asPool() });
    const cacheB = new PgStatisticsCacheStore({ maxEntries: 2, poolFactory: () => fakeDb.asPool() });

    const epoch0 = await cacheA.getEpoch(1);
    const keyV0 = cacheA.buildKeyWithEpoch({
      lotteryId: 1,
      epoch: epoch0,
      datasetVersion: 'ds-v1',
      endpoint: 'overview',
      queryKey: { period: 'all' },
    });

    expect(await cacheA.set(keyV0, { total: 100 })).toBe(true);
    expect(await cacheB.get<{ total: number }>(keyV0)).toEqual({ total: 100 });

    // Instância B invalida a modalidade após nova ingestão -> epoch sobe para 1.
    const nextEpoch = await cacheB.invalidateLottery(1);
    expect(nextEpoch).toBe(1);
    expect(await cacheA.get(keyV0)).toBeNull();

    // Escrita atrasada da instância A com epoch=0 é recusada.
    expect(await cacheA.set(keyV0, { total: 99 })).toBe(false);

    // Respeita limite global de entradas (2 neste teste).
    const k1 = cacheB.buildKeyWithEpoch({
      lotteryId: 1,
      epoch: 1,
      datasetVersion: 'ds-v2',
      endpoint: 'overview',
      queryKey: { p: 1 },
    });
    const k2 = cacheB.buildKeyWithEpoch({
      lotteryId: 1,
      epoch: 1,
      datasetVersion: 'ds-v2',
      endpoint: 'overview',
      queryKey: { p: 2 },
    });
    const k3 = cacheB.buildKeyWithEpoch({
      lotteryId: 1,
      epoch: 1,
      datasetVersion: 'ds-v2',
      endpoint: 'overview',
      queryKey: { p: 3 },
    });
    await cacheB.set(k1, { v: 1 });
    await cacheB.set(k2, { v: 2 });
    await cacheB.set(k3, { v: 3 });

    expect(await cacheA.get(k1)).toBeNull();
    expect(await cacheA.get(k2)).toEqual({ v: 2 });
    expect(await cacheA.get(k3)).toEqual({ v: 3 });

    // Cache nunca substitui fonte de verdade: leitura/escrita em falha retorna null/false,
    // mas invalidação propaga o erro.
    fakeDb.failNext = true;
    expect(await cacheA.get(k3)).toBeNull();
    expect(await cacheA.set(k3, { v: 4 })).toBe(false);
    await expect(cacheA.invalidateLottery(1)).rejects.toThrow();
  });

  it('em desconexão prematura, cancela chamada Python, mantém o lease até o término/cancelamento, bloqueia segunda instância e libera uma única vez', async () => {
    const fakeDb = new FakeSharedPostgres();
    const guardA = new PgSimulationConcurrencyGuard({
      scope: 'python_math',
      maxGlobal: 4,
      maxPerUser: 1,
      leaseTtlMs: 30_000,
      poolFactory: () => fakeDb.asPool(),
      enableHeartbeat: false,
      nowFn: () => fakeDb.nowMs,
    });
    const guardB = new PgSimulationConcurrencyGuard({
      scope: 'python_math',
      maxGlobal: 4,
      maxPerUser: 1,
      leaseTtlMs: 30_000,
      poolFactory: () => fakeDb.asPool(),
      enableHeartbeat: false,
      nowFn: () => fakeDb.nowMs,
    });

    const releaseSpy = vi.fn(
      (
        uid: string,
        lease?: import('../../server/modules/shared-state/pg-concurrency-guard.ts').ConcurrencyLeaseHandle
      ) => guardA.release(uid, lease)
    );
    const wrappedGuard = {
      tryAcquire: (uid: string) => guardA.tryAcquire(uid),
      release: releaseSpy,
      getSnapshot: () => guardA.getSnapshot(),
    };

    const prevUrl = process.env.MATH_ENGINE_URL;
    const prevToken = process.env.MATH_ENGINE_INTERNAL_TOKEN;
    process.env.MATH_ENGINE_URL = 'http://python-cancel-test.invalid';
    process.env.MATH_ENGINE_INTERNAL_TOKEN = 'test-internal-service-token-1234567890-abcdef';

    const originalFetch = globalThis.fetch;
    let markPythonStarted!: () => void;
    const pythonStarted = new Promise<void>((resolve) => {
      markPythonStarted = resolve;
    });
    let markSignalAborted!: (reason: unknown) => void;
    const signalAbortedPromise = new Promise<unknown>((resolve) => {
      markSignalAborted = resolve;
    });
    let settlePythonCleanup!: () => void;
    const pythonCleanupGate = new Promise<void>((resolve) => {
      settlePythonCleanup = resolve;
    });
    let capturedSignal: AbortSignal | undefined;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('http://python-cancel-test.invalid/')) {
        capturedSignal = init?.signal ?? undefined;
        markPythonStarted();
        if (capturedSignal) {
          capturedSignal.addEventListener(
            'abort',
            () => {
              markSignalAborted(capturedSignal?.reason);
            },
            { once: true }
          );
        }
        // Aguarda explicitamente o gate de limpeza para simular operação ainda cancelando recursos.
        await pythonCleanupGate;
        const err = new Error('aborted after cleanup');
        err.name = 'AbortError';
        throw err;
      }
      return originalFetch(input, init);
    });

    vi.spyOn(adminAuth, 'verifyIdToken').mockResolvedValue({
      uid: 'uid-alice',
      email: 'alice@example.com',
    } as never);
    vi.spyOn(dbUsers, 'getOrCreateUser').mockResolvedValue({
      id: 1,
      uid: 'uid-alice',
      name: 'Alice',
      email: 'alice@example.com',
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
        { concurrencyGuard: wrappedGuard }
      )
    );
    const srv = await startTestServer(app);

    try {
      const addr = new URL(`${srv.baseUrl}/api/math/python/theoretical`);
      const bodyStr = JSON.stringify({
        mode: 'free',
        universeSize: 60,
        drawnCount: 6,
        chosenCount: 6,
      });

      const clientReq = http.request({
        hostname: addr.hostname,
        port: addr.port,
        path: addr.pathname,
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

      // Garante que a chamada Python já está em execução.
      await Promise.race([
        pythonStarted,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Operação Python simulada não iniciou a tempo.')), 2_000)
        ),
      ]);
      expect((await guardB.getSnapshot()).activeGlobal).toBe(1);

      // Cliente desconecta prematuramente antes de receber resposta.
      clientReq.destroy();

      // Sinal de cancelamento deve ser propagado até a chamada HTTP Node -> FastAPI.
      const abortReason = await Promise.race([
        signalAbortedPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Cancelamento não foi propagado à chamada Python.')), 2_000)
        ),
      ]);
      expect(capturedSignal?.aborted).toBe(true);
      expect(abortReason).toBeInstanceOf(Error);
      expect((abortReason as { code?: string }).code).toBe('CLIENT_DISCONNECTED');

      // Enquanto a operação ainda estiver finalizando/cancelando, o lease NÃO pode ser liberado!
      await new Promise((r) => setTimeout(r, 40));
      expect(releaseSpy).toHaveBeenCalledTimes(0);
      expect((await guardB.getSnapshot()).activeGlobal).toBe(1);
      expect(await guardB.tryAcquire('uid-alice')).toEqual({ ok: false, reason: 'user' });

      // Após conclusão do cancelamento, o lease é liberado exatamente uma vez.
      settlePythonCleanup();
      await vi.waitFor(
        async () => {
          expect(releaseSpy).toHaveBeenCalledTimes(1);
          expect((await guardB.getSnapshot()).activeGlobal).toBe(0);
        },
        { timeout: 2_000 }
      );

      // Segunda instância consegue adquirir novamente após a liberação real.
      const retryAcquire = await guardB.tryAcquire('uid-alice');
      expect(retryAcquire.ok).toBe(true);
      if (retryAcquire.ok) {
        await guardB.release('uid-alice', retryAcquire.lease);
      }
      expect(releaseSpy).toHaveBeenCalledTimes(1);
    } finally {
      settlePythonCleanup();
      await srv.close();
      if (prevUrl === undefined) delete process.env.MATH_ENGINE_URL;
      else process.env.MATH_ENGINE_URL = prevUrl;
      if (prevToken === undefined) delete process.env.MATH_ENGINE_INTERNAL_TOKEN;
      else process.env.MATH_ENGINE_INTERNAL_TOKEN = prevToken;
    }
  });

  it('resposta normal e rota de combinações liberam o lease exatamente uma vez sem vazar listeners', async () => {
    const fakeDb = new FakeSharedPostgres();
    const guard = new PgSimulationConcurrencyGuard({
      scope: 'python_math',
      maxGlobal: 4,
      maxPerUser: 1,
      leaseTtlMs: 30_000,
      poolFactory: () => fakeDb.asPool(),
      enableHeartbeat: false,
      nowFn: () => fakeDb.nowMs,
    });

    const releaseSpy = vi.fn(
      (
        uid: string,
        lease?: import('../../server/modules/shared-state/pg-concurrency-guard.ts').ConcurrencyLeaseHandle
      ) => guard.release(uid, lease)
    );
    const wrappedGuard = {
      tryAcquire: (uid: string) => guard.tryAcquire(uid),
      release: releaseSpy,
      getSnapshot: () => guard.getSnapshot(),
    };

    const prevUrl = process.env.MATH_ENGINE_URL;
    const prevToken = process.env.MATH_ENGINE_INTERNAL_TOKEN;
    process.env.MATH_ENGINE_URL = 'http://python-normal-test.invalid';
    process.env.MATH_ENGINE_INTERNAL_TOKEN = 'test-internal-service-token-1234567890-abcdef';

    const originalFetch = globalThis.fetch;
    let capturedAbortSignal: AbortSignal | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('http://python-normal-test.invalid/')) {
        capturedAbortSignal = init?.signal ?? undefined;
        return new Response(
          JSON.stringify({
            lottery_code: 'generic-reference',
            universe_size: 60,
            drawn_count: 6,
            chosen_count: 6,
            total_combinations: '50063860',
            distribution_by_hits: {},
            distribution_sum: 1,
            distribution_sum_tolerance: 1e-9,
            axiom_notice: 'Independência',
            execution_source: 'python_fastapi_engine',
            engine_status: 'verified_combinatorics',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return originalFetch(input, init);
    });

    vi.spyOn(adminAuth, 'verifyIdToken').mockResolvedValue({
      uid: 'uid-alice',
      email: 'alice@example.com',
    } as never);
    vi.spyOn(dbUsers, 'getOrCreateUser').mockResolvedValue({
      id: 1,
      uid: 'uid-alice',
      name: 'Alice',
      email: 'alice@example.com',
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
        { concurrencyGuard: wrappedGuard }
      )
    );
    const srv = await startTestServer(app);

    try {
      // 1) Resposta normal em /python/theoretical (mesmo retornando 503 de contrato Python, finaliza normalmente).
      const normalRes = await fetch(`${srv.baseUrl}/api/math/python/theoretical`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid-token',
        },
        body: JSON.stringify({
          mode: 'free',
          universeSize: 60,
          drawnCount: 6,
          chosenCount: 6,
        }),
      });
      expect(capturedAbortSignal?.aborted).toBe(false);
      expect(normalRes.status).toBeGreaterThanOrEqual(200);
      await vi.waitFor(async () => {
        expect((await guard.getSnapshot()).activeGlobal).toBe(0);
      });
      expect(releaseSpy).toHaveBeenCalledTimes(1);

      // 2) Rota de combinações (/python/combinations/analyze) com retorno rápido também libera 1 única vez.
      const comboRes = await fetch(`${srv.baseUrl}/api/math/python/combinations/analyze`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid-token',
        },
        body: JSON.stringify({
          mode: 'free',
          lotteryCode: 'generic-reference',
          chosenCount: 6,
        }),
      });
      expect(comboRes.status).toBe(400);
      await vi.waitFor(async () => {
        expect((await guard.getSnapshot()).activeGlobal).toBe(0);
      });
      expect(releaseSpy).toHaveBeenCalledTimes(2);
    } finally {
      await srv.close();
      if (prevUrl === undefined) delete process.env.MATH_ENGINE_URL;
      else process.env.MATH_ENGINE_URL = prevUrl;
      if (prevToken === undefined) delete process.env.MATH_ENGINE_INTERNAL_TOKEN;
      else process.env.MATH_ENGINE_INTERNAL_TOKEN = prevToken;
    }
  });
});

import crypto from 'node:crypto';
import os from 'node:os';
import type { Pool, PoolClient } from 'pg';
import { createPool } from '../../../src/db/index.ts';
import { ETAPA_551C_LOCK_KEYS, ETAPA_551C_LOCK_NAMESPACE } from './advisory-locks.ts';

export type ConcurrencyScope = 'simulations' | 'python_math';

export const DEFAULT_LEASE_TTL_MS = 90_000;
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;

export class ConcurrencyStorageError extends Error {
  public readonly statusCode = 503;
  public readonly code = 'CONCURRENCY_STORAGE_UNAVAILABLE';

  constructor(message = 'Controle compartilhado de concorrência indisponível.', options?: ErrorOptions) {
    super(message, options);
    this.name = 'ConcurrencyStorageError';
  }
}

export interface ConcurrencyLeaseHandle {
  leaseId: string;
  scope: ConcurrencyScope;
  uid: string;
  instanceId: string;
  expiresAt: Date;
  stopHeartbeat: () => void;
}

export type ConcurrencyAcquireResult =
  | { ok: true; lease?: ConcurrencyLeaseHandle }
  | { ok: false; reason: 'user' | 'global' };

export type PgConcurrencyAcquireResult =
  | { ok: true; lease: ConcurrencyLeaseHandle }
  | { ok: false; reason: 'user' | 'global' };

export interface ConcurrencyGuardLike {
  tryAcquire(uid: string): ConcurrencyAcquireResult | Promise<ConcurrencyAcquireResult>;
  release(uid: string, lease?: ConcurrencyLeaseHandle): void | Promise<void>;
  renewLease?(lease: ConcurrencyLeaseHandle): Promise<boolean>;
  getSnapshot():
    | { activeGlobal: number; activeUsers: number }
    | Promise<{ activeGlobal: number; activeUsers: number }>;
}

export interface PgConcurrencyGuardOptions {
  scope: ConcurrencyScope;
  maxGlobal: number;
  maxPerUser: number;
  leaseTtlMs?: number;
  heartbeatIntervalMs?: number;
  instanceId?: string;
  poolFactory?: () => Pick<Pool, 'connect' | 'query'>;
  enableHeartbeat?: boolean;
}

function lockKeyForScope(scope: ConcurrencyScope): number {
  return scope === 'simulations'
    ? ETAPA_551C_LOCK_KEYS.CONCURRENCY_SIMULATIONS
    : ETAPA_551C_LOCK_KEYS.CONCURRENCY_PYTHON_MATH;
}

/**
 * Guard de concorrência compartilhado entre instâncias via PostgreSQL (`concurrency_leases`).
 * - Limites global e por usuário serializados por `pg_advisory_xact_lock`.
 * - Leases possuem TTL e heartbeat automático durante operações longas.
 * - Liberação validada por `(id, uid, scope)` para jamais soltar vaga de outra execução.
 * - Em falha do PostgreSQL, lança `ConcurrencyStorageError` (fail-closed, nunca bypass).
 */
export class PgSimulationConcurrencyGuard implements ConcurrencyGuardLike {
  private readonly scope: ConcurrencyScope;
  private readonly maxGlobal: number;
  private readonly maxPerUser: number;
  private readonly leaseTtlMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly instanceId: string;
  private readonly poolFactory: () => Pick<Pool, 'connect' | 'query'>;
  private readonly enableHeartbeat: boolean;

  constructor(options: PgConcurrencyGuardOptions) {
    this.scope = options.scope;
    this.maxGlobal = Math.max(1, Math.floor(options.maxGlobal));
    this.maxPerUser = Math.max(1, Math.floor(options.maxPerUser));
    this.leaseTtlMs = Math.max(5_000, Math.floor(options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS));
    this.heartbeatIntervalMs = Math.max(
      1_000,
      Math.floor(
        options.heartbeatIntervalMs ?? Math.min(DEFAULT_HEARTBEAT_INTERVAL_MS, Math.floor(this.leaseTtlMs / 3))
      )
    );
    this.instanceId =
      options.instanceId?.trim() || `${os.hostname()}-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
    this.poolFactory = options.poolFactory ?? (() => createPool());
    this.enableHeartbeat = options.enableHeartbeat ?? true;
  }

  public async tryAcquire(uid: string): Promise<PgConcurrencyAcquireResult> {
    if (!uid || !uid.trim()) {
      throw new ConcurrencyStorageError('Identificador de usuário inválido para lease de concorrência.');
    }

    let client: PoolClient;
    try {
      client = await this.poolFactory().connect();
    } catch (error) {
      throw new ConcurrencyStorageError(
        'Não foi possível conectar ao controle compartilhado de concorrência.',
        { cause: error }
      );
    }

    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [
        ETAPA_551C_LOCK_NAMESPACE,
        lockKeyForScope(this.scope),
      ]);

      // Remove leases expirados do escopo antes de contabilizar limites.
      await client.query(
        'DELETE FROM concurrency_leases WHERE scope = $1 AND expires_at <= NOW()',
        [this.scope]
      );

      const userCountRes = await client.query<{ cnt: string }>(
        'SELECT COUNT(*)::text AS cnt FROM concurrency_leases WHERE scope = $1 AND uid = $2 AND expires_at > NOW()',
        [this.scope, uid]
      );
      if (Number(userCountRes.rows[0]?.cnt ?? 0) >= this.maxPerUser) {
        await client.query('COMMIT');
        return { ok: false, reason: 'user' };
      }

      const globalCountRes = await client.query<{ cnt: string }>(
        'SELECT COUNT(*)::text AS cnt FROM concurrency_leases WHERE scope = $1 AND expires_at > NOW()',
        [this.scope]
      );
      if (Number(globalCountRes.rows[0]?.cnt ?? 0) >= this.maxGlobal) {
        await client.query('COMMIT');
        return { ok: false, reason: 'global' };
      }

      const leaseId = crypto.randomUUID();
      const insertRes = await client.query<{ expires_at: Date | string }>(
        `INSERT INTO concurrency_leases (id, scope, uid, instance_id, acquired_at, heartbeat_at, expires_at)
         VALUES ($1, $2, $3, $4, NOW(), NOW(), NOW() + ($5::double precision * INTERVAL '1 millisecond'))
         RETURNING expires_at`,
        [leaseId, this.scope, uid, this.instanceId, this.leaseTtlMs]
      );

      await client.query('COMMIT');

      const expiresAtRaw = insertRes.rows[0]?.expires_at;
      const expiresAt =
        expiresAtRaw instanceof Date
          ? expiresAtRaw
          : new Date(expiresAtRaw ?? Date.now() + this.leaseTtlMs);

      let stopped = false;
      let timer: ReturnType<typeof setInterval> | null = null;
      const stopHeartbeat = () => {
        if (stopped) return;
        stopped = true;
        if (timer) {
          clearInterval(timer);
          timer = null;
        }
      };

      const lease: ConcurrencyLeaseHandle = {
        leaseId,
        scope: this.scope,
        uid,
        instanceId: this.instanceId,
        expiresAt,
        stopHeartbeat,
      };

      if (this.enableHeartbeat) {
        timer = setInterval(() => {
          if (stopped) return;
          void this.renewLease(lease).then(
            (renewed) => {
              if (!renewed) {
                stopHeartbeat();
              }
            },
            (err) => {
              console.error(
                `[concurrency-guard] Heartbeat failed for scope=${this.scope}:`,
                err instanceof Error ? err.message : String(err)
              );
            }
          );
        }, this.heartbeatIntervalMs);
        if (typeof timer.unref === 'function') {
          timer.unref();
        }
      }

      return { ok: true, lease };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw new ConcurrencyStorageError(
        'Falha ao adquirir vaga no controle compartilhado de concorrência.',
        { cause: error }
      );
    } finally {
      client.release();
    }
  }

  /**
   * Renova o TTL apenas se o lease ainda existir e pertencer à mesma execução `(id, uid, scope)`.
   */
  public async renewLease(lease: ConcurrencyLeaseHandle): Promise<boolean> {
    try {
      const pool = this.poolFactory();
      const res = await pool.query<{ expires_at: Date | string }>(
        `UPDATE concurrency_leases
         SET heartbeat_at = NOW(),
             expires_at = NOW() + ($4::double precision * INTERVAL '1 millisecond')
         WHERE id = $1
           AND uid = $2
           AND scope = $3
           AND expires_at > NOW()
         RETURNING expires_at`,
        [lease.leaseId, lease.uid, lease.scope, this.leaseTtlMs]
      );
      if (res.rows.length === 0) {
        return false;
      }
      const next = res.rows[0].expires_at;
      lease.expiresAt = next instanceof Date ? next : new Date(next);
      return true;
    } catch (error) {
      throw new ConcurrencyStorageError(
        'Falha ao renovar lease de concorrência.',
        { cause: error }
      );
    }
  }

  /**
   * Libera estritamente o lease desta execução (`id`, `uid` e `scope`).
   * Nunca remove vagas pertencentes a outras execuções.
   */
  public async release(uid: string, lease?: ConcurrencyLeaseHandle): Promise<void> {
    if (!lease) return;
    lease.stopHeartbeat();
    try {
      const pool = this.poolFactory();
      await pool.query(
        'DELETE FROM concurrency_leases WHERE id = $1 AND uid = $2 AND scope = $3',
        [lease.leaseId, uid, this.scope]
      );
    } catch (error) {
      console.error(
        `[concurrency-guard] Failed to release lease for scope=${this.scope}:`,
        error instanceof Error ? error.message : String(error)
      );
    }
  }

  public async getSnapshot(): Promise<{ activeGlobal: number; activeUsers: number }> {
    try {
      const pool = this.poolFactory();
      const res = await pool.query<{ active_global: string; active_users: string }>(
        `SELECT
           COUNT(*)::text AS active_global,
           COUNT(DISTINCT uid)::text AS active_users
         FROM concurrency_leases
         WHERE scope = $1 AND expires_at > NOW()`,
        [this.scope]
      );
      return {
        activeGlobal: Number(res.rows[0]?.active_global ?? 0),
        activeUsers: Number(res.rows[0]?.active_users ?? 0),
      };
    } catch (error) {
      throw new ConcurrencyStorageError(
        'Falha ao consultar snapshot de concorrência compartilhada.',
        { cause: error }
      );
    }
  }

  public async cleanupExpired(batchSize = 500): Promise<number> {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(batchSize)));
    const pool = this.poolFactory();
    const res = await pool.query(
      `WITH expired AS (
         SELECT id
         FROM concurrency_leases
         WHERE expires_at <= NOW()
         ORDER BY expires_at ASC, id ASC
         LIMIT $1
       )
       DELETE FROM concurrency_leases c
       USING expired e
       WHERE c.id = e.id`,
      [safeLimit]
    );
    return Number(res.rowCount ?? 0);
  }
}

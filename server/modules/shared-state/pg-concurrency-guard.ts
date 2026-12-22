import crypto from 'node:crypto';
import os from 'node:os';
import type { Pool, PoolClient } from 'pg';
import { createPool } from '../../../src/db/index.ts';
import { ETAPA_551C_LOCK_KEYS, ETAPA_551C_LOCK_NAMESPACE } from './advisory-locks.ts';

export type ConcurrencyScope = 'simulations' | 'python_math';

export const DEFAULT_LEASE_TTL_MS = 90_000;
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;
export const DEFAULT_MAX_CONSECUTIVE_HEARTBEAT_FAILURES = 2;

export type ConcurrencyLeaseHealth = 'healthy' | 'degraded' | 'lost' | 'released';

export type ConcurrencyLeaseLossReason =
  | 'LEASE_EXPIRED_OR_REMOVED'
  | 'HEARTBEAT_CONNECTION_EXHAUSTED'
  | 'LEASE_TTL_ELAPSED_WITHOUT_RENEWAL';

export class ConcurrencyStorageError extends Error {
  public readonly statusCode = 503;
  public readonly code = 'CONCURRENCY_STORAGE_UNAVAILABLE';

  constructor(message = 'Controle compartilhado de concorrência indisponível.', options?: ErrorOptions) {
    super(message, options);
    this.name = 'ConcurrencyStorageError';
  }
}

export class ConcurrencyLeaseLostError extends Error {
  public readonly statusCode = 503;
  public readonly code = 'CONCURRENCY_LEASE_LOST';
  public readonly reason: ConcurrencyLeaseLossReason;

  constructor(
    reason: ConcurrencyLeaseLossReason,
    message = 'Lease de concorrência perdido durante a execução da operação.',
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'ConcurrencyLeaseLostError';
    this.reason = reason;
  }
}

export type ConcurrencyLeaseLostListener = (
  reason: ConcurrencyLeaseLossReason,
  error: ConcurrencyLeaseLostError
) => void;

export interface ConcurrencyLeaseHandle {
  readonly leaseId: string;
  readonly scope: ConcurrencyScope;
  readonly uid: string;
  readonly instanceId: string;
  expiresAt: Date;
  readonly signal: AbortSignal;
  readonly health: ConcurrencyLeaseHealth;
  readonly lossReason: ConcurrencyLeaseLossReason | null;
  readonly lostAt: Date | null;
  readonly consecutiveHeartbeatFailures: number;
  readonly lastHeartbeatAt: Date | null;
  readonly lastHeartbeatError: string | null;
  readonly isProtected: boolean;
  readonly isLost: boolean;
  readonly isReleased: boolean;
  assertHealthy(): void;
  onLost(listener: ConcurrencyLeaseLostListener): () => void;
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
  maxConsecutiveHeartbeatFailures?: number;
  renewalSafetyMarginMs?: number;
  instanceId?: string;
  poolFactory?: () => Pick<Pool, 'connect' | 'query'>;
  enableHeartbeat?: boolean;
  nowFn?: () => number;
}

interface InternalLeaseState {
  leaseId: string;
  scope: ConcurrencyScope;
  uid: string;
  instanceId: string;
  expiresAt: Date;
  health: ConcurrencyLeaseHealth;
  lossReason: ConcurrencyLeaseLossReason | null;
  lostAt: Date | null;
  consecutiveHeartbeatFailures: number;
  lastHeartbeatAt: Date | null;
  lastHeartbeatError: string | null;
  released: boolean;
  stopped: boolean;
  renewInFlight: boolean;
  timer: ReturnType<typeof setInterval> | null;
  abortController: AbortController;
  listeners: Set<ConcurrencyLeaseLostListener>;
  nowFn: () => number;
  markLost: (reason: ConcurrencyLeaseLossReason, detail?: string, cause?: unknown) => void;
  markHealthy: (nextExpiresAt: Date) => void;
  markDegraded: (errorMessage: string) => void;
  markReleased: () => boolean;
}

const LEASE_INTERNALS = new WeakMap<ConcurrencyLeaseHandle, InternalLeaseState>();

function lockKeyForScope(scope: ConcurrencyScope): number {
  return scope === 'simulations'
    ? ETAPA_551C_LOCK_KEYS.CONCURRENCY_SIMULATIONS
    : ETAPA_551C_LOCK_KEYS.CONCURRENCY_PYTHON_MATH;
}

function sanitizeHeartbeatError(error: unknown): string {
  const raw = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return raw
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[redacted-dsn]')
    .replace(/password\s*=\s*[^\s;]+/gi, 'password=[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

export class ClientDisconnectedError extends Error {
  public readonly statusCode = 499;
  public readonly code = 'CLIENT_DISCONNECTED';

  constructor(
    message = 'Cliente desconectou antes da conclusão da operação matemática.',
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'ClientDisconnectedError';
  }
}

/**
 * Combina múltiplos AbortSignals em um único sinal derivado, preservando o motivo
 * do primeiro aborto e garantindo remoção integral de listeners em `cleanup()`.
 */
export function combineAbortSignals(
  signals: Array<AbortSignal | undefined>
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const activeSignals = signals.filter((s): s is AbortSignal => Boolean(s));

  for (const sig of activeSignals) {
    if (sig.aborted) {
      controller.abort(sig.reason);
      return { signal: controller.signal, cleanup: () => undefined };
    }
  }

  const registrations: Array<{ sig: AbortSignal; listener: () => void }> = [];
  for (const sig of activeSignals) {
    const listener = () => {
      if (!controller.signal.aborted) {
        controller.abort(sig.reason);
      }
    };
    sig.addEventListener('abort', listener, { once: true });
    registrations.push({ sig, listener });
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      for (const { sig, listener } of registrations) {
        sig.removeEventListener('abort', listener);
      }
      registrations.length = 0;
    },
  };
}

/**
 * Cria um AbortSignal combinado entre timeout local e um sinal externo (ex.: perda de lease ou
 * desconexão prematura do cliente), garantindo remoção de listeners ao final para evitar vazamentos.
 */
export function createLinkedAbortSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void; wasExternalAbort: () => boolean } {
  const controller = new AbortController();
  let externalAborted = false;

  const onExternalAbort = () => {
    externalAborted = true;
    if (!controller.signal.aborted) {
      controller.abort(externalSignal?.reason);
    }
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      externalAborted = true;
      controller.abort(externalSignal.reason);
      return {
        signal: controller.signal,
        cleanup: () => undefined,
        wasExternalAbort: () => true,
      };
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timer = setTimeout(() => {
    if (!controller.signal.aborted) {
      const timeoutErr = new Error(`Tempo limite de ${timeoutMs}ms excedido.`);
      timeoutErr.name = 'TimeoutError';
      controller.abort(timeoutErr);
    }
  }, timeoutMs);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
    wasExternalAbort: () => externalAborted || Boolean(externalSignal?.aborted),
  };
}

/**
 * Guard de concorrência compartilhado entre instâncias via PostgreSQL (`concurrency_leases`).
 * - Limites global e por usuário serializados por `pg_advisory_xact_lock`.
 * - Leases possuem TTL, estado explícito de saúde (`healthy`, `degraded`, `lost`, `released`),
 *   heartbeat automático e cancelamento via `AbortSignal` em caso de perda confirmada ou
 *   exaustão de falhas transitórias antes da expiração do TTL.
 * - Liberação idempotente validada por `(id, uid, scope)` para jamais soltar vaga de outra execução.
 * - Em falha do PostgreSQL, lança `ConcurrencyStorageError` (fail-closed, nunca bypass).
 */
export class PgSimulationConcurrencyGuard implements ConcurrencyGuardLike {
  private readonly scope: ConcurrencyScope;
  private readonly maxGlobal: number;
  private readonly maxPerUser: number;
  private readonly leaseTtlMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly maxConsecutiveHeartbeatFailures: number;
  private readonly renewalSafetyMarginMs: number;
  private readonly instanceId: string;
  private readonly poolFactory: () => Pick<Pool, 'connect' | 'query'>;
  private readonly enableHeartbeat: boolean;
  private readonly nowFn: () => number;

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
    this.maxConsecutiveHeartbeatFailures = Math.max(
      1,
      Math.floor(options.maxConsecutiveHeartbeatFailures ?? DEFAULT_MAX_CONSECUTIVE_HEARTBEAT_FAILURES)
    );
    this.renewalSafetyMarginMs = Math.max(
      500,
      Math.floor(options.renewalSafetyMarginMs ?? Math.min(5_000, Math.floor(this.leaseTtlMs / 6)))
    );
    this.instanceId =
      options.instanceId?.trim() || `${os.hostname()}-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
    this.poolFactory = options.poolFactory ?? (() => createPool());
    this.enableHeartbeat = options.enableHeartbeat ?? true;
    this.nowFn = options.nowFn ?? (() => Date.now());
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
          : new Date(expiresAtRaw ?? this.nowFn() + this.leaseTtlMs);

      const stopHeartbeat = () => {
        if (state.stopped) return;
        state.stopped = true;
        if (state.timer) {
          clearInterval(state.timer);
          state.timer = null;
        }
      };

      const state: InternalLeaseState = {
        leaseId,
        scope: this.scope,
        uid,
        instanceId: this.instanceId,
        expiresAt,
        health: 'healthy',
        lossReason: null,
        lostAt: null,
        consecutiveHeartbeatFailures: 0,
        lastHeartbeatAt: new Date(this.nowFn()),
        lastHeartbeatError: null,
        released: false,
        stopped: false,
        renewInFlight: false,
        timer: null,
        abortController: new AbortController(),
        listeners: new Set(),
        nowFn: this.nowFn,
        markLost: (reason, detail, cause) => {
          if (state.health === 'lost' || state.released) return;
          state.health = 'lost';
          state.lossReason = reason;
          state.lostAt = new Date(state.nowFn());
          if (detail) {
            state.lastHeartbeatError = detail;
          }
          stopHeartbeat();
          const lostError = new ConcurrencyLeaseLostError(
            reason,
            detail ??
              'O lease de concorrência foi perdido e a operação não é mais considerada protegida.',
            cause !== undefined ? { cause } : undefined
          );
          if (!state.abortController.signal.aborted) {
            state.abortController.abort(lostError);
          }
          for (const listener of Array.from(state.listeners)) {
            try {
              listener(reason, lostError);
            } catch {
              // Listener não deve interromper propagação de cancelamento.
            }
          }
          state.listeners.clear();
        },
        markHealthy: (nextExpiresAt) => {
          if (state.health === 'lost' || state.released) return;
          state.expiresAt = nextExpiresAt;
          state.health = 'healthy';
          state.consecutiveHeartbeatFailures = 0;
          state.lastHeartbeatAt = new Date(state.nowFn());
          state.lastHeartbeatError = null;
        },
        markDegraded: (errorMessage) => {
          if (state.health === 'lost' || state.released) return;
          state.consecutiveHeartbeatFailures += 1;
          state.health = 'degraded';
          state.lastHeartbeatError = errorMessage;
        },
        markReleased: () => {
          if (state.released) return false;
          state.released = true;
          stopHeartbeat();
          if (state.health !== 'lost') {
            state.health = 'released';
          }
          state.listeners.clear();
          return true;
        },
      };

      const lease: ConcurrencyLeaseHandle = {
        leaseId,
        scope: this.scope,
        uid,
        instanceId: this.instanceId,
        get expiresAt() {
          return state.expiresAt;
        },
        set expiresAt(value: Date) {
          state.expiresAt = value;
        },
        get signal() {
          return state.abortController.signal;
        },
        get health() {
          return state.health;
        },
        get lossReason() {
          return state.lossReason;
        },
        get lostAt() {
          return state.lostAt;
        },
        get consecutiveHeartbeatFailures() {
          return state.consecutiveHeartbeatFailures;
        },
        get lastHeartbeatAt() {
          return state.lastHeartbeatAt;
        },
        get lastHeartbeatError() {
          return state.lastHeartbeatError;
        },
        get isLost() {
          return state.health === 'lost';
        },
        get isReleased() {
          return state.released;
        },
        get isProtected() {
          return (
            state.health === 'healthy' &&
            !state.released &&
            state.expiresAt.getTime() > state.nowFn()
          );
        },
        assertHealthy() {
          if (state.health === 'lost') {
            throw new ConcurrencyLeaseLostError(
              state.lossReason ?? 'LEASE_EXPIRED_OR_REMOVED',
              state.lastHeartbeatError ??
                'Lease de concorrência perdido; operação cancelada para evitar sobreposição entre instâncias.'
            );
          }
          if (state.released) {
            throw new ConcurrencyLeaseLostError(
              'LEASE_EXPIRED_OR_REMOVED',
              'Lease de concorrência já liberado; operação não está mais protegida.'
            );
          }
          if (state.expiresAt.getTime() <= state.nowFn()) {
            state.markLost(
              'LEASE_TTL_ELAPSED_WITHOUT_RENEWAL',
              'TTL do lease de concorrência expirou sem renovação confirmada.'
            );
            throw new ConcurrencyLeaseLostError(
              'LEASE_TTL_ELAPSED_WITHOUT_RENEWAL',
              'TTL do lease de concorrência expirou sem renovação confirmada.'
            );
          }
        },
        onLost(listener) {
          if (state.health === 'lost') {
            const err = new ConcurrencyLeaseLostError(
              state.lossReason ?? 'LEASE_EXPIRED_OR_REMOVED',
              state.lastHeartbeatError ?? 'Lease de concorrência perdido.'
            );
            listener(err.reason, err);
            return () => undefined;
          }
          if (state.released) {
            return () => undefined;
          }
          state.listeners.add(listener);
          return () => {
            state.listeners.delete(listener);
          };
        },
        stopHeartbeat,
      };

      LEASE_INTERNALS.set(lease, state);

      if (this.enableHeartbeat) {
        state.timer = setInterval(() => {
          if (state.stopped || state.released || state.health === 'lost' || state.renewInFlight) {
            return;
          }
          state.renewInFlight = true;
          void this.renewLease(lease)
            .then(
              () => undefined,
              (err) => {
                const msg = sanitizeHeartbeatError(err);
                console.error(
                  `[concurrency-guard] Heartbeat error for scope=${this.scope} health=${state.health} failures=${state.consecutiveHeartbeatFailures}:`,
                  msg
                );
              }
            )
            .finally(() => {
              state.renewInFlight = false;
            });
        }, this.heartbeatIntervalMs);
        if (typeof state.timer.unref === 'function') {
          state.timer.unref();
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
   * - Retorno `false`: perda confirmada (expirado ou removido externamente) -> marca `lost`, para heartbeat e aborta `signal`.
   * - Falha transitória de conexão: marca `degraded`; ao atingir o limite de falhas consecutivas
   *   ou aproximar-se da expiração do TTL, marca `lost` e aborta `signal`.
   * - Recuperação após falha transitória: restaura estado `healthy` e zera contador de falhas.
   */
  public async renewLease(lease: ConcurrencyLeaseHandle): Promise<boolean> {
    const state = LEASE_INTERNALS.get(lease);
    if (state && (state.released || state.health === 'lost')) {
      return false;
    }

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
        if (state) {
          state.markLost(
            'LEASE_EXPIRED_OR_REMOVED',
            'Renovação não encontrou lease ativo (expirado ou removido externamente).'
          );
        } else {
          lease.stopHeartbeat();
        }
        return false;
      }

      // Nunca ressuscita um lease perdido/liberado durante uma chamada em voo.
      if (state && (state.released || state.health === 'lost')) {
        return false;
      }

      const next = res.rows[0].expires_at;
      const nextExpiresAt = next instanceof Date ? next : new Date(next);
      if (state) {
        state.markHealthy(nextExpiresAt);
      } else {
        lease.expiresAt = nextExpiresAt;
      }
      return true;
    } catch (error) {
      const detail = sanitizeHeartbeatError(error);
      if (state && !state.released && state.health !== 'lost') {
        state.markDegraded(detail);
        const remainingMs = state.expiresAt.getTime() - state.nowFn();
        if (remainingMs <= this.renewalSafetyMarginMs) {
          state.markLost(
            'LEASE_TTL_ELAPSED_WITHOUT_RENEWAL',
            `Falha de renovação próxima ao vencimento do TTL (${Math.max(0, remainingMs)}ms restantes): ${detail}`,
            error
          );
        } else if (state.consecutiveHeartbeatFailures >= this.maxConsecutiveHeartbeatFailures) {
          state.markLost(
            'HEARTBEAT_CONNECTION_EXHAUSTED',
            `Limite de ${this.maxConsecutiveHeartbeatFailures} falhas consecutivas de heartbeat atingido: ${detail}`,
            error
          );
        }
      }
      throw new ConcurrencyStorageError('Falha ao renovar lease de concorrência.', { cause: error });
    }
  }

  /**
   * Libera estritamente o lease desta execução (`id`, `uid` e `scope`).
   * Operação idempotente: múltiplas chamadas são seguras e nunca removem vagas de outras execuções.
   */
  public async release(uid: string, lease?: ConcurrencyLeaseHandle): Promise<void> {
    if (!lease) return;
    const state = LEASE_INTERNALS.get(lease);
    if (state) {
      const firstRelease = state.markReleased();
      if (!firstRelease) {
        return;
      }
      // Se já foi confirmado como expirado/removido no banco, evita DELETE desnecessário.
      if (state.health === 'lost' && state.lossReason === 'LEASE_EXPIRED_OR_REMOVED') {
        return;
      }
    } else {
      lease.stopHeartbeat();
    }

    try {
      const pool = this.poolFactory();
      await pool.query(
        'DELETE FROM concurrency_leases WHERE id = $1 AND uid = $2 AND scope = $3',
        [lease.leaseId, uid, this.scope]
      );
    } catch (error) {
      console.error(
        `[concurrency-guard] Failed to release lease for scope=${this.scope}:`,
        sanitizeHeartbeatError(error)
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

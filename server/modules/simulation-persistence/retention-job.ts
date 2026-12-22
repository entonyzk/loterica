import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { createPool } from '../../../src/db/index.ts';
import {
  ETAPA_551C_LOCK_KEYS,
  ETAPA_551C_LOCK_NAMESPACE,
  withSessionAdvisoryLock,
} from '../shared-state/advisory-locks.ts';
import {
  SIMULATION_RETENTION_BATCH_SIZE,
  SIMULATION_RETENTION_DAYS,
  SIMULATION_SOFT_DELETE_QUARANTINE_DAYS,
} from './retention-policy.ts';

export type RetentionJobType =
  | 'soft_delete_expired'
  | 'purge_quarantined'
  | 'ephemeral_state_cleanup'
  | 'full_cycle';

export type RetentionTriggeredBy = 'cli_cron' | 'admin_api';

export type RetentionRunStatus = 'completed' | 'partial' | 'failed';

export interface RunRetentionJobOptions {
  jobType?: RetentionJobType;
  triggeredBy: RetentionTriggeredBy;
  actorUserId?: number | null;
  batchSize?: number;
  maxBatches?: number;
  poolFactory?: () => Pick<Pool, 'connect' | 'query'>;
  shouldContinue?: () => boolean;
}

export interface EphemeralCleanupBreakdown {
  receipts: number;
  leases: number;
  rateLimits: number;
  statisticsCache: number;
}

export interface RetentionJobSkippedResult {
  status: 'skipped_already_running';
  jobType: RetentionJobType;
  reason: 'ADVISORY_LOCK_BUSY';
}

export interface RetentionJobExecutedResult {
  status: RetentionRunStatus;
  runId: string;
  jobType: RetentionJobType;
  triggeredBy: RetentionTriggeredBy;
  retentionDays: number;
  quarantineDays: number;
  batchSize: number;
  maxBatches: number;
  batchesProcessed: number;
  softDeletedCount: number;
  purgedCount: number;
  ephemeralCleanedCount: number;
  ephemeralBreakdown: EphemeralCleanupBreakdown;
  lastCursorId: number | null;
  durationMs: number;
  recoveredInterruptedRuns: number;
  errorSummary?: string;
}

export type RetentionJobResult = RetentionJobSkippedResult | RetentionJobExecutedResult;

export interface RetentionJobRunRecord {
  id: string;
  jobType: RetentionJobType;
  status: 'running' | RetentionRunStatus;
  triggeredBy: RetentionTriggeredBy;
  actorUserId: number | null;
  batchSize: number;
  maxBatches: number;
  batchesProcessed: number;
  softDeletedCount: number;
  purgedCount: number;
  ephemeralCleanedCount: number;
  lastCursorId: number | null;
  startedAt: string;
  finishedAt: string | null;
  errorSummary: string | null;
}

const DEFAULT_MAX_BATCHES = 50;
const ABSOLUTE_MAX_BATCHES = 1000;

export function clampBatchSize(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return SIMULATION_RETENTION_BATCH_SIZE;
  }
  return Math.max(1, Math.min(SIMULATION_RETENTION_BATCH_SIZE, Math.floor(raw)));
}

export function clampMaxBatches(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return DEFAULT_MAX_BATCHES;
  }
  return Math.max(1, Math.min(ABSOLUTE_MAX_BATCHES, Math.floor(raw)));
}

function sanitizeErrorSummary(error: unknown): string {
  const raw = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return raw
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[redacted-dsn]')
    .replace(/password\s*=\s*[^\s;]+/gi, 'password=[redacted]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

async function runWithTransaction<T>(
  pool: Pick<Pool, 'connect'>,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function persistRunProgress(
  pool: Pick<Pool, 'query'>,
  params: {
    runId: string;
    batchesProcessed: number;
    softDeletedCount: number;
    purgedCount: number;
    ephemeralCleanedCount: number;
    lastCursorId: number | null;
  }
): Promise<void> {
  await pool.query(
    `UPDATE retention_job_runs
     SET batches_processed = $2,
         soft_deleted_count = $3,
         purged_count = $4,
         ephemeral_cleaned_count = $5,
         last_cursor_id = $6
     WHERE id = $1`,
    [
      params.runId,
      params.batchesProcessed,
      params.softDeletedCount,
      params.purgedCount,
      params.ephemeralCleanedCount,
      params.lastCursorId,
    ]
  );
}

async function finalizeRunRecord(
  pool: Pick<Pool, 'query'>,
  params: {
    runId: string;
    status: RetentionRunStatus;
    batchesProcessed: number;
    softDeletedCount: number;
    purgedCount: number;
    ephemeralCleanedCount: number;
    lastCursorId: number | null;
    errorSummary?: string;
  }
): Promise<void> {
  await pool.query(
    `UPDATE retention_job_runs
     SET status = $2,
         batches_processed = $3,
         soft_deleted_count = $4,
         purged_count = $5,
         ephemeral_cleaned_count = $6,
         last_cursor_id = $7,
         finished_at = NOW(),
         error_summary = $8
     WHERE id = $1`,
    [
      params.runId,
      params.status,
      params.batchesProcessed,
      params.softDeletedCount,
      params.purgedCount,
      params.ephemeralCleanedCount,
      params.lastCursorId,
      params.errorSummary ?? null,
    ]
  );
}

const INTERRUPTED_RUN_REASON =
  'INTERRUPTED_RUN_RECOVERED: execução anterior permaneceu em status running e foi recuperada após aquisição do advisory lock global.';

async function insertRetentionAuditLog(
  pool: Pick<Pool, 'query'>,
  params: {
    operation?: 'RETENTION_JOB_RUN' | 'RETENTION_JOB_RECOVERED';
    runId: string;
    jobType: RetentionJobType;
    status: RetentionRunStatus;
    triggeredBy: RetentionTriggeredBy;
    actorUserId?: number | null;
    batchesProcessed: number;
    softDeletedCount: number;
    purgedCount: number;
    ephemeralCleanedCount: number;
    ephemeralBreakdown?: EphemeralCleanupBreakdown;
    durationMs?: number;
    recoveredByRunId?: string;
    errorSummary?: string;
  }
): Promise<void> {
  // Registra exclusivamente metadados operacionais agregados: sem actor_uid, ip_address,
  // e-mail, parâmetros de simulação ou resultPayload.
  const changeDetails: Record<string, unknown> = {
    runId: params.runId,
    jobType: params.jobType,
    status: params.status,
    triggeredBy: params.triggeredBy,
    retentionDays: SIMULATION_RETENTION_DAYS,
    quarantineDays: SIMULATION_SOFT_DELETE_QUARANTINE_DAYS,
    batchesProcessed: params.batchesProcessed,
    softDeletedCount: params.softDeletedCount,
    purgedCount: params.purgedCount,
    ephemeralCleanedCount: params.ephemeralCleanedCount,
    ...(params.ephemeralBreakdown ? { ephemeralBreakdown: params.ephemeralBreakdown } : {}),
    ...(params.durationMs !== undefined ? { durationMs: params.durationMs } : {}),
    ...(params.recoveredByRunId ? { recoveredByRunId: params.recoveredByRunId } : {}),
    ...(params.errorSummary ? { errorSummary: params.errorSummary } : {}),
  };

  const operation = params.operation ?? 'RETENTION_JOB_RUN';

  if (operation === 'RETENTION_JOB_RECOVERED') {
    // Idempotência durável: impede duplicidade de auditoria para o mesmo run recuperado.
    await pool.query(
      `INSERT INTO audit_logs (
         actor_user_id, operation, target_entity, target_id, change_details
       )
       SELECT $1::int, $2::text, 'simulations', $3::text, $4::jsonb
       WHERE NOT EXISTS (
         SELECT 1
         FROM audit_logs
         WHERE operation = 'RETENTION_JOB_RECOVERED'
           AND target_entity = 'simulations'
           AND target_id = $3::text
       )`,
      [
        params.actorUserId ?? null,
        operation,
        params.runId,
        JSON.stringify(changeDetails),
      ]
    );
    return;
  }

  await pool.query(
    `INSERT INTO audit_logs (
       actor_user_id, operation, target_entity, target_id, change_details
     ) VALUES ($1, $2, 'simulations', $3, $4::jsonb)`,
    [
      params.actorUserId ?? null,
      operation,
      params.runId,
      JSON.stringify(changeDetails),
    ]
  );
}

/**
 * Recupera registros órfãos em status `'running'` (de processos encerrados abruptamente).
 * Executada EXCLUSIVAMENTE após aquisição do advisory lock global e em UMA única transação
 * PostgreSQL junto com a gravação dos respectivos `audit_logs`:
 * - Se a gravação de auditoria falhar, toda a recuperação sofre rollback integral.
 * - Nenhum registro permanece marcado como recuperado sem sua auditoria durável.
 * - Preserva integralmente os contadores já confirmados em lotes anteriores.
 * - Impede duplicidade de auditoria por `WHERE NOT EXISTS` dentro da transação.
 */
async function recoverInterruptedRetentionRuns(
  pool: Pick<Pool, 'connect'>,
  recoveredByRunId: string
): Promise<number> {
  return runWithTransaction(pool, async (client) => {
    const recovered = await client.query<{
      id: string;
      job_type: RetentionJobType;
      triggered_by: RetentionTriggeredBy;
      batches_processed: number;
      soft_deleted_count: number;
      purged_count: number;
      ephemeral_cleaned_count: number;
    }>(
      `UPDATE retention_job_runs
       SET status = 'failed',
           finished_at = NOW(),
           error_summary = COALESCE(NULLIF(btrim(error_summary), ''), $1)
       WHERE status = 'running'
         AND finished_at IS NULL
       RETURNING
         id, job_type, triggered_by,
         batches_processed, soft_deleted_count, purged_count, ephemeral_cleaned_count`,
      [INTERRUPTED_RUN_REASON]
    );

    for (const row of recovered.rows) {
      await insertRetentionAuditLog(client, {
        operation: 'RETENTION_JOB_RECOVERED',
        runId: row.id,
        jobType: row.job_type,
        status: 'failed',
        triggeredBy: row.triggered_by,
        actorUserId: null,
        batchesProcessed: Number(row.batches_processed ?? 0),
        softDeletedCount: Number(row.soft_deleted_count ?? 0),
        purgedCount: Number(row.purged_count ?? 0),
        ephemeralCleanedCount: Number(row.ephemeral_cleaned_count ?? 0),
        recoveredByRunId,
        errorSummary: INTERRUPTED_RUN_REASON,
      });
    }

    return recovered.rows.length;
  });
}

/**
 * Executor programado e seguro da política de retenção (Etapa 5.5.1-C — F-10).
 *
 * Garantias:
 * - Exclusão mútua global via `pg_try_advisory_lock(5510, 1)` em conexão dedicada.
 * - Política fixa no servidor: 365 dias de retenção + 30 dias de quarentena pós soft-delete.
 * - Lotes de até 500 registros com `FOR UPDATE SKIP LOCKED` e transação independente por lote.
 * - Retomada idempotente: `last_cursor_id` é telemetria e NUNCA é usado em filtro `WHERE id > ...`.
 * - Preserva registros legados (`retention_expires_at IS NULL`), quarentena < 30 dias e `audit_logs`.
 */
export async function runRetentionJob(
  options: RunRetentionJobOptions
): Promise<RetentionJobResult> {
  const jobType: RetentionJobType = options.jobType ?? 'full_cycle';
  const batchSize = clampBatchSize(options.batchSize);
  const maxBatches = clampMaxBatches(options.maxBatches);
  const pool = (options.poolFactory ?? (() => createPool()))();
  const shouldContinue = options.shouldContinue ?? (() => true);

  const lockOutcome = await withSessionAdvisoryLock(
    pool,
    ETAPA_551C_LOCK_NAMESPACE,
    ETAPA_551C_LOCK_KEYS.RETENTION_JOB,
    async () => {
      const startedAtMs = Date.now();
      const runId = crypto.randomUUID();
      let batchesProcessed = 0;
      let softDeletedCount = 0;
      let purgedCount = 0;
      let ephemeralCleanedCount = 0;
      const ephemeralBreakdown: EphemeralCleanupBreakdown = {
        receipts: 0,
        leases: 0,
        rateLimits: 0,
        statisticsCache: 0,
      };
      let lastCursorId: number | null = null;
      let hitLimitOrStop = false;

      // Sob exclusão mútua global, recupera execuções anteriores interrompidas antes de iniciar a nova.
      const recoveredInterruptedRuns = await recoverInterruptedRetentionRuns(pool, runId);

      await pool.query(
        `INSERT INTO retention_job_runs (
           id, job_type, status, triggered_by, actor_user_id, batch_size, max_batches,
           batches_processed, soft_deleted_count, purged_count, ephemeral_cleaned_count, started_at
         ) VALUES ($1, $2, 'running', $3, $4, $5, $6, 0, 0, 0, 0, NOW())`,
        [
          runId,
          jobType,
          options.triggeredBy,
          options.actorUserId ?? null,
          batchSize,
          maxBatches,
        ]
      );

      try {
        // Estágio 1: Exclusão lógica de simulações com retention_expires_at vencido (nunca NULL).
        if (jobType === 'soft_delete_expired' || jobType === 'full_cycle') {
          while (true) {
            if (batchesProcessed >= maxBatches || !shouldContinue()) {
              hitLimitOrStop = true;
              break;
            }

            const batchResult = await runWithTransaction(pool, async (client) => {
              const selected = await client.query<{ id: number }>(
                `SELECT id
                 FROM simulations
                 WHERE deleted_at IS NULL
                   AND status IS DISTINCT FROM 'deleted'
                   AND retention_expires_at IS NOT NULL
                   AND retention_expires_at <= NOW()
                 ORDER BY retention_expires_at ASC, id ASC
                 LIMIT $1
                 FOR UPDATE SKIP LOCKED`,
                [batchSize]
              );

              if (selected.rows.length === 0) {
                return { selectedCount: 0, updatedCount: 0, lastId: null as number | null };
              }

              const ids = selected.rows.map((r) => Number(r.id));
              const updated = await client.query(
                `UPDATE simulations
                 SET status = 'deleted',
                     deleted_at = NOW(),
                     updated_at = NOW()
                 WHERE id = ANY($1::int[])`,
                [ids]
              );

              return {
                selectedCount: ids.length,
                updatedCount: Number(updated.rowCount ?? ids.length),
                lastId: ids[ids.length - 1] ?? null,
              };
            });

            if (batchResult.selectedCount === 0) {
              break;
            }

            batchesProcessed += 1;
            softDeletedCount += batchResult.updatedCount;
            if (batchResult.lastId !== null) {
              lastCursorId = batchResult.lastId;
            }

            await persistRunProgress(pool, {
              runId,
              batchesProcessed,
              softDeletedCount,
              purgedCount,
              ephemeralCleanedCount,
              lastCursorId,
            });

            if (batchResult.selectedCount < batchSize) {
              break;
            }
          }
        }

        // Estágio 2: Purga física exclusiva após 30 dias completos de quarentena em soft-delete.
        if (!hitLimitOrStop && (jobType === 'purge_quarantined' || jobType === 'full_cycle')) {
          while (true) {
            if (batchesProcessed >= maxBatches || !shouldContinue()) {
              hitLimitOrStop = true;
              break;
            }

            const batchResult = await runWithTransaction(pool, async (client) => {
              const selected = await client.query<{ id: number }>(
                `SELECT id
                 FROM simulations
                 WHERE status = 'deleted'
                   AND deleted_at IS NOT NULL
                   AND deleted_at <= NOW() - ($2::int * INTERVAL '1 day')
                 ORDER BY deleted_at ASC, id ASC
                 LIMIT $1
                 FOR UPDATE SKIP LOCKED`,
                [batchSize, SIMULATION_SOFT_DELETE_QUARANTINE_DAYS]
              );

              if (selected.rows.length === 0) {
                return { selectedCount: 0, deletedCount: 0, lastId: null as number | null };
              }

              const ids = selected.rows.map((r) => Number(r.id));
              const deleted = await client.query(
                'DELETE FROM simulations WHERE id = ANY($1::int[])',
                [ids]
              );

              return {
                selectedCount: ids.length,
                deletedCount: Number(deleted.rowCount ?? ids.length),
                lastId: ids[ids.length - 1] ?? null,
              };
            });

            if (batchResult.selectedCount === 0) {
              break;
            }

            batchesProcessed += 1;
            purgedCount += batchResult.deletedCount;
            if (batchResult.lastId !== null) {
              lastCursorId = batchResult.lastId;
            }

            await persistRunProgress(pool, {
              runId,
              batchesProcessed,
              softDeletedCount,
              purgedCount,
              ephemeralCleanedCount,
              lastCursorId,
            });

            if (batchResult.selectedCount < batchSize) {
              break;
            }
          }
        }

        // Estágio 3: Limpeza em lotes dos estados efêmeros vencidos (F-01).
        if (!hitLimitOrStop && (jobType === 'ephemeral_state_cleanup' || jobType === 'full_cycle')) {
          const ephemeralTasks: Array<{
            key: keyof EphemeralCleanupBreakdown;
            sqlText: string;
          }> = [
            {
              key: 'receipts',
              sqlText: `WITH expired AS (
                          SELECT engine_execution_id
                          FROM simulation_execution_receipts
                          WHERE expires_at <= NOW()
                          ORDER BY expires_at ASC, engine_execution_id ASC
                          LIMIT $1
                        )
                        DELETE FROM simulation_execution_receipts r
                        USING expired e
                        WHERE r.engine_execution_id = e.engine_execution_id`,
            },
            {
              key: 'leases',
              sqlText: `WITH expired AS (
                          SELECT id
                          FROM concurrency_leases
                          WHERE expires_at <= NOW()
                          ORDER BY expires_at ASC, id ASC
                          LIMIT $1
                        )
                        DELETE FROM concurrency_leases c
                        USING expired e
                        WHERE c.id = e.id`,
            },
            {
              key: 'rateLimits',
              sqlText: `WITH expired AS (
                          SELECT key
                          FROM rate_limit_buckets
                          WHERE reset_time <= NOW()
                          ORDER BY reset_time ASC, key ASC
                          LIMIT $1
                        )
                        DELETE FROM rate_limit_buckets b
                        USING expired e
                        WHERE b.key = e.key`,
            },
            {
              key: 'statisticsCache',
              sqlText: `WITH expired AS (
                          SELECT cache_key
                          FROM statistics_cache_entries
                          WHERE expires_at <= NOW()
                          ORDER BY expires_at ASC, cache_key ASC
                          LIMIT $1
                        )
                        DELETE FROM statistics_cache_entries c
                        USING expired e
                        WHERE c.cache_key = e.cache_key`,
            },
          ];

          for (const task of ephemeralTasks) {
            if (hitLimitOrStop) break;
            while (true) {
              if (batchesProcessed >= maxBatches || !shouldContinue()) {
                hitLimitOrStop = true;
                break;
              }
              const res = await pool.query(task.sqlText, [batchSize]);
              const removed = Number(res.rowCount ?? 0);
              if (removed === 0) {
                break;
              }
              batchesProcessed += 1;
              ephemeralBreakdown[task.key] += removed;
              ephemeralCleanedCount += removed;

              await persistRunProgress(pool, {
                runId,
                batchesProcessed,
                softDeletedCount,
                purgedCount,
                ephemeralCleanedCount,
                lastCursorId,
              });

              if (removed < batchSize) {
                break;
              }
            }
          }
        }

        const finalStatus: RetentionRunStatus = hitLimitOrStop ? 'partial' : 'completed';
        const durationMs = Math.max(0, Date.now() - startedAtMs);

        await finalizeRunRecord(pool, {
          runId,
          status: finalStatus,
          batchesProcessed,
          softDeletedCount,
          purgedCount,
          ephemeralCleanedCount,
          lastCursorId,
        });

        await insertRetentionAuditLog(pool, {
          runId,
          jobType,
          status: finalStatus,
          triggeredBy: options.triggeredBy,
          actorUserId: options.actorUserId,
          batchesProcessed,
          softDeletedCount,
          purgedCount,
          ephemeralCleanedCount,
          ephemeralBreakdown,
          durationMs,
        });

        return {
          status: finalStatus,
          runId,
          jobType,
          triggeredBy: options.triggeredBy,
          retentionDays: SIMULATION_RETENTION_DAYS,
          quarantineDays: SIMULATION_SOFT_DELETE_QUARANTINE_DAYS,
          batchSize,
          maxBatches,
          batchesProcessed,
          softDeletedCount,
          purgedCount,
          ephemeralCleanedCount,
          ephemeralBreakdown,
          lastCursorId,
          durationMs,
          recoveredInterruptedRuns,
        } satisfies RetentionJobExecutedResult;
      } catch (error) {
        const errorSummary = sanitizeErrorSummary(error);
        const durationMs = Math.max(0, Date.now() - startedAtMs);

        await finalizeRunRecord(pool, {
          runId,
          status: 'failed',
          batchesProcessed,
          softDeletedCount,
          purgedCount,
          ephemeralCleanedCount,
          lastCursorId,
          errorSummary,
        }).catch((updateErr) => {
          console.error('[retention-job] Failed to record failure status:', sanitizeErrorSummary(updateErr));
        });

        await insertRetentionAuditLog(pool, {
          runId,
          jobType,
          status: 'failed',
          triggeredBy: options.triggeredBy,
          actorUserId: options.actorUserId,
          batchesProcessed,
          softDeletedCount,
          purgedCount,
          ephemeralCleanedCount,
          ephemeralBreakdown,
          durationMs,
          errorSummary,
        }).catch((auditErr) => {
          console.error('[retention-job] Failed to write audit log:', sanitizeErrorSummary(auditErr));
        });

        return {
          status: 'failed',
          runId,
          jobType,
          triggeredBy: options.triggeredBy,
          retentionDays: SIMULATION_RETENTION_DAYS,
          quarantineDays: SIMULATION_SOFT_DELETE_QUARANTINE_DAYS,
          batchSize,
          maxBatches,
          batchesProcessed,
          softDeletedCount,
          purgedCount,
          ephemeralCleanedCount,
          ephemeralBreakdown,
          lastCursorId,
          durationMs,
          recoveredInterruptedRuns,
          errorSummary,
        } satisfies RetentionJobExecutedResult;
      }
    }
  );

  if (!lockOutcome.acquired) {
    return {
      status: 'skipped_already_running',
      jobType,
      reason: 'ADVISORY_LOCK_BUSY',
    };
  }

  return lockOutcome.value;
}

export async function listRetentionJobRuns(
  limit = 20,
  poolFactory?: () => Pick<Pool, 'query'>
): Promise<RetentionJobRunRecord[]> {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const pool = (poolFactory ?? (() => createPool()))();
  const res = await pool.query<{
    id: string;
    job_type: RetentionJobType;
    status: 'running' | RetentionRunStatus;
    triggered_by: RetentionTriggeredBy;
    actor_user_id: number | null;
    batch_size: number;
    max_batches: number;
    batches_processed: number;
    soft_deleted_count: number;
    purged_count: number;
    ephemeral_cleaned_count: number;
    last_cursor_id: number | null;
    started_at: Date | string;
    finished_at: Date | string | null;
    error_summary: string | null;
  }>(
    `SELECT
       id, job_type, status, triggered_by, actor_user_id,
       batch_size, max_batches, batches_processed,
       soft_deleted_count, purged_count, ephemeral_cleaned_count,
       last_cursor_id, started_at, finished_at, error_summary
     FROM retention_job_runs
     ORDER BY started_at DESC
     LIMIT $1`,
    [safeLimit]
  );

  return res.rows.map((row) => ({
    id: row.id,
    jobType: row.job_type,
    status: row.status,
    triggeredBy: row.triggered_by,
    actorUserId: row.actor_user_id !== null ? Number(row.actor_user_id) : null,
    batchSize: Number(row.batch_size),
    maxBatches: Number(row.max_batches),
    batchesProcessed: Number(row.batches_processed),
    softDeletedCount: Number(row.soft_deleted_count),
    purgedCount: Number(row.purged_count),
    ephemeralCleanedCount: Number(row.ephemeral_cleaned_count),
    lastCursorId: row.last_cursor_id !== null ? Number(row.last_cursor_id) : null,
    startedAt: row.started_at instanceof Date ? row.started_at.toISOString() : String(row.started_at),
    finishedAt:
      row.finished_at === null
        ? null
        : row.finished_at instanceof Date
          ? row.finished_at.toISOString()
          : String(row.finished_at),
    errorSummary: row.error_summary,
  }));
}

import http from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Pool, PoolClient } from 'pg';
import {
  clampBatchSize,
  runRetentionJob,
} from '../../server/modules/simulation-persistence/retention-job.ts';
import {
  RETENTION_CLI_EXIT_CODES,
  resolveRetentionCliOutcome,
} from '../../server/scripts/run-retention.ts';
import { adminRouter } from '../../server/modules/admin/router.ts';
import { adminAuth } from '../../src/lib/firebase-admin.ts';
import * as dbUsers from '../../src/db/users.ts';

interface SimRow {
  id: number;
  status: string;
  deleted_at: Date | null;
  retention_expires_at: Date | null;
  updated_at: Date;
}

class FakeRetentionPostgres {
  public nowMs = Date.UTC(2027, 5, 1, 12, 0, 0);
  public advisoryLockHeld = false;
  public lockUnlockCount = 0;
  public lockAcquireCount = 0;
  public failOnSoftDelete = false;
  public failOnRecoveryAuditInsert = false;
  public failErrorMessage =
    'Connection failed postgres://user:secret@host/prod?password=supersecret Bearer eyJabc.def.ghi';
  public inTransaction = false;
  public txSeq = 0;
  public currentTxId: number | null = null;
  public rollbackCount = 0;
  public commitCount = 0;
  public recoveryUpdateTxIds: Array<number | null> = [];
  public recoveryAuditTxIds: Array<number | null> = [];

  public simulations: SimRow[] = [];
  public expiredReceipts = 0;
  public validReceipts = 0;
  public expiredLeases = 0;
  public expiredRateLimits = 0;
  public expiredStatsCache = 0;
  public runs = new Map<string, Record<string, unknown>>();
  public auditLogs: Array<Record<string, unknown>> = [];

  private txSnapshot: {
    runs: Map<string, Record<string, unknown>>;
    auditLogs: Array<Record<string, unknown>>;
  } | null = null;

  private cloneRuns(): Map<string, Record<string, unknown>> {
    const copy = new Map<string, Record<string, unknown>>();
    for (const [k, v] of this.runs.entries()) {
      copy.set(k, { ...v });
    }
    return copy;
  }

  public async query<T = Record<string, unknown>>(
    text: string,
    values: unknown[] = []
  ): Promise<{ rows: T[]; rowCount: number }> {
    const sql = text.replace(/\s+/g, ' ').trim();
    if (sql === 'BEGIN') {
      this.inTransaction = true;
      this.txSeq += 1;
      this.currentTxId = this.txSeq;
      this.txSnapshot = {
        runs: this.cloneRuns(),
        auditLogs: this.auditLogs.map((a) => ({ ...a })),
      };
      return { rows: [], rowCount: 0 };
    }
    if (sql === 'COMMIT') {
      this.inTransaction = false;
      this.currentTxId = null;
      this.txSnapshot = null;
      this.commitCount += 1;
      return { rows: [], rowCount: 0 };
    }
    if (sql === 'ROLLBACK') {
      if (this.txSnapshot) {
        this.runs = this.txSnapshot.runs;
        this.auditLogs = this.txSnapshot.auditLogs;
      }
      this.inTransaction = false;
      this.currentTxId = null;
      this.txSnapshot = null;
      this.rollbackCount += 1;
      return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('SELECT pg_try_advisory_lock')) {
      if (this.advisoryLockHeld) {
        return { rows: [{ locked: false } as unknown as T], rowCount: 1 };
      }
      this.advisoryLockHeld = true;
      this.lockAcquireCount += 1;
      return { rows: [{ locked: true } as unknown as T], rowCount: 1 };
    }
    if (sql.startsWith('SELECT pg_advisory_unlock')) {
      this.advisoryLockHeld = false;
      this.lockUnlockCount += 1;
      return { rows: [{ pg_advisory_unlock: true } as unknown as T], rowCount: 1 };
    }
    if (
      sql.startsWith("UPDATE retention_job_runs SET status = 'failed', finished_at = NOW()") &&
      sql.includes("WHERE status = 'running' AND finished_at IS NULL")
    ) {
      this.recoveryUpdateTxIds.push(this.currentTxId);
      const reason = String(values[0]);
      const recovered: Record<string, unknown>[] = [];
      for (const row of this.runs.values()) {
        if (row.status === 'running' && (row.finished_at === null || row.finished_at === undefined)) {
          row.status = 'failed';
          row.finished_at = new Date(this.nowMs);
          if (!row.error_summary || String(row.error_summary).trim() === '') {
            row.error_summary = reason;
          }
          recovered.push({ ...row });
        }
      }
      return { rows: recovered as unknown as T[], rowCount: recovered.length };
    }
    if (sql.startsWith('INSERT INTO retention_job_runs')) {
      const [id, jobType, triggeredBy, actorUserId, batchSize, maxBatches] = values;
      this.runs.set(String(id), {
        id: String(id),
        job_type: jobType,
        status: 'running',
        triggered_by: triggeredBy,
        actor_user_id: actorUserId,
        batch_size: batchSize,
        max_batches: maxBatches,
        batches_processed: 0,
        soft_deleted_count: 0,
        purged_count: 0,
        ephemeral_cleaned_count: 0,
        last_cursor_id: null,
        finished_at: null,
        error_summary: null,
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE retention_job_runs SET batches_processed = $2')) {
      const row = this.runs.get(String(values[0]));
      if (row) {
        row.batches_processed = values[1];
        row.soft_deleted_count = values[2];
        row.purged_count = values[3];
        row.ephemeral_cleaned_count = values[4];
        row.last_cursor_id = values[5];
      }
      return { rows: [], rowCount: row ? 1 : 0 };
    }
    if (sql.startsWith('UPDATE retention_job_runs SET status = $2')) {
      const row = this.runs.get(String(values[0]));
      if (row) {
        row.status = values[1];
        row.batches_processed = values[2];
        row.soft_deleted_count = values[3];
        row.purged_count = values[4];
        row.ephemeral_cleaned_count = values[5];
        row.last_cursor_id = values[6];
        row.finished_at = new Date(this.nowMs);
        row.error_summary = values[7];
      }
      return { rows: [], rowCount: row ? 1 : 0 };
    }
    if (sql.startsWith('INSERT INTO audit_logs')) {
      const operation = String(values[1]);
      const targetId = String(values[2]);
      if (operation === 'RETENTION_JOB_RECOVERED') {
        this.recoveryAuditTxIds.push(this.currentTxId);
        if (this.failOnRecoveryAuditInsert) {
          throw new Error('Simulated audit_logs insert failure');
        }
        const alreadyExists = this.auditLogs.some(
          (a) => a.operation === 'RETENTION_JOB_RECOVERED' && a.target_id === targetId
        );
        if (sql.includes('WHERE NOT EXISTS') && alreadyExists) {
          return { rows: [], rowCount: 0 };
        }
      }
      this.auditLogs.push({
        sql,
        actor_user_id: values[0],
        operation,
        target_id: targetId,
        change_details: JSON.parse(String(values[3])),
      });
      return { rows: [], rowCount: 1 };
    }

    // Estágio 1: soft delete
    if (sql.includes('FROM simulations WHERE deleted_at IS NULL') && sql.includes('FOR UPDATE SKIP LOCKED')) {
      if (this.failOnSoftDelete) {
        throw new Error(this.failErrorMessage);
      }
      const limit = Number(values[0]);
      const eligible = this.simulations
        .filter(
          (s) =>
            s.deleted_at === null &&
            s.status !== 'deleted' &&
            s.retention_expires_at !== null &&
            s.retention_expires_at.getTime() <= this.nowMs
        )
        .sort((a, b) => a.retention_expires_at!.getTime() - b.retention_expires_at!.getTime() || a.id - b.id)
        .slice(0, limit);
      return { rows: eligible.map((s) => ({ id: s.id })) as unknown as T[], rowCount: eligible.length };
    }
    if (sql.startsWith("UPDATE simulations SET status = 'deleted'")) {
      const ids = new Set((values[0] as number[]) ?? []);
      let count = 0;
      for (const s of this.simulations) {
        if (ids.has(s.id)) {
          s.status = 'deleted';
          s.deleted_at = new Date(this.nowMs);
          s.updated_at = new Date(this.nowMs);
          count += 1;
        }
      }
      return { rows: [], rowCount: count };
    }

    // Estágio 2: purga física pós 30 dias
    if (sql.includes("FROM simulations WHERE status = 'deleted'") && sql.includes('FOR UPDATE SKIP LOCKED')) {
      const limit = Number(values[0]);
      const quarantineDays = Number(values[1]);
      const cutoff = this.nowMs - quarantineDays * 86_400_000;
      const eligible = this.simulations
        .filter((s) => s.status === 'deleted' && s.deleted_at !== null && s.deleted_at.getTime() <= cutoff)
        .sort((a, b) => a.deleted_at!.getTime() - b.deleted_at!.getTime() || a.id - b.id)
        .slice(0, limit);
      return { rows: eligible.map((s) => ({ id: s.id })) as unknown as T[], rowCount: eligible.length };
    }
    if (sql.startsWith('DELETE FROM simulations WHERE id = ANY($1::int[])')) {
      const ids = new Set((values[0] as number[]) ?? []);
      const before = this.simulations.length;
      this.simulations = this.simulations.filter((s) => !ids.has(s.id));
      return { rows: [], rowCount: before - this.simulations.length };
    }

    // Estágio 3: efêmeros
    if (sql.includes('DELETE FROM simulation_execution_receipts')) {
      const take = Math.min(this.expiredReceipts, Number(values[0]));
      this.expiredReceipts -= take;
      return { rows: [], rowCount: take };
    }
    if (sql.includes('DELETE FROM concurrency_leases')) {
      const take = Math.min(this.expiredLeases, Number(values[0]));
      this.expiredLeases -= take;
      return { rows: [], rowCount: take };
    }
    if (sql.includes('DELETE FROM rate_limit_buckets')) {
      const take = Math.min(this.expiredRateLimits, Number(values[0]));
      this.expiredRateLimits -= take;
      return { rows: [], rowCount: take };
    }
    if (sql.includes('DELETE FROM statistics_cache_entries')) {
      const take = Math.min(this.expiredStatsCache, Number(values[0]));
      this.expiredStatsCache -= take;
      return { rows: [], rowCount: take };
    }

    throw new Error(`Unhandled retention fake SQL: ${sql}`);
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

describe('Etapa 5.5.1-C (F-10) — Job de retenção e proteção administrativa', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('limita batchSize em <= 500 e impede execuções concorrentes via advisory lock', async () => {
    expect(clampBatchSize(9999)).toBe(500);
    expect(clampBatchSize(0)).toBe(1);

    const fakeDb = new FakeRetentionPostgres();
    fakeDb.advisoryLockHeld = true;

    const skipped = await runRetentionJob({
      triggeredBy: 'cli_cron',
      batchSize: 9999,
      poolFactory: () => fakeDb.asPool(),
    });
    expect(skipped).toEqual({
      status: 'skipped_already_running',
      jobType: 'full_cycle',
      reason: 'ADVISORY_LOCK_BUSY',
    });
  });

  it('preserva legados NULL, ativas no prazo e quarentena < 30d; aplica soft-delete, purga e limpeza efêmera com retomada idempotente', async () => {
    const fakeDb = new FakeRetentionPostgres();
    const day = 86_400_000;

    fakeDb.simulations = [
      // ID alto mas expiração mais antiga -> processado primeiro; prova que last_cursor_id não pula ID=10!
      {
        id: 500,
        status: 'completed',
        deleted_at: null,
        retention_expires_at: new Date(fakeDb.nowMs - 40 * day),
        updated_at: new Date(fakeDb.nowMs),
      },
      {
        id: 10,
        status: 'completed',
        deleted_at: null,
        retention_expires_at: new Date(fakeDb.nowMs - 10 * day),
        updated_at: new Date(fakeDb.nowMs),
      },
      // Legado sem retention_expires_at -> NUNCA tocar.
      {
        id: 2,
        status: 'completed',
        deleted_at: null,
        retention_expires_at: null,
        updated_at: new Date(fakeDb.nowMs),
      },
      // Ativa dentro de 365 dias -> NUNCA tocar.
      {
        id: 3,
        status: 'completed',
        deleted_at: null,
        retention_expires_at: new Date(fakeDb.nowMs + 100 * day),
        updated_at: new Date(fakeDb.nowMs),
      },
      // Soft-deleted em quarentena (15 dias < 30 dias) -> NUNCA purgar.
      {
        id: 4,
        status: 'deleted',
        deleted_at: new Date(fakeDb.nowMs - 15 * day),
        retention_expires_at: new Date(fakeDb.nowMs - 60 * day),
        updated_at: new Date(fakeDb.nowMs),
      },
      // Soft-deleted há 31 dias -> purga física permitida.
      {
        id: 5,
        status: 'deleted',
        deleted_at: new Date(fakeDb.nowMs - 31 * day),
        retention_expires_at: new Date(fakeDb.nowMs - 90 * day),
        updated_at: new Date(fakeDb.nowMs),
      },
    ];
    fakeDb.expiredReceipts = 2;
    fakeDb.validReceipts = 1;
    fakeDb.expiredLeases = 1;
    fakeDb.expiredRateLimits = 3;
    fakeDb.expiredStatsCache = 2;

    // Execução 1: interrompe após 1 lote -> parcial, lastCursorId = 500.
    let batchesSeen = 0;
    const partial = await runRetentionJob({
      triggeredBy: 'cli_cron',
      jobType: 'full_cycle',
      batchSize: 1,
      maxBatches: 10,
      poolFactory: () => fakeDb.asPool(),
      shouldContinue: () => {
        batchesSeen += 1;
        return batchesSeen === 1;
      },
    });
    expect(partial.status).toBe('partial');
    if (partial.status === 'partial') {
      expect(partial.softDeletedCount).toBe(1);
      expect(partial.lastCursorId).toBe(500);
    }

    // Execução 2: retomada idempotente encontra ID=10 mesmo sendo < 500.
    const completed = await runRetentionJob({
      triggeredBy: 'cli_cron',
      jobType: 'full_cycle',
      batchSize: 1,
      maxBatches: 20,
      poolFactory: () => fakeDb.asPool(),
    });
    expect(completed.status).toBe('completed');
    if (completed.status === 'completed') {
      expect(completed.softDeletedCount).toBe(1); // ID=10
      expect(completed.purgedCount).toBe(1); // ID=5
      expect(completed.ephemeralCleanedCount).toBe(8);
    }

    const remainingIds = fakeDb.simulations.map((s) => s.id).sort((a, b) => a - b);
    expect(remainingIds).toEqual([2, 3, 4, 10, 500]);
    expect(fakeDb.validReceipts).toBe(1);
    expect(fakeDb.advisoryLockHeld).toBe(false);
    expect(fakeDb.lockUnlockCount).toBe(2);
    expect(fakeDb.auditLogs.length).toBe(2);
  });

  it('sanitiza error_summary sem vazar credenciais/tokens e libera advisory lock em caso de falha', async () => {
    const fakeDb = new FakeRetentionPostgres();
    fakeDb.failOnSoftDelete = true;

    const failed = await runRetentionJob({
      triggeredBy: 'admin_api',
      actorUserId: 9,
      jobType: 'soft_delete_expired',
      poolFactory: () => fakeDb.asPool(),
    });

    expect(failed.status).toBe('failed');
    if (failed.status === 'failed') {
      expect(failed.errorSummary).not.toContain('supersecret');
      expect(failed.errorSummary).not.toContain('eyJabc.def.ghi');
      expect(failed.errorSummary).toContain('[redacted-dsn]');
      expect(failed.errorSummary).toContain('[redacted]');
    }
    expect(fakeDb.advisoryLockHeld).toBe(false);
    expect(fakeDb.lockUnlockCount).toBe(1);
    expect(fakeDb.auditLogs.length).toBe(1);

    // Privacidade estrita: nunca gravar actor_uid, ip_address, e-mail, UID ou payloads.
    const audit = fakeDb.auditLogs[0];
    expect(String(audit.sql)).not.toContain('actor_uid');
    expect(String(audit.sql)).not.toContain('ip_address');
    expect(audit.actor_user_id).toBe(9);
    expect(audit.operation).toBe('RETENTION_JOB_RUN');
    const details = audit.change_details as Record<string, unknown>;
    expect(details).not.toHaveProperty('actorUid');
    expect(details).not.toHaveProperty('actor_uid');
    expect(details).not.toHaveProperty('ipAddress');
    expect(details).not.toHaveProperty('ip_address');
    expect(details).not.toHaveProperty('email');
    expect(details).not.toHaveProperty('uid');
    expect(details).not.toHaveProperty('resultPayload');
    expect(details).not.toHaveProperty('parameters');
    expect(details).toMatchObject({
      jobType: 'soft_delete_expired',
      status: 'failed',
      triggeredBy: 'admin_api',
      retentionDays: 365,
      quarantineDays: 30,
    });
  });

  it('recupera execuções interrompidas sob advisory lock preservando finalizadas, contadores e evitando auditoria duplicada', async () => {
    const fakeDb = new FakeRetentionPostgres();
    const completedFinishedAt = new Date(fakeDb.nowMs - 3_600_000);
    fakeDb.runs.set('run-completed', {
      id: 'run-completed',
      job_type: 'full_cycle',
      status: 'completed',
      triggered_by: 'cli_cron',
      actor_user_id: null,
      batch_size: 500,
      max_batches: 50,
      batches_processed: 4,
      soft_deleted_count: 12,
      purged_count: 3,
      ephemeral_cleaned_count: 8,
      last_cursor_id: 99,
      finished_at: completedFinishedAt,
      error_summary: null,
    });
    fakeDb.runs.set('run-interrupted', {
      id: 'run-interrupted',
      job_type: 'full_cycle',
      status: 'running',
      triggered_by: 'cli_cron',
      actor_user_id: null,
      batch_size: 500,
      max_batches: 50,
      batches_processed: 2,
      soft_deleted_count: 7,
      purged_count: 1,
      ephemeral_cleaned_count: 4,
      last_cursor_id: 42,
      finished_at: null,
      error_summary: null,
    });

    // Duas tentativas simultâneas: apenas uma adquire o advisory lock e recupera.
    const [first, second] = await Promise.all([
      runRetentionJob({
        triggeredBy: 'cli_cron',
        jobType: 'ephemeral_state_cleanup',
        poolFactory: () => fakeDb.asPool(),
      }),
      runRetentionJob({
        triggeredBy: 'cli_cron',
        jobType: 'ephemeral_state_cleanup',
        poolFactory: () => fakeDb.asPool(),
      }),
    ]);

    const outcomes = [first, second];
    const executed = outcomes.find((r) => r.status === 'completed');
    const skipped = outcomes.find((r) => r.status === 'skipped_already_running');
    expect(executed).toBeDefined();
    expect(skipped).toEqual({
      status: 'skipped_already_running',
      jobType: 'ephemeral_state_cleanup',
      reason: 'ADVISORY_LOCK_BUSY',
    });
    if (executed && executed.status === 'completed') {
      expect(executed.recoveredInterruptedRuns).toBe(1);
    }

    // Execução finalizada anterior permanece intocada.
    const completedRow = fakeDb.runs.get('run-completed')!;
    expect(completedRow.status).toBe('completed');
    expect(completedRow.finished_at).toEqual(completedFinishedAt);
    expect(completedRow.soft_deleted_count).toBe(12);

    // Execução interrompida vira 'failed', recebe finished_at e preserva contadores confirmados.
    const recoveredRow = fakeDb.runs.get('run-interrupted')!;
    expect(recoveredRow.status).toBe('failed');
    expect(recoveredRow.finished_at).toBeInstanceOf(Date);
    expect(String(recoveredRow.error_summary)).toContain('INTERRUPTED_RUN_RECOVERED');
    expect(recoveredRow.batches_processed).toBe(2);
    expect(recoveredRow.soft_deleted_count).toBe(7);
    expect(recoveredRow.purged_count).toBe(1);
    expect(recoveredRow.ephemeral_cleaned_count).toBe(4);

    // Exatamente 1 log de recuperação (sem duplicidade) e sem actor_uid/ip_address.
    const recoveryAudits = fakeDb.auditLogs.filter((a) => a.operation === 'RETENTION_JOB_RECOVERED');
    expect(recoveryAudits).toHaveLength(1);
    expect(recoveryAudits[0].target_id).toBe('run-interrupted');
    expect(String(recoveryAudits[0].sql)).not.toContain('actor_uid');
    expect(String(recoveryAudits[0].sql)).not.toContain('ip_address');
    expect((recoveryAudits[0].change_details as Record<string, unknown>).softDeletedCount).toBe(7);

    // Nova execução subsequente não encontra nada a recuperar nem duplica auditoria.
    const third = await runRetentionJob({
      triggeredBy: 'cli_cron',
      jobType: 'ephemeral_state_cleanup',
      poolFactory: () => fakeDb.asPool(),
    });
    expect(third.status).toBe('completed');
    if (third.status === 'completed') {
      expect(third.recoveredInterruptedRuns).toBe(0);
    }
    expect(fakeDb.auditLogs.filter((a) => a.operation === 'RETENTION_JOB_RECOVERED')).toHaveLength(1);
    // Comprova que UPDATE e INSERT de auditoria ocorreram dentro da mesma transação.
    expect(fakeDb.recoveryUpdateTxIds[0]).not.toBeNull();
    expect(fakeDb.recoveryAuditTxIds[0]).toBe(fakeDb.recoveryUpdateTxIds[0]);
  });

  it('faz rollback integral da recuperação quando falha a inserção em audit_logs e recupera sem duplicidade na tentativa seguinte', async () => {
    const fakeDb = new FakeRetentionPostgres();
    fakeDb.runs.set('run-atomic', {
      id: 'run-atomic',
      job_type: 'full_cycle',
      status: 'running',
      triggered_by: 'cli_cron',
      actor_user_id: null,
      batch_size: 500,
      max_batches: 50,
      batches_processed: 3,
      soft_deleted_count: 9,
      purged_count: 2,
      ephemeral_cleaned_count: 5,
      last_cursor_id: 77,
      finished_at: null,
      error_summary: null,
    });

    // 1) Falha na inserção de audit_logs -> ROLLBACK total da recuperação e liberação do advisory lock.
    fakeDb.failOnRecoveryAuditInsert = true;
    await expect(
      runRetentionJob({
        triggeredBy: 'cli_cron',
        jobType: 'ephemeral_state_cleanup',
        poolFactory: () => fakeDb.asPool(),
      })
    ).rejects.toThrow('Simulated audit_logs insert failure');

    expect(fakeDb.rollbackCount).toBe(1);
    expect(fakeDb.advisoryLockHeld).toBe(false);
    expect(fakeDb.lockUnlockCount).toBe(1);
    const rolledBack = fakeDb.runs.get('run-atomic')!;
    expect(rolledBack.status).toBe('running');
    expect(rolledBack.finished_at).toBeNull();
    expect(rolledBack.error_summary).toBeNull();
    expect(rolledBack.soft_deleted_count).toBe(9);
    expect(fakeDb.auditLogs).toHaveLength(0);

    // 2) Nova tentativa após normalização de audit_logs -> recupera e audita na mesma transação.
    fakeDb.failOnRecoveryAuditInsert = false;
    const retry = await runRetentionJob({
      triggeredBy: 'cli_cron',
      jobType: 'ephemeral_state_cleanup',
      poolFactory: () => fakeDb.asPool(),
    });
    expect(retry.status).toBe('completed');
    if (retry.status === 'completed') {
      expect(retry.recoveredInterruptedRuns).toBe(1);
    }

    const recovered = fakeDb.runs.get('run-atomic')!;
    expect(recovered.status).toBe('failed');
    expect(recovered.finished_at).toBeInstanceOf(Date);
    expect(recovered.soft_deleted_count).toBe(9);
    expect(recovered.purged_count).toBe(2);
    expect(fakeDb.recoveryUpdateTxIds.at(-1)).toBe(fakeDb.recoveryAuditTxIds.at(-1));
    expect(fakeDb.recoveryUpdateTxIds.at(-1)).not.toBeNull();

    const recoveryAudits = fakeDb.auditLogs.filter((a) => a.operation === 'RETENTION_JOB_RECOVERED');
    expect(recoveryAudits).toHaveLength(1);

    // 3) Mesmo que o registro fosse reaberto indevidamente para running, WHERE NOT EXISTS impede duplicidade.
    recovered.status = 'running';
    recovered.finished_at = null;
    await runRetentionJob({
      triggeredBy: 'cli_cron',
      jobType: 'ephemeral_state_cleanup',
      poolFactory: () => fakeDb.asPool(),
    });
    expect(fakeDb.auditLogs.filter((a) => a.operation === 'RETENTION_JOB_RECOVERED')).toHaveLength(1);
  });

  it('retorna códigos de saída corretos no CLI para completed, partial, failed e skipped_already_running', () => {
    const base = {
      runId: '11111111-1111-4111-8111-111111111111',
      jobType: 'full_cycle' as const,
      triggeredBy: 'cli_cron' as const,
      retentionDays: 365,
      quarantineDays: 30,
      batchSize: 500,
      maxBatches: 50,
      batchesProcessed: 1,
      softDeletedCount: 0,
      purgedCount: 0,
      ephemeralCleanedCount: 0,
      ephemeralBreakdown: { receipts: 0, leases: 0, rateLimits: 0, statisticsCache: 0 },
      lastCursorId: null,
      durationMs: 12,
      recoveredInterruptedRuns: 0,
    };

    const completed = resolveRetentionCliOutcome({ ...base, status: 'completed' });
    expect(completed.exitCode).toBe(RETENTION_CLI_EXIT_CODES.COMPLETED);
    expect(completed.exitCode).toBe(0);
    expect(completed.stderrMessage).toBeNull();

    const partial = resolveRetentionCliOutcome({ ...base, status: 'partial' });
    expect(partial.exitCode).toBe(RETENTION_CLI_EXIT_CODES.PARTIAL);
    expect(partial.exitCode).not.toBe(0);
    expect(partial.stderrMessage).toContain('incompleta');

    const failed = resolveRetentionCliOutcome({ ...base, status: 'failed', errorSummary: 'boom' });
    expect(failed.exitCode).toBe(RETENTION_CLI_EXIT_CODES.FAILED);
    expect(failed.exitCode).not.toBe(0);
    expect(failed.stderrMessage).toContain('falhou');

    const skipped = resolveRetentionCliOutcome({
      status: 'skipped_already_running',
      jobType: 'full_cycle',
      reason: 'ADVISORY_LOCK_BUSY',
    });
    expect(skipped.exitCode).toBe(RETENTION_CLI_EXIT_CODES.SKIPPED_ALREADY_RUNNING);
    expect(skipped.stderrMessage).toContain('NÃO foi concluída');
  });

  it('protege POST /api/admin/retention/run com RBAC e rejeita alteração de dias de retenção pelo cliente', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/admin', adminRouter);
    const srv = await startTestServer(app);

    try {
      // Sem autenticação -> 401
      const unauth = await fetch(`${srv.baseUrl}/api/admin/retention/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobType: 'full_cycle' }),
      });
      expect(unauth.status).toBe(401);

      // Usuário comum -> 403
      vi.spyOn(adminAuth, 'verifyIdToken').mockResolvedValue({
        uid: 'uid-user',
        email: 'user@example.com',
      } as never);
      vi.spyOn(dbUsers, 'getOrCreateUser').mockResolvedValue({
        id: 5,
        uid: 'uid-user',
        name: 'User',
        email: 'user@example.com',
        status: 'active',
        role: 'user',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const forbidden = await fetch(`${srv.baseUrl}/api/admin/retention/run`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer user-token',
        },
        body: JSON.stringify({ jobType: 'full_cycle' }),
      });
      expect(forbidden.status).toBe(403);

      // Admin tentando alterar retentionDays -> 400 (.strict())
      vi.spyOn(dbUsers, 'getOrCreateUser').mockResolvedValue({
        id: 1,
        uid: 'uid-admin',
        name: 'Admin',
        email: 'admin@example.com',
        status: 'active',
        role: 'admin',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const overrideAttempt = await fetch(`${srv.baseUrl}/api/admin/retention/run`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({ jobType: 'full_cycle', retentionDays: 1 }),
      });
      expect(overrideAttempt.status).toBe(400);
    } finally {
      await srv.close();
    }
  });
});

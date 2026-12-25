import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool, PoolClient } from 'pg';

export const MIGRATION_0004_KEY = '0004_etapa5_simulation_persistence';
export const MIGRATION_0004_ADVISORY_LOCK_NS = 5402;
export const MIGRATION_0004_ADVISORY_LOCK_KEY = 1;
export const DEFAULT_BACKFILL_BATCH_SIZE = 500;

export type MigrationStage = 'A' | 'B' | 'C';
export type CheckpointStatus = 'in_progress' | 'completed' | 'failed';

export interface StageCheckpoint {
  migrationKey: string;
  stage: MigrationStage;
  status: CheckpointStatus;
  details: Record<string, unknown> | null;
  errorMessage: string | null;
  startedAt: Date;
  completedAt: Date | null;
  updatedAt: Date;
}

export interface MigrationRunOptions {
  /** Executa apenas uma etapa específica ('A' | 'B' | 'C') sem disparar as seguintes. */
  onlyStage?: MigrationStage;
  /** Tamanho do lote do backfill (máx. 500, padrão 500). */
  batchSize?: number;
  /** Caminho customizado para Stage A SQL (opcional, para testes). */
  stageASqlPath?: string;
  /** Caminho customizado para Stage C SQL (opcional, para testes). */
  stageCSqlPath?: string;
  /** Hook opcional para simular falha entre lotes ou testar retomada em ambiente de teste. */
  onBatchCommitted?: (batchNumber: number, updatedInBatch: number) => Promise<void> | void;
  /** Gerador de UUID injetável para testes determinísticos de colisão (padrão: crypto.randomUUID). */
  uuidGenerator?: () => string;
  /** Schema PostgreSQL opcional (estritamente validado) para testes isolados. */
  searchPath?: string;
}

export interface MigrationStageResult {
  stage: MigrationStage;
  skipped: boolean;
  details: Record<string, unknown>;
}

export interface MigrationRunSummary {
  migrationKey: string;
  completedStages: MigrationStage[];
  lastCompletedStage: MigrationStage | null;
  results: MigrationStageResult[];
}

export class MigrationStageError extends Error {
  public readonly stage: MigrationStage;
  public readonly code: string;

  constructor(stage: MigrationStage, code: string, message: string, cause?: unknown) {
    super(message);
    this.name = 'MigrationStageError';
    this.stage = stage;
    this.code = code;
    if (cause !== undefined) {
      (this as { cause?: unknown }).cause = cause;
    }
  }
}

const DEFAULT_STAGE_A_PATH = path.resolve('drizzle/0004_etapa5_simulation_persistence_stage_a.sql');
const DEFAULT_STAGE_C_PATH = path.resolve('drizzle/0004_etapa5_simulation_persistence_stage_c.sql');

async function hasCheckpointsTable(client: PoolClient): Promise<boolean> {
  const res = await client.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM information_schema.tables
       WHERE table_schema = current_schema()
         AND table_name = 'schema_migration_checkpoints'
     ) AS exists`
  );
  return Boolean(res.rows[0]?.exists);
}

/**
 * Consulta os checkpoints registrados para identificar a última etapa concluída da migração 0004.
 */
export async function getMigrationCheckpointStatus(
  clientOrPool: Pool | PoolClient
): Promise<{
  checkpoints: StageCheckpoint[];
  lastCompletedStage: MigrationStage | null;
}> {
  const tableCheck = await clientOrPool.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM information_schema.tables
       WHERE table_schema = current_schema()
         AND table_name = 'schema_migration_checkpoints'
     ) AS exists`
  );
  if (!tableCheck.rows[0]?.exists) {
    return { checkpoints: [], lastCompletedStage: null };
  }

  const res = await clientOrPool.query<{
    migration_key: string;
    stage: MigrationStage;
    status: CheckpointStatus;
    details: Record<string, unknown> | null;
    error_message: string | null;
    started_at: Date;
    completed_at: Date | null;
    updated_at: Date;
  }>(
    `SELECT migration_key, stage, status, details, error_message, started_at, completed_at, updated_at
     FROM schema_migration_checkpoints
     WHERE migration_key = $1
     ORDER BY stage ASC`,
    [MIGRATION_0004_KEY]
  );

  const checkpoints: StageCheckpoint[] = res.rows.map((row) => ({
    migrationKey: row.migration_key,
    stage: row.stage,
    status: row.status,
    details: row.details,
    errorMessage: row.error_message,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    updatedAt: row.updated_at,
  }));

  let lastCompletedStage: MigrationStage | null = null;
  for (const stage of ['A', 'B', 'C'] as const) {
    const cp = checkpoints.find((c) => c.stage === stage);
    if (cp && cp.status === 'completed') {
      lastCompletedStage = stage;
    } else {
      break;
    }
  }

  return { checkpoints, lastCompletedStage };
}

async function upsertCheckpoint(
  client: PoolClient,
  stage: MigrationStage,
  status: CheckpointStatus,
  details: Record<string, unknown> | null,
  errorMessage: string | null
): Promise<void> {
  if (!(await hasCheckpointsTable(client))) {
    return;
  }

  await client.query(
    `INSERT INTO schema_migration_checkpoints (
       migration_key, stage, status, details, error_message, started_at, completed_at, updated_at
     ) VALUES (
       $1, $2, $3, $4::jsonb, $5, NOW(),
       CASE WHEN $3 = 'completed' THEN NOW() ELSE NULL END,
       NOW()
     )
     ON CONFLICT (migration_key, stage) DO UPDATE SET
       status = EXCLUDED.status,
       details = COALESCE(EXCLUDED.details, schema_migration_checkpoints.details),
       error_message = EXCLUDED.error_message,
       completed_at = CASE WHEN EXCLUDED.status = 'completed' THEN NOW() ELSE NULL END,
       updated_at = NOW()`,
    [MIGRATION_0004_KEY, stage, status, details ? JSON.stringify(details) : null, errorMessage]
  );
}

async function isStageCompleted(client: PoolClient, stage: MigrationStage): Promise<boolean> {
  if (!(await hasCheckpointsTable(client))) {
    return false;
  }
  const res = await client.query<{ status: string }>(
    `SELECT status
     FROM schema_migration_checkpoints
     WHERE migration_key = $1 AND stage = $2`,
    [MIGRATION_0004_KEY, stage]
  );
  return res.rows[0]?.status === 'completed';
}

async function runStageA(
  client: PoolClient,
  stageASqlPath: string
): Promise<MigrationStageResult> {
  if (await isStageCompleted(client, 'A')) {
    return { stage: 'A', skipped: true, details: { reason: 'ALREADY_COMPLETED' } };
  }

  const sqlText = fs.readFileSync(stageASqlPath, 'utf8');

  try {
    await client.query('BEGIN');
    const preDiag = await client.query<{ total_rows: string }>(
      'SELECT COUNT(*)::text AS total_rows FROM simulations'
    );
    await client.query(sqlText);
    const details = {
      preExistingSimulations: Number(preDiag.rows[0]?.total_rows ?? 0),
    };
    await upsertCheckpoint(client, 'A', 'completed', details, null);
    await client.query('COMMIT');
    return { stage: 'A', skipped: false, details };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    const msg = error instanceof Error ? error.message : String(error);
    await upsertCheckpoint(client, 'A', 'failed', null, msg).catch(() => undefined);
    throw new MigrationStageError('A', 'STAGE_A_FAILED', `Etapa A falhou: ${msg}`, error);
  }
}

async function runStageB(
  client: PoolClient,
  batchSize: number,
  uuidGenerator: () => string,
  onBatchCommitted?: (batchNumber: number, updatedInBatch: number) => Promise<void> | void
): Promise<MigrationStageResult> {
  if (!(await isStageCompleted(client, 'A'))) {
    throw new MigrationStageError(
      'B',
      'STAGE_A_REQUIRED',
      'Etapa B interrompida: a Etapa A precisa estar concluída antes do backfill.'
    );
  }

  if (await isStageCompleted(client, 'B')) {
    // Revalidação rápida: garante que não surgiram linhas nulas residuais.
    const residual = await client.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM simulations
       WHERE public_id IS NULL
          OR simulation_kind IS NULL
          OR execution_origin IS NULL
          OR reproducibility_level IS NULL
          OR updated_at IS NULL`
    );
    if (Number(residual.rows[0]?.cnt ?? 0) === 0) {
      return { stage: 'B', skipped: true, details: { reason: 'ALREADY_COMPLETED' } };
    }
  }

  await upsertCheckpoint(client, 'B', 'in_progress', { batchSize }, null);

  let batchNumber = 0;
  let totalPublicIdsAssigned = 0;
  let totalHonestDefaultsAssigned = 0;

  try {
    // Loop de lotes dentro da MESMA conexão dedicada que segura o advisory lock de sessão.
    while (true) {
      await client.query('BEGIN');
      const selected = await client.query<{ id: number }>(
        `SELECT id
         FROM simulations
         WHERE public_id IS NULL
            OR simulation_kind IS NULL
            OR execution_origin IS NULL
            OR reproducibility_level IS NULL
            OR updated_at IS NULL
         ORDER BY id ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [batchSize]
      );

      if (selected.rows.length === 0) {
        await client.query('COMMIT');
        break;
      }

      batchNumber += 1;
      const batchUuids = new Set<string>();
      let batchPublicIds = 0;
      let batchHonestDefaults = 0;

      for (let i = 0; i < selected.rows.length; i += 1) {
        let candidateUuid = uuidGenerator();
        let attempts = 0;
        while (batchUuids.has(candidateUuid)) {
          attempts += 1;
          if (attempts > 10) {
            throw new Error(
              `Falha ao gerar UUID v4 único para o lote ${batchNumber} após ${attempts} tentativas.`
            );
          }
          candidateUuid = uuidGenerator();
        }
        batchUuids.add(candidateUuid);
      }

      // Defesa em profundidade: evita colisão com UUIDs já persistidos antes do índice UNIQUE (Etapa C).
      const candidateList = Array.from(batchUuids);
      const existingCollisionRes = await client.query<{ public_id: string }>(
        'SELECT public_id::text AS public_id FROM simulations WHERE public_id = ANY($1::uuid[])',
        [candidateList]
      );
      const colliding = new Set(existingCollisionRes.rows.map((r) => r.public_id));
      const assignments: Array<{ id: number; uuid: string }> = [];
      const rowUuids = candidateList;

      for (let i = 0; i < selected.rows.length; i += 1) {
        let finalUuid = rowUuids[i];
        let attempts = 0;
        while (colliding.has(finalUuid)) {
          attempts += 1;
          if (attempts > 10) {
            throw new Error(
              `Colisão persistente de UUID v4 no lote ${batchNumber} após ${attempts} tentativas.`
            );
          }
          const next = uuidGenerator();
          if (!batchUuids.has(next) && !colliding.has(next)) {
            const existsRes = await client.query<{ exists: boolean }>(
              'SELECT EXISTS (SELECT 1 FROM simulations WHERE public_id = $1::uuid) AS exists',
              [next]
            );
            if (!existsRes.rows[0]?.exists) {
              batchUuids.add(next);
              finalUuid = next;
              break;
            }
          }
        }
        assignments.push({ id: selected.rows[i].id, uuid: finalUuid });
      }

      for (const assignment of assignments) {
        const updateRes = await client.query<{
          assigned_uuid: boolean;
        }>(
          `UPDATE simulations
           SET
             public_id = COALESCE(public_id, $1::uuid),
             simulation_kind = COALESCE(simulation_kind, 'legacy_unknown'),
             execution_origin = COALESCE(execution_origin, 'legacy'),
             reproducibility_level = COALESCE(reproducibility_level, 'unavailable'),
             updated_at = COALESCE(updated_at, created_at)
           WHERE id = $2
           RETURNING (public_id = $1::uuid) AS assigned_uuid`,
          [assignment.uuid, assignment.id]
        );

        if (updateRes.rowCount === 1) {
          batchHonestDefaults += 1;
          if (updateRes.rows[0]?.assigned_uuid) {
            batchPublicIds += 1;
          }
        }
      }

      await client.query('COMMIT');
      totalPublicIdsAssigned += batchPublicIds;
      totalHonestDefaultsAssigned += batchHonestDefaults;

      if (onBatchCommitted) {
        await onBatchCommitted(batchNumber, selected.rows.length);
      }
    }

    // Verificação pré-conclusão da Etapa B antes de marcar completed
    const verifyRes = await client.query<{ null_public: string; dup_public: string; null_other: string }>(
      `SELECT
         COUNT(*) FILTER (WHERE public_id IS NULL)::text AS null_public,
         (COUNT(*) - COUNT(DISTINCT public_id))::text AS dup_public,
         COUNT(*) FILTER (
           WHERE simulation_kind IS NULL
              OR execution_origin IS NULL
              OR reproducibility_level IS NULL
              OR updated_at IS NULL
         )::text AS null_other
       FROM simulations`
    );
    const nullPublic = Number(verifyRes.rows[0]?.null_public ?? 0);
    const dupPublic = Number(verifyRes.rows[0]?.dup_public ?? 0);
    const nullOther = Number(verifyRes.rows[0]?.null_other ?? 0);

    if (nullPublic > 0 || dupPublic > 0 || nullOther > 0) {
      throw new Error(
        `Validação pós-backfill falhou (null_public=${nullPublic}, dup_public=${dupPublic}, null_other=${nullOther}).`
      );
    }

    const details = {
      batchesProcessed: batchNumber,
      publicIdsAssigned: totalPublicIdsAssigned,
      rowsNormalized: totalHonestDefaultsAssigned,
      nullPublicAfter: nullPublic,
      duplicatePublicAfter: dupPublic,
    };
    await upsertCheckpoint(client, 'B', 'completed', details, null);
    return { stage: 'B', skipped: false, details };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    const msg = error instanceof Error ? error.message : String(error);
    await upsertCheckpoint(
      client,
      'B',
      'failed',
      {
        batchesCompletedBeforeFailure: batchNumber,
        publicIdsAssignedBeforeFailure: totalPublicIdsAssigned,
      },
      msg
    ).catch(() => undefined);
    throw new MigrationStageError('B', 'STAGE_B_FAILED', `Etapa B falhou: ${msg}`, error);
  }
}

async function runStageC(
  client: PoolClient,
  stageCSqlPath: string
): Promise<MigrationStageResult> {
  if (!(await isStageCompleted(client, 'A')) || !(await isStageCompleted(client, 'B'))) {
    throw new MigrationStageError(
      'C',
      'PREVIOUS_STAGE_REQUIRED',
      'Etapa C interrompida: as Etapas A e B precisam estar concluídas antes da validação final e aplicação das constraints.'
    );
  }

  if (await isStageCompleted(client, 'C')) {
    return { stage: 'C', skipped: true, details: { reason: 'ALREADY_COMPLETED' } };
  }

  const sqlText = fs.readFileSync(stageCSqlPath, 'utf8');

  try {
    await client.query('BEGIN');
    await client.query(sqlText);
    const postDiag = await client.query<{ total_rows: string }>(
      'SELECT COUNT(*)::text AS total_rows FROM simulations'
    );
    const details = {
      totalSimulationsAfter: Number(postDiag.rows[0]?.total_rows ?? 0),
    };
    await upsertCheckpoint(client, 'C', 'completed', details, null);
    await client.query('COMMIT');
    return { stage: 'C', skipped: false, details };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    const msg = error instanceof Error ? error.message : String(error);
    await upsertCheckpoint(client, 'C', 'failed', null, msg).catch(() => undefined);
    throw new MigrationStageError('C', 'STAGE_C_FAILED', `Etapa C falhou: ${msg}`, error);
  }
}

/**
 * Executa a migração 0004 coordenada em três etapas independentes (A -> B -> C),
 * mantendo UMA ÚNICA conexão dedicada fora do pool durante todo o procedimento
 * e retendo o advisory lock de sessão `pg_try_advisory_lock(5402, 1)` entre lotes.
 *
 * Se qualquer etapa falhar, interrompe imediatamente sem executar as etapas seguintes.
 */
export async function runSimulationPersistenceMigration(
  pool: Pool,
  options: MigrationRunOptions = {}
): Promise<MigrationRunSummary> {
  const batchSize = Math.min(
    DEFAULT_BACKFILL_BATCH_SIZE,
    Math.max(1, Math.trunc(options.batchSize ?? DEFAULT_BACKFILL_BATCH_SIZE))
  );
  const stageASqlPath = options.stageASqlPath ?? DEFAULT_STAGE_A_PATH;
  const stageCSqlPath = options.stageCSqlPath ?? DEFAULT_STAGE_C_PATH;
  const uuidGenerator = options.uuidGenerator ?? (() => crypto.randomUUID());

  const client = await pool.connect();
  let lockAcquired = false;

  try {
    if (options.searchPath) {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(options.searchPath)) {
        throw new Error(`searchPath inválido: "${options.searchPath}".`);
      }
      await client.query(`SET search_path TO "${options.searchPath}"`);
    }

    const lockRes = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1, $2) AS locked',
      [MIGRATION_0004_ADVISORY_LOCK_NS, MIGRATION_0004_ADVISORY_LOCK_KEY]
    );
    lockAcquired = Boolean(lockRes.rows[0]?.locked);

    if (!lockAcquired) {
      throw new MigrationStageError(
        options.onlyStage ?? 'B',
        'MIGRATION_LOCK_BUSY',
        'Outro processo já está executando a migração 0004 (advisory lock 5402:1 ocupado).'
      );
    }

    const results: MigrationStageResult[] = [];
    const targetStages: MigrationStage[] = options.onlyStage
      ? [options.onlyStage]
      : ['A', 'B', 'C'];

    for (const stage of targetStages) {
      if (stage === 'A') {
        results.push(await runStageA(client, stageASqlPath));
      } else if (stage === 'B') {
        results.push(
          await runStageB(client, batchSize, uuidGenerator, options.onBatchCommitted)
        );
      } else {
        results.push(await runStageC(client, stageCSqlPath));
      }
    }

    const status = await getMigrationCheckpointStatus(client);
    const completedStages = status.checkpoints
      .filter((c) => c.status === 'completed')
      .map((c) => c.stage);

    return {
      migrationKey: MIGRATION_0004_KEY,
      completedStages,
      lastCompletedStage: status.lastCompletedStage,
      results,
    };
  } finally {
    if (lockAcquired) {
      await client
        .query('SELECT pg_advisory_unlock($1, $2)', [
          MIGRATION_0004_ADVISORY_LOCK_NS,
          MIGRATION_0004_ADVISORY_LOCK_KEY,
        ])
        .catch(() => undefined);
    }
    client.release();
  }
}

/**
 * Execução CLI protegida: nunca aplica em produção automaticamente.
 * Exige `NODE_ENV=test` (banco exclusivo `*_test`) ou flag explícita `--allow-target-db`.
 */
async function runCli(): Promise<void> {
  const args = process.argv.slice(2);
  const stageArg = args.find((a) => a.startsWith('--stage='));
  const onlyStage = stageArg ? (stageArg.split('=')[1] as MigrationStage) : undefined;
  const allowTarget = args.includes('--allow-target-db');

  if (onlyStage && !['A', 'B', 'C'].includes(onlyStage)) {
    throw new Error(`Etapa inválida "${onlyStage}". Use --stage=A, --stage=B ou --stage=C.`);
  }

  if (process.env.NODE_ENV !== 'test' && !allowTarget) {
    throw new Error(
      'Execução bloqueada por segurança: fora de NODE_ENV=test é obrigatório informar --allow-target-db explicitamente.'
    );
  }

  const { createPool } = await import('../index.ts');
  const pool = createPool();
  try {
    const summary = await runSimulationPersistenceMigration(pool, { onlyStage });
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await pool.end().catch(() => undefined);
  }
}

export function isDirectExecutionPath(argv1: string | undefined, moduleUrl: string): boolean {
  if (!argv1) return false;
  return path.resolve(argv1) === path.resolve(fileURLToPath(moduleUrl));
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  isDirectExecutionPath(process.argv[1], import.meta.url);

if (isDirectExecution) {
  runCli().catch((err) => {
    console.error('[migration-0004] Erro:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

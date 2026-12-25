import type { Pool, PoolClient } from 'pg';
import { createPool } from '../../../src/db/index.ts';
import { ETAPA_551C_LOCK_KEYS, ETAPA_551C_LOCK_NAMESPACE } from '../shared-state/advisory-locks.ts';
import {
  RECEIPT_MAX_ENTRIES,
  RECEIPT_MAX_TOTAL_BYTES,
  RECEIPT_TTL_MS,
  type ReceiptLookupResult,
  type ReceiptRecordResult,
  type SimulationExecutionReceipt,
} from './receipt-store.ts';

export interface SerializedReceiptRecord {
  userId: number;
  uid: string;
  simulationKind: SimulationExecutionReceipt['simulationKind'];
  engineExecutionId: string;
  lotteryId: number;
  lotteryCode: string;
  ruleVersionId: number;
  ruleVersionNumber: number;
  tariffVersionId: number | null;
  tariffSnapshot: Record<string, unknown> | null;
  costAvailable: boolean;
  referenceDateUtc: string;
  contractVersion: string;
  method: string;
  iterationsCount: number;
  randomSeed: string;
  derivedSeeds: unknown[] | null;
  rawParameters: Record<string, unknown>;
  normalizedParameters: Record<string, unknown>;
  resultPayload: Record<string, unknown>;
  resultPayloadSha256: string;
  resultPayloadBytes: number;
  canonicalizationVersion: string;
  deterministicResultSha256: string;
  deterministicHashVersion: string;
  summaryResults: Record<string, unknown>;
  engineVersion: string;
  scenarioLabVersion: string | null;
  pythonVersion: string;
  pythonImplementation: string;
  rngAlgorithm: string;
  rngGeneratorId: string;
  reproducibilitySignature: string;
  reproducibilityLevel: SimulationExecutionReceipt['reproducibilityLevel'];
  durationMs: number;
  executedAtUtc: string;
  estimatedBytes: number;
}

export class ReceiptStorageError extends Error {
  public readonly statusCode = 503;
  public readonly code = 'RECEIPT_STORAGE_UNAVAILABLE';

  constructor(message = 'Armazenamento compartilhado de recibos indisponível.', options?: ErrorOptions) {
    super(message, options);
    this.name = 'ReceiptStorageError';
  }
}

export interface SimulationReceiptStoreLike {
  record(
    receipt: SimulationExecutionReceipt
  ): ReceiptRecordResult | Promise<ReceiptRecordResult>;
  lookupForUser(
    engineExecutionId: string,
    userId: number,
    uid: string
  ): ReceiptLookupResult | Promise<ReceiptLookupResult>;
  deleteForUser?(
    engineExecutionId: string,
    userId: number,
    uid: string
  ): boolean | Promise<boolean>;
  purgeExpired?(): number | Promise<number>;
  getStats?():
    | { count: number; totalBytes: number; maxEntries: number; maxTotalBytes: number; ttlMs: number }
    | Promise<{ count: number; totalBytes: number; maxEntries: number; maxTotalBytes: number; ttlMs: number }>;
}

export interface PgReceiptStoreOptions {
  ttlMs?: number;
  maxEntries?: number;
  maxTotalBytes?: number;
  poolFactory?: () => Pick<Pool, 'connect' | 'query'>;
}

function serializeReceipt(receipt: SimulationExecutionReceipt): SerializedReceiptRecord {
  return {
    userId: receipt.userId,
    uid: receipt.uid,
    simulationKind: receipt.simulationKind,
    engineExecutionId: receipt.engineExecutionId,
    lotteryId: receipt.lotteryId,
    lotteryCode: receipt.lotteryCode,
    ruleVersionId: receipt.ruleVersionId,
    ruleVersionNumber: receipt.ruleVersionNumber,
    tariffVersionId: receipt.tariffVersionId,
    tariffSnapshot: receipt.tariffSnapshot,
    costAvailable: receipt.costAvailable,
    referenceDateUtc: receipt.referenceDateUtc.toISOString(),
    contractVersion: receipt.contractVersion,
    method: receipt.method,
    iterationsCount: receipt.iterationsCount,
    randomSeed: receipt.randomSeed,
    derivedSeeds: receipt.derivedSeeds,
    rawParameters: receipt.rawParameters,
    normalizedParameters: receipt.normalizedParameters,
    resultPayload: receipt.resultPayload,
    resultPayloadSha256: receipt.resultPayloadSha256,
    resultPayloadBytes: receipt.resultPayloadBytes,
    canonicalizationVersion: receipt.canonicalizationVersion,
    deterministicResultSha256: receipt.deterministicResultSha256,
    deterministicHashVersion: receipt.deterministicHashVersion,
    summaryResults: receipt.summaryResults,
    engineVersion: receipt.engineVersion,
    scenarioLabVersion: receipt.scenarioLabVersion,
    pythonVersion: receipt.pythonVersion,
    pythonImplementation: receipt.pythonImplementation,
    rngAlgorithm: receipt.rngAlgorithm,
    rngGeneratorId: receipt.rngGeneratorId,
    reproducibilitySignature: receipt.reproducibilitySignature,
    reproducibilityLevel: receipt.reproducibilityLevel,
    durationMs: receipt.durationMs,
    executedAtUtc: receipt.executedAtUtc.toISOString(),
    estimatedBytes: receipt.estimatedBytes,
  };
}

function deserializeReceipt(
  row: {
    payload_json: SerializedReceiptRecord;
    created_at: Date | string;
    expires_at: Date | string;
    estimated_bytes: number;
  }
): SimulationExecutionReceipt {
  const s = row.payload_json;
  const createdAt = row.created_at instanceof Date ? row.created_at : new Date(row.created_at);
  const expiresAt = row.expires_at instanceof Date ? row.expires_at : new Date(row.expires_at);
  return {
    ...s,
    referenceDateUtc: new Date(s.referenceDateUtc),
    executedAtUtc: new Date(s.executedAtUtc),
    createdAtMs: createdAt.getTime(),
    expiresAtMs: expiresAt.getTime(),
    estimatedBytes: Number(row.estimated_bytes),
  };
}

/**
 * Armazenamento compartilhado de recibos efêmeros no PostgreSQL (`simulation_execution_receipts`).
 * - Limites globais: 200 entradas e 32 MiB.
 * - Operações de capacidade e evicção LRU serializadas via `pg_advisory_xact_lock`.
 * - TTL fixo de 10 minutos (leitura LRU atualiza `last_accessed_at` sem estender `expires_at`).
 * - Isolamento rigoroso entre usuários (bloqueia sobrescrita cruzada e retorna `owner_mismatch`).
 * - Falhas do banco retornam erro explícito / `STORAGE_UNAVAILABLE`, jamais sucesso silencioso.
 */
export class PgSimulationReceiptStore implements SimulationReceiptStoreLike {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly maxTotalBytes: number;
  private readonly poolFactory: () => Pick<Pool, 'connect' | 'query'>;

  constructor(options: PgReceiptStoreOptions = {}) {
    this.ttlMs = Math.max(1_000, Math.floor(options.ttlMs ?? RECEIPT_TTL_MS));
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? RECEIPT_MAX_ENTRIES));
    this.maxTotalBytes = Math.max(1, Math.floor(options.maxTotalBytes ?? RECEIPT_MAX_TOTAL_BYTES));
    this.poolFactory = options.poolFactory ?? (() => createPool());
  }

  public async record(receipt: SimulationExecutionReceipt): Promise<ReceiptRecordResult> {
    const estimatedBytes = Math.floor(receipt.estimatedBytes);
    if (!Number.isFinite(estimatedBytes) || estimatedBytes <= 0 || estimatedBytes > this.maxTotalBytes) {
      return {
        stored: false,
        reason: 'RECEIPT_TOO_LARGE',
        message: 'Recibo excede o limite máximo do armazenamento efêmero compartilhado.',
      };
    }

    let client: PoolClient;
    try {
      client = await this.poolFactory().connect();
    } catch (error) {
      throw new ReceiptStorageError(
        'Armazenamento compartilhado de recibos indisponível no momento.',
        { cause: error }
      );
    }

    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [
        ETAPA_551C_LOCK_NAMESPACE,
        ETAPA_551C_LOCK_KEYS.RECEIPT_STORE,
      ]);

      // Expurga recibos vencidos antes de contabilizar limites globais.
      await client.query('DELETE FROM simulation_execution_receipts WHERE expires_at <= NOW()');

      // Verifica se já existe recibo com o mesmo ID pertencente a outro usuário.
      const existingRes = await client.query<{ user_id: number; uid: string; estimated_bytes: number }>(
        'SELECT user_id, uid, estimated_bytes FROM simulation_execution_receipts WHERE engine_execution_id = $1',
        [receipt.engineExecutionId]
      );
      const existing = existingRes.rows[0];
      if (existing && (Number(existing.user_id) !== receipt.userId || existing.uid !== receipt.uid)) {
        await client.query('ROLLBACK');
        throw new ReceiptStorageError('Conflito de propriedade ao registrar recibo de execução.');
      }

      if (existing) {
        await client.query('DELETE FROM simulation_execution_receipts WHERE engine_execution_id = $1', [
          receipt.engineExecutionId,
        ]);
      }

      // Contabiliza uso global atual e aplica evicção LRU determinística até caber nos limites.
      const statsRes = await client.query<{ cnt: string; total_bytes: string }>(
        `SELECT COUNT(*)::text AS cnt, COALESCE(SUM(estimated_bytes), 0)::text AS total_bytes
         FROM simulation_execution_receipts`
      );
      let currentCount = Number(statsRes.rows[0]?.cnt ?? 0);
      let currentBytes = Number(statsRes.rows[0]?.total_bytes ?? 0);

      if (currentCount >= this.maxEntries || currentBytes + estimatedBytes > this.maxTotalBytes) {
        const candidatesRes = await client.query<{ engine_execution_id: string; estimated_bytes: number }>(
          `SELECT engine_execution_id, estimated_bytes
           FROM simulation_execution_receipts
           ORDER BY last_accessed_at ASC, created_at ASC, engine_execution_id ASC`
        );

        const toEvict: string[] = [];
        for (const row of candidatesRes.rows) {
          if (currentCount < this.maxEntries && currentBytes + estimatedBytes <= this.maxTotalBytes) {
            break;
          }
          toEvict.push(row.engine_execution_id);
          currentCount = Math.max(0, currentCount - 1);
          currentBytes = Math.max(0, currentBytes - Number(row.estimated_bytes));
        }

        if (toEvict.length > 0) {
          await client.query(
            'DELETE FROM simulation_execution_receipts WHERE engine_execution_id = ANY($1::text[])',
            [toEvict]
          );
        }
      }

      const serialized = serializeReceipt(receipt);
      await client.query(
        `INSERT INTO simulation_execution_receipts (
           engine_execution_id, user_id, uid, payload_json, estimated_bytes,
           created_at, expires_at, last_accessed_at
         ) VALUES (
           $1, $2, $3, $4::jsonb, $5,
           NOW(), NOW() + ($6::double precision * INTERVAL '1 millisecond'), NOW()
         )`,
        [
          receipt.engineExecutionId,
          receipt.userId,
          receipt.uid,
          JSON.stringify(serialized),
          estimatedBytes,
          this.ttlMs,
        ]
      );

      await client.query('COMMIT');
      return {
        stored: true,
        engineExecutionId: receipt.engineExecutionId,
        estimatedBytes,
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (error instanceof ReceiptStorageError) {
        throw error;
      }
      throw new ReceiptStorageError(
        'Falha ao gravar recibo de execução no armazenamento compartilhado.',
        { cause: error }
      );
    } finally {
      client.release();
    }
  }

  public async lookupForUser(
    engineExecutionId: string,
    userId: number,
    uid: string
  ): Promise<ReceiptLookupResult> {
    let client: PoolClient;
    try {
      client = await this.poolFactory().connect();
    } catch (error) {
      throw new ReceiptStorageError(
        'Armazenamento compartilhado de recibos indisponível no momento.',
        { cause: error }
      );
    }

    try {
      const res = await client.query<{
        user_id: number;
        uid: string;
        payload_json: SerializedReceiptRecord;
        estimated_bytes: number;
        created_at: Date | string;
        expires_at: Date | string;
        is_expired: boolean;
      }>(
        `SELECT
           user_id,
           uid,
           payload_json,
           estimated_bytes,
           created_at,
           expires_at,
           (expires_at <= NOW()) AS is_expired
         FROM simulation_execution_receipts
         WHERE engine_execution_id = $1`,
        [engineExecutionId]
      );

      const row = res.rows[0];
      if (!row) {
        return { status: 'not_found' };
      }

      if (row.is_expired) {
        await client.query(
          'DELETE FROM simulation_execution_receipts WHERE engine_execution_id = $1 AND expires_at <= NOW()',
          [engineExecutionId]
        );
        return { status: 'expired' };
      }

      if (Number(row.user_id) !== userId || row.uid !== uid) {
        return { status: 'owner_mismatch' };
      }

      // Atualiza ordem LRU sem estender expires_at.
      await client.query(
        'UPDATE simulation_execution_receipts SET last_accessed_at = NOW() WHERE engine_execution_id = $1 AND user_id = $2',
        [engineExecutionId, userId]
      );

      return {
        status: 'found',
        receipt: deserializeReceipt(row),
      };
    } catch (error) {
      throw new ReceiptStorageError(
        'Falha ao consultar recibo no armazenamento compartilhado.',
        { cause: error }
      );
    } finally {
      client.release();
    }
  }

  /**
   * Remove o recibo somente se pertencer ao par (user_id, uid) informado.
   * Chamado estritamente após commit bem-sucedido da persistência no histórico.
   */
  public async deleteForUser(
    engineExecutionId: string,
    userId: number,
    uid: string
  ): Promise<boolean> {
    const pool = this.poolFactory();
    const res = await pool.query(
      'DELETE FROM simulation_execution_receipts WHERE engine_execution_id = $1 AND user_id = $2 AND uid = $3',
      [engineExecutionId, userId, uid]
    );
    return Number(res.rowCount ?? 0) > 0;
  }

  public async purgeExpired(batchSize = 500): Promise<number> {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(batchSize)));
    const pool = this.poolFactory();
    const res = await pool.query(
      `WITH expired AS (
         SELECT engine_execution_id
         FROM simulation_execution_receipts
         WHERE expires_at <= NOW()
         ORDER BY expires_at ASC, engine_execution_id ASC
         LIMIT $1
       )
       DELETE FROM simulation_execution_receipts r
       USING expired e
       WHERE r.engine_execution_id = e.engine_execution_id`,
      [safeLimit]
    );
    return Number(res.rowCount ?? 0);
  }

  public async getStats(): Promise<{
    count: number;
    totalBytes: number;
    maxEntries: number;
    maxTotalBytes: number;
    ttlMs: number;
  }> {
    const pool = this.poolFactory();
    const res = await pool.query<{ cnt: string; total_bytes: string }>(
      `SELECT COUNT(*)::text AS cnt, COALESCE(SUM(estimated_bytes), 0)::text AS total_bytes
       FROM simulation_execution_receipts
       WHERE expires_at > NOW()`
    );
    return {
      count: Number(res.rows[0]?.cnt ?? 0),
      totalBytes: Number(res.rows[0]?.total_bytes ?? 0),
      maxEntries: this.maxEntries,
      maxTotalBytes: this.maxTotalBytes,
      ttlMs: this.ttlMs,
    };
  }
}

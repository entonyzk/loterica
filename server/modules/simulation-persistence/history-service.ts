import crypto from 'node:crypto';
import { and, desc, eq, gte, ilike, inArray, lt, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../../src/db/index.ts';
import {
  lotteryRuleVersions,
  lotteryTypes,
  simulationResults,
  simulations,
} from '../../../src/db/schema.ts';
import {
  CANONICALIZATION_VERSION,
  CanonicalJsonError,
  SIMULATION_PAYLOAD_MAX_BYTES,
  computeCanonicalPayloadDigest,
  timingSafeEqualHex,
  validateSummaryResultsSize,
  verifyPayloadIntegrity,
} from './canonical-json.ts';
import {
  type DeterministicSimulationKind,
  DeterministicProjectionError,
  compareDeterministicResults,
  computeDeterministicResultDigest,
  isSupportedProjectionVersion,
} from './deterministic-projection.ts';
import {
  PgSimulationReceiptStore,
  ReceiptStorageError,
  type SimulationReceiptStoreLike,
} from './pg-receipt-store.ts';
import {
  type SimulationExecutionReceipt,
  defaultSimulationReceiptStore,
} from './receipt-store.ts';
import {
  SIMULATION_ACTIVE_QUOTA_PER_USER,
  activeSimulationPredicate,
  computeRetentionExpiresAt,
} from './retention-policy.ts';

export const defaultSharedSimulationReceiptStore = new PgSimulationReceiptStore();

export function resolveDefaultReceiptStore(): SimulationReceiptStoreLike {
  const isolatedTest =
    process.env.ENABLE_PG_SHARED_STATE_IN_TESTS !== 'true' &&
    (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true');
  return isolatedTest ? defaultSimulationReceiptStore : defaultSharedSimulationReceiptStore;
}

export const HISTORY_DEFAULT_PAGE_LIMIT = 20;
export const HISTORY_MAX_PAGE_LIMIT = 50;
export const HISTORY_MAX_COMPARE_ITEMS = 5;
export const ADVISORY_LOCK_USER_QUOTA_NS = 5403;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class SimulationHistoryError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    statusCode: number,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'SimulationHistoryError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export const saveSimulationHistorySchema = z
  .object({
    engineExecutionId: z.string().trim().min(1).max(160),
    title: z.string().trim().max(160).nullable().optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
    parentPublicId: z
      .string()
      .trim()
      .regex(UUID_REGEX, 'parentPublicId deve ser um UUID válido.')
      .nullable()
      .optional(),
  })
  .strict();

export const updateSimulationHistorySchema = z
  .object({
    title: z.string().trim().max(160).nullable().optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
  })
  .strict()
  .refine(
    (val) => val.title !== undefined || val.notes !== undefined,
    'Informe ao menos um campo editável (title ou notes).'
  );

export const listSimulationHistoryQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(HISTORY_MAX_PAGE_LIMIT).default(HISTORY_DEFAULT_PAGE_LIMIT),
    cursor: z.string().trim().min(1).max(512).optional(),
    lotteryCode: z.string().trim().min(2).max(64).optional(),
    simulationKind: z
      .enum(['monte_carlo', 'compare', 'scenario_lab', 'legacy_unknown'])
      .optional(),
    fromDate: z
      .string()
      .trim()
      .refine((v) => !Number.isNaN(Date.parse(v)), 'fromDate deve ser uma data ISO 8601 válida.')
      .optional(),
    toDate: z
      .string()
      .trim()
      .refine((v) => !Number.isNaN(Date.parse(v)), 'toDate deve ser uma data ISO 8601 válida.')
      .optional(),
    search: z.string().trim().min(1).max(120).optional(),
  })
  .strict()
  .superRefine((q, ctx) => {
    if (q.fromDate && q.toDate && Date.parse(q.fromDate) > Date.parse(q.toDate)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['fromDate'],
        message: 'fromDate não pode ser posterior a toDate.',
      });
    }
  });

export const compareSimulationHistorySchema = z
  .object({
    publicIds: z
      .array(z.string().trim().regex(UUID_REGEX, 'Cada publicId deve ser um UUID válido.'))
      .min(2, 'Selecione ao menos 2 simulações para comparar.')
      .max(HISTORY_MAX_COMPARE_ITEMS, `Compare no máximo ${HISTORY_MAX_COMPARE_ITEMS} simulações por vez.`)
      .refine(
        (ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length,
        'Não inclua publicIds duplicados na comparação.'
      ),
  })
  .strict();

export const publicIdParamSchema = z
  .string()
  .trim()
  .regex(UUID_REGEX, 'Identificador público inválido (esperado UUID).');

export type SaveSimulationHistoryInput = z.infer<typeof saveSimulationHistorySchema>;
export type UpdateSimulationHistoryInput = z.infer<typeof updateSimulationHistorySchema>;
export type ListSimulationHistoryQuery = z.infer<typeof listSimulationHistoryQuerySchema>;
export type CompareSimulationHistoryInput = z.infer<typeof compareSimulationHistorySchema>;

interface HistoryCursor {
  sortTimeIso: string;
  id: number;
}

const cursorSchema = z
  .object({
    t: z.string().refine((v) => !Number.isNaN(Date.parse(v))),
    i: z.number().int().positive(),
  })
  .strict();

function encodeCursor(sortTime: Date, id: number): string {
  const raw = JSON.stringify({ t: sortTime.toISOString(), i: id });
  return Buffer.from(raw, 'utf8').toString('base64url');
}

function decodeCursor(token: string): HistoryCursor {
  try {
    const decoded = Buffer.from(token, 'base64url').toString('utf8');
    const parsed = cursorSchema.parse(JSON.parse(decoded));
    return { sortTimeIso: parsed.t, id: parsed.i };
  } catch {
    throw new SimulationHistoryError(
      'INVALID_CURSOR',
      400,
      'Cursor de paginação inválido ou malformado.'
    );
  }
}

function normalizeNullableText(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function escapeIlikePattern(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function isUniqueViolationError(error: unknown): { isUnique: boolean; constraint?: string } {
  const visited = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === 'object' && !visited.has(current)) {
    visited.add(current);
    const rec = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (rec.code === '23505') {
      return {
        isUnique: true,
        constraint: typeof rec.constraint === 'string' ? rec.constraint : undefined,
      };
    }
    current = rec.cause;
  }
  return { isUnique: false };
}

function verifyReceiptIntegrityBeforePersist(receipt: SimulationExecutionReceipt): void {
  let fullDigest;
  try {
    fullDigest = computeCanonicalPayloadDigest(
      receipt.resultPayload,
      SIMULATION_PAYLOAD_MAX_BYTES
    );
  } catch (error) {
    if (error instanceof CanonicalJsonError) {
      throw new SimulationHistoryError(
        error.code,
        error.code === 'PAYLOAD_TOO_LARGE' ? 413 : 422,
        error.message
      );
    }
    throw new SimulationHistoryError(
      'INVALID_PAYLOAD',
      422,
      'Payload do recibo de simulação não é canonicalizável.'
    );
  }

  if (
    fullDigest.bytes !== receipt.resultPayloadBytes ||
    !timingSafeEqualHex(fullDigest.sha256, receipt.resultPayloadSha256)
  ) {
    throw new SimulationHistoryError(
      'RECEIPT_HASH_MISMATCH',
      422,
      'Integridade criptográfica do recibo inválida antes da persistência.'
    );
  }

  try {
    validateSummaryResultsSize(receipt.summaryResults);
  } catch (error) {
    if (error instanceof CanonicalJsonError) {
      throw new SimulationHistoryError(
        error.code,
        error.code === 'SUMMARY_TOO_LARGE' ? 413 : 422,
        error.message
      );
    }
    throw new SimulationHistoryError(
      'INVALID_SUMMARY',
      422,
      'Resumo da simulação inválido.'
    );
  }

  if (!isSupportedProjectionVersion(receipt.deterministicHashVersion)) {
    throw new SimulationHistoryError(
      'PROJECTION_VERSION_UNSUPPORTED',
      422,
      'Versão de projeção determinística do recibo não é suportada.'
    );
  }

  let detDigest;
  try {
    detDigest = computeDeterministicResultDigest(
      receipt.simulationKind,
      receipt.resultPayload,
      receipt.deterministicHashVersion
    );
  } catch (error) {
    const code = error instanceof DeterministicProjectionError ? error.code : 'INVALID_PROJECTION';
    throw new SimulationHistoryError(
      code,
      422,
      error instanceof Error ? error.message : 'Projeção determinística inválida.'
    );
  }

  if (!timingSafeEqualHex(detDigest.sha256, receipt.deterministicResultSha256)) {
    throw new SimulationHistoryError(
      'DETERMINISTIC_HASH_MISMATCH',
      422,
      'Hash determinístico do recibo diverge da projeção recalculada pelo servidor.'
    );
  }
}

export interface SaveSimulationDependencies {
  receiptStore?: SimulationReceiptStoreLike;
  afterSimulationInsertHook?: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<void>;
}

export interface SimulationHistorySummaryDto {
  publicId: string;
  title: string | null;
  notes: string | null;
  lotteryCode: string;
  lotteryName: string;
  ruleVersionNumber: number | null;
  simulationKind: string;
  method: string;
  status: string;
  executionOrigin: string;
  iterationsCount: number;
  randomSeed: string;
  costAvailable: boolean | null;
  reproducibilityLevel: string;
  reproducibilitySignature: string | null;
  deterministicResultSha256: string | null;
  deterministicHashVersion: string | null;
  contractVersion: string | null;
  engineVersion: string | null;
  scenarioLabVersion: string | null;
  durationMs: number | null;
  executedAtUtc: string | null;
  referenceDateUtc: string | null;
  retentionExpiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  summaryResults: Record<string, unknown> | null;
  hasResultPayload: boolean;
}

function toSummaryDto(row: {
  publicId: string;
  title: string | null;
  notes: string | null;
  lotteryCode: string;
  lotteryName: string;
  ruleVersionNumber: number | null;
  simulationKind: string;
  method: string;
  status: string;
  executionOrigin: string;
  iterationsCount: number;
  randomSeed: string;
  costAvailable: boolean | null;
  reproducibilityLevel: string;
  reproducibilitySignature: string | null;
  deterministicResultSha256: string | null;
  deterministicHashVersion: string | null;
  contractVersion: string | null;
  engineVersion: string | null;
  scenarioLabVersion: string | null;
  durationMs: number | null;
  executedAtUtc: Date | null;
  referenceDateUtc: Date | null;
  retentionExpiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  summaryResults: unknown;
  hasResultPayload: boolean;
}): SimulationHistorySummaryDto {
  return {
    publicId: row.publicId,
    title: row.title,
    notes: row.notes,
    lotteryCode: row.lotteryCode,
    lotteryName: row.lotteryName,
    ruleVersionNumber: row.ruleVersionNumber,
    simulationKind: row.simulationKind,
    method: row.method,
    status: row.status,
    executionOrigin: row.executionOrigin,
    iterationsCount: row.iterationsCount,
    randomSeed: row.randomSeed,
    costAvailable: row.costAvailable,
    reproducibilityLevel: row.reproducibilityLevel,
    reproducibilitySignature: row.reproducibilitySignature,
    deterministicResultSha256: row.deterministicResultSha256,
    deterministicHashVersion: row.deterministicHashVersion,
    contractVersion: row.contractVersion,
    engineVersion: row.engineVersion,
    scenarioLabVersion: row.scenarioLabVersion,
    durationMs: row.durationMs,
    executedAtUtc: row.executedAtUtc ? row.executedAtUtc.toISOString() : null,
    referenceDateUtc: row.referenceDateUtc ? row.referenceDateUtc.toISOString() : null,
    retentionExpiresAt: row.retentionExpiresAt ? row.retentionExpiresAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    summaryResults:
      row.summaryResults && typeof row.summaryResults === 'object' && !Array.isArray(row.summaryResults)
        ? (row.summaryResults as Record<string, unknown>)
        : null,
    hasResultPayload: row.hasResultPayload,
  };
}

export async function saveSimulationToHistory(
  user: { id: number; uid: string },
  input: SaveSimulationHistoryInput,
  deps: SaveSimulationDependencies = {}
): Promise<SimulationHistorySummaryDto> {
  const receiptStore = deps.receiptStore ?? resolveDefaultReceiptStore();

  // A successful save removes the ephemeral receipt after commit. Check persisted
  // execution IDs first so retries still return the documented duplicate/owner
  // responses instead of incorrectly degrading to RECEIPT_NOT_FOUND.
  const persistedExecutions = await db
    .select({ userId: simulations.userId })
    .from(simulations)
    .where(eq(simulations.engineExecutionId, input.engineExecutionId))
    .limit(10);

  if (persistedExecutions.some((row) => row.userId === user.id)) {
    throw new SimulationHistoryError(
      'DUPLICATE_SIMULATION',
      409,
      'Esta execução de simulação já foi salva no seu histórico.'
    );
  }

  if (persistedExecutions.length > 0) {
    throw new SimulationHistoryError(
      'RECEIPT_ACCESS_DENIED',
      403,
      'Recibo de execução não autorizado para este usuário.'
    );
  }

  let lookup;
  try {
    lookup = await receiptStore.lookupForUser(input.engineExecutionId, user.id, user.uid);
  } catch (error) {
    if (error instanceof ReceiptStorageError) {
      throw new SimulationHistoryError(error.code, error.statusCode, error.message);
    }
    throw error;
  }

  if (lookup.status === 'not_found') {
    throw new SimulationHistoryError(
      'RECEIPT_NOT_FOUND',
      404,
      'Recibo de execução não encontrado. Execute a simulação novamente antes de salvar no histórico.'
    );
  }
  if (lookup.status === 'expired') {
    throw new SimulationHistoryError(
      'RECEIPT_EXPIRED',
      410,
      'O recibo desta execução expirou (limite de 10 minutos). Execute a simulação novamente para salvar.'
    );
  }
  if (lookup.status === 'owner_mismatch') {
    throw new SimulationHistoryError(
      'RECEIPT_ACCESS_DENIED',
      403,
      'Recibo de execução não autorizado para este usuário.'
    );
  }

  const receipt = lookup.receipt;
  // Revalidação criptográfica e de limites no servidor antes de abrir transação no banco.
  verifyReceiptIntegrityBeforePersist(receipt);

  const publicId = crypto.randomUUID();
  const normalizedTitle = normalizeNullableText(input.title) ?? null;
  const normalizedNotes = normalizeNullableText(input.notes) ?? null;
  const retentionExpiresAt = computeRetentionExpiresAt(receipt.executedAtUtc);

  let insertedSummary: SimulationHistorySummaryDto;

  try {
    insertedSummary = await db.transaction(async (tx) => {
      // Lock transacional por usuário para serializar verificação de cota ativa (200) e duplicidade.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${ADVISORY_LOCK_USER_QUOTA_NS}, ${user.id})`
      );

      // Verifica duplicidade antes da cota para responder 409 mesmo com cota cheia.
      const existingRows = await tx
        .select({
          publicId: simulations.publicId,
          status: simulations.status,
          deletedAt: simulations.deletedAt,
          retentionExpiresAt: simulations.retentionExpiresAt,
        })
        .from(simulations)
        .where(
          and(
            eq(simulations.userId, user.id),
            eq(simulations.engineExecutionId, receipt.engineExecutionId)
          )
        )
        .limit(1);

      if (existingRows.length > 0) {
        const existing = existingRows[0];
        const isActive =
          existing.deletedAt === null &&
          existing.status !== 'deleted' &&
          (existing.retentionExpiresAt === null || existing.retentionExpiresAt.getTime() > Date.now());
        throw new SimulationHistoryError(
          'DUPLICATE_SIMULATION',
          409,
          'Esta execução de simulação já foi salva no seu histórico.',
          isActive ? { existingPublicId: existing.publicId } : undefined
        );
      }

      // Verifica cota máxima de simulações ativas do usuário (200) sob lock.
      const quotaRows = await tx
        .select({ value: sql<number>`count(*)::int` })
        .from(simulations)
        .where(and(eq(simulations.userId, user.id), activeSimulationPredicate()));
      const activeCount = Number(quotaRows[0]?.value ?? 0);
      if (activeCount >= SIMULATION_ACTIVE_QUOTA_PER_USER) {
        throw new SimulationHistoryError(
          'QUOTA_EXCEEDED',
          409,
          `Limite de ${SIMULATION_ACTIVE_QUOTA_PER_USER} simulações ativas no histórico atingido. Exclua simulações antigas antes de salvar novas.`,
          { activeCount, maxActive: SIMULATION_ACTIVE_QUOTA_PER_USER }
        );
      }

      // Valida simulação pai opcional (somente do mesmo usuário e ativa).
      let parentSimulationId: number | null = null;
      if (input.parentPublicId) {
        const parentRows = await tx
          .select({ id: simulations.id })
          .from(simulations)
          .where(
            and(
              eq(simulations.userId, user.id),
              eq(simulations.publicId, input.parentPublicId),
              activeSimulationPredicate()
            )
          )
          .limit(1);
        if (parentRows.length === 0) {
          throw new SimulationHistoryError(
            'PARENT_SIMULATION_NOT_FOUND',
            404,
            'Simulação pai informada não foi encontrada ou não está ativa.'
          );
        }
        parentSimulationId = parentRows[0].id;
      }

      // Confirma existência e código da modalidade no banco (sem confiar em IDs enviados pelo cliente).
      const lotteryRows = await tx
        .select({ id: lotteryTypes.id, code: lotteryTypes.code, name: lotteryTypes.name })
        .from(lotteryTypes)
        .where(eq(lotteryTypes.id, receipt.lotteryId))
        .limit(1);
      if (lotteryRows.length === 0) {
        throw new SimulationHistoryError(
          'LOTTERY_NOT_FOUND',
          404,
          'Modalidade associada ao recibo não existe mais no catálogo.'
        );
      }
      const lottery = lotteryRows[0];

      const [insertedSim] = await tx
        .insert(simulations)
        .values({
          publicId,
          userId: user.id,
          lotteryTypeId: lottery.id,
          ruleVersionId: receipt.ruleVersionId,
          tariffVersionId: receipt.tariffVersionId,
          parentSimulationId,
          simulationKind: receipt.simulationKind,
          method: receipt.method,
          title: normalizedTitle,
          notes: normalizedNotes,
          iterationsCount: receipt.iterationsCount,
          randomSeed: receipt.randomSeed,
          derivedSeeds: receipt.derivedSeeds,
          parameters: receipt.rawParameters,
          normalizedParameters: receipt.normalizedParameters,
          referenceDateUtc: receipt.referenceDateUtc,
          costAvailable: receipt.costAvailable,
          tariffSnapshot: receipt.tariffSnapshot,
          engineExecutionId: receipt.engineExecutionId,
          contractVersion: receipt.contractVersion,
          engineVersion: receipt.engineVersion,
          scenarioLabVersion: receipt.scenarioLabVersion,
          pythonVersion: receipt.pythonVersion,
          pythonImplementation: receipt.pythonImplementation,
          rngAlgorithm: receipt.rngAlgorithm,
          rngGeneratorId: receipt.rngGeneratorId,
          reproducibilitySignature: receipt.reproducibilitySignature,
          reproducibilityLevel: receipt.reproducibilityLevel,
          deterministicResultSha256: receipt.deterministicResultSha256,
          deterministicHashVersion: receipt.deterministicHashVersion,
          status: 'completed',
          summaryResults: receipt.summaryResults,
          executionOrigin: 'receipt',
          durationMs: receipt.durationMs,
          executedAtUtc: receipt.executedAtUtc,
          retentionExpiresAt,
          deletedAt: null,
        })
        .returning();

      if (deps.afterSimulationInsertHook) {
        await deps.afterSimulationInsertHook(tx);
      }

      await tx.insert(simulationResults).values({
        simulationId: insertedSim.id,
        resultPayload: receipt.resultPayload,
        resultPayloadSha256: receipt.resultPayloadSha256,
        resultPayloadBytes: receipt.resultPayloadBytes,
        canonicalizationVersion: CANONICALIZATION_VERSION,
      });

      return toSummaryDto({
        publicId: insertedSim.publicId,
        title: insertedSim.title,
        notes: insertedSim.notes,
        lotteryCode: lottery.code,
        lotteryName: lottery.name,
        ruleVersionNumber: receipt.ruleVersionNumber,
        simulationKind: insertedSim.simulationKind,
        method: insertedSim.method,
        status: insertedSim.status,
        executionOrigin: insertedSim.executionOrigin,
        iterationsCount: insertedSim.iterationsCount,
        randomSeed: insertedSim.randomSeed,
        costAvailable: insertedSim.costAvailable,
        reproducibilityLevel: insertedSim.reproducibilityLevel,
        reproducibilitySignature: insertedSim.reproducibilitySignature,
        deterministicResultSha256: insertedSim.deterministicResultSha256,
        deterministicHashVersion: insertedSim.deterministicHashVersion,
        contractVersion: insertedSim.contractVersion,
        engineVersion: insertedSim.engineVersion,
        scenarioLabVersion: insertedSim.scenarioLabVersion,
        durationMs: insertedSim.durationMs,
        executedAtUtc: insertedSim.executedAtUtc,
        referenceDateUtc: insertedSim.referenceDateUtc,
        retentionExpiresAt: insertedSim.retentionExpiresAt,
        createdAt: insertedSim.createdAt,
        updatedAt: insertedSim.updatedAt,
        summaryResults: insertedSim.summaryResults,
        hasResultPayload: true,
      });
    });
  } catch (error) {
    if (error instanceof SimulationHistoryError) {
      throw error;
    }
    const uniq = isUniqueViolationError(error);
    if (uniq.isUnique && uniq.constraint === 'uq_simulations_user_engine_exec') {
      throw new SimulationHistoryError(
        'DUPLICATE_SIMULATION',
        409,
        'Esta execução de simulação já foi salva no seu histórico.'
      );
    }
    throw error;
  }

  // F-14: Remove o recibo efêmero estritamente APÓS commit confirmado da transação.
  // Se a transação falhar ou sofrer rollback, o recibo permanece preservado para retry.
  if (typeof receiptStore.deleteForUser === 'function') {
    try {
      await receiptStore.deleteForUser(receipt.engineExecutionId, user.id, user.uid);
    } catch (cleanupError) {
      console.warn(
        '[history-service] Post-commit receipt cleanup failed (simulation was already persisted):',
        cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
      );
    }
  }

  return insertedSummary;
}

export async function listSimulationHistory(
  userId: number,
  query: ListSimulationHistoryQuery
): Promise<{
  items: SimulationHistorySummaryDto[];
  nextCursor: string | null;
  hasMore: boolean;
  limit: number;
}> {
  const sortExpr = sql`COALESCE(${simulations.executedAtUtc}, ${simulations.createdAt})`;
  const conditions = [eq(simulations.userId, userId), activeSimulationPredicate()];

  if (query.lotteryCode) {
    conditions.push(eq(lotteryTypes.code, query.lotteryCode.trim().toLowerCase()));
  }
  if (query.simulationKind) {
    conditions.push(eq(simulations.simulationKind, query.simulationKind));
  }
  if (query.fromDate) {
    conditions.push(gte(sortExpr, new Date(query.fromDate)));
  }
  if (query.toDate) {
    conditions.push(lte(sortExpr, new Date(query.toDate)));
  }
  if (query.search) {
    const escaped = `%${escapeIlikePattern(query.search)}%`;
    conditions.push(ilike(simulations.title, escaped));
  }
  if (query.cursor) {
    const decoded = decodeCursor(query.cursor);
    const cursorDate = new Date(decoded.sortTimeIso);
    conditions.push(
      or(
        lt(sortExpr, cursorDate),
        and(sql`${sortExpr} = ${cursorDate}`, lt(simulations.id, decoded.id))
      )
    );
  }

  const rows = await db
    .select({
      id: simulations.id,
      publicId: simulations.publicId,
      title: simulations.title,
      notes: simulations.notes,
      lotteryCode: lotteryTypes.code,
      lotteryName: lotteryTypes.name,
      ruleVersionNumber: lotteryRuleVersions.versionNumber,
      simulationKind: simulations.simulationKind,
      method: simulations.method,
      status: simulations.status,
      executionOrigin: simulations.executionOrigin,
      iterationsCount: simulations.iterationsCount,
      randomSeed: simulations.randomSeed,
      costAvailable: simulations.costAvailable,
      reproducibilityLevel: simulations.reproducibilityLevel,
      reproducibilitySignature: simulations.reproducibilitySignature,
      deterministicResultSha256: simulations.deterministicResultSha256,
      deterministicHashVersion: simulations.deterministicHashVersion,
      contractVersion: simulations.contractVersion,
      engineVersion: simulations.engineVersion,
      scenarioLabVersion: simulations.scenarioLabVersion,
      durationMs: simulations.durationMs,
      executedAtUtc: simulations.executedAtUtc,
      referenceDateUtc: simulations.referenceDateUtc,
      retentionExpiresAt: simulations.retentionExpiresAt,
      createdAt: simulations.createdAt,
      updatedAt: simulations.updatedAt,
      summaryResults: simulations.summaryResults,
      hasResultPayload: sql<boolean>`EXISTS (SELECT 1 FROM simulation_results sr WHERE sr.simulation_id = ${simulations.id})`,
    })
    .from(simulations)
    .innerJoin(lotteryTypes, eq(simulations.lotteryTypeId, lotteryTypes.id))
    .leftJoin(lotteryRuleVersions, eq(simulations.ruleVersionId, lotteryRuleVersions.id))
    .where(and(...conditions))
    .orderBy(desc(sortExpr), desc(simulations.id))
    .limit(query.limit + 1);

  const hasMore = rows.length > query.limit;
  const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && lastRow
      ? encodeCursor(lastRow.executedAtUtc ?? lastRow.createdAt, lastRow.id)
      : null;

  return {
    items: pageRows.map((row) => toSummaryDto(row)),
    nextCursor,
    hasMore,
    limit: query.limit,
  };
}

export interface SimulationHistoryDetailDto extends SimulationHistorySummaryDto {
  parameters: Record<string, unknown>;
  normalizedParameters: Record<string, unknown> | null;
  derivedSeeds: unknown[] | null;
  tariffSnapshot: Record<string, unknown> | null;
  pythonVersion: string | null;
  pythonImplementation: string | null;
  rngAlgorithm: string | null;
  rngGeneratorId: string | null;
  engineExecutionId: string | null;
  resultPayload: Record<string, unknown> | null;
  integrity: {
    verified: boolean;
    status: 'verified' | 'legacy_no_payload';
    resultPayloadSha256: string | null;
    resultPayloadBytes: number | null;
    canonicalizationVersion: string | null;
  };
}

export async function getSimulationHistoryDetail(
  userId: number,
  publicId: string
): Promise<SimulationHistoryDetailDto> {
  const rows = await db
    .select({
      id: simulations.id,
      publicId: simulations.publicId,
      title: simulations.title,
      notes: simulations.notes,
      lotteryCode: lotteryTypes.code,
      lotteryName: lotteryTypes.name,
      ruleVersionNumber: lotteryRuleVersions.versionNumber,
      simulationKind: simulations.simulationKind,
      method: simulations.method,
      status: simulations.status,
      executionOrigin: simulations.executionOrigin,
      iterationsCount: simulations.iterationsCount,
      randomSeed: simulations.randomSeed,
      derivedSeeds: simulations.derivedSeeds,
      parameters: simulations.parameters,
      normalizedParameters: simulations.normalizedParameters,
      tariffSnapshot: simulations.tariffSnapshot,
      costAvailable: simulations.costAvailable,
      reproducibilityLevel: simulations.reproducibilityLevel,
      reproducibilitySignature: simulations.reproducibilitySignature,
      deterministicResultSha256: simulations.deterministicResultSha256,
      deterministicHashVersion: simulations.deterministicHashVersion,
      contractVersion: simulations.contractVersion,
      engineVersion: simulations.engineVersion,
      scenarioLabVersion: simulations.scenarioLabVersion,
      pythonVersion: simulations.pythonVersion,
      pythonImplementation: simulations.pythonImplementation,
      rngAlgorithm: simulations.rngAlgorithm,
      rngGeneratorId: simulations.rngGeneratorId,
      engineExecutionId: simulations.engineExecutionId,
      durationMs: simulations.durationMs,
      executedAtUtc: simulations.executedAtUtc,
      referenceDateUtc: simulations.referenceDateUtc,
      retentionExpiresAt: simulations.retentionExpiresAt,
      createdAt: simulations.createdAt,
      updatedAt: simulations.updatedAt,
      summaryResults: simulations.summaryResults,
      resultPayload: simulationResults.resultPayload,
      resultPayloadSha256: simulationResults.resultPayloadSha256,
      resultPayloadBytes: simulationResults.resultPayloadBytes,
      canonicalizationVersion: simulationResults.canonicalizationVersion,
    })
    .from(simulations)
    .innerJoin(lotteryTypes, eq(simulations.lotteryTypeId, lotteryTypes.id))
    .leftJoin(lotteryRuleVersions, eq(simulations.ruleVersionId, lotteryRuleVersions.id))
    .leftJoin(simulationResults, eq(simulationResults.simulationId, simulations.id))
    .where(
      and(
        eq(simulations.userId, userId),
        eq(simulations.publicId, publicId),
        activeSimulationPredicate()
      )
    )
    .limit(1);

  if (rows.length === 0) {
    throw new SimulationHistoryError(
      'SIMULATION_NOT_FOUND',
      404,
      'Simulação não encontrada no seu histórico.'
    );
  }

  const row = rows[0];
  const hasPayload =
    row.resultPayload !== null &&
    row.resultPayloadSha256 !== null &&
    row.resultPayloadBytes !== null &&
    row.canonicalizationVersion !== null;

  if (!hasPayload) {
    if (row.executionOrigin === 'legacy') {
      const summary = toSummaryDto({ ...row, hasResultPayload: false });
      return {
        ...summary,
        parameters: row.parameters as Record<string, unknown>,
        normalizedParameters: (row.normalizedParameters as Record<string, unknown> | null) ?? null,
        derivedSeeds: (row.derivedSeeds as unknown[] | null) ?? null,
        tariffSnapshot: (row.tariffSnapshot as Record<string, unknown> | null) ?? null,
        pythonVersion: row.pythonVersion,
        pythonImplementation: row.pythonImplementation,
        rngAlgorithm: row.rngAlgorithm,
        rngGeneratorId: row.rngGeneratorId,
        engineExecutionId: row.engineExecutionId,
        resultPayload: null,
        integrity: {
          verified: false,
          status: 'legacy_no_payload',
          resultPayloadSha256: null,
          resultPayloadBytes: null,
          canonicalizationVersion: null,
        },
      };
    }

    throw new SimulationHistoryError(
      'RESULT_PAYLOAD_MISSING',
      409,
      'O payload persistido desta simulação não está disponível para verificação de integridade.'
    );
  }

  if (row.canonicalizationVersion !== CANONICALIZATION_VERSION) {
    throw new SimulationHistoryError(
      'CANONICALIZATION_VERSION_UNSUPPORTED',
      409,
      'Versão de canonicalização do payload persistido não é suportada para verificação.'
    );
  }

  const check = verifyPayloadIntegrity(
    row.resultPayload,
    row.resultPayloadSha256!,
    row.resultPayloadBytes!
  );
  if (!check.valid) {
    throw new SimulationHistoryError(
      'PAYLOAD_INTEGRITY_FAILED',
      409,
      'Falha na verificação de integridade criptográfica do resultado armazenado. O payload não foi retornado.',
      { reason: check.reason ?? 'UNKNOWN' }
    );
  }

  const summary = toSummaryDto({ ...row, hasResultPayload: true });
  return {
    ...summary,
    parameters: row.parameters as Record<string, unknown>,
    normalizedParameters: (row.normalizedParameters as Record<string, unknown> | null) ?? null,
    derivedSeeds: (row.derivedSeeds as unknown[] | null) ?? null,
    tariffSnapshot: (row.tariffSnapshot as Record<string, unknown> | null) ?? null,
    pythonVersion: row.pythonVersion,
    pythonImplementation: row.pythonImplementation,
    rngAlgorithm: row.rngAlgorithm,
    rngGeneratorId: row.rngGeneratorId,
    engineExecutionId: row.engineExecutionId,
    resultPayload: row.resultPayload as Record<string, unknown>,
    integrity: {
      verified: true,
      status: 'verified',
      resultPayloadSha256: row.resultPayloadSha256,
      resultPayloadBytes: row.resultPayloadBytes,
      canonicalizationVersion: row.canonicalizationVersion,
    },
  };
}

function isDeterministicKind(kind: string): kind is DeterministicSimulationKind {
  return kind === 'monte_carlo' || kind === 'compare' || kind === 'scenario_lab';
}

export async function compareHistoricalSimulations(
  userId: number,
  input: CompareSimulationHistoryInput
) {
  const rows = await db
    .select({
      id: simulations.id,
      publicId: simulations.publicId,
      title: simulations.title,
      notes: simulations.notes,
      lotteryCode: lotteryTypes.code,
      lotteryName: lotteryTypes.name,
      ruleVersionId: simulations.ruleVersionId,
      ruleVersionNumber: lotteryRuleVersions.versionNumber,
      simulationKind: simulations.simulationKind,
      method: simulations.method,
      status: simulations.status,
      executionOrigin: simulations.executionOrigin,
      iterationsCount: simulations.iterationsCount,
      randomSeed: simulations.randomSeed,
      costAvailable: simulations.costAvailable,
      reproducibilityLevel: simulations.reproducibilityLevel,
      reproducibilitySignature: simulations.reproducibilitySignature,
      deterministicResultSha256: simulations.deterministicResultSha256,
      deterministicHashVersion: simulations.deterministicHashVersion,
      contractVersion: simulations.contractVersion,
      engineVersion: simulations.engineVersion,
      scenarioLabVersion: simulations.scenarioLabVersion,
      rngAlgorithm: simulations.rngAlgorithm,
      rngGeneratorId: simulations.rngGeneratorId,
      durationMs: simulations.durationMs,
      executedAtUtc: simulations.executedAtUtc,
      referenceDateUtc: simulations.referenceDateUtc,
      retentionExpiresAt: simulations.retentionExpiresAt,
      createdAt: simulations.createdAt,
      updatedAt: simulations.updatedAt,
      summaryResults: simulations.summaryResults,
      resultPayload: simulationResults.resultPayload,
      resultPayloadSha256: simulationResults.resultPayloadSha256,
      resultPayloadBytes: simulationResults.resultPayloadBytes,
      canonicalizationVersion: simulationResults.canonicalizationVersion,
    })
    .from(simulations)
    .innerJoin(lotteryTypes, eq(simulations.lotteryTypeId, lotteryTypes.id))
    .leftJoin(lotteryRuleVersions, eq(simulations.ruleVersionId, lotteryRuleVersions.id))
    .leftJoin(simulationResults, eq(simulationResults.simulationId, simulations.id))
    .where(
      and(
        eq(simulations.userId, userId),
        inArray(simulations.publicId, input.publicIds),
        activeSimulationPredicate()
      )
    );

  const byId = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    byId.set(row.publicId.toLowerCase(), row);
  }

  // Preserva a ordem solicitada e garante propriedade/disponibilidade de TODOS os itens.
  const orderedRows: Array<(typeof rows)[number]> = [];
  for (const requestedId of input.publicIds) {
    const found = byId.get(requestedId.toLowerCase());
    if (!found) {
      throw new SimulationHistoryError(
        'SIMULATION_NOT_FOUND',
        404,
        'Uma ou mais simulações solicitadas não foram encontradas ou não estão disponíveis para comparação.'
      );
    }
    orderedRows.push(found);
  }

  // Verifica integridade criptográfica de cada simulação antes de comparar.
  for (const row of orderedRows) {
    const hasPayload =
      row.resultPayload !== null &&
      row.resultPayloadSha256 !== null &&
      row.resultPayloadBytes !== null &&
      row.canonicalizationVersion !== null;

    if (!hasPayload) {
      if (row.executionOrigin === 'legacy') {
        continue;
      }
      throw new SimulationHistoryError(
        'RESULT_PAYLOAD_MISSING',
        409,
        `Simulação ${row.publicId} não possui payload persistido íntegro para comparação.`
      );
    }

    if (row.canonicalizationVersion !== CANONICALIZATION_VERSION) {
      throw new SimulationHistoryError(
        'CANONICALIZATION_VERSION_UNSUPPORTED',
        409,
        `Simulação ${row.publicId} usa versão de canonicalização não suportada.`
      );
    }

    const integrity = verifyPayloadIntegrity(
      row.resultPayload,
      row.resultPayloadSha256!,
      row.resultPayloadBytes!
    );
    if (!integrity.valid) {
      throw new SimulationHistoryError(
        'PAYLOAD_INTEGRITY_FAILED',
        409,
        `Falha de integridade criptográfica na simulação ${row.publicId}. A comparação foi interrompida.`,
        { publicId: row.publicId, reason: integrity.reason ?? 'UNKNOWN' }
      );
    }
  }

  const baseline = orderedRows[0];
  const incompatibilityReasons: string[] = [];

  for (let i = 1; i < orderedRows.length; i += 1) {
    const candidate = orderedRows[i];
    if (candidate.lotteryCode !== baseline.lotteryCode) {
      incompatibilityReasons.push(
        `DIFFERENT_LOTTERY:${baseline.publicId}:${candidate.publicId}`
      );
    }
    if (candidate.simulationKind !== baseline.simulationKind) {
      incompatibilityReasons.push(
        `DIFFERENT_SIMULATION_KIND:${baseline.publicId}:${candidate.publicId}`
      );
    }
    if (candidate.ruleVersionId !== baseline.ruleVersionId) {
      incompatibilityReasons.push(
        `DIFFERENT_RULE_VERSION:${baseline.publicId}:${candidate.publicId}`
      );
    }
  }

  const uniqueIncompatibilityReasons = Array.from(new Set(incompatibilityReasons));
  const compatible = uniqueIncompatibilityReasons.length === 0;

  const pairwiseComparisons = orderedRows.slice(1).map((candidate) => {
    const sameLottery = candidate.lotteryCode === baseline.lotteryCode;
    const sameKind = candidate.simulationKind === baseline.simulationKind;
    const sameRuleVersion = candidate.ruleVersionId === baseline.ruleVersionId;
    const sameIterations = candidate.iterationsCount === baseline.iterationsCount;
    const sameSeed = candidate.randomSeed === baseline.randomSeed;
    const sameEngineVersion = candidate.engineVersion === baseline.engineVersion;
    const sameRngAlgorithm =
      candidate.rngAlgorithm === baseline.rngAlgorithm &&
      candidate.rngGeneratorId === baseline.rngGeneratorId;
    const sameReproducibilitySignature =
      baseline.reproducibilitySignature !== null &&
      candidate.reproducibilitySignature !== null &&
      timingSafeEqualHex(baseline.reproducibilitySignature, candidate.reproducibilitySignature);

    const canEvaluateExactReproduction =
      sameKind &&
      isDeterministicKind(baseline.simulationKind) &&
      baseline.resultPayload !== null &&
      baseline.resultPayloadSha256 !== null &&
      baseline.resultPayloadBytes !== null &&
      baseline.reproducibilitySignature !== null &&
      baseline.deterministicResultSha256 !== null &&
      baseline.deterministicHashVersion !== null &&
      candidate.resultPayload !== null &&
      candidate.resultPayloadSha256 !== null &&
      candidate.resultPayloadBytes !== null &&
      candidate.reproducibilitySignature !== null &&
      candidate.deterministicResultSha256 !== null &&
      candidate.deterministicHashVersion !== null;

    let deterministicOutcome: {
      confirmedExactMatch: boolean;
      projectionVersionUsed: string | null;
      reasons: string[];
    } | null = null;

    let reproductionClassification:
      | 'exact_reproduction_confirmed'
      | 'same_recipe_result_diverged'
      | 'different_recipe_historical_comparison'
      | 'unavailable_legacy_or_unsupported';

    if (!canEvaluateExactReproduction) {
      reproductionClassification = 'unavailable_legacy_or_unsupported';
    } else if (!sameReproducibilitySignature) {
      reproductionClassification = 'different_recipe_historical_comparison';
      deterministicOutcome = compareDeterministicResults({
        simulationKind: baseline.simulationKind as DeterministicSimulationKind,
        original: {
          resultPayload: baseline.resultPayload,
          resultPayloadSha256: baseline.resultPayloadSha256!,
          resultPayloadBytes: baseline.resultPayloadBytes!,
          reproducibilitySignature: baseline.reproducibilitySignature!,
          deterministicResultSha256: baseline.deterministicResultSha256!,
          deterministicHashVersion: baseline.deterministicHashVersion!,
        },
        rerun: {
          resultPayload: candidate.resultPayload,
          resultPayloadSha256: candidate.resultPayloadSha256!,
          resultPayloadBytes: candidate.resultPayloadBytes!,
          reproducibilitySignature: candidate.reproducibilitySignature!,
          deterministicResultSha256: candidate.deterministicResultSha256!,
          deterministicHashVersion: candidate.deterministicHashVersion!,
        },
      });
    } else {
      deterministicOutcome = compareDeterministicResults({
        simulationKind: baseline.simulationKind as DeterministicSimulationKind,
        original: {
          resultPayload: baseline.resultPayload,
          resultPayloadSha256: baseline.resultPayloadSha256!,
          resultPayloadBytes: baseline.resultPayloadBytes!,
          reproducibilitySignature: baseline.reproducibilitySignature!,
          deterministicResultSha256: baseline.deterministicResultSha256!,
          deterministicHashVersion: baseline.deterministicHashVersion!,
        },
        rerun: {
          resultPayload: candidate.resultPayload,
          resultPayloadSha256: candidate.resultPayloadSha256!,
          resultPayloadBytes: candidate.resultPayloadBytes!,
          reproducibilitySignature: candidate.reproducibilitySignature!,
          deterministicResultSha256: candidate.deterministicResultSha256!,
          deterministicHashVersion: candidate.deterministicHashVersion!,
        },
      });
      reproductionClassification = deterministicOutcome.confirmedExactMatch
        ? 'exact_reproduction_confirmed'
        : 'same_recipe_result_diverged';
    }

    return {
      baselinePublicId: baseline.publicId,
      comparedPublicId: candidate.publicId,
      sameLottery,
      sameKind,
      sameRuleVersion,
      sameIterations,
      sameSeed,
      sameEngineVersion,
      sameRngAlgorithm,
      sameReproducibilitySignature,
      reproductionClassification,
      deterministicComparison: deterministicOutcome,
    };
  });

  const allExact =
    pairwiseComparisons.length > 0 &&
    pairwiseComparisons.every(
      (c) => c.reproductionClassification === 'exact_reproduction_confirmed'
    );
  const anySameRecipeDiverged = pairwiseComparisons.some(
    (c) => c.reproductionClassification === 'same_recipe_result_diverged'
  );
  const anyUnavailable = pairwiseComparisons.some(
    (c) => c.reproductionClassification === 'unavailable_legacy_or_unsupported'
  );

  const overallClassification = allExact
    ? 'exact_reproduction_confirmed'
    : anySameRecipeDiverged
      ? 'same_recipe_result_diverged'
      : anyUnavailable
        ? 'unavailable_legacy_or_unsupported'
        : 'different_recipe_historical_comparison';

  return {
    comparisonMode: 'historical_persisted_only' as const,
    reexecuted: false as const,
    compatible,
    incompatibilityReasons: uniqueIncompatibilityReasons,
    overallClassification,
    disclaimer:
      'Comparação executada exclusivamente sobre registros históricos persistidos e íntegros, sem reexecução no motor Python. Uma comparação histórica entre receitas diferentes não equivale à reprodução matemática exata.',
    items: orderedRows.map((row) =>
      toSummaryDto({
        ...row,
        hasResultPayload: row.resultPayload !== null,
      })
    ),
    pairwiseComparisons,
  };
}

export async function updateSimulationMetadata(
  userId: number,
  publicId: string,
  input: UpdateSimulationHistoryInput
): Promise<SimulationHistorySummaryDto> {
  const nextTitle = normalizeNullableText(input.title);
  const nextNotes = normalizeNullableText(input.notes);

  const setClause: {
    title?: string | null;
    notes?: string | null;
    updatedAt: ReturnType<typeof sql>;
  } = {
    updatedAt: sql`NOW()`,
  };
  if (nextTitle !== undefined) setClause.title = nextTitle;
  if (nextNotes !== undefined) setClause.notes = nextNotes;

  const updatedRows = await db
    .update(simulations)
    .set(setClause)
    .where(
      and(
        eq(simulations.userId, userId),
        eq(simulations.publicId, publicId),
        activeSimulationPredicate()
      )
    )
    .returning({ id: simulations.id });

  if (updatedRows.length === 0) {
    throw new SimulationHistoryError(
      'SIMULATION_NOT_FOUND',
      404,
      'Simulação não encontrada no seu histórico.'
    );
  }

  const rows = await db
    .select({
      publicId: simulations.publicId,
      title: simulations.title,
      notes: simulations.notes,
      lotteryCode: lotteryTypes.code,
      lotteryName: lotteryTypes.name,
      ruleVersionNumber: lotteryRuleVersions.versionNumber,
      simulationKind: simulations.simulationKind,
      method: simulations.method,
      status: simulations.status,
      executionOrigin: simulations.executionOrigin,
      iterationsCount: simulations.iterationsCount,
      randomSeed: simulations.randomSeed,
      costAvailable: simulations.costAvailable,
      reproducibilityLevel: simulations.reproducibilityLevel,
      reproducibilitySignature: simulations.reproducibilitySignature,
      deterministicResultSha256: simulations.deterministicResultSha256,
      deterministicHashVersion: simulations.deterministicHashVersion,
      contractVersion: simulations.contractVersion,
      engineVersion: simulations.engineVersion,
      scenarioLabVersion: simulations.scenarioLabVersion,
      durationMs: simulations.durationMs,
      executedAtUtc: simulations.executedAtUtc,
      referenceDateUtc: simulations.referenceDateUtc,
      retentionExpiresAt: simulations.retentionExpiresAt,
      createdAt: simulations.createdAt,
      updatedAt: simulations.updatedAt,
      summaryResults: simulations.summaryResults,
      hasResultPayload: sql<boolean>`EXISTS (SELECT 1 FROM simulation_results sr WHERE sr.simulation_id = ${simulations.id})`,
    })
    .from(simulations)
    .innerJoin(lotteryTypes, eq(simulations.lotteryTypeId, lotteryTypes.id))
    .leftJoin(lotteryRuleVersions, eq(simulations.ruleVersionId, lotteryRuleVersions.id))
    .where(and(eq(simulations.id, updatedRows[0].id), eq(simulations.userId, userId)))
    .limit(1);

  return toSummaryDto(rows[0]);
}

export async function softDeleteSimulation(
  userId: number,
  publicId: string
): Promise<{ publicId: string; status: 'deleted'; deletedAt: string }> {
  const deletedRows = await db
    .update(simulations)
    .set({
      status: 'deleted',
      deletedAt: sql`NOW()`,
      updatedAt: sql`NOW()`,
    })
    .where(
      and(
        eq(simulations.userId, userId),
        eq(simulations.publicId, publicId),
        activeSimulationPredicate()
      )
    )
    .returning({
      publicId: simulations.publicId,
      status: simulations.status,
      deletedAt: simulations.deletedAt,
    });

  if (deletedRows.length === 0) {
    throw new SimulationHistoryError(
      'SIMULATION_NOT_FOUND',
      404,
      'Simulação não encontrada ou já excluída.'
    );
  }

  return {
    publicId: deletedRows[0].publicId,
    status: 'deleted',
    deletedAt: deletedRows[0].deletedAt!.toISOString(),
  };
}

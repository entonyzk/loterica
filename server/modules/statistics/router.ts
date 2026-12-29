import { and, asc, desc, eq, gte, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../../src/db/index.ts';
import {
  analysisHistory,
  contests,
  dataSources,
  datasetVersions,
  drawnNumbers,
  lotteryRuleVersions,
  lotteryTypes,
} from '../../../src/db/schema.ts';
import { ensureInitialCatalogSeededOnce } from '../../../src/db/seed-catalog.ts';
import { selectActiveVerifiedRuleVersion } from '../../../src/modules/probabilities/rule-validity.ts';
import { optionalAuth, requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import { validateBody, validateQuery } from '../../middleware/validate.ts';
import {
  ELIGIBLE_STATISTICS_VALIDATION_STATUSES,
  isEligibleStatisticsValidationStatus,
} from '../ingestion/validator.ts';
import { MathEngineError } from '../math-bridge/client.ts';
import {
  prepareStatisticsCacheKey,
  readStatisticsCache,
  writeStatisticsCache,
} from './cache.ts';
import {
  requestPythonComparePeriods,
  requestPythonStatisticsCooccurrences,
  requestPythonStatisticsDistributions,
  requestPythonStatisticsFrequencies,
  requestPythonStatisticsIntervals,
  requestPythonStatisticsOverview,
  type PythonStatisticsBasePayload,
  type PythonStatisticsContestInput,
} from './client.ts';
import {
  LocalStatisticsValidationError,
  auditContestsSeriesLocal,
  compareHistoricalPeriodsLocal,
  computeContestDistributionsLocal,
  computeCooccurrencesLocal,
  computeDescriptiveTrendsLocal,
  computeFrequenciesAndChiSquareLocal,
  computeIntervalsAndRecencyLocal,
  computeStatisticsOverviewLocal,
} from './local-descriptive.ts';

export const statisticsRouter = Router();

const statsQuerySchema = z.object({
  periodPreset: z
    .enum(['all', 'last_10', 'last_25', 'last_50', 'last_100', 'last_500', 'custom_range', 'custom_dates'])
    .default('all'),
  startContest: z.coerce.number().int().positive().optional(),
  endContest: z.coerce.number().int().positive().optional(),
  startDate: z.string().max(40).optional(),
  endDate: z.string().max(40).optional(),
  sortBy: z.enum(['number_asc', 'freq_desc', 'freq_asc']).default('number_asc'),
  focusNumber: z.coerce.number().int().min(0).max(1000).optional(),
  topLimit: z.coerce.number().int().min(1).max(100).default(30),
  includeTriples: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v !== 'false'),
  saveToHistory: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  engine: z.enum(['local', 'python']).default('python'),
});

const comparePeriodsBodySchema = z.object({
  periods: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(100),
        periodPreset: z
          .enum(['all', 'last_10', 'last_25', 'last_50', 'last_100', 'last_500', 'custom_range', 'custom_dates'])
          .optional(),
        startContest: z.number().int().positive().optional(),
        endContest: z.number().int().positive().optional(),
        startDate: z.string().max(40).optional(),
        endDate: z.string().max(40).optional(),
      })
    )
    .min(2)
    .max(4),
  saveToHistory: z.boolean().optional(),
  engine: z.enum(['local', 'python']).default('python'),
});

const auditSeriesBodySchema = z.object({
  contests: z
    .array(
      z.object({
        contest_number: z.unknown(),
        draw_date: z.string().max(64).nullable().optional(),
        numbers: z.unknown().optional(),
        validation_status: z.string().max(40).optional(),
        source_name: z.string().max(120).nullable().optional(),
      })
    )
    .min(1)
    .max(10_000),
});

async function loadModalityForStatistics(lotteryIdParam: string) {
  await ensureInitialCatalogSeededOnce();
  const isNumeric = /^\d+$/.test(lotteryIdParam);
  const lotRows = await db
    .select()
    .from(lotteryTypes)
    .where(
      isNumeric
        ? eq(lotteryTypes.id, Number(lotteryIdParam))
        : eq(lotteryTypes.code, lotteryIdParam)
    )
    .limit(1);

  const lottery = lotRows[0];
  if (!lottery) {
    throw new MathEngineError('LOTTERY_NOT_FOUND', 404, 'Modalidade não encontrada.');
  }
  if (lottery.status === 'awaiting_rules') {
    throw new MathEngineError(
      'MODALITY_AWAITING_CONFIGURATION',
      409,
      `Modalidade "${lottery.name}" aguarda configuração de regras oficiais verificadas antes da análise estatística.`
    );
  }

  const rules = await db
    .select()
    .from(lotteryRuleVersions)
    .where(eq(lotteryRuleVersions.lotteryTypeId, lottery.id));
  const activeRule = selectActiveVerifiedRuleVersion(rules, new Date());
  if (!activeRule) {
    throw new MathEngineError(
      'MODALITY_AWAITING_CONFIGURATION',
      409,
      `Modalidade "${lottery.name}" não possui versão de regra vigente verificada.`
    );
  }

  const dsRows = await db
    .select()
    .from(datasetVersions)
    .where(eq(datasetVersions.lotteryTypeId, lottery.id))
    .orderBy(desc(datasetVersions.versionNumber))
    .limit(1);

  return {
    lottery,
    activeRule,
    latestDataset: dsRows[0] ?? null,
  };
}

interface PeriodFilter {
  periodPreset?: string;
  startContest?: number;
  endContest?: number;
  startDate?: string;
  endDate?: string;
}

export interface DatasetStatusBreakdown {
  totalStoredCount: number;
  eligibleCount: number;
  excludedCount: number;
  validCount: number;
  warningCount: number;
  rectifiedCount: number;
  divergentCount: number;
  pendingValidationCount: number;
  rejectedCount: number;
}

async function fetchValidatedContestsForPeriod(
  lotteryId: number,
  filter: PeriodFilter,
  expectedDrawnCount: number
): Promise<{
  periodLabel: string;
  contests: PythonStatisticsContestInput[];
  totalAvailable: number;
  sourceSummary: Record<string, number>;
  datasetBreakdown: DatasetStatusBreakdown;
}> {
  const allLotteryRows = await db
    .select({
      id: contests.id,
      validationStatus: contests.validationStatus,
      ruleVersionId: contests.ruleVersionId,
    })
    .from(contests)
    .where(eq(contests.lotteryTypeId, lotteryId));

  const validCount = allLotteryRows.filter((c) => c.validationStatus === 'valid').length;
  const warningCount = allLotteryRows.filter((c) => c.validationStatus === 'warning').length;
  const rectifiedCount = allLotteryRows.filter((c) => c.validationStatus === 'rectified').length;
  const divergentCount = allLotteryRows.filter((c) => c.validationStatus === 'divergent').length;
  const pendingValidationCount = allLotteryRows.filter(
    (c) => c.validationStatus === 'pending_validation'
  ).length;
  const rejectedCount = allLotteryRows.filter(
    (c) => c.validationStatus === 'rejected' || c.validationStatus === 'invalid'
  ).length;
  const eligibleRows = allLotteryRows.filter(
    (c) => isEligibleStatisticsValidationStatus(c.validationStatus) && c.ruleVersionId !== null
  );
  const totalAvailable = eligibleRows.length;
  const datasetBreakdown: DatasetStatusBreakdown = {
    totalStoredCount: allLotteryRows.length,
    eligibleCount: eligibleRows.length,
    excludedCount: allLotteryRows.length - eligibleRows.length,
    validCount,
    warningCount,
    rectifiedCount,
    divergentCount,
    pendingValidationCount,
    rejectedCount,
  };

  const conditions = [
    eq(contests.lotteryTypeId, lotteryId),
    inArray(contests.validationStatus, [...ELIGIBLE_STATISTICS_VALIDATION_STATUSES]),
    isNotNull(contests.ruleVersionId),
  ];

  let periodLabel = 'Histórico completo';
  let tailLimit: number | null = null;

  if (filter.periodPreset === 'last_10') {
    tailLimit = 10;
    periodLabel = 'Últimos 10 concursos';
  } else if (filter.periodPreset === 'last_25') {
    tailLimit = 25;
    periodLabel = 'Últimos 25 concursos';
  } else if (filter.periodPreset === 'last_50') {
    tailLimit = 50;
    periodLabel = 'Últimos 50 concursos';
  } else if (filter.periodPreset === 'last_100') {
    tailLimit = 100;
    periodLabel = 'Últimos 100 concursos';
  } else if (filter.periodPreset === 'last_500') {
    tailLimit = 500;
    periodLabel = 'Últimos 500 concursos';
  } else if (filter.periodPreset === 'custom_range' || filter.startContest || filter.endContest) {
    if (filter.startContest) conditions.push(gte(contests.contestNumber, filter.startContest));
    if (filter.endContest) conditions.push(lte(contests.contestNumber, filter.endContest));
    periodLabel = `Concursos #${filter.startContest ?? 1} a #${filter.endContest ?? 'último'}`;
  } else if (filter.periodPreset === 'custom_dates' || filter.startDate || filter.endDate) {
    if (filter.startDate) {
      const sd = new Date(filter.startDate);
      if (Number.isNaN(sd.getTime())) {
        throw new MathEngineError('VALIDATION_ERROR', 400, 'Data inicial inválida.');
      }
      conditions.push(gte(contests.drawDate, sd));
    }
    if (filter.endDate) {
      const ed = new Date(filter.endDate);
      if (Number.isNaN(ed.getTime())) {
        throw new MathEngineError('VALIDATION_ERROR', 400, 'Data final inválida.');
      }
      conditions.push(lte(contests.drawDate, ed));
    }
    periodLabel = `Período ${filter.startDate?.slice(0, 10) ?? 'início'} a ${filter.endDate?.slice(0, 10) ?? 'hoje'}`;
  }

  const baseQuery = db
    .select({
      id: contests.id,
      contestNumber: contests.contestNumber,
      drawDate: contests.drawDate,
      validationStatus: contests.validationStatus,
      sourceName: dataSources.name,
    })
    .from(contests)
    .leftJoin(dataSources, eq(contests.resultSourceId, dataSources.id))
    .where(and(...conditions));

  const selectedRows = tailLimit
    ? (await baseQuery.orderBy(desc(contests.contestNumber)).limit(tailLimit)).reverse()
    : await baseQuery.orderBy(asc(contests.contestNumber)).limit(25_000);

  if (selectedRows.length === 0) {
    return {
      periodLabel,
      contests: [],
      totalAvailable,
      sourceSummary: {
        excludedCount: datasetBreakdown.excludedCount,
        pendingValidationCount: datasetBreakdown.pendingValidationCount,
        divergentCount: datasetBreakdown.divergentCount,
        rejectedCount: datasetBreakdown.rejectedCount,
      },
      datasetBreakdown,
    };
  }

  const contestIds = selectedRows.map((c) => c.id);
  const numsRows = await db
    .select({
      contestId: drawnNumbers.contestId,
      numberValue: drawnNumbers.numberValue,
    })
    .from(drawnNumbers)
    .where(inArray(drawnNumbers.contestId, contestIds));

  const numsMap = new Map<number, number[]>();
  for (const row of numsRows) {
    const list = numsMap.get(row.contestId) ?? [];
    list.push(row.numberValue);
    numsMap.set(row.contestId, list);
  }

  const sourceSummary: Record<string, number> = {
    excludedCount: datasetBreakdown.excludedCount,
    pendingValidationCount: datasetBreakdown.pendingValidationCount,
    divergentCount: datasetBreakdown.divergentCount,
    rejectedCount: datasetBreakdown.rejectedCount,
  };
  const mapped: PythonStatisticsContestInput[] = [];
  for (const c of selectedRows) {
    const nums = (numsMap.get(c.id) ?? []).sort((a, b) => a - b);
    if (nums.length !== expectedDrawnCount) {
      continue;
    }
    const sName = c.sourceName ?? 'Fonte oficial registrada';
    sourceSummary[sName] = (sourceSummary[sName] ?? 0) + 1;
    mapped.push({
      contest_number: c.contestNumber,
      draw_date: c.drawDate ? c.drawDate.toISOString() : null,
      numbers: nums,
      validation_status: c.validationStatus,
      source_name: sName,
    });
  }

  return {
    periodLabel,
    contests: mapped,
    totalAvailable,
    sourceSummary,
    datasetBreakdown,
  };
}

function buildEmptyStatisticsResponse(params: {
  lotteryCode: string;
  periodLabel: string;
  totalAvailable: number;
  datasetVersion: string | null;
  lastUpdatedAt: string | null;
  datasetBreakdown: DatasetStatusBreakdown;
  missingContestsCount: number;
}) {
  const hasExcludedOnly = params.datasetBreakdown.excludedCount > 0;
  return {
    hasData: false,
    cacheHit: false,
    dataset_status_breakdown: params.datasetBreakdown,
    metadata: {
      lottery_code: params.lotteryCode,
      period_label: params.periodLabel,
      analyzed_contests_count: 0,
      total_available_contests: params.totalAvailable,
      first_contest: null,
      last_contest: null,
      first_draw_date: null,
      last_draw_date: null,
      missing_contests_count: params.missingContestsCount,
      dataset_version: params.datasetVersion,
      last_updated_at: params.lastUpdatedAt,
      source_summary: {
        excludedCount: params.datasetBreakdown.excludedCount,
        pendingValidationCount: params.datasetBreakdown.pendingValidationCount,
        divergentCount: params.datasetBreakdown.divergentCount,
        rejectedCount: params.datasetBreakdown.rejectedCount,
      },
      validation_status_summary: {},
      is_empty_sample: true,
      is_partial_sample: hasExcludedOnly || params.missingContestsCount > 0,
      partial_sample_warning: hasExcludedOnly
        ? `Existem ${params.datasetBreakdown.excludedCount} registro(s) armazenados em estados não elegíveis (pendentes=${params.datasetBreakdown.pendingValidationCount}, divergentes=${params.datasetBreakdown.divergentCount}, rejeitados=${params.datasetBreakdown.rejectedCount}), mas nenhum concurso aprovado (valid/warning/rectified) no recorte.`
        : 'Nenhum concurso oficial aprovado ingerido no PostgreSQL para este recorte. Importe resultados via Central de Dados para habilitar estatísticas descritivas.',
      execution_source: 'postgresql_empty_sample',
      sci_stack_active: false,
      axiom_notice:
        'Em sorteios justos e independentes, resultados anteriores não alteram a probabilidade matemática dos próximos resultados.',
      descriptive_disclaimer:
        'Estatísticas descritivas retratam exclusivamente séries históricas oficiais ingeridas.',
    },
  };
}

async function saveAnalysisIfRequested(params: {
  req: AuthRequest;
  saveToHistory?: boolean;
  lotteryId: number;
  analysisType: string;
  parameters: Record<string, unknown>;
  resultSummary: Record<string, unknown>;
}) {
  if (!params.saveToHistory || !params.req.dbUser) return;
  const serializedParams = JSON.stringify(params.parameters);
  const existingRows = await db
    .select({ id: analysisHistory.id })
    .from(analysisHistory)
    .where(
      and(
        eq(analysisHistory.userId, params.req.dbUser.id),
        eq(analysisHistory.lotteryTypeId, params.lotteryId),
        eq(analysisHistory.analysisType, params.analysisType),
        sql`${analysisHistory.parameters} = ${serializedParams}::jsonb`
      )
    )
    .limit(1);
  if (existingRows.length > 0) return;
  await db.insert(analysisHistory).values({
    userId: params.req.dbUser.id,
    lotteryTypeId: params.lotteryId,
    analysisType: params.analysisType,
    parameters: params.parameters,
    resultSummary: params.resultSummary,
  });
}

async function executeStatisticsRoute(
  req: AuthRequest,
  endpoint: 'overview' | 'frequencies' | 'intervals' | 'distributions' | 'cooccurrences' | 'trends',
  query: z.infer<typeof statsQuerySchema>
) {
  const { lottery, activeRule, latestDataset } = await loadModalityForStatistics(
    req.params.lotteryId
  );

  const effectiveEngine = endpoint === 'trends' ? 'local' : query.engine;
  const datasetVersionTag = latestDataset?.versionTag ?? 'empty';
  const cacheDescriptor = await prepareStatisticsCacheKey({
    lotteryId: lottery.id,
    datasetVersion: datasetVersionTag,
    endpoint,
    queryKey: {
      engine: effectiveEngine,
      periodPreset: query.periodPreset,
      startContest: query.startContest ?? null,
      endContest: query.endContest ?? null,
      startDate: query.startDate ?? null,
      endDate: query.endDate ?? null,
      sortBy: query.sortBy,
      focusNumber: query.focusNumber ?? null,
      topLimit: query.topLimit,
      includeTriples: query.includeTriples,
    },
  });

  const cached = await readStatisticsCache<Record<string, unknown>>(cacheDescriptor);
  if (cached) {
    const cachedMeta = cached.metadata as
      | { analyzed_contests_count?: unknown; period_label?: unknown }
      | undefined;
    await saveAnalysisIfRequested({
      req,
      saveToHistory: query.saveToHistory,
      lotteryId: lottery.id,
      analysisType: `descriptive_statistics_${endpoint}`,
      parameters: {
        periodPreset: query.periodPreset,
        startContest: query.startContest ?? null,
        endContest: query.endContest ?? null,
        datasetVersion: datasetVersionTag,
      },
      resultSummary: {
        analyzedContestsCount:
          typeof cachedMeta?.analyzed_contests_count === 'number'
            ? cachedMeta.analyzed_contests_count
            : 0,
        periodLabel:
          typeof cachedMeta?.period_label === 'string'
            ? cachedMeta.period_label
            : query.periodPreset,
      },
    });
    return { ...cached, cacheHit: true };
  }

  const fetched = await fetchValidatedContestsForPeriod(
    lottery.id,
    query,
    activeRule.drawnNumbersCount!
  );
  const lastUpdatedAt = latestDataset?.createdAt
    ? new Date(latestDataset.createdAt).toISOString()
    : null;

  if (fetched.contests.length === 0) {
    return buildEmptyStatisticsResponse({
      lotteryCode: lottery.code,
      periodLabel: fetched.periodLabel,
      totalAvailable: fetched.totalAvailable,
      datasetVersion: latestDataset?.versionTag ?? null,
      lastUpdatedAt,
      datasetBreakdown: fetched.datasetBreakdown,
      missingContestsCount: latestDataset?.missingContestsCount ?? 0,
    });
  }

  const payload: PythonStatisticsBasePayload = {
    lottery_code: lottery.code,
    universe_min: activeRule.numberUniverseMin!,
    universe_max: activeRule.numberUniverseMax!,
    drawn_count: activeRule.drawnNumbersCount!,
    period_label: fetched.periodLabel,
    total_available_contests: fetched.totalAvailable,
    missing_contests_count: latestDataset?.missingContestsCount ?? 0,
    dataset_version: latestDataset?.versionTag ?? null,
    last_updated_at: lastUpdatedAt,
    source_summary: fetched.sourceSummary,
    contests: fetched.contests,
  };

  let engineResult: Record<string, unknown>;
  if (effectiveEngine === 'local') {
    if (endpoint === 'overview') {
      engineResult = computeStatisticsOverviewLocal(payload);
    } else if (endpoint === 'frequencies') {
      engineResult = computeFrequenciesAndChiSquareLocal({
        ...payload,
        sort_by: query.sortBy,
      });
    } else if (endpoint === 'intervals') {
      engineResult = computeIntervalsAndRecencyLocal(payload);
    } else if (endpoint === 'distributions') {
      engineResult = computeContestDistributionsLocal(payload);
    } else if (endpoint === 'trends') {
      engineResult = computeDescriptiveTrendsLocal(payload);
    } else {
      engineResult = computeCooccurrencesLocal({
        ...payload,
        focus_number: query.focusNumber ?? null,
        top_limit: query.topLimit,
        include_triples: query.includeTriples,
      });
    }
  } else if (endpoint === 'overview') {
    engineResult = await requestPythonStatisticsOverview(payload);
  } else if (endpoint === 'frequencies') {
    engineResult = await requestPythonStatisticsFrequencies({
      ...payload,
      sort_by: query.sortBy,
    });
  } else if (endpoint === 'intervals') {
    engineResult = await requestPythonStatisticsIntervals(payload);
  } else if (endpoint === 'distributions') {
    engineResult = await requestPythonStatisticsDistributions(payload);
  } else {
    engineResult = await requestPythonStatisticsCooccurrences({
      ...payload,
      focus_number: query.focusNumber ?? null,
      top_limit: query.topLimit,
      include_triples: query.includeTriples,
    });
  }

  const finalResponse = {
    hasData: fetched.contests.length > 0,
    cacheHit: false,
    dataset_status_breakdown: fetched.datasetBreakdown,
    lottery: {
      id: lottery.id,
      code: lottery.code,
      name: lottery.name,
      universeMin: activeRule.numberUniverseMin!,
      universeMax: activeRule.numberUniverseMax!,
      drawnCount: activeRule.drawnNumbersCount!,
    },
    ...engineResult,
  };

  await writeStatisticsCache(cacheDescriptor, finalResponse);

  await saveAnalysisIfRequested({
    req,
    saveToHistory: query.saveToHistory,
    lotteryId: lottery.id,
    analysisType: `descriptive_statistics_${endpoint}`,
    parameters: {
      engine: effectiveEngine,
      periodPreset: query.periodPreset,
      startContest: query.startContest ?? null,
      endContest: query.endContest ?? null,
      datasetVersion: datasetVersionTag,
    },
    resultSummary: {
      analyzedContestsCount: fetched.contests.length,
      periodLabel: fetched.periodLabel,
    },
  });

  return finalResponse;
}

function handleStatisticsError(res: Parameters<typeof statisticsRouter.get>[1] extends (...args: infer A) => unknown ? A[1] : never, error: unknown) {
  if (error instanceof MathEngineError) {
    return res.status(error.statusCode).json({
      error: error.code,
      message: error.message,
    });
  }
  if (error instanceof LocalStatisticsValidationError) {
    return res.status(error.statusCode).json({
      error: error.code,
      message: error.message,
    });
  }
  console.error('Statistics router error:', error);
  return res.status(500).json({
    error: 'INTERNAL_SERVER_ERROR',
    message: 'Erro inesperado ao processar estatísticas descritivas.',
  });
}

statisticsRouter.get(
  '/:lotteryId',
  optionalAuth,
  validateQuery(statsQuerySchema),
  async (req: AuthRequest, res) => {
    try {
      const q = (req as unknown as { validatedQuery: z.infer<typeof statsQuerySchema> })
        .validatedQuery;
      const result = await executeStatisticsRoute(req, 'overview', q);
      return res.json(result);
    } catch (error) {
      return handleStatisticsError(res, error);
    }
  }
);

statisticsRouter.get(
  '/:lotteryId/frequencies',
  optionalAuth,
  validateQuery(statsQuerySchema),
  async (req: AuthRequest, res) => {
    try {
      const q = (req as unknown as { validatedQuery: z.infer<typeof statsQuerySchema> })
        .validatedQuery;
      const result = await executeStatisticsRoute(req, 'frequencies', q);
      return res.json(result);
    } catch (error) {
      return handleStatisticsError(res, error);
    }
  }
);

statisticsRouter.get(
  '/:lotteryId/intervals',
  optionalAuth,
  validateQuery(statsQuerySchema),
  async (req: AuthRequest, res) => {
    try {
      const q = (req as unknown as { validatedQuery: z.infer<typeof statsQuerySchema> })
        .validatedQuery;
      const result = await executeStatisticsRoute(req, 'intervals', q);
      return res.json(result);
    } catch (error) {
      return handleStatisticsError(res, error);
    }
  }
);

statisticsRouter.get(
  '/:lotteryId/distributions',
  optionalAuth,
  validateQuery(statsQuerySchema),
  async (req: AuthRequest, res) => {
    try {
      const q = (req as unknown as { validatedQuery: z.infer<typeof statsQuerySchema> })
        .validatedQuery;
      const result = await executeStatisticsRoute(req, 'distributions', q);
      return res.json(result);
    } catch (error) {
      return handleStatisticsError(res, error);
    }
  }
);

statisticsRouter.get(
  '/:lotteryId/cooccurrences',
  optionalAuth,
  validateQuery(statsQuerySchema),
  async (req: AuthRequest, res) => {
    try {
      const q = (req as unknown as { validatedQuery: z.infer<typeof statsQuerySchema> })
        .validatedQuery;
      const result = await executeStatisticsRoute(req, 'cooccurrences', q);
      return res.json(result);
    } catch (error) {
      return handleStatisticsError(res, error);
    }
  }
);

statisticsRouter.get(
  '/:lotteryId/trends',
  optionalAuth,
  validateQuery(statsQuerySchema),
  async (req: AuthRequest, res) => {
    try {
      const q = (req as unknown as { validatedQuery: z.infer<typeof statsQuerySchema> })
        .validatedQuery;
      const result = await executeStatisticsRoute(req, 'trends', q);
      return res.json(result);
    } catch (error) {
      return handleStatisticsError(res, error);
    }
  }
);

statisticsRouter.post(
  '/:lotteryId/audit-series',
  requireAuth,
  validateBody(auditSeriesBodySchema),
  async (req: AuthRequest, res) => {
    try {
      const body = req.body as z.infer<typeof auditSeriesBodySchema>;
      const { lottery, activeRule } = await loadModalityForStatistics(req.params.lotteryId);
      const report = auditContestsSeriesLocal({
        universe_min: activeRule.numberUniverseMin!,
        universe_max: activeRule.numberUniverseMax!,
        drawn_count: activeRule.drawnNumbersCount!,
        contests: body.contests,
      });
      return res.json({
        lottery: {
          id: lottery.id,
          code: lottery.code,
          name: lottery.name,
          universeMin: activeRule.numberUniverseMin!,
          universeMax: activeRule.numberUniverseMax!,
          drawnCount: activeRule.drawnNumbersCount!,
        },
        ...report,
      });
    } catch (error) {
      return handleStatisticsError(res, error);
    }
  }
);

statisticsRouter.post(
  '/:lotteryId/compare-periods',
  optionalAuth,
  validateBody(comparePeriodsBodySchema),
  async (req: AuthRequest, res) => {
    try {
      const body = req.body as z.infer<typeof comparePeriodsBodySchema>;
      const { lottery, activeRule, latestDataset } = await loadModalityForStatistics(
        req.params.lotteryId
      );
      const datasetVersionTag = latestDataset?.versionTag ?? 'empty';
      const lastUpdatedAt = latestDataset?.createdAt
        ? new Date(latestDataset.createdAt).toISOString()
        : null;

      const cacheDescriptor = await prepareStatisticsCacheKey({
        lotteryId: lottery.id,
        datasetVersion: datasetVersionTag,
        endpoint: 'compare-periods',
        queryKey: { engine: body.engine, periods: body.periods },
      });

      const cached = await readStatisticsCache<Record<string, unknown>>(cacheDescriptor);
      if (cached) {
        await saveAnalysisIfRequested({
          req,
          saveToHistory: body.saveToHistory,
          lotteryId: lottery.id,
          analysisType: 'descriptive_statistics_compare_periods',
          parameters: { engine: body.engine, periods: body.periods, datasetVersion: datasetVersionTag },
          resultSummary: {
            periodsCount: body.periods.length,
          },
        });
        return res.json({ ...cached, cacheHit: true });
      }

      const periodsData = await Promise.all(
        body.periods.map(async (p) => {
          const slice = await fetchValidatedContestsForPeriod(
            lottery.id,
            p,
            activeRule.drawnNumbersCount!
          );
          return {
            label: p.label,
            contests: slice.contests,
            datasetBreakdown: slice.datasetBreakdown,
          };
        })
      );

      const comparePayload = {
        lottery_code: lottery.code,
        universe_min: activeRule.numberUniverseMin!,
        universe_max: activeRule.numberUniverseMax!,
        drawn_count: activeRule.drawnNumbersCount!,
        dataset_version: latestDataset?.versionTag ?? null,
        last_updated_at: lastUpdatedAt,
        periods: periodsData.map((p) => ({ label: p.label, contests: p.contests })),
      };

      const engineRes =
        body.engine === 'local'
          ? compareHistoricalPeriodsLocal(comparePayload)
          : await requestPythonComparePeriods(comparePayload);

      const finalResponse = {
        cacheHit: false,
        dataset_status_breakdown: periodsData[0]?.datasetBreakdown ?? null,
        lottery: {
          id: lottery.id,
          code: lottery.code,
          name: lottery.name,
        },
        ...engineRes,
      };
      await writeStatisticsCache(cacheDescriptor, finalResponse);

      await saveAnalysisIfRequested({
        req,
        saveToHistory: body.saveToHistory,
        lotteryId: lottery.id,
        analysisType: 'descriptive_statistics_compare_periods',
        parameters: { engine: body.engine, periods: body.periods, datasetVersion: datasetVersionTag },
        resultSummary: {
          periodsCount: body.periods.length,
        },
      });

      return res.json(finalResponse);
    } catch (error) {
      return handleStatisticsError(res, error);
    }
  }
);

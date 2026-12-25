import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../../src/db/index.ts';
import {
  auditLogs,
  contestRevisions,
  contests,
  dataSources,
  dataValidationIssues,
  datasetVersions,
  drawnNumbers,
  ingestionJobItems,
  ingestionJobs,
  lotteryRuleVersions,
  lotteryTypes,
  prizeTiers,
} from '../../../src/db/schema.ts';
import { ensureInitialCatalogSeededOnce } from '../../../src/db/seed-catalog.ts';
import { invalidateStatisticsCache } from '../statistics/cache.ts';
import {
  CaixaPortalError,
  CaixaPortalLotteryProvider,
} from './providers/caixa-portal-provider.ts';
import {
  TabularFileLotteryProvider,
  type TabularParseInput,
} from './providers/tabular-file-provider.ts';
import type { NormalizedContestInput, NormalizedPrizeTierInput, ProviderFetchResult } from './providers/types.ts';
import {
  computeContestContentHash,
  detectContestNumberGaps,
  isEligibleStatisticsValidationStatus,
  validateNormalizedContestAgainstRules,
} from './validator.ts';

export interface IngestBatchParams {
  lotteryIdOrCode: number | string;
  jobType:
    | 'single_contest'
    | 'range'
    | 'full_history'
    | 'incremental'
    | 'csv_import'
    | 'xlsx_import';
  sourceAdapterKey: 'tabular_file_import' | 'caixa_portal_api';
  contests: NormalizedContestInput[];
  actorUserId?: number | null;
  actorUid?: string | null;
  ipAddress?: string | null;
  batchSize?: number;
  maxItemsPerExecution?: number;
  existingJobId?: number;
  checkpointExtra?: Record<string, unknown>;
  totalItemsOverride?: number;
  forcePaused?: boolean;
  replaceCheckpoint?: Record<string, unknown> | null;
  summaryExtra?: Record<string, unknown>;
  extraErrorDelta?: number;
  extraWarningDelta?: number;
}

export interface IngestBatchOutcome {
  jobId: number;
  status: string;
  lotteryId: number;
  lotteryCode: string;
  totalItems: number;
  processedItems: number;
  insertedItems: number;
  skippedDuplicates: number;
  warningItems: number;
  errorItems: number;
  divergentItems: number;
  gapsDetectedCount: number;
  datasetVersionTag: string | null;
  partialPaused: boolean;
  nextContestNumber?: number | null;
  lastProcessedContestNumber?: number | null;
  rateLimited?: boolean;
  timedOut?: boolean;
  requestedRange?: { startContest: number; endContest: number } | null;
  consultedRange?: { startContest: number; endContest: number } | null;
  validatedRange?: { startContest: number; endContest: number } | null;
  importedRange?: { startContest: number; endContest: number } | null;
  pendingRange?: { startContest: number; endContest: number } | null;
  pendingContestsCount?: number;
  missingContestsCount?: number;
}

async function resolveLotteryAndRules(lotteryIdOrCode: number | string) {
  await ensureInitialCatalogSeededOnce();
  const isNumeric =
    typeof lotteryIdOrCode === 'number' ||
    (typeof lotteryIdOrCode === 'string' && /^\d+$/.test(lotteryIdOrCode));

  const lotRows = await db
    .select()
    .from(lotteryTypes)
    .where(
      isNumeric
        ? eq(lotteryTypes.id, Number(lotteryIdOrCode))
        : eq(lotteryTypes.code, String(lotteryIdOrCode))
    )
    .limit(1);

  const lottery = lotRows[0];
  if (!lottery) {
    throw new Error(`Modalidade "${lotteryIdOrCode}" não encontrada no catálogo.`);
  }

  const ruleVersions = await db
    .select()
    .from(lotteryRuleVersions)
    .where(eq(lotteryRuleVersions.lotteryTypeId, lottery.id))
    .orderBy(desc(lotteryRuleVersions.versionNumber));

  return { lottery, ruleVersions };
}

async function resolveDataSourceRecord(adapterKey: string) {
  const rows = await db
    .select()
    .from(dataSources)
    .where(eq(dataSources.adapterKey, adapterKey))
    .limit(1);
  return rows[0] ?? null;
}

function buildContestSnapshot(params: {
  contestNumber: number;
  drawDate: Date | null;
  numbers: number[];
  prizeTiers: NormalizedPrizeTierInput[];
  sourceUrl: string | null;
  validationStatus: string;
  rawContentHash: string;
}) {
  return {
    contestNumber: params.contestNumber,
    drawDate: params.drawDate ? params.drawDate.toISOString() : null,
    numbers: [...params.numbers].sort((a, b) => a - b),
    prizeTiers: params.prizeTiers,
    sourceUrl: params.sourceUrl,
    validationStatus: params.validationStatus,
    rawContentHash: params.rawContentHash,
  };
}

function areContestsSubstantivelyEqual(
  existing: {
    drawDate: Date | null;
    numbers: number[];
  },
  incoming: {
    drawDate: Date | null;
    sortedNumbers: number[];
  }
): { equal: boolean; diffReason?: string } {
  const existingSorted = [...existing.numbers].sort((a, b) => a - b);
  if (
    existingSorted.length !== incoming.sortedNumbers.length ||
    existingSorted.some((v, idx) => v !== incoming.sortedNumbers[idx])
  ) {
    return {
      equal: false,
      diffReason: `Dezenas divergentes: banco=[${existingSorted.join(', ')}] vs fonte=[${incoming.sortedNumbers.join(', ')}]`,
    };
  }

  const existingDay = existing.drawDate ? existing.drawDate.toISOString().slice(0, 10) : null;
  const incomingDay = incoming.drawDate ? incoming.drawDate.toISOString().slice(0, 10) : null;
  if (existingDay !== incomingDay) {
    return {
      equal: false,
      diffReason: `Data do sorteio divergente: banco=${existingDay ?? 'nula'} vs fonte=${incomingDay ?? 'nula'}`,
    };
  }

  return { equal: true };
}

export async function refreshLotteryDatasetVersion(
  lotteryTypeId: number,
  lotteryCode: string,
  userId?: number | null
) {
  const allContests = await db
    .select({
      id: contests.id,
      contestNumber: contests.contestNumber,
      drawDate: contests.drawDate,
      rawContentHash: contests.rawContentHash,
      validationStatus: contests.validationStatus,
      resultSourceId: contests.resultSourceId,
      ruleVersionId: contests.ruleVersionId,
    })
    .from(contests)
    .where(eq(contests.lotteryTypeId, lotteryTypeId))
    .orderBy(asc(contests.contestNumber));

  const validCount = allContests.filter((c) => c.validationStatus === 'valid').length;
  const warningCount = allContests.filter((c) => c.validationStatus === 'warning').length;
  const rectifiedCount = allContests.filter((c) => c.validationStatus === 'rectified').length;
  const divergentCount = allContests.filter((c) => c.validationStatus === 'divergent').length;
  const pendingValidationCount = allContests.filter(
    (c) => c.validationStatus === 'pending_validation'
  ).length;
  const rejectedCount = allContests.filter(
    (c) => c.validationStatus === 'rejected' || c.validationStatus === 'invalid'
  ).length;

  const eligibleSeries = allContests.filter(
    (c) => isEligibleStatisticsValidationStatus(c.validationStatus) && c.ruleVersionId !== null
  );
  const contestNums = eligibleSeries.map((c) => c.contestNumber);
  const gaps = detectContestNumberGaps(contestNums);
  const missingCount = gaps.reduce((acc, g) => acc + g.missingCount, 0);
  const gapsCount = gaps.length;

  const checksum = createHash('sha256')
    .update(
      JSON.stringify(
        allContests.map((c) => ({
          n: c.contestNumber,
          d: c.drawDate?.toISOString().slice(0, 10) ?? null,
          h: c.rawContentHash ?? '',
          v: c.validationStatus,
          r: c.ruleVersionId ?? null,
        }))
      )
    )
    .digest('hex');

  const latestVersionRows = await db
    .select()
    .from(datasetVersions)
    .where(eq(datasetVersions.lotteryTypeId, lotteryTypeId))
    .orderBy(desc(datasetVersions.versionNumber))
    .limit(1);

  const latest = latestVersionRows[0];
  if (latest && latest.checksum === checksum) {
    return { datasetVersion: latest, gaps };
  }

  const nextNum = (latest?.versionNumber ?? 0) + 1;
  const versionTag = `ds-${lotteryCode}-v${nextNum}-${checksum.slice(0, 8)}`;

  const [created] = await db
    .insert(datasetVersions)
    .values({
      lotteryTypeId,
      versionNumber: nextNum,
      versionTag,
      contestsCount: eligibleSeries.length,
      totalStoredCount: allContests.length,
      validCount,
      warningCount,
      rectifiedCount,
      divergentCount,
      pendingValidationCount,
      rejectedCount,
      gapsCount,
      firstContestNumber: contestNums[0] ?? null,
      lastContestNumber: contestNums[contestNums.length - 1] ?? null,
      missingContestsCount: missingCount,
      checksum,
      sourceSummary: {
        validCount,
        warningCount,
        rectifiedCount,
        divergentCount,
        pendingValidationCount,
        rejectedCount,
        eligibleCount: eligibleSeries.length,
        excludedCount: allContests.length - eligibleSeries.length,
        totalStoredCount: allContests.length,
        gapsCount,
        missingContestsCount: missingCount,
      },
      createdByUserId: userId ?? null,
    })
    .returning();

  // Sincroniza gap issues abertos de lacuna
  await db
    .delete(dataValidationIssues)
    .where(
      and(
        eq(dataValidationIssues.lotteryTypeId, lotteryTypeId),
        eq(dataValidationIssues.issueType, 'missing_contest_gap'),
        eq(dataValidationIssues.status, 'open')
      )
    );

  if (gaps.length > 0) {
    await db.insert(dataValidationIssues).values(
      gaps.slice(0, 50).map((g) => ({
        lotteryTypeId,
        contestNumber: g.fromMissing,
        issueType: 'missing_contest_gap',
        severity: 'warning',
        status: 'open',
        description:
          g.missingCount === 1
            ? `Lacuna detectada: concurso #${g.fromMissing} ausente na série histórica elegível.`
            : `Lacuna detectada: concursos #${g.fromMissing} a #${g.toMissing} (${g.missingCount} ausentes) na série histórica elegível.`,
        incomingPayload: g,
      }))
    );
  }

  await invalidateStatisticsCache(lotteryTypeId);
  return { datasetVersion: created, gaps };
}

export async function ingestNormalizedContests(
  params: IngestBatchParams
): Promise<IngestBatchOutcome> {
  const { lottery, ruleVersions } = await resolveLotteryAndRules(params.lotteryIdOrCode);
  if (lottery.status === 'awaiting_rules') {
    throw new Error(
      `Modalidade "${lottery.name}" aguarda configuração oficial verificada (awaiting_rules) antes de ingerir resultados históricos.`
    );
  }

  const dataSource = await resolveDataSourceRecord(params.sourceAdapterKey);
  const adapterVersion = dataSource?.adapterVersion ?? '1.0.0';
  const sourceName = dataSource?.name ?? params.sourceAdapterKey;
  const maxPerExec = params.maxItemsPerExecution ?? params.contests.length;
  const sliceToProcess = params.contests.slice(0, maxPerExec);
  const remainingContests = params.contests.slice(maxPerExec);

  let jobId = params.existingJobId;
  let prevJobBeforeUpdate: typeof ingestionJobs.$inferSelect | undefined;
  if (!jobId) {
    const [jobRow] = await db
      .insert(ingestionJobs)
      .values({
        lotteryTypeId: lottery.id,
        dataSourceId: dataSource?.id ?? null,
        triggeredByUserId: params.actorUserId ?? null,
        jobType: params.jobType,
        sourceName,
        adapterKey: params.sourceAdapterKey,
        adapterVersion,
        status: 'processing',
        totalItems: params.totalItemsOverride ?? params.contests.length,
        processedItems: 0,
        insertedItems: 0,
        skippedDuplicates: 0,
        warningItems: 0,
        errorItems: 0,
      })
      .returning({ id: ingestionJobs.id });
    jobId = jobRow.id;
  } else {
    const prevRows = await db
      .select()
      .from(ingestionJobs)
      .where(eq(ingestionJobs.id, jobId))
      .limit(1);
    prevJobBeforeUpdate = prevRows[0];
    await db
      .update(ingestionJobs)
      .set({
        status: 'processing',
        totalItems: Math.max(
          prevJobBeforeUpdate?.totalItems ?? 0,
          params.totalItemsOverride ?? params.contests.length
        ),
        updatedAt: new Date(),
      })
      .where(eq(ingestionJobs.id, jobId));
  }

  let processedDelta = 0;
  let insertedDelta = 0;
  let skippedDelta = 0;
  let warningDelta = 0;
  let errorDelta = 0;
  let divergentDelta = 0;

  const chunkSize = Math.max(1, Math.min(params.batchSize ?? 50, 200));

  for (let i = 0; i < sliceToProcess.length; i += chunkSize) {
    const chunk = sliceToProcess.slice(i, i + chunkSize);

    await db.transaction(async (tx) => {
      const contestNumsInChunk = [...new Set(chunk.map((c) => c.contestNumber).filter((n) => Number.isInteger(n) && n >= 1))];
      const existingContests =
        contestNumsInChunk.length > 0
          ? await tx
              .select()
              .from(contests)
              .where(
                and(
                  eq(contests.lotteryTypeId, lottery.id),
                  inArray(contests.contestNumber, contestNumsInChunk)
                )
              )
          : [];

      const existingMap = new Map(existingContests.map((c) => [c.contestNumber, c]));
      const existingIds = existingContests.map((c) => c.id);
      const existingNumsRows =
        existingIds.length > 0
          ? await tx
              .select()
              .from(drawnNumbers)
              .where(inArray(drawnNumbers.contestId, existingIds))
          : [];

      const existingNumsMap = new Map<number, number[]>();
      for (const row of existingNumsRows) {
        const list = existingNumsMap.get(row.contestId) ?? [];
        list.push(row.numberValue);
        existingNumsMap.set(row.contestId, list);
      }

      for (const item of chunk) {
        processedDelta++;
        const validation = validateNormalizedContestAgainstRules({
          lotteryCode: lottery.code,
          lotteryStatus: lottery.status,
          ruleVersions,
          contest: item,
        });

        if (!validation.valid || !validation.ruleVersion) {
          errorDelta++;
          const msg = validation.errors.map((e) => e.message).join(' | ');
          await tx.insert(ingestionJobItems).values({
            jobId,
            contestNumber: Number.isInteger(item.contestNumber) ? item.contestNumber : null,
            rawRowIndex: item.rawRowIndex ?? null,
            outcome: 'rejected',
            validationStatus: 'rejected',
            rawContentHash: validation.canonicalHash,
            message: msg,
            rawPayload: item.rawPayload ?? { contestNumber: item.contestNumber, numbers: item.numbers },
          });
          await tx.insert(dataValidationIssues).values({
            lotteryTypeId: lottery.id,
            ingestionJobId: jobId,
            contestNumber: Number.isInteger(item.contestNumber) ? item.contestNumber : null,
            issueType: validation.errors[0]?.issueType ?? 'invalid_numbers',
            severity: 'error',
            status: 'open',
            description: msg,
            incomingPayload: {
              contestNumber: item.contestNumber,
              drawDate: item.drawDateRaw,
              numbers: item.numbers,
              sourceUrl: item.sourceUrl,
            },
          });
          continue;
        }

        const existing = existingMap.get(item.contestNumber);
        if (existing) {
          const existingNums = existingNumsMap.get(existing.id) ?? [];
          const cmp = areContestsSubstantivelyEqual(
            { drawDate: existing.drawDate, numbers: existingNums },
            { drawDate: item.drawDate, sortedNumbers: validation.sortedNumbers }
          );

          if (cmp.equal) {
            skippedDelta++;
            await tx.insert(ingestionJobItems).values({
              jobId,
              contestNumber: item.contestNumber,
              rawRowIndex: item.rawRowIndex ?? null,
              outcome: 'skipped_duplicate',
              validationStatus: existing.validationStatus,
              rawContentHash: validation.canonicalHash,
              message: `Concurso #${item.contestNumber} já existente e idêntico (idempotência aplicada).`,
            });
            continue;
          }

          // Divergência entre fonte nova e concurso já persistido: NUNCA sobrescrever automaticamente!
          divergentDelta++;
          warningDelta++;
          await tx.insert(ingestionJobItems).values({
            jobId,
            contestNumber: item.contestNumber,
            rawRowIndex: item.rawRowIndex ?? null,
            outcome: 'divergent',
            validationStatus: 'divergent',
            rawContentHash: validation.canonicalHash,
            message: `Divergência detectada sem sobrescrita automática: ${cmp.diffReason}`,
            rawPayload: item.rawPayload ?? null,
          });
          await tx.insert(dataValidationIssues).values({
            lotteryTypeId: lottery.id,
            contestId: existing.id,
            ingestionJobId: jobId,
            contestNumber: item.contestNumber,
            issueType: 'source_divergence',
            severity: 'critical',
            status: 'open',
            description: `Divergência detectada no concurso #${item.contestNumber} (${cmp.diffReason}). Registro existente preservado até revisão administrativa.`,
            existingPayload: {
              drawDate: existing.drawDate?.toISOString() ?? null,
              numbers: [...existingNums].sort((a, b) => a - b),
              rawContentHash: existing.rawContentHash,
              sourceUrl: existing.sourceUrl,
            },
            incomingPayload: {
              drawDate: item.drawDate?.toISOString() ?? null,
              numbers: validation.sortedNumbers,
              prizeTiers: item.prizeTiers,
              rawContentHash: validation.canonicalHash,
              sourceUrl: item.sourceUrl,
            },
          });
          continue;
        }

        // Inserção transacional do concurso + dezenas + faixas + revisão inicial
        const importedAt = new Date();
        const [insertedContest] = await tx
          .insert(contests)
          .values({
            lotteryTypeId: lottery.id,
            ruleVersionId: validation.ruleVersion.id,
            contestNumber: item.contestNumber,
            drawDate: item.drawDate,
            status: 'verified',
            validationStatus: validation.validationStatus,
            resultSourceId: dataSource?.id ?? null,
            ingestionJobId: jobId,
            sourceUrl: item.sourceUrl,
            adapterVersion,
            rawContentHash: validation.canonicalHash,
            collectedAt: item.collectedAt,
            importedAt,
            revisionCount: 1,
            extraData: item.extraData ?? null,
          })
          .returning();

        // Ordena dezena respeitando ordem original se disponível, mantendo drawOrder único 1..k
        const numsToInsert = item.numbers.map((val, idx) => ({
          contestId: insertedContest.id,
          drawGroup: item.drawGroup ?? 1,
          isPositional: Boolean(item.isPositional),
          numberValue: val,
          drawOrder: idx + 1,
        }));
        await tx.insert(drawnNumbers).values(numsToInsert);

        if (item.prizeTiers.length > 0) {
          await tx.insert(prizeTiers).values(
            item.prizeTiers.map((t) => ({
              contestId: insertedContest.id,
              tierName: t.tierName,
              tierOrder: t.tierOrder,
              winnersCount: t.winnersCount,
              prizeAmountCents: t.prizeAmountCents,
            }))
          );
        }

        await tx.insert(contestRevisions).values({
          contestId: insertedContest.id,
          revisionNumber: 1,
          changeType: 'initial_import',
          previousSnapshot: null,
          newSnapshot: buildContestSnapshot({
            contestNumber: item.contestNumber,
            drawDate: item.drawDate,
            numbers: validation.sortedNumbers,
            prizeTiers: item.prizeTiers,
            sourceUrl: item.sourceUrl,
            validationStatus: validation.validationStatus,
            rawContentHash: validation.canonicalHash,
          }),
          reason: `Importação inicial via ${sourceName}`,
          sourceUrl: item.sourceUrl,
          rawContentHash: validation.canonicalHash,
          changedByUserId: params.actorUserId ?? null,
        });

        // Trava versão de regra após uso em concurso oficial
        if (!validation.ruleVersion.isLocked) {
          await tx
            .update(lotteryRuleVersions)
            .set({ isLocked: true })
            .where(eq(lotteryRuleVersions.id, validation.ruleVersion.id));
        }

        if (validation.validationStatus === 'warning') {
          warningDelta++;
        }
        insertedDelta++;

        existingMap.set(item.contestNumber, insertedContest);
        existingNumsMap.set(insertedContest.id, validation.sortedNumbers);

        await tx.insert(ingestionJobItems).values({
          jobId,
          contestNumber: item.contestNumber,
          rawRowIndex: item.rawRowIndex ?? null,
          outcome: validation.validationStatus === 'warning' ? 'warning' : 'inserted',
          validationStatus: validation.validationStatus,
          rawContentHash: validation.canonicalHash,
          message:
            validation.warnings[0]?.message ??
            `Concurso #${item.contestNumber} ingerido e validado com sucesso.`,
        });
      }
    });
  }

  errorDelta += params.extraErrorDelta ?? 0;
  warningDelta += params.extraWarningDelta ?? 0;

  const hasRemaining = remainingContests.length > 0 || Boolean(params.forcePaused);
  const finalStatus = hasRemaining
    ? 'paused'
    : errorDelta > 0 || warningDelta > 0 || divergentDelta > 0
    ? insertedDelta === 0 && skippedDelta === 0 && errorDelta > 0
      ? 'failed'
      : 'completed_with_warnings'
    : 'completed';

  const currentJobRows = await db
    .select()
    .from(ingestionJobs)
    .where(eq(ingestionJobs.id, jobId))
    .limit(1);
  const prevJob = currentJobRows[0];

  const totalProcessed = (prevJob?.processedItems ?? 0) + processedDelta;
  const totalInserted = (prevJob?.insertedItems ?? 0) + insertedDelta;
  const totalSkipped = (prevJob?.skippedDuplicates ?? 0) + skippedDelta;
  const totalWarnings = (prevJob?.warningItems ?? 0) + warningDelta;
  const totalErrors = (prevJob?.errorItems ?? 0) + errorDelta;

  const { datasetVersion, gaps } = await refreshLotteryDatasetVersion(
    lottery.id,
    lottery.code,
    params.actorUserId
  );

  if (dataSource && (insertedDelta > 0 || skippedDelta > 0)) {
    await db
      .update(dataSources)
      .set({ lastCheckedAt: new Date(), validationStatus: 'valid' })
      .where(eq(dataSources.id, dataSource.id));
  }

  const nextCheckpointState =
    params.replaceCheckpoint !== undefined
      ? params.replaceCheckpoint
      : hasRemaining
      ? {
          sourceAdapterKey: params.sourceAdapterKey,
          remainingCount: remainingContests.length,
          remainingContests: remainingContests.map((r) => ({
            ...r,
            drawDate: r.drawDate ? r.drawDate.toISOString() : null,
            collectedAt: r.collectedAt.toISOString(),
          })),
          ...(params.checkpointExtra ?? {}),
        }
      : null;

  const nextSummary = {
    datasetVersionTag: datasetVersion?.versionTag ?? null,
    totalStoredCount: datasetVersion?.totalStoredCount ?? 0,
    eligibleContestsCount: datasetVersion?.contestsCount ?? 0,
    divergentItems: divergentDelta,
    gapsDetectedCount: gaps.length,
    ...(params.summaryExtra ?? {}),
  };

  await db
    .update(ingestionJobs)
    .set({
      status: finalStatus,
      processedItems: totalProcessed,
      insertedItems: totalInserted,
      skippedDuplicates: totalSkipped,
      warningItems: totalWarnings,
      errorItems: totalErrors,
      checkpointState: nextCheckpointState,
      summary: nextSummary,
      finishedAt: hasRemaining ? null : new Date(),
      updatedAt: new Date(),
    })
    .where(eq(ingestionJobs.id, jobId));

  await db.insert(auditLogs).values({
    actorUserId: params.actorUserId ?? null,
    actorUid: params.actorUid ?? null,
    operation: 'INGESTION_BATCH_EXECUTION',
    targetEntity: 'ingestion_jobs',
    targetId: String(jobId),
    changeDetails: {
      lotteryCode: lottery.code,
      jobType: params.jobType,
      sourceAdapterKey: params.sourceAdapterKey,
      status: finalStatus,
      processedDelta,
      insertedDelta,
      skippedDelta,
      warningDelta,
      errorDelta,
      divergentDelta,
      hasRemaining,
    },
    ipAddress: params.ipAddress ?? null,
  });

  return {
    jobId,
    status: finalStatus,
    lotteryId: lottery.id,
    lotteryCode: lottery.code,
    totalItems: prevJob?.totalItems ?? params.totalItemsOverride ?? params.contests.length,
    processedItems: totalProcessed,
    insertedItems: totalInserted,
    skippedDuplicates: totalSkipped,
    warningItems: totalWarnings,
    errorItems: totalErrors,
    divergentItems: divergentDelta,
    gapsDetectedCount: gaps.length,
    datasetVersionTag: datasetVersion?.versionTag ?? null,
    partialPaused: hasRemaining,
  };
}

export async function previewTabularImport(
  lotteryIdOrCode: number | string,
  input: TabularParseInput
) {
  const { lottery, ruleVersions } = await resolveLotteryAndRules(lotteryIdOrCode);
  const activeRule = ruleVersions.find((r) => r.isVerified);
  const provider = new TabularFileLotteryProvider();
  return provider.previewImport({
    ...input,
    lotteryCode: lottery.code,
    expectedDrawnCount: input.expectedDrawnCount ?? activeRule?.drawnNumbersCount ?? undefined,
  });
}

export async function executeTabularImport(params: {
  lotteryIdOrCode: number | string;
  tabular: TabularParseInput & { fileName?: string };
  actorUserId?: number | null;
  actorUid?: string | null;
  ipAddress?: string | null;
  maxItemsPerExecution?: number;
}) {
  const { lottery, ruleVersions } = await resolveLotteryAndRules(params.lotteryIdOrCode);
  const activeRule = ruleVersions.find((r) => r.isVerified);
  const provider = new TabularFileLotteryProvider();
  const extracted = provider.extractAllNormalized({
    ...params.tabular,
    lotteryCode: lottery.code,
    expectedDrawnCount: params.tabular.expectedDrawnCount ?? activeRule?.drawnNumbersCount ?? undefined,
  });

  const outcome = await ingestNormalizedContests({
    lotteryIdOrCode: lottery.id,
    jobType: params.tabular.format === 'xlsx' ? 'xlsx_import' : 'csv_import',
    sourceAdapterKey: 'tabular_file_import',
    contests: extracted.contests,
    actorUserId: params.actorUserId,
    actorUid: params.actorUid,
    ipAddress: params.ipAddress,
    maxItemsPerExecution: params.maxItemsPerExecution,
  });

  if (extracted.errors.length > 0) {
    await db.insert(ingestionJobItems).values(
      extracted.errors.slice(0, 100).map((e) => ({
        jobId: outcome.jobId,
        rawRowIndex: e.rowIndex ?? null,
        outcome: 'rejected',
        validationStatus: 'rejected',
        message: e.message,
      }))
    );
  }

  return {
    ...outcome,
    parseErrors: extracted.errors,
    appliedMapping: extracted.appliedMapping,
  };
}

export async function executeCaixaSync(params: {
  lotteryIdOrCode: number | string;
  mode: 'single_contest' | 'range' | 'full_history' | 'incremental';
  contestNumber?: number;
  startContest?: number;
  endContest?: number;
  maxBatchSize?: number;
  skipExisting?: boolean;
  autoDrainBatches?: boolean;
  pauseOnTimeout?: boolean;
  existingJobId?: number;
  requestedStartContestOriginal?: number;
  requestedEndContestOriginal?: number;
  requestedTotalItemsOriginal?: number;
  accumulatedConsultedStart?: number | null;
  accumulatedMissingContests?: number[];
  actorUserId?: number | null;
  actorUid?: string | null;
  ipAddress?: string | null;
  provider?: CaixaPortalLotteryProvider;
}): Promise<
  IngestBatchOutcome & {
    warnings: string[];
    fetchErrors: Array<{ contestNumber?: number; code?: string; message: string }>;
  }
> {
  const { lottery } = await resolveLotteryAndRules(params.lotteryIdOrCode);
  if (lottery.status === 'awaiting_rules') {
    throw new Error(
      `Modalidade "${lottery.name}" aguarda configuração oficial verificada (awaiting_rules) antes de sincronizar resultados.`
    );
  }
  const provider = params.provider ?? new CaixaPortalLotteryProvider();
  const dataSource = await resolveDataSourceRecord('caixa_portal_api');
  const batchSize = Math.min(Math.max(1, params.maxBatchSize ?? 100), 500);

  let res: ProviderFetchResult = {
    contests: [],
    warnings: [],
    errors: [],
    partial: false,
    nextContestNumber: null,
  };

  try {
    if (params.mode === 'single_contest') {
      if (!params.contestNumber) throw new Error('Informe contestNumber para coleta unitária.');
      const one = await provider.fetchContestByNumber(lottery.code, params.contestNumber);
      if (!one) {
        throw new Error(`Concurso #${params.contestNumber} não encontrado na fonte CAIXA.`);
      }
      res = {
        contests: [one],
        warnings: [],
        errors: [],
        partial: false,
        nextContestNumber: null,
        lastProcessedContestNumber: params.contestNumber,
        requestedRange: { startContest: params.contestNumber, endContest: params.contestNumber },
        consultedRange: { startContest: params.contestNumber, endContest: params.contestNumber },
        processedCount: 1,
        missingContests: [],
      };
    } else if (params.mode === 'range') {
      if (!params.startContest || !params.endContest) {
        throw new Error('Informe startContest e endContest para coleta por faixa.');
      }
      let skipSet: Set<number> | undefined;
      if (params.skipExisting) {
        const storedRows = await db
          .select({ contestNumber: contests.contestNumber })
          .from(contests)
          .where(eq(contests.lotteryTypeId, lottery.id));
        skipSet = new Set(storedRows.map((r) => r.contestNumber));
      }
      res = await provider.fetchContestRange(
        lottery.code,
        params.startContest,
        params.endContest,
        {
          maxBatchSize: batchSize,
          skipContestNumbers: skipSet,
          pauseOnTimeout: params.pauseOnTimeout ?? true,
        }
      );
    } else if (params.mode === 'incremental') {
      const latestStored = await db
        .select({ contestNumber: contests.contestNumber })
        .from(contests)
        .where(eq(contests.lotteryTypeId, lottery.id))
        .orderBy(desc(contests.contestNumber))
        .limit(1);
      const startFrom = (latestStored[0]?.contestNumber ?? 0) + 1;
      res = await provider.fetchHistoricalDataset(lottery.code, {
        startFromContest: startFrom,
        maxBatchSize: batchSize,
        pauseOnTimeout: params.pauseOnTimeout ?? true,
      });
    } else {
      let skipSet: Set<number> | undefined;
      if (params.skipExisting) {
        const storedRows = await db
          .select({ contestNumber: contests.contestNumber })
          .from(contests)
          .where(eq(contests.lotteryTypeId, lottery.id));
        skipSet = new Set(storedRows.map((r) => r.contestNumber));
      }
      res = await provider.fetchHistoricalDataset(lottery.code, {
        startFromContest: params.startContest ?? 1,
        maxBatchSize: batchSize,
        skipContestNumbers: skipSet,
        pauseOnTimeout: params.pauseOnTimeout ?? true,
      });
    }
  } catch (err) {
    if (dataSource && err instanceof CaixaPortalError) {
      await db
        .update(dataSources)
        .set({
          lastCheckedAt: new Date(),
          validationStatus: err.code === 'RATE_LIMITED' ? 'degraded' : 'offline',
        })
        .where(eq(dataSources.id, dataSource.id));
    }

    if (params.existingJobId) {
      await db
        .update(ingestionJobs)
        .set({
          status:
            err instanceof CaixaPortalError &&
            (err.code === 'RATE_LIMITED' || err.code === 'TIMEOUT')
              ? 'paused'
              : 'failed',
          errorMessage: err instanceof Error ? err.message : 'Falha ao coletar dados da CAIXA.',
          updatedAt: new Date(),
        })
        .where(eq(ingestionJobs.id, params.existingJobId));
      throw Object.assign(
        err instanceof Error ? err : new Error('Falha ao coletar dados da CAIXA.'),
        { jobId: params.existingJobId }
      );
    }

    const [failedJob] = await db
      .insert(ingestionJobs)
      .values({
        lotteryTypeId: lottery.id,
        dataSourceId: dataSource?.id ?? null,
        triggeredByUserId: params.actorUserId ?? null,
        jobType: params.mode,
        sourceName: provider.info.sourceName,
        adapterKey: provider.info.adapterKey,
        adapterVersion: provider.info.adapterVersion,
        status: 'failed',
        errorMessage: err instanceof Error ? err.message : 'Falha ao coletar dados da CAIXA.',
        finishedAt: new Date(),
      })
      .returning();

    throw Object.assign(
      err instanceof Error ? err : new Error('Falha ao coletar dados da CAIXA.'),
      { jobId: failedJob.id }
    );
  }

  const fetchedContests = res.contests;
  const warnings = res.warnings;
  const fetchErrors = res.errors;
  const rateLimited = Boolean(res.rateLimited);
  const timedOut = Boolean(res.timedOut);

  const overallStart =
    params.requestedStartContestOriginal ??
    res.requestedRange?.startContest ??
    params.startContest ??
    params.contestNumber ??
    fetchedContests[0]?.contestNumber ??
    null;
  const overallEnd =
    params.requestedEndContestOriginal ??
    res.requestedRange?.endContest ??
    params.endContest ??
    params.contestNumber ??
    fetchedContests[fetchedContests.length - 1]?.contestNumber ??
    null;

  const totalRequestedItems =
    params.requestedTotalItemsOriginal ??
    (overallStart !== null && overallEnd !== null && overallEnd >= overallStart
      ? overallEnd - overallStart + 1
      : fetchedContests.length);

  const nextContestNumber =
    res.nextContestNumber ??
    (res.partial && res.lastProcessedContestNumber !== undefined && overallEnd !== null && res.lastProcessedContestNumber < overallEnd
      ? res.lastProcessedContestNumber + 1
      : null);

  const hasPendingCaixaRange = Boolean(
    res.partial ||
      rateLimited ||
      timedOut ||
      (nextContestNumber !== null && overallEnd !== null && nextContestNumber <= overallEnd)
  );

  const combinedMissing = [
    ...new Set([...(params.accumulatedMissingContests ?? []), ...(res.missingContests ?? [])]),
  ].sort((a, b) => a - b);

  const consultedStart = params.accumulatedConsultedStart ?? res.consultedRange?.startContest ?? null;
  const consultedEnd =
    res.consultedRange?.endContest ??
    res.lastProcessedContestNumber ??
    (consultedStart !== null ? consultedStart : null);

  const requestedRange =
    overallStart !== null && overallEnd !== null
      ? { startContest: overallStart, endContest: overallEnd }
      : null;
  const consultedRange =
    consultedStart !== null && consultedEnd !== null
      ? { startContest: consultedStart, endContest: consultedEnd }
      : null;
  const pendingRange =
    hasPendingCaixaRange && nextContestNumber !== null && overallEnd !== null && nextContestNumber <= overallEnd
      ? { startContest: nextContestNumber, endContest: overallEnd }
      : null;
  const pendingContestsCount = pendingRange
    ? pendingRange.endContest - pendingRange.startContest + 1
    : 0;

  const fetchedNumbers = fetchedContests.map((c) => c.contestNumber).sort((a, b) => a - b);
  const importedRange =
    fetchedNumbers.length > 0
      ? {
          startContest: overallStart ?? fetchedNumbers[0],
          endContest: fetchedNumbers[fetchedNumbers.length - 1],
        }
      : null;

  const checkpointPayload: Record<string, unknown> | null = hasPendingCaixaRange
    ? {
        sourceAdapterKey: 'caixa_portal_api',
        mode: params.mode,
        lotteryCode: lottery.code,
        requestedStartContest: overallStart,
        requestedEndContest: overallEnd,
        batchSize,
        nextContestNumber,
        lastProcessedContestNumber: res.lastProcessedContestNumber ?? null,
        consultedStartContest: consultedStart,
        rateLimited,
        timedOut,
        warnings,
        missingContests: combinedMissing,
      }
    : null;

  const summaryIntervals = {
    requestedRange,
    consultedRange,
    validatedRange: importedRange,
    importedRange,
    pendingRange,
    pendingContestsCount,
    missingContestsCount: combinedMissing.length,
    missingContests: combinedMissing.slice(0, 100),
    nextContestNumber,
    lastProcessedContestNumber: res.lastProcessedContestNumber ?? null,
    rateLimited,
    timedOut,
    warnings,
    fetchErrorsCount: fetchErrors.length,
  };

  if (dataSource && (rateLimited || timedOut)) {
    await db
      .update(dataSources)
      .set({
        lastCheckedAt: new Date(),
        validationStatus: 'degraded',
      })
      .where(eq(dataSources.id, dataSource.id));
  }

  const missing404Errors = fetchErrors.filter((e) => e.code === 'NOT_FOUND_404');
  const interruptionErrors = fetchErrors.filter(
    (e) => e.code === 'RATE_LIMITED' || e.code === 'TIMEOUT' || e.code === 'OFFLINE'
  );
  const fatalPayloadErrors = fetchErrors.filter(
    (e) => e.code !== 'NOT_FOUND_404' && e.code !== 'RATE_LIMITED' && e.code !== 'TIMEOUT' && e.code !== 'OFFLINE'
  );

  let outcome: IngestBatchOutcome;

  if (fetchedContests.length === 0) {
    const emptyFinalStatus = hasPendingCaixaRange
      ? 'paused'
      : fatalPayloadErrors.length > 0
      ? 'failed'
      : missing404Errors.length > 0 || warnings.length > 0
      ? 'completed_with_warnings'
      : 'completed';

    let jobId = params.existingJobId;
    if (!jobId) {
      const [createdEmpty] = await db
        .insert(ingestionJobs)
        .values({
          lotteryTypeId: lottery.id,
          dataSourceId: dataSource?.id ?? null,
          triggeredByUserId: params.actorUserId ?? null,
          jobType: params.mode,
          sourceName: provider.info.sourceName,
          adapterKey: provider.info.adapterKey,
          adapterVersion: provider.info.adapterVersion,
          status: emptyFinalStatus,
          totalItems: totalRequestedItems,
          processedItems: res.processedCount ?? 0,
          insertedItems: 0,
          skippedDuplicates: 0,
          warningItems: warnings.length + missing404Errors.length,
          errorItems: fatalPayloadErrors.length + interruptionErrors.length,
          checkpointState: checkpointPayload,
          summary: {
            ...summaryIntervals,
            fetchErrors: fetchErrors.slice(0, 100),
          },
          finishedAt: hasPendingCaixaRange ? null : new Date(),
        })
        .returning({ id: ingestionJobs.id });
      jobId = createdEmpty.id;
    } else {
      const prevRows = await db
        .select()
        .from(ingestionJobs)
        .where(eq(ingestionJobs.id, jobId))
        .limit(1);
      const prevJob = prevRows[0];
      await db
        .update(ingestionJobs)
        .set({
          status: emptyFinalStatus,
          processedItems: (prevJob?.processedItems ?? 0) + (res.processedCount ?? 0),
          warningItems: (prevJob?.warningItems ?? 0) + warnings.length + missing404Errors.length,
          errorItems:
            (prevJob?.errorItems ?? 0) + fatalPayloadErrors.length + interruptionErrors.length,
          checkpointState: checkpointPayload,
          summary: {
            ...((prevJob?.summary as Record<string, unknown> | null) ?? {}),
            ...summaryIntervals,
            fetchErrors: fetchErrors.slice(0, 100),
          },
          finishedAt: hasPendingCaixaRange ? null : new Date(),
          updatedAt: new Date(),
        })
        .where(eq(ingestionJobs.id, jobId));
    }

    if (fetchErrors.length > 0) {
      await db.insert(ingestionJobItems).values(
        fetchErrors.slice(0, 100).map((e) => ({
          jobId: jobId!,
          contestNumber: e.contestNumber ?? null,
          outcome: e.code === 'NOT_FOUND_404' ? 'warning' : 'rejected',
          validationStatus: e.code === 'NOT_FOUND_404' ? 'missing_404' : e.code ?? 'fetch_error',
          message: e.message,
        }))
      );
    }

    if (missing404Errors.length > 0) {
      await db.insert(dataValidationIssues).values(
        missing404Errors.slice(0, 50).map((e) => ({
          lotteryTypeId: lottery.id,
          ingestionJobId: jobId!,
          contestNumber: e.contestNumber ?? null,
          issueType: 'missing_contest_gap',
          severity: 'warning',
          status: 'open',
          description: e.message,
          incomingPayload: { source: 'caixa_portal_api', code: 'NOT_FOUND_404' },
        }))
      );
    }

    const jobSnapshot = await db
      .select()
      .from(ingestionJobs)
      .where(eq(ingestionJobs.id, jobId))
      .limit(1);
    const snap = jobSnapshot[0];

    outcome = {
      jobId,
      status: snap?.status ?? emptyFinalStatus,
      lotteryId: lottery.id,
      lotteryCode: lottery.code,
      totalItems: snap?.totalItems ?? totalRequestedItems,
      processedItems: snap?.processedItems ?? 0,
      insertedItems: snap?.insertedItems ?? 0,
      skippedDuplicates: snap?.skippedDuplicates ?? 0,
      warningItems: snap?.warningItems ?? 0,
      errorItems: snap?.errorItems ?? 0,
      divergentItems: 0,
      gapsDetectedCount: combinedMissing.length,
      datasetVersionTag: null,
      partialPaused: hasPendingCaixaRange,
      nextContestNumber,
      lastProcessedContestNumber: res.lastProcessedContestNumber ?? null,
      rateLimited,
      timedOut,
      requestedRange,
      consultedRange,
      validatedRange: importedRange,
      importedRange,
      pendingRange,
      pendingContestsCount,
      missingContestsCount: combinedMissing.length,
    };
  } else {
    outcome = await ingestNormalizedContests({
      lotteryIdOrCode: lottery.id,
      jobType: params.mode,
      sourceAdapterKey: 'caixa_portal_api',
      contests: fetchedContests,
      existingJobId: params.existingJobId,
      totalItemsOverride: totalRequestedItems,
      forcePaused: hasPendingCaixaRange,
      replaceCheckpoint: checkpointPayload,
      summaryExtra: summaryIntervals,
      extraErrorDelta: fatalPayloadErrors.length + interruptionErrors.length,
      extraWarningDelta: missing404Errors.length,
      actorUserId: params.actorUserId,
      actorUid: params.actorUid,
      ipAddress: params.ipAddress,
    });

    if (fetchErrors.length > 0) {
      await db.insert(ingestionJobItems).values(
        fetchErrors.slice(0, 100).map((e) => ({
          jobId: outcome.jobId,
          contestNumber: e.contestNumber ?? null,
          outcome: e.code === 'NOT_FOUND_404' ? 'warning' : 'rejected',
          validationStatus: e.code === 'NOT_FOUND_404' ? 'missing_404' : e.code ?? 'fetch_error',
          message: e.message,
        }))
      );
    }

    if (missing404Errors.length > 0) {
      await db.insert(dataValidationIssues).values(
        missing404Errors.slice(0, 50).map((e) => ({
          lotteryTypeId: lottery.id,
          ingestionJobId: outcome.jobId,
          contestNumber: e.contestNumber ?? null,
          issueType: 'missing_contest_gap',
          severity: 'warning',
          status: 'open',
          description: e.message,
          incomingPayload: { source: 'caixa_portal_api', code: 'NOT_FOUND_404' },
        }))
      );
    }

    outcome = {
      ...outcome,
      nextContestNumber,
      lastProcessedContestNumber: res.lastProcessedContestNumber ?? null,
      rateLimited,
      timedOut,
      requestedRange,
      consultedRange,
      validatedRange: importedRange,
      importedRange,
      pendingRange,
      pendingContestsCount,
      missingContestsCount: combinedMissing.length,
    };
  }

  if (
    params.autoDrainBatches &&
    outcome.partialPaused &&
    !rateLimited &&
    !timedOut &&
    nextContestNumber !== null
  ) {
    let safety = 0;
    let currentOutcome: IngestBatchOutcome & {
      warnings?: string[];
      fetchErrors?: typeof fetchErrors;
    } = {
      ...outcome,
      warnings,
      fetchErrors,
    };
    while (
      safety < 50 &&
      currentOutcome.partialPaused &&
      !currentOutcome.rateLimited &&
      !currentOutcome.timedOut &&
      currentOutcome.nextContestNumber != null
    ) {
      safety++;
      const resumed = (await resumeIngestionJob(currentOutcome.jobId, {
        provider,
        maxBatchSize: batchSize,
        autoDrainBatches: false,
        actorUserId: params.actorUserId,
        actorUid: params.actorUid,
        ipAddress: params.ipAddress,
      })) as typeof currentOutcome;
      currentOutcome = {
        ...resumed,
        warnings: [...(currentOutcome.warnings ?? []), ...(resumed.warnings ?? [])],
        fetchErrors: [...(currentOutcome.fetchErrors ?? []), ...(resumed.fetchErrors ?? [])],
      };
    }
    return {
      ...currentOutcome,
      warnings: currentOutcome.warnings ?? warnings,
      fetchErrors: currentOutcome.fetchErrors ?? fetchErrors,
    };
  }

  return {
    ...outcome,
    warnings,
    fetchErrors,
  };
}

export async function pauseIngestionJob(jobId: number, actorUserId?: number | null) {
  const rows = await db
    .select()
    .from(ingestionJobs)
    .where(eq(ingestionJobs.id, jobId))
    .limit(1);
  const job = rows[0];
  if (!job) throw new Error('Job de ingestão não encontrado.');
  if (job.status === 'completed' || job.status === 'failed') {
    throw new Error(`Job #${jobId} já está finalizado (${job.status}).`);
  }

  const [updated] = await db
    .update(ingestionJobs)
    .set({
      status: 'paused',
      updatedAt: new Date(),
    })
    .where(eq(ingestionJobs.id, jobId))
    .returning();

  await db.insert(auditLogs).values({
    actorUserId: actorUserId ?? null,
    operation: 'PAUSE_INGESTION_JOB',
    targetEntity: 'ingestion_jobs',
    targetId: String(jobId),
    changeDetails: { previousStatus: job.status },
  });

  return updated;
}

export async function resumeIngestionJob(
  jobId: number,
  options?: {
    maxItemsPerExecution?: number;
    maxBatchSize?: number;
    autoDrainBatches?: boolean;
    provider?: CaixaPortalLotteryProvider;
    actorUserId?: number | null;
    actorUid?: string | null;
    ipAddress?: string | null;
  }
) {
  const rows = await db
    .select()
    .from(ingestionJobs)
    .where(eq(ingestionJobs.id, jobId))
    .limit(1);
  const job = rows[0];
  if (!job) throw new Error('Job de ingestão não encontrado.');
  if (job.status !== 'paused' && job.status !== 'pending') {
    throw new Error(`Job #${jobId} não está pausado ou pendente (status atual: ${job.status}).`);
  }

  const checkpoint = (job.checkpointState ?? {}) as {
    sourceAdapterKey?: 'tabular_file_import' | 'caixa_portal_api';
    mode?: 'single_contest' | 'range' | 'full_history' | 'incremental';
    requestedStartContest?: number | null;
    requestedEndContest?: number | null;
    nextContestNumber?: number | null;
    consultedStartContest?: number | null;
    batchSize?: number;
    missingContests?: number[];
    remainingContests?: Array<
      Omit<NormalizedContestInput, 'drawDate' | 'collectedAt'> & {
        drawDate: string | null;
        collectedAt: string;
      }
    >;
  };

  if (
    checkpoint.sourceAdapterKey === 'caixa_portal_api' &&
    checkpoint.nextContestNumber != null &&
    checkpoint.requestedEndContest != null
  ) {
    return executeCaixaSync({
      lotteryIdOrCode: job.lotteryTypeId,
      mode: 'range',
      startContest: checkpoint.nextContestNumber,
      endContest: checkpoint.requestedEndContest,
      requestedStartContestOriginal: checkpoint.requestedStartContest ?? checkpoint.nextContestNumber,
      requestedEndContestOriginal: checkpoint.requestedEndContest,
      requestedTotalItemsOriginal: job.totalItems,
      accumulatedConsultedStart: checkpoint.consultedStartContest ?? null,
      accumulatedMissingContests: checkpoint.missingContests ?? [],
      maxBatchSize: options?.maxBatchSize ?? checkpoint.batchSize ?? 100,
      autoDrainBatches: options?.autoDrainBatches,
      existingJobId: job.id,
      provider: options?.provider,
      actorUserId: options?.actorUserId,
      actorUid: options?.actorUid,
      ipAddress: options?.ipAddress,
    });
  }

  if (!checkpoint.remainingContests || checkpoint.remainingContests.length === 0) {
    const [completed] = await db
      .update(ingestionJobs)
      .set({ status: 'completed', finishedAt: new Date(), updatedAt: new Date(), checkpointState: null })
      .where(eq(ingestionJobs.id, jobId))
      .returning();
    return completed;
  }

  const hydrated: NormalizedContestInput[] = checkpoint.remainingContests.map((item) => ({
    ...item,
    drawDate: item.drawDate ? new Date(item.drawDate) : null,
    collectedAt: new Date(item.collectedAt),
  }));

  return ingestNormalizedContests({
    lotteryIdOrCode: job.lotteryTypeId,
    jobType: job.jobType as IngestBatchParams['jobType'],
    sourceAdapterKey: checkpoint.sourceAdapterKey ?? 'tabular_file_import',
    contests: hydrated,
    existingJobId: job.id,
    maxItemsPerExecution: options?.maxItemsPerExecution,
    actorUserId: options?.actorUserId,
    actorUid: options?.actorUid,
    ipAddress: options?.ipAddress,
  });
}

export async function resolveValidationIssue(params: {
  issueId: number;
  action: 'keep_existing' | 'rectify_with_incoming' | 'ignore';
  reason: string;
  actorUserId?: number | null;
  actorUid?: string | null;
  ipAddress?: string | null;
}) {
  const issueRows = await db
    .select()
    .from(dataValidationIssues)
    .where(eq(dataValidationIssues.id, params.issueId))
    .limit(1);
  const issue = issueRows[0];
  if (!issue) throw new Error('Ocorrência de validação não encontrada.');
  if (issue.status !== 'open') {
    throw new Error(`Ocorrência #${params.issueId} já foi resolvida (${issue.status}).`);
  }

  const lotRows = await db
    .select()
    .from(lotteryTypes)
    .where(eq(lotteryTypes.id, issue.lotteryTypeId))
    .limit(1);
  const lottery = lotRows[0];

  if (params.action === 'rectify_with_incoming') {
    if (!issue.contestId || !issue.incomingPayload) {
      throw new Error('Ocorrência não possui concurso vinculado ou payload oficial de entrada para retificação.');
    }
    const incoming = issue.incomingPayload as {
      drawDate?: string | null;
      numbers?: number[];
      prizeTiers?: NormalizedPrizeTierInput[];
      sourceUrl?: string | null;
      rawContentHash?: string | null;
    };
    if (!Array.isArray(incoming.numbers) || incoming.numbers.length === 0) {
      throw new Error('Payload de entrada não contém dezenas válidas para retificação.');
    }

    const drawDate = incoming.drawDate ? new Date(incoming.drawDate) : null;
    const ruleVersions = await db
      .select()
      .from(lotteryRuleVersions)
      .where(eq(lotteryRuleVersions.lotteryTypeId, issue.lotteryTypeId));

    const validation = validateNormalizedContestAgainstRules({
      lotteryCode: lottery.code,
      lotteryStatus: lottery.status,
      ruleVersions,
      contest: {
        contestNumber: issue.contestNumber!,
        drawDate,
        drawDateRaw: incoming.drawDate ?? null,
        numbers: incoming.numbers,
        prizeTiers: incoming.prizeTiers ?? [],
        sourceUrl: incoming.sourceUrl ?? null,
        collectedAt: new Date(),
        rawContentHash: incoming.rawContentHash ?? '',
      },
    });
    if (!validation.valid || !validation.ruleVersion) {
      throw new Error(validation.errors.map((e) => e.message).join(' | '));
    }

    await db.transaction(async (tx) => {
      const [existingContest] = await tx
        .select()
        .from(contests)
        .where(eq(contests.id, issue.contestId!))
        .limit(1);
      if (!existingContest) throw new Error('Concurso vinculado não encontrado.');

      const existingNums = await tx
        .select()
        .from(drawnNumbers)
        .where(eq(drawnNumbers.contestId, existingContest.id));
      const existingTiers = await tx
        .select()
        .from(prizeTiers)
        .where(eq(prizeTiers.contestId, existingContest.id));

      const nextRevisionNumber = existingContest.revisionCount + 1;
      const newHash = computeContestContentHash({
        lotteryCode: lottery.code,
        contestNumber: existingContest.contestNumber,
        drawDate,
        numbers: validation.sortedNumbers,
        prizeTiers: incoming.prizeTiers ?? [],
      });

      await tx.insert(contestRevisions).values({
        contestId: existingContest.id,
        revisionNumber: nextRevisionNumber,
        changeType: 'official_rectification',
        previousSnapshot: buildContestSnapshot({
          contestNumber: existingContest.contestNumber,
          drawDate: existingContest.drawDate,
          numbers: existingNums.map((n) => n.numberValue),
          prizeTiers: existingTiers.map((t) => ({
            tierName: t.tierName,
            tierOrder: t.tierOrder,
            winnersCount: t.winnersCount,
            prizeAmountCents: t.prizeAmountCents,
          })),
          sourceUrl: existingContest.sourceUrl,
          validationStatus: existingContest.validationStatus,
          rawContentHash: existingContest.rawContentHash ?? '',
        }),
        newSnapshot: buildContestSnapshot({
          contestNumber: existingContest.contestNumber,
          drawDate,
          numbers: validation.sortedNumbers,
          prizeTiers: incoming.prizeTiers ?? [],
          sourceUrl: incoming.sourceUrl ?? existingContest.sourceUrl,
          validationStatus: 'rectified',
          rawContentHash: newHash,
        }),
        reason: params.reason,
        sourceUrl: incoming.sourceUrl ?? existingContest.sourceUrl,
        rawContentHash: newHash,
        changedByUserId: params.actorUserId ?? null,
      });

      await tx.delete(drawnNumbers).where(eq(drawnNumbers.contestId, existingContest.id));
      await tx.insert(drawnNumbers).values(
        validation.sortedNumbers.map((val, idx) => ({
          contestId: existingContest.id,
          drawGroup: 1,
          isPositional: false,
          numberValue: val,
          drawOrder: idx + 1,
        }))
      );

      if (incoming.prizeTiers && incoming.prizeTiers.length > 0) {
        await tx.delete(prizeTiers).where(eq(prizeTiers.contestId, existingContest.id));
        await tx.insert(prizeTiers).values(
          incoming.prizeTiers.map((t) => ({
            contestId: existingContest.id,
            tierName: t.tierName,
            tierOrder: t.tierOrder,
            winnersCount: t.winnersCount,
            prizeAmountCents: t.prizeAmountCents,
          }))
        );
      }

      await tx
        .update(contests)
        .set({
          drawDate,
          ruleVersionId: validation.ruleVersion!.id,
          validationStatus: 'rectified',
          rawContentHash: newHash,
          sourceUrl: incoming.sourceUrl ?? existingContest.sourceUrl,
          revisionCount: nextRevisionNumber,
          updatedAt: new Date(),
        })
        .where(eq(contests.id, existingContest.id));

      await tx
        .update(dataValidationIssues)
        .set({
          status: 'resolved_rectified',
          resolutionNotes: params.reason,
          resolvedByUserId: params.actorUserId ?? null,
          resolvedAt: new Date(),
        })
        .where(eq(dataValidationIssues.id, issue.id));
    });

    await refreshLotteryDatasetVersion(issue.lotteryTypeId, lottery.code, params.actorUserId);
  } else {
    const newStatus = params.action === 'keep_existing' ? 'resolved_kept_existing' : 'ignored';
    await db
      .update(dataValidationIssues)
      .set({
        status: newStatus,
        resolutionNotes: params.reason,
        resolvedByUserId: params.actorUserId ?? null,
        resolvedAt: new Date(),
      })
      .where(eq(dataValidationIssues.id, issue.id));
  }

  await db.insert(auditLogs).values({
    actorUserId: params.actorUserId ?? null,
    actorUid: params.actorUid ?? null,
    operation: 'RESOLVE_VALIDATION_ISSUE',
    targetEntity: 'data_validation_issues',
    targetId: String(params.issueId),
    changeDetails: { action: params.action, reason: params.reason },
    ipAddress: params.ipAddress ?? null,
  });

  return { resolved: true, issueId: params.issueId, action: params.action };
}

export async function getDataCenterOverview() {
  await ensureInitialCatalogSeededOnce();
  const lotteries = await db.select().from(lotteryTypes).orderBy(asc(lotteryTypes.id));
  const sources = await db.select().from(dataSources).orderBy(asc(dataSources.id));

  const contestAgg = await db
    .select({
      lotteryTypeId: contests.lotteryTypeId,
      totalContests: sql<number>`count(*)::int`,
      firstContest: sql<number | null>`min(${contests.contestNumber})`,
      lastContest: sql<number | null>`max(${contests.contestNumber})`,
      lastDrawDate: sql<Date | null>`max(${contests.drawDate})`,
      lastImportedAt: sql<Date | null>`max(${contests.importedAt})`,
      validCount: sql<number>`count(*) filter (where ${contests.validationStatus} = 'valid')::int`,
      warningCount: sql<number>`count(*) filter (where ${contests.validationStatus} = 'warning')::int`,
      rectifiedCount: sql<number>`count(*) filter (where ${contests.validationStatus} = 'rectified')::int`,
      divergentCount: sql<number>`count(*) filter (where ${contests.validationStatus} = 'divergent')::int`,
      pendingValidationCount: sql<number>`count(*) filter (where ${contests.validationStatus} = 'pending_validation')::int`,
      rejectedCount: sql<number>`count(*) filter (where ${contests.validationStatus} in ('rejected', 'invalid'))::int`,
      eligibleContestsCount: sql<number>`count(*) filter (where ${contests.validationStatus} in ('valid', 'warning', 'rectified') and ${contests.ruleVersionId} is not null)::int`,
    })
    .from(contests)
    .groupBy(contests.lotteryTypeId);

  const aggMap = new Map(contestAgg.map((a) => [a.lotteryTypeId, a]));

  const latestDatasets = await db
    .select()
    .from(datasetVersions)
    .orderBy(desc(datasetVersions.versionNumber));
  const datasetMap = new Map<number, typeof latestDatasets[number]>();
  for (const ds of latestDatasets) {
    if (!datasetMap.has(ds.lotteryTypeId)) {
      datasetMap.set(ds.lotteryTypeId, ds);
    }
  }

  const openIssuesAgg = await db
    .select({
      lotteryTypeId: dataValidationIssues.lotteryTypeId,
      openCount: sql<number>`count(*)::int`,
      divergenceCount: sql<number>`count(*) filter (where ${dataValidationIssues.issueType} = 'source_divergence')::int`,
      gapCount: sql<number>`count(*) filter (where ${dataValidationIssues.issueType} = 'missing_contest_gap')::int`,
    })
    .from(dataValidationIssues)
    .where(eq(dataValidationIssues.status, 'open'))
    .groupBy(dataValidationIssues.lotteryTypeId);
  const issuesMap = new Map(openIssuesAgg.map((i) => [i.lotteryTypeId, i]));

  const modalitiesSummary = lotteries.map((lot) => {
    const agg = aggMap.get(lot.id);
    const ds = datasetMap.get(lot.id);
    const iss = issuesMap.get(lot.id);
    return {
      lotteryId: lot.id,
      code: lot.code,
      name: lot.name,
      status: lot.status,
      totalContests: agg?.totalContests ?? 0,
      eligibleContestsCount: agg?.eligibleContestsCount ?? 0,
      firstContestNumber: agg?.firstContest ?? null,
      lastContestNumber: agg?.lastContest ?? null,
      lastDrawDate: agg?.lastDrawDate ? new Date(agg.lastDrawDate).toISOString() : null,
      lastImportedAt: agg?.lastImportedAt ? new Date(agg.lastImportedAt).toISOString() : null,
      validCount: agg?.validCount ?? 0,
      warningCount: agg?.warningCount ?? 0,
      rectifiedCount: agg?.rectifiedCount ?? 0,
      divergentCount: agg?.divergentCount ?? 0,
      pendingValidationCount: agg?.pendingValidationCount ?? 0,
      rejectedCount: agg?.rejectedCount ?? 0,
      gapsCount: ds?.gapsCount ?? 0,
      missingContestsCount: ds?.missingContestsCount ?? 0,
      datasetVersionTag: ds?.versionTag ?? null,
      openIssuesCount: iss?.openCount ?? 0,
      openDivergencesCount: iss?.divergenceCount ?? 0,
    };
  });

  return {
    modalities: modalitiesSummary,
    sources,
  };
}

export async function getQualityReport(lotteryId?: number) {
  const issues = await db
    .select({
      id: dataValidationIssues.id,
      lotteryTypeId: dataValidationIssues.lotteryTypeId,
      lotteryName: lotteryTypes.name,
      lotteryCode: lotteryTypes.code,
      contestId: dataValidationIssues.contestId,
      contestNumber: dataValidationIssues.contestNumber,
      issueType: dataValidationIssues.issueType,
      severity: dataValidationIssues.severity,
      status: dataValidationIssues.status,
      description: dataValidationIssues.description,
      existingPayload: dataValidationIssues.existingPayload,
      incomingPayload: dataValidationIssues.incomingPayload,
      resolutionNotes: dataValidationIssues.resolutionNotes,
      resolvedAt: dataValidationIssues.resolvedAt,
      createdAt: dataValidationIssues.createdAt,
    })
    .from(dataValidationIssues)
    .innerJoin(lotteryTypes, eq(dataValidationIssues.lotteryTypeId, lotteryTypes.id))
    .where(lotteryId ? eq(dataValidationIssues.lotteryTypeId, lotteryId) : undefined)
    .orderBy(desc(dataValidationIssues.createdAt))
    .limit(100);

  return {
    total: issues.length,
    openCount: issues.filter((i) => i.status === 'open').length,
    items: issues,
  };
}

export async function listPendingValidationContests(lotteryId?: number) {
  const rows = await db
    .select({
      id: contests.id,
      lotteryTypeId: contests.lotteryTypeId,
      lotteryCode: lotteryTypes.code,
      lotteryName: lotteryTypes.name,
      contestNumber: contests.contestNumber,
      drawDate: contests.drawDate,
      status: contests.status,
      validationStatus: contests.validationStatus,
      ruleVersionId: contests.ruleVersionId,
      resultSourceId: contests.resultSourceId,
      sourceUrl: contests.sourceUrl,
      rawContentHash: contests.rawContentHash,
      createdAt: contests.createdAt,
    })
    .from(contests)
    .innerJoin(lotteryTypes, eq(contests.lotteryTypeId, lotteryTypes.id))
    .where(
      lotteryId
        ? and(eq(contests.lotteryTypeId, lotteryId), eq(contests.validationStatus, 'pending_validation'))
        : eq(contests.validationStatus, 'pending_validation')
    )
    .orderBy(asc(contests.contestNumber))
    .limit(100);

  const contestIds = rows.map((r) => r.id);
  const numsRows =
    contestIds.length > 0
      ? await db
          .select()
          .from(drawnNumbers)
          .where(inArray(drawnNumbers.contestId, contestIds))
          .orderBy(asc(drawnNumbers.drawOrder))
      : [];
  const tiersRows =
    contestIds.length > 0
      ? await db
          .select()
          .from(prizeTiers)
          .where(inArray(prizeTiers.contestId, contestIds))
          .orderBy(asc(prizeTiers.tierOrder))
      : [];

  return {
    total: rows.length,
    items: rows.map((r) => ({
      ...r,
      numbers: numsRows.filter((n) => n.contestId === r.id).map((n) => n.numberValue),
      prizeTiers: tiersRows.filter((t) => t.contestId === r.id),
    })),
  };
}

export async function reviewPendingContest(params: {
  contestId: number;
  action: 'approve_valid' | 'approve_warning' | 'reject';
  reason: string;
  actorUserId?: number | null;
  actorUid?: string | null;
  ipAddress?: string | null;
}) {
  const rows = await db
    .select()
    .from(contests)
    .where(eq(contests.id, params.contestId))
    .limit(1);
  const contestRow = rows[0];
  if (!contestRow) {
    throw new Error('Concurso não encontrado para revisão.');
  }
  if (contestRow.validationStatus !== 'pending_validation') {
    throw new Error(
      `Concurso #${contestRow.contestNumber} não está em pending_validation (estado atual: ${contestRow.validationStatus}).`
    );
  }

  const lotRows = await db
    .select()
    .from(lotteryTypes)
    .where(eq(lotteryTypes.id, contestRow.lotteryTypeId))
    .limit(1);
  const lottery = lotRows[0];
  if (!lottery) throw new Error('Modalidade vinculada ao concurso não encontrada.');

  const numsRows = await db
    .select()
    .from(drawnNumbers)
    .where(eq(drawnNumbers.contestId, contestRow.id))
    .orderBy(asc(drawnNumbers.drawOrder));
  const tiersRows = await db
    .select()
    .from(prizeTiers)
    .where(eq(prizeTiers.contestId, contestRow.id))
    .orderBy(asc(prizeTiers.tierOrder));

  const nums = numsRows.map((n) => n.numberValue);
  const normalizedTiers: NormalizedPrizeTierInput[] = tiersRows.map((t) => ({
    tierName: t.tierName,
    tierOrder: t.tierOrder,
    winnersCount: t.winnersCount,
    prizeAmountCents: t.prizeAmountCents,
  }));

  if (params.action === 'reject') {
    const nextRev = contestRow.revisionCount + 1;
    await db.transaction(async (tx) => {
      await tx.insert(contestRevisions).values({
        contestId: contestRow.id,
        revisionNumber: nextRev,
        changeType: 'metadata_verification',
        previousSnapshot: buildContestSnapshot({
          contestNumber: contestRow.contestNumber,
          drawDate: contestRow.drawDate,
          numbers: nums,
          prizeTiers: normalizedTiers,
          sourceUrl: contestRow.sourceUrl,
          validationStatus: contestRow.validationStatus,
          rawContentHash: contestRow.rawContentHash ?? '',
        }),
        newSnapshot: buildContestSnapshot({
          contestNumber: contestRow.contestNumber,
          drawDate: contestRow.drawDate,
          numbers: nums,
          prizeTiers: normalizedTiers,
          sourceUrl: contestRow.sourceUrl,
          validationStatus: 'rejected',
          rawContentHash: contestRow.rawContentHash ?? '',
        }),
        reason: params.reason,
        sourceUrl: contestRow.sourceUrl,
        rawContentHash: contestRow.rawContentHash,
        changedByUserId: params.actorUserId ?? null,
      });

      await tx
        .update(contests)
        .set({
          validationStatus: 'rejected',
          status: 'rejected',
          revisionCount: nextRev,
          updatedAt: new Date(),
        })
        .where(eq(contests.id, contestRow.id));
    });

    await refreshLotteryDatasetVersion(lottery.id, lottery.code, params.actorUserId);
    await db.insert(auditLogs).values({
      actorUserId: params.actorUserId ?? null,
      actorUid: params.actorUid ?? null,
      operation: 'REVIEW_PENDING_CONTEST',
      targetEntity: 'contests',
      targetId: String(contestRow.id),
      changeDetails: {
        contestNumber: contestRow.contestNumber,
        action: params.action,
        newStatus: 'rejected',
        reason: params.reason,
      },
      ipAddress: params.ipAddress ?? null,
    });

    return {
      contestId: contestRow.id,
      contestNumber: contestRow.contestNumber,
      validationStatus: 'rejected',
    };
  }

  // Aprovação exige fonte verificável e validação íntegra contra regra histórica vigente
  const hasVerifiableSource =
    contestRow.resultSourceId !== null ||
    (typeof contestRow.sourceUrl === 'string' && contestRow.sourceUrl.trim().length > 0);
  if (!hasVerifiableSource) {
    throw new Error(
      `Concurso #${contestRow.contestNumber} não pode ser promovido sem fonte verificável (resultSourceId ou sourceUrl ausente).`
    );
  }

  const ruleVersions = await db
    .select()
    .from(lotteryRuleVersions)
    .where(eq(lotteryRuleVersions.lotteryTypeId, lottery.id))
    .orderBy(desc(lotteryRuleVersions.versionNumber));

  const validation = validateNormalizedContestAgainstRules({
    lotteryCode: lottery.code,
    lotteryStatus: lottery.status,
    ruleVersions,
    contest: {
      contestNumber: contestRow.contestNumber,
      drawDate: contestRow.drawDate,
      drawDateRaw: contestRow.drawDate?.toISOString() ?? null,
      numbers: nums,
      prizeTiers: normalizedTiers,
      sourceUrl: contestRow.sourceUrl,
      collectedAt: contestRow.collectedAt ?? new Date(),
      rawContentHash: contestRow.rawContentHash ?? '',
    },
  });

  if (!validation.valid || !validation.ruleVersion) {
    throw new Error(
      `Concurso #${contestRow.contestNumber} falhou na verificação de integridade para promoção: ${validation.errors
        .map((e) => e.message)
        .join(' | ')}`
    );
  }

  if (params.action === 'approve_valid' && validation.warnings.length > 0) {
    throw new Error(
      `Concurso #${contestRow.contestNumber} possui ressalvas (${validation.warnings
        .map((w) => w.message)
        .join(' | ')}). Utilize "approve_warning" ou complete as faixas de premiação antes de aprovar como "valid".`
    );
  }

  const targetValidationStatus =
    params.action === 'approve_warning' ? 'warning' : validation.validationStatus;
  const nextRev = contestRow.revisionCount + 1;

  await db.transaction(async (tx) => {
    await tx.insert(contestRevisions).values({
      contestId: contestRow.id,
      revisionNumber: nextRev,
      changeType: 'metadata_verification',
      previousSnapshot: buildContestSnapshot({
        contestNumber: contestRow.contestNumber,
        drawDate: contestRow.drawDate,
        numbers: nums,
        prizeTiers: normalizedTiers,
        sourceUrl: contestRow.sourceUrl,
        validationStatus: contestRow.validationStatus,
        rawContentHash: contestRow.rawContentHash ?? '',
      }),
      newSnapshot: buildContestSnapshot({
        contestNumber: contestRow.contestNumber,
        drawDate: contestRow.drawDate,
        numbers: validation.sortedNumbers,
        prizeTiers: normalizedTiers,
        sourceUrl: contestRow.sourceUrl,
        validationStatus: targetValidationStatus,
        rawContentHash: validation.canonicalHash,
      }),
      reason: params.reason,
      sourceUrl: contestRow.sourceUrl,
      rawContentHash: validation.canonicalHash,
      changedByUserId: params.actorUserId ?? null,
    });

    await tx
      .update(contests)
      .set({
        ruleVersionId: validation.ruleVersion!.id,
        status: 'verified',
        validationStatus: targetValidationStatus,
        rawContentHash: validation.canonicalHash,
        revisionCount: nextRev,
        updatedAt: new Date(),
      })
      .where(eq(contests.id, contestRow.id));

    if (!validation.ruleVersion!.isLocked) {
      await tx
        .update(lotteryRuleVersions)
        .set({ isLocked: true })
        .where(eq(lotteryRuleVersions.id, validation.ruleVersion!.id));
    }
  });

  await refreshLotteryDatasetVersion(lottery.id, lottery.code, params.actorUserId);

  await db.insert(auditLogs).values({
    actorUserId: params.actorUserId ?? null,
    actorUid: params.actorUid ?? null,
    operation: 'REVIEW_PENDING_CONTEST',
    targetEntity: 'contests',
    targetId: String(contestRow.id),
    changeDetails: {
      contestNumber: contestRow.contestNumber,
      action: params.action,
      newStatus: targetValidationStatus,
      ruleVersionId: validation.ruleVersion.id,
      reason: params.reason,
    },
    ipAddress: params.ipAddress ?? null,
  });

  return {
    contestId: contestRow.id,
    contestNumber: contestRow.contestNumber,
    validationStatus: targetValidationStatus,
    ruleVersionId: validation.ruleVersion.id,
  };
}

export async function listIngestionJobs(lotteryId?: number) {
  const jobs = await db
    .select({
      id: ingestionJobs.id,
      lotteryTypeId: ingestionJobs.lotteryTypeId,
      lotteryName: lotteryTypes.name,
      lotteryCode: lotteryTypes.code,
      jobType: ingestionJobs.jobType,
      sourceName: ingestionJobs.sourceName,
      adapterKey: ingestionJobs.adapterKey,
      adapterVersion: ingestionJobs.adapterVersion,
      status: ingestionJobs.status,
      totalItems: ingestionJobs.totalItems,
      processedItems: ingestionJobs.processedItems,
      insertedItems: ingestionJobs.insertedItems,
      skippedDuplicates: ingestionJobs.skippedDuplicates,
      warningItems: ingestionJobs.warningItems,
      errorItems: ingestionJobs.errorItems,
      checkpointState: ingestionJobs.checkpointState,
      summary: ingestionJobs.summary,
      errorMessage: ingestionJobs.errorMessage,
      startedAt: ingestionJobs.startedAt,
      finishedAt: ingestionJobs.finishedAt,
    })
    .from(ingestionJobs)
    .innerJoin(lotteryTypes, eq(ingestionJobs.lotteryTypeId, lotteryTypes.id))
    .where(lotteryId ? eq(ingestionJobs.lotteryTypeId, lotteryId) : undefined)
    .orderBy(desc(ingestionJobs.startedAt))
    .limit(50);

  return {
    total: jobs.length,
    items: jobs,
  };
}

export async function listContestRevisions(contestId?: number) {
  const rows = await db
    .select({
      id: contestRevisions.id,
      contestId: contestRevisions.contestId,
      contestNumber: contests.contestNumber,
      lotteryCode: lotteryTypes.code,
      lotteryName: lotteryTypes.name,
      revisionNumber: contestRevisions.revisionNumber,
      changeType: contestRevisions.changeType,
      previousSnapshot: contestRevisions.previousSnapshot,
      newSnapshot: contestRevisions.newSnapshot,
      reason: contestRevisions.reason,
      sourceUrl: contestRevisions.sourceUrl,
      rawContentHash: contestRevisions.rawContentHash,
      createdAt: contestRevisions.createdAt,
    })
    .from(contestRevisions)
    .innerJoin(contests, eq(contestRevisions.contestId, contests.id))
    .innerJoin(lotteryTypes, eq(contests.lotteryTypeId, lotteryTypes.id))
    .where(contestId ? eq(contestRevisions.contestId, contestId) : undefined)
    .orderBy(desc(contestRevisions.createdAt))
    .limit(50);

  return {
    total: rows.length,
    items: rows,
  };
}

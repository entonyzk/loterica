import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import {
  DatabaseNotConfiguredError,
  db,
  hasDatabaseCredentials,
  isDatabaseUnavailableError,
} from '../../../src/db/index.ts';
import {
  contests,
  dataSources,
  drawnNumbers,
  lotteryTypes,
  prizeTiers,
} from '../../../src/db/schema.ts';
import { requireAuth } from '../../middleware/auth.ts';
import { validateQuery } from '../../middleware/validate.ts';

export const contestsRouter = Router();
contestsRouter.use(requireAuth);

const listContestsSchema = z.object({
  lotteryId: z.coerce.number().int().positive().optional(),
  contestNumber: z.coerce.number().int().positive().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

contestsRouter.get('/', validateQuery(listContestsSchema), async (req, res) => {
  try {
    const query = (req as unknown as { validatedQuery: z.infer<typeof listContestsSchema> })
      .validatedQuery;

    const conditions = [];
    if (query.lotteryId) {
      conditions.push(eq(contests.lotteryTypeId, query.lotteryId));
    }
    if (query.contestNumber) {
      conditions.push(eq(contests.contestNumber, query.contestNumber));
    }

    const whereClause = conditions.length ? and(...conditions) : undefined;
    const offset = (query.page - 1) * query.limit;

    const countRows = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(contests)
      .where(whereClause);
    const totalCount = countRows[0]?.total ?? 0;

    const rows = await db
      .select({
        id: contests.id,
        lotteryTypeId: contests.lotteryTypeId,
        lotteryName: lotteryTypes.name,
        lotteryCode: lotteryTypes.code,
        contestNumber: contests.contestNumber,
        drawDate: contests.drawDate,
        status: contests.status,
        validationStatus: contests.validationStatus,
        sourceUrl: contests.sourceUrl,
        rawContentHash: contests.rawContentHash,
        collectedAt: contests.collectedAt,
        importedAt: contests.importedAt,
        revisionCount: contests.revisionCount,
        sourceName: dataSources.name,
        updatedAt: contests.updatedAt,
      })
      .from(contests)
      .innerJoin(lotteryTypes, eq(contests.lotteryTypeId, lotteryTypes.id))
      .leftJoin(dataSources, eq(contests.resultSourceId, dataSources.id))
      .where(whereClause)
      .orderBy(desc(contests.contestNumber))
      .limit(query.limit)
      .offset(offset);

    const contestIds = rows.map((r) => r.id);
    const numsRows =
      contestIds.length > 0
        ? await db
            .select()
            .from(drawnNumbers)
            .where(inArray(drawnNumbers.contestId, contestIds))
        : [];
    const numsMap = new Map<number, number[]>();
    for (const nr of numsRows) {
      const arr = numsMap.get(nr.contestId) ?? [];
      arr.push(nr.numberValue);
      numsMap.set(nr.contestId, arr);
    }

    const enriched = rows.map((r) => ({
      ...r,
      numbers: (numsMap.get(r.id) ?? []).sort((a, b) => a - b),
    }));

    const allMatchingStatuses = await db
      .select({
        validationStatus: contests.validationStatus,
        ruleVersionId: contests.ruleVersionId,
      })
      .from(contests)
      .where(whereClause);

    const statusBreakdown = {
      totalStored: allMatchingStatuses.length,
      validCount: allMatchingStatuses.filter((r) => r.validationStatus === 'valid').length,
      warningCount: allMatchingStatuses.filter((r) => r.validationStatus === 'warning').length,
      rectifiedCount: allMatchingStatuses.filter((r) => r.validationStatus === 'rectified').length,
      divergentCount: allMatchingStatuses.filter((r) => r.validationStatus === 'divergent').length,
      pendingValidationCount: allMatchingStatuses.filter(
        (r) => r.validationStatus === 'pending_validation'
      ).length,
      rejectedCount: allMatchingStatuses.filter(
        (r) => r.validationStatus === 'rejected' || r.validationStatus === 'invalid'
      ).length,
      eligibleCount: allMatchingStatuses.filter(
        (r) =>
          (r.validationStatus === 'valid' ||
            r.validationStatus === 'warning' ||
            r.validationStatus === 'rectified') &&
          r.ruleVersionId !== null
      ).length,
    };

    return res.json({
      hasVerifiedSourceData: statusBreakdown.eligibleCount > 0,
      statusBreakdown,
      notice:
        statusBreakdown.eligibleCount === 0
          ? statusBreakdown.totalStored > 0
            ? `Existem ${statusBreakdown.totalStored} concurso(s) armazenados aguardando validação/revisão ou marcados como divergentes/rejeitados. Nenhum concurso aprovado elegível até o momento.`
            : 'Nenhum concurso oficial ingerido até o momento. Utilize a Central de Dados (Admin) para importar arquivos CSV/XLSX ou sincronizar fontes oficiais.'
          : null,
      total: totalCount,
      page: query.page,
      limit: query.limit,
      totalPages: Math.max(1, Math.ceil(totalCount / query.limit)),
      items: enriched,
    });
  } catch (error) {
    if (error instanceof DatabaseNotConfiguredError || !hasDatabaseCredentials()) {
      return res.status(503).json({
        error: 'DATABASE_NOT_CONFIGURED',
        message: 'Banco de dados PostgreSQL não configurado neste ambiente.',
      });
    }
    if (isDatabaseUnavailableError(error)) {
      return res.status(503).json({
        error: 'DATABASE_UNAVAILABLE',
        message: 'Banco de dados PostgreSQL temporariamente indisponível.',
      });
    }
    console.error('Failed to list contests:', error);
    return res.status(500).json({
      error: 'DATABASE_ERROR',
      message: 'Não foi possível consultar concursos no momento.',
    });
  }
});

contestsRouter.get('/:id', async (req, res) => {
  try {
    const contestId = Number(req.params.id);
    if (!Number.isInteger(contestId) || contestId <= 0) {
      return res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: 'Identificador de concurso inválido.',
      });
    }

    const rows = await db
      .select({
        contest: contests,
        lotteryName: lotteryTypes.name,
        lotteryCode: lotteryTypes.code,
        sourceName: dataSources.name,
        sourceType: dataSources.sourceType,
      })
      .from(contests)
      .innerJoin(lotteryTypes, eq(contests.lotteryTypeId, lotteryTypes.id))
      .leftJoin(dataSources, eq(contests.resultSourceId, dataSources.id))
      .where(eq(contests.id, contestId))
      .limit(1);
    const row = rows[0];
    if (!row) {
      return res.status(404).json({
        error: 'NOT_FOUND',
        message: 'Concurso não encontrado.',
      });
    }

    const numbers = await db
      .select()
      .from(drawnNumbers)
      .where(eq(drawnNumbers.contestId, row.contest.id));

    const tiers = await db
      .select()
      .from(prizeTiers)
      .where(eq(prizeTiers.contestId, row.contest.id));

    return res.json({
      ...row.contest,
      lotteryName: row.lotteryName,
      lotteryCode: row.lotteryCode,
      sourceName: row.sourceName,
      sourceType: row.sourceType,
      drawnNumbers: numbers.sort((a, b) => (a.drawOrder ?? a.numberValue) - (b.drawOrder ?? b.numberValue)),
      prizeTiers: tiers.sort((a, b) => a.tierOrder - b.tierOrder),
    });
  } catch (error) {
    if (error instanceof DatabaseNotConfiguredError || !hasDatabaseCredentials()) {
      return res.status(503).json({
        error: 'DATABASE_NOT_CONFIGURED',
        message: 'Banco de dados PostgreSQL não configurado neste ambiente.',
      });
    }
    if (isDatabaseUnavailableError(error)) {
      return res.status(503).json({
        error: 'DATABASE_UNAVAILABLE',
        message: 'Banco de dados PostgreSQL temporariamente indisponível.',
      });
    }
    console.error('Failed to fetch contest details:', error);
    return res.status(500).json({
      error: 'DATABASE_ERROR',
      message: 'Não foi possível recuperar os detalhes do concurso.',
    });
  }
});

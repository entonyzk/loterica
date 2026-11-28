import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole, type AuthRequest } from '../../middleware/auth.ts';
import { validateBody, validateQuery } from '../../middleware/validate.ts';
import { CaixaPortalError } from './providers/caixa-portal-provider.ts';
import {
  executeCaixaSync,
  executeTabularImport,
  getDataCenterOverview,
  getQualityReport,
  listContestRevisions,
  listIngestionJobs,
  listPendingValidationContests,
  pauseIngestionJob,
  previewTabularImport,
  resolveValidationIssue,
  resumeIngestionJob,
  reviewPendingContest,
} from './service.ts';

export const adminIngestionRouter = Router();

adminIngestionRouter.use(requireAuth, requireRole(['admin', 'super_admin']));

const columnMappingSchema = z
  .object({
    contestNumberColumn: z.string().min(1).max(120).optional(),
    drawDateColumn: z.string().min(1).max(120).optional(),
    numberColumns: z.array(z.string().min(1).max(120)).max(50).optional(),
    numbersCombinedColumn: z.string().min(1).max(120).optional(),
    tierColumns: z
      .array(
        z.object({
          tierName: z.string().min(1).max(80),
          tierOrder: z.number().int().min(1).max(20),
          winnersColumn: z.string().min(1).max(120).optional(),
          prizeAmountColumn: z.string().min(1).max(120).optional(),
        })
      )
      .max(20)
      .optional(),
  })
  .optional();

const previewSchema = z.object({
  lotteryId: z.union([z.number().int().positive(), z.string().min(2).max(64)]),
  format: z.enum(['csv', 'xlsx']),
  csvText: z.string().max(7_000_000).optional(),
  xlsxBase64: z.string().max(7_500_000).optional(),
  delimiter: z.string().length(1).optional(),
  sheetName: z.string().max(120).optional(),
  columnMapping: columnMappingSchema,
});

const importSchema = previewSchema.extend({
  fileName: z.string().max(160).optional(),
  maxItemsPerExecution: z.number().int().min(1).max(25_000).optional(),
});

const syncSchema = z.object({
  lotteryId: z.union([z.number().int().positive(), z.string().min(2).max(64)]),
  mode: z.enum(['single_contest', 'range', 'full_history', 'incremental']),
  contestNumber: z.number().int().positive().optional(),
  startContest: z.number().int().positive().optional(),
  endContest: z.number().int().positive().optional(),
  maxBatchSize: z.number().int().min(1).max(500).optional(),
  skipExisting: z.boolean().optional(),
  autoDrainBatches: z.boolean().optional(),
});

const filterLotteryQuerySchema = z.object({
  lotteryId: z.coerce.number().int().positive().optional(),
  contestId: z.coerce.number().int().positive().optional(),
});

const resolveIssueSchema = z.object({
  action: z.enum(['keep_existing', 'rectify_with_incoming', 'ignore']),
  reason: z.string().trim().min(5).max(500),
});

const reviewPendingSchema = z.object({
  action: z.enum(['approve_valid', 'approve_warning', 'reject']),
  reason: z.string().trim().min(5).max(500),
});

const resumeSchema = z.object({
  maxItemsPerExecution: z.number().int().min(1).max(25_000).optional(),
  maxBatchSize: z.number().int().min(1).max(500).optional(),
  autoDrainBatches: z.boolean().optional(),
});

adminIngestionRouter.get('/overview', async (_req: AuthRequest, res) => {
  try {
    const overview = await getDataCenterOverview();
    return res.json(overview);
  } catch (error) {
    console.error('Failed to load Data Center overview:', error);
    return res.status(500).json({
      error: 'DATABASE_ERROR',
      message: 'Erro ao carregar visão consolidada da Central de Dados.',
    });
  }
});

adminIngestionRouter.get(
  '/jobs',
  validateQuery(filterLotteryQuerySchema),
  async (req: AuthRequest, res) => {
    try {
      const q = (req as unknown as { validatedQuery: z.infer<typeof filterLotteryQuerySchema> })
        .validatedQuery;
      const result = await listIngestionJobs(q.lotteryId);
      return res.json(result);
    } catch (error) {
      console.error('Failed to list ingestion jobs:', error);
      return res.status(500).json({
        error: 'DATABASE_ERROR',
        message: 'Erro ao consultar histórico de jobs de ingestão.',
      });
    }
  }
);

adminIngestionRouter.get(
  '/quality',
  validateQuery(filterLotteryQuerySchema),
  async (req: AuthRequest, res) => {
    try {
      const q = (req as unknown as { validatedQuery: z.infer<typeof filterLotteryQuerySchema> })
        .validatedQuery;
      const report = await getQualityReport(q.lotteryId);
      return res.json(report);
    } catch (error) {
      console.error('Failed to load data quality report:', error);
      return res.status(500).json({
        error: 'DATABASE_ERROR',
        message: 'Erro ao consultar relatório de integridade e divergências.',
      });
    }
  }
);

adminIngestionRouter.get(
  '/revisions',
  validateQuery(filterLotteryQuerySchema),
  async (req: AuthRequest, res) => {
    try {
      const q = (req as unknown as { validatedQuery: z.infer<typeof filterLotteryQuerySchema> })
        .validatedQuery;
      const revisions = await listContestRevisions(q.contestId);
      return res.json(revisions);
    } catch (error) {
      console.error('Failed to load contest revisions:', error);
      return res.status(500).json({
        error: 'DATABASE_ERROR',
        message: 'Erro ao consultar histórico de revisões de concursos.',
      });
    }
  }
);

adminIngestionRouter.get(
  '/pending',
  validateQuery(filterLotteryQuerySchema),
  async (req: AuthRequest, res) => {
    try {
      const q = (req as unknown as { validatedQuery: z.infer<typeof filterLotteryQuerySchema> })
        .validatedQuery;
      const pending = await listPendingValidationContests(q.lotteryId);
      return res.json(pending);
    } catch (error) {
      console.error('Failed to load pending validation contests:', error);
      return res.status(500).json({
        error: 'DATABASE_ERROR',
        message: 'Erro ao consultar concursos pendentes de validação.',
      });
    }
  }
);

adminIngestionRouter.post('/preview', validateBody(previewSchema), async (req: AuthRequest, res) => {
  try {
    const body = req.body as z.infer<typeof previewSchema>;
    const preview = await previewTabularImport(body.lotteryId, {
      format: body.format,
      csvText: body.csvText,
      xlsxBase64: body.xlsxBase64,
      delimiter: body.delimiter,
      sheetName: body.sheetName,
      columnMapping: body.columnMapping,
    });
    return res.json(preview);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Falha ao pré-visualizar arquivo.';
    return res.status(400).json({
      error: 'IMPORT_PREVIEW_ERROR',
      message: msg,
    });
  }
});

adminIngestionRouter.post('/import', validateBody(importSchema), async (req: AuthRequest, res) => {
  try {
    const body = req.body as z.infer<typeof importSchema>;
    const outcome = await executeTabularImport({
      lotteryIdOrCode: body.lotteryId,
      tabular: {
        format: body.format,
        csvText: body.csvText,
        xlsxBase64: body.xlsxBase64,
        delimiter: body.delimiter,
        sheetName: body.sheetName,
        columnMapping: body.columnMapping,
        fileName: body.fileName,
      },
      actorUserId: req.dbUser?.id ?? null,
      actorUid: req.dbUser?.uid ?? null,
      ipAddress: req.ip ?? null,
      maxItemsPerExecution: body.maxItemsPerExecution,
    });
    return res.json(outcome);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Erro ao executar importação histórica.';
    const status = msg.includes('awaiting_rules') ? 409 : msg.includes('não encontrada') ? 404 : 400;
    return res.status(status).json({
      error: status === 409 ? 'MODALITY_AWAITING_CONFIGURATION' : 'INGESTION_IMPORT_ERROR',
      message: msg,
    });
  }
});

adminIngestionRouter.post('/sync', validateBody(syncSchema), async (req: AuthRequest, res) => {
  try {
    const body = req.body as z.infer<typeof syncSchema>;
    const outcome = await executeCaixaSync({
      lotteryIdOrCode: body.lotteryId,
      mode: body.mode,
      contestNumber: body.contestNumber,
      startContest: body.startContest,
      endContest: body.endContest,
      maxBatchSize: body.maxBatchSize,
      skipExisting: body.skipExisting,
      autoDrainBatches: body.autoDrainBatches,
      actorUserId: req.dbUser?.id ?? null,
      actorUid: req.dbUser?.uid ?? null,
      ipAddress: req.ip ?? null,
    });
    return res.json(outcome);
  } catch (error) {
    if (error instanceof CaixaPortalError) {
      const httpStatus = error.code === 'RATE_LIMITED' ? 429 : error.code === 'TIMEOUT' ? 504 : 502;
      return res.status(httpStatus).json({
        error: `CAIXA_SOURCE_${error.code}`,
        message: error.message,
      });
    }
    const msg = error instanceof Error ? error.message : 'Erro ao sincronizar fonte oficial CAIXA.';
    const status = msg.includes('awaiting_rules') ? 409 : 400;
    return res.status(status).json({
      error: status === 409 ? 'MODALITY_AWAITING_CONFIGURATION' : 'SYNC_ERROR',
      message: msg,
    });
  }
});

adminIngestionRouter.post('/jobs/:id/pause', async (req: AuthRequest, res) => {
  try {
    const jobId = Number(req.params.id);
    if (!Number.isInteger(jobId) || jobId <= 0) {
      return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'ID de job inválido.' });
    }
    const updated = await pauseIngestionJob(jobId, req.dbUser?.id ?? null);
    return res.json({ job: updated });
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Erro ao pausar job.';
    return res.status(400).json({ error: 'JOB_PAUSE_ERROR', message: msg });
  }
});

adminIngestionRouter.post(
  '/jobs/:id/resume',
  validateBody(resumeSchema),
  async (req: AuthRequest, res) => {
    try {
      const jobId = Number(req.params.id);
      if (!Number.isInteger(jobId) || jobId <= 0) {
        return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'ID de job inválido.' });
      }
      const body = req.body as z.infer<typeof resumeSchema>;
      const outcome = await resumeIngestionJob(jobId, {
        maxItemsPerExecution: body.maxItemsPerExecution,
        maxBatchSize: body.maxBatchSize,
        autoDrainBatches: body.autoDrainBatches,
        actorUserId: req.dbUser?.id ?? null,
        actorUid: req.dbUser?.uid ?? null,
        ipAddress: req.ip ?? null,
      });
      return res.json(outcome);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Erro ao retomar job.';
      return res.status(400).json({ error: 'JOB_RESUME_ERROR', message: msg });
    }
  }
);

adminIngestionRouter.post(
  '/issues/:id/resolve',
  validateBody(resolveIssueSchema),
  async (req: AuthRequest, res) => {
    try {
      const issueId = Number(req.params.id);
      if (!Number.isInteger(issueId) || issueId <= 0) {
        return res
          .status(400)
          .json({ error: 'VALIDATION_ERROR', message: 'ID da ocorrência inválido.' });
      }
      const body = req.body as z.infer<typeof resolveIssueSchema>;
      const result = await resolveValidationIssue({
        issueId,
        action: body.action,
        reason: body.reason,
        actorUserId: req.dbUser?.id ?? null,
        actorUid: req.dbUser?.uid ?? null,
        ipAddress: req.ip ?? null,
      });
      return res.json(result);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Erro ao resolver ocorrência.';
      return res.status(400).json({ error: 'ISSUE_RESOLUTION_ERROR', message: msg });
    }
  }
);

adminIngestionRouter.post(
  '/contests/:id/review-pending',
  validateBody(reviewPendingSchema),
  async (req: AuthRequest, res) => {
    try {
      const contestId = Number(req.params.id);
      if (!Number.isInteger(contestId) || contestId <= 0) {
        return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'ID do concurso inválido.' });
      }
      const body = req.body as z.infer<typeof reviewPendingSchema>;
      const result = await reviewPendingContest({
        contestId,
        action: body.action,
        reason: body.reason,
        actorUserId: req.dbUser?.id ?? null,
        actorUid: req.dbUser?.uid ?? null,
        ipAddress: req.ip ?? null,
      });
      return res.json(result);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Erro ao revisar concurso pendente.';
      return res.status(400).json({ error: 'PENDING_REVIEW_ERROR', message: msg });
    }
  }
);

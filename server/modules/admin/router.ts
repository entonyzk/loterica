import { asc, desc } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../../src/db/index.ts';
import { auditLogs, dataSources } from '../../../src/db/schema.ts';
import { ensureInitialCatalogSeeded } from '../../../src/db/seed-catalog.ts';
import { requireAuth, requireRole, type AuthRequest } from '../../middleware/auth.ts';
import { validateBody } from '../../middleware/validate.ts';
import {
  listRetentionJobRuns,
  runRetentionJob,
} from '../simulation-persistence/retention-job.ts';
import {
  SIMULATION_RETENTION_BATCH_SIZE,
  SIMULATION_RETENTION_DAYS,
  SIMULATION_SOFT_DELETE_QUARANTINE_DAYS,
} from '../simulation-persistence/retention-policy.ts';

const retentionRunBodySchema = z
  .object({
    jobType: z
      .enum(['soft_delete_expired', 'purge_quarantined', 'ephemeral_state_cleanup', 'full_cycle'])
      .default('full_cycle'),
    batchSize: z.number().int().min(1).max(SIMULATION_RETENTION_BATCH_SIZE).optional(),
    maxBatches: z.number().int().min(1).max(1000).optional(),
  })
  .strict();

export const adminRouter = Router();

adminRouter.use(requireAuth, requireRole(['admin', 'super_admin']));

adminRouter.get('/data-sources', async (req: AuthRequest, res) => {
  try {
    await ensureInitialCatalogSeeded();
    const sources = await db.select().from(dataSources).orderBy(asc(dataSources.id));

    await db.insert(auditLogs).values({
      actorUserId: req.dbUser?.id ?? null,
      actorUid: req.dbUser?.uid ?? null,
      operation: 'READ_DATA_SOURCES',
      targetEntity: 'data_sources',
      changeDetails: { count: sources.length },
      ipAddress: req.ip ?? null,
    });

    return res.json({
      total: sources.length,
      items: sources,
    });
  } catch (error) {
    console.error('Failed to fetch admin data sources:', error);
    return res.status(500).json({
      error: 'DATABASE_ERROR',
      message: 'Erro ao consultar fontes de dados oficiais.',
    });
  }
});

adminRouter.get('/audit-logs', async (_req: AuthRequest, res) => {
  try {
    const logs = await db
      .select()
      .from(auditLogs)
      .orderBy(desc(auditLogs.createdAt))
      .limit(50);

    return res.json({
      total: logs.length,
      items: logs,
    });
  } catch (error) {
    console.error('Failed to fetch audit logs:', error);
    return res.status(500).json({
      error: 'DATABASE_ERROR',
      message: 'Erro ao consultar logs de auditoria.',
    });
  }
});

/**
 * POST /api/admin/retention/run
 * Dispara execução manual segura da política de retenção fixa no servidor (365d + 30d quarentena).
 * Prazos de retenção NÃO são configuráveis pelo cliente (.strict() rejeita campos extras).
 */
adminRouter.post(
  '/retention/run',
  validateBody(retentionRunBodySchema),
  async (req: AuthRequest, res) => {
    try {
      const body = req.body as z.infer<typeof retentionRunBodySchema>;
      const result = await runRetentionJob({
        jobType: body.jobType,
        batchSize: body.batchSize,
        maxBatches: body.maxBatches,
        triggeredBy: 'admin_api',
        actorUserId: req.dbUser?.id ?? null,
        actorUid: req.dbUser?.uid ?? null,
        ipAddress: req.ip ?? null,
      });

      if (result.status === 'skipped_already_running') {
        return res.status(409).json({
          error: 'RETENTION_JOB_ALREADY_RUNNING',
          message: 'Já existe uma execução de retenção em andamento. Tente novamente após sua conclusão.',
          result,
        });
      }

      if (result.status === 'failed') {
        return res.status(500).json({
          error: 'RETENTION_JOB_FAILED',
          message: 'A execução de retenção foi interrompida por erro operacional.',
          result,
        });
      }

      return res.json({ result });
    } catch (error) {
      console.error('Failed to execute retention job:', error);
      return res.status(500).json({
        error: 'RETENTION_JOB_ERROR',
        message: 'Erro inesperado ao disparar job de retenção.',
      });
    }
  }
);

/**
 * GET /api/admin/retention/runs
 * Lista histórico operacional das execuções de retenção sem dados sensíveis.
 */
adminRouter.get('/retention/runs', async (req: AuthRequest, res) => {
  try {
    const rawLimit = Number(req.query.limit ?? 20);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.floor(rawLimit))) : 20;
    const items = await listRetentionJobRuns(limit);
    return res.json({
      policy: {
        retentionDays: SIMULATION_RETENTION_DAYS,
        quarantineDays: SIMULATION_SOFT_DELETE_QUARANTINE_DAYS,
        maxBatchSize: SIMULATION_RETENTION_BATCH_SIZE,
      },
      total: items.length,
      items,
    });
  } catch (error) {
    console.error('Failed to fetch retention job runs:', error);
    return res.status(500).json({
      error: 'DATABASE_ERROR',
      message: 'Erro ao consultar histórico de execuções de retenção.',
    });
  }
});

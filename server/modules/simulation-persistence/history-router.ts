import { Router, type Response } from 'express';
import rateLimit, { ipKeyGenerator, type Store } from 'express-rate-limit';
import {
  DatabaseNotConfiguredError,
  isDatabaseUnavailableError,
} from '../../../src/db/index.ts';
import { buildRateLimitStore } from '../../config/security.ts';
import { type AuthRequest, requireAuth } from '../../middleware/auth.ts';
import { validateBody, validateQuery } from '../../middleware/validate.ts';
import {
  type CompareSimulationHistoryInput,
  type ListSimulationHistoryQuery,
  type SaveSimulationHistoryInput,
  type UpdateSimulationHistoryInput,
  SimulationHistoryError,
  compareHistoricalSimulations,
  compareSimulationHistorySchema,
  getSimulationHistoryDetail,
  listSimulationHistory,
  listSimulationHistoryQuerySchema,
  publicIdParamSchema,
  resolveDefaultReceiptStore,
  saveSimulationHistorySchema,
  saveSimulationToHistory,
  softDeleteSimulation,
  updateSimulationHistorySchema,
  updateSimulationMetadata,
} from './history-service.ts';
import type { SimulationReceiptStoreLike } from './pg-receipt-store.ts';

function resolveHistoryRateLimitKey(req: AuthRequest): string {
  if (req.dbUser?.uid) {
    return `uid:${req.dbUser.uid}`;
  }
  return ipKeyGenerator(req.ip ?? '127.0.0.1');
}

export function buildSimulationHistoryRateLimiter(options?: {
  store?: Store;
}) {
  const windowMs = 5 * 60 * 1000;
  return rateLimit({
    windowMs,
    max: 120,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    passOnStoreError: false,
    store: options?.store ?? buildRateLimitStore('sim-history:', windowMs),
    keyGenerator: resolveHistoryRateLimitKey,
    message: {
      error: 'RATE_LIMIT_EXCEEDED',
      message: 'Limite de requisições ao histórico de simulações atingido. Aguarde antes de tentar novamente.',
    },
  });
}

function handleHistoryError(error: unknown, res: Response, routeLabel: string) {
  if (error instanceof SimulationHistoryError) {
    return res.status(error.statusCode).json({
      error: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    });
  }

  if (error instanceof DatabaseNotConfiguredError) {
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

  console.error(`[simulation-history-router] Unexpected error in ${routeLabel}:`, error);
  return res.status(500).json({
    error: 'INTERNAL_SERVER_ERROR',
    message: 'Não foi possível concluir a operação no histórico de simulações.',
  });
}

function validatePublicIdOrRespond(rawId: unknown, res: Response): string | null {
  const parsed = publicIdParamSchema.safeParse(rawId);
  if (!parsed.success) {
    res.status(400).json({
      error: 'INVALID_PUBLIC_ID',
      message: 'Identificador público da simulação inválido (esperado UUID).',
    });
    return null;
  }
  return parsed.data;
}

export function createSimulationHistoryRouter(
  receiptStore: SimulationReceiptStoreLike = resolveDefaultReceiptStore()
) {
  const router = Router();
  const historyLimiter = buildSimulationHistoryRateLimiter();

  // Todas as rotas de histórico exigem autenticação Firebase e isolamento por req.dbUser.
  router.use(requireAuth, historyLimiter);

  /**
   * POST /api/simulations/history
   * Salva de forma atômica uma simulação concluída + resultado imutável a partir do recibo efêmero.
   */
  router.post(
    '/',
    validateBody(saveSimulationHistorySchema),
    async (req: AuthRequest, res: Response) => {
      const dbUser = req.dbUser;
      if (!dbUser) {
        return res.status(401).json({
          error: 'UNAUTHORIZED',
          message: 'Autenticação obrigatória para salvar simulações.',
        });
      }

      try {
        const input = req.body as SaveSimulationHistoryInput;
        const saved = await saveSimulationToHistory(
          { id: dbUser.id, uid: dbUser.uid },
          input,
          { receiptStore }
        );
        return res.status(201).json({ simulation: saved });
      } catch (error) {
        return handleHistoryError(error, res, 'POST /api/simulations/history');
      }
    }
  );

  /**
   * GET /api/simulations/history
   * Lista simulações ativas do usuário com paginação por cursor e filtros (sem result_payload).
   */
  router.get(
    '/',
    validateQuery(listSimulationHistoryQuerySchema),
    async (req: AuthRequest, res: Response) => {
      const dbUser = req.dbUser;
      if (!dbUser) {
        return res.status(401).json({
          error: 'UNAUTHORIZED',
          message: 'Autenticação obrigatória para consultar histórico.',
        });
      }

      try {
        const query = (req as AuthRequest & { validatedQuery: ListSimulationHistoryQuery })
          .validatedQuery;
        const result = await listSimulationHistory(dbUser.id, query);
        return res.json(result);
      } catch (error) {
        return handleHistoryError(error, res, 'GET /api/simulations/history');
      }
    }
  );

  /**
   * POST /api/simulations/history/compare
   * Compara simulações históricas persistidas do mesmo usuário sem reexecutar o motor Python.
   * Registrado antes de /:publicId para evitar colisão de rota.
   */
  router.post(
    '/compare',
    validateBody(compareSimulationHistorySchema),
    async (req: AuthRequest, res: Response) => {
      const dbUser = req.dbUser;
      if (!dbUser) {
        return res.status(401).json({
          error: 'UNAUTHORIZED',
          message: 'Autenticação obrigatória para comparar simulações históricas.',
        });
      }

      try {
        const input = req.body as CompareSimulationHistoryInput;
        const result = await compareHistoricalSimulations(dbUser.id, input);
        return res.json(result);
      } catch (error) {
        return handleHistoryError(error, res, 'POST /api/simulations/history/compare');
      }
    }
  );

  /**
   * GET /api/simulations/history/:publicId
   * Retorna detalhes completos e result_payload após verificação criptográfica de integridade.
   */
  router.get('/:publicId', async (req: AuthRequest, res: Response) => {
    const dbUser = req.dbUser;
    if (!dbUser) {
      return res.status(401).json({
        error: 'UNAUTHORIZED',
        message: 'Autenticação obrigatória para consultar detalhes da simulação.',
      });
    }

    const publicId = validatePublicIdOrRespond(req.params.publicId, res);
    if (!publicId) return;

    try {
      const simulation = await getSimulationHistoryDetail(dbUser.id, publicId);
      return res.json({ simulation });
    } catch (error) {
      return handleHistoryError(error, res, 'GET /api/simulations/history/:publicId');
    }
  });

  /**
   * PATCH /api/simulations/history/:publicId
   * Atualiza exclusivamente title e notes; qualquer campo imutável é rejeitado.
   */
  router.patch(
    '/:publicId',
    validateBody(updateSimulationHistorySchema),
    async (req: AuthRequest, res: Response) => {
      const dbUser = req.dbUser;
      if (!dbUser) {
        return res.status(401).json({
          error: 'UNAUTHORIZED',
          message: 'Autenticação obrigatória para editar metadados da simulação.',
        });
      }

      const publicId = validatePublicIdOrRespond(req.params.publicId, res);
      if (!publicId) return;

      try {
        const input = req.body as UpdateSimulationHistoryInput;
        const simulation = await updateSimulationMetadata(dbUser.id, publicId, input);
        return res.json({ simulation });
      } catch (error) {
        return handleHistoryError(error, res, 'PATCH /api/simulations/history/:publicId');
      }
    }
  );

  /**
   * DELETE /api/simulations/history/:publicId
   * Exclusão exclusivamente lógica (status='deleted', deleted_at=NOW()).
   */
  router.delete('/:publicId', async (req: AuthRequest, res: Response) => {
    const dbUser = req.dbUser;
    if (!dbUser) {
      return res.status(401).json({
        error: 'UNAUTHORIZED',
        message: 'Autenticação obrigatória para excluir simulações.',
      });
    }

    const publicId = validatePublicIdOrRespond(req.params.publicId, res);
    if (!publicId) return;

    try {
      const deleted = await softDeleteSimulation(dbUser.id, publicId);
      return res.json({ deleted });
    } catch (error) {
      return handleHistoryError(error, res, 'DELETE /api/simulations/history/:publicId');
    }
  });

  return router;
}

export const simulationsHistoryRouter = createSimulationHistoryRouter();

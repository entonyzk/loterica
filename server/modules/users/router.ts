import { and, count, desc, eq, sql } from 'drizzle-orm';
import { Router, type Response } from 'express';
import { z } from 'zod';
import {
  DatabaseNotConfiguredError,
  db,
  isDatabaseUnavailableError,
} from '../../../src/db/index.ts';
import { analysisHistory, lotteryTypes, simulations, userBets, users } from '../../../src/db/schema.ts';
import {
  AccessManagementError,
  getUserAccessRequestInfo,
  submitUserAccessRequest,
} from '../../../src/db/users.ts';
import {
  requireAuth,
  requireAuthenticatedIdentity,
  type AuthRequest,
} from '../../middleware/auth.ts';
import { validateBody } from '../../middleware/validate.ts';
import { activeSimulationPredicate } from '../simulation-persistence/retention-policy.ts';

export const usersRouter = Router();

const updateProfileSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
  })
  .strict();

const accessRequestSchema = z
  .object({
    reason: z.string().trim().min(5).max(500),
  })
  .strict();

function sanitizeProfile(dbUser: NonNullable<AuthRequest['dbUser']>) {
  return {
    id: dbUser.id,
    uid: dbUser.uid,
    name: dbUser.name,
    email: dbUser.email,
    status: dbUser.status,
    role: dbUser.role,
    createdAt: dbUser.createdAt,
    updatedAt: dbUser.updatedAt,
  };
}

function handleUsersDatabaseError(
  error: unknown,
  res: Response,
  context: string,
  fallbackMessage: string
) {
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
  console.error(`Failed to ${context}:`, error);
  return res.status(500).json({
    error: 'DATABASE_ERROR',
    message: fallbackMessage,
  });
}

const RETENTION_CHECK_NEGATIVE_TTL_MS = 30_000;
let retentionColumnsConfirmed = false;
let retentionColumnsLastNegativeCheckMs = 0;
let retentionColumnsCheckInFlight: Promise<boolean> | null = null;

async function hasSimulationRetentionColumns(): Promise<boolean> {
  if (retentionColumnsConfirmed) {
    return true;
  }
  const now = Date.now();
  if (
    retentionColumnsLastNegativeCheckMs > 0 &&
    now - retentionColumnsLastNegativeCheckMs < RETENTION_CHECK_NEGATIVE_TTL_MS
  ) {
    return false;
  }
  if (!retentionColumnsCheckInFlight) {
    retentionColumnsCheckInFlight = (async () => {
      const columnCheckRows = await db.execute<{ col_count: string }>(sql`
        SELECT count(*)::text AS col_count
        FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'simulations'
          AND column_name IN ('deleted_at', 'retention_expires_at')
      `);
      const present = Number(columnCheckRows.rows?.[0]?.col_count ?? 0) === 2;
      if (present) {
        retentionColumnsConfirmed = true;
      } else {
        retentionColumnsLastNegativeCheckMs = Date.now();
      }
      return present;
    })().finally(() => {
      retentionColumnsCheckInFlight = null;
    });
  }
  return retentionColumnsCheckInFlight;
}

/**
 * GET /api/users/access-status
 * Permite ao usuário autenticado via Firebase verificar se seu acesso está
 * pendente, aprovado (ativo), recusado ou suspenso.
 */
usersRouter.get('/access-status', requireAuthenticatedIdentity, async (req: AuthRequest, res) => {
  try {
    const dbUser = req.dbUser;
    if (!dbUser) {
      return res.status(401).json({
        error: 'UNAUTHORIZED',
        message: 'Usuário não autenticado.',
      });
    }

    const accessRequest =
      dbUser.status === 'active' ? null : await getUserAccessRequestInfo(dbUser.id);

    return res.json({
      authorized: dbUser.status === 'active',
      status: dbUser.status,
      user: {
        id: dbUser.id,
        uid: dbUser.uid,
        name: dbUser.name,
        email: dbUser.email,
        status: dbUser.status,
        role: dbUser.status === 'active' ? dbUser.role : 'user',
      },
      accessRequest,
    });
  } catch (error) {
    return handleUsersDatabaseError(
      error,
      res,
      'fetch user access status',
      'Não foi possível verificar o status de acesso da conta.'
    );
  }
});

/**
 * POST /api/users/access-request
 * Registra ou atualiza justificativa de solicitação de acesso para contas pendentes ou recusadas.
 * Nunca concede acesso nem eleva papel — apenas aguarda aprovação do super_admin.
 */
usersRouter.post(
  '/access-request',
  requireAuthenticatedIdentity,
  validateBody(accessRequestSchema),
  async (req: AuthRequest, res) => {
    try {
      const dbUser = req.dbUser;
      if (!dbUser) {
        return res.status(401).json({
          error: 'UNAUTHORIZED',
          message: 'Usuário não autenticado.',
        });
      }

      const { reason } = req.body as z.infer<typeof accessRequestSchema>;
      const outcome = await submitUserAccessRequest({
        userId: dbUser.id,
        uid: dbUser.uid,
        currentStatus: dbUser.status,
        reason,
        ipAddress: req.ip ?? null,
      });

      return res.status(201).json({
        authorized: false,
        status: outcome.user.status,
        message:
          'Solicitação enviada com sucesso. O acesso será liberado somente após aprovação do proprietário.',
        accessRequest: outcome.accessRequest,
      });
    } catch (error) {
      if (error instanceof AccessManagementError) {
        return res.status(error.statusCode).json({
          error: error.code,
          message: error.message,
        });
      }
      return handleUsersDatabaseError(
        error,
        res,
        'submit user access request',
        'Não foi possível registrar a solicitação de acesso.'
      );
    }
  }
);

usersRouter.get('/profile', requireAuth, async (req: AuthRequest, res) => {
  try {
    const dbUser = req.dbUser;
    if (!dbUser) {
      return res.status(401).json({
        error: 'UNAUTHORIZED',
        message: 'Usuário não autenticado.',
      });
    }

    const hasRetentionColumns = await hasSimulationRetentionColumns();

    const simulationsWhere = hasRetentionColumns
      ? and(eq(simulations.userId, dbUser.id), activeSimulationPredicate())
      : eq(simulations.userId, dbUser.id);

    const [analysesCountRows, simulationsCountRows, betsCountRows] = await Promise.all([
      db.select({ value: count() }).from(analysisHistory).where(eq(analysisHistory.userId, dbUser.id)),
      db.select({ value: count() }).from(simulations).where(simulationsWhere),
      db.select({ value: count() }).from(userBets).where(eq(userBets.userId, dbUser.id)),
    ]);

    return res.json({
      profile: sanitizeProfile(dbUser),
      activitySummary: {
        analysesCount: Number(analysesCountRows[0]?.value ?? 0),
        simulationsCount: Number(simulationsCountRows[0]?.value ?? 0),
        betsCount: Number(betsCountRows[0]?.value ?? 0),
      },
    });
  } catch (error) {
    return handleUsersDatabaseError(
      error,
      res,
      'fetch user profile',
      'Não foi possível carregar o perfil do usuário.'
    );
  }
});

usersRouter.patch(
  '/profile',
  requireAuth,
  validateBody(updateProfileSchema),
  async (req: AuthRequest, res) => {
    try {
      const dbUser = req.dbUser;
      if (!dbUser) {
        return res.status(401).json({
          error: 'UNAUTHORIZED',
          message: 'Usuário não autenticado.',
        });
      }

      const { name } = req.body as z.infer<typeof updateProfileSchema>;

      const updated = await db
        .update(users)
        .set({
          name,
          updatedAt: new Date(),
        })
        .where(eq(users.id, dbUser.id))
        .returning({
          id: users.id,
          uid: users.uid,
          name: users.name,
          email: users.email,
          status: users.status,
          role: users.role,
          createdAt: users.createdAt,
          updatedAt: users.updatedAt,
        });

      return res.json({
        profile: updated[0],
      });
    } catch (error) {
      return handleUsersDatabaseError(
        error,
        res,
        'update user profile',
        'Não foi possível atualizar o perfil do usuário.'
      );
    }
  }
);

/**
 * Rota com parâmetro explícito para garantir isolamento estrito entre contas.
 * Um usuário autenticado nunca pode consultar ou alterar dados privados de outro ID.
 */
usersRouter.get('/:userId/profile', requireAuth, async (req: AuthRequest, res) => {
  const dbUser = req.dbUser;
  if (!dbUser) {
    return res.status(401).json({
      error: 'UNAUTHORIZED',
      message: 'Usuário não autenticado.',
    });
  }

  const requestedId = Number(req.params.userId);
  if (!Number.isInteger(requestedId) || requestedId <= 0) {
    return res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Identificador de usuário inválido.',
    });
  }

  if (requestedId !== dbUser.id) {
    return res.status(403).json({
      error: 'FORBIDDEN',
      message: 'Acesso negado: usuários não podem consultar dados privados de outras contas.',
    });
  }

  return res.json({
    profile: sanitizeProfile(dbUser),
  });
});

usersRouter.get('/analyses', requireAuth, async (req: AuthRequest, res) => {
  try {
    const dbUser = req.dbUser;
    if (!dbUser) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Usuário não autenticado.' });
    }
    const items = await db
      .select({
        id: analysisHistory.id,
        lotteryTypeId: analysisHistory.lotteryTypeId,
        lotteryName: lotteryTypes.name,
        lotteryCode: lotteryTypes.code,
        analysisType: analysisHistory.analysisType,
        parameters: analysisHistory.parameters,
        resultSummary: analysisHistory.resultSummary,
        executedAt: analysisHistory.executedAt,
      })
      .from(analysisHistory)
      .innerJoin(lotteryTypes, eq(analysisHistory.lotteryTypeId, lotteryTypes.id))
      .where(eq(analysisHistory.userId, dbUser.id))
      .orderBy(desc(analysisHistory.executedAt))
      .limit(30);

    return res.json({ total: items.length, items });
  } catch (error) {
    return handleUsersDatabaseError(
      error,
      res,
      'load user analyses history',
      'Não foi possível consultar histórico de análises.'
    );
  }
});


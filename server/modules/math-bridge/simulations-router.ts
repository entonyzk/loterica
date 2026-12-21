import { Router, type Response } from 'express';
import {
  buildHeavySimulationRateLimiter,
  buildSimulationRateLimiter,
} from '../../config/security.ts';
import { type AuthRequest, requireAuth } from '../../middleware/auth.ts';
import { validateBody } from '../../middleware/validate.ts';
import { MathEngineError } from './client.ts';
import {
  type ModalityRuleRepository,
  ModalityValidationError,
  postgresModalityRuleRepository,
  validateSimulationModalityCoherence,
} from './modality-validator.ts';
import {
  type PublicMonteCarloCompareRequest,
  type PublicMonteCarloSimulateRequest,
  type PublicScenarioCompareRequest,
  publicMonteCarloCompareRequestSchema,
  publicMonteCarloSimulateRequestSchema,
  publicScenarioCompareRequestSchema,
  requestPythonMonteCarloCompare,
  requestPythonMonteCarloSimulate,
  requestPythonScenarioCompare,
  validateSimulationBetsAgainstModality,
} from './simulations-client.ts';
import {
  type SimulationExecutionReceiptStore,
  buildCompareReceipt,
  buildMonteCarloReceipt,
  buildScenarioLabReceipt,
  defaultSimulationReceiptStore,
} from '../simulation-persistence/receipt-store.ts';

export const MAX_GLOBAL_CONCURRENT_SIMULATIONS = 4;
export const MAX_USER_CONCURRENT_SIMULATIONS = 1;
export const MAX_TRACK_MEMORY_SIMULATIONS = 100_000;

export class SimulationConcurrencyGuard {
  private activeGlobal = 0;
  private readonly activeByUid = new Map<string, number>();
  private readonly maxGlobal: number;
  private readonly maxPerUser: number;

  constructor(
    maxGlobal: number = MAX_GLOBAL_CONCURRENT_SIMULATIONS,
    maxPerUser: number = MAX_USER_CONCURRENT_SIMULATIONS
  ) {
    this.maxGlobal = maxGlobal;
    this.maxPerUser = maxPerUser;
  }

  tryAcquire(uid: string): { ok: true } | { ok: false; reason: 'user' | 'global' } {
    const currentUser = this.activeByUid.get(uid) ?? 0;
    if (currentUser >= this.maxPerUser) {
      return { ok: false, reason: 'user' };
    }
    if (this.activeGlobal >= this.maxGlobal) {
      return { ok: false, reason: 'global' };
    }
    this.activeGlobal += 1;
    this.activeByUid.set(uid, currentUser + 1);
    return { ok: true };
  }

  release(uid: string): void {
    if (this.activeGlobal > 0) {
      this.activeGlobal -= 1;
    }
    const currentUser = this.activeByUid.get(uid) ?? 0;
    if (currentUser <= 1) {
      this.activeByUid.delete(uid);
    } else {
      this.activeByUid.set(uid, currentUser - 1);
    }
  }

  getSnapshot() {
    return {
      activeGlobal: this.activeGlobal,
      activeUsers: this.activeByUid.size,
    };
  }
}

export const defaultSimulationConcurrencyGuard = new SimulationConcurrencyGuard();

function enforceTrackMemoryPolicy(
  req: AuthRequest,
  res: Response,
  trackMemory: boolean,
  numSimulations: number
): boolean {
  if (!trackMemory) return true;
  const role = req.dbUser?.role;
  if (role !== 'admin' && role !== 'super_admin') {
    res.status(403).json({
      error: 'FORBIDDEN',
      message: 'O parâmetro trackMemory é restrito a administradores autenticados.',
    });
    return false;
  }
  if (numSimulations > MAX_TRACK_MEMORY_SIMULATIONS) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: `trackMemory só pode ser habilitado para execuções com até ${MAX_TRACK_MEMORY_SIMULATIONS} simulações.`,
    });
    return false;
  }
  return true;
}

function handleSimulationError(error: unknown, res: Response, routeLabel: string) {
  if (error instanceof ModalityValidationError) {
    return res.status(error.statusCode).json({
      error: error.code,
      message: error.message,
    });
  }
  if (error instanceof MathEngineError) {
    return res.status(error.statusCode).json({
      error: error.code,
      message: error.message,
    });
  }
  console.error(`[simulations-router] Unexpected error in ${routeLabel}:`, error);
  return res.status(503).json({
    error: 'MATH_ENGINE_UNAVAILABLE',
    message: 'Falha de comunicação com o motor matemático Python.',
  });
}

export type SimulationReceiptStatus = 'stored' | 'failed' | 'unavailable';

export interface SimulationReceiptPersistenceInfo {
  persistenceAvailable: boolean;
  receiptStatus: SimulationReceiptStatus;
  receiptReason?: string;
  receiptMessage?: string;
}

function recordReceiptSafely(params: {
  routeLabel: string;
  userId?: number;
  receiptStore: SimulationExecutionReceiptStore;
  buildReceipt: () => ReturnType<typeof buildMonteCarloReceipt>;
}): SimulationReceiptPersistenceInfo {
  if (!params.userId) {
    console.warn(`[simulations-router] Receipt skipped (${params.routeLabel}): missing dbUser.id`);
    return {
      persistenceAvailable: false,
      receiptStatus: 'unavailable',
      receiptReason: 'MISSING_USER_ID',
      receiptMessage:
        'Resultado matemático calculado, mas o recibo para salvamento no histórico não está disponível para esta sessão.',
    };
  }

  try {
    const receipt = params.buildReceipt();
    const recordResult = params.receiptStore.record(receipt);
    if (!recordResult.stored) {
      console.warn(
        `[simulations-router] Receipt not stored (${params.routeLabel}): ${recordResult.reason} — ${recordResult.message}`
      );
      return {
        persistenceAvailable: false,
        receiptStatus: 'unavailable',
        receiptReason: recordResult.reason,
        receiptMessage: recordResult.message,
      };
    }
    return {
      persistenceAvailable: true,
      receiptStatus: 'stored',
    };
  } catch (receiptErr) {
    console.error(`[simulations-router] Failed to record receipt (${params.routeLabel}):`, receiptErr);
    return {
      persistenceAvailable: false,
      receiptStatus: 'failed',
      receiptReason: 'RECEIPT_RECORD_EXCEPTION',
      receiptMessage:
        'O resultado matemático foi calculado normalmente, mas houve falha ao registrar o recibo para salvamento no histórico.',
    };
  }
}

export function createSimulationRouters(
  repository: ModalityRuleRepository = postgresModalityRuleRepository,
  concurrencyGuard: SimulationConcurrencyGuard = defaultSimulationConcurrencyGuard,
  receiptStore: SimulationExecutionReceiptStore = defaultSimulationReceiptStore
) {
  const simulationsRouter = Router();
  const scenariosRouter = Router();

  const simulationRateLimiter = buildSimulationRateLimiter();
  const heavySimulationRateLimiter = buildHeavySimulationRateLimiter();

  /**
   * POST /api/simulations/monte-carlo
   * Executa simulação Monte Carlo unitária no motor Python após validação no PostgreSQL.
   */
  simulationsRouter.post(
    '/monte-carlo',
    requireAuth,
    simulationRateLimiter,
    heavySimulationRateLimiter,
    validateBody(publicMonteCarloSimulateRequestSchema),
    async (req: AuthRequest, res: Response) => {
      const payload = req.body as PublicMonteCarloSimulateRequest;
      const uid = req.dbUser?.uid;
      if (!uid) {
        return res.status(401).json({
          error: 'UNAUTHORIZED',
          message: 'Autenticação obrigatória para executar simulações.',
        });
      }

      if (!enforceTrackMemoryPolicy(req, res, payload.trackMemory, payload.numSimulations)) {
        return;
      }

      const acquired = concurrencyGuard.tryAcquire(uid);
      if (!acquired.ok) {
        return res.status(429).json({
          error: 'RATE_LIMIT_EXCEEDED',
          message:
            acquired.reason === 'user'
              ? 'Você já possui uma simulação em andamento neste servidor. Aguarde a conclusão antes de iniciar outra.'
              : `Limite global de concorrência local atingido (${MAX_GLOBAL_CONCURRENT_SIMULATIONS} execuções simultâneas). Tente novamente em instantes.`,
        });
      }

      try {
        const modality = await validateSimulationModalityCoherence(
          payload.lotteryCode,
          repository
        );
        const betValidationErr = validateSimulationBetsAgainstModality(modality, {
          chosenCount: payload.chosenCount,
          referenceBet: payload.referenceBet,
        });
        if (betValidationErr) {
          return res.status(400).json({
            error: betValidationErr.code,
            message: betValidationErr.message,
          });
        }

        const result = await requestPythonMonteCarloSimulate({
          modality,
          input: payload,
        });
        const persistenceInfo = recordReceiptSafely({
          routeLabel: '/api/simulations/monte-carlo',
          userId: req.dbUser?.id,
          receiptStore,
          buildReceipt: () => {
            const { seedText: _seedText, modalityContext: _modalityContext, ...pythonPayload } =
              result;
            return buildMonteCarloReceipt({
              userId: req.dbUser!.id,
              uid,
              modality,
              input: payload,
              response: pythonPayload,
            });
          },
        });
        return res.json({
          ...result,
          persistenceAvailable: persistenceInfo.persistenceAvailable,
          receiptStatus: persistenceInfo.receiptStatus,
          ...(persistenceInfo.receiptReason ? { receiptReason: persistenceInfo.receiptReason } : {}),
          ...(persistenceInfo.receiptMessage
            ? { receiptMessage: persistenceInfo.receiptMessage }
            : {}),
        });
      } catch (error) {
        return handleSimulationError(error, res, '/api/simulations/monte-carlo');
      } finally {
        concurrencyGuard.release(uid);
      }
    }
  );

  /**
   * POST /api/simulations/compare
   * Compara de 1 a 10 configurações de apostas via Monte Carlo.
   */
  simulationsRouter.post(
    '/compare',
    requireAuth,
    simulationRateLimiter,
    heavySimulationRateLimiter,
    validateBody(publicMonteCarloCompareRequestSchema),
    async (req: AuthRequest, res: Response) => {
      const payload = req.body as PublicMonteCarloCompareRequest;
      const uid = req.dbUser?.uid;
      if (!uid) {
        return res.status(401).json({
          error: 'UNAUTHORIZED',
          message: 'Autenticação obrigatória para executar comparações Monte Carlo.',
        });
      }

      if (!enforceTrackMemoryPolicy(req, res, payload.trackMemory, payload.numSimulations)) {
        return;
      }

      const acquired = concurrencyGuard.tryAcquire(uid);
      if (!acquired.ok) {
        return res.status(429).json({
          error: 'RATE_LIMIT_EXCEEDED',
          message:
            acquired.reason === 'user'
              ? 'Você já possui uma simulação em andamento neste servidor. Aguarde a conclusão antes de iniciar outra.'
              : `Limite global de concorrência local atingido (${MAX_GLOBAL_CONCURRENT_SIMULATIONS} execuções simultâneas). Tente novamente em instantes.`,
        });
      }

      try {
        const modality = await validateSimulationModalityCoherence(
          payload.lotteryCode,
          repository
        );
        const betValidationErr = validateSimulationBetsAgainstModality(modality, {
          configurations: payload.configurations,
        });
        if (betValidationErr) {
          return res.status(400).json({
            error: betValidationErr.code,
            message: betValidationErr.message,
          });
        }

        const result = await requestPythonMonteCarloCompare({
          modality,
          input: payload,
        });
        const persistenceInfo = recordReceiptSafely({
          routeLabel: '/api/simulations/compare',
          userId: req.dbUser?.id,
          receiptStore,
          buildReceipt: () => {
            const { seedText: _seedText, modalityContext: _modalityContext, ...pythonPayload } =
              result;
            return buildCompareReceipt({
              userId: req.dbUser!.id,
              uid,
              modality,
              input: payload,
              response: pythonPayload,
            });
          },
        });
        return res.json({
          ...result,
          persistenceAvailable: persistenceInfo.persistenceAvailable,
          receiptStatus: persistenceInfo.receiptStatus,
          ...(persistenceInfo.receiptReason ? { receiptReason: persistenceInfo.receiptReason } : {}),
          ...(persistenceInfo.receiptMessage
            ? { receiptMessage: persistenceInfo.receiptMessage }
            : {}),
        });
      } catch (error) {
        return handleSimulationError(error, res, '/api/simulations/compare');
      } finally {
        concurrencyGuard.release(uid);
      }
    }
  );

  /**
   * POST /api/scenarios/compare
   * Laboratório de Cenários: comparação pareada/independente + cobertura combinatória + tarifas verificadas do PostgreSQL.
   */
  scenariosRouter.post(
    '/compare',
    requireAuth,
    simulationRateLimiter,
    heavySimulationRateLimiter,
    validateBody(publicScenarioCompareRequestSchema),
    async (req: AuthRequest, res: Response) => {
      const payload = req.body as PublicScenarioCompareRequest;
      const uid = req.dbUser?.uid;
      if (!uid) {
        return res.status(401).json({
          error: 'UNAUTHORIZED',
          message: 'Autenticação obrigatória para executar o Laboratório de Cenários.',
        });
      }

      if (!enforceTrackMemoryPolicy(req, res, payload.trackMemory, payload.numSimulations)) {
        return;
      }

      const acquired = concurrencyGuard.tryAcquire(uid);
      if (!acquired.ok) {
        return res.status(429).json({
          error: 'RATE_LIMIT_EXCEEDED',
          message:
            acquired.reason === 'user'
              ? 'Você já possui uma simulação em andamento neste servidor. Aguarde a conclusão antes de iniciar outra.'
              : `Limite global de concorrência local atingido (${MAX_GLOBAL_CONCURRENT_SIMULATIONS} execuções simultâneas). Tente novamente em instantes.`,
        });
      }

      try {
        const modality = await validateSimulationModalityCoherence(
          payload.lotteryCode,
          repository,
          payload.referenceDate
        );
        const betValidationErr = validateSimulationBetsAgainstModality(modality, {
          configurations: payload.configurations,
        });
        if (betValidationErr) {
          return res.status(400).json({
            error: betValidationErr.code,
            message: betValidationErr.message,
          });
        }

        const result = await requestPythonScenarioCompare({
          modality,
          input: payload,
          tariffRecords: modality.tariffRecords,
        });
        const persistenceInfo = recordReceiptSafely({
          routeLabel: '/api/scenarios/compare',
          userId: req.dbUser?.id,
          receiptStore,
          buildReceipt: () => {
            const { seedText: _seedText, modalityContext: _modalityContext, ...pythonPayload } =
              result;
            return buildScenarioLabReceipt({
              userId: req.dbUser!.id,
              uid,
              modality,
              input: payload,
              response: pythonPayload,
            });
          },
        });
        return res.json({
          ...result,
          persistenceAvailable: persistenceInfo.persistenceAvailable,
          receiptStatus: persistenceInfo.receiptStatus,
          ...(persistenceInfo.receiptReason ? { receiptReason: persistenceInfo.receiptReason } : {}),
          ...(persistenceInfo.receiptMessage
            ? { receiptMessage: persistenceInfo.receiptMessage }
            : {}),
        });
      } catch (error) {
        return handleSimulationError(error, res, '/api/scenarios/compare');
      } finally {
        concurrencyGuard.release(uid);
      }
    }
  );

  return { simulationsRouter, scenariosRouter };
}

const defaultRouters = createSimulationRouters();
export const simulationsRouter = defaultRouters.simulationsRouter;
export const scenariosRouter = defaultRouters.scenariosRouter;

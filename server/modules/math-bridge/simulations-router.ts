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
  LocalSimulationError,
  compareLocalGameConfigurations,
  runLocalMonteCarloSimulation,
  runLocalScenarioComparison,
} from './local-simulations.ts';
import {
  ConcurrencyLeaseLostError,
  ConcurrencyStorageError,
  PgSimulationConcurrencyGuard,
  type ConcurrencyGuardLike,
  type ConcurrencyLeaseHandle,
} from '../shared-state/pg-concurrency-guard.ts';
import {
  ReceiptStorageError,
  type SimulationReceiptStoreLike,
} from '../simulation-persistence/pg-receipt-store.ts';
import { resolveDefaultReceiptStore } from '../simulation-persistence/history-service.ts';
import {
  buildCompareReceipt,
  buildMonteCarloReceipt,
  buildScenarioLabReceipt,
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
export const defaultSharedSimulationConcurrencyGuard = new PgSimulationConcurrencyGuard({
  scope: 'simulations',
  maxGlobal: MAX_GLOBAL_CONCURRENT_SIMULATIONS,
  maxPerUser: MAX_USER_CONCURRENT_SIMULATIONS,
});

function resolveDefaultSimulationConcurrencyGuard(): ConcurrencyGuardLike {
  const isolatedTest =
    process.env.ENABLE_PG_SHARED_STATE_IN_TESTS !== 'true' &&
    (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true');
  return isolatedTest
    ? defaultSimulationConcurrencyGuard
    : defaultSharedSimulationConcurrencyGuard;
}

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
  if (error instanceof ConcurrencyLeaseLostError) {
    return res.status(error.statusCode).json({
      error: error.code,
      reason: error.reason,
      message: error.message,
    });
  }
  if (error instanceof ModalityValidationError) {
    return res.status(error.statusCode).json({
      error: error.code,
      message: error.message,
    });
  }
  if (error instanceof LocalSimulationError) {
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

function createRequestAbortScope(res: Response, leaseSignal?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const onClose = () => {
    if (!res.writableEnded && !controller.signal.aborted) {
      controller.abort(new LocalSimulationError('LOCAL_SIMULATION_ABORTED', 499, 'Conexão encerrada pelo cliente durante a simulação local.'));
    }
  };
  const onLeaseAbort = () => {
    if (!controller.signal.aborted) {
      controller.abort(leaseSignal?.reason);
    }
  };
  res.on('close', onClose);
  if (leaseSignal) {
    if (leaseSignal.aborted) {
      controller.abort(leaseSignal.reason);
    } else {
      leaseSignal.addEventListener('abort', onLeaseAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      res.off('close', onClose);
      leaseSignal?.removeEventListener('abort', onLeaseAbort);
    },
  };
}

export type SimulationReceiptStatus = 'stored' | 'failed' | 'unavailable';

export interface SimulationReceiptPersistenceInfo {
  persistenceAvailable: boolean;
  receiptStatus: SimulationReceiptStatus;
  receiptReason?: string;
  receiptMessage?: string;
}

async function recordReceiptSafely(params: {
  routeLabel: string;
  userId?: number;
  receiptStore: SimulationReceiptStoreLike;
  buildReceipt: () => ReturnType<typeof buildMonteCarloReceipt>;
}): Promise<SimulationReceiptPersistenceInfo> {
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
    const recordResult = await params.receiptStore.record(receipt);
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
    if (receiptErr instanceof ReceiptStorageError) {
      console.error(
        `[simulations-router] Receipt storage unavailable (${params.routeLabel}):`,
        receiptErr.message
      );
      return {
        persistenceAvailable: false,
        receiptStatus: 'unavailable',
        receiptReason: 'RECEIPT_STORAGE_UNAVAILABLE',
        receiptMessage:
          'O resultado matemático foi calculado normalmente, mas o armazenamento compartilhado de recibos está temporariamente indisponível.',
      };
    }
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
  concurrencyGuard: ConcurrencyGuardLike = resolveDefaultSimulationConcurrencyGuard(),
  receiptStore: SimulationReceiptStoreLike = resolveDefaultReceiptStore()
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

      let acquired: Awaited<ReturnType<ConcurrencyGuardLike['tryAcquire']>>;
      try {
        acquired = await concurrencyGuard.tryAcquire(uid);
      } catch (error) {
        if (error instanceof ConcurrencyStorageError) {
          return res.status(error.statusCode).json({
            error: error.code,
            message: error.message,
          });
        }
        return res.status(503).json({
          error: 'CONCURRENCY_STORAGE_UNAVAILABLE',
          message: 'Controle compartilhado de concorrência indisponível.',
        });
      }
      if (!acquired.ok) {
        return res.status(429).json({
          error: 'RATE_LIMIT_EXCEEDED',
          message:
            acquired.reason === 'user'
              ? 'Você já possui uma simulação em andamento. Aguarde a conclusão antes de iniciar outra.'
              : `Limite global de concorrência atingido (${MAX_GLOBAL_CONCURRENT_SIMULATIONS} execuções simultâneas). Tente novamente em instantes.`,
        });
      }
      const lease: ConcurrencyLeaseHandle | undefined =
        'lease' in acquired ? acquired.lease : undefined;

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

        lease?.assertHealthy();
        const result = await requestPythonMonteCarloSimulate({
          modality,
          input: payload,
          signal: lease?.signal,
        });
        lease?.assertHealthy();
        const persistenceInfo = await recordReceiptSafely({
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
        await concurrencyGuard.release(uid, lease);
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

      let acquired: Awaited<ReturnType<ConcurrencyGuardLike['tryAcquire']>>;
      try {
        acquired = await concurrencyGuard.tryAcquire(uid);
      } catch (error) {
        if (error instanceof ConcurrencyStorageError) {
          return res.status(error.statusCode).json({
            error: error.code,
            message: error.message,
          });
        }
        return res.status(503).json({
          error: 'CONCURRENCY_STORAGE_UNAVAILABLE',
          message: 'Controle compartilhado de concorrência indisponível.',
        });
      }
      if (!acquired.ok) {
        return res.status(429).json({
          error: 'RATE_LIMIT_EXCEEDED',
          message:
            acquired.reason === 'user'
              ? 'Você já possui uma simulação em andamento. Aguarde a conclusão antes de iniciar outra.'
              : `Limite global de concorrência atingido (${MAX_GLOBAL_CONCURRENT_SIMULATIONS} execuções simultâneas). Tente novamente em instantes.`,
        });
      }
      const lease: ConcurrencyLeaseHandle | undefined =
        'lease' in acquired ? acquired.lease : undefined;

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

        lease?.assertHealthy();
        const result = await requestPythonMonteCarloCompare({
          modality,
          input: payload,
          signal: lease?.signal,
        });
        lease?.assertHealthy();
        const persistenceInfo = await recordReceiptSafely({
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
        await concurrencyGuard.release(uid, lease);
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

      let acquired: Awaited<ReturnType<ConcurrencyGuardLike['tryAcquire']>>;
      try {
        acquired = await concurrencyGuard.tryAcquire(uid);
      } catch (error) {
        if (error instanceof ConcurrencyStorageError) {
          return res.status(error.statusCode).json({
            error: error.code,
            message: error.message,
          });
        }
        return res.status(503).json({
          error: 'CONCURRENCY_STORAGE_UNAVAILABLE',
          message: 'Controle compartilhado de concorrência indisponível.',
        });
      }
      if (!acquired.ok) {
        return res.status(429).json({
          error: 'RATE_LIMIT_EXCEEDED',
          message:
            acquired.reason === 'user'
              ? 'Você já possui uma simulação em andamento. Aguarde a conclusão antes de iniciar outra.'
              : `Limite global de concorrência atingido (${MAX_GLOBAL_CONCURRENT_SIMULATIONS} execuções simultâneas). Tente novamente em instantes.`,
        });
      }
      const lease: ConcurrencyLeaseHandle | undefined =
        'lease' in acquired ? acquired.lease : undefined;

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

        lease?.assertHealthy();
        const result = await requestPythonScenarioCompare({
          modality,
          input: payload,
          tariffRecords: modality.tariffRecords,
          signal: lease?.signal,
        });
        lease?.assertHealthy();
        const persistenceInfo = await recordReceiptSafely({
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
        await concurrencyGuard.release(uid, lease);
      }
    }
  );

  /**
   * POST /api/simulations/local/monte-carlo
   * Executa simulação Monte Carlo localmente em Node.js (Etapa 6.1) com autenticação e limites seguros.
   */
  simulationsRouter.post(
    '/local/monte-carlo',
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
          message: 'Autenticação obrigatória para executar simulações locais.',
        });
      }

      if (!enforceTrackMemoryPolicy(req, res, payload.trackMemory, payload.numSimulations)) {
        return;
      }

      let acquired: Awaited<ReturnType<ConcurrencyGuardLike['tryAcquire']>>;
      try {
        acquired = await concurrencyGuard.tryAcquire(uid);
      } catch (error) {
        if (error instanceof ConcurrencyStorageError) {
          return res.status(error.statusCode).json({
            error: error.code,
            message: error.message,
          });
        }
        return res.status(503).json({
          error: 'CONCURRENCY_STORAGE_UNAVAILABLE',
          message: 'Controle compartilhado de concorrência indisponível.',
        });
      }
      if (!acquired.ok) {
        return res.status(429).json({
          error: 'RATE_LIMIT_EXCEEDED',
          message:
            acquired.reason === 'user'
              ? 'Você já possui uma simulação em andamento. Aguarde a conclusão antes de iniciar outra.'
              : `Limite global de concorrência atingido (${MAX_GLOBAL_CONCURRENT_SIMULATIONS} execuções simultâneas). Tente novamente em instantes.`,
        });
      }
      const lease: ConcurrencyLeaseHandle | undefined =
        'lease' in acquired ? acquired.lease : undefined;
      const abortScope = createRequestAbortScope(res, lease?.signal);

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

        lease?.assertHealthy();
        const result = await runLocalMonteCarloSimulation({
          modality,
          input: payload,
          signal: abortScope.signal,
        });
        lease?.assertHealthy();
        const persistenceInfo = await recordReceiptSafely({
          routeLabel: '/api/simulations/local/monte-carlo',
          userId: req.dbUser?.id,
          receiptStore,
          buildReceipt: () => {
            const { seedText: _seedText, modalityContext: _modalityContext, ...enginePayload } =
              result;
            return buildMonteCarloReceipt({
              userId: req.dbUser!.id,
              uid,
              modality,
              input: payload,
              response: enginePayload,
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
        if (res.writableEnded) return;
        return handleSimulationError(error, res, '/api/simulations/local/monte-carlo');
      } finally {
        abortScope.cleanup();
        await concurrencyGuard.release(uid, lease);
      }
    }
  );

  /**
   * POST /api/simulations/local/compare
   * Compara de 1 a 10 configurações localmente em Node.js (Etapa 6.1).
   */
  simulationsRouter.post(
    '/local/compare',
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
          message: 'Autenticação obrigatória para executar comparações locais.',
        });
      }

      if (!enforceTrackMemoryPolicy(req, res, payload.trackMemory, payload.numSimulations)) {
        return;
      }

      let acquired: Awaited<ReturnType<ConcurrencyGuardLike['tryAcquire']>>;
      try {
        acquired = await concurrencyGuard.tryAcquire(uid);
      } catch (error) {
        if (error instanceof ConcurrencyStorageError) {
          return res.status(error.statusCode).json({
            error: error.code,
            message: error.message,
          });
        }
        return res.status(503).json({
          error: 'CONCURRENCY_STORAGE_UNAVAILABLE',
          message: 'Controle compartilhado de concorrência indisponível.',
        });
      }
      if (!acquired.ok) {
        return res.status(429).json({
          error: 'RATE_LIMIT_EXCEEDED',
          message:
            acquired.reason === 'user'
              ? 'Você já possui uma simulação em andamento. Aguarde a conclusão antes de iniciar outra.'
              : `Limite global de concorrência atingido (${MAX_GLOBAL_CONCURRENT_SIMULATIONS} execuções simultâneas). Tente novamente em instantes.`,
        });
      }
      const lease: ConcurrencyLeaseHandle | undefined =
        'lease' in acquired ? acquired.lease : undefined;
      const abortScope = createRequestAbortScope(res, lease?.signal);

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

        lease?.assertHealthy();
        const result = await compareLocalGameConfigurations({
          modality,
          input: payload,
          signal: abortScope.signal,
        });
        lease?.assertHealthy();
        const persistenceInfo = await recordReceiptSafely({
          routeLabel: '/api/simulations/local/compare',
          userId: req.dbUser?.id,
          receiptStore,
          buildReceipt: () => {
            const { seedText: _seedText, modalityContext: _modalityContext, ...enginePayload } =
              result;
            return buildCompareReceipt({
              userId: req.dbUser!.id,
              uid,
              modality,
              input: payload,
              response: enginePayload,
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
        if (res.writableEnded) return;
        return handleSimulationError(error, res, '/api/simulations/local/compare');
      } finally {
        abortScope.cleanup();
        await concurrencyGuard.release(uid, lease);
      }
    }
  );

  /**
   * POST /api/scenarios/local/compare
   * Laboratório de Cenários local em Node.js (Etapa 6.1): Monte Carlo + cobertura BigInt + tarifas oficiais.
   */
  scenariosRouter.post(
    '/local/compare',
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
          message: 'Autenticação obrigatória para executar o Laboratório de Cenários local.',
        });
      }

      if (!enforceTrackMemoryPolicy(req, res, payload.trackMemory, payload.numSimulations)) {
        return;
      }

      let acquired: Awaited<ReturnType<ConcurrencyGuardLike['tryAcquire']>>;
      try {
        acquired = await concurrencyGuard.tryAcquire(uid);
      } catch (error) {
        if (error instanceof ConcurrencyStorageError) {
          return res.status(error.statusCode).json({
            error: error.code,
            message: error.message,
          });
        }
        return res.status(503).json({
          error: 'CONCURRENCY_STORAGE_UNAVAILABLE',
          message: 'Controle compartilhado de concorrência indisponível.',
        });
      }
      if (!acquired.ok) {
        return res.status(429).json({
          error: 'RATE_LIMIT_EXCEEDED',
          message:
            acquired.reason === 'user'
              ? 'Você já possui uma simulação em andamento. Aguarde a conclusão antes de iniciar outra.'
              : `Limite global de concorrência atingido (${MAX_GLOBAL_CONCURRENT_SIMULATIONS} execuções simultâneas). Tente novamente em instantes.`,
        });
      }
      const lease: ConcurrencyLeaseHandle | undefined =
        'lease' in acquired ? acquired.lease : undefined;
      const abortScope = createRequestAbortScope(res, lease?.signal);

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

        lease?.assertHealthy();
        const result = await runLocalScenarioComparison({
          modality,
          input: payload,
          tariffRecords: modality.tariffRecords,
          signal: abortScope.signal,
        });
        lease?.assertHealthy();
        const persistenceInfo = await recordReceiptSafely({
          routeLabel: '/api/scenarios/local/compare',
          userId: req.dbUser?.id,
          receiptStore,
          buildReceipt: () => {
            const { seedText: _seedText, modalityContext: _modalityContext, ...enginePayload } =
              result;
            return buildScenarioLabReceipt({
              userId: req.dbUser!.id,
              uid,
              modality,
              input: payload,
              response: enginePayload,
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
        if (res.writableEnded) return;
        return handleSimulationError(error, res, '/api/scenarios/local/compare');
      } finally {
        abortScope.cleanup();
        await concurrencyGuard.release(uid, lease);
      }
    }
  );

  return { simulationsRouter, scenariosRouter };
}

const defaultRouters = createSimulationRouters();
export const simulationsRouter = defaultRouters.simulationsRouter;
export const scenariosRouter = defaultRouters.scenariosRouter;

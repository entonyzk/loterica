import http from 'node:http';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.ts';
import {
  buildPythonHeavyMathRateLimiter,
  buildPythonMathRateLimiter,
} from '../../server/config/security.ts';
import {
  isDatabaseUnavailableError,
  requireAuth,
} from '../../server/middleware/auth.ts';
import { createMathRouter } from '../../server/modules/math-bridge/router.ts';
import {
  SimulationConcurrencyGuard,
  createSimulationRouters,
} from '../../server/modules/math-bridge/simulations-router.ts';
import { pythonMonteCarloSimulateResponseSchema } from '../../server/modules/math-bridge/simulations-client.ts';
import type { ModalityRuleRepository } from '../../server/modules/math-bridge/modality-validator.ts';
import { createSimulationHistoryRouter } from '../../server/modules/simulation-persistence/history-router.ts';
import {
  SimulationExecutionReceiptStore,
  buildMonteCarloReceipt,
} from '../../server/modules/simulation-persistence/receipt-store.ts';
import { authenticatedFetch } from '../../src/modules/auth/auth-fetch.ts';
import { adminAuth } from '../../src/lib/firebase-admin.ts';
import * as dbUsers from '../../src/db/users.ts';

function buildModalityContext() {
  return {
    lotteryId: 1,
    lotteryCode: 'mega-sena',
    lotteryName: 'Mega-Sena',
    ruleVersionId: 10,
    ruleVersionNumber: 1,
    ruleValidFrom: '2020-01-01T00:00:00.000Z',
    ruleValidTo: null,
    referenceDate: '2026-12-20T12:00:00.000Z',
    universeMin: 1,
    universeMax: 60,
    universeSize: 60,
    drawnCount: 6,
    minNumbersToChoose: 6,
    maxNumbersToChoose: 20,
    mathModelType: 'hypergeometric_single_group' as const,
    prizeTiers: [
      { hits: 6, tierName: 'Sena', tierOrder: 1, isMainPrize: true },
      { hits: 5, tierName: 'Quina', tierOrder: 2, isMainPrize: false },
      { hits: 4, tierName: 'Quadra', tierOrder: 3, isMainPrize: false },
    ],
    officialSource: 'Caixa Econômica Federal',
    simpleBetPriceCents: 600,
    tariffVersionId: 20,
    tariffIsVerified: true,
    tariffRecords: [],
  };
}

function buildMockRepo(): ModalityRuleRepository {
  return {
    async findLotteryById(id: number) {
      if (id === 1) return { id: 1, code: 'mega-sena', name: 'Mega-Sena', status: 'active' };
      return null;
    },
    async findLotteryByCode(code: string) {
      if (code === 'mega-sena') {
        return { id: 1, code: 'mega-sena', name: 'Mega-Sena', status: 'active' };
      }
      return null;
    },
    async findRuleVersionsByLotteryId(lotteryTypeId: number) {
      if (lotteryTypeId !== 1) return [];
      return [
        {
          id: 10,
          lotteryTypeId: 1,
          versionNumber: 1,
          minNumbersToChoose: 6,
          maxNumbersToChoose: 20,
          numberUniverseMin: 1,
          numberUniverseMax: 60,
          drawnNumbersCount: 6,
          mathModelType: 'hypergeometric_single_group',
          prizeTiersConfig: [
            { hits: 6, tierName: 'Sena', tierOrder: 1, isMainPrize: true },
            { hits: 5, tierName: 'Quina', tierOrder: 2, isMainPrize: false },
            { hits: 4, tierName: 'Quadra', tierOrder: 3, isMainPrize: false },
          ],
          officialSource: 'Caixa Econômica Federal',
          isVerified: true,
          isLocked: false,
          validFrom: new Date('2020-01-01T00:00:00.000Z'),
          validTo: null,
        },
      ];
    },
    async findTariffVersionsByLotteryId(lotteryTypeId: number) {
      if (lotteryTypeId !== 1) return [];
      return [
        {
          id: 20,
          lotteryTypeId: 1,
          versionNumber: 1,
          simpleBetPriceCents: 600,
          currency: 'BRL',
          validFrom: new Date('2025-07-10T00:00:00.000Z'),
          validTo: null,
          officialSource: 'Caixa',
          isVerified: true,
        },
      ];
    },
  };
}

function makeSimulateResponse(
  executionId: string,
  sumStatistics: Record<string, unknown>
) {
  return {
    execution_source: 'python_fastapi_engine' as const,
    metadata: {
      execution_id: executionId,
      lottery_code: 'mega-sena',
      num_simulations: 100,
      batch_size: 100,
      batches_executed: 1,
      seed: '42',
      seed_auto_generated: false,
      executed_at_utc: '2026-12-20T12:00:00.000Z',
      engine_version: '1.1.0',
      python_version: '3.11.2',
      python_implementation: 'CPython',
      rng_algorithm: 'PCG64',
      rng_generator_id: 'numpy-pcg64',
      execution_time_seconds: 0.15,
      simulations_per_second: 666,
      peak_traced_memory_bytes: 0,
      config: {
        lottery_code: 'mega-sena',
        universe_size: 60,
        drawn_count: 6,
        num_simulations: 100,
        batch_size: 100,
        seed: '42',
        seed_auto_generated: false,
        chosen_count: 6,
        reference_bet: null,
        reference_bet_mode: 'count_only',
        consider_order: false,
        confidence_level: 0.95,
        observation_points: [100],
      },
      mathematical_parameters: {
        lottery_code: 'mega-sena',
        universe_size: 60,
        drawn_count: 6,
        total_draw_space_combinations: '50063860',
        order_matters: false,
        sampling_without_replacement: true,
      },
      reproducibility_signature: 'a'.repeat(64),
      reproducibility_notice: 'notice',
      independence_axiom_notice: 'axiom',
      monte_carlo_disclaimer: 'disclaimer',
    },
    number_frequencies: Array.from({ length: 60 }, (_, idx) => ({
      number: idx + 1,
      simulated_count: idx === 0 ? 600 : 0,
      simulated_frequency: idx === 0 ? 1 : 0,
      simulated_percentage: idx === 0 ? 100 : 0,
      expected_count: 10,
      theoretical_probability: 0.1,
      theoretical_percentage: 10,
      absolute_difference: 0,
      relative_difference_pct: 0,
      theoretical_standard_error: 0.01,
      empirical_standard_error: 0.01,
      confidence_interval: { confidence_level: 0.95 },
    })),
    positional_frequencies: null,
    parity_distribution: [
      {
        even_count: 3,
        odd_count: 3,
        is_impossible: false,
        simulated_count: 100,
        simulated_frequency: 1,
        theoretical_probability: 0.3,
      },
    ],
    sum_statistics: sumStatistics,
    even_count_statistics: { mean: 3.0, std_dev: 1.15 },
    hit_distribution: null,
    hit_statistics: null,
    theoretical_comparison: null,
    convergence_report: {
      summary: { converged: true },
      checkpoints: [],
      convergence_disclaimer: 'disclaimer',
    },
  };
}

async function startTestServer(app: express.Express) {
  let server: http.Server;
  const baseUrl = await new Promise<string>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
  return {
    baseUrl,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function stubUser(role: 'user' | 'admin' | 'super_admin' = 'user', uid = 'uid-test-551a') {
  vi.spyOn(adminAuth, 'verifyIdToken').mockResolvedValue({
    uid,
    email: `${uid}@lotus.test`,
    email_verified: true,
    name: 'Test User 551A',
  } as never);
  vi.spyOn(dbUsers, 'getOrCreateUser').mockResolvedValue({
    id: 77,
    uid,
    name: 'Test User 551A',
    email: `${uid}@lotus.test`,
    status: 'active',
    role,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

describe('Etapa 5.5.1-A — Regressão F-05, F-06, F-07, F-08 e F-09', () => {
  const prevMathUrl = process.env.MATH_ENGINE_URL;
  const prevServiceToken = process.env.MATH_ENGINE_INTERNAL_TOKEN;

  beforeEach(() => {
    process.env.MATH_ENGINE_INTERNAL_TOKEN = 'lotus-test-service-token-0123456789abcdef';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevMathUrl === undefined) delete process.env.MATH_ENGINE_URL;
    else process.env.MATH_ENGINE_URL = prevMathUrl;
    if (prevServiceToken === undefined) delete process.env.MATH_ENGINE_INTERNAL_TOKEN;
    else process.env.MATH_ENGINE_INTERNAL_TOKEN = prevServiceToken;
  });

  // --- F-05 ---
  describe('F-05 — std_dev canônico em summary_results.sumStd', () => {
    it('persiste std_dev numérico válido em summaryResults.sumStd sem converter em null', () => {
      const payload = makeSimulateResponse('exec-std-ok', { mean: 183.4, std_dev: 39.875 });
      const parsed = pythonMonteCarloSimulateResponseSchema.parse(payload);
      const receipt = buildMonteCarloReceipt({
        userId: 77,
        uid: 'uid-test-551a',
        modality: buildModalityContext(),
        input: {
          lotteryCode: 'mega-sena',
          numSimulations: 100,
          considerOrder: false,
          confidenceLevel: 0.95,
          trackMemory: false,
        },
        response: parsed,
      });

      expect(receipt.summaryResults.sumMean).toBe(183.4);
      expect(receipt.summaryResults.sumStd).toBe(39.875);
      expect(receipt.summaryResults.sumStd).not.toBeNull();
    });

    it('não lê campo legado std e mantém null quando std_dev está ausente (sem fabricar zero)', () => {
      const payload = makeSimulateResponse('exec-std-absent', { mean: 180.0, std: 99.9 });
      const parsed = pythonMonteCarloSimulateResponseSchema.parse(payload);
      const receipt = buildMonteCarloReceipt({
        userId: 77,
        uid: 'uid-test-551a',
        modality: buildModalityContext(),
        input: {
          lotteryCode: 'mega-sena',
          numSimulations: 100,
          considerOrder: false,
          confidenceLevel: 0.95,
          trackMemory: false,
        },
        response: parsed,
      });

      expect(receipt.summaryResults.sumStd).toBeNull();
    });

    it('rejeita std_dev inválido (NaN, Infinity, string ou null) no schema Zod e no receipt builder', () => {
      for (const badValue of [Number.NaN, Number.POSITIVE_INFINITY, '39.8', null]) {
        const badPayload = makeSimulateResponse('exec-std-bad', {
          mean: 180.0,
          std_dev: badValue,
        });
        expect(pythonMonteCarloSimulateResponseSchema.safeParse(badPayload).success).toBe(false);
        expect(() =>
          buildMonteCarloReceipt({
            userId: 77,
            uid: 'uid-test-551a',
            modality: buildModalityContext(),
            input: {
              lotteryCode: 'mega-sena',
              numSimulations: 100,
              considerOrder: false,
              confidenceLevel: 0.95,
              trackMemory: false,
            },
            response: badPayload as never,
          })
        ).toThrow(/std_dev/i);
      }
    });
  });

  // --- F-06 ---
  describe('F-06 — Transparência sobre falhas do Receipt Store', () => {
    it('informa stored / unavailable / failed mantendo resultado matemático válido e retorna 404 ao salvar recibo ausente', async () => {
      process.env.MATH_ENGINE_URL = 'http://127.0.0.1:19991';
      stubUser('user', 'uid-f06');

      const fakeSimPayload = makeSimulateResponse('exec-f06-1', { mean: 183, std_dev: 38.5 });
      const originalFetch = globalThis.fetch;
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === 'http://127.0.0.1:19991/v1/monte-carlo/simulate') {
          return new Response(JSON.stringify(fakeSimPayload), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return originalFetch(input, init);
      });

      const store = new SimulationExecutionReceiptStore();
      const { simulationsRouter } = createSimulationRouters(
        buildMockRepo(),
        new SimulationConcurrencyGuard(4, 1),
        store
      );
      const historyRouter = createSimulationHistoryRouter(store);

      const app = express();
      app.use(express.json());
      app.use('/api/simulations/history', historyRouter);
      app.use('/api/simulations', simulationsRouter);

      const srv = await startTestServer(app);
      try {
        // 1. Funcionamento normal
        const okRes = await fetch(`${srv.baseUrl}/api/simulations/monte-carlo`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-f06',
          },
          body: JSON.stringify({ lotteryCode: 'mega-sena', numSimulations: 100 }),
        });
        expect(okRes.status).toBe(200);
        const okJson = await okRes.json();
        expect(okJson.persistenceAvailable).toBe(true);
        expect(okJson.receiptStatus).toBe('stored');
        expect(okJson.sum_statistics.std_dev).toBe(38.5);

        // 2. Receipt store retorna stored: false
        vi.spyOn(store, 'record').mockReturnValueOnce({
          stored: false,
          reason: 'RECEIPT_TOO_LARGE',
          message: 'Recibo excedeu limite de memória.',
        });
        const unavailRes = await fetch(`${srv.baseUrl}/api/simulations/monte-carlo`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-f06',
          },
          body: JSON.stringify({ lotteryCode: 'mega-sena', numSimulations: 100 }),
        });
        expect(unavailRes.status).toBe(200);
        const unavailJson = await unavailRes.json();
        expect(unavailJson.persistenceAvailable).toBe(false);
        expect(unavailJson.receiptStatus).toBe('unavailable');
        expect(unavailJson.receiptReason).toBe('RECEIPT_TOO_LARGE');
        expect(unavailJson.sum_statistics.mean).toBe(183);

        // 3. Receipt store lança exceção
        vi.spyOn(store, 'record').mockImplementationOnce(() => {
          throw new Error('simulated store crash');
        });
        const crashRes = await fetch(`${srv.baseUrl}/api/simulations/monte-carlo`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-f06',
          },
          body: JSON.stringify({ lotteryCode: 'mega-sena', numSimulations: 100 }),
        });
        expect(crashRes.status).toBe(200);
        const crashJson = await crashRes.json();
        expect(crashJson.persistenceAvailable).toBe(false);
        expect(crashJson.receiptStatus).toBe('failed');
        expect(crashJson.receiptReason).toBe('RECEIPT_RECORD_EXCEPTION');
        expect(crashJson.metadata.execution_id).toBe('exec-f06-1');

        // 4. Tentativa de salvar recibo inexistente retorna 404 explícito
        const saveMissing = await fetch(`${srv.baseUrl}/api/simulations/history`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-f06',
          },
          body: JSON.stringify({
            engineExecutionId: 'nonexistent-receipt-id-12345',
            title: 'Tentativa sem recibo',
          }),
        });
        expect(saveMissing.status).toBe(404);
        const saveMissingJson = await saveMissing.json();
        expect(saveMissingJson.error).toBe('RECEIPT_NOT_FOUND');
      } finally {
        await srv.close();
      }
    });
  });

  // --- F-07 ---
  describe('F-07 — Separação entre autenticação Firebase e indisponibilidade do banco', () => {
    it('classifica ausente/inválido/expirado como 401, banco indisponível como 503 e falha interna como 500', async () => {
      const app = express();
      app.get('/protected', requireAuth, (req, res) => {
        res.json({ ok: true, uid: (req as { dbUser?: { uid: string } }).dbUser?.uid });
      });
      app.post('/protected-mutation', requireAuth, (req, res) => {
        res.json({ ok: true, uid: (req as { dbUser?: { uid: string } }).dbUser?.uid });
      });

      const srv = await startTestServer(app);
      try {
        // Token ausente -> 401
        const missingRes = await fetch(`${srv.baseUrl}/protected`);
        expect(missingRes.status).toBe(401);
        expect((await missingRes.json()).error).toBe('UNAUTHORIZED');

        // Token inválido -> 401 INVALID_TOKEN
        const verifySpy = vi.spyOn(adminAuth, 'verifyIdToken');
        verifySpy.mockRejectedValueOnce(new Error('malformed jwt'));
        const invalidRes = await fetch(`${srv.baseUrl}/protected`, {
          headers: { Authorization: 'Bearer bad-token' },
        });
        expect(invalidRes.status).toBe(401);
        expect((await invalidRes.json()).error).toBe('INVALID_TOKEN');

        // Token expirado -> 401 TOKEN_EXPIRED
        verifySpy.mockRejectedValueOnce(
          Object.assign(new Error('expired'), { code: 'auth/id-token-expired' })
        );
        const expiredRes = await fetch(`${srv.baseUrl}/protected`, {
          headers: { Authorization: 'Bearer expired-token' },
        });
        expect(expiredRes.status).toBe(401);
        expect((await expiredRes.json()).error).toBe('TOKEN_EXPIRED');

        // Token válido + banco indisponível (embrulhado em cause como src/db/users.ts) -> 503
        verifySpy.mockResolvedValue({
          uid: 'uid-f07',
          email: 'f07@lotus.test',
          email_verified: true,
        } as never);
        const dbConnErr = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), {
          code: 'ECONNREFUSED',
        });
        expect(isDatabaseUnavailableError(new Error('Failed to sync', { cause: dbConnErr }))).toBe(
          true
        );
        const userSpy = vi
          .spyOn(dbUsers, 'getOrCreateUser')
          .mockRejectedValueOnce(new Error('Failed to synchronize user profile.', { cause: dbConnErr }));
        const dbDownRes = await fetch(`${srv.baseUrl}/protected`, {
          headers: { Authorization: 'Bearer valid-token' },
        });
        expect(dbDownRes.status).toBe(503);
        const dbDownJson = await dbDownRes.json();
        expect(dbDownJson.error).toBe('DATABASE_UNAVAILABLE');
        expect(dbDownJson.error).not.toBe('INVALID_TOKEN');

        // Token válido + erro interno não classificado no getOrCreateUser -> 500
        userSpy.mockRejectedValueOnce(new Error('Unexpected profile constraint issue'));
        const dbInternalRes = await fetch(`${srv.baseUrl}/protected`, {
          headers: { Authorization: 'Bearer valid-token' },
        });
        expect(dbInternalRes.status).toBe(500);
        const dbInternalJson = await dbInternalRes.json();
        expect(dbInternalJson.error).toBe('INTERNAL_SERVER_ERROR');
        expect(JSON.stringify(dbInternalJson)).not.toContain('constraint');

        // Token válido + banco disponível + rota mutável usa checkRevoked=true
        userSpy.mockResolvedValueOnce({
          id: 9,
          uid: 'uid-f07',
          name: 'F07 User',
          email: 'f07@lotus.test',
          status: 'active',
          role: 'user',
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        const okMutRes = await fetch(`${srv.baseUrl}/protected-mutation`, {
          method: 'POST',
          headers: { Authorization: 'Bearer valid-token' },
        });
        expect(okMutRes.status).toBe(200);
        expect(verifySpy).toHaveBeenLastCalledWith('valid-token', true);
      } finally {
        await srv.close();
      }
    });
  });

  // --- F-08 (authenticatedFetch) ---
  describe('F-08 — Renovação controlada de token em HTTP 401', () => {
    it('renova token uma vez em GET 401 e repete com sucesso', async () => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response('{}', { status: 401 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      const refreshToken = vi.fn(async () => 'new-token-2');
      const onSessionInvalid = vi.fn();

      const res = await authenticatedFetch(
        '/api/users/profile',
        { method: 'GET' },
        {
          token: 'old-token-1',
          refreshToken,
          onSessionInvalid,
          fetchImpl,
        }
      );

      expect(res.status).toBe(200);
      expect(refreshToken).toHaveBeenCalledTimes(1);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(onSessionInvalid).not.toHaveBeenCalled();
      const retryHeaders = new Headers(fetchImpl.mock.calls[1]?.[1]?.headers);
      expect(retryHeaders.get('Authorization')).toBe('Bearer new-token-2');
    });

    it('encerra após uma única tentativa se continuar 401 (sem loop infinito)', async () => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockImplementation(async () => new Response('{}', { status: 401 }));
      const refreshToken = vi.fn(async () => 'new-token-still-bad');
      const onSessionInvalid = vi.fn();

      const res = await authenticatedFetch(
        '/api/users/profile',
        { method: 'GET' },
        {
          token: 'old-token',
          refreshToken,
          onSessionInvalid,
          fetchImpl,
        }
      );

      expect(res.status).toBe(401);
      expect(refreshToken).toHaveBeenCalledTimes(1);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(onSessionInvalid).toHaveBeenCalledTimes(1);
    });

    it('não repete automaticamente requisição POST não idempotente em 401', async () => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response('{}', { status: 401 }));
      const refreshToken = vi.fn(async () => 'fresh-token');
      const onSessionInvalid = vi.fn();

      const res = await authenticatedFetch(
        '/api/simulations/history',
        { method: 'POST', body: '{}' },
        {
          token: 'stale-token',
          refreshToken,
          onSessionInvalid,
          fetchImpl,
        }
      );

      expect(res.status).toBe(401);
      expect(refreshToken).toHaveBeenCalledTimes(1);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('chama onSessionInvalid quando a renovação falha', async () => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response('{}', { status: 401 }));
      const refreshToken = vi.fn(async () => {
        throw new Error('revoked');
      });
      const onSessionInvalid = vi.fn();

      const res = await authenticatedFetch(
        '/api/users/profile',
        { method: 'GET' },
        {
          token: 'stale-token',
          refreshToken,
          onSessionInvalid,
          fetchImpl,
        }
      );

      expect(res.status).toBe(401);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(onSessionInvalid).toHaveBeenCalledTimes(1);
    });
  });

  // --- F-09 ---
  describe('F-09 — Limites de payload e proteção das rotas /api/math/python/*', () => {
    it('rejeita payload > 128kb em /api/simulations/history com HTTP 413 PAYLOAD_TOO_LARGE', async () => {
      const app = createApp();
      const srv = await startTestServer(app);
      try {
        const oversizedBody = JSON.stringify({
          engineExecutionId: 'test-id',
          notes: 'x'.repeat(160 * 1024),
        });
        const res = await fetch(`${srv.baseUrl}/api/simulations/history`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer fake',
          },
          body: oversizedBody,
        });
        expect(res.status).toBe(413);
        const json = await res.json();
        expect(json.error).toBe('PAYLOAD_TOO_LARGE');
      } finally {
        await srv.close();
      }
    });

    it('exige autenticação em /api/math/python/*, exige role admin em /python/health, aplica rate limit e concorrência', async () => {
      process.env.MATH_ENGINE_URL = 'http://127.0.0.1:19992';
      const guard = new SimulationConcurrencyGuard(2, 1);
      const mathApp = express();
      mathApp.use(express.json());
      mathApp.use(
        '/api/math',
        createMathRouter(buildMockRepo(), {
          concurrencyGuard: guard,
          pythonRateLimiter: buildPythonMathRateLimiter({ windowMs: 60_000, max: 3 }),
          // max: 3 porque a checagem de concorrência anterior consome 1 cota no rate limiter
          pythonHeavyRateLimiter: buildPythonHeavyMathRateLimiter({ windowMs: 60_000, max: 3 }),
        })
      );

      const srv = await startTestServer(mathApp);
      try {
        // 1. Sem autenticação -> 401
        const unauthTheo = await fetch(`${srv.baseUrl}/api/math/python/theoretical`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ universeSize: 60, drawnCount: 6, chosenCount: 6 }),
        });
        expect(unauthTheo.status).toBe(401);

        const unauthHealth = await fetch(`${srv.baseUrl}/api/math/python/health`);
        expect(unauthHealth.status).toBe(401);

        // 2. Autenticação inválida -> 401
        const verifySpy = vi
          .spyOn(adminAuth, 'verifyIdToken')
          .mockRejectedValueOnce(new Error('invalid'));
        const badAuth = await fetch(`${srv.baseUrl}/api/math/python/combinations/analyze`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer bad',
          },
          body: JSON.stringify({ lotteryCode: 'mega-sena', chosenCount: 6 }),
        });
        expect(badAuth.status).toBe(401);

        // 3. Usuário comum NÃO acessa rota interna /python/health -> 403
        verifySpy.mockResolvedValue({
          uid: 'uid-user-f09',
          email: 'user@lotus.test',
          email_verified: true,
        } as never);
        const userSpy = vi.spyOn(dbUsers, 'getOrCreateUser').mockResolvedValue({
          id: 50,
          uid: 'uid-user-f09',
          name: 'Regular User',
          email: 'user@lotus.test',
          status: 'active',
          role: 'user',
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        const healthAsUser = await fetch(`${srv.baseUrl}/api/math/python/health`, {
          headers: { Authorization: 'Bearer user-token' },
        });
        expect(healthAsUser.status).toBe(403);

        // 4. Concorrência bloqueia segunda chamada simultânea do mesmo usuário -> 429
        guard.tryAcquire('uid-user-f09');
        const blockedByConcurrency = await fetch(
          `${srv.baseUrl}/api/math/python/combinations/analyze`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer user-token',
            },
            body: JSON.stringify({ lotteryCode: 'mega-sena', chosenCount: 6 }),
          }
        );
        expect(blockedByConcurrency.status).toBe(429);
        expect((await blockedByConcurrency.json()).error).toBe('RATE_LIMIT_EXCEEDED');
        guard.release('uid-user-f09');

        // 5. Rate limit específico bloqueia excesso de chamadas pesadas -> 429
        const hit1 = await fetch(`${srv.baseUrl}/api/math/python/combinations/analyze`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer user-token',
          },
          body: JSON.stringify({ lotteryCode: 'generic-reference', chosenCount: 6 }),
        });
        expect(hit1.status).toBe(400);
        const hit2 = await fetch(`${srv.baseUrl}/api/math/python/combinations/analyze`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer user-token',
          },
          body: JSON.stringify({ lotteryCode: 'generic-reference', chosenCount: 6 }),
        });
        expect(hit2.status).toBe(400);
        const hit3 = await fetch(`${srv.baseUrl}/api/math/python/combinations/analyze`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer user-token',
          },
          body: JSON.stringify({ lotteryCode: 'generic-reference', chosenCount: 6 }),
        });
        expect(hit3.status).toBe(429);

        // 6. Admin consegue consultar /python/health (falha de engine ausente = 503, não 401/403)
        userSpy.mockResolvedValue({
          id: 1,
          uid: 'uid-admin-f09',
          name: 'Admin User',
          email: 'admin@lotus.test',
          status: 'active',
          role: 'admin',
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        const healthAsAdmin = await fetch(`${srv.baseUrl}/api/math/python/health`, {
          headers: { Authorization: 'Bearer admin-token' },
        });
        expect([200, 503, 504]).toContain(healthAsAdmin.status);
      } finally {
        await srv.close();
      }
    });
  });
});

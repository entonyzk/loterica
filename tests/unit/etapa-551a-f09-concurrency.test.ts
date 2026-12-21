import http from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildPythonMathRateLimiter } from '../../server/config/security.ts';
import {
  DISTRIBUTION_SUM_TOLERANCE,
  computeLocalTheoreticalDistribution,
} from '../../server/modules/math-bridge/client.ts';
import type { ModalityRuleRepository } from '../../server/modules/math-bridge/modality-validator.ts';
import { createMathRouter } from '../../server/modules/math-bridge/router.ts';
import { SimulationConcurrencyGuard } from '../../server/modules/math-bridge/simulations-router.ts';
import { computeSpecializedModalityAnalysis } from '../../src/modules/probabilities/specialized.ts';
import { adminAuth } from '../../src/lib/firebase-admin.ts';
import * as dbUsers from '../../src/db/users.ts';

const MEGA_SENA_TIERS = [
  { hits: 6, tierName: 'Sena', tierOrder: 1, isMainPrize: true },
  { hits: 5, tierName: 'Quina', tierOrder: 2, isMainPrize: false },
  { hits: 4, tierName: 'Quadra', tierOrder: 3, isMainPrize: false },
];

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
          prizeTiersConfig: MEGA_SENA_TIERS,
          officialSource: 'Caixa Econômica Federal — Mega-Sena',
          isVerified: true,
          isLocked: false,
          validFrom: new Date('2025-07-10T00:00:00.000Z'),
          validTo: null,
        },
      ];
    },
    async findTariffVersionsByLotteryId(lotteryTypeId: number) {
      if (lotteryTypeId !== 1) return [];
      return [
        {
          id: 100,
          lotteryTypeId: 1,
          versionNumber: 1,
          simpleBetPriceCents: 600,
          currency: 'BRL',
          validFrom: new Date('2025-07-10T00:00:00.000Z'),
          validTo: null,
          officialSource: 'https://loterias.caixa.gov.br/Paginas/Mega-Sena.aspx',
          isVerified: true,
        },
      ];
    },
  };
}

function buildValidTheoreticalPayload() {
  const local = computeLocalTheoreticalDistribution(60, 6, 6);
  const distributionByHits: Record<string, Record<string, unknown>> = {};
  let sum = 0;
  for (const row of local.distribution) {
    distributionByHits[String(row.hits)] = {
      hits: row.hits,
      probability: row.probability,
      raw_numerator: row.rawNumerator,
      raw_denominator: row.rawDenominator,
      exact_numerator: row.exactNumerator,
      exact_denominator: row.exactDenominator,
      scientific_notation: row.scientificNotation,
      is_impossible: row.isImpossible,
      precision_classification: row.precisionClassification,
    };
    sum += row.probability;
  }

  return {
    lottery_code: 'mega-sena',
    universe_size: 60,
    drawn_count: 6,
    chosen_count: 6,
    total_combinations: local.totalCombinations,
    distribution_by_hits: distributionByHits,
    distribution_sum: sum,
    distribution_sum_tolerance: DISTRIBUTION_SUM_TOLERANCE,
    axiom_notice: local.axiomNotice,
    execution_source: 'python_fastapi_engine',
    engine_status: 'verified_combinatorics',
  };
}

function buildValidSpecializedPayload() {
  const analysis = computeSpecializedModalityAnalysis({
    lotteryCode: 'mega-sena',
    universeSize: 60,
    drawnCount: 6,
    chosenCount: 7,
    minNumbersToChoose: 6,
    maxNumbersToChoose: 20,
    prizeTiers: MEGA_SENA_TIERS,
    simpleBetPriceCents: 600,
    priceUpdatedAt: '2025-07-10T00:00:00.000Z',
    priceSource: 'https://loterias.caixa.gov.br/Paginas/Mega-Sena.aspx',
    simpleGamesCount: 7,
  });

  const toSnakeMemory = (m: typeof analysis.anyPrize.memory) => ({
    title: m.title,
    formula: m.formula,
    substituted_parameters: m.substitutedParameters,
    raw_numerator: m.rawNumerator,
    raw_denominator: m.rawDenominator,
    simplified_fraction: m.simplifiedFraction,
    decimal_probability: m.decimalProbability,
    percentage_formatted: m.percentageFormatted,
    scientific_notation: m.scientificNotation,
    odds_one_in: m.oddsOneIn,
    plain_explanation: m.plainExplanation,
  });

  const toSnakeHit = (h: (typeof analysis.distribution)[number]) => ({
    hits: h.hits,
    probability: h.probability,
    raw_numerator: h.rawNumerator,
    raw_denominator: h.rawDenominator,
    exact_numerator: h.exactNumerator,
    exact_denominator: h.exactDenominator,
    scientific_notation: h.scientificNotation,
    is_impossible: h.isImpossible,
    precision_classification: h.precisionClassification,
    odds_one_in: h.oddsOneIn,
    tier_name: h.tierName,
    is_prize_tier: h.isPrizeTier,
    is_main_prize: h.isMainPrize,
    embedded_simple_wins: h.embeddedSimpleWins.map((w) => ({
      tier_name: w.tierName,
      target_hits: w.targetHits,
      winning_simple_combinations: w.winningSimpleCombinations,
    })),
    ...(h.expectedEmbeddedWinsPerDraw !== undefined
      ? { expected_embedded_wins_per_draw: h.expectedEmbeddedWinsPerDraw }
      : {}),
    ...(h.atLeastOneWin
      ? {
          at_least_one_win: {
            triggering_volante_hits: h.atLeastOneWin.triggeringVolanteHits,
            probability: h.atLeastOneWin.probability,
            raw_numerator: h.atLeastOneWin.rawNumerator,
            raw_denominator: h.atLeastOneWin.rawDenominator,
            exact_numerator: h.atLeastOneWin.exactNumerator,
            exact_denominator: h.atLeastOneWin.exactDenominator,
            scientific_notation: h.atLeastOneWin.scientificNotation,
            odds_one_in: h.atLeastOneWin.oddsOneIn,
            precision_classification: h.atLeastOneWin.precisionClassification,
            memory: toSnakeMemory(h.atLeastOneWin.memory),
          },
        }
      : {}),
    memory: toSnakeMemory(h.memory),
  });

  const distByHits: Record<string, ReturnType<typeof toSnakeHit>> = {};
  for (const item of analysis.distribution) {
    distByHits[String(item.hits)] = toSnakeHit(item);
  }
  const distSum = analysis.distribution.reduce((a, b) => a + b.probability, 0);

  return {
    lottery_code: 'mega-sena',
    math_model_type: 'hypergeometric_single_group',
    universe_size: 60,
    drawn_count: 6,
    chosen_count: 7,
    total_space_simple_combinations: analysis.totalSpaceSimpleCombinations,
    total_combinations: analysis.totalChosenCombinations,
    distribution_by_hits: distByHits,
    distribution_sum: distSum,
    distribution_sum_tolerance: DISTRIBUTION_SUM_TOLERANCE,
    prize_tiers: analysis.prizeTiers.map(toSnakeHit),
    any_prize: {
      label: analysis.anyPrize.label,
      probability: analysis.anyPrize.probability,
      raw_numerator: analysis.anyPrize.rawNumerator,
      raw_denominator: analysis.anyPrize.rawDenominator,
      exact_numerator: analysis.anyPrize.exactNumerator,
      exact_denominator: analysis.anyPrize.exactDenominator,
      scientific_notation: analysis.anyPrize.scientificNotation,
      odds_one_in: analysis.anyPrize.oddsOneIn,
      precision_classification: analysis.anyPrize.precisionClassification,
      memory: toSnakeMemory(analysis.anyPrize.memory),
    },
    no_prize: {
      label: analysis.noPrize.label,
      probability: analysis.noPrize.probability,
      raw_numerator: analysis.noPrize.rawNumerator,
      raw_denominator: analysis.noPrize.rawDenominator,
      exact_numerator: analysis.noPrize.exactNumerator,
      exact_denominator: analysis.noPrize.exactDenominator,
      scientific_notation: analysis.noPrize.scientificNotation,
      odds_one_in: analysis.noPrize.oddsOneIn,
      precision_classification: analysis.noPrize.precisionClassification,
      memory: toSnakeMemory(analysis.noPrize.memory),
    },
    multiple_bet: {
      chosen_count: 7,
      drawn_count: 6,
      is_multiple_bet: true,
      equivalent_simple_bets: analysis.multipleBet.equivalentSimpleBets,
      simple_bet_price_cents: 600,
      total_cost_cents: analysis.multipleBet.totalCostCents,
      price_updated_at: analysis.multipleBet.priceUpdatedAt,
      price_source: analysis.multipleBet.priceSource,
      combinatorial_coverage: {
        numerator: analysis.multipleBet.combinatorialCoverage.numerator,
        denominator: analysis.multipleBet.combinatorialCoverage.denominator,
        simplified_numerator: analysis.multipleBet.combinatorialCoverage.simplifiedNumerator,
        simplified_denominator: analysis.multipleBet.combinatorialCoverage.simplifiedDenominator,
        probability: analysis.multipleBet.combinatorialCoverage.probability,
        scientific_notation: analysis.multipleBet.combinatorialCoverage.scientificNotation,
        odds_one_in: analysis.multipleBet.combinatorialCoverage.oddsOneIn,
      },
    },
    simple_games_comparison: {
      simple_games_count: 7,
      simple_bet_price_cents: 600,
      total_cost_cents: '4200',
      top_prize_exact: {
        numerator: analysis.simpleGamesComparison.topPrizeExact.numerator,
        denominator: analysis.simpleGamesComparison.topPrizeExact.denominator,
        simplified_numerator: analysis.simpleGamesComparison.topPrizeExact.simplifiedNumerator,
        simplified_denominator: analysis.simpleGamesComparison.topPrizeExact.simplifiedDenominator,
        probability: analysis.simpleGamesComparison.topPrizeExact.probability,
        scientific_notation: analysis.simpleGamesComparison.topPrizeExact.scientificNotation,
        odds_one_in: analysis.simpleGamesComparison.topPrizeExact.oddsOneIn,
      },
      expected_winning_games_per_draw: analysis.simpleGamesComparison.expectedWinningGamesPerDraw,
      expected_secondary_winning_games_per_draw:
        analysis.simpleGamesComparison.expectedSecondaryWinningGamesPerDraw,
      secondary_prize_status: analysis.simpleGamesComparison.secondaryPrizeStatus,
      overlap_dependency_notice: analysis.simpleGamesComparison.overlapDependencyNotice,
      exact_union_analysis: null,
      illustrative_independent_approximation: {
        value: analysis.simpleGamesComparison.illustrativeIndependentApproximation.value,
        is_exact: false as const,
        warning: analysis.simpleGamesComparison.illustrativeIndependentApproximation.warning,
      },
      equiprobability_notice: analysis.simpleGamesComparison.equiprobabilityNotice,
    },
    comparison_rows: analysis.comparisonRows.map((r) => ({
      chosen_count: r.chosenCount,
      is_selected: r.isSelected,
      equivalent_simple_bets: r.equivalentSimpleBets,
      total_cost_cents: r.totalCostCents,
      total_space_combinations: r.totalSpaceCombinations,
      main_prize_hits: r.mainPrizeHits,
      main_prize_probability: r.mainPrizeProbability,
      main_prize_odds_one_in: r.mainPrizeOddsOneIn,
      any_prize_probability: r.anyPrizeProbability,
      any_prize_odds_one_in: r.anyPrizeOddsOneIn,
      no_prize_probability: r.noPrizeProbability,
      coverage_factor_vs_minimum: r.coverageFactorVsMinimum,
    })),
    axiom_notice: analysis.equiprobabilityAxiom,
    execution_source: 'python_fastapi_engine',
    engine_status: 'verified_combinatorics',
  };
}

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}

function createDeferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function listen(server: http.Server): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const baseUrl = await new Promise<string>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
  return {
    baseUrl,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function stubMultiUserAuth() {
  vi.spyOn(adminAuth, 'verifyIdToken').mockImplementation(async (token: string) => {
    const uid =
      token === 'token-user-a'
        ? 'uid-user-a'
        : token === 'token-user-b'
          ? 'uid-user-b'
          : token === 'token-user-c'
            ? 'uid-user-c'
            : null;
    if (!uid) throw new Error('invalid token');
    return {
      uid,
      email: `${uid}@lotus.test`,
      email_verified: true,
      name: uid,
    } as never;
  });

  vi.spyOn(dbUsers, 'getOrCreateUser').mockImplementation(async (uid: string, email: string, name?: string) => ({
    id: uid === 'uid-user-a' ? 10 : uid === 'uid-user-b' ? 20 : 30,
    uid,
    name: name ?? uid,
    email: email || `${uid}@lotus.test`,
    status: 'active',
    role: 'user',
    createdAt: new Date(),
    updatedAt: new Date(),
  }));
}

interface RouteCase {
  label: string;
  path: '/api/math/python/theoretical' | '/api/math/python/specialized';
  pythonPath: '/v1/probabilities/theoretical' | '/v1/probabilities/specialized';
  requestBody: Record<string, unknown>;
  buildSuccessPayload: () => unknown;
}

const ROUTES: RouteCase[] = [
  {
    label: 'POST /api/math/python/theoretical',
    path: '/api/math/python/theoretical',
    pythonPath: '/v1/probabilities/theoretical',
    requestBody: {
      lotteryCode: 'mega-sena',
      universeSize: 60,
      drawnCount: 6,
      chosenCount: 6,
    },
    buildSuccessPayload: buildValidTheoreticalPayload,
  },
  {
    label: 'POST /api/math/python/specialized',
    path: '/api/math/python/specialized',
    pythonPath: '/v1/probabilities/specialized',
    requestBody: {
      lotteryId: 1,
      lotteryCode: 'mega-sena',
      chosenCount: 7,
      simpleGamesCount: 7,
    },
    buildSuccessPayload: buildValidSpecializedPayload,
  },
];

describe('Etapa 5.5.1-A Complemento (F-09) — Concorrência em /python/theoretical e /python/specialized', () => {
  const prevUrl = process.env.MATH_ENGINE_URL;
  const prevTimeout = process.env.MATH_ENGINE_TIMEOUT_MS;
  const prevToken = process.env.MATH_ENGINE_INTERNAL_TOKEN;

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevUrl === undefined) delete process.env.MATH_ENGINE_URL;
    else process.env.MATH_ENGINE_URL = prevUrl;
    if (prevTimeout === undefined) delete process.env.MATH_ENGINE_TIMEOUT_MS;
    else process.env.MATH_ENGINE_TIMEOUT_MS = prevTimeout;
    if (prevToken === undefined) delete process.env.MATH_ENGINE_INTERNAL_TOKEN;
    else process.env.MATH_ENGINE_INTERNAL_TOKEN = prevToken;
  });

  for (const route of ROUTES) {
    describe(route.label, () => {
      async function setupEnv(guard: SimulationConcurrencyGuard, rateLimitMax = 50) {
        let mode: 'ok' | 'hold' | 'python_error' = 'ok';
        let holdGate: Deferred = createDeferred();
        let enteredHold: Deferred = createDeferred();
        let holdCount = 0;

        const stubServer = http.createServer((req, res) => {
          if (req.url === route.pythonPath && req.method === 'POST') {
            if (mode === 'python_error') {
              res.writeHead(500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ detail: 'Simulated Python internal error' }));
              return;
            }
            if (mode === 'hold') {
              holdCount += 1;
              enteredHold.resolve();
              void holdGate.promise.then(() => {
                if (!res.writableEnded) {
                  res.writeHead(200, { 'Content-Type': 'application/json' });
                  res.end(JSON.stringify(route.buildSuccessPayload()));
                }
              });
              return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(route.buildSuccessPayload()));
            return;
          }
          res.writeHead(404);
          res.end();
        });

        const stub = await listen(stubServer);
        process.env.MATH_ENGINE_URL = stub.baseUrl;
        process.env.MATH_ENGINE_TIMEOUT_MS = '3000';
        process.env.MATH_ENGINE_INTERNAL_TOKEN = 'lotus-test-service-token-0123456789abcdef';

        const app = express();
        app.use(express.json());
        app.use(
          '/api/math',
          createMathRouter(buildMockRepo(), {
            concurrencyGuard: guard,
            pythonRateLimiter: buildPythonMathRateLimiter({
              windowMs: 60_000,
              max: rateLimitMax,
            }),
          })
        );
        const srv = await listen(http.createServer(app));

        return {
          baseUrl: srv.baseUrl,
          setMode: (next: 'ok' | 'hold' | 'python_error') => {
            mode = next;
          },
          resetHold: () => {
            holdGate = createDeferred();
            enteredHold = createDeferred();
            holdCount = 0;
            return {
              waitEntered: () => enteredHold.promise,
              release: () => holdGate.resolve(),
              getCount: () => holdCount,
            };
          },
          close: async () => {
            holdGate.resolve();
            await srv.close();
            await stub.close();
          },
        };
      }

      it('retorna 401 sem autenticação e executa normalmente (200) quando há capacidade', async () => {
        stubMultiUserAuth();
        const guard = new SimulationConcurrencyGuard(2, 1);
        const env = await setupEnv(guard);
        try {
          const unauthRes = await fetch(`${env.baseUrl}${route.path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(route.requestBody),
          });
          expect(unauthRes.status).toBe(401);
          expect(guard.getSnapshot()).toEqual({ activeGlobal: 0, activeUsers: 0 });

          const okRes = await fetch(`${env.baseUrl}${route.path}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer token-user-a',
            },
            body: JSON.stringify(route.requestBody),
          });
          expect(okRes.status).toBe(200);
          const json = await okRes.json();
          expect(json.execution_source).toBe('python_fastapi_engine');
          expect(json.modalityContext.lotteryCode).toBe('mega-sena');
          expect(guard.getSnapshot()).toEqual({ activeGlobal: 0, activeUsers: 0 });
        } finally {
          await env.close();
        }
      });

      it('bloqueia segunda requisição simultânea do mesmo usuário com 429 e libera vaga após conclusão', async () => {
        stubMultiUserAuth();
        const guard = new SimulationConcurrencyGuard(4, 1);
        const env = await setupEnv(guard);
        try {
          env.setMode('hold');
          const hold = env.resetHold();

          const firstReq = fetch(`${env.baseUrl}${route.path}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer token-user-a',
            },
            body: JSON.stringify(route.requestBody),
          });

          await hold.waitEntered();
          expect(guard.getSnapshot()).toEqual({ activeGlobal: 1, activeUsers: 1 });

          const secondReq = await fetch(`${env.baseUrl}${route.path}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer token-user-a',
            },
            body: JSON.stringify(route.requestBody),
          });
          expect(secondReq.status).toBe(429);
          expect((await secondReq.json()).error).toBe('RATE_LIMIT_EXCEEDED');

          hold.release();
          const firstRes = await firstReq;
          expect(firstRes.status).toBe(200);

          // Aguarda liberação pelo evento finish/close
          await new Promise((r) => setTimeout(r, 15));
          expect(guard.getSnapshot()).toEqual({ activeGlobal: 0, activeUsers: 0 });

          // Após conclusão, nova requisição do mesmo usuário succeeds normalmente
          env.setMode('ok');
          const afterRes = await fetch(`${env.baseUrl}${route.path}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer token-user-a',
            },
            body: JSON.stringify(route.requestBody),
          });
          expect(afterRes.status).toBe(200);
          expect(guard.getSnapshot()).toEqual({ activeGlobal: 0, activeUsers: 0 });
        } finally {
          await env.close();
        }
      });

      it('respeita o limite global de concorrência entre usuários distintos', async () => {
        stubMultiUserAuth();
        // maxGlobal = 2, maxPerUser = 1
        const guard = new SimulationConcurrencyGuard(2, 1);
        const env = await setupEnv(guard);
        try {
          env.setMode('hold');
          const hold = env.resetHold();

          const reqA = fetch(`${env.baseUrl}${route.path}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer token-user-a',
            },
            body: JSON.stringify(route.requestBody),
          });
          const reqB = fetch(`${env.baseUrl}${route.path}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer token-user-b',
            },
            body: JSON.stringify(route.requestBody),
          });

          // Aguarda ambos os usuários ocuparem as 2 vagas globais
          await new Promise<void>((resolve, reject) => {
            const deadline = Date.now() + 2000;
            const check = () => {
              if (guard.getSnapshot().activeGlobal === 2) return resolve();
              if (Date.now() > deadline) return reject(new Error('timeout waiting for global slots'));
              setTimeout(check, 5);
            };
            check();
          });

          const reqC = await fetch(`${env.baseUrl}${route.path}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer token-user-c',
            },
            body: JSON.stringify(route.requestBody),
          });
          expect(reqC.status).toBe(429);
          expect((await reqC.json()).error).toBe('RATE_LIMIT_EXCEEDED');

          hold.release();
          expect((await reqA).status).toBe(200);
          expect((await reqB).status).toBe(200);

          await new Promise((r) => setTimeout(r, 15));
          expect(guard.getSnapshot()).toEqual({ activeGlobal: 0, activeUsers: 0 });
        } finally {
          await env.close();
        }
      });

      it('libera capacidade após erro na chamada Python e mantém rate limiting funcionando', async () => {
        stubMultiUserAuth();
        const guard = new SimulationConcurrencyGuard(2, 1);
        const env = await setupEnv(guard, 3);
        try {
          // 1ª chamada: erro no motor Python -> deve retornar 503/502 e liberar vaga
          env.setMode('python_error');
          const errRes = await fetch(`${env.baseUrl}${route.path}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer token-user-a',
            },
            body: JSON.stringify(route.requestBody),
          });
          expect([500, 502, 503]).toContain(errRes.status);
          expect(guard.getSnapshot()).toEqual({ activeGlobal: 0, activeUsers: 0 });

          // 2ª chamada: sucesso comprovando que a vaga foi liberada
          env.setMode('ok');
          const okRes1 = await fetch(`${env.baseUrl}${route.path}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer token-user-a',
            },
            body: JSON.stringify(route.requestBody),
          });
          expect(okRes1.status).toBe(200);
          expect(guard.getSnapshot()).toEqual({ activeGlobal: 0, activeUsers: 0 });

          // 3ª chamada: dentro da cota do rate limiter (max: 3)
          const okRes2 = await fetch(`${env.baseUrl}${route.path}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer token-user-a',
            },
            body: JSON.stringify(route.requestBody),
          });
          expect(okRes2.status).toBe(200);

          // 4ª chamada: excede rate limiter -> 429
          const rateLimitedRes = await fetch(`${env.baseUrl}${route.path}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer token-user-a',
            },
            body: JSON.stringify(route.requestBody),
          });
          expect(rateLimitedRes.status).toBe(429);
          expect(guard.getSnapshot()).toEqual({ activeGlobal: 0, activeUsers: 0 });
        } finally {
          await env.close();
        }
      });
    });
  }
});

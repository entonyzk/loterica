import http from 'node:http';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.ts';
import {
  SimulationConcurrencyGuard,
  createSimulationRouters,
} from '../../server/modules/math-bridge/simulations-router.ts';
import type { ModalityRuleRepository } from '../../server/modules/math-bridge/modality-validator.ts';
import { adminAuth } from '../../src/lib/firebase-admin.ts';
import * as dbUsers from '../../src/db/users.ts';

function buildValidMockRepo(overrides?: {
  megaUniverseMax?: number;
  megaDrawnCount?: number;
  megaModelType?: string;
  emptyTariffs?: boolean;
}): ModalityRuleRepository {
  return {
    async findLotteryById(id: number) {
      if (id === 1) return { id: 1, code: 'mega-sena', name: 'Mega-Sena', status: 'active' };
      if (id === 2) return { id: 2, code: 'lotofacil', name: 'Lotofácil', status: 'active' };
      if (id === 3) return { id: 3, code: 'quina', name: 'Quina', status: 'awaiting_rules' };
      return null;
    },
    async findLotteryByCode(code: string) {
      if (code === 'mega-sena') return { id: 1, code: 'mega-sena', name: 'Mega-Sena', status: 'active' };
      if (code === 'lotofacil') return { id: 2, code: 'lotofacil', name: 'Lotofácil', status: 'active' };
      if (code === 'quina') return { id: 3, code: 'quina', name: 'Quina', status: 'awaiting_rules' };
      return null;
    },
    async findRuleVersionsByLotteryId(lotteryTypeId: number) {
      if (lotteryTypeId === 1) {
        return [
          {
            id: 10,
            lotteryTypeId: 1,
            versionNumber: 2,
            minNumbersToChoose: 6,
            maxNumbersToChoose: 20,
            numberUniverseMin: 1,
            numberUniverseMax: overrides?.megaUniverseMax ?? 60,
            drawnNumbersCount: overrides?.megaDrawnCount ?? 6,
            mathModelType: overrides?.megaModelType ?? 'hypergeometric_single_group',
            prizeTiersConfig: [
              { hits: 6, tierName: 'Sena', tierOrder: 1, isMainPrize: true },
              { hits: 5, tierName: 'Quina', tierOrder: 2, isMainPrize: false },
              { hits: 4, tierName: 'Quadra', tierOrder: 3, isMainPrize: false },
            ],
            officialSource: 'Caixa Econômica Federal',
            isVerified: true,
            isLocked: false,
            validFrom: new Date('2022-11-01T00:00:00.000Z'),
            validTo: null,
          },
        ];
      }
      if (lotteryTypeId === 2) {
        return [
          {
            id: 20,
            lotteryTypeId: 2,
            versionNumber: 2,
            minNumbersToChoose: 15,
            maxNumbersToChoose: 20,
            numberUniverseMin: 1,
            numberUniverseMax: 25,
            drawnNumbersCount: 15,
            mathModelType: 'hypergeometric_single_group',
            prizeTiersConfig: [
              { hits: 15, tierName: '15 acertos', tierOrder: 1, isMainPrize: true },
              { hits: 14, tierName: '14 acertos', tierOrder: 2, isMainPrize: false },
              { hits: 13, tierName: '13 acertos', tierOrder: 3, isMainPrize: false },
              { hits: 12, tierName: '12 acertos', tierOrder: 4, isMainPrize: false },
              { hits: 11, tierName: '11 acertos', tierOrder: 5, isMainPrize: false },
            ],
            officialSource: 'Caixa Econômica Federal',
            isVerified: true,
            isLocked: false,
            validFrom: new Date('2020-09-01T00:00:00.000Z'),
            validTo: null,
          },
        ];
      }
      return [];
    },
    async findTariffVersionsByLotteryId(lotteryTypeId: number) {
      if (overrides?.emptyTariffs || lotteryTypeId !== 1) return [];
      return [
        {
          id: 100,
          lotteryTypeId: 1,
          versionNumber: 4,
          simpleBetPriceCents: 600,
          currency: 'BRL',
          validFrom: new Date('2025-07-10T00:00:00.000Z'),
          validTo: null,
          officialSource: 'Caixa Econômica Federal — R$ 6,00',
          sourceUrl: 'https://loterias.caixa.gov.br',
          isVerified: true,
          notes: 'Tarifa oficial vigente',
        },
      ];
    },
  };
}

function makeFakeSimulatePythonResponse(params: {
  lotteryCode?: string;
  universeSize?: number;
  drawnCount?: number;
  numSimulations?: number;
  seed?: string;
  considerOrder?: boolean;
  hasBet?: boolean;
  brokenHitSum?: boolean;
}) {
  const lotteryCode = params.lotteryCode ?? 'mega-sena';
  const universeSize = params.universeSize ?? 60;
  const drawnCount = params.drawnCount ?? 6;
  const numSimulations = params.numSimulations ?? 100;
  const seed = params.seed ?? '12345';

  const numberFrequencies = Array.from({ length: universeSize }, (_, idx) => ({
    number: idx + 1,
    simulated_count: idx === 0 ? numSimulations * drawnCount : 0,
    simulated_frequency: idx === 0 ? 1 : 0,
    simulated_percentage: idx === 0 ? 100 : 0,
    expected_count: (numSimulations * drawnCount) / universeSize,
    theoretical_probability: drawnCount / universeSize,
    theoretical_percentage: (drawnCount / universeSize) * 100,
    absolute_difference: 0,
    relative_difference_pct: 0,
    theoretical_standard_error: 0.01,
    empirical_standard_error: 0.01,
    confidence_interval: { confidence_level: 0.95 },
  }));

  const parityDistribution = [
    {
      even_count: 3,
      odd_count: 3,
      is_impossible: false,
      simulated_count: numSimulations,
      simulated_frequency: 1,
      theoretical_probability: 0.3,
    },
  ];

  const hitDistribution = params.hasBet
    ? [
        {
          hits: 0,
          is_impossible: false,
          simulated_count: params.brokenHitSum ? numSimulations - 1 : numSimulations,
          simulated_frequency: 1,
          theoretical_probability: 0.5,
        },
      ]
    : null;

  return {
    execution_source: 'python_fastapi_engine' as const,
    metadata: {
      execution_id: 'exec-1',
      lottery_code: lotteryCode,
      num_simulations: numSimulations,
      batch_size: Math.min(numSimulations, 25000),
      batches_executed: 1,
      seed,
      seed_auto_generated: false,
      executed_at_utc: '2025-08-01T12:00:00+00:00',
      engine_version: '1.1.0',
      python_version: '3.11.2',
      python_implementation: 'CPython',
      rng_algorithm: 'MersenneTwister',
      rng_generator_id: 'random.Random',
      execution_time_seconds: 0.01,
      simulations_per_second: 10000,
      peak_traced_memory_bytes: 0,
      config: {
        lottery_code: lotteryCode,
        universe_size: universeSize,
        drawn_count: drawnCount,
        num_simulations: numSimulations,
        batch_size: Math.min(numSimulations, 25000),
        seed,
        seed_auto_generated: false,
        chosen_count: params.hasBet ? 6 : null,
        reference_bet: params.hasBet ? [1, 2, 3, 4, 5, 6] : null,
        reference_bet_mode: params.hasBet ? 'canonical_subset_by_symmetry' : 'none',
        consider_order: Boolean(params.considerOrder),
        confidence_level: 0.95,
        observation_points: [numSimulations],
      },
      mathematical_parameters: {
        lottery_code: lotteryCode,
        universe_size: universeSize,
        drawn_count: drawnCount,
        total_draw_space_combinations: '50063860',
        order_matters: Boolean(params.considerOrder),
        sampling_without_replacement: true,
      },
      reproducibility_signature: 'a'.repeat(64),
      reproducibility_notice: 'Reprodutibilidade documentada.',
      independence_axiom_notice: 'Axioma.',
      monte_carlo_disclaimer: 'Aviso.',
    },
    number_frequencies: numberFrequencies,
    positional_frequencies: params.considerOrder
      ? Array.from({ length: drawnCount }, (_, idx) => ({ position: idx + 1, entries: [] }))
      : null,
    parity_distribution: parityDistribution,
    sum_statistics: { count: numSimulations, mean: 180 },
    even_count_statistics: { count: numSimulations, mean: 3 },
    hit_distribution: hitDistribution,
    hit_statistics: params.hasBet ? { count: numSimulations, mean: 0.6 } : null,
    theoretical_comparison: params.hasBet ? { total_variation_distance: 0.01 } : null,
    convergence_report: {
      summary: { checkpoints_count: 1 },
      checkpoints: [],
      convergence_disclaimer: 'Aviso de convergência.',
    },
  };
}

function makeFakeComparePythonResponse(params: {
  lotteryCode?: string;
  numSimulations?: number;
  seed?: string;
  independentStreams?: boolean;
  configNames?: string[];
}) {
  const names = params.configNames ?? ['A', 'B'];
  const numSimulations = params.numSimulations ?? 100;
  const seed = params.seed ?? '999';
  const indep = Boolean(params.independentStreams);

  const derivedSeeds = indep
    ? names.map((name, idx) => ({
        config_index: idx,
        name,
        derived_seed: String(1000 + idx),
        derivation_method: 'sha256_domain_separated',
        domain: 'lotus-mc',
      }))
    : [];

  return {
    execution_source: 'python_fastapi_engine' as const,
    comparison_id: 'cmp-1',
    lottery_code: params.lotteryCode ?? 'mega-sena',
    num_simulations: numSimulations,
    batch_size: Math.min(numSimulations, 25000),
    seed,
    same_draw_stream_for_comparison: !indep,
    comparison_methodology: indep ? 'independent_cryptographic_streams' : 'shared_paired_draw_stream',
    seed_derivation_method: indep ? 'sha256_domain_separated' : 'shared_base_seed',
    derived_seeds: derivedSeeds,
    executed_at_utc: '2025-08-01T12:00:00+00:00',
    engine_version: '1.1.0',
    python_version: '3.11.2',
    python_implementation: 'CPython',
    rng_algorithm: 'MersenneTwister',
    rng_generator_id: 'random.Random',
    execution_time_seconds: 0.02,
    track_memory_enabled: false,
    peak_traced_memory_bytes: 0,
    memory_tracking_scope: 'disabled',
    configurations: names.map((name, idx) => ({
      configuration: {
        name,
        chosen_count: 6 + idx,
        reference_bet: null,
        reference_bet_mode: 'canonical_subset_by_symmetry',
      },
      execution_id: `exec-${idx}`,
      seed_used: indep ? String(1000 + idx) : seed,
      seed_derivation_method: indep ? 'sha256_domain_separated' : 'shared_base_seed',
      seed_domain: indep ? 'lotus-mc' : null,
      reproducibility_signature: 'b'.repeat(64),
      processing_time_seconds: 0.01,
      hit_statistics: { count: numSimulations, mean: 0.6 },
      hit_distribution: [
        {
          hits: 0,
          is_impossible: false,
          simulated_count: numSimulations,
          simulated_frequency: 1,
          theoretical_probability: 0.5,
        },
      ],
      theoretical_comparison: { total_variation_distance: 0.01 },
      convergence_summary: { checkpoints_count: 1 },
    })),
    reproducibility_notice: 'Aviso.',
    independence_axiom_notice: 'Axioma.',
    monte_carlo_disclaimer: 'Disclaimer.',
  };
}

function makeFakeScenarioPythonResponse(params: {
  lotteryCode?: string;
  numSimulations?: number;
  baseSeed?: string;
  configNames?: string[];
  costAvailable?: boolean;
}) {
  const names = params.configNames ?? ['S6', 'S7'];
  const numSimulations = params.numSimulations ?? 100;
  const baseSeed = params.baseSeed ?? '2025';
  const costAvailable = params.costAvailable ?? true;

  return {
    execution_source: 'python_fastapi_engine' as const,
    comparison_id: 'scen-1',
    lottery_code: params.lotteryCode ?? 'mega-sena',
    num_simulations: numSimulations,
    batch_size: Math.min(numSimulations, 25000),
    base_seed: baseSeed,
    seed_auto_generated: false,
    derived_seeds: [],
    comparison_methodology: 'shared_paired_draw_stream',
    same_draw_stream_for_comparison: true,
    seed_derivation_method: 'shared_base_seed',
    engine_version: '1.1.0',
    scenario_lab_version: '1.0.0',
    python_version: '3.11.2',
    python_implementation: 'CPython',
    rng_algorithm: 'MersenneTwister',
    rng_generator_id: 'random.Random',
    executed_at_utc: '2025-08-01T12:00:00+00:00',
    execution_time_seconds: 0.02,
    track_memory_enabled: false,
    peak_traced_memory_bytes: 0,
    memory_tracking_scope: 'disabled',
    reproducibility_signature: 'c'.repeat(64),
    individual_results: names.map((name, idx) => ({
      name,
      lottery_code: params.lotteryCode ?? 'mega-sena',
      chosen_count: 6 + idx,
      reference_bet: null,
      reference_bet_mode: 'canonical_subset_by_symmetry',
      equivalent_simple_combinations: idx === 0 ? 1 : 7,
      execution_id: `exec-${idx}`,
      seed_used: baseSeed,
      seed_derivation_method: 'shared_base_seed',
      seed_domain: null,
      reproducibility_signature: 'd'.repeat(64),
      processing_time_seconds: 0.01,
      hit_statistics: { count: numSimulations, mean: 0.6 },
      hit_distribution: [
        {
          hits: 0,
          is_impossible: false,
          simulated_count: numSimulations,
          simulated_frequency: 1,
          theoretical_probability: 0.5,
        },
      ],
      theoretical_comparison: { total_variation_distance: 0.01 },
      combinatorial_coverage: { space_coverage_percentage: 0.0001 },
      cost_analysis: { cost_available: costAvailable },
    })),
    coverage_analysis: { configurations_count: names.length },
    overlap_analysis: { has_explicit_bets: false },
    cost_analysis: {
      lottery_code: params.lotteryCode ?? 'mega-sena',
      reference_datetime_utc: '2025-08-01T00:00:00+00:00',
      cost_available: costAvailable,
      cost_unavailable_reason: costAvailable ? null : 'Sem tarifa vigente.',
      tariff_applied: costAvailable
        ? {
            version_number: 4,
            simple_bet_price_cents: 600,
            is_verified: true,
          }
        : null,
    },
    theoretical_and_simulated_comparison: names.map((name) => ({ name })),
    methodological_notices: {
      comparison_methodology: 'Pareado.',
    },
  };
}

async function startHttpServer(appOrHandler: express.Express | http.RequestListener) {
  const server = http.createServer(appOrHandler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  return {
    server,
    url: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function mockAuthenticatedUser(options?: {
  uid?: string;
  role?: 'user' | 'admin' | 'super_admin';
  status?: 'active' | 'suspended';
}) {
  const uid = options?.uid ?? 'uid-test-1';
  const role = options?.role ?? 'user';
  const status = options?.status ?? 'active';

  vi.spyOn(adminAuth, 'verifyIdToken').mockImplementation(async (token: string) => {
    if (token === 'invalid') throw new Error('invalid-token');
    const resolvedUid = token.startsWith('token-') ? token.slice('token-'.length) : uid;
    return {
      uid: resolvedUid,
      email: `${resolvedUid}@lotus.test`,
      email_verified: true,
      name: `User ${resolvedUid}`,
    } as never;
  });

  vi.spyOn(dbUsers, 'getOrCreateUser').mockImplementation(async (targetUid: string) => ({
    id: 1,
    uid: targetUid,
    name: `User ${targetUid}`,
    email: `${targetUid}@lotus.test`,
    status,
    role,
    createdAt: new Date(),
    updatedAt: new Date(),
  }));
}

function buildTestExpressApp(
  repo: ModalityRuleRepository = buildValidMockRepo(),
  guard: SimulationConcurrencyGuard = new SimulationConcurrencyGuard()
) {
  const app = express();
  app.use(express.json());
  const { simulationsRouter, scenariosRouter } = createSimulationRouters(repo, guard);
  app.use('/api/simulations', simulationsRouter);
  app.use('/api/scenarios', scenariosRouter);
  return app;
}

describe('Unitários — Etapa 5.3 Fase 2: Bridge Node.js Monte Carlo e Laboratório de Cenários', () => {
  const originalMathUrl = process.env.MATH_ENGINE_URL;
  const originalSimTimeout = process.env.MATH_ENGINE_SIMULATION_TIMEOUT_MS;
  const originalServiceToken = process.env.MATH_ENGINE_INTERNAL_TOKEN;
  const cleanupServers: Array<() => Promise<void>> = [];

  beforeEach(() => {
    process.env.MATH_ENGINE_INTERNAL_TOKEN = 'lotus-test-service-token-0123456789abcdef';
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    while (cleanupServers.length > 0) {
      const fn = cleanupServers.pop();
      if (fn) await fn();
    }
    if (originalMathUrl === undefined) delete process.env.MATH_ENGINE_URL;
    else process.env.MATH_ENGINE_URL = originalMathUrl;
    if (originalSimTimeout === undefined) delete process.env.MATH_ENGINE_SIMULATION_TIMEOUT_MS;
    else process.env.MATH_ENGINE_SIMULATION_TIMEOUT_MS = originalSimTimeout;
    if (originalServiceToken === undefined) delete process.env.MATH_ENGINE_INTERNAL_TOKEN;
    else process.env.MATH_ENGINE_INTERNAL_TOKEN = originalServiceToken;
  });

  it('rejeita requisições sem token (401), token inválido (401) e conta suspensa (403)', async () => {
    const app = buildTestExpressApp();
    const srv = await startHttpServer(app);
    cleanupServers.push(srv.close);

    const noAuth = await fetch(`${srv.url}/api/simulations/monte-carlo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lotteryCode: 'mega-sena', numSimulations: 50 }),
    });
    expect(noAuth.status).toBe(401);

    mockAuthenticatedUser({ status: 'active' });
    const badToken = await fetch(`${srv.url}/api/simulations/monte-carlo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer invalid',
      },
      body: JSON.stringify({ lotteryCode: 'mega-sena', numSimulations: 50 }),
    });
    expect(badToken.status).toBe(401);

    vi.restoreAllMocks();
    mockAuthenticatedUser({ status: 'suspended' });
    const suspended = await fetch(`${srv.url}/api/simulations/monte-carlo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid',
      },
      body: JSON.stringify({ lotteryCode: 'mega-sena', numSimulations: 50 }),
    });
    expect(suspended.status).toBe(403);
    expect((await suspended.json()).error).toBe('ACCOUNT_SUSPENDED');
  });

  it('valida estritamente payloads inválidos: seed numérica/zeros à esquerda, limites síncronos, referenceDate e campos extras (400)', async () => {
    mockAuthenticatedUser();
    const app = buildTestExpressApp();
    const srv = await startHttpServer(app);
    cleanupServers.push(srv.close);

    const invalidCases: Array<{ path: string; body: unknown }> = [
      // numeric seed rejected
      {
        path: '/api/simulations/monte-carlo',
        body: { lotteryCode: 'mega-sena', numSimulations: 100, seed: 12345 },
      },
      // leading zeros seed rejected
      {
        path: '/api/simulations/monte-carlo',
        body: { lotteryCode: 'mega-sena', numSimulations: 100, seed: '0123' },
      },
      // seed > 2^63-1 rejected
      {
        path: '/api/simulations/monte-carlo',
        body: {
          lotteryCode: 'mega-sena',
          numSimulations: 100,
          seed: '9223372036854775808',
        },
      },
      // single sync cap > 1_000_000 rejected
      {
        path: '/api/simulations/monte-carlo',
        body: { lotteryCode: 'mega-sena', numSimulations: 1_000_001 },
      },
      // observationPoints > 12 rejected
      {
        path: '/api/simulations/monte-carlo',
        body: {
          lotteryCode: 'mega-sena',
          numSimulations: 100,
          observationPoints: Array.from({ length: 13 }, (_, i) => i + 1),
        },
      },
      // extra unknown field rejected
      {
        path: '/api/simulations/monte-carlo',
        body: { lotteryCode: 'mega-sena', numSimulations: 100, extra: true },
      },
      // compare sync cap > 500_000 rejected
      {
        path: '/api/simulations/compare',
        body: {
          lotteryCode: 'mega-sena',
          configurations: [{ name: 'A', chosenCount: 6 }],
          numSimulations: 500_001,
        },
      },
      // independentStreams work > 1_000_000 rejected
      {
        path: '/api/simulations/compare',
        body: {
          lotteryCode: 'mega-sena',
          configurations: [
            { name: 'A', chosenCount: 6 },
            { name: 'B', chosenCount: 7 },
            { name: 'C', chosenCount: 8 },
          ],
          numSimulations: 400_000,
          independentStreams: true,
        },
      },
      // ScenarioLab invalid calendar date
      {
        path: '/api/scenarios/compare',
        body: {
          lotteryCode: 'mega-sena',
          configurations: [{ name: 'A', chosenCount: 6 }],
          numSimulations: 100,
          referenceDate: '2025-02-30',
        },
      },
      // ScenarioLab betCostCents forbidden
      {
        path: '/api/scenarios/compare',
        body: {
          lotteryCode: 'mega-sena',
          configurations: [{ name: 'A', chosenCount: 6, betCostCents: 600 }],
          numSimulations: 100,
        },
      },
    ];

    for (const c of invalidCases) {
      const res = await fetch(`${srv.url}${c.path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-u1',
        },
        body: JSON.stringify(c.body),
      });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('VALIDATION_ERROR');
    }
  });

  it('restringe trackMemory a administradores (403) e limite de 100.000 simulações (400)', async () => {
    mockAuthenticatedUser({ role: 'user' });
    const app = buildTestExpressApp();
    const srv = await startHttpServer(app);
    cleanupServers.push(srv.close);

    const nonAdmin = await fetch(`${srv.url}/api/simulations/monte-carlo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-u1',
      },
      body: JSON.stringify({
        lotteryCode: 'mega-sena',
        numSimulations: 100,
        trackMemory: true,
      }),
    });
    expect(nonAdmin.status).toBe(403);
    expect((await nonAdmin.json()).error).toBe('FORBIDDEN');

    vi.restoreAllMocks();
    mockAuthenticatedUser({ role: 'admin' });
    const adminOverLimit = await fetch(`${srv.url}/api/simulations/monte-carlo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-admin',
      },
      body: JSON.stringify({
        lotteryCode: 'mega-sena',
        numSimulations: 100_001,
        trackMemory: true,
      }),
    });
    expect(adminOverLimit.status).toBe(400);
    expect((await adminOverLimit.json()).error).toBe('VALIDATION_ERROR');
  });

  it('detecta divergência entre regra vigente no PostgreSQL e espelho Python (409 MODALITY_RULE_CONFLICT)', async () => {
    mockAuthenticatedUser();
    const conflictRepo = buildValidMockRepo({ megaDrawnCount: 7 });
    const app = buildTestExpressApp(conflictRepo);
    const srv = await startHttpServer(app);
    cleanupServers.push(srv.close);

    const res = await fetch(`${srv.url}/api/simulations/monte-carlo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-u1',
      },
      body: JSON.stringify({ lotteryCode: 'mega-sena', numSimulations: 100 }),
    });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('MODALITY_RULE_CONFLICT');
  });

  it('retorna 501 para modalidade catalogada não implementada (quina) e 404 para modalidade desconhecida', async () => {
    mockAuthenticatedUser();
    const app = buildTestExpressApp();
    const srv = await startHttpServer(app);
    cleanupServers.push(srv.close);

    const quinaRes = await fetch(`${srv.url}/api/simulations/monte-carlo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-u1',
      },
      body: JSON.stringify({ lotteryCode: 'quina', numSimulations: 100 }),
    });
    expect(quinaRes.status).toBe(501);
    expect((await quinaRes.json()).error).toBe('MATH_MODEL_NOT_IMPLEMENTED');

    const unknownRes = await fetch(`${srv.url}/api/simulations/monte-carlo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-u1',
      },
      body: JSON.stringify({ lotteryCode: 'desconhecida', numSimulations: 100 }),
    });
    expect(unknownRes.status).toBe(404);
    expect((await unknownRes.json()).error).toBe('LOTTERY_NOT_SUPPORTED');
  });

  it('encaminha tariff_records do PostgreSQL (inclusive [] sem fallback) e valida payload ScenarioLab', async () => {
    mockAuthenticatedUser();
    const capturedBodies: Array<Record<string, unknown>> = [];

    const pythonSrv = await startHttpServer((req: http.IncomingMessage, res: http.ServerResponse) => {
      let body = '';
      req.on('data', (chunk: Buffer | string) => (body += chunk));
      req.on('end', () => {
        const parsed = JSON.parse(body);
        capturedBodies.push(parsed);
        const hasTariffs = Array.isArray(parsed.tariff_records) && parsed.tariff_records.length > 0;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(
            makeFakeScenarioPythonResponse({
              numSimulations: parsed.num_simulations,
              baseSeed: parsed.seed ?? '2025',
              configNames: parsed.configurations.map((c: { name: string }) => c.name),
              costAvailable: hasTariffs,
            })
          )
        );
      });
    });
    cleanupServers.push(pythonSrv.close);
    process.env.MATH_ENGINE_URL = pythonSrv.url;

    // 1. Com tarifa no PostgreSQL
    const appWithTariff = buildTestExpressApp(buildValidMockRepo({ emptyTariffs: false }));
    const srv1 = await startHttpServer(appWithTariff);
    cleanupServers.push(srv1.close);

    const resWithTariff = await fetch(`${srv1.url}/api/scenarios/compare`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-u1',
      },
      body: JSON.stringify({
        lotteryCode: 'mega-sena',
        configurations: [
          { name: 'S6', chosenCount: 6 },
          { name: 'S7', chosenCount: 7 },
        ],
        numSimulations: 100,
        seed: '9223372036854775807',
        referenceDate: '2025-08-01T12:00:00Z',
      }),
    });
    expect(resWithTariff.status).toBe(200);
    const json1 = await resWithTariff.json();
    expect(json1.base_seed).toBe('9223372036854775807');
    expect(json1.seedText).toBe('9223372036854775807');
    expect(json1.cost_analysis.cost_available).toBe(true);
    expect(Array.isArray(capturedBodies[0].tariff_records)).toBe(true);
    expect((capturedBodies[0].tariff_records as Array<{ is_verified: boolean }>)[0].is_verified).toBe(true);

    // 2. Sem tarifa no PostgreSQL -> envia tariff_records: [] explícito (sem fallback)
    const appNoTariff = buildTestExpressApp(buildValidMockRepo({ emptyTariffs: true }));
    const srv2 = await startHttpServer(appNoTariff);
    cleanupServers.push(srv2.close);

    const resNoTariff = await fetch(`${srv2.url}/api/scenarios/compare`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-u2',
      },
      body: JSON.stringify({
        lotteryCode: 'mega-sena',
        configurations: [
          { name: 'S6', chosenCount: 6 },
          { name: 'S7', chosenCount: 7 },
        ],
        numSimulations: 100,
        seed: '42',
      }),
    });
    expect(resNoTariff.status).toBe(200);
    const json2 = await resNoTariff.json();
    expect(capturedBodies[1].tariff_records).toEqual([]);
    expect(json2.cost_analysis.cost_available).toBe(false);
  });

  it('mapeia erros upstream do Python: 503 offline, 504 timeout, 502 contrato/integridade e 422', async () => {
    mockAuthenticatedUser();
    const app = buildTestExpressApp();
    const srv = await startHttpServer(app);
    cleanupServers.push(srv.close);

    // 1. Sem MATH_ENGINE_URL -> 503
    delete process.env.MATH_ENGINE_URL;
    const noUrlRes = await fetch(`${srv.url}/api/simulations/monte-carlo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-u1',
      },
      body: JSON.stringify({ lotteryCode: 'mega-sena', numSimulations: 100 }),
    });
    expect(noUrlRes.status).toBe(503);

    // 2. Timeout -> 504
    process.env.MATH_ENGINE_SIMULATION_TIMEOUT_MS = '120';
    const slowSrv = await startHttpServer((_req: http.IncomingMessage, res: http.ServerResponse) => {
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(makeFakeSimulatePythonResponse({})));
      }, 400);
    });
    cleanupServers.push(slowSrv.close);
    process.env.MATH_ENGINE_URL = slowSrv.url;

    const timeoutRes = await fetch(`${srv.url}/api/simulations/monte-carlo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-u1',
      },
      body: JSON.stringify({ lotteryCode: 'mega-sena', numSimulations: 100 }),
    });
    expect(timeoutRes.status).toBe(504);
    expect((await timeoutRes.json()).error).toBe('MATH_ENGINE_TIMEOUT');

    // 3. Integridade quebrada (soma de hit_distribution != num_simulations) -> 502
    process.env.MATH_ENGINE_SIMULATION_TIMEOUT_MS = '5000';
    const brokenSrv = await startHttpServer((_req: http.IncomingMessage, res: http.ServerResponse) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify(
          makeFakeSimulatePythonResponse({
            numSimulations: 100,
            hasBet: true,
            brokenHitSum: true,
          })
        )
      );
    });
    cleanupServers.push(brokenSrv.close);
    process.env.MATH_ENGINE_URL = brokenSrv.url;

    const integrityRes = await fetch(`${srv.url}/api/simulations/monte-carlo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-u1',
      },
      body: JSON.stringify({
        lotteryCode: 'mega-sena',
        numSimulations: 100,
        chosenCount: 6,
      }),
    });
    expect(integrityRes.status).toBe(502);
    expect((await integrityRes.json()).error).toBe('MATH_ENGINE_INTEGRITY_ERROR');

    // 4. Resposta 422 do Python -> repassada como 422
    const valErrSrv = await startHttpServer((_req: http.IncomingMessage, res: http.ServerResponse) => {
      res.writeHead(422, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ detail: 'Rejeitado pelo Pydantic.' }));
    });
    cleanupServers.push(valErrSrv.close);
    process.env.MATH_ENGINE_URL = valErrSrv.url;

    const py422 = await fetch(`${srv.url}/api/simulations/monte-carlo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-u1',
      },
      body: JSON.stringify({ lotteryCode: 'mega-sena', numSimulations: 100 }),
    });
    expect(py422.status).toBe(422);
  });

  it('impõe semáforo de concorrência local (máx 1 por usuário e máx 4 globais) e libera slots em finally', async () => {
    mockAuthenticatedUser();
    let releasePending!: () => void;
    const holdGate = new Promise<void>((resolve) => {
      releasePending = resolve;
    });
    let inFlight = 0;

    const heldPythonSrv = await startHttpServer((req: http.IncomingMessage, res: http.ServerResponse) => {
      let body = '';
      req.on('data', (chunk: Buffer | string) => (body += chunk));
      req.on('end', async () => {
        inFlight += 1;
        await holdGate;
        const parsed = JSON.parse(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(
            makeFakeSimulatePythonResponse({
              numSimulations: parsed.num_simulations,
              seed: parsed.seed ?? '1',
            })
          )
        );
      });
    });
    cleanupServers.push(heldPythonSrv.close);
    process.env.MATH_ENGINE_URL = heldPythonSrv.url;

    const guard = new SimulationConcurrencyGuard(4, 1);
    const app = buildTestExpressApp(buildValidMockRepo(), guard);
    const srv = await startHttpServer(app);
    cleanupServers.push(srv.close);

    // Dispara 4 usuários distintos simultaneamente para preencher o teto global (4/4)
    const pUsers = ['u1', 'u2', 'u3', 'u4'].map((uid) =>
      fetch(`${srv.url}/api/simulations/monte-carlo`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer token-${uid}`,
        },
        body: JSON.stringify({ lotteryCode: 'mega-sena', numSimulations: 100, seed: '1' }),
      })
    );

    // Aguarda os 4 chegarem ao servidor Python simulado
    await vi.waitFor(() => expect(inFlight).toBe(4), { timeout: 2000 });

    // 2a requisição simultânea do mesmo usuário u1 -> 429
    const sameUserRes = await fetch(`${srv.url}/api/simulations/monte-carlo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-u1',
      },
      body: JSON.stringify({ lotteryCode: 'mega-sena', numSimulations: 100, seed: '1' }),
    });
    expect(sameUserRes.status).toBe(429);

    // 5o usuário distinto além do teto global -> 429
    const fifthUserRes = await fetch(`${srv.url}/api/simulations/monte-carlo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-u5',
      },
      body: JSON.stringify({ lotteryCode: 'mega-sena', numSimulations: 100, seed: '1' }),
    });
    expect(fifthUserRes.status).toBe(429);

    releasePending();
    const responses = await Promise.all(pUsers);
    for (const r of responses) {
      expect(r.status).toBe(200);
    }
    expect(guard.getSnapshot()).toEqual({ activeGlobal: 0, activeUsers: 0 });
  });

  it('impõe rate limit de simulações pesadas (> 100.000) após 3 requisições e preserva POST /api/simulations e /api/analyses em 501', async () => {
    mockAuthenticatedUser();
    const pythonSrv = await startHttpServer((req: http.IncomingMessage, res: http.ServerResponse) => {
      let body = '';
      req.on('data', (chunk: Buffer | string) => (body += chunk));
      req.on('end', () => {
        const parsed = JSON.parse(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (req.url === '/v1/monte-carlo/compare') {
          res.end(
            JSON.stringify(
              makeFakeComparePythonResponse({
                numSimulations: parsed.num_simulations,
                seed: parsed.seed ?? '1',
                independentStreams: parsed.independent_streams,
              })
            )
          );
        } else {
          res.end(
            JSON.stringify(
              makeFakeSimulatePythonResponse({
                numSimulations: parsed.num_simulations,
                seed: parsed.seed ?? '1',
              })
            )
          );
        }
      });
    });
    cleanupServers.push(pythonSrv.close);
    process.env.MATH_ENGINE_URL = pythonSrv.url;

    const app = buildTestExpressApp();
    const srv = await startHttpServer(app);
    cleanupServers.push(srv.close);

    for (let i = 0; i < 3; i++) {
      const okHeavy = await fetch(`${srv.url}/api/simulations/monte-carlo`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-heavy-user',
        },
        body: JSON.stringify({
          lotteryCode: 'mega-sena',
          numSimulations: 150_000,
          seed: String(i + 1),
        }),
      });
      expect(okHeavy.status).toBe(200);
    }

    const fourthHeavy = await fetch(`${srv.url}/api/simulations/monte-carlo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-heavy-user',
      },
      body: JSON.stringify({
        lotteryCode: 'mega-sena',
        numSimulations: 150_000,
        seed: '99',
      }),
    });
    expect(fourthHeavy.status).toBe(429);

    // Preservação estrita dos placeholders 501 e OpenAPI na app principal
    const fullApp = createApp();
    const fullSrv = await startHttpServer(fullApp);
    cleanupServers.push(fullSrv.close);

    const sim501 = await fetch(`${fullSrv.url}/api/simulations`, { method: 'POST' });
    expect(sim501.status).toBe(501);
    expect((await sim501.json()).error).toBe('NOT_IMPLEMENTED');

    const ana501 = await fetch(`${fullSrv.url}/api/analyses`, { method: 'POST' });
    expect(ana501.status).toBe(501);
    expect((await ana501.json()).error).toBe('NOT_IMPLEMENTED');

    const openapiUnauth = await fetch(`${fullSrv.url}/api/docs/openapi.json`);
    expect(openapiUnauth.status).toBe(401);

    const openapiRes = await fetch(`${fullSrv.url}/api/docs/openapi.json`, {
      headers: { Authorization: 'Bearer token-heavy-user' },
    });
    expect(openapiRes.status).toBe(200);
    const openapi = await openapiRes.json();
    expect(openapi.paths['/api/simulations/monte-carlo'].post['x-lotus-status']).toBe('implemented');
    expect(openapi.paths['/api/simulations/compare'].post['x-lotus-status']).toBe('implemented');
    expect(openapi.paths['/api/scenarios/compare'].post['x-lotus-status']).toBe('implemented');
    expect(openapi.paths['/api/simulations'].post['x-lotus-status']).toBe('deprecated');
    expect(openapi.paths['/api/analyses'].post['x-lotus-status']).toBe('deprecated');

    // Compare endpoint smoke check
    const cmpRes = await fetch(`${srv.url}/api/simulations/compare`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-cmp-user',
      },
      body: JSON.stringify({
        lotteryCode: 'mega-sena',
        configurations: [
          { name: 'A', chosenCount: 6 },
          { name: 'B', chosenCount: 7 },
        ],
        numSimulations: 100,
        seed: '999',
        independentStreams: true,
      }),
    });
    expect(cmpRes.status).toBe(200);
    const cmpJson = await cmpRes.json();
    expect(cmpJson.seed).toBe('999');
    expect(cmpJson.derived_seeds).toHaveLength(2);
  });
});

import http from 'node:http';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.ts';
import { db } from '../../src/db/index.ts';
import {
  lotteryRuleVersions,
  lotteryTypes,
  simulations,
  users,
} from '../../src/db/schema.ts';
import { adminAuth } from '../../src/lib/firebase-admin.ts';
import { ensureInitialCatalogSeeded } from '../../src/db/seed-catalog.ts';
import { assertExclusiveDisposableTestDatabase } from './test-db-guard.ts';

function buildControlledPythonResponse(path: string, payload: Record<string, unknown>) {
  const numSimulations = Number(payload.num_simulations ?? 100);
  const lotteryCode = String(payload.lottery_code ?? 'mega-sena');
  const universeSize = lotteryCode === 'lotofacil' ? 25 : 60;
  const drawnCount = lotteryCode === 'lotofacil' ? 15 : 6;

  if (path === '/v1/monte-carlo/simulate') {
    const seed = typeof payload.seed === 'string' ? payload.seed : '123456';
    return {
      execution_source: 'python_fastapi_engine',
      metadata: {
        execution_id: 'int-mc-1',
        lottery_code: lotteryCode,
        num_simulations: numSimulations,
        batch_size: Math.min(numSimulations, 25000),
        batches_executed: 1,
        seed,
        seed_auto_generated: payload.seed === undefined,
        executed_at_utc: '2025-08-01T00:00:00+00:00',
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
          seed_auto_generated: payload.seed === undefined,
          chosen_count: (payload.chosen_count as number | undefined) ?? null,
          reference_bet: (payload.reference_bet as number[] | undefined) ?? null,
          reference_bet_mode: payload.chosen_count ? 'canonical_subset_by_symmetry' : 'none',
          consider_order: Boolean(payload.consider_order),
          confidence_level: Number(payload.confidence_level ?? 0.95),
          observation_points: [numSimulations],
        },
        mathematical_parameters: {
          lottery_code: lotteryCode,
          universe_size: universeSize,
          drawn_count: drawnCount,
          total_draw_space_combinations: '50063860',
          order_matters: Boolean(payload.consider_order),
          sampling_without_replacement: true,
        },
        reproducibility_signature: 'e'.repeat(64),
        reproducibility_notice: 'Reprodutibilidade documentada.',
        independence_axiom_notice: 'Axioma.',
        monte_carlo_disclaimer: 'Disclaimer.',
      },
      number_frequencies: Array.from({ length: universeSize }, (_, idx) => ({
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
      })),
      positional_frequencies: null,
      parity_distribution: [
        {
          even_count: 3,
          odd_count: 3,
          is_impossible: false,
          simulated_count: numSimulations,
          simulated_frequency: 1,
          theoretical_probability: 0.3,
        },
      ],
      sum_statistics: { count: numSimulations, mean: 180 },
      even_count_statistics: { count: numSimulations, mean: 3 },
      hit_distribution:
        payload.chosen_count || payload.reference_bet
          ? [
              {
                hits: 0,
                is_impossible: false,
                simulated_count: numSimulations,
                simulated_frequency: 1,
                theoretical_probability: 0.5,
              },
            ]
          : null,
      hit_statistics: payload.chosen_count || payload.reference_bet ? { count: numSimulations } : null,
      theoretical_comparison:
        payload.chosen_count || payload.reference_bet ? { total_variation_distance: 0.01 } : null,
      convergence_report: {
        summary: { checkpoints_count: 1 },
        checkpoints: [],
        convergence_disclaimer: 'Disclaimer.',
      },
    };
  }

  if (path === '/v1/monte-carlo/compare') {
    const seed = typeof payload.seed === 'string' ? payload.seed : '654321';
    const configs = (payload.configurations as Array<{ name: string; chosen_count?: number }>) ?? [];
    const independent = Boolean(payload.independent_streams);
    return {
      execution_source: 'python_fastapi_engine',
      comparison_id: 'int-mc-cmp-1',
      lottery_code: lotteryCode,
      num_simulations: numSimulations,
      batch_size: Math.min(numSimulations, 25000),
      seed,
      same_draw_stream_for_comparison: !independent,
      comparison_methodology: independent ? 'independent_streams' : 'shared_paired_draw_stream',
      seed_derivation_method: independent ? 'sha256_domain_separation' : 'shared_base_seed',
      derived_seeds: independent
        ? configs.map((c, idx) => ({
            config_index: idx,
            name: c.name,
            derived_seed: String(BigInt(seed) - BigInt(idx + 1)),
            derivation_method: 'sha256_domain_separation',
            domain: `lotus:mc:${idx}`,
          }))
        : [],
      executed_at_utc: '2025-08-01T00:00:00+00:00',
      engine_version: '1.1.0',
      python_version: '3.11.2',
      python_implementation: 'CPython',
      rng_algorithm: 'MersenneTwister',
      rng_generator_id: 'random.Random',
      execution_time_seconds: 0.01,
      track_memory_enabled: false,
      peak_traced_memory_bytes: 0,
      memory_tracking_scope: 'disabled',
      configurations: configs.map((c, idx) => ({
        configuration: {
          name: c.name,
          chosen_count: c.chosen_count ?? 6,
          reference_bet: null,
          reference_bet_mode: 'canonical_subset_by_symmetry',
        },
        execution_id: `int-cmp-exec-${idx}`,
        seed_used: independent ? String(BigInt(seed) - BigInt(idx + 1)) : seed,
        seed_derivation_method: independent ? 'sha256_domain_separation' : 'shared_base_seed',
        seed_domain: independent ? `lotus:mc:${idx}` : null,
        reproducibility_signature: 'd'.repeat(64),
        processing_time_seconds: 0.01,
        hit_statistics: { count: numSimulations },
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
      })),
      reproducibility_notice: 'Reprodutibilidade documentada.',
      independence_axiom_notice: 'Axioma.',
      monte_carlo_disclaimer: 'Disclaimer.',
    };
  }

  const baseSeed = typeof payload.seed === 'string' ? payload.seed : '654321';
  const configs = (payload.configurations as Array<{ name: string; chosen_count?: number }>) ?? [];
  const tariffs =
    (payload.tariff_records as Array<{
      version_number: number;
      simple_bet_price_cents: number | null;
      valid_from: string;
      valid_to: string | null;
      is_verified: boolean;
    }>) ?? [];
  const refDateMs = payload.reference_date
    ? Date.parse(String(payload.reference_date))
    : Date.now();
  const activeTariff = tariffs.find((t) => {
    if (!t.is_verified || !t.simple_bet_price_cents || t.simple_bet_price_cents <= 0) return false;
    const fromMs = Date.parse(t.valid_from);
    const toMs = t.valid_to ? Date.parse(t.valid_to) : Number.POSITIVE_INFINITY;
    return fromMs <= refDateMs && refDateMs < toMs;
  });

  return {
    execution_source: 'python_fastapi_engine',
    comparison_id: 'int-scen-1',
    lottery_code: lotteryCode,
    num_simulations: numSimulations,
    batch_size: Math.min(numSimulations, 25000),
    base_seed: baseSeed,
    seed_auto_generated: payload.seed === undefined,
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
    executed_at_utc: '2025-08-01T00:00:00+00:00',
    execution_time_seconds: 0.02,
    track_memory_enabled: false,
    peak_traced_memory_bytes: 0,
    memory_tracking_scope: 'disabled',
    reproducibility_signature: 'f'.repeat(64),
    individual_results: configs.map((c, idx) => ({
      name: c.name,
      lottery_code: lotteryCode,
      chosen_count: c.chosen_count ?? 6,
      reference_bet: null,
      reference_bet_mode: 'canonical_subset_by_symmetry',
      equivalent_simple_combinations: 1,
      execution_id: `int-exec-${idx}`,
      seed_used: baseSeed,
      seed_derivation_method: 'shared_base_seed',
      seed_domain: null,
      reproducibility_signature: 'f'.repeat(64),
      processing_time_seconds: 0.01,
      hit_statistics: { count: numSimulations },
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
      cost_analysis: { cost_available: Boolean(activeTariff) },
    })),
    coverage_analysis: { configurations_count: configs.length },
    overlap_analysis: { has_explicit_bets: false },
    cost_analysis: {
      lottery_code: lotteryCode,
      reference_datetime_utc: new Date(refDateMs).toISOString(),
      cost_available: Boolean(activeTariff),
      cost_unavailable_reason: activeTariff ? null : 'Sem tarifa verificada vigente.',
      tariff_applied: activeTariff
        ? {
            version_number: activeTariff.version_number,
            simple_bet_price_cents: activeTariff.simple_bet_price_cents,
            is_verified: true,
          }
        : null,
    },
    theoretical_and_simulated_comparison: configs.map((c) => ({ name: c.name })),
    methodological_notices: { comparison_methodology: 'Pareado.' },
  };
}

describe('Integração — Fluxo Completo Monte Carlo e ScenarioLab (Node + PostgreSQL + Python HTTP)', () => {
  let nodeServer: http.Server;
  let pythonFallbackServer: http.Server | undefined;
  let baseUrl = '';
  let testDbVerified = false;
  const originalMathUrl = process.env.MATH_ENGINE_URL;
  const originalServiceToken = process.env.MATH_ENGINE_INTERNAL_TOKEN;
  const createdTestUids: string[] = [];
  const createdTestLotteryIds: number[] = [];

  beforeAll(async () => {
    await assertExclusiveDisposableTestDatabase();
    testDbVerified = true;
    await ensureInitialCatalogSeeded();

    let useLivePython = false;
    const configuredUrl = process.env.MATH_ENGINE_URL?.trim();
    if (configuredUrl) {
      try {
        const probeToken = process.env.MATH_ENGINE_INTERNAL_TOKEN?.trim();
        const health = await fetch(`${configuredUrl.replace(/\/+$/, '')}/health`, {
          headers: probeToken ? { 'X-Lotus-Service-Token': probeToken } : undefined,
          signal: AbortSignal.timeout(1000),
        });
        useLivePython = health.ok;
      } catch {
        useLivePython = false;
      }
    }

    if (!useLivePython) {
      pythonFallbackServer = http.createServer((req, res) => {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
          const parsed = body ? JSON.parse(body) : {};
          const payload = buildControlledPythonResponse(req.url ?? '', parsed);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(payload));
        });
      });
      await new Promise<void>((resolve) =>
        pythonFallbackServer!.listen(0, '127.0.0.1', () => resolve())
      );
      const pAddr = pythonFallbackServer.address() as { port: number };
      process.env.MATH_ENGINE_URL = `http://127.0.0.1:${pAddr.port}`;
      process.env.MATH_ENGINE_INTERNAL_TOKEN = 'lotus-test-service-token-0123456789abcdef';
    }

    const app = createApp();
    await new Promise<void>((resolve) => {
      nodeServer = app.listen(0, '127.0.0.1', () => {
        const addr = nodeServer.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    if (originalMathUrl === undefined) delete process.env.MATH_ENGINE_URL;
    else process.env.MATH_ENGINE_URL = originalMathUrl;
    if (originalServiceToken === undefined) delete process.env.MATH_ENGINE_INTERNAL_TOKEN;
    else process.env.MATH_ENGINE_INTERNAL_TOKEN = originalServiceToken;

    if (testDbVerified) {
      await assertExclusiveDisposableTestDatabase();
      for (const lid of createdTestLotteryIds) {
        await db.delete(lotteryRuleVersions).where(eq(lotteryRuleVersions.lotteryTypeId, lid)).catch(() => undefined);
        await db.delete(lotteryTypes).where(eq(lotteryTypes.id, lid)).catch(() => undefined);
      }
      if (createdTestUids.length > 0) {
        await db.delete(users).where(inArray(users.uid, createdTestUids)).catch(() => undefined);
      }
    }

    if (nodeServer) {
      await new Promise<void>((resolve) => nodeServer.close(() => resolve()));
    }
    if (pythonFallbackServer) {
      await new Promise<void>((resolve) => pythonFallbackServer!.close(() => resolve()));
    }
  });

  it('executa Monte Carlo e ScenarioLab com PostgreSQL real sem gravar na tabela simulations e preserva 501', async () => {
    const uid = `int-mc-user-${Date.now()}`;
    createdTestUids.push(uid);

    vi.spyOn(adminAuth, 'verifyIdToken').mockResolvedValue({
      uid,
      email: `${uid}@lotus.test`,
      email_verified: true,
      name: 'Integração Monte Carlo',
    } as never);

    const beforeSimsCount = (await db.select({ id: simulations.id }).from(simulations)).length;

    // 1. Monte Carlo unitário para Mega-Sena com seed no limite máximo
    const mcRes = await fetch(`${baseUrl}/api/simulations/monte-carlo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer integration-token',
      },
      body: JSON.stringify({
        lotteryCode: 'mega-sena',
        numSimulations: 200,
        seed: '9223372036854775807',
        chosenCount: 6,
      }),
    });
    expect(mcRes.status).toBe(200);
    const mcJson = await mcRes.json();
    expect(mcJson.metadata.seed).toBe('9223372036854775807');
    expect(mcJson.modalityContext.lotteryCode).toBe('mega-sena');
    expect(mcJson.modalityContext.universeSize).toBe(60);

    // 2. ScenarioLab com data histórica 2024 seleciona tarifa oficial de 500 centavos no PostgreSQL
    const scen2024Res = await fetch(`${baseUrl}/api/scenarios/compare`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer integration-token',
      },
      body: JSON.stringify({
        lotteryCode: 'mega-sena',
        configurations: [
          { name: 'Simples', chosenCount: 6 },
          { name: 'Múltipla 7', chosenCount: 7 },
        ],
        numSimulations: 150,
        seed: '2024',
        referenceDate: '2024-06-01T12:00:00.000Z',
      }),
    });
    expect(scen2024Res.status).toBe(200);
    const scen2024Json = await scen2024Res.json();
    expect(scen2024Json.cost_analysis.cost_available).toBe(true);
    expect(scen2024Json.cost_analysis.tariff_applied.simple_bet_price_cents).toBe(500);

    // 3. ScenarioLab em 2000 (tarifa não verificada no PostgreSQL) -> cost_available=false
    const scen2000Res = await fetch(`${baseUrl}/api/scenarios/compare`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer integration-token',
      },
      body: JSON.stringify({
        lotteryCode: 'mega-sena',
        configurations: [{ name: 'Simples', chosenCount: 6 }],
        numSimulations: 100,
        seed: '2000',
        referenceDate: '2000-06-01T12:00:00.000Z',
      }),
    });
    expect(scen2000Res.status).toBe(200);
    const scen2000Json = await scen2000Res.json();
    expect(scen2000Json.cost_analysis.cost_available).toBe(false);

    // 4. Monte Carlo Compare (/api/simulations/compare -> /v1/monte-carlo/compare) com fluxos independentes
    const mcCompareRes = await fetch(`${baseUrl}/api/simulations/compare`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer integration-token',
      },
      body: JSON.stringify({
        lotteryCode: 'mega-sena',
        configurations: [
          { name: 'Jogo 6', chosenCount: 6 },
          { name: 'Jogo 7', chosenCount: 7 },
        ],
        numSimulations: 120,
        seed: '9223372036854775807',
        independentStreams: true,
      }),
    });
    expect(mcCompareRes.status).toBe(200);
    const mcCompareJson = await mcCompareRes.json();
    expect(mcCompareJson.execution_source).toBe('python_fastapi_engine');
    expect(mcCompareJson.seed).toBe('9223372036854775807');
    expect(mcCompareJson.same_draw_stream_for_comparison).toBe(false);
    expect(mcCompareJson.derived_seeds).toHaveLength(2);
    expect(mcCompareJson.configurations).toHaveLength(2);
    for (const cfg of mcCompareJson.configurations) {
      expect(typeof cfg.seed_used).toBe('string');
      expect(cfg.reproducibility_signature).toMatch(/^[a-f0-9]{64}$/);
    }

    // 5. Autenticação obrigatória (401) e autorização trackMemory restrita a admin (403)
    const noAuthRes = await fetch(`${baseUrl}/api/simulations/monte-carlo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lotteryCode: 'mega-sena', numSimulations: 100 }),
    });
    expect(noAuthRes.status).toBe(401);

    const trackForbiddenRes = await fetch(`${baseUrl}/api/scenarios/compare`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer integration-token',
      },
      body: JSON.stringify({
        lotteryCode: 'mega-sena',
        configurations: [
          { name: 'S6', chosenCount: 6 },
          { name: 'S7', chosenCount: 7 },
        ],
        numSimulations: 100,
        trackMemory: true,
      }),
    });
    expect(trackForbiddenRes.status).toBe(403);

    // 6. Quina (awaiting_rules) -> 501 MATH_MODEL_NOT_IMPLEMENTED
    const quinaRes = await fetch(`${baseUrl}/api/simulations/monte-carlo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer integration-token',
      },
      body: JSON.stringify({
        lotteryCode: 'quina',
        numSimulations: 100,
      }),
    });
    expect(quinaRes.status).toBe(501);

    // 7. Placeholders 501 preservados e tabela simulations intacta
    const p501Sim = await fetch(`${baseUrl}/api/simulations`, { method: 'POST' });
    expect(p501Sim.status).toBe(501);
    const p501Anal = await fetch(`${baseUrl}/api/analyses`, { method: 'POST' });
    expect(p501Anal.status).toBe(501);
    const afterSimsCount = (await db.select({ id: simulations.id }).from(simulations)).length;
    expect(afterSimsCount).toBe(beforeSimsCount);
  });
});

import { describe, expect, it } from 'vitest';
import {
  DETERMINISTIC_HASH_VERSION_V1,
  DETERMINISTIC_HASH_VERSION_V2,
  computeDeterministicResultDigest,
} from '../../server/modules/simulation-persistence/deterministic-projection.ts';
import {
  RECEIPT_MAX_ENTRIES,
  RECEIPT_MAX_TOTAL_BYTES,
  RECEIPT_TTL_MS,
  SimulationExecutionReceiptStore,
  buildCompareReceipt,
  buildMonteCarloReceipt,
  buildScenarioLabReceipt,
} from '../../server/modules/simulation-persistence/receipt-store.ts';
import type { ValidatedSimulationModalityContext } from '../../server/modules/math-bridge/modality-validator.ts';
import type {
  PythonMonteCarloCompareResponse,
  PythonMonteCarloSimulateResponse,
  PythonScenarioCompareResponse,
} from '../../server/modules/math-bridge/simulations-client.ts';

function buildModalityContext(): ValidatedSimulationModalityContext {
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
    mathModelType: 'hypergeometric_single_group',
    prizeTiers: [],
    officialSource: 'Test Official Source',
    simpleBetPriceCents: 600,
    tariffVersionId: 20,
    tariffIsVerified: true,
    tariffRecords: [],
  };
}

function buildEtapa53MonteCarloResponse(
  executionId: string,
  overrides?: { executedAt?: string; duration?: number; seedAuto?: boolean; mean?: number }
): PythonMonteCarloSimulateResponse {
  return {
    execution_source: 'python_fastapi_engine',
    metadata: {
      execution_id: executionId,
      lottery_code: 'mega-sena',
      num_simulations: 1000,
      batch_size: 500,
      batches_executed: 2,
      seed: '42',
      seed_auto_generated: overrides?.seedAuto ?? false,
      executed_at_utc: overrides?.executedAt ?? '2026-12-20T12:00:00.000Z',
      engine_version: '1.1.0',
      python_version: '3.11.2',
      python_implementation: 'CPython',
      rng_algorithm: 'PCG64',
      rng_generator_id: 'numpy-pcg64',
      execution_time_seconds: overrides?.duration ?? 0.2,
      simulations_per_second: 5000,
      peak_traced_memory_bytes: 0,
      config: {
        lottery_code: 'mega-sena',
        universe_size: 60,
        drawn_count: 6,
        num_simulations: 1000,
        batch_size: 500,
        seed: '42',
        seed_auto_generated: overrides?.seedAuto ?? false,
        chosen_count: 6,
        reference_bet: null,
        reference_bet_mode: 'count_only',
        consider_order: false,
        confidence_level: 0.95,
        observation_points: [500, 1000],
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
    number_frequencies: [
      {
        number: 1,
        simulated_count: 100,
        simulated_frequency: 0.1,
        simulated_percentage: 10,
        expected_count: 100,
        theoretical_probability: 0.1,
        theoretical_percentage: 10,
        absolute_difference: 0,
        relative_difference_pct: 0,
        theoretical_standard_error: 0.01,
        empirical_standard_error: 0.01,
        confidence_interval: { low: 0.08, high: 0.12 },
      },
    ],
    positional_frequencies: null,
    parity_distribution: [
      {
        even_count: 3,
        odd_count: 3,
        is_impossible: false,
        simulated_count: 1000,
        simulated_frequency: 1,
        theoretical_probability: 0.3,
      },
    ],
    sum_statistics: { mean: overrides?.mean ?? 183.0 },
    even_count_statistics: { mean: 3.0 },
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

function buildEtapa53CompareResponse(
  comparisonId: string,
  duration = 0.25,
  executedAt = '2026-12-20T12:00:00.000Z'
): PythonMonteCarloCompareResponse {
  return {
    execution_source: 'python_fastapi_engine',
    comparison_id: comparisonId,
    lottery_code: 'mega-sena',
    num_simulations: 1000,
    batch_size: 500,
    seed: '101',
    same_draw_stream_for_comparison: true,
    comparison_methodology: 'shared_draw_stream',
    seed_derivation_method: 'none',
    derived_seeds: [],
    executed_at_utc: executedAt,
    engine_version: '1.1.0',
    python_version: '3.11.2',
    python_implementation: 'CPython',
    rng_algorithm: 'PCG64',
    rng_generator_id: 'numpy-pcg64',
    execution_time_seconds: duration,
    track_memory_enabled: false,
    peak_traced_memory_bytes: 0,
    memory_tracking_scope: 'disabled',
    configurations: [
      {
        configuration: {
          name: 'Simples 6',
          chosen_count: 6,
          reference_bet: null,
          reference_bet_mode: 'count_only',
        },
        execution_id: `${comparisonId}-cfg-0`,
        seed_used: '101',
        seed_derivation_method: 'shared',
        seed_domain: null,
        reproducibility_signature: 'b'.repeat(64),
        processing_time_seconds: 0.1,
        hit_statistics: { mean_hits: 0.6 },
        hit_distribution: [
          {
            hits: 0,
            is_impossible: false,
            simulated_count: 1000,
            simulated_frequency: 1,
            theoretical_probability: 0.5,
          },
        ],
        theoretical_comparison: { max_abs_diff: 0.01 },
        convergence_summary: null,
      },
    ],
    reproducibility_notice: 'notice',
    independence_axiom_notice: 'axiom',
    monte_carlo_disclaimer: 'disclaimer',
  };
}

function buildEtapa53ScenarioResponse(
  comparisonId: string,
  duration = 0.4,
  executedAt = '2026-12-20T12:00:00.000Z'
): PythonScenarioCompareResponse {
  return {
    execution_source: 'python_fastapi_engine',
    comparison_id: comparisonId,
    lottery_code: 'mega-sena',
    num_simulations: 1000,
    batch_size: 500,
    base_seed: '202',
    seed_auto_generated: false,
    derived_seeds: [],
    comparison_methodology: 'shared_draw_stream',
    same_draw_stream_for_comparison: true,
    seed_derivation_method: 'none',
    engine_version: '1.1.0',
    scenario_lab_version: '1.0.0',
    python_version: '3.11.2',
    python_implementation: 'CPython',
    rng_algorithm: 'PCG64',
    rng_generator_id: 'numpy-pcg64',
    executed_at_utc: executedAt,
    execution_time_seconds: duration,
    track_memory_enabled: false,
    peak_traced_memory_bytes: 0,
    memory_tracking_scope: 'disabled',
    reproducibility_signature: 'c'.repeat(64),
    individual_results: [
      {
        name: 'Cenário A',
        lottery_code: 'mega-sena',
        chosen_count: 6,
        reference_bet: [1, 2, 3, 4, 5, 6],
        reference_bet_mode: 'explicit',
        equivalent_simple_combinations: 1,
        execution_id: `${comparisonId}-ind-0`,
        seed_used: '202',
        seed_derivation_method: 'shared',
        seed_domain: null,
        reproducibility_signature: 'd'.repeat(64),
        processing_time_seconds: 0.2,
        hit_statistics: { mean_hits: 0.6 },
        hit_distribution: [
          {
            hits: 0,
            is_impossible: false,
            simulated_count: 1000,
            simulated_frequency: 1,
            theoretical_probability: 0.5,
          },
        ],
        theoretical_comparison: { max_abs_diff: 0.01 },
        combinatorial_coverage: { simple_combinations: 1 },
        cost_analysis: { total_cost_cents: 600 },
      },
    ],
    coverage_analysis: { guarantees_win: false },
    overlap_analysis: { pairs: [] },
    cost_analysis: {
      lottery_code: 'mega-sena',
      reference_datetime_utc: '2026-12-20T12:00:00.000Z',
      cost_available: true,
      cost_unavailable_reason: null,
      tariff_applied: {
        version_number: 1,
        simple_bet_price_cents: 600,
        is_verified: true,
      },
    },
    theoretical_and_simulated_comparison: [{ name: 'Cenário A', delta: 0.01 }],
    methodological_notices: { info: 'ok' },
  };
}

describe('Etapa 5.4 Fase 3 — SimulationExecutionReceiptStore e Projeção v2 (Etapa 5.3)', () => {
  it('mantém constantes oficiais de TTL (10 min), limite (200) e memória (32 MiB)', () => {
    expect(RECEIPT_TTL_MS).toBe(10 * 60 * 1000);
    expect(RECEIPT_MAX_ENTRIES).toBe(200);
    expect(RECEIPT_MAX_TOTAL_BYTES).toBe(32 * 1024 * 1024);
  });

  it('constrói recibos válidos para monte_carlo (v1), compare (v2) e scenario_lab (v2) excluindo efêmeros', () => {
    const modality = buildModalityContext();

    const mcReceipt = buildMonteCarloReceipt({
      userId: 1,
      uid: 'uid-1',
      modality,
      input: {
        lotteryCode: 'mega-sena',
        numSimulations: 1000,
        considerOrder: false,
        confidenceLevel: 0.95,
        trackMemory: false,
      },
      response: buildEtapa53MonteCarloResponse('mc-1'),
    });
    expect(mcReceipt.deterministicHashVersion).toBe(DETERMINISTIC_HASH_VERSION_V1);
    expect(mcReceipt.reproducibilitySignature).toBe('a'.repeat(64));

    const cmp1 = buildCompareReceipt({
      userId: 1,
      uid: 'uid-1',
      modality,
      input: {
        lotteryCode: 'mega-sena',
        configurations: [{ name: 'Simples 6', chosenCount: 6 }],
        numSimulations: 1000,
        confidenceLevel: 0.95,
        independentStreams: false,
        trackMemory: false,
      },
      response: buildEtapa53CompareResponse('cmp-1', 0.2, '2026-12-20T12:00:00Z'),
    });
    const cmp2 = buildCompareReceipt({
      userId: 1,
      uid: 'uid-1',
      modality,
      input: {
        lotteryCode: 'mega-sena',
        configurations: [{ name: 'Simples 6', chosenCount: 6 }],
        numSimulations: 1000,
        confidenceLevel: 0.95,
        independentStreams: false,
        trackMemory: false,
      },
      response: buildEtapa53CompareResponse('cmp-2', 1.8, '2026-12-20T15:00:00Z'),
    });
    expect(cmp1.deterministicHashVersion).toBe(DETERMINISTIC_HASH_VERSION_V2);
    expect(cmp1.resultPayloadSha256).not.toBe(cmp2.resultPayloadSha256);
    expect(cmp1.deterministicResultSha256).toBe(cmp2.deterministicResultSha256);
    expect(cmp1.reproducibilitySignature).toBe(cmp2.reproducibilitySignature);

    const scn1 = buildScenarioLabReceipt({
      userId: 1,
      uid: 'uid-1',
      modality,
      input: {
        lotteryCode: 'mega-sena',
        configurations: [{ name: 'Cenário A', referenceBet: [1, 2, 3, 4, 5, 6] }],
        numSimulations: 1000,
        confidenceLevel: 0.95,
        independentStreams: false,
        trackMemory: false,
      },
      response: buildEtapa53ScenarioResponse('scn-1', 0.3, '2026-12-20T12:00:00Z'),
    });
    const scn2 = buildScenarioLabReceipt({
      userId: 1,
      uid: 'uid-1',
      modality,
      input: {
        lotteryCode: 'mega-sena',
        configurations: [{ name: 'Cenário A', referenceBet: [1, 2, 3, 4, 5, 6] }],
        numSimulations: 1000,
        confidenceLevel: 0.95,
        independentStreams: false,
        trackMemory: false,
      },
      response: buildEtapa53ScenarioResponse('scn-2', 2.4, '2026-12-20T16:00:00Z'),
    });
    expect(scn1.deterministicHashVersion).toBe(DETERMINISTIC_HASH_VERSION_V2);
    expect(scn1.costAvailable).toBe(true);
    expect(scn1.tariffSnapshot).not.toBeNull();
    expect(scn1.deterministicResultSha256).toBe(scn2.deterministicResultSha256);

    // Projeção v2 diretamente verificada
    const directV2 = computeDeterministicResultDigest(
      'compare',
      buildEtapa53CompareResponse('cmp-direct'),
      DETERMINISTIC_HASH_VERSION_V2
    );
    expect(directV2.sha256).toBe(cmp1.deterministicResultSha256);
  });

  it('impõe isolamento por usuário, expiração TTL e limpeza automática', () => {
    let now = 1_700_000_000_000;
    const store = new SimulationExecutionReceiptStore({
      ttlMs: 1000,
      maxEntries: 5,
      maxTotalBytes: 1024 * 1024,
      nowFn: () => now,
    });
    const receipt = buildMonteCarloReceipt({
      userId: 10,
      uid: 'uid-owner',
      modality: buildModalityContext(),
      input: {
        lotteryCode: 'mega-sena',
        numSimulations: 1000,
        considerOrder: false,
        confidenceLevel: 0.95,
        trackMemory: false,
      },
      response: buildEtapa53MonteCarloResponse('mc-own'),
    });

    expect(store.record(receipt).stored).toBe(true);
    expect(store.lookupForUser('mc-own', 99, 'uid-other').status).toBe('owner_mismatch');
    expect(store.lookupForUser('mc-own', 10, 'uid-other').status).toBe('owner_mismatch');
    expect(store.lookupForUser('unknown', 10, 'uid-owner').status).toBe('not_found');

    // Deep clone protege contra mutação externa
    const found = store.lookupForUser('mc-own', 10, 'uid-owner');
    expect(found.status).toBe('found');
    if (found.status === 'found') {
      found.receipt.resultPayload.sum_statistics = { mean: 999999 };
    }
    const foundAgain = store.lookupForUser('mc-own', 10, 'uid-owner');
    expect(foundAgain.status).toBe('found');
    if (foundAgain.status === 'found') {
      expect((foundAgain.receipt.resultPayload.sum_statistics as { mean: number }).mean).toBe(183);
    }

    // Expiração TTL
    now += 1001;
    expect(store.lookupForUser('mc-own', 10, 'uid-owner').status).toBe('expired');
    expect(store.getStats().count).toBe(0);
    expect(store.getStats().totalBytes).toBe(0);
  });

  it('remove entradas mais antigas ao exceder maxEntries ou maxTotalBytes', () => {
    const store = new SimulationExecutionReceiptStore({
      ttlMs: 60_000,
      maxEntries: 2,
      maxTotalBytes: 10 * 1024 * 1024,
    });
    const modality = buildModalityContext();
    const makeReceipt = (id: string) =>
      buildMonteCarloReceipt({
        userId: 1,
        uid: 'uid-1',
        modality,
        input: {
          lotteryCode: 'mega-sena',
          numSimulations: 1000,
          considerOrder: false,
          confidenceLevel: 0.95,
          trackMemory: false,
        },
        response: buildEtapa53MonteCarloResponse(id),
      });

    store.record(makeReceipt('r1'));
    store.record(makeReceipt('r2'));
    store.record(makeReceipt('r3'));
    expect(store.getStats().count).toBe(2);
    expect(store.lookupForUser('r1', 1, 'uid-1').status).toBe('not_found');
    expect(store.lookupForUser('r2', 1, 'uid-1').status).toBe('found');
    expect(store.lookupForUser('r3', 1, 'uid-1').status).toBe('found');

    // Limite de memória
    const r4 = makeReceipt('r4');
    const memStore = new SimulationExecutionReceiptStore({
      ttlMs: 60_000,
      maxEntries: 10,
      maxTotalBytes: r4.estimatedBytes + 100,
    });
    memStore.record(makeReceipt('m1'));
    memStore.record(r4);
    expect(memStore.getStats().count).toBe(1);
    expect(memStore.lookupForUser('m1', 1, 'uid-1').status).toBe('not_found');
    expect(memStore.lookupForUser('r4', 1, 'uid-1').status).toBe('found');
  });
});

// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/App';
import { SimulationHistoryDetailPanel } from '../../src/modules/simulations/SimulationHistoryDetailPanel';
import { SimulationHistoryView } from '../../src/modules/simulations/SimulationHistoryView';
import { SimulationsView } from '../../src/modules/simulations/SimulationsView';
import { useSimulationHistory } from '../../src/modules/simulations/useSimulationHistory';
import type {
  SimulationHistoryCompareResponse,
  SimulationHistoryDetail,
  SimulationHistorySummary,
} from '../../src/modules/simulations/history-types';

let mockedRole: 'user' | 'admin' | null = 'user';
const mockedSignIn = vi.fn(async () => undefined);

const stableHistoryAuthFetch = (input: RequestInfo | URL, init?: RequestInit) => {
  const headers = new Headers(init?.headers);
  if (mockedRole) headers.set('Authorization', 'Bearer mock-firebase-jwt-token');
  return globalThis.fetch(input, { ...init, headers });
};

vi.mock('../../src/modules/auth/AuthContext', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({
    firebaseUser: mockedRole ? { uid: 'uid-hist-test', email: 'hist@lotus.local' } : null,
    profile: mockedRole
      ? {
          id: 21,
          uid: 'uid-hist-test',
          name: 'Pesquisador Histórico',
          email: 'hist@lotus.local',
          role: mockedRole,
          status: 'active',
          createdAt: '2025-01-01T00:00:00.000Z',
          updatedAt: '2025-01-01T00:00:00.000Z',
        }
      : null,
    activity: null,
    idToken: mockedRole ? 'mock-firebase-jwt-token' : null,
    loading: false,
    authError: null,
    accessStatus: mockedRole ? 'active' : 'unauthenticated',
    accessRequest: null,
    signInWithGoogle: mockedSignIn,
    logout: async () => undefined,
    refreshProfile: async () => undefined,
    submitAccessRequest: async () => undefined,
    getFreshIdToken: async () => (mockedRole ? 'mock-firebase-jwt-token' : null),
    authFetch: stableHistoryAuthFetch,
  }),
}));

const SAMPLE_SHA_A = 'a'.repeat(64);
const SAMPLE_SHA_B = 'b'.repeat(64);
const SAMPLE_SHA_C = 'c'.repeat(64);
const SAMPLE_CI = {
  confidence_level: 0.95,
  recommended_method: 'wilson',
  normal_approximation_valid: true,
  normal_approximation_rule: 'np >= 5 satisfeito',
  wilson_lower: 0.092,
  wilson_upper: 0.108,
  clopper_pearson_lower: 0.091,
  clopper_pearson_upper: 0.109,
  recommended_lower: 0.092,
  recommended_upper: 0.108,
};

function makeSummary(overrides: Partial<SimulationHistorySummary> = {}): SimulationHistorySummary {
  return {
    publicId: '11111111-2222-4333-8444-555555555501',
    title: 'Estudo Mega-Sena seed 42',
    notes: 'Análise inicial de convergência',
    lotteryCode: 'mega-sena',
    lotteryName: 'Mega-Sena',
    ruleVersionNumber: 1,
    simulationKind: 'monte_carlo',
    method: 'monte_carlo_batch',
    status: 'completed',
    executionOrigin: 'receipt',
    iterationsCount: 10000,
    randomSeed: '42',
    costAvailable: null,
    reproducibilityLevel: 'exact',
    reproducibilitySignature: SAMPLE_SHA_A,
    deterministicResultSha256: SAMPLE_SHA_B,
    deterministicHashVersion: 'det-proj-v1',
    contractVersion: '5.3.0',
    engineVersion: '1.0.0',
    scenarioLabVersion: null,
    durationMs: 125,
    executedAtUtc: '2026-01-15T12:00:00.000Z',
    referenceDateUtc: null,
    retentionExpiresAt: '2027-01-15T12:00:00.000Z',
    createdAt: '2026-01-15T12:01:00.000Z',
    updatedAt: '2026-01-15T12:01:00.000Z',
    summaryResults: {
      observed_mean_hits: 0.601,
      theoretical_mean_hits: 0.6,
      total_variation_distance: 0.0021,
    },
    hasResultPayload: true,
    ...overrides,
  };
}

function makeDetail(overrides: Partial<SimulationHistoryDetail> = {}): SimulationHistoryDetail {
  const base = makeSummary(overrides);
  return {
    ...base,
    parameters: { chosenCount: 6, numSimulations: 10000, seed: '42' },
    normalizedParameters: { chosen_count: 6, num_simulations: 10000, seed: '42' },
    derivedSeeds: [{ config_index: 0, derived_seed: '1000001' }],
    tariffSnapshot: null,
    pythonVersion: '3.12.3',
    pythonImplementation: 'CPython',
    rngAlgorithm: 'PCG64',
    rngGeneratorId: 'numpy.random.PCG64',
    engineExecutionId: 'mc-exec-hist-001',
    resultPayload: {
      execution_source: 'python_fastapi_engine',
      hit_statistics: { mean: 0.601, theoretical_mean: 0.6 },
    },
    integrity: {
      verified: true,
      status: 'verified',
      resultPayloadSha256: SAMPLE_SHA_C,
      resultPayloadBytes: 2048,
      canonicalizationVersion: 'rfc8785-v1',
    },
    ...overrides,
  };
}

function makeCompareResponse(
  items: SimulationHistorySummary[]
): SimulationHistoryCompareResponse {
  return {
    comparisonMode: 'historical_persisted_only',
    reexecuted: false,
    compatible: true,
    incompatibilityReasons: [],
    overallClassification: 'exact_reproduction_confirmed',
    disclaimer:
      'Comparação exclusivamente histórica baseada em registros persistidos no PostgreSQL. Nenhuma simulação foi reexecutada.',
    items,
    pairwiseComparisons: items.slice(1).map((item) => ({
      baselinePublicId: items[0].publicId,
      comparedPublicId: item.publicId,
      sameLottery: items[0].lotteryCode === item.lotteryCode,
      sameKind: items[0].simulationKind === item.simulationKind,
      sameRuleVersion: items[0].ruleVersionNumber === item.ruleVersionNumber,
      sameIterations: items[0].iterationsCount === item.iterationsCount,
      sameSeed: items[0].randomSeed === item.randomSeed,
      sameEngineVersion: items[0].engineVersion === item.engineVersion,
      sameRngAlgorithm: true,
      sameReproducibilitySignature:
        items[0].reproducibilitySignature === item.reproducibilitySignature,
      reproductionClassification: 'exact_reproduction_confirmed',
      deterministicComparison: {
        confirmedExactMatch: true,
        projectionVersionUsed: 'det-proj-v1',
        reasons: ['hash_match'],
      },
    })),
  };
}

function buildMockSimulateResponse(execId = 'mc-exec-001') {
  return {
    execution_source: 'python_fastapi_engine' as const,
    seedText: '42',
    metadata: {
      execution_id: execId,
      lottery_code: 'mega-sena',
      num_simulations: 10000,
      batch_size: 10000,
      batches_executed: 1,
      seed: '42',
      seed_auto_generated: false,
      executed_at_utc: '2026-01-15T12:00:00+00:00',
      engine_version: '1.0.0',
      python_version: '3.12.3',
      python_implementation: 'CPython',
      rng_algorithm: 'PCG64',
      rng_generator_id: 'numpy.random.PCG64',
      execution_time_seconds: 0.125,
      simulations_per_second: 80000,
      peak_traced_memory_bytes: 0,
      config: {
        lottery_code: 'mega-sena',
        universe_size: 60,
        drawn_count: 6,
        num_simulations: 10000,
        batch_size: 10000,
        seed: '42',
        seed_auto_generated: false,
        chosen_count: 6,
        reference_bet: null,
        reference_bet_mode: 'canonical_symmetric',
        consider_order: false,
        confidence_level: 0.95,
        observation_points: [1000, 10000],
      },
      mathematical_parameters: {
        lottery_code: 'mega-sena',
        universe_size: 60,
        drawn_count: 6,
        total_draw_space_combinations: '50063860',
        order_matters: false,
        sampling_without_replacement: true,
      },
      reproducibility_signature: SAMPLE_SHA_A,
      reproducibility_notice: 'Reprodução no mesmo ambiente.',
      independence_axiom_notice: 'Sorteios independentes.',
      monte_carlo_disclaimer: 'Simulação estocástica aproximada.',
    },
    number_frequencies: [
      {
        number: 1,
        simulated_count: 1000,
        simulated_frequency: 0.1,
        simulated_percentage: 10,
        expected_count: 1000,
        theoretical_probability: 0.1,
        theoretical_percentage: 10,
        absolute_difference: 0,
        relative_difference_pct: 0,
        theoretical_standard_error: 0.003,
        empirical_standard_error: 0.003,
        confidence_interval: SAMPLE_CI,
      },
    ],
    positional_frequencies: null,
    parity_distribution: [],
    sum_statistics: {
      count: 10000,
      mean: 183,
      median: 183,
      std_dev: 40,
      population_std_dev: 40,
      standard_error_of_mean: 0.4,
      min: 30,
      max: 330,
      percentiles: { p5: 117, p25: 155, p50: 183, p75: 211, p95: 249 },
      theoretical_mean: 183,
      mean_absolute_difference: 0,
      theoretical_std_dev: 40,
    },
    even_count_statistics: {
      count: 10000,
      mean: 3,
      median: 3,
      std_dev: 1.17,
      population_std_dev: 1.17,
      standard_error_of_mean: 0.01,
      min: 0,
      max: 6,
      percentiles: { p5: 1, p25: 2, p50: 3, p75: 4, p95: 5 },
      theoretical_mean: 3,
      mean_absolute_difference: 0,
      theoretical_std_dev: 1.17,
    },
    hit_distribution: [
      {
        hits: 0,
        is_impossible: false,
        simulated_count: 5159,
        simulated_frequency: 0.5159,
        simulated_percentage: 51.59,
        expected_count: 5159.4,
        theoretical_probability: 0.51594,
        theoretical_percentage: 51.594,
        theoretical_exact_fraction: '25827165 / 50063860',
        theoretical_scientific_notation: '5.1594E-01',
        absolute_difference: 0,
        relative_difference_pct: 0,
        theoretical_standard_error: 0.005,
        empirical_standard_error: 0.005,
        confidence_interval: SAMPLE_CI,
        is_official_prize_hit_count_for_simple_bet: false,
      },
    ],
    hit_statistics: {
      count: 10000,
      mean: 0.6,
      median: 0,
      std_dev: 0.72,
      population_std_dev: 0.72,
      standard_error_of_mean: 0.007,
      min: 0,
      max: 4,
      percentiles: { p5: 0, p25: 0, p50: 0, p75: 1, p95: 2 },
      theoretical_mean: 0.6,
      mean_absolute_difference: 0,
      theoretical_std_dev: 0.72,
    },
    theoretical_comparison: {
      chosen_count: 6,
      drawn_count: 6,
      universe_size: 60,
      total_variation_distance: 0.0021,
      l1_error: 0.0042,
      max_absolute_difference: 0.0011,
      chi_square_goodness_of_fit: 1.85,
      chi_square_degrees_of_freedom: 4,
      cochran_rule_satisfied: false,
      hit_vs_prize_clarification: 'Medição exata de acertos.',
    },
    convergence_report: {
      summary: { checkpoints_count: 1, observation_points: [10000], converged_guaranteed: false },
      checkpoints: [],
      convergence_disclaimer: 'Sem garantia determinística.',
    },
  };
}

function buildMockCompareEngineResponse(comparisonId = 'cmp-exec-001') {
  return {
    execution_source: 'python_fastapi_engine' as const,
    comparison_id: comparisonId,
    lottery_code: 'mega-sena',
    num_simulations: 10000,
    batch_size: 10000,
    seed: '42',
    seedText: '42',
    same_draw_stream_for_comparison: true,
    comparison_methodology: 'paired_shared_stream',
    seed_derivation_method: 'paired',
    derived_seeds: [],
    executed_at_utc: '2026-01-15T12:00:00+00:00',
    engine_version: '1.0.0',
    python_version: '3.12.3',
    python_implementation: 'CPython',
    rng_algorithm: 'PCG64',
    rng_generator_id: 'numpy.random.PCG64',
    execution_time_seconds: 0.21,
    track_memory_enabled: false,
    peak_traced_memory_bytes: 0,
    memory_tracking_scope: 'disabled',
    configurations: [
      {
        configuration: {
          name: 'Aposta simples (6 dez.)',
          chosen_count: 6,
          reference_bet: null,
          reference_bet_mode: 'canonical_symmetric',
        },
        execution_id: 'cfg-1',
        seed_used: '42',
        seed_derivation_method: 'paired',
        seed_domain: 'lotus:0',
        reproducibility_signature: SAMPLE_SHA_B,
        processing_time_seconds: 0.1,
        hit_statistics: {
          count: 10000,
          mean: 0.6,
          median: 0,
          std_dev: 0.72,
          population_std_dev: 0.72,
          standard_error_of_mean: 0.007,
          min: 0,
          max: 4,
          percentiles: { p5: 0, p25: 0, p50: 0, p75: 1, p95: 2 },
          theoretical_mean: 0.6,
        },
        hit_distribution: buildMockSimulateResponse().hit_distribution,
        theoretical_comparison: buildMockSimulateResponse().theoretical_comparison,
        convergence_summary: null,
      },
    ],
    reproducibility_notice: 'Reprodução no mesmo ambiente.',
    independence_axiom_notice: 'Sorteios independentes.',
    monte_carlo_disclaimer: 'Comparador neutro.',
  };
}

function buildMockScenarioEngineResponse(comparisonId = 'scn-exec-001') {
  const base = buildMockCompareEngineResponse(comparisonId);
  return {
    ...base,
    base_seed: '777',
    seedText: '777',
    seed_auto_generated: false,
    scenario_lab_version: '1.0.0',
    reproducibility_signature: SAMPLE_SHA_C,
    individual_results: [],
    coverage_analysis: {
      lottery_code: 'mega-sena',
      drawn_subset_size: 6,
      total_draw_space_combinations: '50063860',
      configurations_count: 2,
      is_aggregate_coverage_determined: false,
      canonical_configurations: [],
      per_configuration: [],
      ensemble_coverage: {
        is_determined: false,
        determination_status: 'undetermined_canonical_configurations_present',
        undetermined_reason: 'Configurações canônicas.',
        nominal_equivalent_simple_combinations: 8,
        distinct_covered_drawn_subsets_count: null,
        redundant_drawn_subsets_count: null,
        redundancy_percentage: null,
        ensemble_space_coverage_fraction: null,
        ensemble_space_coverage_percentage: null,
        guarantees_win: false,
      },
      pairwise_subset_intersections: [],
      canonical_symmetry_notice: 'Aviso canônico.',
      coverage_vs_guarantee_notice: 'Cobertura não garante prêmio.',
    },
    overlap_analysis: {
      has_explicit_bets: false,
      explicit_bets_count: 0,
      all_configurations_have_explicit_bets: false,
      is_portfolio_overlap_determined: false,
      pairwise_subset_intersections: [],
      ensemble_redundancy: {
        is_determined: false,
        undetermined_reason: 'Configurações canônicas.',
        nominal_equivalent_simple_combinations: 8,
        distinct_covered_drawn_subsets_count: null,
        redundant_drawn_subsets_count: null,
        redundancy_percentage: null,
      },
      explicit_combinations_analysis: null,
      note: 'Sem dezenas explícitas.',
      equiprobability_notice: 'Equiprobável.',
    },
    cost_analysis: {
      lottery_code: 'mega-sena',
      reference_datetime_utc: '2026-01-15T12:00:00+00:00',
      cost_available: true,
      cost_unavailable_reason: null,
      tariff_applied: null,
      total_all_configurations_cost_cents: 4800,
      total_all_configurations_cost_formatted: 'R$ 48,00',
      baseline_configuration: 'Aposta simples (6 dez.)',
      strategy_comparisons: [],
    },
    theoretical_and_simulated_comparison: [],
    methodological_notices: {
      reproducibility: 'Mesma seed.',
      independence_axiom: 'Independentes.',
      monte_carlo_disclaimer: 'Aproximado.',
    },
  };
}

function lotteriesResponseBody() {
  return {
    total: 2,
    items: [
      {
        id: 1,
        code: 'mega-sena',
        name: 'Mega-Sena',
        status: 'active',
        activeRuleVersionId: 10,
        activeRuleSummary: {
          id: 10,
          versionNumber: 1,
          mathModelType: 'hypergeometric_single_group',
          numberUniverseMin: 1,
          numberUniverseMax: 60,
          drawnNumbersCount: 6,
          minNumbersToChoose: 6,
          maxNumbersToChoose: 20,
          officialSource: 'Caixa',
          validFrom: '2025-01-01T00:00:00.000Z',
          validTo: null,
        },
        activeTariffSummary: null,
      },
      {
        id: 2,
        code: 'lotofacil',
        name: 'Lotofácil',
        status: 'active',
        activeRuleVersionId: 20,
        activeRuleSummary: {
          id: 20,
          versionNumber: 1,
          mathModelType: 'hypergeometric_single_group',
          numberUniverseMin: 1,
          numberUniverseMax: 25,
          drawnNumbersCount: 15,
          minNumbersToChoose: 15,
          maxNumbersToChoose: 20,
          officialSource: 'Caixa',
          validFrom: '2025-01-01T00:00:00.000Z',
          validTo: null,
        },
        activeTariffSummary: null,
      },
    ],
  };
}

beforeEach(() => {
  mockedRole = 'user';
  mockedSignIn.mockClear();
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  Object.defineProperty(navigator, 'clipboard', {
    writable: true,
    value: {
      writeText: vi.fn(async () => undefined),
    },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Etapa 5.4 — Fase 4: Interface de Histórico de Simulações', () => {
  it('salva execuções concluídas via recibo nos 3 módulos sem enviar payload matemático e bloqueia salvamento em erro', async () => {
    const savePayloads: Array<Record<string, unknown>> = [];
    let simulateShouldFail = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = init?.method ?? 'GET';

        if (url === '/api/lotteries' || url.startsWith('/api/lotteries?')) {
          return new Response(JSON.stringify(lotteriesResponseBody()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url === '/api/lotteries/1') {
          return new Response(
            JSON.stringify({ id: 1, code: 'mega-sena', name: 'Mega-Sena', status: 'active', ruleVersions: [], tariffVersions: [] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === '/api/simulations/monte-carlo' || url === '/api/simulations/local/monte-carlo') {
          if (simulateShouldFail) {
            return new Response(JSON.stringify({ error: 'MATH_ENGINE_UNAVAILABLE' }), {
              status: 503,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify(buildMockSimulateResponse('mc-exec-901')), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url === '/api/simulations/compare' || url === '/api/simulations/local/compare') {
          return new Response(JSON.stringify(buildMockCompareEngineResponse('cmp-exec-902')), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url === '/api/scenarios/compare' || url === '/api/scenarios/local/compare') {
          return new Response(JSON.stringify(buildMockScenarioEngineResponse('scn-exec-903')), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url === '/api/simulations/history' && method === 'POST') {
          const body = JSON.parse(String(init?.body ?? '{}'));
          savePayloads.push(body);
          return new Response(
            JSON.stringify({
              simulation: makeSummary({
                publicId: `saved-${savePayloads.length}`,
                title: body.title ?? null,
                notes: body.notes ?? null,
              }),
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ items: [], total: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      })
    );

    const onOpenHistory = vi.fn();
    render(<SimulationsView onOpenHistory={onOpenHistory} />);
    await screen.findByRole('heading', { name: /Módulo 01 · Simulador Monte Carlo/i });

    // Falha não deve exibir botão/painel de salvar
    simulateShouldFail = true;
    fireEvent.click(screen.getByRole('button', { name: /Executar Simulação Monte Carlo/i }));
    await screen.findByRole('alert');
    expect(screen.queryByRole('region', { name: /Salvar execução no histórico/i })).not.toBeInTheDocument();

    // 1. Monte Carlo com sucesso -> salvar com título e notas
    simulateShouldFail = false;
    fireEvent.click(screen.getByRole('button', { name: /Executar Simulação Monte Carlo/i }));
    const mcSaveRegion = await screen.findByRole('region', { name: /Salvar execução no histórico/i });
    fireEvent.change(within(mcSaveRegion).getByLabelText(/Título/i), {
      target: { value: 'MC Salvo Teste' },
    });
    fireEvent.change(within(mcSaveRegion).getByLabelText(/Observações/i), {
      target: { value: 'Nota MC' },
    });
    const mcSaveBtn = within(mcSaveRegion).getByRole('button', { name: /Salvar no histórico/i });
    fireEvent.click(mcSaveBtn);
    fireEvent.click(mcSaveBtn); // duplo clique não deve disparar 2 POSTs

    await within(mcSaveRegion).findByText(/Simulação salva no seu histórico/i);
    expect(savePayloads).toHaveLength(1);
    expect(savePayloads[0]).toEqual({
      engineExecutionId: 'mc-exec-901',
      title: 'MC Salvo Teste',
      notes: 'Nota MC',
    });

    // Atalho "Abrir histórico"
    fireEvent.click(within(mcSaveRegion).getByRole('button', { name: /Abrir histórico/i }));
    expect(onOpenHistory).toHaveBeenCalledTimes(1);

    // 2. Comparador -> salvar
    fireEvent.click(screen.getByRole('tab', { name: 'Comparador de Configurações' }));
    fireEvent.click(screen.getByRole('button', { name: 'Comparar Configurações' }));
    const cmpSaveRegion = await screen.findByRole('region', { name: /Salvar execução no histórico/i });
    fireEvent.click(within(cmpSaveRegion).getByRole('button', { name: /Salvar no histórico/i }));
    await within(cmpSaveRegion).findByText(/Simulação salva no seu histórico/i);
    expect(savePayloads[1]).toEqual({
      engineExecutionId: 'cmp-exec-902',
      title: null,
      notes: null,
    });

    // 3. Laboratório de Cenários -> salvar
    fireEvent.click(screen.getByRole('tab', { name: 'Laboratório de Cenários' }));
    fireEvent.click(screen.getByRole('button', { name: 'Executar Laboratório de Cenários' }));
    const scnSaveRegion = await screen.findByRole('region', { name: /Salvar execução no histórico/i });
    fireEvent.click(within(scnSaveRegion).getByRole('button', { name: /Salvar no histórico/i }));
    await within(scnSaveRegion).findByText(/Simulação salva no seu histórico/i);
    expect(savePayloads[2]).toEqual({
      engineExecutionId: 'scn-exec-903',
      title: null,
      notes: null,
    });

    for (const payload of savePayloads) {
      expect(Object.keys(payload).sort()).toEqual(['engineExecutionId', 'notes', 'title']);
      expect(payload).not.toHaveProperty('resultPayload');
      expect(payload).not.toHaveProperty('hit_statistics');
    }
  });

  it('trata duplicidade 409 DUPLICATE_SIMULATION e recibo expirado 410 RECEIPT_EXPIRED ao salvar', async () => {
    let postStatus = 409;
    let postBody: Record<string, unknown> = {
      error: 'DUPLICATE_SIMULATION',
      message: 'Execução já salva.',
      details: { existingPublicId: 'existing-pub-123' },
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === '/api/lotteries' || url.startsWith('/api/lotteries?')) {
          return new Response(JSON.stringify(lotteriesResponseBody()), { status: 200 });
        }
        if (url === '/api/simulations/monte-carlo' || url === '/api/simulations/local/monte-carlo') {
          return new Response(JSON.stringify(buildMockSimulateResponse('mc-dup-1')), { status: 200 });
        }
        if (url === '/api/simulations/history' && init?.method === 'POST') {
          return new Response(JSON.stringify(postBody), { status: postStatus });
        }
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      })
    );

    render(<SimulationsView />);
    await screen.findByRole('heading', { name: /Módulo 01 · Simulador Monte Carlo/i });
    fireEvent.click(screen.getByRole('button', { name: /Executar Simulação Monte Carlo/i }));
    const saveRegion = await screen.findByRole('region', { name: /Salvar execução no histórico/i });
    fireEvent.click(within(saveRegion).getByRole('button', { name: /Salvar no histórico/i }));

    const dupAlert = await within(saveRegion).findByRole('alert');
    expect(dupAlert).toHaveTextContent(/existing-pub-123/);
    expect(within(saveRegion).getByRole('button', { name: /Já salvo no histórico/i })).toBeDisabled();

    // Testa 410 RECEIPT_EXPIRED em outra montagem
    cleanup();
    postStatus = 410;
    postBody = { error: 'RECEIPT_EXPIRED', message: 'Recibo expirado.' };
    render(<SimulationsView />);
    await screen.findByRole('heading', { name: /Módulo 01 · Simulador Monte Carlo/i });
    fireEvent.click(screen.getByRole('button', { name: /Executar Simulação Monte Carlo/i }));
    const saveRegion2 = await screen.findByRole('region', { name: /Salvar execução no histórico/i });
    fireEvent.click(within(saveRegion2).getByRole('button', { name: /Salvar no histórico/i }));
    const expAlert = await within(saveRegion2).findByRole('alert');
    expect(expAlert).toHaveTextContent(/expir/i);
  });

  it('lista histórico sem resultPayload, pagina por cursor, aplica filtros, abre detalhes verificados e bloqueia payload corrompido (409)', async () => {
    const item1 = makeSummary({ publicId: 'pub-0001', title: 'Estudo Alfa' });
    const item2 = makeSummary({
      publicId: 'pub-0002',
      title: 'Estudo Beta',
      simulationKind: 'compare',
      lotteryCode: 'lotofacil',
      lotteryName: 'Lotofácil',
    });
    const item3 = makeSummary({ publicId: 'pub-0003', title: 'Estudo Gama (Página 2)' });
    const recordedUrls: string[] = [];
    let detailShouldFailIntegrity = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        recordedUrls.push(url);

        if (url === '/api/lotteries') {
          return new Response(JSON.stringify(lotteriesResponseBody()), { status: 200 });
        }
        if (url.startsWith('/api/simulations/history?')) {
          if (url.includes('cursor=page-2')) {
            return new Response(
              JSON.stringify({ items: [item1, item3], nextCursor: null, hasMore: false, limit: 20 }),
              { status: 200 }
            );
          }
          if (url.includes('lotteryCode=lotofacil')) {
            return new Response(
              JSON.stringify({ items: [item2], nextCursor: null, hasMore: false, limit: 20 }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({ items: [item1, item2], nextCursor: 'page-2', hasMore: true, limit: 20 }),
            { status: 200 }
          );
        }
        if (url === '/api/simulations/history/pub-0001') {
          if (detailShouldFailIntegrity) {
            return new Response(
              JSON.stringify({
                error: 'PAYLOAD_INTEGRITY_FAILED',
                message: 'Hash SHA-256 divergente do registro persistido.',
              }),
              { status: 409 }
            );
          }
          return new Response(
            JSON.stringify({ simulation: makeDetail({ publicId: 'pub-0001', title: 'Estudo Alfa' }) }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      })
    );

    const { container } = render(<SimulationHistoryView />);
    expect(await screen.findByText('Estudo Alfa')).toBeInTheDocument();
    expect(screen.getByText('Estudo Beta')).toBeInTheDocument();
    // Sem tabelas apertadas no layout responsivo
    expect(container.querySelectorAll('table')).toHaveLength(0);

    // Paginação por cursor evita duplicação de pub-0001
    fireEvent.click(screen.getByRole('button', { name: /Carregar mais simulações/i }));
    expect(await screen.findByText('Estudo Gama (Página 2)')).toBeInTheDocument();
    expect(screen.getAllByText('Estudo Alfa')).toHaveLength(1);

    // Abrir detalhes e verificar integridade + aviso histórico + JSON expansível + cópia SHA-256
    const alfaCard = screen.getByText('Estudo Alfa').closest('article')!;
    fireEvent.click(within(alfaCard).getByRole('button', { name: /Visualizar/i }));
    expect(
      await screen.findByText(/Integridade criptográfica verificada pelo servidor/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/não executa novamente o motor matemático Python/i)
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: /Resultado histórico completo persistido/i })
    );
    expect(screen.getByText(/"python_fastapi_engine"/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Parâmetros registrados da execução/i }));
    expect(screen.getByText(/"chosen_count": 6/)).toBeInTheDocument();

    // Copiar identificador público
    fireEvent.click(screen.getByRole('button', { name: /Copiar identificador público/i }));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('pub-0001');

    // Voltar e simular erro de integridade 409 PAYLOAD_INTEGRITY_FAILED
    fireEvent.click(screen.getByRole('button', { name: /Voltar para a listagem/i }));
    detailShouldFailIntegrity = true;
    const alfaCardAgain = (await screen.findByText('Estudo Alfa')).closest('article')!;
    fireEvent.click(within(alfaCardAgain).getByRole('button', { name: /Visualizar/i }));
    const integrityAlert = await screen.findByRole('alert');
    expect(integrityAlert).toHaveTextContent(/integridade/i);
    expect(screen.queryByText(/"python_fastapi_engine"/)).not.toBeInTheDocument();

    // Voltar e aplicar filtros
    fireEvent.click(screen.getByRole('button', { name: /Voltar para a listagem/i }));
    fireEvent.change(await screen.findByLabelText('Buscar por título'), {
      target: { value: 'Beta' },
    });
    fireEvent.change(screen.getByLabelText('Modalidade'), { target: { value: 'lotofacil' } });
    fireEvent.change(screen.getByLabelText('Tipo de simulação'), { target: { value: 'compare' } });
    fireEvent.change(screen.getByLabelText('De'), { target: { value: '2026-01-01' } });
    fireEvent.change(screen.getByLabelText('Até'), { target: { value: '2026-01-31' } });
    fireEvent.click(screen.getByRole('button', { name: /Aplicar filtros/i }));

    await waitFor(() => {
      const match = recordedUrls.find(
        (u) =>
          u.includes('search=Beta') &&
          u.includes('lotteryCode=lotofacil') &&
          u.includes('simulationKind=compare') &&
          u.includes('fromDate=2026-01-01T00%3A00%3A00.000Z') &&
          u.includes('toDate=2026-01-31T23%3A59%3A59.999Z')
      );
      expect(match).toBeDefined();
    });

    fireEvent.click(screen.getByRole('button', { name: /Limpar filtros/i }));
    await waitFor(() => expect(screen.getByLabelText('Buscar por título')).toHaveValue(''));
  });

  it('compara registros históricos (reexecuted: false), edita metadados via PATCH e exclui logicamente limpando detalhe/comparação', async () => {
    const itemA = makeSummary({ publicId: 'cmp-a', title: 'Run A' });
    const itemB = makeSummary({ publicId: 'cmp-b', title: 'Run B' });
    let patchPayload: Record<string, unknown> | null = null;
    let deletedIds: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = init?.method ?? 'GET';

        if (url === '/api/lotteries') {
          return new Response(JSON.stringify(lotteriesResponseBody()), { status: 200 });
        }
        if (url.startsWith('/api/simulations/history?')) {
          return new Response(
            JSON.stringify({ items: [itemA, itemB], nextCursor: null, hasMore: false, limit: 20 }),
            { status: 200 }
          );
        }
        if (url === '/api/simulations/history/compare' && method === 'POST') {
          return new Response(JSON.stringify(makeCompareResponse([itemA, itemB])), { status: 200 });
        }
        if (url === '/api/simulations/history/cmp-a' && method === 'PATCH') {
          patchPayload = JSON.parse(String(init?.body ?? '{}'));
          return new Response(
            JSON.stringify({
              simulation: makeSummary({
                publicId: 'cmp-a',
                title: String(patchPayload?.title ?? ''),
                notes: String(patchPayload?.notes ?? ''),
              }),
            }),
            { status: 200 }
          );
        }
        if (url === '/api/simulations/history/cmp-a' && method === 'DELETE') {
          deletedIds.push('cmp-a');
          return new Response(
            JSON.stringify({
              deleted: { publicId: 'cmp-a', status: 'deleted', deletedAt: '2026-01-16T00:00:00.000Z' },
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      })
    );

    render(<SimulationHistoryView />);
    expect(await screen.findByText('Run A')).toBeInTheDocument();
    expect(screen.getByText('Run B')).toBeInTheDocument();

    // Selecionar 2 itens e comparar
    const cardA = screen.getByText('Run A').closest('article')!;
    const cardB = screen.getByText('Run B').closest('article')!;
    fireEvent.click(within(cardA).getByLabelText(/Comparar/i));
    fireEvent.click(within(cardB).getByLabelText(/Comparar/i));
    fireEvent.click(screen.getByRole('button', { name: /Comparar selecionadas/i }));

    expect(
      await screen.findByText(/Comparação histórica persistida/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/reexecuted: false/i)).toBeInTheDocument();
    expect(
      screen.getByText(/Nenhuma simulação foi reexecutada/i)
    ).toBeInTheDocument();

    // Editar metadados (apenas título e observações)
    fireEvent.click(within(cardA).getByRole('button', { name: /Editar/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/Título/i), {
      target: { value: 'Run A Atualizado' },
    });
    fireEvent.change(within(dialog).getByLabelText(/Observações/i), {
      target: { value: 'Nova observação auditada' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /Salvar alterações/i }));

    await waitFor(() => {
      // Sincronizado tanto na listagem quanto no painel de comparação aberto
      expect(screen.getAllByText('Run A Atualizado').length).toBeGreaterThanOrEqual(2);
    });
    expect(patchPayload).toEqual({
      title: 'Run A Atualizado',
      notes: 'Nova observação auditada',
    });

    // Tecla Escape fecha modal de edição
    const updatedCardA = screen
      .getAllByText('Run A Atualizado')
      .map((el) => el.closest('article'))
      .find((el): el is HTMLElement => el !== null)!;
    fireEvent.click(within(updatedCardA).getByRole('button', { name: /Editar/i }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // Excluir logicamente deve remover item da lista e limpar comparação que o continha
    fireEvent.click(within(updatedCardA).getByRole('button', { name: /Excluir/i }));
    const delDialog = await screen.findByRole('dialog');
    expect(delDialog).toHaveTextContent(/exclusão lógica/i);
    fireEvent.click(within(delDialog).getByRole('button', { name: /Confirmar exclusão/i }));

    await waitFor(() => {
      expect(deletedIds).toEqual(['cmp-a']);
      expect(screen.queryByText('Run A Atualizado')).not.toBeInTheDocument();
      expect(screen.queryByText(/Comparação histórica persistida/i)).not.toBeInTheDocument();
    });
  });

  it('exibe gate de autenticação quando deslogado e integra Histórico de simulações na navegação do App', async () => {
    mockedRole = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ items: [] }), { status: 200 }))
    );

    render(<SimulationHistoryView />);
    expect(
      await screen.findByRole('region', {
        name: /Autenticação necessária para acessar o histórico/i,
      })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Entrar com Google' }));
    expect(mockedSignIn).toHaveBeenCalledTimes(1);

    cleanup();
    mockedRole = 'user';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === '/api/lotteries') {
          return new Response(JSON.stringify(lotteriesResponseBody()), { status: 200 });
        }
        return new Response(JSON.stringify({ items: [], nextCursor: null, hasMore: false, limit: 20 }), {
          status: 200,
        });
      })
    );

    render(<App />);
    const desktopNav = screen.getByRole('navigation', { name: 'Menu principal' });
    const historyBtn = within(desktopNav).getByRole('button', { name: 'Histórico de simulações' });
    fireEvent.click(historyBtn);

    expect(
      await screen.findByRole('heading', { name: 'Histórico de simulações' })
    ).toBeInTheDocument();

    // Verifica drawer mobile
    fireEvent.click(screen.getByRole('button', { name: 'Abrir menu' }));
    const closeBtn = await screen.findByRole('button', { name: 'Fechar menu' });
    expect(screen.getAllByRole('button', { name: 'Histórico de simulações' }).length).toBeGreaterThanOrEqual(2);
    fireEvent.click(closeBtn);
  });

  it('isola estados de carregamento, erros por operação e sessão no hook useSimulationHistory', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = init?.method ?? 'GET';
        if (
          method === 'GET' &&
          (url === '/api/simulations/history' || url.startsWith('/api/simulations/history?'))
        ) {
          return new Response(
            JSON.stringify({ error: 'FORBIDDEN', message: 'Acesso negado.' }),
            { status: 403 }
          );
        }
        if (url === '/api/simulations/history/detail-404') {
          return new Response(
            JSON.stringify({ error: 'NOT_FOUND', message: 'Não encontrado.' }),
            { status: 404 }
          );
        }
        if (url === '/api/simulations/history/compare') {
          return new Response(
            JSON.stringify({ error: 'VALIDATION_ERROR', message: 'IDs inválidos.' }),
            { status: 422 }
          );
        }
        if (method === 'POST' && url === '/api/simulations/history') {
          return new Response(
            JSON.stringify({ error: 'PAYLOAD_TOO_LARGE', message: 'Excedeu limite.' }),
            { status: 413 }
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      })
    );

    const { result, rerender } = renderHook(
      ({ token }: { token: string | null }) => useSimulationHistory(token),
      { initialProps: { token: 'token-1' as string | null } }
    );

    await act(async () => {
      await expect(result.current.loadList()).rejects.toThrow();
      await expect(result.current.loadDetail('detail-404')).rejects.toThrow();
      await expect(result.current.compare(['a', 'b'])).rejects.toThrow();
      await expect(
        result.current.save({ engineExecutionId: 'exec-big' })
      ).rejects.toThrow();
    });

    expect(result.current.errors.list?.status).toBe(403);
    expect(result.current.errors.detail?.status).toBe(404);
    expect(result.current.errors.compare?.status).toBe(422);
    expect(result.current.errors.save?.status).toBe(413);
    expect(result.current.loadingList).toBe(false);
    expect(result.current.loadingMore).toBe(false);
    expect(result.current.loadingDetail).toBe(false);
    expect(result.current.saving).toBe(false);
    expect(result.current.updating).toBe(false);
    expect(result.current.deleting).toBe(false);
    expect(result.current.comparing).toBe(false);

    // Trocar token limpa completamente os erros e o estado em memória
    rerender({ token: null });
    await waitFor(() => {
      expect(result.current.errors.list).toBeNull();
      expect(result.current.errors.detail).toBeNull();
      expect(result.current.errors.compare).toBeNull();
      expect(result.current.errors.save).toBeNull();
      expect(result.current.items).toEqual([]);
    });
  });

  it('regressão: nunca exibe resultPayload nem rótulo "JSON verificado" quando integrity.verified=false e status=legacy_no_payload', () => {
    const detailWithUnverifiedPayload = makeDetail({
      publicId: 'unverified-legacy-01',
      title: 'Registro com payload sem verificação',
      resultPayload: {
        secret_unverified_marker: 'NAO_EXIBIR_SEM_INTEGRIDADE',
        arbitrary_value: 999999,
      },
      integrity: {
        verified: false,
        status: 'legacy_no_payload',
        resultPayloadSha256: null,
        resultPayloadBytes: null,
        canonicalizationVersion: null,
      },
    });

    render(
      <SimulationHistoryDetailPanel
        detail={detailWithUnverifiedPayload}
        loading={false}
        error={null}
        updating={false}
        deleting={false}
        onBack={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    expect(screen.queryByText(/NAO_EXIBIR_SEM_INTEGRIDADE/)).not.toBeInTheDocument();
    expect(screen.queryByText(/JSON verificado/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Resultado histórico completo/i })).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/integridade não confirmada/i);
    expect(screen.getByText(/Resultado completo ocultado por segurança/i)).toBeInTheDocument();
  });

  it('regressão: descarta respostas atrasadas de sessão anterior para list, detail e compare', async () => {
    interface Deferred<T> {
      promise: Promise<T>;
      resolve: (value: T) => void;
    }
    const defer = <T,>(): Deferred<T> => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    };

    const listA = defer<Response>();
    const listB = defer<Response>();
    const detailA = defer<Response>();
    const detailB = defer<Response>();
    const compareA = defer<Response>();
    const compareB = defer<Response>();

    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
        const isA = auth === 'Bearer token-A';

        if (url === '/api/simulations/history' || url.startsWith('/api/simulations/history?')) {
          return isA ? listA.promise : listB.promise;
        }
        if (url === '/api/simulations/history/det-1') {
          return isA ? detailA.promise : detailB.promise;
        }
        if (url === '/api/simulations/history/compare') {
          return isA ? compareA.promise : compareB.promise;
        }
        return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
      })
    );

    const itemA = makeSummary({ publicId: 'item-A', title: 'Registro Sessão A' });
    const itemB = makeSummary({ publicId: 'item-B', title: 'Registro Sessão B' });
    const detA = makeDetail({ publicId: 'det-A', title: 'Detalhe Sessão A' });
    const detB = makeDetail({ publicId: 'det-B', title: 'Detalhe Sessão B' });
    const cmpA = makeCompareResponse([itemA, makeSummary({ publicId: 'item-A2', title: 'A2' })]);
    const cmpB = makeCompareResponse([itemB, makeSummary({ publicId: 'item-B2', title: 'B2' })]);

    const { result, rerender } = renderHook(
      ({ token }: { token: string | null }) => useSimulationHistory(token),
      { initialProps: { token: 'token-A' as string | null } }
    );

    // 1. Inicia list, detail e compare com token-A (sem resolver ainda)
    let pListA!: Promise<unknown>;
    let pDetailA!: Promise<unknown>;
    let pCompareA!: Promise<unknown>;
    act(() => {
      pListA = result.current.loadList();
      pDetailA = result.current.loadDetail('det-1');
      pCompareA = result.current.compare(['a1', 'a2']);
    });

    // 2. Troca para token-B antes de A responder
    rerender({ token: 'token-B' });

    // 3. Inicia e resolve primeiro as consultas de token-B
    let pListB!: Promise<unknown>;
    let pDetailB!: Promise<unknown>;
    let pCompareB!: Promise<unknown>;
    act(() => {
      pListB = result.current.loadList();
      pDetailB = result.current.loadDetail('det-1');
      pCompareB = result.current.compare(['b1', 'b2']);
    });

    await act(async () => {
      listB.resolve(
        new Response(JSON.stringify({ items: [itemB], nextCursor: null, hasMore: false, limit: 20 }), {
          status: 200,
        })
      );
      detailB.resolve(new Response(JSON.stringify({ simulation: detB }), { status: 200 }));
      compareB.resolve(new Response(JSON.stringify(cmpB), { status: 200 }));
      await Promise.all([pListB, pDetailB, pCompareB]);
    });

    expect(result.current.items.map((i) => i.publicId)).toEqual(['item-B']);
    expect(result.current.selectedDetail?.publicId).toBe('det-B');
    expect(result.current.comparison?.items.map((i) => i.publicId)).toEqual(['item-B', 'item-B2']);

    // 4. Resolve posteriormente as consultas atrasadas de token-A
    await act(async () => {
      listA.resolve(
        new Response(JSON.stringify({ items: [itemA], nextCursor: 'old-cur', hasMore: true, limit: 20 }), {
          status: 200,
        })
      );
      detailA.resolve(new Response(JSON.stringify({ simulation: detA }), { status: 200 }));
      compareA.resolve(new Response(JSON.stringify(cmpA), { status: 200 }));
      await Promise.all([pListA, pDetailA, pCompareA]);
    });

    // 5. Confirma que os dados de A não substituíram os dados de B
    expect(result.current.items.map((i) => i.publicId)).toEqual(['item-B']);
    expect(result.current.nextCursor).toBeNull();
    expect(result.current.hasMore).toBe(false);
    expect(result.current.selectedDetail?.publicId).toBe('det-B');
    expect(result.current.comparison?.items.map((i) => i.publicId)).toEqual(['item-B', 'item-B2']);
    expect(result.current.loadingList).toBe(false);
    expect(result.current.loadingDetail).toBe(false);
    expect(result.current.comparing).toBe(false);
  });
});

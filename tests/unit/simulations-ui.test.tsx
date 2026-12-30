// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/App';
import { SimulationsView } from '../../src/modules/simulations/SimulationsView';

let mockedRole: 'user' | 'admin' | null = 'user';
const mockedSignIn = vi.fn(async () => undefined);

const stableSimAuthFetch = (input: RequestInfo | URL, init?: RequestInit) => {
  const headers = new Headers(init?.headers);
  if (mockedRole) headers.set('Authorization', 'Bearer mock-firebase-jwt-token');
  return globalThis.fetch(input, { ...init, headers });
};

vi.mock('../../src/modules/auth/AuthContext', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({
    firebaseUser: mockedRole ? { uid: 'uid-sim-test', email: 'sim@lotus.local' } : null,
    profile: mockedRole
      ? {
          id: 10,
          uid: 'uid-sim-test',
          name: 'Pesquisador Teste',
          email: 'sim@lotus.local',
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
    authFetch: stableSimAuthFetch,
  }),
}));

const SAMPLE_SHA256 = 'a'.repeat(64);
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

function buildMockSimulateResponse(seed = '9223372036854775807', considerOrder = false) {
  return {
    execution_source: 'python_fastapi_engine' as const,
    seedText: seed,
    metadata: {
      execution_id: 'mc-exec-001',
      lottery_code: 'mega-sena',
      num_simulations: 10000,
      batch_size: 10000,
      batches_executed: 1,
      seed,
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
        seed,
        seed_auto_generated: false,
        chosen_count: 6,
        reference_bet: null,
        reference_bet_mode: 'canonical_symmetric',
        consider_order: considerOrder,
        confidence_level: 0.95,
        observation_points: [1000, 5000, 10000],
      },
      mathematical_parameters: {
        lottery_code: 'mega-sena',
        universe_size: 60,
        drawn_count: 6,
        total_draw_space_combinations: '50063860',
        order_matters: false,
        sampling_without_replacement: true,
      },
      reproducibility_signature: SAMPLE_SHA256,
      reproducibility_notice:
        'Reprodução garantida apenas na mesma versão do motor, Python e algoritmo RNG.',
      independence_axiom_notice:
        'Resultados anteriores não alteram a probabilidade dos próximos sorteios.',
      monte_carlo_disclaimer: 'Simulação estocástica aproximada com erro O(1/sqrt(n)).',
    },
    number_frequencies: [
      {
        number: 1,
        simulated_count: 1012,
        simulated_frequency: 0.1012,
        simulated_percentage: 10.12,
        expected_count: 1000,
        theoretical_probability: 0.1,
        theoretical_percentage: 10.0,
        absolute_difference: 0.0012,
        relative_difference_pct: 1.2,
        theoretical_standard_error: 0.003,
        empirical_standard_error: 0.003,
        confidence_interval: SAMPLE_CI,
      },
      {
        number: 2,
        simulated_count: 988,
        simulated_frequency: 0.0988,
        simulated_percentage: 9.88,
        expected_count: 1000,
        theoretical_probability: 0.1,
        theoretical_percentage: 10.0,
        absolute_difference: -0.0012,
        relative_difference_pct: -1.2,
        theoretical_standard_error: 0.003,
        empirical_standard_error: 0.003,
        confidence_interval: SAMPLE_CI,
      },
    ],
    positional_frequencies: considerOrder
      ? [
          {
            position: 1,
            entries: [
              {
                number: 1,
                simulated_count: 168,
                simulated_frequency: 0.0168,
                theoretical_probability: 1 / 60,
                absolute_difference: 0.00013,
                theoretical_standard_error: 0.0012,
              },
            ],
          },
        ]
      : null,
    parity_distribution: [
      {
        even_count: 3,
        odd_count: 3,
        is_impossible: false,
        simulated_count: 3400,
        simulated_frequency: 0.34,
        simulated_percentage: 34.0,
        theoretical_probability: 0.3357,
        theoretical_percentage: 33.57,
        absolute_difference: 0.0043,
        relative_difference_pct: 1.28,
        confidence_interval: SAMPLE_CI,
      },
    ],
    sum_statistics: {
      count: 10000,
      mean: 183.1,
      median: 183,
      std_dev: 40.2,
      population_std_dev: 40.19,
      standard_error_of_mean: 0.4,
      min: 31,
      max: 338,
      percentiles: { p5: 117, p25: 155, p50: 183, p75: 211, p95: 249 },
      theoretical_mean: 183,
      mean_absolute_difference: 0.1,
      theoretical_std_dev: 40.3,
    },
    even_count_statistics: {
      count: 10000,
      mean: 3.01,
      median: 3,
      std_dev: 1.17,
      population_std_dev: 1.17,
      standard_error_of_mean: 0.01,
      min: 0,
      max: 6,
      percentiles: { p5: 1, p25: 2, p50: 3, p75: 4, p95: 5 },
      theoretical_mean: 3.0,
      mean_absolute_difference: 0.01,
      theoretical_std_dev: 1.17,
    },
    hit_distribution: [
      {
        hits: 0,
        is_impossible: false,
        simulated_count: 5150,
        simulated_frequency: 0.515,
        simulated_percentage: 51.5,
        expected_count: 5159.4,
        theoretical_probability: 0.51594,
        theoretical_percentage: 51.594,
        theoretical_exact_fraction: '25827165 / 50063860',
        theoretical_scientific_notation: '5.1594E-01',
        absolute_difference: -0.00094,
        relative_difference_pct: -0.18,
        theoretical_standard_error: 0.005,
        empirical_standard_error: 0.005,
        confidence_interval: SAMPLE_CI,
        is_official_prize_hit_count_for_simple_bet: false,
      },
    ],
    hit_statistics: {
      count: 10000,
      mean: 0.601,
      median: 0,
      std_dev: 0.72,
      population_std_dev: 0.72,
      standard_error_of_mean: 0.007,
      min: 0,
      max: 4,
      percentiles: { p5: 0, p25: 0, p50: 0, p75: 1, p95: 2 },
      theoretical_mean: 0.6,
      mean_absolute_difference: 0.001,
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
      hit_vs_prize_clarification: 'Medição exata de acertos X=r.',
    },
    convergence_report: {
      summary: {
        checkpoints_count: 2,
        observation_points: [1000, 10000],
        converged_guaranteed: false,
      },
      checkpoints: [
        {
          simulations_completed: 1000,
          number_uniformity: {
            theoretical_marginal_probability: 0.1,
            max_absolute_difference: 0.02,
            mean_absolute_difference: 0.007,
          },
          draw_sum: { observed_mean: 184.2, theoretical_mean: 183, absolute_difference: 1.2 },
          parity: { observed_even_proportion: 0.503, theoretical_even_proportion: 0.5, absolute_difference: 0.003 },
          hit_distribution: {
            total_variation_distance: 0.012,
            l1_error: 0.024,
            max_absolute_difference: 0.01,
            by_hits: [],
          },
        },
        {
          simulations_completed: 10000,
          number_uniformity: {
            theoretical_marginal_probability: 0.1,
            max_absolute_difference: 0.006,
            mean_absolute_difference: 0.002,
          },
          draw_sum: { observed_mean: 183.1, theoretical_mean: 183, absolute_difference: 0.1 },
          parity: { observed_even_proportion: 0.501, theoretical_even_proportion: 0.5, absolute_difference: 0.001 },
          hit_distribution: {
            total_variation_distance: 0.0021,
            l1_error: 0.0042,
            max_absolute_difference: 0.0011,
            by_hits: [],
          },
        },
      ],
      convergence_disclaimer: 'Redução esperada na escala 1/sqrt(n); sem garantia determinística.',
    },
  };
}

function buildMockCompareResponse(independent = true) {
  return {
    execution_source: 'python_fastapi_engine' as const,
    comparison_id: 'cmp-exec-001',
    lottery_code: 'mega-sena',
    num_simulations: 10000,
    batch_size: 10000,
    seed: '42',
    seedText: '42',
    same_draw_stream_for_comparison: !independent,
    comparison_methodology: independent ? 'independent_streams' : 'paired_shared_stream',
    seed_derivation_method: 'sha256_domain_separated',
    derived_seeds: independent
      ? [
          {
            config_index: 0,
            name: 'Aposta simples (6 dez.)',
            derived_seed: '1000001',
            derivation_method: 'sha256_domain_separated',
            domain: 'lotus:cmp:0',
          },
          {
            config_index: 1,
            name: 'Aposta múltipla (7 dez.)',
            derived_seed: '2000002',
            derivation_method: 'sha256_domain_separated',
            domain: 'lotus:cmp:1',
          },
        ]
      : [],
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
        execution_id: 'cfg-exec-1',
        seed_used: independent ? '1000001' : '42',
        seed_derivation_method: 'sha256_domain_separated',
        seed_domain: 'lotus:cmp:0',
        reproducibility_signature: 'b'.repeat(64),
        processing_time_seconds: 0.1,
        hit_statistics: {
          count: 10000,
          mean: 0.602,
          median: 0,
          std_dev: 0.72,
          population_std_dev: 0.72,
          standard_error_of_mean: 0.007,
          min: 0,
          max: 4,
          percentiles: { p5: 0, p25: 0, p50: 0, p75: 1, p95: 2 },
          theoretical_mean: 0.6,
        },
        hit_distribution: buildMockSimulateResponse().hit_distribution!,
        theoretical_comparison: buildMockSimulateResponse().theoretical_comparison!,
        convergence_summary: null,
      },
      {
        configuration: {
          name: 'Aposta múltipla (7 dez.)',
          chosen_count: 7,
          reference_bet: null,
          reference_bet_mode: 'canonical_symmetric',
        },
        execution_id: 'cfg-exec-2',
        seed_used: independent ? '2000002' : '42',
        seed_derivation_method: 'sha256_domain_separated',
        seed_domain: 'lotus:cmp:1',
        reproducibility_signature: 'c'.repeat(64),
        processing_time_seconds: 0.11,
        hit_statistics: {
          count: 10000,
          mean: 0.701,
          median: 1,
          std_dev: 0.77,
          population_std_dev: 0.77,
          standard_error_of_mean: 0.007,
          min: 0,
          max: 4,
          percentiles: { p5: 0, p25: 0, p50: 1, p75: 1, p95: 2 },
          theoretical_mean: 0.7,
        },
        hit_distribution: buildMockSimulateResponse().hit_distribution!,
        theoretical_comparison: buildMockSimulateResponse().theoretical_comparison!,
        convergence_summary: null,
      },
    ],
    reproducibility_notice: 'Mesmo motor e RNG reproduzem exatamente.',
    independence_axiom_notice: 'Sorteios independentes.',
    monte_carlo_disclaimer: 'Comparador neutro sem ranking.',
  };
}

function buildMockScenarioResponse(costAvailable: boolean) {
  const compareBase = buildMockCompareResponse(false);
  return {
    execution_source: 'python_fastapi_engine' as const,
    comparison_id: 'scn-exec-001',
    lottery_code: 'mega-sena',
    num_simulations: 10000,
    batch_size: 10000,
    base_seed: '777',
    seedText: '777',
    seed_auto_generated: false,
    derived_seeds: [],
    comparison_methodology: 'paired_shared_stream',
    same_draw_stream_for_comparison: true,
    seed_derivation_method: 'paired',
    engine_version: '1.0.0',
    scenario_lab_version: '1.0.0',
    python_version: '3.12.3',
    python_implementation: 'CPython',
    rng_algorithm: 'PCG64',
    rng_generator_id: 'numpy.random.PCG64',
    executed_at_utc: '2026-01-15T12:00:00+00:00',
    execution_time_seconds: 0.25,
    track_memory_enabled: false,
    peak_traced_memory_bytes: 0,
    memory_tracking_scope: 'disabled',
    reproducibility_signature: 'd'.repeat(64),
    individual_results: compareBase.configurations.map((c, idx) => ({
      name: c.configuration.name,
      lottery_code: 'mega-sena',
      chosen_count: c.configuration.chosen_count,
      reference_bet: null,
      reference_bet_mode: 'canonical_symmetric',
      equivalent_simple_combinations: idx === 0 ? 1 : 7,
      execution_id: c.execution_id,
      seed_used: c.seed_used,
      seed_derivation_method: c.seed_derivation_method,
      seed_domain: c.seed_domain,
      reproducibility_signature: c.reproducibility_signature,
      processing_time_seconds: c.processing_time_seconds,
      hit_statistics: c.hit_statistics,
      hit_distribution: c.hit_distribution,
      theoretical_comparison: c.theoretical_comparison,
      convergence_summary: null,
      combinatorial_coverage: {
        name: c.configuration.name,
        lottery_code: 'mega-sena',
        universe_size: 60,
        drawn_count: 6,
        chosen_count: c.configuration.chosen_count,
        reference_bet_mode: 'canonical_symmetric',
        reference_bet: null,
        equivalent_simple_combinations: idx === 0 ? 1 : 7,
        covered_drawn_subsets_count: idx === 0 ? 1 : 7,
        covered_drawn_subset_size: 6,
        total_draw_space_combinations: '50063860',
        space_coverage_fraction: idx === 0 ? '1 / 50063860' : '7 / 50063860',
        space_coverage_percentage: idx === 0 ? 0.000002 : 0.000014,
        space_coverage_scientific: idx === 0 ? '1.997E-08' : '1.398E-07',
        main_prize_probability: idx === 0 ? 1 / 50063860 : 7 / 50063860,
        main_prize_odds_one_in: idx === 0 ? '50063860' : '7151980',
        any_prize_probability: idx === 0 ? 0.00043 : 0.00301,
        any_prize_odds_one_in: idx === 0 ? '2298' : '332',
        official_prize_hit_tiers: [4, 5, 6],
        guarantees_win: false,
        coverage_vs_prize_distinction: 'Cobertura não garante acerto.',
        exclusive_drawn_subsets_count: null,
        shared_with_other_configs_subsets_count: null,
      },
      cost_analysis: {
        name: c.configuration.name,
        lottery_code: 'mega-sena',
        cost_available: costAvailable,
        cost_unavailable_reason: costAvailable
          ? null
          : 'Sem tarifa verificada vigente em 2005-01-01.',
        equivalent_simple_combinations: idx === 0 ? 1 : 7,
        simple_bet_price_cents: costAvailable ? 600 : null,
        simple_bet_price_formatted: costAvailable ? 'R$ 6,00' : null,
        total_cost_cents: costAvailable ? (idx === 0 ? 600 : 4200) : null,
        total_cost_formatted: costAvailable ? (idx === 0 ? 'R$ 6,00' : 'R$ 42,00') : null,
        tariff_version_number: costAvailable ? 4 : null,
        tariff_valid_from: costAvailable ? '2025-07-10T00:00:00+00:00' : null,
        tariff_valid_to: null,
        tariff_is_verified: costAvailable,
        tariff_official_source: costAvailable ? 'Caixa R$ 6,00' : null,
        tariff_source_url: null,
        cost_delta_vs_baseline_cents: costAvailable ? (idx === 0 ? 0 : 3600) : null,
        cost_ratio_vs_baseline: costAvailable ? (idx === 0 ? 1 : 7) : null,
      },
    })),
    coverage_analysis: {
      lottery_code: 'mega-sena',
      drawn_subset_size: 6,
      total_draw_space_combinations: '50063860',
      configurations_count: 2,
      is_aggregate_coverage_determined: false,
      canonical_configurations: ['Aposta simples (6 dez.)', 'Aposta múltipla (7 dez.)'],
      per_configuration: [],
      ensemble_coverage: {
        is_determined: false,
        determination_status: 'undetermined_canonical_configurations_present',
        undetermined_reason: 'Configurações canônicas presentes.',
        nominal_equivalent_simple_combinations: 8,
        distinct_covered_drawn_subsets_count: null,
        redundant_drawn_subsets_count: null,
        redundancy_percentage: null,
        ensemble_space_coverage_fraction: null,
        ensemble_space_coverage_percentage: null,
        guarantees_win: false,
      },
      pairwise_subset_intersections: [],
      canonical_symmetry_notice:
        'Cobertura agregada não determinada por uso de representantes canônicos.',
      coverage_vs_guarantee_notice: 'Cobertura combinatória jamais garante prêmio.',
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
      note: 'Informe dezenas explícitas em todas as configurações para analisar sobreposição.',
      equiprobability_notice: 'Todas as apostas válidas têm mesma probabilidade.',
    },
    cost_analysis: {
      lottery_code: 'mega-sena',
      reference_datetime_utc: costAvailable
        ? '2026-01-15T12:00:00+00:00'
        : '2005-01-01T00:00:00+00:00',
      cost_available: costAvailable,
      cost_unavailable_reason: costAvailable
        ? null
        : 'Nenhuma tarifa oficial verificada para 2005-01-01.',
      tariff_applied: costAvailable
        ? {
            version_number: 4,
            simple_bet_price_cents: 600,
            valid_from: '2025-07-10T00:00:00+00:00',
            valid_to: null,
            official_source: 'Caixa Econômica Federal — R$ 6,00',
            is_verified: true,
          }
        : null,
      total_all_configurations_cost_cents: costAvailable ? 4800 : null,
      total_all_configurations_cost_formatted: costAvailable ? 'R$ 48,00' : null,
      baseline_configuration: 'Aposta simples (6 dez.)',
      strategy_comparisons: [],
    },
    theoretical_and_simulated_comparison: [
      {
        name: 'Aposta simples (6 dez.)',
        chosen_count: 6,
        equivalent_simple_combinations: 1,
        observed_mean_hits: 0.602,
        theoretical_mean_hits: 0.6,
        observed_std_dev: 0.72,
        theoretical_std_dev: 0.72,
        total_variation_distance: 0.0021,
        max_absolute_difference: 0.0011,
      },
      {
        name: 'Aposta múltipla (7 dez.)',
        chosen_count: 7,
        equivalent_simple_combinations: 7,
        observed_mean_hits: 0.701,
        theoretical_mean_hits: 0.7,
        observed_std_dev: 0.77,
        theoretical_std_dev: 0.77,
        total_variation_distance: 0.0025,
        max_absolute_difference: 0.0015,
      },
    ],
    methodological_notices: {
      reproducibility: 'Mesma seed reproduz no mesmo ambiente.',
      independence_axiom: 'Sorteios independentes.',
      monte_carlo_disclaimer: 'Simulação estocástica aproximada.',
    },
  };
}

function installSimulationFetchMock(options?: {
  noActiveLotteries?: boolean;
  simulateStatus?: number;
  simulateErrorBody?: Record<string, unknown>;
  simulateDelayMs?: number;
  scenarioCostAvailable?: boolean;
  considerOrderInResponse?: boolean;
}) {
  const noActiveLotteries = options?.noActiveLotteries ?? false;
  const simulateStatus = options?.simulateStatus ?? 200;
  const simulateDelayMs = options?.simulateDelayMs ?? 0;
  const scenarioCostAvailable = options?.scenarioCostAvailable ?? true;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();

      if (url === '/api/lotteries' || url.startsWith('/api/lotteries?')) {
        return new Response(
          JSON.stringify({
            total: 3,
            items: [
              {
                id: 1,
                code: 'mega-sena',
                name: 'Mega-Sena',
                status: noActiveLotteries ? 'awaiting_rules' : 'active',
                activeRuleVersionId: noActiveLotteries ? null : 10,
                activeRuleSummary: noActiveLotteries
                  ? null
                  : {
                      id: 10,
                      versionNumber: 1,
                      mathModelType: 'hypergeometric_single_group',
                      numberUniverseMin: 1,
                      numberUniverseMax: 60,
                      drawnNumbersCount: 6,
                      minNumbersToChoose: 6,
                      maxNumbersToChoose: 20,
                      officialSource: 'Caixa Econômica Federal',
                      validFrom: '2025-01-01T00:00:00.000Z',
                      validTo: null,
                    },
                activeTariffSummary: noActiveLotteries
                  ? null
                  : {
                      id: 4,
                      versionNumber: 4,
                      simpleBetPriceCents: 600,
                      currency: 'BRL',
                      validFrom: '2025-07-10T00:00:00.000Z',
                      validTo: null,
                      officialSource: 'Caixa R$ 6,00',
                      isVerified: true,
                    },
              },
              {
                id: 2,
                code: 'lotofacil',
                name: 'Lotofácil',
                status: noActiveLotteries ? 'awaiting_rules' : 'active',
                activeRuleVersionId: noActiveLotteries ? null : 20,
                activeRuleSummary: noActiveLotteries
                  ? null
                  : {
                      id: 20,
                      versionNumber: 1,
                      mathModelType: 'hypergeometric_single_group',
                      numberUniverseMin: 1,
                      numberUniverseMax: 25,
                      drawnNumbersCount: 15,
                      minNumbersToChoose: 15,
                      maxNumbersToChoose: 20,
                      officialSource: 'Caixa Econômica Federal',
                      validFrom: '2025-01-01T00:00:00.000Z',
                      validTo: null,
                    },
                activeTariffSummary: null,
              },
              {
                id: 3,
                code: 'mais-milionaria',
                name: '+Milionária',
                status: 'awaiting_rules',
                activeRuleVersionId: null,
                activeRuleSummary: null,
                activeTariffSummary: null,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url === '/api/lotteries/1') {
        return new Response(
          JSON.stringify({
            id: 1,
            code: 'mega-sena',
            name: 'Mega-Sena',
            status: 'active',
            ruleVersions: [],
            tariffVersions: [
              {
                id: 4,
                versionNumber: 4,
                simpleBetPriceCents: 600,
                currency: 'BRL',
                validFrom: '2025-07-10T00:00:00.000Z',
                validTo: null,
                officialSource: 'Caixa Econômica Federal — R$ 6,00',
                isVerified: true,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url === '/api/simulations/monte-carlo' || url === '/api/simulations/local/monte-carlo') {
        const isLocal = url.includes('/local/');
        if (simulateDelayMs > 0) {
          await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, simulateDelayMs);
            if (init?.signal) {
              init.signal.addEventListener('abort', () => {
                clearTimeout(timer);
                reject(new DOMException('Aborted', 'AbortError'));
              });
            }
          });
        }
        if (simulateStatus !== 200) {
          return new Response(
            JSON.stringify(
              options?.simulateErrorBody ?? {
                error: 'ERR_SIM',
                message: 'Erro simulado.',
              }
            ),
            { status: simulateStatus, headers: { 'Content-Type': 'application/json' } }
          );
        }
        const reqBody = init?.body ? JSON.parse(String(init.body)) : {};
        const simRes = buildMockSimulateResponse(
          typeof reqBody.seed === 'string' ? reqBody.seed : '9223372036854775807',
          Boolean(reqBody.considerOrder || options?.considerOrderInResponse)
        );
        return new Response(
          JSON.stringify(
            isLocal
              ? {
                  ...simRes,
                  execution_source: 'nodejs_local_engine',
                  runtime: 'nodejs',
                }
              : simRes
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url === '/api/simulations/compare' || url === '/api/simulations/local/compare') {
        const isLocal = url.includes('/local/');
        const reqBody = init?.body ? JSON.parse(String(init.body)) : {};
        const cmpRes = buildMockCompareResponse(Boolean(reqBody.independentStreams));
        return new Response(
          JSON.stringify(
            isLocal
              ? { ...cmpRes, execution_source: 'nodejs_local_engine', runtime: 'nodejs' }
              : cmpRes
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url === '/api/scenarios/compare' || url === '/api/scenarios/local/compare') {
        const isLocal = url.includes('/local/');
        const scnRes = buildMockScenarioResponse(scenarioCostAvailable);
        return new Response(
          JSON.stringify(
            isLocal
              ? { ...scnRes, execution_source: 'nodejs_local_engine', runtime: 'nodejs' }
              : scnRes
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(JSON.stringify({ total: 0, items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    })
  );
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
  installSimulationFetchMock();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Unitários UI — Simulações Monte Carlo, Comparador e Laboratório de Cenários', () => {
  it('renderiza catálogo filtrando modalidades válidas, desabilita awaiting_rules e alterna as 3 abas', async () => {
    render(<SimulationsView />);

    const select = (await screen.findByLabelText(
      /Modalidade Ativa \(Catálogo PostgreSQL\)/i
    )) as HTMLSelectElement;

    const options = Array.from(select.options);
    expect(options.find((o) => o.text.includes('Mega-Sena'))?.disabled).toBe(false);
    expect(options.find((o) => o.text.includes('Lotofácil'))?.disabled).toBe(false);
    const maisMilionaria = options.find((o) => o.text.includes('+Milionária'));
    expect(maisMilionaria?.disabled).toBe(true);
    expect(maisMilionaria?.text).toContain('Aguardando configuração oficial');

    expect(screen.getByRole('tab', { name: 'Simulador Monte Carlo' })).toHaveAttribute(
      'aria-selected',
      'true'
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Comparador de Configurações' }));
    expect(
      await screen.findByRole('heading', { name: /Módulo 02 · Comparador de Configurações/i })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Laboratório de Cenários' }));
    expect(
      await screen.findByRole('heading', { name: /Módulo 03 · Laboratório de Cenários/i })
    ).toBeInTheDocument();

    // Distinção metodológica obrigatória (Etapa 6.1)
    expect(screen.getByText('Probabilidade matemática exata')).toBeInTheDocument();
    expect(screen.getByText('Frequência histórica observada')).toBeInTheDocument();
    expect(screen.getByText('Resultado experimental de simulação')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Local Node.js' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByRole('button', { name: 'Python FastAPI' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
  });

  it('bloqueia execução quando usuário não está autenticado e aciona signInWithGoogle', async () => {
    mockedRole = null;
    render(<SimulationsView />);

    expect(
      await screen.findByText(/Autenticação obrigatória para executar simulações/i)
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Entrar com Google' }));
    expect(mockedSignIn).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Executar Simulação Monte Carlo/i }));
    const fetchMock = vi.mocked(globalThis.fetch);
    const postCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes('/api/simulations/monte-carlo')
    );
    expect(postCalls.length).toBe(0);
  });

  it('valida seed decimal como string até 2^63-1 e rejeita formatos inválidos sem enviar fetch', async () => {
    render(<SimulationsView />);
    await screen.findByRole('heading', { name: /Módulo 01 · Simulador Monte Carlo/i });

    const seedInput = screen.getByLabelText('Seed Decimal Opcional');
    const runBtn = screen.getByRole('button', { name: /Executar Simulação Monte Carlo/i });

    for (const badSeed of ['-1', '012', '1e5']) {
      fireEvent.change(seedInput, { target: { value: badSeed } });
      fireEvent.click(runBtn);
      expect(await screen.findByRole('alert')).toHaveTextContent(/seed/i);
    }

    const fetchMock = vi.mocked(globalThis.fetch);
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/simulations/monte-carlo'))
        .length
    ).toBe(0);

    fireEvent.change(seedInput, { target: { value: '9223372036854775807' } });
    fireEvent.click(runBtn);

    await waitFor(() => {
      const simCall = fetchMock.mock.calls.find(([url]) =>
        String(url).includes('/api/simulations/local/monte-carlo')
      );
      expect(simCall).toBeDefined();
      const [, init] = simCall!;
      expect((init?.headers as Record<string, string>).Authorization).toBe(
        'Bearer mock-firebase-jwt-token'
      );
      const sentBody = JSON.parse(String(init?.body));
      expect(typeof sentBody.seed).toBe('string');
      expect(sentBody.seed).toBe('9223372036854775807');
    });

    expect(await screen.findByTestId('reproducibility-signature')).toHaveTextContent(
      SAMPLE_SHA256
    );
  });

  it('exibe carregamento explícito, previne duplo clique e renderiza frequências posicionais + cópia de auditoria', async () => {
    installSimulationFetchMock({ simulateDelayMs: 40, considerOrderInResponse: true });
    render(<SimulationsView />);
    await screen.findByRole('heading', { name: /Módulo 01 · Simulador Monte Carlo/i });

    fireEvent.click(screen.getByLabelText(/Analisar frequência posicional/i));
    const runBtn = screen.getByRole('button', { name: /Executar Simulação Monte Carlo/i });
    fireEvent.click(runBtn);
    fireEvent.click(runBtn);

    expect(
      await screen.findByText(/Processando 10\.000 sorteios simulados no motor local Node\.js/i)
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeInTheDocument();

    expect(
      await screen.findByRole('heading', { name: /Distribuição Posicional por Ordem de Extração/i })
    ).toBeInTheDocument();

    const fetchMock = vi.mocked(globalThis.fetch);
    expect(
      fetchMock.mock.calls.filter(([url]) =>
        String(url).includes('/api/simulations/local/monte-carlo')
      ).length
    ).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'Copiar SHA-256' }));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(SAMPLE_SHA256);
  });

  it('permite cancelar execução local em andamento via AbortController', async () => {
    installSimulationFetchMock({ simulateDelayMs: 500 });
    render(<SimulationsView />);
    await screen.findByRole('heading', { name: /Módulo 01 · Simulador Monte Carlo/i });

    fireEvent.click(screen.getByRole('button', { name: /Executar Simulação Monte Carlo/i }));
    const cancelBtn = await screen.findByRole('button', { name: 'Cancelar' });
    fireEvent.click(cancelBtn);

    expect(
      await screen.findByText(/Execução cancelada pelo usuário antes da conclusão/i)
    ).toBeInTheDocument();
  });

  it('executa CRUD de configurações (adicionar, duplicar, remover, nomes únicos) e exibe derived_seeds no Comparador', async () => {
    render(<SimulationsView />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Comparador de Configurações' }));

    expect(screen.getByText('Configurações de Aposta (2/10)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar configuração' }));
    expect(screen.getByText('Configurações de Aposta (3/10)')).toBeInTheDocument();

    // Duplicar cria cópia e permite remover de volta
    const dupButtons = screen.getAllByRole('button', { name: /Duplicar/i });
    fireEvent.click(dupButtons[0]);
    expect(screen.getByText('Configurações de Aposta (4/10)')).toBeInTheDocument();

    const removeButtons = screen.getAllByRole('button', { name: /Remover/i });
    fireEvent.click(removeButtons[3]);
    fireEvent.click(removeButtons[2]);
    expect(screen.getByText('Configurações de Aposta (2/10)')).toBeInTheDocument();

    // Testar nome duplicado case-insensitive
    const nameInput0 = screen.getByLabelText('Nome da Configuração #1');
    const nameInput1 = screen.getByLabelText('Nome da Configuração #2');
    fireEvent.change(nameInput1, {
      target: { value: (nameInput0 as HTMLInputElement).value.toUpperCase() },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Comparar Configurações' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Nome de configuração duplicado/i);

    // Restaurar nomes válidos e ativar fluxos independentes
    fireEvent.change(nameInput1, { target: { value: 'Aposta múltipla (7 dez.)' } });
    fireEvent.click(screen.getByLabelText(/Usar fluxos independentes por configuração/i));
    fireEvent.click(screen.getByRole('button', { name: 'Comparar Configurações' }));

    expect(
      await screen.findByRole('heading', { name: /Seeds Derivadas por Separação de Domínio/i })
    ).toBeInTheDocument();
    expect(screen.getAllByText('1000001').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('2000002').length).toBeGreaterThanOrEqual(2);
  });

  it('integra Laboratório de Cenários com tarifa disponível, tarifa indisponível e sem bet_cost_cents', async () => {
    installSimulationFetchMock({ scenarioCostAvailable: true });
    render(<SimulationsView />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Laboratório de Cenários' }));
    fireEvent.click(screen.getByRole('button', { name: 'Executar Laboratório de Cenários' }));

    expect(
      await screen.findByRole('heading', { name: /4\. Análise Financeira Oficial/i })
    ).toBeInTheDocument();
    expect(screen.getByText('R$ 48,00')).toBeInTheDocument();

    cleanup();
    installSimulationFetchMock({ scenarioCostAvailable: false });
    render(<SimulationsView />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Laboratório de Cenários' }));

    fireEvent.change(screen.getByLabelText(/Data de Referência Tarifária/i), {
      target: { value: '2005-01-01' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Executar Laboratório de Cenários' }));

    expect(await screen.findByText('Custo oficial indisponível')).toBeInTheDocument();
    expect(
      screen.getByText(/Nenhuma tarifa oficial verificada para 2005-01-01/i)
    ).toBeInTheDocument();

    const fetchMock = vi.mocked(globalThis.fetch);
    const scnCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes('/api/scenarios/local/compare')
    );
    expect(scnCall).toBeDefined();
    const sentPayload = JSON.parse(String(scnCall![1]?.body));
    expect(sentPayload.referenceDate).toBe('2005-01-01');
    expect(JSON.stringify(sentPayload)).not.toContain('bet_cost_cents');
  });

  it('mapeia explicitamente erros 409, 429, 501, 504 e 503 sem fallback local', async () => {
    const cases: Array<{ status: number; code: string; expectedText: RegExp }> = [
      { status: 409, code: 'MODALITY_AWAITING_CONFIGURATION', expectedText: /409/i },
      { status: 429, code: 'SIMULATION_CONCURRENCY_LIMIT', expectedText: /429/i },
      { status: 501, code: 'MATH_MODEL_NOT_IMPLEMENTED', expectedText: /501/i },
      { status: 504, code: 'MATH_ENGINE_TIMEOUT', expectedText: /504/i },
      { status: 503, code: 'MATH_ENGINE_UNAVAILABLE', expectedText: /503/i },
    ];

    for (const c of cases) {
      cleanup();
      installSimulationFetchMock({
        simulateStatus: c.status,
        simulateErrorBody: { error: c.code },
      });
      render(<SimulationsView />);
      await screen.findByRole('heading', { name: /Módulo 01 · Simulador Monte Carlo/i });
      // Seleciona explicitamente Python FastAPI e confirma ausência de fallback local
      fireEvent.click(screen.getByRole('button', { name: 'Python FastAPI' }));
      fireEvent.click(screen.getByRole('button', { name: /Executar Simulação Monte Carlo/i }));
      const alertBox = await screen.findByRole('alert');
      expect(alertBox).toHaveTextContent(c.code);
      expect(alertBox).toHaveTextContent(c.expectedText);
      const fetchMock = vi.mocked(globalThis.fetch);
      expect(
        fetchMock.mock.calls.some(([url]) => String(url) === '/api/simulations/monte-carlo')
      ).toBe(true);
      expect(
        fetchMock.mock.calls.some(([url]) => String(url) === '/api/simulations/local/monte-carlo')
      ).toBe(false);
    }
  });

  it('exibe controle trackMemory apenas para administradores e respeita teto de 100.000 simulações', async () => {
    mockedRole = 'user';
    render(<SimulationsView />);
    await screen.findByRole('heading', { name: /Módulo 01 · Simulador Monte Carlo/i });
    expect(screen.queryByLabelText(/Rastrear pico de memória/i)).not.toBeInTheDocument();

    cleanup();
    mockedRole = 'admin';
    render(<SimulationsView />);
    await screen.findByRole('heading', { name: /Módulo 01 · Simulador Monte Carlo/i });
    const trackCheckbox = screen.getByLabelText(
      /Rastrear pico de memória Node\.js/i
    ) as HTMLInputElement;
    expect(trackCheckbox).toBeInTheDocument();
    expect(trackCheckbox.disabled).toBe(false);

    fireEvent.change(screen.getByLabelText(/Quantidade de Simulações/i), {
      target: { value: '250000' },
    });
    expect(trackCheckbox.disabled).toBe(true);
  });

  it('integra o módulo Simulador na navegação principal do App (desktop e mobile drawer)', async () => {
    render(<App />);

    const desktopNav = screen.getByRole('navigation', { name: 'Menu principal' });
    const simButton = within(desktopNav).getByRole('button', { name: 'Simulador' });
    expect(simButton.textContent).not.toContain('Planejado');

    fireEvent.click(simButton);
    expect(
      await screen.findByRole('heading', {
        name: /Central de Simulações Monte Carlo & Laboratório de Cenários/i,
      })
    ).toBeInTheDocument();

    // Verifica abertura do menu mobile e presença do botão Simulador
    fireEvent.click(screen.getByRole('button', { name: 'Abrir menu' }));
    const closeBtn = await screen.findByRole('button', { name: 'Fechar menu' });
    expect(closeBtn).toBeInTheDocument();
    fireEvent.click(closeBtn);
  });

  it('bloqueia execução e exibe estado claro quando nenhuma modalidade suportada está ativa', async () => {
    installSimulationFetchMock({ noActiveLotteries: true });
    render(<SimulationsView />);

    expect(
      await screen.findByRole('heading', {
        name: /Nenhuma modalidade habilitada para simulação Monte Carlo/i,
      })
    ).toBeInTheDocument();
  });
});

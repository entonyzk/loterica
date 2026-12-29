export type SimulationSubModuleId = 'simulator' | 'comparator' | 'scenario-lab';

export type SimulationEngineMode = 'local' | 'python';

export type ConfidenceLevelOption = 0.9 | 0.95 | 0.99;

export interface CatalogRuleSummary {
  id: number;
  versionNumber: number;
  mathModelType?: string | null;
  numberUniverseMin: number | null;
  numberUniverseMax: number | null;
  drawnNumbersCount: number | null;
  minNumbersToChoose: number | null;
  maxNumbersToChoose: number | null;
  prizeTiersConfig?: Array<{
    hits: number;
    tierName: string;
    tierOrder: number;
    isMainPrize: boolean;
  }> | null;
  officialSource: string;
  validFrom: string;
  validTo: string | null;
  isVerified?: boolean;
}

export interface CatalogTariffVersion {
  id: number;
  versionNumber: number;
  simpleBetPriceCents: number | null;
  currency: string;
  validFrom: string;
  validTo: string | null;
  officialSource: string;
  sourceUrl?: string | null;
  isVerified: boolean;
  notes?: string | null;
}

export interface CatalogLotteryItem {
  id: number;
  code: string;
  name: string;
  description?: string | null;
  status: string;
  activeRuleVersionId: number | null;
  activeRuleSummary: CatalogRuleSummary | null;
  activeTariffSummary: CatalogTariffVersion | null;
}

export interface CatalogLotteryDetail extends CatalogLotteryItem {
  ruleVersions: CatalogRuleSummary[];
  tariffVersions: CatalogTariffVersion[];
}

export interface ModalityBounds {
  lotteryId: number;
  lotteryCode: string;
  lotteryName: string;
  universeMin: number;
  universeMax: number;
  universeSize: number;
  drawnCount: number;
  minNumbersToChoose: number;
  maxNumbersToChoose: number;
  mathModelType: string;
  officialSource: string;
}

export interface SimulationConfigInputItem {
  name: string;
  chosenCount?: number;
  referenceBet?: number[];
}

export interface SimulationConfigDraft {
  id: string;
  name: string;
  mode: 'count' | 'bet';
  chosenCountText: string;
  referenceBetText: string;
}

export interface MonteCarloSimulateRequest {
  lotteryCode: string;
  numSimulations: number;
  batchSize?: number;
  seed?: string;
  chosenCount?: number;
  referenceBet?: number[];
  considerOrder?: boolean;
  confidenceLevel?: ConfidenceLevelOption;
  observationPoints?: number[];
  trackMemory?: boolean;
}

export interface MonteCarloCompareRequest {
  lotteryCode: string;
  configurations: SimulationConfigInputItem[];
  numSimulations: number;
  batchSize?: number;
  seed?: string;
  confidenceLevel?: ConfidenceLevelOption;
  observationPoints?: number[];
  independentStreams?: boolean;
  trackMemory?: boolean;
}

export interface ScenarioCompareRequest {
  lotteryCode: string;
  configurations: SimulationConfigInputItem[];
  numSimulations: number;
  batchSize?: number;
  seed?: string;
  confidenceLevel?: ConfidenceLevelOption;
  observationPoints?: number[];
  independentStreams?: boolean;
  referenceDate?: string;
  trackMemory?: boolean;
}

export interface BinomialConfidenceInterval {
  confidence_level: number;
  recommended_method: 'wilson' | 'clopper_pearson' | string;
  normal_approximation_valid: boolean;
  normal_approximation_rule: string;
  wilson_lower: number;
  wilson_upper: number;
  clopper_pearson_lower: number;
  clopper_pearson_upper: number;
  recommended_lower: number;
  recommended_upper: number;
}

export interface NumberFrequencyRow {
  number: number;
  simulated_count: number;
  simulated_frequency: number;
  simulated_percentage: number;
  expected_count: number;
  theoretical_probability: number;
  theoretical_percentage: number;
  absolute_difference: number;
  relative_difference_pct: number | null;
  theoretical_standard_error: number;
  empirical_standard_error: number;
  confidence_interval: BinomialConfidenceInterval;
}

export interface PositionalFrequencyEntry {
  number: number;
  simulated_count: number;
  simulated_frequency: number;
  theoretical_probability: number;
  absolute_difference: number;
  theoretical_standard_error: number;
}

export interface PositionalFrequencyGroup {
  position: number;
  entries: PositionalFrequencyEntry[];
}

export interface ParityDistributionRow {
  even_count: number;
  odd_count: number;
  is_impossible: boolean;
  simulated_count: number;
  simulated_frequency: number;
  simulated_percentage: number;
  theoretical_probability: number;
  theoretical_percentage: number;
  absolute_difference: number;
  relative_difference_pct: number | null;
  theoretical_standard_error?: number;
  empirical_standard_error?: number;
  confidence_interval: BinomialConfidenceInterval;
}

export interface HistogramSummaryStats {
  count: number;
  mean: number;
  median: number;
  std_dev: number;
  population_std_dev: number;
  standard_error_of_mean: number;
  min: number | null;
  max: number | null;
  percentiles: {
    p5: number;
    p25: number;
    p50: number;
    p75: number;
    p95: number;
  };
  theoretical_mean?: number;
  mean_absolute_difference?: number;
  theoretical_std_dev?: number;
}

export interface HitDistributionRow {
  hits: number;
  is_impossible: boolean;
  simulated_count: number;
  simulated_frequency: number;
  simulated_percentage: number;
  expected_count: number;
  theoretical_probability: number;
  theoretical_percentage: number;
  theoretical_exact_fraction: string;
  theoretical_scientific_notation: string;
  absolute_difference: number;
  relative_difference_pct: number | null;
  theoretical_standard_error: number;
  empirical_standard_error: number;
  confidence_interval: BinomialConfidenceInterval;
  is_official_prize_hit_count_for_simple_bet: boolean | null;
}

export interface TheoreticalComparisonSummary {
  chosen_count: number;
  drawn_count: number;
  universe_size: number;
  total_variation_distance: number;
  l1_error: number;
  max_absolute_difference: number;
  chi_square_goodness_of_fit: number | null;
  chi_square_degrees_of_freedom: number | null;
  cochran_rule_satisfied: boolean;
  hit_vs_prize_clarification: string;
}

export interface ConvergenceCheckpoint {
  simulations_completed: number;
  number_uniformity: {
    theoretical_marginal_probability: number;
    max_absolute_difference: number;
    mean_absolute_difference: number;
  };
  draw_sum: {
    observed_mean: number;
    theoretical_mean: number;
    absolute_difference: number;
  };
  parity: {
    observed_even_proportion: number;
    theoretical_even_proportion: number;
    absolute_difference: number;
  };
  hit_distribution: {
    total_variation_distance: number;
    l1_error: number;
    max_absolute_difference: number;
    by_hits: Array<{
      hits: number;
      simulated_count: number;
      observed_frequency: number;
      theoretical_probability: number;
      absolute_difference: number;
      relative_difference_pct: number | null;
      theoretical_standard_error: number;
      confidence_interval: BinomialConfidenceInterval;
    }>;
  } | null;
}

export interface ConvergenceSummary {
  checkpoints_count: number;
  observation_points: number[];
  converged_guaranteed: boolean;
  expected_se_scaling_factor?: number;
  initial_mean_number_abs_diff?: number;
  final_mean_number_abs_diff?: number;
  initial_max_number_abs_diff?: number;
  final_max_number_abs_diff?: number;
  initial_hit_tvd?: number;
  final_hit_tvd?: number;
  initial_hit_max_abs_diff?: number;
  final_hit_max_abs_diff?: number;
}

export interface PublicModalityContextSummary {
  lotteryId: number;
  lotteryCode: string;
  lotteryName: string;
  ruleVersionId: number;
  ruleVersionNumber: number;
  ruleValidFrom: string;
  ruleValidTo: string | null;
  referenceDate: string;
  universeMin: number;
  universeMax: number;
  universeSize: number;
  drawnCount: number;
  minNumbersToChoose: number;
  maxNumbersToChoose: number;
  mathModelType: string;
  simpleBetPriceCents: number | null;
  tariffVersionId: number | null;
  tariffIsVerified: boolean;
  officialSource: string;
}

export type SimulationReceiptStatus = 'stored' | 'failed' | 'unavailable';

export interface MonteCarloSimulateResponse {
  execution_source: 'python_fastapi_engine' | 'nodejs_local_engine';
  runtime?: string;
  seedText: string;
  modalityContext?: PublicModalityContextSummary;
  persistenceAvailable?: boolean;
  receiptStatus?: SimulationReceiptStatus;
  receiptReason?: string;
  receiptMessage?: string;
  metadata: {
    execution_id: string;
    lottery_code: string;
    num_simulations: number;
    batch_size: number;
    batches_executed: number;
    seed: string;
    seed_auto_generated: boolean;
    executed_at_utc: string;
    engine_version: string;
    python_version: string;
    python_implementation: string;
    rng_algorithm: string;
    rng_generator_id: string;
    execution_time_seconds: number;
    simulations_per_second: number;
    peak_traced_memory_bytes: number;
    config: {
      lottery_code: string;
      universe_size: number;
      drawn_count: number;
      num_simulations: number;
      batch_size: number;
      seed: string;
      seed_auto_generated: boolean;
      chosen_count: number | null;
      reference_bet: number[] | null;
      reference_bet_mode: string;
      consider_order: boolean;
      confidence_level: number;
      observation_points: number[];
    };
    mathematical_parameters: {
      lottery_code: string;
      universe_size: number;
      drawn_count: number;
      total_draw_space_combinations: string;
      order_matters: boolean;
      sampling_without_replacement: boolean;
    };
    reproducibility_signature: string;
    reproducibility_notice: string;
    independence_axiom_notice: string;
    monte_carlo_disclaimer: string;
  };
  number_frequencies: NumberFrequencyRow[];
  positional_frequencies: PositionalFrequencyGroup[] | null;
  parity_distribution: ParityDistributionRow[];
  sum_statistics: HistogramSummaryStats;
  even_count_statistics: HistogramSummaryStats;
  hit_distribution: HitDistributionRow[] | null;
  hit_statistics: HistogramSummaryStats | null;
  theoretical_comparison: TheoreticalComparisonSummary | null;
  convergence_report: {
    summary: ConvergenceSummary;
    checkpoints: ConvergenceCheckpoint[];
    convergence_disclaimer: string;
  };
}

export interface DerivedSeedItem {
  config_index: number;
  name: string;
  derived_seed: string;
  derivation_method: string;
  domain: string;
}

export interface CompareConfigurationEntry {
  configuration: {
    name: string;
    chosen_count: number;
    reference_bet: number[] | null;
    reference_bet_mode: string;
  };
  execution_id: string;
  seed_used: string;
  seed_derivation_method: string;
  seed_domain: string | null;
  reproducibility_signature: string;
  processing_time_seconds: number;
  hit_statistics: HistogramSummaryStats;
  hit_distribution: HitDistributionRow[];
  theoretical_comparison: TheoreticalComparisonSummary;
  convergence_summary: ConvergenceSummary | null;
}

export interface MonteCarloCompareResponse {
  execution_source: 'python_fastapi_engine' | 'nodejs_local_engine';
  runtime?: string;
  comparison_id: string;
  lottery_code: string;
  num_simulations: number;
  batch_size: number;
  seed: string;
  seedText: string;
  same_draw_stream_for_comparison: boolean;
  comparison_methodology: string;
  seed_derivation_method: string;
  derived_seeds: DerivedSeedItem[];
  executed_at_utc: string;
  engine_version: string;
  python_version: string;
  python_implementation: string;
  rng_algorithm: string;
  rng_generator_id: string;
  execution_time_seconds: number;
  track_memory_enabled: boolean;
  peak_traced_memory_bytes: number;
  memory_tracking_scope: string;
  configurations: CompareConfigurationEntry[];
  reproducibility_notice: string;
  independence_axiom_notice: string;
  monte_carlo_disclaimer: string;
  modalityContext?: PublicModalityContextSummary;
  persistenceAvailable?: boolean;
  receiptStatus?: SimulationReceiptStatus;
  receiptReason?: string;
  receiptMessage?: string;
}

export interface ScenarioPerConfigCoverage {
  name: string;
  lottery_code: string;
  universe_size: number;
  drawn_count: number;
  chosen_count: number;
  reference_bet_mode: string;
  reference_bet: number[] | null;
  equivalent_simple_combinations: number;
  covered_drawn_subsets_count: number;
  covered_drawn_subset_size: number;
  total_draw_space_combinations: string;
  space_coverage_fraction: string;
  space_coverage_percentage: number;
  space_coverage_scientific: string;
  main_prize_probability: number;
  main_prize_odds_one_in: string | null;
  any_prize_probability: number;
  any_prize_odds_one_in: string | null;
  official_prize_hit_tiers: number[];
  guarantees_win: boolean;
  coverage_vs_prize_distinction: string;
  exclusive_drawn_subsets_count: number | null;
  shared_with_other_configs_subsets_count: number | null;
}

export interface ScenarioConfigCostItem {
  name: string;
  lottery_code: string;
  cost_available: boolean;
  cost_unavailable_reason: string | null;
  equivalent_simple_combinations: number;
  simple_bet_price_cents: number | null;
  simple_bet_price_formatted: string | null;
  total_cost_cents: number | null;
  total_cost_formatted: string | null;
  tariff_version_number: number | null;
  tariff_valid_from: string | null;
  tariff_valid_to: string | null;
  tariff_is_verified: boolean;
  tariff_official_source: string | null;
  tariff_source_url: string | null;
  cost_delta_vs_baseline_cents?: number | null;
  cost_ratio_vs_baseline?: number | null;
  cost_validation_note?: string | null;
}

export interface ScenarioIndividualResult {
  name: string;
  lottery_code: string;
  chosen_count: number;
  reference_bet: number[] | null;
  reference_bet_mode: string;
  equivalent_simple_combinations: number;
  execution_id: string;
  seed_used: string;
  seed_derivation_method: string;
  seed_domain: string | null;
  reproducibility_signature: string;
  processing_time_seconds: number;
  hit_statistics: HistogramSummaryStats;
  hit_distribution: HitDistributionRow[];
  theoretical_comparison: TheoreticalComparisonSummary;
  convergence_summary: ConvergenceSummary | null;
  combinatorial_coverage: ScenarioPerConfigCoverage;
  cost_analysis: ScenarioConfigCostItem;
}

export interface ScenarioExplicitCombinationsAnalysis {
  lottery_code: string;
  universe_size: number;
  drawn_count: number;
  submitted_bets_count: number;
  distinct_bets_count: number;
  duplicate_bets_count: number;
  distinct_numbers_union: number[];
  distinct_numbers_used_count: number;
  shared_numbers_all: number[];
  shared_numbers_at_least_two_bets: number[];
  per_bet: Array<{
    name: string;
    numbers: number[];
    chosen_count: number;
    equivalent_simple_combinations: number;
    exclusive_numbers: number[];
    exclusive_count: number;
    shared_with_at_least_one_other: number[];
    shared_count: number;
  }>;
  pairwise_intersections: Array<{
    first_name: string;
    second_name: string;
    shared_numbers: number[];
    shared_count: number;
    exclusive_to_first: number[];
    exclusive_to_second: number[];
    union_count: number;
    jaccard_similarity: number;
    overlap_coefficient: number;
    overlap_pct_of_first: number;
    overlap_pct_of_second: number;
    average_overlap_pct: number;
    shared_drawn_subsets_count: number;
  }>;
  summary_metrics: {
    average_pairwise_jaccard_similarity: number;
    average_pairwise_overlap_percentage: number;
    nominal_simple_combinations_count: number;
    distinct_simple_combinations_count: number;
    redundant_simple_combinations_count: number;
    redundancy_percentage: number;
    distinct_space_coverage_percentage: number;
    distinct_space_coverage_fraction: string;
  };
  equiprobability_notice: string;
  coverage_vs_guarantee_notice: string;
}

export interface ScenarioCompareResponse {
  execution_source: 'python_fastapi_engine' | 'nodejs_local_engine';
  runtime?: string;
  comparison_id: string;
  lottery_code: string;
  num_simulations: number;
  batch_size: number;
  base_seed: string;
  seedText: string;
  seed_auto_generated: boolean;
  derived_seeds: DerivedSeedItem[];
  comparison_methodology: string;
  same_draw_stream_for_comparison: boolean;
  seed_derivation_method: string;
  engine_version: string;
  scenario_lab_version: string;
  python_version: string;
  python_implementation: string;
  rng_algorithm: string;
  rng_generator_id: string;
  executed_at_utc: string;
  execution_time_seconds: number;
  track_memory_enabled: boolean;
  peak_traced_memory_bytes: number;
  memory_tracking_scope: string;
  reproducibility_signature: string;
  individual_results: ScenarioIndividualResult[];
  coverage_analysis: {
    lottery_code: string;
    drawn_subset_size: number;
    total_draw_space_combinations: string;
    configurations_count: number;
    is_aggregate_coverage_determined: boolean;
    canonical_configurations: string[];
    per_configuration: ScenarioPerConfigCoverage[];
    ensemble_coverage: {
      is_determined: boolean;
      determination_status: string;
      undetermined_reason: string | null;
      nominal_equivalent_simple_combinations: number;
      distinct_covered_drawn_subsets_count: number | null;
      redundant_drawn_subsets_count: number | null;
      redundancy_percentage: number | null;
      ensemble_space_coverage_fraction: string | null;
      ensemble_space_coverage_percentage: number | null;
      guarantees_win: boolean;
    };
    pairwise_subset_intersections: Array<{
      first_name: string;
      second_name: string;
      shared_numbers_count: number;
      shared_drawn_subsets_count: number;
      jaccard_number_similarity: number;
      overlap_coefficient: number;
    }>;
    canonical_symmetry_notice: string | null;
    coverage_vs_guarantee_notice: string;
  };
  overlap_analysis: {
    has_explicit_bets: boolean;
    explicit_bets_count: number;
    all_configurations_have_explicit_bets: boolean;
    is_portfolio_overlap_determined: boolean;
    pairwise_subset_intersections: Array<{
      first_name: string;
      second_name: string;
      shared_numbers_count: number;
      shared_drawn_subsets_count: number;
      jaccard_number_similarity: number;
      overlap_coefficient: number;
    }>;
    ensemble_redundancy: {
      is_determined: boolean;
      undetermined_reason: string | null;
      nominal_equivalent_simple_combinations: number;
      distinct_covered_drawn_subsets_count: number | null;
      redundant_drawn_subsets_count: number | null;
      redundancy_percentage: number | null;
    };
    explicit_combinations_analysis: ScenarioExplicitCombinationsAnalysis | null;
    note: string;
    equiprobability_notice: string;
  };
  cost_analysis: {
    lottery_code: string;
    reference_datetime_utc: string;
    cost_available: boolean;
    cost_unavailable_reason: string | null;
    tariff_applied: {
      version_number: number;
      simple_bet_price_cents: number | null;
      valid_from: string;
      valid_to: string | null;
      official_source: string;
      source_url?: string | null;
      is_verified: boolean;
    } | null;
    total_all_configurations_cost_cents: number | null;
    total_all_configurations_cost_formatted: string | null;
    baseline_configuration: string | null;
    strategy_comparisons: ScenarioConfigCostItem[];
  };
  theoretical_and_simulated_comparison: Array<{
    name: string;
    chosen_count: number;
    equivalent_simple_combinations: number;
    observed_mean_hits: number;
    theoretical_mean_hits: number;
    observed_std_dev: number;
    theoretical_std_dev: number;
    total_variation_distance: number;
    max_absolute_difference: number;
  }>;
  methodological_notices: Record<string, string>;
  modalityContext?: PublicModalityContextSummary;
  persistenceAvailable?: boolean;
  receiptStatus?: SimulationReceiptStatus;
  receiptReason?: string;
  receiptMessage?: string;
}

export interface SimulationApiErrorInfo {
  status: number;
  code: string;
  message: string;
  detail?: string;
}

export interface StatisticsMetadata {
  lottery_code: string;
  period_label: string;
  analyzed_contests_count: number;
  total_available_contests: number;
  first_contest: number | null;
  last_contest: number | null;
  first_draw_date: string | null;
  last_draw_date: string | null;
  missing_contests_count: number;
  dataset_version: string | null;
  last_updated_at: string | null;
  source_summary: Record<string, number>;
  validation_status_summary: Record<string, number>;
  is_empty_sample: boolean;
  is_partial_sample: boolean;
  partial_sample_warning: string | null;
  execution_source: string;
  sci_stack_active: boolean;
  axiom_notice: string;
  descriptive_disclaimer: string;
}

export interface FrequencyNumberItem {
  number: number;
  absolute_frequency: number;
  relative_frequency_per_contest: number;
  percentage_of_contests: number;
  share_of_drawn_balls: number;
  expected_frequency: number;
  deviation_from_expected: number;
  standardized_residual: number;
}

export interface ChiSquareTestResult {
  test_name: string;
  null_hypothesis: string;
  degrees_of_freedom: number;
  expected_frequency_per_number: number;
  cochran_rule_satisfied: boolean;
  cochran_note: string;
  pearson_chi_square_raw: number;
  p_value_raw: number;
  finite_draw_correction_factor: number;
  chi_square_corrected: number;
  p_value: number;
  significance_level_alpha: number;
  rejects_uniformity_at_alpha_05: boolean;
  multiple_comparisons_note: string;
  limitations: string;
}

export interface IntervalNumberItem {
  number: number;
  appearances_in_period: number;
  never_appeared_in_period: boolean;
  last_contest_number: number | null;
  last_draw_date: string | null;
  contests_since_last_seen: number | null;
  mean_interval: number | null;
  min_interval: number | null;
  max_interval: number | null;
  median_interval: number | null;
}

export interface ParityBucket {
  even_count: number;
  odd_count: number;
  label: string;
  contests_count: number;
  percentage: number;
}

export interface SumMetrics {
  mean: number;
  median: number;
  min: number;
  max: number;
  std_dev: number;
  q25: number | null;
  q75: number | null;
  bins: Array<{ range_label: string; min: number; max: number; count: number; percentage: number }>;
}

export interface AmplitudeMetrics {
  min_number_mean: number;
  max_number_mean: number;
  amplitude_mean: number;
  amplitude_min: number;
  amplitude_max: number;
}

export interface BandDistributionItem {
  band_label: string;
  range_min: number;
  range_max: number;
  band_size: number;
  total_hits: number;
  mean_hits_per_contest: number;
  expected_hits_per_contest: number;
  share_percentage: number;
}

export interface EndingDistributionItem {
  ending_digit: number;
  count: number;
  observed_share: number;
  expected_share: number;
  percentage: number;
}

export interface CooccurrenceTupleItem {
  numbers: number[];
  observed_count: number;
  observed_rate: number;
  expected_theoretical_count: number;
  expected_theoretical_rate: number;
  difference_from_expected: number;
}

export interface FocusAssociationItem {
  partner_number: number;
  observed_count: number;
  rate_when_focus_appears: number;
  rate_over_all_contests: number;
  expected_theoretical_count: number;
}

export interface DatasetStatusBreakdown {
  totalStoredCount: number;
  eligibleCount: number;
  excludedCount: number;
  validCount: number;
  warningCount: number;
  rectifiedCount: number;
  divergentCount: number;
  pendingValidationCount: number;
  rejectedCount: number;
}

export interface DescriptiveTrendWindow {
  window_index: number;
  label: string;
  first_contest: number;
  last_contest: number;
  contests_count: number;
  sum_mean: number;
  sum_delta_vs_overall: number;
  expected_sum: number;
  even_mean: number;
  amplitude_mean: number;
  unique_numbers_count: number;
}

export interface DescriptiveTrendsSummary {
  theoretical_expected_sum: number;
  theoretical_expected_evens: number;
  overall_sum_mean: number | null;
  overall_even_mean: number | null;
  overall_amplitude_mean: number | null;
  sum_linear_slope_per_contest: number | null;
  sum_first_half_mean: number | null;
  sum_second_half_mean: number | null;
  sum_half_delta: number | null;
  even_first_half_mean: number | null;
  even_second_half_mean: number | null;
  even_half_delta: number | null;
  amplitude_first_half_mean: number | null;
  amplitude_second_half_mean: number | null;
  amplitude_half_delta: number | null;
  trend_classification:
    | 'amostra_insuficiente'
    | 'estavel'
    | 'inclinacao_ascendente_leve'
    | 'inclinacao_descendente_leve';
  window_size: number;
  windows: DescriptiveTrendWindow[];
  non_predictive_notice: string;
}

export interface StatisticsOverviewResponse {
  hasData: boolean;
  cacheHit: boolean;
  dataset_status_breakdown?: DatasetStatusBreakdown | null;
  lottery?: {
    id: number;
    code: string;
    name: string;
    universeMin: number;
    universeMax: number;
    drawnCount: number;
  };
  metadata: StatisticsMetadata;
  frequencies?: {
    items: FrequencyNumberItem[];
    frequency_histogram: Array<{ frequency: number; numbers_count: number }>;
    most_frequent: FrequencyNumberItem[];
    least_frequent: FrequencyNumberItem[];
    chi_square_test: ChiSquareTestResult | null;
  };
  intervals?: {
    items: IntervalNumberItem[];
    interval_distribution: Array<{ interval_contests: number; occurrences: number }>;
    non_predictive_explanation: string;
  };
  distributions?: {
    parity_distribution: ParityBucket[];
    sum_metrics: SumMetrics | null;
    amplitude_metrics: AmplitudeMetrics | null;
    bands_distribution: BandDistributionItem[];
    consecutives_distribution: Array<{
      adjacent_pairs_count: number;
      contests_count: number;
      percentage: number;
    }>;
    max_consecutive_run_distribution: Array<{
      run_length: number;
      contests_count: number;
      percentage: number;
    }>;
    endings_distribution: EndingDistributionItem[];
    groups_distribution: Array<{
      group_label: string;
      total_hits: number;
      mean_per_contest: number;
      percentage: number;
    }>;
  };
  cooccurrences?: {
    top_pairs: CooccurrenceTupleItem[];
    top_triples: CooccurrenceTupleItem[];
    triples_computed: boolean;
    computation_notice: string | null;
  };
  trends?: DescriptiveTrendsSummary;
}

export interface ComparePeriodsResponse {
  cacheHit: boolean;
  dataset_status_breakdown?: DatasetStatusBreakdown | null;
  lottery_code: string;
  periods: Array<{
    label: string;
    analyzed_contests_count: number;
    first_contest: number | null;
    last_contest: number | null;
    is_empty_sample: boolean;
    top_5_numbers: FrequencyNumberItem[];
    bottom_5_numbers: FrequencyNumberItem[];
    sum_mean: number | null;
    amplitude_mean: number | null;
    chi_square_p_value: number | null;
  }>;
  deltas_vs_baseline: Array<{
    period_label: string;
    baseline_label: string;
    comparable: boolean;
    biggest_relative_increases: Array<{
      number: number;
      baseline_rate: number;
      period_rate: number;
      rate_delta: number;
    }>;
    biggest_relative_decreases: Array<{
      number: number;
      baseline_rate: number;
      period_rate: number;
      rate_delta: number;
    }>;
  }>;
  heterogeneous_sizes: boolean;
  sample_size_warning: string | null;
  execution_source: string;
  axiom_notice: string;
  descriptive_disclaimer: string;
}

/**
 * @vitest-environment node
 */
import express from 'express';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { statisticsCache } from '../../server/modules/statistics/cache.ts';
import {
  LocalStatisticsValidationError,
  auditContestsSeriesLocal,
  chi2SurvivalFunction,
  compareHistoricalPeriodsLocal,
  computeContestDistributionsLocal,
  computeCooccurrencesLocal,
  computeDescriptiveTrendsLocal,
  computeFrequenciesAndChiSquareLocal,
  computeIntervalsAndRecencyLocal,
  computeStatisticsOverviewLocal,
} from '../../server/modules/statistics/local-descriptive.ts';
import { statisticsRouter } from '../../server/modules/statistics/router.ts';

function runPython(code: string, payload: unknown) {
  const mathEngineDir = path.resolve(process.cwd(), 'math_engine');
  const script = `
import json, sys
sys.path.insert(0, sys.argv[1])
payload = json.loads(sys.argv[2])
${code}
print(json.dumps(result))
`;
  const stdout = execFileSync('python3', ['-c', script, mathEngineDir, JSON.stringify(payload)], {
    encoding: 'utf8',
    timeout: 15_000,
  });
  return JSON.parse(stdout);
}

const SAMPLE_CONTESTS = [
  { contest_number: 2666, draw_date: '2023-12-12T00:00:00.000Z', numbers: [5, 25, 29, 30, 43, 47], validation_status: 'valid', source_name: 'CAIXA' },
  { contest_number: 2667, draw_date: '2023-12-14T00:00:00.000Z', numbers: [1, 4, 8, 21, 46, 51], validation_status: 'valid', source_name: 'CAIXA' },
  { contest_number: 2668, draw_date: '2023-12-16T00:00:00.000Z', numbers: [1, 27, 30, 41, 46, 57], validation_status: 'warning', source_name: 'CSV Oficial' },
  { contest_number: 2669, draw_date: '2023-12-19T00:00:00.000Z', numbers: [4, 7, 16, 35, 46, 54], validation_status: 'valid', source_name: 'CAIXA' },
  { contest_number: 2670, draw_date: '2023-12-31T00:00:00.000Z', numbers: [21, 24, 33, 41, 48, 56], validation_status: 'rectified', source_name: 'CAIXA' },
  { contest_number: 2671, draw_date: '2024-01-04T00:00:00.000Z', numbers: [16, 19, 43, 53, 57, 58], validation_status: 'valid', source_name: 'CAIXA' },
  { contest_number: 2672, draw_date: '2024-01-06T00:00:00.000Z', numbers: [10, 13, 20, 40, 43, 56], validation_status: 'valid', source_name: 'CAIXA' },
  { contest_number: 2673, draw_date: '2024-01-09T00:00:00.000Z', numbers: [2, 12, 27, 34, 43, 59], validation_status: 'valid', source_name: 'CAIXA' },
  { contest_number: 2674, draw_date: '2024-01-11T00:00:00.000Z', numbers: [8, 13, 21, 30, 31, 46], validation_status: 'valid', source_name: 'CAIXA' },
  { contest_number: 2675, draw_date: '2024-01-13T00:00:00.000Z', numbers: [4, 5, 16, 29, 34, 51], validation_status: 'valid', source_name: 'CAIXA' },
  { contest_number: 2676, draw_date: '2024-01-16T00:00:00.000Z', numbers: [2, 3, 18, 25, 33, 50], validation_status: 'valid', source_name: 'CAIXA' },
  { contest_number: 2677, draw_date: '2024-01-18T00:00:00.000Z', numbers: [11, 22, 33, 44, 55, 60], validation_status: 'valid', source_name: 'CAIXA' },
];

const BASE_OPTS = {
  lottery_code: 'mega-sena',
  universe_min: 1,
  universe_max: 60,
  drawn_count: 6,
  contests: SAMPLE_CONTESTS,
  period_label: 'Amostra Paridade',
  total_available_contests: SAMPLE_CONTESTS.length,
  missing_contests_count: 0,
  dataset_version: 'ds-test-v1',
  last_updated_at: '2025-07-10T12:00:00.000Z',
  source_summary: { CAIXA: 11, 'CSV Oficial': 1, excludedCount: 0 },
};

describe('Etapa 6.0 — Motor local de estatísticas e análise histórica (Node.js)', () => {
  it('reproduz a função de sobrevivência Qui-Quadrado do Python nos ramos Taylor e Lentz', () => {
    const cases: Array<[number, number]> = [
      [0.0, 59],
      [12.5, 59],
      [59.0, 59],
      [78.66, 59],
      [110.2, 59],
      [3.841458820694124, 1],
      [18.307, 10],
      [42.0, 10],
    ];
    const pyResults: number[] = runPython(
      `
from app.statistics.descriptive import _chi2_survival_function
result = [_chi2_survival_function(x, df) for x, df in payload]
`,
      cases
    );

    cases.forEach(([x, df], idx) => {
      const localVal = chi2SurvivalFunction(x, df);
      expect(localVal).toBeCloseTo(pyResults[idx], 10);
    });
  });

  it('tem paridade exata com o Python em frequências, Qui-Quadrado, intervalos, distribuições, coocorrências e comparador', () => {
    const py = runPython(
      `
from app.statistics.descriptive import (
    compute_frequencies_and_chi_square,
    compute_intervals_and_recency,
    compute_contest_distributions,
    compute_cooccurrences,
    compare_historical_periods,
)
b = payload["base"]
result = {
    "freq": compute_frequencies_and_chi_square(sort_by="freq_desc", **b),
    "intervals": compute_intervals_and_recency(**b),
    "dist": compute_contest_distributions(**b),
    "cooc": compute_cooccurrences(focus_number=46, top_limit=15, include_triples=True, **b),
    "compare": compare_historical_periods(
        lottery_code=b["lottery_code"],
        universe_min=b["universe_min"],
        universe_max=b["universe_max"],
        drawn_count=b["drawn_count"],
        dataset_version=b["dataset_version"],
        last_updated_at=b["last_updated_at"],
        periods=payload["periods"],
    ),
}
`,
      {
        base: BASE_OPTS,
        periods: [
          { label: 'Primeiros 5', contests: SAMPLE_CONTESTS.slice(0, 5) },
          { label: 'Últimos 7', contests: SAMPLE_CONTESTS.slice(5) },
        ],
      }
    );

    const localFreq = computeFrequenciesAndChiSquareLocal({ ...BASE_OPTS, sort_by: 'freq_desc' });
    expect(localFreq.metadata.execution_source).toBe('nodejs_local_engine');
    expect(localFreq.metadata.analyzed_contests_count).toBe(py.freq.metadata.analyzed_contests_count);
    expect(localFreq.frequency_histogram).toEqual(py.freq.frequency_histogram);
    expect(localFreq.items.map((i) => i.number)).toEqual(py.freq.items.map((i: { number: number }) => i.number));
    for (let i = 0; i < localFreq.items.length; i += 1) {
      expect(localFreq.items[i].absolute_frequency).toBe(py.freq.items[i].absolute_frequency);
      expect(localFreq.items[i].percentage_of_contests).toBeCloseTo(py.freq.items[i].percentage_of_contests, 10);
      expect(localFreq.items[i].standardized_residual).toBeCloseTo(py.freq.items[i].standardized_residual, 10);
    }
    expect(localFreq.chi_square_test?.pearson_chi_square_raw).toBeCloseTo(py.freq.chi_square_test.pearson_chi_square_raw, 10);
    expect(localFreq.chi_square_test?.chi_square_corrected).toBeCloseTo(py.freq.chi_square_test.chi_square_corrected, 10);
    expect(localFreq.chi_square_test?.p_value).toBeCloseTo(py.freq.chi_square_test.p_value, 10);
    expect(localFreq.chi_square_test?.p_value_raw).toBeCloseTo(py.freq.chi_square_test.p_value_raw, 10);
    expect(localFreq.chi_square_test?.cochran_rule_satisfied).toBe(py.freq.chi_square_test.cochran_rule_satisfied);
    expect(localFreq.chi_square_test?.rejects_uniformity_at_alpha_05).toBe(
      py.freq.chi_square_test.rejects_uniformity_at_alpha_05
    );

    const localIntervals = computeIntervalsAndRecencyLocal(BASE_OPTS);
    expect(localIntervals.interval_distribution).toEqual(py.intervals.interval_distribution);
    expect(localIntervals.items).toEqual(py.intervals.items);

    const localDist = computeContestDistributionsLocal(BASE_OPTS);
    expect(localDist.parity_distribution).toEqual(py.dist.parity_distribution);
    expect(localDist.consecutives_distribution).toEqual(py.dist.consecutives_distribution);
    expect(localDist.max_consecutive_run_distribution).toEqual(py.dist.max_consecutive_run_distribution);
    expect(localDist.sum_metrics?.mean).toBeCloseTo(py.dist.sum_metrics.mean, 10);
    expect(localDist.sum_metrics?.median).toBeCloseTo(py.dist.sum_metrics.median, 10);
    expect(localDist.sum_metrics?.std_dev).toBeCloseTo(py.dist.sum_metrics.std_dev, 10);
    expect(localDist.sum_metrics?.q25).toBeCloseTo(py.dist.sum_metrics.q25, 10);
    expect(localDist.sum_metrics?.q75).toBeCloseTo(py.dist.sum_metrics.q75, 10);
    expect(localDist.sum_metrics?.bins).toEqual(py.dist.sum_metrics.bins);
    expect(localDist.amplitude_metrics).toEqual(py.dist.amplitude_metrics);
    expect(localDist.bands_distribution).toEqual(py.dist.bands_distribution);
    expect(localDist.endings_distribution).toEqual(py.dist.endings_distribution);
    expect(localDist.groups_distribution).toEqual(py.dist.groups_distribution);

    const localCooc = computeCooccurrencesLocal({
      ...BASE_OPTS,
      focus_number: 46,
      top_limit: 15,
      include_triples: true,
    });
    expect(localCooc.focus_appearances).toBe(py.cooc.focus_appearances);
    expect(localCooc.triples_computed).toBe(py.cooc.triples_computed);
    expect(localCooc.top_pairs.length).toBe(py.cooc.top_pairs.length);
    for (let i = 0; i < localCooc.top_pairs.length; i += 1) {
      expect(localCooc.top_pairs[i].numbers).toEqual(py.cooc.top_pairs[i].numbers);
      expect(localCooc.top_pairs[i].observed_count).toBe(py.cooc.top_pairs[i].observed_count);
      expect(localCooc.top_pairs[i].expected_theoretical_count).toBeCloseTo(
        py.cooc.top_pairs[i].expected_theoretical_count,
        10
      );
    }
    expect(localCooc.top_triples.length).toBe(py.cooc.top_triples.length);
    for (let i = 0; i < localCooc.top_triples.length; i += 1) {
      expect(localCooc.top_triples[i].numbers).toEqual(py.cooc.top_triples[i].numbers);
      expect(localCooc.top_triples[i].observed_count).toBe(py.cooc.top_triples[i].observed_count);
      expect(localCooc.top_triples[i].expected_theoretical_count).toBeCloseTo(
        py.cooc.top_triples[i].expected_theoretical_count,
        10
      );
    }
    expect(localCooc.focus_associations).toEqual(py.cooc.focus_associations);

    const localCompare = compareHistoricalPeriodsLocal({
      lottery_code: BASE_OPTS.lottery_code,
      universe_min: BASE_OPTS.universe_min,
      universe_max: BASE_OPTS.universe_max,
      drawn_count: BASE_OPTS.drawn_count,
      dataset_version: BASE_OPTS.dataset_version,
      last_updated_at: BASE_OPTS.last_updated_at,
      periods: [
        { label: 'Primeiros 5', contests: SAMPLE_CONTESTS.slice(0, 5) },
        { label: 'Últimos 7', contests: SAMPLE_CONTESTS.slice(5) },
      ],
    });
    expect(localCompare.execution_source).toBe('nodejs_local_engine');
    expect(localCompare.heterogeneous_sizes).toBe(py.compare.heterogeneous_sizes);
    expect(localCompare.periods.length).toBe(2);
    expect(localCompare.periods[0].sum_mean).toBeCloseTo(py.compare.periods[0].sum_mean, 10);
    expect(localCompare.periods[1].chi_square_p_value).toBeCloseTo(
      py.compare.periods[1].chi_square_p_value,
      10
    );
    expect(localCompare.deltas_vs_baseline).toEqual(py.compare.deltas_vs_baseline);
  });

  it('calcula tendências descritivas sem inferência preditiva e inclui no overview local', () => {
    const empty = computeDescriptiveTrendsLocal({ ...BASE_OPTS, contests: [] });
    expect(empty.trend_classification).toBe('amostra_insuficiente');
    expect(empty.windows).toEqual([]);
    expect(empty.non_predictive_notice).toMatch(/NÃO representam previsão/i);

    const ascending = [
      { contest_number: 1, numbers: [1, 2, 3, 4, 5, 6] },
      { contest_number: 2, numbers: [5, 6, 7, 8, 9, 10] },
      { contest_number: 3, numbers: [15, 16, 17, 18, 19, 20] },
      { contest_number: 4, numbers: [25, 26, 27, 28, 29, 30] },
      { contest_number: 5, numbers: [35, 36, 37, 38, 39, 40] },
      { contest_number: 6, numbers: [45, 46, 47, 48, 49, 50] },
    ];
    const trends = computeDescriptiveTrendsLocal({
      ...BASE_OPTS,
      contests: ascending,
    });
    expect(trends.trend_classification).toBe('inclinacao_ascendente_leve');
    expect(trends.sum_linear_slope_per_contest!).toBeGreaterThan(0);
    expect(trends.sum_second_half_mean!).toBeGreaterThan(trends.sum_first_half_mean!);
    expect(trends.theoretical_expected_sum).toBeCloseTo(183, 10);
    expect(trends.windows.length).toBeGreaterThanOrEqual(2);

    const overview = computeStatisticsOverviewLocal(BASE_OPTS);
    expect(overview.metadata.execution_source).toBe('nodejs_local_engine');
    expect(overview.trends.windows.length).toBeGreaterThan(0);
    expect(overview.frequencies.items.length).toBe(60);
    expect(overview.intervals.items.length).toBe(60);
    expect(overview.distributions.bands_distribution.length).toBe(6);
    expect(overview.cooccurrences.triples_computed).toBe(true);
  });

  it('rejeita entradas inválidas nos cálculos e identifica duplicidades/lacunas na auditoria', () => {
    expect(() =>
      computeFrequenciesAndChiSquareLocal({
        ...BASE_OPTS,
        contests: [
          { contest_number: 1, numbers: [1, 2, 3, 4, 5, 6] },
          { contest_number: 1, numbers: [7, 8, 9, 10, 11, 12] },
        ],
      })
    ).toThrow(LocalStatisticsValidationError);

    expect(() =>
      computeFrequenciesAndChiSquareLocal({
        ...BASE_OPTS,
        contests: [{ contest_number: 1, numbers: [1, 2, 3, 4, 5, 61] }],
      })
    ).toThrow(LocalStatisticsValidationError);

    expect(() =>
      computeFrequenciesAndChiSquareLocal({
        ...BASE_OPTS,
        contests: [{ contest_number: 1, numbers: [1, 2, 3, 4, 5, 5] }],
      })
    ).toThrow(LocalStatisticsValidationError);

    expect(() =>
      computeFrequenciesAndChiSquareLocal({
        ...BASE_OPTS,
        contests: [{ contest_number: 1, numbers: [1, 2, 3, 4, 5, 6], validation_status: 'divergent' }],
      })
    ).toThrow(LocalStatisticsValidationError);

    expect(() =>
      compareHistoricalPeriodsLocal({
        lottery_code: 'mega-sena',
        universe_min: 1,
        universe_max: 60,
        drawn_count: 6,
        periods: [{ label: 'Único', contests: SAMPLE_CONTESTS }],
      })
    ).toThrow(LocalStatisticsValidationError);

    const audit = auditContestsSeriesLocal({
      universe_min: 1,
      universe_max: 60,
      drawn_count: 6,
      contests: [
        { contest_number: 100, draw_date: '2024-01-01', numbers: [1, 2, 3, 4, 5, 6], validation_status: 'valid', source_name: 'CAIXA' },
        { contest_number: 100, draw_date: '2024-01-01', numbers: [1, 2, 3, 4, 5, 6], validation_status: 'valid', source_name: 'CAIXA' },
        { contest_number: 101, numbers: [1, 2, 3, 4, 5], validation_status: 'valid' },
        { contest_number: 102, numbers: [1, 2, 3, 4, 5, 65], validation_status: 'valid' },
        { contest_number: 103, numbers: [1, 2, 3, 4, 5, 5], validation_status: 'valid' },
        { contest_number: 104, numbers: [1, 2, 3, 4, 5, 6], validation_status: 'divergent' },
        { contest_number: 107, draw_date: '2024-01-20', numbers: [10, 20, 30, 40, 50, 60], validation_status: 'valid', source_name: 'CSV' },
      ],
    });
    expect(audit.total_submitted).toBe(7);
    expect(audit.valid_count).toBe(2);
    expect(audit.duplicate_contests_count).toBe(1);
    expect(audit.duplicate_contest_numbers).toEqual([100]);
    expect(audit.invalid_numbers_count).toBe(3);
    expect(audit.ineligible_status_count).toBe(1);
    expect(audit.missing_contests_count).toBe(6);
    expect(audit.is_complete_sequence).toBe(false);
    expect(audit.provenance_sources).toEqual({ CAIXA: 1, CSV: 1 });
    expect(audit.earliest_draw_date).toBe('2024-01-01');
    expect(audit.latest_draw_date).toBe('2024-01-20');
  });

  it('isola chaves de cache por motor e invalida quando novos resultados entram', () => {
    statisticsCache.clearAll();
    const keyLocal = statisticsCache.buildKey({
      lotteryId: 1,
      datasetVersion: 'v1',
      endpoint: 'overview',
      queryKey: { engine: 'local', periodPreset: 'all' },
    });
    const keyPython = statisticsCache.buildKey({
      lotteryId: 1,
      datasetVersion: 'v1',
      endpoint: 'overview',
      queryKey: { engine: 'python', periodPreset: 'all' },
    });
    expect(keyLocal).not.toBe(keyPython);

    statisticsCache.set(keyLocal, { execution_source: 'nodejs_local_engine' });
    statisticsCache.set(keyPython, { execution_source: 'python_fastapi_engine' });
    expect(statisticsCache.get(keyLocal)).toEqual({ execution_source: 'nodejs_local_engine' });
    expect(statisticsCache.get(keyPython)).toEqual({ execution_source: 'python_fastapi_engine' });

    statisticsCache.invalidateLottery(1);
    expect(statisticsCache.get(keyLocal)).toBeNull();
    expect(statisticsCache.get(keyPython)).toBeNull();
  });

  it('protege o endpoint POST /api/statistics/:lotteryId/audit-series com autenticação', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/statistics', statisticsRouter);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/statistics/mega-sena/audit-series`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contests: [{ contest_number: 1, numbers: [1, 2, 3, 4, 5, 6] }],
        }),
      });
      expect(res.status).toBe(401);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

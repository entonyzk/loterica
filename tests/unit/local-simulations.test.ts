import { execFileSync } from 'node:child_process';
import http from 'node:http';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LocalDrawSampler,
  LocalSimulationError,
  SUPPORTED_SIMULATION_SPECS,
  analyzeMultiConfigurationCoverageAndOverlap,
  bigIntBitCount,
  buildComparativeCostSummary,
  buildConfigurationCostAnalysis,
  clopperPearsonInterval,
  combBigInt,
  compareExplicitCombinations,
  compareLocalGameConfigurations,
  computeBinomialCi,
  computeConfigurationCoverage,
  computeTheoreticalHitMoments,
  computeTheoreticalSumMoments,
  deriveConfigurationSeed,
  exactCombinationCount,
  hypergeometricHitDetailLocal,
  normalQuantile,
  numbersToBitmask,
  regularizedIncompleteBeta,
  resolveActiveVerifiedTariff,
  runLocalMonteCarloSimulation,
  runLocalScenarioComparison,
  summarizeIntegerHistogram,
  wilsonScoreInterval,
} from '../../server/modules/math-bridge/local-simulations.ts';
import {
  SimulationConcurrencyGuard,
  createSimulationRouters,
} from '../../server/modules/math-bridge/simulations-router.ts';
import type {
  ModalityRuleRepository,
  ValidatedSimulationModalityContext,
} from '../../server/modules/math-bridge/modality-validator.ts';
import { adminAuth } from '../../src/lib/firebase-admin.ts';
import * as dbUsers from '../../src/db/users.ts';

function runPythonParityScript<T>(script: string): T {
  const stdout = execFileSync('python3', ['-c', script], {
    encoding: 'utf-8',
    timeout: 15_000,
  });
  return JSON.parse(stdout) as T;
}

function buildMockModalityContext(code: 'mega-sena' | 'lotofacil' = 'mega-sena'): ValidatedSimulationModalityContext {
  if (code === 'lotofacil') {
    return {
      lotteryId: 2,
      lotteryCode: 'lotofacil',
      lotteryName: 'Lotofácil',
      ruleVersionId: 20,
      ruleVersionNumber: 2,
      ruleValidFrom: '2020-09-01T00:00:00.000Z',
      ruleValidTo: null,
      referenceDate: '2026-01-15T12:00:00.000Z',
      universeMin: 1,
      universeMax: 25,
      universeSize: 25,
      drawnCount: 15,
      minNumbersToChoose: 15,
      maxNumbersToChoose: 20,
      mathModelType: 'hypergeometric_single_group',
      prizeTiers: [
        { hits: 15, tierName: '15 acertos', tierOrder: 1, isMainPrize: true },
        { hits: 14, tierName: '14 acertos', tierOrder: 2, isMainPrize: false },
        { hits: 13, tierName: '13 acertos', tierOrder: 3, isMainPrize: false },
        { hits: 12, tierName: '12 acertos', tierOrder: 4, isMainPrize: false },
        { hits: 11, tierName: '11 acertos', tierOrder: 5, isMainPrize: false },
      ],
      simpleBetPriceCents: 350,
      tariffVersionId: 200,
      tariffIsVerified: true,
      officialSource: 'Caixa Econômica Federal',
      tariffRecords: [
        {
          lottery_code: 'lotofacil',
          version_number: 2,
          simple_bet_price_cents: 350,
          valid_from: '2025-07-10T00:00:00.000Z',
          valid_to: null,
          official_source: 'Caixa Econômica Federal — R$ 3,50',
          source_url: 'https://loterias.caixa.gov.br',
          is_verified: true,
          notes: '',
        },
      ],
    };
  }

  return {
    lotteryId: 1,
    lotteryCode: 'mega-sena',
    lotteryName: 'Mega-Sena',
    ruleVersionId: 10,
    ruleVersionNumber: 2,
    ruleValidFrom: '2022-11-01T00:00:00.000Z',
    ruleValidTo: null,
    referenceDate: '2026-01-15T12:00:00.000Z',
    universeMin: 1,
    universeMax: 60,
    universeSize: 60,
    drawnCount: 6,
    minNumbersToChoose: 6,
    maxNumbersToChoose: 20,
    mathModelType: 'hypergeometric_single_group',
    prizeTiers: [
      { hits: 6, tierName: 'Sena', tierOrder: 1, isMainPrize: true },
      { hits: 5, tierName: 'Quina', tierOrder: 2, isMainPrize: false },
      { hits: 4, tierName: 'Quadra', tierOrder: 3, isMainPrize: false },
    ],
    simpleBetPriceCents: 600,
    tariffVersionId: 100,
    tariffIsVerified: true,
    officialSource: 'Caixa Econômica Federal',
    tariffRecords: [
      {
        lottery_code: 'mega-sena',
        version_number: 4,
        simple_bet_price_cents: 600,
        valid_from: '2025-07-10T00:00:00.000Z',
        valid_to: null,
        official_source: 'Caixa Econômica Federal — R$ 6,00',
        source_url: 'https://loterias.caixa.gov.br',
        is_verified: true,
        notes: '',
      },
    ],
  };
}

function buildMockRepo(): ModalityRuleRepository {
  return {
    async findLotteryById(id: number) {
      if (id === 1) return { id: 1, code: 'mega-sena', name: 'Mega-Sena', status: 'active' };
      if (id === 2) return { id: 2, code: 'lotofacil', name: 'Lotofácil', status: 'active' };
      return null;
    },
    async findLotteryByCode(code: string) {
      if (code === 'mega-sena') return { id: 1, code: 'mega-sena', name: 'Mega-Sena', status: 'active' };
      if (code === 'lotofacil') return { id: 2, code: 'lotofacil', name: 'Lotofácil', status: 'active' };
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
      if (lotteryTypeId !== 1) return [];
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

describe('Etapa 6.1 — Paridade Exata com o Motor Python (math_engine)', () => {
  it('reproduz normal_quantile, regularized_incomplete_beta, Wilson, Clopper-Pearson e momentos teóricos com alta precisão', () => {
    const py = runPythonParityScript<{
      quantiles: number[];
      betas: number[];
      wilson: Array<[number, number]>;
      cp: Array<[number, number]>;
      ci_raro: {
        recommended_method: string;
        recommended_lower: number;
        recommended_upper: number;
        normal_approximation_valid: boolean;
      };
      sum_mega: [number, number];
      sum_loto: [number, number];
      hit_mega_6: [number, number];
      hit_mega_10: [number, number];
      hist: {
        count: number;
        mean: number;
        median: number;
        std_dev: number;
        population_std_dev: number;
        standard_error_of_mean: number;
        min: number;
        max: number;
        percentiles: Record<string, number>;
      };
      hyper: Array<{
        hits: number;
        probability: number;
        exact_numerator: string;
        exact_denominator: string;
        is_impossible: boolean;
      }>;
    }>(`
import json, sys
sys.path.insert(0, 'math_engine')
from app.monte_carlo.metrics import (
    normal_quantile,
    regularized_incomplete_beta,
    wilson_score_interval,
    clopper_pearson_interval,
    compute_binomial_ci,
    summarize_integer_histogram,
    compute_theoretical_sum_moments,
    compute_theoretical_hit_moments,
    hypergeometric_hit_detail,
)

ps = [0.005, 0.025, 0.05, 0.5, 0.95, 0.975, 0.995]
beta_cases = [(0.2, 2.5, 5.0), (0.5, 1.0, 1.0), (0.8, 10.0, 3.0), (0.05, 1.0, 50.0)]
ci_cases = [(0, 100, 0.95), (3, 1000, 0.95), (50, 100, 0.99), (100, 100, 0.9)]
ci_raro = compute_binomial_ci(successes=1, trials=1000, theoretical_probability=1e-4, confidence_level=0.95)
counts = [0, 5, 12, 20, 8, 3, 2]
hist = summarize_integer_histogram(counts, sum(counts), theoretical_mean=3.0, theoretical_std_dev=1.2)
hyper = [hypergeometric_hit_detail(60, 6, 7, h) for h in range(7)]

print(json.dumps({
    "quantiles": [normal_quantile(p) for p in ps],
    "betas": [regularized_incomplete_beta(x, a, b) for x, a, b in beta_cases],
    "wilson": [list(wilson_score_interval(s, n, c)) for s, n, c in ci_cases],
    "cp": [list(clopper_pearson_interval(s, n, c)) for s, n, c in ci_cases],
    "ci_raro": {
        "recommended_method": ci_raro.recommended_method,
        "recommended_lower": ci_raro.recommended_lower,
        "recommended_upper": ci_raro.recommended_upper,
        "normal_approximation_valid": ci_raro.normal_approximation_valid,
    },
    "sum_mega": list(compute_theoretical_sum_moments(60, 6)),
    "sum_loto": list(compute_theoretical_sum_moments(25, 15)),
    "hit_mega_6": list(compute_theoretical_hit_moments(60, 6, 6)),
    "hit_mega_10": list(compute_theoretical_hit_moments(60, 6, 10)),
    "hist": hist,
    "hyper": [
        {
            "hits": h,
            "probability": row["probability"],
            "exact_numerator": str(row["exact_numerator"]),
            "exact_denominator": str(row["exact_denominator"]),
            "is_impossible": bool(row["is_impossible"]),
        }
        for h, row in enumerate(hyper)
    ],
}))
`);

    const ps = [0.005, 0.025, 0.05, 0.5, 0.95, 0.975, 0.995];
    ps.forEach((p, i) => {
      expect(Math.abs(normalQuantile(p) - py.quantiles[i])).toBeLessThan(1e-7);
    });

    const betaCases: Array<[number, number, number]> = [
      [0.2, 2.5, 5.0],
      [0.5, 1.0, 1.0],
      [0.8, 10.0, 3.0],
      [0.05, 1.0, 50.0],
    ];
    betaCases.forEach(([x, a, b], i) => {
      expect(Math.abs(regularizedIncompleteBeta(x, a, b) - py.betas[i])).toBeLessThan(1e-11);
    });

    const ciCases: Array<[number, number, number]> = [
      [0, 100, 0.95],
      [3, 1000, 0.95],
      [50, 100, 0.99],
      [100, 100, 0.9],
    ];
    ciCases.forEach(([s, n, c], i) => {
      const [wLo, wHi] = wilsonScoreInterval(s, n, c);
      expect(Math.abs(wLo - py.wilson[i][0])).toBeLessThan(1e-8);
      expect(Math.abs(wHi - py.wilson[i][1])).toBeLessThan(1e-8);
      const [cpLo, cpHi] = clopperPearsonInterval(s, n, c);
      expect(Math.abs(cpLo - py.cp[i][0])).toBeLessThan(1e-10);
      expect(Math.abs(cpHi - py.cp[i][1])).toBeLessThan(1e-10);
    });

    const ciRaroLocal = computeBinomialCi({
      successes: 1,
      trials: 1000,
      theoreticalProbability: 1e-4,
      confidenceLevel: 0.95,
    });
    expect(ciRaroLocal.recommended_method).toBe(py.ci_raro.recommended_method);
    expect(ciRaroLocal.normal_approximation_valid).toBe(py.ci_raro.normal_approximation_valid);
    expect(Math.abs(ciRaroLocal.recommended_lower - py.ci_raro.recommended_lower)).toBeLessThan(1e-10);
    expect(Math.abs(ciRaroLocal.recommended_upper - py.ci_raro.recommended_upper)).toBeLessThan(1e-10);

    const sumMega = computeTheoreticalSumMoments(60, 6);
    expect(Math.abs(sumMega[0] - py.sum_mega[0])).toBeLessThan(1e-12);
    expect(Math.abs(sumMega[1] - py.sum_mega[1])).toBeLessThan(1e-12);

    const sumLoto = computeTheoreticalSumMoments(25, 15);
    expect(Math.abs(sumLoto[0] - py.sum_loto[0])).toBeLessThan(1e-12);
    expect(Math.abs(sumLoto[1] - py.sum_loto[1])).toBeLessThan(1e-12);

    const hit6 = computeTheoreticalHitMoments(60, 6, 6);
    expect(Math.abs(hit6[0] - py.hit_mega_6[0])).toBeLessThan(1e-12);
    expect(Math.abs(hit6[1] - py.hit_mega_6[1])).toBeLessThan(1e-12);

    const hit10 = computeTheoreticalHitMoments(60, 6, 10);
    expect(Math.abs(hit10[0] - py.hit_mega_10[0])).toBeLessThan(1e-12);
    expect(Math.abs(hit10[1] - py.hit_mega_10[1])).toBeLessThan(1e-12);

    const histLocal = summarizeIntegerHistogram([0, 5, 12, 20, 8, 3, 2], 50, {
      theoreticalMean: 3.0,
      theoreticalStdDev: 1.2,
    });
    expect(histLocal.count).toBe(py.hist.count);
    expect(histLocal.min).toBe(py.hist.min);
    expect(histLocal.max).toBe(py.hist.max);
    expect(histLocal.median).toBe(py.hist.median);
    expect(Math.abs(histLocal.mean - py.hist.mean)).toBeLessThan(1e-12);
    expect(Math.abs(histLocal.std_dev - py.hist.std_dev)).toBeLessThan(1e-12);
    expect(Math.abs(histLocal.population_std_dev - py.hist.population_std_dev)).toBeLessThan(1e-12);
    expect(Math.abs(histLocal.standard_error_of_mean - py.hist.standard_error_of_mean)).toBeLessThan(1e-12);
    expect(histLocal.percentiles).toEqual(py.hist.percentiles);

    for (let h = 0; h <= 6; h += 1) {
      const localHyper = hypergeometricHitDetailLocal(60, 6, 7, h);
      expect(localHyper.exact_numerator).toBe(py.hyper[h].exact_numerator);
      expect(localHyper.exact_denominator).toBe(py.hyper[h].exact_denominator);
      expect(localHyper.is_impossible).toBe(py.hyper[h].is_impossible);
      expect(Math.abs(localHyper.probability - py.hyper[h].probability)).toBeLessThan(1e-15);
    }
  });

  it('reproduz derive_configuration_seed com exatidão bit-a-bit (SHA-256) incluindo 2^63-1', () => {
    const py = runPythonParityScript<{ seeds: string[] }>(`
import json, sys
sys.path.insert(0, 'math_engine')
from app.monte_carlo.sampling import derive_configuration_seed

max_seed = 9223372036854775807
s1 = derive_configuration_seed(
    base_seed=42,
    config_index=0,
    config_name="Aposta simples (6 dez.)",
    lottery_code="mega-sena",
    chosen_count=6,
    reference_bet=None,
    max_seed_value=max_seed,
)
s2 = derive_configuration_seed(
    base_seed=max_seed,
    config_index=1,
    config_name="Aposta explícita",
    lottery_code="mega-sena",
    chosen_count=7,
    reference_bet=[5, 12, 23, 34, 45, 58, 60],
    max_seed_value=max_seed,
)
print(json.dumps({"seeds": [str(s1), str(s2)]}))
`);

    const local1 = deriveConfigurationSeed({
      baseSeed: 42n,
      configIndex: 0,
      configName: 'Aposta simples (6 dez.)',
      lotteryCode: 'mega-sena',
      chosenCount: 6,
      referenceBet: null,
    });
    const local2 = deriveConfigurationSeed({
      baseSeed: 9_223_372_036_854_775_807n,
      configIndex: 1,
      configName: 'Aposta explícita',
      lotteryCode: 'mega-sena',
      chosenCount: 7,
      referenceBet: [5, 12, 23, 34, 45, 58, 60],
    });

    expect(local1.toString()).toBe(py.seeds[0]);
    expect(local2.toString()).toBe(py.seeds[1]);
  });

  it('reproduz cobertura combinatória exata (BigInt bitmask > 32), sobreposição, Jaccard e redundância', () => {
    const megaBets = [
      [1, 2, 3, 4, 5, 6, 35, 48, 60],
      [4, 5, 6, 35, 48, 59, 60],
      [1, 2, 3, 4, 5, 6, 35, 48, 60], // duplicada
    ];
    const megaNames = ['Jogo A', 'Jogo B', 'Jogo A (Cópia)'];

    const py = runPythonParityScript<{
      mega_cov_7: {
        equivalent_simple_combinations: number;
        total_draw_space_combinations: string;
        space_coverage_percentage: number;
        main_prize_odds_one_in: string | null;
      };
      multi_mega: {
        is_aggregate_coverage_determined: boolean;
        ensemble_coverage: {
          nominal_equivalent_simple_combinations: number;
          distinct_covered_drawn_subsets_count: number | null;
          redundant_drawn_subsets_count: number | null;
        };
      };
      multi_loto_mixed: {
        is_aggregate_coverage_determined: boolean;
        ensemble_coverage: {
          is_determined: boolean;
          distinct_covered_drawn_subsets_count: number | null;
        };
      };
      explicit_mega: {
        distinct_bets_count: number;
        duplicate_bets_count: number;
        summary_metrics: {
          nominal_simple_combinations_count: number;
          distinct_simple_combinations_count: number;
          redundant_simple_combinations_count: number;
          average_pairwise_jaccard_similarity: number;
        };
      };
    }>(`
import json, sys
sys.path.insert(0, 'math_engine')
from app.monte_carlo.validation import get_supported_monte_carlo_spec
from app.scenario_lab.coverage import (
    compute_configuration_coverage,
    analyze_multi_configuration_coverage_and_overlap,
    compare_explicit_combinations,
)

mega_spec = get_supported_monte_carlo_spec("mega-sena")
loto_spec = get_supported_monte_carlo_spec("lotofacil")
mega_bets = ${JSON.stringify(megaBets)}
mega_names = ${JSON.stringify(megaNames)}

cov7 = compute_configuration_coverage(spec=mega_spec, chosen_count=7, name="Aposta 7")
multi_mega = analyze_multi_configuration_coverage_and_overlap(
    spec=mega_spec,
    config_entries=[
        {"name": n, "chosen_count": len(b), "reference_bet": b, "reference_bet_mode": "explicit_reference_bet"}
        for n, b in zip(mega_names, mega_bets)
    ],
)
multi_loto_mixed = analyze_multi_configuration_coverage_and_overlap(
    spec=loto_spec,
    config_entries=[
        {"name": "Canônica 15", "chosen_count": 15, "reference_bet": list(range(1, 16)), "reference_bet_mode": "canonical_symmetric"},
        {"name": "Explícita 16", "chosen_count": 16, "reference_bet": list(range(1, 17)), "reference_bet_mode": "explicit_reference_bet"},
    ],
)
explicit_mega = compare_explicit_combinations(lottery_code="mega-sena", bets=mega_bets, names=mega_names)

print(json.dumps({
    "mega_cov_7": {
        "equivalent_simple_combinations": cov7["equivalent_simple_combinations"],
        "total_draw_space_combinations": str(cov7["total_draw_space_combinations"]),
        "space_coverage_percentage": cov7["space_coverage_percentage"],
        "main_prize_odds_one_in": cov7["main_prize_odds_one_in"],
    },
    "multi_mega": {
        "is_aggregate_coverage_determined": multi_mega["is_aggregate_coverage_determined"],
        "ensemble_coverage": {
            "nominal_equivalent_simple_combinations": multi_mega["ensemble_coverage"]["nominal_equivalent_simple_combinations"],
            "distinct_covered_drawn_subsets_count": multi_mega["ensemble_coverage"]["distinct_covered_drawn_subsets_count"],
            "redundant_drawn_subsets_count": multi_mega["ensemble_coverage"]["redundant_drawn_subsets_count"],
        },
    },
    "multi_loto_mixed": {
        "is_aggregate_coverage_determined": multi_loto_mixed["is_aggregate_coverage_determined"],
        "ensemble_coverage": {
            "is_determined": multi_loto_mixed["ensemble_coverage"]["is_determined"],
            "distinct_covered_drawn_subsets_count": multi_loto_mixed["ensemble_coverage"]["distinct_covered_drawn_subsets_count"],
        },
    },
    "explicit_mega": {
        "distinct_bets_count": explicit_mega["distinct_bets_count"],
        "duplicate_bets_count": explicit_mega["duplicate_bets_count"],
        "summary_metrics": {
            "nominal_simple_combinations_count": explicit_mega["summary_metrics"]["nominal_simple_combinations_count"],
            "distinct_simple_combinations_count": explicit_mega["summary_metrics"]["distinct_simple_combinations_count"],
            "redundant_simple_combinations_count": explicit_mega["summary_metrics"]["redundant_simple_combinations_count"],
            "average_pairwise_jaccard_similarity": explicit_mega["summary_metrics"]["average_pairwise_jaccard_similarity"],
        },
    },
}))
`);

    // Verifica que bitmask bigint preserva dezenas > 32 (Mega-Sena 1..60)
    const highMask = numbersToBitmask([1, 32, 33, 59, 60]);
    expect(bigIntBitCount(highMask)).toBe(5);
    expect(exactCombinationCount(60, 6)).toBe(50_063_860n);
    expect(combBigInt(7, 6)).toBe(7n);

    const cov7Local = computeConfigurationCoverage({
      spec: SUPPORTED_SIMULATION_SPECS['mega-sena'],
      chosenCount: 7,
      name: 'Aposta 7',
    });
    expect(cov7Local.equivalent_simple_combinations).toBe(py.mega_cov_7.equivalent_simple_combinations);
    expect(cov7Local.total_draw_space_combinations).toBe(py.mega_cov_7.total_draw_space_combinations);
    expect(cov7Local.main_prize_odds_one_in).toBe(py.mega_cov_7.main_prize_odds_one_in);
    expect(Math.abs(cov7Local.space_coverage_percentage - py.mega_cov_7.space_coverage_percentage)).toBeLessThan(1e-12);

    const multiMegaLocal = analyzeMultiConfigurationCoverageAndOverlap({
      spec: SUPPORTED_SIMULATION_SPECS['mega-sena'],
      configEntries: megaBets.map((b, i) => ({
        name: megaNames[i],
        chosen_count: b.length,
        reference_bet: b,
        reference_bet_mode: 'explicit_reference_bet',
      })),
    });
    expect(multiMegaLocal.is_aggregate_coverage_determined).toBe(py.multi_mega.is_aggregate_coverage_determined);
    expect(multiMegaLocal.ensemble_coverage.nominal_equivalent_simple_combinations).toBe(
      py.multi_mega.ensemble_coverage.nominal_equivalent_simple_combinations
    );
    expect(multiMegaLocal.ensemble_coverage.distinct_covered_drawn_subsets_count).toBe(
      py.multi_mega.ensemble_coverage.distinct_covered_drawn_subsets_count
    );
    expect(multiMegaLocal.ensemble_coverage.redundant_drawn_subsets_count).toBe(
      py.multi_mega.ensemble_coverage.redundant_drawn_subsets_count
    );

    const multiLotoLocal = analyzeMultiConfigurationCoverageAndOverlap({
      spec: SUPPORTED_SIMULATION_SPECS.lotofacil,
      configEntries: [
        { name: 'Canônica 15', chosen_count: 15, reference_bet: null, reference_bet_mode: 'canonical_symmetric' },
        {
          name: 'Explícita 16',
          chosen_count: 16,
          reference_bet: Array.from({ length: 16 }, (_, idx) => idx + 1),
          reference_bet_mode: 'explicit_reference_bet',
        },
      ],
    });
    expect(multiLotoLocal.is_aggregate_coverage_determined).toBe(py.multi_loto_mixed.is_aggregate_coverage_determined);
    expect(multiLotoLocal.ensemble_coverage.is_determined).toBe(py.multi_loto_mixed.ensemble_coverage.is_determined);
    expect(multiLotoLocal.ensemble_coverage.distinct_covered_drawn_subsets_count).toBeNull();

    const explicitLocal = compareExplicitCombinations({
      lotteryCode: 'mega-sena',
      bets: megaBets,
      names: megaNames,
    });
    expect(explicitLocal.distinct_bets_count).toBe(py.explicit_mega.distinct_bets_count);
    expect(explicitLocal.duplicate_bets_count).toBe(py.explicit_mega.duplicate_bets_count);
    expect(explicitLocal.summary_metrics.nominal_simple_combinations_count).toBe(
      py.explicit_mega.summary_metrics.nominal_simple_combinations_count
    );
    expect(explicitLocal.summary_metrics.distinct_simple_combinations_count).toBe(
      py.explicit_mega.summary_metrics.distinct_simple_combinations_count
    );
    expect(explicitLocal.summary_metrics.redundant_simple_combinations_count).toBe(
      py.explicit_mega.summary_metrics.redundant_simple_combinations_count
    );
    expect(
      Math.abs(
        explicitLocal.summary_metrics.average_pairwise_jaccard_similarity -
          py.explicit_mega.summary_metrics.average_pairwise_jaccard_similarity
      )
    ).toBeLessThan(1e-10);
  });

  it('reproduz resolução de tarifas verificadas [valid_from, valid_to) e indisponibilidade sem fallback', () => {
    const tariffRecords = [
      {
        lottery_code: 'mega-sena',
        version_number: 1,
        simple_bet_price_cents: 500,
        valid_from: '2023-05-01T00:00:00Z',
        valid_to: '2025-07-10T00:00:00Z',
        official_source: 'Portaria antiga',
        source_url: null,
        is_verified: true,
        notes: '',
      },
      {
        lottery_code: 'mega-sena',
        version_number: 2,
        simple_bet_price_cents: 999,
        valid_from: '2025-07-10T00:00:00Z',
        valid_to: null,
        official_source: 'Não verificada',
        source_url: null,
        is_verified: false,
        notes: '',
      },
      {
        lottery_code: 'mega-sena',
        version_number: 3,
        simple_bet_price_cents: 600,
        valid_from: '2025-07-10T00:00:00Z',
        valid_to: null,
        official_source: 'Caixa R$ 6,00',
        source_url: null,
        is_verified: true,
        notes: '',
      },
    ];

    const py = runPythonParityScript<{ v_old: number | null; v_boundary: number | null; v_none: number | null }>(`
import json, sys
sys.path.insert(0, 'math_engine')
from app.scenario_lab.tariffs import resolve_active_verified_tariff

recs = json.loads(${JSON.stringify(JSON.stringify(tariffRecords))})
r_old = resolve_active_verified_tariff(lottery_code="mega-sena", reference_date="2025-07-09T23:59:59Z", tariff_records=recs)
r_bnd = resolve_active_verified_tariff(lottery_code="mega-sena", reference_date="2025-07-10T00:00:00Z", tariff_records=recs)
r_none = resolve_active_verified_tariff(lottery_code="mega-sena", reference_date="2020-01-01T00:00:00Z", tariff_records=recs)
print(json.dumps({
    "v_old": r_old.version_number if r_old else None,
    "v_boundary": r_bnd.version_number if r_bnd else None,
    "v_none": r_none.version_number if r_none else None,
}))
`);

    const oldLocal = resolveActiveVerifiedTariff({
      lotteryCode: 'mega-sena',
      referenceDate: '2025-07-09T23:59:59Z',
      tariffRecords,
    });
    const bndLocal = resolveActiveVerifiedTariff({
      lotteryCode: 'mega-sena',
      referenceDate: '2025-07-10T00:00:00Z',
      tariffRecords,
    });
    const noneLocal = resolveActiveVerifiedTariff({
      lotteryCode: 'mega-sena',
      referenceDate: '2020-01-01T00:00:00Z',
      tariffRecords,
    });

    expect(oldLocal?.version_number ?? null).toBe(py.v_old);
    expect(bndLocal?.version_number ?? null).toBe(py.v_boundary);
    expect(noneLocal?.version_number ?? null).toBe(py.v_none);

    const missingCost = buildConfigurationCostAnalysis({
      name: 'Simples',
      lotteryCode: 'mega-sena',
      equivalentSimpleCombinations: 1,
      activeTariff: null,
    });
    expect(missingCost.cost_available).toBe(false);
    expect(missingCost.total_cost_cents).toBeNull();

    const summaryEmpty = buildComparativeCostSummary({
      lotteryCode: 'mega-sena',
      referenceDatetimeUtc: '2020-01-01T00:00:00Z',
      activeTariff: null,
      perConfigCosts: [missingCost],
    });
    expect(summaryEmpty.cost_available).toBe(false);
    expect(summaryEmpty.total_all_configurations_cost_cents).toBeNull();
  });
});

describe('Etapa 6.1 — Motor Local Monte Carlo (SplitMix64, Reprodutibilidade, Limites e Cancelamento)', () => {
  it('amostra sem reposição com uniformidade, seed determinística e isolamento de instâncias PRNG', () => {
    const sampler1 = new LocalDrawSampler({ universeSize: 60, drawnCount: 6, seed: 123456n });
    const sampler2 = new LocalDrawSampler({ universeSize: 60, drawnCount: 6, seed: 123456n });
    const d1 = new Int32Array(6);
    const d2 = new Int32Array(6);

    sampler1.sampleInto(d1);
    sampler2.sampleInto(d2);
    expect(Array.from(d1)).toEqual(Array.from(d2));
    expect(new Set(d1).size).toBe(6);
    for (const n of d1) {
      expect(n).toBeGreaterThanOrEqual(1);
      expect(n).toBeLessThanOrEqual(60);
    }
  });

  it('reproduz exatamente a mesma assinatura SHA-256 com mesma seed (inclusive 2^63-1) e gera seed automática quando omitida', async () => {
    const modality = buildMockModalityContext('mega-sena');
    const a = await runLocalMonteCarloSimulation({
      modality,
      input: {
        lotteryCode: 'mega-sena',
        numSimulations: 5_000,
        seed: '9223372036854775807',
        chosenCount: 6,
        considerOrder: true,
        confidenceLevel: 0.95,
        trackMemory: false,
      },
    });
    const b = await runLocalMonteCarloSimulation({
      modality,
      input: {
        lotteryCode: 'mega-sena',
        numSimulations: 5_000,
        seed: '9223372036854775807',
        chosenCount: 6,
        considerOrder: true,
        confidenceLevel: 0.95,
        trackMemory: false,
      },
    });

    expect(a.execution_source).toBe('nodejs_local_engine');
    expect(a.metadata.reproducibility_signature).toBe(b.metadata.reproducibility_signature);
    expect(a.metadata.seed_auto_generated).toBe(false);
    expect(a.positional_frequencies).toHaveLength(6);
    expect(a.number_frequencies).toHaveLength(60);
    expect(a.hit_distribution).toHaveLength(7);

    // Paridade estatística: média observada próxima da teórica (0.6 para Mega-Sena 6/60)
    expect(Math.abs(a.hit_statistics!.mean - a.hit_statistics!.theoretical_mean!)).toBeLessThan(0.08);
    expect(Math.abs(a.sum_statistics.mean - 183)).toBeLessThan(3.0);

    const auto = await runLocalMonteCarloSimulation({
      modality,
      input: {
        lotteryCode: 'mega-sena',
        numSimulations: 1_000,
        considerOrder: false,
        confidenceLevel: 0.95,
        trackMemory: false,
      },
    });
    expect(auto.metadata.seed_auto_generated).toBe(true);
    expect(BigInt(auto.seedText)).toBeGreaterThanOrEqual(0n);
    expect(BigInt(auto.seedText)).toBeLessThanOrEqual(9_223_372_036_854_775_807n);
  });

  it('compara estratégias em fluxo pareado e fluxos independentes (derived_seeds) e suporta trackMemory', async () => {
    const modality = buildMockModalityContext('mega-sena');
    const paired = await compareLocalGameConfigurations({
      modality,
      input: {
        lotteryCode: 'mega-sena',
        numSimulations: 2_000,
        seed: '42',
        confidenceLevel: 0.95,
        independentStreams: false,
        trackMemory: true,
        configurations: [
          { name: 'Simples 6', chosenCount: 6 },
          { name: 'Múltipla 7', chosenCount: 7 },
        ],
      },
    });

    expect(paired.same_draw_stream_for_comparison).toBe(true);
    expect(paired.derived_seeds).toHaveLength(0);
    expect(paired.configurations).toHaveLength(2);
    expect(paired.track_memory_enabled).toBe(true);

    const indep = await compareLocalGameConfigurations({
      modality,
      input: {
        lotteryCode: 'mega-sena',
        numSimulations: 2_000,
        seed: '42',
        confidenceLevel: 0.95,
        independentStreams: true,
        trackMemory: false,
        configurations: [
          { name: 'Simples 6', chosenCount: 6 },
          { name: 'Múltipla 7', chosenCount: 7 },
        ],
      },
    });

    expect(indep.same_draw_stream_for_comparison).toBe(false);
    expect(indep.derived_seeds).toHaveLength(2);
    expect(indep.derived_seeds[0].derived_seed).not.toBe(indep.derived_seeds[1].derived_seed);
  });

  it('cancela via AbortSignal (499) e respeita limite de tempo maxDurationMs (504)', async () => {
    const modality = buildMockModalityContext('mega-sena');
    const controller = new AbortController();
    controller.abort();

    await expect(
      runLocalMonteCarloSimulation({
        modality,
        input: {
          lotteryCode: 'mega-sena',
          numSimulations: 50_000,
          batchSize: 10_000,
          considerOrder: false,
          confidenceLevel: 0.95,
          trackMemory: false,
        },
        signal: controller.signal,
      })
    ).rejects.toMatchObject({
      name: 'LocalSimulationError',
      code: 'LOCAL_SIMULATION_ABORTED',
      statusCode: 499,
    });

    await expect(
      runLocalMonteCarloSimulation({
        modality,
        input: {
          lotteryCode: 'mega-sena',
          numSimulations: 100_000,
          batchSize: 5_000,
          considerOrder: false,
          confidenceLevel: 0.95,
          trackMemory: false,
        },
        maxDurationMs: 0,
      })
    ).rejects.toMatchObject({
      name: 'LocalSimulationError',
      code: 'LOCAL_SIMULATION_TIMEOUT',
      statusCode: 504,
    });
  });

  it('rejeita limites inválidos e executa Laboratório de Cenários com cobertura e custo oficial', async () => {
    const modality = buildMockModalityContext('mega-sena');
    await expect(
      runLocalMonteCarloSimulation({
        modality,
        input: {
          lotteryCode: 'mega-sena',
          numSimulations: 0,
          considerOrder: false,
          confidenceLevel: 0.95,
          trackMemory: false,
        },
      })
    ).rejects.toBeInstanceOf(LocalSimulationError);

    const scenario = await runLocalScenarioComparison({
      modality,
      input: {
        lotteryCode: 'mega-sena',
        numSimulations: 1_500,
        seed: '777',
        confidenceLevel: 0.95,
        independentStreams: false,
        trackMemory: false,
        referenceDate: '2026-01-15',
        configurations: [
          { name: 'Jogo A', referenceBet: [1, 2, 3, 4, 5, 6] },
          { name: 'Jogo B', referenceBet: [4, 5, 6, 35, 48, 60] },
        ],
      },
    });

    expect(scenario.execution_source).toBe('nodejs_local_engine');
    expect(scenario.cost_analysis.cost_available).toBe(true);
    expect(scenario.cost_analysis.total_all_configurations_cost_cents).toBe(1200);
    expect(scenario.coverage_analysis.is_aggregate_coverage_determined).toBe(true);
    expect(scenario.overlap_analysis.explicit_combinations_analysis?.distinct_bets_count).toBe(2);
  });
});

describe('Etapa 6.1 — Rotas HTTP Autenticadas Locais (sem MATH_ENGINE_URL)', () => {
  const originalMathUrl = process.env.MATH_ENGINE_URL;
  let server: http.Server;
  let baseUrl: string;

  beforeEach(async () => {
    delete process.env.MATH_ENGINE_URL;
    const app = express();
    app.use(express.json());
    const { simulationsRouter, scenariosRouter } = createSimulationRouters(
      buildMockRepo(),
      new SimulationConcurrencyGuard()
    );
    app.use('/api/simulations', simulationsRouter);
    app.use('/api/scenarios', scenariosRouter);

    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    vi.spyOn(adminAuth, 'verifyIdToken').mockImplementation(async (token: string) => {
      if (token === 'admin-token') {
        return { uid: 'uid-admin', email: 'admin@lotus.local' } as never;
      }
      if (token === 'user-token') {
        return { uid: 'uid-user', email: 'user@lotus.local' } as never;
      }
      throw new Error('Invalid token');
    });

    vi.spyOn(dbUsers, 'getOrCreateUser').mockImplementation(async (uid: string) => ({
      id: uid === 'uid-admin' ? 1 : 2,
      uid,
      name: uid === 'uid-admin' ? 'Admin' : 'User',
      email: `${uid}@lotus.local`,
      role: uid === 'uid-admin' ? 'admin' : 'user',
      status: 'active',
      createdAt: new Date(),
      updatedAt: new Date(),
    }) as never);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (originalMathUrl === undefined) {
      delete process.env.MATH_ENGINE_URL;
    } else {
      process.env.MATH_ENGINE_URL = originalMathUrl;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('exige autenticação (401), bloqueia trackMemory para não-admin (403) e rejeita seed inválida (400)', async () => {
    const r401 = await fetch(`${baseUrl}/api/simulations/local/monte-carlo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lotteryCode: 'mega-sena', numSimulations: 100 }),
    });
    expect(r401.status).toBe(401);

    const r403 = await fetch(`${baseUrl}/api/simulations/local/monte-carlo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer user-token',
      },
      body: JSON.stringify({ lotteryCode: 'mega-sena', numSimulations: 100, trackMemory: true }),
    });
    expect(r403.status).toBe(403);

    const r400 = await fetch(`${baseUrl}/api/simulations/local/monte-carlo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer user-token',
      },
      body: JSON.stringify({ lotteryCode: 'mega-sena', numSimulations: 100, seed: '0123' }),
    });
    expect(r400.status).toBe(400);
  });

  it('executa as 3 rotas locais autenticadas com HTTP 200 sem depender de MATH_ENGINE_URL', async () => {
    const mcRes = await fetch(`${baseUrl}/api/simulations/local/monte-carlo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer user-token',
      },
      body: JSON.stringify({
        lotteryCode: 'mega-sena',
        numSimulations: 1000,
        seed: '42',
        chosenCount: 6,
      }),
    });
    expect(mcRes.status).toBe(200);
    const mcJson = await mcRes.json();
    expect(mcJson.execution_source).toBe('nodejs_local_engine');
    expect(mcJson.seedText).toBe('42');

    const cmpRes = await fetch(`${baseUrl}/api/simulations/local/compare`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer user-token',
      },
      body: JSON.stringify({
        lotteryCode: 'mega-sena',
        numSimulations: 500,
        seed: '99',
        independentStreams: true,
        configurations: [
          { name: 'Simples', chosenCount: 6 },
          { name: 'Múltipla', chosenCount: 7 },
        ],
      }),
    });
    expect(cmpRes.status).toBe(200);
    const cmpJson = await cmpRes.json();
    expect(cmpJson.execution_source).toBe('nodejs_local_engine');
    expect(cmpJson.derived_seeds).toHaveLength(2);

    const scnRes = await fetch(`${baseUrl}/api/scenarios/local/compare`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer user-token',
      },
      body: JSON.stringify({
        lotteryCode: 'mega-sena',
        numSimulations: 500,
        seed: '77',
        referenceDate: '2026-01-15',
        configurations: [
          { name: 'Jogo 1', referenceBet: [1, 2, 3, 4, 5, 6] },
          { name: 'Jogo 2', referenceBet: [1, 2, 3, 40, 50, 60] },
        ],
      }),
    });
    expect(scnRes.status).toBe(200);
    const scnJson = await scnRes.json();
    expect(scnJson.execution_source).toBe('nodejs_local_engine');
    expect(scnJson.cost_analysis.cost_available).toBe(true);
    expect(scnJson.cost_analysis.total_all_configurations_cost_cents).toBe(1200);
  });
});

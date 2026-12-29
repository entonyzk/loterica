/**
 * @vitest-environment node
 */
import express from 'express';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LocalCombinationsValidationError,
  analyzeBetSetLocal,
  analyzeConstrainedUniverseLocal,
  analyzeSubsetCoverageLocal,
  compareStrategiesLocal,
  generateControlledBetsLocal,
  validateAndPartitionConstraintsLocal,
} from '../../server/modules/math-bridge/local-combinations.ts';
import { createMathRouter } from '../../server/modules/math-bridge/router.ts';
import type { ModalityRuleRepository } from '../../server/modules/math-bridge/modality-validator.ts';
import { adminAuth } from '../../src/lib/firebase-admin.ts';
import * as dbUsers from '../../src/db/users.ts';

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

function buildMegaRepo(): ModalityRuleRepository {
  return {
    async findLotteryById(id: number) {
      if (id === 1) {
        return { id: 1, code: 'mega-sena', name: 'Mega-Sena', status: 'active' };
      }
      return null;
    },
    async findLotteryByCode(code: string) {
      if (code === 'mega-sena') {
        return { id: 1, code: 'mega-sena', name: 'Mega-Sena', status: 'active' };
      }
      return null;
    },
    async findRuleVersionsByLotteryId() {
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
          prizeTiersConfig: [
            { hits: 6, tierName: 'Sena', tierOrder: 1, isMainPrize: true },
            { hits: 5, tierName: 'Quina', tierOrder: 2, isMainPrize: false },
            { hits: 4, tierName: 'Quadra', tierOrder: 3, isMainPrize: false },
          ],
          officialSource: 'CAIXA',
          isVerified: true,
          isLocked: false,
          validFrom: new Date('2020-01-01T00:00:00.000Z'),
          validTo: null,
        },
      ];
    },
    async findTariffVersionsByLotteryId() {
      return [
        {
          id: 20,
          lotteryTypeId: 1,
          versionNumber: 1,
          simpleBetPriceCents: 600,
          currency: 'BRL',
          validFrom: new Date('2025-07-09T00:00:00.000Z'),
          validTo: null,
          officialSource: 'Portaria Caixa',
          isVerified: true,
        },
      ];
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Etapa 5.9 — Portabilidade do motor de combinações para Node.js', () => {
  it('valida restrições matemáticas (fixos, excluídos, variáveis e conflitos)', () => {
    const part = validateAndPartitionConstraintsLocal({
      universeSize: 10,
      drawnCount: 4,
      chosenCount: 4,
      fixedNumbers: [1, 2],
      excludedNumbers: [9, 10],
    });
    expect(part).toEqual({
      fixed_numbers: [1, 2],
      excluded_numbers: [9, 10],
      explicit_excluded_numbers: [9, 10],
      variable_numbers: [3, 4, 5, 6, 7, 8],
      fixed_count: 2,
      excluded_count: 2,
      variable_count: 6,
      remaining_slots: 2,
    });

    // Conflito fixo/excluído
    expect(() =>
      validateAndPartitionConstraintsLocal({
        universeSize: 10,
        drawnCount: 4,
        chosenCount: 4,
        fixedNumbers: [1, 2],
        excludedNumbers: [2, 3],
      })
    ).toThrow(LocalCombinationsValidationError);

    // Fixos excedendo aposta
    expect(() =>
      validateAndPartitionConstraintsLocal({
        universeSize: 10,
        drawnCount: 4,
        chosenCount: 4,
        fixedNumbers: [1, 2, 3, 4, 5],
        excludedNumbers: [],
      })
    ).toThrow(LocalCombinationsValidationError);

    // Dezenas insuficientes após exclusões
    expect(() =>
      validateAndPartitionConstraintsLocal({
        universeSize: 10,
        drawnCount: 4,
        chosenCount: 4,
        fixedNumbers: [],
        excludedNumbers: [1, 2, 3, 4, 5, 6, 7],
      })
    ).toThrow(LocalCombinationsValidationError);

    // Duplicadas ou fora do universo
    expect(() =>
      validateAndPartitionConstraintsLocal({
        universeSize: 10,
        drawnCount: 4,
        chosenCount: 4,
        fixedNumbers: [1, 1],
        excludedNumbers: [],
      })
    ).toThrow(LocalCombinationsValidationError);
    expect(() =>
      validateAndPartitionConstraintsLocal({
        universeSize: 10,
        drawnCount: 4,
        chosenCount: 4,
        fixedNumbers: [],
        excludedNumbers: [11],
      })
    ).toThrow(LocalCombinationsValidationError);
  });

  it('paridade exata com Python: análise de universo restrito, orçamento e conjunto de apostas', () => {
    const params = {
      lotteryCode: 'mega-sena',
      universeSize: 60,
      drawnCount: 6,
      chosenCount: 7,
      fixedNumbers: [1, 2],
      excludedNumbers: [59, 60],
      desiredGamesCount: 5,
      maxBudgetCents: 15000,
      simpleBetPriceCents: 600,
      bets: [
        [1, 2, 3, 4, 5, 6, 7],
        [1, 2, 3, 4, 5, 6, 8],
        [1, 2, 3, 4, 5, 6, 7], // duplicada
      ],
    };

    const nodeUniverse = analyzeConstrainedUniverseLocal(params);
    const pyUniverse = runPython(
      `
from app.combinations.combinatorics_ops import analyze_constrained_universe
result = analyze_constrained_universe(
    lottery_code=payload["lotteryCode"],
    universe_size=payload["universeSize"],
    drawn_count=payload["drawnCount"],
    chosen_count=payload["chosenCount"],
    fixed_numbers=payload["fixedNumbers"],
    excluded_numbers=payload["excludedNumbers"],
    desired_games_count=payload["desiredGamesCount"],
    max_budget_cents=payload["maxBudgetCents"],
    simple_bet_price_cents=payload["simpleBetPriceCents"],
)
`,
      params
    );

    expect(nodeUniverse.execution_source).toBe('nodejs_local_bigint');
    expect(nodeUniverse.partition).toEqual(pyUniverse.partition);
    expect(nodeUniverse.combinatorics.total_unrestricted_combinations).toBe(
      pyUniverse.combinatorics.total_unrestricted_combinations
    );
    expect(nodeUniverse.combinatorics.restricted_combinations).toBe(
      pyUniverse.combinatorics.restricted_combinations
    );
    expect(nodeUniverse.combinatorics.restricted_share_exact_numerator).toBe(
      pyUniverse.combinatorics.restricted_share_exact_numerator
    );
    expect(nodeUniverse.combinatorics.restricted_share_exact_denominator).toBe(
      pyUniverse.combinatorics.restricted_share_exact_denominator
    );
    expect(nodeUniverse.combinatorics.permutations_k_from_m).toBe(
      pyUniverse.combinatorics.permutations_k_from_m
    );
    expect(nodeUniverse.combinatorics.internal_bet_permutations_m_factorial).toBe(
      pyUniverse.combinatorics.internal_bet_permutations_m_factorial
    );
    expect(nodeUniverse.budget_and_costs).toEqual(pyUniverse.budget_and_costs);

    const nodeSet = analyzeBetSetLocal(params);
    const pySet = runPython(
      `
from app.combinations.combinatorics_ops import analyze_bet_set
result = analyze_bet_set(
    lottery_code=payload["lotteryCode"],
    universe_size=payload["universeSize"],
    drawn_count=payload["drawnCount"],
    chosen_count=payload["chosenCount"],
    bets=payload["bets"],
    fixed_numbers=payload["fixedNumbers"],
    excluded_numbers=payload["excludedNumbers"],
    simple_bet_price_cents=payload["simpleBetPriceCents"],
)
`,
      params
    );

    expect(nodeSet.counts).toEqual(pySet.counts);
    expect(nodeSet.intersections).toEqual(pySet.intersections);
    expect(nodeSet.redundancy.simple_combinations_per_bet).toBe(
      pySet.redundancy.simple_combinations_per_bet
    );
    expect(nodeSet.redundancy.nominal_simple_combinations).toBe(
      pySet.redundancy.nominal_simple_combinations
    );
    expect(nodeSet.redundancy.distinct_simple_combinations).toBe(
      pySet.redundancy.distinct_simple_combinations
    );
    expect(nodeSet.redundancy.redundant_simple_combinations).toBe(
      pySet.redundancy.redundant_simple_combinations
    );
    expect(nodeSet.redundancy.main_prize_exact?.raw_numerator).toBe(
      pySet.redundancy.main_prize_exact.raw_numerator
    );
    expect(nodeSet.redundancy.main_prize_exact?.exact_numerator).toBe(
      pySet.redundancy.main_prize_exact.exact_numerator
    );
    expect(nodeSet.redundancy.main_prize_exact?.exact_denominator).toBe(
      pySet.redundancy.main_prize_exact.exact_denominator
    );
    expect(nodeSet.distribution.used_numbers_count).toBe(pySet.distribution.used_numbers_count);
    expect(nodeSet.distribution.sum_min).toBe(pySet.distribution.sum_min);
    expect(nodeSet.distribution.sum_max).toBe(pySet.distribution.sum_max);
    expect(nodeSet.distribution.sum_avg).toBe(pySet.distribution.sum_avg);
    expect(nodeSet.costs).toEqual(pySet.costs);
  });

  it('paridade exata com Python: cobertura de t-subconjuntos e enumeração exaustiva', () => {
    const covParams = {
      lotteryCode: 'mega-sena',
      universeSize: 12,
      drawnCount: 6,
      chosenCount: 6,
      targetSubsetSize: 3,
      fixedNumbers: [1],
      excludedNumbers: [11, 12],
      bets: [
        [1, 2, 3, 4, 5, 6],
        [1, 2, 3, 7, 8, 9],
        [1, 4, 5, 7, 8, 10],
      ],
    };

    const nodeCov = analyzeSubsetCoverageLocal(covParams);
    const pyCov = runPython(
      `
from app.combinations.coverage import analyze_subset_coverage
result = analyze_subset_coverage(
    lottery_code=payload["lotteryCode"],
    universe_size=payload["universeSize"],
    drawn_count=payload["drawnCount"],
    chosen_count=payload["chosenCount"],
    bets=payload["bets"],
    target_subset_size=payload["targetSubsetSize"],
    fixed_numbers=payload["fixedNumbers"],
    excluded_numbers=payload["excludedNumbers"],
)
`,
      covParams
    );

    expect(nodeCov.pool_numbers).toEqual(pyCov.pool_numbers);
    expect(nodeCov.coverage).toEqual(pyCov.coverage);
    expect(nodeCov.redundancy).toEqual(pyCov.redundancy);
    expect(nodeCov.covered_sample).toEqual(pyCov.covered_sample);
    expect(nodeCov.uncovered_sample).toEqual(pyCov.uncovered_sample);

    // Geração exaustiva idêntica ao itertools.combinations do Python
    const genParams = {
      lotteryCode: 'mega-sena',
      universeSize: 10,
      drawnCount: 4,
      chosenCount: 4,
      fixedNumbers: [1],
      excludedNumbers: [9, 10],
      desiredGamesCount: 50,
      method: 'exhaustive' as const,
      coverageTargetT: 2,
      minEven: 2,
      maxEven: 2,
    };

    const nodeGen = generateControlledBetsLocal(genParams);
    const pyGen = runPython(
      `
from app.combinations.generator import generate_controlled_bets
result = generate_controlled_bets(
    lottery_code=payload["lotteryCode"],
    universe_size=payload["universeSize"],
    drawn_count=payload["drawnCount"],
    chosen_count=payload["chosenCount"],
    fixed_numbers=payload["fixedNumbers"],
    excluded_numbers=payload["excludedNumbers"],
    desired_games_count=payload["desiredGamesCount"],
    method=payload["method"],
    coverage_target_t=payload["coverageTargetT"],
    min_even=payload["minEven"],
    max_even=payload["maxEven"],
)
`,
      genParams
    );

    expect(nodeGen.generated_bets).toEqual(pyGen.generated_bets);
    expect(nodeGen.generation_summary).toEqual(pyGen.generation_summary);
    expect(nodeGen.method_classification.is_exact_solution).toBe(
      pyGen.method_classification.is_exact_solution
    );
    expect(nodeGen.coverage_summary.coverage).toEqual(pyGen.coverage_summary.coverage);
  });

  it('gera combinações sem duplicatas com uniform_sampling, coverage_heuristic e combinatorial_search respeitando filtros e semente', () => {
    for (const method of ['uniform_sampling', 'coverage_heuristic', 'combinatorial_search'] as const) {
      const a = generateControlledBetsLocal({
        lotteryCode: 'mega-sena',
        universeSize: 60,
        drawnCount: 6,
        chosenCount: 6,
        fixedNumbers: [10],
        excludedNumbers: [59, 60],
        desiredGamesCount: 5,
        method,
        coverageTargetT: 2,
        seed: 4242,
        maxBudgetCents: 3000,
        simpleBetPriceCents: 600,
        minEven: 2,
        maxEven: 4,
      });
      const b = generateControlledBetsLocal({
        lotteryCode: 'mega-sena',
        universeSize: 60,
        drawnCount: 6,
        chosenCount: 6,
        fixedNumbers: [10],
        excludedNumbers: [59, 60],
        desiredGamesCount: 5,
        method,
        coverageTargetT: 2,
        seed: 4242,
        maxBudgetCents: 3000,
        simpleBetPriceCents: 600,
        minEven: 2,
        maxEven: 4,
      });

      expect(a.generated_bets).toEqual(b.generated_bets);
      expect(a.generated_bets).toHaveLength(5);
      expect(new Set(a.generated_bets.map((g) => g.join(','))).size).toBe(5);
      for (const bet of a.generated_bets) {
        expect(bet).toContain(10);
        expect(bet).not.toContain(59);
        expect(bet).not.toContain(60);
        const evens = bet.filter((n) => n % 2 === 0).length;
        expect(evens).toBeGreaterThanOrEqual(2);
        expect(evens).toBeLessThanOrEqual(4);
      }
      expect(a.budget_summary.total_cost_cents).toBe('3000');
      expect(a.budget_summary.remaining_budget_cents).toBe('0');
    }
  });

  it('paridade exata com Python no comparador de estratégias explícitas (incluindo universos heterogêneos e união exata)', () => {
    const strategies = [
      {
        name: 'Base Disjunta',
        chosenCount: 6,
        fixedNumbers: [],
        excludedNumbers: [],
        coverageTargetT: 2,
        bets: [
          [1, 2, 3, 4, 5, 6],
          [7, 8, 9, 10, 11, 12],
        ],
      },
      {
        name: 'Alta Sobreposição Pool Reduzido',
        chosenCount: 6,
        fixedNumbers: [1],
        excludedNumbers: [59, 60],
        coverageTargetT: 2,
        bets: [
          [1, 2, 3, 4, 5, 6],
          [1, 2, 3, 4, 5, 7],
        ],
      },
    ];

    const prizeTiers = [
      { hits: 6, tierName: 'Sena', tierOrder: 1, isMainPrize: true },
      { hits: 5, tierName: 'Quina', tierOrder: 2, isMainPrize: false },
      { hits: 4, tierName: 'Quadra', tierOrder: 3, isMainPrize: false },
    ];

    const nodeCmp = compareStrategiesLocal({
      lotteryCode: 'mega-sena',
      universeSize: 60,
      drawnCount: 6,
      minNumbersToChoose: 6,
      maxNumbersToChoose: 20,
      prizeTiers,
      simpleBetPriceCents: 600,
      priceUpdatedAt: '2025-07-09T00:00:00.000Z',
      priceSource: 'CAIXA',
      strategies,
    });

    const pyCmp = runPython(
      `
from app.combinations.combinatorics_ops import compare_strategies
result = compare_strategies(
    lottery_code="mega-sena",
    universe_size=60,
    drawn_count=6,
    min_numbers_to_choose=6,
    max_numbers_to_choose=20,
    prize_tiers=[
        {"hits": 6, "tier_name": "Sena", "tier_order": 1, "is_main_prize": True},
        {"hits": 5, "tier_name": "Quina", "tier_order": 2, "is_main_prize": False},
        {"hits": 4, "tier_name": "Quadra", "tier_order": 3, "is_main_prize": False},
    ],
    simple_bet_price_cents=600,
    price_updated_at="2025-07-09T00:00:00.000Z",
    price_source="CAIXA",
    strategies=[
        {
            "name": s["name"],
            "chosen_count": s["chosenCount"],
            "fixed_numbers": s["fixedNumbers"],
            "excluded_numbers": s["excludedNumbers"],
            "coverage_target_t": s["coverageTargetT"],
            "bets": s["bets"],
        }
        for s in payload["strategies"]
    ],
)
`,
      { strategies }
    );

    expect(nodeCmp.has_heterogeneous_universes).toBe(pyCmp.has_heterogeneous_universes);
    expect(nodeCmp.strategies_count).toBe(pyCmp.strategies_count);
    for (let i = 0; i < 2; i += 1) {
      const n = nodeCmp.strategies[i];
      const p = pyCmp.strategies[i];
      expect(n.coverage).toEqual(p.coverage);
      expect(n.coverage_comparable_with_baseline).toBe(p.coverage_comparable_with_baseline);
      expect(n.delta_vs_baseline).toEqual(p.delta_vs_baseline);
      expect(n.total_cost_cents).toBe(p.total_cost_cents);
      expect(n.intersections).toEqual(p.intersections);
      expect(n.probabilities.exact_any_prize?.raw_numerator).toBe(
        p.probabilities.exact_any_prize.raw_numerator
      );
      expect(n.probabilities.exact_any_prize?.exact_numerator).toBe(
        p.probabilities.exact_any_prize.exact_numerator
      );
      expect(n.probabilities.exact_any_prize?.exact_denominator).toBe(
        p.probabilities.exact_any_prize.exact_denominator
      );
    }
  });

  it('todas as 4 rotas /api/math/local/combinations/* exigem autenticação e funcionam sem MATH_ENGINE_URL', async () => {
    const prevUrl = process.env.MATH_ENGINE_URL;
    const prevToken = process.env.MATH_ENGINE_INTERNAL_TOKEN;
    delete process.env.MATH_ENGINE_URL;
    delete process.env.MATH_ENGINE_INTERNAL_TOKEN;

    const app = express();
    app.use(express.json());
    app.use('/api/math', createMathRouter(buildMegaRepo()));
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const endpoints = [
        ['/api/math/local/combinations/analyze', { lotteryId: 1, lotteryCode: 'mega-sena', chosenCount: 6 }],
        [
          '/api/math/local/combinations/coverage',
          {
            lotteryId: 1,
            lotteryCode: 'mega-sena',
            chosenCount: 6,
            bets: [[1, 2, 3, 4, 5, 6]],
            targetSubsetSize: 2,
          },
        ],
        [
          '/api/math/local/combinations/generate',
          {
            lotteryId: 1,
            lotteryCode: 'mega-sena',
            chosenCount: 6,
            desiredGamesCount: 3,
            method: 'coverage_heuristic',
            seed: 99,
          },
        ],
        [
          '/api/math/local/combinations/compare',
          {
            lotteryId: 1,
            lotteryCode: 'mega-sena',
            strategies: [
              {
                name: 'A',
                chosenCount: 6,
                bets: [[1, 2, 3, 4, 5, 6]],
              },
            ],
          },
        ],
      ] as const;

      // Sem auth -> 401 em todas as 4 rotas
      for (const [ep, body] of endpoints) {
        const res = await fetch(`${baseUrl}${ep}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        expect(res.status, ep).toBe(401);
      }

      vi.spyOn(adminAuth, 'verifyIdToken').mockResolvedValue({
        uid: 'uid-comb-59',
        email: 'comb-59@lotus.test',
        name: 'Auditor Comb',
      } as never);
      vi.spyOn(dbUsers, 'getOrCreateUser').mockResolvedValue({
        id: 30,
        uid: 'uid-comb-59',
        email: 'comb-59@lotus.test',
        name: 'Auditor Comb',
        role: 'user',
        status: 'active',
        createdAt: new Date(),
        updatedAt: new Date(),
      } as never);

      // Com auth e sem MATH_ENGINE_URL -> 200 em todas as 4 rotas
      for (const [ep, body] of endpoints) {
        const res = await fetch(`${baseUrl}${ep}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-jwt',
          },
          body: JSON.stringify(body),
        });
        expect(res.status, ep).toBe(200);
        const json = await res.json();
        expect(json.execution_source, ep).toBe('nodejs_local_bigint');
        expect(json.modalityContext.lotteryCode, ep).toBe('mega-sena');
      }

      // generic-reference rejeitado com 400
      const genericRes = await fetch(`${baseUrl}/api/math/local/combinations/analyze`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid-jwt',
        },
        body: JSON.stringify({ lotteryCode: 'generic-reference', chosenCount: 6 }),
      });
      expect(genericRes.status).toBe(400);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
      if (prevUrl !== undefined) process.env.MATH_ENGINE_URL = prevUrl;
      if (prevToken !== undefined) process.env.MATH_ENGINE_INTERNAL_TOKEN = prevToken;
    }
  });
});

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
  ExactCalculationLimitError,
  LocalExactProbabilityValidationError,
  computeExactMultiBetProbabilities,
} from '../../server/modules/math-bridge/local-exact-probabilities.ts';
import { createMathRouter } from '../../server/modules/math-bridge/router.ts';
import type { ModalityRuleRepository } from '../../server/modules/math-bridge/modality-validator.ts';
import { adminAuth } from '../../src/lib/firebase-admin.ts';
import * as dbUsers from '../../src/db/users.ts';

function buildMockRepo(): ModalityRuleRepository {
  return {
    async findLotteryById() {
      return null;
    },
    async findLotteryByCode() {
      return null;
    },
    async findRuleVersionsByLotteryId() {
      return [];
    },
    async findTariffVersionsByLotteryId() {
      return [];
    },
  };
}

function enumerateBruteForce(
  universeSize: number,
  drawnCount: number,
  bets: readonly (readonly number[])[],
  tierHits: readonly number[]
) {
  const uniqueKeys = new Set<string>();
  const uniqueSets: Array<Set<number>> = [];
  for (const bet of bets) {
    const sorted = [...bet].sort((a, b) => a - b);
    const key = sorted.join(',');
    if (!uniqueKeys.has(key)) {
      uniqueKeys.add(key);
      uniqueSets.push(new Set(sorted));
    }
  }

  const tierSet = new Set(tierHits);
  const atLeastOne = new Map<number, bigint>();
  const bestTier = new Map<number, bigint>();
  for (const h of tierHits) {
    atLeastOne.set(h, 0n);
    bestTier.set(h, 0n);
  }
  let anyPrize = 0n;
  let noPrize = 0n;

  const current: number[] = [];
  const visit = (start: number, remaining: number) => {
    if (remaining === 0) {
      const drawSet = new Set(current);
      const hitList = uniqueSets.map((bs) => {
        let hits = 0;
        for (const n of drawSet) {
          if (bs.has(n)) hits += 1;
        }
        return hits;
      });
      for (const h of tierHits) {
        if (hitList.includes(h)) {
          atLeastOne.set(h, (atLeastOne.get(h) ?? 0n) + 1n);
        }
      }
      const prizes = hitList.filter((h) => tierSet.has(h));
      if (prizes.length > 0) {
        const best = Math.max(...prizes);
        bestTier.set(best, (bestTier.get(best) ?? 0n) + 1n);
        anyPrize += 1n;
      } else {
        noPrize += 1n;
      }
      return;
    }
    for (let x = start; x <= universeSize - remaining + 1; x += 1) {
      current.push(x);
      visit(x + 1, remaining - 1);
      current.pop();
    }
  };
  visit(1, drawnCount);
  return { atLeastOne, bestTier, anyPrize, noPrize };
}

function runPythonExactEngine(params: {
  universeSize: number;
  drawnCount: number;
  bets: number[][];
  tierHitsList: number[];
}) {
  const mathEngineDir = path.resolve(process.cwd(), 'math_engine');
  const script = `
import json, sys
sys.path.insert(0, sys.argv[1])
from app.combinations.mega_virada import compute_exact_multi_bet_tier_probabilities
payload = json.loads(sys.argv[2])
res = compute_exact_multi_bet_tier_probabilities(
    universe_size=payload["universeSize"],
    drawn_count=payload["drawnCount"],
    bets=payload["bets"],
    tier_hits_list=payload["tierHitsList"],
)
print(json.dumps(res))
`;
  const stdout = execFileSync('python3', ['-c', script, mathEngineDir, JSON.stringify(params)], {
    encoding: 'utf8',
    timeout: 15_000,
  });
  return JSON.parse(stdout);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Etapa 5.8 — Motor local de probabilidades exatas (BigInt)', () => {
  it('calcula exatamente Sena, Quina, Quadra, qualquer prêmio e sem prêmio para 1 aposta simples da Mega-Sena', () => {
    const res = computeExactMultiBetProbabilities({
      bets: [[1, 2, 3, 4, 5, 6]],
    });

    expect(res.execution_source).toBe('nodejs_local_bigint');
    expect(res.probabilities.is_exact).toBe(true);
    expect(res.probabilities.total_combinations).toBe('50063860');
    expect(res.probabilities.total_counted_check).toBe('50063860');
    expect(res.probabilities.best_tier_sum_equals_space).toBe(true);

    const byKey = new Map(res.probabilities.at_least_one_bet_by_tier.map((e) => [e.key, e]));
    expect(byKey.get('hits_6')?.raw_numerator).toBe('1');
    expect(byKey.get('hits_6')?.raw_denominator).toBe('50063860');
    expect(byKey.get('hits_6')?.odds_one_in).toBe('50063860');

    expect(byKey.get('hits_5')?.raw_numerator).toBe('324');
    expect(byKey.get('hits_5')?.exact_numerator).toBe('81');
    expect(byKey.get('hits_5')?.exact_denominator).toBe('12515965');

    expect(byKey.get('hits_4')?.raw_numerator).toBe('21465');
    expect(byKey.get('hits_4')?.exact_numerator).toBe('4293');
    expect(byKey.get('hits_4')?.exact_denominator).toBe('10012772');

    expect(res.probabilities.any_prize_union.raw_numerator).toBe('21790');
    expect(res.probabilities.no_prize.raw_numerator).toBe('50042070');

    expect(res.epistemology.classification).toBe('exact_mathematical_probability');
    expect(res.epistemology.is_statistical_estimate).toBe(false);
    expect(res.epistemology.is_simulation).toBe(false);
    expect(res.epistemology.exact_vs_statistical_notice).toMatch(/estimativas estatísticas/i);
    expect(res.epistemology.limitations.join(' ')).toMatch(/históricos nunca tornam/i);
  });

  it('trata jogos idênticos corretamente (A ∪ A = A), sem dupla contagem e detalhando ajuste de duplicatas', () => {
    const res = computeExactMultiBetProbabilities({
      bets: [
        [1, 2, 3, 4, 5, 6],
        [6, 5, 4, 3, 2, 1],
        [1, 2, 3, 4, 5, 6],
      ],
    });

    expect(res.bets_summary.submitted_bets_count).toBe(3);
    expect(res.bets_summary.unique_bets_count).toBe(1);
    expect(res.bets_summary.duplicate_bets_count).toBe(2);
    expect(res.bets_summary.duplicate_groups).toEqual([
      { numbers: [1, 2, 3, 4, 5, 6], submitted_indices: [1, 2, 3], copies: 3 },
    ]);
    expect(res.overlap_matrix.identical_pairs_count).toBe(3);
    expect(res.overlap_matrix.disjoint_pairs_count).toBe(0);

    const byKey = new Map(res.probabilities.at_least_one_bet_by_tier.map((e) => [e.key, e]));
    expect(byKey.get('hits_6')?.raw_numerator).toBe('1');
    expect(byKey.get('hits_6')?.naive_sum_numerator).toBe('3');
    expect(byKey.get('hits_6')?.duplicate_adjustment).toBe('2');
    expect(byKey.get('hits_6')?.distinct_overlap_adjustment).toBe('0');
    expect(byKey.get('hits_6')?.overlap_adjustment).toBe('2');

    expect(byKey.get('hits_5')?.raw_numerator).toBe('324');
    expect(byKey.get('hits_5')?.naive_sum_numerator).toBe('972');
    expect(byKey.get('hits_5')?.duplicate_adjustment).toBe('648');

    expect(byKey.get('hits_4')?.raw_numerator).toBe('21465');
    expect(byKey.get('hits_4')?.naive_sum_numerator).toBe('64395');
    expect(byKey.get('hits_4')?.duplicate_adjustment).toBe('42930');
    expect(res.probabilities.any_prize_union.raw_numerator).toBe('21790');

    // Conjunto misto [A, A, B] (disjuntos A e B) -> equivale a 2 distintos
    const mixed = computeExactMultiBetProbabilities({
      bets: [
        [1, 2, 3, 4, 5, 6],
        [1, 2, 3, 4, 5, 6],
        [7, 8, 9, 10, 11, 12],
      ],
    });
    expect(mixed.bets_summary.submitted_bets_count).toBe(3);
    expect(mixed.bets_summary.unique_bets_count).toBe(2);
    const mixedSena = mixed.probabilities.at_least_one_bet_by_tier[0];
    expect(mixedSena.raw_numerator).toBe('2');
    expect(mixedSena.naive_sum_numerator).toBe('3');
    expect(mixedSena.duplicate_adjustment).toBe('1');
    expect(mixedSena.distinct_overlap_adjustment).toBe('0');
  });

  it('calcula exatamente 5 jogos disjuntos da Mega-Sena (Sena 5/50.063.860 = 1/10.012.772)', () => {
    const res = computeExactMultiBetProbabilities({
      bets: [
        [1, 2, 3, 4, 5, 6],
        [7, 8, 9, 10, 11, 12],
        [13, 14, 15, 16, 17, 18],
        [19, 20, 21, 22, 23, 24],
        [25, 26, 27, 28, 29, 30],
      ],
    });

    expect(res.overlap_matrix.disjoint_pairs_count).toBe(10);
    expect(res.overlap_matrix.partial_overlap_pairs_count).toBe(0);
    expect(res.overlap_matrix.identical_pairs_count).toBe(0);

    const byKey = new Map(res.probabilities.at_least_one_bet_by_tier.map((e) => [e.key, e]));
    expect(byKey.get('hits_6')?.raw_numerator).toBe('5');
    expect(byKey.get('hits_6')?.reduced_fraction).toBe('1 / 10012772');
    expect(byKey.get('hits_6')?.odds_one_in).toBe('10012772');
    expect(byKey.get('hits_6')?.overlap_adjustment).toBe('0');

    expect(byKey.get('hits_5')?.raw_numerator).toBe('1620');
    expect(byKey.get('hits_5')?.overlap_adjustment).toBe('0');
    expect(byKey.get('hits_4')?.raw_numerator).toBe('107325');
    expect(byKey.get('hits_4')?.overlap_adjustment).toBe('0');

    expect(res.probabilities.any_prize_union.raw_numerator).toBe('108950');
    expect(res.probabilities.no_prize.raw_numerator).toBe('49954910');
  });

  it('valida jogos parcialmente sobrepostos contra força bruta exata e evita dupla contagem', () => {
    const smallUniverseBets = [
      [1, 2, 3, 4],
      [1, 2, 5, 6],
      [2, 3, 5, 7],
      [1, 4, 7, 8],
      [1, 2, 3, 4], // idêntico ao primeiro
    ];
    const dp = computeExactMultiBetProbabilities({
      universeSize: 10,
      drawnCount: 4,
      tierHitsList: [4, 3, 2],
      bets: smallUniverseBets,
    });
    const bf = enumerateBruteForce(10, 4, smallUniverseBets, [4, 3, 2]);

    for (const entry of dp.probabilities.at_least_one_bet_by_tier) {
      expect(BigInt(entry.raw_numerator)).toBe(bf.atLeastOne.get(entry.tier_hits!));
    }
    for (const entry of dp.probabilities.best_tier_exclusive) {
      expect(BigInt(entry.raw_numerator)).toBe(bf.bestTier.get(entry.tier_hits!));
    }
    expect(BigInt(dp.probabilities.any_prize_union.raw_numerator)).toBe(bf.anyPrize);
    expect(BigInt(dp.probabilities.no_prize.raw_numerator)).toBe(bf.noPrize);

    // Mega-Sena real: 2 apostas com 5 dezenas em comum compartilham sorteios de Quina e Quadra
    const megaOverlap = computeExactMultiBetProbabilities({
      bets: [
        [1, 2, 3, 4, 5, 6],
        [1, 2, 3, 4, 5, 7],
      ],
    });
    expect(megaOverlap.overlap_matrix.partial_overlap_pairs_count).toBe(1);
    expect(megaOverlap.overlap_matrix.max_overlap).toBe(5);
    const byKey = new Map(megaOverlap.probabilities.at_least_one_bet_by_tier.map((e) => [e.key, e]));
    expect(byKey.get('hits_6')?.raw_numerator).toBe('2');
    expect(BigInt(byKey.get('hits_5')!.distinct_overlap_adjustment)).toBeGreaterThan(0n);
    expect(BigInt(byKey.get('hits_4')!.distinct_overlap_adjustment)).toBeGreaterThan(0n);
    expect(BigInt(megaOverlap.probabilities.any_prize_union.overlap_adjustment)).toBeGreaterThan(0n);
  });

  it('rejeita rigorosamente entradas inválidas e aplica limite de exatidão sem aproximar', () => {
    const invalidCases: unknown[] = [
      null,
      [],
      Array.from({ length: 21 }, () => [1, 2, 3, 4, 5, 6]),
      [[1, 2, 3, 4, 5]],
      [[1, 2, 3, 4, 5, 6, 7]],
      [[1, 2, 3, 4, 5, 5]],
      [[0, 2, 3, 4, 5, 6]],
      [[1, 2, 3, 4, 5, 61]],
      [[1.5, 2, 3, 4, 5, 6]],
      [['1', 2, 3, 4, 5, 6]],
      [[true, 2, 3, 4, 5, 6]],
      'not-an-array',
    ];
    for (const bets of invalidCases) {
      expect(() => computeExactMultiBetProbabilities({ bets })).toThrow(
        LocalExactProbabilityValidationError
      );
    }

    // Mais de 10 apostas distintas -> erro explícito 422 (não aproxima)
    const elevenDistinct = Array.from({ length: 11 }, (_, idx) => [
      1,
      2,
      3,
      4,
      5,
      6 + idx,
    ]);
    expect(() => computeExactMultiBetProbabilities({ bets: elevenDistinct })).toThrow(
      ExactCalculationLimitError
    );

    // Orçamento artificialmente baixo de estados DP -> erro explícito 422
    expect(() =>
      computeExactMultiBetProbabilities({
        bets: [
          [1, 2, 3, 4, 5, 6],
          [7, 8, 9, 10, 11, 12],
          [13, 14, 15, 16, 17, 18],
        ],
        maxDpStates: 5,
      })
    ).toThrow(ExactCalculationLimitError);
  });

  it('paridade exata bit a bit com o motor Python (math_engine/app/combinations/mega_virada.py)', () => {
    const cases = [
      {
        label: '1 aposta simples Mega-Sena',
        universeSize: 60,
        drawnCount: 6,
        tierHitsList: [6, 5, 4],
        bets: [[4, 12, 23, 38, 44, 59]],
      },
      {
        label: '5 apostas disjuntas Mega-Sena',
        universeSize: 60,
        drawnCount: 6,
        tierHitsList: [6, 5, 4],
        bets: [
          [1, 2, 3, 4, 5, 6],
          [7, 8, 9, 10, 11, 12],
          [13, 14, 15, 16, 17, 18],
          [19, 20, 21, 22, 23, 24],
          [25, 26, 27, 28, 29, 30],
        ],
      },
      {
        label: '2 apostas com sobreposição de 5 dezenas',
        universeSize: 60,
        drawnCount: 6,
        tierHitsList: [6, 5, 4],
        bets: [
          [1, 2, 3, 4, 5, 6],
          [1, 2, 3, 4, 5, 7],
        ],
      },
      {
        label: '3 apostas com sobreposições parciais mistas',
        universeSize: 60,
        drawnCount: 6,
        tierHitsList: [6, 5, 4],
        bets: [
          [1, 2, 3, 4, 5, 6],
          [1, 2, 3, 4, 7, 8],
          [1, 2, 7, 9, 10, 11],
        ],
      },
      {
        label: 'Universo reduzido sobreposto (N=10, k=4)',
        universeSize: 10,
        drawnCount: 4,
        tierHitsList: [4, 3, 2],
        bets: [
          [1, 2, 3, 4],
          [1, 2, 5, 6],
          [2, 3, 5, 7],
          [1, 4, 7, 8],
        ],
      },
    ];

    for (const tc of cases) {
      const nodeRes = computeExactMultiBetProbabilities(tc);
      const pyRes = runPythonExactEngine(tc);

      expect(nodeRes.probabilities.total_combinations, tc.label).toBe(pyRes.total_combinations);
      expect(nodeRes.probabilities.total_counted_check, tc.label).toBe(pyRes.total_counted_check);
      expect(nodeRes.probabilities.best_tier_sum_equals_space, tc.label).toBe(
        pyRes.best_tier_sum_equals_space
      );

      for (let i = 0; i < pyRes.at_least_one_bet_by_tier.length; i += 1) {
        const n = nodeRes.probabilities.at_least_one_bet_by_tier[i];
        const p = pyRes.at_least_one_bet_by_tier[i];
        expect(n.raw_numerator, `${tc.label} at_least ${p.key}`).toBe(p.raw_numerator);
        expect(n.raw_denominator, `${tc.label} at_least ${p.key}`).toBe(p.raw_denominator);
        expect(n.exact_numerator, `${tc.label} at_least ${p.key}`).toBe(p.exact_numerator);
        expect(n.exact_denominator, `${tc.label} at_least ${p.key}`).toBe(p.exact_denominator);
        expect(n.reduced_fraction, `${tc.label} at_least ${p.key}`).toBe(p.reduced_fraction);
        expect(n.odds_one_in, `${tc.label} at_least ${p.key}`).toBe(p.odds_one_in);
        expect(n.odds_one_in_decimal, `${tc.label} at_least ${p.key}`).toBe(p.odds_one_in_decimal);
        expect(n.overlap_adjustment, `${tc.label} at_least ${p.key}`).toBe(p.overlap_adjustment);
      }

      for (let i = 0; i < pyRes.best_tier_exclusive.length; i += 1) {
        const n = nodeRes.probabilities.best_tier_exclusive[i];
        const p = pyRes.best_tier_exclusive[i];
        expect(n.raw_numerator, `${tc.label} best ${p.key}`).toBe(p.raw_numerator);
        expect(n.exact_numerator, `${tc.label} best ${p.key}`).toBe(p.exact_numerator);
        expect(n.exact_denominator, `${tc.label} best ${p.key}`).toBe(p.exact_denominator);
        expect(n.odds_one_in, `${tc.label} best ${p.key}`).toBe(p.odds_one_in);
      }

      expect(nodeRes.probabilities.any_prize_union.raw_numerator, tc.label).toBe(
        pyRes.any_prize_union.raw_numerator
      );
      expect(nodeRes.probabilities.any_prize_union.reduced_fraction, tc.label).toBe(
        pyRes.any_prize_union.reduced_fraction
      );
      expect(nodeRes.probabilities.any_prize_union.odds_one_in, tc.label).toBe(
        pyRes.any_prize_union.odds_one_in
      );
      expect(nodeRes.probabilities.no_prize.raw_numerator, tc.label).toBe(
        pyRes.no_prize.raw_numerator
      );
      expect(nodeRes.probabilities.no_prize.exact_numerator, tc.label).toBe(
        pyRes.no_prize.exact_numerator
      );
      expect(nodeRes.probabilities.no_prize.exact_denominator, tc.label).toBe(
        pyRes.no_prize.exact_denominator
      );
    }
  });

  it('endpoint POST /api/math/local/exact-probabilities exige autenticação, valida entradas e funciona sem MATH_ENGINE_URL', async () => {
    const prevUrl = process.env.MATH_ENGINE_URL;
    const prevToken = process.env.MATH_ENGINE_INTERNAL_TOKEN;
    delete process.env.MATH_ENGINE_URL;
    delete process.env.MATH_ENGINE_INTERNAL_TOKEN;

    const app = express();
    app.use(express.json());
    app.use('/api/math', createMathRouter(buildMockRepo()));
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Sem token -> 401
      const unauthRes = await fetch(`${baseUrl}/api/math/local/exact-probabilities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bets: [[1, 2, 3, 4, 5, 6]] }),
      });
      expect(unauthRes.status).toBe(401);

      vi.spyOn(adminAuth, 'verifyIdToken').mockResolvedValue({
        uid: 'uid-exact-58',
        email: 'exact-58@lotus.test',
        name: 'Auditor Exato',
      } as never);
      vi.spyOn(dbUsers, 'getOrCreateUser').mockResolvedValue({
        id: 21,
        uid: 'uid-exact-58',
        email: 'exact-58@lotus.test',
        name: 'Auditor Exato',
        role: 'user',
        status: 'active',
        createdAt: new Date(),
        updatedAt: new Date(),
      } as never);

      // Entradas inválidas -> 400
      for (const badBody of [
        { bets: [] },
        { bets: [[1, 2, 3, 4, 5]] },
        { bets: [[1, 2, 3, 4, 5, 6]], extra: true },
        { bets: [[1, 2, 3, 4, 5, 61]] },
        { bets: [[1, 2, 3, 4, 5, 5]] },
      ]) {
        const badRes = await fetch(`${baseUrl}/api/math/local/exact-probabilities`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-jwt',
          },
          body: JSON.stringify(badBody),
        });
        expect(badRes.status).toBe(400);
      }

      // 200 sem MATH_ENGINE_URL
      const okRes = await fetch(`${baseUrl}/api/math/local/exact-probabilities`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid-jwt',
        },
        body: JSON.stringify({
          bets: [
            [1, 2, 3, 4, 5, 6],
            [1, 2, 3, 4, 5, 6],
            [7, 8, 9, 10, 11, 12],
          ],
        }),
      });
      expect(okRes.status).toBe(200);
      const data = await okRes.json();
      expect(data.execution_source).toBe('nodejs_local_bigint');
      expect(data.bets_summary.submitted_bets_count).toBe(3);
      expect(data.bets_summary.unique_bets_count).toBe(2);
      expect(data.bets_summary.duplicate_bets_count).toBe(1);
      expect(data.probabilities.at_least_one_bet_by_tier[0].raw_numerator).toBe('2');
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
      if (prevUrl !== undefined) process.env.MATH_ENGINE_URL = prevUrl;
      if (prevToken !== undefined) process.env.MATH_ENGINE_INTERNAL_TOKEN = prevToken;
    }
  });
});

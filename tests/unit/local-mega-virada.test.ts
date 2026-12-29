/**
 * @vitest-environment node
 */
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LocalMegaViradaValidationError,
  MEGA_VIRADA_MAX_SEED,
  generateLocalMegaViradaBundle,
  validateLocalMegaViradaSeed,
} from '../../server/modules/math-bridge/local-mega-virada.ts';
import { createMathRouter } from '../../server/modules/math-bridge/router.ts';
import type { ModalityRuleRepository } from '../../server/modules/math-bridge/modality-validator.ts';
import { adminAuth } from '../../src/lib/firebase-admin.ts';
import * as dbUsers from '../../src/db/users.ts';

function buildMockRepo(
  tariffVersions: Array<{
    id: number;
    lotteryTypeId: number;
    versionNumber: number;
    simpleBetPriceCents: number | null;
    currency: string;
    validFrom: Date;
    validTo: Date | null;
    officialSource: string;
    sourceUrl: string | null;
    isVerified: boolean;
    notes: string | null;
  }> = []
): ModalityRuleRepository {
  return {
    async findLotteryById() {
      return null;
    },
    async findLotteryByCode(code: string) {
      if (code === 'mega-sena') {
        return { id: 1, code: 'mega-sena', name: 'Mega-Sena', status: 'active' };
      }
      return null;
    },
    async findRuleVersionsByLotteryId() {
      return [];
    },
    async findTariffVersionsByLotteryId() {
      return tariffVersions;
    },
  };
}

async function withTestServer(repo: ModalityRuleRepository, fn: (baseUrl: string) => Promise<void>) {
  const app = express();
  app.use(express.json());
  app.use('/api/math', createMathRouter(repo));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Etapa 5.7.1 — Motor matemático local da Mega da Virada', () => {
  it('gera 5 jogos de 6 dezenas distintas em [01..60] com 30 dezenas diferentes entre si', () => {
    const res = generateLocalMegaViradaBundle({ seed: 20261231 });

    expect(res.execution_source).toBe('nodejs_local_bigint');
    expect(res.games).toHaveLength(5);

    const allNumbers: number[] = [];
    for (const game of res.games) {
      expect(game).toHaveLength(6);
      for (let i = 0; i < game.length; i += 1) {
        expect(Number.isInteger(game[i])).toBe(true);
        expect(game[i]).toBeGreaterThanOrEqual(1);
        expect(game[i]).toBeLessThanOrEqual(60);
        if (i > 0) expect(game[i]).toBeGreaterThan(game[i - 1]);
      }
      allNumbers.push(...game);
    }

    expect(new Set(allNumbers).size).toBe(30);
    expect(res.audit.distinct_numbers_count).toBe(30);
    expect(res.audit.unused_numbers_count).toBe(30);
    expect(res.audit.duplicate_combinations_count).toBe(0);
    expect(res.audit.used_numbers).toHaveLength(30);
    expect(res.audit.overlap_matrix.disjoint_pairs_count).toBe(10);
    expect(res.audit.overlap_matrix.max_overlap).toBe(0);
    expect(res.audit.overlap_matrix.total_overlapping_positions).toBe(0);
    expect(res.audit.number_frequency.reduce((acc, f) => acc + f.count, 0)).toBe(30);
    expect(res.audit.number_frequency.every((f) => f.count === 0 || f.count === 1)).toBe(true);
  });

  it('garante reprodutibilidade estrita com semente válida e reproduz chamadas automáticas via semente retornada', () => {
    const runA = generateLocalMegaViradaBundle({ seed: 0 });
    const runB = generateLocalMegaViradaBundle({ seed: 0 });
    expect(runA.games).toEqual(runB.games);
    expect(runA.audit.seed).toBe('0');
    expect(runA.audit.seed_auto_generated).toBe(false);

    const runMax = generateLocalMegaViradaBundle({ seed: MEGA_VIRADA_MAX_SEED });
    const runMax2 = generateLocalMegaViradaBundle({ seed: MEGA_VIRADA_MAX_SEED });
    expect(runMax.games).toEqual(runMax2.games);
    expect(runMax.games).not.toEqual(runA.games);

    const autoRun = generateLocalMegaViradaBundle();
    expect(autoRun.audit.seed_auto_generated).toBe(true);
    const replay = generateLocalMegaViradaBundle({ seed: Number(autoRun.audit.seed) });
    expect(replay.games).toEqual(autoRun.games);
  });

  it('valida semente no motor e rejeita valores inválidos', () => {
    const invalidSeeds: unknown[] = [
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      MEGA_VIRADA_MAX_SEED + 1,
      '20261231',
      null,
      true,
      {},
    ];

    for (const badSeed of invalidSeeds) {
      expect(() => validateLocalMegaViradaSeed(badSeed)).toThrow(LocalMegaViradaValidationError);
      expect(() => generateLocalMegaViradaBundle({ seed: badSeed as number })).toThrow(
        LocalMegaViradaValidationError
      );
    }
  });

  it('apresenta aleatoriedade uniforme sem semente informada (teste qui-quadrado em 1.000 execuções)', () => {
    const iterations = 1000;
    const counts = new Array<number>(60).fill(0);
    const seenSeeds = new Set<string>();

    for (let i = 0; i < iterations; i += 1) {
      const res = generateLocalMegaViradaBundle();
      expect(res.audit.seed_auto_generated).toBe(true);
      seenSeeds.add(res.audit.seed);
      const flat = res.games.flat();
      expect(new Set(flat).size).toBe(30);
      for (const n of flat) {
        counts[n - 1] += 1;
      }
    }

    // Probabilidade marginal por dezena = 30/60 = 0.5 -> esperado 500 por dezena
    // Como a seleção é sem reposição (30 de 60), variância marginal = N * p * (1 - p) = 250;
    // sob aderência uniforme com fator de escala (N-1)/(N-k) = 59/30 ≈ 2, usamos banda ampla [0, 140].
    const expected = iterations * 0.5;
    let chiSquare = 0;
    for (const c of counts) {
      chiSquare += ((c - expected) ** 2) / expected;
    }

    expect(seenSeeds.size).toBeGreaterThan(990);
    expect(chiSquare).toBeLessThan(140);
  });

  it('calcula probabilidades exatas (Sena 5/50.063.860, Quina, Quadra) e cobertura exata de pares/trincas', () => {
    const res = generateLocalMegaViradaBundle({ seed: 123456 });

    expect(res.probabilities.total_combinations).toBe('50063860');
    expect(res.probabilities.total_counted_check).toBe('50063860');
    expect(res.probabilities.best_tier_sum_equals_space).toBe(true);

    const sena = res.probabilities.at_least_one_bet_by_tier.find((e) => e.tier_hits === 6)!;
    const quina = res.probabilities.at_least_one_bet_by_tier.find((e) => e.tier_hits === 5)!;
    const quadra = res.probabilities.at_least_one_bet_by_tier.find((e) => e.tier_hits === 4)!;

    expect(sena.raw_numerator).toBe('5');
    expect(sena.raw_denominator).toBe('50063860');
    expect(sena.exact_numerator).toBe('1');
    expect(sena.exact_denominator).toBe('10012772');
    expect(sena.reduced_fraction).toBe('1 / 10012772');
    expect(sena.odds_one_in).toBe('10012772');
    expect(sena.overlap_adjustment).toBe('0');

    expect(quina.raw_numerator).toBe('1620');
    expect(quina.exact_numerator).toBe('81');
    expect(quina.exact_denominator).toBe('2503193');
    expect(quina.overlap_adjustment).toBe('0');

    expect(quadra.raw_numerator).toBe('107325');
    expect(quadra.exact_numerator).toBe('21465');
    expect(quadra.exact_denominator).toBe('10012772');
    expect(quadra.overlap_adjustment).toBe('0');

    expect(res.probabilities.any_prize_union.raw_numerator).toBe('108950');
    expect(res.probabilities.no_prize.raw_numerator).toBe('49954910');

    // Cobertura exata de pares e trincas para 5 jogos disjuntos de 6 dezenas
    expect(res.audit.coverage.pairs.covered_count).toBe('75');
    expect(res.audit.coverage.pairs.total_universe_pairs).toBe('1770');
    expect(res.audit.coverage.pairs.coverage_fraction).toBe('5 / 118');
    expect(res.audit.coverage.pairs.efficiency_vs_max_pct).toBe(100);
    expect(res.audit.coverage.pairs.repeated_appearances).toBe('0');

    expect(res.audit.coverage.triples.covered_count).toBe('100');
    expect(res.audit.coverage.triples.total_universe_triples).toBe('34220');
    expect(res.audit.coverage.triples.coverage_fraction).toBe('5 / 1711');
    expect(res.audit.coverage.triples.efficiency_vs_max_pct).toBe(100);
    expect(res.audit.coverage.triples.repeated_appearances).toBe('0');

    // Não afirma aumento de probabilidade individual
    expect(res.audit.methodological_limitations.join(' ')).toMatch(
      /NÃO aumenta a probabilidade individual/i
    );
  });

  it('endpoint POST /api/math/local/mega-virada exige autenticação, rejeita semente inválida e funciona sem MATH_ENGINE_URL', async () => {
    const prevUrl = process.env.MATH_ENGINE_URL;
    const prevToken = process.env.MATH_ENGINE_INTERNAL_TOKEN;
    delete process.env.MATH_ENGINE_URL;
    delete process.env.MATH_ENGINE_INTERNAL_TOKEN;

    try {
      const repo = buildMockRepo([
        {
          id: 1,
          lotteryTypeId: 1,
          versionNumber: 1,
          simpleBetPriceCents: 600,
          currency: 'BRL',
          validFrom: new Date('2025-07-09T00:00:00.000Z'),
          validTo: null,
          officialSource: 'Portaria Oficial Caixa',
          sourceUrl: null,
          isVerified: true,
          notes: null,
        },
      ]);

      await withTestServer(repo, async (baseUrl) => {
        // Sem autenticação -> 401
        const unauthRes = await fetch(`${baseUrl}/api/math/local/mega-virada`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ seed: 2026 }),
        });
        expect(unauthRes.status).toBe(401);

        // Autenticação válida
        vi.spyOn(adminAuth, 'verifyIdToken').mockResolvedValue({
          uid: 'uid-local-mv',
          email: 'local-mv@lotus.test',
          name: 'Auditor Local',
        } as never);
        vi.spyOn(dbUsers, 'getOrCreateUser').mockResolvedValue({
          id: 10,
          uid: 'uid-local-mv',
          email: 'local-mv@lotus.test',
          name: 'Auditor Local',
          role: 'user',
          status: 'active',
          createdAt: new Date(),
          updatedAt: new Date(),
        } as never);

        // Semente inválida -> 400
        for (const badBody of [
          { seed: -5 },
          { seed: 3.14 },
          { seed: '2026' },
          { seed: MEGA_VIRADA_MAX_SEED + 1 },
          { seed: 42, extra: true },
        ]) {
          const badRes = await fetch(`${baseUrl}/api/math/local/mega-virada`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer fake-valid-jwt',
            },
            body: JSON.stringify(badBody),
          });
          expect(badRes.status).toBe(400);
        }

        // Chamada válida com MATH_ENGINE_URL ausente -> 200 (motor local)
        const okRes = await fetch(`${baseUrl}/api/math/local/mega-virada`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer fake-valid-jwt',
          },
          body: JSON.stringify({ seed: 20261231 }),
        });
        expect(okRes.status).toBe(200);
        const data = await okRes.json();
        expect(data.execution_source).toBe('nodejs_local_bigint');
        expect(data.games).toHaveLength(5);
        expect(new Set(data.games.flat()).size).toBe(30);
        expect(data.costs.tariff_status).toBe('verified');
        expect(data.costs.total_cost_cents).toBe('3000');
        expect(data.tariffLookupStatus).toBe('verified');
        expect(data.persistenceStatus.saved).toBe(false);
      });
    } finally {
      if (prevUrl !== undefined) process.env.MATH_ENGINE_URL = prevUrl;
      if (prevToken !== undefined) process.env.MATH_ENGINE_INTERNAL_TOKEN = prevToken;
    }
  });
});

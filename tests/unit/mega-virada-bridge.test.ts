/**
 * @vitest-environment node
 */
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  pythonMegaViradaResponseSchema,
  requestPythonMegaViradaGenerate,
  validatePythonMegaViradaIntegrity,
  type PythonMegaViradaResponse,
} from '../../server/modules/math-bridge/combinations-client.ts';
import { MathEngineError } from '../../server/modules/math-bridge/client.ts';
import { createMathRouter } from '../../server/modules/math-bridge/router.ts';
import type { ModalityRuleRepository } from '../../server/modules/math-bridge/modality-validator.ts';

const VALID_TOKEN = 'm'.repeat(64);
const CLOUD_RUN_URL = 'https://lotus-math-engine-test.a.run.app';

const REAL_GAMES: number[][] = [
  [1, 16, 48, 52, 57, 58],
  [4, 13, 34, 41, 46, 60],
  [12, 14, 18, 23, 25, 49],
  [2, 11, 43, 55, 56, 59],
  [5, 17, 29, 30, 44, 54],
];

function buildValidMegaViradaPayload(
  overrides?: Partial<{
    seed: string;
    simpleBetPriceCents: number | null;
    priceUpdatedAt: string | null;
    priceSource: string | null;
  }>
): PythonMegaViradaResponse {
  const used = new Set(REAL_GAMES.flat());
  const counts = new Map<number, number>();
  for (const n of REAL_GAMES.flat()) {
    counts.set(n, (counts.get(n) ?? 0) + 1);
  }
  const price = overrides?.simpleBetPriceCents ?? null;
  const verified = price !== null;

  return {
    module: 'mega_virada_generator',
    lottery_code: 'mega-sena',
    configuration: {
      universe_size: 60,
      universe_min: 1,
      universe_max: 60,
      drawn_count: 6,
      chosen_count: 6,
      games_count: 5,
      total_positions: 30,
      total_combinations: '50063860',
    },
    games: REAL_GAMES.map((g) => [...g]),
    probabilities: {
      total_combinations: '50063860',
      total_counted_check: '50063860',
      calculation_method: 'exact_venn_atom_dp',
      is_exact: true,
      at_least_one_bet_by_tier: [
        {
          key: 'hits_6',
          label: 'Sena (6 acertos)',
          tier_hits: 6,
          raw_numerator: '5',
          raw_denominator: '50063860',
          exact_numerator: '1',
          exact_denominator: '10012772',
          reduced_fraction: '1 / 10012772',
          probability: 5 / 50063860,
          percentage: '0.00000998724%',
          scientific_notation: '9.98724429E-8',
          odds_one_in: '10012772',
          odds_one_in_decimal: '10012772',
          single_bet_raw_numerator: '1',
          naive_sum_numerator: '5',
          overlap_adjustment: '0',
          is_exact: true,
          method: 'exact_venn_atom_dp',
          definition: 'União exata da Sena.',
        },
        {
          key: 'hits_5',
          label: 'Quina (5 acertos)',
          tier_hits: 5,
          raw_numerator: '1620',
          raw_denominator: '50063860',
          exact_numerator: '81',
          exact_denominator: '2503193',
          reduced_fraction: '81 / 2503193',
          probability: 1620 / 50063860,
          percentage: '0.00323587%',
          scientific_notation: '3.23586715E-5',
          odds_one_in: '30904',
          odds_one_in_decimal: '30903.62',
          single_bet_raw_numerator: '324',
          naive_sum_numerator: '1620',
          overlap_adjustment: '0',
          is_exact: true,
          method: 'exact_venn_atom_dp',
          definition: 'União exata da Quina.',
        },
        {
          key: 'hits_4',
          label: 'Quadra (4 acertos)',
          tier_hits: 4,
          raw_numerator: '107325',
          raw_denominator: '50063860',
          exact_numerator: '21465',
          exact_denominator: '10012772',
          reduced_fraction: '21465 / 10012772',
          probability: 107325 / 50063860,
          percentage: '0.214376%',
          scientific_notation: '2.14376199E-3',
          odds_one_in: '466',
          odds_one_in_decimal: '466.47',
          single_bet_raw_numerator: '21465',
          naive_sum_numerator: '107325',
          overlap_adjustment: '0',
          is_exact: true,
          method: 'exact_venn_atom_dp',
          definition: 'União exata da Quadra.',
        },
      ],
      best_tier_exclusive: [
        {
          key: 'best_hits_6',
          label: 'Sena (6 acertos)',
          tier_hits: 6,
          raw_numerator: '5',
          raw_denominator: '50063860',
          exact_numerator: '1',
          exact_denominator: '10012772',
          reduced_fraction: '1 / 10012772',
          probability: 5 / 50063860,
          percentage: '0.00000998724%',
          scientific_notation: '9.98724429E-8',
          odds_one_in: '10012772',
          odds_one_in_decimal: '10012772',
          single_bet_raw_numerator: '1',
          naive_sum_numerator: '5',
          overlap_adjustment: '0',
          is_exact: true,
          method: 'exact_venn_atom_dp',
          definition: 'Melhor faixa Sena.',
        },
        {
          key: 'best_hits_5',
          label: 'Quina (5 acertos)',
          tier_hits: 5,
          raw_numerator: '1620',
          raw_denominator: '50063860',
          exact_numerator: '81',
          exact_denominator: '2503193',
          reduced_fraction: '81 / 2503193',
          probability: 1620 / 50063860,
          percentage: '0.00323587%',
          scientific_notation: '3.23586715E-5',
          odds_one_in: '30904',
          odds_one_in_decimal: '30903.62',
          single_bet_raw_numerator: '324',
          naive_sum_numerator: '1620',
          overlap_adjustment: '0',
          is_exact: true,
          method: 'exact_venn_atom_dp',
          definition: 'Melhor faixa Quina.',
        },
        {
          key: 'best_hits_4',
          label: 'Quadra (4 acertos)',
          tier_hits: 4,
          raw_numerator: '107325',
          raw_denominator: '50063860',
          exact_numerator: '21465',
          exact_denominator: '10012772',
          reduced_fraction: '21465 / 10012772',
          probability: 107325 / 50063860,
          percentage: '0.214376%',
          scientific_notation: '2.14376199E-3',
          odds_one_in: '466',
          odds_one_in_decimal: '466.47',
          single_bet_raw_numerator: '21465',
          naive_sum_numerator: '107325',
          overlap_adjustment: '0',
          is_exact: true,
          method: 'exact_venn_atom_dp',
          definition: 'Melhor faixa Quadra.',
        },
      ],
      any_prize_union: {
        key: 'any_prize',
        label: 'Qualquer prêmio (Quadra, Quina ou Sena)',
        tier_hits: null,
        raw_numerator: '108950',
        raw_denominator: '50063860',
        exact_numerator: '10895',
        exact_denominator: '5006386',
        reduced_fraction: '10895 / 5006386',
        probability: 108950 / 50063860,
        percentage: '0.217622%',
        scientific_notation: '2.17622053E-3',
        odds_one_in: '460',
        odds_one_in_decimal: '459.51',
        single_bet_raw_numerator: '21790',
        naive_sum_numerator: '108950',
        overlap_adjustment: '0',
        is_exact: true,
        method: 'exact_venn_atom_dp',
        definition: 'Qualquer faixa premiada.',
      },
      no_prize: {
        raw_numerator: '49954910',
        raw_denominator: '50063860',
        exact_numerator: '4995491',
        exact_denominator: '5006386',
        probability: 49954910 / 50063860,
        percentage: '99.7824%',
      },
      best_tier_sum_equals_space: true,
    },
    costs: {
      tariff_status: verified ? 'verified' : 'unavailable',
      simple_bet_price_cents: verified ? price : null,
      unit_bet_cost_cents: verified ? String(price) : null,
      games_count: 5,
      total_cost_cents: verified ? String(price * 5) : null,
      price_updated_at: verified ? (overrides?.priceUpdatedAt ?? '2025-07-09T00:00:00.000Z') : null,
      price_source: verified ? (overrides?.priceSource ?? 'Fonte oficial teste') : null,
      tariff_notice: verified
        ? null
        : 'Tarifa oficial verificada não disponível no catálogo atual do servidor.',
    },
    audit: {
      seed: overrides?.seed ?? '20261231',
      seed_auto_generated: false,
      generation_method: 'combinatorial_search',
      generation_method_label: 'Busca Combinatória Otimizada com Refinamento Local',
      engine_version: '0.5.0',
      generated_at_utc: '2026-12-25T20:00:00.000Z',
      distinct_numbers_count: used.size,
      unused_numbers_count: 60 - used.size,
      duplicate_combinations_count: 0,
      number_frequency: Array.from({ length: 60 }, (_, idx) => {
        const number = idx + 1;
        const count = counts.get(number) ?? 0;
        return { number, count, pct_of_bets: count * 20 };
      }),
      overlap_matrix: {
        matrix: [
          [6, 0, 0, 0, 0],
          [0, 6, 0, 0, 0],
          [0, 0, 6, 0, 0],
          [0, 0, 0, 6, 0],
          [0, 0, 0, 0, 6],
        ],
        pair_count: 10,
        min_overlap: 0,
        max_overlap: 0,
        avg_overlap: 0,
        disjoint_pairs_count: 10,
        total_overlapping_positions: 0,
      },
      coverage: {
        pairs: {
          covered_count: '75',
          total_universe_pairs: '1770',
          max_possible_for_5_bets: '75',
          efficiency_vs_max_pct: 100,
          universe_coverage_percentage: 4.237288,
          coverage_fraction: '5 / 118',
          repeated_appearances: '0',
          is_full_coverage_proven: false,
        },
        triples: {
          covered_count: '100',
          total_universe_triples: '34220',
          max_possible_for_5_bets: '100',
          efficiency_vs_max_pct: 100,
          universe_coverage_percentage: 0.292227,
          coverage_fraction: '5 / 1711',
          repeated_appearances: '0',
          is_full_coverage_proven: false,
        },
        coverage_vs_guarantee_notice: 'Cobertura não equivale a garantia de premiação.',
      },
      descriptive_distributions: {
        parity: { total_even: 15, total_odd: 15, ratio_even_pct: 50 },
        sums: { min: 131, max: 222, avg: 185.4, per_bet: [222, 198, 141, 216, 179] },
        ranges_thirds: [
          { label: '01–20', count: 10, pct_of_positions: 33.33 },
          { label: '21–40', count: 5, pct_of_positions: 16.67 },
          { label: '41–60', count: 15, pct_of_positions: 50 },
        ],
        ranges_decades: [
          { label: '01–10', count: 4, pct_of_positions: 13.33 },
          { label: '11–20', count: 6, pct_of_positions: 20 },
          { label: '21–30', count: 4, pct_of_positions: 13.33 },
          { label: '31–40', count: 1, pct_of_positions: 3.33 },
          { label: '41–50', count: 6, pct_of_positions: 20 },
          { label: '51–60', count: 9, pct_of_positions: 30 },
        ],
        per_bet: REAL_GAMES.map((numbers, idx) => {
          const even = numbers.filter((n) => n % 2 === 0).length;
          return {
            game_index: idx + 1,
            numbers: [...numbers],
            even_count: even,
            odd_count: 6 - even,
            sum: numbers.reduce((a, b) => a + b, 0),
            min_number: numbers[0],
            max_number: numbers[5],
            amplitude: numbers[5] - numbers[0],
          };
        }),
        non_predictive_notice: 'Uso exclusivamente descritivo.',
      },
      formulas_used: [{ name: 'Espaço amostral', expression: 'C(60, 6) = 50.063.860' }],
      methodological_limitations: ['Sorteios independentes e equiprováveis.'],
      axiom_notice: 'P(E_t | H_{t-1}) = P(E_t)',
    },
    execution_source: 'python_fastapi_engine',
  };
}

function createMockRepository(tariff: { verified: boolean; priceCents: number | null } | null): ModalityRuleRepository {
  return {
    findLotteryById: async () => ({ id: 1, code: 'mega-sena', name: 'Mega-Sena', status: 'active' }),
    findLotteryByCode: async (code) =>
      code === 'mega-sena' ? { id: 1, code: 'mega-sena', name: 'Mega-Sena', status: 'active' } : null,
    findRuleVersionsByLotteryId: async () => [],
    findTariffVersionsByLotteryId: async () =>
      tariff
        ? [
            {
              id: 7,
              lotteryTypeId: 1,
              versionNumber: 3,
              simpleBetPriceCents: tariff.priceCents,
              currency: 'BRL',
              validFrom: new Date('2025-07-09T00:00:00.000Z'),
              validTo: null,
              officialSource: 'Portaria Oficial Caixa Teste',
              isVerified: tariff.verified,
            },
          ]
        : [],
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Mega da Virada 2026 — Bridge & Integridade Matemática Node.js', () => {
  it('valida resposta íntegra do motor Python sem tarifa (unavailable) e com tarifa verificada', () => {
    const unavailable = buildValidMegaViradaPayload({ simpleBetPriceCents: null });
    expect(pythonMegaViradaResponseSchema.safeParse(unavailable).success).toBe(true);
    expect(() =>
      validatePythonMegaViradaIntegrity({ simpleBetPriceCents: null, expectedSeed: 20261231 }, unavailable)
    ).not.toThrow();

    const verified = buildValidMegaViradaPayload({ simpleBetPriceCents: 600 });
    expect(() =>
      validatePythonMegaViradaIntegrity({ simpleBetPriceCents: 600, expectedSeed: 20261231 }, verified)
    ).not.toThrow();
  });

  it('rejeita resposta adulterada (jogos duplicados, Sena incorreta, matriz incorreta ou preço forjado)', () => {
    const dup = buildValidMegaViradaPayload();
    dup.games[1] = [...dup.games[0]];
    expect(() => validatePythonMegaViradaIntegrity({ simpleBetPriceCents: null }, dup)).toThrow(MathEngineError);

    const badSena = buildValidMegaViradaPayload();
    badSena.probabilities.at_least_one_bet_by_tier[0].raw_numerator = '6';
    expect(() => validatePythonMegaViradaIntegrity({ simpleBetPriceCents: null }, badSena)).toThrow(MathEngineError);

    const badMatrix = buildValidMegaViradaPayload();
    badMatrix.audit.overlap_matrix.matrix[0][1] = 2;
    expect(() => validatePythonMegaViradaIntegrity({ simpleBetPriceCents: null }, badMatrix)).toThrow(MathEngineError);

    const forgedPrice = buildValidMegaViradaPayload({ simpleBetPriceCents: 600 });
    expect(() => validatePythonMegaViradaIntegrity({ simpleBetPriceCents: null }, forgedPrice)).toThrow(MathEngineError);
  });

  it('envia X-Lotus-Service-Token para /v1/combinations/mega-virada e propaga 503 sem fallback local', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MATH_ENGINE_URL', CLOUD_RUN_URL);
    vi.stubEnv('MATH_ENGINE_INTERNAL_TOKEN', VALID_TOKEN);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(buildValidMegaViradaPayload()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const res = await requestPythonMegaViradaGenerate({
      seed: 20261231,
      simpleBetPriceCents: null,
      priceUpdatedAt: null,
      priceSource: null,
    });
    expect(res.execution_source).toBe('python_fastapi_engine');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe(`${CLOUD_RUN_URL}/v1/combinations/mega-virada`);
    const headers = init?.headers as Record<string, string>;
    expect(headers['X-Lotus-Service-Token']).toBe(VALID_TOKEN);

    fetchSpy.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(
      requestPythonMegaViradaGenerate({
        seed: 20261231,
        simpleBetPriceCents: null,
        priceUpdatedAt: null,
        priceSource: null,
      })
    ).rejects.toMatchObject({ statusCode: 503, code: 'MATH_ENGINE_UNAVAILABLE' });
  });

  it('rota POST /api/math/python/mega-virada exige autenticação (401 sem token)', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/math', createMathRouter(createMockRepository(null)));
    const srv = http.createServer(app);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const address = srv.address() as AddressInfo;
    try {
      const res = await fetch(`http://127.0.0.1:${address.port}/api/math/python/mega-virada`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seed: 20261231 }),
      });
      expect(res.status).toBe(401);
    } finally {
      await new Promise<void>((resolve, reject) => srv.close((err) => (err ? reject(err) : resolve())));
    }
  });
});

/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const authState = vi.hoisted(() => ({
  authenticated: true,
  authFetch: vi.fn<typeof fetch>(),
}));

vi.mock('../../src/modules/auth/AuthContext', () => ({
  AuthProvider: ({ children }: { children: unknown }) => children,
  useAuth: () => ({
    firebaseUser: authState.authenticated ? { uid: 'uid-mv', email: 'mv@lotus.local' } : null,
    profile: authState.authenticated
      ? {
          id: 99,
          uid: 'uid-mv',
          name: 'Auditor Teste',
          email: 'mv@lotus.local',
          role: 'user',
          status: 'active',
          createdAt: '2025-01-01T00:00:00.000Z',
          updatedAt: '2025-01-01T00:00:00.000Z',
        }
      : null,
    activity: null,
    idToken: authState.authenticated ? 'jwt-test' : null,
    loading: false,
    authError: null,
    signInWithGoogle: async () => undefined,
    logout: async () => undefined,
    refreshProfile: async () => undefined,
    getFreshIdToken: async () => (authState.authenticated ? 'jwt-test' : null),
    authFetch: authState.authFetch,
  }),
}));

import { MegaViradaView, type MegaViradaApiResponse } from '../../src/modules/mega-virada/MegaViradaView';
import { getPathForNavSection, parseNavSectionFromPath } from '../../src/modules/ui/navigation';

const GAMES = [
  [1, 16, 48, 52, 57, 58],
  [4, 13, 34, 41, 46, 60],
  [12, 14, 18, 23, 25, 49],
  [2, 11, 43, 55, 56, 59],
  [5, 17, 29, 30, 44, 54],
];

function buildUiPayload(tariffVerified = false): MegaViradaApiResponse {
  const counts = new Map<number, number>();
  for (const n of GAMES.flat()) counts.set(n, (counts.get(n) ?? 0) + 1);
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
    games: GAMES,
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
    costs: tariffVerified
      ? {
          tariff_status: 'verified',
          simple_bet_price_cents: 600,
          unit_bet_cost_cents: '600',
          games_count: 5,
          total_cost_cents: '3000',
          price_updated_at: '2025-07-09T00:00:00.000Z',
          price_source: 'Portaria Oficial Caixa',
          tariff_notice: null,
        }
      : {
          tariff_status: 'unavailable',
          simple_bet_price_cents: null,
          unit_bet_cost_cents: null,
          games_count: 5,
          total_cost_cents: null,
          price_updated_at: null,
          price_source: null,
          tariff_notice: 'Tarifa oficial verificada não disponível.',
        },
    audit: {
      seed: '20261231',
      seed_auto_generated: false,
      generation_method: 'combinatorial_search',
      generation_method_label: 'Busca Combinatória',
      engine_version: '0.5.0',
      generated_at_utc: '2026-12-25T20:00:00.000Z',
      distinct_numbers_count: 30,
      unused_numbers_count: 30,
      duplicate_combinations_count: 0,
      used_numbers: GAMES.flat().sort((a, b) => a - b),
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
        sums: { min: 141, max: 222, avg: 185.4, per_bet: [222, 198, 141, 216, 179] },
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
        per_bet: GAMES.map((numbers, idx) => {
          const even = numbers.filter((n) => n % 2 === 0).length;
          return {
            game_index: idx + 1,
            numbers,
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
      methodological_limitations: ['Sorteios independentes.'],
      axiom_notice: 'P(E_t | H_{t-1}) = P(E_t)',
    },
    execution_source: 'nodejs_local_bigint',
    persistenceStatus: {
      saved: false,
      reason: 'Persistência dedicada pendente.',
    },
  };
}

beforeEach(() => {
  authState.authenticated = true;
  authState.authFetch.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Mega da Virada 2026 — UI & Navegação', () => {
  it('mapeia a rota /mega-da-virada corretamente no helper de navegação', () => {
    expect(getPathForNavSection('mega-virada')).toBe('/mega-da-virada');
    expect(parseNavSectionFromPath('/mega-da-virada')).toBe('mega-virada');
  });

  it('exibe gate de autenticação quando usuário não está logado', () => {
    authState.authenticated = false;
    render(<MegaViradaView />);
    expect(screen.getByRole('button', { name: /entrar para utilizar o gerador/i })).toBeInTheDocument();
  });

  it('gera 5 apostas via authFetch, exibe probabilidades exatas, tarifa indisponível e aviso de persistência', async () => {
    authState.authFetch.mockResolvedValueOnce(
      new Response(JSON.stringify(buildUiPayload(false)), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    render(<MegaViradaView />);
    fireEvent.change(screen.getByLabelText(/semente opcional/i), { target: { value: '20261231' } });
    fireEvent.click(screen.getByRole('button', { name: /gerar 5 jogos/i }));

    await waitFor(() => {
      expect(screen.getByText('Jogo 01')).toBeInTheDocument();
      expect(screen.getByText('Jogo 05')).toBeInTheDocument();
    });

    expect(authState.authFetch).toHaveBeenCalledWith(
      '/api/math/local/mega-virada',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ seed: 20261231 }),
      })
    );
    expect(screen.getByText(/Dezenas Utilizadas \(30 distintas/i)).toBeInTheDocument();
    expect(screen.getAllByText(/1 em 10\.012\.772/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/1 em 30\.904/)).toBeInTheDocument();
    expect(screen.getByText(/Tarifa oficial indisponível/i)).toBeInTheDocument();
    expect(screen.getByText(/nodejs_local_bigint/)).toBeInTheDocument();
    expect(screen.getByText(/Persistência dedicada pendente/i)).toBeInTheDocument();
  });

  it('exibe custo total quando a tarifa oficial verificada está disponível', async () => {
    authState.authFetch.mockResolvedValueOnce(
      new Response(JSON.stringify(buildUiPayload(true)), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    render(<MegaViradaView />);
    fireEvent.click(screen.getByRole('button', { name: /gerar 5 jogos/i }));

    await waitFor(() => {
      expect(screen.getByText('R$ 30,00')).toBeInTheDocument();
    });
    expect(screen.getByText(/Portaria Oficial Caixa/)).toBeInTheDocument();
  });

  it('exibe erro estruturado HTTP 500 sem gerar jogos no navegador quando o backend local falha', async () => {
    authState.authFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: 'LOCAL_MEGA_VIRADA_ERROR',
          message: 'Erro interno ao executar o gerador matemático local.',
        }),
        { status: 500, headers: { 'Content-Type': 'application/json' } }
      )
    );

    render(<MegaViradaView />);
    fireEvent.click(screen.getByRole('button', { name: /gerar 5 jogos/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/HTTP 500/);
      expect(screen.getByRole('alert')).toHaveTextContent(/Nenhuma combinação foi gerada no navegador/i);
    });
    expect(screen.queryByText('Jogo 01')).not.toBeInTheDocument();
  });
});

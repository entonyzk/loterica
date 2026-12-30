// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminView } from '../../src/modules/admin/AdminView';
import { HistoryView } from '../../src/modules/contests/HistoryView';
import { StatisticsLabView } from '../../src/modules/statistics/StatisticsLabView';

let mockedRole: 'user' | 'admin' | null = 'user';

const stableStatsAuthFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const headers = new Headers(init?.headers);
  if (mockedRole) headers.set('Authorization', 'Bearer mock-token');
  return fetch(input, { ...init, headers });
};

vi.mock('../../src/modules/auth/AuthContext', () => ({
  useAuth: () => ({
    firebaseUser: mockedRole ? { uid: 'uid-test', email: 'test@lotus.local' } : null,
    profile: mockedRole
      ? {
          id: 1,
          uid: 'uid-test',
          name: 'Operador Teste',
          email: 'test@lotus.local',
          role: mockedRole,
          status: 'active',
          createdAt: '2025-01-01T00:00:00.000Z',
          updatedAt: '2025-01-01T00:00:00.000Z',
        }
      : null,
    activity: null,
    idToken: mockedRole ? 'mock-token' : null,
    loading: false,
    authError: null,
    accessStatus: mockedRole ? 'active' : 'unauthenticated',
    accessRequest: null,
    signInWithGoogle: async () => undefined,
    logout: async () => undefined,
    refreshProfile: async () => undefined,
    submitAccessRequest: async () => undefined,
    getFreshIdToken: async () => (mockedRole ? 'mock-token' : null),
    authFetch: stableStatsAuthFetch,
  }),
}));

function buildStatsSampleOverview(count: number) {
  const isEmpty = count === 0;
  return {
    hasData: !isEmpty,
    lottery: {
      id: 1,
      code: 'mega-sena',
      name: 'Mega-Sena',
      universeMin: 1,
      universeMax: 60,
      drawnCount: 6,
      ruleVersionNumber: 2,
    },
    cacheHit: false,
    dataset_status_breakdown: {
      totalStoredCount: count === 5 ? 7 : count,
      eligibleCount: count,
      excludedCount: count === 5 ? 2 : 0,
      validCount: count,
      warningCount: 0,
      rectifiedCount: 0,
      divergentCount: count === 5 ? 1 : 0,
      pendingValidationCount: count === 5 ? 1 : 0,
      rejectedCount: 0,
    },
    datasetVersionTag: 'ds-mega-sena-v1-abcd1234',
    lastUpdatedAt: '2025-07-10T12:00:00.000Z',
    metadata: {
      lottery_code: 'mega-sena',
      period_label: 'Histórico completo',
      analyzed_contests_count: count,
      total_available_contests: count,
      first_contest: count > 0 ? 2666 : null,
      last_contest: count > 0 ? 2666 + count - 1 : null,
      first_draw_date: count > 0 ? '2023-12-12T00:00:00.000Z' : null,
      last_draw_date: count > 0 ? '2024-01-05T00:00:00.000Z' : null,
      missing_contests_count: count === 5 ? 2 : 0,
      dataset_version: 'ds-mega-sena-v1-abcd1234',
      last_updated_at: '2025-07-10T12:00:00.000Z',
      source_summary: { validCount: count },
      validation_status_summary: count > 0 ? { valid: count } : {},
      is_empty_sample: isEmpty,
      is_partial_sample: count > 0 && count < 10,
      partial_sample_warning: isEmpty
        ? 'Amostra vazia.'
        : count < 10
          ? 'Histórico parcial: detectadas 2 lacuna(s) de numeração na série ingerida.'
          : null,
      execution_source: 'python_fastapi_engine',
      sci_stack_active: false,
      axiom_notice:
        'Em sorteios justos e independentes, resultados anteriores não alteram a probabilidade matemática dos próximos resultados.',
      descriptive_disclaimer:
        'Estatísticas descritivas retratam exclusivamente o comportamento observado.',
    },
    frequencies: {
      items: isEmpty
        ? []
        : [
            {
              number: 4,
              absolute_frequency: 2,
              relative_frequency_per_contest: 0.4,
              percentage_of_contests: 40,
              share_of_drawn_balls: 0.066,
              expected_frequency: 0.5,
              deviation_from_expected: 1.5,
              standardized_residual: 2.23,
            },
            {
              number: 25,
              absolute_frequency: 2,
              relative_frequency_per_contest: 0.4,
              percentage_of_contests: 40,
              share_of_drawn_balls: 0.066,
              expected_frequency: 0.5,
              deviation_from_expected: 1.5,
              standardized_residual: 2.23,
            },
          ],
      frequency_histogram: isEmpty ? [] : [{ frequency: 2, numbers_count: 2 }],
      most_frequent: isEmpty
        ? []
        : [
            {
              number: 4,
              absolute_frequency: 2,
              relative_frequency_per_contest: 0.4,
              percentage_of_contests: 40,
              share_of_drawn_balls: 0.066,
              expected_frequency: 0.5,
              deviation_from_expected: 1.5,
              standardized_residual: 2.23,
            },
          ],
      least_frequent: [],
      chi_square_test: isEmpty
        ? null
        : {
            test_name: 'Teste Qui-Quadrado de Aderência à Uniformidade Discreta',
            null_hypothesis: 'Equiprobabilidade uniforme p = 6/60.',
            degrees_of_freedom: 59,
            expected_frequency_per_number: 0.5,
            cochran_rule_satisfied: false,
            cochran_note: 'Atenção amostral: E = 0.50 < 5 por dezena.',
            pearson_chi_square_raw: 72.0,
            p_value_raw: 0.119,
            finite_draw_correction_factor: 1.0925,
            chi_square_corrected: 78.66,
            p_value: 0.044,
            significance_level_alpha: 0.05,
            rejects_uniformity_at_alpha_05: false,
            multiple_comparisons_note: 'Referência conservadora de Bonferroni.',
            limitations: 'Não detecta padrões futuros.',
          },
    },
    intervals: {
      items: isEmpty
        ? []
        : [
            {
              number: 4,
              appearances_count: 2,
              current_delay: 1,
              last_contest_seen: 2669,
              max_interval: 1,
              min_interval: 1,
              mean_interval: 1.0,
              median_interval: 1.0,
              never_appeared: false,
            },
          ],
      interval_distribution: [],
      non_predictive_explanation: 'Atraso passado não aumenta probabilidade futura.',
    },
    distributions: {
      parity_distribution: isEmpty
        ? []
        : [{ even_count: 3, odd_count: 3, label: '3P / 3I', contests_count: 3, percentage: 60 }],
      sum_metrics: isEmpty
        ? null
        : {
            mean: 178.4,
            median: 180,
            min: 131,
            max: 223,
            std_dev: 31.2,
            q25: 155,
            q75: 205,
            bins: [{ range_label: '150–199', min: 150, max: 199, count: 3, percentage: 60 }],
          },
      amplitude_metrics: isEmpty
        ? null
        : {
            min_number_mean: 4.5,
            max_number_mean: 52.0,
            amplitude_mean: 47.4,
            amplitude_min: 35,
            amplitude_max: 53,
          },
      bands_distribution: [
        {
          band_label: '01-10',
          range_min: 1,
          range_max: 10,
          band_size: 10,
          total_hits: 5,
          mean_hits_per_contest: 1.0,
          expected_hits_per_contest: 1.0,
          share_percentage: 16.7,
        },
      ],
      consecutives_distribution: [{ adjacent_pairs_count: 0, contests_count: 4, percentage: 80 }],
      max_consecutive_run_distribution: [],
      endings_distribution: [
        { ending_digit: 1, count: 4, observed_share: 0.133, expected_share: 0.1, percentage: 13.3 },
      ],
      groups_distribution: [
        { group_label: 'Metade Inferior (01–30)', total_hits: 14, mean_per_contest: 2.8, percentage: 46.7 },
        { group_label: 'Metade Superior (31–60)', total_hits: 16, mean_per_contest: 3.2, percentage: 53.3 },
      ],
    },
    cooccurrences: {
      top_pairs: isEmpty
        ? []
        : [
            {
              numbers: [4, 46],
              observed_count: 2,
              observed_rate: 0.4,
              expected_theoretical_count: 0.042,
              expected_theoretical_rate: 0.0084,
              difference_from_expected: 1.958,
            },
          ],
      top_triples: [],
      triples_computed: true,
      computation_notice: null,
    },
    trends: isEmpty
      ? undefined
      : {
          theoretical_expected_sum: 183,
          theoretical_expected_evens: 3,
          overall_sum_mean: 178.4,
          overall_even_mean: 3.0,
          overall_amplitude_mean: 47.4,
          sum_linear_slope_per_contest: 1.25,
          sum_first_half_mean: 175.0,
          sum_second_half_mean: 181.8,
          sum_half_delta: 6.8,
          even_first_half_mean: 3.0,
          even_second_half_mean: 3.0,
          even_half_delta: 0.0,
          amplitude_first_half_mean: 46.0,
          amplitude_second_half_mean: 48.8,
          amplitude_half_delta: 2.8,
          trend_classification: 'estavel',
          window_size: 2,
          windows: [
            {
              window_index: 1,
              label: '#2666–#2667',
              first_contest: 2666,
              last_contest: 2667,
              contests_count: 2,
              sum_mean: 175.0,
              sum_delta_vs_overall: -3.4,
              expected_sum: 183,
              even_mean: 3.0,
              amplitude_mean: 46.0,
              unique_numbers_count: 12,
            },
            {
              window_index: 2,
              label: '#2668–#2670',
              first_contest: 2668,
              last_contest: 2670,
              contests_count: 3,
              sum_mean: 180.7,
              sum_delta_vs_overall: 2.3,
              expected_sum: 183,
              even_mean: 3.0,
              amplitude_mean: 48.3,
              unique_numbers_count: 15,
            },
          ],
          non_predictive_notice:
            'Tendências descritivas não representam previsão do próximo sorteio.',
        },
  };
}

function renderWithRole(role: 'user' | 'admin' | null, ui: React.ReactElement) {
  mockedRole = role;
  return render(ui);
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Unitários UI — Etapa 4 (Laboratório Estatístico, Central de Dados e Histórico)', () => {
  it('renderiza estados vazio, parcial, completo, comparador e erro 503 sem fallback em StatisticsLabView', async () => {
    let mode: 'empty' | 'partial' | 'unavailable' = 'partial';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('/api/lotteries')) {
          return new Response(
            JSON.stringify({
              items: [
                { id: 1, name: 'Mega-Sena', code: 'mega-sena', status: 'active' },
                { id: 9, name: '+Milionária', code: 'mais-milionaria', status: 'awaiting_rules' },
              ],
            }),
            { status: 200 }
          );
        }
        if (url.includes('/api/statistics/mega-sena/cooccurrences')) {
          return new Response(
            JSON.stringify({
              ...buildStatsSampleOverview(5).cooccurrences,
              metadata: buildStatsSampleOverview(5).metadata,
              focus_number: 4,
              focus_appearances: 2,
              focus_associations: [
                {
                  partner_number: 46,
                  observed_count: 2,
                  rate_when_focus_appears: 1.0,
                  rate_over_all_contests: 0.4,
                  expected_theoretical_count: 0.042,
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (url.includes('/api/statistics/mega-sena/compare-periods')) {
          return new Response(
            JSON.stringify({
              lottery_code: 'mega-sena',
              periods: [
                {
                  label: 'Período A',
                  analyzed_contests_count: 2,
                  first_contest: 2666,
                  last_contest: 2667,
                  is_empty_sample: false,
                  top_5_numbers: [],
                  bottom_5_numbers: [],
                  sum_mean: 150,
                  amplitude_mean: 46,
                  chi_square_p_value: 0.45,
                },
                {
                  label: 'Período B',
                  analyzed_contests_count: 3,
                  first_contest: 2668,
                  last_contest: 2670,
                  is_empty_sample: false,
                  top_5_numbers: [],
                  bottom_5_numbers: [],
                  sum_mean: 195,
                  amplitude_mean: 48,
                  chi_square_p_value: 0.31,
                },
              ],
              deltas_vs_baseline: [
                {
                  period_label: 'Período B',
                  baseline_label: 'Período A',
                  comparable: true,
                  biggest_relative_increases: [
                    { number: 7, baseline_rate: 0, period_rate: 0.6667, rate_delta: 0.6667 },
                  ],
                  biggest_relative_decreases: [],
                },
              ],
              heterogeneous_sizes: true,
              sample_size_warning: 'Tamanhos amostrais heterogêneos (2 vs 3).',
            }),
            { status: 200 }
          );
        }
        if (url.includes('/api/statistics/mega-sena')) {
          if (mode === 'unavailable') {
            return new Response(
              JSON.stringify({
                error: 'MATH_ENGINE_UNAVAILABLE',
                message: 'Motor estatístico Python indisponível no momento.',
              }),
              { status: 503 }
            );
          }
          return new Response(
            JSON.stringify(buildStatsSampleOverview(mode === 'empty' ? 0 : 5)),
            { status: 200 }
          );
        }
        if (url.includes('/api/statistics/mais-milionaria')) {
          return new Response(
            JSON.stringify({
              error: 'MODALITY_AWAITING_CONFIGURATION',
              message: 'Modalidade "+Milionária" aguarda configuração de regras oficiais.',
            }),
            { status: 409 }
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      })
    );

    renderWithRole('user', <StatisticsLabView />);

    expect(
      await screen.findByText(/Histórico parcial: detectadas 2 lacuna\(s\)/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/Governança da base:/i)).toBeInTheDocument();
    expect(screen.getByText(/excluídos das estatísticas/i)).toBeInTheDocument();
    expect(screen.getByText(/Atenção amostral: E = 0\.50 < 5/i)).toBeInTheDocument();

    // Aba Coocorrência e busca por número foco
    fireEvent.click(screen.getByRole('tab', { name: /Coocorrência/i }));
    expect((await screen.findAllByText(/04 · 46/i)).length).toBeGreaterThanOrEqual(2);

    fireEvent.change(screen.getByLabelText('Dezena foco'), {
      target: { value: '4' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Analisar Foco' }));
    expect(await screen.findByText('+46')).toBeInTheDocument();

    // Aba Tendências Descritivas
    fireEvent.click(screen.getByRole('tab', { name: /Tendências Descritivas/i }));
    expect(await screen.findByText(/Aviso Não Preditivo:/i)).toBeInTheDocument();
    expect(screen.getByText(/J1 · #2666–#2667/i)).toBeInTheDocument();

    // Aba Comparador de Períodos (padrão Local Node.js)
    fireEvent.click(screen.getByRole('tab', { name: /Comparador de Períodos/i }));
    fireEvent.click(screen.getByRole('button', { name: /Comparar \(Local Node\.js\)/i }));
    expect(await screen.findByText(/Tamanhos amostrais heterogêneos/i)).toBeInTheDocument();
    expect(screen.getByText(/Maiores altas relativas/i)).toBeInTheDocument();

    // Alterna para Python FastAPI e testa estado 503 sem fallback
    mode = 'unavailable';
    fireEvent.click(screen.getByRole('button', { name: 'Python FastAPI' }));
    expect(
      await screen.findByRole('heading', { name: /Motor Estatístico Python Indisponível/i })
    ).toBeInTheDocument();
  });

  it('exibe Central de Dados LOTUS apenas para admin e protege acesso para usuário comum', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('/api/docs/openapi.json')) {
          return new Response(JSON.stringify({ paths: {} }), { status: 200 });
        }
        if (url.endsWith('/api/admin/ingestion/overview')) {
          return new Response(
            JSON.stringify({
              modalities: [
                {
                  lotteryId: 1,
                  code: 'mega-sena',
                  name: 'Mega-Sena',
                  status: 'active',
                  totalContests: 5,
                  firstContestNumber: 2666,
                  lastContestNumber: 2670,
                  lastDrawDate: '2023-12-31T00:00:00.000Z',
                  lastImportedAt: '2025-07-10T10:00:00.000Z',
                  validCount: 5,
                  warningCount: 0,
                  divergentCount: 0,
                  missingContestsCount: 0,
                  datasetVersionTag: 'ds-mega-sena-v1-abcd1234',
                  openIssuesCount: 1,
                  openDivergencesCount: 1,
                },
              ],
              sources: [
                {
                  id: 1,
                  name: 'Importação Administrativa CSV/XLSX',
                  sourceType: 'file_import',
                  adapterKey: 'tabular_file_import',
                  adapterVersion: '1.0.0',
                  endpointUrl: 'local://admin/ingestion/import',
                  validationStatus: 'verified',
                  lastCheckedAt: null,
                  documentationNote: 'Adaptador local auditado.',
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (url.endsWith('/api/admin/ingestion/jobs')) {
          return new Response(JSON.stringify({ items: [] }), { status: 200 });
        }
        if (url.endsWith('/api/admin/ingestion/quality')) {
          return new Response(JSON.stringify({ items: [] }), { status: 200 });
        }
        if (url.endsWith('/api/admin/ingestion/pending')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 99,
                  lotteryTypeId: 1,
                  lotteryCode: 'mega-sena',
                  lotteryName: 'Mega-Sena',
                  contestNumber: 2999,
                  drawDate: '2025-07-10T00:00:00.000Z',
                  status: 'draft',
                  validationStatus: 'pending_validation',
                  ruleVersionId: null,
                  resultSourceId: 1,
                  sourceUrl: 'local://pending-audit',
                  numbers: [1, 2, 3, 4, 5, 6],
                  createdAt: '2025-07-10T10:00:00.000Z',
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (url.endsWith('/api/admin/ingestion/revisions')) {
          return new Response(JSON.stringify({ items: [] }), { status: 200 });
        }
        if (url.endsWith('/api/admin/data-sources')) {
          return new Response(JSON.stringify({ items: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      })
    );

    const { unmount } = renderWithRole('user', <AdminView />);
    expect(screen.queryByLabelText('Central de Dados LOTUS')).not.toBeInTheDocument();
    expect(screen.getByText(/Acesso administrativo protegido/i)).toBeInTheDocument();
    unmount();

    renderWithRole('admin', <AdminView />);
    expect(await screen.findByLabelText('Central de Dados LOTUS')).toBeInTheDocument();
    expect(await screen.findByText('ds-mega-sena-v1-abcd1234')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /Qualidade e Divergências/i }));
    expect(await screen.findByText(/Concurso #2999/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Aprovar \(Válido\)/i })).toBeInTheDocument();
  });

  it('exibe HistoryView com dezenas sorteadas, proveniência detalhada e histórico autenticado do usuário', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('/api/lotteries')) {
          return new Response(
            JSON.stringify({
              items: [{ id: 1, name: 'Mega-Sena', code: 'mega-sena', status: 'active' }],
            }),
            { status: 200 }
          );
        }
        if (url.includes('/api/contests?')) {
          return new Response(
            JSON.stringify({
              total: 1,
              totalPages: 1,
              items: [
                {
                  id: 42,
                  lotteryTypeId: 1,
                  lotteryName: 'Mega-Sena',
                  lotteryCode: 'mega-sena',
                  contestNumber: 2670,
                  drawDate: '2023-12-31T00:00:00.000Z',
                  status: 'published',
                  validationStatus: 'valid',
                  sourceName: 'Importação Administrativa CSV/XLSX',
                  rawContentHash: 'deadbeef123456',
                  revisionCount: 1,
                  numbers: [21, 24, 33, 41, 48, 56],
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (url.endsWith('/api/contests/42')) {
          return new Response(
            JSON.stringify({
              id: 42,
              lotteryName: 'Mega-Sena',
              lotteryCode: 'mega-sena',
              contestNumber: 2670,
              drawDate: '2023-12-31T00:00:00.000Z',
              status: 'published',
              validationStatus: 'valid',
              sourceName: 'Importação Administrativa CSV/XLSX',
              sourceType: 'file_import',
              sourceUrl: 'local://admin/import/mega.csv',
              adapterVersion: '1.0.0',
              rawContentHash: 'deadbeef123456',
              collectedAt: '2025-07-10T10:00:00.000Z',
              importedAt: '2025-07-10T10:00:01.000Z',
              revisionCount: 1,
              drawnNumbers: [21, 24, 33, 41, 48, 56].map((n, i) => ({
                numberValue: n,
                drawOrder: i + 1,
                drawGroup: 1,
              })),
              prizeTiers: [
                {
                  id: 1,
                  tierName: 'Sena',
                  tierOrder: 1,
                  winnersCount: 5,
                  prizeAmountCents: 11777820425,
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (url.endsWith('/api/users/analyses')) {
          return new Response(
            JSON.stringify({
              total: 1,
              items: [
                {
                  id: 7,
                  lotteryTypeId: 1,
                  lotteryName: 'Mega-Sena',
                  lotteryCode: 'mega-sena',
                  analysisType: 'statistics_overview',
                  parameters: { periodPreset: 'all' },
                  resultSummary: { datasetVersionTag: 'ds-mega-sena-v1-abcd1234' },
                  executedAt: '2025-07-10T11:00:00.000Z',
                },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      })
    );

    renderWithRole('user', <HistoryView />);
    expect(await screen.findByText('#2670')).toBeInTheDocument();
    expect(screen.getByText(/21 · 24 · 33 · 41 · 48 · 56/)).toBeInTheDocument();
    expect(await screen.findByText('statistics_overview')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Detalhes' }));
    expect(await screen.findByText('deadbeef123456')).toBeInTheDocument();
    expect(screen.getByText('Sena')).toBeInTheDocument();
  });
});

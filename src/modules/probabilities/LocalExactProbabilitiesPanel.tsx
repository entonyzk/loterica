import React, { useMemo, useState } from 'react';
import { AlertCircle, Calculator, CheckCircle2, Info, ShieldCheck } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';

export interface LocalExactProbabilityEntry {
  key: string;
  label: string;
  tier_hits: number | null;
  raw_numerator: string;
  raw_denominator: string;
  exact_numerator: string;
  exact_denominator: string;
  reduced_fraction: string;
  probability: number;
  percentage: string;
  scientific_notation: string;
  odds_one_in: string | null;
  odds_one_in_decimal: string | null;
  single_bet_raw_numerator: string;
  naive_sum_numerator: string;
  unique_naive_sum_numerator: string;
  duplicate_adjustment: string;
  distinct_overlap_adjustment: string;
  overlap_adjustment: string;
  is_exact: true;
  classification: 'exact_mathematical_probability';
  method: 'exact_venn_atom_dp';
  definition: string;
}

export interface LocalExactMultiBetApiResponse {
  module: 'exact_multi_bet_probabilities';
  lottery_code: string;
  execution_source: 'nodejs_local_bigint';
  engine_version: string;
  configuration: {
    universe_size: number;
    drawn_count: number;
    total_combinations: string;
    tier_hits_list: number[];
    max_submitted_bets: number;
    max_unique_bets_exact_dp: number;
    max_dp_states: number;
  };
  bets_summary: {
    submitted_bets_count: number;
    unique_bets_count: number;
    duplicate_bets_count: number;
    submitted_bets: number[][];
    unique_bets: number[][];
    duplicate_groups: Array<{
      numbers: number[];
      submitted_indices: number[];
      copies: number;
    }>;
  };
  overlap_matrix: {
    matrix: number[][];
    pair_count: number;
    min_overlap: number;
    max_overlap: number;
    avg_overlap: number;
    disjoint_pairs_count: number;
    identical_pairs_count: number;
    partial_overlap_pairs_count: number;
  };
  probabilities: {
    total_combinations: string;
    total_counted_check: string;
    calculation_method: 'exact_venn_atom_dp';
    is_exact: true;
    dp_peak_states: number;
    at_least_one_bet_by_tier: LocalExactProbabilityEntry[];
    best_tier_exclusive: LocalExactProbabilityEntry[];
    any_prize_union: LocalExactProbabilityEntry;
    no_prize: {
      raw_numerator: string;
      raw_denominator: string;
      exact_numerator: string;
      exact_denominator: string;
      reduced_fraction: string;
      probability: number;
      percentage: string;
      odds_one_in: string | null;
      odds_one_in_decimal: string | null;
    };
    best_tier_sum_equals_space: boolean;
  };
  epistemology: {
    classification: 'exact_mathematical_probability';
    is_statistical_estimate: false;
    is_simulation: false;
    exact_vs_statistical_notice: string;
    independence_axiom: string;
    limitations: string[];
    formulas_used: Array<{ name: string; expression: string }>;
  };
}

const PRESET_EXAMPLES = {
  identical: ['01 02 03 04 05 06', '01 02 03 04 05 06'].join('\n'),
  disjoint2: ['01 02 03 04 05 06', '07 08 09 10 11 12'].join('\n'),
  overlapping3: ['01 02 03 04 05 06', '01 02 03 04 05 07', '01 02 03 08 09 10'].join('\n'),
  disjoint5: [
    '01 02 03 04 05 06',
    '07 08 09 10 11 12',
    '13 14 15 16 17 18',
    '19 20 21 22 23 24',
    '25 26 27 28 29 30',
  ].join('\n'),
} as const;

function formatIntPtBr(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  try {
    return BigInt(String(value)).toLocaleString('pt-BR');
  } catch {
    return String(value);
  }
}

function formatOddsPtBr(entry: { odds_one_in: string | null; odds_one_in_decimal: string | null }): string {
  if (!entry.odds_one_in) return 'Impossível';
  const rounded = `1 em ${formatIntPtBr(entry.odds_one_in)}`;
  if (!entry.odds_one_in_decimal || entry.odds_one_in_decimal === entry.odds_one_in) {
    return rounded;
  }
  const [intPart, fracPart] = entry.odds_one_in_decimal.split('.');
  if (!fracPart) return rounded;
  return `1 em ${formatIntPtBr(intPart)},${fracPart}`;
}

function parseBetsTextarea(raw: string): { bets: number[][] | null; error: string | null } {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    return { bets: null, error: 'Informe ao menos 1 aposta com 6 dezenas entre 01 e 60.' };
  }
  if (lines.length > 20) {
    return {
      bets: null,
      error: 'Limite de 20 apostas por análise exata. Remova linhas excedentes.',
    };
  }

  const parsed: number[][] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const tokens = lines[i]
      .split(/[\s,;\-|]+/)
      .map((t) => t.trim())
      .filter((t) => t.length > 0);

    if (tokens.length !== 6) {
      return {
        bets: null,
        error: `Linha ${i + 1}: informe exatamente 6 dezenas inteiras (encontradas: ${tokens.length}).`,
      };
    }

    const nums: number[] = [];
    const seen = new Set<number>();
    for (const token of tokens) {
      if (!/^\d+$/.test(token)) {
        return {
          bets: null,
          error: `Linha ${i + 1}: valor inválido "${token}". Use apenas números inteiros de 01 a 60.`,
        };
      }
      const n = Number(token);
      if (!Number.isInteger(n) || n < 1 || n > 60) {
        return {
          bets: null,
          error: `Linha ${i + 1}: dezena ${token} fora do intervalo permitido (01 a 60).`,
        };
      }
      if (seen.has(n)) {
        return {
          bets: null,
          error: `Linha ${i + 1}: dezena ${String(n).padStart(2, '0')} repetida na mesma aposta.`,
        };
      }
      seen.add(n);
      nums.push(n);
    }
    parsed.push(nums.sort((a, b) => a - b));
  }

  return { bets: parsed, error: null };
}

function formatBetNumbers(bet: number[]): string {
  return bet.map((n) => String(n).padStart(2, '0')).join(' ');
}

export const LocalExactProbabilitiesPanel: React.FC = () => {
  const { firebaseUser, authFetch, signInWithGoogle } = useAuth();
  const [betsText, setBetsText] = useState<string>(PRESET_EXAMPLES.overlapping3);
  const [viewMode, setViewMode] = useState<'at_least_one' | 'best_tier'>('at_least_one');
  const [loading, setLoading] = useState(false);
  const [inputError, setInputError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<{ code?: string; message: string } | null>(null);
  const [result, setResult] = useState<LocalExactMultiBetApiResponse | null>(null);

  const displayedRows = useMemo(() => {
    if (!result) return [];
    return viewMode === 'at_least_one'
      ? result.probabilities.at_least_one_bet_by_tier
      : result.probabilities.best_tier_exclusive;
  }, [result, viewMode]);

  const handleCalculate = async () => {
    setInputError(null);
    setApiError(null);

    const parsed = parseBetsTextarea(betsText);
    if (!parsed.bets || parsed.error) {
      setInputError(parsed.error ?? 'Apostas inválidas.');
      return;
    }

    setLoading(true);
    try {
      const response = await authFetch('/api/math/local/exact-probabilities', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bets: parsed.bets }),
      });

      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload) {
        setResult(null);
        setApiError({
          code: typeof payload?.error === 'string' ? payload.error : `HTTP_${response.status}`,
          message:
            typeof payload?.message === 'string'
              ? payload.message
              : `Falha ao calcular probabilidades exatas no backend local (HTTP ${response.status}). Nenhum cálculo aproximado foi exibido como substituto.`,
        });
        return;
      }

      setResult(payload as LocalExactMultiBetApiResponse);
    } catch (err) {
      setResult(null);
      setApiError({
        code: 'NETWORK_ERROR',
        message:
          err instanceof Error
            ? err.message
            : 'Falha de comunicação com o endpoint local /api/math/local/exact-probabilities.',
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Aviso epistemológico claro: Probabilidade Exata vs Estatística / Simulação */}
      <section className="rounded-xl border border-[#D4AF37]/30 bg-[#12141A] p-5 flex items-start gap-3">
        <ShieldCheck className="h-5 w-5 shrink-0 text-[#E5C158] mt-0.5" aria-hidden="true" />
        <div className="space-y-1 text-xs leading-relaxed text-neutral-300">
          <p className="font-semibold text-[#F1F2F4]">
            Probabilidade Matemática Exata (BigInt · Motor Local Node.js)
          </p>
          <p>
            Calcula exatamente a <strong className="text-[#E5C158]">união dos eventos premiados</strong>{' '}
            para múltiplas apostas simples da Mega-Sena (Sena, Quina e Quadra) via programação
            dinâmica sobre átomos do diagrama de Venn — evitando dupla contagem em apostas idênticas
            ou sobrepostas. Diferente de estimativas estatísticas ou simulações, estes valores são
            dedutivos e exatos sobre <span className="font-mono-tabular">C(60, 6) = 50.063.860</span>.
          </p>
          <p className="text-neutral-400">
            Sorteios históricos nunca tornam uma dezena mais provável no próximo concurso (
            <span className="font-mono-tabular text-[#C4B5FD]">P(E_t | H_&#123;t-1&#125;) = P(E_t)</span>
            ) e simulações nunca constituem garantia de prêmio.
          </p>
        </div>
      </section>

      {/* Entrada de apostas + presets */}
      <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
              Carteira de Apostas Simples (Mega-Sena · 6 dezenas por linha)
            </h2>
            <p className="mt-1 text-xs text-neutral-400">
              Aceita apostas idênticas (deduplicadas na união), disjuntas e parcialmente sobrepostas.
              Máximo de 20 apostas enviadas e 10 distintas por cálculo exato.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                setBetsText(PRESET_EXAMPLES.identical);
                setInputError(null);
              }}
              className="rounded-md border border-white/15 bg-[#181B22] px-2.5 py-1.5 text-[11px] text-neutral-200 hover:border-[#D4AF37]/50 cursor-pointer"
            >
              2 jogos idênticos
            </button>
            <button
              type="button"
              onClick={() => {
                setBetsText(PRESET_EXAMPLES.disjoint2);
                setInputError(null);
              }}
              className="rounded-md border border-white/15 bg-[#181B22] px-2.5 py-1.5 text-[11px] text-neutral-200 hover:border-[#D4AF37]/50 cursor-pointer"
            >
              2 jogos disjuntos
            </button>
            <button
              type="button"
              onClick={() => {
                setBetsText(PRESET_EXAMPLES.overlapping3);
                setInputError(null);
              }}
              className="rounded-md border border-white/15 bg-[#181B22] px-2.5 py-1.5 text-[11px] text-neutral-200 hover:border-[#8B5CF6]/60 cursor-pointer"
            >
              3 jogos sobrepostos
            </button>
            <button
              type="button"
              onClick={() => {
                setBetsText(PRESET_EXAMPLES.disjoint5);
                setInputError(null);
              }}
              className="rounded-md border border-white/15 bg-[#181B22] px-2.5 py-1.5 text-[11px] text-neutral-200 hover:border-[#D4AF37]/50 cursor-pointer"
            >
              5 jogos disjuntos
            </button>
          </div>
        </div>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-neutral-300">
            Informe uma aposta por linha (01 a 60, separadas por espaço ou vírgula)
          </span>
          <textarea
            rows={5}
            aria-label="Apostas simples da Mega-Sena para cálculo exato"
            value={betsText}
            onChange={(e) => setBetsText(e.target.value)}
            placeholder={'01 02 03 04 05 06\n01 02 03 04 05 07'}
            className="w-full rounded-lg border border-white/12 bg-[#0A0B0E] p-3 font-mono-tabular text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
          />
        </label>

        {inputError && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200 flex items-start gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{inputError}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleCalculate()}
            className="inline-flex items-center gap-2 rounded-lg border border-[#D4AF37]/60 bg-[#181B22] px-4 py-2 text-xs font-semibold text-[#E5C158] hover:border-[#D4AF37] disabled:opacity-60 cursor-pointer"
          >
            <Calculator className="h-4 w-4" aria-hidden="true" />
            {loading ? 'Calculando união exata...' : 'Calcular Probabilidades Exatas'}
          </button>

          {!firebaseUser && (
            <button
              type="button"
              onClick={() => void signInWithGoogle()}
              className="rounded-lg border border-white/15 bg-[#0A0B0E] px-3 py-2 text-xs text-neutral-300 hover:text-white cursor-pointer"
            >
              Entrar para autenticar requisição
            </button>
          )}
        </div>

        {apiError && (
          <div
            role="alert"
            className="rounded-lg border border-red-500/40 bg-red-500/10 p-3.5 text-xs text-red-200 flex items-start gap-2"
          >
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-0.5">
              <p className="font-semibold">
                Erro no cálculo exato ({apiError.code ?? 'ERRO'})
              </p>
              <p>{apiError.message}</p>
            </div>
          </div>
        )}
      </section>

      {/* Resultado Exato */}
      {result && (
        <div className="space-y-6">
          {/* Resumo da carteira e invariante */}
          <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <div className="rounded-xl border border-white/8 bg-[#12141A] p-4">
              <p className="text-[11px] uppercase tracking-wider text-neutral-400">
                Apostas Enviadas / Únicas
              </p>
              <p className="mt-1 font-mono-tabular text-xl font-semibold text-[#F1F2F4]">
                {result.bets_summary.submitted_bets_count} / {result.bets_summary.unique_bets_count}
              </p>
              <p className="mt-0.5 text-[11px] text-neutral-400">
                Duplicatas: {result.bets_summary.duplicate_bets_count}
              </p>
            </div>

            <div className="rounded-xl border border-white/8 bg-[#12141A] p-4">
              <p className="text-[11px] uppercase tracking-wider text-neutral-400">
                Pares Analisados
              </p>
              <p className="mt-1 font-mono-tabular text-xl font-semibold text-[#E5C158]">
                {result.overlap_matrix.pair_count}
              </p>
              <p className="mt-0.5 text-[11px] text-neutral-400">
                {result.overlap_matrix.disjoint_pairs_count} disj. ·{' '}
                {result.overlap_matrix.partial_overlap_pairs_count} parc. ·{' '}
                {result.overlap_matrix.identical_pairs_count} idênt.
              </p>
            </div>

            <div className="rounded-xl border border-white/8 bg-[#12141A] p-4">
              <p className="text-[11px] uppercase tracking-wider text-neutral-400">
                Espaço Amostral Exato
              </p>
              <p className="mt-1 font-mono-tabular text-xl font-semibold text-[#F1F2F4]">
                {formatIntPtBr(result.probabilities.total_combinations)}
              </p>
              <p className="mt-0.5 text-[11px] text-neutral-400">
                C(60, 6) · Soma checada: {result.probabilities.best_tier_sum_equals_space ? 'exata' : 'erro'}
              </p>
            </div>

            <div className="rounded-xl border border-white/8 bg-[#12141A] p-4">
              <p className="text-[11px] uppercase tracking-wider text-neutral-400">
                Origem &amp; Método
              </p>
              <p className="mt-1 font-mono-tabular text-sm font-semibold text-[#C4B5FD]">
                {result.execution_source}
              </p>
              <p className="mt-0.5 text-[11px] text-neutral-400 flex items-center gap-1">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                exact_venn_atom_dp · v{result.engine_version}
              </p>
            </div>
          </section>

          {/* Aviso de apostas duplicadas quando houver */}
          {result.bets_summary.duplicate_bets_count > 0 && (
            <section className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-4 text-xs text-amber-100 space-y-1">
              <p className="font-semibold">
                {result.bets_summary.duplicate_bets_count} aposta(s) idêntica(s) identificada(s) e
                deduplicada(s) na união exata
              </p>
              <p className="text-amber-200/90">
                Bilhetes iguais cobrem exatamente os mesmos sorteios (A ∪ A = A) e não aumentam a
                probabilidade de acerto. Os valores abaixo removem toda a dupla contagem.
              </p>
              <ul className="list-disc pl-5 font-mono-tabular text-[11px] text-amber-100/90">
                {result.bets_summary.duplicate_groups.map((grp, idx) => (
                  <li key={idx}>
                    [{formatBetNumbers(grp.numbers)}] — linhas #{grp.submitted_indices.join(', #')} (
                    {grp.copies}x)
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Tabela principal de probabilidades exatas */}
          <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-base font-semibold text-[#F1F2F4]">
                  Probabilidades Exatas — Sena, Quina e Quadra
                </h3>
                <p className="text-xs text-neutral-400">
                  Classificação:{' '}
                  <span className="font-medium text-[#E5C158]">
                    Probabilidade matemática exata (não estimativa estatística)
                  </span>
                </p>
              </div>
              <div
                className="inline-flex rounded-lg border border-white/10 bg-[#0A0B0E] p-1"
                role="tablist"
                aria-label="Modo de exibição das faixas"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'at_least_one'}
                  onClick={() => setViewMode('at_least_one')}
                  className={`rounded-md px-3 py-1.5 text-xs cursor-pointer ${
                    viewMode === 'at_least_one'
                      ? 'bg-[#181B22] text-[#E5C158] border border-[#D4AF37]/40'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  Ao menos 1 na faixa
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'best_tier'}
                  onClick={() => setViewMode('best_tier')}
                  className={`rounded-md px-3 py-1.5 text-xs cursor-pointer ${
                    viewMode === 'best_tier'
                      ? 'bg-[#181B22] text-[#E5C158] border border-[#D4AF37]/40'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  Melhor faixa exclusiva
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[780px] text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10 text-[11px] uppercase tracking-wider text-neutral-400">
                    <th className="py-2.5 pr-4">Faixa</th>
                    <th className="py-2.5 px-3">Numerador / Denominador</th>
                    <th className="py-2.5 px-3">Fração Irredutível</th>
                    <th className="py-2.5 px-3">Percentual Exato</th>
                    <th className="py-2.5 px-3">Chance (aprox. 1 em N)</th>
                    <th className="py-2.5 pl-3 text-right">Ajuste s/ Soma Ingênua</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/6">
                  {displayedRows.map((entry) => (
                    <tr key={entry.key}>
                      <td className="py-3 pr-4 font-medium text-[#F1F2F4]">
                        <div>{entry.label}</div>
                        <div className="text-[11px] font-normal text-neutral-400">
                          {entry.definition}
                        </div>
                      </td>
                      <td className="py-3 px-3 font-mono-tabular text-neutral-200 whitespace-nowrap">
                        {formatIntPtBr(entry.raw_numerator)} / {formatIntPtBr(entry.raw_denominator)}
                      </td>
                      <td className="py-3 px-3 font-mono-tabular text-[#E5C158] whitespace-nowrap">
                        {formatIntPtBr(entry.exact_numerator)} / {formatIntPtBr(entry.exact_denominator)}
                      </td>
                      <td className="py-3 px-3 font-mono-tabular text-neutral-200 whitespace-nowrap">
                        <div>{entry.percentage}</div>
                        <div className="text-[10px] text-neutral-400">
                          {entry.scientific_notation}
                        </div>
                      </td>
                      <td className="py-3 px-3 font-mono-tabular text-[#C4B5FD] whitespace-nowrap">
                        {formatOddsPtBr(entry)}
                      </td>
                      <td className="py-3 pl-3 text-right font-mono-tabular whitespace-nowrap">
                        {entry.overlap_adjustment === '0' ? (
                          <span className="text-emerald-300">0 sorteios</span>
                        ) : (
                          <div className="text-amber-300">
                            <div>−{formatIntPtBr(entry.overlap_adjustment)} sorteios</div>
                            <div className="text-[10px] text-neutral-400">
                              duplicatas: −{formatIntPtBr(entry.duplicate_adjustment)} · sobr.: −
                              {formatIntPtBr(entry.distinct_overlap_adjustment)}
                            </div>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}

                  {/* União de qualquer prêmio */}
                  <tr className="bg-[#181B22]/60">
                    <td className="py-3 pr-4 font-semibold text-[#E5C158]">
                      {result.probabilities.any_prize_union.label}
                    </td>
                    <td className="py-3 px-3 font-mono-tabular text-[#F1F2F4] whitespace-nowrap">
                      {formatIntPtBr(result.probabilities.any_prize_union.raw_numerator)} /{' '}
                      {formatIntPtBr(result.probabilities.any_prize_union.raw_denominator)}
                    </td>
                    <td className="py-3 px-3 font-mono-tabular text-[#E5C158] whitespace-nowrap">
                      {formatIntPtBr(result.probabilities.any_prize_union.exact_numerator)} /{' '}
                      {formatIntPtBr(result.probabilities.any_prize_union.exact_denominator)}
                    </td>
                    <td className="py-3 px-3 font-mono-tabular text-[#F1F2F4] whitespace-nowrap">
                      {result.probabilities.any_prize_union.percentage}
                    </td>
                    <td className="py-3 px-3 font-mono-tabular text-[#C4B5FD] whitespace-nowrap">
                      {formatOddsPtBr(result.probabilities.any_prize_union)}
                    </td>
                    <td className="py-3 pl-3 text-right font-mono-tabular whitespace-nowrap">
                      {result.probabilities.any_prize_union.overlap_adjustment === '0' ? (
                        <span className="text-emerald-300">0 sorteios</span>
                      ) : (
                        <span className="text-amber-300">
                          −{formatIntPtBr(result.probabilities.any_prize_union.overlap_adjustment)}{' '}
                          sorteios
                        </span>
                      )}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <p className="text-xs text-neutral-400 font-mono-tabular">
              Sem prêmio: {formatIntPtBr(result.probabilities.no_prize.raw_numerator)} /{' '}
              {formatIntPtBr(result.probabilities.no_prize.raw_denominator)} (
              {result.probabilities.no_prize.percentage} ·{' '}
              {formatOddsPtBr(result.probabilities.no_prize)}). Soma das faixas exclusivas + sem
              prêmio = {formatIntPtBr(result.probabilities.total_counted_check)} (100% exato).
            </p>
          </section>

          {/* Matriz de sobreposição entre apostas enviadas */}
          <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-3">
            <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
              Matriz de Sobreposição Entre Jogos (Dezenas em Comum)
            </h3>
            <p className="text-xs text-neutral-400">
              Sobreposição mín: {result.overlap_matrix.min_overlap} · máx:{' '}
              {result.overlap_matrix.max_overlap} · média:{' '}
              {result.overlap_matrix.avg_overlap.toFixed(2)}. Diagonal e jogos idênticos exibem 6.
            </p>
            <div className="overflow-x-auto">
              <table className="text-center font-mono-tabular text-xs border-collapse">
                <thead>
                  <tr>
                    <th className="p-2 text-neutral-400 text-left">Jogo</th>
                    {result.bets_summary.submitted_bets.map((_, idx) => (
                      <th key={idx} className="p-2 text-neutral-400">
                        J{idx + 1}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.overlap_matrix.matrix.map((row, rIdx) => (
                    <tr key={rIdx}>
                      <td className="p-2 text-left text-neutral-300 whitespace-nowrap">
                        J{rIdx + 1}{' '}
                        <span className="text-[10px] text-neutral-500">
                          ({formatBetNumbers(result.bets_summary.submitted_bets[rIdx])})
                        </span>
                      </td>
                      {row.map((val, cIdx) => {
                        const isDiag = rIdx === cIdx;
                        const isIdentical = !isDiag && val === 6;
                        const isDisjoint = val === 0;
                        const cls = isDiag
                          ? 'bg-[#181B22] text-neutral-400'
                          : isIdentical
                          ? 'bg-amber-500/20 text-amber-200 font-semibold'
                          : isDisjoint
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-[#8B5CF6]/20 text-[#C4B5FD]';
                        return (
                          <td
                            key={cIdx}
                            className={`min-w-[36px] border border-white/8 p-2 ${cls}`}
                          >
                            {val}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Epistemologia e limitações metodológicas */}
          <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#F1F2F4]">
              <Info className="h-4 w-4 text-[#E5C158]" aria-hidden="true" />
              <span>Diferenciação Metodológica e Limitações</span>
            </div>
            <p className="text-xs leading-relaxed text-neutral-300">
              {result.epistemology.exact_vs_statistical_notice}
            </p>
            <ul className="list-disc pl-5 space-y-1 text-xs text-neutral-400">
              {result.epistemology.limitations.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </div>
  );
};

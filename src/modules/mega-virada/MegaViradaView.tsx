import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Check,
  Copy,
  Dices,
  Grid,
  Info,
  Lock,
  RefreshCw,
  ShieldCheck,
  Sigma,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { formatApiErrorMessage, parseApiErrorResponse } from '../ui/api-error';

interface MegaViradaProbabilityEntry {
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
  overlap_adjustment: string;
  is_exact: true;
  method: 'exact_venn_atom_dp';
  definition: string;
}

export interface MegaViradaApiResponse {
  module: 'mega_virada_generator';
  lottery_code: 'mega-sena';
  configuration: {
    universe_size: 60;
    universe_min: 1;
    universe_max: 60;
    drawn_count: 6;
    chosen_count: 6;
    games_count: 5;
    total_positions: 30;
    total_combinations: '50063860';
  };
  games: number[][];
  probabilities: {
    total_combinations: '50063860';
    total_counted_check: '50063860';
    calculation_method: 'exact_venn_atom_dp';
    is_exact: true;
    at_least_one_bet_by_tier: MegaViradaProbabilityEntry[];
    best_tier_exclusive: MegaViradaProbabilityEntry[];
    any_prize_union: MegaViradaProbabilityEntry;
    no_prize: {
      raw_numerator: string;
      raw_denominator: '50063860';
      exact_numerator: string;
      exact_denominator: string;
      probability: number;
      percentage: string;
    };
    best_tier_sum_equals_space: true;
  };
  costs: {
    tariff_status: 'verified' | 'unavailable';
    simple_bet_price_cents: number | null;
    unit_bet_cost_cents: string | null;
    games_count: 5;
    total_cost_cents: string | null;
    price_updated_at: string | null;
    price_source: string | null;
    tariff_notice: string | null;
  };
  audit: {
    seed: string;
    seed_auto_generated: boolean;
    generation_method: string;
    generation_method_label: string;
    engine_version: string;
    generated_at_utc: string;
    distinct_numbers_count: number;
    unused_numbers_count: number;
    duplicate_combinations_count: number;
    used_numbers?: number[];
    number_frequency: Array<{ number: number; count: number; pct_of_bets: number }>;
    overlap_matrix: {
      matrix: number[][];
      pair_count: number;
      min_overlap: number;
      max_overlap: number;
      avg_overlap: number;
      disjoint_pairs_count: number;
      total_overlapping_positions: number;
    };
    coverage: {
      pairs: {
        covered_count: string;
        total_universe_pairs: string;
        max_possible_for_5_bets: string;
        efficiency_vs_max_pct: number;
        universe_coverage_percentage: number;
        coverage_fraction: string;
        repeated_appearances: string;
        is_full_coverage_proven: boolean;
      };
      triples: {
        covered_count: string;
        total_universe_triples: string;
        max_possible_for_5_bets: string;
        efficiency_vs_max_pct: number;
        universe_coverage_percentage: number;
        coverage_fraction: string;
        repeated_appearances: string;
        is_full_coverage_proven: boolean;
      };
      coverage_vs_guarantee_notice: string;
    };
    descriptive_distributions: {
      parity: {
        total_even: number;
        total_odd: number;
        ratio_even_pct: number;
      };
      sums: {
        min: number;
        max: number;
        avg: number;
        per_bet: number[];
      };
      ranges_thirds: Array<{ label: string; count: number; pct_of_positions: number }>;
      ranges_decades: Array<{ label: string; count: number; pct_of_positions: number }>;
      per_bet: Array<{
        game_index: number;
        numbers: number[];
        even_count: number;
        odd_count: number;
        sum: number;
        min_number: number;
        max_number: number;
        amplitude: number;
      }>;
      non_predictive_notice: string;
    };
    formulas_used: Array<{ name: string; expression: string }>;
    methodological_limitations: string[];
    axiom_notice: string;
  };
  execution_source: 'nodejs_local_bigint' | 'python_fastapi_engine';
  tariffLookupStatus?: 'verified' | 'unavailable' | 'catalog_unavailable';
  persistenceStatus?: {
    saved: boolean;
    reason: string;
  };
}

function padTwo(n: number): string {
  return String(n).padStart(2, '0');
}

function formatIntPtBr(raw: string): string {
  try {
    return BigInt(raw).toLocaleString('pt-BR');
  } catch {
    return raw;
  }
}

function formatBrlFromCents(raw: string | number | null): string {
  if (raw === null || raw === undefined) return 'Indisponível';
  const cents = typeof raw === 'number' ? BigInt(raw) : BigInt(raw);
  const abs = cents < 0n ? -cents : cents;
  const reais = abs / 100n;
  const frac = String(abs % 100n).padStart(2, '0');
  const prefix = cents < 0n ? '-R$ ' : 'R$ ';
  return `${prefix}${reais.toLocaleString('pt-BR')},${frac}`;
}

function formatUtcTimestamp(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

const MAX_SEED = 2_147_483_647;

export const MegaViradaView: React.FC = () => {
  const { firebaseUser, authFetch, signInWithGoogle } = useAuth();
  const [seedInput, setSeedInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [result, setResult] = useState<MegaViradaApiResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const [probViewMode, setProbViewMode] = useState<'at_least_one' | 'best_tier'>('at_least_one');

  const maxFrequency = useMemo(() => {
    if (!result) return 1;
    return Math.max(1, ...result.audit.number_frequency.map((item) => item.count));
  }, [result]);

  const usedNumbersSorted = useMemo(() => {
    if (!result) return [];
    if (Array.isArray(result.audit.used_numbers) && result.audit.used_numbers.length > 0) {
      return [...result.audit.used_numbers].sort((a, b) => a - b);
    }
    return Array.from(new Set(result.games.flat())).sort((a, b) => a - b);
  }, [result]);

  async function requestGeneration(useCustomSeed: boolean) {
    setErrorMessage(null);
    setCopied(false);

    let seed: number | undefined;
    if (useCustomSeed && seedInput.trim().length > 0) {
      const cleaned = seedInput.trim();
      if (!/^\d+$/.test(cleaned)) {
        setErrorMessage('A semente deve conter apenas dígitos inteiros não negativos.');
        return;
      }
      const parsed = Number(cleaned);
      if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_SEED) {
        setErrorMessage(`A semente deve estar entre 0 e ${MAX_SEED.toLocaleString('pt-BR')}.`);
        return;
      }
      seed = parsed;
    }

    setLoading(true);
    try {
      const bodyPayload: Record<string, unknown> = {};
      if (seed !== undefined) {
        bodyPayload.seed = seed;
      }

      const response = await authFetch('/api/math/local/mega-virada', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
      });

      if (!response.ok) {
        const parsedError = await parseApiErrorResponse(
          response,
          'Não foi possível gerar os jogos no motor matemático local.'
        );
        setErrorMessage(formatApiErrorMessage(parsedError));
        return;
      }

      const data = (await response.json()) as MegaViradaApiResponse;
      setResult(data);
    } catch {
      setErrorMessage(
        'Falha de rede ao comunicar com o servidor. Nenhum jogo foi gerado no navegador.'
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleCopyGames() {
    if (!result) return;
    const lines = [
      'LOTUS AI — Mega da Virada 2026 (5 apostas de 6 dezenas)',
      ...result.games.map((game, idx) => `Jogo ${padTwo(idx + 1)}: ${game.map(padTwo).join(' - ')}`),
      `Semente: ${result.audit.seed} | Motor Local Node.js v${result.audit.engine_version}`,
      'Aviso: sorteios independentes — os jogos não aumentam a probabilidade individual de qualquer dezena ser sorteada.',
    ];
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(lines.join('\n'));
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setErrorMessage('Não foi possível acessar a área de transferência do navegador.');
    }
  }

  if (!firebaseUser) {
    return (
      <section className="rounded-xl border border-white/8 bg-[#12141A] p-8 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-[#D4AF37]/30 bg-[#181B22]">
          <Lock className="h-5 w-5 text-[#E5C158]" />
        </div>
        <h1 className="mt-4 font-display text-2xl font-bold tracking-tight text-[#F1F2F4]">
          Mega da Virada — Gerador Matemático
        </h1>
        <p className="mx-auto mt-2 max-w-xl text-sm text-neutral-400">
          Faça login com sua conta para acionar o motor matemático local em Node.js, gerar 5 apostas
          de 6 dezenas distintas entre si (01–60) e auditar as probabilidades exatas da união dos
          bilhetes.
        </p>
        <button
          type="button"
          onClick={signInWithGoogle}
          className="mt-6 inline-flex items-center gap-2 rounded-lg bg-[#D4AF37] px-5 py-2.5 text-sm font-semibold text-[#0A0B0E] transition-colors hover:bg-[#E5C158] cursor-pointer"
        >
          Entrar para utilizar o gerador
        </button>
      </section>
    );
  }

  const activeProbabilities = result
    ? probViewMode === 'at_least_one'
      ? result.probabilities.at_least_one_bet_by_tier
      : result.probabilities.best_tier_exclusive
    : [];

  return (
    <div className="space-y-6">
      {/* Cabeçalho principal */}
      <section className="rounded-xl border border-white/8 bg-[#12141A] p-6">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-[#E5C158]">
              <Dices className="h-4 w-4" aria-hidden="true" />
              <span>Mega-Sena · Universo 01–60 · 5 Apostas Simples</span>
            </div>
            <h1 className="font-display text-2xl font-bold tracking-tight text-[#F1F2F4] sm:text-3xl">
              Mega da Virada — Gerador Matemático
            </h1>
            <p className="max-w-2xl text-sm text-neutral-400">
              Gera cinco apostas distintas de seis dezenas (30 dezenas diferentes entre si) via
              amostragem uniforme no motor local Node.js (BigInt exato), com cálculo exato das
              probabilidades de união (Sena, Quina e Quadra) e auditoria verificável. Resultados
              históricos não preveem sorteios futuros.
            </p>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div>
              <label
                htmlFor="mega-virada-seed"
                className="mb-1.5 block text-xs font-medium text-neutral-300"
              >
                Semente opcional (reprodutibilidade)
              </label>
              <input
                id="mega-virada-seed"
                type="text"
                inputMode="numeric"
                value={seedInput}
                onChange={(e) => setSeedInput(e.target.value)}
                placeholder="Ex: 20261231"
                className="h-10 w-full rounded-lg border border-white/12 bg-[#0A0B0E] px-3 text-sm text-[#F1F2F4] placeholder:text-neutral-600 focus:border-[#D4AF37]/60 focus:outline-none sm:w-44 tabular-nums"
              />
            </div>

            <button
              type="button"
              disabled={loading}
              onClick={() => requestGeneration(true)}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-[#D4AF37] px-5 text-sm font-semibold text-[#0A0B0E] transition-colors hover:bg-[#E5C158] disabled:opacity-60 cursor-pointer whitespace-nowrap"
            >
              {loading ? (
                <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Dices className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{loading ? 'Gerando...' : 'Gerar 5 Jogos'}</span>
            </button>
          </div>
        </div>

        {/* Aviso fixo de independência estatística */}
        <div className="mt-5 flex items-start gap-2.5 border-t border-white/8 pt-4 text-xs text-neutral-400">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#D4AF37]" aria-hidden="true" />
          <p>
            <strong className="font-medium text-neutral-200">Axioma de independência:</strong>{' '}
            sorteios são independentes e equiprováveis{' '}
            <span className="font-mono text-neutral-300">P(E_t | H_&#123;t-1&#125;) = P(E_t)</span>.
            Os 5 jogos distribuem 30 dezenas distintas para eliminar sobreposição e cobrir mais
            pares e trincas, mas <strong className="font-medium text-neutral-200">não</strong>{' '}
            aumentam a probabilidade individual de qualquer dezena ser sorteada — a chance da Sena
            para 5 apostas simples distintas é sempre 5 em 50.063.860 (1 em 10.012.772).
          </p>
        </div>
      </section>

      {/* Mensagem estruturada de erro (zero fallback local) */}
      {errorMessage && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-xl border border-red-500/35 bg-red-950/30 p-4 text-sm text-red-200"
        >
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-400" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-medium text-red-100">Falha na execução do motor matemático</p>
            <p className="text-xs text-red-200/90">{errorMessage}</p>
            <p className="text-xs text-red-300/80">
              Nenhuma combinação foi gerada no navegador como substituto.
            </p>
          </div>
        </div>
      )}

      {/* Estado inicial */}
      {!result && !loading && !errorMessage && (
        <section className="rounded-xl border border-white/8 bg-[#12141A] p-8 text-center">
          <Sigma className="mx-auto h-7 w-7 text-neutral-500" aria-hidden="true" />
          <h2 className="mt-3 font-display text-lg font-semibold text-[#F1F2F4]">
            Pronto para gerar e auditar 5 apostas
          </h2>
          <p className="mx-auto mt-1.5 max-w-lg text-sm text-neutral-400">
            Clique em <strong className="text-neutral-200">Gerar 5 Jogos</strong> para executar a
            amostragem uniforme disjunta no motor local Node.js e inspecionar probabilidades exatas,
            cobertura de pares/trincas, matriz de sobreposição e distribuição das dezenas.
          </p>
        </section>
      )}

      {result && (
        <>
          {/* Barra de ações e indicadores principais */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-xs text-neutral-400 tabular-nums">
              Semente: <strong className="text-[#E5C158]">{result.audit.seed}</strong>
              {result.audit.seed_auto_generated ? ' (automática)' : ' (informada)'} · Motor Local
              Node.js <strong className="text-neutral-200">v{result.audit.engine_version}</strong> ·{' '}
              {formatUtcTimestamp(result.audit.generated_at_utc)}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopyGames}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-white/12 bg-[#12141A] px-3.5 text-xs font-medium text-neutral-200 hover:border-[#D4AF37]/50 cursor-pointer"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5 text-[#D4AF37]" aria-hidden="true" />
                )}
                <span>{copied ? 'Jogos copiados' : 'Copiar Jogos'}</span>
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => requestGeneration(false)}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-[#D4AF37]/40 bg-[#181B22] px-3.5 text-xs font-medium text-[#E5C158] hover:border-[#D4AF37] disabled:opacity-60 cursor-pointer"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Gerar Novamente</span>
              </button>
            </div>
          </div>

          {/* Grade de 5 cartões de aposta */}
          <section aria-label="Jogos gerados" className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
            {result.games.map((game, idx) => {
              const meta = result.audit.descriptive_distributions.per_bet[idx];
              return (
                <article
                  key={`jogo-${idx + 1}-${game.join('-')}`}
                  className="rounded-xl border border-white/8 bg-[#12141A] p-4 transition-colors hover:border-[#D4AF37]/35"
                >
                  <div className="flex items-baseline justify-between border-b border-white/8 pb-2">
                    <h2 className="font-display text-sm font-semibold text-[#E5C158]">
                      Jogo {padTwo(idx + 1)}
                    </h2>
                    <span className="text-[11px] text-neutral-500 tabular-nums">
                      Soma {meta.sum}
                    </span>
                  </div>

                  <div className="mt-3.5 grid grid-cols-3 gap-2">
                    {game.map((num) => (
                      <div
                        key={num}
                        className="flex h-10 items-center justify-center rounded-lg border border-[#D4AF37]/25 bg-[#0A0B0E] font-display text-sm font-bold text-[#F1F2F4] tabular-nums"
                      >
                        {padTwo(num)}
                      </div>
                    ))}
                  </div>

                  <div className="mt-3 flex items-center justify-between text-[11px] text-neutral-400 tabular-nums">
                    <span>
                      {meta.even_count}P / {meta.odd_count}Í
                    </span>
                    <span>Amplitude {meta.amplitude}</span>
                  </div>
                </article>
              );
            })}
          </section>

          {/* Indicadores de cobertura e tarifa oficial */}
          <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-xl border border-white/8 bg-[#12141A] p-4">
              <p className="text-xs font-medium text-neutral-400">Dezenas distintas</p>
              <p className="mt-1.5 font-display text-2xl font-bold text-[#F1F2F4] tabular-nums">
                {result.audit.distinct_numbers_count}{' '}
                <span className="text-sm font-normal text-neutral-500">/ 30 posições</span>
              </p>
              <p className="mt-1 text-xs text-neutral-500 tabular-nums">
                {result.audit.duplicate_combinations_count} jogos duplicados ·{' '}
                {result.audit.unused_numbers_count} dezenas fora do conjunto
              </p>
            </div>

            <div className="rounded-xl border border-white/8 bg-[#12141A] p-4">
              <p className="text-xs font-medium text-neutral-400">Cobertura de pares (t=2)</p>
              <p className="mt-1.5 font-display text-2xl font-bold text-[#F1F2F4] tabular-nums">
                {formatIntPtBr(result.audit.coverage.pairs.covered_count)}{' '}
                <span className="text-sm font-normal text-neutral-500">
                  / {formatIntPtBr(result.audit.coverage.pairs.total_universe_pairs)}
                </span>
              </p>
              <p className="mt-1 text-xs text-neutral-500 tabular-nums">
                {result.audit.coverage.pairs.universe_coverage_percentage.toFixed(4)}% do universo ·{' '}
                {result.audit.coverage.pairs.efficiency_vs_max_pct}% do máx. (75)
              </p>
            </div>

            <div className="rounded-xl border border-white/8 bg-[#12141A] p-4">
              <p className="text-xs font-medium text-neutral-400">Cobertura de trincas (t=3)</p>
              <p className="mt-1.5 font-display text-2xl font-bold text-[#F1F2F4] tabular-nums">
                {formatIntPtBr(result.audit.coverage.triples.covered_count)}{' '}
                <span className="text-sm font-normal text-neutral-500">
                  / {formatIntPtBr(result.audit.coverage.triples.total_universe_triples)}
                </span>
              </p>
              <p className="mt-1 text-xs text-neutral-500 tabular-nums">
                {result.audit.coverage.triples.universe_coverage_percentage.toFixed(4)}% do universo
                · {result.audit.coverage.triples.efficiency_vs_max_pct}% do máx. (100)
              </p>
            </div>

            <div className="rounded-xl border border-white/8 bg-[#12141A] p-4">
              <p className="text-xs font-medium text-neutral-400">Custo total (5 apostas)</p>
              {result.costs.tariff_status === 'verified' ? (
                <>
                  <p className="mt-1.5 font-display text-2xl font-bold text-[#E5C158] tabular-nums">
                    {formatBrlFromCents(result.costs.total_cost_cents)}
                  </p>
                  <p className="mt-1 text-xs text-neutral-400 tabular-nums">
                    Unitária: {formatBrlFromCents(result.costs.unit_bet_cost_cents)} ·{' '}
                    {result.costs.price_source ?? 'Fonte oficial'}
                  </p>
                  {result.costs.price_updated_at && (
                    <p className="mt-0.5 text-[11px] text-neutral-500">
                      Vigência desde {formatUtcTimestamp(result.costs.price_updated_at)}
                    </p>
                  )}
                </>
              ) : (
                <>
                  <p className="mt-1.5 font-display text-lg font-semibold text-neutral-200">
                    Tarifa oficial indisponível
                  </p>
                  <p className="mt-1 text-xs text-neutral-500">
                    {result.costs.tariff_notice ??
                      'Sem tarifa verificada vigente no catálogo. Nenhum valor fictício foi exibido.'}
                  </p>
                </>
              )}
            </div>
          </section>

          {/* Dezenas utilizadas (visão consolidada) */}
          <section
            aria-label="Dezenas utilizadas"
            className="rounded-xl border border-white/8 bg-[#12141A] p-5"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-display text-sm font-semibold text-[#F1F2F4]">
                Dezenas Utilizadas ({usedNumbersSorted.length} distintas em 01–60)
              </h2>
              <span className="text-xs text-neutral-500">
                Nenhuma dezena é repetida entre os 5 jogos
              </span>
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {usedNumbersSorted.map((num) => (
                <span
                  key={num}
                  className="inline-flex h-7 w-8 items-center justify-center rounded-md border border-[#D4AF37]/25 bg-[#0A0B0E] font-mono text-xs font-semibold text-[#E5C158] tabular-nums"
                >
                  {padTwo(num)}
                </span>
              ))}
            </div>
          </section>

          {/* Probabilidades exatas da união das 5 apostas */}
          <section className="rounded-xl border border-white/8 bg-[#12141A] p-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="flex items-center gap-2 font-display text-lg font-semibold text-[#F1F2F4]">
                  <Sigma className="h-4 w-4 text-[#E5C158]" aria-hidden="true" />
                  <span>Probabilidades Exatas — União das 5 Apostas</span>
                </h2>
                <p className="mt-1 text-xs text-neutral-400">
                  Cálculo inteiro exato via átomos de Venn (equivalente à inclusão-exclusão) sobre{' '}
                  <span className="font-mono text-neutral-200">
                    C(60, 6) = {formatIntPtBr(result.probabilities.total_combinations)}
                  </span>{' '}
                  sorteios possíveis.
                </p>
              </div>

              <div className="flex rounded-lg border border-white/10 bg-[#0A0B0E] p-1 text-xs">
                <button
                  type="button"
                  onClick={() => setProbViewMode('at_least_one')}
                  className={`rounded-md px-3 py-1.5 font-medium cursor-pointer transition-colors ${
                    probViewMode === 'at_least_one'
                      ? 'bg-[#181B22] text-[#E5C158]'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  Ao menos 1 aposta
                </button>
                <button
                  type="button"
                  onClick={() => setProbViewMode('best_tier')}
                  className={`rounded-md px-3 py-1.5 font-medium cursor-pointer transition-colors ${
                    probViewMode === 'best_tier'
                      ? 'bg-[#181B22] text-[#E5C158]'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  Melhor faixa exclusiva
                </button>
              </div>
            </div>

            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[680px] text-left text-sm">
                <thead>
                  <tr className="border-b border-white/10 text-xs uppercase tracking-wider text-neutral-500">
                    <th className="py-2.5 pr-4 font-medium">Faixa</th>
                    <th className="py-2.5 pr-4 font-medium">Fração exata</th>
                    <th className="py-2.5 pr-4 font-medium">Fração reduzida</th>
                    <th className="py-2.5 pr-4 font-medium">Chance (1 em X)</th>
                    <th className="py-2.5 pr-4 font-medium">Percentual / Científica</th>
                    <th className="py-2.5 font-medium">Ajuste inclusão-exclusão</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/6 tabular-nums">
                  {activeProbabilities.map((entry) => (
                    <tr key={entry.key}>
                      <td className="py-3 pr-4 font-medium text-[#F1F2F4]">{entry.label}</td>
                      <td className="py-3 pr-4 font-mono text-xs text-neutral-300">
                        {formatIntPtBr(entry.raw_numerator)} /{' '}
                        {formatIntPtBr(entry.raw_denominator)}
                      </td>
                      <td className="py-3 pr-4 font-mono text-xs text-neutral-300">
                        {formatIntPtBr(entry.exact_numerator)} /{' '}
                        {formatIntPtBr(entry.exact_denominator)}
                      </td>
                      <td className="py-3 pr-4 font-semibold text-[#E5C158]">
                        1 em {entry.odds_one_in ? formatIntPtBr(entry.odds_one_in) : '—'}
                      </td>
                      <td className="py-3 pr-4 text-xs text-neutral-300">
                        <div>{entry.percentage}</div>
                        <div className="font-mono text-[11px] text-neutral-500">
                          {entry.scientific_notation}
                        </div>
                      </td>
                      <td className="py-3 font-mono text-xs text-neutral-400">
                        {entry.overlap_adjustment === '0'
                          ? '0 (sem interseção)'
                          : `−${formatIntPtBr(entry.overlap_adjustment)} sorteios`}
                      </td>
                    </tr>
                  ))}
                  <tr className="bg-white/[0.02]">
                    <td className="py-3 pr-4 font-semibold text-[#E5C158]">
                      {result.probabilities.any_prize_union.label}
                    </td>
                    <td className="py-3 pr-4 font-mono text-xs text-neutral-200">
                      {formatIntPtBr(result.probabilities.any_prize_union.raw_numerator)} /{' '}
                      {formatIntPtBr(result.probabilities.any_prize_union.raw_denominator)}
                    </td>
                    <td className="py-3 pr-4 font-mono text-xs text-neutral-200">
                      {formatIntPtBr(result.probabilities.any_prize_union.exact_numerator)} /{' '}
                      {formatIntPtBr(result.probabilities.any_prize_union.exact_denominator)}
                    </td>
                    <td className="py-3 pr-4 font-semibold text-[#E5C158]">
                      1 em{' '}
                      {result.probabilities.any_prize_union.odds_one_in
                        ? formatIntPtBr(result.probabilities.any_prize_union.odds_one_in)
                        : '—'}
                    </td>
                    <td className="py-3 pr-4 text-xs text-neutral-200">
                      <div>{result.probabilities.any_prize_union.percentage}</div>
                      <div className="font-mono text-[11px] text-neutral-500">
                        {result.probabilities.any_prize_union.scientific_notation}
                      </div>
                    </td>
                    <td className="py-3 font-mono text-xs text-neutral-300">
                      {result.probabilities.any_prize_union.overlap_adjustment === '0'
                        ? '0'
                        : `−${formatIntPtBr(result.probabilities.any_prize_union.overlap_adjustment)} sorteios`}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-xs text-neutral-500 tabular-nums">
              Sem prêmio: {formatIntPtBr(result.probabilities.no_prize.raw_numerator)} / 50.063.860
              ({result.probabilities.no_prize.percentage}). Soma das faixas exclusivas + sem prêmio
              validada como exatamente 50.063.860.
            </p>
          </section>

          {/* Matriz de sobreposição + Distribuições descritivas */}
          <div className="grid gap-6 lg:grid-cols-2">
            <section className="rounded-xl border border-white/8 bg-[#12141A] p-6">
              <h2 className="flex items-center gap-2 font-display text-lg font-semibold text-[#F1F2F4]">
                <Grid className="h-4 w-4 text-[#E5C158]" aria-hidden="true" />
                <span>Matriz de Sobreposição (5×5)</span>
              </h2>
              <p className="mt-1 text-xs text-neutral-400 tabular-nums">
                {result.audit.overlap_matrix.disjoint_pairs_count} de{' '}
                {result.audit.overlap_matrix.pair_count} pares disjuntos · Sobreposição média:{' '}
                {result.audit.overlap_matrix.avg_overlap} · Máxima:{' '}
                {result.audit.overlap_matrix.max_overlap}
              </p>

              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-center text-xs tabular-nums">
                  <thead>
                    <tr className="text-neutral-500">
                      <th className="py-2" />
                      {[1, 2, 3, 4, 5].map((n) => (
                        <th key={n} className="py-2 font-medium">
                          J{padTwo(n)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.audit.overlap_matrix.matrix.map((row, i) => (
                      <tr key={`row-${i + 1}`}>
                        <th className="pr-2 text-right font-medium text-neutral-500">
                          J{padTwo(i + 1)}
                        </th>
                        {row.map((val, j) => {
                          const isDiag = i === j;
                          const hasOverlap = !isDiag && val > 0;
                          return (
                            <td key={`cell-${i}-${j}`} className="p-1">
                              <div
                                className={`flex h-9 items-center justify-center rounded-md border font-semibold ${
                                  isDiag
                                    ? 'border-[#D4AF37]/40 bg-[#181B22] text-[#E5C158]'
                                    : hasOverlap
                                      ? 'border-amber-500/35 bg-amber-950/30 text-amber-200'
                                      : 'border-white/6 bg-[#0A0B0E] text-neutral-400'
                                }`}
                              >
                                {val}
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="rounded-xl border border-white/8 bg-[#12141A] p-6">
              <h2 className="flex items-center gap-2 font-display text-lg font-semibold text-[#F1F2F4]">
                <BarChart3 className="h-4 w-4 text-[#E5C158]" aria-hidden="true" />
                <span>Distribuição Descritiva</span>
              </h2>
              <p className="mt-1 text-xs text-neutral-500">
                {result.audit.descriptive_distributions.non_predictive_notice}
              </p>

              <div className="mt-4 grid grid-cols-2 gap-3 text-xs tabular-nums">
                <div className="rounded-lg border border-white/8 bg-[#0A0B0E] p-3">
                  <p className="text-neutral-500">Paridade total (30 posições)</p>
                  <p className="mt-1 text-sm font-semibold text-[#F1F2F4]">
                    {result.audit.descriptive_distributions.parity.total_even} pares ·{' '}
                    {result.audit.descriptive_distributions.parity.total_odd} ímpares
                  </p>
                  <p className="mt-0.5 text-[11px] text-neutral-500">
                    {result.audit.descriptive_distributions.parity.ratio_even_pct}% pares
                  </p>
                </div>

                <div className="rounded-lg border border-white/8 bg-[#0A0B0E] p-3">
                  <p className="text-neutral-500">Soma por aposta</p>
                  <p className="mt-1 text-sm font-semibold text-[#F1F2F4]">
                    Méd. {result.audit.descriptive_distributions.sums.avg}
                  </p>
                  <p className="mt-0.5 text-[11px] text-neutral-500">
                    Mín. {result.audit.descriptive_distributions.sums.min} · Máx.{' '}
                    {result.audit.descriptive_distributions.sums.max}
                  </p>
                </div>
              </div>

              <div className="mt-4 space-y-2">
                <p className="text-xs font-medium text-neutral-400">Faixas numéricas</p>
                {result.audit.descriptive_distributions.ranges_thirds.map((band) => (
                  <div key={band.label} className="flex items-center gap-3 text-xs tabular-nums">
                    <span className="w-14 text-neutral-400">{band.label}</span>
                    <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-[#0A0B0E]">
                      <div
                        className="h-full rounded-full bg-[#D4AF37]"
                        style={{ width: `${Math.min(100, (band.count / 30) * 100)}%` }}
                      />
                    </div>
                    <span className="w-16 text-right text-neutral-300">
                      {band.count} ({band.pct_of_positions.toFixed(0)}%)
                    </span>
                  </div>
                ))}
              </div>
            </section>
          </div>

          {/* Gráfico de frequência das dezenas (01 a 60) */}
          <section className="rounded-xl border border-white/8 bg-[#12141A] p-6">
            <h2 className="font-display text-lg font-semibold text-[#F1F2F4]">
              Frequência das Dezenas nas 5 Apostas (01–60)
            </h2>
            <p className="mt-1 text-xs text-neutral-400">
              Cada barra mostra quantas vezes a dezena aparece no conjunto gerado (soma total = 30
              posições).
            </p>
            <div className="mt-4 overflow-x-auto pb-2">
              <div
                className="flex h-36 min-w-[760px] items-end gap-1 border-b border-white/10 pt-4"
                role="img"
                aria-label="Gráfico de frequência das dezenas 01 a 60 nas 5 apostas"
              >
                {result.audit.number_frequency.map((item) => {
                  const pct = (item.count / maxFrequency) * 100;
                  return (
                    <div
                      key={item.number}
                      className="flex flex-1 flex-col items-center justify-end gap-1 h-full"
                      title={`Dezena ${padTwo(item.number)}: ${item.count} ocorrência(s)`}
                    >
                      <span className="text-[9px] text-neutral-500 tabular-nums">
                        {item.count > 0 ? item.count : ''}
                      </span>
                      <div className="flex h-20 w-full items-end justify-center">
                        <div
                          className={`w-full rounded-t-sm transition-colors ${
                            item.count === 0 ? 'bg-white/[0.05]' : 'bg-[#D4AF37]'
                          }`}
                          style={{ height: item.count === 0 ? '4%' : `${Math.max(18, pct)}%` }}
                        />
                      </div>
                      <span className="text-[9px] text-neutral-400 tabular-nums">
                        {padTwo(item.number)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>

          {/* Painel de auditoria verificável */}
          <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-5">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-[#E5C158]" aria-hidden="true" />
              <h2 className="font-display text-lg font-semibold text-[#F1F2F4]">
                Auditoria Verificável e Metodologia
              </h2>
            </div>

            <dl className="grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-white/8 bg-[#0A0B0E] p-3">
                <dt className="text-neutral-500">Origem do cálculo</dt>
                <dd className="mt-1 font-mono text-[#E5C158]">{result.execution_source}</dd>
              </div>
              <div className="rounded-lg border border-white/8 bg-[#0A0B0E] p-3">
                <dt className="text-neutral-500">Método de seleção</dt>
                <dd className="mt-1 text-neutral-200">{result.audit.generation_method}</dd>
              </div>
              <div className="rounded-lg border border-white/8 bg-[#0A0B0E] p-3">
                <dt className="text-neutral-500">Semente reproduzível</dt>
                <dd className="mt-1 font-mono text-neutral-200">{result.audit.seed}</dd>
              </div>
              <div className="rounded-lg border border-white/8 bg-[#0A0B0E] p-3">
                <dt className="text-neutral-500">Versão / Timestamp</dt>
                <dd className="mt-1 text-neutral-200 tabular-nums">
                  v{result.audit.engine_version} · {formatUtcTimestamp(result.audit.generated_at_utc)}
                </dd>
              </div>
            </dl>

            <div className="grid gap-5 lg:grid-cols-2">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-400">
                  Fórmulas utilizadas
                </h3>
                <ul className="mt-2.5 space-y-2 text-xs">
                  {result.audit.formulas_used.map((formula) => (
                    <li
                      key={formula.name}
                      className="rounded-lg border border-white/6 bg-[#0A0B0E] p-2.5"
                    >
                      <p className="font-medium text-neutral-200">{formula.name}</p>
                      <p className="mt-0.5 font-mono text-[11px] text-neutral-400">
                        {formula.expression}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>

              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-400">
                  Limitações metodológicas
                </h3>
                <ul className="mt-2.5 list-disc space-y-1.5 pl-4 text-xs text-neutral-400">
                  {result.audit.methodological_limitations.map((limitation) => (
                    <li key={limitation}>{limitation}</li>
                  ))}
                </ul>
              </div>
            </div>

            {result.persistenceStatus && !result.persistenceStatus.saved && (
              <p className="border-t border-white/8 pt-4 text-xs text-neutral-500">
                <strong className="text-neutral-300">Histórico / Persistência:</strong>{' '}
                {result.persistenceStatus.reason}
              </p>
            )}
          </section>
        </>
      )}
    </div>
  );
};

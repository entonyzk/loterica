import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ChevronDown, ChevronUp, GitCompare, Play, Square } from 'lucide-react';
import { ConfigurationsEditor } from './ConfigurationsEditor';
import { ReproducibilityAuditCard } from './ReproducibilityAuditCard';
import { SaveSimulationPanel } from './SaveSimulationPanel';
import { CompareConfigMetricsChart, HitDistributionComparisonChart } from './SimulationCharts';
import type {
  ConfidenceLevelOption,
  ModalityBounds,
  MonteCarloCompareRequest,
  MonteCarloCompareResponse,
  SimulationApiErrorInfo,
  SimulationConfigDraft,
  SimulationEngineMode,
} from './simulation-types';
import {
  ADMIN_MAX_TRACK_MEMORY_SIMULATIONS,
  MAX_HTTP_SYNC_COMPARE_SIMULATIONS,
  MAX_HTTP_SYNC_INDEPENDENT_WORK,
  MAX_SIMULATION_BATCH_SIZE,
  buildDefaultCompareDrafts,
  formatDecimalPtBr,
  formatIntPtBr,
  formatPercentagePtBr,
  mapSimulationHttpError,
  parseObservationPointsInput,
  validateCompareConfigDrafts,
  validateDecimalSeedInput,
} from './simulation-utils';

interface MonteCarloComparatorProps {
  bounds: ModalityBounds;
  engineMode?: SimulationEngineMode;
  idToken: string | null;
  isAdmin: boolean;
  onRequireAuth: () => void;
  onOpenHistory?: () => void;
}

const COMPARE_PRESETS = [1_000, 10_000, 50_000, 100_000, 250_000];

export const MonteCarloComparator: React.FC<MonteCarloComparatorProps> = ({
  bounds,
  engineMode = 'local',
  idToken,
  isAdmin,
  onRequireAuth,
  onOpenHistory,
}) => {
  const [drafts, setDrafts] = useState<SimulationConfigDraft[]>(() =>
    buildDefaultCompareDrafts(bounds)
  );
  const [numSimulationsText, setNumSimulationsText] = useState('10000');
  const [batchSizeText, setBatchSizeText] = useState('');
  const [seedText, setSeedText] = useState('');
  const [confidenceLevel, setConfidenceLevel] = useState<ConfidenceLevelOption>(0.95);
  const [observationPointsText, setObservationPointsText] = useState('');
  const [independentStreams, setIndependentStreams] = useState(false);
  const [trackMemory, setTrackMemory] = useState(false);

  const [loading, setLoading] = useState(false);
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<SimulationApiErrorInfo | null>(null);
  const [result, setResult] = useState<MonteCarloCompareResponse | null>(null);
  const [expandedConfigIdx, setExpandedConfigIdx] = useState<number | null>(0);
  const [cancelledNotice, setCancelledNotice] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  const engineLabel = engineMode === 'local' ? 'local Node.js' : 'Python FastAPI';
  const endpoint =
    engineMode === 'local' ? '/api/simulations/local/compare' : '/api/simulations/compare';

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const handleCancel = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
      setCancelledNotice(true);
    }
  };

  useEffect(() => {
    setDrafts(buildDefaultCompareDrafts(bounds));
    setValidationError(null);
    setApiError(null);
    setResult(null);
  }, [bounds]);

  const parsedNumSimulations = useMemo(() => {
    const trimmed = numSimulationsText.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const val = Number(trimmed);
    return Number.isSafeInteger(val) ? val : null;
  }, [numSimulationsText]);

  const independentWorkCount =
    parsedNumSimulations !== null ? parsedNumSimulations * drafts.length : null;
  const exceedsIndependentCap =
    independentStreams &&
    independentWorkCount !== null &&
    independentWorkCount > MAX_HTTP_SYNC_INDEPENDENT_WORK;

  const trackMemoryAllowed =
    isAdmin &&
    parsedNumSimulations !== null &&
    parsedNumSimulations >= 1 &&
    parsedNumSimulations <= ADMIN_MAX_TRACK_MEMORY_SIMULATIONS;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;

    setValidationError(null);
    setApiError(null);

    if (!idToken) {
      onRequireAuth();
      return;
    }

    if (
      parsedNumSimulations === null ||
      parsedNumSimulations < 1 ||
      parsedNumSimulations > MAX_HTTP_SYNC_COMPARE_SIMULATIONS
    ) {
      setValidationError(
        `A quantidade de simulações no comparador deve estar entre 1 e ${formatIntPtBr(MAX_HTTP_SYNC_COMPARE_SIMULATIONS)}.`
      );
      return;
    }

    const cfgCheck = validateCompareConfigDrafts(drafts, bounds);
    if (!cfgCheck.valid) {
      setValidationError(cfgCheck.error);
      return;
    }

    if (
      independentStreams &&
      parsedNumSimulations * cfgCheck.items.length > MAX_HTTP_SYNC_INDEPENDENT_WORK
    ) {
      setValidationError(
        `Para fluxos independentes, simulações × configurações (${formatIntPtBr(
          parsedNumSimulations * cfgCheck.items.length
        )}) não pode exceder ${formatIntPtBr(MAX_HTTP_SYNC_INDEPENDENT_WORK)}.`
      );
      return;
    }

    let parsedBatchSize: number | undefined;
    if (batchSizeText.trim()) {
      if (!/^\d+$/.test(batchSizeText.trim())) {
        setValidationError('batchSize deve ser um inteiro positivo.');
        return;
      }
      const b = Number(batchSizeText.trim());
      if (b < 1 || b > MAX_SIMULATION_BATCH_SIZE) {
        setValidationError(
          `batchSize deve estar entre 1 e ${formatIntPtBr(MAX_SIMULATION_BATCH_SIZE)}.`
        );
        return;
      }
      parsedBatchSize = b;
    }

    const seedCheck = validateDecimalSeedInput(seedText);
    if (!seedCheck.valid) {
      setValidationError(seedCheck.error);
      return;
    }

    const obsCheck = parseObservationPointsInput(observationPointsText, parsedNumSimulations);
    if (!obsCheck.valid) {
      setValidationError(obsCheck.error);
      return;
    }

    const payload: MonteCarloCompareRequest = {
      lotteryCode: bounds.lotteryCode,
      configurations: cfgCheck.items,
      numSimulations: parsedNumSimulations,
      confidenceLevel,
      independentStreams,
      ...(parsedBatchSize !== undefined ? { batchSize: parsedBatchSize } : {}),
      ...(seedCheck.seed !== undefined ? { seed: seedCheck.seed } : {}),
      ...(obsCheck.points !== undefined ? { observationPoints: obsCheck.points } : {}),
      ...(isAdmin && trackMemory && trackMemoryAllowed ? { trackMemory: true } : {}),
    };

    setLoading(true);
    setPendingCount(parsedNumSimulations);
    setCancelledNotice(false);
    const controller = new AbortController();
    abortControllerRef.current = controller;
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setApiError(mapSimulationHttpError(response.status, json));
        return;
      }

      setResult(json as MonteCarloCompareResponse);
      setExpandedConfigIdx(0);
    } catch (err) {
      if ((err instanceof DOMException && err.name === 'AbortError') || controller.signal.aborted) {
        setCancelledNotice(true);
        return;
      }
      setApiError({
        status: 0,
        code: 'NETWORK_ERROR',
        message:
          err instanceof Error
            ? `Falha de rede ao consultar ${endpoint} (${err.message}).`
            : 'Falha de rede ao consultar o comparador Monte Carlo.',
      });
    } finally {
      abortControllerRef.current = null;
      setLoading(false);
      setPendingCount(null);
    }
  };

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleSubmit}
        className="rounded-xl border border-white/8 bg-[#12141A] p-5 space-y-5"
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
              Módulo 02 · Comparador de Configurações Monte Carlo ({bounds.lotteryName})
            </h2>
            <p className="mt-0.5 text-xs text-neutral-400">
              Avalia de 1 a 10 configurações sob fluxo pareado idêntico (padrão) ou fluxos
              independentes com derivação determinística por SHA-256.
            </p>
          </div>
          <GitCompare className="h-5 w-5 text-[#8B5CF6] shrink-0" aria-hidden="true" />
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1.5 md:col-span-2">
            <label
              htmlFor="cmp-num-simulations"
              className="block text-xs font-medium text-neutral-300"
            >
              Simulações por Execução (1 .. {formatIntPtBr(MAX_HTTP_SYNC_COMPARE_SIMULATIONS)})
            </label>
            <input
              id="cmp-num-simulations"
              type="text"
              inputMode="numeric"
              value={numSimulationsText}
              onChange={(e) => setNumSimulationsText(e.target.value)}
              className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 font-mono-tabular text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
            />
            <div className="flex flex-wrap gap-1.5 pt-1">
              {COMPARE_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setNumSimulationsText(String(preset))}
                  className={`min-h-[32px] rounded-md border px-2.5 py-1 font-mono-tabular text-[11px] cursor-pointer ${
                    parsedNumSimulations === preset
                      ? 'border-[#D4AF37] bg-[#D4AF37]/15 text-[#E5C158]'
                      : 'border-white/10 bg-[#0D0F14] text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  {formatIntPtBr(preset)}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="cmp-seed" className="block text-xs font-medium text-neutral-300">
              Seed Base Opcional
            </label>
            <input
              id="cmp-seed"
              type="text"
              inputMode="numeric"
              value={seedText}
              onChange={(e) => setSeedText(e.target.value)}
              className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 font-mono-tabular text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
              placeholder="Vazio = gerar automática"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="cmp-confidence" className="block text-xs font-medium text-neutral-300">
              Nível de Confiança (IC)
            </label>
            <select
              id="cmp-confidence"
              value={String(confidenceLevel)}
              onChange={(e) => setConfidenceLevel(Number(e.target.value) as ConfidenceLevelOption)}
              className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 font-mono-tabular text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
            >
              <option value="0.9">90% (α = 0,10)</option>
              <option value="0.95">95% (α = 0,05)</option>
              <option value="0.99">99% (α = 0,01)</option>
            </select>
          </div>
        </div>

        <ConfigurationsEditor
          bounds={bounds}
          drafts={drafts}
          onChange={setDrafts}
          disabled={loading}
        />

        <div className="grid grid-cols-1 gap-4 border-t border-white/8 pt-4 md:grid-cols-3">
          <div className="space-y-1.5">
            <label htmlFor="cmp-batch-size" className="block text-xs font-medium text-neutral-300">
              Tamanho do Lote (opcional)
            </label>
            <input
              id="cmp-batch-size"
              type="text"
              inputMode="numeric"
              value={batchSizeText}
              onChange={(e) => setBatchSizeText(e.target.value)}
              className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 font-mono-tabular text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
              placeholder="Automático"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="cmp-obs-points" className="block text-xs font-medium text-neutral-300">
              Pontos de Observação (até 12)
            </label>
            <input
              id="cmp-obs-points"
              type="text"
              value={observationPointsText}
              onChange={(e) => setObservationPointsText(e.target.value)}
              className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 font-mono-tabular text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
              placeholder="Padrão automático"
            />
          </div>

          <div className="flex flex-col justify-end gap-2">
            <label className="inline-flex min-h-[40px] items-center gap-2.5 text-xs text-neutral-200 cursor-pointer">
              <input
                type="checkbox"
                checked={independentStreams}
                onChange={(e) => setIndependentStreams(e.target.checked)}
                className="h-4 w-4 accent-[#D4AF37]"
              />
              <span>Usar fluxos independentes por configuração (derived seeds)</span>
            </label>

            {isAdmin && (
              <label
                className={`inline-flex min-h-[36px] items-center gap-2.5 text-xs ${
                  trackMemoryAllowed ? 'text-neutral-200 cursor-pointer' : 'text-neutral-500'
                }`}
              >
                <input
                  type="checkbox"
                  checked={trackMemoryAllowed && trackMemory}
                  disabled={!trackMemoryAllowed}
                  onChange={(e) => setTrackMemory(e.target.checked)}
                  className="h-4 w-4 accent-[#D4AF37]"
                />
                <span>
                  Rastrear memória {engineMode === 'local' ? 'Node.js' : 'Python'} (Admin, até
                  100.000 sim.)
                </span>
              </label>
            )}
          </div>
        </div>

        {exceedsIndependentCap && (
          <div className="rounded-lg border border-amber-500/35 bg-amber-950/20 p-3 text-xs text-amber-200">
            Com fluxos independentes, simulações × configurações (
            {formatIntPtBr(independentWorkCount)}) excede o limite síncrono de{' '}
            {formatIntPtBr(MAX_HTTP_SYNC_INDEPENDENT_WORK)}. Reduza simulações, remova configurações
            ou utilize fluxo compartilhado (pareado).
          </div>
        )}

        {validationError && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-lg border border-red-500/35 bg-red-950/20 p-3.5 text-xs text-red-200"
          >
            <AlertCircle className="h-4 w-4 shrink-0 text-red-400 mt-0.5" aria-hidden="true" />
            <span>{validationError}</span>
          </div>
        )}

        {apiError && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-lg border border-red-500/35 bg-red-950/25 p-4 text-xs text-red-200"
          >
            <AlertCircle className="h-4 w-4 shrink-0 text-red-400 mt-0.5" aria-hidden="true" />
            <div>
              <p className="font-semibold text-red-100">
                Erro na comparação ({apiError.code}
                {apiError.status > 0 ? ` · HTTP ${apiError.status}` : ''})
              </p>
              <p className="mt-1 leading-relaxed">{apiError.message}</p>
            </div>
          </div>
        )}

        {cancelledNotice && !loading && (
          <div
            role="status"
            className="rounded-lg border border-amber-500/35 bg-amber-950/20 px-4 py-3 text-xs text-amber-200"
          >
            Comparação cancelada pelo usuário antes da conclusão.
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/8 pt-4">
          <p className="text-xs text-neutral-400">
            Comparação científica neutra ({engineLabel}): não declara aposta vencedora nem sugere
            previsão.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {loading && (
              <button
                type="button"
                onClick={handleCancel}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-red-500/40 bg-red-950/30 px-4 py-2.5 text-sm font-medium text-red-200 hover:bg-red-950/50 cursor-pointer whitespace-nowrap"
              >
                <Square className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Cancelar</span>
              </button>
            )}
            <button
              type="submit"
              disabled={loading}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-[#D4AF37] px-5 py-2.5 text-sm font-semibold text-[#0A0B0E] transition-colors hover:bg-[#E5C158] disabled:opacity-60 cursor-pointer whitespace-nowrap"
            >
              <Play className="h-4 w-4" aria-hidden="true" />
              <span>
                {loading && pendingCount !== null
                  ? `Comparando em ${formatIntPtBr(pendingCount)} simulações...`
                  : 'Comparar Configurações'}
              </span>
            </button>
          </div>
        </div>

        {loading && pendingCount !== null && (
          <div
            aria-live="polite"
            className="rounded-lg border border-[#D4AF37]/30 bg-[#D4AF37]/8 px-4 py-3 text-xs text-[#E5C158]"
          >
            Executando comparação de {drafts.length} configuração(ões) em{' '}
            {formatIntPtBr(pendingCount)} simulações no motor {engineLabel}...
          </div>
        )}
      </form>

      {result && (
        <div className="space-y-6">
          <SaveSimulationPanel
            engineExecutionId={result.comparison_id}
            simulationKind="compare"
            lotteryName={bounds.lotteryName}
            idToken={idToken}
            onRequireAuth={onRequireAuth}
            onOpenHistory={onOpenHistory}
            persistenceAvailable={result.persistenceAvailable}
            receiptStatus={result.receiptStatus}
            receiptReason={result.receiptReason}
            receiptMessage={result.receiptMessage}
          />

          <section className="rounded-xl border border-white/8 bg-[#12141A] p-5 space-y-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
                  Metodologia de Fluxo &amp; Quadro Comparativo
                </h3>
                <p className="mt-0.5 text-xs text-neutral-400">
                  {result.same_draw_stream_for_comparison
                    ? 'Fluxo compartilhado (pareado): todas as configurações enfrentaram exatamente os mesmos sorteios.'
                    : 'Fluxos independentes: cada configuração utilizou sequência própria derivada determinística por SHA-256.'}
                </p>
              </div>
              <span className="font-mono-tabular text-xs text-[#E5C158]">
                {result.comparison_methodology}
              </span>
            </div>

            <CompareConfigMetricsChart configurations={result.configurations} />

            <div className="overflow-x-auto border-t border-white/8 pt-3">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/8 text-neutral-400">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Configuração</th>
                    <th className="py-2 px-3 font-medium">Dezenas</th>
                    <th className="py-2 px-3 font-medium">Média Obs.</th>
                    <th className="py-2 px-3 font-medium">Média Teór.</th>
                    <th className="py-2 px-3 font-medium">Desvio Padrão</th>
                    <th className="py-2 px-3 font-medium">TVD</th>
                    <th className="py-2 px-3 font-medium">Seed Usada</th>
                    <th className="py-2 pl-3 text-right font-medium">Tempo</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/6">
                  {result.configurations.map((cfg) => (
                    <tr key={cfg.execution_id}>
                      <td className="py-2.5 pr-3 font-medium text-[#F1F2F4]">
                        {cfg.configuration.name}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-neutral-300">
                        {cfg.configuration.chosen_count}
                        {cfg.configuration.reference_bet
                          ? ` (${cfg.configuration.reference_bet.map((n) => String(n).padStart(2, '0')).join(' ')})`
                          : ' (canônica)'}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-[#E5C158]">
                        {formatDecimalPtBr(cfg.hit_statistics.mean, 4)}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-neutral-300">
                        {formatDecimalPtBr(cfg.hit_statistics.theoretical_mean, 4)}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-neutral-300">
                        {formatDecimalPtBr(cfg.hit_statistics.std_dev, 4)}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-neutral-300">
                        {formatDecimalPtBr(cfg.theoretical_comparison.total_variation_distance, 5)}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-neutral-400">
                        {cfg.seed_used}
                      </td>
                      <td className="py-2.5 pl-3 text-right font-mono-tabular text-neutral-400">
                        {formatDecimalPtBr(cfg.processing_time_seconds, 3)} s
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {result.derived_seeds.length > 0 && (
            <section className="rounded-xl border border-white/8 bg-[#12141A] p-5 space-y-3">
              <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
                Seeds Derivadas por Separação de Domínio ({result.seed_derivation_method})
              </h3>
              <div className="overflow-x-auto border-t border-white/8 pt-3">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/8 text-neutral-400">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Índice</th>
                      <th className="py-2 px-3 font-medium">Configuração</th>
                      <th className="py-2 px-3 font-medium">Seed Derivada</th>
                      <th className="py-2 pl-3 text-right font-medium">Domínio</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/6">
                    {result.derived_seeds.map((ds) => (
                      <tr key={ds.config_index}>
                        <td className="py-2 pr-3 font-mono-tabular text-neutral-400">
                          #{ds.config_index}
                        </td>
                        <td className="py-2 px-3 text-neutral-200">{ds.name}</td>
                        <td className="py-2 px-3 font-mono-tabular text-[#E5C158]">
                          {ds.derived_seed}
                        </td>
                        <td className="py-2 pl-3 text-right font-mono-tabular text-neutral-400">
                          {ds.domain}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Detalhamento individual por configuração */}
          <section className="rounded-xl border border-white/8 bg-[#12141A] p-5 space-y-3">
            <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
              Distribuição de Acertos e Assinatura por Configuração
            </h3>
            <div className="divide-y divide-white/8 border-t border-white/8">
              {result.configurations.map((cfg, idx) => {
                const isOpen = expandedConfigIdx === idx;
                return (
                  <div key={cfg.execution_id} className="py-3">
                    <button
                      type="button"
                      onClick={() => setExpandedConfigIdx(isOpen ? null : idx)}
                      className="flex w-full min-h-[40px] items-center justify-between gap-3 text-left cursor-pointer"
                    >
                      <div>
                        <span className="text-sm font-medium text-[#F1F2F4]">
                          {cfg.configuration.name}
                        </span>
                        <span className="ml-2 font-mono-tabular text-xs text-neutral-400">
                          {cfg.configuration.chosen_count} dezenas · SHA-256:{' '}
                          {cfg.reproducibility_signature.slice(0, 12)}…
                        </span>
                      </div>
                      {isOpen ? (
                        <ChevronUp className="h-4 w-4 text-neutral-400" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="h-4 w-4 text-neutral-400" aria-hidden="true" />
                      )}
                    </button>

                    {isOpen && (
                      <div className="mt-4 space-y-4">
                        <div className="text-xs text-neutral-400 space-y-1">
                          <p>
                            Execution ID:{' '}
                            <span className="font-mono-tabular text-neutral-200">
                              {cfg.execution_id}
                            </span>
                          </p>
                          <p>
                            Assinatura SHA-256:{' '}
                            <span className="font-mono-tabular text-neutral-200 break-all">
                              {cfg.reproducibility_signature}
                            </span>
                          </p>
                        </div>

                        <HitDistributionComparisonChart
                          rows={cfg.hit_distribution}
                          title={`Distribuição de Acertos — ${cfg.configuration.name}`}
                        />

                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs">
                            <thead className="border-b border-white/8 text-neutral-400">
                              <tr>
                                <th className="py-2 pr-3 font-medium">Acertos</th>
                                <th className="py-2 px-3 font-medium">Simulado</th>
                                <th className="py-2 px-3 font-medium">Freq. (%)</th>
                                <th className="py-2 px-3 font-medium">Teórico (%)</th>
                                <th className="py-2 pl-3 text-right font-medium">IC Recomendado</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-white/6">
                              {cfg.hit_distribution.map((row) => (
                                <tr key={row.hits}>
                                  <td className="py-1.5 pr-3 font-mono-tabular text-[#E5C158]">
                                    {row.hits}
                                  </td>
                                  <td className="py-1.5 px-3 font-mono-tabular text-neutral-200">
                                    {formatIntPtBr(row.simulated_count)}
                                  </td>
                                  <td className="py-1.5 px-3 font-mono-tabular text-neutral-200">
                                    {formatPercentagePtBr(row.simulated_percentage, 4)}
                                  </td>
                                  <td className="py-1.5 px-3 font-mono-tabular text-neutral-400">
                                    {formatPercentagePtBr(row.theoretical_percentage, 4)}
                                  </td>
                                  <td className="py-1.5 pl-3 text-right font-mono-tabular text-neutral-300 whitespace-nowrap">
                                    [{(row.confidence_interval.recommended_lower * 100).toFixed(3)}%,{' '}
                                    {(row.confidence_interval.recommended_upper * 100).toFixed(3)}%]
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          <ReproducibilityAuditCard
            moduleLabel="Comparador Monte Carlo"
            executionSource={result.execution_source}
            executionOrComparisonId={result.comparison_id}
            lotteryCode={result.lottery_code}
            numSimulations={result.num_simulations}
            seedText={result.seedText}
            signature={result.configurations[0]?.reproducibility_signature ?? ''}
            rngAlgorithm={result.rng_algorithm}
            rngGeneratorId={result.rng_generator_id}
            engineVersion={result.engine_version}
            pythonVersion={result.python_version}
            pythonImplementation={result.python_implementation}
            executedAtUtc={result.executed_at_utc}
            executionTimeSeconds={result.execution_time_seconds}
            peakTracedMemoryBytes={result.peak_traced_memory_bytes}
            trackMemoryEnabled={result.track_memory_enabled}
            reproducibilityNotice={result.reproducibility_notice}
            independenceAxiomNotice={result.independence_axiom_notice}
            monteCarloDisclaimer={result.monte_carlo_disclaimer}
            extraAuditLines={result.configurations.map(
              (c) => `Config [${c.configuration.name}]: seed=${c.seed_used} | sig=${c.reproducibility_signature}`
            )}
          />
        </div>
      )}
    </div>
  );
};

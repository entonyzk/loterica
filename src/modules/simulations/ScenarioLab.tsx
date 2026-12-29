import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, FlaskConical, Play, ShieldAlert, Square } from 'lucide-react';
import { ConfigurationsEditor } from './ConfigurationsEditor';
import { ReproducibilityAuditCard } from './ReproducibilityAuditCard';
import { SaveSimulationPanel } from './SaveSimulationPanel';
import { ScenarioCostCoverageChart } from './SimulationCharts';
import type {
  CatalogTariffVersion,
  ConfidenceLevelOption,
  ModalityBounds,
  ScenarioCompareRequest,
  ScenarioCompareResponse,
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
  formatBrlFromCents,
  formatDecimalPtBr,
  formatIntPtBr,
  formatPercentagePtBr,
  isValidIso8601DateInput,
  mapSimulationHttpError,
  parseObservationPointsInput,
  resolveTariffPreviewForDate,
  validateCompareConfigDrafts,
  validateDecimalSeedInput,
} from './simulation-utils';

interface ScenarioLabProps {
  bounds: ModalityBounds;
  engineMode?: SimulationEngineMode;
  tariffVersions: CatalogTariffVersion[];
  idToken: string | null;
  isAdmin: boolean;
  onRequireAuth: () => void;
  onOpenHistory?: () => void;
}

const SCENARIO_PRESETS = [1_000, 10_000, 50_000, 100_000, 250_000];

export const ScenarioLab: React.FC<ScenarioLabProps> = ({
  bounds,
  engineMode = 'local',
  tariffVersions,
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
  const [referenceDateText, setReferenceDateText] = useState('');
  const [confidenceLevel, setConfidenceLevel] = useState<ConfidenceLevelOption>(0.95);
  const [observationPointsText, setObservationPointsText] = useState('');
  const [independentStreams, setIndependentStreams] = useState(false);
  const [trackMemory, setTrackMemory] = useState(false);

  const [loading, setLoading] = useState(false);
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<SimulationApiErrorInfo | null>(null);
  const [result, setResult] = useState<ScenarioCompareResponse | null>(null);
  const [cancelledNotice, setCancelledNotice] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  const engineLabel = engineMode === 'local' ? 'local Node.js' : 'Python FastAPI';
  const endpoint =
    engineMode === 'local' ? '/api/scenarios/local/compare' : '/api/scenarios/compare';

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

  const tariffPreview = useMemo(
    () => resolveTariffPreviewForDate(tariffVersions, referenceDateText),
    [tariffVersions, referenceDateText]
  );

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
        `A quantidade de simulações no Laboratório de Cenários deve estar entre 1 e ${formatIntPtBr(
          MAX_HTTP_SYNC_COMPARE_SIMULATIONS
        )}.`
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

    const trimmedDate = referenceDateText.trim();
    if (trimmedDate && !isValidIso8601DateInput(trimmedDate)) {
      setValidationError(
        'Data de referência inválida. Utilize formato ISO 8601 (ex.: 2025-07-10).'
      );
      return;
    }

    // Contrato estrito: NUNCA enviar bet_cost_cents ou sobrescrita manual de tarifa.
    const payload: ScenarioCompareRequest = {
      lotteryCode: bounds.lotteryCode,
      configurations: cfgCheck.items,
      numSimulations: parsedNumSimulations,
      confidenceLevel,
      independentStreams,
      ...(parsedBatchSize !== undefined ? { batchSize: parsedBatchSize } : {}),
      ...(seedCheck.seed !== undefined ? { seed: seedCheck.seed } : {}),
      ...(obsCheck.points !== undefined ? { observationPoints: obsCheck.points } : {}),
      ...(trimmedDate ? { referenceDate: trimmedDate } : {}),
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

      setResult(json as ScenarioCompareResponse);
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
            : 'Falha de rede ao consultar o Laboratório de Cenários.',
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
              Módulo 03 · Laboratório de Cenários ({bounds.lotteryName})
            </h2>
            <p className="mt-0.5 text-xs text-neutral-400">
              Integra simulação Monte Carlo pareada, cobertura combinatória exata sem materialização,
              análise de sobreposição e tarifas oficiais históricas do PostgreSQL.
            </p>
          </div>
          <FlaskConical className="h-5 w-5 text-[#E5C158] shrink-0" aria-hidden="true" />
        </div>

        {/* Estado da Tarifa Oficial PostgreSQL (somente leitura) */}
        <div className="rounded-lg border border-white/8 bg-[#0D0F14] p-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-neutral-200">
              Tarifa Oficial no PostgreSQL (somente leitura — sem edição manual)
            </span>
            {tariffPreview ? (
              <span className="font-mono-tabular text-[#E5C158]">
                Aposta simples: {formatBrlFromCents(tariffPreview.simpleBetPriceCents)} · v
                {tariffPreview.versionNumber}
              </span>
            ) : (
              <span className="font-mono-tabular text-amber-300">
                Sem tarifa verificada vigente para esta data
              </span>
            )}
          </div>
          <p className="mt-1 text-[11px] text-neutral-400">
            {tariffPreview
              ? `Fonte: ${tariffPreview.officialSource}`
              : 'Se não houver tarifa oficial verificada na data selecionada, o Laboratório informará indisponibilidade financeira sem inventar valores.'}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1.5 md:col-span-2">
            <label
              htmlFor="scn-num-simulations"
              className="block text-xs font-medium text-neutral-300"
            >
              Simulações por Cenário (1 .. {formatIntPtBr(MAX_HTTP_SYNC_COMPARE_SIMULATIONS)})
            </label>
            <input
              id="scn-num-simulations"
              type="text"
              inputMode="numeric"
              value={numSimulationsText}
              onChange={(e) => setNumSimulationsText(e.target.value)}
              className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 font-mono-tabular text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
            />
            <div className="flex flex-wrap gap-1.5 pt-1">
              {SCENARIO_PRESETS.map((preset) => (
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
            <label htmlFor="scn-reference-date" className="block text-xs font-medium text-neutral-300">
              Data de Referência Tarifária (ISO)
            </label>
            <input
              id="scn-reference-date"
              type="date"
              value={referenceDateText}
              onChange={(e) => setReferenceDateText(e.target.value)}
              className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 font-mono-tabular text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
            />
            <p className="text-[11px] text-neutral-500">
              Vazio = tarifa vigente na data atual UTC.
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="scn-seed" className="block text-xs font-medium text-neutral-300">
              Seed Base Opcional
            </label>
            <input
              id="scn-seed"
              type="text"
              inputMode="numeric"
              value={seedText}
              onChange={(e) => setSeedText(e.target.value)}
              className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 font-mono-tabular text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
              placeholder="Vazio = gerar automática"
            />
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
            <label htmlFor="scn-confidence" className="block text-xs font-medium text-neutral-300">
              Nível de Confiança (IC)
            </label>
            <select
              id="scn-confidence"
              value={String(confidenceLevel)}
              onChange={(e) => setConfidenceLevel(Number(e.target.value) as ConfidenceLevelOption)}
              className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 font-mono-tabular text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
            >
              <option value="0.9">90% (α = 0,10)</option>
              <option value="0.95">95% (α = 0,05)</option>
              <option value="0.99">99% (α = 0,01)</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="scn-obs-points" className="block text-xs font-medium text-neutral-300">
              Pontos de Observação / Lote
            </label>
            <div className="grid grid-cols-2 gap-2">
              <input
                id="scn-obs-points"
                type="text"
                value={observationPointsText}
                onChange={(e) => setObservationPointsText(e.target.value)}
                aria-label="Pontos de observação do laboratório de cenários"
                className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-2.5 py-2 font-mono-tabular text-xs text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
                placeholder="Checkpoints"
              />
              <input
                id="scn-batch-size"
                type="text"
                inputMode="numeric"
                value={batchSizeText}
                onChange={(e) => setBatchSizeText(e.target.value)}
                aria-label="Tamanho do lote do laboratório de cenários"
                className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-2.5 py-2 font-mono-tabular text-xs text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
                placeholder="Batch"
              />
            </div>
          </div>

          <div className="flex flex-col justify-end gap-2">
            <label className="inline-flex min-h-[40px] items-center gap-2.5 text-xs text-neutral-200 cursor-pointer">
              <input
                type="checkbox"
                checked={independentStreams}
                onChange={(e) => setIndependentStreams(e.target.checked)}
                className="h-4 w-4 accent-[#D4AF37]"
              />
              <span>Fluxos independentes (derived seeds)</span>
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
                Erro no Laboratório de Cenários ({apiError.code}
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
            Execução do Laboratório de Cenários cancelada pelo usuário.
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/8 pt-4">
          <p className="text-xs text-neutral-400">
            Cobertura combinatória exata, sobreposição e tarifas verificadas calculadas no servidor
            ({engineLabel}).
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
                  ? `Analisando cenários em ${formatIntPtBr(pendingCount)} simulações...`
                  : 'Executar Laboratório de Cenários'}
              </span>
            </button>
          </div>
        </div>

        {loading && pendingCount !== null && (
          <div
            aria-live="polite"
            className="rounded-lg border border-[#D4AF37]/30 bg-[#D4AF37]/8 px-4 py-3 text-xs text-[#E5C158]"
          >
            Processando cenário completo ({drafts.length} configurações ×{' '}
            {formatIntPtBr(pendingCount)} simulações) no motor {engineLabel} com análise
            combinatória e tarifária...
          </div>
        )}
      </form>

      {result && (
        <div className="space-y-6">
          <SaveSimulationPanel
            engineExecutionId={result.comparison_id}
            simulationKind="scenario_lab"
            lotteryName={bounds.lotteryName}
            idToken={idToken}
            onRequireAuth={onRequireAuth}
            onOpenHistory={onOpenHistory}
            persistenceAvailable={result.persistenceAvailable}
            receiptStatus={result.receiptStatus}
            receiptReason={result.receiptReason}
            receiptMessage={result.receiptMessage}
          />

          {/* 1. Comparativo Teórico vs Simulado */}
          <section className="rounded-xl border border-white/8 bg-[#12141A] p-5 space-y-4">
            <div>
              <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
                1. Comparativo Teórico vs. Simulado ({result.comparison_methodology})
              </h3>
              <p className="mt-0.5 text-xs text-neutral-400">
                {result.same_draw_stream_for_comparison
                  ? 'Comparação pareada sobre a mesma sequência exata de sorteios simulados.'
                  : 'Comparação em fluxos independentes derivados deterministicamente da seed base.'}
              </p>
            </div>

            <ScenarioCostCoverageChart
              results={result.individual_results}
              costAvailable={result.cost_analysis.cost_available}
            />

            <div className="overflow-x-auto border-t border-white/8 pt-3">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/8 text-neutral-400">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Cenário</th>
                    <th className="py-2 px-3 font-medium">Dezenas</th>
                    <th className="py-2 px-3 font-medium">Comb. Simples Eq.</th>
                    <th className="py-2 px-3 font-medium">Média Acertos (Obs/Teór)</th>
                    <th className="py-2 px-3 font-medium">TVD</th>
                    <th className="py-2 pl-3 text-right font-medium">Máx. Desvio</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/6">
                  {result.theoretical_and_simulated_comparison.map((row) => (
                    <tr key={row.name}>
                      <td className="py-2.5 pr-3 font-medium text-[#F1F2F4]">{row.name}</td>
                      <td className="py-2.5 px-3 font-mono-tabular text-neutral-300">
                        {row.chosen_count}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-[#E5C158]">
                        {formatIntPtBr(row.equivalent_simple_combinations)}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-neutral-200">
                        {formatDecimalPtBr(row.observed_mean_hits, 4)} /{' '}
                        {formatDecimalPtBr(row.theoretical_mean_hits, 4)}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-neutral-300">
                        {formatDecimalPtBr(row.total_variation_distance, 5)}
                      </td>
                      <td className="py-2.5 pl-3 text-right font-mono-tabular text-neutral-300">
                        {formatDecimalPtBr(row.max_absolute_difference, 5)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* 2. Cobertura Combinatória Exata */}
          <section className="rounded-xl border border-white/8 bg-[#12141A] p-5 space-y-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
                  2. Cobertura Combinatória Exata (Sem Materialização)
                </h3>
                <p className="mt-0.5 text-xs text-neutral-400">
                  {result.coverage_analysis.coverage_vs_guarantee_notice}
                </p>
              </div>
              <span className="font-mono-tabular text-xs text-neutral-400">
                Espaço total: {Number(result.coverage_analysis.total_draw_space_combinations).toLocaleString('pt-BR')}
              </span>
            </div>

            {result.coverage_analysis.canonical_symmetry_notice && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-950/15 p-3.5 text-xs text-amber-200">
                {result.coverage_analysis.canonical_symmetry_notice}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs border-t border-white/8 pt-4">
              <div>
                <p className="text-neutral-500">Status da Cobertura Conjunta</p>
                <p className="mt-0.5 font-medium text-[#F1F2F4]">
                  {result.coverage_analysis.ensemble_coverage.is_determined
                    ? 'Determinada (Inclusão-Exclusão)'
                    : 'Não determinada (há config. canônica)'}
                </p>
              </div>
              <div>
                <p className="text-neutral-500">Soma Nominal de Comb. Simples</p>
                <p className="mt-0.5 font-mono-tabular text-neutral-200">
                  {formatIntPtBr(
                    result.coverage_analysis.ensemble_coverage.nominal_equivalent_simple_combinations
                  )}
                </p>
              </div>
              <div>
                <p className="text-neutral-500">Subconjuntos Distintos Cobertos</p>
                <p className="mt-0.5 font-mono-tabular text-[#E5C158]">
                  {result.coverage_analysis.ensemble_coverage.distinct_covered_drawn_subsets_count !==
                  null
                    ? `${formatIntPtBr(
                        result.coverage_analysis.ensemble_coverage.distinct_covered_drawn_subsets_count
                      )} (${formatPercentagePtBr(
                        result.coverage_analysis.ensemble_coverage.ensemble_space_coverage_percentage,
                        6
                      )})`
                    : 'Indeterminado'}
                </p>
              </div>
              <div>
                <p className="text-neutral-500">Garantia de Acerto</p>
                <p className="mt-0.5 font-medium text-neutral-200">
                  {result.coverage_analysis.ensemble_coverage.guarantees_win
                    ? 'Sim'
                    : 'Não (jamais garante prêmio)'}
                </p>
              </div>
            </div>

            <div className="overflow-x-auto border-t border-white/8 pt-3">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/8 text-neutral-400">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Cenário</th>
                    <th className="py-2 px-3 font-medium">C(k, s)</th>
                    <th className="py-2 px-3 font-medium">Cobertura do Espaço</th>
                    <th className="py-2 px-3 font-medium">P(Faixa Principal)</th>
                    <th className="py-2 px-3 font-medium">P(≥ 1 Faixa Premiada)</th>
                    <th className="py-2 pl-3 text-right font-medium">Garante?</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/6">
                  {result.coverage_analysis.per_configuration.map((cov) => (
                    <tr key={cov.name}>
                      <td className="py-2.5 pr-3 font-medium text-[#F1F2F4]">{cov.name}</td>
                      <td className="py-2.5 px-3 font-mono-tabular text-neutral-200">
                        {formatIntPtBr(cov.equivalent_simple_combinations)}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-[#E5C158]">
                        {formatPercentagePtBr(cov.space_coverage_percentage, 6)}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-neutral-300">
                        {cov.main_prize_odds_one_in
                          ? `1 em ${Number(cov.main_prize_odds_one_in).toLocaleString('pt-BR')}`
                          : formatPercentagePtBr(cov.main_prize_probability * 100, 6)}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-neutral-300">
                        {formatPercentagePtBr(cov.any_prize_probability * 100, 4)}
                      </td>
                      <td className="py-2.5 pl-3 text-right font-mono-tabular text-neutral-400">
                        {cov.guarantees_win ? 'Sim' : 'Não'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* 3. Sobreposição & Redundância */}
          <section className="rounded-xl border border-white/8 bg-[#12141A] p-5 space-y-4">
            <div>
              <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
                3. Análise de Sobreposição e Redundância
              </h3>
              <p className="mt-0.5 text-xs text-neutral-400">{result.overlap_analysis.note}</p>
            </div>

            {result.overlap_analysis.explicit_combinations_analysis && (
              <div className="space-y-4 border-t border-white/8 pt-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
                  <div>
                    <p className="text-neutral-500">Apostas Explícitas Distintas</p>
                    <p className="mt-0.5 font-mono-tabular text-sm text-[#F1F2F4]">
                      {result.overlap_analysis.explicit_combinations_analysis.distinct_bets_count} /{' '}
                      {result.overlap_analysis.explicit_combinations_analysis.submitted_bets_count}
                    </p>
                  </div>
                  <div>
                    <p className="text-neutral-500">Redundância Combinatória</p>
                    <p className="mt-0.5 font-mono-tabular text-sm text-[#E5C158]">
                      {formatPercentagePtBr(
                        result.overlap_analysis.explicit_combinations_analysis.summary_metrics
                          .redundancy_percentage,
                        4
                      )}
                    </p>
                  </div>
                  <div>
                    <p className="text-neutral-500">Jaccard Médio Par-a-Par</p>
                    <p className="mt-0.5 font-mono-tabular text-sm text-neutral-200">
                      {formatDecimalPtBr(
                        result.overlap_analysis.explicit_combinations_analysis.summary_metrics
                          .average_pairwise_jaccard_similarity,
                        4
                      )}
                    </p>
                  </div>
                  <div>
                    <p className="text-neutral-500">Dezenas Comuns em Todas</p>
                    <p className="mt-0.5 font-mono-tabular text-sm text-neutral-200">
                      {result.overlap_analysis.explicit_combinations_analysis.shared_numbers_all
                        .length > 0
                        ? result.overlap_analysis.explicit_combinations_analysis.shared_numbers_all
                            .map((n) => String(n).padStart(2, '0'))
                            .join(' ')
                        : 'Nenhuma'}
                    </p>
                  </div>
                </div>

                {result.overlap_analysis.explicit_combinations_analysis.pairwise_intersections
                  .length > 0 && (
                  <div className="overflow-x-auto border-t border-white/8 pt-3">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-white/8 text-neutral-400">
                        <tr>
                          <th className="py-2 pr-3 font-medium">Par Comparado</th>
                          <th className="py-2 px-3 font-medium">Dezenas em Comum</th>
                          <th className="py-2 px-3 font-medium">Jaccard</th>
                          <th className="py-2 px-3 font-medium">Sobreposição Média</th>
                          <th className="py-2 pl-3 text-right font-medium">Subconjuntos Comuns</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/6">
                        {result.overlap_analysis.explicit_combinations_analysis.pairwise_intersections.map(
                          (pair) => (
                            <tr key={`${pair.first_name}-${pair.second_name}`}>
                              <td className="py-2 pr-3 text-neutral-200">
                                {pair.first_name} ↔ {pair.second_name}
                              </td>
                              <td className="py-2 px-3 font-mono-tabular text-neutral-300">
                                {pair.shared_count} (
                                {pair.shared_numbers
                                  .map((n) => String(n).padStart(2, '0'))
                                  .join(' ') || '—'}
                                )
                              </td>
                              <td className="py-2 px-3 font-mono-tabular text-neutral-300">
                                {formatDecimalPtBr(pair.jaccard_similarity, 4)}
                              </td>
                              <td className="py-2 px-3 font-mono-tabular text-[#E5C158]">
                                {formatPercentagePtBr(pair.average_overlap_pct, 2)}
                              </td>
                              <td className="py-2 pl-3 text-right font-mono-tabular text-neutral-300">
                                {formatIntPtBr(pair.shared_drawn_subsets_count)}
                              </td>
                            </tr>
                          )
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* 4. Análise Financeira Oficial */}
          <section className="rounded-xl border border-white/8 bg-[#12141A] p-5 space-y-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
                  4. Análise Financeira Oficial (Tarifas PostgreSQL)
                </h3>
                <p className="mt-0.5 text-xs text-neutral-400">
                  Data de referência aplicada: {result.cost_analysis.reference_datetime_utc}
                </p>
              </div>
              {result.cost_analysis.cost_available && result.cost_analysis.tariff_applied && (
                <span className="font-mono-tabular text-xs text-[#E5C158]">
                  Tarifa v{result.cost_analysis.tariff_applied.version_number} · Aposta simples{' '}
                  {formatBrlFromCents(result.cost_analysis.tariff_applied.simple_bet_price_cents)}
                </span>
              )}
            </div>

            {!result.cost_analysis.cost_available ? (
              <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/35 bg-amber-950/20 p-4 text-xs text-amber-200">
                <ShieldAlert
                  className="h-4 w-4 shrink-0 text-amber-400 mt-0.5"
                  aria-hidden="true"
                />
                <div>
                  <p className="font-semibold text-amber-100">Custo oficial indisponível</p>
                  <p className="mt-1 leading-relaxed">
                    {result.cost_analysis.cost_unavailable_reason ??
                      'Não há tarifa oficial verificada cadastrada para a data de referência informada. Nenhum preço foi estimado ou inventado.'}
                  </p>
                </div>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-3 border-t border-white/8 pt-4 sm:grid-cols-3 text-xs">
                  <div>
                    <p className="text-neutral-500">Custo Total Agregado do Cenário</p>
                    <p className="mt-0.5 font-mono-tabular text-base font-semibold text-[#E5C158]">
                      {result.cost_analysis.total_all_configurations_cost_formatted}
                    </p>
                  </div>
                  <div>
                    <p className="text-neutral-500">Linha de Base Comparativa</p>
                    <p className="mt-0.5 font-medium text-neutral-200">
                      {result.cost_analysis.baseline_configuration ?? '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-neutral-500">Fonte Tarifária Verificada</p>
                    <p className="mt-0.5 text-neutral-300">
                      {result.cost_analysis.tariff_applied?.official_source ?? '—'}
                    </p>
                  </div>
                </div>

                <div className="overflow-x-auto border-t border-white/8 pt-3">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-white/8 text-neutral-400">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Cenário</th>
                        <th className="py-2 px-3 font-medium">Comb. Simples Eq.</th>
                        <th className="py-2 px-3 font-medium">Valor Unitário</th>
                        <th className="py-2 px-3 font-medium">Custo Total</th>
                        <th className="py-2 px-3 font-medium">Delta vs. Base</th>
                        <th className="py-2 pl-3 text-right font-medium">Razão de Custo</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/6">
                      {result.cost_analysis.strategy_comparisons.map((costRow) => (
                        <tr key={costRow.name}>
                          <td className="py-2.5 pr-3 font-medium text-[#F1F2F4]">
                            {costRow.name}
                          </td>
                          <td className="py-2.5 px-3 font-mono-tabular text-neutral-300">
                            {formatIntPtBr(costRow.equivalent_simple_combinations)}
                          </td>
                          <td className="py-2.5 px-3 font-mono-tabular text-neutral-300">
                            {costRow.simple_bet_price_formatted ?? 'Indisponível'}
                          </td>
                          <td className="py-2.5 px-3 font-mono-tabular text-[#E5C158]">
                            {costRow.total_cost_formatted ?? 'Indisponível'}
                          </td>
                          <td className="py-2.5 px-3 font-mono-tabular text-neutral-300">
                            {costRow.cost_delta_vs_baseline_cents !== undefined &&
                            costRow.cost_delta_vs_baseline_cents !== null
                              ? `${costRow.cost_delta_vs_baseline_cents >= 0 ? '+' : ''}${formatBrlFromCents(
                                  costRow.cost_delta_vs_baseline_cents
                                )}`
                              : '—'}
                          </td>
                          <td className="py-2.5 pl-3 text-right font-mono-tabular text-neutral-300">
                            {costRow.cost_ratio_vs_baseline !== undefined &&
                            costRow.cost_ratio_vs_baseline !== null
                              ? `${formatDecimalPtBr(costRow.cost_ratio_vs_baseline, 2)}×`
                              : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>

          {/* 5. Avisos Metodológicos & Auditoria */}
          <section className="rounded-xl border border-white/8 bg-[#12141A] p-5 space-y-2.5 text-xs leading-relaxed text-neutral-400">
            <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
              5. Avisos Metodológicos Consolidados
            </h3>
            {Object.entries(result.methodological_notices).map(([key, msg]) => (
              <p key={key}>
                <span className="font-medium text-neutral-200">{key}: </span>
                {msg}
              </p>
            ))}
          </section>

          <ReproducibilityAuditCard
            moduleLabel="Laboratório de Cenários"
            executionSource={result.execution_source}
            executionOrComparisonId={result.comparison_id}
            lotteryCode={result.lottery_code}
            numSimulations={result.num_simulations}
            seedText={result.seedText}
            seedAutoGenerated={result.seed_auto_generated}
            signature={result.reproducibility_signature}
            rngAlgorithm={result.rng_algorithm}
            rngGeneratorId={result.rng_generator_id}
            engineVersion={result.engine_version}
            scenarioLabVersion={result.scenario_lab_version}
            pythonVersion={result.python_version}
            pythonImplementation={result.python_implementation}
            executedAtUtc={result.executed_at_utc}
            executionTimeSeconds={result.execution_time_seconds}
            peakTracedMemoryBytes={result.peak_traced_memory_bytes}
            trackMemoryEnabled={result.track_memory_enabled}
            reproducibilityNotice={result.methodological_notices.reproducibility}
            independenceAxiomNotice={result.methodological_notices.independence_axiom}
            monteCarloDisclaimer={result.methodological_notices.monte_carlo_disclaimer}
          />
        </div>
      )}
    </div>
  );
};

import React, { useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowUpDown, Play, RotateCcw, Square } from 'lucide-react';
import {
  ConvergenceCurveChart,
  HitDistributionComparisonChart,
  NumberFrequencySimulationChart,
  ParityComparisonChart,
} from './SimulationCharts';
import { ReproducibilityAuditCard } from './ReproducibilityAuditCard';
import { SaveSimulationPanel } from './SaveSimulationPanel';
import type {
  ConfidenceLevelOption,
  ModalityBounds,
  MonteCarloSimulateRequest,
  MonteCarloSimulateResponse,
  NumberFrequencyRow,
  SimulationApiErrorInfo,
  SimulationEngineMode,
} from './simulation-types';
import {
  ADMIN_MAX_TRACK_MEMORY_SIMULATIONS,
  MAX_HTTP_SYNC_SINGLE_SIMULATIONS,
  MAX_SIMULATION_BATCH_SIZE,
  formatDecimalPtBr,
  formatIntPtBr,
  formatPercentagePtBr,
  mapSimulationHttpError,
  parseObservationPointsInput,
  parseReferenceBetInput,
  validateDecimalSeedInput,
} from './simulation-utils';

interface MonteCarloSimulatorProps {
  bounds: ModalityBounds;
  engineMode?: SimulationEngineMode;
  idToken: string | null;
  isAdmin: boolean;
  onRequireAuth: () => void;
  onOpenHistory?: () => void;
}

type BetEvaluationMode = 'none' | 'count' | 'bet';
type FreqSortKey = 'number' | 'simulated_count' | 'absolute_difference';

const SIMULATION_PRESETS = [1_000, 10_000, 50_000, 100_000, 250_000];

export const MonteCarloSimulator: React.FC<MonteCarloSimulatorProps> = ({
  bounds,
  engineMode = 'local',
  idToken,
  isAdmin,
  onRequireAuth,
  onOpenHistory,
}) => {
  const [numSimulationsText, setNumSimulationsText] = useState('10000');
  const [batchSizeText, setBatchSizeText] = useState('');
  const [seedText, setSeedText] = useState('');
  const [betMode, setBetMode] = useState<BetEvaluationMode>('count');
  const [chosenCountText, setChosenCountText] = useState(String(bounds.minNumbersToChoose));
  const [referenceBetText, setReferenceBetText] = useState('');
  const [considerOrder, setConsiderOrder] = useState(false);
  const [confidenceLevel, setConfidenceLevel] = useState<ConfidenceLevelOption>(0.95);
  const [observationPointsText, setObservationPointsText] = useState('');
  const [trackMemory, setTrackMemory] = useState(false);

  const [loading, setLoading] = useState(false);
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<SimulationApiErrorInfo | null>(null);
  const [result, setResult] = useState<MonteCarloSimulateResponse | null>(null);

  const [numberFilter, setNumberFilter] = useState('');
  const [freqSortKey, setFreqSortKey] = useState<FreqSortKey>('number');
  const [freqSortAsc, setFreqSortAsc] = useState(true);
  const [selectedPosition, setSelectedPosition] = useState(1);
  const [cancelledNotice, setCancelledNotice] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  const engineLabel = engineMode === 'local' ? 'local Node.js' : 'Python FastAPI';
  const endpoint =
    engineMode === 'local' ? '/api/simulations/local/monte-carlo' : '/api/simulations/monte-carlo';

  React.useEffect(() => {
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

  const parsedNumSimulations = useMemo(() => {
    const trimmed = numSimulationsText.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const val = Number(trimmed);
    return Number.isSafeInteger(val) ? val : null;
  }, [numSimulationsText]);

  const trackMemoryAllowed =
    isAdmin &&
    parsedNumSimulations !== null &&
    parsedNumSimulations >= 1 &&
    parsedNumSimulations <= ADMIN_MAX_TRACK_MEMORY_SIMULATIONS;

  const handleModalitySyncReset = () => {
    setChosenCountText(String(bounds.minNumbersToChoose));
    setReferenceBetText('');
    setValidationError(null);
    setApiError(null);
    setResult(null);
  };

  React.useEffect(() => {
    handleModalitySyncReset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bounds.lotteryCode]);

  const handleSortToggle = (key: FreqSortKey) => {
    if (freqSortKey === key) {
      setFreqSortAsc((prev) => !prev);
    } else {
      setFreqSortKey(key);
      setFreqSortAsc(key === 'number');
    }
  };

  const sortedFilteredFrequencies = useMemo<NumberFrequencyRow[]>(() => {
    if (!result) return [];
    const filterNum = numberFilter.trim();
    const list = filterNum
      ? result.number_frequencies.filter((row) =>
          String(row.number).padStart(2, '0').includes(filterNum)
        )
      : [...result.number_frequencies];

    list.sort((a, b) => {
      let diff = 0;
      if (freqSortKey === 'number') {
        diff = a.number - b.number;
      } else if (freqSortKey === 'simulated_count') {
        diff = a.simulated_count - b.simulated_count;
      } else {
        diff = Math.abs(a.absolute_difference) - Math.abs(b.absolute_difference);
      }
      return freqSortAsc ? diff : -diff;
    });
    return list;
  }, [result, numberFilter, freqSortKey, freqSortAsc]);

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
      parsedNumSimulations > MAX_HTTP_SYNC_SINGLE_SIMULATIONS
    ) {
      setValidationError(
        `A quantidade de simulações deve ser um inteiro entre 1 e ${formatIntPtBr(MAX_HTTP_SYNC_SINGLE_SIMULATIONS)}.`
      );
      return;
    }

    let parsedBatchSize: number | undefined;
    if (batchSizeText.trim()) {
      if (!/^\d+$/.test(batchSizeText.trim())) {
        setValidationError('batchSize deve ser um número inteiro positivo.');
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

    let chosenCount: number | undefined;
    let referenceBet: number[] | undefined;

    if (betMode === 'count') {
      if (!/^\d+$/.test(chosenCountText.trim())) {
        setValidationError('Informe uma quantidade inteira de dezenas para avaliação.');
        return;
      }
      const k = Number(chosenCountText.trim());
      if (k < bounds.minNumbersToChoose || k > bounds.maxNumbersToChoose) {
        setValidationError(
          `Quantidade de dezenas (${k}) fora dos limites oficiais [${bounds.minNumbersToChoose}..${bounds.maxNumbersToChoose}] de ${bounds.lotteryName}.`
        );
        return;
      }
      chosenCount = k;
    } else if (betMode === 'bet') {
      const betCheck = parseReferenceBetInput(referenceBetText, bounds);
      if (!betCheck.valid) {
        setValidationError(betCheck.error);
        return;
      }
      referenceBet = betCheck.numbers;
      chosenCount = betCheck.numbers.length;
    }

    const payload: MonteCarloSimulateRequest = {
      lotteryCode: bounds.lotteryCode,
      numSimulations: parsedNumSimulations,
      considerOrder,
      confidenceLevel,
      ...(parsedBatchSize !== undefined ? { batchSize: parsedBatchSize } : {}),
      ...(seedCheck.seed !== undefined ? { seed: seedCheck.seed } : {}),
      ...(chosenCount !== undefined ? { chosenCount } : {}),
      ...(referenceBet !== undefined ? { referenceBet } : {}),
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

      setResult(json as MonteCarloSimulateResponse);
      setSelectedPosition(1);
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
            : 'Falha de rede ao consultar o servidor de simulações.',
      });
    } finally {
      abortControllerRef.current = null;
      setLoading(false);
      setPendingCount(null);
    }
  };

  const activePositionalGroup = useMemo(() => {
    if (!result?.positional_frequencies) return null;
    return (
      result.positional_frequencies.find((g) => g.position === selectedPosition) ??
      result.positional_frequencies[0] ??
      null
    );
  }, [result, selectedPosition]);

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleSubmit}
        className="rounded-xl border border-white/8 bg-[#12141A] p-5 space-y-5"
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
              Módulo 01 · Simulador Monte Carlo ({bounds.lotteryName})
            </h2>
            <p className="mt-0.5 text-xs text-neutral-400">
              Amostragem equiprovável sem reposição via motor {engineLabel} com seed determinística
              e intervalos de confiança binomiais (resultado experimental, sem poder preditivo).
            </p>
          </div>
          <button
            type="button"
            onClick={handleModalitySyncReset}
            disabled={loading}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/10 bg-[#0D0F14] px-3 py-1.5 text-xs text-neutral-300 hover:border-white/25 hover:text-white disabled:opacity-50 cursor-pointer self-start sm:self-auto"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Limpar resultados</span>
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1.5 md:col-span-2">
            <label
              htmlFor="mc-num-simulations"
              className="block text-xs font-medium text-neutral-300"
            >
              Quantidade de Simulações (1 .. {formatIntPtBr(MAX_HTTP_SYNC_SINGLE_SIMULATIONS)})
            </label>
            <input
              id="mc-num-simulations"
              type="text"
              inputMode="numeric"
              value={numSimulationsText}
              onChange={(e) => setNumSimulationsText(e.target.value)}
              className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 font-mono-tabular text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
              placeholder="10000"
            />
            <div className="flex flex-wrap gap-1.5 pt-1">
              {SIMULATION_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setNumSimulationsText(String(preset))}
                  className={`min-h-[32px] rounded-md border px-2.5 py-1 font-mono-tabular text-[11px] transition-colors cursor-pointer ${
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
            <label htmlFor="mc-seed" className="block text-xs font-medium text-neutral-300">
              Seed Decimal Opcional
            </label>
            <input
              id="mc-seed"
              type="text"
              inputMode="numeric"
              value={seedText}
              onChange={(e) => setSeedText(e.target.value)}
              className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 font-mono-tabular text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
              placeholder="Vazio = gerar automática"
            />
            <p className="text-[11px] text-neutral-500">
              Inteiro decimal de 0 até 2⁶³−1 (enviado como string).
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="mc-confidence" className="block text-xs font-medium text-neutral-300">
              Nível de Confiança (IC)
            </label>
            <select
              id="mc-confidence"
              value={String(confidenceLevel)}
              onChange={(e) => setConfidenceLevel(Number(e.target.value) as ConfidenceLevelOption)}
              className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 font-mono-tabular text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
            >
              <option value="0.9">90% (α = 0,10)</option>
              <option value="0.95">95% (α = 0,05)</option>
              <option value="0.99">99% (α = 0,01)</option>
            </select>
            <p className="text-[11px] text-neutral-500">
              Wilson ou Clopper-Pearson conforme regra np ≥ 5.
            </p>
          </div>
        </div>

        {/* Avaliação de Aposta de Referência */}
        <div className="border-t border-white/8 pt-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-neutral-300">
              Avaliação de Acertos contra Aposta de Referência
            </span>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Modo de avaliação de aposta">
              {(
                [
                  { id: 'none', label: 'Apenas sorteios (sem aposta)' },
                  { id: 'count', label: 'Quantidade de dezenas' },
                  { id: 'bet', label: 'Dezenas explícitas' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setBetMode(opt.id)}
                  className={`min-h-[36px] rounded-lg border px-3 py-1.5 text-xs transition-colors cursor-pointer ${
                    betMode === opt.id
                      ? 'border-[#D4AF37] bg-[#D4AF37]/15 font-medium text-[#E5C158]'
                      : 'border-white/10 bg-[#0D0F14] text-neutral-300 hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {betMode === 'count' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor="mc-chosen-count"
                  className="block text-xs font-medium text-neutral-300"
                >
                  Quantidade de dezenas ({bounds.minNumbersToChoose} .. {bounds.maxNumbersToChoose})
                </label>
                <input
                  id="mc-chosen-count"
                  type="text"
                  inputMode="numeric"
                  value={chosenCountText}
                  onChange={(e) => setChosenCountText(e.target.value)}
                  className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 font-mono-tabular text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
                />
              </div>
              <p className="self-end text-xs text-neutral-400">
                Por equiprobabilidade, o motor utiliza um representante canônico simétrico [1..k] para
                medir acertos em cada sorteio simulado.
              </p>
            </div>
          )}

          {betMode === 'bet' && (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="mc-reference-bet"
                  className="block text-xs font-medium text-neutral-300"
                >
                  Dezenas explícitas ({bounds.minNumbersToChoose}..{bounds.maxNumbersToChoose} números
                  entre {bounds.universeMin} e {bounds.universeMax})
                </label>
                {referenceBetText.trim() && (
                  <button
                    type="button"
                    onClick={() => setReferenceBetText('')}
                    className="text-xs text-neutral-400 hover:text-white cursor-pointer"
                  >
                    Limpar dezenas
                  </button>
                )}
              </div>
              <input
                id="mc-reference-bet"
                type="text"
                value={referenceBetText}
                onChange={(e) => setReferenceBetText(e.target.value)}
                className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 font-mono-tabular text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
                placeholder={
                  bounds.lotteryCode === 'lotofacil'
                    ? 'Ex.: 01 02 03 04 05 06 07 08 09 10 11 12 13 14 15'
                    : 'Ex.: 05 12 23 34 45 58'
                }
              />
            </div>
          )}
        </div>

        {/* Opções avançadas */}
        <div className="grid grid-cols-1 gap-4 border-t border-white/8 pt-4 md:grid-cols-3">
          <div className="space-y-1.5">
            <label htmlFor="mc-batch-size" className="block text-xs font-medium text-neutral-300">
              Tamanho do Lote (opcional, máx. {formatIntPtBr(MAX_SIMULATION_BATCH_SIZE)})
            </label>
            <input
              id="mc-batch-size"
              type="text"
              inputMode="numeric"
              value={batchSizeText}
              onChange={(e) => setBatchSizeText(e.target.value)}
              className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 font-mono-tabular text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
              placeholder="Automático"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="mc-obs-points" className="block text-xs font-medium text-neutral-300">
              Pontos de Observação (até 12, separados por vírgula)
            </label>
            <input
              id="mc-obs-points"
              type="text"
              value={observationPointsText}
              onChange={(e) => setObservationPointsText(e.target.value)}
              className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 font-mono-tabular text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
              placeholder="Padrão automático do motor"
            />
          </div>

          <div className="flex flex-col justify-end gap-2">
            <label className="inline-flex min-h-[40px] items-center gap-2.5 text-xs text-neutral-200 cursor-pointer">
              <input
                type="checkbox"
                checked={considerOrder}
                onChange={(e) => setConsiderOrder(e.target.checked)}
                className="h-4 w-4 accent-[#D4AF37]"
              />
              <span>Analisar frequência posicional (ordem de saída)</span>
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
                  Rastrear pico de memória {engineMode === 'local' ? 'Node.js' : 'Python'} (Admin,
                  até {formatIntPtBr(ADMIN_MAX_TRACK_MEMORY_SIMULATIONS)} sim.)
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
            className="flex items-start gap-2.5 rounded-lg border border-red-500/35 bg-red-950/25 p-4 text-xs text-red-200 space-y-1"
          >
            <AlertCircle className="h-4 w-4 shrink-0 text-red-400 mt-0.5" aria-hidden="true" />
            <div>
              <p className="font-semibold text-red-100">
                Erro na simulação ({apiError.code}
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
            Execução cancelada pelo usuário antes da conclusão.
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/8 pt-4">
          <p className="text-xs text-neutral-400">
            Execução real no servidor ({engineLabel}) ·{' '}
            {engineMode === 'local'
              ? 'Resultado experimental — não representa previsão.'
              : 'Sem fallback local automático em caso de indisponibilidade.'}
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
                  ? `Executando ${formatIntPtBr(pendingCount)} simulações...`
                  : 'Executar Simulação Monte Carlo'}
              </span>
            </button>
          </div>
        </div>

        {loading && pendingCount !== null && (
          <div
            aria-live="polite"
            className="rounded-lg border border-[#D4AF37]/30 bg-[#D4AF37]/8 px-4 py-3 text-xs text-[#E5C158]"
          >
            Processando {formatIntPtBr(pendingCount)} sorteios simulados no motor {engineLabel}{' '}
            para {bounds.lotteryName}. Aguarde a conclusão ou clique em Cancelar.
          </div>
        )}
      </form>

      {result && (
        <div className="space-y-6">
          <SaveSimulationPanel
            engineExecutionId={result.metadata.execution_id}
            simulationKind="monte_carlo"
            lotteryName={bounds.lotteryName}
            idToken={idToken}
            onRequireAuth={onRequireAuth}
            onOpenHistory={onOpenHistory}
            persistenceAvailable={result.persistenceAvailable}
            receiptStatus={result.receiptStatus}
            receiptReason={result.receiptReason}
            receiptMessage={result.receiptMessage}
          />

          {/* KPIs da Execução */}
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-white/8 bg-[#12141A] p-4">
              <p className="text-xs text-neutral-400">Simulações Executadas</p>
              <p className="mt-2 font-mono-tabular text-xl font-semibold text-[#F1F2F4]">
                {formatIntPtBr(result.metadata.num_simulations)}
              </p>
              <p className="mt-1 text-[11px] text-neutral-500">
                {result.metadata.batches_executed} lote(s) de{' '}
                {formatIntPtBr(result.metadata.batch_size)}
              </p>
            </div>
            <div className="rounded-xl border border-white/8 bg-[#12141A] p-4">
              <p className="text-xs text-neutral-400">Seed Utilizada</p>
              <p className="mt-2 font-mono-tabular text-xl font-semibold text-[#E5C158] break-all">
                {result.seedText}
              </p>
              <p className="mt-1 text-[11px] text-neutral-500">
                {result.metadata.seed_auto_generated ? 'Gerada pelo motor' : 'Informada'}
              </p>
            </div>
            <div className="rounded-xl border border-white/8 bg-[#12141A] p-4">
              <p className="text-xs text-neutral-400">
                Vazão do Motor {result.execution_source === 'nodejs_local_engine' ? 'Node.js' : 'Python'}
              </p>
              <p className="mt-2 font-mono-tabular text-xl font-semibold text-[#F1F2F4]">
                {formatIntPtBr(result.metadata.simulations_per_second)} sim/s
              </p>
              <p className="mt-1 text-[11px] text-neutral-500">
                Tempo total: {formatDecimalPtBr(result.metadata.execution_time_seconds, 3)} s
              </p>
            </div>
            <div className="rounded-xl border border-white/8 bg-[#12141A] p-4">
              <p className="text-xs text-neutral-400">Espaço Combinatório C(N, s)</p>
              <p className="mt-2 font-mono-tabular text-xl font-semibold text-[#F1F2F4]">
                {Number(result.metadata.mathematical_parameters.total_draw_space_combinations).toLocaleString('pt-BR')}
              </p>
              <p className="mt-1 text-[11px] text-neutral-500">
                Universo 1..{result.metadata.mathematical_parameters.universe_size} · Sorteio{' '}
                {result.metadata.mathematical_parameters.drawn_count}
              </p>
            </div>
          </section>

          {/* Frequência por Dezena */}
          <section className="rounded-xl border border-white/8 bg-[#12141A] p-5 space-y-4">
            <NumberFrequencySimulationChart
              rows={result.number_frequencies}
              universeSize={result.metadata.mathematical_parameters.universe_size}
            />

            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between pt-2">
              <div>
                <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
                  Frequência Marginal por Dezena e Intervalos de Confiança (
                  {(result.metadata.config.confidence_level * 100).toFixed(0)}%)
                </h3>
                <p className="text-xs text-neutral-400">
                  Comparação entre ocorrência simulada e probabilidade marginal teórica s/N.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={numberFilter}
                  onChange={(e) => setNumberFilter(e.target.value)}
                  aria-label="Filtrar dezena"
                  placeholder="Filtrar dezena..."
                  className="min-h-[38px] w-36 rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-1.5 font-mono-tabular text-xs text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => handleSortToggle('number')}
                  className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-white/10 bg-[#0D0F14] px-2.5 py-1 text-xs text-neutral-300 hover:text-white cursor-pointer"
                >
                  <ArrowUpDown className="h-3 w-3" aria-hidden="true" />
                  <span>Dezena</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSortToggle('simulated_count')}
                  className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-white/10 bg-[#0D0F14] px-2.5 py-1 text-xs text-neutral-300 hover:text-white cursor-pointer"
                >
                  <ArrowUpDown className="h-3 w-3" aria-hidden="true" />
                  <span>Contagem</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSortToggle('absolute_difference')}
                  className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-white/10 bg-[#0D0F14] px-2.5 py-1 text-xs text-neutral-300 hover:text-white cursor-pointer"
                >
                  <ArrowUpDown className="h-3 w-3" aria-hidden="true" />
                  <span>Desvio</span>
                </button>
              </div>
            </div>

            <div className="max-h-96 overflow-auto border-t border-white/8 pt-3">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/8 text-neutral-400">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Dezena</th>
                    <th className="py-2 px-3 font-medium">Ocorrências</th>
                    <th className="py-2 px-3 font-medium">Esperado</th>
                    <th className="py-2 px-3 font-medium">Simulado (%)</th>
                    <th className="py-2 px-3 font-medium">Teórico (%)</th>
                    <th className="py-2 px-3 font-medium">Dif. (pp)</th>
                    <th className="py-2 px-3 font-medium">IC Recomendado</th>
                    <th className="py-2 pl-3 font-medium text-right">Método IC</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/6">
                  {sortedFilteredFrequencies.map((row) => (
                    <tr key={row.number} className="hover:bg-white/[0.02]">
                      <td className="py-2 pr-3 font-mono-tabular font-medium text-[#E5C158]">
                        {String(row.number).padStart(2, '0')}
                      </td>
                      <td className="py-2 px-3 font-mono-tabular text-neutral-200">
                        {formatIntPtBr(row.simulated_count)}
                      </td>
                      <td className="py-2 px-3 font-mono-tabular text-neutral-400">
                        {formatDecimalPtBr(row.expected_count, 1)}
                      </td>
                      <td className="py-2 px-3 font-mono-tabular text-neutral-200">
                        {formatPercentagePtBr(row.simulated_percentage, 3)}
                      </td>
                      <td className="py-2 px-3 font-mono-tabular text-neutral-400">
                        {formatPercentagePtBr(row.theoretical_percentage, 3)}
                      </td>
                      <td className="py-2 px-3 font-mono-tabular text-neutral-300">
                        {row.absolute_difference >= 0 ? '+' : ''}
                        {(row.absolute_difference * 100).toFixed(3)} pp
                      </td>
                      <td className="py-2 px-3 font-mono-tabular text-neutral-300 whitespace-nowrap">
                        [{(row.confidence_interval.recommended_lower * 100).toFixed(2)}%,{' '}
                        {(row.confidence_interval.recommended_upper * 100).toFixed(2)}%]
                      </td>
                      <td className="py-2 pl-3 text-right font-mono-tabular text-neutral-400">
                        {row.confidence_interval.recommended_method}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Frequência Posicional (somente quando considerOrder = true) */}
          {result.positional_frequencies && result.positional_frequencies.length > 0 && (
            <section className="rounded-xl border border-white/8 bg-[#12141A] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
                    Distribuição Posicional por Ordem de Extração
                  </h3>
                  <p className="text-xs text-neutral-400">
                    Probabilidade teórica uniforme por posição: 1 /{' '}
                    {result.metadata.mathematical_parameters.universe_size} (
                    {(100 / result.metadata.mathematical_parameters.universe_size).toFixed(3)}%).
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {result.positional_frequencies.map((grp) => (
                    <button
                      key={grp.position}
                      type="button"
                      onClick={() => setSelectedPosition(grp.position)}
                      className={`min-h-[34px] rounded-md border px-2.5 py-1 font-mono-tabular text-xs cursor-pointer ${
                        activePositionalGroup?.position === grp.position
                          ? 'border-[#D4AF37] bg-[#D4AF37]/15 text-[#E5C158]'
                          : 'border-white/10 bg-[#0D0F14] text-neutral-300'
                      }`}
                    >
                      Posição {grp.position}
                    </button>
                  ))}
                </div>
              </div>

              {activePositionalGroup && (
                <div className="max-h-72 overflow-auto border-t border-white/8 pt-3">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-white/8 text-neutral-400">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Dezena</th>
                        <th className="py-2 px-3 font-medium">Ocorrências na Posição</th>
                        <th className="py-2 px-3 font-medium">Freq. Simulada</th>
                        <th className="py-2 px-3 font-medium">Prob. Teórica</th>
                        <th className="py-2 pl-3 text-right font-medium">Diferença (pp)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/6">
                      {activePositionalGroup.entries.map((entry) => (
                        <tr key={entry.number}>
                          <td className="py-1.5 pr-3 font-mono-tabular text-[#E5C158]">
                            {String(entry.number).padStart(2, '0')}
                          </td>
                          <td className="py-1.5 px-3 font-mono-tabular text-neutral-200">
                            {formatIntPtBr(entry.simulated_count)}
                          </td>
                          <td className="py-1.5 px-3 font-mono-tabular text-neutral-200">
                            {(entry.simulated_frequency * 100).toFixed(3)}%
                          </td>
                          <td className="py-1.5 px-3 font-mono-tabular text-neutral-400">
                            {(entry.theoretical_probability * 100).toFixed(3)}%
                          </td>
                          <td className="py-1.5 pl-3 text-right font-mono-tabular text-neutral-300">
                            {(entry.absolute_difference * 100).toFixed(3)} pp
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {/* Paridade + Estatísticas de Soma e Pares */}
          <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="rounded-xl border border-white/8 bg-[#12141A] p-5 space-y-4 lg:col-span-7">
              <ParityComparisonChart rows={result.parity_distribution} />
              <div className="overflow-x-auto border-t border-white/8 pt-3">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/8 text-neutral-400">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Pares / Ímpares</th>
                      <th className="py-2 px-3 font-medium">Simulado</th>
                      <th className="py-2 px-3 font-medium">Sim. (%)</th>
                      <th className="py-2 px-3 font-medium">Teórico (%)</th>
                      <th className="py-2 pl-3 text-right font-medium">IC Recomendado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/6">
                    {result.parity_distribution.map((row) => (
                      <tr key={`${row.even_count}-${row.odd_count}`}>
                        <td className="py-2 pr-3 font-mono-tabular text-neutral-200">
                          {row.even_count}P / {row.odd_count}I
                          {row.is_impossible ? ' (impossível)' : ''}
                        </td>
                        <td className="py-2 px-3 font-mono-tabular text-neutral-300">
                          {formatIntPtBr(row.simulated_count)}
                        </td>
                        <td className="py-2 px-3 font-mono-tabular text-[#E5C158]">
                          {formatPercentagePtBr(row.simulated_percentage, 3)}
                        </td>
                        <td className="py-2 px-3 font-mono-tabular text-neutral-400">
                          {formatPercentagePtBr(row.theoretical_percentage, 3)}
                        </td>
                        <td className="py-2 pl-3 text-right font-mono-tabular text-neutral-400 whitespace-nowrap">
                          [{(row.confidence_interval.recommended_lower * 100).toFixed(2)}%,{' '}
                          {(row.confidence_interval.recommended_upper * 100).toFixed(2)}%]
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-xl border border-white/8 bg-[#12141A] p-5 space-y-5 lg:col-span-5">
              <div>
                <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
                  Estatísticas da Soma dos Sorteios
                </h3>
                <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <p className="text-neutral-500">Média Observada</p>
                    <p className="mt-0.5 font-mono-tabular text-sm text-[#E5C158]">
                      {formatDecimalPtBr(result.sum_statistics.mean, 2)}
                    </p>
                  </div>
                  <div>
                    <p className="text-neutral-500">Média Teórica</p>
                    <p className="mt-0.5 font-mono-tabular text-sm text-neutral-200">
                      {formatDecimalPtBr(result.sum_statistics.theoretical_mean, 2)}
                    </p>
                  </div>
                  <div>
                    <p className="text-neutral-500">Desvio Padrão (Obs. / Teór.)</p>
                    <p className="mt-0.5 font-mono-tabular text-neutral-200">
                      {formatDecimalPtBr(result.sum_statistics.std_dev, 2)} /{' '}
                      {formatDecimalPtBr(result.sum_statistics.theoretical_std_dev, 2)}
                    </p>
                  </div>
                  <div>
                    <p className="text-neutral-500">Mín / Mediana / Máx</p>
                    <p className="mt-0.5 font-mono-tabular text-neutral-200">
                      {result.sum_statistics.min} / {result.sum_statistics.median} /{' '}
                      {result.sum_statistics.max}
                    </p>
                  </div>
                  <div className="col-span-2">
                    <p className="text-neutral-500">Percentis (P5 · P25 · P50 · P75 · P95)</p>
                    <p className="mt-0.5 font-mono-tabular text-neutral-300">
                      {result.sum_statistics.percentiles.p5} ·{' '}
                      {result.sum_statistics.percentiles.p25} ·{' '}
                      {result.sum_statistics.percentiles.p50} ·{' '}
                      {result.sum_statistics.percentiles.p75} ·{' '}
                      {result.sum_statistics.percentiles.p95}
                    </p>
                  </div>
                </div>
              </div>

              <div className="border-t border-white/8 pt-4">
                <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
                  Estatísticas de Quantidade de Pares
                </h3>
                <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <p className="text-neutral-500">Média Observada / Teórica</p>
                    <p className="mt-0.5 font-mono-tabular text-sm text-neutral-200">
                      {formatDecimalPtBr(result.even_count_statistics.mean, 3)} /{' '}
                      {formatDecimalPtBr(result.even_count_statistics.theoretical_mean, 3)}
                    </p>
                  </div>
                  <div>
                    <p className="text-neutral-500">Desvio Padrão Amostral</p>
                    <p className="mt-0.5 font-mono-tabular text-sm text-neutral-200">
                      {formatDecimalPtBr(result.even_count_statistics.std_dev, 3)}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Distribuição de Acertos e Aderência */}
          {result.hit_distribution && result.theoretical_comparison && (
            <section className="rounded-xl border border-white/8 bg-[#12141A] p-5 space-y-4">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
                    Distribuição de Acertos &amp; Aderência ao Modelo Hipergeométrico
                  </h3>
                  <p className="mt-0.5 text-xs text-neutral-400">
                    {result.theoretical_comparison.hit_vs_prize_clarification}
                  </p>
                </div>
              </div>

              <HitDistributionComparisonChart rows={result.hit_distribution} />

              <div className="grid grid-cols-1 gap-3 border-t border-white/8 pt-4 sm:grid-cols-2 lg:grid-cols-4 text-xs">
                <div>
                  <p className="text-neutral-500">Distância de Variação Total (TVD)</p>
                  <p className="mt-0.5 font-mono-tabular text-sm text-[#E5C158]">
                    {formatDecimalPtBr(result.theoretical_comparison.total_variation_distance, 6)}
                  </p>
                </div>
                <div>
                  <p className="text-neutral-500">Erro L1 Total / Máx. Desvio</p>
                  <p className="mt-0.5 font-mono-tabular text-sm text-neutral-200">
                    {formatDecimalPtBr(result.theoretical_comparison.l1_error, 6)} /{' '}
                    {formatDecimalPtBr(result.theoretical_comparison.max_absolute_difference, 6)}
                  </p>
                </div>
                <div>
                  <p className="text-neutral-500">Qui-Quadrado (Aderência)</p>
                  <p className="mt-0.5 font-mono-tabular text-sm text-neutral-200">
                    {result.theoretical_comparison.chi_square_goodness_of_fit !== null
                      ? `χ² = ${formatDecimalPtBr(
                          result.theoretical_comparison.chi_square_goodness_of_fit,
                          3
                        )} (gl=${result.theoretical_comparison.chi_square_degrees_of_freedom})`
                      : 'Indisponível'}
                  </p>
                </div>
                <div>
                  <p className="text-neutral-500">Regra de Cochran (E ≥ 5)</p>
                  <p className="mt-0.5 font-mono-tabular text-sm text-neutral-200">
                    {result.theoretical_comparison.cochran_rule_satisfied
                      ? 'Atendida'
                      : 'Não atendida (faixas raras)'}
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto border-t border-white/8 pt-3">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/8 text-neutral-400">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Acertos (r)</th>
                      <th className="py-2 px-3 font-medium">Simulado</th>
                      <th className="py-2 px-3 font-medium">Esperado</th>
                      <th className="py-2 px-3 font-medium">Freq. Sim. (%)</th>
                      <th className="py-2 px-3 font-medium">Prob. Teórica (%)</th>
                      <th className="py-2 px-3 font-medium">Notação Científica</th>
                      <th className="py-2 pl-3 text-right font-medium">IC Recomendado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/6">
                    {result.hit_distribution.map((row) => (
                      <tr key={row.hits}>
                        <td className="py-2 pr-3 font-mono-tabular font-medium text-[#E5C158]">
                          {row.hits}
                          {row.is_official_prize_hit_count_for_simple_bet ? ' · faixa premiada' : ''}
                          {row.is_impossible ? ' (impossível)' : ''}
                        </td>
                        <td className="py-2 px-3 font-mono-tabular text-neutral-200">
                          {formatIntPtBr(row.simulated_count)}
                        </td>
                        <td className="py-2 px-3 font-mono-tabular text-neutral-400">
                          {formatDecimalPtBr(row.expected_count, 2)}
                        </td>
                        <td className="py-2 px-3 font-mono-tabular text-neutral-200">
                          {formatPercentagePtBr(row.simulated_percentage, 4)}
                        </td>
                        <td className="py-2 px-3 font-mono-tabular text-neutral-400">
                          {formatPercentagePtBr(row.theoretical_percentage, 4)}
                        </td>
                        <td className="py-2 px-3 font-mono-tabular text-neutral-400">
                          {row.theoretical_scientific_notation}
                        </td>
                        <td className="py-2 pl-3 text-right font-mono-tabular text-neutral-300 whitespace-nowrap">
                          [{(row.confidence_interval.recommended_lower * 100).toFixed(3)}%,{' '}
                          {(row.confidence_interval.recommended_upper * 100).toFixed(3)}%] (
                          {row.confidence_interval.recommended_method})
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Convergência Estatística */}
          <section className="rounded-xl border border-white/8 bg-[#12141A] p-5 space-y-4">
            <ConvergenceCurveChart checkpoints={result.convergence_report.checkpoints} />

            <div className="overflow-x-auto border-t border-white/8 pt-3">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/8 text-neutral-400">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Simulações (n)</th>
                    <th className="py-2 px-3 font-medium">Erro Médio Dezenas (pp)</th>
                    <th className="py-2 px-3 font-medium">Erro Máx. Dezenas (pp)</th>
                    <th className="py-2 px-3 font-medium">Soma Obs. vs. Teór.</th>
                    <th className="py-2 pl-3 text-right font-medium">TVD Acertos (pp)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/6">
                  {result.convergence_report.checkpoints.map((cp) => (
                    <tr key={cp.simulations_completed}>
                      <td className="py-2 pr-3 font-mono-tabular text-[#E5C158]">
                        {formatIntPtBr(cp.simulations_completed)}
                      </td>
                      <td className="py-2 px-3 font-mono-tabular text-neutral-200">
                        {(cp.number_uniformity.mean_absolute_difference * 100).toFixed(4)} pp
                      </td>
                      <td className="py-2 px-3 font-mono-tabular text-neutral-300">
                        {(cp.number_uniformity.max_absolute_difference * 100).toFixed(4)} pp
                      </td>
                      <td className="py-2 px-3 font-mono-tabular text-neutral-300">
                        {cp.draw_sum.observed_mean.toFixed(2)} /{' '}
                        {cp.draw_sum.theoretical_mean.toFixed(2)}
                      </td>
                      <td className="py-2 pl-3 text-right font-mono-tabular text-neutral-300">
                        {cp.hit_distribution
                          ? `${(cp.hit_distribution.total_variation_distance * 100).toFixed(4)} pp`
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <p className="text-xs leading-relaxed text-neutral-400">
              {result.convergence_report.convergence_disclaimer}
            </p>
          </section>

          <ReproducibilityAuditCard
            moduleLabel="Simulador Monte Carlo"
            executionSource={result.execution_source}
            executionOrComparisonId={result.metadata.execution_id}
            lotteryCode={result.metadata.lottery_code}
            numSimulations={result.metadata.num_simulations}
            seedText={result.seedText}
            seedAutoGenerated={result.metadata.seed_auto_generated}
            signature={result.metadata.reproducibility_signature}
            rngAlgorithm={result.metadata.rng_algorithm}
            rngGeneratorId={result.metadata.rng_generator_id}
            engineVersion={result.metadata.engine_version}
            pythonVersion={result.metadata.python_version}
            pythonImplementation={result.metadata.python_implementation}
            executedAtUtc={result.metadata.executed_at_utc}
            executionTimeSeconds={result.metadata.execution_time_seconds}
            simulationsPerSecond={result.metadata.simulations_per_second}
            peakTracedMemoryBytes={result.metadata.peak_traced_memory_bytes}
            trackMemoryEnabled={result.metadata.peak_traced_memory_bytes > 0}
            reproducibilityNotice={result.metadata.reproducibility_notice}
            independenceAxiomNotice={result.metadata.independence_axiom_notice}
            monteCarloDisclaimer={result.metadata.monte_carlo_disclaimer}
          />
        </div>
      )}
    </div>
  );
};

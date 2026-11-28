import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowUpRight, BarChart3, RefreshCw, ShieldAlert } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import type { NavSectionId } from '../ui/OverviewDashboard';
import {
  BandsDistributionChart,
  EndingsDistributionChart,
  NumberFrequencyChart,
  ParityDistributionChart,
} from './StatisticsCharts';
import type {
  ComparePeriodsResponse,
  FocusAssociationItem,
  StatisticsOverviewResponse,
} from './types';

interface LotteryOption {
  id: number;
  code: string;
  name: string;
  status: string;
}

type StatsSubTab = 'frequencias' | 'intervalos' | 'distribuicoes' | 'coocorrencia' | 'comparador';
type PeriodPreset =
  | 'all'
  | 'last_10'
  | 'last_25'
  | 'last_50'
  | 'last_100'
  | 'last_500'
  | 'custom_range'
  | 'custom_dates';

interface PeriodSliceDraft {
  label: string;
  periodPreset: PeriodPreset;
  startContest: string;
  endContest: string;
}

interface StatisticsLabViewProps {
  onNavigate?: (section: NavSectionId) => void;
}

export const StatisticsLabView: React.FC<StatisticsLabViewProps> = ({ onNavigate }) => {
  const { idToken } = useAuth();
  const [lotteries, setLotteries] = useState<LotteryOption[]>([]);
  const [selectedLotteryCode, setSelectedLotteryCode] = useState<string>('mega-sena');
  const [periodPreset, setPeriodPreset] = useState<PeriodPreset>('all');
  const [startContest, setStartContest] = useState<string>('');
  const [endContest, setEndContest] = useState<string>('');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [sortBy, setSortBy] = useState<'number_asc' | 'freq_desc' | 'freq_asc'>('number_asc');
  const [saveToHistory, setSaveToHistory] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<StatsSubTab>('frequencias');

  const [data, setData] = useState<StatisticsOverviewResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorInfo, setErrorInfo] = useState<{ code: string; message: string } | null>(null);

  // Coocorrência foco
  const [focusNumberInput, setFocusNumberInput] = useState<string>('');
  const [focusAssociations, setFocusAssociations] = useState<FocusAssociationItem[] | null>(null);
  const [focusAppearances, setFocusAppearances] = useState<number | null>(null);
  const [focusLoading, setFocusLoading] = useState<boolean>(false);
  const [focusError, setFocusError] = useState<string | null>(null);

  // Comparador de períodos (2 a 4 períodos)
  const [periodDrafts, setPeriodDrafts] = useState<PeriodSliceDraft[]>([
    { label: 'Últimos 25 concursos', periodPreset: 'last_25', startContest: '', endContest: '' },
    { label: 'Últimos 100 concursos', periodPreset: 'last_100', startContest: '', endContest: '' },
  ]);
  const [compareResult, setCompareResult] = useState<ComparePeriodsResponse | null>(null);
  const [compareLoading, setCompareLoading] = useState<boolean>(false);
  const [compareError, setCompareError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/lotteries')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('Falha ao carregar modalidades.'))))
      .then((json) => {
        if (!active || !Array.isArray(json.items)) return;
        setLotteries(json.items);
        const firstActive = json.items.find((l: LotteryOption) => l.status === 'active');
        if (firstActive && !json.items.some((l: LotteryOption) => l.code === selectedLotteryCode)) {
          setSelectedLotteryCode(firstActive.code);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const buildQueryString = useCallback(() => {
    const qs = new URLSearchParams();
    qs.set('periodPreset', periodPreset);
    if (periodPreset === 'custom_range') {
      if (startContest.trim()) qs.set('startContest', startContest.trim());
      if (endContest.trim()) qs.set('endContest', endContest.trim());
    }
    if (periodPreset === 'custom_dates') {
      if (startDate) qs.set('startDate', new Date(`${startDate}T00:00:00.000Z`).toISOString());
      if (endDate) qs.set('endDate', new Date(`${endDate}T23:59:59.999Z`).toISOString());
    }
    if (saveToHistory && idToken) {
      qs.set('saveToHistory', 'true');
    }
    return qs.toString();
  }, [periodPreset, startContest, endContest, startDate, endDate, saveToHistory, idToken]);

  const loadStatistics = useCallback(async () => {
    setLoading(true);
    setErrorInfo(null);
    setFocusAssociations(null);
    setFocusAppearances(null);
    try {
      const headers: HeadersInit = {};
      if (idToken) headers.Authorization = `Bearer ${idToken}`;
      const res = await fetch(
        `/api/statistics/${encodeURIComponent(selectedLotteryCode)}?${buildQueryString()}`,
        { headers }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setData(null);
        setErrorInfo({
          code: json.error ?? `HTTP_${res.status}`,
          message: json.message ?? 'Erro ao consultar estatísticas descritivas.',
        });
        return;
      }
      setData(json as StatisticsOverviewResponse);
    } catch (err) {
      setData(null);
      setErrorInfo({
        code: 'NETWORK_ERROR',
        message: err instanceof Error ? err.message : 'Falha de comunicação com o servidor.',
      });
    } finally {
      setLoading(false);
    }
  }, [selectedLotteryCode, buildQueryString, idToken]);

  useEffect(() => {
    loadStatistics();
  }, [loadStatistics]);

  const sortedFrequencyItems = useMemo(() => {
    const items = data?.frequencies?.items ?? [];
    if (sortBy === 'freq_desc') {
      return [...items].sort((a, b) => b.absolute_frequency - a.absolute_frequency || a.number - b.number);
    }
    if (sortBy === 'freq_asc') {
      return [...items].sort((a, b) => a.absolute_frequency - b.absolute_frequency || a.number - b.number);
    }
    return [...items].sort((a, b) => a.number - b.number);
  }, [data?.frequencies?.items, sortBy]);

  const isStaleDataset = useMemo(() => {
    const updated = data?.metadata?.last_updated_at;
    if (!updated) return false;
    const diffDays = (Date.now() - new Date(updated).getTime()) / (1000 * 60 * 60 * 24);
    return diffDays > 7;
  }, [data?.metadata?.last_updated_at]);

  const handleLoadFocusNumber = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(focusNumberInput);
    if (!Number.isInteger(num) || num < 0) {
      setFocusError('Informe uma dezena inteira válida para inspecionar associações.');
      return;
    }
    setFocusLoading(true);
    setFocusError(null);
    try {
      const qs = new URLSearchParams(buildQueryString());
      qs.set('focusNumber', String(num));
      const res = await fetch(
        `/api/statistics/${encodeURIComponent(selectedLotteryCode)}/cooccurrences?${qs.toString()}`
      );
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.message ?? 'Erro ao consultar associações da dezena.');
      }
      setFocusAssociations(json.focus_associations ?? []);
      setFocusAppearances(json.focus_appearances ?? 0);
    } catch (err) {
      setFocusError(err instanceof Error ? err.message : 'Erro ao consultar coocorrência focal.');
    } finally {
      setFocusLoading(false);
    }
  };

  const handleComparePeriods = async () => {
    setCompareLoading(true);
    setCompareError(null);
    try {
      const payload = {
        periods: periodDrafts.map((p) => ({
          label: p.label.trim() || 'Período',
          periodPreset: p.periodPreset,
          ...(p.periodPreset === 'custom_range' && p.startContest
            ? { startContest: Number(p.startContest) }
            : {}),
          ...(p.periodPreset === 'custom_range' && p.endContest
            ? { endContest: Number(p.endContest) }
            : {}),
        })),
        saveToHistory: Boolean(saveToHistory && idToken),
      };
      const headers: HeadersInit = { 'Content-Type': 'application/json' };
      if (idToken) headers.Authorization = `Bearer ${idToken}`;
      const res = await fetch(
        `/api/statistics/${encodeURIComponent(selectedLotteryCode)}/compare-periods`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.message ?? 'Erro ao comparar períodos.');
      }
      setCompareResult(json as ComparePeriodsResponse);
    } catch (err) {
      setCompareError(err instanceof Error ? err.message : 'Erro no comparador de períodos.');
    } finally {
      setCompareLoading(false);
    }
  };

  const meta = data?.metadata;

  return (
    <div className="space-y-6">
      {/* Cabeçalho */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-400">
            <span className="font-medium text-[#E5C158]">Etapa 4 · Motor Estatístico Python</span>
            <span aria-hidden="true">·</span>
            <span>Estatística Descritiva Histórica</span>
            <span aria-hidden="true">·</span>
            <span>Sem Inferência Preditiva</span>
          </div>
          <h1 className="mt-1 font-display text-2xl font-semibold text-[#F1F2F4]">
            Laboratório Estatístico
          </h1>
          <p className="mt-1 text-sm text-neutral-400">
            Análise descritiva sobre concursos oficiais validados no PostgreSQL, comparada a
            referências teóricas equiprováveis.
          </p>
        </div>

        <button
          type="button"
          onClick={loadStatistics}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-lg border border-white/12 bg-[#12141A] px-3.5 py-2 text-xs font-medium text-neutral-200 hover:border-[#D4AF37]/50 disabled:opacity-50 whitespace-nowrap cursor-pointer self-start sm:self-auto"
        >
          <RefreshCw className={`h-3.5 w-3.5 text-[#E5C158] ${loading ? 'animate-spin' : ''}`} />
          <span>Atualizar Análise</span>
        </button>
      </div>

      {/* Filtros de Modalidade e Recorte */}
      <section className="rounded-xl border border-white/8 bg-[#12141A] p-5 space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor="stats-lottery-select" className="block text-xs font-medium text-neutral-400">
              Modalidade
            </label>
            <select
              id="stats-lottery-select"
              value={selectedLotteryCode}
              onChange={(e) => setSelectedLotteryCode(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 text-sm text-[#F1F2F4]"
            >
              {lotteries.length === 0 ? (
                <>
                  <option value="mega-sena">Mega-Sena</option>
                  <option value="lotofacil">Lotofácil</option>
                </>
              ) : (
                lotteries.map((l) => (
                  <option key={l.id} value={l.code}>
                    {l.name} {l.status === 'awaiting_rules' ? '(Aguardando regras)' : ''}
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <label htmlFor="stats-period-preset" className="block text-xs font-medium text-neutral-400">
              Recorte Histórico
            </label>
            <select
              id="stats-period-preset"
              value={periodPreset}
              onChange={(e) => setPeriodPreset(e.target.value as PeriodPreset)}
              className="mt-1.5 w-full rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 text-sm text-[#F1F2F4]"
            >
              <option value="all">Histórico completo</option>
              <option value="last_10">Últimos 10 concursos</option>
              <option value="last_25">Últimos 25 concursos</option>
              <option value="last_50">Últimos 50 concursos</option>
              <option value="last_100">Últimos 100 concursos</option>
              <option value="last_500">Últimos 500 concursos</option>
              <option value="custom_range">Faixa de concursos (início–fim)</option>
              <option value="custom_dates">Intervalo de datas</option>
            </select>
          </div>

          {periodPreset === 'custom_range' && (
            <>
              <div>
                <label htmlFor="stats-start-contest" className="block text-xs font-medium text-neutral-400">
                  Concurso Inicial
                </label>
                <input
                  id="stats-start-contest"
                  type="number"
                  min={1}
                  value={startContest}
                  onChange={(e) => setStartContest(e.target.value)}
                  placeholder="Ex.: 2500"
                  className="mt-1.5 w-full rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 font-mono-tabular text-sm text-[#F1F2F4]"
                />
              </div>
              <div>
                <label htmlFor="stats-end-contest" className="block text-xs font-medium text-neutral-400">
                  Concurso Final
                </label>
                <input
                  id="stats-end-contest"
                  type="number"
                  min={1}
                  value={endContest}
                  onChange={(e) => setEndContest(e.target.value)}
                  placeholder="Ex.: 2810"
                  className="mt-1.5 w-full rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 font-mono-tabular text-sm text-[#F1F2F4]"
                />
              </div>
            </>
          )}

          {periodPreset === 'custom_dates' && (
            <>
              <div>
                <label htmlFor="stats-start-date" className="block text-xs font-medium text-neutral-400">
                  Data Inicial
                </label>
                <input
                  id="stats-start-date"
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 font-mono-tabular text-sm text-[#F1F2F4]"
                />
              </div>
              <div>
                <label htmlFor="stats-end-date" className="block text-xs font-medium text-neutral-400">
                  Data Final
                </label>
                <input
                  id="stats-end-date"
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 font-mono-tabular text-sm text-[#F1F2F4]"
                />
              </div>
            </>
          )}
        </div>

        {idToken && (
          <label className="inline-flex items-center gap-2 text-xs text-neutral-300 cursor-pointer">
            <input
              type="checkbox"
              checked={saveToHistory}
              onChange={(e) => setSaveToHistory(e.target.checked)}
              className="rounded border-white/20 bg-[#0A0B0E]"
            />
            <span>Registrar resumo desta consulta no meu histórico (`analysis_history`)</span>
          </label>
        )}
      </section>

      {/* Estados de Carregamento, Indisponibilidade, Aguardando Validação ou Erro */}
      {loading ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="h-24 animate-pulse rounded-xl border border-white/8 bg-[#12141A]" />
            ))}
          </div>
          <div className="h-64 animate-pulse rounded-xl border border-white/8 bg-[#12141A]" />
        </div>
      ) : errorInfo ? (
        <section className="rounded-xl border border-red-500/30 bg-[#12141A] p-6 space-y-3">
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-400" aria-hidden="true" />
            <div className="space-y-1.5">
              <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
                {errorInfo.code === 'MODALITY_AWAITING_CONFIGURATION'
                  ? 'Modalidade Aguardando Regras Oficiais Verificadas'
                  : errorInfo.code.startsWith('MATH_ENGINE')
                  ? `Motor Estatístico Python Indisponível (${errorInfo.code})`
                  : `Erro ao Consultar Estatísticas (${errorInfo.code})`}
              </h2>
              <p className="text-sm text-neutral-300">{errorInfo.message}</p>
              <p className="text-xs text-neutral-400">
                Por rigor matemático do LOTUS AI, nenhuma estatística descritiva ou teste
                Qui-Quadrado é improvisado ou simulado localmente quando o serviço Python ou as
                regras verificadas estão ausentes.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={loadStatistics}
            className="inline-flex items-center gap-2 rounded-lg border border-white/12 bg-[#0A0B0E] px-3.5 py-2 text-xs font-medium text-[#E5C158] hover:border-[#D4AF37]/50 cursor-pointer"
          >
            Tentar novamente
          </button>
        </section>
      ) : !data || meta?.is_empty_sample || !data.hasData ? (
        <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-4">
          <div className="flex items-start gap-3">
            <BarChart3 className="mt-0.5 h-5 w-5 shrink-0 text-[#8B5CF6]" aria-hidden="true" />
            <div className="space-y-1.5">
              <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
                Sem dados históricos ingeridos para este recorte
              </h2>
              <p className="text-sm text-neutral-300">
                {meta?.partial_sample_warning ??
                  'Ainda não há concursos oficiais gravados no PostgreSQL para a modalidade e filtro selecionados.'}
              </p>
              <p className="text-xs text-neutral-400">
                Utilize a Central de Dados LOTUS no Painel Administrativo para importar arquivos
                CSV/XLSX oficiais ou sincronizar concursos diretamente da CAIXA.
              </p>
            </div>
          </div>
          {onNavigate && (
            <div className="flex flex-wrap gap-3 pt-2">
              <button
                type="button"
                onClick={() => onNavigate('admin')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-semibold text-[#0A0B0E] hover:bg-[#E5C158] cursor-pointer"
              >
                <span>Abrir Central de Dados (Admin)</span>
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('historico')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/12 bg-[#0A0B0E] px-4 py-2 text-xs font-medium text-neutral-200 hover:border-white/25 cursor-pointer"
              >
                <span>Ver Histórico de Concursos</span>
              </button>
            </div>
          )}
        </section>
      ) : (
        <>
          {/* Alertas de Amostra Parcial / Desatualizada / Registros Excluídos */}
          {(meta?.is_partial_sample ||
            isStaleDataset ||
            (data.dataset_status_breakdown && data.dataset_status_breakdown.excludedCount > 0)) && (
            <section className="rounded-xl border border-amber-500/30 bg-[#12141A] p-4 flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
              <div className="space-y-1 text-xs text-neutral-300">
                {meta?.partial_sample_warning && <p>{meta.partial_sample_warning}</p>}
                {data.dataset_status_breakdown && data.dataset_status_breakdown.excludedCount > 0 && (
                  <p className="text-neutral-300">
                    Governança da base: <span className="font-mono-tabular text-[#E5C158]">{data.dataset_status_breakdown.eligibleCount}</span> elegíveis (
                    <span className="font-mono-tabular">{data.dataset_status_breakdown.validCount}</span> valid,{' '}
                    <span className="font-mono-tabular">{data.dataset_status_breakdown.warningCount}</span> warning,{' '}
                    <span className="font-mono-tabular">{data.dataset_status_breakdown.rectifiedCount}</span> rectified) ·{' '}
                    <span className="font-mono-tabular text-amber-300">{data.dataset_status_breakdown.excludedCount}</span> excluídos das estatísticas (
                    <span className="font-mono-tabular">{data.dataset_status_breakdown.pendingValidationCount}</span> pendentes,{' '}
                    <span className="font-mono-tabular">{data.dataset_status_breakdown.divergentCount}</span> divergentes,{' '}
                    <span className="font-mono-tabular">{data.dataset_status_breakdown.rejectedCount}</span> rejeitados).
                  </p>
                )}
                {isStaleDataset && (
                  <p>
                    Dados possivelmente desatualizados: última atualização da base registrada em{' '}
                    <span className="font-mono-tabular text-amber-300">
                      {new Date(meta!.last_updated_at!).toLocaleString('pt-BR')}
                    </span>
                    .
                  </p>
                )}
              </div>
            </section>
          )}

          {/* Cabeçalho Explícito da Amostra */}
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-white/8 bg-[#12141A] p-4">
              <p className="text-xs text-neutral-400">Concursos Analisados</p>
              <p className="mt-2 font-mono-tabular text-2xl font-semibold text-[#F1F2F4]">
                {meta?.analyzed_contests_count ?? 0}
              </p>
              <p className="mt-1 text-xs text-neutral-400">
                {meta?.period_label} · {meta?.total_available_contests ?? 0} elegíveis
                {data.dataset_status_breakdown &&
                data.dataset_status_breakdown.totalStoredCount !== data.dataset_status_breakdown.eligibleCount
                  ? ` (${data.dataset_status_breakdown.totalStoredCount} armazenados)`
                  : ''}
              </p>
            </div>

            <div className="rounded-xl border border-white/8 bg-[#12141A] p-4">
              <p className="text-xs text-neutral-400">Faixa de Concursos</p>
              <p className="mt-2 font-mono-tabular text-xl font-semibold text-[#E5C158]">
                #{meta?.first_contest ?? '—'} → #{meta?.last_contest ?? '—'}
              </p>
              <p className="mt-1 font-mono-tabular text-xs text-neutral-400">
                {meta?.first_draw_date
                  ? new Date(meta.first_draw_date).toLocaleDateString('pt-BR')
                  : '—'}{' '}
                a{' '}
                {meta?.last_draw_date
                  ? new Date(meta.last_draw_date).toLocaleDateString('pt-BR')
                  : '—'}
              </p>
            </div>

            <div className="rounded-xl border border-white/8 bg-[#12141A] p-4">
              <p className="text-xs text-neutral-400">Rastreabilidade & Dataset</p>
              <p className="mt-2 font-mono-tabular text-sm font-semibold text-[#F1F2F4] truncate">
                {meta?.dataset_version ?? 'sem-versão'}
              </p>
              <p className="mt-1 text-xs text-neutral-400">
                Lacunas: <span className="font-mono-tabular">{meta?.missing_contests_count ?? 0}</span> ·{' '}
                {data.cacheHit ? 'Cache versionado' : 'Execução Python ao vivo'}
              </p>
            </div>

            <div className="rounded-xl border border-white/8 bg-[#12141A] p-4">
              <p className="text-xs text-neutral-400">Aderência Teórica (Qui-Quadrado)</p>
              <p className="mt-2 font-mono-tabular text-xl font-semibold text-[#8B5CF6]">
                p ={' '}
                {data.frequencies?.chi_square_test
                  ? data.frequencies.chi_square_test.p_value.toFixed(4)
                  : '—'}
              </p>
              <p className="mt-1 text-xs text-neutral-400">
                {data.frequencies?.chi_square_test
                  ? data.frequencies.chi_square_test.rejects_uniformity_at_alpha_05
                    ? 'Desvio amostral p < 0,05 (α=5%)'
                    : 'Compatível com uniformidade (α=5%)'
                  : 'Amostra insuficiente'}
              </p>
            </div>
          </section>

          {/* Disclaimer Científico */}
          <div className="rounded-xl border border-white/8 bg-[#0D0F14] px-4 py-3 text-xs text-neutral-300">
            <span className="font-medium text-[#E5C158]">Nota Metodológica:</span>{' '}
            {meta?.descriptive_disclaimer}
          </div>

          {/* Sub-abas Analíticas */}
          <div role="tablist" aria-label="Seções do Laboratório Estatístico" className="flex flex-wrap gap-2 border-b border-white/8 pb-3">
            {(
              [
                { id: 'frequencias', label: 'Frequências & Qui-Quadrado' },
                { id: 'intervalos', label: 'Intervalos & Recência' },
                { id: 'distribuicoes', label: 'Distribuições (Paridade, Soma e Faixas)' },
                { id: 'coocorrencia', label: 'Coocorrência (Pares & Trincas)' },
                { id: 'comparador', label: 'Comparador de Períodos' },
              ] as const
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.id)}
                  className={`rounded-lg px-3.5 py-2 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-[#181B22] text-[#E5C158] border border-[#D4AF37]/30'
                      : 'text-neutral-400 hover:text-white border border-transparent'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Aba 1: Frequências & Qui-Quadrado */}
          {activeTab === 'frequencias' && data.frequencies && (
            <div className="space-y-6">
              <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
                      Frequência Observada vs. Esperado Teórico por Dezena
                    </h2>
                    <p className="mt-0.5 text-xs text-neutral-400">
                      Linha tracejada indica o valor esperado uniforme E = N_concursos × m / U.
                    </p>
                  </div>
                  <select
                    aria-label="Ordenação de frequências"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                    className="rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-1.5 text-xs text-[#F1F2F4]"
                  >
                    <option value="number_asc">Ordem numérica</option>
                    <option value="freq_desc">Mais frequentes na amostra</option>
                    <option value="freq_asc">Menos frequentes na amostra</option>
                  </select>
                </div>

                <NumberFrequencyChart items={data.frequencies.items} />

                <div className="overflow-x-auto max-h-[380px] border-t border-white/8 pt-4">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-white/8 text-neutral-400">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Dezena</th>
                        <th className="py-2 px-3 text-right font-medium">Absoluta</th>
                        <th className="py-2 px-3 text-right font-medium">% Concursos</th>
                        <th className="py-2 px-3 text-right font-medium">Esperado</th>
                        <th className="py-2 px-3 text-right font-medium">Desvio</th>
                        <th className="py-2 pl-3 text-right font-medium">Resíduo z</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/6">
                      {sortedFrequencyItems.map((row) => (
                        <tr key={row.number} className="hover:bg-white/[0.02]">
                          <td className="py-2 pr-3 font-mono-tabular font-semibold text-[#E5C158]">
                            {String(row.number).padStart(2, '0')}
                          </td>
                          <td className="py-2 px-3 text-right font-mono-tabular text-[#F1F2F4]">
                            {row.absolute_frequency}
                          </td>
                          <td className="py-2 px-3 text-right font-mono-tabular text-neutral-300">
                            {row.percentage_of_contests.toFixed(2)}%
                          </td>
                          <td className="py-2 px-3 text-right font-mono-tabular text-neutral-400">
                            {row.expected_frequency.toFixed(2)}
                          </td>
                          <td
                            className={`py-2 px-3 text-right font-mono-tabular ${
                              row.deviation_from_expected >= 0 ? 'text-emerald-400' : 'text-neutral-400'
                            }`}
                          >
                            {row.deviation_from_expected >= 0 ? '+' : ''}
                            {row.deviation_from_expected.toFixed(2)}
                          </td>
                          <td className="py-2 pl-3 text-right font-mono-tabular text-neutral-300">
                            {row.standardized_residual.toFixed(2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              {data.frequencies.chi_square_test && (
                <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-3">
                  <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
                    {data.frequencies.chi_square_test.test_name}
                  </h2>
                  <p className="text-xs text-neutral-300">
                    <span className="font-medium text-neutral-200">Hipótese nula (H0):</span>{' '}
                    {data.frequencies.chi_square_test.null_hypothesis}
                  </p>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 pt-1">
                    <div className="rounded-lg border border-white/8 bg-[#0A0B0E] p-3">
                      <p className="text-[11px] text-neutral-400">Qui-Quadrado Corrigido</p>
                      <p className="mt-1 font-mono-tabular text-base font-semibold text-[#F1F2F4]">
                        {data.frequencies.chi_square_test.chi_square_corrected.toFixed(4)}
                      </p>
                    </div>
                    <div className="rounded-lg border border-white/8 bg-[#0A0B0E] p-3">
                      <p className="text-[11px] text-neutral-400">Graus de Liberdade (gl)</p>
                      <p className="mt-1 font-mono-tabular text-base font-semibold text-[#F1F2F4]">
                        {data.frequencies.chi_square_test.degrees_of_freedom}
                      </p>
                    </div>
                    <div className="rounded-lg border border-white/8 bg-[#0A0B0E] p-3">
                      <p className="text-[11px] text-neutral-400">p-valor</p>
                      <p className="mt-1 font-mono-tabular text-base font-semibold text-[#E5C158]">
                        {data.frequencies.chi_square_test.p_value.toFixed(6)}
                      </p>
                    </div>
                    <div className="rounded-lg border border-white/8 bg-[#0A0B0E] p-3">
                      <p className="text-[11px] text-neutral-400">Esperado / Dezena</p>
                      <p className="mt-1 font-mono-tabular text-base font-semibold text-[#F1F2F4]">
                        {data.frequencies.chi_square_test.expected_frequency_per_number.toFixed(2)}
                      </p>
                    </div>
                  </div>
                  <div className="space-y-1.5 text-xs text-neutral-400 border-t border-white/8 pt-3">
                    <p>{data.frequencies.chi_square_test.cochran_note}</p>
                    <p>{data.frequencies.chi_square_test.multiple_comparisons_note}</p>
                    <p>{data.frequencies.chi_square_test.limitations}</p>
                  </div>
                </section>
              )}
            </div>
          )}

          {/* Aba 2: Intervalos & Recência */}
          {activeTab === 'intervalos' && data.intervals && (
            <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-4">
              <div>
                <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
                  Intervalos Históricos e Recência (Sem Valor Preditivo)
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-neutral-300">
                  {data.intervals.non_predictive_explanation}
                </p>
              </div>

              <div className="overflow-x-auto max-h-[420px]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/8 text-neutral-400">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Dezena</th>
                      <th className="py-2 px-3 text-right font-medium">Aparições</th>
                      <th className="py-2 px-3 text-right font-medium">Último Concurso</th>
                      <th className="py-2 px-3 text-right font-medium">Sem Sair Há</th>
                      <th className="py-2 px-3 text-right font-medium">Interv. Médio</th>
                      <th className="py-2 px-3 text-right font-medium">Mín / Máx</th>
                      <th className="py-2 pl-3 text-right font-medium">Mediana</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/6">
                    {data.intervals.items.map((item) => (
                      <tr key={item.number} className="hover:bg-white/[0.02]">
                        <td className="py-2 pr-3 font-mono-tabular font-semibold text-[#E5C158]">
                          {String(item.number).padStart(2, '0')}
                        </td>
                        <td className="py-2 px-3 text-right font-mono-tabular text-[#F1F2F4]">
                          {item.appearances_in_period}
                        </td>
                        <td className="py-2 px-3 text-right font-mono-tabular text-neutral-300">
                          {item.last_contest_number ? `#${item.last_contest_number}` : 'Nunca na amostra'}
                        </td>
                        <td className="py-2 px-3 text-right font-mono-tabular text-neutral-200">
                          {item.contests_since_last_seen !== null
                            ? `${item.contests_since_last_seen} conc.`
                            : '—'}
                        </td>
                        <td className="py-2 px-3 text-right font-mono-tabular text-neutral-300">
                          {item.mean_interval !== null ? item.mean_interval.toFixed(2) : '—'}
                        </td>
                        <td className="py-2 px-3 text-right font-mono-tabular text-neutral-400">
                          {item.min_interval !== null
                            ? `${item.min_interval} / ${item.max_interval}`
                            : '—'}
                        </td>
                        <td className="py-2 pl-3 text-right font-mono-tabular text-neutral-400">
                          {item.median_interval !== null ? item.median_interval.toFixed(1) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Aba 3: Distribuições */}
          {activeTab === 'distribuicoes' && data.distributions && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-4">
                <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
                  Paridade (Pares vs. Ímpares)
                </h2>
                <ParityDistributionChart items={data.distributions.parity_distribution} />
              </section>

              {data.distributions.sum_metrics && (
                <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-4">
                  <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
                    Soma das Dezenas & Amplitude
                  </h2>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <div>
                      <p className="text-[11px] text-neutral-400">Média da Soma</p>
                      <p className="font-mono-tabular text-lg font-semibold text-[#E5C158]">
                        {data.distributions.sum_metrics.mean.toFixed(2)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-neutral-400">Mediana</p>
                      <p className="font-mono-tabular text-lg font-semibold text-[#F1F2F4]">
                        {data.distributions.sum_metrics.median.toFixed(1)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-neutral-400">Desvio Padrão</p>
                      <p className="font-mono-tabular text-lg font-semibold text-[#F1F2F4]">
                        {data.distributions.sum_metrics.std_dev.toFixed(2)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-neutral-400">Mín / Máx Soma</p>
                      <p className="font-mono-tabular text-sm font-medium text-neutral-200">
                        {data.distributions.sum_metrics.min} – {data.distributions.sum_metrics.max}
                      </p>
                    </div>
                    {data.distributions.amplitude_metrics && (
                      <div>
                        <p className="text-[11px] text-neutral-400">Amplitude Média</p>
                        <p className="font-mono-tabular text-sm font-medium text-neutral-200">
                          {data.distributions.amplitude_metrics.amplitude_mean.toFixed(2)}
                        </p>
                      </div>
                    )}
                    <div>
                      <p className="text-[11px] text-neutral-400">Q25 – Q75</p>
                      <p className="font-mono-tabular text-sm font-medium text-neutral-200">
                        {data.distributions.sum_metrics.q25?.toFixed(1) ?? '—'} –{' '}
                        {data.distributions.sum_metrics.q75?.toFixed(1) ?? '—'}
                      </p>
                    </div>
                  </div>
                </section>
              )}

              <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-4">
                <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
                  Distribuição por Faixas / Décadas
                </h2>
                <BandsDistributionChart items={data.distributions.bands_distribution} />
              </section>

              <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-4">
                <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
                  Terminações (Dígito Final 0 a 9)
                </h2>
                <EndingsDistributionChart items={data.distributions.endings_distribution} />
              </section>

              <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-3 lg:col-span-2">
                <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
                  Números Consecutivos e Metades do Universo
                </h2>
                <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                  <div>
                    <p className="text-xs font-medium text-neutral-400 mb-2">
                      Pares adjacentes (n, n+1) por concurso
                    </p>
                    <table className="w-full text-left text-xs">
                      <tbody className="divide-y divide-white/6">
                        {data.distributions.consecutives_distribution.map((c) => (
                          <tr key={c.adjacent_pairs_count}>
                            <td className="py-1.5 text-neutral-200">
                              {c.adjacent_pairs_count} par(es) consecutivo(s)
                            </td>
                            <td className="py-1.5 text-right font-mono-tabular text-neutral-300">
                              {c.contests_count} ({c.percentage.toFixed(1)}%)
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-neutral-400 mb-2">
                      Divisão Inferior vs. Superior
                    </p>
                    <table className="w-full text-left text-xs">
                      <tbody className="divide-y divide-white/6">
                        {data.distributions.groups_distribution.map((g) => (
                          <tr key={g.group_label}>
                            <td className="py-1.5 text-neutral-200">{g.group_label}</td>
                            <td className="py-1.5 text-right font-mono-tabular text-neutral-300">
                              {g.total_hits} bolas · média {g.mean_per_contest.toFixed(2)}/conc. ({g.percentage.toFixed(1)}%)
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </section>
            </div>
          )}

          {/* Aba 4: Coocorrência */}
          {activeTab === 'coocorrencia' && data.cooccurrences && (
            <div className="space-y-6">
              <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                  <div>
                    <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
                      Associações para uma Dezena Foco
                    </h2>
                    <p className="mt-0.5 text-xs text-neutral-400">
                      Consulta quais dezenas mais acompanharam uma dezena específica nos concursos
                      da amostra (caráter puramente descritivo).
                    </p>
                  </div>
                  <form onSubmit={handleLoadFocusNumber} className="flex items-center gap-2">
                    <input
                      type="number"
                      min={data.lottery?.universeMin ?? 1}
                      max={data.lottery?.universeMax ?? 60}
                      value={focusNumberInput}
                      onChange={(e) => setFocusNumberInput(e.target.value)}
                      placeholder="Dezena (ex.: 10)"
                      aria-label="Dezena foco"
                      className="w-36 rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-1.5 font-mono-tabular text-xs text-[#F1F2F4]"
                    />
                    <button
                      type="submit"
                      disabled={focusLoading}
                      className="rounded-lg bg-[#D4AF37] px-3.5 py-1.5 text-xs font-semibold text-[#0A0B0E] hover:bg-[#E5C158] cursor-pointer whitespace-nowrap"
                    >
                      {focusLoading ? 'Calculando...' : 'Analisar Foco'}
                    </button>
                  </form>
                </div>

                {focusError && <p className="text-xs text-red-300">{focusError}</p>}
                {focusAssociations && (
                  <div className="border-t border-white/8 pt-3 space-y-2">
                    <p className="text-xs text-neutral-300">
                      Dezena <span className="font-mono-tabular text-[#E5C158]">{focusNumberInput}</span>{' '}
                      ocorreu em <span className="font-mono-tabular">{focusAppearances ?? 0}</span> concurso(s) da amostra.
                    </p>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
                      {focusAssociations.slice(0, 12).map((fa) => (
                        <div key={fa.partner_number} className="rounded-lg border border-white/8 bg-[#0A0B0E] p-2.5 text-xs">
                          <span className="font-mono-tabular font-semibold text-[#E5C158]">
                            +{String(fa.partner_number).padStart(2, '0')}
                          </span>
                          <p className="mt-1 font-mono-tabular text-neutral-300">
                            {fa.observed_count}× ({(fa.rate_when_focus_appears * 100).toFixed(1)}%)
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </section>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-3">
                  <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
                    Pares Mais Frequentes vs. Esperado Teórico
                  </h2>
                  <div className="overflow-x-auto max-h-[340px]">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-white/8 text-neutral-400">
                        <tr>
                          <th className="py-2 pr-3 font-medium">Par</th>
                          <th className="py-2 px-3 text-right font-medium">Observado</th>
                          <th className="py-2 px-3 text-right font-medium">Esperado</th>
                          <th className="py-2 pl-3 text-right font-medium">Diferença</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/6">
                        {data.cooccurrences.top_pairs.map((p) => (
                          <tr key={p.numbers.join('-')}>
                            <td className="py-2 pr-3 font-mono-tabular text-[#E5C158]">
                              {p.numbers.map((n) => String(n).padStart(2, '0')).join(' · ')}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-tabular text-[#F1F2F4]">
                              {p.observed_count}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-tabular text-neutral-400">
                              {p.expected_theoretical_count.toFixed(2)}
                            </td>
                            <td className="py-2 pl-3 text-right font-mono-tabular text-neutral-300">
                              {p.difference_from_expected >= 0 ? '+' : ''}
                              {p.difference_from_expected.toFixed(2)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>

                <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-3">
                  <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
                    Trincas Mais Frequentes vs. Esperado Teórico
                  </h2>
                  {data.cooccurrences.computation_notice && (
                    <p className="text-xs text-amber-300">{data.cooccurrences.computation_notice}</p>
                  )}
                  <div className="overflow-x-auto max-h-[340px]">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-white/8 text-neutral-400">
                        <tr>
                          <th className="py-2 pr-3 font-medium">Trinca</th>
                          <th className="py-2 px-3 text-right font-medium">Observado</th>
                          <th className="py-2 px-3 text-right font-medium">Esperado</th>
                          <th className="py-2 pl-3 text-right font-medium">Diferença</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/6">
                        {data.cooccurrences.top_triples.map((t) => (
                          <tr key={t.numbers.join('-')}>
                            <td className="py-2 pr-3 font-mono-tabular text-[#8B5CF6]">
                              {t.numbers.map((n) => String(n).padStart(2, '0')).join(' · ')}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-tabular text-[#F1F2F4]">
                              {t.observed_count}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-tabular text-neutral-400">
                              {t.expected_theoretical_count.toFixed(2)}
                            </td>
                            <td className="py-2 pl-3 text-right font-mono-tabular text-neutral-300">
                              {t.difference_from_expected >= 0 ? '+' : ''}
                              {t.difference_from_expected.toFixed(2)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            </div>
          )}

          {/* Aba 5: Comparador de Períodos */}
          {activeTab === 'comparador' && (
            <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
                    Comparador de Períodos Históricos (2 a 4 recortes)
                  </h2>
                  <p className="mt-0.5 text-xs text-neutral-400">
                    Compara tamanhos amostrais, médias de soma, amplitude e variações relativas entre
                    janelas históricas.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {periodDrafts.length < 4 && (
                    <button
                      type="button"
                      onClick={() =>
                        setPeriodDrafts((prev) => [
                          ...prev,
                          {
                            label: `Período ${prev.length + 1}`,
                            periodPreset: 'all',
                            startContest: '',
                            endContest: '',
                          },
                        ])
                      }
                      className="rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-1.5 text-xs text-neutral-200 hover:border-white/25 cursor-pointer"
                    >
                      + Adicionar Período
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleComparePeriods}
                    disabled={compareLoading}
                    className="rounded-lg bg-[#D4AF37] px-4 py-1.5 text-xs font-semibold text-[#0A0B0E] hover:bg-[#E5C158] cursor-pointer"
                  >
                    {compareLoading ? 'Comparando...' : 'Comparar no Motor Python'}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {periodDrafts.map((p, idx) => (
                  <div key={idx} className="rounded-lg border border-white/8 bg-[#0A0B0E] p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-[#E5C158]">
                        Período {idx + 1} {idx === 0 ? '(Referência)' : ''}
                      </span>
                      {periodDrafts.length > 2 && (
                        <button
                          type="button"
                          onClick={() =>
                            setPeriodDrafts((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="text-[11px] text-neutral-400 hover:text-red-300 cursor-pointer"
                        >
                          Remover
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <input
                        type="text"
                        value={p.label}
                        onChange={(e) =>
                          setPeriodDrafts((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, label: e.target.value } : item))
                          )
                        }
                        placeholder="Rótulo do período"
                        className="rounded-md border border-white/12 bg-[#12141A] px-2.5 py-1.5 text-xs text-[#F1F2F4]"
                      />
                      <select
                        value={p.periodPreset}
                        onChange={(e) =>
                          setPeriodDrafts((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? { ...item, periodPreset: e.target.value as PeriodPreset }
                                : item
                            )
                          )
                        }
                        className="rounded-md border border-white/12 bg-[#12141A] px-2.5 py-1.5 text-xs text-[#F1F2F4]"
                      >
                        <option value="all">Histórico completo</option>
                        <option value="last_10">Últimos 10</option>
                        <option value="last_25">Últimos 25</option>
                        <option value="last_50">Últimos 50</option>
                        <option value="last_100">Últimos 100</option>
                        <option value="custom_range">Faixa de concursos</option>
                      </select>
                    </div>
                    {p.periodPreset === 'custom_range' && (
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="number"
                          value={p.startContest}
                          onChange={(e) =>
                            setPeriodDrafts((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, startContest: e.target.value } : item
                              )
                            )
                          }
                          placeholder="Concurso inicial"
                          className="rounded-md border border-white/12 bg-[#12141A] px-2.5 py-1.5 font-mono-tabular text-xs text-[#F1F2F4]"
                        />
                        <input
                          type="number"
                          value={p.endContest}
                          onChange={(e) =>
                            setPeriodDrafts((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, endContest: e.target.value } : item
                              )
                            )
                          }
                          placeholder="Concurso final"
                          className="rounded-md border border-white/12 bg-[#12141A] px-2.5 py-1.5 font-mono-tabular text-xs text-[#F1F2F4]"
                        />
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {compareError && <p className="text-xs text-red-300">{compareError}</p>}

              {compareResult && (
                <div className="space-y-4 border-t border-white/8 pt-4">
                  {compareResult.sample_size_warning && (
                    <div className="rounded-lg border border-amber-500/30 bg-[#0A0B0E] p-3 text-xs text-amber-300">
                      {compareResult.sample_size_warning}
                    </div>
                  )}
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-white/8 text-neutral-400">
                        <tr>
                          <th className="py-2 pr-4 font-medium">Período</th>
                          <th className="py-2 px-4 text-right font-medium">Amostra (N)</th>
                          <th className="py-2 px-4 text-right font-medium">Faixa</th>
                          <th className="py-2 px-4 text-right font-medium">Média Soma</th>
                          <th className="py-2 px-4 text-right font-medium">Amplitude Média</th>
                          <th className="py-2 pl-4 text-right font-medium">Qui² p-valor</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/6">
                        {compareResult.periods.map((per) => (
                          <tr key={per.label}>
                            <td className="py-2.5 pr-4 font-medium text-[#E5C158]">{per.label}</td>
                            <td className="py-2.5 px-4 text-right font-mono-tabular text-[#F1F2F4]">
                              {per.analyzed_contests_count}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono-tabular text-neutral-300">
                              {per.first_contest ? `#${per.first_contest}–#${per.last_contest}` : '—'}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono-tabular text-neutral-200">
                              {per.sum_mean !== null ? per.sum_mean.toFixed(2) : '—'}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono-tabular text-neutral-200">
                              {per.amplitude_mean !== null ? per.amplitude_mean.toFixed(2) : '—'}
                            </td>
                            <td className="py-2.5 pl-4 text-right font-mono-tabular text-[#8B5CF6]">
                              {per.chi_square_p_value !== null ? per.chi_square_p_value.toFixed(4) : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
};

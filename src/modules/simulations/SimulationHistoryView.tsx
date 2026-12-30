import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  Copy,
  Edit3,
  Eye,
  Filter,
  GitCompare,
  History,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import type { NavSectionId } from '../ui/OverviewDashboard';
import { SimulationHistoryComparePanel } from './SimulationHistoryComparePanel';
import { SimulationHistoryDetailPanel } from './SimulationHistoryDetailPanel';
import type {
  ListSimulationHistoryFilters,
  SimulationHistoryKind,
  SimulationHistorySummary,
} from './history-types';
import {
  extractSummaryHighlights,
  formatHistoryDateTimePtBr,
  formatHistoryErrorDetail,
  formatShortPublicId,
  getSimulationKindLabel,
  getSimulationStatusLabel,
  safeCopyText,
} from './history-utils';
import { useSimulationHistory } from './useSimulationHistory';

interface CatalogOption {
  code: string;
  name: string;
}

const MAX_COMPARE_SELECTION = 5;
const PAGE_SIZE = 20;

export interface SimulationHistoryViewProps {
  onNavigate?: (section: NavSectionId) => void;
}

export const SimulationHistoryView: React.FC<SimulationHistoryViewProps> = ({ onNavigate }) => {
  const { firebaseUser, idToken, loading: authLoading, signInWithGoogle, authFetch } = useAuth();
  const {
    items,
    nextCursor,
    hasMore,
    loadingList,
    loadingMore,
    loadingDetail,
    updating,
    deleting,
    updatingIds,
    deletingIds,
    comparing,
    selectedDetail,
    comparison,
    errors,
    loadList,
    loadDetail,
    updateMetadata,
    remove,
    compare,
    clearError,
    clearDetail,
    clearComparison,
  } = useSimulationHistory(idToken);

  const [lotteryOptions, setLotteryOptions] = useState<CatalogOption[]>([]);
  const [searchInput, setSearchInput] = useState('');
  const [lotteryFilter, setLotteryFilter] = useState('');
  const [kindFilter, setKindFilter] = useState<SimulationHistoryKind | ''>('');
  const [fromDateInput, setFromDateInput] = useState('');
  const [toDateInput, setToDateInput] = useState('');
  const [appliedFilters, setAppliedFilters] = useState<ListSimulationHistoryFilters>({
    limit: PAGE_SIZE,
  });

  const [selectedCompareIds, setSelectedCompareIds] = useState<string[]>([]);
  const [detailOpen, setDetailOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);

  const [editingItem, setEditingItem] = useState<SimulationHistorySummary | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editNotes, setEditNotes] = useState('');

  const [deleteTarget, setDeleteTarget] = useState<SimulationHistorySummary | null>(null);

  // Carrega opções de modalidade do catálogo PostgreSQL sem inventar dados.
  useEffect(() => {
    let active = true;
    async function loadLotteries() {
      try {
        const res = await authFetch('/api/lotteries');
        if (!res.ok) return;
        const json = await res.json();
        if (!active || !Array.isArray(json.items)) return;
        setLotteryOptions(
          json.items
            .filter(
              (entry: { code?: unknown; name?: unknown }) =>
                typeof entry.code === 'string' && typeof entry.name === 'string'
            )
            .map((entry: { code: string; name: string }) => ({
              code: entry.code,
              name: entry.name,
            }))
        );
      } catch {
        // O filtro de modalidade permanece apenas com "Todas" se o catálogo falhar.
      }
    }
    loadLotteries();
    return () => {
      active = false;
    };
  }, [authFetch]);

  // Recarrega a lista quando o token ou os filtros aplicados mudam.
  useEffect(() => {
    if (!idToken) return;
    loadList(appliedFilters, false).catch(() => undefined);
  }, [idToken, appliedFilters, loadList]);

  // Limpa seleções locais quando o usuário sai.
  useEffect(() => {
    if (!idToken) {
      setSelectedCompareIds([]);
      setDetailOpen(false);
      setCompareOpen(false);
      setEditingItem(null);
      setDeleteTarget(null);
      setFeedbackMessage(null);
    }
  }, [idToken]);

  // Fecha modais via tecla Escape.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (deleteTarget && !deleting) setDeleteTarget(null);
      else if (editingItem && !updating) setEditingItem(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [deleteTarget, deleting, editingItem, updating]);

  const showTransientFeedback = useCallback((msg: string) => {
    setFeedbackMessage(msg);
    setTimeout(() => {
      setFeedbackMessage((curr) => (curr === msg ? null : curr));
    }, 4000);
  }, []);

  const handleApplyFilters = (e: React.FormEvent) => {
    e.preventDefault();
    const next: ListSimulationHistoryFilters = { limit: PAGE_SIZE };
    if (searchInput.trim()) next.search = searchInput.trim();
    if (lotteryFilter) next.lotteryCode = lotteryFilter;
    if (kindFilter) next.simulationKind = kindFilter;
    if (fromDateInput) next.fromDate = `${fromDateInput}T00:00:00.000Z`;
    if (toDateInput) next.toDate = `${toDateInput}T23:59:59.999Z`;
    setAppliedFilters(next);
  };

  const handleClearFilters = () => {
    setSearchInput('');
    setLotteryFilter('');
    setKindFilter('');
    setFromDateInput('');
    setToDateInput('');
    setAppliedFilters({ limit: PAGE_SIZE });
  };

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore || loadingList) return;
    await loadList({ ...appliedFilters, cursor: nextCursor }, true).catch(() => undefined);
  };

  const handleRefresh = async () => {
    await loadList(appliedFilters, false).catch(() => undefined);
  };

  const handleOpenDetail = async (publicId: string) => {
    setDetailOpen(true);
    setCompareOpen(false);
    await loadDetail(publicId).catch(() => undefined);
  };

  const handleBackToList = () => {
    setDetailOpen(false);
    clearDetail();
  };

  const handleToggleCompare = (publicId: string) => {
    setSelectedCompareIds((prev) => {
      if (prev.includes(publicId)) {
        return prev.filter((id) => id !== publicId);
      }
      if (prev.length >= MAX_COMPARE_SELECTION) {
        return prev;
      }
      return [...prev, publicId];
    });
  };

  const handleRunCompare = async () => {
    if (selectedCompareIds.length < 2 || comparing) return;
    setCompareOpen(true);
    setDetailOpen(false);
    await compare(selectedCompareIds).catch(() => undefined);
  };

  const handleOpenEdit = (item: SimulationHistorySummary) => {
    clearError('update');
    setEditingItem(item);
    setEditTitle(item.title ?? '');
    setEditNotes(item.notes ?? '');
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem || updating) return;
    try {
      const updated = await updateMetadata(editingItem.publicId, {
        title: editTitle.trim() ? editTitle.trim() : null,
        notes: editNotes.trim() ? editNotes.trim() : null,
      });
      if (updated) {
        setEditingItem(null);
        showTransientFeedback('Metadados da simulação atualizados.');
      }
    } catch {
      // Erro exibido no modal via errors.update
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    const targetId = deleteTarget.publicId;
    try {
      const deleted = await remove(targetId);
      if (deleted) {
        setSelectedCompareIds((prev) => prev.filter((id) => id !== targetId));
        if (selectedDetail?.publicId === targetId) {
          setDetailOpen(false);
        }
        setDeleteTarget(null);
        showTransientFeedback('Simulação removida do histórico ativo (exclusão lógica).');
      }
    } catch {
      // Erro exibido no modal via errors.delete
    }
  };

  const handleCopyId = async (publicId: string) => {
    const ok = await safeCopyText(publicId);
    if (ok) {
      setCopiedId(publicId);
      setTimeout(() => setCopiedId((curr) => (curr === publicId ? null : curr)), 2000);
    }
  };

  const listError = errors.list ? formatHistoryErrorDetail(errors.list) : null;
  const hasActiveFilters = Boolean(
    appliedFilters.search ||
      appliedFilters.lotteryCode ||
      appliedFilters.simulationKind ||
      appliedFilters.fromDate ||
      appliedFilters.toDate
  );

  return (
    <div className="space-y-6">
      {/* Cabeçalho */}
      <header className="rounded-xl border border-white/8 bg-[#12141A] p-5 sm:p-6 space-y-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <p className="text-xs font-medium text-[#E5C158]">
              Etapa 5.4 · Persistência Auditável
            </p>
            <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F1F2F4]">
              Histórico de simulações
            </h1>
            <p className="max-w-3xl text-sm leading-relaxed text-neutral-300">
              Consulte, audite a integridade criptográfica, compare registros persistidos, edite
              anotações e remova logicamente suas simulações salvas.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('simulador')}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-white/12 bg-[#0D0F14] px-4 py-2 text-xs font-medium text-neutral-200 hover:border-[#D4AF37]/50 hover:text-white cursor-pointer whitespace-nowrap"
              >
                <span>Nova simulação</span>
                <ArrowUpRight className="h-3.5 w-3.5 text-[#E5C158]" aria-hidden="true" />
              </button>
            )}
            {idToken && (
              <button
                type="button"
                onClick={handleRefresh}
                disabled={loadingList}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-white/12 bg-[#0D0F14] px-3.5 py-2 text-xs font-medium text-neutral-200 hover:text-white disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Atualizar</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Gate de Autenticação */}
      {!authLoading && (!firebaseUser || !idToken) ? (
        <section
          role="region"
          aria-label="Autenticação necessária para acessar o histórico"
          className="rounded-xl border border-[#D4AF37]/35 bg-[#12141A] p-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-3">
            <Lock className="h-5 w-5 text-[#E5C158] shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <h2 className="font-display text-sm font-semibold text-[#F1F2F4]">
                Autenticação obrigatória
              </h2>
              <p className="text-xs leading-relaxed text-neutral-300">
                Cada usuário acessa exclusivamente seu próprio histórico de simulações. Entre com
                sua conta Google para visualizar ou gerenciar registros salvos.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={signInWithGoogle}
            className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#D4AF37] px-5 py-2.5 text-sm font-semibold text-[#0A0B0E] hover:bg-[#E5C158] cursor-pointer whitespace-nowrap shrink-0"
          >
            Entrar com Google
          </button>
        </section>
      ) : (
        <>
          {/* Feedback transitório de sucesso */}
          {feedbackMessage && (
            <div
              role="status"
              className="flex items-center justify-between gap-3 rounded-lg border border-[#D4AF37]/35 bg-[#D4AF37]/10 px-4 py-3 text-xs text-[#F1F2F4]"
            >
              <span>{feedbackMessage}</span>
              <button
                type="button"
                onClick={() => setFeedbackMessage(null)}
                aria-label="Fechar aviso"
                className="p-1 text-neutral-300 hover:text-white cursor-pointer"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          {/* Painel de Comparação Histórica */}
          {compareOpen && (
            <SimulationHistoryComparePanel
              comparison={comparison}
              loading={comparing}
              error={errors.compare}
              onClose={() => {
                setCompareOpen(false);
                clearComparison();
              }}
            />
          )}

          {/* Painel de Detalhes */}
          {detailOpen ? (
            <SimulationHistoryDetailPanel
              detail={selectedDetail}
              loading={loadingDetail}
              error={errors.detail}
              updating={selectedDetail ? updatingIds.includes(selectedDetail.publicId) : false}
              deleting={selectedDetail ? deletingIds.includes(selectedDetail.publicId) : false}
              onBack={handleBackToList}
              onEdit={handleOpenEdit}
              onDelete={(item) => {
                clearError('delete');
                setDeleteTarget(item);
              }}
            />
          ) : (
            <div className="space-y-4">
              {/* Filtros */}
              <form
                onSubmit={handleApplyFilters}
                className="rounded-xl border border-white/8 bg-[#12141A] p-4 sm:p-5 space-y-4"
              >
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                  <div className="space-y-1 lg:col-span-2">
                    <label
                      htmlFor="history-search"
                      className="block text-xs font-medium text-neutral-300"
                    >
                      Buscar por título
                    </label>
                    <div className="relative">
                      <Search
                        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-500"
                        aria-hidden="true"
                      />
                      <input
                        id="history-search"
                        type="text"
                        maxLength={120}
                        value={searchInput}
                        onChange={(e) => setSearchInput(e.target.value)}
                        placeholder="Ex.: Mega-Sena seed 42"
                        className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] pl-9 pr-3 py-2 text-sm text-[#F1F2F4] placeholder:text-neutral-500 focus:border-[#D4AF37] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="history-lottery-filter"
                      className="block text-xs font-medium text-neutral-300"
                    >
                      Modalidade
                    </label>
                    <select
                      id="history-lottery-filter"
                      value={lotteryFilter}
                      onChange={(e) => setLotteryFilter(e.target.value)}
                      className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
                    >
                      <option value="">Todas</option>
                      {lotteryOptions.map((opt) => (
                        <option key={opt.code} value={opt.code}>
                          {opt.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="history-kind-filter"
                      className="block text-xs font-medium text-neutral-300"
                    >
                      Tipo de simulação
                    </label>
                    <select
                      id="history-kind-filter"
                      value={kindFilter}
                      onChange={(e) => setKindFilter(e.target.value as SimulationHistoryKind | '')}
                      className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
                    >
                      <option value="">Todos</option>
                      <option value="monte_carlo">Monte Carlo</option>
                      <option value="compare">Comparador</option>
                      <option value="scenario_lab">Laboratório de Cenários</option>
                      <option value="legacy_unknown">Registro legado</option>
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <label
                        htmlFor="history-from-date"
                        className="block text-xs font-medium text-neutral-300"
                      >
                        De
                      </label>
                      <input
                        id="history-from-date"
                        type="date"
                        value={fromDateInput}
                        onChange={(e) => setFromDateInput(e.target.value)}
                        className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-2 py-2 font-mono-tabular text-xs text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor="history-to-date"
                        className="block text-xs font-medium text-neutral-300"
                      >
                        Até
                      </label>
                      <input
                        id="history-to-date"
                        type="date"
                        value={toDateInput}
                        onChange={(e) => setToDateInput(e.target.value)}
                        className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-2 py-2 font-mono-tabular text-xs text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
                      />
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/8 pt-3">
                  <p className="text-[11px] text-neutral-500">
                    A listagem exibe resumos leves — o payload completo só é consultado e
                    verificado ao abrir uma simulação.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleClearFilters}
                      className="inline-flex min-h-[40px] items-center rounded-lg border border-white/10 px-3.5 py-2 text-xs text-neutral-300 hover:text-white cursor-pointer whitespace-nowrap"
                    >
                      Limpar filtros
                    </button>
                    <button
                      type="submit"
                      disabled={loadingList}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-semibold text-[#0A0B0E] hover:bg-[#E5C158] disabled:opacity-60 cursor-pointer whitespace-nowrap"
                    >
                      <Filter className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Aplicar filtros</span>
                    </button>
                  </div>
                </div>
              </form>

              {/* Barra de seleção para comparação histórica */}
              {selectedCompareIds.length > 0 && (
                <div className="flex flex-col gap-3 rounded-xl border border-[#D4AF37]/35 bg-[#12141A] p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="space-y-0.5 text-xs">
                    <p className="font-medium text-[#E5C158]">
                      {selectedCompareIds.length} de {MAX_COMPARE_SELECTION} simulações
                      selecionadas para comparação histórica
                    </p>
                    <p className="text-neutral-400">
                      Selecione entre 2 e 5 registros. Nenhum cálculo será reexecutado no motor
                      Python.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setSelectedCompareIds([])}
                      className="inline-flex min-h-[40px] items-center rounded-lg border border-white/12 px-3 py-2 text-xs text-neutral-300 hover:text-white cursor-pointer whitespace-nowrap"
                    >
                      Limpar seleção
                    </button>
                    <button
                      type="button"
                      onClick={handleRunCompare}
                      disabled={selectedCompareIds.length < 2 || comparing}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-semibold text-[#0A0B0E] hover:bg-[#E5C158] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      {comparing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <GitCompare className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>Comparar selecionadas</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Erro na listagem */}
              {listError && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-red-500/35 bg-red-950/20 p-4 text-xs text-red-200"
                >
                  <AlertCircle
                    className="h-4 w-4 text-red-400 shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <div className="space-y-0.5">
                    <p className="font-semibold text-red-100">{listError.title}</p>
                    <p className="leading-relaxed">{listError.description}</p>
                  </div>
                </div>
              )}

              {/* Estados de carregamento, vazio e lista responsiva */}
              {loadingList ? (
                <div
                  aria-label="Carregando histórico de simulações"
                  className="space-y-3"
                >
                  {[0, 1, 2].map((idx) => (
                    <div
                      key={idx}
                      className="rounded-xl border border-white/8 bg-[#12141A] p-5 space-y-3"
                    >
                      <div className="h-5 w-1/2 rounded bg-white/5" />
                      <div className="h-3 w-3/4 rounded bg-white/5" />
                      <div className="h-8 w-full rounded bg-white/5" />
                    </div>
                  ))}
                </div>
              ) : items.length === 0 ? (
                <section className="rounded-xl border border-white/8 bg-[#12141A] p-8 text-center space-y-3">
                  <History className="mx-auto h-8 w-8 text-neutral-500" aria-hidden="true" />
                  <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
                    {hasActiveFilters
                      ? 'Nenhuma simulação encontrada para os filtros aplicados'
                      : 'Seu histórico de simulações está vazio'}
                  </h2>
                  <p className="mx-auto max-w-md text-xs leading-relaxed text-neutral-400">
                    {hasActiveFilters
                      ? 'Ajuste ou limpe os filtros para visualizar outras simulações salvas.'
                      : 'Execute uma simulação no Simulador Monte Carlo, Comparador ou Laboratório de Cenários e clique em “Salvar no histórico”.'}
                  </p>
                  <div className="pt-2">
                    {hasActiveFilters ? (
                      <button
                        type="button"
                        onClick={handleClearFilters}
                        className="inline-flex min-h-[42px] items-center rounded-lg border border-white/12 px-4 py-2 text-xs font-medium text-neutral-200 hover:text-white cursor-pointer"
                      >
                        Limpar filtros
                      </button>
                    ) : (
                      onNavigate && (
                        <button
                          type="button"
                          onClick={() => onNavigate('simulador')}
                          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-[#D4AF37] px-5 py-2.5 text-sm font-semibold text-[#0A0B0E] hover:bg-[#E5C158] cursor-pointer"
                        >
                          <span>Ir para o Simulador</span>
                          <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                        </button>
                      )
                    )}
                  </div>
                </section>
              ) : (
                <div className="space-y-3">
                  {items.map((item) => {
                    const highlights = extractSummaryHighlights(item);
                    const isSelected = selectedCompareIds.includes(item.publicId);
                    const compareDisabled =
                      !isSelected && selectedCompareIds.length >= MAX_COMPARE_SELECTION;
                    const isUpdatingItem = updatingIds.includes(item.publicId);
                    const isDeletingItem = deletingIds.includes(item.publicId);

                    return (
                      <article
                        key={item.publicId}
                        className={`rounded-xl border bg-[#12141A] p-4 sm:p-5 space-y-4 transition-colors ${
                          isSelected ? 'border-[#D4AF37]/60' : 'border-white/8'
                        }`}
                      >
                        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                          <div className="min-w-0 space-y-1.5">
                            <h2 className="font-display text-base font-semibold text-[#F1F2F4] break-words">
                              {item.title ||
                                `${getSimulationKindLabel(item.simulationKind)} — ${item.lotteryName}`}
                            </h2>
                            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-neutral-400">
                              <span className="font-medium text-[#E5C158]">
                                {getSimulationKindLabel(item.simulationKind)}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>{item.lotteryName}</span>
                              <span aria-hidden="true">·</span>
                              <span>{getSimulationStatusLabel(item.status)}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono-tabular">
                                {formatHistoryDateTimePtBr(item.executedAtUtc ?? item.createdAt)}
                              </span>
                            </p>
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-neutral-500">
                              <span>
                                ID:{' '}
                                <span
                                  className="font-mono-tabular text-neutral-300"
                                  title={item.publicId}
                                >
                                  {formatShortPublicId(item.publicId)}
                                </span>
                              </span>
                              <button
                                type="button"
                                onClick={() => handleCopyId(item.publicId)}
                                aria-label={`Copiar ID ${item.publicId}`}
                                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-neutral-400 hover:bg-white/5 hover:text-white cursor-pointer"
                              >
                                {copiedId === item.publicId ? (
                                  <Check className="h-3 w-3 text-[#E5C158]" aria-hidden="true" />
                                ) : (
                                  <Copy className="h-3 w-3" aria-hidden="true" />
                                )}
                                <span>{copiedId === item.publicId ? 'Copiado' : 'Copiar'}</span>
                              </button>
                            </div>
                          </div>

                          {/* Ações responsivas com alvos >= 40px */}
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <label
                              className={`inline-flex min-h-[40px] items-center gap-2 rounded-lg border px-3 py-1.5 text-xs select-none ${
                                isSelected
                                  ? 'border-[#D4AF37]/60 bg-[#D4AF37]/10 text-[#E5C158] cursor-pointer'
                                  : compareDisabled
                                    ? 'border-white/8 bg-[#0D0F14] text-neutral-500 cursor-not-allowed'
                                    : 'border-white/10 bg-[#0D0F14] text-neutral-300 hover:border-white/25 cursor-pointer'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={isSelected}
                                disabled={compareDisabled}
                                onChange={() => handleToggleCompare(item.publicId)}
                                className="h-4 w-4 accent-[#D4AF37]"
                              />
                              <span>Comparar</span>
                            </label>

                            <button
                              type="button"
                              onClick={() => handleOpenDetail(item.publicId)}
                              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/12 bg-[#0D0F14] px-3 py-1.5 text-xs font-medium text-neutral-200 hover:border-[#D4AF37]/50 hover:text-white cursor-pointer whitespace-nowrap"
                            >
                              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Visualizar</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => handleOpenEdit(item)}
                              disabled={isUpdatingItem || isDeletingItem}
                              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/12 bg-[#0D0F14] px-3 py-1.5 text-xs font-medium text-neutral-200 hover:border-white/25 hover:text-white disabled:opacity-50 cursor-pointer whitespace-nowrap"
                            >
                              {isUpdatingItem ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              ) : (
                                <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              <span>Editar</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                clearError('delete');
                                setDeleteTarget(item);
                              }}
                              disabled={isUpdatingItem || isDeletingItem}
                              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-red-500/30 bg-red-950/15 px-3 py-1.5 text-xs font-medium text-red-200 hover:bg-red-950/30 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                            >
                              {isDeletingItem ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              ) : (
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              <span>Excluir</span>
                            </button>
                          </div>
                        </div>

                        {/* Resumo numérico tabular */}
                        <div className="grid grid-cols-2 gap-3 border-t border-white/8 pt-3 sm:grid-cols-3 lg:grid-cols-6 text-xs">
                          {highlights.map((h) => (
                            <div key={h.label}>
                              <p className="text-[11px] text-neutral-500">{h.label}</p>
                              <p className="mt-0.5 font-mono-tabular text-neutral-200 break-all">
                                {h.value}
                              </p>
                            </div>
                          ))}
                        </div>
                      </article>
                    );
                  })}

                  {/* Paginação por cursor */}
                  {hasMore && nextCursor && (
                    <div className="flex justify-center pt-2">
                      <button
                        type="button"
                        onClick={handleLoadMore}
                        disabled={loadingMore}
                        className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-white/12 bg-[#12141A] px-5 py-2.5 text-xs font-medium text-neutral-200 hover:border-[#D4AF37]/50 hover:text-white disabled:opacity-60 cursor-pointer"
                      >
                        {loadingMore && (
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        )}
                        <span>
                          {loadingMore ? 'Carregando mais...' : 'Carregar mais simulações'}
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Modal de Edição de Metadados (apenas título e observações) */}
      {editingItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-sim-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <form
            onSubmit={handleSaveEdit}
            className="w-full max-w-lg rounded-xl border border-white/12 bg-[#12141A] p-5 sm:p-6 space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="edit-sim-title"
                  className="font-display text-base font-semibold text-[#F1F2F4]"
                >
                  Editar metadados da simulação
                </h2>
                <p className="mt-0.5 text-xs text-neutral-400">
                  Apenas título e observações podem ser alterados. Parâmetros, seed e resultados
                  permanecem imutáveis.
                </p>
              </div>
              <button
                type="button"
                disabled={updating}
                onClick={() => setEditingItem(null)}
                aria-label="Fechar edição"
                className="rounded-lg p-1.5 text-neutral-400 hover:bg-white/5 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-3">
              <div className="space-y-1">
                <label htmlFor="edit-title-input" className="block text-xs font-medium text-neutral-300">
                  Título (máx. 160 caracteres)
                </label>
                <input
                  id="edit-title-input"
                  type="text"
                  maxLength={160}
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  disabled={updating}
                  className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="edit-notes-input" className="block text-xs font-medium text-neutral-300">
                  Observações (máx. 2.000 caracteres)
                </label>
                <textarea
                  id="edit-notes-input"
                  rows={4}
                  maxLength={2000}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  disabled={updating}
                  className="w-full rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
                />
              </div>
            </div>

            {errors.update && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-red-500/35 bg-red-950/20 p-3 text-xs text-red-200"
              >
                <AlertCircle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="font-semibold text-red-100">
                    {formatHistoryErrorDetail(errors.update).title}
                  </p>
                  <p className="mt-0.5">{formatHistoryErrorDetail(errors.update).description}</p>
                </div>
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2 border-t border-white/8 pt-4">
              <button
                type="button"
                disabled={updating}
                onClick={() => setEditingItem(null)}
                className="inline-flex min-h-[42px] items-center rounded-lg border border-white/12 px-4 py-2 text-xs font-medium text-neutral-300 hover:text-white cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={updating}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-[#D4AF37] px-5 py-2 text-xs font-semibold text-[#0A0B0E] hover:bg-[#E5C158] disabled:opacity-60 cursor-pointer"
              >
                {updating && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                <span>{updating ? 'Salvando...' : 'Salvar alterações'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal de Confirmação de Exclusão Lógica */}
      {deleteTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-sim-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-white/12 bg-[#12141A] p-5 sm:p-6 space-y-4">
            <div className="space-y-1.5">
              <h2
                id="delete-sim-title"
                className="font-display text-base font-semibold text-[#F1F2F4]"
              >
                Confirmar exclusão lógica
              </h2>
              <p className="text-xs leading-relaxed text-neutral-300">
                Deseja remover{' '}
                <span className="font-medium text-[#F1F2F4]">
                  {deleteTarget.title ||
                    `${getSimulationKindLabel(deleteTarget.simulationKind)} — ${deleteTarget.lotteryName}`}
                </span>{' '}
                do seu histórico ativo?
              </p>
              <p className="text-xs leading-relaxed text-neutral-400">
                Esta ação realiza exclusão lógica via API: o registro deixará de aparecer no seu
                histórico e não poderá mais ser consultado, editado ou comparado, sem exclusão física
                pelo navegador.
              </p>
            </div>

            {errors.delete && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-red-500/35 bg-red-950/20 p-3 text-xs text-red-200"
              >
                <AlertCircle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="font-semibold text-red-100">
                    {formatHistoryErrorDetail(errors.delete).title}
                  </p>
                  <p className="mt-0.5">{formatHistoryErrorDetail(errors.delete).description}</p>
                </div>
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2 border-t border-white/8 pt-4">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="inline-flex min-h-[42px] items-center rounded-lg border border-white/12 px-4 py-2 text-xs font-medium text-neutral-300 hover:text-white cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-red-600 px-5 py-2 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-60 cursor-pointer"
              >
                {deleting && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                <span>{deleting ? 'Excluindo...' : 'Confirmar exclusão'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

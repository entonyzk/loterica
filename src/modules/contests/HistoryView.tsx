import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, FileText, Search, ShieldCheck, X } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import {
  formatApiErrorMessage,
  parseApiErrorResponse,
  type ParsedApiError,
} from '../ui/api-error';

interface LotteryOption {
  id: number;
  name: string;
  code: string;
  status: string;
}

interface ContestRow {
  id: number;
  lotteryTypeId: number;
  lotteryName: string;
  lotteryCode: string;
  contestNumber: number;
  drawDate: string | null;
  status: string;
  validationStatus: string;
  sourceName: string | null;
  rawContentHash: string | null;
  revisionCount: number;
  numbers: number[];
}

interface ContestDetail {
  id: number;
  lotteryName: string;
  lotteryCode: string;
  contestNumber: number;
  drawDate: string | null;
  status: string;
  validationStatus: string;
  sourceName: string | null;
  sourceType: string | null;
  sourceUrl: string | null;
  adapterVersion: string | null;
  rawContentHash: string | null;
  collectedAt: string | null;
  importedAt: string | null;
  revisionCount: number;
  drawnNumbers: Array<{ numberValue: number; drawOrder: number | null; drawGroup: number }>;
  prizeTiers: Array<{
    id: number;
    tierName: string;
    tierOrder: number;
    winnersCount: number;
    prizeAmountCents: number;
  }>;
}

interface UserAnalysisItem {
  id: number;
  lotteryTypeId: number;
  lotteryName: string;
  lotteryCode: string;
  analysisType: string;
  parameters: Record<string, unknown>;
  resultSummary: Record<string, unknown>;
  executedAt: string;
}

function formatCentsPt(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export const HistoryView: React.FC = () => {
  const { idToken, authFetch } = useAuth();

  const [lotteries, setLotteries] = useState<LotteryOption[]>([]);
  const [lotteryFilter, setLotteryFilter] = useState<string>('');
  const [contestSearch, setContestSearch] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [totalContests, setTotalContests] = useState<number>(0);

  const [contests, setContests] = useState<ContestRow[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [statusBreakdown, setStatusBreakdown] = useState<{
    totalStored: number;
    eligibleCount: number;
    pendingValidationCount: number;
    divergentCount: number;
    rejectedCount: number;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedDetail, setSelectedDetail] = useState<ContestDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [userAnalyses, setUserAnalyses] = useState<UserAnalysisItem[]>([]);
  const [analysesLoading, setAnalysesLoading] = useState(false);
  const [analysesError, setAnalysesError] = useState<ParsedApiError | null>(null);

  useEffect(() => {
    let active = true;
    authFetch('/api/lotteries')
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then((json) => {
        if (active) setLotteries(json.items ?? []);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [authFetch]);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        params.set('page', String(page));
        params.set('limit', '15');
        if (lotteryFilter) params.set('lotteryId', lotteryFilter);
        if (contestSearch.trim() && /^\d+$/.test(contestSearch.trim())) {
          params.set('contestNumber', contestSearch.trim());
        }
        const res = await authFetch(`/api/contests?${params.toString()}`);
        if (!res.ok) {
          const parsedErr = await parseApiErrorResponse(
            res,
            'Não foi possível consultar concursos no momento.'
          );
          if (!active) return;
          setError(formatApiErrorMessage(parsedErr));
          return;
        }
        const data = await res.json();
        if (!active) return;
        setContests(data.items ?? []);
        setNotice(data.notice ?? null);
        setStatusBreakdown(data.statusBreakdown ?? null);
        setTotalContests(data.total ?? 0);
        setTotalPages(data.totalPages ?? 1);
      } catch (err) {
        if (!active) return;
        setError(
          err instanceof Error && err.message
            ? `Erro de comunicação ao carregar concursos: ${err.message}`
            : 'Erro ao carregar histórico de concursos.'
        );
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => {
      active = false;
    };
  }, [page, lotteryFilter, contestSearch, authFetch]);

  useEffect(() => {
    let active = true;
    async function loadAnalyses() {
      if (!idToken) {
        setUserAnalyses([]);
        setAnalysesError(null);
        return;
      }
      setAnalysesLoading(true);
      setAnalysesError(null);
      try {
        const res = await authFetch('/api/users/analyses', { method: 'GET' });
        if (!active) return;
        if (!res.ok) {
          const parsedErr = await parseApiErrorResponse(
            res,
            'Não foi possível consultar seu histórico de análises no momento.'
          );
          if (!active) return;
          setUserAnalyses([]);
          setAnalysesError(parsedErr);
          return;
        }
        const json = await res.json();
        if (active) setUserAnalyses(json.items ?? []);
      } catch (err) {
        if (!active) return;
        setUserAnalyses([]);
        setAnalysesError({
          status: 0,
          kind: 'unexpected',
          message:
            err instanceof Error && err.message
              ? `Falha de comunicação ao consultar análises: ${err.message}`
              : 'Falha de comunicação ao consultar análises.',
        });
      } finally {
        if (active) setAnalysesLoading(false);
      }
    }
    loadAnalyses();
    return () => {
      active = false;
    };
  }, [idToken, authFetch]);

  const openContestDetails = async (contestId: number) => {
    setDetailLoading(true);
    setDetailError(null);
    try {
      const res = await authFetch(`/api/contests/${contestId}`);
      if (!res.ok) {
        const parsedErr = await parseApiErrorResponse(
          res,
          'Não foi possível carregar os detalhes deste concurso.'
        );
        setDetailError(formatApiErrorMessage(parsedErr));
        return;
      }
      const json = await res.json();
      setSelectedDetail(json);
    } catch (err) {
      setDetailError(
        err instanceof Error && err.message
          ? `Falha de comunicação ao carregar detalhes do concurso: ${err.message}`
          : 'Falha de comunicação ao carregar detalhes do concurso.'
      );
    } finally {
      setDetailLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center gap-2 text-xs text-neutral-400">
          <span className="text-[#E5C158] font-medium">Etapa 4 · Série Histórica Auditável</span>
          <span aria-hidden="true">·</span>
          <span>Concursos, Dezenas Sorteadas, Premiações e Proveniência</span>
        </div>
        <h1 className="mt-1 font-display text-2xl font-semibold text-[#F1F2F4]">
          Histórico de Concursos e Análises
        </h1>
        <p className="mt-1 text-sm text-neutral-400">
          Consulta direta às tabelas `contests`, `drawn_numbers`, `prize_tiers` e
          `analysis_history` no Cloud SQL PostgreSQL.
        </p>
      </div>

      {/* Filtros e Busca */}
      <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
              Concursos Registrados ({totalContests})
            </h2>
            {statusBreakdown && statusBreakdown.totalStored > 0 && (
              <p className="mt-1 text-xs text-neutral-400">
                Elegíveis p/ estatística: <span className="font-mono-tabular text-[#E5C158]">{statusBreakdown.eligibleCount}</span>
                {' '}· Pendentes: <span className="font-mono-tabular">{statusBreakdown.pendingValidationCount}</span>
                {' '}· Divergentes: <span className="font-mono-tabular">{statusBreakdown.divergentCount}</span>
                {' '}· Rejeitados: <span className="font-mono-tabular">{statusBreakdown.rejectedCount}</span>
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="text-xs text-neutral-300">
              <span className="sr-only">Filtrar por modalidade</span>
              <select
                aria-label="Filtrar concursos por modalidade"
                value={lotteryFilter}
                onChange={(e) => {
                  setLotteryFilter(e.target.value);
                  setPage(1);
                }}
                className="rounded-lg border border-white/12 bg-[#0D0F14] px-3 py-2 text-xs text-neutral-100"
              >
                <option value="">Todas as modalidades</option>
                {lotteries.map((lot) => (
                  <option key={lot.id} value={lot.id}>
                    {lot.name}
                  </option>
                ))}
              </select>
            </label>

            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-neutral-500"
                aria-hidden="true"
              />
              <input
                type="text"
                inputMode="numeric"
                aria-label="Buscar por número do concurso"
                placeholder="Concurso #"
                value={contestSearch}
                onChange={(e) => {
                  setContestSearch(e.target.value);
                  setPage(1);
                }}
                className="w-36 rounded-lg border border-white/12 bg-[#0D0F14] py-2 pl-8 pr-3 font-mono-tabular text-xs text-neutral-100"
              />
            </div>
          </div>
        </div>

        {error ? (
          <p className="text-sm text-red-300">{error}</p>
        ) : loading ? (
          <div className="h-24 animate-pulse rounded-lg bg-white/5" />
        ) : contests.length === 0 ? (
          <div className="border-t border-white/8 pt-4">
            <p className="text-sm text-neutral-200">
              Nenhum concurso oficial ingerido até o momento.
            </p>
            <p className="mt-1 text-xs leading-relaxed text-neutral-400">
              {notice ??
                'Os concursos históricos aparecerão aqui após importação administrativa CSV/XLSX ou sincronização oficial na Central de Dados.'}
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/8 text-neutral-400">
                  <tr>
                    <th className="py-2 pr-4 font-medium">Modalidade</th>
                    <th className="py-2 px-3 font-medium">Concurso</th>
                    <th className="py-2 px-3 font-medium">Data</th>
                    <th className="py-2 px-3 font-medium">Dezenas Sorteadas</th>
                    <th className="py-2 px-3 font-medium">Validação</th>
                    <th className="py-2 pl-3 text-right font-medium">Proveniência</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/6">
                  {contests.map((c) => (
                    <tr key={c.id} className="hover:bg-white/[0.02]">
                      <td className="py-2.5 pr-4 text-neutral-200">{c.lotteryName}</td>
                      <td className="py-2.5 px-3 font-mono-tabular text-[#E5C158]">
                        #{c.contestNumber}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-neutral-400">
                        {c.drawDate ? new Date(c.drawDate).toLocaleDateString('pt-BR') : '—'}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-neutral-100">
                        {c.numbers && c.numbers.length > 0
                          ? c.numbers.map((n) => String(n).padStart(2, '0')).join(' · ')
                          : '—'}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-neutral-300">
                        {c.validationStatus}
                        {c.revisionCount > 1 ? ` (rev.${c.revisionCount})` : ''}
                      </td>
                      <td className="py-2.5 pl-3 text-right">
                        <button
                          type="button"
                          onClick={() => openContestDetails(c.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-white/12 bg-[#0D0F14] px-2.5 py-1 text-[11px] font-medium text-[#E5C158] hover:border-[#D4AF37]/50 cursor-pointer"
                        >
                          <FileText className="h-3 w-3" />
                          Detalhes
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between border-t border-white/8 pt-3 text-xs text-neutral-400">
              <span className="font-mono-tabular">
                Página {page} de {totalPages}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 rounded-md border border-white/12 bg-[#0D0F14] px-2.5 py-1 text-xs text-neutral-200 cursor-pointer disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Anterior
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-1 rounded-md border border-white/12 bg-[#0D0F14] px-2.5 py-1 text-xs text-neutral-200 cursor-pointer disabled:opacity-40"
                >
                  Próxima
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </section>

      {/* Painel de Detalhes + Proveniência */}
      {(detailLoading || selectedDetail) && (
        <section
          aria-label="Detalhes e proveniência do concurso"
          className="rounded-xl border border-[#D4AF37]/30 bg-[#12141A] p-6 space-y-4"
        >
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[#E5C158]" />
              <h3 className="font-display text-base font-semibold text-[#F1F2F4]">
                {selectedDetail
                  ? `${selectedDetail.lotteryName} · Concurso #${selectedDetail.contestNumber}`
                  : 'Carregando detalhes do concurso...'}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setSelectedDetail(null)}
              aria-label="Fechar detalhes do concurso"
              className="rounded-md p-1 text-neutral-400 hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {selectedDetail && (
            <div className="space-y-4 text-xs">
              <div className="flex flex-wrap gap-2">
                {selectedDetail.drawnNumbers.map((dn) => (
                  <span
                    key={`${dn.drawGroup}-${dn.numberValue}`}
                    className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#D4AF37]/40 bg-[#0D0F14] font-mono-tabular text-sm font-semibold text-[#E5C158]"
                  >
                    {String(dn.numberValue).padStart(2, '0')}
                  </span>
                ))}
              </div>

              <div className="grid grid-cols-1 gap-3 rounded-lg border border-white/8 bg-[#0D0F14] p-4 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <p className="text-neutral-400">Fonte</p>
                  <p className="mt-0.5 font-medium text-neutral-200">
                    {selectedDetail.sourceName ?? 'Não informada'}
                  </p>
                </div>
                <div>
                  <p className="text-neutral-400">Status / Revisões</p>
                  <p className="mt-0.5 font-mono-tabular text-neutral-200">
                    {selectedDetail.validationStatus} · rev.{selectedDetail.revisionCount}
                  </p>
                </div>
                <div>
                  <p className="text-neutral-400">Coleta / Importação</p>
                  <p className="mt-0.5 font-mono-tabular text-neutral-200">
                    {selectedDetail.importedAt
                      ? new Date(selectedDetail.importedAt).toLocaleString('pt-BR')
                      : '—'}
                  </p>
                </div>
                <div>
                  <p className="text-neutral-400">Hash Bruto (SHA-256)</p>
                  <p className="mt-0.5 truncate font-mono-tabular text-neutral-300">
                    {selectedDetail.rawContentHash ?? '—'}
                  </p>
                </div>
              </div>

              {selectedDetail.prizeTiers.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-white/8 text-neutral-400">
                      <tr>
                        <th className="py-1.5 pr-4 font-medium">Faixa de Premiação</th>
                        <th className="py-1.5 px-4 text-right font-medium">Ganhadores</th>
                        <th className="py-1.5 pl-4 text-right font-medium">Rateio</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/6">
                      {selectedDetail.prizeTiers.map((tier) => (
                        <tr key={tier.id}>
                          <td className="py-2 pr-4 text-neutral-200">{tier.tierName}</td>
                          <td className="py-2 px-4 text-right font-mono-tabular text-neutral-300">
                            {tier.winnersCount.toLocaleString('pt-BR')}
                          </td>
                          <td className="py-2 pl-4 text-right font-mono-tabular text-[#E5C158]">
                            {formatCentsPt(tier.prizeAmountCents)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Histórico de Análises Estatísticas do Usuário */}
      <section className="rounded-xl border border-white/8 bg-[#12141A] p-6">
        <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
          Histórico de Análises Estatísticas do Usuário
        </h2>
        {detailError && (
          <div
            role="alert"
            className="mb-4 rounded-lg border border-red-500/30 bg-red-500/5 p-3 text-xs text-red-200"
          >
            {detailError}
          </div>
        )}
        {!idToken ? (
          <p className="mt-2 text-xs leading-relaxed text-neutral-400">
            Entre na sua conta para registrar e consultar suas execuções salvas no Laboratório
            Estatístico (`GET /api/users/analyses`).
          </p>
        ) : analysesLoading ? (
          <div className="mt-3 h-16 animate-pulse rounded-lg bg-white/5" />
        ) : analysesError ? (
          <div
            role="alert"
            className={`mt-3 rounded-lg border p-3 text-xs ${
              analysesError.kind === 'auth'
                ? 'border-[#D4AF37]/35 bg-[#D4AF37]/5 text-[#F6E299]'
                : analysesError.kind === 'unavailable'
                  ? 'border-amber-500/35 bg-amber-500/5 text-amber-200'
                  : 'border-red-500/35 bg-red-500/5 text-red-200'
            }`}
          >
            {analysesError.status > 0
              ? formatApiErrorMessage(analysesError)
              : analysesError.message}
          </div>
        ) : userAnalyses.length === 0 ? (
          <p className="mt-2 text-xs text-neutral-400">
            Nenhuma análise salva até o momento. No Laboratório Estatístico, clique em &ldquo;Salvar
            no histórico&rdquo; após executar um estudo.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/8 text-neutral-400">
                <tr>
                  <th className="py-2 pr-3 font-medium">Modalidade</th>
                  <th className="py-2 px-3 font-medium">Análise</th>
                  <th className="py-2 px-3 font-medium">Dataset</th>
                  <th className="py-2 pl-3 text-right font-medium">Executada em</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/6">
                {userAnalyses.map((item) => (
                  <tr key={item.id}>
                    <td className="py-2 pr-3 text-neutral-200">{item.lotteryName}</td>
                    <td className="py-2 px-3 font-mono-tabular text-[#E5C158]">
                      {item.analysisType}
                    </td>
                    <td className="py-2 px-3 font-mono-tabular text-neutral-400">
                      {String(item.resultSummary?.datasetVersionTag ?? '—')}
                    </td>
                    <td className="py-2 pl-3 text-right font-mono-tabular text-neutral-400">
                      {new Date(item.executedAt).toLocaleString('pt-BR')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};

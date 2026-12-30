import React, { useEffect, useMemo, useState } from 'react';
import { Activity, AlertCircle, FlaskConical, GitCompare, History, Lock, ShieldCheck } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { formatApiErrorMessage, parseApiErrorResponse } from '../ui/api-error';
import { MonteCarloComparator } from './MonteCarloComparator';
import { MonteCarloSimulator } from './MonteCarloSimulator';
import { ScenarioLab } from './ScenarioLab';
import type {
  CatalogLotteryDetail,
  CatalogLotteryItem,
  CatalogTariffVersion,
  SimulationEngineMode,
  SimulationSubModuleId,
} from './simulation-types';
import { extractModalityBounds, isLotterySupportedForSimulation } from './simulation-utils';

export interface SimulationsViewProps {
  onOpenHistory?: () => void;
}

export const SimulationsView: React.FC<SimulationsViewProps> = ({ onOpenHistory }) => {
  const { firebaseUser, profile, idToken, loading: authLoading, signInWithGoogle, authFetch } = useAuth();

  const [activeTab, setActiveTab] = useState<SimulationSubModuleId>('simulator');
  const [engineMode, setEngineMode] = useState<SimulationEngineMode>('local');
  const [lotteries, setLotteries] = useState<CatalogLotteryItem[]>([]);
  const [selectedLotteryId, setSelectedLotteryId] = useState<number | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<CatalogLotteryDetail | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [authGateNotice, setAuthGateNotice] = useState(false);

  const isAdmin = profile?.role === 'admin' || profile?.role === 'super_admin';

  useEffect(() => {
    let active = true;
    async function loadCatalog() {
      setCatalogLoading(true);
      setCatalogError(null);
      try {
        const res = await authFetch('/api/lotteries');
        if (!res.ok) {
          const parsedErr = await parseApiErrorResponse(
            res,
            'Não foi possível consultar o catálogo oficial de modalidades.'
          );
          if (!active) return;
          setCatalogError(formatApiErrorMessage(parsedErr));
          return;
        }
        const json = await res.json();
        const items: CatalogLotteryItem[] = Array.isArray(json.items) ? json.items : [];
        if (!active) return;
        setLotteries(items);

        const firstSupported = items.find((item) => isLotterySupportedForSimulation(item));
        setSelectedLotteryId(firstSupported ? firstSupported.id : null);
      } catch (err) {
        if (!active) return;
        setCatalogError(
          err instanceof Error ? err.message : 'Erro ao carregar catálogo oficial de modalidades.'
        );
      } finally {
        if (active) setCatalogLoading(false);
      }
    }
    loadCatalog();
    return () => {
      active = false;
    };
  }, [authFetch]);

  useEffect(() => {
    if (selectedLotteryId === null) {
      setSelectedDetail(null);
      return;
    }
    let active = true;
    async function loadDetail(lotteryId: number) {
      try {
        const res = await authFetch(`/api/lotteries/${lotteryId}`);
        if (!res.ok) return;
        const json = (await res.json()) as CatalogLotteryDetail;
        if (active) {
          setSelectedDetail(json);
        }
      } catch {
        // O fallback utiliza activeTariffSummary do catálogo principal
      }
    }
    loadDetail(selectedLotteryId);
    return () => {
      active = false;
    };
  }, [selectedLotteryId, authFetch]);

  const selectedLottery = useMemo(
    () => lotteries.find((l) => l.id === selectedLotteryId) ?? null,
    [lotteries, selectedLotteryId]
  );

  const bounds = useMemo(() => extractModalityBounds(selectedLottery), [selectedLottery]);

  const tariffVersions = useMemo<CatalogTariffVersion[]>(() => {
    if (selectedDetail && selectedDetail.id === selectedLottery?.id && Array.isArray(selectedDetail.tariffVersions)) {
      return selectedDetail.tariffVersions;
    }
    return selectedLottery?.activeTariffSummary ? [selectedLottery.activeTariffSummary] : [];
  }, [selectedDetail, selectedLottery]);

  const unavailableLotteries = useMemo(
    () => lotteries.filter((item) => !isLotterySupportedForSimulation(item)),
    [lotteries]
  );

  const handleRequireAuth = () => {
    setAuthGateNotice(true);
  };

  const tabs: Array<{
    id: SimulationSubModuleId;
    label: string;
    icon: React.FC<{ className?: string }>;
  }> = [
    { id: 'simulator', label: 'Simulador Monte Carlo', icon: Activity },
    { id: 'comparator', label: 'Comparador de Configurações', icon: GitCompare },
    { id: 'scenario-lab', label: 'Laboratório de Cenários', icon: FlaskConical },
  ];

  return (
    <div className="space-y-6">
      {/* Cabeçalho Científico */}
      <header className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <p className="text-xs font-medium text-[#E5C158]">Etapa 5 · Simulação Auditável</p>
            <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-[#F1F2F4]">
              Central de Simulações Monte Carlo &amp; Laboratório de Cenários
            </h1>
            <p className="mt-1.5 max-w-3xl text-sm leading-relaxed text-neutral-300">
              Experimente sorteios equiprováveis reproduzíveis por seed, compare configurações sob
              fluxo pareado ou independente e analise cobertura combinatória exata com tarifas
              oficiais do PostgreSQL.
            </p>
          </div>

          {/* Controles: Motor + Modalidade */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-neutral-300">
                Motor de Simulação
              </span>
              <div
                role="group"
                aria-label="Motor de simulação"
                className="inline-flex min-h-[44px] items-center rounded-lg border border-white/12 bg-[#0A0B0E] p-1 text-xs"
              >
                <button
                  type="button"
                  aria-pressed={engineMode === 'local'}
                  onClick={() => setEngineMode('local')}
                  className={`rounded-md px-3 py-2 font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    engineMode === 'local'
                      ? 'bg-[#D4AF37] text-[#0A0B0E]'
                      : 'text-neutral-300 hover:text-white'
                  }`}
                >
                  Local Node.js
                </button>
                <button
                  type="button"
                  aria-pressed={engineMode === 'python'}
                  onClick={() => setEngineMode('python')}
                  className={`rounded-md px-3 py-2 font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    engineMode === 'python'
                      ? 'bg-[#7C3AED] text-white'
                      : 'text-neutral-300 hover:text-white'
                  }`}
                >
                  Python FastAPI
                </button>
              </div>
            </div>

            <div className="min-w-[240px] space-y-1.5">
              <label
                htmlFor="simulation-modality-select"
                className="block text-xs font-medium text-neutral-300"
              >
                Modalidade Ativa (Catálogo PostgreSQL)
              </label>
              <select
                id="simulation-modality-select"
                disabled={catalogLoading || lotteries.length === 0}
                value={selectedLotteryId !== null ? String(selectedLotteryId) : ''}
                onChange={(e) => setSelectedLotteryId(Number(e.target.value))}
                className="w-full min-h-[44px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 text-sm text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
              >
                {lotteries.length === 0 && <option value="">Carregando modalidades...</option>}
                {lotteries.map((item) => {
                  const supported = isLotterySupportedForSimulation(item);
                  return (
                    <option key={item.id} value={item.id} disabled={!supported}>
                      {item.name}
                      {supported ? '' : ' — Aguardando configuração oficial'}
                    </option>
                  );
                })}
              </select>
            </div>
          </div>
        </div>

        {/* Distinção Metodológica Obrigatória */}
        <div
          aria-label="Distinção metodológica entre probabilidade exata, frequência histórica e simulação"
          className="grid grid-cols-1 gap-3 border-t border-white/8 pt-4 md:grid-cols-3 text-xs"
        >
          <div className="rounded-lg border border-white/8 bg-[#0D0F14] p-3 space-y-1">
            <p className="font-semibold text-[#E5C158]">Probabilidade matemática exata</p>
            <p className="leading-relaxed text-neutral-400">
              Valor teórico deduzido por combinatória hipergeométrica (exato e imutável sob sorteios
              justos).
            </p>
          </div>
          <div className="rounded-lg border border-white/8 bg-[#0D0F14] p-3 space-y-1">
            <p className="font-semibold text-neutral-200">Frequência histórica observada</p>
            <p className="leading-relaxed text-neutral-400">
              Contagem descritiva de concursos oficiais passados; não altera nem prevê sorteios
              futuros.
            </p>
          </div>
          <div className="rounded-lg border border-white/8 bg-[#0D0F14] p-3 space-y-1">
            <p className="font-semibold text-violet-300">Resultado experimental de simulação</p>
            <p className="leading-relaxed text-neutral-400">
              Amostragem Monte Carlo sujeita a variância aleatória; não é previsão nem garantia de
              prêmio.
            </p>
          </div>
        </div>

        <div className="flex flex-col gap-2 border-t border-white/8 pt-4 text-xs text-neutral-400 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2">
            <ShieldCheck className="h-4 w-4 text-[#E5C158] shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Axioma Fundamental: resultados simulados ou históricos passados não alteram a
              probabilidade matemática de concursos futuros em sorteios justos e independentes.
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {bounds && (
              <span className="font-mono-tabular text-neutral-300 whitespace-nowrap">
                Universo {bounds.universeMin}..{bounds.universeMax} · Sorteio {bounds.drawnCount} ·
                Escolha {bounds.minNumbersToChoose}..{bounds.maxNumbersToChoose}
              </span>
            )}
            {onOpenHistory && (
              <button
                type="button"
                onClick={onOpenHistory}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/12 bg-[#0D0F14] px-3 py-1.5 text-xs font-medium text-neutral-200 hover:border-[#D4AF37]/50 hover:text-white cursor-pointer whitespace-nowrap shrink-0"
              >
                <History className="h-3.5 w-3.5 text-[#E5C158]" aria-hidden="true" />
                <span>Histórico de simulações</span>
              </button>
            )}
          </div>
        </div>

        {unavailableLotteries.length > 0 && (
          <p className="text-[11px] text-neutral-500">
            Modalidades indisponíveis para simulação até validação oficial de regras:{' '}
            {unavailableLotteries.map((u) => u.name).join(', ')}.
          </p>
        )}
      </header>

      {/* Gate de Autenticação */}
      {!authLoading && (!firebaseUser || !idToken) && (
        <section
          role="region"
          aria-label="Autenticação necessária para simular"
          className="rounded-xl border border-[#D4AF37]/35 bg-[#12141A] p-5 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-3">
            <Lock className="h-5 w-5 text-[#E5C158] shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <h2 className="font-display text-sm font-semibold text-[#F1F2F4]">
                Autenticação obrigatória para executar simulações
              </h2>
              <p className="text-xs leading-relaxed text-neutral-300">
                As simulações são processadas no servidor (motor{' '}
                {engineMode === 'local' ? 'local Node.js' : 'Python FastAPI'}) protegido por sessão
                autenticada e controle de concorrência.{' '}
                {authGateNotice
                  ? 'Faça login abaixo para liberar a execução.'
                  : 'Entre com sua conta Google para executar experimentos.'}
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
      )}

      {/* Navegação dos 3 Submódulos */}
      <div
        role="tablist"
        aria-label="Módulos de simulação"
        className="flex flex-wrap gap-2 border-b border-white/8 pb-3"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-4 py-2 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                isActive
                  ? 'border-[#D4AF37]/60 bg-[#181B22] text-[#E5C158]'
                  : 'border-white/8 bg-[#12141A] text-neutral-300 hover:border-white/20 hover:text-white'
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Estado de Erro / Sem Modalidade Habilitada */}
      {catalogError ? (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-red-500/35 bg-[#12141A] p-5 text-sm text-red-200"
        >
          <AlertCircle className="h-5 w-5 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold">Erro ao carregar catálogo de modalidades</p>
            <p className="mt-1 text-xs text-red-200/80">{catalogError}</p>
          </div>
        </div>
      ) : !catalogLoading && !bounds ? (
        <div className="rounded-xl border border-amber-500/35 bg-[#12141A] p-6 space-y-2">
          <h2 className="font-display text-base font-semibold text-amber-200">
            Nenhuma modalidade habilitada para simulação Monte Carlo
          </h2>
          <p className="text-xs leading-relaxed text-neutral-300">
            O catálogo atual não possui modalidades ativas com regras verificadas compatíveis
            (Mega-Sena ou Lotofácil). Modalidades com status aguardando configuração oficial permanecem
            bloqueadas até validação no PostgreSQL.
          </p>
        </div>
      ) : bounds ? (
        <div>
          {activeTab === 'simulator' && (
            <MonteCarloSimulator
              bounds={bounds}
              engineMode={engineMode}
              idToken={idToken}
              isAdmin={isAdmin}
              onRequireAuth={handleRequireAuth}
              onOpenHistory={onOpenHistory}
            />
          )}
          {activeTab === 'comparator' && (
            <MonteCarloComparator
              bounds={bounds}
              engineMode={engineMode}
              idToken={idToken}
              isAdmin={isAdmin}
              onRequireAuth={handleRequireAuth}
              onOpenHistory={onOpenHistory}
            />
          )}
          {activeTab === 'scenario-lab' && (
            <ScenarioLab
              bounds={bounds}
              engineMode={engineMode}
              tariffVersions={tariffVersions}
              idToken={idToken}
              isAdmin={isAdmin}
              onRequireAuth={handleRequireAuth}
              onOpenHistory={onOpenHistory}
            />
          )}
        </div>
      ) : null}
    </div>
  );
};

import React, { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Database, Layers, ShieldCheck, Sigma } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { buildHypergeometricDistribution } from '../probabilities/combinatorics';

export type NavSectionId =
  | 'inicio'
  | 'loterias'
  | 'estatisticas'
  | 'laboratorio'
  | 'combinacoes'
  | 'mega-virada'
  | 'simulador'
  | 'historico-simulacoes'
  | 'gerador'
  | 'fechamentos'
  | 'historico'
  | 'conta'
  | 'admin';

type ServiceConnectionState =
  | 'ready'
  | 'configured'
  | 'partial'
  | 'not_configured'
  | 'misconfigured';

interface ServiceDiagnostic {
  id: 'frontend' | 'backend' | 'postgresql' | 'firebase' | 'gemini' | 'math_engine';
  name: string;
  state: ServiceConnectionState;
  configured: boolean;
  requiredForUiStartup: boolean;
  requiredEnvVars: string[];
  missingEnvVars: string[];
  affectedFeatures: string[];
  configurationInstruction: string;
  note?: string;
}

interface HealthSummary {
  status: string;
  stage: string;
  database: string;
  axiom: string;
  mathEngine: {
    mode: string;
    configured?: boolean;
    authTokenConfigured?: boolean;
    availableInLocalSandbox: boolean;
    reason: string;
  };
  aiLayer: {
    provider: string;
    configured: boolean;
    isolatedFromMathCalculations: boolean;
  };
  environmentSummary?: {
    uiCanStart: boolean;
    backendOperational: boolean;
    optionalServicesConfigured: number;
    optionalServicesTotal: number;
    missingExternalServices: string[];
  };
  schemaEntitiesCount?: number;
  services?: ServiceDiagnostic[];
}

interface LatestContestPreview {
  id: number;
  lotteryName: string;
  contestNumber: number;
  drawDate: string | null;
  validationStatus: string;
  numbers: number[];
}

const SERVICE_STATE_META: Record<ServiceConnectionState, { label: string; className: string }> = {
  ready: { label: 'Pronto', className: 'text-emerald-400' },
  configured: { label: 'Configurado', className: 'text-[#E5C158]' },
  partial: { label: 'Parcial', className: 'text-amber-300' },
  not_configured: { label: 'Não configurado', className: 'text-neutral-300' },
  misconfigured: { label: 'Configuração inválida', className: 'text-red-300' },
};

interface OverviewDashboardProps {
  onNavigate: (section: NavSectionId) => void;
}

const MODULE_ROADMAP = [
  {
    name: 'Banco Relacional PostgreSQL e Proveniência Histórica',
    module: 'Dados & Persistência',
    stage: 'Etapas 1–4',
    status: 'Implementado',
  },
  {
    name: 'Catálogo Flexível de Modalidades (incl. +Milionária aguardando regras)',
    module: 'Modalidades',
    stage: 'Etapas 1–4',
    status: 'Implementado',
  },
  {
    name: 'Autenticação Firebase + Sincronização PostgreSQL + RBAC',
    module: 'Segurança & Usuários',
    stage: 'Etapa 1',
    status: 'Implementado',
  },
  {
    name: 'Estrutura Multiplataforma Web + PWA + Capacitor Android',
    module: 'Interface & Mobile',
    stage: 'Etapa 1',
    status: 'Implementado',
  },
  {
    name: 'Motor Matemático Especializado (Mega-Sena e Lotofácil)',
    module: 'Probabilidades & Combinatória',
    stage: 'Etapa 2',
    status: 'Implementado',
  },
  {
    name: 'Laboratório Avançado de Combinações (Fixos, Cobertura, Gerador e Comparador)',
    module: 'Laboratório de Combinações',
    stage: 'Etapa 3',
    status: 'Implementado',
  },
  {
    name: 'Ingestão de Resultados Históricos (CAIXA Isolada + CSV/XLSX + Divergências)',
    module: 'Dados Históricos & Concursos',
    stage: 'Etapa 4',
    status: 'Implementado',
  },
  {
    name: 'Laboratório Estatístico Descritivo (Qui-Quadrado, Atrasos, Padrões e Períodos)',
    module: 'Estatísticas & Probabilidades',
    stage: 'Etapa 4',
    status: 'Implementado',
  },
  {
    name: 'Simulador Monte Carlo, Comparador e Laboratório de Cenários',
    module: 'Simulações',
    stage: 'Etapa 5',
    status: 'Implementado',
  },
  {
    name: 'Motor de Backtesting, Gerador e Fechamentos Combinatórios',
    module: 'Estratégias & Fechamentos',
    stage: 'Etapas 5–6',
    status: 'Planejado',
  },
];

export const OverviewDashboard: React.FC<OverviewDashboardProps> = ({ onNavigate }) => {
  const { authFetch } = useAuth();
  const [lotteriesCount, setLotteriesCount] = useState<number | null>(null);
  const [specialEventsCount, setSpecialEventsCount] = useState<number | null>(null);
  const [contestsCount, setContestsCount] = useState<number | null>(null);
  const [latestContests, setLatestContests] = useState<LatestContestPreview[]>([]);
  const [health, setHealth] = useState<HealthSummary | null>(null);
  const [databaseMessage, setDatabaseMessage] = useState<string | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    async function loadOverview() {
      const [healthResult, lotResult, conResult] = await Promise.allSettled([
        fetch('/api/health').then(async (res) => {
          if (!res.ok) throw new Error('Diagnóstico de ambiente indisponível.');
          return (await res.json()) as HealthSummary;
        }),
        authFetch('/api/lotteries').then(async (res) => {
          const body = await res.json().catch(() => null);
          if (!res.ok) {
            return {
              ok: false as const,
              status: res.status,
              error: body?.error as string | undefined,
              message:
                (body?.message as string | undefined) ??
                'PostgreSQL indisponível para consultar modalidades.',
            };
          }
          return { ok: true as const, data: body };
        }),
        authFetch('/api/contests?limit=5').then(async (res) => {
          const body = await res.json().catch(() => null);
          if (!res.ok) {
            return {
              ok: false as const,
              status: res.status,
              error: body?.error as string | undefined,
              message:
                (body?.message as string | undefined) ??
                'PostgreSQL indisponível para consultar concursos.',
            };
          }
          return { ok: true as const, data: body };
        }),
      ]);

      if (!active) return;

      let dbNotice: string | null = null;
      if (healthResult.status === 'fulfilled') {
        setHealth(healthResult.value);
        setHealthError(null);
      } else {
        setHealthError(
          healthResult.reason instanceof Error
            ? healthResult.reason.message
            : 'Não foi possível carregar o diagnóstico de ambiente.'
        );
      }

      if (lotResult.status === 'fulfilled' && lotResult.value.ok) {
        const lotJson = lotResult.value.data;
        setLotteriesCount(lotJson.total ?? 0);
        const eventsTotal = Array.isArray(lotJson.items)
          ? lotJson.items.reduce(
              (acc: number, item: { specialEvents?: unknown[] }) =>
                acc + (item.specialEvents?.length ?? 0),
              0
            )
          : 0;
        setSpecialEventsCount(eventsTotal);
      } else {
        setLotteriesCount(null);
        setSpecialEventsCount(null);
        if (lotResult.status === 'fulfilled' && !lotResult.value.ok) {
          dbNotice = lotResult.value.message;
        } else {
          dbNotice = 'Não foi possível consultar o banco PostgreSQL neste ambiente.';
        }
      }

      if (conResult.status === 'fulfilled' && conResult.value.ok) {
        const conJson = conResult.value.data;
        setContestsCount(conJson.total ?? 0);
        setLatestContests(Array.isArray(conJson.items) ? conJson.items : []);
      } else {
        setContestsCount(null);
        setLatestContests([]);
        if (!dbNotice && conResult.status === 'fulfilled' && !conResult.value.ok) {
          dbNotice = conResult.value.message;
        }
      }

      setDatabaseMessage(dbNotice);
      setLoading(false);
    }
    loadOverview();
    return () => {
      active = false;
    };
  }, [authFetch]);

  // Curva teórica ilustrativa pura (amostragem hipergeométrica genérica N=50, k=5, m=5)
  const theoreticalCurve = useMemo(() => buildHypergeometricDistribution(50, 5, 5), []);
  const maxProb = useMemo(
    () => Math.max(...theoreticalCurve.map((p) => p.probability), 0.01),
    [theoreticalCurve]
  );

  return (
    <div className="space-y-8">
      {/* Focal Anchor: Hero Arquitetural + Gráfico Teórico */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-stretch">
        <div className="flex flex-col justify-between rounded-xl border border-white/8 bg-[#12141A] p-6 lg:col-span-7 lg:p-8">
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-xs text-neutral-400">
              <span className="text-[#E5C158] font-medium">Etapa 5.5.1</span>
              <span aria-hidden="true">·</span>
              <span>Simulação, Histórico Persistente &amp; Diagnóstico de Ambiente</span>
            </div>

            <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F1F2F4] sm:text-3xl text-balance">
              Inteligência matemática, estatística descritiva e simulação auditável.
            </h1>

            <p className="max-w-2xl text-sm leading-relaxed text-neutral-300">
              A plataforma LOTUS AI separa rigorosamente probabilidade teórica, frequência
              histórica observada, simulações Monte Carlo e interpretação conceitual por IA.
              Nenhum cálculo probabilístico é delegado a modelos generativos e nenhum resultado
              de sorteio é simulado sem fonte oficial validada.
            </p>
          </div>

          <div className="mt-6 border-t border-white/8 pt-5">
            <p className="text-xs font-medium text-[#E5C158]">
              Axioma Fundamental de Independência
            </p>
            <p className="mt-1.5 font-mono-tabular text-xs leading-relaxed text-neutral-300">
              {health?.axiom ??
                'Em sorteios justos e independentes, resultados anteriores não alteram a probabilidade matemática dos próximos resultados.'}
            </p>
          </div>
        </div>

        {/* Gráfico SVG Moderno: Distribuição Hipergeométrica Teórica de Referência */}
        <div className="flex flex-col justify-between rounded-xl border border-white/8 bg-[#12141A] p-6 lg:col-span-5">
          <div>
            <div className="flex items-center justify-between gap-4">
              <h2 className="font-display text-sm font-semibold text-[#F1F2F4]">
                Modelo Hipergeométrico de Referência
              </h2>
              <span className="font-mono-tabular text-xs text-[#8B5CF6]">P(X = h)</span>
            </div>
            <p className="mt-1 text-xs text-neutral-400">
              Exemplo teórico puro (N=50, k=5, m=5) · Sem dados de concursos reais
            </p>
          </div>

          <div className="my-5">
            <svg
              viewBox="0 0 360 150"
              className="w-full overflow-visible"
              role="img"
              aria-label="Gráfico de distribuição teórica hipergeométrica de referência"
            >
              {[0.25, 0.5, 0.75, 1].map((ratio) => {
                const y = 122 - ratio * 98;
                return (
                  <line
                    key={ratio}
                    x1="28"
                    y1={y}
                    x2="348"
                    y2={y}
                    stroke="rgba(255,255,255,0.06)"
                    strokeDasharray="3 3"
                  />
                );
              })}

              {theoreticalCurve.map((point, idx) => {
                const barWidth = 34;
                const gap = 18;
                const x = 40 + idx * (barWidth + gap);
                const height = Math.max(3, (point.probability / maxProb) * 98);
                const y = 122 - height;
                const isZeroOrLow = idx <= 1;
                return (
                  <g key={point.hits}>
                    <rect
                      x={x}
                      y={y}
                      width={barWidth}
                      height={height}
                      rx={4}
                      fill={isZeroOrLow ? '#7C3AED' : '#D4AF37'}
                      fillOpacity={isZeroOrLow ? 0.8 : 0.9}
                    />
                    <text
                      x={x + barWidth / 2}
                      y={140}
                      textAnchor="middle"
                      className="fill-neutral-400 text-[10px]"
                      style={{ fontFamily: 'var(--font-mono)' }}
                    >
                      {point.hits} ac.
                    </text>
                    <text
                      x={x + barWidth / 2}
                      y={y - 6}
                      textAnchor="middle"
                      className="fill-neutral-300 text-[9px]"
                      style={{ fontFamily: 'var(--font-mono)' }}
                    >
                      {(point.probability * 100).toFixed(2)}%
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/8 pt-4">
            <button
              type="button"
              onClick={() => onNavigate('estatisticas')}
              className="inline-flex items-center gap-1 text-xs font-medium text-neutral-300 hover:text-white cursor-pointer whitespace-nowrap"
            >
              Laboratório Estatístico
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate('laboratorio')}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#E5C158] hover:text-[#F6E299] cursor-pointer whitespace-nowrap"
            >
              Abrir Laboratório
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>

      {/* Strip de Métricas Estruturais (4 Colunas) */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-white/8 bg-[#12141A] p-5">
          <div className="flex items-center justify-between text-xs text-neutral-400">
            <span>Modalidades Cadastradas</span>
            <Layers className="h-4 w-4 text-[#D4AF37]" aria-hidden="true" />
          </div>
          <p className="mt-3 font-mono-tabular text-2xl font-semibold text-[#F1F2F4]">
            {loading || lotteriesCount === null ? '—' : lotteriesCount}
          </p>
          <p className="mt-1 text-xs text-neutral-400">
            {loading
              ? 'Consultando PostgreSQL'
              : lotteriesCount === null
                ? 'PostgreSQL não conectado'
                : `${specialEventsCount ?? 0} eventos especiais vinculados`}
          </p>
        </div>

        <div className="rounded-xl border border-white/8 bg-[#12141A] p-5">
          <div className="flex items-center justify-between text-xs text-neutral-400">
            <span>Concursos Verificados</span>
            <Database className="h-4 w-4 text-[#8B5CF6]" aria-hidden="true" />
          </div>
          <p className="mt-3 font-mono-tabular text-2xl font-semibold text-[#F1F2F4]">
            {loading || contestsCount === null ? '—' : contestsCount}
          </p>
          <p className="mt-1 text-xs text-neutral-400">
            {loading
              ? 'Consultando PostgreSQL'
              : contestsCount === null
                ? 'Aguardando conexão PostgreSQL'
                : 'Ingestão auditável ativa via Central de Dados'}
          </p>
        </div>

        <div className="rounded-xl border border-white/8 bg-[#12141A] p-5">
          <div className="flex items-center justify-between text-xs text-neutral-400">
            <span>Entidades Relacionais</span>
            <ShieldCheck className="h-4 w-4 text-[#D4AF37]" aria-hidden="true" />
          </div>
          <p className="mt-3 font-mono-tabular text-2xl font-semibold text-[#F1F2F4]">
            {loading || typeof health?.schemaEntitiesCount !== 'number'
              ? '—'
              : health.schemaEntitiesCount}
          </p>
          <p className="mt-1 text-xs text-neutral-400">
            Tabelas no schema PostgreSQL com proveniência e revisões
          </p>
        </div>

        <div className="rounded-xl border border-white/8 bg-[#12141A] p-5">
          <div className="flex items-center justify-between text-xs text-neutral-400">
            <span>Motor Matemático</span>
            <Sigma className="h-4 w-4 text-[#8B5CF6]" aria-hidden="true" />
          </div>
          <p className="mt-3 font-mono-tabular text-2xl font-semibold text-[#F1F2F4]">
            Python
          </p>
          <p className="mt-1 text-xs text-neutral-400">
            {health?.mathEngine?.configured && health?.mathEngine?.authTokenConfigured
              ? 'Configurado (disponibilidade não sondada)'
              : 'Não configurado neste ambiente'}
          </p>
        </div>
      </section>

      {/* Diagnóstico de Ambiente */}
      <section className="rounded-xl border border-white/8 bg-[#12141A] p-6">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
              Diagnóstico de Ambiente
            </h2>
            <p className="mt-0.5 text-xs text-neutral-400">
              Estado estrutural dos serviços sem expor chaves, senhas ou tokens internos.
            </p>
          </div>
          {health?.environmentSummary && (
            <span className="font-mono-tabular text-xs text-neutral-300">
              {health.environmentSummary.optionalServicesConfigured}/
              {health.environmentSummary.optionalServicesTotal} serviços externos configurados
            </span>
          )}
        </div>

        {healthError ? (
          <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-amber-200">
            {healthError}
          </div>
        ) : loading && !health?.services ? (
          <p className="mt-4 text-xs text-neutral-400">Carregando diagnóstico de ambiente...</p>
        ) : health?.services && health.services.length > 0 ? (
          <div className="mt-4 overflow-x-auto border-t border-white/8 pt-4">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/8 text-neutral-400">
                <tr>
                  <th className="py-2 pr-3 font-medium">Serviço</th>
                  <th className="py-2 px-3 font-medium">Estado</th>
                  <th className="py-2 px-3 font-medium">Variáveis necessárias</th>
                  <th className="py-2 px-3 font-medium">Funcionalidades afetadas</th>
                  <th className="py-2 pl-3 font-medium">Instrução de configuração</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/6 align-top">
                {health.services.map((svc) => {
                  const meta = SERVICE_STATE_META[svc.state] ?? SERVICE_STATE_META.not_configured;
                  return (
                    <tr key={svc.id} className="hover:bg-white/[0.02]">
                      <td className="py-3 pr-3 font-medium text-neutral-100 whitespace-nowrap">
                        {svc.name}
                      </td>
                      <td className={`py-3 px-3 font-medium whitespace-nowrap ${meta.className}`}>
                        {meta.label}
                      </td>
                      <td className="py-3 px-3 font-mono-tabular text-neutral-300">
                        {svc.requiredEnvVars.length > 0
                          ? svc.requiredEnvVars.join(', ')
                          : 'Nenhuma obrigatória'}
                      </td>
                      <td className="py-3 px-3 text-neutral-300">
                        {svc.affectedFeatures.join(' · ')}
                      </td>
                      <td className="py-3 pl-3 text-neutral-400">
                        {svc.configurationInstruction}
                        {svc.note ? ` ${svc.note}` : ''}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="mt-4 text-xs text-neutral-400">
            Nenhum detalhe estrutural adicional retornado por /api/health.
          </p>
        )}
      </section>

      {/* Últimos Resultados (Somente quando houver concursos ingeridos no PostgreSQL) */}
      <section className="rounded-xl border border-white/8 bg-[#12141A] p-6">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
              Últimos Resultados Oficiais
            </h2>
            <p className="mt-0.5 text-xs text-neutral-400">
              Exibição condicional estrita aos concursos validados e gravados no PostgreSQL
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('historico')}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#E5C158] hover:text-[#F6E299] cursor-pointer whitespace-nowrap self-start sm:self-auto"
          >
            Ver histórico de concursos
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        {databaseMessage ? (
          <div className="mt-5 border-t border-white/8 pt-5">
            <p className="text-sm text-amber-200">{databaseMessage}</p>
            <p className="mt-1 text-xs leading-relaxed text-neutral-400">
              Nenhuma consulta ao banco é simulada enquanto o PostgreSQL não estiver configurado e
              acessível com credenciais válidas.
            </p>
          </div>
        ) : latestContests.length === 0 ? (
          <div className="mt-5 border-t border-white/8 pt-5">
            <p className="text-sm text-neutral-300">
              Nenhum resultado oficial carregado no banco até o momento.
            </p>
            <p className="mt-1 text-xs leading-relaxed text-neutral-400">
              Por diretriz de integridade científica do LOTUS AI, resultados de loterias não são
              inventados nem preenchidos com dados fictícios. Utilize a Central de Dados (Admin)
              para importar arquivos CSV/XLSX oficiais ou sincronizar via portal CAIXA.
            </p>
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto border-t border-white/8 pt-4">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/8 text-neutral-400">
                <tr>
                  <th className="py-2 pr-3 font-medium">Modalidade</th>
                  <th className="py-2 px-3 font-medium">Concurso</th>
                  <th className="py-2 px-3 font-medium">Data</th>
                  <th className="py-2 px-3 font-medium">Dezenas</th>
                  <th className="py-2 pl-3 text-right font-medium">Validação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/6">
                {latestContests.map((c) => (
                  <tr key={c.id}>
                    <td className="py-2 pr-3 text-neutral-200">{c.lotteryName}</td>
                    <td className="py-2 px-3 font-mono-tabular text-[#E5C158]">
                      #{c.contestNumber}
                    </td>
                    <td className="py-2 px-3 font-mono-tabular text-neutral-400">
                      {c.drawDate ? new Date(c.drawDate).toLocaleDateString('pt-BR') : '—'}
                    </td>
                    <td className="py-2 px-3 font-mono-tabular text-neutral-100">
                      {c.numbers.map((n) => String(n).padStart(2, '0')).join(' · ')}
                    </td>
                    <td className="py-2 pl-3 text-right font-mono-tabular text-neutral-300">
                      {c.validationStatus}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Tabela de Estado da Arquitetura por Módulo */}
      <section className="rounded-xl border border-white/8 bg-[#12141A] p-6">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
              Mapa de Implementação da Plataforma
            </h2>
            <p className="mt-0.5 text-xs text-neutral-400">
              Transparência de entregas até a Etapa 5.5.1 (atual) e etapas seguintes
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('admin')}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-300 hover:text-white cursor-pointer whitespace-nowrap self-start sm:self-auto"
          >
            Inspecionar OpenAPI e Painel Admin
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-5 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-white/8 text-xs text-neutral-400">
                <th className="py-2.5 pr-4 font-medium">Capacidade Arquitetural</th>
                <th className="py-2.5 px-4 font-medium">Módulo</th>
                <th className="py-2.5 px-4 font-medium">Etapa</th>
                <th className="py-2.5 pl-4 text-right font-medium">Situação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/6">
              {MODULE_ROADMAP.map((row) => (
                <tr key={row.name} className="hover:bg-white/[0.02]">
                  <td className="py-3 pr-4 text-neutral-200">{row.name}</td>
                  <td className="py-3 px-4 text-xs text-neutral-400 whitespace-nowrap">
                    {row.module}
                  </td>
                  <td className="py-3 px-4 font-mono-tabular text-xs text-neutral-400 whitespace-nowrap">
                    {row.stage}
                  </td>
                  <td
                    className={`py-3 pl-4 text-right text-xs font-medium whitespace-nowrap ${
                      row.status === 'Implementado' ? 'text-[#E5C158]' : 'text-neutral-400'
                    }`}
                  >
                    {row.status}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};

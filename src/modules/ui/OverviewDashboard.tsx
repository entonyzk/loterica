import React, { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Database, Layers, ShieldCheck, Sigma } from 'lucide-react';
import { buildHypergeometricDistribution } from '../probabilities/combinatorics';

export type NavSectionId =
  | 'inicio'
  | 'loterias'
  | 'estatisticas'
  | 'laboratorio'
  | 'combinacoes'
  | 'simulador'
  | 'historico-simulacoes'
  | 'gerador'
  | 'fechamentos'
  | 'historico'
  | 'conta'
  | 'admin';

interface HealthSummary {
  status: string;
  stage: string;
  database: string;
  axiom: string;
  mathEngine: {
    mode: string;
    configuredUrl: string | null;
    availableInLocalSandbox: boolean;
    reason: string;
  };
  aiLayer: {
    provider: string;
    configured: boolean;
    isolatedFromMathCalculations: boolean;
  };
}

interface LatestContestPreview {
  id: number;
  lotteryName: string;
  contestNumber: number;
  drawDate: string | null;
  validationStatus: string;
  numbers: number[];
}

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
  const [lotteriesCount, setLotteriesCount] = useState<number | null>(null);
  const [specialEventsCount, setSpecialEventsCount] = useState<number | null>(null);
  const [contestsCount, setContestsCount] = useState<number | null>(null);
  const [latestContests, setLatestContests] = useState<LatestContestPreview[]>([]);
  const [health, setHealth] = useState<HealthSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function loadOverview() {
      try {
        const [lotRes, conRes, healthRes] = await Promise.all([
          fetch('/api/lotteries'),
          fetch('/api/contests?limit=5'),
          fetch('/api/health'),
        ]);
        if (!lotRes.ok || !conRes.ok || !healthRes.ok) {
          throw new Error('Falha ao consultar APIs da fundação.');
        }
        const [lotJson, conJson, healthJson] = await Promise.all([
          lotRes.json(),
          conRes.json(),
          healthRes.json(),
        ]);

        if (!active) return;
        setLotteriesCount(lotJson.total ?? 0);
        const eventsTotal = Array.isArray(lotJson.items)
          ? lotJson.items.reduce(
              (acc: number, item: { specialEvents?: unknown[] }) =>
                acc + (item.specialEvents?.length ?? 0),
              0
            )
          : 0;
        setSpecialEventsCount(eventsTotal);
        setContestsCount(conJson.total ?? 0);
        setLatestContests(Array.isArray(conJson.items) ? conJson.items : []);
        setHealth(healthJson);
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Erro ao carregar visão geral.');
      } finally {
        if (active) setLoading(false);
      }
    }
    loadOverview();
    return () => {
      active = false;
    };
  }, []);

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
              <span className="text-[#E5C158] font-medium">Etapa 4</span>
              <span aria-hidden="true">·</span>
              <span>Ingestão Histórica & Laboratório Estatístico Descritivo</span>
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
      {error ? (
        <div className="rounded-xl border border-red-500/30 bg-[#12141A] p-4 text-sm text-red-300">
          {error}
        </div>
      ) : (
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-white/8 bg-[#12141A] p-5">
            <div className="flex items-center justify-between text-xs text-neutral-400">
              <span>Modalidades Cadastradas</span>
              <Layers className="h-4 w-4 text-[#D4AF37]" aria-hidden="true" />
            </div>
            <p className="mt-3 font-mono-tabular text-2xl font-semibold text-[#F1F2F4]">
              {loading ? '—' : lotteriesCount ?? 0}
            </p>
            <p className="mt-1 text-xs text-neutral-400">
              {loading ? 'Consultando PostgreSQL' : `${specialEventsCount ?? 0} eventos especiais vinculados`}
            </p>
          </div>

          <div className="rounded-xl border border-white/8 bg-[#12141A] p-5">
            <div className="flex items-center justify-between text-xs text-neutral-400">
              <span>Concursos Verificados</span>
              <Database className="h-4 w-4 text-[#8B5CF6]" aria-hidden="true" />
            </div>
            <p className="mt-3 font-mono-tabular text-2xl font-semibold text-[#F1F2F4]">
              {loading ? '—' : contestsCount ?? 0}
            </p>
            <p className="mt-1 text-xs text-neutral-400">
              Ingestão auditável ativa via Central de Dados
            </p>
          </div>

          <div className="rounded-xl border border-white/8 bg-[#12141A] p-5">
            <div className="flex items-center justify-between text-xs text-neutral-400">
              <span>Entidades Relacionais</span>
              <ShieldCheck className="h-4 w-4 text-[#D4AF37]" aria-hidden="true" />
            </div>
            <p className="mt-3 font-mono-tabular text-2xl font-semibold text-[#F1F2F4]">19</p>
            <p className="mt-1 text-xs text-neutral-400">
              PostgreSQL Cloud SQL com proveniência e revisões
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
              Combinatória exata &amp; estatística descritiva
            </p>
          </div>
        </section>
      )}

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

        {latestContests.length === 0 ? (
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
              Transparência de entregas até a Etapa 4 (atual) e etapas seguintes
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

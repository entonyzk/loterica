import React, { Suspense, useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Archive,
  BarChart3,
  Cpu,
  Dices,
  Grid,
  History,
  Home,
  Layers,
  Menu,
  Shield,
  Sigma,
  Sliders,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { AuthProvider, useAuth } from './modules/auth/AuthContext';
import { PrivateAccessGate } from './modules/auth/PrivateAccessGate';
import { LotteriesView } from './modules/lotteries/LotteriesView';
import { MathLabView } from './modules/probabilities/MathLabView';
import { ErrorBoundary } from './modules/ui/ErrorBoundary';
import { LotusLogo } from './modules/ui/LotusLogo';
import { getPathForNavSection, isKnownNavPath, parseNavSectionFromPath } from './modules/ui/navigation';
import { OfflineIndicator } from './modules/ui/OfflineIndicator';
import { OverviewDashboard, type NavSectionId } from './modules/ui/OverviewDashboard';
import { PLANNED_MODULES, PlannedModuleView } from './modules/ui/PlannedModuleView';
import { PWAInstallButton } from './modules/ui/PWAInstallButton';
import { AccountView } from './modules/users/AccountView';

const AdminView = React.lazy(() =>
  import('./modules/admin/AdminView').then((m) => ({ default: m.AdminView }))
);
const CombinationsLabView = React.lazy(() =>
  import('./modules/combinations/CombinationsLabView').then((m) => ({
    default: m.CombinationsLabView,
  }))
);
const HistoryView = React.lazy(() =>
  import('./modules/contests/HistoryView').then((m) => ({ default: m.HistoryView }))
);
const MegaViradaView = React.lazy(() =>
  import('./modules/mega-virada/MegaViradaView').then((m) => ({ default: m.MegaViradaView }))
);
const SimulationHistoryView = React.lazy(() =>
  import('./modules/simulations/SimulationHistoryView').then((m) => ({
    default: m.SimulationHistoryView,
  }))
);
const SimulationsView = React.lazy(() =>
  import('./modules/simulations/SimulationsView').then((m) => ({ default: m.SimulationsView }))
);
const StatisticsLabView = React.lazy(() =>
  import('./modules/statistics/StatisticsLabView').then((m) => ({ default: m.StatisticsLabView }))
);

interface MenuItem {
  id: NavSectionId;
  label: string;
  icon: React.FC<{ className?: string }>;
  planned?: boolean;
}

interface MenuGroup {
  title: string;
  items: MenuItem[];
}

const MENU_GROUPS: MenuGroup[] = [
  {
    title: 'Visão Geral',
    items: [
      { id: 'inicio', label: 'Início', icon: Home },
      { id: 'loterias', label: 'Loterias', icon: Layers },
    ],
  },
  {
    title: 'Laboratórios & Simulação',
    items: [
      { id: 'laboratorio', label: 'Laboratório matemático', icon: Cpu },
      { id: 'estatisticas', label: 'Estatísticas', icon: BarChart3 },
      { id: 'combinacoes', label: 'Laboratório de Combinações', icon: Sigma },
      { id: 'mega-virada', label: 'Mega da Virada 2026', icon: Dices },
      { id: 'simulador', label: 'Simulador', icon: Activity },
    ],
  },
  {
    title: 'Histórico',
    items: [
      { id: 'historico', label: 'Histórico', icon: History },
      { id: 'historico-simulacoes', label: 'Histórico de simulações', icon: Archive },
    ],
  },
  {
    title: 'Planejados',
    items: [
      { id: 'gerador', label: 'Gerador de jogos', icon: Sparkles, planned: true },
      { id: 'fechamentos', label: 'Fechamentos', icon: Grid, planned: true },
    ],
  },
  {
    title: 'Conta',
    items: [{ id: 'conta', label: 'Minha conta', icon: User }],
  },
];

const MAIN_MENU: MenuItem[] = MENU_GROUPS.flatMap((group) => group.items);

const LAB_SECTIONS: NavSectionId[] = [
  'laboratorio',
  'estatisticas',
  'combinacoes',
  'mega-virada',
  'simulador',
];
const HISTORY_SECTIONS: NavSectionId[] = ['historico', 'historico-simulacoes'];

const MOBILE_LAB_SUBNAV: Array<{ id: NavSectionId; label: string }> = [
  { id: 'laboratorio', label: 'Matemático' },
  { id: 'estatisticas', label: 'Estatísticas' },
  { id: 'combinacoes', label: 'Combinações' },
  { id: 'mega-virada', label: 'Mega Virada' },
  { id: 'simulador', label: 'Simulador (MC/Cenários)' },
];

const MOBILE_HISTORY_SUBNAV: Array<{ id: NavSectionId; label: string }> = [
  { id: 'historico', label: 'Concursos' },
  { id: 'historico-simulacoes', label: 'Simulações' },
];

const MOBILE_PRIMARY_TABS: Array<{ id: NavSectionId; label: string; icon: React.FC<{ className?: string }> }> = [
  { id: 'inicio', label: 'Início', icon: Home },
  { id: 'loterias', label: 'Loterias', icon: Layers },
  { id: 'laboratorio', label: 'Lab', icon: Cpu },
  { id: 'historico', label: 'Histórico', icon: History },
  { id: 'conta', label: 'Conta', icon: User },
];

const SectionLoadingFallback: React.FC = () => (
  <div
    role="status"
    aria-live="polite"
    className="flex min-h-[240px] items-center justify-center rounded-xl border border-white/8 bg-[#12141A] p-8 text-sm text-neutral-400"
  >
    Carregando módulo...
  </div>
);

const LotusShell: React.FC = () => {
  const [activeSection, setActiveSection] = useState<NavSectionId>(() =>
    typeof window !== 'undefined' ? parseNavSectionFromPath(window.location.pathname) : 'inicio'
  );
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { firebaseUser, profile, signInWithGoogle } = useAuth();

  // RBAC visual (proteção real continua exclusivamente no backend via requireRole).
  const isAdmin = profile?.role === 'admin' || profile?.role === 'super_admin';

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!isKnownNavPath(window.location.pathname)) {
      window.history.replaceState({ section: 'inicio' }, '', '/');
      setActiveSection('inicio');
    }

    const handlePopState = () => {
      const target = parseNavSectionFromPath(window.location.pathname);
      setActiveSection(target);
      setMobileMenuOpen(false);
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const currentTitle =
    activeSection === 'admin'
      ? 'Painel Administrativo'
      : MAIN_MENU.find((m) => m.id === activeSection)?.label ?? 'Início';

  const navigateTo = useCallback((id: NavSectionId) => {
    setActiveSection(id);
    setMobileMenuOpen(false);
    if (typeof window !== 'undefined') {
      const nextPath = getPathForNavSection(id);
      if (window.location.pathname !== nextPath) {
        window.history.pushState({ section: id }, '', nextPath);
      }
    }
  }, []);

  return (
    <div className="min-h-screen bg-[#0A0B0E] text-[#F1F2F4] flex">
      {/* Sidebar Desktop (256px) */}
      <aside className="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:border-r lg:border-white/8 lg:bg-[#0D0F14]">
        <div className="flex h-16 items-center gap-3 border-b border-white/8 px-6">
          <LotusLogo size={26} />
          <span className="font-display text-base font-bold tracking-tight text-[#F1F2F4] whitespace-nowrap">
            LOTUS AI
          </span>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-5" aria-label="Menu principal">
          <div className="space-y-5">
            {MENU_GROUPS.map((group) => (
              <div key={group.title}>
                <p className="mb-1.5 px-3 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
                  {group.title}
                </p>
                <ul className="space-y-1">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const isActive = activeSection === item.id;
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => navigateTo(item.id)}
                          className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors cursor-pointer whitespace-nowrap ${
                            isActive
                              ? 'bg-[#181B22] font-medium text-[#E5C158]'
                              : 'text-neutral-300 hover:bg-white/[0.03] hover:text-white'
                          }`}
                        >
                          <span className="flex items-center gap-3 min-w-0">
                            <Icon
                              className={`h-4 w-4 shrink-0 ${
                                isActive ? 'text-[#E5C158]' : 'text-neutral-400'
                              }`}
                            />
                            <span className="truncate">{item.label}</span>
                          </span>
                          {item.planned && (
                            <span className="text-[11px] text-neutral-500 shrink-0">Planejado</span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>

          {isAdmin && (
            <div className="mt-6 border-t border-white/8 pt-4">
              <button
                type="button"
                onClick={() => navigateTo('admin')}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors cursor-pointer whitespace-nowrap ${
                  activeSection === 'admin'
                    ? 'bg-[#181B22] font-medium text-[#E5C158]'
                    : 'text-neutral-400 hover:bg-white/[0.03] hover:text-white'
                }`}
              >
                <Shield
                  className={`h-4 w-4 shrink-0 ${
                    activeSection === 'admin' ? 'text-[#E5C158]' : 'text-neutral-500'
                  }`}
                />
                <span>Administração</span>
              </button>
            </div>
          )}
        </nav>

        <div className="border-t border-white/8 px-6 py-4 text-xs text-neutral-500">
          <p>Arquitetura Multiplataforma</p>
          <p className="mt-0.5 text-neutral-400">Web · PWA · Android Capacitor</p>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col pb-16 lg:pb-0">
        {/* Top Bar Contract: Title/Breadcrumb — Actions */}
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-white/8 bg-[#0A0B0E]/95 px-4 backdrop-blur-sm sm:px-6 lg:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Abrir menu"
              className="rounded-lg p-2 text-neutral-300 hover:bg-white/5 lg:hidden cursor-pointer"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 lg:hidden">
              <LotusLogo size={22} />
            </div>
            <span className="font-display text-sm font-semibold text-[#F1F2F4] truncate whitespace-nowrap">
              {currentTitle}
            </span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <PWAInstallButton />
            {firebaseUser ? (
              <button
                type="button"
                onClick={() => navigateTo('conta')}
                className="inline-flex items-center gap-2 rounded-lg border border-white/12 bg-[#12141A] px-3.5 py-2 text-xs font-medium text-neutral-200 hover:border-[#D4AF37]/50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Sliders className="h-3.5 w-3.5 text-[#D4AF37]" aria-hidden="true" />
                <span className="max-w-[140px] truncate">
                  {profile?.name ?? firebaseUser.email}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={signInWithGoogle}
                className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-semibold text-[#0A0B0E] transition-colors hover:bg-[#E5C158] whitespace-nowrap shrink-0 cursor-pointer"
              >
                Entrar
              </button>
            )}
          </div>
        </header>

        {/* Mobile Drawer Menu */}
        <AnimatePresence>
          {mobileMenuOpen && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              className="fixed inset-0 z-50 bg-black/75 lg:hidden"
            >
              <motion.div
                initial={{ x: -260 }}
                animate={{ x: 0 }}
                exit={{ x: -260 }}
                transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                className="flex h-full w-72 flex-col border-r border-white/10 bg-[#0D0F14]"
              >
                <div className="flex h-16 items-center justify-between border-b border-white/8 px-5">
                  <div className="flex items-center gap-2.5">
                    <LotusLogo size={24} />
                    <span className="font-display text-base font-bold text-[#F1F2F4]">
                      LOTUS AI
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setMobileMenuOpen(false)}
                    aria-label="Fechar menu"
                    className="rounded-lg p-2 text-neutral-400 hover:text-white cursor-pointer"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>

                <nav className="flex-1 overflow-y-auto p-3" aria-label="Menu móvel">
                  <div className="space-y-4">
                    {MENU_GROUPS.map((group) => (
                      <div key={group.title}>
                        <p className="mb-1 px-3 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
                          {group.title}
                        </p>
                        <ul className="space-y-1">
                          {group.items.map((item) => {
                            const Icon = item.icon;
                            const isActive = activeSection === item.id;
                            return (
                              <li key={item.id}>
                                <button
                                  type="button"
                                  onClick={() => navigateTo(item.id)}
                                  className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-3 text-left text-sm cursor-pointer ${
                                    isActive
                                      ? 'bg-[#181B22] font-medium text-[#E5C158]'
                                      : 'text-neutral-300'
                                  }`}
                                >
                                  <span className="flex items-center gap-3">
                                    <Icon className="h-4 w-4 shrink-0" />
                                    <span>{item.label}</span>
                                  </span>
                                  {item.planned && (
                                    <span className="text-[11px] text-neutral-500">Planejado</span>
                                  )}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    ))}
                    {isAdmin && (
                      <div className="pt-3 border-t border-white/8">
                        <button
                          type="button"
                          onClick={() => navigateTo('admin')}
                          className={`flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left text-sm cursor-pointer ${
                            activeSection === 'admin'
                              ? 'bg-[#181B22] font-medium text-[#E5C158]'
                              : 'text-neutral-400'
                          }`}
                        >
                          <Shield className="h-4 w-4 shrink-0" />
                          <span>Administração</span>
                        </button>
                      </div>
                    )}
                  </div>
                </nav>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Subnavegação contextual móvel para acesso rápido aos sub-módulos de Lab e Histórico */}
        {(LAB_SECTIONS.includes(activeSection) || HISTORY_SECTIONS.includes(activeSection)) && (
          <nav
            aria-label={
              LAB_SECTIONS.includes(activeSection)
                ? 'Sub-módulos do laboratório'
                : 'Tipos de histórico'
            }
            className="flex gap-2 overflow-x-auto border-b border-white/8 bg-[#0D0F14]/90 px-4 py-2 lg:hidden"
          >
            {(LAB_SECTIONS.includes(activeSection) ? MOBILE_LAB_SUBNAV : MOBILE_HISTORY_SUBNAV).map(
              (sub) => {
                const isActive = activeSection === sub.id;
                return (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => navigateTo(sub.id)}
                    className={`min-h-[38px] shrink-0 whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                      isActive
                        ? 'border-[#D4AF37]/60 bg-[#181B22] text-[#E5C158]'
                        : 'border-white/10 bg-[#12141A] text-neutral-300'
                    }`}
                  >
                    {sub.label}
                  </button>
                );
              }
            )}
          </nav>
        )}

        {/* Viewport Principal */}
        <main className="mx-auto w-full max-w-[1280px] flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <ErrorBoundary onReset={() => navigateTo(activeSection)}>
            <motion.div
              key={activeSection}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            >
              <Suspense fallback={<SectionLoadingFallback />}>
                {activeSection === 'inicio' && <OverviewDashboard onNavigate={navigateTo} />}
                {activeSection === 'loterias' && <LotteriesView />}
                {activeSection === 'laboratorio' && <MathLabView />}
                {activeSection === 'combinacoes' && <CombinationsLabView />}
                {activeSection === 'mega-virada' && <MegaViradaView />}
                {activeSection === 'historico' && <HistoryView />}
                {activeSection === 'conta' && <AccountView />}
                {activeSection === 'admin' && <AdminView />}
                {activeSection === 'estatisticas' && (
                  <StatisticsLabView onNavigate={navigateTo} />
                )}
                {activeSection === 'simulador' && (
                  <SimulationsView onOpenHistory={() => navigateTo('historico-simulacoes')} />
                )}
                {activeSection === 'historico-simulacoes' && (
                  <SimulationHistoryView onNavigate={navigateTo} />
                )}
                {activeSection === 'gerador' && (
                  <PlannedModuleView spec={PLANNED_MODULES.gerador} />
                )}
                {activeSection === 'fechamentos' && (
                  <PlannedModuleView spec={PLANNED_MODULES.fechamentos} />
                )}
              </Suspense>
            </motion.div>
          </ErrorBoundary>
        </main>
      </div>

      {/* Navegação Inferior Mobile (Capacitor / Android WebView <= 15% viewport) */}
      <nav
        aria-label="Navegação rápida móvel"
        className="fixed inset-x-0 bottom-0 z-30 flex min-h-14 items-center justify-around border-t border-white/8 bg-[#0D0F14]/95 px-2 pb-[env(safe-area-inset-bottom)] backdrop-blur-sm lg:hidden"
      >
        {MOBILE_PRIMARY_TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive =
            tab.id === 'laboratorio'
              ? LAB_SECTIONS.includes(activeSection)
              : tab.id === 'historico'
                ? HISTORY_SECTIONS.includes(activeSection)
                : activeSection === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => navigateTo(tab.id)}
              className={`flex min-h-[44px] min-w-[56px] flex-col items-center justify-center gap-0.5 py-1 text-[11px] cursor-pointer ${
                isActive ? 'text-[#E5C158] font-medium' : 'text-neutral-400'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>

      <OfflineIndicator />
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <PrivateAccessGate>
          <LotusShell />
        </PrivateAccessGate>
      </AuthProvider>
    </ErrorBoundary>
  );
}


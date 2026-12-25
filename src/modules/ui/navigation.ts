import type { NavSectionId } from './OverviewDashboard';

export const SECTION_PATHS: Record<NavSectionId, string> = {
  inicio: '/',
  loterias: '/loterias',
  estatisticas: '/estatisticas',
  laboratorio: '/laboratorio',
  combinacoes: '/combinacoes',
  'mega-virada': '/mega-da-virada',
  simulador: '/simulador',
  'historico-simulacoes': '/historico-simulacoes',
  gerador: '/gerador',
  fechamentos: '/fechamentos',
  historico: '/historico',
  conta: '/conta',
  admin: '/admin',
};

const PATH_TO_SECTION = new Map<string, NavSectionId>(
  Object.entries(SECTION_PATHS).map(([section, path]) => [path, section as NavSectionId])
);

export function getPathForNavSection(section: NavSectionId): string {
  return SECTION_PATHS[section] ?? '/';
}

export function normalizePathname(pathname: string): string {
  if (!pathname || pathname === '/') return '/';
  const clean = pathname.split('?')[0].split('#')[0].trim().toLowerCase();
  if (!clean || clean === '/') return '/';
  return clean.endsWith('/') ? clean.slice(0, -1) : clean;
}

export function parseNavSectionFromPath(pathname: string): NavSectionId {
  const normalized = normalizePathname(pathname);
  return PATH_TO_SECTION.get(normalized) ?? 'inicio';
}

export function isKnownNavPath(pathname: string): boolean {
  const normalized = normalizePathname(pathname);
  return PATH_TO_SECTION.has(normalized);
}

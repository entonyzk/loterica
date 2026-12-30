// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '../../src/modules/ui/ErrorBoundary';
import {
  getPathForNavSection,
  isKnownNavPath,
  parseNavSectionFromPath,
} from '../../src/modules/ui/navigation';

const authMockState = vi.hoisted(() => ({
  firebaseUser: null as null | { email: string; uid: string },
  profile: null as null | { name: string; role: string },
}));

const stableAuthFetch = (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init);
const stableNoop = vi.fn();

vi.mock('../../src/modules/auth/AuthContext', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({
    firebaseUser: authMockState.firebaseUser ?? { uid: 'uid-nav-test', email: 'nav@lotus.local' },
    profile: authMockState.profile ?? { name: 'Navegador Teste', role: 'user', status: 'active' },
    activity: null,
    idToken: 'mock-nav-token',
    loading: false,
    authError: null,
    accessStatus: 'active',
    accessRequest: null,
    signInWithGoogle: stableNoop,
    logout: stableNoop,
    refreshProfile: stableNoop,
    submitAccessRequest: stableNoop,
    getFreshIdToken: async () => 'mock-nav-token',
    authFetch: stableAuthFetch,
  }),
}));

import App from '../../src/App';

beforeEach(() => {
  authMockState.firebaseUser = null;
  authMockState.profile = null;
  window.history.replaceState({}, '', '/');
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/health')) {
        return new Response(
          JSON.stringify({
            status: 'operational',
            axiom: 'Independência matemática.',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/lotteries')) {
        return new Response(
          JSON.stringify({ total: 0, rulesVerified: false, items: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/contests')) {
        return new Response(
          JSON.stringify({ total: 0, hasVerifiedSourceData: false, items: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ paths: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    })
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Etapa 5.5.1-D — UX, roteamento, RBAC visual e ErrorBoundary (F-16)', () => {
  it('mapeia URLs válidas e aplica fallback seguro para rotas desconhecidas', () => {
    expect(parseNavSectionFromPath('/')).toBe('inicio');
    expect(parseNavSectionFromPath('/laboratorio')).toBe('laboratorio');
    expect(parseNavSectionFromPath('/historico-simulacoes/')).toBe('historico-simulacoes');
    expect(parseNavSectionFromPath('/rota-inexistente')).toBe('inicio');
    expect(isKnownNavPath('/simulador')).toBe(true);
    expect(isKnownNavPath('/nao-existe')).toBe(false);
    expect(getPathForNavSection('combinacoes')).toBe('/combinacoes');
  });

  it('ErrorBoundary captura exceção, permite retry seguro e limita tentativas para evitar loop', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let shouldThrow = true;

    const FlakyChild: React.FC = () => {
      if (shouldThrow) {
        throw new Error('Falha simulada');
      }
      return <div>Conteúdo recuperado</div>;
    };

    render(
      <ErrorBoundary>
        <FlakyChild />
      </ErrorBoundary>
    );

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('Não foi possível exibir esta tela')).toBeInTheDocument();

    // Retry após corrigir falha recupera a renderização
    shouldThrow = false;
    fireEvent.click(screen.getByRole('button', { name: /Tentar novamente/i }));
    expect(screen.getByText('Conteúdo recuperado')).toBeInTheDocument();
    expect(errSpy).toHaveBeenCalled();
  });

  it('ErrorBoundary desabilita retry inline após atingir limite máximo', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const AlwaysBroken: React.FC = () => {
      throw new Error('Sempre quebra');
    };

    render(
      <ErrorBoundary>
        <AlwaysBroken />
      </ErrorBoundary>
    );

    fireEvent.click(screen.getByRole('button', { name: /Tentar novamente/i }));
    fireEvent.click(screen.getByRole('button', { name: /Tentar novamente/i }));
    fireEvent.click(screen.getByRole('button', { name: /Tentar novamente/i }));

    expect(screen.queryByRole('button', { name: /Tentar novamente/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Voltar ao início/i })).toBeInTheDocument();
  });

  it('oculta Administração para visitante/usuário comum e exibe para admin/super_admin', () => {
    const { rerender } = render(<App />);
    expect(screen.queryByRole('button', { name: 'Administração' })).not.toBeInTheDocument();

    authMockState.firebaseUser = { email: 'user@example.com', uid: 'u1' };
    authMockState.profile = { name: 'Usuário Comum', role: 'user' };
    rerender(<App />);
    expect(screen.queryByRole('button', { name: 'Administração' })).not.toBeInTheDocument();

    authMockState.firebaseUser = { email: 'admin@example.com', uid: 'a1' };
    authMockState.profile = { name: 'Administrador', role: 'admin' };
    rerender(<App />);
    expect(screen.getByRole('button', { name: 'Administração' })).toBeInTheDocument();
  });

  it('persiste rota na URL, responde a popstate e normaliza URL inválida para /', async () => {
    window.history.replaceState({}, '', '/url-invalida-qualquer');
    render(<App />);
    expect(window.location.pathname).toBe('/');

    fireEvent.click(screen.getByRole('button', { name: /Laboratório matemático/i }));
    expect(window.location.pathname).toBe('/laboratorio');
    expect(await screen.findByRole('heading', { name: 'Laboratório Matemático' })).toBeInTheDocument();

    window.history.pushState({}, '', '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(await screen.findByText(/Axioma Fundamental de Independência/i)).toBeInTheDocument();
  });
});

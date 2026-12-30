/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const authState = vi.hoisted(() => ({
  idToken: 'secret-jwt-canary-token-xyz' as string | null,
  authFetch: vi.fn<typeof fetch>(),
}));

vi.mock('../../src/modules/auth/AuthContext', () => ({
  AuthProvider: ({ children }: { children: unknown }) => children,
  useAuth: () => ({
    firebaseUser: authState.idToken ? { uid: 'uid-test', email: 'user@lotus.local' } : null,
    profile: authState.idToken
      ? {
          id: 10,
          uid: 'uid-test',
          name: 'Usuário Teste',
          email: 'user@lotus.local',
          role: 'user',
          status: 'active',
          createdAt: '2025-01-01T00:00:00.000Z',
          updatedAt: '2025-01-01T00:00:00.000Z',
        }
      : null,
    activity: null,
    idToken: authState.idToken,
    loading: false,
    authError: null,
    accessStatus: authState.idToken ? 'active' : 'unauthenticated',
    accessRequest: null,
    signInWithGoogle: async () => undefined,
    logout: async () => undefined,
    refreshProfile: async () => undefined,
    submitAccessRequest: async () => undefined,
    getFreshIdToken: async () => authState.idToken,
    authFetch: authState.authFetch,
  }),
}));

import App from '../../src/App';
import { HistoryView } from '../../src/modules/contests/HistoryView';
import { LotteriesView } from '../../src/modules/lotteries/LotteriesView';
import { SimulationsView } from '../../src/modules/simulations/SimulationsView';
import { OverviewDashboard } from '../../src/modules/ui/OverviewDashboard';

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  authState.idToken = 'secret-jwt-canary-token-xyz';
  authState.authFetch.mockReset();
  authState.authFetch.mockImplementation((input, init) => globalThis.fetch(input, init));
  window.history.replaceState({}, '', '/');
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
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
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Etapa 5.5.1-C P2/P3 — F-01 (HistoryView utiliza authFetch e trata 401/403/503)', () => {
  it('chama authFetch("/api/users/analyses") em vez de fetch direto e nunca expõe o token', async () => {
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/lotteries')) return jsonResponse({ items: [] }, 200);
      if (url.includes('/api/contests')) {
        return jsonResponse({ items: [], total: 0, totalPages: 1 }, 200);
      }
      throw new Error(`Chamada direta inesperada em fetch(): ${url}`);
    });

    authState.authFetch.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/users/analyses')) {
        return jsonResponse({ total: 0, items: [] }, 200);
      }
      return globalThis.fetch(input, init);
    });

    const { container } = render(<HistoryView />);

    await waitFor(() => {
      expect(authState.authFetch).toHaveBeenCalledWith('/api/users/analyses', { method: 'GET' });
    });

    expect(
      fetchSpy.mock.calls.some(([url]) => String(url).includes('/api/users/analyses'))
    ).toBe(false);
    expect(container.textContent).not.toContain('secret-jwt-canary-token-xyz');
    expect(JSON.stringify(consoleSpy.mock.calls)).not.toContain('secret-jwt-canary-token-xyz');
    expect(JSON.stringify(consoleErrSpy.mock.calls)).not.toContain('secret-jwt-canary-token-xyz');
  });

  it('exibe mensagens claras para HTTP 401, 403 e 503 em /api/users/analyses', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/lotteries')) return jsonResponse({ items: [] }, 200);
      return jsonResponse({ items: [], total: 0, totalPages: 1 }, 200);
    });

    const cases = [
      {
        status: 401,
        body: { error: 'UNAUTHORIZED', message: 'Sessão expirada. Faça login novamente.' },
        expectedText: 'Autenticação necessária (HTTP 401): Sessão expirada. Faça login novamente.',
      },
      {
        status: 403,
        body: { error: 'FORBIDDEN', message: 'Sem permissão para consultar análises.' },
        expectedText: 'Acesso negado (HTTP 403): Sem permissão para consultar análises.',
      },
      {
        status: 503,
        body: {
          error: 'DATABASE_UNAVAILABLE',
          message: 'Banco de dados PostgreSQL temporariamente indisponível.',
        },
        expectedText:
          'Serviço indisponível (HTTP 503): Banco de dados PostgreSQL temporariamente indisponível.',
      },
    ];

    for (const testCase of cases) {
      authState.authFetch.mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/users/analyses')) {
          return jsonResponse(testCase.body, testCase.status);
        }
        return globalThis.fetch(input, init);
      });
      render(<HistoryView />);
      await waitFor(() => {
        expect(screen.getByText(testCase.expectedText)).toBeInTheDocument();
      });
      cleanup();
    }
  });
});

describe('Etapa 5.5.1-C P2/P3 — F-03 (mensagens estruturadas do backend sem stack traces)', () => {
  it('LotteriesView exibe mensagem e status HTTP 503 do backend', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse(
        {
          error: 'DATABASE_NOT_CONFIGURED',
          message: 'Banco de dados PostgreSQL não configurado neste ambiente.',
          stack: 'Error: secret stack trace canary',
        },
        503
      )
    );

    const { container } = render(<LotteriesView />);
    await waitFor(() => {
      expect(
        screen.getByText(
          'Serviço indisponível (HTTP 503): Banco de dados PostgreSQL não configurado neste ambiente.'
        )
      ).toBeInTheDocument();
    });
    expect(container.textContent).not.toContain('secret stack trace canary');
  });

  it('HistoryView exibe mensagem e status HTTP 503 ao falhar em /api/contests', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/lotteries')) return jsonResponse({ items: [] }, 200);
      return jsonResponse(
        {
          error: 'DATABASE_UNAVAILABLE',
          message: 'PostgreSQL em manutenção programada.',
          stack: 'Error: contests stack canary',
        },
        503
      );
    });
    authState.authFetch.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/users/analyses')) {
        return jsonResponse({ total: 0, items: [] }, 200);
      }
      return globalThis.fetch(input, init);
    });

    const { container } = render(<HistoryView />);
    await waitFor(() => {
      expect(
        screen.getByText('Serviço indisponível (HTTP 503): PostgreSQL em manutenção programada.')
      ).toBeInTheDocument();
    });
    expect(container.textContent).not.toContain('contests stack canary');
  });

  it('SimulationsView exibe mensagem e status HTTP 503 ao falhar em /api/lotteries', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse(
        {
          error: 'DATABASE_NOT_CONFIGURED',
          message: 'Catálogo indisponível sem conexão PostgreSQL.',
          stack: 'Error: simulations stack canary',
        },
        503
      )
    );

    const { container } = render(<SimulationsView />);
    await waitFor(() => {
      expect(
        screen.getByText(
          'Serviço indisponível (HTTP 503): Catálogo indisponível sem conexão PostgreSQL.'
        )
      ).toBeInTheDocument();
    });
    expect(container.textContent).not.toContain('simulations stack canary');
  });
});

describe('Etapa 5.5.1-C P2/P3 — F-04 (OverviewDashboard exibe schemaEntitiesCount dinâmico)', () => {
  it('renderiza 27 quando /api/health informa schemaEntitiesCount=27 e "—" quando ausente', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/health')) {
        return jsonResponse(
          {
            status: 'operational',
            stage: 'Etapa 5.5.1',
            database: 'postgresql',
            schemaEntitiesCount: 27,
            axiom: 'Axioma preservado.',
            mathEngine: {
              mode: 'python-fastapi',
              configured: false,
              availableInLocalSandbox: false,
              reason: 'Não configurado.',
            },
            aiLayer: {
              provider: 'gemini',
              configured: false,
              isolatedFromMathCalculations: true,
            },
          },
          200
        );
      }
      return jsonResponse({ items: [], total: 0 }, 200);
    });

    render(<OverviewDashboard onNavigate={() => undefined} />);
    await waitFor(() => {
      expect(screen.getByText('27')).toBeInTheDocument();
    });
    expect(
      screen.getByText('Tabelas no schema PostgreSQL com proveniência e revisões')
    ).toBeInTheDocument();

    cleanup();
    fetchSpy.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/health')) {
        return jsonResponse(
          {
            status: 'operational',
            stage: 'Etapa 5.5.1',
            database: 'postgresql',
            axiom: 'Axioma preservado.',
            mathEngine: {
              mode: 'python-fastapi',
              configured: false,
              availableInLocalSandbox: false,
              reason: 'Não configurado.',
            },
            aiLayer: {
              provider: 'gemini',
              configured: false,
              isolatedFromMathCalculations: true,
            },
          },
          200
        );
      }
      return jsonResponse({ items: [], total: 0 }, 200);
    });

    render(<OverviewDashboard onNavigate={() => undefined} />);
    await waitFor(() => {
      expect(
        screen.getByText('Tabelas no schema PostgreSQL com proveniência e revisões')
      ).toBeInTheDocument();
    });
    expect(screen.queryByText('27')).not.toBeInTheDocument();
    expect(screen.queryByText('19')).not.toBeInTheDocument();
  });
});

describe('Etapa 5.5.1-C P2/P3 — F-05 (navegação mobile e desktop)', () => {
  it('mantém as 5 abas móveis principais, subnavegação contextual de Lab/Histórico e labels desktop', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/health')) {
        return jsonResponse(
          {
            status: 'operational',
            stage: 'Etapa 5.5.1',
            database: 'postgresql',
            schemaEntitiesCount: 27,
            axiom: 'Axioma preservado.',
            mathEngine: {
              mode: 'python-fastapi',
              configured: false,
              availableInLocalSandbox: false,
              reason: 'Não configurado.',
            },
            aiLayer: {
              provider: 'gemini',
              configured: false,
              isolatedFromMathCalculations: true,
            },
          },
          200
        );
      }
      return jsonResponse({ items: [], total: 0, totalPages: 1 }, 200);
    });

    render(<App />);

    const desktopNav = screen.getByRole('navigation', { name: 'Menu principal' });
    for (const label of [
      'Início',
      'Loterias',
      'Laboratório matemático',
      'Estatísticas',
      'Laboratório de Combinações',
      'Simulador',
      'Histórico',
      'Histórico de simulações',
      'Minha conta',
    ]) {
      expect(within(desktopNav).getByRole('button', { name: label })).toBeInTheDocument();
    }

    const mobileTabs = screen.getByRole('navigation', { name: 'Navegação rápida móvel' });
    for (const tabLabel of ['Início', 'Loterias', 'Lab', 'Histórico', 'Conta']) {
      expect(within(mobileTabs).getByRole('button', { name: tabLabel })).toBeInTheDocument();
    }

    // Navegar para Lab exibe subnavegação contextual móvel com os 4 sub-módulos
    fireEvent.click(within(mobileTabs).getByRole('button', { name: 'Lab' }));
    const labSubnav = await screen.findByRole('navigation', {
      name: 'Sub-módulos do laboratório',
    });
    for (const subLabel of ['Matemático', 'Estatísticas', 'Combinações', 'Simulador (MC/Cenários)']) {
      expect(within(labSubnav).getByRole('button', { name: subLabel })).toBeInTheDocument();
    }

    // Navegar para Histórico exibe subnavegação contextual móvel com Concursos e Simulações
    fireEvent.click(within(mobileTabs).getByRole('button', { name: 'Histórico' }));
    const historySubnav = await screen.findByRole('navigation', {
      name: 'Tipos de histórico',
    });
    expect(within(historySubnav).getByRole('button', { name: 'Concursos' })).toBeInTheDocument();
    expect(within(historySubnav).getByRole('button', { name: 'Simulações' })).toBeInTheDocument();
  });
});

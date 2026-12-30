// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  isNative: false,
  idTokenCb: null as ((user: unknown) => void | Promise<void>) | null,
  unsubscribe: vi.fn(),
  onIdTokenChanged: vi.fn(),
  signInWithPopup: vi.fn(),
  signInWithRedirect: vi.fn(),
  getRedirectResult: vi.fn(async () => null),
  signOut: vi.fn(async () => undefined),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => mockState.isNative,
  },
}));

vi.mock('firebase/auth', () => ({
  onIdTokenChanged: (_auth: unknown, cb: (user: unknown) => void | Promise<void>) => {
    mockState.idTokenCb = cb;
    mockState.onIdTokenChanged();
    return mockState.unsubscribe;
  },
  signInWithPopup: (...args: unknown[]) => (mockState.signInWithPopup as (...a: unknown[]) => unknown)(...args),
  signInWithRedirect: (...args: unknown[]) => (mockState.signInWithRedirect as (...a: unknown[]) => unknown)(...args),
  getRedirectResult: (...args: unknown[]) => (mockState.getRedirectResult as (...a: unknown[]) => unknown)(...args),
  signOut: (...args: unknown[]) => (mockState.signOut as (...a: unknown[]) => unknown)(...args),
  getAuth: () => ({ currentUser: null }),
  GoogleAuthProvider: class {},
}));

vi.mock('../../src/lib/firebase', () => ({
  auth: { currentUser: null },
  googleAuthProvider: { providerId: 'google.com' },
}));

import { AuthProvider, useAuth } from '../../src/modules/auth/AuthContext';
import { SaveSimulationPanel } from '../../src/modules/simulations/SaveSimulationPanel';

function AuthHarness() {
  const { firebaseUser, idToken, profile, authError, signInWithGoogle, logout } = useAuth();
  return (
    <div>
      <div data-testid="uid">{firebaseUser?.uid ?? 'none'}</div>
      <div data-testid="token">{idToken ?? 'none'}</div>
      <div data-testid="profile">{profile?.name ?? 'none'}</div>
      <div data-testid="error">{authError ?? 'none'}</div>
      <button onClick={() => void signInWithGoogle()}>Entrar</button>
      <button onClick={() => void logout()}>Sair</button>
    </div>
  );
}

describe('Etapa 5.5.1-A UI — F-06 (recibo indisponível) e F-08 (AuthContext)', () => {
  beforeEach(() => {
    mockState.isNative = false;
    mockState.idTokenCb = null;
    mockState.unsubscribe.mockClear();
    mockState.onIdTokenChanged.mockClear();
    mockState.signInWithPopup.mockReset();
    mockState.signInWithRedirect.mockReset();
    mockState.getRedirectResult.mockReset();
    mockState.getRedirectResult.mockResolvedValue(null);
    mockState.signOut.mockReset();
    mockState.signOut.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('F-06: diferencia resultado matemático disponível de recibo indisponível/falho no SaveSimulationPanel', () => {
    const { rerender } = render(
      <SaveSimulationPanel
        engineExecutionId="exec-unavailable-1"
        simulationKind="monte_carlo"
        lotteryName="Mega-Sena"
        idToken="valid-token"
        onRequireAuth={vi.fn()}
        onOpenHistory={vi.fn()}
        persistenceAvailable={false}
        receiptStatus="unavailable"
        receiptReason="RECEIPT_TOO_LARGE"
        receiptMessage="Recibo excedeu limite de memória."
      />
    );

    expect(
      screen.getByText(/Resultado matemático disponível — recibo indisponível para salvamento/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/Recibo excedeu limite de memória\./i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Salvar no histórico/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Abrir histórico/i })).toBeInTheDocument();

    rerender(
      <SaveSimulationPanel
        engineExecutionId="exec-stored-1"
        simulationKind="monte_carlo"
        lotteryName="Mega-Sena"
        idToken="valid-token"
        onRequireAuth={vi.fn()}
        persistenceAvailable={true}
        receiptStatus="stored"
      />
    );

    expect(screen.getByRole('button', { name: /Salvar no histórico/i })).toBeInTheDocument();
  });

  it('F-08: usa onIdTokenChanged, restaura sessão, atualiza token sem duplicar listener e limpa estado no logout', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/users/access-status')) {
          return new Response(
            JSON.stringify({
              authorized: true,
              status: 'active',
              role: 'user',
              email: 'ana@lotus.test',
              name: 'Ana Silva',
              accessRequest: null,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            profile: {
              id: 1,
              uid: 'uid-restored',
              name: 'Ana Silva',
              email: 'ana@lotus.test',
              status: 'active',
              role: 'user',
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      })
    );

    const { unmount } = render(
      <AuthProvider>
        <AuthHarness />
      </AuthProvider>
    );

    expect(mockState.onIdTokenChanged).toHaveBeenCalledTimes(1);

    const fakeUser = {
      uid: 'uid-restored',
      getIdToken: vi
        .fn()
        .mockResolvedValueOnce('token-initial')
        .mockResolvedValueOnce('token-rotated'),
    };

    await act(async () => {
      await mockState.idTokenCb?.(fakeUser);
    });

    await waitFor(() => {
      expect(screen.getByTestId('uid')).toHaveTextContent('uid-restored');
      expect(screen.getByTestId('token')).toHaveTextContent('token-initial');
      expect(screen.getByTestId('profile')).toHaveTextContent('Ana Silva');
    });

    // Evento de rotação de token atualiza estado sem criar novo listener
    await act(async () => {
      await mockState.idTokenCb?.(fakeUser);
    });
    await waitFor(() => {
      expect(screen.getByTestId('token')).toHaveTextContent('token-rotated');
    });
    expect(mockState.onIdTokenChanged).toHaveBeenCalledTimes(1);

    // Logout limpa sessão e token
    fireEvent.click(screen.getByRole('button', { name: 'Sair' }));
    await waitFor(() => {
      expect(mockState.signOut).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('token')).toHaveTextContent('none');
      expect(screen.getByTestId('profile')).toHaveTextContent('none');
    });

    unmount();
    expect(mockState.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('F-08: usa signInWithPopup na web e signInWithRedirect no ambiente nativo Capacitor', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ profile: { id: 1, uid: 'u1', name: 'Web User' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
    );

    // Web
    mockState.isNative = false;
    mockState.signInWithPopup.mockResolvedValueOnce({
      user: { uid: 'u1', getIdToken: vi.fn(async () => 'web-tok') },
    });
    const { unmount } = render(
      <AuthProvider>
        <AuthHarness />
      </AuthProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    await waitFor(() => expect(mockState.signInWithPopup).toHaveBeenCalledTimes(1));
    expect(mockState.signInWithRedirect).not.toHaveBeenCalled();
    unmount();

    // Capacitor nativo
    mockState.isNative = true;
    mockState.signInWithRedirect.mockResolvedValueOnce(undefined);
    render(
      <AuthProvider>
        <AuthHarness />
      </AuthProvider>
    );
    expect(mockState.getRedirectResult).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    await waitFor(() => expect(mockState.signInWithRedirect).toHaveBeenCalledTimes(1));
  });
});

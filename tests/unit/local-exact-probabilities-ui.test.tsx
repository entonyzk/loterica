// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalExactProbabilitiesPanel } from '../../src/modules/probabilities/LocalExactProbabilitiesPanel';
import { computeExactMultiBetProbabilities } from '../../server/modules/math-bridge/local-exact-probabilities';

const authFetchMock = vi.fn();

vi.mock('../../src/modules/auth/AuthContext', () => ({
  useAuth: () => ({
    firebaseUser: { uid: 'uid-test', email: 'test@lotus.local' },
    authFetch: authFetchMock,
    signInWithGoogle: vi.fn(),
  }),
}));

beforeEach(() => {
  authFetchMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('Etapa 5.8 — UI do Motor Local de Probabilidades Exatas', () => {
  it('envia apostas para /api/math/local/exact-probabilities, exibe resultados exatos, duplicatas e matriz', async () => {
    const payload = computeExactMultiBetProbabilities({
      bets: [
        [1, 2, 3, 4, 5, 6],
        [1, 2, 3, 4, 5, 6],
      ],
    });
    authFetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => payload,
    });

    render(<LocalExactProbabilitiesPanel />);

    fireEvent.click(screen.getByRole('button', { name: '2 jogos idênticos' }));
    fireEvent.click(screen.getByRole('button', { name: 'Calcular Probabilidades Exatas' }));

    await waitFor(() => {
      expect(authFetchMock).toHaveBeenCalledTimes(1);
    });

    const [url, init] = authFetchMock.mock.calls[0];
    expect(url).toBe('/api/math/local/exact-probabilities');
    expect(JSON.parse(init.body)).toEqual({
      bets: [
        [1, 2, 3, 4, 5, 6],
        [1, 2, 3, 4, 5, 6],
      ],
    });

    expect(
      await screen.findByText(/1 aposta\(s\) idêntica\(s\) identificada\(s\)/i)
    ).toBeInTheDocument();
    expect(screen.getByText('Sena (6 acertos)')).toBeInTheDocument();
    expect(screen.getByText('Quina (5 acertos)')).toBeInTheDocument();
    expect(screen.getByText('Quadra (4 acertos)')).toBeInTheDocument();
    expect(screen.getAllByText(/1 \/ 50\.063\.860/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/nodejs_local_bigint/i)).toBeInTheDocument();
    expect(screen.getByText(/Matriz de Sobreposição Entre Jogos/i)).toBeInTheDocument();
    expect(screen.getByText(/Não são estimativas estatísticas/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Melhor faixa exclusiva' }));
    expect(screen.getAllByText(/melhor faixa premiada/i).length).toBe(3);
  });

  it('valida entradas inválidas no cliente e exibe erro explícito da API sem fallback', async () => {
    render(<LocalExactProbabilitiesPanel />);

    const textarea = screen.getByLabelText(/Apostas simples da Mega-Sena/i);
    fireEvent.change(textarea, { target: { value: '01 02 03 04 05' } });
    fireEvent.click(screen.getByRole('button', { name: 'Calcular Probabilidades Exatas' }));
    expect(screen.getByText(/exatamente 6 dezenas inteiras/i)).toBeInTheDocument();
    expect(authFetchMock).not.toHaveBeenCalled();

    authFetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({
        error: 'LOCAL_EXACT_PROBABILITIES_ERROR',
        message: 'Falha simulada no backend local.',
      }),
    });

    fireEvent.change(textarea, { target: { value: '01 02 03 04 05 06' } });
    fireEvent.click(screen.getByRole('button', { name: 'Calcular Probabilidades Exatas' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /LOCAL_EXACT_PROBABILITIES_ERROR/
    );
  });
});

/**
 * @vitest-environment node
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MathEngineError,
  requestPythonTheoreticalProbability,
  resolvePythonBaseUrl,
} from '../../server/modules/math-bridge/client.ts';
import { requestPythonStatisticsOverview } from '../../server/modules/statistics/client.ts';

const VALID_TOKEN = 'a'.repeat(64);
const CLOUD_RUN_URL = 'https://lotus-math-engine-abc123-ue.a.run.app';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function expectInvalidUrlError(expectedStatus = 503, canary?: string) {
  try {
    resolvePythonBaseUrl();
    throw new Error('Expected resolvePythonBaseUrl() to throw MathEngineError');
  } catch (err) {
    expect(err).toBeInstanceOf(MathEngineError);
    const mathErr = err as MathEngineError;
    expect(mathErr.statusCode).toBe(expectedStatus);
    expect(mathErr.code).toBe('MATH_ENGINE_INVALID_URL');
    if (canary) {
      expect(mathErr.message).not.toContain(canary);
    }
  }
}

describe('Etapa 5.5.1 — Ajustes de segurança da integração Node.js → Python Cloud Run', () => {
  it('aceita URL HTTPS válida do Cloud Run (com ou sem barra final) em produção e desenvolvimento', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MATH_ENGINE_URL', `${CLOUD_RUN_URL}/`);
    expect(resolvePythonBaseUrl()).toBe(CLOUD_RUN_URL);

    vi.stubEnv('MATH_ENGINE_URL', `${CLOUD_RUN_URL}///`);
    expect(resolvePythonBaseUrl()).toBe(CLOUD_RUN_URL);

    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('MATH_ENGINE_URL', CLOUD_RUN_URL);
    expect(resolvePythonBaseUrl()).toBe(CLOUD_RUN_URL);
  });

  it('permite protocolo HTTP em desenvolvimento e em testes', () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('MATH_ENGINE_URL', 'http://127.0.0.1:8001/');
    expect(resolvePythonBaseUrl()).toBe('http://127.0.0.1:8001');

    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('MATH_ENGINE_URL', 'http://localhost:8080');
    expect(resolvePythonBaseUrl()).toBe('http://localhost:8080');
  });

  it('rejeita protocolo HTTP quando NODE_ENV=production sem expor a URL completa', () => {
    const httpUrl = 'http://lotus-math-engine-internal-canary.run.app';
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MATH_ENGINE_URL', httpUrl);
    expectInvalidUrlError(503, 'internal-canary');
  });

  it('rejeita URL com username ou password sem expor credenciais', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MATH_ENGINE_URL', 'https://user-canary:pass-canary@lotus-math-engine.a.run.app');
    expectInvalidUrlError(503, 'pass-canary');

    vi.stubEnv('MATH_ENGINE_URL', 'https://only-user-canary@lotus-math-engine.a.run.app');
    expectInvalidUrlError(503, 'only-user-canary');
  });

  it('rejeita URL com query string (inclusive "?" vazio)', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MATH_ENGINE_URL', `${CLOUD_RUN_URL}?token=query-canary`);
    expectInvalidUrlError(503, 'query-canary');

    vi.stubEnv('MATH_ENGINE_URL', `${CLOUD_RUN_URL}/?`);
    expectInvalidUrlError(503);
  });

  it('rejeita URL com fragmento (inclusive "#" vazio)', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MATH_ENGINE_URL', `${CLOUD_RUN_URL}#frag-canary`);
    expectInvalidUrlError(503, 'frag-canary');

    vi.stubEnv('MATH_ENGINE_URL', `${CLOUD_RUN_URL}/#`);
    expectInvalidUrlError(503);
  });

  it('trata 401 e 403 como 502 MATH_ENGINE_AUTH_FAILED antes de 422 em requestPythonTheoreticalProbability', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MATH_ENGINE_URL', CLOUD_RUN_URL);
    vi.stubEnv('MATH_ENGINE_INTERNAL_TOKEN', VALID_TOKEN);

    const errLogSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    for (const status of [401, 403]) {
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'Validation-like message canary' }), {
          status,
          headers: { 'Content-Type': 'application/json' },
        })
      );

      await expect(
        requestPythonTheoreticalProbability({
          lotteryCode: 'mega-sena',
          universeSize: 60,
          drawnCount: 6,
          chosenCount: 6,
        })
      ).rejects.toMatchObject({
        statusCode: 502,
        code: 'MATH_ENGINE_AUTH_FAILED',
      });
    }

    expect(JSON.stringify(errLogSpy.mock.calls)).not.toContain(VALID_TOKEN);
    expect(JSON.stringify(errLogSpy.mock.calls)).not.toContain(CLOUD_RUN_URL);
  });

  it('preserva tratamento 422 MATH_ENGINE_VALIDATION_ERROR em requestPythonTheoreticalProbability', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MATH_ENGINE_URL', CLOUD_RUN_URL);
    vi.stubEnv('MATH_ENGINE_INTERNAL_TOKEN', VALID_TOKEN);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: 'chosen_count inválido.' }), {
        status: 422,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await expect(
      requestPythonTheoreticalProbability({
        lotteryCode: 'mega-sena',
        universeSize: 60,
        drawnCount: 6,
        chosenCount: 6,
      })
    ).rejects.toMatchObject({
      statusCode: 422,
      code: 'MATH_ENGINE_VALIDATION_ERROR',
      message: 'chosen_count inválido.',
    });
  });

  it('preserva o piso de 15.000 ms para operações estatísticas mesmo com MATH_ENGINE_TIMEOUT_MS menor', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MATH_ENGINE_URL', CLOUD_RUN_URL);
    vi.stubEnv('MATH_ENGINE_INTERNAL_TOKEN', VALID_TOKEN);
    vi.stubEnv('MATH_ENGINE_TIMEOUT_MS', '100');

    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await requestPythonStatisticsOverview({
      lottery_code: 'mega-sena',
      universe_min: 1,
      universe_max: 60,
      drawn_count: 6,
      period_label: 'teste',
      total_available_contests: 0,
      missing_contests_count: 0,
      dataset_version: null,
      last_updated_at: null,
      source_summary: {},
      contests: [],
    });

    expect(timeoutSpy).toHaveBeenCalledWith(15_000);
  });
});

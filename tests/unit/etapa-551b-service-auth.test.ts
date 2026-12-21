import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MathEngineError,
  checkPythonEngineHealth,
  requestPythonTheoreticalProbability,
} from '../../server/modules/math-bridge/client.ts';
import { requestPythonCombinationsAnalyze } from '../../server/modules/math-bridge/combinations-client.ts';
import { PYTHON_SERVICE_TOKEN_HEADER } from '../../server/modules/math-bridge/service-auth.ts';
import { requestPythonMonteCarloSimulate } from '../../server/modules/math-bridge/simulations-client.ts';
import { requestPythonStatisticsOverview } from '../../server/modules/statistics/client.ts';

const VALID_TEST_SERVICE_TOKEN = 'lotus-unit-test-service-token-0123456789abcdef';

async function startStub(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ url: string; close: () => Promise<void> }> {
  const srv = http.createServer(handler);
  const url = await new Promise<string>((resolve) => {
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address() as { port: number };
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
  return {
    url,
    close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
  };
}

describe('Etapa 5.5.1-B (F-03) — Autenticação serviço a serviço Node.js -> Python', () => {
  const prevUrl = process.env.MATH_ENGINE_URL;
  const prevToken = process.env.MATH_ENGINE_INTERNAL_TOKEN;

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevUrl === undefined) delete process.env.MATH_ENGINE_URL;
    else process.env.MATH_ENGINE_URL = prevUrl;
    if (prevToken === undefined) delete process.env.MATH_ENGINE_INTERNAL_TOKEN;
    else process.env.MATH_ENGINE_INTERNAL_TOKEN = prevToken;
  });

  it('falha fechado (503) quando MATH_ENGINE_INTERNAL_TOKEN está ausente ou curto sem vazar o segredo', async () => {
    process.env.MATH_ENGINE_URL = 'http://127.0.0.1:19995';
    delete process.env.MATH_ENGINE_INTERNAL_TOKEN;

    await expect(checkPythonEngineHealth()).rejects.toMatchObject({
      code: 'MATH_ENGINE_AUTH_NOT_CONFIGURED',
      statusCode: 503,
    });

    const shortSecret = 'too-short-secret-123';
    process.env.MATH_ENGINE_INTERNAL_TOKEN = shortSecret;
    try {
      await checkPythonEngineHealth();
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(MathEngineError);
      expect((err as MathEngineError).code).toBe('MATH_ENGINE_AUTH_MISCONFIGURED');
      expect((err as MathEngineError).statusCode).toBe(503);
      expect((err as MathEngineError).message).not.toContain(shortSecret);
    }
  });

  it('envia X-Lotus-Service-Token em todos os clientes Node -> Python e nunca envia em Authorization', async () => {
    const captured: Array<{ path: string; serviceHeader: string | undefined; authHeader: string | undefined }> = [];
    const stub = await startStub((req, res) => {
      captured.push({
        path: req.url ?? '',
        serviceHeader: req.headers[PYTHON_SERVICE_TOKEN_HEADER.toLowerCase()] as string | undefined,
        authHeader: req.headers.authorization,
      });
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'ready',
            service: 'lotus-math-engine',
            execution_source: 'python_fastapi_engine',
          })
        );
        return;
      }
      // Para os demais endpoints, retorna 401 para checar mapeamento seguro
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ detail: 'Unauthorized' }));
    });

    try {
      process.env.MATH_ENGINE_URL = stub.url;
      process.env.MATH_ENGINE_INTERNAL_TOKEN = VALID_TEST_SERVICE_TOKEN;

      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

      // 1. /health com sucesso
      const health = await checkPythonEngineHealth();
      expect(health.status).toBe('ready');

      // 2. /v1/probabilities/theoretical -> 401 upstream mapeado para 502 MATH_ENGINE_AUTH_FAILED
      await expect(
        requestPythonTheoreticalProbability({
          lotteryCode: 'mega-sena',
          universeSize: 60,
          drawnCount: 6,
          chosenCount: 6,
        })
      ).rejects.toMatchObject({ code: 'MATH_ENGINE_AUTH_FAILED', statusCode: 502 });

      // 3. /v1/combinations/analyze -> 401 upstream mapeado para 502 MATH_ENGINE_AUTH_FAILED
      await expect(
        requestPythonCombinationsAnalyze({
          lotteryCode: 'mega-sena',
          mathModelType: 'hypergeometric_single_group',
          universeSize: 60,
          drawnCount: 6,
          chosenCount: 6,
          minNumbersToChoose: 6,
          maxNumbersToChoose: 20,
          prizeTiers: [{ hits: 6, tierName: 'Sena', tierOrder: 1, isMainPrize: true }],
          simpleBetPriceCents: 600,
          priceUpdatedAt: null,
          priceSource: null,
          fixedNumbers: [],
          excludedNumbers: [],
          desiredGamesCount: 1,
        })
      ).rejects.toMatchObject({ code: 'MATH_ENGINE_AUTH_FAILED', statusCode: 502 });

      // 4. /v1/monte-carlo/simulate -> 401 upstream mapeado para 502 MATH_ENGINE_AUTH_FAILED
      await expect(
        requestPythonMonteCarloSimulate({
          modality: {
            lotteryId: 1,
            lotteryCode: 'mega-sena',
            lotteryName: 'Mega-Sena',
            ruleVersionId: 10,
            ruleVersionNumber: 1,
            ruleValidFrom: '2025-07-10T00:00:00.000Z',
            ruleValidTo: null,
            referenceDate: '2026-12-21T00:00:00.000Z',
            universeMin: 1,
            universeMax: 60,
            universeSize: 60,
            drawnCount: 6,
            minNumbersToChoose: 6,
            maxNumbersToChoose: 20,
            mathModelType: 'hypergeometric_single_group',
            prizeTiers: [{ hits: 6, tierName: 'Sena', tierOrder: 1, isMainPrize: true }],
            officialSource: 'Caixa Econômica Federal',
            simpleBetPriceCents: 600,
            tariffVersionId: 100,
            tariffIsVerified: true,
            tariffRecords: [],
          },
          input: {
            lotteryCode: 'mega-sena',
            numSimulations: 100,
            batchSize: 100,
            seed: '42',
            chosenCount: 6,
            considerOrder: false,
            confidenceLevel: 0.95,
            observationPoints: [100],
            trackMemory: false,
          },
        })
      ).rejects.toMatchObject({ code: 'MATH_ENGINE_AUTH_FAILED', statusCode: 502 });

      // 5. /v1/statistics/overview -> 401 upstream mapeado para 502 MATH_ENGINE_AUTH_FAILED
      await expect(
        requestPythonStatisticsOverview({
          lottery_code: 'mega-sena',
          universe_min: 1,
          universe_max: 60,
          drawn_count: 6,
          period_label: 'test',
          total_available_contests: 0,
          missing_contests_count: 0,
          dataset_version: null,
          last_updated_at: null,
          source_summary: {},
          contests: [],
        })
      ).rejects.toMatchObject({ code: 'MATH_ENGINE_AUTH_FAILED', statusCode: 502 });

      expect(captured).toHaveLength(5);
      for (const reqInfo of captured) {
        expect(reqInfo.serviceHeader).toBe(VALID_TEST_SERVICE_TOKEN);
        expect(reqInfo.authHeader).toBeUndefined();
      }

      // Garante que logs nunca expõem o token interno
      const loggedText = consoleSpy.mock.calls.flat().map(String).join(' ');
      expect(loggedText).not.toContain(VALID_TEST_SERVICE_TOKEN);
    } finally {
      await stub.close();
    }
  });
});

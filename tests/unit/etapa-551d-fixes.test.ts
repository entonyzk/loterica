import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.ts';
import { getMathEngineArchitectureStatus } from '../../server/modules/math-bridge/client.ts';
import type { ValidatedSimulationModalityContext } from '../../server/modules/math-bridge/modality-validator.ts';
import type {
  PythonMonteCarloSimulateResponse,
  PythonScenarioCompareResponse,
} from '../../server/modules/math-bridge/simulations-client.ts';
import { canonicalizeJson } from '../../server/modules/simulation-persistence/canonical-json.ts';
import { PgSimulationReceiptStore } from '../../server/modules/simulation-persistence/pg-receipt-store.ts';
import {
  SimulationExecutionReceiptStore,
  buildMonteCarloReceipt,
  buildScenarioLabReceipt,
} from '../../server/modules/simulation-persistence/receipt-store.ts';
import { buildOpenApiSpec } from '../../server/openapi.ts';
import { isDirectExecutionPath } from '../../src/db/migrations/run-0004-simulation-persistence.ts';

function buildModalityContext(): ValidatedSimulationModalityContext {
  return {
    lotteryId: 1,
    lotteryCode: 'mega-sena',
    lotteryName: 'Mega-Sena',
    ruleVersionId: 10,
    ruleVersionNumber: 1,
    ruleValidFrom: '2020-01-01T00:00:00.000Z',
    ruleValidTo: null,
    referenceDate: '2026-12-20T12:00:00.000Z',
    universeMin: 1,
    universeMax: 60,
    universeSize: 60,
    drawnCount: 6,
    minNumbersToChoose: 6,
    maxNumbersToChoose: 20,
    mathModelType: 'hypergeometric_single_group',
    prizeTiers: [],
    officialSource: 'Test Official Source',
    simpleBetPriceCents: 600,
    tariffVersionId: 20,
    tariffIsVerified: true,
    tariffRecords: [],
  };
}

function buildMcResponse(executionId: string): PythonMonteCarloSimulateResponse {
  return {
    execution_source: 'python_fastapi_engine',
    metadata: {
      execution_id: executionId,
      lottery_code: 'mega-sena',
      num_simulations: 1000,
      batch_size: 500,
      batches_executed: 2,
      seed: '42',
      seed_auto_generated: false,
      executed_at_utc: '2026-12-20T12:00:00.000Z',
      engine_version: '1.1.0',
      python_version: '3.11.2',
      python_implementation: 'CPython',
      rng_algorithm: 'PCG64',
      rng_generator_id: 'numpy-pcg64',
      execution_time_seconds: 0.2,
      simulations_per_second: 5000,
      peak_traced_memory_bytes: 0,
      config: {
        lottery_code: 'mega-sena',
        universe_size: 60,
        drawn_count: 6,
        num_simulations: 1000,
        batch_size: 500,
        seed: '42',
        seed_auto_generated: false,
        chosen_count: 6,
        reference_bet: null,
        reference_bet_mode: 'count_only',
        consider_order: false,
        confidence_level: 0.95,
        observation_points: [500, 1000],
      },
      mathematical_parameters: {
        lottery_code: 'mega-sena',
        universe_size: 60,
        drawn_count: 6,
        total_draw_space_combinations: '50063860',
        order_matters: false,
        sampling_without_replacement: true,
      },
      reproducibility_signature: 'a'.repeat(64),
      reproducibility_notice: 'notice',
      independence_axiom_notice: 'axiom',
      monte_carlo_disclaimer: 'disclaimer',
    },
    number_frequencies: [
      {
        number: 1,
        simulated_count: 100,
        simulated_frequency: 0.1,
        simulated_percentage: 10,
        expected_count: 100,
        theoretical_probability: 0.1,
        theoretical_percentage: 10,
        absolute_difference: 0,
        relative_difference_pct: 0,
        theoretical_standard_error: 0.01,
        empirical_standard_error: 0.01,
        confidence_interval: { low: 0.08, high: 0.12 },
      },
    ],
    positional_frequencies: null,
    parity_distribution: [
      {
        even_count: 3,
        odd_count: 3,
        is_impossible: false,
        simulated_count: 1000,
        simulated_frequency: 1,
        theoretical_probability: 0.3,
      },
    ],
    sum_statistics: { mean: 183.0 },
    even_count_statistics: { mean: 3.0 },
    hit_distribution: null,
    hit_statistics: null,
    theoretical_comparison: null,
    convergence_report: {
      summary: { converged: true },
      checkpoints: [],
      convergence_disclaimer: 'disclaimer',
    },
  };
}

function asciiEscapeJson(value: unknown): string {
  return JSON.stringify(value).replace(/[^\x00-\x7F]/g, (ch) => {
    const code = ch.charCodeAt(0).toString(16).padStart(4, '0');
    return `\\u${code}`;
  });
}

async function startTempServer() {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Etapa 5.5.1-D — Correções F-12, F-13, F-14 (store), F-17, F-18 e F-19', () => {
  it('F-12: OpenAPI e /api/health refletem Etapa 5.5.1, documentam 6 rotas de histórico e depreciam 501', async () => {
    const spec = buildOpenApiSpec();
    expect(spec.info.version).toBe('5.5.1-stage5.5');
    expect(spec['x-lotus-architecture'].stage).toBe('Etapa 5.5.1');

    const paths = spec.paths as Record<string, Record<string, Record<string, unknown>>>;
    expect(paths['/api/simulations/history']?.post?.['x-lotus-status']).toBe('implemented');
    expect(paths['/api/simulations/history']?.get?.['x-lotus-status']).toBe('implemented');
    expect(paths['/api/simulations/history/compare']?.post?.['x-lotus-status']).toBe('implemented');
    expect(paths['/api/simulations/history/{publicId}']?.get?.['x-lotus-status']).toBe('implemented');
    expect(paths['/api/simulations/history/{publicId}']?.patch?.['x-lotus-status']).toBe('implemented');
    expect(paths['/api/simulations/history/{publicId}']?.delete?.['x-lotus-status']).toBe('implemented');

    expect(paths['/api/simulations']?.post?.deprecated).toBe(true);
    expect(paths['/api/simulations']?.post?.['x-lotus-status']).toBe('deprecated');
    expect(paths['/api/analyses']?.post?.deprecated).toBe(true);
    expect(paths['/api/analyses']?.post?.['x-lotus-status']).toBe('deprecated');

    const srv = await startTempServer();
    try {
      const healthRes = await fetch(`${srv.baseUrl}/api/health`);
      expect(healthRes.status).toBe(200);
      const health = await healthRes.json();
      expect(health.version).toBe('5.5.1');
      expect(health.stage).toContain('5.5.1');

      const sim501 = await fetch(`${srv.baseUrl}/api/simulations`, { method: 'POST' });
      expect(sim501.status).toBe(501);
      const sim501Json = await sim501.json();
      expect(sim501Json.status).toBe('deprecated');
      expect(Array.isArray(sim501Json.replacements)).toBe(true);

      const anal501 = await fetch(`${srv.baseUrl}/api/analyses`, { method: 'POST' });
      expect(anal501.status).toBe(501);
      const anal501Json = await anal501.json();
      expect(anal501Json.status).toBe('deprecated');
    } finally {
      await srv.close();
    }
  });

  it('F-13: getMathEngineArchitectureStatus diferencia MATH_ENGINE_URL configurada vs ausente sem inventar disponibilidade', () => {
    vi.stubEnv('MATH_ENGINE_URL', '');
    const unset = getMathEngineArchitectureStatus();
    expect(unset.availableInLocalSandbox).toBe(false);
    expect(unset.configuredUrl).toBeNull();
    expect(unset.reason).toContain('não configurada');

    vi.stubEnv('MATH_ENGINE_URL', 'http://127.0.0.1:8000');
    const configured = getMathEngineArchitectureStatus();
    expect(configured.availableInLocalSandbox).toBe(false);
    expect(configured.configuredUrl).toBe('http://127.0.0.1:8000');
    expect(configured.reason).toContain('não é sondada');

    const mainPy = fs.readFileSync(path.resolve('math_engine/app/main.py'), 'utf-8');
    expect(mainPy).toContain('"stage": "etapa-5.5.1-simulacao-e-historico"');
    expect(mainPy).toContain('"version": app.version');
  });

  it('F-14: store em memória isola usuários com mesmo engineExecutionId via chave composta e deleteForUser', () => {
    const store = new SimulationExecutionReceiptStore();
    const modality = buildModalityContext();

    const receiptA = buildMonteCarloReceipt({
      userId: 10,
      uid: 'uid-a',
      modality,
      input: {
        lotteryCode: 'mega-sena',
        numSimulations: 1000,
        considerOrder: false,
        confidenceLevel: 0.95,
        trackMemory: false,
      },
      response: buildMcResponse('shared-exec-id'),
    });
    const receiptB = buildMonteCarloReceipt({
      userId: 20,
      uid: 'uid-b',
      modality,
      input: {
        lotteryCode: 'mega-sena',
        numSimulations: 1000,
        considerOrder: false,
        confidenceLevel: 0.95,
        trackMemory: false,
      },
      response: buildMcResponse('shared-exec-id'),
    });

    expect(store.record(receiptA).stored).toBe(true);
    expect(store.record(receiptB).stored).toBe(true);
    expect(store.getStats().count).toBe(2);

    expect(store.lookupForUser('shared-exec-id', 10, 'uid-a').status).toBe('found');
    expect(store.lookupForUser('shared-exec-id', 20, 'uid-b').status).toBe('found');
    expect(store.lookupForUser('shared-exec-id', 30, 'uid-c').status).toBe('owner_mismatch');
    expect(store.lookupForUser('shared-exec-id', 10, 'uid-wrong').status).toBe('owner_mismatch');

    // deleteForUser remove somente o recibo do par (userId, uid) exato
    expect(store.deleteForUser('shared-exec-id', 10, 'uid-wrong')).toBe(false);
    expect(store.deleteForUser('shared-exec-id', 10, 'uid-a')).toBe(true);
    expect(store.getStats().count).toBe(1);
    expect(store.lookupForUser('shared-exec-id', 20, 'uid-b').status).toBe('found');
    expect(store.lookupForUser('shared-exec-id', 10, 'uid-a').status).toBe('owner_mismatch');
  });

  it('F-14: PgSimulationReceiptStore.deleteForUser executa DELETE parametrizado escopado por (engine_execution_id, user_id, uid)', async () => {
    const queryCalls: Array<{ sql: string; params: unknown[] }> = [];
    const fakePool = {
      connect: async () => {
        throw new Error('not used');
      },
      query: async (sqlText: string, params?: unknown[]) => {
        queryCalls.push({ sql: sqlText, params: params ?? [] });
        return { rowCount: 1, rows: [] };
      },
    } as unknown as Pick<Pool, 'connect' | 'query'>;

    const pgStore = new PgSimulationReceiptStore({
      poolFactory: () => fakePool,
    });

    const deleted = await pgStore.deleteForUser('exec-pg-1', 42, 'uid-42');
    expect(deleted).toBe(true);
    expect(queryCalls).toHaveLength(1);
    expect(queryCalls[0].sql).toContain('DELETE FROM simulation_execution_receipts');
    expect(queryCalls[0].sql).toContain('engine_execution_id = $1');
    expect(queryCalls[0].sql).toContain('user_id = $2');
    expect(queryCalls[0].sql).toContain('uid = $3');
    expect(queryCalls[0].params).toEqual(['exec-pg-1', 42, 'uid-42']);
  });

  it('F-17: assinatura Python (ensure_ascii=True) permanece opaca enquanto resultPayloadSha256 usa RFC 8785', () => {
    const pythonAsciiSig = crypto
      .createHash('sha256')
      .update(asciiEscapeJson({ name: 'Estratégia Café — São Paulo' }))
      .digest('hex');

    const scenarioResponse: PythonScenarioCompareResponse = {
      execution_source: 'python_fastapi_engine',
      comparison_id: 'cmp-unicode-f17',
      lottery_code: 'mega-sena',
      num_simulations: 1000,
      batch_size: 500,
      base_seed: '77',
      seed_auto_generated: false,
      derived_seeds: [],
      comparison_methodology: 'shared_draw_stream',
      same_draw_stream_for_comparison: true,
      seed_derivation_method: 'none',
      engine_version: '1.1.0',
      scenario_lab_version: '1.0.0',
      python_version: '3.11.2',
      python_implementation: 'CPython',
      rng_algorithm: 'PCG64',
      rng_generator_id: 'numpy-pcg64',
      executed_at_utc: '2026-12-20T12:00:00.000Z',
      execution_time_seconds: 0.4,
      track_memory_enabled: false,
      peak_traced_memory_bytes: 0,
      memory_tracking_scope: 'disabled',
      reproducibility_signature: pythonAsciiSig,
      individual_results: [
        {
          name: 'Estratégia Café — São Paulo',
          lottery_code: 'mega-sena',
          chosen_count: 6,
          reference_bet: [1, 2, 3, 4, 5, 6],
          reference_bet_mode: 'explicit',
          equivalent_simple_combinations: 1,
          execution_id: 'cmp-unicode-f17-ind-0',
          seed_used: '77',
          seed_derivation_method: 'shared',
          seed_domain: null,
          reproducibility_signature: 'd'.repeat(64),
          processing_time_seconds: 0.2,
          hit_statistics: { mean_hits: 0.6 },
          hit_distribution: [
            {
              hits: 0,
              is_impossible: false,
              simulated_count: 1000,
              simulated_frequency: 1,
              theoretical_probability: 0.5,
            },
          ],
          theoretical_comparison: { max_abs_diff: 0.01 },
          combinatorial_coverage: { simple_combinations: 1 },
          cost_analysis: { total_cost_cents: 600 },
        },
      ],
      coverage_analysis: { guarantees_win: false },
      overlap_analysis: { pairs: [] },
      cost_analysis: {
        lottery_code: 'mega-sena',
        reference_datetime_utc: '2026-12-20T12:00:00.000Z',
        cost_available: true,
        cost_unavailable_reason: null,
        tariff_applied: {
          version_number: 1,
          simple_bet_price_cents: 600,
          is_verified: true,
        },
      },
      theoretical_and_simulated_comparison: [{ name: 'Estratégia Café — São Paulo', delta: 0.01 }],
      methodological_notices: { info: 'ok' },
    };

    const receipt = buildScenarioLabReceipt({
      userId: 10,
      uid: 'uid-f17',
      modality: buildModalityContext(),
      input: {
        lotteryCode: 'mega-sena',
        configurations: [{ name: 'Estratégia Café — São Paulo', chosenCount: 6 }],
        numSimulations: 1000,
        independentStreams: false,
        confidenceLevel: 0.95,
        trackMemory: false,
      },
      response: scenarioResponse,
    });

    // Assinatura Python permanece inalterada (opaca)
    expect(receipt.reproducibilitySignature).toBe(pythonAsciiSig);

    // Hash canônico do payload persistido usa RFC 8785 (UTF-8 direto, sem \uXXXX)
    const rfc8785Str = canonicalizeJson(receipt.resultPayload);
    const asciiEscapedStr = asciiEscapeJson(receipt.resultPayload);
    expect(rfc8785Str).toContain('Estratégia Café — São Paulo');
    expect(asciiEscapedStr).toContain('\\u00e9');
    expect(receipt.resultPayloadSha256).toBe(
      crypto.createHash('sha256').update(rfc8785Str, 'utf8').digest('hex')
    );
    expect(receipt.resultPayloadSha256).not.toBe(
      crypto.createHash('sha256').update(asciiEscapedStr, 'utf8').digest('hex')
    );

    const enginePy = fs.readFileSync(path.resolve('math_engine/app/scenario_lab/engine.py'), 'utf-8');
    expect(enginePy).toContain('ensure_ascii=True');
  });

  it('F-18: .gitignore bloqueia arquivos *.zip e não há ZIPs residuais no projeto', () => {
    const gitignore = fs.readFileSync(path.resolve('.gitignore'), 'utf-8');
    expect(gitignore.split(/\r?\n/).some((line) => line.trim() === '*.zip')).toBe(true);
    const rootEntries = fs.readdirSync(path.resolve('.'));
    expect(rootEntries.filter((f) => f.endsWith('.zip'))).toEqual([]);
  });

  it('F-19: isDirectExecutionPath suporta caminhos com espaços via fileURLToPath', () => {
    expect(
      isDirectExecutionPath(
        '/tmp/lotus ai workspace/src/db/migrations/run-0004.ts',
        'file:///tmp/lotus%20ai%20workspace/src/db/migrations/run-0004.ts'
      )
    ).toBe(true);
    expect(
      isDirectExecutionPath(
        '/tmp/outro caminho/script.ts',
        'file:///tmp/lotus%20ai%20workspace/src/db/migrations/run-0004.ts'
      )
    ).toBe(false);
    expect(
      isDirectExecutionPath(undefined, 'file:///tmp/lotus%20ai%20workspace/src/db/migrations/run-0004.ts')
    ).toBe(false);
  });
});

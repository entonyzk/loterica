import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPool } from '../../src/db/index.ts';
import { getOrCreateUser, UserIdentityConflictError } from '../../src/db/users.ts';
import { runSimulationPersistenceMigration } from '../../src/db/migrations/run-0004-simulation-persistence.ts';
import { ensureInitialCatalogSeeded } from '../../src/db/seed-catalog.ts';
import { adminAuth } from '../../src/lib/firebase-admin.ts';
import { SIMULATION_PAYLOAD_MAX_BYTES } from '../../server/modules/simulation-persistence/canonical-json.ts';
import { createSimulationHistoryRouter } from '../../server/modules/simulation-persistence/history-router.ts';
import {
  SimulationHistoryError,
  saveSimulationToHistory,
} from '../../server/modules/simulation-persistence/history-service.ts';
import {
  SimulationExecutionReceiptStore,
  buildCompareReceipt,
  buildMonteCarloReceipt,
  buildScenarioLabReceipt,
} from '../../server/modules/simulation-persistence/receipt-store.ts';
import { SIMULATION_ACTIVE_QUOTA_PER_USER } from '../../server/modules/simulation-persistence/retention-policy.ts';
import { usersRouter } from '../../server/modules/users/router.ts';
import { adminRouter } from '../../server/modules/admin/router.ts';
import type { ValidatedSimulationModalityContext } from '../../server/modules/math-bridge/modality-validator.ts';
import type {
  PythonMonteCarloCompareResponse,
  PythonMonteCarloSimulateResponse,
  PythonScenarioCompareResponse,
} from '../../server/modules/math-bridge/simulations-client.ts';
import { assertExclusiveDisposableTestDatabase } from './test-db-guard.ts';

let server: http.Server;
let baseUrl: string;
let pool: Pool;
let receiptStore: SimulationExecutionReceiptStore;
let userA: { id: number; uid: string; token: string };
let userB: { id: number; uid: string; token: string };
let userQuota: { id: number; uid: string; token: string };
let userAdmin: { id: number; uid: string; token: string };
let megaSena: { id: number; code: string; ruleVersionId: number; tariffVersionId: number };
let lotofacil: { id: number; code: string; ruleVersionId: number; tariffVersionId: number };

function buildModality(
  lot: { id: number; code: string; ruleVersionId: number; tariffVersionId: number },
  name: string,
  universeSize: number,
  drawnCount: number,
  minChoose: number,
  maxChoose: number
): ValidatedSimulationModalityContext {
  return {
    lotteryId: lot.id,
    lotteryCode: lot.code,
    lotteryName: name,
    ruleVersionId: lot.ruleVersionId,
    ruleVersionNumber: 1,
    ruleValidFrom: '2020-01-01T00:00:00.000Z',
    ruleValidTo: null,
    referenceDate: '2026-12-20T12:00:00.000Z',
    universeMin: 1,
    universeMax: universeSize,
    universeSize,
    drawnCount,
    minNumbersToChoose: minChoose,
    maxNumbersToChoose: maxChoose,
    mathModelType: 'hypergeometric_single_group',
    prizeTiers: [],
    officialSource: 'Test Official Source',
    simpleBetPriceCents: 600,
    tariffVersionId: lot.tariffVersionId,
    tariffIsVerified: true,
    tariffRecords: [],
  };
}

function buildMcPayload(params: {
  executionId: string;
  lotteryCode?: string;
  seed?: string;
  executedAt?: string;
  duration?: number;
  mean?: number;
  sigChar?: string;
  universeSize?: number;
  drawnCount?: number;
  chosenCount?: number;
  extraNote?: string;
}): PythonMonteCarloSimulateResponse {
  const lotteryCode = params.lotteryCode ?? 'mega-sena';
  const seed = params.seed ?? '42';
  const sig = (params.sigChar ?? 'a').repeat(64);
  return {
    execution_source: 'python_fastapi_engine',
    metadata: {
      execution_id: params.executionId,
      lottery_code: lotteryCode,
      num_simulations: 1000,
      batch_size: 500,
      batches_executed: 2,
      seed,
      seed_auto_generated: false,
      executed_at_utc: params.executedAt ?? '2026-12-20T12:00:00.000Z',
      engine_version: '1.1.0',
      python_version: '3.11.2',
      python_implementation: 'CPython',
      rng_algorithm: 'PCG64',
      rng_generator_id: 'numpy-pcg64',
      execution_time_seconds: params.duration ?? 0.25,
      simulations_per_second: 4000,
      peak_traced_memory_bytes: 0,
      config: {
        lottery_code: lotteryCode,
        universe_size: params.universeSize ?? 60,
        drawn_count: params.drawnCount ?? 6,
        num_simulations: 1000,
        batch_size: 500,
        seed,
        seed_auto_generated: false,
        chosen_count: params.chosenCount ?? 6,
        reference_bet: null,
        reference_bet_mode: 'count_only',
        consider_order: false,
        confidence_level: 0.95,
        observation_points: [500, 1000],
      },
      mathematical_parameters: {
        lottery_code: lotteryCode,
        universe_size: params.universeSize ?? 60,
        drawn_count: params.drawnCount ?? 6,
        total_draw_space_combinations: '50063860',
        order_matters: false,
        sampling_without_replacement: true,
      },
      reproducibility_signature: sig,
      reproducibility_notice: params.extraNote ?? 'notice',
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
    sum_statistics: { mean: params.mean ?? 183.0 },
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

function buildComparePayload(executionId: string): PythonMonteCarloCompareResponse {
  return {
    execution_source: 'python_fastapi_engine',
    comparison_id: executionId,
    lottery_code: 'mega-sena',
    num_simulations: 1000,
    batch_size: 500,
    seed: '303',
    same_draw_stream_for_comparison: true,
    comparison_methodology: 'shared_draw_stream',
    seed_derivation_method: 'none',
    derived_seeds: [],
    executed_at_utc: '2026-12-20T12:10:00.000Z',
    engine_version: '1.1.0',
    python_version: '3.11.2',
    python_implementation: 'CPython',
    rng_algorithm: 'PCG64',
    rng_generator_id: 'numpy-pcg64',
    execution_time_seconds: 0.3,
    track_memory_enabled: false,
    peak_traced_memory_bytes: 0,
    memory_tracking_scope: 'disabled',
    configurations: [
      {
        configuration: {
          name: 'Aposta 6',
          chosen_count: 6,
          reference_bet: null,
          reference_bet_mode: 'count_only',
        },
        execution_id: `${executionId}-0`,
        seed_used: '303',
        seed_derivation_method: 'shared',
        seed_domain: null,
        reproducibility_signature: 'e'.repeat(64),
        processing_time_seconds: 0.1,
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
        convergence_summary: null,
      },
    ],
    reproducibility_notice: 'notice',
    independence_axiom_notice: 'axiom',
    monte_carlo_disclaimer: 'disclaimer',
  };
}

function buildScenarioPayload(executionId: string): PythonScenarioCompareResponse {
  return {
    execution_source: 'python_fastapi_engine',
    comparison_id: executionId,
    lottery_code: 'mega-sena',
    num_simulations: 1000,
    batch_size: 500,
    base_seed: '404',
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
    executed_at_utc: '2026-12-20T12:20:00.000Z',
    execution_time_seconds: 0.5,
    track_memory_enabled: false,
    peak_traced_memory_bytes: 0,
    memory_tracking_scope: 'disabled',
    reproducibility_signature: 'f'.repeat(64),
    individual_results: [
      {
        name: 'Cenário Base',
        lottery_code: 'mega-sena',
        chosen_count: 6,
        reference_bet: [1, 2, 3, 4, 5, 6],
        reference_bet_mode: 'explicit',
        equivalent_simple_combinations: 1,
        execution_id: `${executionId}-0`,
        seed_used: '404',
        seed_derivation_method: 'shared',
        seed_domain: null,
        reproducibility_signature: '1'.repeat(64),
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
      reference_datetime_utc: '2026-12-20T12:20:00.000Z',
      cost_available: true,
      cost_unavailable_reason: null,
      tariff_applied: {
        version_number: 1,
        simple_bet_price_cents: 600,
        is_verified: true,
      },
    },
    theoretical_and_simulated_comparison: [{ name: 'Cenário Base', delta: 0.01 }],
    methodological_notices: { info: 'ok' },
  };
}

async function apiRequest(
  method: string,
  path: string,
  options?: { token?: string; body?: unknown }
) {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options?.token) headers.Authorization = `Bearer ${options.token}`;
  if (options?.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

describe('Etapa 5.4 Fase 3 — API de Histórico e Persistência Operacional (PostgreSQL)', () => {
  beforeAll(async () => {
    const guard = await assertExclusiveDisposableTestDatabase();
    expect(guard.database).toBe('lotus_ai_test');
    pool = createPool();

    // Aplica Migração 0004 (A -> B -> C) de forma idempotente no banco exclusivo de teste.
    await runSimulationPersistenceMigration(pool);

    // Prepara usuários e modalidades para os testes.
    const uniqueSuffix = crypto.randomBytes(4).toString('hex');
    const uA = await pool.query<{ id: number }>(
      `INSERT INTO users (uid, name, email, status, role)
       VALUES ($1, 'User A', $2, 'active', 'user') RETURNING id`,
      [`hist-a-${uniqueSuffix}`, `hist-a-${uniqueSuffix}@test.local`]
    );
    const uB = await pool.query<{ id: number }>(
      `INSERT INTO users (uid, name, email, status, role)
       VALUES ($1, 'User B', $2, 'active', 'user') RETURNING id`,
      [`hist-b-${uniqueSuffix}`, `hist-b-${uniqueSuffix}@test.local`]
    );
    const uQ = await pool.query<{ id: number }>(
      `INSERT INTO users (uid, name, email, status, role)
       VALUES ($1, 'User Quota', $2, 'active', 'user') RETURNING id`,
      [`hist-q-${uniqueSuffix}`, `hist-q-${uniqueSuffix}@test.local`]
    );
    const adminUid = `hist-admin-${uniqueSuffix}`;
    const uAdmin = await pool.query<{ id: number }>(
      `INSERT INTO users (uid, name, email, status, role)
       VALUES ($1, 'User Admin', $2, 'active', 'admin') RETURNING id`,
      [adminUid, `${adminUid}@test.local`]
    );
    userA = { id: uA.rows[0].id, uid: `hist-a-${uniqueSuffix}`, token: `tok-a-${uniqueSuffix}` };
    userB = { id: uB.rows[0].id, uid: `hist-b-${uniqueSuffix}`, token: `tok-b-${uniqueSuffix}` };
    userQuota = { id: uQ.rows[0].id, uid: `hist-q-${uniqueSuffix}`, token: `tok-q-${uniqueSuffix}` };
    userAdmin = { id: uAdmin.rows[0].id, uid: adminUid, token: `tok-admin-${uniqueSuffix}` };

    // Usa o catálogo oficial real (sem sobrescrever datas/regras de outros testes em lotus_ai_test).
    await ensureInitialCatalogSeeded();

    const loadSeededLottery = async (code: string) => {
      const lt = await pool.query<{ id: number }>(
        `SELECT id FROM lottery_types WHERE code = $1 LIMIT 1`,
        [code]
      );
      if (lt.rows.length === 0) throw new Error(`Seeded lottery ${code} not found`);
      const lotteryId = lt.rows[0].id;
      const rv = await pool.query<{ id: number }>(
        `SELECT id FROM lottery_rule_versions
         WHERE lottery_type_id = $1 AND is_verified = true
         ORDER BY valid_from DESC, version_number DESC LIMIT 1`,
        [lotteryId]
      );
      const tv = await pool.query<{ id: number }>(
        `SELECT id FROM lottery_tariff_versions
         WHERE lottery_type_id = $1 AND is_verified = true
         ORDER BY valid_from DESC, version_number DESC LIMIT 1`,
        [lotteryId]
      );
      if (rv.rows.length === 0) throw new Error(`No verified rule version for ${code}`);
      if (tv.rows.length === 0) throw new Error(`No verified tariff version for ${code}`);
      return { id: lotteryId, code, ruleVersionId: rv.rows[0].id, tariffVersionId: tv.rows[0].id };
    };

    megaSena = await loadSeededLottery('mega-sena');
    lotofacil = await loadSeededLottery('lotofacil');

    // Mock estrito somente do verificador de token Firebase (banco e Express são 100% reais).
    vi.spyOn(adminAuth, 'verifyIdToken').mockImplementation(async (token: string) => {
      const map = new Map([
        [userA.token, { uid: userA.uid, email: `${userA.uid}@test.local`, name: 'User A', email_verified: true }],
        [userB.token, { uid: userB.uid, email: `${userB.uid}@test.local`, name: 'User B', email_verified: true }],
        [userQuota.token, { uid: userQuota.uid, email: `${userQuota.uid}@test.local`, name: 'User Quota', email_verified: true }],
        [userAdmin.token, { uid: userAdmin.uid, email: `${userAdmin.uid}@test.local`, name: 'User Admin', email_verified: true }],
      ]);
      const hit = map.get(token);
      if (!hit) throw new Error('Invalid token');
      return hit as unknown as Awaited<ReturnType<typeof adminAuth.verifyIdToken>>;
    });

    receiptStore = new SimulationExecutionReceiptStore();
    const app = express();
    app.use(express.json({ limit: '3mb' }));
    app.use('/api/simulations/history', createSimulationHistoryRouter(receiptStore));
    app.use('/api/users', usersRouter);
    app.use('/api/admin', adminRouter);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  beforeEach(() => {
    receiptStore.clear();
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    vi.restoreAllMocks();
    if (pool) {
      await pool.end();
    }
  });

  it('F-16: aplica RBAC administrativo no endpoint real, inclusive acesso direto por URL', async () => {
    const denied = await apiRequest('GET', '/api/admin/retention/runs', { token: userA.token });
    expect(denied.status).toBe(403);
    expect(denied.data.error).toBe('FORBIDDEN');

    const allowed = await apiRequest('GET', '/api/admin/retention/runs', { token: userAdmin.token });
    expect(allowed.status).toBe(200);
    expect(Array.isArray(allowed.data.items)).toBe(true);
  });

  it('F-19: resolve conflito concorrente 23505 no PostgreSQL sem vincular e-mail a UID diferente', async () => {
    const sharedEmail = `identity-race-${crypto.randomUUID()}@test.local`;
    const uidA = `identity-a-${crypto.randomUUID()}`;
    const uidB = `identity-b-${crypto.randomUUID()}`;

    const outcomes = await Promise.allSettled([
      getOrCreateUser(uidA, sharedEmail, 'Identity A', true),
      getOrCreateUser(uidB, sharedEmail, 'Identity B', true),
    ]);

    expect(outcomes.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    const rejected = outcomes.find((item) => item.status === 'rejected');
    expect(rejected?.status).toBe('rejected');
    if (rejected?.status === 'rejected') {
      expect(rejected.reason).toBeInstanceOf(UserIdentityConflictError);
      expect(rejected.reason.code).toBe('USER_IDENTITY_CONFLICT');
    }

    const persisted = await pool.query<{ uid: string; email: string }>(
      'SELECT uid, email FROM users WHERE email = $1',
      [sharedEmail]
    );
    expect(persisted.rows).toHaveLength(1);
    expect([uidA, uidB]).toContain(persisted.rows[0].uid);
    expect(persisted.rows[0].email).toBe(sharedEmail);
  });

  it('cobre autenticação, salvamento atômico (MC, compare, scenario_lab), rollback, validações de hash/payload e > 2 MiB', async () => {
    // 1. Sem auth -> 401
    const unauth = await apiRequest('GET', '/api/simulations/history');
    expect(unauth.status).toBe(401);

    const megaMod = buildModality(megaSena, 'Mega-Sena', 60, 6, 6, 20);

    // 2. Execução inexistente -> 404
    const missing = await apiRequest('POST', '/api/simulations/history', {
      token: userA.token,
      body: { engineExecutionId: 'does-not-exist' },
    });
    expect(missing.status).toBe(404);
    expect(missing.data.error).toBe('RECEIPT_NOT_FOUND');

    // 3. Salvar Monte Carlo válido -> 201
    const mcExecId = `exec-mc-${crypto.randomUUID()}`;
    receiptStore.record(
      buildMonteCarloReceipt({
        userId: userA.id,
        uid: userA.uid,
        modality: megaMod,
        input: {
          lotteryCode: 'mega-sena',
          numSimulations: 1000,
          considerOrder: false,
          confidenceLevel: 0.95,
          trackMemory: false,
        },
        response: buildMcPayload({ executionId: mcExecId }),
      })
    );

    const saved = await apiRequest('POST', '/api/simulations/history', {
      token: userA.token,
      body: { engineExecutionId: mcExecId, title: 'Minha Mega 1', notes: 'Teste inicial' },
    });
    expect(saved.status).toBe(201);
    expect(saved.data.simulation.publicId).toMatch(/^[0-9a-f-]{36}$/);
    expect(saved.data.simulation.status).toBe('completed');
    expect(saved.data.simulation.hasResultPayload).toBe(true);

    // 4. Duplicidade -> 409 DUPLICATE_SIMULATION
    const dup = await apiRequest('POST', '/api/simulations/history', {
      token: userA.token,
      body: { engineExecutionId: mcExecId },
    });
    expect(dup.status).toBe(409);
    expect(dup.data.error).toBe('DUPLICATE_SIMULATION');

    // 5. Outro usuário tentando usar recibo de User A -> 403
    const hijack = await apiRequest('POST', '/api/simulations/history', {
      token: userB.token,
      body: { engineExecutionId: mcExecId },
    });
    expect(hijack.status).toBe(403);
    expect(hijack.data.error).toBe('RECEIPT_ACCESS_DENIED');

    // 6. Salvar compare (v2) e scenario_lab (v2) reais
    const cmpExecId = `exec-cmp-${crypto.randomUUID()}`;
    receiptStore.record(
      buildCompareReceipt({
        userId: userA.id,
        uid: userA.uid,
        modality: megaMod,
        input: {
          lotteryCode: 'mega-sena',
          configurations: [{ name: 'Aposta 6', chosenCount: 6 }],
          numSimulations: 1000,
          confidenceLevel: 0.95,
          independentStreams: false,
          trackMemory: false,
        },
        response: buildComparePayload(cmpExecId),
      })
    );
    const savedCmp = await apiRequest('POST', '/api/simulations/history', {
      token: userA.token,
      body: { engineExecutionId: cmpExecId, title: 'Comparação 1' },
    });
    expect(savedCmp.status).toBe(201);
    expect(savedCmp.data.simulation.simulationKind).toBe('compare');

    const scnExecId = `exec-scn-${crypto.randomUUID()}`;
    receiptStore.record(
      buildScenarioLabReceipt({
        userId: userA.id,
        uid: userA.uid,
        modality: megaMod,
        input: {
          lotteryCode: 'mega-sena',
          configurations: [{ name: 'Cenário Base', referenceBet: [1, 2, 3, 4, 5, 6] }],
          numSimulations: 1000,
          confidenceLevel: 0.95,
          independentStreams: false,
          trackMemory: false,
        },
        response: buildScenarioPayload(scnExecId),
      })
    );
    const savedScn = await apiRequest('POST', '/api/simulations/history', {
      token: userA.token,
      body: { engineExecutionId: scnExecId, title: 'Cenário 1' },
    });
    expect(savedScn.status).toBe(201);
    expect(savedScn.data.simulation.simulationKind).toBe('scenario_lab');
    expect(savedScn.data.simulation.costAvailable).toBe(true);

    // 7. Rollback atômico quando inserção de simulation_results falha
    const rbExecId = `exec-rb-${crypto.randomUUID()}`;
    receiptStore.record(
      buildMonteCarloReceipt({
        userId: userA.id,
        uid: userA.uid,
        modality: megaMod,
        input: {
          lotteryCode: 'mega-sena',
          numSimulations: 1000,
          considerOrder: false,
          confidenceLevel: 0.95,
          trackMemory: false,
        },
        response: buildMcPayload({ executionId: rbExecId }),
      })
    );
    await expect(
      saveSimulationToHistory(
        { id: userA.id, uid: userA.uid },
        { engineExecutionId: rbExecId },
        {
          receiptStore,
          afterSimulationInsertHook: async () => {
            throw new Error('SIMULATED_RESULT_INSERT_FAILURE');
          },
        }
      )
    ).rejects.toThrow('SIMULATED_RESULT_INSERT_FAILURE');

    const orphanCheck = await pool.query(
      `SELECT count(*)::int AS cnt FROM simulations WHERE user_id = $1 AND engine_execution_id = $2`,
      [userA.id, rbExecId]
    );
    expect(orphanCheck.rows[0].cnt).toBe(0);

    // 8. Hash inválido no recibo -> 422 RECEIPT_HASH_MISMATCH
    const badHashId = `exec-badhash-${crypto.randomUUID()}`;
    const badHashReceipt = buildMonteCarloReceipt({
      userId: userA.id,
      uid: userA.uid,
      modality: megaMod,
      input: {
        lotteryCode: 'mega-sena',
        numSimulations: 1000,
        considerOrder: false,
        confidenceLevel: 0.95,
        trackMemory: false,
      },
      response: buildMcPayload({ executionId: badHashId }),
    });
    badHashReceipt.resultPayloadSha256 = '0'.repeat(64);
    receiptStore.record(badHashReceipt);
    const badHashRes = await apiRequest('POST', '/api/simulations/history', {
      token: userA.token,
      body: { engineExecutionId: badHashId },
    });
    expect(badHashRes.status).toBe(422);
    expect(badHashRes.data.error).toBe('RECEIPT_HASH_MISMATCH');

    // 9. Payload inválido (NaN / não objeto) -> 422
    const badPayloadId = `exec-badpay-${crypto.randomUUID()}`;
    const badPayloadReceipt = buildMonteCarloReceipt({
      userId: userA.id,
      uid: userA.uid,
      modality: megaMod,
      input: {
        lotteryCode: 'mega-sena',
        numSimulations: 1000,
        considerOrder: false,
        confidenceLevel: 0.95,
        trackMemory: false,
      },
      response: buildMcPayload({ executionId: badPayloadId }),
    });
    badPayloadReceipt.resultPayload = 'not-an-object' as unknown as Record<string, unknown>;
    receiptStore.record(badPayloadReceipt);
    await expect(
      saveSimulationToHistory(
        { id: userA.id, uid: userA.uid },
        { engineExecutionId: badPayloadId },
        { receiptStore }
      )
    ).rejects.toMatchObject<Partial<SimulationHistoryError>>({ statusCode: 422 });

    // 10. Payload acima de 2 MiB -> 413 PAYLOAD_TOO_LARGE
    const hugeId = `exec-huge-${crypto.randomUUID()}`;
    const hugeReceipt = buildMonteCarloReceipt({
      userId: userA.id,
      uid: userA.uid,
      modality: megaMod,
      input: {
        lotteryCode: 'mega-sena',
        numSimulations: 1000,
        considerOrder: false,
        confidenceLevel: 0.95,
        trackMemory: false,
      },
      response: buildMcPayload({ executionId: hugeId }),
    });
    hugeReceipt.resultPayload = { blob: 'x'.repeat(SIMULATION_PAYLOAD_MAX_BYTES + 10) };
    hugeReceipt.estimatedBytes = SIMULATION_PAYLOAD_MAX_BYTES + 2048;
    receiptStore.record(hugeReceipt);
    const hugeRes = await apiRequest('POST', '/api/simulations/history', {
      token: userA.token,
      body: { engineExecutionId: hugeId },
    });
    expect(hugeRes.status).toBe(413);
    expect(hugeRes.data.error).toBe('PAYLOAD_TOO_LARGE');

    // 11. Rejeita envio de campos arbitrários/imutáveis no POST (userId, hash, etc.)
    const injectedPost = await apiRequest('POST', '/api/simulations/history', {
      token: userA.token,
      body: { engineExecutionId: mcExecId, userId: userB.id },
    });
    expect(injectedPost.status).toBe(400);
  });

  it('cobre paginação por cursor, filtros, detalhe, detecção de adulteração, comparação histórica, edição restrita, exclusão lógica e isolamento entre usuários', async () => {
    const megaMod = buildModality(megaSena, 'Mega-Sena', 60, 6, 6, 20);
    const lotoMod = buildModality(lotofacil, 'Lotofácil', 25, 15, 15, 20);

    const recordAndSave = async (
      owner: { id: number; uid: string; token: string },
      mod: ValidatedSimulationModalityContext,
      execId: string,
      title: string,
      opts: { seed?: string; executedAt?: string; duration?: number; mean?: number; sigChar?: string; chosenCount?: number }
    ) => {
      receiptStore.record(
        buildMonteCarloReceipt({
          userId: owner.id,
          uid: owner.uid,
          modality: mod,
          input: {
            lotteryCode: mod.lotteryCode,
            numSimulations: 1000,
            considerOrder: false,
            confidenceLevel: 0.95,
            trackMemory: false,
          },
          response: buildMcPayload({
            executionId: execId,
            lotteryCode: mod.lotteryCode,
            universeSize: mod.universeSize,
            drawnCount: mod.drawnCount,
            chosenCount: opts.chosenCount ?? mod.minNumbersToChoose,
            seed: opts.seed ?? '777',
            executedAt: opts.executedAt ?? '2026-12-20T13:00:00.000Z',
            duration: opts.duration ?? 0.2,
            mean: opts.mean ?? 183.0,
            sigChar: opts.sigChar ?? 'a',
          }),
        })
      );
      const res = await apiRequest('POST', '/api/simulations/history', {
        token: owner.token,
        body: { engineExecutionId: execId, title, notes: `nota-${title}` },
      });
      expect(res.status).toBe(201);
      return res.data.simulation.publicId as string;
    };

    const id1 = await recordAndSave(userA, megaMod, `p1-${crypto.randomUUID()}`, 'Alfa Mega Exata 1', {
      seed: '777',
      executedAt: '2026-12-19T10:00:00.000Z',
      duration: 0.15,
      mean: 183.0,
      sigChar: '1',
    });
    const id2 = await recordAndSave(userA, megaMod, `p2-${crypto.randomUUID()}`, 'Alfa Mega Exata 2', {
      seed: '777',
      executedAt: '2026-12-19T11:00:00.000Z',
      duration: 0.95,
      mean: 183.0,
      sigChar: '1',
    });
    const idDiffSeed = await recordAndSave(userA, megaMod, `p3-${crypto.randomUUID()}`, 'Beta Mega Diferente', {
      seed: '888',
      executedAt: '2026-12-19T12:00:00.000Z',
      mean: 190.5,
      sigChar: '2',
    });
    const idLoto = await recordAndSave(userA, lotoMod, `p4-${crypto.randomUUID()}`, 'Gama Lotofacil', {
      seed: '999',
      executedAt: '2026-12-19T13:00:00.000Z',
      mean: 195.0,
      sigChar: '3',
    });

    // Paginação por cursor (sem resultPayload)
    const page1 = await apiRequest('GET', '/api/simulations/history?limit=2', {
      token: userA.token,
    });
    expect(page1.status).toBe(200);
    expect(page1.data.items.length).toBe(2);
    expect(page1.data.hasMore).toBe(true);
    expect(page1.data.nextCursor).toBeTruthy();
    expect(page1.data.items[0].resultPayload).toBeUndefined();

    const page2 = await apiRequest(
      'GET',
      `/api/simulations/history?limit=2&cursor=${encodeURIComponent(page1.data.nextCursor)}`,
      { token: userA.token }
    );
    expect(page2.status).toBe(200);
    expect(page2.data.items.length).toBe(2);
    const seenIds = new Set([
      ...page1.data.items.map((x: { publicId: string }) => x.publicId),
      ...page2.data.items.map((x: { publicId: string }) => x.publicId),
    ]);
    expect(seenIds.size).toBe(4);

    // Filtros: lotteryCode, simulationKind, search, date range
    const filteredLot = await apiRequest('GET', '/api/simulations/history?lotteryCode=lotofacil', {
      token: userA.token,
    });
    expect(filteredLot.data.items.every((i: { lotteryCode: string }) => i.lotteryCode === 'lotofacil')).toBe(true);
    expect(filteredLot.data.items.some((i: { publicId: string }) => i.publicId === idLoto)).toBe(true);

    const filteredSearch = await apiRequest('GET', '/api/simulations/history?search=Exata', {
      token: userA.token,
    });
    expect(filteredSearch.data.items.length).toBe(2);

    const filteredDate = await apiRequest(
      'GET',
      '/api/simulations/history?fromDate=2026-12-19T11:30:00Z&toDate=2026-12-19T13:30:00Z',
      { token: userA.token }
    );
    expect(filteredDate.data.items.map((i: { publicId: string }) => i.publicId)).toEqual([
      idLoto,
      idDiffSeed,
    ]);

    // Detalhe íntegro
    const detail = await apiRequest('GET', `/api/simulations/history/${id1}`, {
      token: userA.token,
    });
    expect(detail.status).toBe(200);
    expect(detail.data.simulation.integrity.verified).toBe(true);
    expect(detail.data.simulation.resultPayload).toBeTruthy();

    // Comparação histórica: reprodução exata confirmada (id1 vs id2 — efêmeros diferentes!)
    const cmpExact = await apiRequest('POST', '/api/simulations/history/compare', {
      token: userA.token,
      body: { publicIds: [id1, id2] },
    });
    expect(cmpExact.status).toBe(200);
    expect(cmpExact.data.reexecuted).toBe(false);
    expect(cmpExact.data.compatible).toBe(true);
    expect(cmpExact.data.overallClassification).toBe('exact_reproduction_confirmed');

    // Comparação histórica: receitas diferentes (id1 vs idDiffSeed)
    const cmpDiff = await apiRequest('POST', '/api/simulations/history/compare', {
      token: userA.token,
      body: { publicIds: [id1, idDiffSeed] },
    });
    expect(cmpDiff.status).toBe(200);
    expect(cmpDiff.data.overallClassification).toBe('different_recipe_historical_comparison');
    expect(cmpDiff.data.pairwiseComparisons[0].sameSeed).toBe(false);

    // Edição de title e notes -> 200
    const patchOk = await apiRequest('PATCH', `/api/simulations/history/${id1}`, {
      token: userA.token,
      body: { title: 'Título Atualizado', notes: 'Nova nota' },
    });
    expect(patchOk.status).toBe(200);
    expect(patchOk.data.simulation.title).toBe('Título Atualizado');
    expect(patchOk.data.simulation.notes).toBe('Nova nota');

    // Tentativa de editar campo imutável -> 400
    const patchImmutable = await apiRequest('PATCH', `/api/simulations/history/${id1}`, {
      token: userA.token,
      body: { title: 'X', randomSeed: '99999' },
    });
    expect(patchImmutable.status).toBe(400);

    // Isolamento entre usuários (User B tenta ler, editar, excluir, comparar dados de User A) -> 404
    expect((await apiRequest('GET', `/api/simulations/history/${id1}`, { token: userB.token })).status).toBe(404);
    expect(
      (await apiRequest('PATCH', `/api/simulations/history/${id1}`, { token: userB.token, body: { title: 'Hack' } }))
        .status
    ).toBe(404);
    expect((await apiRequest('DELETE', `/api/simulations/history/${id1}`, { token: userB.token })).status).toBe(404);
    expect(
      (
        await apiRequest('POST', '/api/simulations/history/compare', {
          token: userB.token,
          body: { publicIds: [id1, id2] },
        })
      ).status
    ).toBe(404);

    // Detecção de payload adulterado diretamente no PostgreSQL (temporariamente desativa trigger para simular corrupção em repouso)
    const client = await pool.connect();
    try {
      await client.query(`ALTER TABLE simulation_results DISABLE TRIGGER USER`);
      await client.query(
        `UPDATE simulation_results sr
         SET result_payload = jsonb_set(result_payload, '{sum_statistics,mean}', '999999'::jsonb)
         FROM simulations s
         WHERE sr.simulation_id = s.id AND s.public_id = $1`,
        [idDiffSeed]
      );
      await client.query(`ALTER TABLE simulation_results ENABLE TRIGGER USER`);
    } finally {
      client.release();
    }

    const tamperedDetail = await apiRequest('GET', `/api/simulations/history/${idDiffSeed}`, {
      token: userA.token,
    });
    expect(tamperedDetail.status).toBe(409);
    expect(tamperedDetail.data.error).toBe('PAYLOAD_INTEGRITY_FAILED');

    const tamperedCompare = await apiRequest('POST', '/api/simulations/history/compare', {
      token: userA.token,
      body: { publicIds: [id1, idDiffSeed] },
    });
    expect(tamperedCompare.status).toBe(409);
    expect(tamperedCompare.data.error).toBe('PAYLOAD_INTEGRITY_FAILED');

    // Exclusão lógica -> status='deleted', deleted_at IS NOT NULL, registro preservado no banco
    const delRes = await apiRequest('DELETE', `/api/simulations/history/${idLoto}`, {
      token: userA.token,
    });
    expect(delRes.status).toBe(200);
    expect(delRes.data.deleted.status).toBe('deleted');

    const dbRow = await pool.query<{ status: string; deleted_at: Date | null }>(
      `SELECT status, deleted_at FROM simulations WHERE public_id = $1`,
      [idLoto]
    );
    expect(dbRow.rows.length).toBe(1);
    expect(dbRow.rows[0].status).toBe('deleted');
    expect(dbRow.rows[0].deleted_at).not.toBeNull();

    // Acesso após exclusão -> 404
    expect((await apiRequest('GET', `/api/simulations/history/${idLoto}`, { token: userA.token })).status).toBe(404);
    expect(
      (await apiRequest('PATCH', `/api/simulations/history/${idLoto}`, { token: userA.token, body: { title: 'After Del' } }))
        .status
    ).toBe(404);
    expect((await apiRequest('DELETE', `/api/simulations/history/${idLoto}`, { token: userA.token })).status).toBe(404);
    expect(
      (
        await apiRequest('POST', '/api/simulations/history/compare', {
          token: userA.token,
          body: { publicIds: [id1, idLoto] },
        })
      ).status
    ).toBe(404);

    // Simulação expirada por retenção excluída do perfil e listagem
    await pool.query(
      `INSERT INTO simulations (
         public_id, user_id, lottery_type_id, method, iterations_count, parameters,
         random_seed, status, execution_origin, retention_expires_at, deleted_at
       ) VALUES ($1, $2, $3, 'legacy_mc', 100, '{}'::jsonb, '1', 'completed', 'legacy', NOW() - INTERVAL '1 day', NULL)`,
      [crypto.randomUUID(), userA.id, megaSena.id]
    );

    const expectedActive = await pool.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM simulations
       WHERE user_id = $1 AND deleted_at IS NULL AND (retention_expires_at IS NULL OR retention_expires_at > NOW())`,
      [userA.id]
    );

    const profileRes = await apiRequest('GET', '/api/users/profile', { token: userA.token });
    expect(profileRes.status).toBe(200);
    expect(profileRes.data.activitySummary.simulationsCount).toBe(expectedActive.rows[0].cnt);
  });

  it('impõe cota máxima de 200 simulações ativas sob concorrência real via advisory lock transacional', async () => {
    const megaMod = buildModality(megaSena, 'Mega-Sena', 60, 6, 6, 20);

    // Insere 198 registros ativos legados rapidamente
    const values: string[] = [];
    const params: unknown[] = [userQuota.id, megaSena.id];
    for (let i = 0; i < SIMULATION_ACTIVE_QUOTA_PER_USER - 2; i += 1) {
      params.push(crypto.randomUUID());
      values.push(`($${params.length}::uuid, $1, $2, 'legacy_mc', 10, '{}'::jsonb, '${i}', 'completed', 'legacy')`);
    }
    await pool.query(
      `INSERT INTO simulations (
         public_id, user_id, lottery_type_id, method, iterations_count, parameters, random_seed, status, execution_origin
       ) VALUES ${values.join(',')}`,
      params
    );

    // Prepara 5 recibos novos distintos e dispara 5 salvamentos SIMULTÂNEOS
    const execIds: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const execId = `quota-race-${i}-${crypto.randomUUID()}`;
      execIds.push(execId);
      receiptStore.record(
        buildMonteCarloReceipt({
          userId: userQuota.id,
          uid: userQuota.uid,
          modality: megaMod,
          input: {
            lotteryCode: 'mega-sena',
            numSimulations: 1000,
            considerOrder: false,
            confidenceLevel: 0.95,
            trackMemory: false,
          },
          response: buildMcPayload({ executionId: execId, seed: String(1000 + i) }),
        })
      );
    }

    const responses = await Promise.all(
      execIds.map((engineExecutionId) =>
        apiRequest('POST', '/api/simulations/history', {
          token: userQuota.token,
          body: { engineExecutionId, title: `Race ${engineExecutionId}` },
        })
      )
    );

    const created = responses.filter((r) => r.status === 201);
    const rejectedQuota = responses.filter(
      (r) => r.status === 409 && r.data?.error === 'QUOTA_EXCEEDED'
    );
    expect(created.length).toBe(2);
    expect(rejectedQuota.length).toBe(3);

    const countRow = await pool.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM simulations
       WHERE user_id = $1 AND deleted_at IS NULL AND (retention_expires_at IS NULL OR retention_expires_at > NOW())`,
      [userQuota.id]
    );
    expect(countRow.rows[0].cnt).toBe(SIMULATION_ACTIVE_QUOTA_PER_USER);
  });
});

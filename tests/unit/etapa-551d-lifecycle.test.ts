import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ValidatedSimulationModalityContext } from '../../server/modules/math-bridge/modality-validator.ts';
import type { PythonMonteCarloSimulateResponse } from '../../server/modules/math-bridge/simulations-client.ts';
import {
  SimulationExecutionReceiptStore,
  buildMonteCarloReceipt,
} from '../../server/modules/simulation-persistence/receipt-store.ts';

const dbMocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  selectQueue: [] as Array<unknown[]>,
}));

vi.mock('../../src/db/index.ts', () => ({
  createPool: vi.fn(),
  db: {
    transaction: dbMocks.transaction,
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => dbMocks.selectQueue.shift() ?? [],
        }),
      }),
    }),
  },
}));

import { saveSimulationToHistory } from '../../server/modules/simulation-persistence/history-service.ts';
import { UserIdentityConflictError, getOrCreateUser } from '../../src/db/users.ts';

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

function buildReceipt(execId: string, userId = 10, uid = 'uid-10') {
  const response: PythonMonteCarloSimulateResponse = {
    execution_source: 'python_fastapi_engine',
    metadata: {
      execution_id: execId,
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

  return buildMonteCarloReceipt({
    userId,
    uid,
    modality: buildModalityContext(),
    input: {
      lotteryCode: 'mega-sena',
      numSimulations: 1000,
      considerOrder: false,
      confidenceLevel: 0.95,
      trackMemory: false,
    },
    response,
  });
}

beforeEach(() => {
  dbMocks.transaction.mockReset();
  dbMocks.selectQueue.length = 0;
  vi.restoreAllMocks();
});

describe('Etapa 5.5.1-D — Ciclo de vida de recibos (F-14) e conflito 23505 (F-19)', () => {
  it('F-14: remove recibo somente após commit confirmado e preserva em rollback/falha', async () => {
    const store = new SimulationExecutionReceiptStore();
    const receipt = buildReceipt('exec-lifecycle-1', 10, 'uid-10');
    store.record(receipt);

    const events: string[] = [];
    const wrappedStore = {
      record: (r: typeof receipt) => store.record(r),
      lookupForUser: (id: string, userId: number, uid: string) => store.lookupForUser(id, userId, uid),
      deleteForUser: async (id: string, userId: number, uid: string) => {
        events.push('deleteForUser');
        return store.deleteForUser(id, userId, uid);
      },
    };

    // 1. Falha/rollback da transação preserva o recibo intacto
    dbMocks.transaction.mockRejectedValueOnce(new Error('DB rollback simulated'));
    await expect(
      saveSimulationToHistory(
        { id: 10, uid: 'uid-10' },
        { engineExecutionId: 'exec-lifecycle-1' },
        { receiptStore: wrappedStore }
      )
    ).rejects.toThrow('DB rollback simulated');
    expect(events).toEqual([]);
    expect(store.lookupForUser('exec-lifecycle-1', 10, 'uid-10').status).toBe('found');

    // 2. Commit bem-sucedido chama deleteForUser estritamente DEPOIS da transação concluir
    dbMocks.transaction.mockImplementationOnce(async () => {
      events.push('transaction_commit');
      return {
        publicId: '11111111-1111-4111-8111-111111111111',
        title: null,
        notes: null,
        lotteryCode: 'mega-sena',
        lotteryName: 'Mega-Sena',
        ruleVersionNumber: 2,
        simulationKind: 'monte_carlo',
        method: 'standard',
        status: 'completed',
        executionOrigin: 'receipt',
        iterationsCount: 1000,
        randomSeed: '42',
        costAvailable: false,
        reproducibilityLevel: 'exact',
        reproducibilitySignature: 'sig-lifecycle',
        deterministicResultSha256: 'abc',
        deterministicHashVersion: 'v2',
        contractVersion: '5.3',
        engineVersion: '1.0.0',
        scenarioLabVersion: null,
        durationMs: 20,
        executedAtUtc: '2026-12-20T12:00:00.000Z',
        referenceDateUtc: '2026-12-20T00:00:00.000Z',
        retentionExpiresAt: '2027-03-20T12:00:00.000Z',
        createdAt: '2026-12-20T12:00:00.000Z',
        updatedAt: '2026-12-20T12:00:00.000Z',
        summaryResults: {},
        hasResultPayload: true,
      };
    });

    const saved = await saveSimulationToHistory(
      { id: 10, uid: 'uid-10' },
      { engineExecutionId: 'exec-lifecycle-1' },
      { receiptStore: wrappedStore }
    );
    expect(saved.publicId).toBe('11111111-1111-4111-8111-111111111111');
    expect(events).toEqual(['transaction_commit', 'deleteForUser']);
    expect(store.lookupForUser('exec-lifecycle-1', 10, 'uid-10').status).toBe('not_found');
  });

  it('F-14: erro no cleanup pós-commit não invalida o salvamento já confirmado', async () => {
    const store = new SimulationExecutionReceiptStore();
    store.record(buildReceipt('exec-cleanup-fail', 10, 'uid-10'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    dbMocks.transaction.mockResolvedValueOnce({
      publicId: '22222222-2222-4222-8222-222222222222',
      title: null,
      notes: null,
      lotteryCode: 'mega-sena',
      lotteryName: 'Mega-Sena',
      ruleVersionNumber: 2,
      simulationKind: 'monte_carlo',
      method: 'standard',
      status: 'completed',
      executionOrigin: 'receipt',
      iterationsCount: 1000,
      randomSeed: '42',
      costAvailable: false,
      reproducibilityLevel: 'exact',
      reproducibilitySignature: 'sig-lifecycle',
      deterministicResultSha256: 'abc',
      deterministicHashVersion: 'v2',
      contractVersion: '5.3',
      engineVersion: '1.0.0',
      scenarioLabVersion: null,
      durationMs: 20,
      executedAtUtc: '2026-12-20T12:00:00.000Z',
      referenceDateUtc: '2026-12-20T00:00:00.000Z',
      retentionExpiresAt: '2027-03-20T12:00:00.000Z',
      createdAt: '2026-12-20T12:00:00.000Z',
      updatedAt: '2026-12-20T12:00:00.000Z',
      summaryResults: {},
      hasResultPayload: true,
    });

    const saved = await saveSimulationToHistory(
      { id: 10, uid: 'uid-10' },
      { engineExecutionId: 'exec-cleanup-fail' },
      {
        receiptStore: {
          record: (r) => store.record(r),
          lookupForUser: (id, userId, uid) => store.lookupForUser(id, userId, uid),
          deleteForUser: async () => {
            throw new Error('transient cleanup error');
          },
        },
      }
    );
    expect(saved.publicId).toBe('22222222-2222-4222-8222-222222222222');
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('F-19: getOrCreateUser resolve 23505 apenas quando UID e e-mail coincidem e bloqueia vínculo cruzado', async () => {
    const pgUniqueErr = Object.assign(new Error('duplicate key'), {
      code: '23505',
      constraint: 'users_email_unique',
    });

    // Caso 1: mesma identidade (UID + e-mail) -> retorna registro existente
    dbMocks.transaction.mockRejectedValueOnce(pgUniqueErr);
    dbMocks.selectQueue.push([
      {
        id: 7,
        uid: 'uid-same',
        name: 'Alice',
        email: 'alice@example.com',
        status: 'active',
        role: 'user',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    const sameUser = await getOrCreateUser('uid-same', 'ALICE@example.com', 'Alice', true);
    expect(sameUser.id).toBe(7);
    expect(sameUser.uid).toBe('uid-same');

    // Caso 2: mesmo e-mail vinculado a OUTRO UID -> nunca faz binding cruzado
    dbMocks.transaction.mockRejectedValueOnce(pgUniqueErr);
    dbMocks.selectQueue.push([]); // busca por uid não encontra
    dbMocks.selectQueue.push([
      {
        id: 99,
        uid: 'uid-original-owner',
        name: 'Original',
        email: 'alice@example.com',
        status: 'active',
        role: 'user',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    await expect(
      getOrCreateUser('uid-attacker', 'alice@example.com', 'Attacker', true)
    ).rejects.toBeInstanceOf(UserIdentityConflictError);

    // Caso 3: mesmo UID vinculado a OUTRO e-mail -> conflito explícito
    dbMocks.transaction.mockRejectedValueOnce(pgUniqueErr);
    dbMocks.selectQueue.push([
      {
        id: 12,
        uid: 'uid-conflict',
        name: 'Bob',
        email: 'bob@example.com',
        status: 'active',
        role: 'user',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    await expect(
      getOrCreateUser('uid-conflict', 'other@example.com', 'Bob', true)
    ).rejects.toBeInstanceOf(UserIdentityConflictError);
  });
});

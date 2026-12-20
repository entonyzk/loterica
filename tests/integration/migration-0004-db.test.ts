import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  MIGRATION_0004_ADVISORY_LOCK_KEY,
  MIGRATION_0004_ADVISORY_LOCK_NS,
  MigrationStageError,
  getMigrationCheckpointStatus,
  runSimulationPersistenceMigration,
} from '../../src/db/migrations/run-0004-simulation-persistence.ts';
import { createPool } from '../../src/db/index.ts';
import {
  SELECT_EXPIRED_FOR_SOFT_DELETE_SQL,
  SELECT_SOFT_DELETED_FOR_PURGE_SQL,
} from '../../server/modules/simulation-persistence/retention-policy.ts';
import { assertExclusiveDisposableTestDatabase } from './test-db-guard.ts';

async function setupPre0004Schema(client: PoolClient, schemaName: string): Promise<void> {
  await client.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
  await client.query(`CREATE SCHEMA "${schemaName}"`);
  await client.query(`SET search_path TO "${schemaName}"`);
  await client.query(`
    CREATE TABLE users (
      id SERIAL PRIMARY KEY,
      uid TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'active',
      role TEXT NOT NULL DEFAULT 'user',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE lottery_types (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      code TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE lottery_rule_versions (
      id SERIAL PRIMARY KEY,
      lottery_type_id INTEGER NOT NULL REFERENCES lottery_types(id) ON DELETE CASCADE,
      version_number INTEGER NOT NULL,
      min_numbers_to_choose INTEGER,
      max_numbers_to_choose INTEGER,
      number_universe_min INTEGER,
      number_universe_max INTEGER,
      drawn_numbers_count INTEGER,
      math_model_type TEXT NOT NULL DEFAULT 'hypergeometric_single_group',
      prize_tiers_config JSONB,
      special_rules JSONB,
      extra_fields_config JSONB,
      contest_structure JSONB,
      valid_from TIMESTAMPTZ NOT NULL,
      valid_to TIMESTAMPTZ,
      official_source TEXT NOT NULL,
      is_verified BOOLEAN NOT NULL DEFAULT FALSE,
      is_locked BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (lottery_type_id, version_number)
    );
    CREATE TABLE lottery_tariff_versions (
      id SERIAL PRIMARY KEY,
      lottery_type_id INTEGER NOT NULL REFERENCES lottery_types(id) ON DELETE CASCADE,
      version_number INTEGER NOT NULL,
      simple_bet_price_cents INTEGER,
      currency TEXT NOT NULL DEFAULT 'BRL',
      valid_from TIMESTAMPTZ NOT NULL,
      valid_to TIMESTAMPTZ,
      official_source TEXT NOT NULL,
      source_url TEXT,
      is_verified BOOLEAN NOT NULL DEFAULT FALSE,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (lottery_type_id, version_number)
    );
    CREATE TABLE simulations (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      lottery_type_id INTEGER NOT NULL REFERENCES lottery_types(id) ON DELETE RESTRICT,
      method TEXT NOT NULL,
      iterations_count INTEGER NOT NULL,
      parameters JSONB NOT NULL,
      random_seed TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'planned',
      summary_results JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT chk_simulations_iterations_positive CHECK (iterations_count >= 1)
    );
    CREATE TABLE audit_logs (
      id SERIAL PRIMARY KEY,
      actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      actor_uid TEXT,
      operation TEXT NOT NULL,
      target_entity TEXT NOT NULL,
      target_id TEXT,
      change_details JSONB NOT NULL,
      ip_address TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

async function seedBaseEntities(client: PoolClient) {
  const u1 = await client.query<{ id: number }>(
    `INSERT INTO users (uid, name, email) VALUES ('uid-1', 'User One', 'u1@test.local') RETURNING id`
  );
  const u2 = await client.query<{ id: number }>(
    `INSERT INTO users (uid, name, email) VALUES ('uid-2', 'User Two', 'u2@test.local') RETURNING id`
  );
  const ltMega = await client.query<{ id: number }>(
    `INSERT INTO lottery_types (name, code, description) VALUES ('Mega-Sena', 'mega_sena', 'desc') RETURNING id`
  );
  const ltLoto = await client.query<{ id: number }>(
    `INSERT INTO lottery_types (name, code, description) VALUES ('Lotofácil', 'lotofacil', 'desc') RETURNING id`
  );
  const ruleMega = await client.query<{ id: number }>(
    `INSERT INTO lottery_rule_versions (
       lottery_type_id, version_number, valid_from, official_source, is_verified
     ) VALUES ($1, 1, '2020-01-01T00:00:00Z', 'Portaria Teste', TRUE) RETURNING id`,
    [ltMega.rows[0].id]
  );
  const ruleLoto = await client.query<{ id: number }>(
    `INSERT INTO lottery_rule_versions (
       lottery_type_id, version_number, valid_from, official_source, is_verified
     ) VALUES ($1, 1, '2020-01-01T00:00:00Z', 'Portaria Teste', TRUE) RETURNING id`,
    [ltLoto.rows[0].id]
  );
  const tariffMega = await client.query<{ id: number }>(
    `INSERT INTO lottery_tariff_versions (
       lottery_type_id, version_number, simple_bet_price_cents, valid_from, official_source, is_verified
     ) VALUES ($1, 1, 600, '2025-07-01T00:00:00Z', 'Portaria Tarifa', TRUE) RETURNING id`,
    [ltMega.rows[0].id]
  );
  const tariffLoto = await client.query<{ id: number }>(
    `INSERT INTO lottery_tariff_versions (
       lottery_type_id, version_number, simple_bet_price_cents, valid_from, official_source, is_verified
     ) VALUES ($1, 1, 350, '2025-07-01T00:00:00Z', 'Portaria Tarifa', TRUE) RETURNING id`,
    [ltLoto.rows[0].id]
  );
  return {
    user1Id: u1.rows[0].id,
    user2Id: u2.rows[0].id,
    megaId: ltMega.rows[0].id,
    lotoId: ltLoto.rows[0].id,
    ruleMegaId: ruleMega.rows[0].id,
    ruleLotoId: ruleLoto.rows[0].id,
    tariffMegaId: tariffMega.rows[0].id,
    tariffLotoId: tariffLoto.rows[0].id,
  };
}

const HEX_A = 'a'.repeat(64);
const HEX_B = 'b'.repeat(64);

function validNewSimParams(
  base: {
    publicId?: string;
    userId: number;
    lotteryTypeId: number;
    ruleVersionId: number;
    tariffVersionId?: number | null;
    parentSimulationId?: number | null;
    simulationKind?: string;
    costAvailable?: boolean;
    tariffSnapshot?: Record<string, unknown> | null;
    scenarioLabVersion?: string | null;
    engineExecutionId: string;
    status?: string;
    detHash?: string | null;
    detVersion?: string | null;
    executedAt?: string;
    retentionExpiresAt?: string;
    deletedAt?: string | null;
    executionOrigin?: string;
  }
) {
  return [
    base.publicId ?? crypto.randomUUID(),
    base.userId,
    base.lotteryTypeId,
    base.ruleVersionId,
    base.tariffVersionId ?? null,
    base.parentSimulationId ?? null,
    base.simulationKind ?? 'monte_carlo',
    'monte_carlo',
    1000,
    '9007199254740993',
    JSON.stringify({ lottery_code: 'mega_sena' }),
    JSON.stringify({ lottery_code: 'mega_sena', seed: '9007199254740993' }),
    '2026-12-20T10:00:00Z',
    base.costAvailable ?? false,
    base.tariffSnapshot ? JSON.stringify(base.tariffSnapshot) : null,
    base.engineExecutionId,
    '5.3.1',
    '1.1.0',
    base.scenarioLabVersion ?? null,
    '3.11.2',
    'CPython',
    'MT19937',
    'python-random-mt19937',
    HEX_A,
    'exact',
    base.detHash === undefined ? HEX_B : base.detHash,
    base.detVersion === undefined ? 'lotus-det-result-v1' : base.detVersion,
    base.status ?? 'completed',
    base.executionOrigin ?? 'receipt',
    150,
    base.executedAt ?? '2026-12-20T10:00:00Z',
    base.retentionExpiresAt ?? '2027-12-20T10:00:00Z',
    base.deletedAt ?? null,
  ];
}

const INSERT_NEW_SIM_SQL = `
  INSERT INTO simulations (
    public_id,
    user_id, lottery_type_id, rule_version_id, tariff_version_id, parent_simulation_id,
    simulation_kind, method, iterations_count, random_seed, parameters, normalized_parameters,
    reference_date_utc, cost_available, tariff_snapshot, engine_execution_id, contract_version,
    engine_version, scenario_lab_version, python_version, python_implementation, rng_algorithm,
    rng_generator_id, reproducibility_signature, reproducibility_level,
    deterministic_result_sha256, deterministic_hash_version, status, execution_origin,
    duration_ms, executed_at_utc, retention_expires_at, deleted_at
  ) VALUES (
    $1::uuid,
    $2, $3, $4, $5, $6,
    $7, $8, $9, $10, $11::jsonb, $12::jsonb,
    $13::timestamptz, $14, $15::jsonb, $16, $17,
    $18, $19, $20, $21, $22,
    $23, $24, $25,
    $26, $27, $28, $29,
    $30, $31::timestamptz, $32::timestamptz, $33::timestamptz
  )
  RETURNING id
`;

describe('Integração PostgreSQL — Etapa 5.4 Fase 2 (Migração 0004 em 3 etapas, Constraints, Imutabilidade e Retenção)', () => {
  let pool: ReturnType<typeof createPool>;

  beforeAll(async () => {
    await assertExclusiveDisposableTestDatabase();
    pool = createPool();
  });

  it('1. executa migração em banco vazio (A -> B -> C), é idempotente e registra checkpoints', async () => {
    const schema = 'mig_0004_empty_test';
    const setupClient = await pool.connect();
    try {
      await setupPre0004Schema(setupClient, schema);
    } finally {
      setupClient.release();
    }

    const first = await runSimulationPersistenceMigration(pool, { searchPath: schema });
    expect(first.lastCompletedStage).toBe('C');
    expect(first.completedStages).toEqual(['A', 'B', 'C']);

    const second = await runSimulationPersistenceMigration(pool, { searchPath: schema });
    expect(second.lastCompletedStage).toBe('C');
    expect(second.results.every((r) => r.skipped)).toBe(true);

    const checkClient = await pool.connect();
    try {
      await checkClient.query(`SET search_path TO "${schema}"`);
      const cols = await checkClient.query<{ column_name: string }>(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'simulations'`,
        [schema]
      );
      const colSet = new Set(cols.rows.map((r) => r.column_name));
      expect(colSet.size).toBe(40);
      expect(colSet.has('rule_version_number')).toBe(false);
      expect(colSet.has('public_id')).toBe(true);
      expect(colSet.has('retention_expires_at')).toBe(true);
      expect(colSet.has('deterministic_result_sha256')).toBe(true);
    } finally {
      await checkClient.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      checkClient.release();
    }
  });

  it('2. migra registros legados (inclusive completed sem hashes), preserva nulos e suporta retomada pós-interrupção da Etapa B', async () => {
    const schema = 'mig_0004_resume_test';
    const client = await pool.connect();
    let ids: Awaited<ReturnType<typeof seedBaseEntities>>;
    try {
      await setupPre0004Schema(client, schema);
      ids = await seedBaseEntities(client);
      // Insere 7 registros legados (incluindo completed sem hashes)
      for (let i = 1; i <= 7; i += 1) {
        await client.query(
          `INSERT INTO simulations (user_id, lottery_type_id, method, iterations_count, parameters, random_seed, status)
           VALUES ($1, $2, 'monte_carlo', 1000, $3::jsonb, $4, $5)`,
          [
            ids.user1Id,
            ids.megaId,
            JSON.stringify({ legacy_index: i }),
            String(1000 + i),
            i <= 4 ? 'completed' : 'planned',
          ]
        );
      }
    } finally {
      client.release();
    }

    // Etapa C antes de A/B deve ser recusada
    await expect(
      runSimulationPersistenceMigration(pool, { searchPath: schema, onlyStage: 'C' })
    ).rejects.toBeInstanceOf(MigrationStageError);

    // Executa A -> B com falha simulada após o 1º lote de 3 registros (C NÃO pode rodar)
    await expect(
      runSimulationPersistenceMigration(pool, {
        searchPath: schema,
        batchSize: 3,
        onBatchCommitted: (batchNum) => {
          if (batchNum === 1) {
            throw new Error('INTERRUPCAO_SIMULADA_APOS_LOTE_1');
          }
        },
      })
    ).rejects.toThrow('INTERRUPCAO_SIMULADA_APOS_LOTE_1');

    const midClient = await pool.connect();
    try {
      await midClient.query(`SET search_path TO "${schema}"`);
      const cp = await getMigrationCheckpointStatus(midClient);
      expect(cp.lastCompletedStage).toBe('A');
      const stageB = cp.checkpoints.find((c) => c.stage === 'B');
      expect(stageB?.status).toBe('failed');
      expect(cp.checkpoints.find((c) => c.stage === 'C')).toBeUndefined();

      const partial = await midClient.query<{ filled: string; pending: string }>(
        `SELECT
           COUNT(*) FILTER (WHERE public_id IS NOT NULL)::text AS filled,
           COUNT(*) FILTER (WHERE public_id IS NULL)::text AS pending
         FROM simulations`
      );
      expect(Number(partial.rows[0].filled)).toBe(3);
      expect(Number(partial.rows[0].pending)).toBe(4);
    } finally {
      midClient.release();
    }

    // Retomada segura: pula A, conclui os 4 restantes em B e aplica C
    const resumed = await runSimulationPersistenceMigration(pool, {
      searchPath: schema,
      batchSize: 3,
    });
    expect(resumed.lastCompletedStage).toBe('C');
    expect(resumed.results.find((r) => r.stage === 'A')?.skipped).toBe(true);
    expect(resumed.results.find((r) => r.stage === 'B')?.skipped).toBe(false);

    const endClient = await pool.connect();
    try {
      await endClient.query(`SET search_path TO "${schema}"`);
      const verify = await endClient.query<{
        total: string;
        distinct_pub: string;
        null_rule: string;
        null_hash: string;
        null_retention: string;
        all_legacy_origin: string;
      }>(
        `SELECT
           COUNT(*)::text AS total,
           COUNT(DISTINCT public_id)::text AS distinct_pub,
           COUNT(*) FILTER (WHERE rule_version_id IS NULL)::text AS null_rule,
           COUNT(*) FILTER (WHERE deterministic_result_sha256 IS NULL)::text AS null_hash,
           COUNT(*) FILTER (WHERE retention_expires_at IS NULL)::text AS null_retention,
           COUNT(*) FILTER (WHERE execution_origin = 'legacy' AND simulation_kind = 'legacy_unknown' AND reproducibility_level = 'unavailable')::text AS all_legacy_origin
         FROM simulations`
      );
      expect(verify.rows[0]).toEqual({
        total: '7',
        distinct_pub: '7',
        null_rule: '7',
        null_hash: '7',
        null_retention: '7',
        all_legacy_origin: '7',
      });
    } finally {
      await endClient.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      endClient.release();
    }
  });

  it('3. bloqueia execução concorrente do backfill quando o advisory lock de sessão está ocupado', async () => {
    const schema = 'mig_0004_lock_test';
    const locker = await pool.connect();
    try {
      await setupPre0004Schema(locker, schema);
      await locker.query('SELECT pg_advisory_lock($1, $2)', [
        MIGRATION_0004_ADVISORY_LOCK_NS,
        MIGRATION_0004_ADVISORY_LOCK_KEY,
      ]);

      await expect(
        runSimulationPersistenceMigration(pool, { searchPath: schema })
      ).rejects.toMatchObject({ code: 'MIGRATION_LOCK_BUSY' });
    } finally {
      await locker
        .query('SELECT pg_advisory_unlock($1, $2)', [
          MIGRATION_0004_ADVISORY_LOCK_NS,
          MIGRATION_0004_ADVISORY_LOCK_KEY,
        ])
        .catch(() => undefined);
      await locker.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      locker.release();
    }
  });

  it('4. valida CHECKs (exclusão lógica, novos obrigatórios, scenario_lab, hashes), FKs compostas e imutabilidade', async () => {
    const schema = 'mig_0004_constraints_test';
    const client = await pool.connect();
    let ids: Awaited<ReturnType<typeof seedBaseEntities>>;
    try {
      await setupPre0004Schema(client, schema);
      ids = await seedBaseEntities(client);
    } finally {
      client.release();
    }

    await runSimulationPersistenceMigration(pool, { searchPath: schema });

    const c = await pool.connect();
    try {
      await c.query(`SET search_path TO "${schema}"`);

      // A. chk_simulations_deleted_state_consistency: rejeita status='deleted' com deleted_at NULL
      await expect(
        c.query(
          INSERT_NEW_SIM_SQL,
          validNewSimParams({
            userId: ids.user1Id,
            lotteryTypeId: ids.megaId,
            ruleVersionId: ids.ruleMegaId,
            engineExecutionId: 'bad-del-1',
            status: 'deleted',
            deletedAt: null,
          })
        )
      ).rejects.toThrow(/chk_simulations_deleted_state_consistency/);

      // Rejeita status='completed' com deleted_at preenchido
      await expect(
        c.query(
          INSERT_NEW_SIM_SQL,
          validNewSimParams({
            userId: ids.user1Id,
            lotteryTypeId: ids.megaId,
            ruleVersionId: ids.ruleMegaId,
            engineExecutionId: 'bad-del-2',
            status: 'completed',
            deletedAt: '2026-12-20T12:00:00Z',
          })
        )
      ).rejects.toThrow(/chk_simulations_deleted_state_consistency/);

      // B. FK composta: rejeita rule_version_id de outra modalidade (Lotofácil em simulação Mega-Sena)
      await expect(
        c.query(
          INSERT_NEW_SIM_SQL,
          validNewSimParams({
            userId: ids.user1Id,
            lotteryTypeId: ids.megaId,
            ruleVersionId: ids.ruleLotoId,
            engineExecutionId: 'bad-rule-cross',
          })
        )
      ).rejects.toThrow(/fk_simulations_rule_version_same_lottery/);

      // FK composta: rejeita tariff_version_id de outra modalidade
      await expect(
        c.query(
          INSERT_NEW_SIM_SQL,
          validNewSimParams({
            userId: ids.user1Id,
            lotteryTypeId: ids.megaId,
            ruleVersionId: ids.ruleMegaId,
            tariffVersionId: ids.tariffLotoId,
            simulationKind: 'scenario_lab',
            scenarioLabVersion: '1.0.0',
            costAvailable: true,
            tariffSnapshot: { simple_bet_price_cents: 350 },
            engineExecutionId: 'bad-tariff-cross',
          })
        )
      ).rejects.toThrow(/fk_simulations_tariff_version_same_lottery/);

      // C. scenario_lab exige scenario_lab_version e (se cost_available=true) tarifa + snapshot objeto
      await expect(
        c.query(
          INSERT_NEW_SIM_SQL,
          validNewSimParams({
            userId: ids.user1Id,
            lotteryTypeId: ids.megaId,
            ruleVersionId: ids.ruleMegaId,
            simulationKind: 'scenario_lab',
            scenarioLabVersion: null,
            engineExecutionId: 'bad-scn-ver',
          })
        )
      ).rejects.toThrow(/chk_simulations_new_scenario_lab_ver/);

      await expect(
        c.query(
          INSERT_NEW_SIM_SQL,
          validNewSimParams({
            userId: ids.user1Id,
            lotteryTypeId: ids.megaId,
            ruleVersionId: ids.ruleMegaId,
            simulationKind: 'scenario_lab',
            scenarioLabVersion: '1.0.0',
            costAvailable: true,
            tariffVersionId: null,
            tariffSnapshot: null,
            engineExecutionId: 'bad-scn-tariff',
          })
        )
      ).rejects.toThrow(/chk_simulations_new_tariff_required/);

      // D. Nova simulação completed sem deterministic_result_sha256 é rejeitada
      await expect(
        c.query(
          INSERT_NEW_SIM_SQL,
          validNewSimParams({
            userId: ids.user1Id,
            lotteryTypeId: ids.megaId,
            ruleVersionId: ids.ruleMegaId,
            engineExecutionId: 'bad-det-hash',
            status: 'completed',
            detHash: null,
            detVersion: null,
          })
        )
      ).rejects.toThrow(/chk_simulations_new_completed_det_hash/);

      // Inserção válida de simulação scenario_lab com tarifa da mesma modalidade
      const okSim = await c.query<{ id: number }>(
        INSERT_NEW_SIM_SQL,
        validNewSimParams({
          userId: ids.user1Id,
          lotteryTypeId: ids.megaId,
          ruleVersionId: ids.ruleMegaId,
          tariffVersionId: ids.tariffMegaId,
          simulationKind: 'scenario_lab',
          scenarioLabVersion: '1.0.0',
          costAvailable: true,
          tariffSnapshot: { version_number: 1, simple_bet_price_cents: 600 },
          engineExecutionId: 'ok-scn-1',
        })
      );
      const simId = okSim.rows[0].id;

      // Imutabilidade de regra e tarifa referenciadas (+ ON DELETE RESTRICT)
      await expect(
        c.query('UPDATE lottery_rule_versions SET drawn_numbers_count = 7 WHERE id = $1', [
          ids.ruleMegaId,
        ])
      ).rejects.toThrow(/bloqueada ou referenciada/);
      await expect(
        c.query('DELETE FROM lottery_rule_versions WHERE id = $1', [ids.ruleMegaId])
      ).rejects.toThrow(/violates foreign key constraint/);

      await expect(
        c.query('UPDATE lottery_tariff_versions SET simple_bet_price_cents = 999 WHERE id = $1', [
          ids.tariffMegaId,
        ])
      ).rejects.toThrow(/referenciada por simulações/);
      await expect(
        c.query('DELETE FROM lottery_tariff_versions WHERE id = $1', [ids.tariffMegaId])
      ).rejects.toThrow(/violates foreign key constraint/);

      // Permite atualizar title/notes, bloqueia colunas imutáveis
      await c.query(`UPDATE simulations SET title = 'Meu Teste', notes = 'ok' WHERE id = $1`, [simId]);
      await expect(
        c.query(`UPDATE simulations SET random_seed = '123' WHERE id = $1`, [simId])
      ).rejects.toThrow(/Colunas imutáveis/);

      // simulation_results: checks de objeto, hash, limite 2 MiB, 1:1 e imutabilidade
      await expect(
        c.query(
          `INSERT INTO simulation_results (simulation_id, result_payload, result_payload_sha256, result_payload_bytes, canonicalization_version)
           VALUES ($1, '[]'::jsonb, $2, 2, 'rfc8785-jcs-v1')`,
          [simId, HEX_A]
        )
      ).rejects.toThrow(/chk_simulation_results_payload_object/);

      await expect(
        c.query(
          `INSERT INTO simulation_results (simulation_id, result_payload, result_payload_sha256, result_payload_bytes, canonicalization_version)
           VALUES ($1, '{}'::jsonb, 'invalid', 2, 'rfc8785-jcs-v1')`,
          [simId]
        )
      ).rejects.toThrow(/chk_simulation_results_sha256_format/);

      await expect(
        c.query(
          `INSERT INTO simulation_results (simulation_id, result_payload, result_payload_sha256, result_payload_bytes, canonicalization_version)
           VALUES ($1, '{}'::jsonb, $2, 2097153, 'rfc8785-jcs-v1')`,
          [simId, HEX_A]
        )
      ).rejects.toThrow(/chk_simulation_results_bytes_range/);

      await c.query(
        `INSERT INTO simulation_results (simulation_id, result_payload, result_payload_sha256, result_payload_bytes, canonicalization_version)
         VALUES ($1, '{"ok":true}'::jsonb, $2, 11, 'rfc8785-jcs-v1')`,
        [simId, HEX_A]
      );

      // 1:1 único
      await expect(
        c.query(
          `INSERT INTO simulation_results (simulation_id, result_payload, result_payload_sha256, result_payload_bytes, canonicalization_version)
           VALUES ($1, '{"ok":true}'::jsonb, $2, 11, 'rfc8785-jcs-v1')`,
          [simId, HEX_A]
        )
      ).rejects.toThrow(/duplicate key value/);

      // Imutabilidade total de simulation_results
      await expect(
        c.query(`UPDATE simulation_results SET result_payload = '{"tampered":true}'::jsonb WHERE simulation_id = $1`, [
          simId,
        ])
      ).rejects.toThrow(/estritamente imutáveis/);

      // Regressão de UPDATE em chk_simulations_deleted_state_consistency (sem desabilitar triggers)
      // 1) UPDATE de simulação ativa para status='deleted' com deleted_at NULL deve falhar
      await expect(
        c.query(`UPDATE simulations SET status = 'deleted', deleted_at = NULL WHERE id = $1`, [
          simId,
        ])
      ).rejects.toThrow(/chk_simulations_deleted_state_consistency/);

      // 2) UPDATE de simulação ativa preenchendo deleted_at sem mudar status para 'deleted' deve falhar
      await expect(
        c.query(`UPDATE simulations SET deleted_at = NOW() WHERE id = $1`, [simId])
      ).rejects.toThrow(/chk_simulations_deleted_state_consistency/);

      // 3) UPDATE válido de simulação ativa para status='deleted' com deleted_at preenchido deve funcionar
      const delUpdate = await c.query<{ status: string; deleted_at: Date | null }>(
        `UPDATE simulations
         SET status = 'deleted', deleted_at = NOW(), updated_at = NOW()
         WHERE id = $1
         RETURNING status, deleted_at`,
        [simId]
      );
      expect(delUpdate.rows[0]?.status).toBe('deleted');
      expect(delUpdate.rows[0]?.deleted_at).toBeInstanceOf(Date);
    } finally {
      await c.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      c.release();
    }
  });

  it('5. protege parent_simulation_id (autorreferência, ciclos, isolamento por usuário) e executa retenção em 2 estágios + cascatas', async () => {
    const schema = 'mig_0004_lineage_retention_test';
    const client = await pool.connect();
    let ids: Awaited<ReturnType<typeof seedBaseEntities>>;
    try {
      await setupPre0004Schema(client, schema);
      ids = await seedBaseEntities(client);
    } finally {
      client.release();
    }

    await runSimulationPersistenceMigration(pool, { searchPath: schema });

    const c = await pool.connect();
    try {
      await c.query(`SET search_path TO "${schema}"`);

      // Simulação pai (user1) + resultado + audit_log
      const parentRes = await c.query<{ id: number }>(
        INSERT_NEW_SIM_SQL,
        validNewSimParams({
          userId: ids.user1Id,
          lotteryTypeId: ids.megaId,
          ruleVersionId: ids.ruleMegaId,
          engineExecutionId: 'parent-1',
          executedAt: '2025-01-01T00:00:00Z',
          retentionExpiresAt: '2026-01-01T00:00:00Z', // já expirada
        })
      );
      const parentId = parentRes.rows[0].id;

      await c.query(
        `INSERT INTO simulation_results (simulation_id, result_payload, result_payload_sha256, result_payload_bytes, canonicalization_version)
         VALUES ($1, '{"parent":true}'::jsonb, $2, 15, 'rfc8785-jcs-v1')`,
        [parentId, HEX_A]
      );
      await c.query(
        `INSERT INTO audit_logs (actor_user_id, actor_uid, operation, target_entity, target_id, change_details)
         VALUES ($1, 'uid-1', 'SIMULATION_SAVED', 'simulations', $2, '{}'::jsonb)`,
        [ids.user1Id, String(parentId)]
      );

      // Isolamento por usuário: user2 não pode vincular parent de user1
      await expect(
        c.query(
          INSERT_NEW_SIM_SQL,
          validNewSimParams({
            userId: ids.user2Id,
            lotteryTypeId: ids.megaId,
            ruleVersionId: ids.ruleMegaId,
            parentSimulationId: parentId,
            engineExecutionId: 'cross-user-child',
          })
        )
      ).rejects.toThrow(/outro usuário/);

      // Filho válido do mesmo usuário
      const childRes = await c.query<{ id: number }>(
        INSERT_NEW_SIM_SQL,
        validNewSimParams({
          userId: ids.user1Id,
          lotteryTypeId: ids.megaId,
          ruleVersionId: ids.ruleMegaId,
          parentSimulationId: parentId,
          engineExecutionId: 'child-1',
        })
      );
      const childId = childRes.rows[0].id;

      // Autorreferência direta bloqueada
      await expect(
        c.query(
          `INSERT INTO simulations (
             id, public_id, user_id, lottery_type_id, parent_simulation_id, method, iterations_count, parameters, random_seed, status
           ) VALUES (99999, $1::uuid, $2, $3, 99999, 'monte_carlo', 100, '{}'::jsonb, '1', 'planned')`,
          [crypto.randomUUID(), ids.user1Id, ids.megaId]
        )
      ).rejects.toThrow(/Autorreferência|chk_simulations_no_self_parent/);

      // Não permite alterar manualmente parent_simulation_id enquanto pai existe
      await expect(
        c.query('UPDATE simulations SET parent_simulation_id = NULL WHERE id = $1', [childId])
      ).rejects.toThrow(/imutável/);

      // Ciclo indireto preexistente bloqueado pelo trigger recursivo (via desabilitar temporariamente trigger apenas para simular corrupção histórica)
      await c.query('ALTER TABLE simulations DISABLE TRIGGER trg_simulations_immutability');
      await c.query('ALTER TABLE simulations DISABLE TRIGGER trg_simulations_parent_integrity');
      await c.query('UPDATE simulations SET parent_simulation_id = $1 WHERE id = $2', [
        childId,
        parentId,
      ]);
      await c.query('ALTER TABLE simulations ENABLE TRIGGER trg_simulations_parent_integrity');
      await c.query('ALTER TABLE simulations ENABLE TRIGGER trg_simulations_immutability');

      await expect(
        c.query(
          INSERT_NEW_SIM_SQL,
          validNewSimParams({
            userId: ids.user1Id,
            lotteryTypeId: ids.megaId,
            ruleVersionId: ids.ruleMegaId,
            parentSimulationId: childId,
            engineExecutionId: 'cycle-child',
          })
        )
      ).rejects.toThrow(/Ciclo detectado/);

      // Limpa o ciclo sintético para testar a retenção em 2 estágios
      await c.query('ALTER TABLE simulations DISABLE TRIGGER trg_simulations_immutability');
      await c.query('UPDATE simulations SET parent_simulation_id = NULL WHERE id = $1', [parentId]);
      await c.query('ALTER TABLE simulations ENABLE TRIGGER trg_simulations_immutability');

      // Registro legado sem retention_expires_at (inclusive completed sem hashes)
      const legacyRes = await c.query<{ id: number }>(
        `INSERT INTO simulations (public_id, user_id, lottery_type_id, method, iterations_count, parameters, random_seed, status, execution_origin)
         VALUES ($1::uuid, $2, $3, 'monte_carlo', 100, '{}'::jsonb, '1', 'completed', 'legacy') RETURNING id`,
        [crypto.randomUUID(), ids.user1Id, ids.megaId]
      );
      const legacyId = legacyRes.rows[0].id;

      // Job 1 seleciona apenas parentId (expirada), NUNCA legacyId nem childId
      const job1 = await c.query<{ id: number }>(SELECT_EXPIRED_FOR_SOFT_DELETE_SQL);
      expect(job1.rows.map((r) => r.id)).toEqual([parentId]);

      // Job 2 NÃO seleciona nada antes da exclusão lógica e quarentena de 30 dias
      const job2Before = await c.query<{ id: number }>(SELECT_SOFT_DELETED_FOR_PURGE_SQL);
      expect(job2Before.rows).toEqual([]);

      // Executa exclusão lógica no parentId
      await c.query(
        `UPDATE simulations SET status = 'deleted', deleted_at = NOW(), updated_at = NOW() WHERE id = $1`,
        [parentId]
      );
      // Bloqueia edição/restauração após exclusão lógica
      await expect(
        c.query(`UPDATE simulations SET status = 'completed', deleted_at = NULL WHERE id = $1`, [
          parentId,
        ])
      ).rejects.toThrow(/já excluída logicamente/);

      // Ainda em quarentena (< 30 dias): Job 2 NÃO seleciona
      const job2Quarantine = await c.query<{ id: number }>(SELECT_SOFT_DELETED_FOR_PURGE_SQL);
      expect(job2Quarantine.rows).toEqual([]);

      // Simula passagem de 31 dias na quarentena apenas para testar Job 2 + cascatas
      await c.query('ALTER TABLE simulations DISABLE TRIGGER trg_simulations_immutability');
      await c.query(
        `UPDATE simulations SET deleted_at = NOW() - INTERVAL '31 days' WHERE id = $1`,
        [parentId]
      );
      await c.query('ALTER TABLE simulations ENABLE TRIGGER trg_simulations_immutability');

      const job2Ready = await c.query<{ id: number }>(SELECT_SOFT_DELETED_FOR_PURGE_SQL);
      expect(job2Ready.rows.map((r) => r.id)).toEqual([parentId]);

      // Purga física: cascading DELETE em simulation_results, SET NULL no filho, audit_logs preservado!
      await c.query('DELETE FROM simulations WHERE id = $1', [parentId]);

      const resAfter = await c.query('SELECT id FROM simulation_results WHERE simulation_id = $1', [
        parentId,
      ]);
      expect(resAfter.rows).toEqual([]);

      const childAfter = await c.query<{ parent_simulation_id: number | null }>(
        'SELECT parent_simulation_id FROM simulations WHERE id = $1',
        [childId]
      );
      expect(childAfter.rows[0].parent_simulation_id).toBeNull();

      const legacyAfter = await c.query('SELECT id FROM simulations WHERE id = $1', [legacyId]);
      expect(legacyAfter.rows).toHaveLength(1);

      const auditAfter = await c.query('SELECT id FROM audit_logs WHERE target_id = $1', [
        String(parentId),
      ]);
      expect(auditAfter.rows).toHaveLength(1);
    } finally {
      await c.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      c.release();
    }
  });

  it('6. aplica máquina de estados de simulations (transições válidas/inválidas, write-once na conclusão, updated_at e simulation_results apenas em completed)', async () => {
    const schema = 'mig_0004_lifecycle_test';
    const client = await pool.connect();
    let ids: Awaited<ReturnType<typeof seedBaseEntities>>;
    try {
      await setupPre0004Schema(client, schema);
      ids = await seedBaseEntities(client);
    } finally {
      client.release();
    }

    await runSimulationPersistenceMigration(pool, { searchPath: schema });

    const c = await pool.connect();
    try {
      await c.query(`SET search_path TO "${schema}"`);

      // Caminho feliz: planned -> queued -> running -> completed (com preenchimento write-once dos hashes/resumo)
      const simARes = await c.query<{ id: number; updated_at: Date }>(
        `INSERT INTO simulations (
           public_id, user_id, lottery_type_id, rule_version_id, simulation_kind, method,
           iterations_count, random_seed, parameters, normalized_parameters, reference_date_utc,
           cost_available, engine_execution_id, contract_version, engine_version, python_version,
           python_implementation, rng_algorithm, rng_generator_id, reproducibility_signature,
           reproducibility_level, status, execution_origin, duration_ms, executed_at_utc,
           retention_expires_at, created_at, updated_at
         ) VALUES (
           $1::uuid, $2, $3, $4, 'monte_carlo', 'monte_carlo',
           1000, '42', '{}'::jsonb, '{}'::jsonb, '2026-12-20T10:00:00Z',
           FALSE, 'life-exec-a', '5.3.1', '1.1.0', '3.11.2',
           'CPython', 'MT19937', 'python-random-mt19937', $5,
           'exact', 'planned', 'receipt', 0, '2026-12-20T10:00:00Z',
           '2027-12-20T10:00:00Z', '2026-12-20T10:00:00Z', '2026-12-20T10:00:00Z'
         ) RETURNING id, updated_at`,
        [crypto.randomUUID(), ids.user1Id, ids.megaId, ids.ruleMegaId, HEX_A]
      );
      const simA = simARes.rows[0].id;
      const initialUpdatedAt = simARes.rows[0].updated_at;

      // Bloqueia inserção de simulation_results enquanto status = 'planned'
      await expect(
        c.query(
          `INSERT INTO simulation_results (simulation_id, result_payload, result_payload_sha256, result_payload_bytes, canonicalization_version)
           VALUES ($1, '{"ok":true}'::jsonb, $2, 11, 'rfc8785-jcs-v1')`,
          [simA, HEX_A]
        )
      ).rejects.toThrow(/Somente status=completed/);

      // Bloqueia saltos inválidos a partir de planned (planned -> running, planned -> completed, planned -> failed)
      for (const badStatus of ['running', 'completed', 'failed']) {
        await expect(
          c.query(
            `UPDATE simulations SET status = $2, updated_at = NOW() WHERE id = $1`,
            [simA, badStatus]
          )
        ).rejects.toThrow(/Transição de status inválida/);
      }

      // Bloqueia retrocesso de updated_at
      await expect(
        c.query(
          `UPDATE simulations SET title = 'Retrocesso', updated_at = '2020-01-01T00:00:00Z' WHERE id = $1`,
          [simA]
        )
      ).rejects.toThrow(/updated_at não pode retroceder/);

      // planned -> queued (avança updated_at automaticamente mesmo sem especificar updated_at)
      const qRes = await c.query<{ status: string; updated_at: Date }>(
        `UPDATE simulations SET status = 'queued' WHERE id = $1 RETURNING status, updated_at`,
        [simA]
      );
      expect(qRes.rows[0].status).toBe('queued');
      expect(qRes.rows[0].updated_at.getTime()).toBeGreaterThanOrEqual(initialUpdatedAt.getTime());

      // Bloqueia inserção de simulation_results em queued
      await expect(
        c.query(
          `INSERT INTO simulation_results (simulation_id, result_payload, result_payload_sha256, result_payload_bytes, canonicalization_version)
           VALUES ($1, '{"ok":true}'::jsonb, $2, 11, 'rfc8785-jcs-v1')`,
          [simA, HEX_A]
        )
      ).rejects.toThrow(/Somente status=completed/);

      // Bloqueia queued -> planned e queued -> completed
      for (const badStatus of ['planned', 'completed']) {
        await expect(
          c.query(`UPDATE simulations SET status = $2 WHERE id = $1`, [simA, badStatus])
        ).rejects.toThrow(/Transição de status inválida/);
      }

      // queued -> running
      const rRes = await c.query<{ status: string }>(
        `UPDATE simulations SET status = 'running' WHERE id = $1 RETURNING status`,
        [simA]
      );
      expect(rRes.rows[0].status).toBe('running');

      // Bloqueia inserção de simulation_results em running
      await expect(
        c.query(
          `INSERT INTO simulation_results (simulation_id, result_payload, result_payload_sha256, result_payload_bytes, canonicalization_version)
           VALUES ($1, '{"ok":true}'::jsonb, $2, 11, 'rfc8785-jcs-v1')`,
          [simA, HEX_A]
        )
      ).rejects.toThrow(/Somente status=completed/);

      // Bloqueia running -> planned e running -> queued
      for (const badStatus of ['planned', 'queued']) {
        await expect(
          c.query(`UPDATE simulations SET status = $2 WHERE id = $1`, [simA, badStatus])
        ).rejects.toThrow(/Transição de status inválida/);
      }

      // Bloqueia preencher hash fora de running -> completed (ex.: permanecendo em running)
      await expect(
        c.query(
          `UPDATE simulations SET deterministic_result_sha256 = $2 WHERE id = $1`,
          [simA, HEX_B]
        )
      ).rejects.toThrow(/preenchimento único permitido apenas em running -> completed/);

      // running -> completed (preenchendo deterministic_result_sha256, deterministic_hash_version e summary_results uma única vez)
      const doneRes = await c.query<{ status: string; deterministic_result_sha256: string }>(
        `UPDATE simulations
         SET status = 'completed',
             deterministic_result_sha256 = $2,
             deterministic_hash_version = 'lotus-det-result-v1',
             summary_results = '{"hits":0}'::jsonb,
             updated_at = NOW()
         WHERE id = $1
         RETURNING status, deterministic_result_sha256`,
        [simA, HEX_B]
      );
      expect(doneRes.rows[0].status).toBe('completed');
      expect(doneRes.rows[0].deterministic_result_sha256).toBe(HEX_B);

      // Bloqueia sobrescrita posterior do hash e de parâmetros matemáticos após conclusão
      await expect(
        c.query(`UPDATE simulations SET deterministic_result_sha256 = $2 WHERE id = $1`, [simA, HEX_A])
      ).rejects.toThrow(/imutáveis/);
      await expect(
        c.query(`UPDATE simulations SET random_seed = '99999' WHERE id = $1`, [simA])
      ).rejects.toThrow(/Colunas imutáveis/);

      // completed é terminal: rejeita completed -> planned | queued | running | failed
      for (const badStatus of ['planned', 'queued', 'running', 'failed']) {
        await expect(
          c.query(`UPDATE simulations SET status = $2 WHERE id = $1`, [simA, badStatus])
        ).rejects.toThrow(/Transição de status inválida/);
      }

      // Inserção válida de simulation_results agora que status = 'completed'
      await c.query(
        `INSERT INTO simulation_results (simulation_id, result_payload, result_payload_sha256, result_payload_bytes, canonicalization_version)
         VALUES ($1, '{"final":true}'::jsonb, $2, 14, 'rfc8785-jcs-v1')`,
        [simA, HEX_A]
      );

      // Caminho de falha via running -> failed (terminal)
      const simBRes = await c.query<{ id: number }>(
        `INSERT INTO simulations (
           public_id, user_id, lottery_type_id, rule_version_id, simulation_kind, method,
           iterations_count, random_seed, parameters, normalized_parameters, reference_date_utc,
           cost_available, engine_execution_id, contract_version, engine_version, python_version,
           python_implementation, rng_algorithm, rng_generator_id, reproducibility_signature,
           reproducibility_level, status, execution_origin, duration_ms, executed_at_utc,
           retention_expires_at
         ) VALUES (
           $1::uuid, $2, $3, $4, 'monte_carlo', 'monte_carlo',
           500, '7', '{}'::jsonb, '{}'::jsonb, '2026-12-20T10:00:00Z',
           FALSE, 'life-exec-b', '5.3.1', '1.1.0', '3.11.2',
           'CPython', 'MT19937', 'python-random-mt19937', $5,
           'exact', 'queued', 'receipt', 0, '2026-12-20T10:00:00Z',
           '2027-12-20T10:00:00Z'
         ) RETURNING id`,
        [crypto.randomUUID(), ids.user1Id, ids.megaId, ids.ruleMegaId, HEX_A]
      );
      const simB = simBRes.rows[0].id;
      await c.query(`UPDATE simulations SET status = 'running' WHERE id = $1`, [simB]);
      await c.query(`UPDATE simulations SET status = 'failed' WHERE id = $1`, [simB]);

      // failed é terminal: rejeita failed -> planned | queued | running | completed
      for (const badStatus of ['planned', 'queued', 'running', 'completed']) {
        await expect(
          c.query(`UPDATE simulations SET status = $2 WHERE id = $1`, [simB, badStatus])
        ).rejects.toThrow(/Transição de status inválida/);
      }

      // Bloqueia inserção de simulation_results em failed
      await expect(
        c.query(
          `INSERT INTO simulation_results (simulation_id, result_payload, result_payload_sha256, result_payload_bytes, canonicalization_version)
           VALUES ($1, '{"ok":false}'::jsonb, $2, 12, 'rfc8785-jcs-v1')`,
          [simB, HEX_A]
        )
      ).rejects.toThrow(/Somente status=completed/);

      // Caminho de falha direta via queued -> failed + exclusão lógica inválida/válida + restauração bloqueada
      const simCRes = await c.query<{ id: number }>(
        `INSERT INTO simulations (
           public_id, user_id, lottery_type_id, rule_version_id, simulation_kind, method,
           iterations_count, random_seed, parameters, normalized_parameters, reference_date_utc,
           cost_available, engine_execution_id, contract_version, engine_version, python_version,
           python_implementation, rng_algorithm, rng_generator_id, reproducibility_signature,
           reproducibility_level, status, execution_origin, duration_ms, executed_at_utc,
           retention_expires_at
         ) VALUES (
           $1::uuid, $2, $3, $4, 'monte_carlo', 'monte_carlo',
           500, '9', '{}'::jsonb, '{}'::jsonb, '2026-12-20T10:00:00Z',
           FALSE, 'life-exec-c', '5.3.1', '1.1.0', '3.11.2',
           'CPython', 'MT19937', 'python-random-mt19937', $5,
           'exact', 'queued', 'receipt', 0, '2026-12-20T10:00:00Z',
           '2027-12-20T10:00:00Z'
         ) RETURNING id`,
        [crypto.randomUUID(), ids.user1Id, ids.megaId, ids.ruleMegaId, HEX_A]
      );
      const simC = simCRes.rows[0].id;
      await c.query(`UPDATE simulations SET status = 'failed' WHERE id = $1`, [simC]);

      // Exclusão lógica sem deleted_at deve falhar
      await expect(
        c.query(`UPDATE simulations SET status = 'deleted', deleted_at = NULL WHERE id = $1`, [simC])
      ).rejects.toThrow(/chk_simulations_deleted_state_consistency/);

      // Exclusão lógica válida
      await c.query(
        `UPDATE simulations SET status = 'deleted', deleted_at = NOW(), updated_at = NOW() WHERE id = $1`,
        [simC]
      );

      // Restauração de simulação excluída deve falhar
      await expect(
        c.query(`UPDATE simulations SET status = 'failed', deleted_at = NULL WHERE id = $1`, [simC])
      ).rejects.toThrow(/já excluída logicamente/);

      // Inserção de resultado em simulação excluída deve falhar
      await expect(
        c.query(
          `INSERT INTO simulation_results (simulation_id, result_payload, result_payload_sha256, result_payload_bytes, canonicalization_version)
           VALUES ($1, '{"ok":false}'::jsonb, $2, 12, 'rfc8785-jcs-v1')`,
          [simC, HEX_A]
        )
      ).rejects.toThrow(/excluída logicamente/);
    } finally {
      await c.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      c.release();
    }
  });
});

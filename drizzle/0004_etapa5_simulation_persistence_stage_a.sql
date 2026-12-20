-- LOTUS AI — Etapa 5.4 — Fase 2
-- Migração 0004 — ETAPA A: Preparação Expansiva do Schema (nullable-first)
--
-- ATENÇÃO:
-- - NÃO executa backfill (responsabilidade da Etapa B em Node.js com crypto.randomUUID()).
-- - NÃO aplica NOT NULL / UNIQUE prematuros em `public_id` nem nos demais campos de backfill.
-- - NÃO aplica NOT NULL global nos 20 campos que permanecem nullable para registros legados.
-- - NÃO cria `simulations.rule_version_number` (obtido via JOIN com lottery_rule_versions.version_number).
-- - 100% idempotente e compatível com bancos vazios ou contendo registros legados.

-- 1. Tabela de checkpoints do runner de migrações (permite identificar a última etapa concluída e retomar)
CREATE TABLE IF NOT EXISTS schema_migration_checkpoints (
  migration_key TEXT NOT NULL,
  stage TEXT NOT NULL,
  status TEXT NOT NULL,
  details JSONB,
  error_message TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (migration_key, stage),
  CONSTRAINT chk_migration_checkpoint_stage CHECK (stage IN ('A', 'B', 'C')),
  CONSTRAINT chk_migration_checkpoint_status CHECK (status IN ('in_progress', 'completed', 'failed'))
);

-- 2. Índices únicos compostos para suportar FKs compostas por modalidade (rule_version_id / tariff_version_id + lottery_type_id)
CREATE UNIQUE INDEX IF NOT EXISTS uq_lottery_rule_id_type
  ON lottery_rule_versions(id, lottery_type_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_lottery_tariff_id_type
  ON lottery_tariff_versions(id, lottery_type_id);

-- 3. Evolução expansiva (nullable-first) da tabela `simulations` — 40 colunas canônicas no total
ALTER TABLE simulations
  ADD COLUMN IF NOT EXISTS public_id UUID,
  ADD COLUMN IF NOT EXISTS rule_version_id INTEGER,
  ADD COLUMN IF NOT EXISTS tariff_version_id INTEGER,
  ADD COLUMN IF NOT EXISTS parent_simulation_id INTEGER,
  ADD COLUMN IF NOT EXISTS simulation_kind TEXT,
  ADD COLUMN IF NOT EXISTS title TEXT,
  ADD COLUMN IF NOT EXISTS notes TEXT,
  ADD COLUMN IF NOT EXISTS derived_seeds JSONB,
  ADD COLUMN IF NOT EXISTS normalized_parameters JSONB,
  ADD COLUMN IF NOT EXISTS reference_date_utc TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cost_available BOOLEAN,
  ADD COLUMN IF NOT EXISTS tariff_snapshot JSONB,
  ADD COLUMN IF NOT EXISTS engine_execution_id TEXT,
  ADD COLUMN IF NOT EXISTS contract_version TEXT,
  ADD COLUMN IF NOT EXISTS engine_version TEXT,
  ADD COLUMN IF NOT EXISTS scenario_lab_version TEXT,
  ADD COLUMN IF NOT EXISTS python_version TEXT,
  ADD COLUMN IF NOT EXISTS python_implementation TEXT,
  ADD COLUMN IF NOT EXISTS rng_algorithm TEXT,
  ADD COLUMN IF NOT EXISTS rng_generator_id TEXT,
  ADD COLUMN IF NOT EXISTS reproducibility_signature TEXT,
  ADD COLUMN IF NOT EXISTS reproducibility_level TEXT,
  ADD COLUMN IF NOT EXISTS deterministic_result_sha256 TEXT,
  ADD COLUMN IF NOT EXISTS deterministic_hash_version TEXT,
  ADD COLUMN IF NOT EXISTS execution_origin TEXT,
  ADD COLUMN IF NOT EXISTS duration_ms INTEGER,
  ADD COLUMN IF NOT EXISTS executed_at_utc TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS retention_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;

-- 4. Criação da tabela `simulation_results` (relacionamento 1:1 com `simulations`, ON DELETE CASCADE)
--    Tabela nova sem registros legados: todas as 7 colunas são NOT NULL.
CREATE TABLE IF NOT EXISTS simulation_results (
  id SERIAL PRIMARY KEY,
  simulation_id INTEGER NOT NULL UNIQUE REFERENCES simulations(id) ON DELETE CASCADE,
  result_payload JSONB NOT NULL,
  result_payload_sha256 TEXT NOT NULL,
  result_payload_bytes INTEGER NOT NULL,
  canonicalization_version TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

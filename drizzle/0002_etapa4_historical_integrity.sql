-- Migração Etapa 4 (Correções de Integridade Histórica):
-- 1. Separação entre regras estruturais de sorteio e regras comerciais/tarifárias (`lottery_tariff_versions`).
-- 2. Detalhamento explícito de estados elegíveis vs excluídos em `dataset_versions`.
-- Referência Drizzle: src/db/schema.ts

ALTER TABLE lottery_rule_versions
  ADD COLUMN IF NOT EXISTS rule_scope TEXT NOT NULL DEFAULT 'structural_and_tariff';

CREATE TABLE IF NOT EXISTS lottery_tariff_versions (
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
  CONSTRAINT chk_tariff_version_positive CHECK (version_number >= 1),
  CONSTRAINT chk_tariff_price_non_negative CHECK (simple_bet_price_cents IS NULL OR simple_bet_price_cents >= 0),
  CONSTRAINT chk_tariff_validity_range CHECK (valid_to IS NULL OR valid_to > valid_from)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_lottery_tariff_version ON lottery_tariff_versions(lottery_type_id, version_number);
CREATE INDEX IF NOT EXISTS idx_tariff_versions_validity ON lottery_tariff_versions(lottery_type_id, valid_from, valid_to);

ALTER TABLE dataset_versions
  ADD COLUMN IF NOT EXISTS total_stored_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS valid_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS warning_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rectified_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS divergent_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pending_validation_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rejected_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS gaps_count INTEGER NOT NULL DEFAULT 0;

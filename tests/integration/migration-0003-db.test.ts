import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hasDatabaseCredentials, createPool } from '../../src/db/index.ts';

describe('Integração PostgreSQL — Migração 0003 (Preservação Tarifária, Banco Vazio e Fontes)', () => {
  const pool = createPool();
  const migration0003Sql = fs.readFileSync(
    path.resolve('drizzle/0003_etapa4_structural_tariff_separation.sql'),
    'utf8'
  );

  beforeAll(async () => {
    if (!hasDatabaseCredentials()) {
      throw new Error(
        'Credenciais PostgreSQL ausentes para testar a migração 0003.'
      );
    }
  });

  afterAll(async () => {
    // Sessões pg_temp são descartadas automaticamente por conexão
  });

  it('executa migração 0003 em banco vazio de forma idempotente sem inventar registros', async () => {
    const client = await pool.connect();
    try {
      await client.query('SET search_path TO pg_temp');

      // Schema base pré-0003 (vazio) isolado em pg_temp
      await client.query(`
        CREATE TEMP TABLE lottery_types (
          id SERIAL PRIMARY KEY,
          name TEXT NOT NULL,
          code TEXT NOT NULL UNIQUE,
          description TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'awaiting_rules',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TEMP TABLE lottery_rule_versions (
          id SERIAL PRIMARY KEY,
          lottery_type_id INTEGER NOT NULL REFERENCES lottery_types(id) ON DELETE CASCADE,
          version_number INTEGER NOT NULL,
          min_numbers_to_choose INTEGER,
          max_numbers_to_choose INTEGER,
          number_universe_min INTEGER,
          number_universe_max INTEGER,
          drawn_numbers_count INTEGER,
          math_model_type TEXT NOT NULL DEFAULT 'hypergeometric_single_group',
          rule_scope TEXT NOT NULL DEFAULT 'structural_and_tariff',
          simple_bet_price_cents INTEGER,
          price_updated_at TIMESTAMPTZ,
          price_source TEXT,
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
          CONSTRAINT chk_rule_price_non_negative CHECK (simple_bet_price_cents IS NULL OR simple_bet_price_cents >= 0)
        );
        CREATE TEMP TABLE lottery_tariff_versions (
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
        CREATE UNIQUE INDEX uq_lottery_tariff_version ON lottery_tariff_versions(lottery_type_id, version_number);
        CREATE TEMP TABLE data_sources (
          id SERIAL PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          source_type TEXT NOT NULL,
          endpoint_url TEXT NOT NULL,
          adapter_key TEXT NOT NULL DEFAULT 'manual',
          adapter_version TEXT NOT NULL DEFAULT '1.0.0',
          documentation_note TEXT,
          last_checked_at TIMESTAMPTZ,
          validation_status TEXT NOT NULL DEFAULT 'unverified',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      // Primeira e segunda execuções (idempotência)
      await client.query(migration0003Sql);
      await client.query(migration0003Sql);

      const colsRes = await client.query<{ column_name: string }>(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = 'lottery_rule_versions'`
      );
      const colNames = colsRes.rows.map((r: { column_name: string }) => r.column_name);
      expect(colNames).not.toContain('rule_scope');
      expect(colNames).not.toContain('simple_bet_price_cents');
      expect(colNames).not.toContain('price_updated_at');
      expect(colNames).not.toContain('price_source');

      const tariffsCount = await client.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM lottery_tariff_versions'
      );
      expect(Number(tariffsCount.rows[0].count)).toBe(0);
    } finally {
      await client.query('DISCARD TEMP').catch(() => undefined);
      await client.query('SET search_path TO public').catch(() => undefined);
      client.release();
    }
  });

  it('preserva registros tarifários antigos em lottery_tariff_versions sem duplicar e reclassifica fontes sem contaminar terceiras', async () => {
    const client = await pool.connect();
    try {
      await client.query('SET search_path TO pg_temp');

      await client.query(`
        CREATE TEMP TABLE lottery_types (
          id SERIAL PRIMARY KEY,
          name TEXT NOT NULL,
          code TEXT NOT NULL UNIQUE,
          description TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TEMP TABLE lottery_rule_versions (
          id SERIAL PRIMARY KEY,
          lottery_type_id INTEGER NOT NULL REFERENCES lottery_types(id) ON DELETE CASCADE,
          version_number INTEGER NOT NULL,
          min_numbers_to_choose INTEGER,
          max_numbers_to_choose INTEGER,
          number_universe_min INTEGER,
          number_universe_max INTEGER,
          drawn_numbers_count INTEGER,
          math_model_type TEXT NOT NULL DEFAULT 'hypergeometric_single_group',
          rule_scope TEXT NOT NULL DEFAULT 'structural_and_tariff',
          simple_bet_price_cents INTEGER,
          price_updated_at TIMESTAMPTZ,
          price_source TEXT,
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
          CONSTRAINT chk_rule_price_non_negative CHECK (simple_bet_price_cents IS NULL OR simple_bet_price_cents >= 0)
        );
        CREATE TEMP TABLE lottery_tariff_versions (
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
        CREATE UNIQUE INDEX uq_lottery_tariff_version ON lottery_tariff_versions(lottery_type_id, version_number);
        CREATE TEMP TABLE data_sources (
          id SERIAL PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          source_type TEXT NOT NULL,
          endpoint_url TEXT NOT NULL,
          adapter_key TEXT NOT NULL DEFAULT 'manual',
          adapter_version TEXT NOT NULL DEFAULT '1.0.0',
          documentation_note TEXT,
          last_checked_at TIMESTAMPTZ,
          validation_status TEXT NOT NULL DEFAULT 'unverified',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      await client.query(`
        INSERT INTO lottery_types (id, name, code, description, status) VALUES
          (1, 'Mega-Sena', 'mega-sena', 'Desc Mega', 'active'),
          (2, 'Lotofácil', 'lotofacil', 'Desc Loto', 'active');

        -- Regras legadas mistas (sem preço, com preço verificado, duplicada já existente, e não verificada)
        INSERT INTO lottery_rule_versions (
          lottery_type_id, version_number, min_numbers_to_choose, max_numbers_to_choose,
          number_universe_min, number_universe_max, drawn_numbers_count,
          rule_scope, simple_bet_price_cents, price_updated_at, price_source,
          valid_from, valid_to, official_source, is_verified, is_locked
        ) VALUES
          (1, 1, 6, 15, 1, 60, 6, 'structural', NULL, NULL, NULL,
           '1996-03-11T00:00:00Z', '2022-11-01T00:00:00Z', 'Portaria 1996', TRUE, TRUE),
          (1, 2, 6, 20, 1, 60, 6, 'structural_and_tariff', 500, '2023-04-30T00:00:00Z', 'https://loterias.caixa.gov.br/portaria-2023',
           '2023-04-30T00:00:00Z', '2025-07-10T00:00:00Z', 'Portaria 2023', TRUE, TRUE),
          (1, 3, 6, 20, 1, 60, 6, 'structural_and_tariff', 600, '2025-07-10T00:00:00Z', 'Portaria CAIXA 2025',
           '2025-07-10T00:00:00Z', NULL, 'Portaria CAIXA 2025', TRUE, FALSE),
          (2, 1, 15, 20, 1, 25, 15, 'structural_and_tariff', 250, NULL, NULL,
           '2020-08-10T00:00:00Z', '2023-04-30T00:00:00Z', 'Regulamento Lotofácil 2020', FALSE, TRUE);

        -- Já existe previamente a tarifa de 600 centavos na tabela separada -> não pode duplicar!
        INSERT INTO lottery_tariff_versions (
          lottery_type_id, version_number, simple_bet_price_cents, valid_from, valid_to, official_source, is_verified
        ) VALUES
          (1, 1, 600, '2025-07-10T00:00:00Z', NULL, 'Portaria CAIXA 2025', TRUE);

        INSERT INTO data_sources (name, source_type, endpoint_url, adapter_key, validation_status) VALUES
          ('Loterias Caixa — Portal Oficial', 'official_portal', 'https://loterias.caixa.gov.br', 'caixa_portal', 'valid'),
          ('CAIXA Loterias — API Portal (Adaptador Isolado)', 'official_api', 'https://servicebus2.caixa.gov.br/portaldeloterias/api', 'caixa_portal_api', 'valid'),
          ('Importação Administrativa CSV/XLSX', 'file_import', 'local://admin/ingestion/import', 'tabular_file_import', 'valid'),
          ('API Oficial Loterias Caixa (A Validar Etapa 2)', 'official_api', 'https://servicebus2.caixa.gov.br/portaldeloterias/api', 'manual', 'unverified'),
          ('Fonte Externa Homologada', 'manual_verified', 'https://exemplo.org/boletim', 'external_bulletin', 'valid');
      `);

      // Executa migração 0003 duas vezes (testa transferência e idempotência)
      await client.query(migration0003Sql);
      await client.query(migration0003Sql);

      // 1. Colunas tarifárias removidas de lottery_rule_versions
      const colsRes = await client.query<{ column_name: string }>(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = 'lottery_rule_versions'`
      );
      const colNames = colsRes.rows.map((r: { column_name: string }) => r.column_name);
      expect(colNames).not.toContain('simple_bet_price_cents');
      expect(colNames).not.toContain('price_updated_at');
      expect(colNames).not.toContain('price_source');
      expect(colNames).not.toContain('rule_scope');

      // 2. Preservação dos preços, validades, origem documental e is_verified sem duplicação e sem invenção
      const megaTariffs = await client.query<{
        lottery_type_id: number;
        version_number: number;
        simple_bet_price_cents: number | null;
        valid_from: Date;
        valid_to: Date | null;
        official_source: string;
        source_url: string | null;
        is_verified: boolean;
      }>(
        `SELECT lottery_type_id, version_number, simple_bet_price_cents, valid_from, valid_to, official_source, source_url, is_verified
         FROM lottery_tariff_versions
         ORDER BY lottery_type_id, valid_from`
      );

      type TariffRow = {
        lottery_type_id: number;
        version_number: number;
        simple_bet_price_cents: number | null;
        valid_from: Date;
        valid_to: Date | null;
        official_source: string;
        source_url: string | null;
        is_verified: boolean;
      };
      const tariffRows = megaTariffs.rows as TariffRow[];

      // Mega-Sena: apenas 500 (migrada) e 600 (já existente, sem duplicar). Regra de 1996 com NULL não cria tarifa falsa.
      // Lotofácil: 250 (migrada preservando is_verified=false e official_source='Regulamento Lotofácil 2020').
      expect(tariffRows.length).toBe(3);

      const t500 = tariffRows.find(
        (r) => r.lottery_type_id === 1 && r.simple_bet_price_cents === 500
      );
      expect(t500).toBeDefined();
      expect(t500!.valid_from.toISOString()).toBe('2023-04-30T00:00:00.000Z');
      expect(t500!.valid_to?.toISOString()).toBe('2025-07-10T00:00:00.000Z');
      expect(t500!.official_source).toBe('https://loterias.caixa.gov.br/portaria-2023');
      expect(t500!.source_url).toBe('https://loterias.caixa.gov.br/portaria-2023');
      expect(t500!.is_verified).toBe(true);

      const t600Rows = tariffRows.filter(
        (r) => r.lottery_type_id === 1 && r.simple_bet_price_cents === 600
      );
      expect(t600Rows.length).toBe(1);

      const t250 = tariffRows.find(
        (r) => r.lottery_type_id === 2 && r.simple_bet_price_cents === 250
      );
      expect(t250).toBeDefined();
      expect(t250!.valid_from.toISOString()).toBe('2020-08-10T00:00:00.000Z');
      expect(t250!.valid_to?.toISOString()).toBe('2023-04-30T00:00:00.000Z');
      expect(t250!.official_source).toBe('Regulamento Lotofácil 2020');
      expect(t250!.is_verified).toBe(false);

      // 3. Classificação de data_sources sem contaminar fontes externas/manuais
      const sourcesRes = await client.query<{
        adapter_key: string;
        source_type: string;
      }>('SELECT adapter_key, source_type FROM data_sources ORDER BY id');
      const byAdapter = new Map(
        (sourcesRes.rows as Array<{ adapter_key: string; source_type: string }>).map((r) => [
          r.adapter_key,
          r.source_type,
        ])
      );

      expect(byAdapter.get('caixa_portal')).toBe('official_portal');
      expect(byAdapter.get('caixa_portal_api')).toBe('official_portal_endpoint');
      expect(byAdapter.get('tabular_file_import')).toBe('file_import');
      expect(byAdapter.get('manual')).toBe('legacy_unverified');
      expect(byAdapter.get('external_bulletin')).toBe('manual_verified');
    } finally {
      await client.query('DISCARD TEMP').catch(() => undefined);
      await client.query('SET search_path TO public').catch(() => undefined);
      client.release();
    }
  });
});

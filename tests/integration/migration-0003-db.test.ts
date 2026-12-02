import fs from 'node:fs';
import path from 'node:path';
import type { PoolClient } from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';
import { createPool, hasDatabaseCredentials } from '../../src/db/index.ts';

async function preparePre0003TempSchema(client: PoolClient) {
  await client.query('DISCARD TEMP').catch(() => undefined);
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
}

interface TariffRow {
  id: number;
  lottery_type_id: number;
  version_number: number;
  simple_bet_price_cents: number | null;
  valid_from: Date;
  valid_to: Date | null;
  official_source: string;
  source_url: string | null;
  is_verified: boolean;
  notes: string | null;
}

describe('Integração PostgreSQL — Migração 0003 (Preservação Documental, Reconciliação e Fontes)', () => {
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

  it('1. executa migração em banco vazio de forma idempotente sem inventar tarifas', async () => {
    const client = await pool.connect();
    try {
      await preparePre0003TempSchema(client);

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

  it('2-6. preserva tarifas antigas, nome original em official_source, URL em source_url, price_source descritivo/price_updated_at em notes, is_verified e idempotência', async () => {
    const client = await pool.connect();
    try {
      await preparePre0003TempSchema(client);

      await client.query(`
        INSERT INTO lottery_types (id, name, code, description, status) VALUES
          (1, 'Mega-Sena', 'mega-sena', 'Desc Mega', 'active'),
          (2, 'Lotofácil', 'lotofacil', 'Desc Loto', 'active');

        INSERT INTO lottery_rule_versions (
          lottery_type_id, version_number, min_numbers_to_choose, max_numbers_to_choose,
          number_universe_min, number_universe_max, drawn_numbers_count,
          rule_scope, simple_bet_price_cents, price_updated_at, price_source,
          valid_from, valid_to, official_source, is_verified, is_locked
        ) VALUES
          -- Regra sem preço: não deve inventar tarifa
          (1, 1, 6, 15, 1, 60, 6, 'structural', NULL, NULL, NULL,
           '1996-03-11T00:00:00Z', '2022-11-01T00:00:00Z', 'Portaria 1996', TRUE, TRUE),
          -- Regra verificada com price_source sendo URL: official_source preserva 'Portaria 2023' e URL vai para source_url
          (1, 2, 6, 20, 1, 60, 6, 'structural_and_tariff', 500, '2023-04-30T15:00:00Z', 'https://loterias.caixa.gov.br/portaria-2023',
           '2023-04-30T00:00:00Z', '2025-07-10T00:00:00Z', 'Portaria 2023', TRUE, TRUE),
          -- Regra NÃO verificada com price_source descritivo: mantém official_source original, coloca price_source/price_updated_at em notes e preserva is_verified=false
          (2, 1, 15, 20, 1, 25, 15, 'structural_and_tariff', 250, '2020-08-10T12:30:00Z', 'Portaria SECAP/ME nº 8.061/2019 — Anexo II',
           '2020-08-10T00:00:00Z', '2023-04-30T00:00:00Z', 'Regulamento Lotofácil 2020', FALSE, TRUE);
      `);

      // Primeira e segunda execuções idempotentes
      await client.query(migration0003Sql);
      const snapshotAfterFirst = await client.query<TariffRow>(
        'SELECT * FROM lottery_tariff_versions ORDER BY lottery_type_id, valid_from'
      );
      await client.query(migration0003Sql);
      const snapshotAfterSecond = await client.query<TariffRow>(
        'SELECT * FROM lottery_tariff_versions ORDER BY lottery_type_id, valid_from'
      );

      expect(snapshotAfterFirst.rows).toEqual(snapshotAfterSecond.rows);
      expect(snapshotAfterSecond.rows.length).toBe(2);

      const t500 = (snapshotAfterSecond.rows as TariffRow[]).find(
        (r) => r.lottery_type_id === 1 && r.simple_bet_price_cents === 500
      );
      expect(t500).toBeDefined();
      expect(t500!.official_source).toBe('Portaria 2023');
      expect(t500!.source_url).toBe('https://loterias.caixa.gov.br/portaria-2023');
      expect(t500!.is_verified).toBe(true);
      expect(t500!.notes).toContain('price_updated_at=2023-04-30T15:00:00Z');
      expect(t500!.valid_from.toISOString()).toBe('2023-04-30T00:00:00.000Z');
      expect(t500!.valid_to?.toISOString()).toBe('2025-07-10T00:00:00.000Z');

      const t250 = (snapshotAfterSecond.rows as TariffRow[]).find(
        (r) => r.lottery_type_id === 2 && r.simple_bet_price_cents === 250
      );
      expect(t250).toBeDefined();
      expect(t250!.official_source).toBe('Regulamento Lotofácil 2020');
      expect(t250!.source_url).toBeNull();
      expect(t250!.is_verified).toBe(false);
      expect(t250!.notes).toContain('price_source=Portaria SECAP/ME nº 8.061/2019 — Anexo II');
      expect(t250!.notes).toContain('price_updated_at=2020-08-10T12:30:00Z');
    } finally {
      await client.query('DISCARD TEMP').catch(() => undefined);
      await client.query('SET search_path TO public').catch(() => undefined);
      client.release();
    }
  });

  it('7-8. trata tarifas equivalentes já existentes (verificadas e não verificadas) sem duplicar, sem degradar fonte confiável e sem auto-verificar', async () => {
    const client = await pool.connect();
    try {
      await preparePre0003TempSchema(client);

      await client.query(`
        INSERT INTO lottery_types (id, name, code, description, status) VALUES
          (1, 'Mega-Sena', 'mega-sena', 'Desc Mega', 'active'),
          (2, 'Lotofácil', 'lotofacil', 'Desc Loto', 'active');

        -- Tarifas já existentes em lottery_tariff_versions:
        -- 6a: Verificada e mais completa (Mega-Sena 600), sem source_url ainda
        -- 6b: Verificada (Mega-Sena 450), com fonte confiável que NÃO pode ser sobrescrita por legado não verificado
        -- 7: Verificada porém com documentação incompleta ('CAIXA', sem source_url) -> deve receber metadados confiáveis do legado (Mega-Sena 350 histórico)
        -- 8a: Não verificada com nome curto (Lotofácil 300), recebendo legado verificado com nome mais completo -> mantém is_verified=false!
        -- 8b: Não verificada (Lotofácil 250), recebendo legado também não verificado
        INSERT INTO lottery_tariff_versions (
          lottery_type_id, version_number, simple_bet_price_cents, valid_from, valid_to, official_source, source_url, is_verified, notes
        ) VALUES
          (1, 1, 600, '2025-07-10T00:00:00Z', NULL, 'Portaria CAIXA nº 120/2025 — Diário Oficial da União', NULL, TRUE, 'Cadastro tarifário original'),
          (1, 2, 450, '2019-11-10T00:00:00Z', '2023-04-30T00:00:00Z', 'Portaria SECAP/ME nº 8.061/2019', 'https://loterias.caixa.gov.br/portaria-2019', TRUE, 'Fonte oficial auditada'),
          (1, 3, 350, '2015-05-24T00:00:00Z', '2019-11-10T00:00:00Z', 'CAIXA', NULL, TRUE, NULL),
          (2, 1, 300, '2023-04-30T00:00:00Z', '2025-07-09T00:00:00Z', 'Resumo curto', NULL, FALSE, 'Rascunho tarifário'),
          (2, 2, 250, '2019-11-10T00:00:00Z', '2023-04-30T00:00:00Z', 'Anotação interna Lotofácil 2019', NULL, FALSE, NULL);

        INSERT INTO lottery_rule_versions (
          lottery_type_id, version_number, min_numbers_to_choose, max_numbers_to_choose,
          number_universe_min, number_universe_max, drawn_numbers_count,
          rule_scope, simple_bet_price_cents, price_updated_at, price_source,
          valid_from, valid_to, official_source, is_verified, is_locked
        ) VALUES
          -- 6a: legado verificado menos completo ('CAIXA 2025') mas com price_source URL e price_updated_at
          (1, 1, 6, 20, 1, 60, 6, 'structural_and_tariff', 600, '2025-07-10T08:00:00Z', 'https://loterias.caixa.gov.br/tarifa-2025',
           '2025-07-10T00:00:00Z', NULL, 'CAIXA 2025', TRUE, FALSE),
          -- 6b: legado NÃO verificado com texto longo que não pode sobrescrever fonte confiável
          (1, 2, 6, 15, 1, 60, 6, 'structural_and_tariff', 450, '2019-11-10T10:00:00Z', 'https://nao-confiavel.example/tarifa',
           '2019-11-10T00:00:00Z', '2023-04-30T00:00:00Z', 'Texto longo não auditado que não deve substituir a fonte verificada existente', FALSE, TRUE),
          -- 7: legado verificado com documentação completa enriquecendo tarifa verificada incompleta ('CAIXA')
          (1, 3, 6, 15, 1, 60, 6, 'structural_and_tariff', 350, '2015-05-24T09:00:00Z', 'https://loterias.caixa.gov.br/portaria-2015',
           '2015-05-24T00:00:00Z', '2019-11-10T00:00:00Z', 'Caixa Econômica Federal — Portaria SEAE/MF nº 26/2015', TRUE, TRUE),
          -- 8a: legado com descrição mais completa e is_verified=true encontrando tarifa existente com is_verified=false -> não auto-promove!
          (2, 1, 15, 20, 1, 25, 15, 'structural_and_tariff', 300, '2023-04-30T09:00:00Z', 'https://loterias.caixa.gov.br/lotofacil-2023',
           '2023-04-30T00:00:00Z', '2025-07-09T00:00:00Z', 'Caixa Econômica Federal — Comunicado Tarifário Lotofácil 2023', TRUE, TRUE),
          -- 8b: legado também não verificado com descrição mais longa e price_source descritivo
          (2, 2, 15, 18, 1, 25, 15, 'structural_and_tariff', 250, '2019-11-10T11:00:00Z', 'Boletim não homologado',
           '2019-11-10T00:00:00Z', '2023-04-30T00:00:00Z', 'Regulamento Lotofácil 2019 — Referência Preliminar', FALSE, TRUE);
      `);

      await client.query(migration0003Sql);
      const firstRun = await client.query<TariffRow>(
        'SELECT * FROM lottery_tariff_versions ORDER BY lottery_type_id, version_number'
      );
      await client.query(migration0003Sql);
      const secondRun = await client.query<TariffRow>(
        'SELECT * FROM lottery_tariff_versions ORDER BY lottery_type_id, version_number'
      );

      // Idempotência exata e zero duplicações
      expect(firstRun.rows).toEqual(secondRun.rows);
      expect(secondRun.rows.length).toBe(5);

      const rows = secondRun.rows as TariffRow[];

      // 6a: Mantém official_source mais completa, preenche source_url faltante, preserva is_verified=true e registra reconciliação
      const t600 = rows.find((r) => r.lottery_type_id === 1 && r.simple_bet_price_cents === 600)!;
      expect(t600.official_source).toBe('Portaria CAIXA nº 120/2025 — Diário Oficial da União');
      expect(t600.source_url).toBe('https://loterias.caixa.gov.br/tarifa-2025');
      expect(t600.is_verified).toBe(true);
      expect(t600.notes).toContain('Reconciliado com lottery_rule_versions');
      expect(t600.notes).toContain('price_updated_at=2025-07-10T08:00:00Z');

      // 6b: Não substitui fonte confiável verificada por registro legado não verificado
      const t450 = rows.find((r) => r.lottery_type_id === 1 && r.simple_bet_price_cents === 450)!;
      expect(t450.official_source).toBe('Portaria SECAP/ME nº 8.061/2019');
      expect(t450.source_url).toBe('https://loterias.caixa.gov.br/portaria-2019');
      expect(t450.is_verified).toBe(true);
      expect(t450.notes).toContain('is_verified_legado=false');

      // 7: Tarifa existente verificada com documentação incompleta recebe metadados confiáveis do legado
      const t350 = rows.find((r) => r.lottery_type_id === 1 && r.simple_bet_price_cents === 350)!;
      expect(t350.official_source).toBe('Caixa Econômica Federal — Portaria SEAE/MF nº 26/2015');
      expect(t350.source_url).toBe('https://loterias.caixa.gov.br/portaria-2015');
      expect(t350.is_verified).toBe(true);
      expect(t350.notes).toContain('official_source_anterior=CAIXA');
      expect(t350.notes).toContain('price_updated_at=2015-05-24T09:00:00Z');

      // 8a: Tarifa já existente não verificada NÃO se transforma em verificada automaticamente
      const t300 = rows.find((r) => r.lottery_type_id === 2 && r.simple_bet_price_cents === 300)!;
      expect(t300.is_verified).toBe(false);
      expect(t300.official_source).toBe('Caixa Econômica Federal — Comunicado Tarifário Lotofácil 2023');
      expect(t300.source_url).toBe('https://loterias.caixa.gov.br/lotofacil-2023');
      expect(t300.notes).toContain('official_source_anterior=Resumo curto');

      // 8b: Tarifa não verificada preserva is_verified=false, adota descrição documental mais completa e registra price_source nas notas
      const t250 = rows.find((r) => r.lottery_type_id === 2 && r.simple_bet_price_cents === 250)!;
      expect(t250.is_verified).toBe(false);
      expect(t250.official_source).toBe('Regulamento Lotofácil 2019 — Referência Preliminar');
      expect(t250.notes).toContain('price_source=Boletim não homologado');
    } finally {
      await client.query('DISCARD TEMP').catch(() => undefined);
      await client.query('SET search_path TO public').catch(() => undefined);
      client.release();
    }
  });

  it('9-10. preserva fonte externa legítima com source_type=official_api e reclassifica somente registros manuais legados', async () => {
    const client = await pool.connect();
    try {
      await preparePre0003TempSchema(client);

      await client.query(`
        INSERT INTO data_sources (name, source_type, endpoint_url, adapter_key, validation_status) VALUES
          ('Loterias Caixa — Portal Oficial', 'official_portal', 'https://loterias.caixa.gov.br', 'caixa_portal', 'valid'),
          ('CAIXA Loterias — API Portal (Adaptador Isolado)', 'official_api', 'https://servicebus2.caixa.gov.br/portaldeloterias/api', 'caixa_portal_api', 'valid'),
          ('Importação Administrativa CSV/XLSX', 'file_import', 'local://admin/ingestion/import', 'tabular_file_import', 'valid'),
          ('API Oficial Loterias Caixa (A Validar Etapa 2)', 'official_api', 'https://servicebus2.caixa.gov.br/portaldeloterias/api', 'manual', 'unverified'),
          ('Registro Manual Legado Endpoint', 'official_portal_endpoint', 'https://servicebus2.caixa.gov.br/portaldeloterias/api', 'manual', 'unverified'),
          ('Fonte Externa Oficial Parceira', 'official_api', 'https://api.parceiro-oficial.gov.br/v1/loterias', 'external_official_api', 'valid'),
          ('Boletim Externo Homologado', 'manual_verified', 'https://exemplo.org/boletim', 'external_bulletin', 'valid');
      `);

      await client.query(migration0003Sql);
      const afterFirst = await client.query<{ name: string; source_type: string }>(
        "SELECT name, source_type FROM data_sources WHERE adapter_key = 'caixa_portal_api'"
      );
      expect(afterFirst.rows[0]?.source_type).toBe('official_portal_endpoint');

      await client.query(migration0003Sql);

      const sourcesRes = await client.query<{
        name: string;
        adapter_key: string;
        source_type: string;
      }>('SELECT name, adapter_key, source_type FROM data_sources ORDER BY id');

      const byName = new Map(
        (sourcesRes.rows as Array<{ name: string; adapter_key: string; source_type: string }>).map(
          (r) => [r.name, r.source_type]
        )
      );

      expect(byName.get('Loterias Caixa — Portal Oficial')).toBe('official_portal');
      expect(byName.get('CAIXA Loterias — Endpoint JSON do Portal (Adaptador Isolado)')).toBe(
        'official_portal_endpoint'
      );
      expect(byName.get('Importação Administrativa CSV/XLSX')).toBe('file_import');

      // Apenas registros manuais legados (adapter_key = 'manual') são reclassificados para legacy_unverified
      expect(byName.get('API Oficial Loterias Caixa (A Validar Etapa 2)')).toBe('legacy_unverified');
      expect(byName.get('Registro Manual Legado Endpoint')).toBe('legacy_unverified');

      // Fonte externa legítima com source_type = 'official_api' e demais externas permanecem intactas
      expect(byName.get('Fonte Externa Oficial Parceira')).toBe('official_api');
      expect(byName.get('Boletim Externo Homologado')).toBe('manual_verified');
    } finally {
      await client.query('DISCARD TEMP').catch(() => undefined);
      await client.query('SET search_path TO public').catch(() => undefined);
      client.release();
    }
  });
});

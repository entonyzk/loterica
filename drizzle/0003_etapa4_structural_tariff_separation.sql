-- Migração Etapa 4 (Separação Estrutural/Tarifária com Preservação Obrigatória de Dados):
-- 1. Garante a existência de `lottery_tariff_versions`.
-- 2. Verifica se `lottery_rule_versions` ainda possui colunas tarifárias e transfere todos os registros
--    com `simple_bet_price_cents IS NOT NULL` para `lottery_tariff_versions` preservando `lottery_type_id`,
--    preço em centavos, `valid_from`, `valid_to`, origem documental e verificação confiável, sem duplicações
--    e sem inventar valores ou datas.
-- 3. Verifica explicitamente que nenhum registro tarifário ficou sem correspondência antes de remover as colunas.
-- 4. Reclassifica apenas o adaptador do endpoint JSON do portal CAIXA (`caixa_portal_api`) para
--    `official_portal_endpoint`, evitando classificar incorretamente outras fontes.
-- Referência Drizzle: src/db/schema.ts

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

DO $$
DECLARE
  has_price_col BOOLEAN;
  has_price_updated_col BOOLEAN;
  has_price_source_col BOOLEAN;
  sql_select TEXT;
  rec RECORD;
  rec_official_source TEXT;
  rec_price_source TEXT;
  eff_source TEXT;
  eff_source_url TEXT;
  eff_price_source_note TEXT;
  eff_verified BOOLEAN;
  eff_notes TEXT;
  reconcile_tag TEXT;
  reconcile_note TEXT;
  existing_tariff RECORD;
  merged_source TEXT;
  merged_source_url TEXT;
  merged_notes TEXT;
  needs_reconcile_note BOOLEAN;
  next_ver INTEGER;
  unpreserved_count INTEGER;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'lottery_rule_versions'
      AND column_name = 'simple_bet_price_cents'
  ) INTO has_price_col;

  IF has_price_col THEN
    SELECT EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'lottery_rule_versions'
        AND column_name = 'price_updated_at'
    ) INTO has_price_updated_col;

    SELECT EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'lottery_rule_versions'
        AND column_name = 'price_source'
    ) INTO has_price_source_col;

    sql_select := 'SELECT id, lottery_type_id, version_number, simple_bet_price_cents, valid_from, valid_to, official_source, is_verified, '
      || CASE WHEN has_price_updated_col THEN 'price_updated_at' ELSE 'NULL::timestamptz AS price_updated_at' END
      || ', '
      || CASE WHEN has_price_source_col THEN 'price_source' ELSE 'NULL::text AS price_source' END
      || ' FROM lottery_rule_versions WHERE simple_bet_price_cents IS NOT NULL ORDER BY lottery_type_id, valid_from, version_number, id';

    FOR rec IN EXECUTE sql_select LOOP
      IF rec.simple_bet_price_cents < 0 THEN
        RAISE EXCEPTION 'Migração 0003 abortada: preço negativo (%) em lottery_rule_versions id=%', rec.simple_bet_price_cents, rec.id;
      END IF;

      rec_official_source := NULLIF(BTRIM(rec.official_source), '');
      rec_price_source := NULLIF(BTRIM(rec.price_source), '');

      IF rec_official_source IS NULL AND rec_price_source IS NULL THEN
        RAISE EXCEPTION 'Migração 0003 abortada: origem documental ausente em lottery_rule_versions id=%', rec.id;
      END IF;

      -- Preserva official_source original sem substituí-lo por URL ou descrição de price_source
      eff_source := COALESCE(rec_official_source, rec_price_source);

      -- URLs em price_source vão para source_url; descrições documentais vão para notes
      IF rec_price_source ~* '^https?://' THEN
        eff_source_url := rec_price_source;
        eff_price_source_note := NULL;
      ELSE
        eff_source_url := CASE
          WHEN rec_official_source ~* '^https?://' THEN rec_official_source
          ELSE NULL
        END;
        eff_price_source_note := CASE
          WHEN rec_price_source IS NOT NULL THEN 'price_source=' || rec_price_source
          ELSE NULL
        END;
      END IF;

      -- Preserva is_verified sem promover registros não verificados
      eff_verified := COALESCE(rec.is_verified, FALSE) AND (rec.simple_bet_price_cents IS NOT NULL) AND (eff_source IS NOT NULL);

      reconcile_tag := 'lottery_rule_versions #' || rec.id || ' (v' || rec.version_number || ')';

      eff_notes := 'Preservado automaticamente de ' || reconcile_tag
        || CASE WHEN eff_price_source_note IS NOT NULL THEN ' | ' || eff_price_source_note ELSE '' END
        || CASE WHEN rec.price_updated_at IS NOT NULL THEN ' | price_updated_at=' || to_char(rec.price_updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') ELSE '' END;

      SELECT
        t.id,
        t.official_source,
        t.source_url,
        t.is_verified,
        t.notes
      INTO existing_tariff
      FROM lottery_tariff_versions t
      WHERE t.lottery_type_id = rec.lottery_type_id
        AND t.simple_bet_price_cents IS NOT DISTINCT FROM rec.simple_bet_price_cents
        AND t.valid_from = rec.valid_from
        AND t.valid_to IS NOT DISTINCT FROM rec.valid_to
      ORDER BY t.version_number ASC, t.id ASC
      LIMIT 1;

      IF NOT FOUND THEN
        SELECT COALESCE(MAX(version_number), 0) + 1
        INTO next_ver
        FROM lottery_tariff_versions
        WHERE lottery_type_id = rec.lottery_type_id;

        INSERT INTO lottery_tariff_versions (
          lottery_type_id,
          version_number,
          simple_bet_price_cents,
          currency,
          valid_from,
          valid_to,
          official_source,
          source_url,
          is_verified,
          notes
        ) VALUES (
          rec.lottery_type_id,
          next_ver,
          rec.simple_bet_price_cents,
          'BRL',
          rec.valid_from,
          rec.valid_to,
          eff_source,
          eff_source_url,
          eff_verified,
          eff_notes
        )
        ON CONFLICT (lottery_type_id, version_number) DO NOTHING;
      ELSE
        -- Reconciliação idempotente sem duplicação, sem promover is_verified e sem degradar fonte confiável
        merged_source := existing_tariff.official_source;
        IF NOT (COALESCE(existing_tariff.is_verified, FALSE) AND NOT eff_verified) THEN
          IF NULLIF(BTRIM(existing_tariff.official_source), '') IS NULL THEN
            merged_source := eff_source;
          ELSIF existing_tariff.official_source ~* '^https?://' AND NOT (eff_source ~* '^https?://') THEN
            merged_source := eff_source;
          ELSIF NOT (eff_source ~* '^https?://')
            AND char_length(BTRIM(eff_source)) > char_length(BTRIM(existing_tariff.official_source)) THEN
            merged_source := eff_source;
          END IF;
        END IF;

        merged_source_url := existing_tariff.source_url;
        IF NULLIF(BTRIM(existing_tariff.source_url), '') IS NULL
          AND eff_source_url IS NOT NULL
          AND (eff_verified OR NOT COALESCE(existing_tariff.is_verified, FALSE)) THEN
          merged_source_url := eff_source_url;
        END IF;
        IF NULLIF(BTRIM(merged_source_url), '') IS NULL
          AND existing_tariff.official_source ~* '^https?://' THEN
          merged_source_url := BTRIM(existing_tariff.official_source);
        END IF;

        needs_reconcile_note := (COALESCE(existing_tariff.notes, '') NOT LIKE '%' || reconcile_tag || '%')
          AND (
            merged_source IS DISTINCT FROM existing_tariff.official_source
            OR merged_source_url IS DISTINCT FROM existing_tariff.source_url
            OR eff_source IS DISTINCT FROM existing_tariff.official_source
            OR eff_price_source_note IS NOT NULL
            OR rec.price_updated_at IS NOT NULL
            OR eff_verified IS DISTINCT FROM COALESCE(existing_tariff.is_verified, FALSE)
          );

        IF needs_reconcile_note THEN
          reconcile_note := 'Reconciliado com ' || reconcile_tag
            || ' [official_source_legado=' || eff_source
            || CASE WHEN merged_source IS DISTINCT FROM existing_tariff.official_source THEN '; official_source_anterior=' || existing_tariff.official_source ELSE '' END
            || CASE WHEN eff_price_source_note IS NOT NULL THEN '; ' || eff_price_source_note ELSE '' END
            || CASE WHEN eff_source_url IS NOT NULL AND merged_source_url IS DISTINCT FROM eff_source_url THEN '; source_url_legada=' || eff_source_url ELSE '' END
            || CASE WHEN rec.price_updated_at IS NOT NULL THEN '; price_updated_at=' || to_char(rec.price_updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') ELSE '' END
            || '; is_verified_legado=' || CASE WHEN eff_verified THEN 'true' ELSE 'false' END
            || ']';

          merged_notes := CASE
            WHEN NULLIF(BTRIM(existing_tariff.notes), '') IS NULL THEN reconcile_note
            ELSE existing_tariff.notes || ' | ' || reconcile_note
          END;
        ELSE
          merged_notes := existing_tariff.notes;
        END IF;

        IF merged_source IS DISTINCT FROM existing_tariff.official_source
          OR merged_source_url IS DISTINCT FROM existing_tariff.source_url
          OR merged_notes IS DISTINCT FROM existing_tariff.notes THEN
          UPDATE lottery_tariff_versions
          SET
            official_source = merged_source,
            source_url = merged_source_url,
            notes = merged_notes
          WHERE id = existing_tariff.id;
        END IF;
      END IF;
    END LOOP;

    -- Garantia de segurança: nenhum dado tarifário antigo é descartado sem comprovação de preservação
    EXECUTE $verify$
      SELECT COUNT(*)
      FROM lottery_rule_versions r
      WHERE r.simple_bet_price_cents IS NOT NULL
        AND NOT EXISTS (
          SELECT 1
          FROM lottery_tariff_versions t
          WHERE t.lottery_type_id = r.lottery_type_id
            AND t.valid_from = r.valid_from
            AND t.valid_to IS NOT DISTINCT FROM r.valid_to
            AND t.simple_bet_price_cents IS NOT DISTINCT FROM r.simple_bet_price_cents
        )
    $verify$ INTO unpreserved_count;

    IF unpreserved_count > 0 THEN
      RAISE EXCEPTION 'Migração 0003 abortada: % registro(s) tarifário(s) não foram preservados em lottery_tariff_versions.', unpreserved_count;
    END IF;
  END IF;
END $$;

ALTER TABLE lottery_rule_versions
  DROP CONSTRAINT IF EXISTS chk_rule_price_non_negative,
  DROP COLUMN IF EXISTS rule_scope,
  DROP COLUMN IF EXISTS simple_bet_price_cents,
  DROP COLUMN IF EXISTS price_updated_at,
  DROP COLUMN IF EXISTS price_source;

-- Reclassifica estritamente o adaptador JSON do portal CAIXA para `official_portal_endpoint`
UPDATE data_sources
SET
  source_type = 'official_portal_endpoint',
  name = 'CAIXA Loterias — Endpoint JSON do Portal (Adaptador Isolado)',
  documentation_note = 'Endpoint JSON utilizado pelo portal oficial da CAIXA (sem contrato REST público ou SLA oficial documentado). Isolado no adaptador `caixa-portal-provider.ts` com retries, backoff e controle de taxa.'
WHERE adapter_key = 'caixa_portal_api'
  AND source_type IN ('official_api', 'official_portal_endpoint');

-- Reclassifica apenas registros manuais legados (adapter_key = 'manual') incorretamente marcados como API,
-- preservando integralmente adaptadores externos legítimos com `official_api`.
UPDATE data_sources
SET source_type = 'legacy_unverified'
WHERE adapter_key = 'manual'
  AND source_type IN ('official_api', 'official_portal_endpoint');

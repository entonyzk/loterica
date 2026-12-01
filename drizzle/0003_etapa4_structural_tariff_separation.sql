-- Migração Etapa 4 (Ajustes Finais de Consistência):
-- 1. Remove colunas tarifárias concorrentes de `lottery_rule_versions`, mantendo tarifas exclusivamente em `lottery_tariff_versions`.
-- 2. Reclassifica registros de `data_sources` com `source_type = 'official_api'` para `official_portal_endpoint` preservando IDs e proveniência.
-- Referência Drizzle: src/db/schema.ts

ALTER TABLE lottery_rule_versions
  DROP CONSTRAINT IF EXISTS chk_rule_price_non_negative,
  DROP COLUMN IF EXISTS rule_scope,
  DROP COLUMN IF EXISTS simple_bet_price_cents,
  DROP COLUMN IF EXISTS price_updated_at,
  DROP COLUMN IF EXISTS price_source;

UPDATE data_sources
SET
  source_type = 'official_portal_endpoint',
  name = CASE
    WHEN adapter_key = 'caixa_portal_api' THEN 'CAIXA Loterias — Endpoint JSON do Portal (Adaptador Isolado)'
    ELSE name
  END,
  documentation_note = CASE
    WHEN adapter_key = 'caixa_portal_api' THEN 'Endpoint JSON utilizado pelo portal oficial da CAIXA (sem contrato REST público ou SLA oficial documentado). Isolado no adaptador `caixa-portal-provider.ts` com retries, backoff e controle de taxa.'
    ELSE documentation_note
  END
WHERE source_type = 'official_api';

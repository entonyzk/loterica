# 13. Sistema de Ingestão Histórica — LOTUS AI (Etapa 4)

## 1. Visão Geral
O subsistema de ingestão histórica (`server/modules/ingestion/`) coleta, normaliza, valida, persiste e versiona concursos oficiais de loterias no Cloud SQL PostgreSQL sem inventar dados e sem sobrescrever silenciosamente registros divergentes.

## 2. Arquitetura de Adaptadores (`LotteryDataProvider`)
Definida em `server/modules/ingestion/providers/types.ts`:
- `fetchLatestContest(lotteryCode)`
- `fetchContestByNumber(lotteryCode, contestNumber)`
- `fetchContestRange(lotteryCode, startContest, endContest, options)`
- `fetchHistoricalDataset(lotteryCode, options)`
- `normalizeContest(raw, lotteryCode, collectedAt)`
- `validateSourceResponse(raw)`

### Adaptador 1 — Endpoint JSON do Portal CAIXA (`caixa-portal-provider.ts`, `source_type = 'official_portal_endpoint'`)
- **Classificação Explícita**: trata-se do endpoint JSON utilizado internamente pelo portal oficial da CAIXA, **sem contrato REST público formal e sem SLA oficial documentado**. Por isso, **não** é classificado como API pública formal (`official_api`), utilizando `source_type = 'official_portal_endpoint'` (`adapter_key = 'caixa_portal_api'`), preservando distinção clara em relação a:
  1. **Portal oficial da CAIXA** (`source_type = 'official_portal'`, `adapter_key = 'caixa_portal'`);
  2. **Adaptador do endpoint JSON do portal** (`source_type = 'official_portal_endpoint'`, `adapter_key = 'caixa_portal_api'`);
  3. **Importação administrativa CSV/XLSX** (`source_type = 'file_import'`, `adapter_key = 'tabular_file_import'`).
- **Host Allowlist (SSRF Protection)**: aceita exclusivamente `servicebus2.caixa.gov.br` e `loterias.caixa.gov.br` (quando em produção sem `fetcher` injetado em testes). Mantido em adaptador isolado e complementado pela importação administrativa CSV/XLSX.
- **Resiliência, Lotes e Checkpoints**: timeout configurável (`AbortSignal.timeout`), delay entre requisições (`rateLimitDelayMs`), backoff exponencial, tratamento de `404` como lacuna (`missingContests` / `NOT_FOUND_404`) sem interromper o lote, e pausa controlada em `429 RATE_LIMITED` ou `TIMEOUT`/`OFFLINE` preservando `nextContestNumber` exatamente no concurso interrompido.
- **Modos de sincronização (`POST /api/admin/ingestion/sync`)**: `single_contest`, `range`, `incremental` e `full_history`, com `maxBatchSize`, `skipExisting` (idempotência de faixa) e `autoDrainBatches` (opcional), registrando intervalos (`requestedRange`, `consultedRange`, `importedRange`, `pendingRange`) em `ingestion_jobs.summary`.

### Adaptador 2 — Importação Tabular CSV / XLSX (`tabular-file-provider.ts`, `source_type = 'file_import'`)
- **CSV (`parsers/csv-parser.ts`)**: remoção de BOM UTF-8, autodetecção de delimitador (`;`, `,`, `\t`), suporte a campos entre aspas com escape `""`, datas brasileiras (`DD/MM/AAAA`) e ISO, e valores monetários brasileiros (`"R$ 1.234,56"` -> centavos inteiros).
- **XLSX OOXML binário (`parsers/xlsx-parser.ts`)**: leitura direta do container PKZIP/XML usando apenas `node:zlib` nativo, com suporte a `sharedStrings.xml`, strings inline, números e datas seriais do Excel. Tetos anti ZIP-bomb: **5 MB comprimido**, **200 entradas ZIP**, **25 MB descomprimido** e **25.000 linhas**.
- **Pré-visualização (`POST /api/admin/ingestion/preview`)**: detecta cabeçalhos automaticamente e retorna amostra antes da gravação em lote.

## 3. Regras de Validação, Cobertura Histórica e Governança (`validator.ts` e `service.ts`)
1. **Bloqueio `awaiting_rules`**: modalidades sem regras verificadas retornam `409 MODALITY_AWAITING_CONFIGURATION`.
2. **Separação Estrutural vs. Tarifária (`drizzle/0003`) e Cobertura desde 1996/2003**: `lottery_rule_versions` armazena exclusivamente parâmetros matemáticos e estruturais de sorteio (`v1..v2`), sem colunas tarifárias nem fallback concorrente; preços de aposta vêm exclusivamente de `lottery_tariff_versions`. Cada concurso é validado contra a regra estrutural vigente na `draw_date` (`validFrom <= drawDate < validTo`), cobrindo Mega-Sena desde **11/03/1996** (`v1`: 6..15 até 31/10/2022; `v2`: 6..20 após 01/11/2022) e Lotofácil desde **29/09/2003** (`v1`: 15..18 até 09/08/2020; `v2`: 15..20 após 10/08/2020), rejeitando datas anteriores ao lançamento sem inventar tarifas pré-nov/2019 (`is_verified = false`, `simple_bet_price_cents = null`).
3. **Integridade Numérica**: exige exatamente `drawnNumbersCount` dezenas únicas dentro de `[numberUniverseMin, numberUniverseMax]`, faixas com ganhadores e valores não negativos, e hash SHA-256 determinístico (`rawContentHash`).
4. **Idempotência**: se `(lotteryTypeId, contestNumber)` já existir com mesma `drawDate` e mesmas dezenas ordenadas, o registro é contabilizado em `skippedDuplicates` sem duplicar linhas nem criar revisões desnecessárias.
5. **Divergência entre Fontes e Revisão de `pending_validation`**: registros divergentes não sobrescrevem existentes (`source_divergence` em `data_validation_issues`). Concursos em `pending_validation` permanecem excluídos das estatísticas e só podem ser promovidos (`valid`/`warning`) ou rejeitados (`rejected`) mediante revisão administrativa em `POST /api/admin/ingestion/contests/:id/review-pending` após validar fonte verificável e regra histórica.
6. **Pausa, Checkpoints e Retomada**: jobs CAIXA parciais ou interrompidos salvam `nextContestNumber` em `ingestion_jobs.checkpoint_state` (`status = 'paused'`) e avançam sem duplicação via `POST /api/admin/ingestion/jobs/:id/resume`.
7. **Detecção de Lacunas**: `detectContestNumberGaps` (apenas sobre concursos elegíveis `valid`/`warning`/`rectified`) e 404s registrados alimentam `data_validation_issues` e `dataset_versions` (`gaps_count`, `missing_contests_count`).

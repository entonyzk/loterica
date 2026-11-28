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

### Adaptador 1 — Portal CAIXA Isolado (`caixa-portal-provider.ts`)
- **Host Allowlist (SSRF Protection)**: aceita exclusivamente `servicebus2.caixa.gov.br` e `loterias.caixa.gov.br` (quando em produção sem `fetcher` injetado em testes).
- **Resiliência e Polidez**: timeout configurável (`AbortSignal.timeout`), delay entre requisições em lote (`rateLimitDelayMs`), backoff exponencial para erros transitórios, retorno `null` para concurso inexistente (`404`) e interrupção controlada para `429 RATE_LIMITED` ou `504 TIMEOUT`.
- **Modos de sincronização (`POST /api/admin/ingestion/sync`)**: `single_contest`, `range`, `incremental` (a partir do maior `contest_number` já gravado) e `full_history` (em lotes limitados por `maxBatchSize`).

### Adaptador 2 — Importação Tabular CSV / XLSX (`tabular-file-provider.ts`)
- **CSV (`parsers/csv-parser.ts`)**: remoção de BOM UTF-8, autodetecção de delimitador (`;`, `,`, `\t`), suporte a campos entre aspas com escape `""`, datas brasileiras (`DD/MM/AAAA`) e ISO, e valores monetários brasileiros (`"R$ 1.234,56"` -> centavos inteiros).
- **XLSX OOXML binário (`parsers/xlsx-parser.ts`)**: leitura direta do container PKZIP/XML usando apenas `node:zlib` nativo, com suporte a `sharedStrings.xml`, strings inline, números e datas seriais do Excel (`numFmtId` de data). Impõe tetos anti ZIP-bomb: **5 MB comprimido**, **200 entradas ZIP**, **25 MB descomprimido** e **25.000 linhas**.
- **Pré-visualização (`POST /api/admin/ingestion/preview`)**: detecta cabeçalhos automaticamente (`Concurso`, `Data do Sorteio`, `Bola1..BolaN`, faixas de premiação) e retorna amostra antes da gravação em lote.

## 3. Regras de Validação e Idempotência (`validator.ts` e `service.ts`)
1. **Bloqueio `awaiting_rules`**: modalidades sem regras verificadas retornam `409 MODALITY_AWAITING_CONFIGURATION`.
2. **Vigência Histórica sem Retroatividade**: cada concurso é validado contra a versão de `lottery_rule_versions` vigente na `draw_date` (`validFrom <= drawDate < validTo`). Concursos anteriores à vigência cadastrada são rejeitados com `rule_mismatch`.
3. **Integridade Numérica**: exige exatamente `drawnNumbersCount` dezenas únicas dentro de `[numberUniverseMin, numberUniverseMax]`, faixas com ganhadores e valores não negativos, e hash SHA-256 determinístico (`rawContentHash`).
4. **Idempotência**: se `(lotteryTypeId, contestNumber)` já existir com mesma `drawDate` e mesmas dezenas ordenadas, o registro é contabilizado em `skippedDuplicates` sem duplicar linhas nem criar revisões desnecessárias.
5. **Divergência entre Fontes (Zero Sobrescrita Silenciosa)**: quando um concurso já armazenado recebe dezenas ou data diferentes, o registro atual permanece intacto e uma ocorrência `source_divergence` (`severity = 'critical'`) é aberta em `data_validation_issues` com `existingPayload` e `incomingPayload`.
6. **Pausa, Checkpoints e Retomada**: execuções com `maxItemsPerExecution` salvam `remainingContests` em `ingestion_jobs.checkpoint_state` (`status = 'paused'`) para retomada posterior via `POST /api/admin/ingestion/jobs/:id/resume`.
7. **Detecção de Lacunas**: `detectContestNumberGaps` identifica saltos na sequência de `contest_number` e registra `missing_contest_gap` em `data_validation_issues` + `missing_contests_count` em `dataset_versions`.

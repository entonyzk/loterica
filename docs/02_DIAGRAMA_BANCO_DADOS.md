# 02. Diagrama e Modelagem do Banco de Dados (PostgreSQL)

O banco de dados do **LOTUS AI** é executado em **Cloud SQL (PostgreSQL)** e gerenciado via **Drizzle ORM** (`src/db/schema.ts` e migrações em `drizzle/`).

## Diagrama Entidade-Relacionamento (ER)

```mermaid
erDiagram
    USERS ||--o{ ANALYSIS_HISTORY : executes
    USERS ||--o{ SIMULATIONS : runs
    USERS ||--o{ USER_BETS : records
    USERS ||--o{ STRATEGIES : creates
    USERS ||--o{ BACKTEST_RUNS : triggers
    USERS ||--o{ AUDIT_LOGS : generates
    USERS ||--o{ INGESTION_JOBS : triggers

    LOTTERY_TYPES ||--o{ LOTTERY_RULE_VERSIONS : versions
    LOTTERY_TYPES ||--o{ LOTTERY_TARIFF_VERSIONS : prices
    LOTTERY_TYPES ||--o{ SPECIAL_EVENTS : hosts
    LOTTERY_TYPES ||--o{ CONTESTS : groups
    LOTTERY_TYPES ||--o{ DATASET_VERSIONS : snapshots
    LOTTERY_TYPES ||--o{ INGESTION_JOBS : queues
    LOTTERY_TYPES ||--o{ DATA_VALIDATION_ISSUES : tracks
    LOTTERY_TYPES ||--o{ ANALYSIS_HISTORY : targets
    LOTTERY_TYPES ||--o{ SIMULATIONS : targets
    LOTTERY_TYPES ||--o{ BACKTEST_RUNS : evaluates
    LOTTERY_TYPES ||--o{ USER_BETS : classifies

    LOTTERY_RULE_VERSIONS ||--o{ CONTESTS : governs
    SPECIAL_EVENTS ||--o{ CONTESTS : marks
    DATA_SOURCES ||--o{ CONTESTS : supplies
    DATA_SOURCES ||--o{ INGESTION_JOBS : feeds
    DATASET_VERSIONS ||--o{ CONTESTS : snapshots
    INGESTION_JOBS ||--o{ INGESTION_JOB_ITEMS : logs
    INGESTION_JOBS ||--o{ CONTESTS : imports

    CONTESTS ||--o{ DRAWN_NUMBERS : contains
    CONTESTS ||--o{ PRIZE_TIERS : distributes
    CONTESTS ||--o{ CONTEST_REVISIONS : versions
    CONTESTS ||--o{ DATA_VALIDATION_ISSUES : flags
    CONTESTS ||--o{ USER_BETS : references

    STRATEGIES ||--o{ BACKTEST_RUNS : executes
```

## Dicionário das 20 Entidades (Etapas 1 a 4)

| Tabela | Chave Primária | Chaves Estrangeiras | Índices Principais | Propósito |
| :--- | :--- | :--- | :--- | :--- |
| `users` | `id` (serial) | — | `uid` (unique), `email` (unique), `role`, `status` | Usuários autenticados, hash scrypt opcional e RBAC |
| `lottery_types` | `id` (serial) | — | `code` (unique), `status` | Modalidades configuráveis (incl. `+Milionária` `awaiting_rules`) |
| `lottery_rule_versions` | `id` (serial) | `lottery_type_id` | `(lottery_type_id, version_number)` unique, `(lottery_type_id, valid_from, valid_to)` | Histórico imutável exclusivamente de regras matemáticas e estruturais de sorteio (universo, dezenas, faixas), desde 1996/2003 (sem colunas tarifárias) |
| `lottery_tariff_versions` | `id` (serial) | `lottery_type_id` | `(lottery_type_id, version_number)` unique, `(lottery_type_id, valid_from, valid_to)` | Fonte exclusiva de tarifas comerciais (`simple_bet_price_cents`, `is_verified`), sem inventar preços pré-nov/2019 |
| `special_events` | `id` (serial) | `lottery_type_id` | `(lottery_type_id, event_type, year)` unique | Concursos especiais vinculados |
| `data_sources` | `id` (serial) | — | `name` (unique) | Fontes cadastradas, `adapter_key`, `adapter_version` e status |
| `dataset_versions` | `id` (serial) | `lottery_type_id`, `created_by_user_id` | `(lottery_type_id, version_number)` unique, `version_tag` unique | Versões, checksums SHA-256 e contagens por estado (`total_stored_count`, `valid_count`, `warning_count`, `rectified_count`, `divergent_count`, `pending_validation_count`, `rejected_count`, `gaps_count`, `missing_contests_count`) |
| `ingestion_jobs` | `id` (serial) | `lottery_type_id`, `data_source_id`, `triggered_by_user_id` | `(lottery_type_id, started_at)`, `status` | Controle de execuções em lote, intervalos e `checkpoint_state` (`nextContestNumber`) para retomada |
| `ingestion_job_items` | `id` (serial) | `job_id`, `contest_id` | `(job_id, status)`, `(job_id, contest_number)` | Log item a item de inserções, duplicidades, divergências, lacunas 404 e erros |
| `contests` | `id` (serial) | `lottery_type_id`, `rule_version_id`, `special_event_id`, `result_source_id`, `ingestion_job_id`, `dataset_version_id` | `(lottery_type_id, contest_number)` unique, `(lottery_type_id, draw_date)`, `validation_status`, `raw_content_hash` | Concursos oficiais com proveniência completa |
| `contest_revisions` | `id` (serial) | `contest_id`, `changed_by_user_id` | `(contest_id, revision_number)` unique | Snapshots pré e pós retificação oficial ou promoção administrativa |
| `data_validation_issues` | `id` (serial) | `lottery_type_id`, `contest_id`, `job_id`, `resolved_by_user_id` | `(lottery_type_id, status)`, `(issue_type, status)` | Fila de divergências entre fontes, lacunas e regras inconsistentes |
| `drawn_numbers` | `id` (serial) | `contest_id` | `contest_id`, `(contest_id, number_value)` | Dezenas sorteadas, ordem e grupos |
| `prize_tiers` | `id` (serial) | `contest_id` | `contest_id` | Faixas de premiação, ganhadores e valor em centavos |
| `analysis_history` | `id` (serial) | `user_id`, `lottery_type_id` | `(user_id, executed_at)`, `lottery_type_id` | Auditoria de análises estatísticas executadas pelo usuário |
| `simulations` | `id` (serial) | `user_id`, `lottery_type_id` | `(user_id, created_at)`, `status` | Simulações Monte Carlo com `random_seed` (Etapa 5) |
| `strategies` | `id` (serial) | `created_by_user_id` | — | Definições versionadas de estratégias (Etapa 6) |
| `backtest_runs` | `id` (serial) | `strategy_id`, `lottery_type_id`, `user_id` | `(strategy_id, lottery_type_id)` | Resultados históricos de backtesting (Etapa 6) |
| `user_bets` | `id` (serial) | `user_id`, `lottery_type_id`, `contest_id` | `(user_id, recorded_at)` | Combinações registradas pelo usuário |
| `audit_logs` | `id` (serial) | `actor_user_id` | `created_at`, `(target_entity, operation)` | Log administrativo e trilha de auditoria |

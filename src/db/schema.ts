import { relations, sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * 1. USERS
 * Identificador, Nome, Email, Senha protegida por hash, Data de criação, Status, Nível de acesso.
 * Sincronizado com Firebase Authentication via `uid`.
 */
export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    uid: text('uid').notNull().unique(),
    name: text('name').notNull(),
    email: text('email').notNull().unique(),
    passwordHash: text('password_hash'),
    status: text('status').notNull().default('pending'), // 'pending' | 'active' | 'rejected' | 'suspended'
    role: text('role').notNull().default('user'), // 'user' | 'analyst' | 'admin' | 'super_admin'
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_users_role').on(table.role),
    index('idx_users_status').on(table.status),
    check(
      'chk_users_status_allowed',
      sql`${table.status} IN ('pending', 'active', 'rejected', 'suspended')`
    ),
  ]
);

/**
 * 1B. ACCESS_REQUESTS (Etapa 6.2.1 — Acesso Privado Obrigatório)
 * Registro persistente de solicitações e decisões de aprovação/rejeição/revogação.
 */
export const accessRequests = pgTable(
  'access_requests',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    reason: text('reason'),
    status: text('status').notNull().default('pending'), // 'pending' | 'approved' | 'rejected' | 'revoked'
    reviewedByUserId: integer('reviewed_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    reviewNote: text('review_note'),
    requestedAt: timestamp('requested_at', { withTimezone: true }).defaultNow().notNull(),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_access_requests_status').on(table.status, table.requestedAt),
    check(
      'chk_access_requests_status_allowed',
      sql`${table.status} IN ('pending', 'approved', 'rejected', 'revoked')`
    ),
  ]
);

/**
 * 2. LOTTERY_TYPES
 * Modalidades principais configuráveis (sem duplicar concursos especiais como modalidades independentes).
 */
export const lotteryTypes = pgTable(
  'lottery_types',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    code: text('code').notNull().unique(),
    description: text('description').notNull(),
    status: text('status').notNull().default('awaiting_rules'), // 'awaiting_rules' | 'configured' | 'active' | 'archived'
    currentRulesSummary: jsonb('current_rules_summary'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_lottery_types_status').on(table.status)]
);

/**
 * 3. LOTTERY_RULE_VERSIONS
 * Histórico versionado e preservado de regras matemáticas por modalidade.
 * `is_locked` impede alterações retroativas após vinculação a concursos.
 */
export const lotteryRuleVersions = pgTable(
  'lottery_rule_versions',
  {
    id: serial('id').primaryKey(),
    lotteryTypeId: integer('lottery_type_id')
      .references(() => lotteryTypes.id, { onDelete: 'cascade' })
      .notNull(),
    versionNumber: integer('version_number').notNull(),
    minNumbersToChoose: integer('min_numbers_to_choose'),
    maxNumbersToChoose: integer('max_numbers_to_choose'),
    numberUniverseMin: integer('number_universe_min'),
    numberUniverseMax: integer('number_universe_max'),
    drawnNumbersCount: integer('drawn_numbers_count'),
    mathModelType: text('math_model_type').notNull().default('hypergeometric_single_group'),
    prizeTiersConfig: jsonb('prize_tiers_config'),
    specialRules: jsonb('special_rules'),
    extraFieldsConfig: jsonb('extra_fields_config'),
    contestStructure: jsonb('contest_structure'),
    validFrom: timestamp('valid_from', { withTimezone: true }).notNull(),
    validTo: timestamp('valid_to', { withTimezone: true }),
    officialSource: text('official_source').notNull(),
    isVerified: boolean('is_verified').notNull().default(false),
    isLocked: boolean('is_locked').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_lottery_rule_version').on(table.lotteryTypeId, table.versionNumber),
    uniqueIndex('uq_lottery_rule_id_type').on(table.id, table.lotteryTypeId),
    index('idx_rule_versions_validity').on(table.lotteryTypeId, table.validFrom, table.validTo),
    check('chk_rule_version_positive', sql`${table.versionNumber} >= 1`),
    check(
      'chk_rule_validity_range',
      sql`${table.validTo} IS NULL OR ${table.validTo} > ${table.validFrom}`
    ),
    check(
      'chk_rule_universe_order',
      sql`${table.numberUniverseMin} IS NULL OR ${table.numberUniverseMax} IS NULL OR ${table.numberUniverseMax} >= ${table.numberUniverseMin}`
    ),
    check(
      'chk_rule_choose_order',
      sql`${table.minNumbersToChoose} IS NULL OR ${table.maxNumbersToChoose} IS NULL OR ${table.maxNumbersToChoose} >= ${table.minNumbersToChoose}`
    ),
  ]
);

/**
 * 3B. LOTTERY_TARIFF_VERSIONS
 * Separação entre regras comerciais/tarifárias e regras estruturais de sorteio.
 * Permite atualizar tarifas históricas ou marcar períodos pré-portaria como aguardando verificação tarifária
 * sem invalidar a validação estrutural de concursos antigos.
 */
export const lotteryTariffVersions = pgTable(
  'lottery_tariff_versions',
  {
    id: serial('id').primaryKey(),
    lotteryTypeId: integer('lottery_type_id')
      .references(() => lotteryTypes.id, { onDelete: 'cascade' })
      .notNull(),
    versionNumber: integer('version_number').notNull(),
    simpleBetPriceCents: integer('simple_bet_price_cents'),
    currency: text('currency').notNull().default('BRL'),
    validFrom: timestamp('valid_from', { withTimezone: true }).notNull(),
    validTo: timestamp('valid_to', { withTimezone: true }),
    officialSource: text('official_source').notNull(),
    sourceUrl: text('source_url'),
    isVerified: boolean('is_verified').notNull().default(false),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_lottery_tariff_version').on(table.lotteryTypeId, table.versionNumber),
    uniqueIndex('uq_lottery_tariff_id_type').on(table.id, table.lotteryTypeId),
    index('idx_tariff_versions_validity').on(table.lotteryTypeId, table.validFrom, table.validTo),
    check('chk_tariff_version_positive', sql`${table.versionNumber} >= 1`),
    check(
      'chk_tariff_price_non_negative',
      sql`${table.simpleBetPriceCents} IS NULL OR ${table.simpleBetPriceCents} >= 0`
    ),
    check(
      'chk_tariff_validity_range',
      sql`${table.validTo} IS NULL OR ${table.validTo} > ${table.validFrom}`
    ),
  ]
);

/**
 * 4. SPECIAL_EVENTS
 * Concursos especiais vinculados à modalidade principal (Mega da Virada, Lotofácil da Independência, Quina de São João, etc.).
 */
export const specialEvents = pgTable(
  'special_events',
  {
    id: serial('id').primaryKey(),
    lotteryTypeId: integer('lottery_type_id')
      .references(() => lotteryTypes.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    eventType: text('event_type').notNull(),
    year: integer('year').notNull(),
    inheritsMainRules: boolean('inherits_main_rules').notNull().default(true),
    applicableRules: jsonb('applicable_rules'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_special_event_year').on(table.lotteryTypeId, table.eventType, table.year),
  ]
);

/**
 * 5. DATA_SOURCES
 * Registro de fontes oficiais, adaptadores e status de validação antes de ingerir qualquer concurso.
 */
export const dataSources = pgTable('data_sources', {
  id: serial('id').primaryKey(),
  name: text('name').notNull().unique(),
  sourceType: text('source_type').notNull(), // 'official_portal' | 'official_portal_endpoint' | 'file_import' | 'manual_verified' | 'legacy_unverified'
  endpointUrl: text('endpoint_url').notNull(),
  adapterKey: text('adapter_key').notNull().default('manual'),
  adapterVersion: text('adapter_version').notNull().default('1.0.0'),
  documentationNote: text('documentation_note'),
  lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
  validationStatus: text('validation_status').notNull().default('unverified'), // 'unverified' | 'valid' | 'degraded' | 'offline'
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

/**
 * 5B. DATASET_VERSIONS
 * Versionamento rastreável da série histórica consolidada por modalidade (para invalidação de cache e auditoria estatística).
 */
export const datasetVersions = pgTable(
  'dataset_versions',
  {
    id: serial('id').primaryKey(),
    lotteryTypeId: integer('lottery_type_id')
      .references(() => lotteryTypes.id, { onDelete: 'cascade' })
      .notNull(),
    versionNumber: integer('version_number').notNull().default(1),
    versionTag: text('version_tag').notNull(),
    contestsCount: integer('contests_count').notNull().default(0),
    totalStoredCount: integer('total_stored_count').notNull().default(0),
    validCount: integer('valid_count').notNull().default(0),
    warningCount: integer('warning_count').notNull().default(0),
    rectifiedCount: integer('rectified_count').notNull().default(0),
    divergentCount: integer('divergent_count').notNull().default(0),
    pendingValidationCount: integer('pending_validation_count').notNull().default(0),
    rejectedCount: integer('rejected_count').notNull().default(0),
    gapsCount: integer('gaps_count').notNull().default(0),
    firstContestNumber: integer('first_contest_number'),
    lastContestNumber: integer('last_contest_number'),
    missingContestsCount: integer('missing_contests_count').notNull().default(0),
    checksum: text('checksum').notNull(),
    sourceSummary: jsonb('source_summary'),
    createdByUserId: integer('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_dataset_version_number').on(table.lotteryTypeId, table.versionNumber),
    index('idx_dataset_versions_lottery').on(table.lotteryTypeId, table.createdAt),
    check('chk_dataset_version_positive', sql`${table.versionNumber} >= 1`),
    check('chk_dataset_contests_non_negative', sql`${table.contestsCount} >= 0`),
  ]
);

/**
 * 5C. INGESTION_JOBS
 * Registro de execuções de coleta/importação histórica com checkpoints para pausa e retomada.
 */
export const ingestionJobs = pgTable(
  'ingestion_jobs',
  {
    id: serial('id').primaryKey(),
    lotteryTypeId: integer('lottery_type_id')
      .references(() => lotteryTypes.id, { onDelete: 'restrict' })
      .notNull(),
    dataSourceId: integer('data_source_id').references(() => dataSources.id, {
      onDelete: 'set null',
    }),
    triggeredByUserId: integer('triggered_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    jobType: text('job_type').notNull(), // 'single_contest' | 'range' | 'full_history' | 'incremental' | 'csv_import' | 'xlsx_import'
    sourceName: text('source_name').notNull(),
    adapterKey: text('adapter_key').notNull(),
    adapterVersion: text('adapter_version').notNull(),
    status: text('status').notNull().default('pending'), // 'pending' | 'processing' | 'completed' | 'completed_with_warnings' | 'failed' | 'paused'
    totalItems: integer('total_items').notNull().default(0),
    processedItems: integer('processed_items').notNull().default(0),
    insertedItems: integer('inserted_items').notNull().default(0),
    skippedDuplicates: integer('skipped_duplicates').notNull().default(0),
    warningItems: integer('warning_items').notNull().default(0),
    errorItems: integer('error_items').notNull().default(0),
    checkpointState: jsonb('checkpoint_state'),
    summary: jsonb('summary'),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_ingestion_jobs_lottery_status').on(table.lotteryTypeId, table.status),
    index('idx_ingestion_jobs_started').on(table.startedAt),
    check('chk_ingestion_totals_non_negative', sql`${table.totalItems} >= 0 AND ${table.processedItems} >= 0`),
  ]
);

/**
 * 6. CONTESTS
 * Concursos vinculados à modalidade, versão de regra vigente, fonte oficial verificada e proveniência completa.
 */
export const contests = pgTable(
  'contests',
  {
    id: serial('id').primaryKey(),
    lotteryTypeId: integer('lottery_type_id')
      .references(() => lotteryTypes.id, { onDelete: 'restrict' })
      .notNull(),
    ruleVersionId: integer('rule_version_id').references(() => lotteryRuleVersions.id, {
      onDelete: 'restrict',
    }),
    specialEventId: integer('special_event_id').references(() => specialEvents.id, {
      onDelete: 'set null',
    }),
    contestNumber: integer('contest_number').notNull(),
    drawDate: timestamp('draw_date', { withTimezone: true }),
    status: text('status').notNull().default('pending_validation'), // 'scheduled' | 'verified' | 'pending_validation'
    validationStatus: text('validation_status').notNull().default('pending_validation'), // 'valid' | 'pending_validation' | 'warning' | 'divergent' | 'rectified'
    resultSourceId: integer('result_source_id').references(() => dataSources.id, {
      onDelete: 'set null',
    }),
    ingestionJobId: integer('ingestion_job_id').references(() => ingestionJobs.id, {
      onDelete: 'set null',
    }),
    datasetVersionId: integer('dataset_version_id').references(() => datasetVersions.id, {
      onDelete: 'set null',
    }),
    sourceUrl: text('source_url'),
    adapterVersion: text('adapter_version'),
    rawContentHash: text('raw_content_hash'),
    collectedAt: timestamp('collected_at', { withTimezone: true }),
    importedAt: timestamp('imported_at', { withTimezone: true }),
    revisionCount: integer('revision_count').notNull().default(0),
    extraData: jsonb('extra_data'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_contest_lottery_number').on(table.lotteryTypeId, table.contestNumber),
    index('idx_contests_draw_date').on(table.lotteryTypeId, table.drawDate),
    index('idx_contests_status').on(table.status),
    index('idx_contests_validation_status').on(table.lotteryTypeId, table.validationStatus),
    index('idx_contests_source_collected').on(table.resultSourceId, table.collectedAt),
    index('idx_contests_job').on(table.ingestionJobId),
    check('chk_contest_number_positive', sql`${table.contestNumber} >= 1`),
    check('chk_contest_revision_non_negative', sql`${table.revisionCount} >= 0`),
  ]
);

/**
 * 6B. INGESTION_JOB_ITEMS
 * Log granular por item processado em cada execução de ingestão.
 */
export const ingestionJobItems = pgTable(
  'ingestion_job_items',
  {
    id: serial('id').primaryKey(),
    jobId: integer('job_id')
      .references(() => ingestionJobs.id, { onDelete: 'cascade' })
      .notNull(),
    contestNumber: integer('contest_number'),
    rawRowIndex: integer('raw_row_index'),
    outcome: text('outcome').notNull(), // 'inserted' | 'skipped_duplicate' | 'warning' | 'rejected' | 'divergent' | 'rectified'
    validationStatus: text('validation_status').notNull(),
    rawContentHash: text('raw_content_hash'),
    message: text('message'),
    rawPayload: jsonb('raw_payload'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_job_items_job').on(table.jobId, table.outcome),
    index('idx_job_items_contest').on(table.contestNumber),
  ]
);

/**
 * 6C. CONTEST_REVISIONS
 * Histórico imutável de revisões e retificações oficiais de concursos.
 */
export const contestRevisions = pgTable(
  'contest_revisions',
  {
    id: serial('id').primaryKey(),
    contestId: integer('contest_id')
      .references(() => contests.id, { onDelete: 'cascade' })
      .notNull(),
    revisionNumber: integer('revision_number').notNull(),
    changeType: text('change_type').notNull(), // 'initial_import' | 'official_rectification' | 'metadata_verification'
    previousSnapshot: jsonb('previous_snapshot'),
    newSnapshot: jsonb('new_snapshot').notNull(),
    reason: text('reason').notNull(),
    sourceUrl: text('source_url'),
    rawContentHash: text('raw_content_hash'),
    changedByUserId: integer('changed_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_contest_revision_num').on(table.contestId, table.revisionNumber),
    index('idx_contest_revisions_contest').on(table.contestId, table.createdAt),
    check('chk_contest_revision_positive', sql`${table.revisionNumber} >= 1`),
  ]
);

/**
 * 6D. DATA_VALIDATION_ISSUES
 * Ocorrências de integridade histórica: lacunas de numeração, divergências entre fontes e falhas de validação.
 */
export const dataValidationIssues = pgTable(
  'data_validation_issues',
  {
    id: serial('id').primaryKey(),
    lotteryTypeId: integer('lottery_type_id')
      .references(() => lotteryTypes.id, { onDelete: 'cascade' })
      .notNull(),
    contestId: integer('contest_id').references(() => contests.id, { onDelete: 'set null' }),
    ingestionJobId: integer('ingestion_job_id').references(() => ingestionJobs.id, {
      onDelete: 'set null',
    }),
    contestNumber: integer('contest_number'),
    issueType: text('issue_type').notNull(), // 'source_divergence' | 'missing_contest_gap' | 'invalid_numbers' | 'invalid_date' | 'rule_mismatch' | 'incomplete_prize_tiers' | 'duplicate_conflict'
    severity: text('severity').notNull().default('warning'), // 'info' | 'warning' | 'error' | 'critical'
    status: text('status').notNull().default('open'), // 'open' | 'resolved_kept_existing' | 'resolved_rectified' | 'ignored'
    description: text('description').notNull(),
    existingPayload: jsonb('existing_payload'),
    incomingPayload: jsonb('incoming_payload'),
    resolutionNotes: text('resolution_notes'),
    resolvedByUserId: integer('resolved_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_validation_issues_lottery_status').on(table.lotteryTypeId, table.status),
    index('idx_validation_issues_type').on(table.issueType, table.severity),
  ]
);

/**
 * 7. DRAWN_NUMBERS
 * Dezenas sorteadas e ordem de sorteio por concurso.
 * Restrição única parcial impede dezenas duplicadas no mesmo concurso/grupo em modalidades não posicionais,
 * enquanto `uq_drawn_order_per_group` impede posições duplicadas em modalidades posicionais ou sequenciais.
 */
export const drawnNumbers = pgTable(
  'drawn_numbers',
  {
    id: serial('id').primaryKey(),
    contestId: integer('contest_id')
      .references(() => contests.id, { onDelete: 'cascade' })
      .notNull(),
    drawGroup: integer('draw_group').notNull().default(1),
    isPositional: boolean('is_positional').notNull().default(false),
    numberValue: integer('number_value').notNull(),
    drawOrder: integer('draw_order'),
    extraAttribute: text('extra_attribute'),
  },
  (table) => [
    index('idx_drawn_numbers_contest').on(table.contestId),
    index('idx_drawn_numbers_value').on(table.numberValue),
    index('idx_drawn_numbers_contest_value').on(table.contestId, table.numberValue),
    uniqueIndex('uq_drawn_non_positional_number')
      .on(table.contestId, table.drawGroup, table.numberValue)
      .where(sql`${table.isPositional} = false`),
    uniqueIndex('uq_drawn_order_per_group').on(table.contestId, table.drawGroup, table.drawOrder),
    check('chk_drawn_number_non_negative', sql`${table.numberValue} >= 0`),
    check('chk_drawn_group_positive', sql`${table.drawGroup} >= 1`),
  ]
);

/**
 * 8. PRIZE_TIERS
 * Faixas de premiação, quantidade de ganhadores e valor por ganhador em centavos.
 */
export const prizeTiers = pgTable(
  'prize_tiers',
  {
    id: serial('id').primaryKey(),
    contestId: integer('contest_id')
      .references(() => contests.id, { onDelete: 'cascade' })
      .notNull(),
    tierName: text('tier_name').notNull(),
    tierOrder: integer('tier_order').notNull(),
    winnersCount: integer('winners_count').notNull().default(0),
    prizeAmountCents: bigint('prize_amount_cents', { mode: 'number' }).notNull().default(0),
  },
  (table) => [
    index('idx_prize_tiers_contest').on(table.contestId),
    uniqueIndex('uq_prize_tier_contest_order').on(table.contestId, table.tierOrder),
    uniqueIndex('uq_prize_tier_contest_name').on(table.contestId, table.tierName),
    check('chk_prize_tier_order_positive', sql`${table.tierOrder} >= 1`),
    check('chk_prize_tier_winners_non_negative', sql`${table.winnersCount} >= 0`),
    check('chk_prize_tier_amount_non_negative', sql`${table.prizeAmountCents} >= 0`),
  ]
);

/**
 * 9. ANALYSIS_HISTORY
 * Registro auditável de análises estatísticas e probabilísticas executadas pelos usuários.
 */
export const analysisHistory = pgTable(
  'analysis_history',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    lotteryTypeId: integer('lottery_type_id')
      .references(() => lotteryTypes.id, { onDelete: 'restrict' })
      .notNull(),
    analysisType: text('analysis_type').notNull(),
    parameters: jsonb('parameters').notNull(),
    resultSummary: jsonb('result_summary'),
    executedAt: timestamp('executed_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_analysis_history_user').on(table.userId, table.executedAt),
    index('idx_analysis_history_lottery').on(table.lotteryTypeId),
  ]
);

/**
 * 10. SIMULATIONS
 * Simulações Monte Carlo, comparadores e cenários com rastreabilidade completa,
 * reprodutibilidade determinística, integridade referencial composta por modalidade,
 * retenção em dois estágios e vínculo opcional para simulações derivadas.
 *
 * NOTA: `rule_version_number` NÃO é duplicado nesta tabela — é obtido exclusivamente via
 * `simulations.rule_version_id -> lottery_rule_versions.id -> lottery_rule_versions.version_number`.
 */
export const simulations = pgTable(
  'simulations',
  {
    id: serial('id').primaryKey(),
    publicId: uuid('public_id').notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    lotteryTypeId: integer('lottery_type_id')
      .references(() => lotteryTypes.id, { onDelete: 'restrict' })
      .notNull(),
    ruleVersionId: integer('rule_version_id'),
    tariffVersionId: integer('tariff_version_id'),
    parentSimulationId: integer('parent_simulation_id'),
    simulationKind: text('simulation_kind').notNull().default('legacy_unknown'), // 'monte_carlo' | 'compare' | 'scenario_lab' | 'legacy_unknown'
    method: text('method').notNull(),
    title: text('title'),
    notes: text('notes'),
    iterationsCount: integer('iterations_count').notNull(),
    randomSeed: text('random_seed').notNull(),
    derivedSeeds: jsonb('derived_seeds'),
    parameters: jsonb('parameters').notNull(),
    normalizedParameters: jsonb('normalized_parameters'),
    referenceDateUtc: timestamp('reference_date_utc', { withTimezone: true }),
    costAvailable: boolean('cost_available'),
    tariffSnapshot: jsonb('tariff_snapshot'),
    engineExecutionId: text('engine_execution_id'),
    contractVersion: text('contract_version'),
    engineVersion: text('engine_version'),
    scenarioLabVersion: text('scenario_lab_version'),
    pythonVersion: text('python_version'),
    pythonImplementation: text('python_implementation'),
    rngAlgorithm: text('rng_algorithm'),
    rngGeneratorId: text('rng_generator_id'),
    reproducibilitySignature: text('reproducibility_signature'),
    reproducibilityLevel: text('reproducibility_level').notNull().default('unavailable'), // 'exact' | 'limited' | 'unavailable'
    deterministicResultSha256: text('deterministic_result_sha256'),
    deterministicHashVersion: text('deterministic_hash_version'),
    status: text('status').notNull().default('planned'), // 'planned' | 'queued' | 'running' | 'completed' | 'failed' | 'deleted'
    summaryResults: jsonb('summary_results'),
    executionOrigin: text('execution_origin').notNull().default('legacy'), // 'legacy' | 'receipt' | 'reexecute'
    durationMs: integer('duration_ms'),
    executedAtUtc: timestamp('executed_at_utc', { withTimezone: true }),
    retentionExpiresAt: timestamp('retention_expires_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_simulations_public_id').on(table.publicId),
    uniqueIndex('uq_simulations_user_engine_exec')
      .on(table.userId, table.engineExecutionId)
      .where(sql`${table.engineExecutionId} IS NOT NULL`),
    index('idx_simulations_user').on(table.userId, table.createdAt),
    index('idx_simulations_user_active')
      .on(table.userId, table.createdAt, table.id)
      .where(sql`${table.deletedAt} IS NULL`),
    index('idx_simulations_status').on(table.status),
    index('idx_simulations_parent_id')
      .on(table.parentSimulationId)
      .where(sql`${table.parentSimulationId} IS NOT NULL`),
    index('idx_simulations_retention_soft_delete')
      .on(table.retentionExpiresAt, table.id)
      .where(
        sql`${table.deletedAt} IS NULL AND ${table.status} <> 'deleted' AND ${table.retentionExpiresAt} IS NOT NULL`
      ),
    index('idx_simulations_purge_eligible')
      .on(table.deletedAt, table.id)
      .where(sql`${table.status} = 'deleted' AND ${table.deletedAt} IS NOT NULL`),
    index('idx_simulations_rule_version').on(table.ruleVersionId),
    index('idx_simulations_tariff_version').on(table.tariffVersionId),
    foreignKey({
      name: 'fk_simulations_rule_version_same_lottery',
      columns: [table.ruleVersionId, table.lotteryTypeId],
      foreignColumns: [lotteryRuleVersions.id, lotteryRuleVersions.lotteryTypeId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'fk_simulations_tariff_version_same_lottery',
      columns: [table.tariffVersionId, table.lotteryTypeId],
      foreignColumns: [lotteryTariffVersions.id, lotteryTariffVersions.lotteryTypeId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'fk_simulations_parent_simulation',
      columns: [table.parentSimulationId],
      foreignColumns: [table.id],
    }).onDelete('set null'),
    check('chk_simulations_iterations_positive', sql`${table.iterationsCount} >= 1`),
    check(
      'chk_simulations_simulation_kind',
      sql`${table.simulationKind} IN ('monte_carlo', 'compare', 'scenario_lab', 'legacy_unknown')`
    ),
    check(
      'chk_simulations_execution_origin',
      sql`${table.executionOrigin} IN ('legacy', 'receipt', 'reexecute')`
    ),
    check(
      'chk_simulations_reproducibility_level',
      sql`${table.reproducibilityLevel} IN ('exact', 'limited', 'unavailable')`
    ),
    check(
      'chk_simulations_status',
      sql`${table.status} IN ('planned', 'queued', 'running', 'completed', 'failed', 'deleted')`
    ),
    check(
      'chk_simulations_deleted_state_consistency',
      sql`CASE WHEN ${table.status} = 'deleted' THEN ${table.deletedAt} IS NOT NULL ELSE ${table.deletedAt} IS NULL END`
    ),
    check(
      'chk_simulations_no_self_parent',
      sql`${table.parentSimulationId} IS NULL OR ${table.parentSimulationId} <> ${table.id}`
    ),
    check(
      'chk_simulations_new_core_required',
      sql`${table.executionOrigin} = 'legacy' OR (
        ${table.executionOrigin} IN ('receipt', 'reexecute')
        AND ${table.simulationKind} IN ('monte_carlo', 'compare', 'scenario_lab')
        AND ${table.ruleVersionId} IS NOT NULL
        AND ${table.normalizedParameters} IS NOT NULL
        AND ${table.referenceDateUtc} IS NOT NULL
        AND ${table.costAvailable} IS NOT NULL
        AND ${table.engineExecutionId} IS NOT NULL AND btrim(${table.engineExecutionId}) <> ''
        AND ${table.contractVersion} IS NOT NULL AND btrim(${table.contractVersion}) <> ''
        AND ${table.engineVersion} IS NOT NULL AND btrim(${table.engineVersion}) <> ''
        AND ${table.pythonVersion} IS NOT NULL AND btrim(${table.pythonVersion}) <> ''
        AND ${table.pythonImplementation} IS NOT NULL AND btrim(${table.pythonImplementation}) <> ''
        AND ${table.rngAlgorithm} IS NOT NULL AND btrim(${table.rngAlgorithm}) <> ''
        AND ${table.rngGeneratorId} IS NOT NULL AND btrim(${table.rngGeneratorId}) <> ''
        AND ${table.reproducibilitySignature} IS NOT NULL AND ${table.reproducibilitySignature} ~ '^[0-9a-f]{64}$'
        AND ${table.durationMs} IS NOT NULL AND ${table.durationMs} >= 0
        AND ${table.executedAtUtc} IS NOT NULL
        AND ${table.retentionExpiresAt} IS NOT NULL AND ${table.retentionExpiresAt} >= ${table.executedAtUtc}
      )`
    ),
    check(
      'chk_simulations_new_tariff_required',
      sql`${table.executionOrigin} = 'legacy' OR (
        ${table.executionOrigin} IN ('receipt', 'reexecute')
        AND (
          ${table.simulationKind} IS DISTINCT FROM 'scenario_lab'
          OR ${table.costAvailable} IS DISTINCT FROM true
          OR (
            ${table.tariffVersionId} IS NOT NULL
            AND ${table.tariffSnapshot} IS NOT NULL
            AND jsonb_typeof(${table.tariffSnapshot}) = 'object'
          )
        )
      )`
    ),
    check(
      'chk_simulations_new_scenario_lab_ver',
      sql`${table.executionOrigin} = 'legacy' OR (
        ${table.executionOrigin} IN ('receipt', 'reexecute')
        AND (
          ${table.simulationKind} IS DISTINCT FROM 'scenario_lab'
          OR (
            ${table.scenarioLabVersion} IS NOT NULL
            AND btrim(${table.scenarioLabVersion}) <> ''
          )
        )
      )`
    ),
    check(
      'chk_simulations_new_completed_det_hash',
      sql`${table.executionOrigin} = 'legacy' OR (
        ${table.executionOrigin} IN ('receipt', 'reexecute')
        AND (
          ${table.status} IS DISTINCT FROM 'completed'
          OR (
            ${table.deterministicResultSha256} IS NOT NULL
            AND ${table.deterministicResultSha256} ~ '^[0-9a-f]{64}$'
            AND ${table.deterministicHashVersion} IS NOT NULL
            AND btrim(${table.deterministicHashVersion}) <> ''
          )
        )
      )`
    ),
  ]
);

/**
 * 10B. SIMULATION_RESULTS
 * Payload completo e imutável de resultados em relacionamento estrito 1:1 com `simulations`.
 * Separado para preservar desempenho de listagens e auditoria criptográfica RFC 8785 (JCS).
 */
export const simulationResults = pgTable(
  'simulation_results',
  {
    id: serial('id').primaryKey(),
    simulationId: integer('simulation_id')
      .references(() => simulations.id, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    resultPayload: jsonb('result_payload').notNull(),
    resultPayloadSha256: text('result_payload_sha256').notNull(),
    resultPayloadBytes: integer('result_payload_bytes').notNull(),
    canonicalizationVersion: text('canonicalization_version').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check(
      'chk_simulation_results_payload_object',
      sql`jsonb_typeof(${table.resultPayload}) = 'object'`
    ),
    check(
      'chk_simulation_results_sha256_format',
      sql`${table.resultPayloadSha256} ~ '^[0-9a-f]{64}$'`
    ),
    check(
      'chk_simulation_results_bytes_range',
      sql`${table.resultPayloadBytes} > 0 AND ${table.resultPayloadBytes} <= 2097152`
    ),
    check(
      'chk_simulation_results_canon_version',
      sql`btrim(${table.canonicalizationVersion}) <> ''`
    ),
  ]
);

/**
 * 11. STRATEGIES
 * Definições versionadas de estratégias matemáticas para backtesting transparente.
 */
export const strategies = pgTable('strategies', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull(),
  mathematicalMethod: text('mathematical_method').notNull(),
  version: text('version').notNull(),
  parametersSchema: jsonb('parameters_schema').notNull(),
  createdByUserId: integer('created_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

/**
 * 12. BACKTEST_RUNS
 * Execuções históricas de estratégias sobre intervalos definidos de concursos.
 */
export const backtestRuns = pgTable(
  'backtest_runs',
  {
    id: serial('id').primaryKey(),
    strategyId: integer('strategy_id')
      .references(() => strategies.id, { onDelete: 'cascade' })
      .notNull(),
    lotteryTypeId: integer('lottery_type_id')
      .references(() => lotteryTypes.id, { onDelete: 'restrict' })
      .notNull(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
    periodEnd: timestamp('period_end', { withTimezone: true }).notNull(),
    contestsCount: integer('contests_count').notNull(),
    outcomeSummary: jsonb('outcome_summary').notNull(),
    statisticalMetrics: jsonb('statistical_metrics').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_backtest_strategy').on(table.strategyId, table.lotteryTypeId),
    check('chk_backtest_contests_positive', sql`${table.contestsCount} >= 1`),
    check('chk_backtest_period_valid', sql`${table.periodEnd} >= ${table.periodStart}`),
  ]
);

/**
 * 13. USER_BETS
 * Registro de combinações escolhidas pelo usuário e valor investido para conferência e gestão.
 */
export const userBets = pgTable(
  'user_bets',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    lotteryTypeId: integer('lottery_type_id')
      .references(() => lotteryTypes.id, { onDelete: 'restrict' })
      .notNull(),
    contestId: integer('contest_id').references(() => contests.id, { onDelete: 'set null' }),
    chosenCombinations: jsonb('chosen_combinations').notNull(),
    amountSpentCents: integer('amount_spent_cents').notNull().default(0),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_user_bets_user').on(table.userId, table.recordedAt),
    check('chk_user_bets_amount_non_negative', sql`${table.amountSpentCents} >= 0`),
  ]
);

/**
 * 14. AUDIT_LOGS
 * Trilha de auditoria imutável para operações críticas e administrativas.
 */
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    actorUserId: integer('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    actorUid: text('actor_uid'),
    operation: text('operation').notNull(),
    targetEntity: text('target_entity').notNull(),
    targetId: text('target_id'),
    changeDetails: jsonb('change_details').notNull(),
    ipAddress: text('ip_address'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_audit_logs_created').on(table.createdAt),
    index('idx_audit_logs_entity').on(table.targetEntity, table.operation),
  ]
);

/**
 * 15. SIMULATION_EXECUTION_RECEIPTS (Etapa 5.5.1-C — F-01)
 * Armazenamento compartilhado de recibos efêmeros (TTL 10 min, máx. 200 entradas / 32 MiB, LRU).
 */
export const simulationExecutionReceipts = pgTable(
  'simulation_execution_receipts',
  {
    engineExecutionId: text('engine_execution_id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    uid: text('uid').notNull(),
    payloadJson: jsonb('payload_json').notNull(),
    estimatedBytes: integer('estimated_bytes').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastAccessedAt: timestamp('last_accessed_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_receipts_expires_at').on(table.expiresAt),
    index('idx_receipts_user_expires').on(table.userId, table.expiresAt),
    index('idx_receipts_lru').on(table.lastAccessedAt, table.createdAt, table.engineExecutionId),
    check('chk_receipts_estimated_bytes_positive', sql`${table.estimatedBytes} > 0`),
    check('chk_receipts_expiry_valid', sql`${table.expiresAt} >= ${table.createdAt}`),
  ]
);

/**
 * 16. CONCURRENCY_LEASES (Etapa 5.5.1-C — F-01)
 * Leases compartilhados com TTL e heartbeat para controle global e por usuário.
 */
export const concurrencyLeases = pgTable(
  'concurrency_leases',
  {
    id: uuid('id').primaryKey(),
    scope: text('scope').notNull(), // 'simulations' | 'python_math'
    uid: text('uid').notNull(),
    instanceId: text('instance_id').notNull(),
    acquiredAt: timestamp('acquired_at', { withTimezone: true }).defaultNow().notNull(),
    heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('idx_concurrency_leases_scope_expires').on(table.scope, table.expiresAt),
    index('idx_concurrency_leases_scope_uid_expires').on(table.scope, table.uid, table.expiresAt),
    check('chk_concurrency_leases_scope', sql`${table.scope} IN ('simulations', 'python_math')`),
    check('chk_concurrency_leases_expiry_valid', sql`${table.expiresAt} >= ${table.acquiredAt}`),
  ]
);

/**
 * 17. RATE_LIMIT_BUCKETS (Etapa 5.5.1-C — F-01)
 * Contadores compartilhados de rate limiting compatíveis com express-rate-limit v8.
 */
export const rateLimitBuckets = pgTable(
  'rate_limit_buckets',
  {
    key: text('key').primaryKey(),
    hits: integer('hits').notNull(),
    resetTime: timestamp('reset_time', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_rate_limit_buckets_reset_time').on(table.resetTime),
    check('chk_rate_limit_hits_non_negative', sql`${table.hits} >= 0`),
  ]
);

/**
 * 18. STATISTICS_CACHE_EPOCHS & STATISTICS_CACHE_ENTRIES (Etapa 5.5.1-C — F-01)
 * Cache compartilhado com invalidação transacional por epoch de modalidade.
 */
export const statisticsCacheEpochs = pgTable(
  'statistics_cache_epochs',
  {
    lotteryTypeId: integer('lottery_type_id')
      .primaryKey()
      .references(() => lotteryTypes.id, { onDelete: 'cascade' }),
    epoch: bigint('epoch', { mode: 'number' }).notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [check('chk_stats_cache_epoch_non_negative', sql`${table.epoch} >= 0`)]
);

export const statisticsCacheEntries = pgTable(
  'statistics_cache_entries',
  {
    cacheKey: text('cache_key').primaryKey(),
    lotteryTypeId: integer('lottery_type_id')
      .references(() => lotteryTypes.id, { onDelete: 'cascade' })
      .notNull(),
    epoch: bigint('epoch', { mode: 'number' }).notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('idx_stats_cache_expires_at').on(table.expiresAt),
    index('idx_stats_cache_lottery_epoch').on(table.lotteryTypeId, table.epoch),
    index('idx_stats_cache_created_at').on(table.createdAt, table.cacheKey),
    check('chk_stats_cache_epoch_entry_non_negative', sql`${table.epoch} >= 0`),
    check('chk_stats_cache_expiry_valid', sql`${table.expiresAt} >= ${table.createdAt}`),
  ]
);

/**
 * 19. RETENTION_JOB_RUNS (Etapa 5.5.1-C — F-10)
 * Rastreamento operacional sem dados sensíveis das execuções de retenção e limpeza.
 */
export const retentionJobRuns = pgTable(
  'retention_job_runs',
  {
    id: uuid('id').primaryKey(),
    jobType: text('job_type').notNull(), // 'soft_delete_expired' | 'purge_quarantined' | 'ephemeral_state_cleanup' | 'full_cycle'
    status: text('status').notNull(), // 'running' | 'completed' | 'partial' | 'failed'
    triggeredBy: text('triggered_by').notNull(), // 'cli_cron' | 'admin_api'
    actorUserId: integer('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    batchSize: integer('batch_size').notNull(),
    maxBatches: integer('max_batches').notNull(),
    batchesProcessed: integer('batches_processed').notNull().default(0),
    softDeletedCount: integer('soft_deleted_count').notNull().default(0),
    purgedCount: integer('purged_count').notNull().default(0),
    ephemeralCleanedCount: integer('ephemeral_cleaned_count').notNull().default(0),
    lastCursorId: integer('last_cursor_id'),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    errorSummary: text('error_summary'),
  },
  (table) => [
    index('idx_retention_job_runs_type_started').on(table.jobType, table.startedAt),
    index('idx_retention_job_runs_status').on(table.status),
    check(
      'chk_retention_batch_size_range',
      sql`${table.batchSize} >= 1 AND ${table.batchSize} <= 500`
    ),
    check(
      'chk_retention_max_batches_range',
      sql`${table.maxBatches} >= 1 AND ${table.maxBatches} <= 1000`
    ),
  ]
);

// --- Drizzle Relations ---

export const usersRelations = relations(users, ({ many, one }) => ({
  analyses: many(analysisHistory),
  simulations: many(simulations),
  bets: many(userBets),
  strategies: many(strategies),
  backtestRuns: many(backtestRuns),
  auditLogs: many(auditLogs),
  accessRequest: one(accessRequests, {
    fields: [users.id],
    references: [accessRequests.userId],
  }),
}));

export const accessRequestsRelations = relations(accessRequests, ({ one }) => ({
  user: one(users, {
    fields: [accessRequests.userId],
    references: [users.id],
  }),
  reviewedBy: one(users, {
    fields: [accessRequests.reviewedByUserId],
    references: [users.id],
  }),
}));

export const lotteryTypesRelations = relations(lotteryTypes, ({ many }) => ({
  ruleVersions: many(lotteryRuleVersions),
  tariffVersions: many(lotteryTariffVersions),
  specialEvents: many(specialEvents),
  contests: many(contests),
  datasetVersions: many(datasetVersions),
  ingestionJobs: many(ingestionJobs),
  validationIssues: many(dataValidationIssues),
  analyses: many(analysisHistory),
  simulations: many(simulations),
  backtestRuns: many(backtestRuns),
  userBets: many(userBets),
}));

export const lotteryRuleVersionsRelations = relations(lotteryRuleVersions, ({ one, many }) => ({
  lotteryType: one(lotteryTypes, {
    fields: [lotteryRuleVersions.lotteryTypeId],
    references: [lotteryTypes.id],
  }),
  contests: many(contests),
  simulations: many(simulations),
}));

export const lotteryTariffVersionsRelations = relations(lotteryTariffVersions, ({ one, many }) => ({
  lotteryType: one(lotteryTypes, {
    fields: [lotteryTariffVersions.lotteryTypeId],
    references: [lotteryTypes.id],
  }),
  simulations: many(simulations),
}));

export const simulationsRelations = relations(simulations, ({ one, many }) => ({
  user: one(users, {
    fields: [simulations.userId],
    references: [users.id],
  }),
  lotteryType: one(lotteryTypes, {
    fields: [simulations.lotteryTypeId],
    references: [lotteryTypes.id],
  }),
  ruleVersion: one(lotteryRuleVersions, {
    fields: [simulations.ruleVersionId],
    references: [lotteryRuleVersions.id],
  }),
  tariffVersion: one(lotteryTariffVersions, {
    fields: [simulations.tariffVersionId],
    references: [lotteryTariffVersions.id],
  }),
  parentSimulation: one(simulations, {
    fields: [simulations.parentSimulationId],
    references: [simulations.id],
    relationName: 'simulation_lineage',
  }),
  derivedSimulations: many(simulations, {
    relationName: 'simulation_lineage',
  }),
  result: one(simulationResults, {
    fields: [simulations.id],
    references: [simulationResults.simulationId],
  }),
}));

export const simulationResultsRelations = relations(simulationResults, ({ one }) => ({
  simulation: one(simulations, {
    fields: [simulationResults.simulationId],
    references: [simulations.id],
  }),
}));

export const specialEventsRelations = relations(specialEvents, ({ one, many }) => ({
  lotteryType: one(lotteryTypes, {
    fields: [specialEvents.lotteryTypeId],
    references: [lotteryTypes.id],
  }),
  contests: many(contests),
}));

export const contestsRelations = relations(contests, ({ one, many }) => ({
  lotteryType: one(lotteryTypes, {
    fields: [contests.lotteryTypeId],
    references: [lotteryTypes.id],
  }),
  ruleVersion: one(lotteryRuleVersions, {
    fields: [contests.ruleVersionId],
    references: [lotteryRuleVersions.id],
  }),
  specialEvent: one(specialEvents, {
    fields: [contests.specialEventId],
    references: [specialEvents.id],
  }),
  resultSource: one(dataSources, {
    fields: [contests.resultSourceId],
    references: [dataSources.id],
  }),
  ingestionJob: one(ingestionJobs, {
    fields: [contests.ingestionJobId],
    references: [ingestionJobs.id],
  }),
  datasetVersion: one(datasetVersions, {
    fields: [contests.datasetVersionId],
    references: [datasetVersions.id],
  }),
  drawnNumbers: many(drawnNumbers),
  prizeTiers: many(prizeTiers),
  revisions: many(contestRevisions),
  validationIssues: many(dataValidationIssues),
  userBets: many(userBets),
}));

export const ingestionJobsRelations = relations(ingestionJobs, ({ one, many }) => ({
  lotteryType: one(lotteryTypes, {
    fields: [ingestionJobs.lotteryTypeId],
    references: [lotteryTypes.id],
  }),
  dataSource: one(dataSources, {
    fields: [ingestionJobs.dataSourceId],
    references: [dataSources.id],
  }),
  items: many(ingestionJobItems),
}));

export const ingestionJobItemsRelations = relations(ingestionJobItems, ({ one }) => ({
  job: one(ingestionJobs, {
    fields: [ingestionJobItems.jobId],
    references: [ingestionJobs.id],
  }),
}));

export const contestRevisionsRelations = relations(contestRevisions, ({ one }) => ({
  contest: one(contests, {
    fields: [contestRevisions.contestId],
    references: [contests.id],
  }),
}));

export const dataValidationIssuesRelations = relations(dataValidationIssues, ({ one }) => ({
  lotteryType: one(lotteryTypes, {
    fields: [dataValidationIssues.lotteryTypeId],
    references: [lotteryTypes.id],
  }),
  contest: one(contests, {
    fields: [dataValidationIssues.contestId],
    references: [contests.id],
  }),
}));

export const drawnNumbersRelations = relations(drawnNumbers, ({ one }) => ({
  contest: one(contests, {
    fields: [drawnNumbers.contestId],
    references: [contests.id],
  }),
}));

export const prizeTiersRelations = relations(prizeTiers, ({ one }) => ({
  contest: one(contests, {
    fields: [prizeTiers.contestId],
    references: [contests.id],
  }),
}));

export const strategiesRelations = relations(strategies, ({ one, many }) => ({
  creator: one(users, {
    fields: [strategies.createdByUserId],
    references: [users.id],
  }),
  backtestRuns: many(backtestRuns),
}));

export const backtestRunsRelations = relations(backtestRuns, ({ one }) => ({
  strategy: one(strategies, {
    fields: [backtestRuns.strategyId],
    references: [strategies.id],
  }),
  lotteryType: one(lotteryTypes, {
    fields: [backtestRuns.lotteryTypeId],
    references: [lotteryTypes.id],
  }),
  user: one(users, {
    fields: [backtestRuns.userId],
    references: [users.id],
  }),
}));

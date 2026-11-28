-- Migração Etapa 4: Ingestão Histórica, Proveniência, Versionamento de Datasets e Validação de Integridade
-- Referência Drizzle: src/db/schema.ts

ALTER TABLE data_sources
  ADD COLUMN IF NOT EXISTS adapter_key TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS adapter_version TEXT NOT NULL DEFAULT '1.0.0',
  ADD COLUMN IF NOT EXISTS documentation_note TEXT;

CREATE TABLE IF NOT EXISTS dataset_versions (
  id SERIAL PRIMARY KEY,
  lottery_type_id INTEGER NOT NULL REFERENCES lottery_types(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL DEFAULT 1,
  version_tag TEXT NOT NULL,
  contests_count INTEGER NOT NULL DEFAULT 0,
  first_contest_number INTEGER,
  last_contest_number INTEGER,
  missing_contests_count INTEGER NOT NULL DEFAULT 0,
  checksum TEXT NOT NULL,
  source_summary JSONB,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_dataset_version_positive CHECK (version_number >= 1),
  CONSTRAINT chk_dataset_contests_non_negative CHECK (contests_count >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_dataset_version_number ON dataset_versions(lottery_type_id, version_number);
CREATE INDEX IF NOT EXISTS idx_dataset_versions_lottery ON dataset_versions(lottery_type_id, created_at);

CREATE TABLE IF NOT EXISTS ingestion_jobs (
  id SERIAL PRIMARY KEY,
  lottery_type_id INTEGER NOT NULL REFERENCES lottery_types(id) ON DELETE RESTRICT,
  data_source_id INTEGER REFERENCES data_sources(id) ON DELETE SET NULL,
  triggered_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  job_type TEXT NOT NULL,
  source_name TEXT NOT NULL,
  adapter_key TEXT NOT NULL,
  adapter_version TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  total_items INTEGER NOT NULL DEFAULT 0,
  processed_items INTEGER NOT NULL DEFAULT 0,
  inserted_items INTEGER NOT NULL DEFAULT 0,
  skipped_duplicates INTEGER NOT NULL DEFAULT 0,
  warning_items INTEGER NOT NULL DEFAULT 0,
  error_items INTEGER NOT NULL DEFAULT 0,
  checkpoint_state JSONB,
  summary JSONB,
  error_message TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_ingestion_totals_non_negative CHECK (total_items >= 0 AND processed_items >= 0)
);
CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_lottery_status ON ingestion_jobs(lottery_type_id, status);
CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_started ON ingestion_jobs(started_at);

ALTER TABLE contests
  ADD COLUMN IF NOT EXISTS validation_status TEXT NOT NULL DEFAULT 'pending_validation',
  ADD COLUMN IF NOT EXISTS ingestion_job_id INTEGER REFERENCES ingestion_jobs(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS dataset_version_id INTEGER REFERENCES dataset_versions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS source_url TEXT,
  ADD COLUMN IF NOT EXISTS adapter_version TEXT,
  ADD COLUMN IF NOT EXISTS raw_content_hash TEXT,
  ADD COLUMN IF NOT EXISTS collected_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS imported_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS revision_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS extra_data JSONB;

CREATE INDEX IF NOT EXISTS idx_contests_validation_status ON contests(lottery_type_id, validation_status);
CREATE INDEX IF NOT EXISTS idx_contests_source_collected ON contests(result_source_id, collected_at);
CREATE INDEX IF NOT EXISTS idx_contests_job ON contests(ingestion_job_id);
CREATE INDEX IF NOT EXISTS idx_drawn_numbers_contest_value ON drawn_numbers(contest_id, number_value);

CREATE TABLE IF NOT EXISTS ingestion_job_items (
  id SERIAL PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES ingestion_jobs(id) ON DELETE CASCADE,
  contest_number INTEGER,
  raw_row_index INTEGER,
  outcome TEXT NOT NULL,
  validation_status TEXT NOT NULL,
  raw_content_hash TEXT,
  message TEXT,
  raw_payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_job_items_job ON ingestion_job_items(job_id, outcome);
CREATE INDEX IF NOT EXISTS idx_job_items_contest ON ingestion_job_items(contest_number);

CREATE TABLE IF NOT EXISTS contest_revisions (
  id SERIAL PRIMARY KEY,
  contest_id INTEGER NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
  revision_number INTEGER NOT NULL,
  change_type TEXT NOT NULL,
  previous_snapshot JSONB,
  new_snapshot JSONB NOT NULL,
  reason TEXT NOT NULL,
  source_url TEXT,
  raw_content_hash TEXT,
  changed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_contest_revision_positive CHECK (revision_number >= 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_contest_revision_num ON contest_revisions(contest_id, revision_number);
CREATE INDEX IF NOT EXISTS idx_contest_revisions_contest ON contest_revisions(contest_id, created_at);

CREATE TABLE IF NOT EXISTS data_validation_issues (
  id SERIAL PRIMARY KEY,
  lottery_type_id INTEGER NOT NULL REFERENCES lottery_types(id) ON DELETE CASCADE,
  contest_id INTEGER REFERENCES contests(id) ON DELETE SET NULL,
  ingestion_job_id INTEGER REFERENCES ingestion_jobs(id) ON DELETE SET NULL,
  contest_number INTEGER,
  issue_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'warning',
  status TEXT NOT NULL DEFAULT 'open',
  description TEXT NOT NULL,
  existing_payload JSONB,
  incoming_payload JSONB,
  resolution_notes TEXT,
  resolved_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_validation_issues_lottery_status ON data_validation_issues(lottery_type_id, status);
CREATE INDEX IF NOT EXISTS idx_validation_issues_type ON data_validation_issues(issue_type, severity);

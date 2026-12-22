-- LOTUS AI — Etapa 5.5.1-C (F-01 e F-10)
-- Migração 0005 (aditiva e idempotente):
--   1. Estado operacional compartilhado entre instâncias (F-01):
--      - simulation_execution_receipts (recibos efêmeros 10 min, 200 entradas / 32 MiB, LRU)
--      - concurrency_leases (controle global e por usuário com TTL e heartbeat)
--      - rate_limit_buckets (store atômico compatível com express-rate-limit v8)
--      - statistics_cache_epochs + statistics_cache_entries (cache e invalidação por epoch)
--   2. Rastreabilidade de execução da retenção programada (F-10):
--      - retention_job_runs
--
-- NOTA: Nenhuma migração anterior (0001 a 0004) é alterada.
--       Todos os comandos utilizam IF NOT EXISTS e são seguros para reexecução.

-- 1. Recibos efêmeros de execução de simulações (F-01)
CREATE TABLE IF NOT EXISTS simulation_execution_receipts (
  engine_execution_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  payload_json JSONB NOT NULL,
  estimated_bytes INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  last_accessed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_receipts_estimated_bytes_positive CHECK (estimated_bytes > 0),
  CONSTRAINT chk_receipts_expiry_valid CHECK (expires_at >= created_at),
  CONSTRAINT chk_receipts_exec_id_non_empty CHECK (btrim(engine_execution_id) <> ''),
  CONSTRAINT chk_receipts_uid_non_empty CHECK (btrim(uid) <> '')
);

CREATE INDEX IF NOT EXISTS idx_receipts_expires_at
  ON simulation_execution_receipts(expires_at);

CREATE INDEX IF NOT EXISTS idx_receipts_user_expires
  ON simulation_execution_receipts(user_id, expires_at);

CREATE INDEX IF NOT EXISTS idx_receipts_lru
  ON simulation_execution_receipts(last_accessed_at ASC, created_at ASC, engine_execution_id ASC);

-- 2. Leases de concorrência global e por usuário (F-01)
CREATE TABLE IF NOT EXISTS concurrency_leases (
  id UUID PRIMARY KEY,
  scope TEXT NOT NULL,
  uid TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  acquired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  CONSTRAINT chk_concurrency_leases_scope CHECK (scope IN ('simulations', 'python_math')),
  CONSTRAINT chk_concurrency_leases_uid_non_empty CHECK (btrim(uid) <> ''),
  CONSTRAINT chk_concurrency_leases_instance_non_empty CHECK (btrim(instance_id) <> ''),
  CONSTRAINT chk_concurrency_leases_expiry_valid CHECK (expires_at >= acquired_at)
);

CREATE INDEX IF NOT EXISTS idx_concurrency_leases_scope_expires
  ON concurrency_leases(scope, expires_at);

CREATE INDEX IF NOT EXISTS idx_concurrency_leases_scope_uid_expires
  ON concurrency_leases(scope, uid, expires_at);

-- 3. Buckets compartilhados de rate limiting (F-01 / express-rate-limit v8)
CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  key TEXT PRIMARY KEY,
  hits INTEGER NOT NULL,
  reset_time TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_rate_limit_hits_non_negative CHECK (hits >= 0),
  CONSTRAINT chk_rate_limit_key_non_empty CHECK (btrim(key) <> '')
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_reset_time
  ON rate_limit_buckets(reset_time);

-- 4. Cache estatístico compartilhado com epoch por modalidade (F-01)
CREATE TABLE IF NOT EXISTS statistics_cache_epochs (
  lottery_type_id INTEGER PRIMARY KEY REFERENCES lottery_types(id) ON DELETE CASCADE,
  epoch BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_stats_cache_epoch_non_negative CHECK (epoch >= 0)
);

CREATE TABLE IF NOT EXISTS statistics_cache_entries (
  cache_key TEXT PRIMARY KEY,
  lottery_type_id INTEGER NOT NULL REFERENCES lottery_types(id) ON DELETE CASCADE,
  epoch BIGINT NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  CONSTRAINT chk_stats_cache_epoch_entry_non_negative CHECK (epoch >= 0),
  CONSTRAINT chk_stats_cache_expiry_valid CHECK (expires_at >= created_at),
  CONSTRAINT chk_stats_cache_key_non_empty CHECK (btrim(cache_key) <> '')
);

CREATE INDEX IF NOT EXISTS idx_stats_cache_expires_at
  ON statistics_cache_entries(expires_at);

CREATE INDEX IF NOT EXISTS idx_stats_cache_lottery_epoch
  ON statistics_cache_entries(lottery_type_id, epoch);

CREATE INDEX IF NOT EXISTS idx_stats_cache_created_at
  ON statistics_cache_entries(created_at ASC, cache_key ASC);

-- 5. Histórico operacional de execuções da política de retenção (F-10)
CREATE TABLE IF NOT EXISTS retention_job_runs (
  id UUID PRIMARY KEY,
  job_type TEXT NOT NULL,
  status TEXT NOT NULL,
  triggered_by TEXT NOT NULL,
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  batch_size INTEGER NOT NULL,
  max_batches INTEGER NOT NULL,
  batches_processed INTEGER NOT NULL DEFAULT 0,
  soft_deleted_count INTEGER NOT NULL DEFAULT 0,
  purged_count INTEGER NOT NULL DEFAULT 0,
  ephemeral_cleaned_count INTEGER NOT NULL DEFAULT 0,
  last_cursor_id INTEGER,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  error_summary TEXT,
  CONSTRAINT chk_retention_job_type CHECK (
    job_type IN ('soft_delete_expired', 'purge_quarantined', 'ephemeral_state_cleanup', 'full_cycle')
  ),
  CONSTRAINT chk_retention_job_status CHECK (
    status IN ('running', 'completed', 'partial', 'failed')
  ),
  CONSTRAINT chk_retention_triggered_by CHECK (
    triggered_by IN ('cli_cron', 'admin_api')
  ),
  CONSTRAINT chk_retention_batch_size_range CHECK (batch_size >= 1 AND batch_size <= 500),
  CONSTRAINT chk_retention_max_batches_range CHECK (max_batches >= 1 AND max_batches <= 1000),
  CONSTRAINT chk_retention_counts_non_negative CHECK (
    batches_processed >= 0
    AND soft_deleted_count >= 0
    AND purged_count >= 0
    AND ephemeral_cleaned_count >= 0
  )
);

CREATE INDEX IF NOT EXISTS idx_retention_job_runs_type_started
  ON retention_job_runs(job_type, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_retention_job_runs_status
  ON retention_job_runs(status);

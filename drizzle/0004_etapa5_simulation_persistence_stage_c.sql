-- LOTUS AI — Etapa 5.4 — Fase 2
-- Migração 0004 — ETAPA C: Validação Final, Constraints, Chaves Estrangeiras Compostas e Gatilhos
--
-- ATENÇÃO:
-- - Somente deve ser executada APÓS a conclusão bem-sucedida das Etapas A e B.
-- - Aborta imediatamente (RAISE EXCEPTION) se houver NULL ou duplicidade em `public_id`,
--   NULL nos outros 4 campos de backfill honesto, status fora do domínio ou incompatibilidade
--   entre `rule_version_id`/`tariff_version_id` e `lottery_type_id`.
-- - NÃO aplica NOT NULL global nos 20 campos que permanecem nullable para registros legados.
-- - 100% idempotente.

-- 1. Validação bloqueante pré-constraint
DO $$
DECLARE
  v_null_public_id BIGINT;
  v_dup_public_id BIGINT;
  v_null_backfill BIGINT;
  v_bad_status BIGINT;
  v_bad_rule_fk BIGINT;
  v_bad_tariff_fk BIGINT;
BEGIN
  SELECT COUNT(*) INTO v_null_public_id
  FROM simulations
  WHERE public_id IS NULL;

  IF v_null_public_id > 0 THEN
    RAISE EXCEPTION 'Migração 0004 Etapa C abortada: % registro(s) com public_id IS NULL. Execute a Etapa B antes da Etapa C.', v_null_public_id;
  END IF;

  SELECT COUNT(*) - COUNT(DISTINCT public_id) INTO v_dup_public_id
  FROM simulations;

  IF v_dup_public_id > 0 THEN
    RAISE EXCEPTION 'Migração 0004 Etapa C abortada: % duplicidade(s) detectada(s) em public_id.', v_dup_public_id;
  END IF;

  SELECT COUNT(*) INTO v_null_backfill
  FROM simulations
  WHERE simulation_kind IS NULL
     OR execution_origin IS NULL
     OR reproducibility_level IS NULL
     OR updated_at IS NULL;

  IF v_null_backfill > 0 THEN
    RAISE EXCEPTION 'Migração 0004 Etapa C abortada: % registro(s) com campo obrigatório de backfill nulo.', v_null_backfill;
  END IF;

  SELECT COUNT(*) INTO v_bad_status
  FROM simulations
  WHERE status NOT IN ('planned', 'queued', 'running', 'completed', 'failed', 'deleted');

  IF v_bad_status > 0 THEN
    RAISE EXCEPTION 'Migração 0004 Etapa C abortada: % registro(s) com status fora do domínio permitido.', v_bad_status;
  END IF;

  SELECT COUNT(*) INTO v_bad_rule_fk
  FROM simulations s
  WHERE s.rule_version_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM lottery_rule_versions r
      WHERE r.id = s.rule_version_id
        AND r.lottery_type_id = s.lottery_type_id
    );

  IF v_bad_rule_fk > 0 THEN
    RAISE EXCEPTION 'Migração 0004 Etapa C abortada: % registro(s) com rule_version_id incompatível com lottery_type_id.', v_bad_rule_fk;
  END IF;

  SELECT COUNT(*) INTO v_bad_tariff_fk
  FROM simulations s
  WHERE s.tariff_version_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM lottery_tariff_versions t
      WHERE t.id = s.tariff_version_id
        AND t.lottery_type_id = s.lottery_type_id
    );

  IF v_bad_tariff_fk > 0 THEN
    RAISE EXCEPTION 'Migração 0004 Etapa C abortada: % registro(s) com tariff_version_id incompatível com lottery_type_id.', v_bad_tariff_fk;
  END IF;
END $$;

-- 2. Endurecimento NOT NULL e DEFAULTS exclusivamente nos 5 campos de backfill honesto
ALTER TABLE simulations
  ALTER COLUMN public_id SET NOT NULL,
  ALTER COLUMN simulation_kind SET NOT NULL,
  ALTER COLUMN simulation_kind SET DEFAULT 'legacy_unknown',
  ALTER COLUMN execution_origin SET NOT NULL,
  ALTER COLUMN execution_origin SET DEFAULT 'legacy',
  ALTER COLUMN reproducibility_level SET NOT NULL,
  ALTER COLUMN reproducibility_level SET DEFAULT 'unavailable',
  ALTER COLUMN updated_at SET NOT NULL,
  ALTER COLUMN updated_at SET DEFAULT NOW();

-- 3. Índices únicos e parciais de desempenho / retenção
CREATE UNIQUE INDEX IF NOT EXISTS uq_simulations_public_id
  ON simulations(public_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_simulations_user_engine_exec
  ON simulations(user_id, engine_execution_id)
  WHERE engine_execution_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_simulations_user_active
  ON simulations(user_id, created_at, id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_simulations_parent_id
  ON simulations(parent_simulation_id)
  WHERE parent_simulation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_simulations_retention_soft_delete
  ON simulations(retention_expires_at, id)
  WHERE deleted_at IS NULL AND status <> 'deleted' AND retention_expires_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_simulations_purge_eligible
  ON simulations(deleted_at, id)
  WHERE status = 'deleted' AND deleted_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_simulations_rule_version
  ON simulations(rule_version_id);

CREATE INDEX IF NOT EXISTS idx_simulations_tariff_version
  ON simulations(tariff_version_id);

-- 4. Chaves estrangeiras compostas por modalidade + autorreferência de simulações derivadas
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fk_simulations_rule_version_same_lottery'
      AND conrelid = to_regclass('simulations')
  ) THEN
    ALTER TABLE simulations
      ADD CONSTRAINT fk_simulations_rule_version_same_lottery
      FOREIGN KEY (rule_version_id, lottery_type_id)
      REFERENCES lottery_rule_versions(id, lottery_type_id)
      ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fk_simulations_tariff_version_same_lottery'
      AND conrelid = to_regclass('simulations')
  ) THEN
    ALTER TABLE simulations
      ADD CONSTRAINT fk_simulations_tariff_version_same_lottery
      FOREIGN KEY (tariff_version_id, lottery_type_id)
      REFERENCES lottery_tariff_versions(id, lottery_type_id)
      ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fk_simulations_parent_simulation'
      AND conrelid = to_regclass('simulations')
  ) THEN
    ALTER TABLE simulations
      ADD CONSTRAINT fk_simulations_parent_simulation
      FOREIGN KEY (parent_simulation_id)
      REFERENCES simulations(id)
      ON DELETE SET NULL;
  END IF;
END $$;

-- 5. Constraints CHECK com semântica estrita (sem brechas de NULL / UNKNOWN)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_simulations_simulation_kind'
      AND conrelid = to_regclass('simulations')
  ) THEN
    ALTER TABLE simulations
      ADD CONSTRAINT chk_simulations_simulation_kind
      CHECK (simulation_kind IN ('monte_carlo', 'compare', 'scenario_lab', 'legacy_unknown'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_simulations_execution_origin'
      AND conrelid = to_regclass('simulations')
  ) THEN
    ALTER TABLE simulations
      ADD CONSTRAINT chk_simulations_execution_origin
      CHECK (execution_origin IN ('legacy', 'receipt', 'reexecute'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_simulations_reproducibility_level'
      AND conrelid = to_regclass('simulations')
  ) THEN
    ALTER TABLE simulations
      ADD CONSTRAINT chk_simulations_reproducibility_level
      CHECK (reproducibility_level IN ('exact', 'limited', 'unavailable'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_simulations_status'
      AND conrelid = to_regclass('simulations')
  ) THEN
    ALTER TABLE simulations
      ADD CONSTRAINT chk_simulations_status
      CHECK (status IN ('planned', 'queued', 'running', 'completed', 'failed', 'deleted'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_simulations_deleted_state_consistency'
      AND conrelid = to_regclass('simulations')
  ) THEN
    ALTER TABLE simulations
      ADD CONSTRAINT chk_simulations_deleted_state_consistency
      CHECK (
        CASE
          WHEN status = 'deleted' THEN deleted_at IS NOT NULL
          ELSE deleted_at IS NULL
        END
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_simulations_no_self_parent'
      AND conrelid = to_regclass('simulations')
  ) THEN
    ALTER TABLE simulations
      ADD CONSTRAINT chk_simulations_no_self_parent
      CHECK (parent_simulation_id IS NULL OR parent_simulation_id <> id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_simulations_new_core_required'
      AND conrelid = to_regclass('simulations')
  ) THEN
    ALTER TABLE simulations
      ADD CONSTRAINT chk_simulations_new_core_required
      CHECK (
        execution_origin = 'legacy'
        OR (
          execution_origin IN ('receipt', 'reexecute')
          AND simulation_kind IN ('monte_carlo', 'compare', 'scenario_lab')
          AND rule_version_id IS NOT NULL
          AND normalized_parameters IS NOT NULL
          AND reference_date_utc IS NOT NULL
          AND cost_available IS NOT NULL
          AND engine_execution_id IS NOT NULL AND btrim(engine_execution_id) <> ''
          AND contract_version IS NOT NULL AND btrim(contract_version) <> ''
          AND engine_version IS NOT NULL AND btrim(engine_version) <> ''
          AND python_version IS NOT NULL AND btrim(python_version) <> ''
          AND python_implementation IS NOT NULL AND btrim(python_implementation) <> ''
          AND rng_algorithm IS NOT NULL AND btrim(rng_algorithm) <> ''
          AND rng_generator_id IS NOT NULL AND btrim(rng_generator_id) <> ''
          AND reproducibility_signature IS NOT NULL AND reproducibility_signature ~ '^[0-9a-f]{64}$'
          AND duration_ms IS NOT NULL AND duration_ms >= 0
          AND executed_at_utc IS NOT NULL
          AND retention_expires_at IS NOT NULL AND retention_expires_at >= executed_at_utc
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_simulations_new_tariff_required'
      AND conrelid = to_regclass('simulations')
  ) THEN
    ALTER TABLE simulations
      ADD CONSTRAINT chk_simulations_new_tariff_required
      CHECK (
        execution_origin = 'legacy'
        OR (
          execution_origin IN ('receipt', 'reexecute')
          AND (
            simulation_kind IS DISTINCT FROM 'scenario_lab'
            OR cost_available IS DISTINCT FROM true
            OR (
              tariff_version_id IS NOT NULL
              AND tariff_snapshot IS NOT NULL
              AND jsonb_typeof(tariff_snapshot) = 'object'
            )
          )
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_simulations_new_scenario_lab_ver'
      AND conrelid = to_regclass('simulations')
  ) THEN
    ALTER TABLE simulations
      ADD CONSTRAINT chk_simulations_new_scenario_lab_ver
      CHECK (
        execution_origin = 'legacy'
        OR (
          execution_origin IN ('receipt', 'reexecute')
          AND (
            simulation_kind IS DISTINCT FROM 'scenario_lab'
            OR (scenario_lab_version IS NOT NULL AND btrim(scenario_lab_version) <> '')
          )
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_simulations_new_completed_det_hash'
      AND conrelid = to_regclass('simulations')
  ) THEN
    ALTER TABLE simulations
      ADD CONSTRAINT chk_simulations_new_completed_det_hash
      CHECK (
        execution_origin = 'legacy'
        OR (
          execution_origin IN ('receipt', 'reexecute')
          AND (
            status IS DISTINCT FROM 'completed'
            OR (
              deterministic_result_sha256 IS NOT NULL
              AND deterministic_result_sha256 ~ '^[0-9a-f]{64}$'
              AND deterministic_hash_version IS NOT NULL
              AND btrim(deterministic_hash_version) <> ''
            )
          )
        )
      );
  END IF;
END $$;

-- 6. Constraints CHECK da tabela `simulation_results`
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_simulation_results_payload_object'
      AND conrelid = to_regclass('simulation_results')
  ) THEN
    ALTER TABLE simulation_results
      ADD CONSTRAINT chk_simulation_results_payload_object
      CHECK (jsonb_typeof(result_payload) = 'object');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_simulation_results_sha256_format'
      AND conrelid = to_regclass('simulation_results')
  ) THEN
    ALTER TABLE simulation_results
      ADD CONSTRAINT chk_simulation_results_sha256_format
      CHECK (result_payload_sha256 ~ '^[0-9a-f]{64}$');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_simulation_results_bytes_range'
      AND conrelid = to_regclass('simulation_results')
  ) THEN
    ALTER TABLE simulation_results
      ADD CONSTRAINT chk_simulation_results_bytes_range
      CHECK (result_payload_bytes > 0 AND result_payload_bytes <= 2097152);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_simulation_results_canon_version'
      AND conrelid = to_regclass('simulation_results')
  ) THEN
    ALTER TABLE simulation_results
      ADD CONSTRAINT chk_simulation_results_canon_version
      CHECK (btrim(canonicalization_version) <> '');
  END IF;
END $$;

-- 7. Gatilhos de integridade hierárquica (parent_simulation_id), imutabilidade e proteção de versões históricas

-- 7.1. Validação recursiva fail-closed para `simulations.parent_simulation_id` (ciclos, profundidade <= 100, mesmo usuário)
CREATE OR REPLACE FUNCTION fn_simulations_validate_parent()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_parent_user_id INTEGER;
  v_has_cycle BOOLEAN;
  v_max_depth INTEGER;
  v_owner_mismatch BOOLEAN;
  v_orphan_detected BOOLEAN;
BEGIN
  IF NEW.parent_simulation_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.parent_simulation_id IS NOT DISTINCT FROM OLD.parent_simulation_id THEN
    RETURN NEW;
  END IF;

  -- Serialização transacional por usuário (reentrante dentro da mesma transação)
  PERFORM pg_advisory_xact_lock(5401, NEW.user_id);

  IF NEW.id IS NOT NULL AND NEW.parent_simulation_id = NEW.id THEN
    RAISE EXCEPTION 'Autorreferência direta proibida em simulations.parent_simulation_id (id=%).', NEW.id;
  END IF;

  SELECT user_id INTO v_parent_user_id
  FROM simulations
  WHERE id = NEW.parent_simulation_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Simulação pai (id=%) inexistente.', NEW.parent_simulation_id;
  END IF;

  IF v_parent_user_id <> NEW.user_id THEN
    RAISE EXCEPTION 'Isolamento violado: simulação pai (id=%) pertence a outro usuário.', NEW.parent_simulation_id;
  END IF;

  WITH RECURSIVE chain AS (
    SELECT
      s.id,
      s.parent_simulation_id,
      s.user_id,
      1 AS depth,
      CASE
        WHEN NEW.id IS NOT NULL THEN ARRAY[NEW.id, s.id]
        ELSE ARRAY[s.id]
      END AS visited,
      FALSE AS has_cycle,
      (s.user_id <> NEW.user_id) AS owner_mismatch,
      FALSE AS orphan_detected
    FROM simulations s
    WHERE s.id = NEW.parent_simulation_id

    UNION ALL

    SELECT
      COALESCE(p.id, c.parent_simulation_id) AS id,
      p.parent_simulation_id,
      COALESCE(p.user_id, -1) AS user_id,
      c.depth + 1 AS depth,
      c.visited || c.parent_simulation_id AS visited,
      (c.parent_simulation_id = ANY(c.visited)) AS has_cycle,
      (p.id IS NOT NULL AND p.user_id <> NEW.user_id) AS owner_mismatch,
      (p.id IS NULL) AS orphan_detected
    FROM chain c
    LEFT JOIN simulations p ON p.id = c.parent_simulation_id
    WHERE c.parent_simulation_id IS NOT NULL
      AND NOT c.has_cycle
      AND NOT c.orphan_detected
      AND c.depth <= 100
  )
  SELECT
    BOOL_OR(has_cycle),
    MAX(depth),
    BOOL_OR(owner_mismatch),
    BOOL_OR(orphan_detected)
  INTO v_has_cycle, v_max_depth, v_owner_mismatch, v_orphan_detected
  FROM chain;

  IF COALESCE(v_has_cycle, FALSE) THEN
    RAISE EXCEPTION 'Ciclo detectado na cadeia parent_simulation_id.';
  END IF;

  IF COALESCE(v_orphan_detected, FALSE) THEN
    RAISE EXCEPTION 'Ancestral inexistente ou inconsistente na cadeia parent_simulation_id.';
  END IF;

  IF COALESCE(v_owner_mismatch, FALSE) THEN
    RAISE EXCEPTION 'Inconsistência de proprietário na cadeia parent_simulation_id.';
  END IF;

  IF COALESCE(v_max_depth, 0) > 100 THEN
    RAISE EXCEPTION 'Profundidade máxima (100) excedida na cadeia parent_simulation_id.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_simulations_parent_integrity ON simulations;
CREATE TRIGGER trg_simulations_parent_integrity
  BEFORE INSERT OR UPDATE ON simulations
  FOR EACH ROW
  EXECUTE FUNCTION fn_simulations_validate_parent();

-- 7.2. Máquina de estados e imutabilidade de `simulations`
-- Máquina de estados explícita:
--   planned   -> queued | deleted
--   queued    -> running | failed | deleted
--   running   -> completed | failed | deleted
--   completed -> deleted  (terminal de execução)
--   failed    -> deleted  (terminal de execução)
--   deleted   -> (terminal absoluto; exceto RI ON DELETE SET NULL após purga do pai)
--
-- Política de colunas:
-- - Identidade, parâmetros, seeds, versões, assinatura de reprodutibilidade, retenção e created_at são sempre imutáveis.
-- - `deterministic_result_sha256`, `deterministic_hash_version`, `summary_results`, `duration_ms` e `executed_at_utc`
--   são write-once: só podem deixar de ser NULL na transição `running -> completed`.
-- - `title` e `notes` podem ser editados enquanto `status <> 'deleted'`.
-- - `updated_at` não pode ser NULL nem retroceder; é avançado para NOW() quando omitido pelo chamador.
CREATE OR REPLACE FUNCTION fn_simulations_enforce_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_parent_ri_set_null BOOLEAN;
  v_is_completing BOOLEAN;
  v_transition_allowed BOOLEAN;
BEGIN
  -- Detecta ação referencial legítima ON DELETE SET NULL após remoção física do pai
  v_parent_ri_set_null := (
    OLD.parent_simulation_id IS NOT NULL
    AND NEW.parent_simulation_id IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM simulations WHERE id = OLD.parent_simulation_id
    )
  );

  -- Bloqueia alteração manual em parent_simulation_id
  IF NEW.parent_simulation_id IS DISTINCT FROM OLD.parent_simulation_id
     AND NOT v_parent_ri_set_null THEN
    RAISE EXCEPTION 'simulations.parent_simulation_id é imutável após a criação (exceto ON DELETE SET NULL na purga do pai).';
  END IF;

  -- Verifica imutabilidade absoluta das colunas de identidade, parâmetros, versões, assinatura e retenção
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.public_id IS DISTINCT FROM OLD.public_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.lottery_type_id IS DISTINCT FROM OLD.lottery_type_id
     OR NEW.rule_version_id IS DISTINCT FROM OLD.rule_version_id
     OR NEW.tariff_version_id IS DISTINCT FROM OLD.tariff_version_id
     OR NEW.simulation_kind IS DISTINCT FROM OLD.simulation_kind
     OR NEW.method IS DISTINCT FROM OLD.method
     OR NEW.iterations_count IS DISTINCT FROM OLD.iterations_count
     OR NEW.random_seed IS DISTINCT FROM OLD.random_seed
     OR NEW.derived_seeds IS DISTINCT FROM OLD.derived_seeds
     OR NEW.parameters IS DISTINCT FROM OLD.parameters
     OR NEW.normalized_parameters IS DISTINCT FROM OLD.normalized_parameters
     OR NEW.reference_date_utc IS DISTINCT FROM OLD.reference_date_utc
     OR NEW.cost_available IS DISTINCT FROM OLD.cost_available
     OR NEW.tariff_snapshot IS DISTINCT FROM OLD.tariff_snapshot
     OR NEW.engine_execution_id IS DISTINCT FROM OLD.engine_execution_id
     OR NEW.contract_version IS DISTINCT FROM OLD.contract_version
     OR NEW.engine_version IS DISTINCT FROM OLD.engine_version
     OR NEW.scenario_lab_version IS DISTINCT FROM OLD.scenario_lab_version
     OR NEW.python_version IS DISTINCT FROM OLD.python_version
     OR NEW.python_implementation IS DISTINCT FROM OLD.python_implementation
     OR NEW.rng_algorithm IS DISTINCT FROM OLD.rng_algorithm
     OR NEW.rng_generator_id IS DISTINCT FROM OLD.rng_generator_id
     OR NEW.reproducibility_signature IS DISTINCT FROM OLD.reproducibility_signature
     OR NEW.reproducibility_level IS DISTINCT FROM OLD.reproducibility_level
     OR NEW.execution_origin IS DISTINCT FROM OLD.execution_origin
     OR NEW.retention_expires_at IS DISTINCT FROM OLD.retention_expires_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Colunas imutáveis de simulations não podem ser alteradas após a persistência.';
  END IF;

  -- Após exclusão lógica, bloqueia qualquer mutação (exceto RI ON DELETE SET NULL do pai)
  IF OLD.status = 'deleted' THEN
    IF v_parent_ri_set_null
       AND NEW.status IS NOT DISTINCT FROM OLD.status
       AND NEW.deleted_at IS NOT DISTINCT FROM OLD.deleted_at
       AND NEW.deterministic_result_sha256 IS NOT DISTINCT FROM OLD.deterministic_result_sha256
       AND NEW.deterministic_hash_version IS NOT DISTINCT FROM OLD.deterministic_hash_version
       AND NEW.summary_results IS NOT DISTINCT FROM OLD.summary_results
       AND NEW.duration_ms IS NOT DISTINCT FROM OLD.duration_ms
       AND NEW.executed_at_utc IS NOT DISTINCT FROM OLD.executed_at_utc
       AND NEW.title IS NOT DISTINCT FROM OLD.title
       AND NEW.notes IS NOT DISTINCT FROM OLD.notes
       AND NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Simulação já excluída logicamente (status=deleted) não pode ser modificada ou restaurada.';
  END IF;

  -- Valida máquina de estados explícita
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    v_transition_allowed := (
      (OLD.status = 'planned'   AND NEW.status IN ('queued', 'deleted'))
      OR (OLD.status = 'queued'    AND NEW.status IN ('running', 'failed', 'deleted'))
      OR (OLD.status = 'running'   AND NEW.status IN ('completed', 'failed', 'deleted'))
      OR (OLD.status = 'completed' AND NEW.status = 'deleted')
      OR (OLD.status = 'failed'    AND NEW.status = 'deleted')
    );

    IF NOT COALESCE(v_transition_allowed, FALSE) THEN
      RAISE EXCEPTION 'Transição de status inválida em simulations (% -> %).', OLD.status, NEW.status;
    END IF;
  END IF;

  -- Campos de finalização: estritamente imutáveis, exceto preenchimento único (NULL -> valor) em running -> completed
  v_is_completing := (OLD.status = 'running' AND NEW.status = 'completed');

  IF (NEW.deterministic_result_sha256 IS DISTINCT FROM OLD.deterministic_result_sha256
      AND NOT (v_is_completing AND OLD.deterministic_result_sha256 IS NULL))
     OR (NEW.deterministic_hash_version IS DISTINCT FROM OLD.deterministic_hash_version
      AND NOT (v_is_completing AND OLD.deterministic_hash_version IS NULL))
     OR (NEW.summary_results IS DISTINCT FROM OLD.summary_results
      AND NOT (v_is_completing AND OLD.summary_results IS NULL))
     OR (NEW.duration_ms IS DISTINCT FROM OLD.duration_ms
      AND NOT (v_is_completing AND OLD.duration_ms IS NULL))
     OR (NEW.executed_at_utc IS DISTINCT FROM OLD.executed_at_utc
      AND NOT (v_is_completing AND OLD.executed_at_utc IS NULL)) THEN
    RAISE EXCEPTION 'Colunas de resultado/execução de simulations são imutáveis após a persistência (preenchimento único permitido apenas em running -> completed).';
  END IF;

  -- Impede modificar deleted_at se já preenchido
  IF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
    RAISE EXCEPTION 'simulations.deleted_at é imutável após preenchimento.';
  END IF;

  -- Garante consistência temporal de updated_at em qualquer mutação ativa
  IF NEW.updated_at IS NULL THEN
    RAISE EXCEPTION 'simulations.updated_at não pode ser nulo.';
  END IF;

  IF NEW.updated_at < OLD.updated_at THEN
    RAISE EXCEPTION 'simulations.updated_at não pode retroceder.';
  END IF;

  IF NOT v_parent_ri_set_null AND NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN
    NEW.updated_at := GREATEST(OLD.updated_at, NOW());
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_simulations_immutability ON simulations;
CREATE TRIGGER trg_simulations_immutability
  BEFORE UPDATE ON simulations
  FOR EACH ROW
  EXECUTE FUNCTION fn_simulations_enforce_immutability();

-- 7.3. Imutabilidade total de `simulation_results` e bloqueio de inserção fora de status='completed'
CREATE OR REPLACE FUNCTION fn_simulation_results_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Registros de simulation_results são estritamente imutáveis.';
END;
$$;

DROP TRIGGER IF EXISTS trg_simulation_results_immutability ON simulation_results;
CREATE TRIGGER trg_simulation_results_immutability
  BEFORE UPDATE ON simulation_results
  FOR EACH ROW
  EXECUTE FUNCTION fn_simulation_results_immutable();

-- Somente simulações com status = 'completed' podem receber seu payload final imutável.
-- FOR SHARE evita corrida com exclusão lógica concorrente.
CREATE OR REPLACE FUNCTION fn_simulation_results_check_simulation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_status TEXT;
BEGIN
  SELECT status INTO v_status
  FROM simulations
  WHERE id = NEW.simulation_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Simulação (id=%) inexistente para simulation_results.', NEW.simulation_id;
  END IF;

  IF v_status = 'deleted' THEN
    RAISE EXCEPTION 'Não é permitido inserir simulation_results para simulação excluída logicamente (id=%).', NEW.simulation_id;
  END IF;

  IF v_status <> 'completed' THEN
    RAISE EXCEPTION 'Não é permitido inserir simulation_results enquanto a simulação (id=%) está com status=%. Somente status=completed pode receber resultado final.', NEW.simulation_id, v_status;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_simulation_results_integrity ON simulation_results;
CREATE TRIGGER trg_simulation_results_integrity
  BEFORE INSERT ON simulation_results
  FOR EACH ROW
  EXECUTE FUNCTION fn_simulation_results_check_simulation();

-- 7.4. Proteção de versões históricas de regras e tarifas referenciadas por `simulations`
CREATE OR REPLACE FUNCTION fn_lottery_rule_versions_protect_referenced()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_is_referenced BOOLEAN;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM simulations WHERE rule_version_id = OLD.id
  ) INTO v_is_referenced;

  IF v_is_referenced OR OLD.is_locked THEN
    IF NEW.is_locked = FALSE AND OLD.is_locked = TRUE THEN
      RAISE EXCEPTION 'Não é permitido destravar (is_locked=false) uma versão de regra bloqueada ou referenciada por simulações (id=%).', OLD.id;
    END IF;

    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.lottery_type_id IS DISTINCT FROM OLD.lottery_type_id
       OR NEW.version_number IS DISTINCT FROM OLD.version_number
       OR NEW.min_numbers_to_choose IS DISTINCT FROM OLD.min_numbers_to_choose
       OR NEW.max_numbers_to_choose IS DISTINCT FROM OLD.max_numbers_to_choose
       OR NEW.number_universe_min IS DISTINCT FROM OLD.number_universe_min
       OR NEW.number_universe_max IS DISTINCT FROM OLD.number_universe_max
       OR NEW.drawn_numbers_count IS DISTINCT FROM OLD.drawn_numbers_count
       OR NEW.math_model_type IS DISTINCT FROM OLD.math_model_type
       OR NEW.prize_tiers_config IS DISTINCT FROM OLD.prize_tiers_config
       OR NEW.special_rules IS DISTINCT FROM OLD.special_rules
       OR NEW.extra_fields_config IS DISTINCT FROM OLD.extra_fields_config
       OR NEW.contest_structure IS DISTINCT FROM OLD.contest_structure
       OR NEW.valid_from IS DISTINCT FROM OLD.valid_from
       OR NEW.valid_to IS DISTINCT FROM OLD.valid_to
       OR NEW.official_source IS DISTINCT FROM OLD.official_source
       OR NEW.is_verified IS DISTINCT FROM OLD.is_verified
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Versão histórica de regra (id=%) está bloqueada ou referenciada por simulações e não pode ser alterada.', OLD.id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_lottery_rule_versions_protect_referenced ON lottery_rule_versions;
CREATE TRIGGER trg_lottery_rule_versions_protect_referenced
  BEFORE UPDATE ON lottery_rule_versions
  FOR EACH ROW
  EXECUTE FUNCTION fn_lottery_rule_versions_protect_referenced();

CREATE OR REPLACE FUNCTION fn_lottery_tariff_versions_protect_referenced()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_is_referenced BOOLEAN;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM simulations WHERE tariff_version_id = OLD.id
  ) INTO v_is_referenced;

  IF v_is_referenced THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.lottery_type_id IS DISTINCT FROM OLD.lottery_type_id
       OR NEW.version_number IS DISTINCT FROM OLD.version_number
       OR NEW.simple_bet_price_cents IS DISTINCT FROM OLD.simple_bet_price_cents
       OR NEW.currency IS DISTINCT FROM OLD.currency
       OR NEW.valid_from IS DISTINCT FROM OLD.valid_from
       OR NEW.valid_to IS DISTINCT FROM OLD.valid_to
       OR NEW.official_source IS DISTINCT FROM OLD.official_source
       OR NEW.source_url IS DISTINCT FROM OLD.source_url
       OR NEW.is_verified IS DISTINCT FROM OLD.is_verified
       OR NEW.notes IS DISTINCT FROM OLD.notes
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Versão histórica tarifária (id=%) está referenciada por simulações e não pode ser alterada.', OLD.id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_lottery_tariff_versions_protect_referenced ON lottery_tariff_versions;
CREATE TRIGGER trg_lottery_tariff_versions_protect_referenced
  BEFORE UPDATE ON lottery_tariff_versions
  FOR EACH ROW
  EXECUTE FUNCTION fn_lottery_tariff_versions_protect_referenced();

-- 7.5. Trava automática `is_locked = TRUE` na regra histórica ao ser vinculada por uma simulação
CREATE OR REPLACE FUNCTION fn_simulations_lock_rule_version()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.rule_version_id IS NOT NULL THEN
    UPDATE lottery_rule_versions
    SET is_locked = TRUE
    WHERE id = NEW.rule_version_id
      AND is_locked = FALSE;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_simulations_lock_rule_version ON simulations;
CREATE TRIGGER trg_simulations_lock_rule_version
  AFTER INSERT ON simulations
  FOR EACH ROW
  EXECUTE FUNCTION fn_simulations_lock_rule_version();

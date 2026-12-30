-- Etapa 6.2.1 — Acesso Privado Obrigatório (incremental, sem modificar migrations 0001–0005)
-- NÃO executar automaticamente em produção; testar primeiro em banco descartável com TEST_SQL_*.
--
-- Alterações:
-- 1. Define default 'pending' em users.status (acesso negado por padrão para novos usuários).
-- 2. Restringe users.status aos valores controlados ('pending', 'active', 'rejected', 'suspended')
--    somente se a constraint ainda não existir (idempotente).
-- 3. Cria tabela access_requests para registrar solicitações de acesso e revisões do super_admin.
--
-- Nota: Nenhum usuário existente é alterado automaticamente por esta migration.

ALTER TABLE users
  ALTER COLUMN status SET DEFAULT 'pending';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_users_status_allowed'
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT chk_users_status_allowed
      CHECK (status IN ('pending', 'active', 'rejected', 'suspended'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS access_requests (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  reviewed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  review_note TEXT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_access_requests_status_allowed
    CHECK (status IN ('pending', 'approved', 'rejected', 'revoked'))
);

CREATE INDEX IF NOT EXISTS idx_access_requests_status
  ON access_requests(status, requested_at DESC);

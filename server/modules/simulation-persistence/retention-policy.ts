import { and, gt, isNull, or, sql, type SQL } from 'drizzle-orm';
import { simulations } from '../../../src/db/schema.ts';

export const SIMULATION_RETENTION_DAYS = 365;
export const SIMULATION_SOFT_DELETE_QUARANTINE_DAYS = 30;
export const SIMULATION_RETENTION_BATCH_SIZE = 500;
export const SIMULATION_ACTIVE_QUOTA_PER_USER = 200;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Calcula `retention_expires_at` = `executed_at_utc + 365 dias` para novas simulações.
 * Nunca deve ser usado para inventar prazo de retenção em registros legados (`NULL`).
 */
export function computeRetentionExpiresAt(executedAtUtc: Date): Date {
  if (!(executedAtUtc instanceof Date) || Number.isNaN(executedAtUtc.getTime())) {
    throw new Error('executedAtUtc inválido para cálculo de retenção.');
  }
  return new Date(executedAtUtc.getTime() + SIMULATION_RETENTION_DAYS * MS_PER_DAY);
}

/**
 * Predicado canônico unificado de simulação ATIVA para listagem, detalhe, cota e perfil.
 * Registros legados com `retention_expires_at IS NULL` NÃO expiram automaticamente.
 */
export function activeSimulationPredicate(): SQL | undefined {
  return and(
    isNull(simulations.deletedAt),
    or(isNull(simulations.retentionExpiresAt), gt(simulations.retentionExpiresAt, sql`NOW()`))
  );
}

/**
 * Job 1 — Exclusão Lógica de registros expirados (lote de até 500, `FOR UPDATE SKIP LOCKED`).
 * Registros legados com `retention_expires_at IS NULL` NUNCA são selecionados.
 * Ordenação alinhada ao índice parcial `idx_simulations_retention_soft_delete(retention_expires_at, id)`.
 */
export const SELECT_EXPIRED_FOR_SOFT_DELETE_SQL = `
  SELECT id, user_id, public_id, retention_expires_at
  FROM simulations
  WHERE deleted_at IS NULL
    AND status IS DISTINCT FROM 'deleted'
    AND retention_expires_at IS NOT NULL
    AND retention_expires_at <= NOW()
  ORDER BY retention_expires_at ASC, id ASC
  LIMIT ${SIMULATION_RETENTION_BATCH_SIZE}
  FOR UPDATE SKIP LOCKED
`;

/**
 * Job 2 — Purga Física EXCLUSIVAMENTE após 30 dias da exclusão lógica.
 * Nunca remove registros apenas porque `retention_expires_at` expirou.
 * Ordenação alinhada ao índice parcial `idx_simulations_purge_eligible(deleted_at, id)`.
 */
export const SELECT_SOFT_DELETED_FOR_PURGE_SQL = `
  SELECT id
  FROM simulations
  WHERE status = 'deleted'
    AND deleted_at IS NOT NULL
    AND deleted_at <= NOW() - INTERVAL '${SIMULATION_SOFT_DELETE_QUARANTINE_DAYS} days'
  ORDER BY deleted_at ASC, id ASC
  LIMIT ${SIMULATION_RETENTION_BATCH_SIZE}
  FOR UPDATE SKIP LOCKED
`;

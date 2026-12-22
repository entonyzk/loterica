import type { Pool, PoolClient } from 'pg';

/**
 * Namespace centralizado de advisory locks da Etapa 5.5.1-C.
 * Evita colisões com namespaces já existentes:
 * - 5401: fn_simulations_validate_parent() (migração 0004)
 * - 5403: ADVISORY_LOCK_USER_QUOTA_NS (history-service.ts)
 */
export const ETAPA_551C_LOCK_NAMESPACE = 5510;

export const ETAPA_551C_LOCK_KEYS = {
  RETENTION_JOB: 1,
  CONCURRENCY_SIMULATIONS: 11,
  CONCURRENCY_PYTHON_MATH: 12,
  RECEIPT_STORE: 20,
  STATISTICS_CACHE: 30,
} as const;

export type SessionAdvisoryLockResult<T> =
  | { acquired: true; value: T }
  | { acquired: false };

/**
 * Executa uma operação crítica sob advisory lock de sessão em conexão dedicada.
 * Garante unlock e liberação da conexão mesmo em caso de exceção.
 */
export async function withSessionAdvisoryLock<T>(
  pool: Pick<Pool, 'connect'>,
  namespace: number,
  key: number,
  fn: (client: PoolClient) => Promise<T>
): Promise<SessionAdvisoryLockResult<T>> {
  const client = await pool.connect();
  let lockAcquired = false;
  let releaseWithError: Error | undefined;

  try {
    const lockRes = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1::int, $2::int) AS locked',
      [namespace, key]
    );
    lockAcquired = Boolean(lockRes.rows[0]?.locked);

    if (!lockAcquired) {
      return { acquired: false };
    }

    const value = await fn(client);
    return { acquired: true, value };
  } catch (err) {
    throw err;
  } finally {
    if (lockAcquired) {
      try {
        await client.query('SELECT pg_advisory_unlock($1::int, $2::int)', [namespace, key]);
      } catch (unlockErr) {
        releaseWithError =
          unlockErr instanceof Error ? unlockErr : new Error('Failed to release advisory lock');
        console.error(
          `[advisory-lock] Unlock failed for (${namespace}, ${key}):`,
          unlockErr instanceof Error ? unlockErr.message : String(unlockErr)
        );
      }
    }
    client.release(releaseWithError);
  }
}

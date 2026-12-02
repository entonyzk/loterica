import { assertTestDatabaseReady, createPool, isValidTestDatabaseName } from '../../src/db/index.ts';

/**
 * Garante em tempo de execução que a suíte de integração está conectada
 * EXCLUSIVAMENTE a um banco PostgreSQL descartável de testes (ex.: `lotus_ai_test`),
 * nunca a produção, staging ou desenvolvimento compartilhado.
 */
export async function assertExclusiveDisposableTestDatabase(): Promise<{
  host: string;
  database: string;
  user: string;
}> {
  const creds = assertTestDatabaseReady();
  const pool = createPool();
  const client = await pool.connect();
  try {
    const res = await client.query<{ current_db: string }>(
      'SELECT current_database() AS current_db'
    );
    const activeDb = res.rows[0]?.current_db;
    if (!isValidTestDatabaseName(activeDb) || activeDb !== creds.database) {
      throw new Error(
        `[DB_TEST_GUARD] Banco conectado ("${activeDb}") não corresponde a um banco exclusivo de teste válido ("${creds.database}"). Execução abortada.`
      );
    }
    return {
      host: creds.host,
      database: activeDb,
      user: creds.user,
    };
  } finally {
    client.release();
  }
}

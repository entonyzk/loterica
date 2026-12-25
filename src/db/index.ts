import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
  var _postgresPoolKey: string | undefined;
  var _postgresDb: NodePgDatabase<typeof schema> | undefined;
}

export interface DatabaseCredentials {
  host: string | undefined;
  user: string | undefined;
  password: string | undefined;
  database: string | undefined;
}

/**
 * Valida se o nome do banco de dados identifica explicitamente um ambiente de teste isolado
 * (preferencialmente com sufixo `_test`, como `lotus_ai_test`).
 * Bloqueia qualquer nome de produção, staging ou desenvolvimento compartilhado.
 */
export function isValidTestDatabaseName(databaseName: string | undefined): boolean {
  if (!databaseName) return false;
  const normalized = databaseName.trim();
  if (!normalized) return false;

  if (/(^|[_-])(prod|production|staging|dev|development)([_-]|$)/i.test(normalized)) {
    return false;
  }

  return /_test$/i.test(normalized) || /(^|[_-])test([_-]|$)/i.test(normalized);
}

/**
 * Resolve credenciais de conexão com isolamento estrito:
 * - Em `NODE_ENV=test`, lê EXCLUSIVAMENTE `TEST_SQL_*` e nunca recorre a `SQL_*`.
 * - Fora de `NODE_ENV=test`, lê `SQL_*`.
 */
export function resolveDatabaseCredentials(): DatabaseCredentials {
  const isTestEnv = process.env.NODE_ENV === 'test';
  if (isTestEnv) {
    return {
      host: process.env.TEST_SQL_HOST?.trim() || undefined,
      user: process.env.TEST_SQL_USER?.trim() || undefined,
      password:
        process.env.TEST_SQL_PASSWORD !== undefined && process.env.TEST_SQL_PASSWORD !== ''
          ? process.env.TEST_SQL_PASSWORD
          : undefined,
      database: process.env.TEST_SQL_DB_NAME?.trim() || undefined,
    };
  }

  return {
    host: process.env.SQL_HOST?.trim() || undefined,
    user: process.env.SQL_USER?.trim() || undefined,
    password:
      process.env.SQL_PASSWORD !== undefined && process.env.SQL_PASSWORD !== ''
        ? process.env.SQL_PASSWORD
        : undefined,
    database: process.env.SQL_DB_NAME?.trim() || undefined,
  };
}

/**
 * Garante que o ambiente `NODE_ENV=test` possui todas as variáveis `TEST_SQL_*`
 * obrigatórias e aponta exclusivamente para um banco explícito de teste (`*_test`).
 * Interrompe a execução imediatamente antes de inicializar qualquer pool.
 */
export function assertTestDatabaseReady(): {
  host: string;
  user: string;
  password: string;
  database: string;
} {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error(
      `[DB_TEST_GUARD] Testes de integração exigem NODE_ENV=test (atual: "${process.env.NODE_ENV ?? 'undefined'}").`
    );
  }

  const creds = resolveDatabaseCredentials();
  const missing: string[] = [];
  if (!creds.host) missing.push('TEST_SQL_HOST');
  if (!creds.database) missing.push('TEST_SQL_DB_NAME');
  if (!creds.user) missing.push('TEST_SQL_USER');
  if (!creds.password) missing.push('TEST_SQL_PASSWORD');

  if (missing.length > 0) {
    throw new Error(
      `[DB_TEST_GUARD] Credenciais do PostgreSQL de teste ausentes em NODE_ENV=test: ${missing.join(', ')}. O fallback para SQL_* (produção/desenvolvimento) é estritamente proibido.`
    );
  }

  if (!isValidTestDatabaseName(creds.database)) {
    throw new Error(
      `[DB_TEST_GUARD] Nome de banco inválido para testes ("${creds.database}"). TEST_SQL_DB_NAME deve conter identificador explícito de teste (ex.: terminar em "_test", como "lotus_ai_test").`
    );
  }

  return creds as {
    host: string;
    user: string;
    password: string;
    database: string;
  };
}

export class DatabaseNotConfiguredError extends Error {
  public readonly statusCode = 503;
  public readonly code = 'DATABASE_NOT_CONFIGURED';
  public readonly missingVars: string[];

  constructor(missingVars: string[]) {
    super(
      `Banco de dados PostgreSQL não configurado. Variáveis ausentes: ${missingVars.join(', ')}.`
    );
    this.name = 'DatabaseNotConfiguredError';
    this.missingVars = missingVars;
  }
}

export function isDatabaseUnavailableError(error: unknown): boolean {
  if (error instanceof DatabaseNotConfiguredError) return true;
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; message?: unknown; cause?: unknown };
  const code = typeof candidate.code === 'string' ? candidate.code : '';
  if (
    code === 'DATABASE_NOT_CONFIGURED' ||
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'ETIMEDOUT' ||
    code === 'EHOSTUNREACH' ||
    code === 'ECONNRESET' ||
    code === '57P01' ||
    code === '57P03' ||
    code === '08001' ||
    code === '08006' ||
    code === '28P01' ||
    code === '3D000'
  ) {
    return true;
  }
  if (candidate.cause && candidate.cause !== error) {
    return isDatabaseUnavailableError(candidate.cause);
  }
  return false;
}

export function hasDatabaseCredentials(): boolean {
  const creds = resolveDatabaseCredentials();
  if (!creds.host || !creds.user || !creds.password || !creds.database) {
    return false;
  }
  if (process.env.NODE_ENV === 'test') {
    return isValidTestDatabaseName(creds.database);
  }
  return true;
}

export const createPool = () => {
  const isTestEnv = process.env.NODE_ENV === 'test';
  const creds = isTestEnv ? assertTestDatabaseReady() : resolveDatabaseCredentials();

  if (!isTestEnv) {
    const missing: string[] = [];
    if (!creds.host) missing.push('SQL_HOST');
    if (!creds.database) missing.push('SQL_DB_NAME');
    if (!creds.user) missing.push('SQL_USER');
    if (!creds.password) missing.push('SQL_PASSWORD');
    if (missing.length > 0) {
      throw new DatabaseNotConfiguredError(missing);
    }
  }

  const poolKey = `${process.env.NODE_ENV ?? 'default'}|${creds.host ?? ''}|${creds.database ?? ''}|${creds.user ?? ''}`;

  if (!global._postgresPool || global._postgresPoolKey !== poolKey) {
    if (global._postgresPool) {
      void global._postgresPool.end().catch(() => undefined);
      global._postgresDb = undefined;
    }

    global._postgresPool = new Pool({
      host: creds.host,
      user: creds.user,
      password: creds.password,
      database: creds.database,
      max: 10,
      connectionTimeoutMillis: 15000,
    });
    global._postgresPoolKey = poolKey;

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

export function getDb(): NodePgDatabase<typeof schema> {
  const pool = createPool();
  if (!global._postgresDb) {
    global._postgresDb = drizzle(pool, { schema });
  }
  return global._postgresDb;
}

/**
 * Instância Drizzle inicializada sob demanda.
 * Em `NODE_ENV=test`, qualquer acesso que tente abrir conexão exige `TEST_SQL_*` válidos
 * e banco explícito `*_test`, impedindo conexão acidental com `SQL_*`.
 */
export const db: NodePgDatabase<typeof schema> = new Proxy(
  {} as NodePgDatabase<typeof schema>,
  {
    get(_target, prop) {
      const instance = getDb();
      const value = Reflect.get(instance, prop, instance);
      return typeof value === 'function' ? value.bind(instance) : value;
    },
  }
);

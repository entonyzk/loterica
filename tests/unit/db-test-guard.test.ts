import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  assertTestDatabaseReady,
  createPool,
  db,
  hasDatabaseCredentials,
  isValidTestDatabaseName,
  resolveDatabaseCredentials,
} from '../../src/db/index.ts';

const TRACKED_ENV_KEYS = [
  'NODE_ENV',
  'SQL_HOST',
  'SQL_USER',
  'SQL_PASSWORD',
  'SQL_DB_NAME',
  'TEST_SQL_HOST',
  'TEST_SQL_USER',
  'TEST_SQL_PASSWORD',
  'TEST_SQL_DB_NAME',
] as const;

describe('Unitários — Proteção de Credenciais e Banco de Testes (src/db/index.ts)', () => {
  const backupEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of TRACKED_ENV_KEYS) {
      backupEnv[k] = process.env[k];
      delete process.env[k];
    }
  });

  afterEach(() => {
    for (const k of TRACKED_ENV_KEYS) {
      if (backupEnv[k] === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = backupEnv[k];
      }
    }
  });

  it('nunca recorre a SQL_* quando NODE_ENV=test e TEST_SQL_* estão ausentes', () => {
    process.env.NODE_ENV = 'test';
    process.env.SQL_HOST = 'prod-postgres.internal';
    process.env.SQL_USER = 'prod_user';
    process.env.SQL_PASSWORD = 'prod_secret_value';
    process.env.SQL_DB_NAME = 'lotus_ai_production';

    const resolved = resolveDatabaseCredentials();
    expect(resolved).toEqual({
      host: undefined,
      user: undefined,
      password: undefined,
      database: undefined,
    });
    expect(hasDatabaseCredentials()).toBe(false);

    expect(() => assertTestDatabaseReady()).toThrowError(
      /TEST_SQL_HOST.*TEST_SQL_DB_NAME.*TEST_SQL_USER.*TEST_SQL_PASSWORD/
    );
    expect(() => createPool()).toThrowError(/fallback para SQL_\* .*proibido/i);
    expect(() => db.select()).toThrowError(/DB_TEST_GUARD/);
  });

  it('exige todas as 4 variáveis TEST_SQL_* individualmente em NODE_ENV=test', () => {
    process.env.NODE_ENV = 'test';
    process.env.TEST_SQL_HOST = '127.0.0.1';
    process.env.TEST_SQL_DB_NAME = 'lotus_ai_test';
    process.env.TEST_SQL_USER = 'lotus_test';
    // Falta TEST_SQL_PASSWORD

    expect(hasDatabaseCredentials()).toBe(false);
    expect(() => assertTestDatabaseReady()).toThrowError(/TEST_SQL_PASSWORD/);
    expect(() => createPool()).toThrowError(/TEST_SQL_PASSWORD/);
  });

  it('rejeita TEST_SQL_DB_NAME sem identificador explícito de teste ou com nome de produção/desenvolvimento', () => {
    expect(isValidTestDatabaseName('lotus_ai_test')).toBe(true);
    expect(isValidTestDatabaseName('lotus_test')).toBe(true);
    expect(isValidTestDatabaseName('test_lotus_ai')).toBe(true);

    expect(isValidTestDatabaseName('lotus_ai')).toBe(false);
    expect(isValidTestDatabaseName('lotus_ai_prod')).toBe(false);
    expect(isValidTestDatabaseName('cloud_sql_development_database')).toBe(false);
    expect(isValidTestDatabaseName('lotus_staging_test')).toBe(false);

    process.env.NODE_ENV = 'test';
    process.env.TEST_SQL_HOST = '127.0.0.1';
    process.env.TEST_SQL_USER = 'lotus_test';
    process.env.TEST_SQL_PASSWORD = 'test_only_value';
    process.env.TEST_SQL_DB_NAME = 'cloud_sql_development_database';

    expect(hasDatabaseCredentials()).toBe(false);
    expect(() => assertTestDatabaseReady()).toThrowError(/identificador explícito de teste/);
    expect(() => createPool()).toThrowError(/identificador explícito de teste/);
  });

  it('aceita configuração completa e válida de banco isolado terminado em _test', () => {
    process.env.NODE_ENV = 'test';
    process.env.TEST_SQL_HOST = '127.0.0.1';
    process.env.TEST_SQL_USER = 'lotus_test';
    process.env.TEST_SQL_PASSWORD = 'test_only_value';
    process.env.TEST_SQL_DB_NAME = 'lotus_ai_test';

    expect(hasDatabaseCredentials()).toBe(true);
    expect(assertTestDatabaseReady()).toEqual({
      host: '127.0.0.1',
      user: 'lotus_test',
      password: 'test_only_value',
      database: 'lotus_ai_test',
    });
  });
});

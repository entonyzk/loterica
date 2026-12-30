/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.ts';
import {
  buildEnvironmentDiagnostics,
  buildSanitizedMathEngineHealth,
  resolveLogLevel,
} from '../../server/config/environment-diagnostics.ts';
import {
  MathEngineError,
  buildPythonServiceAuthHeaders,
  checkPythonEngineHealth,
  getMathEngineSimulationTimeoutMs,
  getMathEngineTimeoutMs,
  resolvePythonBaseUrl,
} from '../../server/modules/math-bridge/client.ts';
import { DatabaseNotConfiguredError, createPool, isDatabaseUnavailableError } from '../../src/db/index.ts';
import * as usersDb from '../../src/db/users.ts';
import { adminAuth } from '../../src/lib/firebase-admin.ts';
import { OverviewDashboard } from '../../src/modules/ui/OverviewDashboard.tsx';

vi.mock('../../src/modules/auth/AuthContext', () => ({
  useAuth: () => ({
    firebaseUser: { uid: 'uid-diag', email: 'diag@lotus.local' },
    profile: {
      id: 1,
      uid: 'uid-diag',
      name: 'Diagnostico',
      email: 'diag@lotus.local',
      role: 'user',
      status: 'active',
      createdAt: '2025-01-01T00:00:00.000Z',
      updatedAt: '2025-01-01T00:00:00.000Z',
    },
    activity: null,
    idToken: 'mock-diag-token',
    loading: false,
    authError: null,
    accessStatus: 'active',
    accessRequest: null,
    signInWithGoogle: async () => undefined,
    logout: async () => undefined,
    refreshProfile: async () => undefined,
    submitAccessRequest: async () => undefined,
    getFreshIdToken: async () => 'mock-diag-token',
    authFetch: (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init),
  }),
}));

async function startTempServer() {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Etapa 5.5.1-C — Diagnóstico de ambiente e inicialização sem serviços externos', () => {
  it('GET /api/health responde 200 em NODE_ENV=development mesmo sem SQL_*, GEMINI_API_KEY ou motor Python', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('VITEST', '');
    vi.stubEnv('SQL_HOST', '');
    vi.stubEnv('SQL_DB_NAME', '');
    vi.stubEnv('SQL_USER', '');
    vi.stubEnv('SQL_PASSWORD', '');
    vi.stubEnv('GEMINI_API_KEY', '');
    vi.stubEnv('MATH_ENGINE_URL', '');
    vi.stubEnv('MATH_ENGINE_INTERNAL_TOKEN', '');

    const srv = await startTempServer();
    try {
      const healthRes = await fetch(`${srv.baseUrl}/api/health`);
      expect(healthRes.status).toBe(200);
      const body = await healthRes.json();

      expect(body.environmentSummary.uiCanStart).toBe(true);
      expect(body.environmentSummary.backendOperational).toBe(true);
      expect(Array.isArray(body.services)).toBe(true);

      const byId = new Map(body.services.map((s: { id: string; state: string }) => [s.id, s]));
      expect((byId.get('frontend') as { state: string }).state).toBe('ready');
      expect((byId.get('backend') as { state: string }).state).toBe('ready');
      expect((byId.get('postgresql') as { state: string }).state).toBe('not_configured');
      expect((byId.get('gemini') as { state: string }).state).toBe('not_configured');
      expect((byId.get('math_engine') as { state: string }).state).toBe('not_configured');

      // Sem SQL_* em runtime real, o rate limiter compartilhado em PostgreSQL falha fechado com 503 antes da rota
      const lotteriesRes = await fetch(`${srv.baseUrl}/api/lotteries`);
      expect(lotteriesRes.status).toBe(503);
    } finally {
      await srv.close();
    }
  });

  it('/api/health e /api/docs/openapi.json nunca expõem segredos, senhas, tokens ou URL bruta do motor Python', async () => {
    const geminiCanary = 'CANARY_GEMINI_SECRET_999';
    const tokenCanary = 'CANARY_PYTHON_INTERNAL_TOKEN_0123456789ABCDEF';
    const pgPassCanary = 'CANARY_PG_PASSWORD_XYZ';
    const pgHostCanary = 'canary-db.internal.local';
    const mathUrlCanary = 'http://canary-math-host:9999/secret-path';

    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('SQL_HOST', pgHostCanary);
    vi.stubEnv('SQL_DB_NAME', 'lotus_canary');
    vi.stubEnv('SQL_USER', 'lotus_canary_user');
    vi.stubEnv('SQL_PASSWORD', pgPassCanary);
    vi.stubEnv('GEMINI_API_KEY', geminiCanary);
    vi.stubEnv('MATH_ENGINE_URL', mathUrlCanary);
    vi.stubEnv('MATH_ENGINE_INTERNAL_TOKEN', tokenCanary);

    const verifySpy = vi.spyOn(adminAuth, 'verifyIdToken').mockResolvedValue({
      uid: 'uid-openapi-check',
      email: 'openapi@lotus.test',
      email_verified: true,
    } as never);
    const userSpy = vi.spyOn(usersDb, 'getOrCreateUser').mockResolvedValue({
      id: 1,
      uid: 'uid-openapi-check',
      name: 'OpenAPI Checker',
      email: 'openapi@lotus.test',
      status: 'active',
      role: 'user',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const srv = await startTempServer();
    try {
      const unauthOpenApi = await fetch(`${srv.baseUrl}/api/docs/openapi.json`);
      expect(unauthOpenApi.status).toBe(401);

      const [healthRes, openapiRes] = await Promise.all([
        fetch(`${srv.baseUrl}/api/health`),
        fetch(`${srv.baseUrl}/api/docs/openapi.json`, {
          headers: { Authorization: 'Bearer valid-openapi-token' },
        }),
      ]);
      expect(healthRes.status).toBe(200);
      expect(openapiRes.status).toBe(200);

      const healthText = await healthRes.text();
      const openapiText = await openapiRes.text();

      for (const secret of [geminiCanary, tokenCanary, pgPassCanary, pgHostCanary, mathUrlCanary]) {
        expect(healthText).not.toContain(secret);
        expect(openapiText).not.toContain(secret);
      }

      const healthJson = JSON.parse(healthText);
      expect(healthJson.mathEngine.configured).toBe(true);
      expect(healthJson.mathEngine.authTokenConfigured).toBe(true);
      expect(healthJson.mathEngine.configuredUrl).toBeUndefined();
      verifySpy.mockRestore();
      userSpy.mockRestore();
    } finally {
      await srv.close();
    }
  });

  it('classifica corretamente estados parciais e inválidos para PostgreSQL e motor Python', () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('SQL_HOST', 'localhost');
    vi.stubEnv('SQL_DB_NAME', '');
    vi.stubEnv('SQL_USER', '');
    vi.stubEnv('SQL_PASSWORD', '');
    vi.stubEnv('MATH_ENGINE_URL', 'http://127.0.0.1:8000');
    vi.stubEnv('MATH_ENGINE_INTERNAL_TOKEN', '');

    const partial = buildEnvironmentDiagnostics();
    const pgPartial = partial.services.find((s) => s.id === 'postgresql');
    const mathPartial = partial.services.find((s) => s.id === 'math_engine');
    expect(pgPartial?.state).toBe('partial');
    expect(pgPartial?.missingEnvVars).toEqual(['SQL_DB_NAME', 'SQL_USER', 'SQL_PASSWORD']);
    expect(mathPartial?.state).toBe('partial');
    expect(mathPartial?.missingEnvVars).toEqual(['MATH_ENGINE_INTERNAL_TOKEN']);

    vi.stubEnv('MATH_ENGINE_INTERNAL_TOKEN', 'curto-demais');
    const misconfigToken = buildEnvironmentDiagnostics();
    expect(misconfigToken.services.find((s) => s.id === 'math_engine')?.state).toBe('misconfigured');
    expect(buildSanitizedMathEngineHealth().authTokenConfigured).toBe(false);

    vi.stubEnv('MATH_ENGINE_URL', 'ftp://invalido');
    vi.stubEnv('MATH_ENGINE_INTERNAL_TOKEN', 'token-valido-com-mais-de-trinta-e-dois-caracteres-1234');
    const misconfigUrl = buildEnvironmentDiagnostics();
    expect(misconfigUrl.services.find((s) => s.id === 'math_engine')?.state).toBe('misconfigured');
    expect(buildSanitizedMathEngineHealth().configured).toBe(false);
  });

  it('createPool() falha de forma explícita sem credenciais SQL_* fora de NODE_ENV=test', () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('SQL_HOST', '');
    vi.stubEnv('SQL_DB_NAME', '');
    vi.stubEnv('SQL_USER', '');
    vi.stubEnv('SQL_PASSWORD', '');

    expect(() => createPool()).toThrow(DatabaseNotConfiguredError);
    expect(isDatabaseUnavailableError(new DatabaseNotConfiguredError(['SQL_HOST']))).toBe(true);
    expect(isDatabaseUnavailableError({ code: 'ECONNREFUSED' })).toBe(true);
  });

  it('OverviewDashboard renderiza diagnóstico por serviço e métricas "—" quando PostgreSQL não está configurado', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/health')) {
        return new Response(
          JSON.stringify({
            status: 'operational',
            stage: 'Etapa 5.5.1',
            database: 'postgresql-cloudsql',
            axiom: 'Axioma preservado.',
            mathEngine: {
              mode: 'python-fastapi',
              configured: false,
              authTokenConfigured: false,
              availableInLocalSandbox: false,
              reason: 'Não configurado.',
            },
            aiLayer: {
              provider: 'gemini',
              configured: false,
              isolatedFromMathCalculations: true,
            },
            environmentSummary: {
              uiCanStart: true,
              backendOperational: true,
              optionalServicesConfigured: 1,
              optionalServicesTotal: 4,
              missingExternalServices: ['postgresql', 'gemini', 'math_engine'],
            },
            services: [
              {
                id: 'postgresql',
                name: 'Banco de Dados PostgreSQL',
                state: 'not_configured',
                configured: false,
                requiredForUiStartup: false,
                requiredEnvVars: ['SQL_HOST', 'SQL_DB_NAME', 'SQL_USER', 'SQL_PASSWORD'],
                missingEnvVars: ['SQL_HOST', 'SQL_DB_NAME', 'SQL_USER', 'SQL_PASSWORD'],
                affectedFeatures: ['Catálogo de modalidades'],
                configurationInstruction: 'Defina SQL_HOST, SQL_DB_NAME, SQL_USER e SQL_PASSWORD.',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(
        JSON.stringify({
          error: 'DATABASE_NOT_CONFIGURED',
          message: 'Banco de dados PostgreSQL não configurado neste ambiente.',
        }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      );
    });

    render(React.createElement(OverviewDashboard, { onNavigate: () => undefined }));

    await waitFor(() => {
      expect(screen.getByText('Diagnóstico de Ambiente')).toBeInTheDocument();
      expect(screen.getByText('Banco de Dados PostgreSQL')).toBeInTheDocument();
    });

    expect(screen.getByText('Não configurado')).toBeInTheDocument();
    expect(screen.getByText('PostgreSQL não conectado')).toBeInTheDocument();
    expect(screen.getByText('1/4 serviços externos configurados')).toBeInTheDocument();
    expect(
      screen.getByText('Banco de dados PostgreSQL não configurado neste ambiente.')
    ).toBeInTheDocument();
  });

  it('aplica defaults de LOG_LEVEL=info, timeouts 5000/30000 e não expõe BOOTSTRAP_ADMIN_EMAIL', async () => {
    vi.stubEnv('LOG_LEVEL', '');
    expect(resolveLogLevel()).toBe('info');
    vi.stubEnv('LOG_LEVEL', 'invalido');
    expect(resolveLogLevel()).toBe('info');
    vi.stubEnv('LOG_LEVEL', 'WARN');
    expect(resolveLogLevel()).toBe('warn');

    vi.stubEnv('MATH_ENGINE_TIMEOUT_MS', '');
    vi.stubEnv('MATH_ENGINE_SIMULATION_TIMEOUT_MS', '');
    expect(getMathEngineTimeoutMs()).toBe(5000);
    expect(getMathEngineSimulationTimeoutMs()).toBe(30000);

    const bootstrapCanary = 'admin-canary@internal.example';
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('BOOTSTRAP_ADMIN_EMAIL', bootstrapCanary);
    vi.stubEnv('CORS_ORIGIN', '');

    const srv = await startTempServer();
    try {
      const res = await fetch(`${srv.baseUrl}/api/health`);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain(bootstrapCanary);
      const json = JSON.parse(text);
      expect(json.runtimeConfig.logLevel).toBe('warn');
      expect(json.runtimeConfig.bootstrapAdminEmailConfigured).toBe(true);
      expect(json.runtimeConfig.corsOriginsConfigured).toBe(false);
      expect(json.mathEngine.timeoutMs).toBe(5000);
      expect(json.mathEngine.simulationTimeoutMs).toBe(30000);
    } finally {
      await srv.close();
    }
  });

  it('CORS aceita origem real via X-Forwarded-Host com trust proxy e bloqueia origens externas com 403', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('CORS_ORIGIN', '');
    vi.stubEnv('APP_URL', '');

    const srv = await startTempServer();
    try {
      const appOrigin = 'https://ais-dev-example.us-east1.run.app';
      const sameOriginRes = await fetch(`${srv.baseUrl}/api/health`, {
        headers: {
          Origin: appOrigin,
          'X-Forwarded-Host': 'ais-dev-example.us-east1.run.app',
          'X-Forwarded-Proto': 'https',
        },
      });
      expect(sameOriginRes.status).toBe(200);
      expect(sameOriginRes.headers.get('access-control-allow-origin')).toBe(appOrigin);

      const blockedRes = await fetch(`${srv.baseUrl}/api/health`, {
        headers: {
          Origin: 'https://evil.example.com',
          'X-Forwarded-Host': 'ais-dev-example.us-east1.run.app',
          'X-Forwarded-Proto': 'https',
        },
      });
      expect(blockedRes.status).toBe(403);
    } finally {
      await srv.close();
    }
  });

  it('operações do motor Python retornam HTTP 503 explícito sem MATH_ENGINE_URL ou MATH_ENGINE_INTERNAL_TOKEN', async () => {
    vi.stubEnv('MATH_ENGINE_URL', '');
    vi.stubEnv('MATH_ENGINE_INTERNAL_TOKEN', '');

    expect(() => resolvePythonBaseUrl()).toThrow(MathEngineError);
    try {
      resolvePythonBaseUrl();
    } catch (err) {
      expect((err as MathEngineError).statusCode).toBe(503);
      expect((err as MathEngineError).code).toBe('MATH_ENGINE_NOT_CONFIGURED');
    }

    vi.stubEnv('MATH_ENGINE_URL', 'ftp://invalido.local');
    try {
      resolvePythonBaseUrl();
    } catch (err) {
      expect((err as MathEngineError).statusCode).toBe(503);
      expect((err as MathEngineError).code).toBe('MATH_ENGINE_INVALID_URL');
    }

    vi.stubEnv('MATH_ENGINE_URL', 'https://math-engine.example.com');
    try {
      buildPythonServiceAuthHeaders();
    } catch (err) {
      expect((err as MathEngineError).statusCode).toBe(503);
      expect((err as MathEngineError).code).toBe('MATH_ENGINE_AUTH_NOT_CONFIGURED');
    }

    vi.stubEnv('MATH_ENGINE_URL', '');
    await expect(checkPythonEngineHealth()).rejects.toMatchObject({
      statusCode: 503,
      code: 'MATH_ENGINE_NOT_CONFIGURED',
    });
  });
});

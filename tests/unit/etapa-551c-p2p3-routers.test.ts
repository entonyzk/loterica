/**
 * @vitest-environment node
 */
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  historyMode: 'ok' as 'ok' | 'not_configured' | 'unavailable' | 'domain_404' | 'domain_409' | 'unexpected',
  usersDbMode: 'ok' as 'ok' | 'not_configured' | 'unavailable' | 'unexpected',
}));

vi.mock('../../server/middleware/auth.ts', async () => {
  const actual = await vi.importActual<typeof import('../../server/middleware/auth.ts')>(
    '../../server/middleware/auth.ts'
  );
  return {
    ...actual,
    requireAuth: (req: express.Request & { dbUser?: unknown }, _res: express.Response, next: express.NextFunction) => {
      req.dbUser = {
        id: 42,
        uid: 'uid-test-42',
        name: 'Usuário Teste',
        email: 'teste@lotus.local',
        status: 'active',
        role: 'user',
        createdAt: new Date('2025-01-01T00:00:00.000Z'),
        updatedAt: new Date('2025-01-01T00:00:00.000Z'),
      };
      next();
    },
    requireRole: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  };
});

vi.mock('../../src/db/index.ts', async () => {
  const actual = await vi.importActual<typeof import('../../src/db/index.ts')>('../../src/db/index.ts');
  const buildDbFailure = () => {
    if (state.usersDbMode === 'not_configured') {
      return new actual.DatabaseNotConfiguredError(['SQL_HOST', 'SQL_DB_NAME']);
    }
    if (state.usersDbMode === 'unavailable') {
      const err = new Error('connect ECONNREFUSED 127.0.0.1:5432') as Error & { code: string };
      err.code = 'ECONNREFUSED';
      return err;
    }
    return new Error('SELECT password_hash FROM secret_internal_table -- stack leak canary');
  };

  const failingChain = () => {
    const chain: Record<string, unknown> = {};
    const reject = () => Promise.reject(buildDbFailure());
    chain.from = () => chain;
    chain.innerJoin = () => chain;
    chain.where = () => chain;
    chain.orderBy = () => chain;
    chain.limit = reject;
    chain.set = () => chain;
    chain.returning = reject;
    chain.then = (onFulfilled: unknown, onRejected: unknown) =>
      reject().then(onFulfilled as never, onRejected as never);
    return chain;
  };

  return {
    ...actual,
    db: {
      execute: () => {
        if (state.usersDbMode !== 'ok') {
          return Promise.reject(buildDbFailure());
        }
        return Promise.resolve({ rows: [{ col_count: '2' }] });
      },
      select: () => {
        if (state.usersDbMode !== 'ok') {
          return failingChain();
        }
        const okChain: Record<string, unknown> = {};
        const resolve = () => Promise.resolve([{ value: 0 }]);
        okChain.from = () => okChain;
        okChain.innerJoin = () => okChain;
        okChain.where = () => okChain;
        okChain.orderBy = () => okChain;
        okChain.limit = () => Promise.resolve([]);
        okChain.then = (onFulfilled: unknown, onRejected: unknown) =>
          resolve().then(onFulfilled as never, onRejected as never);
        return okChain;
      },
      update: () => failingChain(),
    },
  };
});

vi.mock('../../server/modules/simulation-persistence/history-service.ts', async () => {
  const actual = await vi.importActual<
    typeof import('../../server/modules/simulation-persistence/history-service.ts')
  >('../../server/modules/simulation-persistence/history-service.ts');
  const { DatabaseNotConfiguredError } = await vi.importActual<typeof import('../../src/db/index.ts')>(
    '../../src/db/index.ts'
  );

  const maybeThrow = () => {
    if (state.historyMode === 'not_configured') {
      throw new DatabaseNotConfiguredError(['SQL_HOST']);
    }
    if (state.historyMode === 'unavailable') {
      const err = new Error('connect ECONNREFUSED 127.0.0.1:5432') as Error & { code: string };
      err.code = 'ECONNREFUSED';
      throw err;
    }
    if (state.historyMode === 'domain_404') {
      throw new actual.SimulationHistoryError('SIMULATION_NOT_FOUND', 404, 'Simulação não encontrada.');
    }
    if (state.historyMode === 'domain_409') {
      throw new actual.SimulationHistoryError('DUPLICATE_SIMULATION', 409, 'Simulação já registrada.');
    }
    if (state.historyMode === 'unexpected') {
      throw new Error('BUG_INTERNO_NAO_RELACIONADO_AO_BANCO_CANARY_SQL');
    }
  };

  return {
    ...actual,
    listSimulationHistory: async () => {
      maybeThrow();
      return { items: [], nextCursor: null, hasMore: false };
    },
    getSimulationHistoryDetail: async () => {
      maybeThrow();
      return { publicId: '00000000-0000-4000-8000-000000000001' };
    },
    updateSimulationMetadata: async () => {
      maybeThrow();
      return { publicId: '00000000-0000-4000-8000-000000000001' };
    },
    softDeleteSimulation: async () => {
      maybeThrow();
      return true;
    },
    saveSimulationToHistory: async () => {
      maybeThrow();
      return { publicId: '00000000-0000-4000-8000-000000000001' };
    },
    compareHistoricalSimulations: async () => {
      maybeThrow();
      return { items: [] };
    },
  };
});

import { createApp } from '../../server.ts';
import { getSchemaEntitiesCount } from '../../server/config/environment-diagnostics.ts';
import { createSimulationHistoryRouter } from '../../server/modules/simulation-persistence/history-router.ts';
import { usersRouter } from '../../server/modules/users/router.ts';

async function startRouterServer(mountPath: string, router: express.Router) {
  const app = express();
  app.use(express.json());
  app.use(mountPath, router);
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

beforeEach(() => {
  state.historyMode = 'ok';
  state.usersDbMode = 'ok';
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Etapa 5.5.1-C P2/P3 — F-02 (HTTP 503 para PostgreSQL indisponível e 500 para erros inesperados)', () => {
  it('history-router retorna 503 DATABASE_NOT_CONFIGURED e DATABASE_UNAVAILABLE, preserva 404/409 e mantém 500 sem vazamento', async () => {
    const srv = await startRouterServer('/api/simulations/history', createSimulationHistoryRouter());
    try {
      state.historyMode = 'not_configured';
      const rNotCfg = await fetch(`${srv.baseUrl}/api/simulations/history`);
      expect(rNotCfg.status).toBe(503);
      expect(await rNotCfg.json()).toEqual({
        error: 'DATABASE_NOT_CONFIGURED',
        message: 'Banco de dados PostgreSQL não configurado neste ambiente.',
      });

      state.historyMode = 'unavailable';
      const rUnavail = await fetch(`${srv.baseUrl}/api/simulations/history`);
      expect(rUnavail.status).toBe(503);
      expect(await rUnavail.json()).toEqual({
        error: 'DATABASE_UNAVAILABLE',
        message: 'Banco de dados PostgreSQL temporariamente indisponível.',
      });

      state.historyMode = 'domain_404';
      const r404 = await fetch(`${srv.baseUrl}/api/simulations/history`);
      expect(r404.status).toBe(404);
      expect((await r404.json()).error).toBe('SIMULATION_NOT_FOUND');

      state.historyMode = 'domain_409';
      const r409 = await fetch(`${srv.baseUrl}/api/simulations/history`);
      expect(r409.status).toBe(409);
      expect((await r409.json()).error).toBe('DUPLICATE_SIMULATION');

      state.historyMode = 'unexpected';
      const r500 = await fetch(`${srv.baseUrl}/api/simulations/history`);
      expect(r500.status).toBe(500);
      const body500 = await r500.text();
      expect(body500).not.toContain('CANARY_SQL');
      expect(JSON.parse(body500)).toEqual({
        error: 'INTERNAL_SERVER_ERROR',
        message: 'Não foi possível concluir a operação no histórico de simulações.',
      });
    } finally {
      await srv.close();
    }
  });

  it('users/router retorna 503 para PostgreSQL não configurado/indisponível e 500 para erro inesperado em /profile e /analyses', async () => {
    const srv = await startRouterServer('/api/users', usersRouter);
    try {
      for (const pathName of ['/api/users/profile', '/api/users/analyses']) {
        state.usersDbMode = 'not_configured';
        const rNotCfg = await fetch(`${srv.baseUrl}${pathName}`);
        expect(rNotCfg.status).toBe(503);
        expect(await rNotCfg.json()).toEqual({
          error: 'DATABASE_NOT_CONFIGURED',
          message: 'Banco de dados PostgreSQL não configurado neste ambiente.',
        });

        state.usersDbMode = 'unavailable';
        const rUnavail = await fetch(`${srv.baseUrl}${pathName}`);
        expect(rUnavail.status).toBe(503);
        expect(await rUnavail.json()).toEqual({
          error: 'DATABASE_UNAVAILABLE',
          message: 'Banco de dados PostgreSQL temporariamente indisponível.',
        });

        state.usersDbMode = 'unexpected';
        const r500 = await fetch(`${srv.baseUrl}${pathName}`);
        expect(r500.status).toBe(500);
        const raw500 = await r500.text();
        expect(raw500).not.toContain('secret_internal_table');
        expect(raw500).not.toContain('password_hash');
        expect(JSON.parse(raw500).error).toBe('DATABASE_ERROR');
      }

      state.usersDbMode = 'not_configured';
      const patchRes = await fetch(`${srv.baseUrl}/api/users/profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Novo Nome Teste' }),
      });
      expect(patchRes.status).toBe(503);
      expect((await patchRes.json()).error).toBe('DATABASE_NOT_CONFIGURED');

      state.usersDbMode = 'ok';
      const okRes = await fetch(`${srv.baseUrl}/api/users/analyses`);
      expect(okRes.status).toBe(200);
      expect(await okRes.json()).toEqual({ total: 0, items: [] });
    } finally {
      await srv.close();
    }
  });
});

describe('Etapa 5.5.1-C P2/P3 — F-04 (contagem de entidades derivada do schema)', () => {
  it('getSchemaEntitiesCount() corresponde exatamente ao número de pgTable() em src/db/schema.ts e é exposto em /api/health', async () => {
    const schemaSource = fs.readFileSync(path.resolve(process.cwd(), 'src/db/schema.ts'), 'utf-8');
    const pgTableMatches = schemaSource.match(/\bpgTable\s*\(/g) ?? [];
    expect(pgTableMatches.length).toBe(27);
    expect(getSchemaEntitiesCount()).toBe(pgTableMatches.length);

    const app = createApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as AddressInfo;
    try {
      const res = await fetch(`http://127.0.0.1:${address.port}/api/health`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.schemaEntitiesCount).toBe(27);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });
});

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.ts';
import * as usersDb from '../../src/db/users.ts';
import { adminAuth } from '../../src/lib/firebase-admin.ts';

type MockProfile = {
  id: number;
  uid: string;
  name: string;
  email: string;
  status: string;
  role: string;
  createdAt: Date;
  updatedAt: Date;
};

const USERS_BY_TOKEN: Record<string, MockProfile> = {
  'tok-pending': {
    id: 101,
    uid: 'uid-pending',
    name: 'Usuário Pendente',
    email: 'pending@lotus.test',
    status: 'pending',
    role: 'user',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  },
  'tok-rejected': {
    id: 102,
    uid: 'uid-rejected',
    name: 'Usuário Recusado',
    email: 'rejected@lotus.test',
    status: 'rejected',
    role: 'user',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  },
  'tok-suspended': {
    id: 103,
    uid: 'uid-suspended',
    name: 'Usuário Suspenso',
    email: 'suspended@lotus.test',
    status: 'suspended',
    role: 'user',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  },
  'tok-unknown-status': {
    id: 104,
    uid: 'uid-unknown-status',
    name: 'Status Desconhecido',
    email: 'unknown@lotus.test',
    status: 'guest',
    role: 'user',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  },
  'tok-active-user': {
    id: 201,
    uid: 'uid-active-user',
    name: 'Usuário Ativo',
    email: 'active@lotus.test',
    status: 'active',
    role: 'user',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  },
  'tok-active-admin': {
    id: 301,
    uid: 'uid-active-admin',
    name: 'Admin Comum',
    email: 'admin@lotus.test',
    status: 'active',
    role: 'admin',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  },
  'tok-super-admin': {
    id: 999,
    uid: 'uid-super-admin',
    name: 'Proprietário',
    email: 'owner@lotus.test',
    status: 'active',
    role: 'super_admin',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  },
};

function setupAuthSpies() {
  const verifySpy = vi
    .spyOn(adminAuth, 'verifyIdToken')
    .mockImplementation(async (token: string) => {
      const profile = USERS_BY_TOKEN[token];
      if (!profile) {
        const err = new Error('Token inválido') as Error & { code: string };
        err.code = 'auth/argument-error';
        throw err;
      }
      return {
        uid: profile.uid,
        email: profile.email,
        email_verified: true,
        name: profile.name,
      } as never;
    });

  const userSpy = vi
    .spyOn(usersDb, 'getOrCreateUser')
    .mockImplementation(async (uid: string) => {
      const found = Object.values(USERS_BY_TOKEN).find((u) => u.uid === uid);
      if (!found) {
        throw new Error(`Usuário não encontrado no mock: ${uid}`);
      }
      return found;
    });

  return { verifySpy, userSpy };
}

describe('Etapa 6.2.1 — Controle de Acesso Privado Obrigatório (Backend)', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeEach(async () => {
    const app = createApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  });

  it('mantém /api/health público e bloqueia com 401 todas as rotas privadas sem autenticação', async () => {
    const health = await fetch(`${baseUrl}/api/health`);
    expect(health.status).toBe(200);

    const protectedRequests: Array<{ method: string; path: string; body?: unknown }> = [
      { method: 'GET', path: '/api/users/access-status' },
      { method: 'POST', path: '/api/users/access-request', body: { reason: 'Quero testar acesso.' } },
      { method: 'GET', path: '/api/users/profile' },
      { method: 'PATCH', path: '/api/users/profile', body: { name: 'Teste' } },
      { method: 'GET', path: '/api/users/101/profile' },
      { method: 'GET', path: '/api/users/analyses' },
      { method: 'GET', path: '/api/lotteries' },
      { method: 'GET', path: '/api/contests' },
      { method: 'GET', path: '/api/statistics/mega-sena?engine=local' },
      { method: 'GET', path: '/api/docs/openapi.json' },
      { method: 'GET', path: '/api/simulations/history' },
      { method: 'POST', path: '/api/simulations/monte-carlo', body: { lotteryCode: 'mega-sena', trials: 100 } },
      { method: 'POST', path: '/api/simulations/local/monte-carlo', body: { lotteryCode: 'mega-sena', trials: 100 } },
      { method: 'POST', path: '/api/scenarios/compare', body: {} },
      { method: 'POST', path: '/api/scenarios/local/compare', body: {} },
      { method: 'GET', path: '/api/admin/users' },
      { method: 'GET', path: '/api/admin/data-sources' },
      { method: 'GET', path: '/api/admin/audit-logs' },
      { method: 'GET', path: '/api/admin/ingestion/overview' },
      { method: 'POST', path: '/api/admin/users/101/approve', body: { role: 'user' } },
      { method: 'POST', path: '/api/admin/users/101/reject', body: {} },
      { method: 'POST', path: '/api/admin/users/101/revoke', body: {} },
      { method: 'PATCH', path: '/api/admin/users/101/role', body: { role: 'analyst' } },
      { method: 'GET', path: '/api/math/python/health' },
      {
        method: 'POST',
        path: '/api/math/local/theoretical',
        body: { mode: 'free', lotteryCode: 'generic-reference', universeSize: 30, drawnCount: 4, chosenCount: 4 },
      },
      {
        method: 'POST',
        path: '/api/math/local/specialized',
        body: { lotteryCode: 'mega-sena', chosenCount: 6 },
      },
      {
        method: 'POST',
        path: '/api/math/local/mega-virada',
        body: { seed: 42 },
      },
      {
        method: 'POST',
        path: '/api/math/local/exact-probabilities',
        body: { bets: [[1, 2, 3, 4, 5, 6]] },
      },
    ];

    for (const reqSpec of protectedRequests) {
      const res = await fetch(`${baseUrl}${reqSpec.path}`, {
        method: reqSpec.method,
        headers: reqSpec.body ? { 'Content-Type': 'application/json' } : undefined,
        body: reqSpec.body ? JSON.stringify(reqSpec.body) : undefined,
      });
      expect(res.status, `${reqSpec.method} ${reqSpec.path} deve retornar 401`).toBe(401);
    }
  });

  it('bloqueia usuário pending, rejected, suspended e com status desconhecido em todas as rotas privadas', async () => {
    setupAuthSpies();

    const blockedCases = [
      { token: 'tok-pending', expectedCode: 'ACCESS_PENDING' },
      { token: 'tok-rejected', expectedCode: 'ACCESS_REJECTED' },
      { token: 'tok-suspended', expectedCode: 'ACCOUNT_SUSPENDED' },
      { token: 'tok-unknown-status', expectedCode: 'ACCESS_NOT_AUTHORIZED' },
    ];

    const privateTargets = [
      { method: 'GET', path: '/api/users/profile' },
      { method: 'PATCH', path: '/api/users/profile', body: { name: 'Tentativa' } },
      { method: 'GET', path: '/api/users/101/profile' },
      { method: 'GET', path: '/api/users/analyses' },
      { method: 'GET', path: '/api/lotteries' },
      { method: 'GET', path: '/api/contests' },
      { method: 'GET', path: '/api/statistics/mega-sena?engine=local' },
      { method: 'GET', path: '/api/docs/openapi.json' },
      { method: 'GET', path: '/api/simulations/history' },
      { method: 'POST', path: '/api/simulations/monte-carlo', body: { lotteryCode: 'mega-sena', trials: 100 } },
      { method: 'POST', path: '/api/simulations/local/monte-carlo', body: { lotteryCode: 'mega-sena', trials: 100 } },
      { method: 'POST', path: '/api/scenarios/compare', body: {} },
      { method: 'POST', path: '/api/scenarios/local/compare', body: {} },
      { method: 'GET', path: '/api/admin/users' },
      { method: 'GET', path: '/api/admin/data-sources' },
      { method: 'GET', path: '/api/admin/audit-logs' },
      { method: 'GET', path: '/api/admin/ingestion/overview' },
      { method: 'GET', path: '/api/math/python/health' },
      {
        method: 'POST',
        path: '/api/math/local/theoretical',
        body: { mode: 'free', lotteryCode: 'generic-reference', universeSize: 30, drawnCount: 4, chosenCount: 4 },
      },
      {
        method: 'POST',
        path: '/api/math/local/specialized',
        body: { lotteryCode: 'mega-sena', chosenCount: 6 },
      },
      {
        method: 'POST',
        path: '/api/math/local/mega-virada',
        body: { seed: 42 },
      },
      {
        method: 'POST',
        path: '/api/math/local/exact-probabilities',
        body: { bets: [[1, 2, 3, 4, 5, 6]] },
      },
    ];

    for (const c of blockedCases) {
      for (const t of privateTargets) {
        const res = await fetch(`${baseUrl}${t.path}`, {
          method: t.method,
          headers: {
            Authorization: `Bearer ${c.token}`,
            ...(t.body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: t.body ? JSON.stringify(t.body) : undefined,
        });
        expect(res.status, `${c.token} em ${t.method} ${t.path}`).toBe(403);
        const body = await res.json();
        expect(body.error, `${c.token} code em ${t.path}`).toBe(c.expectedCode);
      }
    }
  });

  it('permite access-status/access-request para pending e rejected, e bloqueia access-request para suspended', async () => {
    setupAuthSpies();
    const reqInfoSpy = vi.spyOn(usersDb, 'getUserAccessRequestInfo').mockResolvedValue(null);
    const submitSpy = vi
      .spyOn(usersDb, 'submitUserAccessRequest')
      .mockImplementation(async (params) => {
        if (params.currentStatus === 'suspended') {
          throw new usersDb.AccessManagementError(
            'ACCOUNT_SUSPENDED',
            403,
            'Contas suspensas não podem enviar novas solicitações de acesso.'
          );
        }
        return {
          user: USERS_BY_TOKEN[params.uid === 'uid-pending' ? 'tok-pending' : 'tok-rejected'],
          accessRequest: {
            status: 'pending',
            reason: params.reason,
            reviewNote: null,
            requestedAt: new Date('2026-12-30T00:00:00.000Z'),
            reviewedAt: null,
          },
        };
      });

    for (const tok of ['tok-pending', 'tok-rejected']) {
      const statusRes = await fetch(`${baseUrl}/api/users/access-status`, {
        headers: { Authorization: `Bearer ${tok}` },
      });
      expect(statusRes.status).toBe(200);
      const statusBody = await statusRes.json();
      expect(statusBody.authorized).toBe(false);
      expect(statusBody.user.role).toBe('user');

      const submitRes = await fetch(`${baseUrl}/api/users/access-request`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tok}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ reason: 'Solicitando acesso para análise estatística.' }),
      });
      expect(submitRes.status).toBe(201);
      const submitBody = await submitRes.json();
      expect(submitBody.authorized).toBe(false);
    }

    // Payload inválido / tentativa de autoaprovação via campo extra é bloqueada pelo .strict()
    const escalationRes = await fetch(`${baseUrl}/api/users/access-request`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok-pending',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        reason: 'Solicitando acesso legítimo.',
        status: 'active',
        role: 'super_admin',
      }),
    });
    expect(escalationRes.status).toBe(400);

    // Usuário suspenso não pode reabrir solicitação
    const suspendedRes = await fetch(`${baseUrl}/api/users/access-request`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok-suspended',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reason: 'Quero voltar a acessar o sistema.' }),
    });
    expect(suspendedRes.status).toBe(403);
    expect((await suspendedRes.json()).error).toBe('ACCOUNT_SUSPENDED');

    expect(reqInfoSpy).toHaveBeenCalledTimes(2);
    expect(submitSpy).toHaveBeenCalledTimes(3);
  });

  it('permite usuário ativo nas rotas matemáticas locais e OpenAPI, mas bloqueia user e admin nas rotas de gestão de acesso', async () => {
    setupAuthSpies();

    const activeSpec = await fetch(`${baseUrl}/api/docs/openapi.json`, {
      headers: { Authorization: 'Bearer tok-active-user' },
    });
    expect(activeSpec.status).toBe(200);

    const activeMath = await fetch(`${baseUrl}/api/math/local/exact-probabilities`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok-active-user',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ bets: [[1, 2, 3, 4, 5, 6]] }),
    });
    expect(activeMath.status).toBe(200);

    const ownerOnlyRoutes = [
      { method: 'GET', path: '/api/admin/users' },
      { method: 'POST', path: '/api/admin/users/101/approve', body: { role: 'user' } },
      { method: 'POST', path: '/api/admin/users/201/approve', body: { role: 'admin' } },
      { method: 'POST', path: '/api/admin/users/101/reject', body: { note: 'Não' } },
      { method: 'POST', path: '/api/admin/users/201/revoke', body: { note: 'Revogar' } },
      { method: 'PATCH', path: '/api/admin/users/201/role', body: { role: 'admin' } },
    ];

    for (const token of ['tok-active-user', 'tok-active-admin']) {
      for (const route of ownerOnlyRoutes) {
        const res = await fetch(`${baseUrl}${route.path}`, {
          method: route.method,
          headers: {
            Authorization: `Bearer ${token}`,
            ...(route.body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: route.body ? JSON.stringify(route.body) : undefined,
        });
        expect(res.status, `${token} não pode acessar ${route.method} ${route.path}`).toBe(403);
      }
    }
  });

  it('permite exclusivamente ao super_admin gerir acessos, rejeita promoção a super_admin e bloqueia auto-modificação', async () => {
    setupAuthSpies();

    const listSpy = vi.spyOn(usersDb, 'listUsersForSuperAdmin').mockResolvedValue([
      {
        id: 101,
        uid: 'uid-pending',
        name: 'Usuário Pendente',
        email: 'pending@lotus.test',
        status: 'pending',
        role: 'user',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        accessRequest: null,
      },
    ]);

    const reviewSpy = vi
      .spyOn(usersDb, 'reviewUserAccessBySuperAdmin')
      .mockImplementation(async (params) => {
        if (params.actorRole !== 'super_admin') {
          throw new usersDb.AccessManagementError('FORBIDDEN', 403, 'Apenas super_admin.');
        }
        if (params.targetUserId === params.actorId) {
          throw new usersDb.AccessManagementError(
            'CANNOT_MODIFY_OWN_ACCESS',
            409,
            'Não é permitido alterar o próprio acesso.'
          );
        }
        return {
          ...USERS_BY_TOKEN['tok-pending'],
          status: params.action === 'approve' ? 'active' : params.action === 'reject' ? 'rejected' : 'suspended',
          role: params.role ?? 'user',
        };
      });

    const roleSpy = vi
      .spyOn(usersDb, 'updateUserRoleBySuperAdmin')
      .mockImplementation(async (params) => {
        if (params.targetUserId === params.actorId) {
          throw new usersDb.AccessManagementError(
            'CANNOT_MODIFY_OWN_ROLE',
            409,
            'Não é permitido alterar o próprio papel.'
          );
        }
        return {
          ...USERS_BY_TOKEN['tok-active-user'],
          role: params.role,
        };
      });

    // Listar pendentes
    const listRes = await fetch(`${baseUrl}/api/admin/users?status=pending`, {
      headers: { Authorization: 'Bearer tok-super-admin' },
    });
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    expect(listBody.total).toBe(1);
    expect(listBody.items[0].email).toBe('pending@lotus.test');

    // Aprovar usuário pendente
    const approveRes = await fetch(`${baseUrl}/api/admin/users/101/approve`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok-super-admin',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ role: 'analyst', note: 'Aprovado para análise.' }),
    });
    expect(approveRes.status).toBe(200);
    expect((await approveRes.json()).user.status).toBe('active');

    // Recusar usuário
    const rejectRes = await fetch(`${baseUrl}/api/admin/users/101/reject`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok-super-admin',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ note: 'Sem vínculo autorizado.' }),
    });
    expect(rejectRes.status).toBe(200);
    expect((await rejectRes.json()).user.status).toBe('rejected');

    // Revogar usuário
    const revokeRes = await fetch(`${baseUrl}/api/admin/users/101/revoke`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok-super-admin',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ note: 'Acesso encerrado.' }),
    });
    expect(revokeRes.status).toBe(200);
    expect((await revokeRes.json()).user.status).toBe('suspended');

    // Bloquear promoção para super_admin via API (schema enum só permite user | analyst | admin)
    const superAdminRoleRes = await fetch(`${baseUrl}/api/admin/users/201/role`, {
      method: 'PATCH',
      headers: {
        Authorization: 'Bearer tok-super-admin',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ role: 'super_admin' }),
    });
    expect(superAdminRoleRes.status).toBe(400);

    // Bloquear auto-revogação do próprio super_admin
    const selfRevokeRes = await fetch(`${baseUrl}/api/admin/users/999/revoke`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok-super-admin',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    expect(selfRevokeRes.status).toBe(409);
    expect((await selfRevokeRes.json()).error).toBe('CANNOT_MODIFY_OWN_ACCESS');

    // Bloquear alteração do próprio papel
    const selfRoleRes = await fetch(`${baseUrl}/api/admin/users/999/role`, {
      method: 'PATCH',
      headers: {
        Authorization: 'Bearer tok-super-admin',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ role: 'user' }),
    });
    expect(selfRoleRes.status).toBe(409);
    expect((await selfRoleRes.json()).error).toBe('CANNOT_MODIFY_OWN_ROLE');

    expect(listSpy).toHaveBeenCalledWith('pending');
    expect(reviewSpy).toHaveBeenCalledTimes(4);
    expect(roleSpy).toHaveBeenCalledTimes(1);
  });

  it('impede auto-escalação via PATCH /profile, acesso cruzado em /:userId/profile e rotas admin/ingestion por user comum', async () => {
    setupAuthSpies();

    const otherProfileRes = await fetch(`${baseUrl}/api/users/101/profile`, {
      headers: { Authorization: 'Bearer tok-active-user' },
    });
    expect(otherProfileRes.status).toBe(403);

    const roleEscalationRes = await fetch(`${baseUrl}/api/users/profile`, {
      method: 'PATCH',
      headers: {
        Authorization: 'Bearer tok-active-user',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Usuário Ativo', role: 'super_admin' }),
    });
    expect(roleEscalationRes.status).toBe(400);

    const statusEscalationRes = await fetch(`${baseUrl}/api/users/profile`, {
      method: 'PATCH',
      headers: {
        Authorization: 'Bearer tok-active-user',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Usuário Ativo', status: 'suspended' }),
    });
    expect(statusEscalationRes.status).toBe(400);

    for (const path of [
      '/api/admin/data-sources',
      '/api/admin/audit-logs',
      '/api/admin/ingestion/overview',
      '/api/math/python/health',
    ]) {
      const res = await fetch(`${baseUrl}${path}`, {
        headers: { Authorization: 'Bearer tok-active-user' },
      });
      expect(res.status, `tok-active-user não pode acessar ${path}`).toBe(403);
    }
  });
});

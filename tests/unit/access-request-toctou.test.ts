import { beforeEach, describe, expect, it, vi } from 'vitest';

let concurrentStatus: string | null = null;
let capturedWhereCalls = 0;

const mockDb = {
  execute: vi.fn(async () => ({ rows: [{ exists: false }] })),
  transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
    cb({
      update: () => ({
        set: () => ({
          where: () => {
            capturedWhereCalls += 1;
            return {
              returning: async () => [],
            };
          },
        }),
      }),
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => (concurrentStatus ? [{ status: concurrentStatus }] : []),
          }),
        }),
      }),
    })
  ),
};

vi.mock('../../src/db/index.ts', () => ({
  db: mockDb,
}));

const { submitUserAccessRequest } = await import('../../src/db/users.ts');

describe('Etapa 6.2.2 — Proteção TOCTOU em submitUserAccessRequest', () => {
  beforeEach(() => {
    concurrentStatus = null;
    capturedWhereCalls = 0;
    vi.clearAllMocks();
  });

  it('rejeita com 403 ACCOUNT_SUSPENDED se a conta foi suspensa concorrentemente', async () => {
    concurrentStatus = 'suspended';
    await expect(
      submitUserAccessRequest({
        userId: 101,
        uid: 'uid-pending',
        currentStatus: 'pending',
        reason: 'Solicitando acesso legítimo.',
        ipAddress: '127.0.0.1',
      })
    ).rejects.toMatchObject({ code: 'ACCOUNT_SUSPENDED', statusCode: 403 });
    expect(capturedWhereCalls).toBe(1);
  });

  it('rejeita com 400 ACCESS_ALREADY_ACTIVE se a conta foi ativada concorrentemente', async () => {
    concurrentStatus = 'active';
    await expect(
      submitUserAccessRequest({
        userId: 101,
        uid: 'uid-pending',
        currentStatus: 'pending',
        reason: 'Solicitando acesso legítimo.',
        ipAddress: '127.0.0.1',
      })
    ).rejects.toMatchObject({ code: 'ACCESS_ALREADY_ACTIVE', statusCode: 400 });
    expect(capturedWhereCalls).toBe(1);
  });

  it('rejeita com 404 USER_NOT_FOUND se o registro deixou de existir', async () => {
    concurrentStatus = null;
    await expect(
      submitUserAccessRequest({
        userId: 101,
        uid: 'uid-pending',
        currentStatus: 'pending',
        reason: 'Solicitando acesso legítimo.',
        ipAddress: '127.0.0.1',
      })
    ).rejects.toMatchObject({ code: 'USER_NOT_FOUND', statusCode: 404 });
    expect(capturedWhereCalls).toBe(1);
  });

  it('rejeita com 409 INVALID_ACCESS_STATE para outro estado inesperado', async () => {
    concurrentStatus = 'rejected';
    await expect(
      submitUserAccessRequest({
        userId: 101,
        uid: 'uid-pending',
        currentStatus: 'pending',
        reason: 'Solicitando acesso legítimo.',
        ipAddress: '127.0.0.1',
      })
    ).rejects.toMatchObject({ code: 'INVALID_ACCESS_STATE', statusCode: 409 });
    expect(capturedWhereCalls).toBe(1);
  });
});

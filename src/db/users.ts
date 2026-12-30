import crypto from 'node:crypto';
import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from './index.ts';
import { accessRequests, auditLogs, users } from './schema.ts';

export const ALLOWED_USER_STATUSES = ['pending', 'active', 'rejected', 'suspended'] as const;
export type UserStatus = (typeof ALLOWED_USER_STATUSES)[number];

export const ASSIGNABLE_NON_OWNER_ROLES = ['user', 'analyst', 'admin'] as const;
export type AssignableNonOwnerRole = (typeof ASSIGNABLE_NON_OWNER_ROLES)[number];

/**
 * Gera hash seguro utilizando scrypt + salt aleatório de 16 bytes.
 * Senhas nunca são armazenadas em texto simples.
 */
export function hashPassword(password: string): string {
  if (!password || password.length < 8) {
    throw new Error('A senha deve conter pelo menos 8 caracteres.');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derivedKey}`;
}

/**
 * Verifica senha usando comparação em tempo constante (timingSafeEqual).
 */
export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex || keyHex.length !== 128) return false;
  const keyBuffer = Buffer.from(keyHex, 'hex');
  const derivedBuffer = crypto.scryptSync(password, salt, 64);
  if (keyBuffer.length !== derivedBuffer.length) return false;
  return crypto.timingSafeEqual(keyBuffer, derivedBuffer);
}

/**
 * Sincroniza ou cria usuário autenticado via Firebase no PostgreSQL de forma idempotente.
 * Por padrão (acesso privado obrigatório), todo novo usuário nasce com status `'pending'`.
 *
 * Provisiona o primeiro `super_admin` com status `'active'` somente se:
 *  1) `BOOTSTRAP_ADMIN_EMAIL` estiver configurado no servidor;
 *  2) O e-mail do token Firebase estiver verificado (`emailVerified === true`) e corresponder;
 *  3) Não existir nenhum `admin` ou `super_admin` cadastrado ainda no banco (transacional).
 */
function extractPgUniqueConflict(error: unknown): { isUnique: boolean; constraint?: string } {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth += 1) {
    const errObj = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (errObj.code === '23505') {
      return {
        isUnique: true,
        constraint: typeof errObj.constraint === 'string' ? errObj.constraint : undefined,
      };
    }
    current = errObj.cause;
  }
  return { isUnique: false };
}

export class UserIdentityConflictError extends Error {
  public readonly code = 'USER_IDENTITY_CONFLICT';
  public readonly statusCode = 409;

  constructor(message = 'Conflito de identidade ao sincronizar usuário.') {
    super(message);
    this.name = 'UserIdentityConflictError';
  }
}

export class AccessManagementError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.name = 'AccessManagementError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

const SAFE_USER_COLUMNS = {
  id: users.id,
  uid: users.uid,
  name: users.name,
  email: users.email,
  status: users.status,
  role: users.role,
  createdAt: users.createdAt,
  updatedAt: users.updatedAt,
};

export async function getOrCreateUser(
  uid: string,
  email: string,
  name?: string,
  emailVerified = false
) {
  const normalizedEmail = email.trim().toLowerCase();
  const safeName = name?.trim() || normalizedEmail.split('@')[0] || 'Usuário LOTUS';
  const bootstrapEmail = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase() || '';

  const shouldAttemptBootstrap =
    Boolean(bootstrapEmail) && emailVerified && normalizedEmail === bootstrapEmail;

  try {
    return await db.transaction(async (tx) => {
      let targetRole: 'user' | 'super_admin' = 'user';
      let targetStatus: 'pending' | 'active' = 'pending';

      if (shouldAttemptBootstrap) {
        const existingAdmins = await tx
          .select({ value: count() })
          .from(users)
          .where(inArray(users.role, ['admin', 'super_admin']));

        if (Number(existingAdmins[0]?.value ?? 0) === 0) {
          targetRole = 'super_admin';
          targetStatus = 'active';
        }
      }

      const upserted = await tx
        .insert(users)
        .values({
          uid,
          email: normalizedEmail,
          name: safeName,
          status: targetStatus,
          role: targetRole,
        })
        .onConflictDoUpdate({
          target: users.uid,
          set: {
            email: normalizedEmail,
            updatedAt: new Date(),
            // Só promove usuário existente se ele for o alvo de bootstrap com 0 admins no sistema
            ...(targetRole === 'super_admin' ? { role: 'super_admin', status: 'active' } : {}),
          },
        })
        .returning(SAFE_USER_COLUMNS);

      const user = upserted[0];

      if (targetRole === 'super_admin' && user.role === 'super_admin') {
        await tx.insert(auditLogs).values({
          actorUserId: user.id,
          actorUid: user.uid,
          operation: 'BOOTSTRAP_FIRST_ADMIN',
          targetEntity: 'users',
          targetId: String(user.id),
          changeDetails: {
            email: user.email,
            assignedRole: 'super_admin',
            assignedStatus: 'active',
          },
        });
      }

      return user;
    });
  } catch (error) {
    const conflict = extractPgUniqueConflict(error);
    if (conflict.isUnique) {
      const existingByUid = await db
        .select(SAFE_USER_COLUMNS)
        .from(users)
        .where(eq(users.uid, uid))
        .limit(1);

      if (existingByUid[0]) {
        if (existingByUid[0].email.trim().toLowerCase() === normalizedEmail) {
          return existingByUid[0];
        }
        throw new UserIdentityConflictError(
          'O identificador do usuário já está vinculado a outro endereço de e-mail.'
        );
      }

      const existingByEmail = await db
        .select(SAFE_USER_COLUMNS)
        .from(users)
        .where(eq(users.email, normalizedEmail))
        .limit(1);

      if (existingByEmail[0]) {
        if (existingByEmail[0].uid === uid) {
          return existingByEmail[0];
        }
        throw new UserIdentityConflictError(
          'Este endereço de e-mail já está vinculado a outra conta de usuário.'
        );
      }

      console.error(
        `Unique conflict (${conflict.constraint ?? 'unknown'}) in getOrCreateUser could not be resolved by re-read.`
      );
      throw new UserIdentityConflictError(
        'Conflito concorrente de identidade ao sincronizar o usuário.'
      );
    }

    console.error('Database query failed in getOrCreateUser:', error);
    throw new Error('Failed to synchronize user profile.', { cause: error });
  }
}

export async function getUserByUid(uid: string) {
  try {
    const rows = await db
      .select(SAFE_USER_COLUMNS)
      .from(users)
      .where(eq(users.uid, uid))
      .limit(1);

    return rows[0] ?? null;
  } catch (error) {
    console.error('Database query failed in getUserByUid:', error);
    throw new Error('Failed to retrieve user profile.', { cause: error });
  }
}

const ACCESS_REQUESTS_CHECK_NEGATIVE_TTL_MS = 30_000;
let accessRequestsTableConfirmed = false;
let accessRequestsLastNegativeCheckMs = 0;
let accessRequestsCheckInFlight: Promise<boolean> | null = null;

/**
 * Detecta se a migration incremental 0006 (tabela `access_requests`) já foi aplicada.
 * Permite que o backend opere de forma segura em bancos 0001–0005 utilizando `audit_logs`.
 */
export async function hasAccessRequestsTable(): Promise<boolean> {
  if (accessRequestsTableConfirmed) {
    return true;
  }
  const now = Date.now();
  if (
    accessRequestsLastNegativeCheckMs > 0 &&
    now - accessRequestsLastNegativeCheckMs < ACCESS_REQUESTS_CHECK_NEGATIVE_TTL_MS
  ) {
    return false;
  }
  if (!accessRequestsCheckInFlight) {
    accessRequestsCheckInFlight = (async () => {
      const checkRows = await db.execute<{ exists: boolean }>(sql`
        SELECT EXISTS (
          SELECT 1
          FROM information_schema.tables
          WHERE table_schema = current_schema()
            AND table_name = 'access_requests'
        ) AS exists
      `);
      const present = checkRows.rows?.[0]?.exists === true;
      if (present) {
        accessRequestsTableConfirmed = true;
      } else {
        accessRequestsLastNegativeCheckMs = Date.now();
      }
      return present;
    })().finally(() => {
      accessRequestsCheckInFlight = null;
    });
  }
  return accessRequestsCheckInFlight;
}

export interface AccessRequestSummary {
  status: string;
  reason: string | null;
  reviewNote: string | null;
  requestedAt: Date | null;
  reviewedAt: Date | null;
}

export async function getUserAccessRequestInfo(userId: number): Promise<AccessRequestSummary | null> {
  const hasTable = await hasAccessRequestsTable();
  if (hasTable) {
    const rows = await db
      .select({
        status: accessRequests.status,
        reason: accessRequests.reason,
        reviewNote: accessRequests.reviewNote,
        requestedAt: accessRequests.requestedAt,
        reviewedAt: accessRequests.reviewedAt,
      })
      .from(accessRequests)
      .where(eq(accessRequests.userId, userId))
      .limit(1);
    return rows[0] ?? null;
  }

  const auditRows = await db
    .select({
      operation: auditLogs.operation,
      changeDetails: auditLogs.changeDetails,
      createdAt: auditLogs.createdAt,
    })
    .from(auditLogs)
    .where(eq(auditLogs.targetId, String(userId)))
    .orderBy(desc(auditLogs.createdAt))
    .limit(10);

  const reqEntry = auditRows.find((r) => r.operation === 'ACCESS_REQUEST_SUBMITTED');
  const revEntry = auditRows.find((r) =>
    ['ACCESS_APPROVED', 'ACCESS_REJECTED', 'ACCESS_REVOKED'].includes(r.operation)
  );
  if (!reqEntry && !revEntry) return null;

  const reqDetails = (reqEntry?.changeDetails ?? {}) as { reason?: unknown };
  const revDetails = (revEntry?.changeDetails ?? {}) as { note?: unknown };
  const derivedStatus = revEntry
    ? revEntry.operation === 'ACCESS_APPROVED'
      ? 'approved'
      : revEntry.operation === 'ACCESS_REJECTED'
        ? 'rejected'
        : 'revoked'
    : 'pending';

  return {
    status: derivedStatus,
    reason: typeof reqDetails.reason === 'string' ? reqDetails.reason : null,
    reviewNote: typeof revDetails.note === 'string' ? revDetails.note : null,
    requestedAt: reqEntry?.createdAt ?? null,
    reviewedAt: revEntry?.createdAt ?? null,
  };
}

export async function submitUserAccessRequest(params: {
  userId: number;
  uid: string;
  currentStatus: string;
  reason: string;
  ipAddress: string | null;
}) {
  if (params.currentStatus === 'active') {
    throw new AccessManagementError(
      'ACCESS_ALREADY_ACTIVE',
      400,
      'Sua conta já está autorizada a utilizar o LOTUS AI.'
    );
  }
  if (params.currentStatus === 'suspended') {
    throw new AccessManagementError(
      'ACCOUNT_SUSPENDED',
      403,
      'Esta conta está suspensa. Entre em contato diretamente com o proprietário do aplicativo.'
    );
  }

  const normalizedReason = params.reason.trim();
  const hasTable = await hasAccessRequestsTable();

  return db.transaction(async (tx) => {
    const now = new Date();
    const updatedUsers = await tx
      .update(users)
      .set({
        status: 'pending',
        updatedAt: now,
      })
      .where(and(eq(users.id, params.userId), inArray(users.status, ['pending', 'rejected'])))
      .returning(SAFE_USER_COLUMNS);

    const updatedUser = updatedUsers[0];
    if (!updatedUser) {
      const currentRows = await tx
        .select({ status: users.status })
        .from(users)
        .where(eq(users.id, params.userId))
        .limit(1);
      if (!currentRows[0]) {
        throw new AccessManagementError('USER_NOT_FOUND', 404, 'Usuário não encontrado.');
      }
      if (currentRows[0].status === 'suspended') {
        throw new AccessManagementError(
          'ACCOUNT_SUSPENDED',
          403,
          'Esta conta está suspensa. Entre em contato diretamente com o proprietário do aplicativo.'
        );
      }
      if (currentRows[0].status === 'active') {
        throw new AccessManagementError(
          'ACCESS_ALREADY_ACTIVE',
          400,
          'Sua conta já está autorizada a utilizar o LOTUS AI.'
        );
      }
      throw new AccessManagementError(
        'INVALID_ACCESS_STATE',
        409,
        'Estado da conta alterado durante a solicitação. Atualize a página e tente novamente.'
      );
    }

    if (hasTable) {
      await tx
        .insert(accessRequests)
        .values({
          userId: params.userId,
          reason: normalizedReason,
          status: 'pending',
          reviewNote: null,
          reviewedByUserId: null,
          requestedAt: now,
          reviewedAt: null,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: accessRequests.userId,
          set: {
            reason: normalizedReason,
            status: 'pending',
            reviewNote: null,
            reviewedByUserId: null,
            requestedAt: now,
            reviewedAt: null,
            updatedAt: now,
          },
        });
    }

    await tx.insert(auditLogs).values({
      actorUserId: params.userId,
      actorUid: params.uid,
      operation: 'ACCESS_REQUEST_SUBMITTED',
      targetEntity: 'users',
      targetId: String(params.userId),
      changeDetails: {
        previousStatus: params.currentStatus,
        newStatus: 'pending',
        reason: normalizedReason,
      },
      ipAddress: params.ipAddress,
    });

    return {
      user: updatedUser,
      accessRequest: {
        status: 'pending',
        reason: normalizedReason,
        reviewNote: null,
        requestedAt: now,
        reviewedAt: null,
      },
    };
  });
}

export async function listUsersForSuperAdmin(statusFilter?: UserStatus) {
  const rows = statusFilter
    ? await db
        .select(SAFE_USER_COLUMNS)
        .from(users)
        .where(eq(users.status, statusFilter))
        .orderBy(desc(users.createdAt))
        .limit(200)
    : await db
        .select(SAFE_USER_COLUMNS)
        .from(users)
        .orderBy(desc(users.createdAt))
        .limit(200);

  const hasTable = await hasAccessRequestsTable();
  const requestsMap = new Map<number, AccessRequestSummary>();

  if (rows.length > 0) {
    if (hasTable) {
      const reqRows = await db
        .select({
          userId: accessRequests.userId,
          status: accessRequests.status,
          reason: accessRequests.reason,
          reviewNote: accessRequests.reviewNote,
          requestedAt: accessRequests.requestedAt,
          reviewedAt: accessRequests.reviewedAt,
        })
        .from(accessRequests)
        .where(
          inArray(
            accessRequests.userId,
            rows.map((r) => r.id)
          )
        );
      for (const req of reqRows) {
        requestsMap.set(req.userId, {
          status: req.status,
          reason: req.reason,
          reviewNote: req.reviewNote,
          requestedAt: req.requestedAt,
          reviewedAt: req.reviewedAt,
        });
      }
    } else {
      const targetIds = rows.map((r) => String(r.id));
      const logRows = await db
        .select({
          targetId: auditLogs.targetId,
          operation: auditLogs.operation,
          changeDetails: auditLogs.changeDetails,
          createdAt: auditLogs.createdAt,
        })
        .from(auditLogs)
        .where(inArray(auditLogs.targetId, targetIds))
        .orderBy(desc(auditLogs.createdAt))
        .limit(500);

      for (const row of rows) {
        const logsForUser = logRows.filter((l) => l.targetId === String(row.id));
        const reqEntry = logsForUser.find((l) => l.operation === 'ACCESS_REQUEST_SUBMITTED');
        const revEntry = logsForUser.find((l) =>
          ['ACCESS_APPROVED', 'ACCESS_REJECTED', 'ACCESS_REVOKED'].includes(l.operation)
        );
        if (!reqEntry && !revEntry) continue;
        const reqDetails = (reqEntry?.changeDetails ?? {}) as { reason?: unknown };
        const revDetails = (revEntry?.changeDetails ?? {}) as { note?: unknown };
        requestsMap.set(row.id, {
          status: revEntry
            ? revEntry.operation === 'ACCESS_APPROVED'
              ? 'approved'
              : revEntry.operation === 'ACCESS_REJECTED'
                ? 'rejected'
                : 'revoked'
            : 'pending',
          reason: typeof reqDetails.reason === 'string' ? reqDetails.reason : null,
          reviewNote: typeof revDetails.note === 'string' ? revDetails.note : null,
          requestedAt: reqEntry?.createdAt ?? null,
          reviewedAt: revEntry?.createdAt ?? null,
        });
      }
    }
  }

  return rows.map((user) => ({
    ...user,
    accessRequest: requestsMap.get(user.id) ?? null,
  }));
}

export async function reviewUserAccessBySuperAdmin(params: {
  actorId: number;
  actorUid: string;
  actorRole: string;
  targetUserId: number;
  action: 'approve' | 'reject' | 'revoke';
  role?: AssignableNonOwnerRole;
  note?: string;
  ipAddress: string | null;
}) {
  if (params.actorRole !== 'super_admin') {
    throw new AccessManagementError(
      'FORBIDDEN',
      403,
      'Somente o super administrador pode conceder, recusar ou revogar acessos.'
    );
  }
  if (params.actorId === params.targetUserId) {
    throw new AccessManagementError(
      'CANNOT_MODIFY_OWN_ACCESS',
      400,
      'Não é permitido alterar o próprio status de acesso por esta rota.'
    );
  }

  const hasTable = await hasAccessRequestsTable();

  return db.transaction(async (tx) => {
    const existingRows = await tx
      .select(SAFE_USER_COLUMNS)
      .from(users)
      .where(eq(users.id, params.targetUserId))
      .limit(1);

    const target = existingRows[0];
    if (!target) {
      throw new AccessManagementError('USER_NOT_FOUND', 404, 'Usuário não encontrado.');
    }

    if (target.role === 'super_admin') {
      throw new AccessManagementError(
        'CANNOT_MODIFY_SUPER_ADMIN',
        403,
        'Contas super_admin não podem ser recusadas ou revogadas por esta operação.'
      );
    }

    const now = new Date();
    const nextStatus: UserStatus =
      params.action === 'approve'
        ? 'active'
        : params.action === 'reject'
          ? 'rejected'
          : 'suspended';
    const nextRole = params.action === 'approve' && params.role ? params.role : target.role;
    const nextRequestStatus =
      params.action === 'approve'
        ? 'approved'
        : params.action === 'reject'
          ? 'rejected'
          : 'revoked';
    const operation =
      params.action === 'approve'
        ? 'ACCESS_APPROVED'
        : params.action === 'reject'
          ? 'ACCESS_REJECTED'
          : 'ACCESS_REVOKED';

    const cleanNote = params.note?.trim() || null;

    const updatedRows = await tx
      .update(users)
      .set({
        status: nextStatus,
        role: nextRole,
        updatedAt: now,
      })
      .where(eq(users.id, params.targetUserId))
      .returning(SAFE_USER_COLUMNS);

    if (hasTable) {
      await tx
        .insert(accessRequests)
        .values({
          userId: params.targetUserId,
          reason: null,
          status: nextRequestStatus,
          reviewedByUserId: params.actorId,
          reviewNote: cleanNote,
          requestedAt: now,
          reviewedAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: accessRequests.userId,
          set: {
            status: nextRequestStatus,
            reviewedByUserId: params.actorId,
            reviewNote: cleanNote,
            reviewedAt: now,
            updatedAt: now,
          },
        });
    }

    await tx.insert(auditLogs).values({
      actorUserId: params.actorId,
      actorUid: params.actorUid,
      operation,
      targetEntity: 'users',
      targetId: String(params.targetUserId),
      changeDetails: {
        email: target.email,
        previousStatus: target.status,
        newStatus: nextStatus,
        previousRole: target.role,
        newRole: nextRole,
        note: cleanNote,
      },
      ipAddress: params.ipAddress,
    });

    return updatedRows[0];
  });
}

export async function updateUserRoleBySuperAdmin(params: {
  actorId: number;
  actorUid: string;
  actorRole: string;
  targetUserId: number;
  role: AssignableNonOwnerRole;
  note?: string;
  ipAddress: string | null;
}) {
  if (params.actorRole !== 'super_admin') {
    throw new AccessManagementError(
      'FORBIDDEN',
      403,
      'Somente o super administrador pode alterar níveis de permissão.'
    );
  }
  if (params.actorId === params.targetUserId) {
    throw new AccessManagementError(
      'CANNOT_MODIFY_OWN_ROLE',
      400,
      'Não é permitido alterar o próprio nível de permissão por esta rota.'
    );
  }

  return db.transaction(async (tx) => {
    const existingRows = await tx
      .select(SAFE_USER_COLUMNS)
      .from(users)
      .where(eq(users.id, params.targetUserId))
      .limit(1);

    const target = existingRows[0];
    if (!target) {
      throw new AccessManagementError('USER_NOT_FOUND', 404, 'Usuário não encontrado.');
    }

    if (target.role === 'super_admin') {
      throw new AccessManagementError(
        'CANNOT_MODIFY_SUPER_ADMIN',
        403,
        'O papel de uma conta super_admin não pode ser alterado por esta rota.'
      );
    }

    const now = new Date();
    const cleanNote = params.note?.trim() || null;

    const updatedRows = await tx
      .update(users)
      .set({
        role: params.role,
        updatedAt: now,
      })
      .where(eq(users.id, params.targetUserId))
      .returning(SAFE_USER_COLUMNS);

    await tx.insert(auditLogs).values({
      actorUserId: params.actorId,
      actorUid: params.actorUid,
      operation: 'USER_ROLE_UPDATED',
      targetEntity: 'users',
      targetId: String(params.targetUserId),
      changeDetails: {
        email: target.email,
        previousRole: target.role,
        newRole: params.role,
        note: cleanNote,
      },
      ipAddress: params.ipAddress,
    });

    return updatedRows[0];
  });
}

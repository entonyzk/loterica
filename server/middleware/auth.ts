import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../../src/lib/firebase-admin.ts';
import { getOrCreateUser } from '../../src/db/users.ts';

export type UserRole = 'user' | 'analyst' | 'admin' | 'super_admin';

export interface AuthenticatedDbUser {
  id: number;
  uid: string;
  name: string;
  email: string;
  status: string;
  role: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  dbUser?: AuthenticatedDbUser;
}

export type RequireAuthOptions = {
  checkRevoked?: boolean;
  allowUnapproved?: boolean;
};

const DB_UNAVAILABLE_CODES = new Set([
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ECONNRESET',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'EAI_AGAIN',
  '08000',
  '08001',
  '08003',
  '08004',
  '08006',
  '08P01',
  '53300',
  '57P01',
  '57P02',
  '57P03',
]);

function extractErrorChain(error: unknown): unknown[] {
  const chain: unknown[] = [];
  let current: unknown = error;
  for (let i = 0; i < 4 && current; i += 1) {
    chain.push(current);
    if (typeof current === 'object' && 'cause' in current) {
      current = (current as { cause?: unknown }).cause;
    } else {
      break;
    }
  }
  return chain;
}

export function isDatabaseUnavailableError(error: unknown): boolean {
  const chain = extractErrorChain(error);
  for (const item of chain) {
    if (!item || typeof item !== 'object') continue;
    const maybeCode = (item as { code?: unknown }).code;
    if (typeof maybeCode === 'string' && DB_UNAVAILABLE_CODES.has(maybeCode.toUpperCase())) {
      return true;
    }
    const maybeName = (item as { name?: unknown }).name;
    if (typeof maybeName === 'string' && /timeout/i.test(maybeName)) {
      return true;
    }
    const maybeMsg = (item as { message?: unknown }).message;
    if (
      typeof maybeMsg === 'string' &&
      /(connection refused|connection terminated|connection timeout|timeout expired|too many clients|shutting down|cannot connect|database unavailable|econnrefused|etimedout|socket hang up|pool is closed)/i.test(
        maybeMsg
      )
    ) {
      return true;
    }
  }
  return false;
}

function classifyFirebaseTokenError(error: unknown): {
  code: 'TOKEN_EXPIRED' | 'TOKEN_REVOKED' | 'INVALID_TOKEN';
  message: string;
} {
  const maybeCode =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : '';
  if (maybeCode === 'auth/id-token-expired') {
    return {
      code: 'TOKEN_EXPIRED',
      message: 'Token de autenticação expirado. Renove sua sessão para continuar.',
    };
  }
  if (maybeCode === 'auth/id-token-revoked') {
    return {
      code: 'TOKEN_REVOKED',
      message: 'Sessão revogada. Faça login novamente para continuar.',
    };
  }
  return {
    code: 'INVALID_TOKEN',
    message: 'Token de autenticação inválido ou expirado.',
  };
}

function shouldEnforceCheckRevoked(req: Request, explicit?: boolean): boolean {
  if (explicit !== undefined) return explicit;
  const fullPath = `${req.baseUrl ?? ''}${req.path ?? ''}`;
  const isAdminRoute =
    fullPath.startsWith('/api/admin') || (req.originalUrl ?? '').startsWith('/api/admin');
  if (isAdminRoute) return true;
  const method = (req.method ?? 'GET').toUpperCase();
  return method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
}

export function createRequireAuth(options: RequireAuthOptions = {}) {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    // 1. Extração do token Bearer
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        error: 'UNAUTHORIZED',
        message: 'Token de autenticação ausente ou malformado.',
      });
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      return res.status(401).json({
        error: 'UNAUTHORIZED',
        message: 'Token de autenticação vazio.',
      });
    }

    // 2. Verificação do token Firebase (erros aqui retornam HTTP 401)
    let decodedToken: DecodedIdToken;
    try {
      const checkRevoked = shouldEnforceCheckRevoked(req, options.checkRevoked);
      decodedToken = await adminAuth.verifyIdToken(token, checkRevoked);
    } catch (error) {
      const classified = classifyFirebaseTokenError(error);
      console.error(`Error verifying Firebase ID token (${classified.code}).`);
      return res.status(401).json({
        error: classified.code,
        message: classified.message,
      });
    }

    // 3. Identificação do usuário autenticado
    if (!decodedToken || !decodedToken.uid) {
      return res.status(401).json({
        error: 'INVALID_TOKEN',
        message: 'Token sem identificador de usuário válido.',
      });
    }
    req.user = decodedToken;

    // 4. Consulta ou criação do usuário no PostgreSQL (erros aqui NÃO retornam 401)
    let dbUser: AuthenticatedDbUser;
    try {
      const email = decodedToken.email ?? `${decodedToken.uid}@no-email.local`;
      dbUser = await getOrCreateUser(
        decodedToken.uid,
        email,
        decodedToken.name,
        decodedToken.email_verified === true
      );
    } catch (dbError) {
      const unavailable = isDatabaseUnavailableError(dbError);
      console.error(
        `[auth] Database user sync failed (${unavailable ? 'unavailable' : 'internal'}):`,
        dbError
      );
      if (unavailable) {
        return res.status(503).json({
          error: 'DATABASE_UNAVAILABLE',
          message:
            'Serviço de perfil temporariamente indisponível. Tente novamente em instantes.',
        });
      }
      return res.status(500).json({
        error: 'INTERNAL_SERVER_ERROR',
        message: 'Não foi possível validar o perfil do usuário no servidor.',
      });
    }

    // 5. Autorização explícita (acesso negado por padrão: apenas status === 'active' é autorizado)
    if (!options.allowUnapproved) {
      if (dbUser.status === 'suspended') {
        return res.status(403).json({
          error: 'ACCOUNT_SUSPENDED',
          message: 'Esta conta encontra-se suspensa pelo proprietário do aplicativo.',
        });
      }
      if (dbUser.status === 'rejected') {
        return res.status(403).json({
          error: 'ACCESS_REJECTED',
          message: 'Sua solicitação de acesso foi recusada pelo proprietário do aplicativo.',
        });
      }
      if (dbUser.status === 'pending') {
        return res.status(403).json({
          error: 'ACCESS_PENDING',
          message:
            'Seu acesso ao LOTUS AI está pendente de aprovação explícita do proprietário.',
        });
      }
      if (dbUser.status !== 'active') {
        return res.status(403).json({
          error: 'ACCESS_NOT_AUTHORIZED',
          message: 'Conta não autorizada para acessar o LOTUS AI.',
        });
      }
    }

    req.dbUser = dbUser;
    return next();
  };
}

export const requireAuth = createRequireAuth();

/**
 * Permite identificar usuários autenticados via Firebase mesmo antes da aprovação,
 * exclusivamente para consultar o próprio status e enviar solicitação de acesso.
 */
export const requireAuthenticatedIdentity = createRequireAuth({ allowUnapproved: true });

export const requireRole = (allowedRoles: ReadonlyArray<UserRole>) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.dbUser) {
      return res.status(401).json({
        error: 'UNAUTHORIZED',
        message: 'Autenticação obrigatória para acessar este recurso.',
      });
    }

    if (req.dbUser.status !== 'active') {
      return res.status(403).json({
        error:
          req.dbUser.status === 'pending'
            ? 'ACCESS_PENDING'
            : req.dbUser.status === 'rejected'
              ? 'ACCESS_REJECTED'
              : req.dbUser.status === 'suspended'
                ? 'ACCOUNT_SUSPENDED'
                : 'ACCESS_NOT_AUTHORIZED',
        message: 'Conta não autorizada para executar esta operação.',
      });
    }

    if (!allowedRoles.includes(req.dbUser.role as UserRole)) {
      return res.status(403).json({
        error: 'FORBIDDEN',
        message: 'Nível de acesso insuficiente para executar esta operação.',
      });
    }

    return next();
  };
};

export const optionalAuth = async (
  req: AuthRequest,
  _res: Response,
  next: NextFunction
) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return next();
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return next();

  let decodedToken: DecodedIdToken;
  try {
    decodedToken = await adminAuth.verifyIdToken(token, false);
  } catch {
    return next();
  }

  if (!decodedToken.uid) {
    return next();
  }

  req.user = decodedToken;

  try {
    const email = decodedToken.email ?? `${decodedToken.uid}@no-email.local`;
    const dbUser = await getOrCreateUser(
      decodedToken.uid,
      email,
      decodedToken.name,
      decodedToken.email_verified === true
    );
    if (dbUser.status === 'active') {
      req.dbUser = dbUser;
    }
  } catch (dbError) {
    console.error('[auth] Optional user sync failed:', dbError);
  }

  return next();
};

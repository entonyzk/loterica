import type { CorsOptions, CorsOptionsDelegate } from 'cors';
import type { Request } from 'express';
import rateLimit, { ipKeyGenerator, type Store } from 'express-rate-limit';
import type { HelmetOptions } from 'helmet';
import { PgRateLimitStore } from '../modules/shared-state/pg-rate-limit-store.ts';

export class CorsForbiddenError extends Error {
  public readonly statusCode = 403;
  public readonly code = 'CORS_ORIGIN_FORBIDDEN';

  constructor(origin: string) {
    super(`Origem não autorizada pela política CORS: ${origin}`);
    this.name = 'CorsForbiddenError';
  }
}

export function getAllowedOrigins(isProd: boolean): string[] {
  const configured = (process.env.CORS_ORIGIN ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter((o) => Boolean(o) && o !== 'MY_APP_URL');

  const appUrl = process.env.APP_URL?.trim();
  const validAppUrl =
    appUrl && appUrl !== 'MY_APP_URL' && /^https?:\/\//i.test(appUrl)
      ? [appUrl.replace(/\/+$/, '')]
      : [];

  if (isProd) {
    return Array.from(new Set([...configured, ...validAppUrl]));
  }

  return Array.from(
    new Set([
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      ...configured,
      ...validAppUrl,
    ])
  );
}

function collectSameOriginHosts(req: Request): string[] {
  const hosts = new Set<string>();
  const directHost = req.get('host')?.trim();
  if (directHost) {
    hosts.add(directHost);
  }

  // Aceita X-Forwarded-Host somente quando Express trust proxy está habilitado
  if (req.app?.get('trust proxy')) {
    const forwardedRaw = req.get('x-forwarded-host');
    const firstHop = forwardedRaw?.split(',')[0]?.trim();
    if (firstHop && /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(firstHop)) {
      hosts.add(firstHop);
    }
  }

  const protocol = req.protocol || 'http';
  const origins: string[] = [];
  for (const h of hosts) {
    origins.push(`${protocol}://${h}`, `https://${h}`);
  }
  return Array.from(new Set(origins));
}

export function buildCorsOptionsDelegate(isProd: boolean): CorsOptionsDelegate<Request> {
  const allowedOrigins = getAllowedOrigins(isProd);

  return (req, callback) => {
    const sameOriginHost = collectSameOriginHosts(req);

    const options: CorsOptions = {
      origin(requestOrigin, originCb) {
        if (!requestOrigin) {
          return originCb(null, true);
        }

        const normalized = requestOrigin.replace(/\/+$/, '');
        if (allowedOrigins.includes(normalized) || sameOriginHost.includes(normalized)) {
          return originCb(null, true);
        }

        return originCb(new CorsForbiddenError(requestOrigin));
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization'],
      maxAge: 600,
    };

    callback(null, options);
  };
}

export function buildHelmetOptions(isProd: boolean): HelmetOptions {
  return {
    // Permite exibição segura no iframe do AI Studio e substitui X-Frame-Options por CSP frame-ancestors
    frameguard: false,
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: isProd
          ? ["'self'", 'https://apis.google.com', 'https://www.gstatic.com']
          : ["'self'", "'unsafe-inline'", 'https://apis.google.com', 'https://www.gstatic.com'],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'blob:', 'https://*.googleusercontent.com'],
        connectSrc: [
          "'self'",
          'https://*.googleapis.com',
          'https://identitytoolkit.googleapis.com',
          'https://securetoken.googleapis.com',
          'https://www.googleapis.com',
        ],
        frameSrc: [
          "'self'",
          'https://*.firebaseapp.com',
          'https://accounts.google.com',
        ],
        manifestSrc: ["'self'"],
        workerSrc: ["'self'", 'blob:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'self'", 'https://aistudio.google.com', 'https://*.google.com'],
        ...(isProd ? {} : { upgradeInsecureRequests: null }),
      },
    },
  };
}

function resolveUserOrIpRateLimitKey(req: Request): string {
  const authReq = req as Request & { dbUser?: { uid?: string } };
  if (authReq.dbUser?.uid) {
    return `uid:${authReq.dbUser.uid}`;
  }
  return ipKeyGenerator(req.ip ?? '127.0.0.1');
}

export function isIsolatedTestRuntime(): boolean {
  if (process.env.ENABLE_PG_SHARED_STATE_IN_TESTS === 'true') {
    return false;
  }
  return process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
}

export function buildRateLimitStore(prefix: string, windowMs: number): Store | undefined {
  if (isIsolatedTestRuntime()) {
    return undefined;
  }
  return new PgRateLimitStore({ prefix, windowMs });
}

export function buildSimulationRateLimiter(options?: { store?: Store }) {
  const windowMs = 5 * 60 * 1000;
  return rateLimit({
    windowMs,
    max: 12,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    passOnStoreError: false,
    store: options?.store ?? buildRateLimitStore('sim:', windowMs),
    keyGenerator: resolveUserOrIpRateLimitKey,
    message: {
      error: 'RATE_LIMIT_EXCEEDED',
      message: 'Limite de simulações por usuário atingido (12 a cada 5 minutos). Aguarde antes de tentar novamente.',
    },
  });
}

export function buildHeavySimulationRateLimiter(options?: { store?: Store }) {
  const windowMs = 2 * 60 * 1000;
  return rateLimit({
    windowMs,
    max: 3,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    passOnStoreError: false,
    store: options?.store ?? buildRateLimitStore('sim-heavy:', windowMs),
    keyGenerator: resolveUserOrIpRateLimitKey,
    skip: (req: Request) => {
      const n = Number(
        (req.body as { numSimulations?: unknown } | undefined)?.numSimulations ?? 0
      );
      return !Number.isFinite(n) || n <= 100_000;
    },
    message: {
      error: 'RATE_LIMIT_EXCEEDED',
      message:
        'Limite de simulações intensivas (> 100.000 sorteios) atingido: máximo de 3 execuções a cada 2 minutos por usuário.',
    },
  });
}

export function buildPythonMathRateLimiter(options?: {
  windowMs?: number;
  max?: number;
  store?: Store;
}) {
  const windowMs = options?.windowMs ?? 5 * 60 * 1000;
  return rateLimit({
    windowMs,
    max: options?.max ?? 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    passOnStoreError: false,
    store: options?.store ?? buildRateLimitStore('py-math:', windowMs),
    keyGenerator: resolveUserOrIpRateLimitKey,
    message: {
      error: 'RATE_LIMIT_EXCEEDED',
      message:
        'Limite de requisições ao motor matemático Python atingido (60 a cada 5 minutos por usuário). Aguarde antes de tentar novamente.',
    },
  });
}

export function buildPythonHeavyMathRateLimiter(options?: {
  windowMs?: number;
  max?: number;
  store?: Store;
}) {
  const windowMs = options?.windowMs ?? 5 * 60 * 1000;
  return rateLimit({
    windowMs,
    max: options?.max ?? 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    passOnStoreError: false,
    store: options?.store ?? buildRateLimitStore('py-heavy:', windowMs),
    keyGenerator: resolveUserOrIpRateLimitKey,
    message: {
      error: 'RATE_LIMIT_EXCEEDED',
      message:
        'Limite de operações combinatórias intensivas atingido (20 a cada 5 minutos por usuário). Aguarde antes de tentar novamente.',
    },
  });
}



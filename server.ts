import 'dotenv/config';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildEnvironmentDiagnostics,
  buildSanitizedMathEngineHealth,
  getSchemaEntitiesCount,
  isBootstrapAdminEmailConfigured,
  resolveLogLevel,
} from './server/config/environment-diagnostics.ts';
import {
  CorsForbiddenError,
  buildCorsOptionsDelegate,
  buildHelmetOptions,
  buildRateLimitStore,
} from './server/config/security.ts';
import { requireAuth } from './server/middleware/auth.ts';
import { ConcurrencyStorageError } from './server/modules/shared-state/pg-concurrency-guard.ts';
import { RateLimitStoreError } from './server/modules/shared-state/pg-rate-limit-store.ts';
import { ReceiptStorageError } from './server/modules/simulation-persistence/pg-receipt-store.ts';
import { adminRouter } from './server/modules/admin/router.ts';
import { isGeminiConfigured } from './server/modules/ai/gemini-service.ts';
import { contestsRouter } from './server/modules/contests/router.ts';
import { adminIngestionRouter } from './server/modules/ingestion/router.ts';
import { lotteriesRouter } from './server/modules/lotteries/router.ts';
import { MATHEMATICAL_INDEPENDENCE_AXIOM } from './server/modules/math-bridge/client.ts';
import { mathRouter } from './server/modules/math-bridge/router.ts';
import {
  scenariosRouter,
  simulationsRouter,
} from './server/modules/math-bridge/simulations-router.ts';
import { simulationsHistoryRouter } from './server/modules/simulation-persistence/history-router.ts';
import { statisticsRouter } from './server/modules/statistics/router.ts';
import { usersRouter } from './server/modules/users/router.ts';
import { buildOpenApiSpec } from './server/openapi.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createApp() {
  const app = express();
  const isProd = process.env.NODE_ENV === 'production';

  app.set('trust proxy', 1);

  // Segurança HTTP e CSP compatível com React, Google Fonts, Firebase Auth, PWA e iframe do AI Studio
  app.use(helmet(buildHelmetOptions(isProd)));

  // Política CORS estrita (aceita same-origin e origens autorizadas em CORS_ORIGIN / APP_URL)
  app.use(cors(buildCorsOptionsDelegate(isProd)));

  const ingestionJsonParser = express.json({ limit: '8mb' });
  const simulationHistoryJsonParser = express.json({ limit: '128kb' });
  const defaultJsonParser = express.json({ limit: '256kb' });
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/admin/ingestion')) {
      return ingestionJsonParser(req, res, next);
    }
    if (req.path.startsWith('/api/simulations/history')) {
      return simulationHistoryJsonParser(req, res, next);
    }
    return defaultJsonParser(req, res, next);
  });

  // Rotas de diagnóstico e contrato OpenAPI: operam mesmo sem PostgreSQL configurado,
  // protegidas por limiter em memória local sem depender do store PostgreSQL compartilhado.
  const diagnosticsLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: {
      error: 'RATE_LIMIT_EXCEEDED',
      message: 'Muitas consultas de diagnóstico em um curto intervalo. Aguarde instantes.',
    },
  });

  app.get('/api/health', diagnosticsLimiter, (_req, res) => {
    const diagnostics = buildEnvironmentDiagnostics();
    res.json({
      service: 'lotus-ai-api',
      status: 'operational',
      version: '5.5.1',
      stage: 'Etapa 5.5.1 — Simulação, Histórico Persistente e Endurecimento',
      environment: isProd ? 'production' : 'development',
      database: 'postgresql-cloudsql',
      axiom: MATHEMATICAL_INDEPENDENCE_AXIOM,
      mathEngine: buildSanitizedMathEngineHealth(),
      aiLayer: {
        provider: 'gemini',
        configured: isGeminiConfigured(),
        isolatedFromMathCalculations: true,
      },
      environmentSummary: diagnostics.summary,
      schemaEntitiesCount: getSchemaEntitiesCount(),
      runtimeConfig: {
        logLevel: resolveLogLevel(),
        bootstrapAdminEmailConfigured: isBootstrapAdminEmailConfigured(),
        corsOriginsConfigured: Boolean(process.env.CORS_ORIGIN?.trim()),
      },
      services: diagnostics.services,
    });
  });

  app.get('/api/docs/openapi.json', diagnosticsLimiter, requireAuth, (_req, res) => {
    res.json(buildOpenApiSpec());
  });

  const generalWindowMs = 15 * 60 * 1000;
  const generalApiLimiter = rateLimit({
    windowMs: generalWindowMs,
    max: 300,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    passOnStoreError: false,
    store: buildRateLimitStore('general:', generalWindowMs),
    message: {
      error: 'RATE_LIMIT_EXCEEDED',
      message: 'Muitas requisições em um curto intervalo. Tente novamente em instantes.',
    },
  });

  const sensitiveWindowMs = 15 * 60 * 1000;
  const sensitiveApiLimiter = rateLimit({
    windowMs: sensitiveWindowMs,
    max: 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    passOnStoreError: false,
    store: buildRateLimitStore('sensitive:', sensitiveWindowMs),
    message: {
      error: 'RATE_LIMIT_EXCEEDED',
      message: 'Limite de requisições para rotas sensíveis atingido. Aguarde antes de tentar novamente.',
    },
  });

  app.use('/api', generalApiLimiter);
  app.use('/api/admin', sensitiveApiLimiter);
  app.use('/api/users', sensitiveApiLimiter);

  app.use('/api/lotteries', lotteriesRouter);
  app.use('/api/contests', contestsRouter);
  app.use('/api/statistics', statisticsRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/admin/ingestion', adminIngestionRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/math', mathRouter);

  // --- Contratos Legados Descontinuados (501 explícito preservado por compatibilidade) ---
  const deprecatedLegacyHandler = (targetStage: string, description: string, replacements: string[]) => {
    return (_req: Request, res: Response) => {
      res.status(501).json({
        error: 'NOT_IMPLEMENTED',
        status: 'deprecated',
        targetStage,
        replacements,
        message: description,
      });
    };
  };

  app.post(
    '/api/simulations',
    deprecatedLegacyHandler(
      'Etapa 5.3+',
      'Rota legada substituída pelas rotas especializadas de simulação e histórico.',
      [
        'POST /api/simulations/monte-carlo',
        'POST /api/simulations/compare',
        'POST /api/scenarios/compare',
        'POST /api/simulations/history',
      ]
    )
  );
  app.post(
    '/api/analyses',
    deprecatedLegacyHandler(
      'Etapa 4–5.3+',
      'Rota legada substituída pelas rotas especializadas de estatística descritiva e simulação.',
      [
        'GET /api/statistics/:lotteryId',
        'POST /api/statistics/:lotteryId/compare-periods',
        'POST /api/simulations/monte-carlo',
      ]
    )
  );

  // --- Rotas da Etapa 5.4 Fase 3: Histórico Persistente de Simulações ---
  app.use('/api/simulations/history', simulationsHistoryRouter);

  // --- Rotas da Etapa 5.3 Fase 2: Monte Carlo e Laboratório de Cenários ---
  app.use('/api/simulations', simulationsRouter);
  app.use('/api/scenarios', scenariosRouter);

  // 404 para rotas /api desconhecidas
  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: 'ENDPOINT_NOT_FOUND',
      message: 'Rota de API não encontrada.',
    });
  });

  // Tratamento centralizado de erros (incluindo rejeição CORS) sem vazamento de stack trace
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof CorsForbiddenError) {
      return res.status(403).json({
        error: err.code,
        message: err.message,
      });
    }

    if (
      err instanceof RateLimitStoreError ||
      err instanceof ConcurrencyStorageError ||
      err instanceof ReceiptStorageError
    ) {
      return res.status(err.statusCode).json({
        error: err.code,
        message: err.message,
      });
    }

    const bodyParserErr = err as Error & { type?: string; status?: number; statusCode?: number };
    if (
      bodyParserErr.type === 'entity.too.large' ||
      bodyParserErr.status === 413 ||
      bodyParserErr.statusCode === 413
    ) {
      return res.status(413).json({
        error: 'PAYLOAD_TOO_LARGE',
        message: 'O corpo da requisição excede o limite permitido para este endpoint.',
      });
    }

    console.error('Unhandled server error:', err);
    return res.status(500).json({
      error: 'INTERNAL_SERVER_ERROR',
      message: isProd ? 'Erro interno do servidor.' : err.message,
    });
  });

  return app;
}

async function startServer() {
  const app = createApp();
  const port = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`LOTUS AI server listening on http://0.0.0.0:${port}`);
  });
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectRun) {
  startServer().catch((err) => {
    console.error('Failed to start LOTUS AI server:', err);
    process.exit(1);
  });
}

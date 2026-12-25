import fs from 'node:fs';
import path from 'node:path';
import { Table, is } from 'drizzle-orm';
import {
  isValidTestDatabaseName,
  resolveDatabaseCredentials,
} from '../../src/db/index.ts';
import * as schema from '../../src/db/schema.ts';
import { isGeminiConfigured } from '../modules/ai/gemini-service.ts';
import {
  getMathEngineArchitectureStatus,
  getMathEngineSimulationTimeoutMs,
} from '../modules/math-bridge/client.ts';
import { resolvePythonServiceToken } from '../modules/math-bridge/service-auth.ts';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const VALID_LOG_LEVELS = new Set<LogLevel>(['debug', 'info', 'warn', 'error']);

export function resolveLogLevel(): LogLevel {
  const raw = process.env.LOG_LEVEL?.trim().toLowerCase() ?? '';
  return VALID_LOG_LEVELS.has(raw as LogLevel) ? (raw as LogLevel) : 'info';
}

export function isBootstrapAdminEmailConfigured(): boolean {
  return Boolean(process.env.BOOTSTRAP_ADMIN_EMAIL?.trim());
}

/**
 * Conta as entidades relacionais (`pgTable`) declaradas em `src/db/schema.ts`
 * sem abrir conexão nem executar SQL no PostgreSQL.
 */
export function getSchemaEntitiesCount(): number {
  return Object.values(schema).filter((value) => is(value, Table)).length;
}

export type ServiceConnectionState =
  | 'ready'
  | 'configured'
  | 'partial'
  | 'not_configured'
  | 'misconfigured';

export interface ServiceDiagnostic {
  id: 'frontend' | 'backend' | 'postgresql' | 'firebase' | 'gemini' | 'math_engine';
  name: string;
  state: ServiceConnectionState;
  configured: boolean;
  requiredForUiStartup: boolean;
  requiredEnvVars: string[];
  missingEnvVars: string[];
  affectedFeatures: string[];
  configurationInstruction: string;
  note?: string;
}

export interface SanitizedMathEngineHealth {
  mode: string;
  configured: boolean;
  authTokenConfigured: boolean;
  timeoutMs: number;
  simulationTimeoutMs: number;
  availableInLocalSandbox: boolean;
  reason: string;
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function checkFirebaseClientConfig(): {
  state: ServiceConnectionState;
  configured: boolean;
  missingFields: string[];
  note: string;
} {
  const requiredFields = ['projectId', 'apiKey', 'appId', 'authDomain'] as const;
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');

  try {
    if (!fs.existsSync(configPath)) {
      return {
        state: 'not_configured',
        configured: false,
        missingFields: [...requiredFields],
        note: 'Arquivo firebase-applet-config.json não encontrado na raiz do projeto.',
      };
    }

    const raw = fs.readFileSync(configPath, 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const missingFields = requiredFields.filter(
      (field) => typeof parsed[field] !== 'string' || String(parsed[field]).trim().length === 0
    );

    if (missingFields.length === 0) {
      return {
        state: 'configured',
        configured: true,
        missingFields: [],
        note: 'Configuração cliente presente. A verificação server-side de tokens depende da identidade do projeto Firebase/GCP no ambiente de execução.',
      };
    }

    return {
      state: missingFields.length === requiredFields.length ? 'not_configured' : 'partial',
      configured: false,
      missingFields: [...missingFields],
      note: 'Configuração cliente do Firebase incompleta.',
    };
  } catch {
    return {
      state: 'misconfigured',
      configured: false,
      missingFields: [...requiredFields],
      note: 'Não foi possível interpretar firebase-applet-config.json.',
    };
  }
}

export function buildSanitizedMathEngineHealth(): SanitizedMathEngineHealth {
  const raw = getMathEngineArchitectureStatus();
  const tokenResolution = resolvePythonServiceToken();
  return {
    mode: raw.mode,
    configured: Boolean(raw.configuredUrl && isValidHttpUrl(raw.configuredUrl)),
    authTokenConfigured: tokenResolution.ok,
    timeoutMs: raw.timeoutMs,
    simulationTimeoutMs: getMathEngineSimulationTimeoutMs(),
    availableInLocalSandbox: raw.availableInLocalSandbox,
    reason: raw.reason,
  };
}

/**
 * Diagnóstico estrutural e não destrutivo do ambiente.
 *
 * - Não executa sondas de rede nem abre conexões com PostgreSQL, Gemini ou Python.
 * - Nunca retorna valores de segredos, senhas, chaves, tokens ou URLs brutas.
 */
export function buildEnvironmentDiagnostics(): {
  services: ServiceDiagnostic[];
  summary: {
    uiCanStart: boolean;
    backendOperational: boolean;
    optionalServicesConfigured: number;
    optionalServicesTotal: number;
    missingExternalServices: string[];
  };
} {
  const isTestEnv = process.env.NODE_ENV === 'test';
  const dbCreds = resolveDatabaseCredentials();
  const dbVarNames = isTestEnv
    ? {
        host: 'TEST_SQL_HOST',
        database: 'TEST_SQL_DB_NAME',
        user: 'TEST_SQL_USER',
        password: 'TEST_SQL_PASSWORD',
      }
    : {
        host: 'SQL_HOST',
        database: 'SQL_DB_NAME',
        user: 'SQL_USER',
        password: 'SQL_PASSWORD',
      };

  const missingDbVars: string[] = [];
  if (!dbCreds.host) missingDbVars.push(dbVarNames.host);
  if (!dbCreds.database) missingDbVars.push(dbVarNames.database);
  if (!dbCreds.user) missingDbVars.push(dbVarNames.user);
  if (!dbCreds.password) missingDbVars.push(dbVarNames.password);

  let pgState: ServiceConnectionState;
  let pgConfigured = false;
  let pgNote: string;

  if (missingDbVars.length === 4) {
    pgState = 'not_configured';
    pgNote = isTestEnv
      ? 'Variáveis TEST_SQL_* ausentes (DB_TEST_GUARD impede fallback para SQL_*).'
      : 'Credenciais SQL_* não configuradas; nenhuma conexão é aberta sem credenciais válidas.';
  } else if (missingDbVars.length > 0) {
    pgState = 'partial';
    pgNote = 'Apenas parte das variáveis do PostgreSQL está definida.';
  } else if (isTestEnv && !isValidTestDatabaseName(dbCreds.database)) {
    pgState = 'misconfigured';
    pgNote = 'TEST_SQL_DB_NAME deve identificar explicitamente um banco de teste (ex.: *_test).';
  } else {
    pgState = 'configured';
    pgConfigured = true;
    pgNote =
      'Variáveis presentes; a conectividade em tempo de execução não é sondada por /api/health.';
  }

  const firebaseCheck = checkFirebaseClientConfig();
  const geminiConfigured = isGeminiConfigured();

  const rawMathUrl = process.env.MATH_ENGINE_URL?.trim() || '';
  const hasMathUrl = rawMathUrl.length > 0;
  const validMathUrl = hasMathUrl && isValidHttpUrl(rawMathUrl);
  const tokenResolution = resolvePythonServiceToken();

  let mathState: ServiceConnectionState;
  let mathConfigured = false;
  const mathMissing: string[] = [];
  if (!hasMathUrl) mathMissing.push('MATH_ENGINE_URL');
  if (!tokenResolution.ok && tokenResolution.code === 'MATH_ENGINE_AUTH_NOT_CONFIGURED') {
    mathMissing.push('MATH_ENGINE_INTERNAL_TOKEN');
  }

  if (!hasMathUrl && !tokenResolution.ok && tokenResolution.code === 'MATH_ENGINE_AUTH_NOT_CONFIGURED') {
    mathState = 'not_configured';
  } else if (hasMathUrl && !validMathUrl) {
    mathState = 'misconfigured';
  } else if (!tokenResolution.ok && tokenResolution.code === 'MATH_ENGINE_AUTH_MISCONFIGURED') {
    mathState = 'misconfigured';
  } else if (!hasMathUrl || !tokenResolution.ok) {
    mathState = 'partial';
  } else {
    mathState = 'configured';
    mathConfigured = true;
  }

  const mathNote =
    mathState === 'configured'
      ? 'URL e token interno configurados; disponibilidade em tempo de execução não é sondada por /api/health.'
      : mathState === 'misconfigured'
        ? hasMathUrl && !validMathUrl
          ? 'MATH_ENGINE_URL deve ser uma URL HTTP/HTTPS válida.'
          : 'MATH_ENGINE_INTERNAL_TOKEN deve possuir comprimento mínimo de 32 caracteres.'
        : 'Sem o microsserviço Python ativo, cálculos especializados e simulações retornam erro explícito sem fallback local.';

  const services: ServiceDiagnostic[] = [
    {
      id: 'frontend',
      name: 'Interface Web (React / Vite)',
      state: 'ready',
      configured: true,
      requiredForUiStartup: false,
      requiredEnvVars: [],
      missingEnvVars: [],
      affectedFeatures: ['Renderização da interface, navegação e visualização teórica pura'],
      configurationInstruction: 'Nenhuma variável obrigatória para abrir a interface.',
    },
    {
      id: 'backend',
      name: 'Backend Express (API)',
      state: 'ready',
      configured: true,
      requiredForUiStartup: false,
      requiredEnvVars: [
        'PORT (opcional, padrão 3000)',
        'CORS_ORIGIN (opcional; mesma origem já é aceita)',
        'LOG_LEVEL (opcional, padrão info)',
        'BOOTSTRAP_ADMIN_EMAIL (opcional)',
      ],
      missingEnvVars: [],
      affectedFeatures: ['Servidor de interface, /api/health e OpenAPI'],
      configurationInstruction:
        'Nenhuma variável obrigatória em desenvolvimento local (usa porta 3000, LOG_LEVEL=info e aceita a origem real do próprio aplicativo).',
    },
    {
      id: 'postgresql',
      name: 'Banco de Dados PostgreSQL',
      state: pgState,
      configured: pgConfigured,
      requiredForUiStartup: false,
      requiredEnvVars: [
        dbVarNames.host,
        dbVarNames.database,
        dbVarNames.user,
        dbVarNames.password,
      ],
      missingEnvVars: missingDbVars,
      affectedFeatures: [
        'Catálogo de modalidades e concursos',
        'Perfis de usuário e RBAC',
        'Ingestão histórica e estatísticas',
        'Histórico persistente de simulações',
        'Rate limit e concorrência compartilhados',
      ],
      configurationInstruction: isTestEnv
        ? 'Defina TEST_SQL_HOST, TEST_SQL_DB_NAME (*_test), TEST_SQL_USER e TEST_SQL_PASSWORD em ambiente isolado de testes.'
        : 'Defina SQL_HOST, SQL_DB_NAME, SQL_USER e SQL_PASSWORD no ambiente do servidor com credenciais válidas de um banco PostgreSQL já migrado.',
      note: pgNote,
    },
    {
      id: 'firebase',
      name: 'Firebase Authentication',
      state: firebaseCheck.state,
      configured: firebaseCheck.configured,
      requiredForUiStartup: false,
      requiredEnvVars: ['firebase-applet-config.json (projectId, apiKey, appId, authDomain)'],
      missingEnvVars: firebaseCheck.missingFields,
      affectedFeatures: ['Login de usuários, proteção de rotas privadas e controle de acesso Admin'],
      configurationInstruction:
        'Mantenha o arquivo firebase-applet-config.json gerado pelo ambiente Firebase e, no servidor, execute sob credenciais válidas do projeto Firebase/GCP.',
      note: firebaseCheck.note,
    },
    {
      id: 'gemini',
      name: 'Gemini AI (camada opcional)',
      state: geminiConfigured ? 'configured' : 'not_configured',
      configured: geminiConfigured,
      requiredForUiStartup: false,
      requiredEnvVars: ['GEMINI_API_KEY'],
      missingEnvVars: geminiConfigured ? [] : ['GEMINI_API_KEY'],
      affectedFeatures: ['Explicações conceituais opcionais via IA (isoladas dos cálculos matemáticos)'],
      configurationInstruction:
        'Defina GEMINI_API_KEY exclusivamente nas variáveis secretas do servidor (nunca com prefixo VITE_).',
    },
    {
      id: 'math_engine',
      name: 'Motor Matemático Python (FastAPI)',
      state: mathState,
      configured: mathConfigured,
      requiredForUiStartup: false,
      requiredEnvVars: [
        'MATH_ENGINE_URL',
        'MATH_ENGINE_INTERNAL_TOKEN',
        'MATH_ENGINE_TIMEOUT_MS (opcional, padrão 5000)',
        'MATH_ENGINE_SIMULATION_TIMEOUT_MS (opcional, padrão 30000)',
      ],
      missingEnvVars: mathMissing,
      affectedFeatures: [
        'Cálculos probabilísticos especializados',
        'Laboratório de combinações',
        'Estatísticas descritivas',
        'Simulações Monte Carlo e Laboratório de Cenários',
      ],
      configurationInstruction:
        'Inicie o serviço em /math_engine e defina MATH_ENGINE_URL e MATH_ENGINE_INTERNAL_TOKEN (mínimo 32 caracteres, idêntico ao serviço Python) exclusivamente no servidor. Timeouts padrão: 5000ms e 30000ms.',
      note: mathNote,
    },
  ];

  const externalServices = services.filter((svc) => svc.requiredForUiStartup === false && svc.id !== 'frontend' && svc.id !== 'backend');
  const configuredCount = externalServices.filter((svc) => svc.configured).length;
  const missingExternalServices = externalServices.filter((svc) => !svc.configured).map((svc) => svc.id);

  return {
    services,
    summary: {
      uiCanStart: true,
      backendOperational: true,
      optionalServicesConfigured: configuredCount,
      optionalServicesTotal: externalServices.length,
      missingExternalServices,
    },
  };
}

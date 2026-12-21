export const PYTHON_SERVICE_TOKEN_HEADER = 'X-Lotus-Service-Token';
export const MIN_PYTHON_SERVICE_TOKEN_LENGTH = 32;

export type ServiceTokenResolution =
  | { ok: true; token: string }
  | { ok: false; code: 'MATH_ENGINE_AUTH_NOT_CONFIGURED' | 'MATH_ENGINE_AUTH_MISCONFIGURED'; message: string };

/**
 * Resolve o segredo compartilhado serviço a serviço Node.js -> Python FastAPI.
 *
 * - Fail-closed: nunca retorna vazio nem fallback inseguro.
 * - Separado de tokens Firebase de usuário (`Authorization: Bearer ...`).
 * - Nunca inclui o valor do segredo em mensagens de erro ou logs.
 */
export function resolvePythonServiceToken(): ServiceTokenResolution {
  const token = process.env.MATH_ENGINE_INTERNAL_TOKEN?.trim();
  if (!token) {
    return {
      ok: false,
      code: 'MATH_ENGINE_AUTH_NOT_CONFIGURED',
      message:
        'Autenticação interna do motor matemático Python não configurada (MATH_ENGINE_INTERNAL_TOKEN ausente).',
    };
  }
  if (token.length < MIN_PYTHON_SERVICE_TOKEN_LENGTH) {
    return {
      ok: false,
      code: 'MATH_ENGINE_AUTH_MISCONFIGURED',
      message: 'Configuração inválida da autenticação interna do motor matemático Python.',
    };
  }
  return { ok: true, token };
}

export function isPythonServiceAuthRejection(status: number): boolean {
  return status === 401 || status === 403;
}

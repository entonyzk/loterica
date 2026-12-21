export interface AuthenticatedFetchOptions {
  /** Token atual mantido em memória. */
  token: string;
  /** Função que força renovação do ID token (ex.: `user.getIdToken(true)`). */
  refreshToken: () => Promise<string | null>;
  /** Callback acionado uma única vez se a sessão não puder ser renovada ou continuar inválida após retry. */
  onSessionInvalid?: () => void | Promise<void>;
  /**
   * Permite repetir requisições não idempotentes (ex.: POST/PATCH) em HTTP 401.
   * Mantido `false` por padrão para evitar repetição insegura de mutações.
   */
  allowNonIdempotentRetry?: boolean;
  /** Implementação fetch opcional (útil para testes unitários). */
  fetchImpl?: typeof fetch;
}

const IDEMPOTENT_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function isMethodSafeToRetry(init?: RequestInit, allowNonIdempotentRetry = false): boolean {
  if (allowNonIdempotentRetry) return true;
  const method = (init?.method ?? 'GET').toUpperCase();
  return IDEMPOTENT_HTTP_METHODS.has(method);
}

function withBearerHeader(init: RequestInit | undefined, token: string): RequestInit {
  const headers = new Headers(init?.headers);
  headers.set('Authorization', `Bearer ${token}`);
  return {
    ...init,
    headers,
  };
}

/**
 * Executa requisição autenticada com renovação controlada de ID Token em HTTP 401:
 * - Tenta renovar via `refreshToken()` no máximo uma vez.
 * - Repete automaticamente apenas métodos idempotentes (GET/HEAD/OPTIONS), salvo opt-in explícito.
 * - Nunca entra em ciclo infinito de renovação.
 * - Notifica `onSessionInvalid` quando a renovação falha ou o retry continua retornando 401.
 */
export async function authenticatedFetch(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  options: AuthenticatedFetchOptions
): Promise<Response> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const firstResponse = await fetchFn(input, withBearerHeader(init, options.token));

  if (firstResponse.status !== 401) {
    return firstResponse;
  }

  let refreshedToken: string | null = null;
  try {
    refreshedToken = await options.refreshToken();
  } catch {
    refreshedToken = null;
  }

  const normalizedRefreshed = refreshedToken?.trim() ?? '';
  if (!normalizedRefreshed) {
    if (options.onSessionInvalid) {
      await options.onSessionInvalid();
    }
    return firstResponse;
  }

  // Não repete operações não idempotentes de maneira insegura.
  if (!isMethodSafeToRetry(init, options.allowNonIdempotentRetry)) {
    return firstResponse;
  }

  const retryResponse = await fetchFn(input, withBearerHeader(init, normalizedRefreshed));
  if (retryResponse.status === 401 && options.onSessionInvalid) {
    await options.onSessionInvalid();
  }

  return retryResponse;
}

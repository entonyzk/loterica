export type ApiErrorKind = 'auth' | 'forbidden' | 'unavailable' | 'unexpected';

export interface ParsedApiError {
  status: number;
  code?: string;
  message: string;
  kind: ApiErrorKind;
}

function classifyApiErrorKind(status: number): ApiErrorKind {
  if (status === 401) return 'auth';
  if (status === 403) return 'forbidden';
  if (status === 502 || status === 503 || status === 504) return 'unavailable';
  return 'unexpected';
}

function defaultMessageForStatus(status: number, fallbackMessage: string): string {
  if (status === 401) {
    return 'Sua sessão expirou ou a autenticação é necessária. Faça login novamente.';
  }
  if (status === 403) {
    return 'Acesso não autorizado para consultar este recurso.';
  }
  if (status === 502 || status === 503 || status === 504) {
    return 'Serviço temporariamente indisponível. Tente novamente em instantes.';
  }
  return fallbackMessage;
}

/**
 * Extrai de forma segura o erro retornado pelo backend preservando o status HTTP
 * e a mensagem estruturada, sem expor stack traces ou payloads internos.
 */
export async function parseApiErrorResponse(
  response: Response,
  fallbackMessage: string
): Promise<ParsedApiError> {
  let code: string | undefined;
  let backendMessage: string | undefined;

  try {
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType || contentType.includes('application/json')) {
      const body = (await response.json()) as Record<string, unknown> | null;
      if (body && typeof body === 'object') {
        if (typeof body.error === 'string' && body.error.trim().length > 0) {
          code = body.error.trim();
        }
        if (typeof body.message === 'string' && body.message.trim().length > 0) {
          backendMessage = body.message.trim();
        }
      }
    }
  } catch {
    // Corpo ausente ou não JSON: utiliza mensagem padrão segura por status HTTP.
  }

  return {
    status: response.status,
    code,
    kind: classifyApiErrorKind(response.status),
    message: backendMessage ?? defaultMessageForStatus(response.status, fallbackMessage),
  };
}

export function formatApiErrorMessage(error: ParsedApiError): string {
  const prefix =
    error.kind === 'auth'
      ? 'Autenticação necessária'
      : error.kind === 'forbidden'
        ? 'Acesso negado'
        : error.kind === 'unavailable'
          ? 'Serviço indisponível'
          : 'Erro na solicitação';

  return `${prefix} (HTTP ${error.status}): ${error.message}`;
}

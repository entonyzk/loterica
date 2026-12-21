import {
  MathEngineError,
  buildPythonServiceAuthHeaders,
  createPythonServiceAuthError,
  getMathEngineTimeoutMs,
  resolvePythonBaseUrl,
} from '../math-bridge/client.ts';
import { isPythonServiceAuthRejection } from '../math-bridge/service-auth.ts';

export interface PythonStatisticsContestInput {
  contest_number: number;
  draw_date: string | null;
  numbers: number[];
  validation_status: string;
  source_name?: string | null;
}

export interface PythonStatisticsBasePayload {
  lottery_code: string;
  universe_min: number;
  universe_max: number;
  drawn_count: number;
  period_label: string;
  total_available_contests: number;
  missing_contests_count: number;
  dataset_version: string | null;
  last_updated_at: string | null;
  source_summary: Record<string, unknown>;
  contests: PythonStatisticsContestInput[];
}

async function postPythonStatistics<T>(path: string, body: unknown): Promise<T> {
  const baseUrl = resolvePythonBaseUrl();
  const timeoutMs = Math.max(getMathEngineTimeoutMs(), 15_000);
  const authHeaders = buildPythonServiceAuthHeaders();

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const isTimeout =
      error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new MathEngineError(
      isTimeout ? 'MATH_ENGINE_TIMEOUT' : 'MATH_ENGINE_UNAVAILABLE',
      isTimeout ? 504 : 503,
      isTimeout
        ? `Motor estatístico Python excedeu o tempo limite (${timeoutMs}ms).`
        : 'Motor estatístico Python indisponível no momento. Nenhuma estatística foi improvisada no navegador.',
      { cause: error }
    );
  }

  if (isPythonServiceAuthRejection(response.status)) {
    throw createPythonServiceAuthError(response.status);
  }

  if (response.status === 422) {
    const errBody = await response.json().catch(() => ({}));
    throw new MathEngineError(
      'MATH_ENGINE_VALIDATION_ERROR',
      422,
      typeof errBody.detail === 'string'
        ? errBody.detail
        : 'Série histórica rejeitada pelo contrato Python de estatísticas.'
    );
  }

  if (!response.ok) {
    throw new MathEngineError(
      'MATH_ENGINE_UPSTREAM_ERROR',
      502,
      `Motor estatístico Python respondeu com erro HTTP ${response.status}.`
    );
  }

  const json = await response.json().catch((err) => {
    throw new MathEngineError(
      'MATH_ENGINE_INVALID_RESPONSE',
      502,
      'Resposta JSON malformada recebida do motor estatístico Python.',
      { cause: err }
    );
  });

  return json as T;
}

export async function requestPythonStatisticsOverview<T = Record<string, unknown>>(
  payload: PythonStatisticsBasePayload
): Promise<T> {
  return postPythonStatistics<T>('/v1/statistics/overview', payload);
}

export async function requestPythonStatisticsFrequencies<T = Record<string, unknown>>(
  payload: PythonStatisticsBasePayload & { sort_by: 'number_asc' | 'freq_desc' | 'freq_asc' }
): Promise<T> {
  return postPythonStatistics<T>('/v1/statistics/frequencies', payload);
}

export async function requestPythonStatisticsIntervals<T = Record<string, unknown>>(
  payload: PythonStatisticsBasePayload
): Promise<T> {
  return postPythonStatistics<T>('/v1/statistics/intervals', payload);
}

export async function requestPythonStatisticsDistributions<T = Record<string, unknown>>(
  payload: PythonStatisticsBasePayload
): Promise<T> {
  return postPythonStatistics<T>('/v1/statistics/distributions', payload);
}

export async function requestPythonStatisticsCooccurrences<T = Record<string, unknown>>(
  payload: PythonStatisticsBasePayload & {
    focus_number?: number | null;
    top_limit?: number;
    include_triples?: boolean;
  }
): Promise<T> {
  return postPythonStatistics<T>('/v1/statistics/cooccurrences', payload);
}

export async function requestPythonComparePeriods<T = Record<string, unknown>>(payload: {
  lottery_code: string;
  universe_min: number;
  universe_max: number;
  drawn_count: number;
  dataset_version: string | null;
  last_updated_at: string | null;
  periods: Array<{ label: string; contests: PythonStatisticsContestInput[] }>;
}): Promise<T> {
  return postPythonStatistics<T>('/v1/statistics/compare-periods', payload);
}

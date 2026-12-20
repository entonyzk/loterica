import type {
  ListSimulationHistoryFilters,
  SaveSimulationHistoryRequest,
  SimulationHistoryApiErrorInfo,
  SimulationHistoryCompareResponse,
  SimulationHistoryDeleteResponse,
  SimulationHistoryDetail,
  SimulationHistoryListResponse,
  SimulationHistorySummary,
  UpdateSimulationHistoryRequest,
} from './history-types';

export class SimulationHistoryApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(info: SimulationHistoryApiErrorInfo) {
    super(info.message);
    this.name = 'SimulationHistoryApiError';
    this.status = info.status;
    this.code = info.code;
    this.details = info.details;
  }
}

function buildAuthHeaders(idToken: string, hasBody: boolean): HeadersInit {
  if (hasBody) {
    return {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }
  return {
    Authorization: `Bearer ${idToken}`,
    Accept: 'application/json',
  };
}

async function parseHistoryResponse<T>(response: Response): Promise<T> {
  const payload = (await response.json().catch(() => null)) as
    | (Record<string, unknown> & T)
    | null;

  if (!response.ok) {
    const code =
      payload && typeof payload.error === 'string' && payload.error.trim()
        ? payload.error
        : `HTTP_${response.status}`;
    const message =
      payload && typeof payload.message === 'string' && payload.message.trim()
        ? payload.message
        : `Falha ao acessar histórico de simulações (HTTP ${response.status}).`;
    const details =
      payload &&
      payload.details &&
      typeof payload.details === 'object' &&
      !Array.isArray(payload.details)
        ? (payload.details as Record<string, unknown>)
        : undefined;
    throw new SimulationHistoryApiError({
      status: response.status,
      code,
      message,
      details,
    });
  }

  return (payload ?? {}) as T;
}

export async function saveSimulationHistory(
  idToken: string,
  input: SaveSimulationHistoryRequest
): Promise<SimulationHistorySummary> {
  const response = await fetch('/api/simulations/history', {
    method: 'POST',
    headers: buildAuthHeaders(idToken, true),
    body: JSON.stringify(input),
  });
  const data = await parseHistoryResponse<{ simulation: SimulationHistorySummary }>(response);
  return data.simulation;
}

export async function fetchSimulationHistoryList(
  idToken: string,
  filters: ListSimulationHistoryFilters = {}
): Promise<SimulationHistoryListResponse> {
  const params = new URLSearchParams();
  if (filters.limit !== undefined) params.set('limit', String(filters.limit));
  if (filters.cursor) params.set('cursor', filters.cursor);
  if (filters.lotteryCode) params.set('lotteryCode', filters.lotteryCode);
  if (filters.simulationKind) params.set('simulationKind', filters.simulationKind);
  if (filters.fromDate) params.set('fromDate', filters.fromDate);
  if (filters.toDate) params.set('toDate', filters.toDate);
  if (filters.search) params.set('search', filters.search);

  const query = params.toString();
  const url = query ? `/api/simulations/history?${query}` : '/api/simulations/history';
  const response = await fetch(url, {
    method: 'GET',
    headers: buildAuthHeaders(idToken, false),
  });
  return parseHistoryResponse<SimulationHistoryListResponse>(response);
}

export async function fetchSimulationHistoryDetail(
  idToken: string,
  publicId: string
): Promise<SimulationHistoryDetail> {
  const response = await fetch(
    `/api/simulations/history/${encodeURIComponent(publicId)}`,
    {
      method: 'GET',
      headers: buildAuthHeaders(idToken, false),
    }
  );
  const data = await parseHistoryResponse<{ simulation: SimulationHistoryDetail }>(response);
  return data.simulation;
}

export async function compareSimulationHistoryItems(
  idToken: string,
  publicIds: string[]
): Promise<SimulationHistoryCompareResponse> {
  const response = await fetch('/api/simulations/history/compare', {
    method: 'POST',
    headers: buildAuthHeaders(idToken, true),
    body: JSON.stringify({ publicIds }),
  });
  return parseHistoryResponse<SimulationHistoryCompareResponse>(response);
}

export async function updateSimulationHistoryMetadata(
  idToken: string,
  publicId: string,
  input: UpdateSimulationHistoryRequest
): Promise<SimulationHistorySummary> {
  const response = await fetch(
    `/api/simulations/history/${encodeURIComponent(publicId)}`,
    {
      method: 'PATCH',
      headers: buildAuthHeaders(idToken, true),
      body: JSON.stringify(input),
    }
  );
  const data = await parseHistoryResponse<{ simulation: SimulationHistorySummary }>(response);
  return data.simulation;
}

export async function deleteSimulationHistoryItem(
  idToken: string,
  publicId: string
): Promise<SimulationHistoryDeleteResponse['deleted']> {
  const response = await fetch(
    `/api/simulations/history/${encodeURIComponent(publicId)}`,
    {
      method: 'DELETE',
      headers: buildAuthHeaders(idToken, false),
    }
  );
  const data = await parseHistoryResponse<SimulationHistoryDeleteResponse>(response);
  return data.deleted;
}

import { useCallback, useState } from 'react';
import {
  SimulationHistoryApiError,
  compareSimulationHistoryItems,
  deleteSimulationHistoryItem,
  fetchSimulationHistoryDetail,
  fetchSimulationHistoryList,
  saveSimulationHistory,
  updateSimulationHistoryMetadata,
} from './history-api';
import type {
  ListSimulationHistoryFilters,
  SaveSimulationHistoryRequest,
  SimulationHistoryApiErrorInfo,
  SimulationHistoryCompareResponse,
  SimulationHistoryDetail,
  SimulationHistorySummary,
  UpdateSimulationHistoryRequest,
} from './history-types';

function toErrorInfo(error: unknown): SimulationHistoryApiErrorInfo {
  if (error instanceof SimulationHistoryApiError) {
    return {
      status: error.status,
      code: error.code,
      message: error.message,
      details: error.details,
    };
  }
  return {
    status: 0,
    code: 'NETWORK_ERROR',
    message:
      error instanceof Error && error.message
        ? error.message
        : 'Falha de comunicação ao acessar o histórico de simulações.',
  };
}

export function useSimulationHistory(idToken: string | null) {
  const [items, setItems] = useState<SimulationHistorySummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingList, setLoadingList] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [saving, setSaving] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [selectedDetail, setSelectedDetail] = useState<SimulationHistoryDetail | null>(null);
  const [comparison, setComparison] = useState<SimulationHistoryCompareResponse | null>(null);
  const [error, setError] = useState<SimulationHistoryApiErrorInfo | null>(null);

  const requireToken = useCallback((): string => {
    if (!idToken) {
      const info: SimulationHistoryApiErrorInfo = {
        status: 401,
        code: 'UNAUTHORIZED',
        message: 'Faça login para gerenciar o histórico de simulações.',
      };
      setError(info);
      throw new SimulationHistoryApiError(info);
    }
    return idToken;
  }, [idToken]);

  const loadList = useCallback(
    async (filters: ListSimulationHistoryFilters = {}, append = false) => {
      const token = requireToken();
      setLoadingList(true);
      setError(null);
      try {
        const res = await fetchSimulationHistoryList(token, filters);
        setItems((prev) => (append ? [...prev, ...res.items] : res.items));
        setNextCursor(res.nextCursor);
        setHasMore(res.hasMore);
        return res;
      } catch (err) {
        const info = toErrorInfo(err);
        setError(info);
        throw err;
      } finally {
        setLoadingList(false);
      }
    },
    [requireToken]
  );

  const loadDetail = useCallback(
    async (publicId: string) => {
      const token = requireToken();
      setLoadingDetail(true);
      setError(null);
      try {
        const detail = await fetchSimulationHistoryDetail(token, publicId);
        setSelectedDetail(detail);
        return detail;
      } catch (err) {
        const info = toErrorInfo(err);
        setError(info);
        throw err;
      } finally {
        setLoadingDetail(false);
      }
    },
    [requireToken]
  );

  const save = useCallback(
    async (input: SaveSimulationHistoryRequest) => {
      const token = requireToken();
      setSaving(true);
      setError(null);
      try {
        const saved = await saveSimulationHistory(token, input);
        setItems((prev) => [saved, ...prev.filter((item) => item.publicId !== saved.publicId)]);
        return saved;
      } catch (err) {
        const info = toErrorInfo(err);
        setError(info);
        throw err;
      } finally {
        setSaving(false);
      }
    },
    [requireToken]
  );

  const updateMetadata = useCallback(
    async (publicId: string, input: UpdateSimulationHistoryRequest) => {
      const token = requireToken();
      setError(null);
      try {
        const updated = await updateSimulationHistoryMetadata(token, publicId, input);
        setItems((prev) =>
          prev.map((item) => (item.publicId === updated.publicId ? updated : item))
        );
        setSelectedDetail((prev) =>
          prev && prev.publicId === updated.publicId ? { ...prev, ...updated } : prev
        );
        return updated;
      } catch (err) {
        const info = toErrorInfo(err);
        setError(info);
        throw err;
      } finally {
        // noop
      }
    },
    [requireToken]
  );

  const remove = useCallback(
    async (publicId: string) => {
      const token = requireToken();
      setError(null);
      try {
        const deleted = await deleteSimulationHistoryItem(token, publicId);
        setItems((prev) => prev.filter((item) => item.publicId !== publicId));
        setSelectedDetail((prev) => (prev && prev.publicId === publicId ? null : prev));
        return deleted;
      } catch (err) {
        const info = toErrorInfo(err);
        setError(info);
        throw err;
      }
    },
    [requireToken]
  );

  const compare = useCallback(
    async (publicIds: string[]) => {
      const token = requireToken();
      setComparing(true);
      setError(null);
      try {
        const res = await compareSimulationHistoryItems(token, publicIds);
        setComparison(res);
        return res;
      } catch (err) {
        const info = toErrorInfo(err);
        setError(info);
        throw err;
      } finally {
        setComparing(false);
      }
    },
    [requireToken]
  );

  const clearError = useCallback(() => setError(null), []);

  return {
    items,
    nextCursor,
    hasMore,
    loadingList,
    loadingDetail,
    saving,
    comparing,
    selectedDetail,
    comparison,
    error,
    loadList,
    loadDetail,
    save,
    updateMetadata,
    remove,
    compare,
    clearError,
  };
}

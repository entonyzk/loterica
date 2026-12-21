import { useCallback, useEffect, useRef, useState } from 'react';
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

export type SimulationHistoryOperation =
  | 'list'
  | 'detail'
  | 'save'
  | 'update'
  | 'delete'
  | 'compare';

export interface SimulationHistoryErrors {
  list: SimulationHistoryApiErrorInfo | null;
  detail: SimulationHistoryApiErrorInfo | null;
  save: SimulationHistoryApiErrorInfo | null;
  update: SimulationHistoryApiErrorInfo | null;
  delete: SimulationHistoryApiErrorInfo | null;
  compare: SimulationHistoryApiErrorInfo | null;
}

const EMPTY_ERRORS: SimulationHistoryErrors = {
  list: null,
  detail: null,
  save: null,
  update: null,
  delete: null,
  compare: null,
};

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
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [saving, setSaving] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [updatingIds, setUpdatingIds] = useState<string[]>([]);
  const [deletingIds, setDeletingIds] = useState<string[]>([]);

  const [selectedDetail, setSelectedDetail] = useState<SimulationHistoryDetail | null>(null);
  const [comparison, setComparison] = useState<SimulationHistoryCompareResponse | null>(null);
  const [errors, setErrors] = useState<SimulationHistoryErrors>(EMPTY_ERRORS);
  const [lastError, setLastError] = useState<SimulationHistoryApiErrorInfo | null>(null);

  const savingExecIdsRef = useRef<Set<string>>(new Set());
  const updatingIdsRef = useRef<Set<string>>(new Set());
  const deletingIdsRef = useRef<Set<string>>(new Set());
  const sessionEpochRef = useRef(0);
  const currentTokenRef = useRef<string | null>(idToken);
  const prevTokenRef = useRef<string | null>(idToken);
  const listReqIdRef = useRef(0);
  const detailReqIdRef = useRef(0);
  const compareReqIdRef = useRef(0);

  const isCurrentSession = useCallback((epoch: number, token: string) => {
    return sessionEpochRef.current === epoch && currentTokenRef.current === token;
  }, []);

  const setOperationError = useCallback(
    (operation: SimulationHistoryOperation, info: SimulationHistoryApiErrorInfo | null) => {
      setErrors((prev) => ({ ...prev, [operation]: info }));
      if (info !== null) {
        setLastError(info);
      }
    },
    []
  );

  // Isola o estado em memória e invalida requisições pendentes quando o usuário faz logout ou troca de sessão.
  useEffect(() => {
    if (prevTokenRef.current !== idToken) {
      prevTokenRef.current = idToken;
      currentTokenRef.current = idToken;
      sessionEpochRef.current += 1;
      listReqIdRef.current += 1;
      detailReqIdRef.current += 1;
      compareReqIdRef.current += 1;
      setItems([]);
      setNextCursor(null);
      setHasMore(false);
      setSelectedDetail(null);
      setComparison(null);
      setErrors(EMPTY_ERRORS);
      setLastError(null);
      setLoadingList(false);
      setLoadingMore(false);
      setLoadingDetail(false);
      setSaving(false);
      setComparing(false);
      setUpdatingIds([]);
      setDeletingIds([]);
      savingExecIdsRef.current.clear();
      updatingIdsRef.current.clear();
      deletingIdsRef.current.clear();
    }
  }, [idToken]);

  const requireToken = useCallback(
    (operation: SimulationHistoryOperation): string => {
      if (!idToken) {
        const info: SimulationHistoryApiErrorInfo = {
          status: 401,
          code: 'UNAUTHORIZED',
          message: 'Faça login para gerenciar o histórico de simulações.',
        };
        setOperationError(operation, info);
        throw new SimulationHistoryApiError(info);
      }
      return idToken;
    },
    [idToken, setOperationError]
  );

  const loadList = useCallback(
    async (filters: ListSimulationHistoryFilters = {}, append = false) => {
      const token = requireToken('list');
      const epoch = sessionEpochRef.current;
      const reqId = (listReqIdRef.current += 1);
      if (append) {
        setLoadingMore(true);
      } else {
        setLoadingList(true);
      }
      setOperationError('list', null);
      try {
        const res = await fetchSimulationHistoryList(token, filters);
        if (!isCurrentSession(epoch, token) || listReqIdRef.current !== reqId) {
          return null;
        }
        setItems((prev) => {
          if (!append) return res.items;
          const existing = new Set(prev.map((item) => item.publicId));
          const merged = [...prev];
          for (const entry of res.items) {
            if (!existing.has(entry.publicId)) {
              merged.push(entry);
            }
          }
          return merged;
        });
        setNextCursor(res.nextCursor);
        setHasMore(res.hasMore);
        return res;
      } catch (err) {
        if (!isCurrentSession(epoch, token) || listReqIdRef.current !== reqId) {
          return null;
        }
        const info = toErrorInfo(err);
        setOperationError('list', info);
        throw err;
      } finally {
        if (isCurrentSession(epoch, token) && listReqIdRef.current === reqId) {
          if (append) {
            setLoadingMore(false);
          } else {
            setLoadingList(false);
          }
        }
      }
    },
    [requireToken, isCurrentSession, setOperationError]
  );

  const loadDetail = useCallback(
    async (publicId: string) => {
      const token = requireToken('detail');
      const epoch = sessionEpochRef.current;
      const reqId = (detailReqIdRef.current += 1);
      setLoadingDetail(true);
      setOperationError('detail', null);
      try {
        const detail = await fetchSimulationHistoryDetail(token, publicId);
        if (!isCurrentSession(epoch, token) || detailReqIdRef.current !== reqId) {
          return null;
        }
        setSelectedDetail(detail);
        return detail;
      } catch (err) {
        if (!isCurrentSession(epoch, token) || detailReqIdRef.current !== reqId) {
          return null;
        }
        const info = toErrorInfo(err);
        setOperationError('detail', info);
        setSelectedDetail(null);
        throw err;
      } finally {
        if (isCurrentSession(epoch, token) && detailReqIdRef.current === reqId) {
          setLoadingDetail(false);
        }
      }
    },
    [requireToken, isCurrentSession, setOperationError]
  );

  const save = useCallback(
    async (input: SaveSimulationHistoryRequest) => {
      const token = requireToken('save');
      const epoch = sessionEpochRef.current;
      if (savingExecIdsRef.current.has(input.engineExecutionId)) {
        return null;
      }
      savingExecIdsRef.current.add(input.engineExecutionId);
      setSaving(true);
      setOperationError('save', null);
      try {
        const saved = await saveSimulationHistory(token, input);
        if (!isCurrentSession(epoch, token)) {
          return null;
        }
        setItems((prev) => [saved, ...prev.filter((item) => item.publicId !== saved.publicId)]);
        return saved;
      } catch (err) {
        if (!isCurrentSession(epoch, token)) {
          return null;
        }
        const info = toErrorInfo(err);
        setOperationError('save', info);
        throw err;
      } finally {
        if (isCurrentSession(epoch, token)) {
          savingExecIdsRef.current.delete(input.engineExecutionId);
          setSaving(savingExecIdsRef.current.size > 0);
        }
      }
    },
    [requireToken, isCurrentSession, setOperationError]
  );

  const updateMetadata = useCallback(
    async (publicId: string, input: UpdateSimulationHistoryRequest) => {
      const token = requireToken('update');
      const epoch = sessionEpochRef.current;
      if (updatingIdsRef.current.has(publicId)) {
        return null;
      }
      updatingIdsRef.current.add(publicId);
      setUpdatingIds(Array.from(updatingIdsRef.current));
      setOperationError('update', null);
      try {
        const updated = await updateSimulationHistoryMetadata(token, publicId, input);
        if (!isCurrentSession(epoch, token)) {
          return null;
        }
        setItems((prev) =>
          prev.map((item) => (item.publicId === updated.publicId ? updated : item))
        );
        setSelectedDetail((prev) =>
          prev && prev.publicId === updated.publicId ? { ...prev, ...updated } : prev
        );
        setComparison((prev) =>
          prev
            ? {
                ...prev,
                items: prev.items.map((item) =>
                  item.publicId === updated.publicId ? updated : item
                ),
              }
            : null
        );
        return updated;
      } catch (err) {
        if (!isCurrentSession(epoch, token)) {
          return null;
        }
        const info = toErrorInfo(err);
        setOperationError('update', info);
        throw err;
      } finally {
        if (isCurrentSession(epoch, token)) {
          updatingIdsRef.current.delete(publicId);
          setUpdatingIds(Array.from(updatingIdsRef.current));
        }
      }
    },
    [requireToken, isCurrentSession, setOperationError]
  );

  const remove = useCallback(
    async (publicId: string) => {
      const token = requireToken('delete');
      const epoch = sessionEpochRef.current;
      if (deletingIdsRef.current.has(publicId)) {
        return null;
      }
      deletingIdsRef.current.add(publicId);
      setDeletingIds(Array.from(deletingIdsRef.current));
      setOperationError('delete', null);
      try {
        const deleted = await deleteSimulationHistoryItem(token, publicId);
        if (!isCurrentSession(epoch, token)) {
          return null;
        }
        setItems((prev) => prev.filter((item) => item.publicId !== publicId));
        setSelectedDetail((prev) => (prev && prev.publicId === publicId ? null : prev));
        setComparison((prev) =>
          prev && prev.items.some((item) => item.publicId === publicId) ? null : prev
        );
        return deleted;
      } catch (err) {
        if (!isCurrentSession(epoch, token)) {
          return null;
        }
        const info = toErrorInfo(err);
        setOperationError('delete', info);
        throw err;
      } finally {
        if (isCurrentSession(epoch, token)) {
          deletingIdsRef.current.delete(publicId);
          setDeletingIds(Array.from(deletingIdsRef.current));
        }
      }
    },
    [requireToken, isCurrentSession, setOperationError]
  );

  const compare = useCallback(
    async (publicIds: string[]) => {
      const token = requireToken('compare');
      const epoch = sessionEpochRef.current;
      const reqId = (compareReqIdRef.current += 1);
      setComparing(true);
      setOperationError('compare', null);
      try {
        const res = await compareSimulationHistoryItems(token, publicIds);
        if (!isCurrentSession(epoch, token) || compareReqIdRef.current !== reqId) {
          return null;
        }
        setComparison(res);
        return res;
      } catch (err) {
        if (!isCurrentSession(epoch, token) || compareReqIdRef.current !== reqId) {
          return null;
        }
        const info = toErrorInfo(err);
        setOperationError('compare', info);
        setComparison(null);
        throw err;
      } finally {
        if (isCurrentSession(epoch, token) && compareReqIdRef.current === reqId) {
          setComparing(false);
        }
      }
    },
    [requireToken, isCurrentSession, setOperationError]
  );

  const clearError = useCallback((operation?: SimulationHistoryOperation) => {
    if (!operation) {
      setErrors(EMPTY_ERRORS);
      setLastError(null);
      return;
    }
    setErrors((prev) => ({ ...prev, [operation]: null }));
    setLastError(null);
  }, []);

  const clearDetail = useCallback(() => {
    detailReqIdRef.current += 1;
    setLoadingDetail(false);
    setSelectedDetail(null);
    setErrors((prev) => ({ ...prev, detail: null }));
  }, []);

  const clearComparison = useCallback(() => {
    compareReqIdRef.current += 1;
    setComparing(false);
    setComparison(null);
    setErrors((prev) => ({ ...prev, compare: null }));
  }, []);

  const updating = updatingIds.length > 0;
  const deleting = deletingIds.length > 0;

  return {
    items,
    nextCursor,
    hasMore,
    loadingList,
    loadingMore,
    loadingDetail,
    saving,
    updating,
    deleting,
    updatingIds,
    deletingIds,
    comparing,
    selectedDetail,
    comparison,
    errors,
    error: lastError,
    loadList,
    loadDetail,
    save,
    updateMetadata,
    remove,
    compare,
    clearError,
    clearDetail,
    clearComparison,
  };
}

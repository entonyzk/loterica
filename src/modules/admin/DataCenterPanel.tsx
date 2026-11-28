import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  FileSpreadsheet,
  GitCompare,
  Play,
  RefreshCw,
  Upload,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';

interface ModalityInventoryRow {
  lotteryId: number;
  code: string;
  name: string;
  status: string;
  totalContests: number;
  eligibleContestsCount?: number;
  firstContestNumber: number | null;
  lastContestNumber: number | null;
  lastDrawDate: string | null;
  lastImportedAt: string | null;
  validCount: number;
  warningCount: number;
  rectifiedCount?: number;
  divergentCount: number;
  pendingValidationCount?: number;
  rejectedCount?: number;
  gapsCount?: number;
  missingContestsCount: number;
  datasetVersionTag: string | null;
  openIssuesCount: number;
  openDivergencesCount: number;
}

interface DataSourceOverviewItem {
  id: number;
  name: string;
  sourceType: string;
  adapterKey: string;
  adapterVersion: string;
  endpointUrl: string;
  validationStatus: string;
  lastCheckedAt: string | null;
  documentationNote: string | null;
}

interface IngestionJobRow {
  id: number;
  lotteryTypeId: number;
  lotteryName: string;
  lotteryCode: string;
  jobType: string;
  sourceName: string;
  adapterKey: string;
  adapterVersion: string;
  status: string;
  totalItems: number;
  processedItems: number;
  insertedItems: number;
  skippedDuplicates: number;
  warningItems: number;
  errorItems: number;
  checkpointState?: {
    nextContestNumber?: number | null;
    requestedStartContest?: number | null;
    requestedEndContest?: number | null;
    rateLimited?: boolean;
    timedOut?: boolean;
  } | null;
  summary?: {
    requestedRange?: { startContest: number; endContest: number } | null;
    consultedRange?: { startContest: number; endContest: number } | null;
    importedRange?: { startContest: number; endContest: number } | null;
    pendingRange?: { startContest: number; endContest: number } | null;
    missingContestsCount?: number;
  } | null;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
}

interface PendingContestRow {
  id: number;
  lotteryTypeId: number;
  lotteryCode: string;
  lotteryName: string;
  contestNumber: number;
  drawDate: string | null;
  status: string;
  validationStatus: string;
  ruleVersionId: number | null;
  resultSourceId: number | null;
  sourceUrl: string | null;
  numbers: number[];
  createdAt: string;
}

interface ValidationIssueRow {
  id: number;
  lotteryTypeId: number;
  lotteryName: string;
  lotteryCode: string;
  contestId: number | null;
  contestNumber: number | null;
  issueType: string;
  severity: string;
  status: string;
  description: string;
  existingPayload: { numbers?: number[]; drawDate?: string | null } | null;
  incomingPayload: { numbers?: number[]; drawDate?: string | null } | null;
  resolutionNotes: string | null;
  createdAt: string;
}

interface ContestRevisionRow {
  id: number;
  contestId: number;
  contestNumber: number;
  lotteryCode: string;
  lotteryName: string;
  revisionNumber: number;
  changeType: string;
  previousSnapshot: { numbers?: number[]; drawDate?: string | null } | null;
  newSnapshot: { numbers?: number[]; drawDate?: string | null } | null;
  reason: string | null;
  createdAt: string;
}

interface ColumnMappingState {
  contestNumberColumn: string;
  drawDateColumn: string;
  numberColumnsText: string;
  numbersCombinedColumn: string;
}

interface TabularPreviewResponse {
  format: 'csv' | 'xlsx';
  headers: string[];
  totalRows: number;
  suggestedMapping: {
    contestNumberColumn?: string;
    drawDateColumn?: string;
    numberColumns?: string[];
    numbersCombinedColumn?: string;
  };
  appliedMapping: {
    contestNumberColumn?: string;
    drawDateColumn?: string;
    numberColumns?: string[];
    numbersCombinedColumn?: string;
  };
  sampleRows: Record<string, string>[];
  parsedContestsPreview: Array<{
    contestNumber: number;
    drawDate: string | null;
    numbers: number[];
  }>;
  parseErrors: Array<{ rowIndex: number; message: string }>;
}

interface BatchResultBanner {
  title: string;
  details: string;
  isError?: boolean;
}

function formatDatePt(value: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('pt-BR');
}

export const DataCenterPanel: React.FC = () => {
  const { idToken, profile } = useAuth();
  const isAdmin = profile?.role === 'admin' || profile?.role === 'super_admin';

  const [activeTab, setActiveTab] = useState<'inventario' | 'importacao' | 'qualidade' | 'jobs'>(
    'inventario'
  );
  const [modalities, setModalities] = useState<ModalityInventoryRow[]>([]);
  const [sources, setSources] = useState<DataSourceOverviewItem[]>([]);
  const [jobs, setJobs] = useState<IngestionJobRow[]>([]);
  const [issues, setIssues] = useState<ValidationIssueRow[]>([]);
  const [pendingContests, setPendingContests] = useState<PendingContestRow[]>([]);
  const [revisions, setRevisions] = useState<ContestRevisionRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [banner, setBanner] = useState<BatchResultBanner | null>(null);

  // Importação CSV/XLSX
  const [selectedLotteryId, setSelectedLotteryId] = useState<string>('');
  const [fileFormat, setFileFormat] = useState<'csv' | 'xlsx'>('csv');
  const [fileName, setFileName] = useState<string>('');
  const [csvText, setCsvText] = useState<string>('');
  const [xlsxBase64, setXlsxBase64] = useState<string>('');
  const [delimiter, setDelimiter] = useState<string>('');
  const [maxItemsBatch, setMaxItemsBatch] = useState<string>('');
  const [mapping, setMapping] = useState<ColumnMappingState>({
    contestNumberColumn: '',
    drawDateColumn: '',
    numberColumnsText: '',
    numbersCombinedColumn: '',
  });
  const [preview, setPreview] = useState<TabularPreviewResponse | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Sincronização via endpoint JSON do portal CAIXA
  const [syncMode, setSyncMode] = useState<'single_contest' | 'range' | 'incremental' | 'full_history'>(
    'incremental'
  );
  const [syncContestNumber, setSyncContestNumber] = useState<string>('');
  const [syncStartContest, setSyncStartContest] = useState<string>('');
  const [syncEndContest, setSyncEndContest] = useState<string>('');
  const [syncMaxBatch, setSyncMaxBatch] = useState<string>('100');
  const [syncAutoDrain, setSyncAutoDrain] = useState<boolean>(false);

  // Resolução de divergências e pendências
  const [issueReasons, setIssueReasons] = useState<Record<number, string>>({});
  const [pendingReasons, setPendingReasons] = useState<Record<number, string>>({});

  const loadAll = useCallback(async () => {
    if (!idToken || !isAdmin) return;
    setLoading(true);
    setLoadError(null);
    try {
      const headers = { Authorization: `Bearer ${idToken}` };
      const [ovRes, jobsRes, qualRes, pendRes, revRes] = await Promise.all([
        fetch('/api/admin/ingestion/overview', { headers }),
        fetch('/api/admin/ingestion/jobs', { headers }),
        fetch('/api/admin/ingestion/quality', { headers }),
        fetch('/api/admin/ingestion/pending', { headers }),
        fetch('/api/admin/ingestion/revisions', { headers }),
      ]);
      if (!ovRes.ok) {
        const err = await ovRes.json().catch(() => ({}));
        throw new Error(err.message || 'Falha ao carregar Central de Dados.');
      }
      const [ovJson, jobsJson, qualJson, pendJson, revJson] = await Promise.all([
        ovRes.json(),
        jobsRes.ok ? jobsRes.json() : Promise.resolve({ items: [] }),
        qualRes.ok ? qualRes.json() : Promise.resolve({ items: [] }),
        pendRes.ok ? pendRes.json() : Promise.resolve({ items: [] }),
        revRes.ok ? revRes.json() : Promise.resolve({ items: [] }),
      ]);

      const mods: ModalityInventoryRow[] = ovJson.modalities ?? [];
      setModalities(mods);
      setSources(ovJson.sources ?? []);
      setJobs(jobsJson.items ?? []);
      setIssues(qualJson.items ?? []);
      setPendingContests(pendJson.items ?? []);
      setRevisions(revJson.items ?? []);

      setSelectedLotteryId((prev) => {
        if (prev) return prev;
        const activeMod = mods.find((m) => m.status === 'active') ?? mods[0];
        return activeMod ? String(activeMod.lotteryId) : '';
      });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Erro ao consultar Central de Dados.');
    } finally {
      setLoading(false);
    }
  }, [idToken, isAdmin]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setPreview(null);
    const isXlsx = file.name.toLowerCase().endsWith('.xlsx');
    const reader = new FileReader();
    if (isXlsx) {
      setFileFormat('xlsx');
      setCsvText('');
      reader.onload = () => {
        const result = String(reader.result ?? '');
        const b64 = result.includes(',') ? result.split(',')[1] : result;
        setXlsxBase64(b64);
      };
      reader.readAsDataURL(file);
    } else {
      setFileFormat('csv');
      setXlsxBase64('');
      reader.onload = () => {
        setCsvText(String(reader.result ?? ''));
      };
      reader.readAsText(file, 'UTF-8');
    }
  };

  function buildColumnMappingPayload() {
    const cols = mapping.numberColumnsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const hasAny =
      mapping.contestNumberColumn.trim() ||
      mapping.drawDateColumn.trim() ||
      cols.length > 0 ||
      mapping.numbersCombinedColumn.trim();
    if (!hasAny) return undefined;
    return {
      ...(mapping.contestNumberColumn.trim()
        ? { contestNumberColumn: mapping.contestNumberColumn.trim() }
        : {}),
      ...(mapping.drawDateColumn.trim() ? { drawDateColumn: mapping.drawDateColumn.trim() } : {}),
      ...(cols.length > 0 ? { numberColumns: cols } : {}),
      ...(mapping.numbersCombinedColumn.trim()
        ? { numbersCombinedColumn: mapping.numbersCombinedColumn.trim() }
        : {}),
    };
  }

  const handlePreview = async () => {
    if (!idToken || !selectedLotteryId) return;
    setBusyAction('preview');
    setBanner(null);
    try {
      const res = await fetch('/api/admin/ingestion/preview', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          lotteryId: Number(selectedLotteryId),
          format: fileFormat,
          ...(fileFormat === 'csv' ? { csvText } : { xlsxBase64 }),
          ...(delimiter ? { delimiter } : {}),
          columnMapping: buildColumnMappingPayload(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.message || 'Falha ao pré-visualizar arquivo.');
      }
      setPreview(json as TabularPreviewResponse);
      const applied = (json as TabularPreviewResponse).appliedMapping;
      setMapping({
        contestNumberColumn: applied.contestNumberColumn ?? '',
        drawDateColumn: applied.drawDateColumn ?? '',
        numberColumnsText: (applied.numberColumns ?? []).join(', '),
        numbersCombinedColumn: applied.numbersCombinedColumn ?? '',
      });
    } catch (err) {
      setBanner({
        title: 'Erro na pré-visualização',
        details: err instanceof Error ? err.message : 'Arquivo inválido.',
        isError: true,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleImport = async () => {
    if (!idToken || !selectedLotteryId) return;
    setBusyAction('import');
    setBanner(null);
    try {
      const parsedMax = maxItemsBatch.trim() ? Number(maxItemsBatch.trim()) : undefined;
      const res = await fetch('/api/admin/ingestion/import', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          lotteryId: Number(selectedLotteryId),
          format: fileFormat,
          fileName: fileName || undefined,
          ...(fileFormat === 'csv' ? { csvText } : { xlsxBase64 }),
          ...(delimiter ? { delimiter } : {}),
          ...(parsedMax && Number.isInteger(parsedMax) && parsedMax > 0
            ? { maxItemsPerExecution: parsedMax }
            : {}),
          columnMapping: buildColumnMappingPayload(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.message || 'Falha na importação do lote.');
      }
      setBanner({
        title: `Lote #${json.jobId} processado (${json.status})`,
        details: `Inseridos: ${json.insertedItems} · Duplicados ignorados: ${json.skippedDuplicates} · Divergências: ${json.divergentItems} · Erros: ${json.errorItems} · Dataset: ${json.datasetVersionTag ?? 'sem alteração'}`,
        isError: false,
      });
      await loadAll();
    } catch (err) {
      setBanner({
        title: 'Importação rejeitada',
        details: err instanceof Error ? err.message : 'Erro ao importar lote.',
        isError: true,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCaixaSync = async () => {
    if (!idToken || !selectedLotteryId) return;
    setBusyAction('sync');
    setBanner(null);
    try {
      const payload: Record<string, unknown> = {
        lotteryId: Number(selectedLotteryId),
        mode: syncMode,
      };
      if (syncMode === 'single_contest' && syncContestNumber.trim()) {
        payload.contestNumber = Number(syncContestNumber.trim());
      }
      if (syncMode === 'range') {
        if (syncStartContest.trim()) payload.startContest = Number(syncStartContest.trim());
        if (syncEndContest.trim()) payload.endContest = Number(syncEndContest.trim());
      }
      if (syncMaxBatch.trim()) {
        payload.maxBatchSize = Number(syncMaxBatch.trim());
      }
      payload.autoDrainBatches = syncAutoDrain;

      const res = await fetch('/api/admin/ingestion/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.message || 'Falha ao sincronizar com o endpoint do portal CAIXA.');
      }
      setBanner({
        title: `Sincronização Portal CAIXA #${json.jobId} (${json.status})`,
        details: `Solicitados: ${json.totalItems} · Inseridos: ${json.insertedItems} · Duplicados: ${json.skippedDuplicates} · Próximo pendente: ${json.nextContestNumber ?? 'concluído'} · Divergências: ${json.divergentItems}`,
        isError: false,
      });
      await loadAll();
    } catch (err) {
      setBanner({
        title: 'Sincronização externa indisponível ou recusada',
        details: err instanceof Error ? err.message : 'Erro de comunicação com o portal público CAIXA.',
        isError: true,
      });
      await loadAll();
    } finally {
      setBusyAction(null);
    }
  };

  const handleResumeJob = async (jobId: number) => {
    if (!idToken) return;
    setBusyAction(`resume-${jobId}`);
    setBanner(null);
    try {
      const res = await fetch(`/api/admin/ingestion/jobs/${jobId}/resume`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || 'Não foi possível retomar o job.');
      setBanner({
        title: `Job #${jobId} retomado (${json.status ?? 'concluído'})`,
        details: `Processados acumulados: ${json.processedItems ?? '—'} · Inseridos acumulados: ${json.insertedItems ?? 0} · Próximo pendente: ${json.nextContestNumber ?? 'nenhum'}`,
        isError: false,
      });
      await loadAll();
    } catch (err) {
      setBanner({
        title: `Erro ao retomar job #${jobId}`,
        details: err instanceof Error ? err.message : 'Falha desconhecida.',
        isError: true,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleReviewPending = async (
    contestId: number,
    action: 'approve_valid' | 'approve_warning' | 'reject'
  ) => {
    if (!idToken) return;
    const reason =
      (pendingReasons[contestId] ?? '').trim() ||
      (action === 'reject'
        ? 'Concurso rejeitado pela auditoria administrativa por ausência de lastro íntegro'
        : action === 'approve_warning'
          ? 'Concurso validado administrativamente com ressalva explícita'
          : 'Concurso homologado administrativamente após conferência de regra histórica e fonte');
    setBusyAction(`pending-${contestId}`);
    setBanner(null);
    try {
      const res = await fetch(`/api/admin/ingestion/contests/${contestId}/review-pending`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ action, reason }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || 'Falha ao revisar concurso pendente.');
      setBanner({
        title: `Concurso #${json.contestNumber} atualizado (${json.validationStatus})`,
        details: `Revisão registrada com sucesso. Cache estatístico e dataset versionado recalculados automaticamente.`,
        isError: false,
      });
      await loadAll();
    } catch (err) {
      setBanner({
        title: `Revisão de concurso recusada`,
        details: err instanceof Error ? err.message : 'Erro desconhecido.',
        isError: true,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleResolveIssue = async (
    issueId: number,
    action: 'keep_existing' | 'rectify_with_incoming' | 'ignore'
  ) => {
    if (!idToken) return;
    const reason =
      (issueReasons[issueId] ?? '').trim() ||
      (action === 'rectify_with_incoming'
        ? 'Retificação oficial auditada na Central de Dados'
        : action === 'keep_existing'
          ? 'Mantido registro oficial existente após conferência'
          : 'Ocorrência avaliada e ignorada pelo administrador');
    setBusyAction(`issue-${issueId}`);
    setBanner(null);
    try {
      const res = await fetch(`/api/admin/ingestion/issues/${issueId}/resolve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ action, reason }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || 'Erro ao resolver ocorrência.');
      setBanner({
        title: `Ocorrência #${issueId} resolvida`,
        details: `Ação aplicada: ${action}. Cache estatístico invalidado automaticamente quando aplicável.`,
        isError: false,
      });
      await loadAll();
    } catch (err) {
      setBanner({
        title: `Falha ao resolver ocorrência #${issueId}`,
        details: err instanceof Error ? err.message : 'Erro desconhecido.',
        isError: true,
      });
    } finally {
      setBusyAction(null);
    }
  };

  if (!isAdmin) return null;

  const openIssuesCount = issues.filter((i) => i.status === 'open').length + pendingContests.length;

  return (
    <section
      aria-label="Central de Dados LOTUS"
      className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/8 pb-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-neutral-400">
            <Database className="h-3.5 w-3.5 text-[#D4AF37]" aria-hidden="true" />
            <span className="font-medium text-[#E5C158]">Etapa 4 · Ingestão e Governança</span>
          </div>
          <h2 className="mt-1 font-display text-lg font-semibold text-[#F1F2F4]">
            Central de Dados LOTUS
          </h2>
          <p className="mt-0.5 text-xs text-neutral-400">
            Coleta oficial isolada, importação auditada CSV/XLSX, controle de divergências e
            versionamento imutável de séries históricas.
          </p>
        </div>

        <button
          type="button"
          onClick={loadAll}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-white/12 bg-[#0D0F14] px-3 py-1.5 text-xs font-medium text-neutral-200 hover:border-[#D4AF37]/40 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Atualizar
        </button>
      </div>

      {/* Sub-abas da Central de Dados */}
      <div className="flex flex-wrap gap-2 border-b border-white/8 pb-3" role="tablist">
        {[
          { id: 'inventario', label: 'Inventário e Fontes' },
          { id: 'importacao', label: 'Importação CSV/XLSX e Sync CAIXA' },
          { id: 'qualidade', label: `Qualidade e Divergências (${openIssuesCount})` },
          { id: 'jobs', label: `Jobs e Revisões (${jobs.length})` },
        ].map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id as typeof activeTab)}
              className={`rounded-lg px-3.5 py-2 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                active
                  ? 'bg-[#D4AF37] text-[#0A0B0E]'
                  : 'border border-white/10 bg-[#0D0F14] text-neutral-300 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {loadError && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/5 p-3 text-xs text-red-300">
          {loadError}
        </div>
      )}

      {banner && (
        <div
          className={`flex items-start gap-2.5 rounded-lg border p-3 text-xs ${
            banner.isError
              ? 'border-red-500/30 bg-red-500/5 text-red-200'
              : 'border-[#D4AF37]/30 bg-[#D4AF37]/5 text-neutral-200'
          }`}
        >
          {banner.isError ? (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#E5C158]" />
          )}
          <div>
            <p className="font-medium">{banner.title}</p>
            <p className="mt-0.5 text-neutral-300">{banner.details}</p>
          </div>
        </div>
      )}

      {/* TAB 1: Inventário */}
      {activeTab === 'inventario' && (
        <div className="space-y-6">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/8 text-neutral-400">
                <tr>
                  <th className="py-2 pr-4 font-medium">Modalidade</th>
                  <th className="py-2 px-3 font-medium">Regra</th>
                  <th className="py-2 px-3 text-right font-medium">Elegíveis / Total</th>
                  <th className="py-2 px-3 text-right font-medium">Estados (V/R/P/D/Rej)</th>
                  <th className="py-2 px-3 font-medium">Faixa</th>
                  <th className="py-2 px-3 font-medium">Dataset</th>
                  <th className="py-2 px-3 text-right font-medium">Lacunas / Ocorrências</th>
                  <th className="py-2 pl-3 text-right font-medium">Última Atualização</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/6">
                {modalities.map((m) => (
                  <tr key={m.lotteryId}>
                    <td className="py-2.5 pr-4 font-medium text-neutral-200">{m.name}</td>
                    <td
                      className={`py-2.5 px-3 font-mono-tabular ${
                        m.status === 'active' ? 'text-[#E5C158]' : 'text-neutral-500'
                      }`}
                    >
                      {m.status === 'active' ? 'Ativa' : 'Aguardando'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-tabular text-neutral-200">
                      {m.eligibleContestsCount ?? m.validCount + m.warningCount} / {m.totalContests}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-tabular text-neutral-400">
                      {m.validCount}+{m.warningCount} / {m.rectifiedCount ?? 0} /{' '}
                      {m.pendingValidationCount ?? 0} / {m.divergentCount} / {m.rejectedCount ?? 0}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular text-neutral-400">
                      {m.firstContestNumber !== null && m.lastContestNumber !== null
                        ? `#${m.firstContestNumber} – #${m.lastContestNumber}`
                        : '—'}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular text-neutral-400">
                      {m.datasetVersionTag ?? 'sem dataset'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-tabular text-neutral-300">
                      {m.gapsCount ?? 0} gap ({m.missingContestsCount} conc.) / {m.openIssuesCount} ab.
                    </td>
                    <td className="py-2.5 pl-3 text-right font-mono-tabular text-neutral-400">
                      {formatDatePt(m.lastImportedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="border-t border-white/8 pt-4">
            <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
              Adaptadores e Fontes Registradas
            </h3>
            <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
              {sources.map((src) => (
                <div
                  key={src.id}
                  className="rounded-lg border border-white/8 bg-[#0D0F14] p-3.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-neutral-200">{src.name}</span>
                    <span className="font-mono-tabular text-[#E5C158]">{src.validationStatus}</span>
                  </div>
                  <p className="mt-1 font-mono-tabular text-[11px] text-neutral-400">
                    {src.adapterKey} · v{src.adapterVersion}
                  </p>
                  {src.documentationNote && (
                    <p className="mt-1.5 text-[11px] leading-relaxed text-neutral-400">
                      {src.documentationNote}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Importação CSV/XLSX e Sync CAIXA */}
      {activeTab === 'importacao' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-4 rounded-lg border border-white/8 bg-[#0D0F14] p-5 lg:col-span-7">
            <div className="flex items-center gap-2">
              <FileSpreadsheet className="h-4 w-4 text-[#D4AF37]" />
              <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
                Importação Tabular Auditada (CSV ou XLSX)
              </h3>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-xs text-neutral-300">
                Modalidade de destino
                <select
                  aria-label="Modalidade de destino para importação"
                  value={selectedLotteryId}
                  onChange={(e) => setSelectedLotteryId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-white/12 bg-[#12141A] px-3 py-2 text-xs text-neutral-100"
                >
                  {modalities.map((m) => (
                    <option key={m.lotteryId} value={m.lotteryId}>
                      {m.name} ({m.status === 'active' ? 'Ativa' : 'Aguardando regras'})
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-xs text-neutral-300">
                Arquivo oficial (.csv ou .xlsx)
                <input
                  type="file"
                  accept=".csv,.txt,.xlsx"
                  aria-label="Selecionar arquivo CSV ou XLSX"
                  onChange={handleFileChange}
                  className="mt-1 block w-full text-xs text-neutral-300 file:mr-3 file:rounded-md file:border-0 file:bg-[#1E222B] file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-neutral-200"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="block text-xs text-neutral-300">
                Formato
                <select
                  aria-label="Formato do arquivo"
                  value={fileFormat}
                  onChange={(e) => setFileFormat(e.target.value as 'csv' | 'xlsx')}
                  className="mt-1 w-full rounded-lg border border-white/12 bg-[#12141A] px-3 py-2 text-xs text-neutral-100"
                >
                  <option value="csv">CSV / TXT</option>
                  <option value="xlsx">Planilha XLSX</option>
                </select>
              </label>

              <label className="block text-xs text-neutral-300">
                Delimitador CSV (opcional)
                <select
                  aria-label="Delimitador CSV"
                  value={delimiter}
                  onChange={(e) => setDelimiter(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-white/12 bg-[#12141A] px-3 py-2 text-xs text-neutral-100"
                >
                  <option value="">Detectar automaticamente</option>
                  <option value=";">Ponto e vírgula (;)</option>
                  <option value=",">Vírgula (,)</option>
                </select>
              </label>

              <label className="block text-xs text-neutral-300">
                Limite por execução (opcional)
                <input
                  type="number"
                  min={1}
                  placeholder="Todos (padrão)"
                  value={maxItemsBatch}
                  onChange={(e) => setMaxItemsBatch(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-white/12 bg-[#12141A] px-3 py-2 font-mono-tabular text-xs text-neutral-100"
                />
              </label>
            </div>

            {fileFormat === 'csv' && (
              <label className="block text-xs text-neutral-300">
                Conteúdo CSV (ou colado diretamente)
                <textarea
                  rows={4}
                  aria-label="Conteúdo CSV para importação"
                  placeholder="Concurso;Data Sorteio;Bola1;Bola2;Bola3;Bola4;Bola5;Bola6"
                  value={csvText}
                  onChange={(e) => setCsvText(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-white/12 bg-[#12141A] p-2.5 font-mono-tabular text-xs text-neutral-100"
                />
              </label>
            )}

            {/* Mapeamento explícito (preenchido automaticamente após preview) */}
            <div className="grid grid-cols-1 gap-2.5 border-t border-white/8 pt-3 sm:grid-cols-2">
              <label className="block text-[11px] text-neutral-400">
                Coluna Concurso
                <input
                  type="text"
                  value={mapping.contestNumberColumn}
                  onChange={(e) =>
                    setMapping((m) => ({ ...m, contestNumberColumn: e.target.value }))
                  }
                  placeholder="Auto (ex: Concurso)"
                  className="mt-1 w-full rounded-md border border-white/10 bg-[#12141A] px-2.5 py-1.5 text-xs text-neutral-100"
                />
              </label>
              <label className="block text-[11px] text-neutral-400">
                Coluna Data do Sorteio
                <input
                  type="text"
                  value={mapping.drawDateColumn}
                  onChange={(e) => setMapping((m) => ({ ...m, drawDateColumn: e.target.value }))}
                  placeholder="Auto (ex: Data do Sorteio)"
                  className="mt-1 w-full rounded-md border border-white/10 bg-[#12141A] px-2.5 py-1.5 text-xs text-neutral-100"
                />
              </label>
              <label className="block text-[11px] text-neutral-400">
                Colunas das Dezenas (separadas por vírgula)
                <input
                  type="text"
                  value={mapping.numberColumnsText}
                  onChange={(e) =>
                    setMapping((m) => ({ ...m, numberColumnsText: e.target.value }))
                  }
                  placeholder="Auto (ex: Bola1, Bola2, ...)"
                  className="mt-1 w-full rounded-md border border-white/10 bg-[#12141A] px-2.5 py-1.5 text-xs text-neutral-100"
                />
              </label>
              <label className="block text-[11px] text-neutral-400">
                Ou coluna única combinada
                <input
                  type="text"
                  value={mapping.numbersCombinedColumn}
                  onChange={(e) =>
                    setMapping((m) => ({ ...m, numbersCombinedColumn: e.target.value }))
                  }
                  placeholder="Opcional (ex: Dezenas)"
                  className="mt-1 w-full rounded-md border border-white/10 bg-[#12141A] px-2.5 py-1.5 text-xs text-neutral-100"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={handlePreview}
                disabled={busyAction !== null || (fileFormat === 'csv' ? !csvText : !xlsxBase64)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/14 bg-[#181B22] px-3.5 py-2 text-xs font-medium text-neutral-100 hover:border-[#D4AF37]/50 cursor-pointer disabled:opacity-50"
              >
                Pré-visualizar
              </button>
              <button
                type="button"
                onClick={handleImport}
                disabled={busyAction !== null || (fileFormat === 'csv' ? !csvText : !xlsxBase64)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-semibold text-[#0A0B0E] hover:bg-[#E5C158] cursor-pointer disabled:opacity-50"
              >
                <Upload className="h-3.5 w-3.5" />
                {busyAction === 'import' ? 'Importando...' : 'Importar Lote'}
              </button>
            </div>

            {preview && (
              <div className="rounded-lg border border-white/8 bg-[#12141A] p-3.5 text-xs space-y-2">
                <p className="font-medium text-[#E5C158]">
                  Prévia: {preview.totalRows} linhas detectadas · {preview.parsedContestsPreview.length} concursos interpretados na amostra
                </p>
                <p className="font-mono-tabular text-[11px] text-neutral-400">
                  Colunas: {preview.headers.join(', ')}
                </p>
                {preview.parseErrors.length > 0 && (
                  <p className="text-red-300">
                    Erros na amostra: {preview.parseErrors.map((e) => e.message).join(' | ')}
                  </p>
                )}
                {preview.parsedContestsPreview.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[11px]">
                      <thead className="border-b border-white/8 text-neutral-400">
                        <tr>
                          <th className="py-1.5 pr-3">Concurso</th>
                          <th className="py-1.5 px-3">Data</th>
                          <th className="py-1.5 pl-3">Dezenas</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/6">
                        {preview.parsedContestsPreview.slice(0, 5).map((item) => (
                          <tr key={item.contestNumber}>
                            <td className="py-1.5 pr-3 font-mono-tabular text-[#E5C158]">
                              #{item.contestNumber}
                            </td>
                            <td className="py-1.5 px-3 font-mono-tabular text-neutral-300">
                              {formatDatePt(item.drawDate)}
                            </td>
                            <td className="py-1.5 pl-3 font-mono-tabular text-neutral-200">
                              {item.numbers.map((n) => String(n).padStart(2, '0')).join(' - ')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Sincronização CAIXA Isolada */}
          <div className="space-y-4 rounded-lg border border-white/8 bg-[#0D0F14] p-5 lg:col-span-5">
            <div className="flex items-center gap-2">
              <GitCompare className="h-4 w-4 text-[#8B5CF6]" />
              <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
                Sincronização Portal CAIXA (Endpoint Público sem SLA Oficial)
              </h3>
            </div>
            <p className="text-xs leading-relaxed text-neutral-400">
              Adaptador HTTP isolado que consulta o endpoint JSON público do portal CAIXA em lotes
              com checkpoint, throttle e proteção contra sobrescrita. Para carga massiva garantida,
              use também a importação CSV/XLSX oficial ao lado.
            </p>

            <label className="block text-xs text-neutral-300">
              Modo de coleta
              <select
                aria-label="Modo de sincronização CAIXA"
                value={syncMode}
                onChange={(e) => setSyncMode(e.target.value as typeof syncMode)}
                className="mt-1 w-full rounded-lg border border-white/12 bg-[#12141A] px-3 py-2 text-xs text-neutral-100"
              >
                <option value="incremental">Incremental (a partir do último armazenado)</option>
                <option value="single_contest">Concurso único</option>
                <option value="range">Faixa de concursos (em lotes)</option>
                <option value="full_history">Série completa (em lotes)</option>
              </select>
            </label>

            {syncMode === 'single_contest' && (
              <label className="block text-xs text-neutral-300">
                Número do concurso (opcional — vazio busca o último)
                <input
                  type="number"
                  min={1}
                  value={syncContestNumber}
                  onChange={(e) => setSyncContestNumber(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-white/12 bg-[#12141A] px-3 py-2 font-mono-tabular text-xs text-neutral-100"
                />
              </label>
            )}

            {syncMode === 'range' && (
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-xs text-neutral-300">
                  Concurso inicial
                  <input
                    type="number"
                    min={1}
                    value={syncStartContest}
                    onChange={(e) => setSyncStartContest(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-white/12 bg-[#12141A] px-3 py-2 font-mono-tabular text-xs text-neutral-100"
                  />
                </label>
                <label className="block text-xs text-neutral-300">
                  Concurso final
                  <input
                    type="number"
                    min={1}
                    value={syncEndContest}
                    onChange={(e) => setSyncEndContest(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-white/12 bg-[#12141A] px-3 py-2 font-mono-tabular text-xs text-neutral-100"
                  />
                </label>
              </div>
            )}

            <label className="block text-xs text-neutral-300">
              Tamanho do lote por execução
              <input
                type="number"
                min={1}
                max={500}
                value={syncMaxBatch}
                onChange={(e) => setSyncMaxBatch(e.target.value)}
                className="mt-1 w-full rounded-lg border border-white/12 bg-[#12141A] px-3 py-2 font-mono-tabular text-xs text-neutral-100"
              />
            </label>

            <label className="inline-flex items-center gap-2 text-xs text-neutral-300 cursor-pointer">
              <input
                type="checkbox"
                checked={syncAutoDrain}
                onChange={(e) => setSyncAutoDrain(e.target.checked)}
                className="rounded border-white/20 bg-[#12141A]"
              />
              <span>Drenar múltiplos lotes automaticamente até concluir ou pausar por 429/timeout</span>
            </label>

            <button
              type="button"
              onClick={handleCaixaSync}
              disabled={busyAction !== null || !selectedLotteryId}
              className="w-full rounded-lg border border-[#8B5CF6]/50 bg-[#7C3AED]/15 px-4 py-2 text-xs font-semibold text-neutral-100 hover:bg-[#7C3AED]/25 cursor-pointer disabled:opacity-50"
            >
              {busyAction === 'sync' ? 'Sincronizando...' : 'Sincronizar Portal Público CAIXA'}
            </button>
          </div>
        </div>
      )}

      {/* TAB 3: Qualidade, Pendências e Divergências */}
      {activeTab === 'qualidade' && (
        <div className="space-y-6">
          {/* Concursos pendentes de validação */}
          <div className="space-y-3">
            <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
              Concursos Pendentes de Revisão Administrativa (`pending_validation`: {pendingContests.length})
            </h3>
            {pendingContests.length === 0 ? (
              <p className="text-xs text-neutral-400">
                Nenhum concurso aguardando promoção ou rejeição manual (`pending_validation`).
              </p>
            ) : (
              <div className="space-y-3">
                {pendingContests.map((pc) => (
                  <div
                    key={pc.id}
                    className="rounded-lg border border-amber-500/25 bg-[#0D0F14] p-4 text-xs space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-neutral-200">
                        {pc.lotteryName} · Concurso #{pc.contestNumber} ({formatDatePt(pc.drawDate)})
                      </span>
                      <span className="font-mono-tabular text-amber-300">
                        {pc.validationStatus} · Fonte: {pc.sourceUrl ?? (pc.resultSourceId ? `src#${pc.resultSourceId}` : 'ausente')}
                      </span>
                    </div>
                    <p className="font-mono-tabular text-neutral-300">
                      Dezenas: {pc.numbers.map((n) => String(n).padStart(2, '0')).join(' · ')}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <input
                        type="text"
                        placeholder="Justificativa auditável da decisão..."
                        value={pendingReasons[pc.id] ?? ''}
                        onChange={(e) =>
                          setPendingReasons((prev) => ({ ...prev, [pc.id]: e.target.value }))
                        }
                        className="min-w-[220px] flex-1 rounded-md border border-white/12 bg-[#12141A] px-2.5 py-1.5 text-xs text-neutral-100"
                      />
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => handleReviewPending(pc.id, 'approve_valid')}
                        className="rounded-md bg-[#D4AF37] px-3 py-1.5 text-xs font-semibold text-[#0A0B0E] hover:bg-[#E5C158] cursor-pointer"
                      >
                        Aprovar (Válido)
                      </button>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => handleReviewPending(pc.id, 'approve_warning')}
                        className="rounded-md border border-white/14 bg-[#181B22] px-3 py-1.5 text-xs text-neutral-200 hover:text-white cursor-pointer"
                      >
                        Aprovar c/ Ressalva
                      </button>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => handleReviewPending(pc.id, 'reject')}
                        className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-1.5 text-xs text-red-300 hover:bg-red-500/20 cursor-pointer"
                      >
                        Rejeitar
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-3 border-t border-white/8 pt-4">
            <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
              Ocorrências, Lacunas e Divergências de Fonte ({issues.length})
            </h3>
            {issues.length === 0 ? (
              <p className="text-xs text-neutral-400">
                Nenhuma divergência, lacuna de sequência ou ocorrência de validação registrada.
              </p>
            ) : (
              <div className="space-y-3">
                {issues.map((issue) => (
                  <div
                    key={issue.id}
                    className="rounded-lg border border-white/8 bg-[#0D0F14] p-4 text-xs space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-medium text-neutral-200">
                        #{issue.id} · {issue.lotteryName}
                        {issue.contestNumber !== null ? ` · Concurso #${issue.contestNumber}` : ''}
                      </div>
                      <div className="font-mono-tabular text-neutral-400">
                        {issue.issueType} · {issue.severity} ·{' '}
                        <span className={issue.status === 'open' ? 'text-[#E5C158]' : 'text-neutral-400'}>
                          {issue.status}
                        </span>
                      </div>
                    </div>
                    <p className="text-neutral-300">{issue.description}</p>

                    {issue.existingPayload?.numbers && issue.incomingPayload?.numbers && (
                      <div className="grid grid-cols-1 gap-2 rounded-md border border-white/6 bg-[#12141A] p-2.5 font-mono-tabular text-[11px] sm:grid-cols-2">
                        <div>
                          <span className="text-neutral-400">Armazenado: </span>
                          <span className="text-neutral-200">
                            {issue.existingPayload.numbers.join(', ')}
                          </span>
                        </div>
                        <div>
                          <span className="text-neutral-400">Entrada recebida: </span>
                          <span className="text-[#E5C158]">
                            {issue.incomingPayload.numbers.join(', ')}
                          </span>
                        </div>
                      </div>
                    )}

                    {issue.status === 'open' ? (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <input
                          type="text"
                          placeholder="Justificativa auditável da decisão..."
                          value={issueReasons[issue.id] ?? ''}
                          onChange={(e) =>
                            setIssueReasons((prev) => ({ ...prev, [issue.id]: e.target.value }))
                          }
                          className="min-w-[240px] flex-1 rounded-md border border-white/12 bg-[#12141A] px-2.5 py-1.5 text-xs text-neutral-100"
                        />
                        {issue.issueType === 'source_divergence' && (
                          <>
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => handleResolveIssue(issue.id, 'keep_existing')}
                              className="rounded-md border border-white/14 bg-[#181B22] px-3 py-1.5 text-xs text-neutral-200 hover:text-white cursor-pointer"
                            >
                              Manter Existente
                            </button>
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => handleResolveIssue(issue.id, 'rectify_with_incoming')}
                              className="rounded-md bg-[#D4AF37] px-3 py-1.5 text-xs font-semibold text-[#0A0B0E] hover:bg-[#E5C158] cursor-pointer"
                            >
                              Retificar com Entrada
                            </button>
                          </>
                        )}
                        {issue.issueType !== 'source_divergence' && (
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() => handleResolveIssue(issue.id, 'ignore')}
                            className="rounded-md border border-white/14 bg-[#181B22] px-3 py-1.5 text-xs text-neutral-200 hover:text-white cursor-pointer"
                          >
                            Registrar Ciência
                          </button>
                        )}
                      </div>
                    ) : (
                      issue.resolutionNotes && (
                        <p className="text-[11px] text-neutral-400">
                          Resolução: {issue.resolutionNotes}
                        </p>
                      )
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: Jobs e Revisões */}
      {activeTab === 'jobs' && (
        <div className="space-y-6">
          <div className="overflow-x-auto">
            <h3 className="mb-2 font-display text-sm font-semibold text-[#F1F2F4]">
              Execuções de Ingestão (Jobs)
            </h3>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/8 text-neutral-400">
                <tr>
                  <th className="py-2 pr-3 font-medium">Job</th>
                  <th className="py-2 px-3 font-medium">Modalidade</th>
                  <th className="py-2 px-3 font-medium">Tipo / Adaptador</th>
                  <th className="py-2 px-3 font-medium">Intervalos / Checkpoint</th>
                  <th className="py-2 px-3 font-medium">Status</th>
                  <th className="py-2 px-3 text-right font-medium">Inseridos / Dup. / Erros</th>
                  <th className="py-2 pl-3 text-right font-medium">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/6">
                {jobs.map((job) => (
                  <tr key={job.id}>
                    <td className="py-2 pr-3 font-mono-tabular text-[#E5C158]">#{job.id}</td>
                    <td className="py-2 px-3 text-neutral-200">{job.lotteryName}</td>
                    <td className="py-2 px-3 font-mono-tabular text-neutral-400">
                      {job.jobType} ({job.adapterKey})
                    </td>
                    <td className="py-2 px-3 font-mono-tabular text-[11px] text-neutral-400">
                      {job.summary?.requestedRange
                        ? `Sol: #${job.summary.requestedRange.startContest}–#${job.summary.requestedRange.endContest}`
                        : `Tot: ${job.totalItems}`}
                      {job.checkpointState?.nextContestNumber != null
                        ? ` · Próx: #${job.checkpointState.nextContestNumber}`
                        : ''}
                    </td>
                    <td className="py-2 px-3 font-mono-tabular text-neutral-200">{job.status}</td>
                    <td className="py-2 px-3 text-right font-mono-tabular text-neutral-300">
                      {job.insertedItems} / {job.skippedDuplicates} / {job.errorItems}
                    </td>
                    <td className="py-2 pl-3 text-right">
                      {job.status === 'paused' ? (
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => handleResumeJob(job.id)}
                          className="inline-flex items-center gap-1 rounded-md bg-[#D4AF37] px-2.5 py-1 text-[11px] font-semibold text-[#0A0B0E] cursor-pointer"
                        >
                          <Play className="h-3 w-3" />
                          Retomar
                        </button>
                      ) : (
                        <span className="text-neutral-500">—</span>
                      )}
                    </td>
                  </tr>
                ))}
                {jobs.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-4 text-center text-neutral-500">
                      Nenhum job de ingestão executado até o momento.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="border-t border-white/8 pt-4 overflow-x-auto">
            <h3 className="mb-2 font-display text-sm font-semibold text-[#F1F2F4]">
              Trilha de Revisões de Concursos (`contest_revisions`)
            </h3>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/8 text-neutral-400">
                <tr>
                  <th className="py-2 pr-3 font-medium">Modalidade / Concurso</th>
                  <th className="py-2 px-3 font-medium">Revisão</th>
                  <th className="py-2 px-3 font-medium">Tipo</th>
                  <th className="py-2 px-3 font-medium">Motivo</th>
                  <th className="py-2 pl-3 text-right font-medium">Data</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/6">
                {revisions.map((rev) => (
                  <tr key={rev.id}>
                    <td className="py-2 pr-3 text-neutral-200">
                      {rev.lotteryName} #{rev.contestNumber}
                    </td>
                    <td className="py-2 px-3 font-mono-tabular text-[#E5C158]">
                      rev.{rev.revisionNumber}
                    </td>
                    <td className="py-2 px-3 font-mono-tabular text-neutral-400">
                      {rev.changeType}
                    </td>
                    <td className="py-2 px-3 text-neutral-300">{rev.reason ?? '—'}</td>
                    <td className="py-2 pl-3 text-right font-mono-tabular text-neutral-400">
                      {formatDatePt(rev.createdAt)}
                    </td>
                  </tr>
                ))}
                {revisions.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-4 text-center text-neutral-500">
                      Nenhuma revisão histórica registrada.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
};

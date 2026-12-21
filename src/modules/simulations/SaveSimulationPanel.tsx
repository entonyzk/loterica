import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  BookmarkCheck,
  BookmarkPlus,
  CheckCircle2,
  Loader2,
} from 'lucide-react';
import type { SimulationHistoryKind, SimulationHistorySummary } from './history-types';
import {
  formatHistoryErrorDetail,
  formatShortPublicId,
  getSimulationKindLabel,
} from './history-utils';
import { useSimulationHistory } from './useSimulationHistory';

import type { SimulationReceiptStatus } from './simulation-types';

export interface SaveSimulationPanelProps {
  engineExecutionId: string;
  simulationKind: Extract<SimulationHistoryKind, 'monte_carlo' | 'compare' | 'scenario_lab'>;
  lotteryName: string;
  idToken: string | null;
  onRequireAuth: () => void;
  onOpenHistory?: () => void;
  onSaved?: (saved: SimulationHistorySummary) => void;
  persistenceAvailable?: boolean;
  receiptStatus?: SimulationReceiptStatus;
  receiptReason?: string;
  receiptMessage?: string;
}

export const SaveSimulationPanel: React.FC<SaveSimulationPanelProps> = ({
  engineExecutionId,
  simulationKind,
  lotteryName,
  idToken,
  onRequireAuth,
  onOpenHistory,
  onSaved,
  persistenceAvailable,
  receiptStatus,
  receiptReason,
  receiptMessage,
}) => {
  const receiptUnavailable =
    persistenceAvailable === false ||
    receiptStatus === 'failed' ||
    receiptStatus === 'unavailable';
  const { saving, errors, save, clearError } = useSimulationHistory(idToken);
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [savedByExecId, setSavedByExecId] = useState<Record<string, SimulationHistorySummary>>({});
  const [duplicateExecIds, setDuplicateExecIds] = useState<Record<string, string | null>>({});

  const savedEntry = savedByExecId[engineExecutionId] ?? null;
  const duplicatePublicId =
    engineExecutionId in duplicateExecIds ? duplicateExecIds[engineExecutionId] : undefined;
  const alreadyPersisted = savedEntry !== null || duplicatePublicId !== undefined;

  useEffect(() => {
    setTitle('');
    setNotes('');
    clearError('save');
  }, [engineExecutionId, clearError]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || alreadyPersisted) return;

    if (!idToken) {
      onRequireAuth();
      return;
    }

    try {
      const saved = await save({
        engineExecutionId,
        title: title.trim() ? title.trim() : null,
        notes: notes.trim() ? notes.trim() : null,
      });
      if (saved) {
        setSavedByExecId((prev) => ({ ...prev, [engineExecutionId]: saved }));
        onSaved?.(saved);
      }
    } catch (err) {
      const maybeApiErr = err as { status?: number; code?: string; details?: Record<string, unknown> };
      if (maybeApiErr?.status === 409 && maybeApiErr?.code === 'DUPLICATE_SIMULATION') {
        const existingId =
          typeof maybeApiErr.details?.existingPublicId === 'string'
            ? maybeApiErr.details.existingPublicId
            : null;
        setDuplicateExecIds((prev) => ({ ...prev, [engineExecutionId]: existingId }));
      }
    }
  };

  const formattedError = errors.save ? formatHistoryErrorDetail(errors.save) : null;

  return (
    <section
      aria-label="Salvar execução no histórico"
      className="rounded-xl border border-white/8 bg-[#12141A] p-5 space-y-4"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            {alreadyPersisted ? (
              <BookmarkCheck className="h-4 w-4 text-[#E5C158] shrink-0" aria-hidden="true" />
            ) : (
              <BookmarkPlus className="h-4 w-4 text-[#E5C158] shrink-0" aria-hidden="true" />
            )}
            <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
              Salvar no histórico de simulações
            </h3>
          </div>
          <p className="text-xs text-neutral-400">
            {getSimulationKindLabel(simulationKind)} · {lotteryName} · Persistência via recibo
            legítimo gerado pelo servidor (válido por 10 minutos após a execução).
          </p>
        </div>

        {onOpenHistory && (
          <button
            type="button"
            onClick={onOpenHistory}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/12 bg-[#0D0F14] px-3.5 py-2 text-xs font-medium text-neutral-200 hover:border-[#D4AF37]/50 hover:text-white cursor-pointer whitespace-nowrap shrink-0"
          >
            <span>Abrir histórico</span>
            <ArrowUpRight className="h-3.5 w-3.5 text-[#E5C158]" aria-hidden="true" />
          </button>
        )}
      </div>

      {receiptUnavailable ? (
        <div
          role="status"
          aria-label="Recibo indisponível para salvamento"
          className="flex items-start gap-2.5 rounded-lg border border-amber-500/35 bg-amber-950/25 p-3.5 text-xs text-amber-100"
        >
          <AlertCircle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-semibold text-amber-200">
              Resultado matemático disponível — recibo indisponível para salvamento
            </p>
            <p className="leading-relaxed text-amber-100/90">
              {receiptMessage ??
                'O cálculo matemático foi concluído normalmente e pode ser analisado abaixo, mas o servidor não conseguiu registrar o recibo necessário para salvar esta execução no histórico.'}
            </p>
            <p className="font-mono-tabular text-[11px] text-amber-300/90">
              Status: {receiptStatus ?? 'unavailable'}
              {receiptReason ? ` · Motivo: ${receiptReason}` : ''}
            </p>
          </div>
        </div>
      ) : savedEntry ? (
        <div
          role="status"
          className="flex flex-col gap-2 rounded-lg border border-[#D4AF37]/35 bg-[#D4AF37]/10 p-3.5 text-xs text-[#F1F2F4] sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="h-4 w-4 text-[#E5C158] shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-0.5">
              <p className="font-medium text-[#E5C158]">Simulação salva no seu histórico</p>
              <p className="text-neutral-300">
                {savedEntry.title ? `${savedEntry.title} · ` : ''}
                ID público:{' '}
                <span className="font-mono-tabular text-[#F1F2F4]" title={savedEntry.publicId}>
                  {formatShortPublicId(savedEntry.publicId)}
                </span>
              </p>
            </div>
          </div>
          <span className="text-[11px] text-neutral-300 whitespace-nowrap">
            Salvamento duplicado bloqueado
          </span>
        </div>
      ) : (
        <form onSubmit={handleSave} className="space-y-3 border-t border-white/8 pt-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor={`save-title-${engineExecutionId}`}
                className="block text-xs font-medium text-neutral-300"
              >
                Título (opcional, máx. 160 caracteres)
              </label>
              <input
                id={`save-title-${engineExecutionId}`}
                type="text"
                maxLength={160}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                disabled={saving || alreadyPersisted}
                placeholder={`Ex.: ${getSimulationKindLabel(simulationKind)} — ${lotteryName}`}
                className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 text-sm text-[#F1F2F4] placeholder:text-neutral-500 focus:border-[#D4AF37] focus:outline-none disabled:opacity-60"
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor={`save-notes-${engineExecutionId}`}
                className="block text-xs font-medium text-neutral-300"
              >
                Observações (opcional, máx. 2.000 caracteres)
              </label>
              <input
                id={`save-notes-${engineExecutionId}`}
                type="text"
                maxLength={2000}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                disabled={saving || alreadyPersisted}
                placeholder="Hipótese avaliada, contexto ou anotação pessoal"
                className="w-full min-h-[42px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-2 text-sm text-[#F1F2F4] placeholder:text-neutral-500 focus:border-[#D4AF37] focus:outline-none disabled:opacity-60"
              />
            </div>
          </div>

          {formattedError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg border border-red-500/35 bg-red-950/20 p-3 text-xs text-red-200"
            >
              <AlertCircle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-0.5">
                <p className="font-semibold text-red-100">{formattedError.title}</p>
                <p className="leading-relaxed">{formattedError.description}</p>
                {duplicatePublicId && (
                  <p className="font-mono-tabular text-[11px] text-red-200/90">
                    ID existente: {duplicatePublicId}
                  </p>
                )}
              </div>
            </div>
          )}

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-[11px] text-neutral-500">
              Recibo:{' '}
              <span className="font-mono-tabular text-neutral-400 break-all">
                {engineExecutionId}
              </span>
            </p>
            <button
              type="submit"
              disabled={saving || alreadyPersisted}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-[#D4AF37] px-5 py-2.5 text-sm font-semibold text-[#0A0B0E] transition-colors hover:bg-[#E5C158] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer whitespace-nowrap"
            >
              {saving ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Salvando...</span>
                </>
              ) : alreadyPersisted ? (
                <>
                  <BookmarkCheck className="h-4 w-4" aria-hidden="true" />
                  <span>Já salvo no histórico</span>
                </>
              ) : (
                <>
                  <BookmarkPlus className="h-4 w-4" aria-hidden="true" />
                  <span>Salvar no histórico</span>
                </>
              )}
            </button>
          </div>
        </form>
      )}
    </section>
  );
};

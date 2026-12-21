import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  GitCompare,
  Info,
  Loader2,
  X,
  XCircle,
} from 'lucide-react';
import type {
  SimulationHistoryApiErrorInfo,
  SimulationHistoryCompareResponse,
} from './history-types';
import {
  formatHistoryDateTimePtBr,
  formatHistoryErrorDetail,
  formatIncompatibilityReason,
  formatShortPublicId,
  getReproductionClassificationLabel,
  getSimulationKindLabel,
} from './history-utils';

export interface SimulationHistoryComparePanelProps {
  comparison: SimulationHistoryCompareResponse | null;
  loading: boolean;
  error: SimulationHistoryApiErrorInfo | null;
  onClose: () => void;
}

function MatchIndicator({ matched, label }: { matched: boolean; label: string }) {
  return (
    <div className="flex items-center justify-between gap-2 py-1 text-xs">
      <span className="text-neutral-400">{label}</span>
      <span
        className={`inline-flex items-center gap-1 font-medium ${
          matched ? 'text-emerald-300' : 'text-amber-300'
        }`}
      >
        {matched ? (
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        )}
        <span>{matched ? 'Igual' : 'Diferente'}</span>
      </span>
    </div>
  );
}

export const SimulationHistoryComparePanel: React.FC<SimulationHistoryComparePanelProps> = ({
  comparison,
  loading,
  error,
  onClose,
}) => {
  if (loading) {
    return (
      <section
        aria-label="Comparando simulações históricas"
        className="rounded-xl border border-white/8 bg-[#12141A] p-6 flex items-center gap-3 text-sm text-neutral-300"
      >
        <Loader2 className="h-4 w-4 animate-spin text-[#E5C158] shrink-0" aria-hidden="true" />
        <span>Verificando integridade e comparando registros históricos persistidos...</span>
      </section>
    );
  }

  if (error) {
    const formatted = formatHistoryErrorDetail(error);
    return (
      <section className="rounded-xl border border-white/8 bg-[#12141A] p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
            Comparação histórica
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar comparação"
            className="rounded-lg p-2 text-neutral-400 hover:bg-white/5 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-red-500/35 bg-red-950/20 p-4 text-xs text-red-200"
        >
          <AlertCircle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-0.5">
            <p className="font-semibold text-red-100">{formatted.title}</p>
            <p className="leading-relaxed">{formatted.description}</p>
          </div>
        </div>
      </section>
    );
  }

  if (!comparison) {
    return null;
  }

  const itemById = new Map(comparison.items.map((item) => [item.publicId, item]));

  return (
    <section
      aria-label="Resultado da comparação histórica"
      className="rounded-xl border border-white/8 bg-[#12141A] p-5 sm:p-6 space-y-5"
    >
      <div className="flex items-start justify-between gap-3 border-b border-white/8 pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <GitCompare className="h-4 w-4 text-[#E5C158] shrink-0" aria-hidden="true" />
            <h3 className="font-display text-base font-semibold text-[#F1F2F4]">
              Comparação histórica persistida
            </h3>
          </div>
          <p className="text-xs text-neutral-400">
            {comparison.items.length} registros comparados · Sem reexecução no motor Python (
            <span className="font-mono-tabular">reexecuted: {String(comparison.reexecuted)}</span>)
          </p>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Fechar comparação"
          className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-white/10 px-3 py-1.5 text-xs text-neutral-300 hover:text-white cursor-pointer whitespace-nowrap"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Fechar</span>
        </button>
      </div>

      {/* Aviso explícito de comparação exclusivamente histórica */}
      <div className="flex items-start gap-2.5 rounded-lg border border-[#D4AF37]/30 bg-[#D4AF37]/8 p-3.5 text-xs text-[#F1F2F4]">
        <Info className="h-4 w-4 text-[#E5C158] shrink-0 mt-0.5" aria-hidden="true" />
        <p className="leading-relaxed text-neutral-200">{comparison.disclaimer}</p>
      </div>

      {/* Classificação geral e compatibilidade */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 border-t border-white/8 pt-4 text-xs">
        <div>
          <p className="text-neutral-500">Classificação geral</p>
          <p className="mt-1 font-medium text-[#E5C158]">
            {getReproductionClassificationLabel(comparison.overallClassification)}
          </p>
        </div>
        <div>
          <p className="text-neutral-500">Compatibilidade estrutural</p>
          <p className="mt-1 font-medium text-neutral-200">
            {comparison.compatible
              ? 'Compatíveis (mesma modalidade, tipo e versão de regra)'
              : 'Incompatibilidade detectada entre os registros'}
          </p>
          {comparison.incompatibilityReasons.length > 0 && (
            <ul className="mt-1.5 space-y-1 text-amber-300">
              {comparison.incompatibilityReasons.map((reason) => (
                <li key={reason}>• {formatIncompatibilityReason(reason)}</li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Resumo dos itens comparados */}
      <div className="border-t border-white/8 pt-4 space-y-3">
        <h4 className="font-display text-xs font-semibold text-neutral-200">
          Simulações incluídas na comparação
        </h4>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {comparison.items.map((item, idx) => (
            <div
              key={item.publicId}
              className="rounded-lg border border-white/8 bg-[#0D0F14] p-3.5 space-y-1.5 text-xs"
            >
              <p className="text-[11px] text-[#E5C158] font-medium">
                {idx === 0 ? 'Referência (base)' : `Comparada #${idx}`}
              </p>
              <p className="font-medium text-[#F1F2F4] break-words">
                {item.title || `${getSimulationKindLabel(item.simulationKind)} — ${item.lotteryName}`}
              </p>
              <p className="text-neutral-400">
                {item.lotteryName} · {getSimulationKindLabel(item.simulationKind)}
              </p>
              <p className="font-mono-tabular text-neutral-400">
                ID: {formatShortPublicId(item.publicId)} · Seed: {item.randomSeed}
              </p>
              <p className="font-mono-tabular text-neutral-500">
                {item.iterationsCount.toLocaleString('pt-BR')} iter. ·{' '}
                {formatHistoryDateTimePtBr(item.executedAtUtc ?? item.createdAt)}
              </p>
            </div>
          ))}
        </div>
      </div>

      {/* Comparações par-a-par */}
      <div className="border-t border-white/8 pt-4 space-y-3">
        <h4 className="font-display text-xs font-semibold text-neutral-200">
          Análise par-a-par contra a referência
        </h4>

        <div className="space-y-4">
          {comparison.pairwiseComparisons.map((pair) => {
            const comparedItem = itemById.get(pair.comparedPublicId);
            return (
              <div
                key={`${pair.baselinePublicId}-${pair.comparedPublicId}`}
                className="rounded-lg border border-white/8 bg-[#0D0F14] p-4 space-y-3"
              >
                <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm font-medium text-[#F1F2F4]">
                    {comparedItem?.title || formatShortPublicId(pair.comparedPublicId)}
                  </p>
                  <span className="text-xs text-[#E5C158]">
                    {getReproductionClassificationLabel(pair.reproductionClassification)}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-x-8 gap-y-1 border-t border-white/8 pt-3 sm:grid-cols-2 lg:grid-cols-4">
                  <MatchIndicator matched={pair.sameLottery} label="Modalidade" />
                  <MatchIndicator matched={pair.sameKind} label="Tipo" />
                  <MatchIndicator matched={pair.sameRuleVersion} label="Versão da regra" />
                  <MatchIndicator matched={pair.sameIterations} label="Iterações" />
                  <MatchIndicator matched={pair.sameSeed} label="Seed" />
                  <MatchIndicator matched={pair.sameEngineVersion} label="Versão do motor" />
                  <MatchIndicator matched={pair.sameRngAlgorithm} label="Algoritmo RNG" />
                  <MatchIndicator
                    matched={pair.sameReproducibilitySignature}
                    label="Assinatura SHA-256"
                  />
                </div>

                {pair.deterministicComparison && (
                  <div className="border-t border-white/8 pt-2.5 text-xs text-neutral-400 space-y-1">
                    <p>
                      Projeção determinística:{' '}
                      <span className="font-mono-tabular text-neutral-200">
                        {pair.deterministicComparison.projectionVersionUsed ?? '—'}
                      </span>{' '}
                      · Correspondência exata:{' '}
                      <span className="font-medium text-neutral-200">
                        {pair.deterministicComparison.confirmedExactMatch ? 'Sim' : 'Não'}
                      </span>
                    </p>
                    {pair.deterministicComparison.reasons.length > 0 && (
                      <p className="font-mono-tabular text-[11px] text-neutral-400 break-words">
                        Motivos: {pair.deterministicComparison.reasons.join(', ')}
                      </p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};

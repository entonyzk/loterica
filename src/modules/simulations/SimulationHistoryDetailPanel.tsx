import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Edit3,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { SimulationHistoryApiErrorInfo, SimulationHistoryDetail } from './history-types';
import {
  extractSummaryHighlights,
  formatBytesCompact,
  formatDurationMs,
  formatHistoryDateTimePtBr,
  formatHistoryErrorDetail,
  getExecutionOriginLabel,
  getReproducibilityLevelLabel,
  getSimulationKindLabel,
  getSimulationStatusLabel,
  safeCopyText,
} from './history-utils';

export interface SimulationHistoryDetailPanelProps {
  detail: SimulationHistoryDetail | null;
  loading: boolean;
  error: SimulationHistoryApiErrorInfo | null;
  updating: boolean;
  deleting: boolean;
  onBack: () => void;
  onEdit: (item: SimulationHistoryDetail) => void;
  onDelete: (item: SimulationHistoryDetail) => void;
}

export const SimulationHistoryDetailPanel: React.FC<SimulationHistoryDetailPanelProps> = ({
  detail,
  loading,
  error,
  updating,
  deleting,
  onBack,
  onEdit,
  onDelete,
}) => {
  const [copiedField, setCopiedField] = useState<'id' | 'sig' | 'payload' | 'det' | null>(null);
  const [showRawParams, setShowRawParams] = useState(false);
  const [showRawPayload, setShowRawPayload] = useState(false);

  const handleCopy = async (field: 'id' | 'sig' | 'payload' | 'det', value: string | null) => {
    if (!value) return;
    const ok = await safeCopyText(value);
    if (ok) {
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 2000);
    }
  };

  if (loading) {
    return (
      <section
        aria-label="Carregando detalhes da simulação"
        className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-5"
      >
        <div className="flex items-center gap-2 text-sm text-neutral-300">
          <Loader2 className="h-4 w-4 animate-spin text-[#E5C158]" aria-hidden="true" />
          <span>Consultando detalhes e verificando integridade criptográfica no servidor...</span>
        </div>
        <div className="space-y-3">
          <div className="h-6 w-2/3 rounded bg-white/5" />
          <div className="h-4 w-1/2 rounded bg-white/5" />
          <div className="h-24 w-full rounded bg-white/5" />
        </div>
      </section>
    );
  }

  if (error) {
    const formatted = formatHistoryErrorDetail(error);
    return (
      <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[40px] items-center gap-1.5 text-xs font-medium text-neutral-300 hover:text-white cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Voltar para a listagem</span>
        </button>

        <div
          role="alert"
          className="flex items-start gap-3 rounded-lg border border-red-500/35 bg-red-950/20 p-4 text-xs text-red-200"
        >
          <AlertCircle className="h-5 w-5 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-semibold text-red-100">{formatted.title}</p>
            <p className="leading-relaxed">{formatted.description}</p>
            <p className="pt-1 text-neutral-300">
              Por segurança, nenhum resultado foi exibido enquanto a integridade ou autorização não
              puder ser confirmada pelo backend.
            </p>
          </div>
        </div>
      </section>
    );
  }

  if (!detail) {
    return null;
  }

  const highlights = extractSummaryHighlights(detail);
  const integrityVerified =
    detail.integrity?.verified === true && detail.integrity?.status === 'verified';
  const hasRawPayload = detail.resultPayload !== null && detail.resultPayload !== undefined;
  const payloadJsonText =
    integrityVerified && hasRawPayload ? JSON.stringify(detail.resultPayload, null, 2) : null;
  const paramsJsonText = JSON.stringify(
    detail.normalizedParameters ?? detail.parameters,
    null,
    2
  );

  return (
    <section
      aria-label="Detalhes da simulação histórica"
      className="rounded-xl border border-white/8 bg-[#12141A] p-5 sm:p-6 space-y-6"
    >
      {/* Topo e ações */}
      <div className="flex flex-col gap-4 border-b border-white/8 pb-5 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-2 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex min-h-[36px] items-center gap-1.5 text-xs font-medium text-neutral-400 hover:text-white cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Voltar para a listagem</span>
          </button>

          <h2 className="font-display text-xl font-semibold tracking-tight text-[#F1F2F4] break-words">
            {detail.title || `${getSimulationKindLabel(detail.simulationKind)} — ${detail.lotteryName}`}
          </h2>

          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-neutral-400">
            <span className="text-[#E5C158] font-medium">
              {getSimulationKindLabel(detail.simulationKind)}
            </span>
            <span aria-hidden="true">·</span>
            <span>{detail.lotteryName}</span>
            {detail.ruleVersionNumber !== null && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono-tabular">Regra v{detail.ruleVersionNumber}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>{getSimulationStatusLabel(detail.status)}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular">
              {formatHistoryDateTimePtBr(detail.executedAtUtc ?? detail.createdAt)}
            </span>
          </p>

          {detail.notes && (
            <p className="max-w-3xl pt-1 text-sm leading-relaxed text-neutral-300 whitespace-pre-wrap break-words">
              {detail.notes}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onEdit(detail)}
            disabled={updating || deleting}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-white/12 bg-[#0D0F14] px-3.5 py-2 text-xs font-medium text-neutral-200 hover:border-[#D4AF37]/50 hover:text-white disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {updating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>Editar metadados</span>
          </button>
          <button
            type="button"
            onClick={() => onDelete(detail)}
            disabled={updating || deleting}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-red-500/35 bg-red-950/20 px-3.5 py-2 text-xs font-medium text-red-200 hover:bg-red-950/35 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {deleting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>Excluir</span>
          </button>
        </div>
      </div>

      {/* Estado explícito de integridade + aviso histórico */}
      <div className="space-y-3">
        {integrityVerified ? (
          <div className="flex items-start gap-3 rounded-lg border border-emerald-500/30 bg-emerald-950/15 p-4 text-xs text-emerald-100">
            <ShieldCheck className="h-5 w-5 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-semibold">
                Integridade criptográfica verificada pelo servidor
              </p>
              <p className="text-emerald-100/80 leading-relaxed">
                O resultado persistido corresponde exatamente ao hash SHA-256 e à contagem de bytes
                armazenados (canonicalização{' '}
                <span className="font-mono-tabular">
                  {detail.integrity.canonicalizationVersion ?? '—'}
                </span>
                , {formatBytesCompact(detail.integrity.resultPayloadBytes)}).
              </p>
            </div>
          </div>
        ) : hasRawPayload ? (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-lg border border-red-500/35 bg-red-950/20 p-4 text-xs text-red-100"
          >
            <ShieldAlert className="h-5 w-5 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-semibold">
                Exibição do resultado bloqueada: integridade não confirmada
              </p>
              <p className="text-red-100/85 leading-relaxed">
                O resultado completo recebido não pode ser apresentado porque a integridade
                criptográfica não foi confirmada pelo servidor. Apenas metadados e parâmetros
                registrados permanecem disponíveis para consulta.
              </p>
            </div>
          </div>
        ) : (
          <div className="flex items-start gap-3 rounded-lg border border-amber-500/35 bg-amber-950/20 p-4 text-xs text-amber-100">
            <ShieldAlert className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-semibold">
                Integridade do payload completo não disponível (registro legado)
              </p>
              <p className="text-amber-100/85 leading-relaxed">
                Este registro foi salvo antes da persistência integral de resultados. Apenas os
                metadados e parâmetros históricos originais estão disponíveis para consulta.
              </p>
            </div>
          </div>
        )}

        <p className="text-xs leading-relaxed text-neutral-400">
          Aviso de consulta histórica: os dados abaixo representam resultados persistidos
          anteriormente no PostgreSQL. Abrir ou inspecionar este registro{' '}
          <span className="font-medium text-neutral-200">
            não executa novamente o motor matemático Python
          </span>{' '}
          nem comprova uma nova reprodução em tempo real.
        </p>
      </div>

      {/* Destaques resumidos */}
      <div className="grid grid-cols-2 gap-4 border-t border-white/8 pt-5 sm:grid-cols-3 lg:grid-cols-6">
        {highlights.map((h) => (
          <div key={h.label}>
            <p className="text-[11px] text-neutral-500">{h.label}</p>
            <p className="mt-1 font-mono-tabular text-sm font-medium text-[#F1F2F4] break-all">
              {h.value}
            </p>
          </div>
        ))}
      </div>

      {/* Identificação e rastreabilidade */}
      <div className="border-t border-white/8 pt-5 space-y-4">
        <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
          Identificação, Ambiente e Reprodutibilidade
        </h3>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 text-xs">
          <div>
            <p className="text-neutral-500">Identificador público</p>
            <div className="mt-1 flex items-center gap-2">
              <span className="font-mono-tabular text-neutral-200 break-all">
                {detail.publicId}
              </span>
              <button
                type="button"
                onClick={() => handleCopy('id', detail.publicId)}
                aria-label="Copiar identificador público"
                className="p-1.5 rounded text-neutral-400 hover:bg-white/5 hover:text-white cursor-pointer shrink-0"
              >
                {copiedField === 'id' ? (
                  <Check className="h-3.5 w-3.5 text-[#E5C158]" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          <div>
            <p className="text-neutral-500">Origem do registro</p>
            <p className="mt-1 text-neutral-200">
              {getExecutionOriginLabel(detail.executionOrigin)}
            </p>
          </div>

          <div>
            <p className="text-neutral-500">Nível de reprodutibilidade</p>
            <p className="mt-1 text-neutral-200">
              {getReproducibilityLevelLabel(detail.reproducibilityLevel)}
            </p>
          </div>

          <div>
            <p className="text-neutral-500">ID da execução no motor</p>
            <p className="mt-1 font-mono-tabular text-neutral-200 break-all">
              {detail.engineExecutionId ?? '—'}
            </p>
          </div>

          <div>
            <p className="text-neutral-500">Duração registrada</p>
            <p className="mt-1 font-mono-tabular text-neutral-200">
              {formatDurationMs(detail.durationMs)}
            </p>
          </div>

          <div>
            <p className="text-neutral-500">Data de referência tarifária (UTC)</p>
            <p className="mt-1 font-mono-tabular text-neutral-200">
              {formatHistoryDateTimePtBr(detail.referenceDateUtc)}
            </p>
          </div>

          <div>
            <p className="text-neutral-500">Algoritmo RNG</p>
            <p className="mt-1 font-mono-tabular text-neutral-200">
              {detail.rngAlgorithm ?? '—'}
              {detail.rngGeneratorId ? ` · ${detail.rngGeneratorId}` : ''}
            </p>
          </div>

          <div>
            <p className="text-neutral-500">Versões de software</p>
            <p className="mt-1 font-mono-tabular text-neutral-200">
              contrato {detail.contractVersion ?? '—'} · motor {detail.engineVersion ?? '—'}
              {detail.scenarioLabVersion ? ` · lab ${detail.scenarioLabVersion}` : ''}
            </p>
          </div>

          <div>
            <p className="text-neutral-500">Python</p>
            <p className="mt-1 font-mono-tabular text-neutral-200">
              {detail.pythonImplementation ?? '—'} {detail.pythonVersion ?? ''}
            </p>
          </div>

          <div>
            <p className="text-neutral-500">Retenção programada</p>
            <p className="mt-1 font-mono-tabular text-neutral-200">
              {formatHistoryDateTimePtBr(detail.retentionExpiresAt)}
            </p>
          </div>

          <div>
            <p className="text-neutral-500">Salvo em / Atualizado em</p>
            <p className="mt-1 font-mono-tabular text-neutral-200">
              {formatHistoryDateTimePtBr(detail.createdAt)} ·{' '}
              {formatHistoryDateTimePtBr(detail.updatedAt)}
            </p>
          </div>

          <div>
            <p className="text-neutral-500">Versão da projeção determinística</p>
            <p className="mt-1 font-mono-tabular text-neutral-200">
              {detail.deterministicHashVersion ?? '—'}
            </p>
          </div>
        </div>

        {/* Assinaturas e Hashes */}
        <div className="space-y-3 border-t border-white/8 pt-4 text-xs">
          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-neutral-500">Assinatura de reprodutibilidade (SHA-256)</p>
              {detail.reproducibilitySignature && (
                <button
                  type="button"
                  onClick={() => handleCopy('sig', detail.reproducibilitySignature)}
                  className="inline-flex items-center gap-1 text-[11px] text-neutral-400 hover:text-white cursor-pointer"
                >
                  {copiedField === 'sig' ? (
                    <Check className="h-3 w-3 text-[#E5C158]" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3 w-3" aria-hidden="true" />
                  )}
                  <span>{copiedField === 'sig' ? 'Copiado' : 'Copiar'}</span>
                </button>
              )}
            </div>
            <p className="mt-1 font-mono-tabular text-neutral-200 break-all select-all">
              {detail.reproducibilitySignature ?? 'Indisponível'}
            </p>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-neutral-500">Hash do payload persistido (SHA-256)</p>
              {detail.integrity.resultPayloadSha256 && (
                <button
                  type="button"
                  onClick={() => handleCopy('payload', detail.integrity.resultPayloadSha256)}
                  className="inline-flex items-center gap-1 text-[11px] text-neutral-400 hover:text-white cursor-pointer"
                >
                  {copiedField === 'payload' ? (
                    <Check className="h-3 w-3 text-[#E5C158]" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3 w-3" aria-hidden="true" />
                  )}
                  <span>{copiedField === 'payload' ? 'Copiado' : 'Copiar'}</span>
                </button>
              )}
            </div>
            <p className="mt-1 font-mono-tabular text-neutral-200 break-all select-all">
              {detail.integrity.resultPayloadSha256 ?? 'Indisponível'}
            </p>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-neutral-500">Hash determinístico da projeção (SHA-256)</p>
              {detail.deterministicResultSha256 && (
                <button
                  type="button"
                  onClick={() => handleCopy('det', detail.deterministicResultSha256)}
                  className="inline-flex items-center gap-1 text-[11px] text-neutral-400 hover:text-white cursor-pointer"
                >
                  {copiedField === 'det' ? (
                    <Check className="h-3 w-3 text-[#E5C158]" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3 w-3" aria-hidden="true" />
                  )}
                  <span>{copiedField === 'det' ? 'Copiado' : 'Copiar'}</span>
                </button>
              )}
            </div>
            <p className="mt-1 font-mono-tabular text-neutral-200 break-all select-all">
              {detail.deterministicResultSha256 ?? 'Indisponível'}
            </p>
          </div>
        </div>
      </div>

      {/* Seeds derivadas (quando presentes) */}
      {detail.derivedSeeds && detail.derivedSeeds.length > 0 && (
        <div className="border-t border-white/8 pt-5 space-y-2">
          <h3 className="font-display text-sm font-semibold text-[#F1F2F4]">
            Seeds derivadas registradas ({detail.derivedSeeds.length})
          </h3>
          <pre className="max-h-56 overflow-auto rounded-lg bg-[#0A0B0E] p-3 font-mono-tabular text-xs text-neutral-300">
            {JSON.stringify(detail.derivedSeeds, null, 2)}
          </pre>
        </div>
      )}

      {/* Parâmetros registrados */}
      <div className="border-t border-white/8 pt-5 space-y-3">
        <button
          type="button"
          onClick={() => setShowRawParams((prev) => !prev)}
          className="flex w-full min-h-[40px] items-center justify-between text-left cursor-pointer"
        >
          <span className="font-display text-sm font-semibold text-[#F1F2F4]">
            Parâmetros registrados da execução
          </span>
          {showRawParams ? (
            <ChevronUp className="h-4 w-4 text-neutral-400" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-4 w-4 text-neutral-400" aria-hidden="true" />
          )}
        </button>

        {showRawParams && (
          <pre className="max-h-80 overflow-auto rounded-lg bg-[#0A0B0E] p-4 font-mono-tabular text-xs text-neutral-300">
            {paramsJsonText}
          </pre>
        )}
      </div>

      {/* Resultados históricos persistidos (exige integrityVerified === true) */}
      {integrityVerified && payloadJsonText !== null ? (
        <div className="border-t border-white/8 pt-5 space-y-3">
          <button
            type="button"
            onClick={() => setShowRawPayload((prev) => !prev)}
            className="flex w-full min-h-[40px] items-center justify-between text-left cursor-pointer"
          >
            <span className="font-display text-sm font-semibold text-[#F1F2F4]">
              Resultado histórico completo persistido (JSON verificado)
            </span>
            {showRawPayload ? (
              <ChevronUp className="h-4 w-4 text-neutral-400" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-4 w-4 text-neutral-400" aria-hidden="true" />
            )}
          </button>

          {showRawPayload && (
            <pre className="max-h-[420px] overflow-auto rounded-lg bg-[#0A0B0E] p-4 font-mono-tabular text-xs text-neutral-300">
              {payloadJsonText}
            </pre>
          )}
        </div>
      ) : hasRawPayload ? (
        <div className="border-t border-white/8 pt-5">
          <div className="rounded-lg border border-red-500/30 bg-red-950/15 p-4 text-xs text-red-100">
            <p className="font-semibold">Resultado completo ocultado por segurança</p>
            <p className="mt-1 text-red-100/85 leading-relaxed">
              O conteúdo do resultado não pode ser exibido porque a integridade não foi confirmada
              pelo servidor.
            </p>
          </div>
        </div>
      ) : null}
    </section>
  );
};

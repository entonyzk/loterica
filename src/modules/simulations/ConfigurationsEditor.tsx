import React from 'react';
import { CopyPlus, Plus, RotateCcw, Trash2 } from 'lucide-react';
import type { ModalityBounds, SimulationConfigDraft } from './simulation-types';
import { MAX_COMPARE_CONFIGURATIONS, buildDefaultCompareDrafts } from './simulation-utils';

interface ConfigurationsEditorProps {
  bounds: ModalityBounds;
  drafts: SimulationConfigDraft[];
  onChange: (next: SimulationConfigDraft[]) => void;
  disabled?: boolean;
}

export const ConfigurationsEditor: React.FC<ConfigurationsEditorProps> = ({
  bounds,
  drafts,
  onChange,
  disabled = false,
}) => {
  const canAdd = drafts.length < MAX_COMPARE_CONFIGURATIONS;
  const canRemove = drafts.length > 1;

  const handleAdd = () => {
    if (!canAdd) return;
    const nextIndex = drafts.length + 1;
    const nextCount = Math.min(
      bounds.maxNumbersToChoose,
      bounds.minNumbersToChoose + (drafts.length % Math.max(1, bounds.maxNumbersToChoose - bounds.minNumbersToChoose + 1))
    );
    onChange([
      ...drafts,
      {
        id: `cfg-${Date.now()}-${nextIndex}`,
        name: `Cenário ${nextIndex} (${nextCount} dez.)`,
        mode: 'count',
        chosenCountText: String(nextCount),
        referenceBetText: '',
      },
    ]);
  };

  const handleDuplicate = (idx: number) => {
    if (!canAdd) return;
    const src = drafts[idx];
    onChange([
      ...drafts.slice(0, idx + 1),
      {
        ...src,
        id: `cfg-${Date.now()}-dup-${idx}`,
        name: `${src.name} (cópia)`,
      },
      ...drafts.slice(idx + 1),
    ]);
  };

  const handleRemove = (idx: number) => {
    if (!canRemove) return;
    onChange(drafts.filter((_, i) => i !== idx));
  };

  const handleUpdate = (idx: number, patch: Partial<SimulationConfigDraft>) => {
    onChange(drafts.map((item, i) => (i === idx ? { ...item, ...patch } : item)));
  };

  const handleReset = () => {
    onChange(buildDefaultCompareDrafts(bounds));
  };

  return (
    <div className="space-y-3 border-t border-white/8 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="text-xs font-medium text-neutral-200">
            Configurações de Aposta ({drafts.length}/{MAX_COMPARE_CONFIGURATIONS})
          </span>
          <p className="text-[11px] text-neutral-400">
            Informe de 1 a {MAX_COMPARE_CONFIGURATIONS} configurações com nomes únicos (quantidade{' '}
            {bounds.minNumbersToChoose}..{bounds.maxNumbersToChoose} ou dezenas explícitas).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleReset}
            disabled={disabled}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/10 bg-[#0D0F14] px-3 py-1.5 text-xs text-neutral-300 hover:text-white disabled:opacity-50 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Restaurar padrão</span>
          </button>
          <button
            type="button"
            onClick={handleAdd}
            disabled={disabled || !canAdd}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-3 py-1.5 text-xs font-medium text-[#E5C158] hover:bg-[#D4AF37]/20 disabled:opacity-45 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Adicionar configuração</span>
          </button>
        </div>
      </div>

      <div className="space-y-3">
        {drafts.map((draft, idx) => (
          <div
            key={draft.id}
            data-testid={`config-row-${idx}`}
            className="rounded-lg border border-white/8 bg-[#0D0F14] p-3.5 space-y-3"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div className="flex-1 space-y-1">
                <label
                  htmlFor={`cfg-name-${draft.id}`}
                  className="block text-[11px] text-neutral-400"
                >
                  Nome da Configuração #{idx + 1}
                </label>
                <input
                  id={`cfg-name-${draft.id}`}
                  type="text"
                  maxLength={100}
                  disabled={disabled}
                  value={draft.name}
                  onChange={(e) => handleUpdate(idx, { name: e.target.value })}
                  className="w-full min-h-[40px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-1.5 text-xs text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
                  placeholder={`Configuração ${idx + 1}`}
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex rounded-lg border border-white/10 bg-[#0A0B0E] p-0.5">
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => handleUpdate(idx, { mode: 'count' })}
                    className={`min-h-[34px] rounded-md px-2.5 py-1 text-[11px] cursor-pointer ${
                      draft.mode === 'count'
                        ? 'bg-[#181B22] font-medium text-[#E5C158]'
                        : 'text-neutral-400 hover:text-neutral-200'
                    }`}
                  >
                    Quantidade
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => handleUpdate(idx, { mode: 'bet' })}
                    className={`min-h-[34px] rounded-md px-2.5 py-1 text-[11px] cursor-pointer ${
                      draft.mode === 'bet'
                        ? 'bg-[#181B22] font-medium text-[#E5C158]'
                        : 'text-neutral-400 hover:text-neutral-200'
                    }`}
                  >
                    Dezenas explícitas
                  </button>
                </div>

                <button
                  type="button"
                  disabled={disabled || !canAdd}
                  onClick={() => handleDuplicate(idx)}
                  aria-label={`Duplicar ${draft.name || `configuração ${idx + 1}`}`}
                  className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-white/10 bg-[#0A0B0E] px-2.5 py-1.5 text-[11px] text-neutral-300 hover:text-white disabled:opacity-40 cursor-pointer"
                >
                  <CopyPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Duplicar</span>
                </button>

                <button
                  type="button"
                  disabled={disabled || !canRemove}
                  onClick={() => handleRemove(idx)}
                  aria-label={`Remover ${draft.name || `configuração ${idx + 1}`}`}
                  className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-white/10 bg-[#0A0B0E] px-2.5 py-1.5 text-[11px] text-neutral-400 hover:text-red-300 disabled:opacity-40 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Remover</span>
                </button>
              </div>
            </div>

            {draft.mode === 'count' ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label
                    htmlFor={`cfg-count-${draft.id}`}
                    className="block text-[11px] text-neutral-400"
                  >
                    Quantidade de dezenas ({bounds.minNumbersToChoose}..{bounds.maxNumbersToChoose})
                  </label>
                  <input
                    id={`cfg-count-${draft.id}`}
                    type="text"
                    inputMode="numeric"
                    disabled={disabled}
                    value={draft.chosenCountText}
                    onChange={(e) => handleUpdate(idx, { chosenCountText: e.target.value })}
                    className="w-full min-h-[40px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-1.5 font-mono-tabular text-xs text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
                  />
                </div>
                <p className="self-end text-[11px] text-neutral-500">
                  Usa representante canônico simétrico [1..k] (mesma probabilidade marginal por
                  equiprobabilidade).
                </p>
              </div>
            ) : (
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor={`cfg-bet-${draft.id}`}
                    className="block text-[11px] text-neutral-400"
                  >
                    Dezenas explícitas ({bounds.minNumbersToChoose}..{bounds.maxNumbersToChoose}{' '}
                    números em [{bounds.universeMin}..{bounds.universeMax}])
                  </label>
                  {draft.referenceBetText.trim() && (
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => handleUpdate(idx, { referenceBetText: '' })}
                      className="text-[11px] text-neutral-400 hover:text-white cursor-pointer"
                    >
                      Limpar dezenas
                    </button>
                  )}
                </div>
                <input
                  id={`cfg-bet-${draft.id}`}
                  type="text"
                  disabled={disabled}
                  value={draft.referenceBetText}
                  onChange={(e) => handleUpdate(idx, { referenceBetText: e.target.value })}
                  className="w-full min-h-[40px] rounded-lg border border-white/12 bg-[#0A0B0E] px-3 py-1.5 font-mono-tabular text-xs text-[#F1F2F4] focus:border-[#D4AF37] focus:outline-none"
                  placeholder={
                    bounds.lotteryCode === 'lotofacil'
                      ? 'Ex.: 01 02 03 04 05 06 07 08 09 10 11 12 13 14 15'
                      : 'Ex.: 05 12 23 34 45 58'
                  }
                />
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

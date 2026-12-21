import type {
  SimulationHistoryApiErrorInfo,
  SimulationHistorySummary,
  SimulationReproductionClassification,
} from './history-types';

export function getSimulationKindLabel(kind: string): string {
  switch (kind) {
    case 'monte_carlo':
      return 'Monte Carlo';
    case 'compare':
      return 'Comparador';
    case 'scenario_lab':
      return 'Laboratório de Cenários';
    case 'legacy_unknown':
      return 'Registro legado';
    default:
      return kind;
  }
}

export function getSimulationStatusLabel(status: string): string {
  switch (status) {
    case 'completed':
      return 'Concluída';
    case 'planned':
      return 'Planejada';
    case 'queued':
      return 'Na fila';
    case 'running':
      return 'Em execução';
    case 'failed':
      return 'Falhou';
    case 'deleted':
      return 'Excluída';
    default:
      return status;
  }
}

export function getReproducibilityLevelLabel(level: string): string {
  switch (level) {
    case 'exact':
      return 'Exata (receita e hashes registrados)';
    case 'limited':
      return 'Limitada';
    case 'unavailable':
      return 'Indisponível';
    default:
      return level;
  }
}

export function getExecutionOriginLabel(origin: string): string {
  switch (origin) {
    case 'receipt':
      return 'Recibo legítimo do servidor';
    case 'reexecute':
      return 'Reexecução verificada';
    case 'legacy':
      return 'Registro legado';
    default:
      return origin;
  }
}

export function getReproductionClassificationLabel(
  classification: SimulationReproductionClassification
): string {
  switch (classification) {
    case 'exact_reproduction_confirmed':
      return 'Mesma receita com resultado determinístico idêntico confirmado';
    case 'same_recipe_result_diverged':
      return 'Mesma receita com divergência no resultado determinístico';
    case 'different_recipe_historical_comparison':
      return 'Comparação histórica entre receitas diferentes';
    case 'unavailable_legacy_or_unsupported':
      return 'Comparação determinística indisponível (registro legado ou não suportado)';
    default:
      return classification;
  }
}

export function formatIncompatibilityReason(reason: string): string {
  if (reason.startsWith('DIFFERENT_LOTTERY:')) {
    return 'As simulações pertencem a modalidades diferentes.';
  }
  if (reason.startsWith('DIFFERENT_SIMULATION_KIND:')) {
    return 'As simulações são de tipos diferentes (ex.: Monte Carlo vs. Comparador).';
  }
  if (reason.startsWith('DIFFERENT_RULE_VERSION:')) {
    return 'As simulações foram executadas sob versões de regra oficiais diferentes.';
  }
  return reason;
}

export function formatHistoryDateTimePtBr(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'medium',
  }).format(date);
}

export function formatShortPublicId(publicId: string): string {
  if (publicId.length <= 13) return publicId;
  return `${publicId.slice(0, 8)}…${publicId.slice(-4)}`;
}

export function formatDurationMs(durationMs: number | null | undefined): string {
  if (durationMs === null || durationMs === undefined || !Number.isFinite(durationMs)) return '—';
  if (durationMs < 1000) return `${durationMs} ms`;
  return `${(durationMs / 1000).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 3,
  })} s`;
}

export function formatBytesCompact(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} KiB`;
  }
  return `${(bytes / (1024 * 1024)).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} MiB`;
}

export interface SummaryHighlight {
  label: string;
  value: string;
}

export function extractSummaryHighlights(item: SimulationHistorySummary): SummaryHighlight[] {
  const highlights: SummaryHighlight[] = [
    {
      label: 'Iterações',
      value: item.iterationsCount.toLocaleString('pt-BR'),
    },
    {
      label: 'Seed',
      value: item.randomSeed,
    },
  ];

  const summary = item.summaryResults;
  if (summary && typeof summary === 'object') {
    if (typeof summary.confidenceLevel === 'number') {
      highlights.push({
        label: 'IC',
        value: `${Math.round(summary.confidenceLevel * 100)}%`,
      });
    }
    if (typeof summary.configurationsCount === 'number') {
      highlights.push({
        label: 'Configurações',
        value: String(summary.configurationsCount),
      });
    }
    if (typeof summary.sameDrawStreamForComparison === 'boolean') {
      highlights.push({
        label: 'Fluxo',
        value: summary.sameDrawStreamForComparison ? 'Pareado' : 'Independente',
      });
    }
    if (typeof summary.chosenCount === 'number') {
      highlights.push({
        label: 'Dezenas',
        value: String(summary.chosenCount),
      });
    }
    if (typeof summary.costAvailable === 'boolean') {
      highlights.push({
        label: 'Tarifa',
        value:
          summary.costAvailable && typeof summary.tariffVersionNumber === 'number'
            ? `v${summary.tariffVersionNumber}`
            : summary.costAvailable
              ? 'Disponível'
              : 'Indisponível',
      });
    }
    if (typeof summary.sumMean === 'number' && Number.isFinite(summary.sumMean)) {
      highlights.push({
        label: 'Soma média',
        value: summary.sumMean.toLocaleString('pt-BR', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }),
      });
    }
  }

  return highlights.slice(0, 6);
}

export function formatHistoryErrorDetail(error: SimulationHistoryApiErrorInfo): {
  title: string;
  description: string;
} {
  const statusTag = error.status > 0 ? `HTTP ${error.status}` : 'Rede';
  const codeTag = error.code ? `${error.code} · ${statusTag}` : statusTag;

  switch (error.status) {
    case 401:
      return {
        title: `Sessão não autenticada (${codeTag})`,
        description:
          error.message || 'Faça login novamente com sua conta Google para acessar seu histórico.',
      };
    case 403:
      return {
        title: `Acesso negado (${codeTag})`,
        description:
          error.message || 'Você não possui permissão para acessar ou persistir este registro.',
      };
    case 404:
      return {
        title: `Registro não encontrado (${codeTag})`,
        description:
          error.message ||
          'A simulação ou recibo solicitado não está disponível para a sua conta (pode ter sido excluído ou não existir).',
      };
    case 409:
      if (error.code === 'DUPLICATE_SIMULATION') {
        return {
          title: `Execução já salva (${codeTag})`,
          description:
            error.message || 'Esta execução já consta no seu histórico e não foi duplicada.',
        };
      }
      if (error.code === 'QUOTA_EXCEEDED') {
        return {
          title: `Limite de simulações atingido (${codeTag})`,
          description:
            error.message || 'Exclua simulações antigas do histórico antes de salvar novas.',
        };
      }
      if (error.code === 'PAYLOAD_INTEGRITY_FAILED' || error.code === 'RESULT_PAYLOAD_MISSING') {
        return {
          title: `Integridade não verificável (${codeTag})`,
          description:
            error.message ||
            'O servidor bloqueou a exibição do resultado porque a verificação criptográfica falhou ou o payload não está íntegro.',
        };
      }
      return {
        title: `Conflito na operação (${codeTag})`,
        description: error.message || 'A operação não pôde ser concluída devido a um conflito.',
      };
    case 410:
      return {
        title: `Recibo de execução expirado (${codeTag})`,
        description:
          error.message ||
          'O recibo temporário desta execução expirou (limite de 10 minutos). Execute a simulação novamente para salvá-la.',
      };
    case 413:
      return {
        title: `Resultado acima do limite de tamanho (${codeTag})`,
        description:
          error.message ||
          'O payload gerado excede o limite de armazenamento permitido pelo servidor (2 MiB).',
      };
    case 422:
      return {
        title: `Validação de integridade recusada (${codeTag})`,
        description:
          error.message ||
          'Os dados ou hashes do recibo não passaram na validação determinística do servidor.',
      };
    default:
      return {
        title: `Erro ao processar solicitação (${codeTag})`,
        description: error.message || 'Não foi possível concluir a operação no histórico.',
      };
  }
}

export async function safeCopyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Ambiente sem permissão de clipboard
  }
  return false;
}

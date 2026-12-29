import type {
  CatalogLotteryItem,
  CatalogTariffVersion,
  ModalityBounds,
  SimulationApiErrorInfo,
  SimulationConfigDraft,
  SimulationConfigInputItem,
} from './simulation-types';

export const MAX_SEED_VALUE = 9_223_372_036_854_775_807n; // 2^63 - 1
export const DECIMAL_SEED_REGEX = /^(0|[1-9][0-9]{0,18})$/;
export const ISO_8601_DATE_OR_DATETIME_REGEX =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

export const MAX_HTTP_SYNC_SINGLE_SIMULATIONS = 1_000_000;
export const MAX_HTTP_SYNC_COMPARE_SIMULATIONS = 500_000;
export const MAX_HTTP_SYNC_INDEPENDENT_WORK = 1_000_000;
export const MAX_SIMULATION_BATCH_SIZE = 250_000;
export const MAX_HTTP_OBSERVATION_POINTS = 12;
export const MAX_COMPARE_CONFIGURATIONS = 10;
export const ADMIN_MAX_TRACK_MEMORY_SIMULATIONS = 100_000;

export const SUPPORTED_MONTE_CARLO_CODES = new Set(['mega-sena', 'lotofacil']);

export function isLotterySupportedForSimulation(item: CatalogLotteryItem): boolean {
  const rule = item.activeRuleSummary;
  if (!rule) return false;
  if (item.status !== 'active') return false;
  if (!SUPPORTED_MONTE_CARLO_CODES.has(item.code)) return false;
  if (
    rule.numberUniverseMin === null ||
    rule.numberUniverseMax === null ||
    rule.drawnNumbersCount === null ||
    rule.minNumbersToChoose === null ||
    rule.maxNumbersToChoose === null
  ) {
    return false;
  }
  return true;
}

export function extractModalityBounds(item: CatalogLotteryItem | null): ModalityBounds | null {
  if (!item || !isLotterySupportedForSimulation(item) || !item.activeRuleSummary) {
    return null;
  }
  const r = item.activeRuleSummary;
  if (
    r.numberUniverseMin === null ||
    r.numberUniverseMax === null ||
    r.drawnNumbersCount === null ||
    r.minNumbersToChoose === null ||
    r.maxNumbersToChoose === null
  ) {
    return null;
  }
  return {
    lotteryId: item.id,
    lotteryCode: item.code,
    lotteryName: item.name,
    universeMin: r.numberUniverseMin,
    universeMax: r.numberUniverseMax,
    universeSize: r.numberUniverseMax - r.numberUniverseMin + 1,
    drawnCount: r.drawnNumbersCount,
    minNumbersToChoose: r.minNumbersToChoose,
    maxNumbersToChoose: r.maxNumbersToChoose,
    mathModelType: r.mathModelType ?? 'hypergeometric_single_group',
    officialSource: r.officialSource,
  };
}

export function validateDecimalSeedInput(
  raw: string
): { valid: true; seed: string | undefined } | { valid: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: true, seed: undefined };
  }
  if (!DECIMAL_SEED_REGEX.test(trimmed)) {
    return {
      valid: false,
      error:
        'A seed deve ser uma string decimal inteira não negativa sem zeros à esquerda (ex.: 42 ou 9223372036854775807).',
    };
  }
  try {
    const parsed = BigInt(trimmed);
    if (parsed < 0n || parsed > MAX_SEED_VALUE) {
      return {
        valid: false,
        error: `A seed deve estar entre 0 e ${MAX_SEED_VALUE.toString()}.`,
      };
    }
    return { valid: true, seed: trimmed };
  } catch {
    return {
      valid: false,
      error: 'Seed decimal inválida.',
    };
  }
}

export function parseObservationPointsInput(
  raw: string,
  numSimulations: number
): { valid: true; points: number[] | undefined } | { valid: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: true, points: undefined };
  }
  const tokens = trimmed
    .split(/[\s,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) {
    return { valid: true, points: undefined };
  }
  if (tokens.length > MAX_HTTP_OBSERVATION_POINTS) {
    return {
      valid: false,
      error: `Informe no máximo ${MAX_HTTP_OBSERVATION_POINTS} pontos de observação.`,
    };
  }

  const unique = new Set<number>();
  for (const token of tokens) {
    if (!/^\d+$/.test(token)) {
      return {
        valid: false,
        error: `Ponto de observação inválido: "${token}". Use apenas inteiros positivos.`,
      };
    }
    const parsed = Number(token);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > numSimulations) {
      return {
        valid: false,
        error: `Ponto de observação ${token} deve estar entre 1 e ${formatIntPtBr(numSimulations)}.`,
      };
    }
    unique.add(parsed);
  }

  return {
    valid: true,
    points: Array.from(unique).sort((a, b) => a - b),
  };
}

export function parseReferenceBetInput(
  raw: string,
  bounds: ModalityBounds
): { valid: true; numbers: number[] } | { valid: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      valid: false,
      error: `Informe entre ${bounds.minNumbersToChoose} e ${bounds.maxNumbersToChoose} dezenas distintas.`,
    };
  }
  const tokens = trimmed
    .split(/[\s,;./-]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  const numbers: number[] = [];
  const seen = new Set<number>();

  for (const token of tokens) {
    if (!/^\d+$/.test(token)) {
      return {
        valid: false,
        error: `Valor inválido "${token}" nas dezenas. Informe apenas números inteiros.`,
      };
    }
    const val = Number(token);
    if (val < bounds.universeMin || val > bounds.universeMax) {
      return {
        valid: false,
        error: `Dezena ${val} está fora do universo oficial [${bounds.universeMin}..${bounds.universeMax}] de ${bounds.lotteryName}.`,
      };
    }
    if (seen.has(val)) {
      return {
        valid: false,
        error: `Dezena ${String(val).padStart(2, '0')} está repetida na aposta.`,
      };
    }
    seen.add(val);
    numbers.push(val);
  }

  if (numbers.length < bounds.minNumbersToChoose || numbers.length > bounds.maxNumbersToChoose) {
    return {
      valid: false,
      error: `${bounds.lotteryName} exige entre ${bounds.minNumbersToChoose} e ${bounds.maxNumbersToChoose} dezenas (informadas: ${numbers.length}).`,
    };
  }

  return {
    valid: true,
    numbers: [...numbers].sort((a, b) => a - b),
  };
}

export function isValidIso8601DateInput(value: string): boolean {
  const trimmed = value.trim();
  if (!ISO_8601_DATE_OR_DATETIME_REGEX.test(trimmed)) {
    return false;
  }
  const datePart = trimmed.slice(0, 10);
  const [yearStr, monthStr, dayStr] = datePart.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const utcCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() !== month - 1 ||
    utcCheck.getUTCDate() !== day
  ) {
    return false;
  }
  if (trimmed.length > 10) {
    const hour = Number(trimmed.slice(11, 13));
    const minute = Number(trimmed.slice(14, 16));
    const secMatch = trimmed.slice(17).match(/^(\d{2})/);
    const second = secMatch ? Number(secMatch[1]) : 0;
    if (hour > 23 || minute > 59 || second > 59) {
      return false;
    }
    if (Number.isNaN(Date.parse(trimmed.replace(' ', 'T')))) {
      return false;
    }
  }
  return true;
}

export function buildDefaultCompareDrafts(bounds: ModalityBounds): SimulationConfigDraft[] {
  const minK = bounds.minNumbersToChoose;
  const secondK = Math.min(bounds.maxNumbersToChoose, minK + 1);
  return [
    {
      id: 'cfg-1',
      name: `Aposta simples (${minK} dez.)`,
      mode: 'count',
      chosenCountText: String(minK),
      referenceBetText: '',
    },
    {
      id: 'cfg-2',
      name: `Aposta múltipla (${secondK} dez.)`,
      mode: 'count',
      chosenCountText: String(secondK),
      referenceBetText: '',
    },
  ];
}

export function validateCompareConfigDrafts(
  drafts: SimulationConfigDraft[],
  bounds: ModalityBounds
): { valid: true; items: SimulationConfigInputItem[] } | { valid: false; error: string } {
  if (drafts.length < 1 || drafts.length > MAX_COMPARE_CONFIGURATIONS) {
    return {
      valid: false,
      error: `Informe entre 1 e ${MAX_COMPARE_CONFIGURATIONS} configurações por execução.`,
    };
  }

  const seenNames = new Set<string>();
  const items: SimulationConfigInputItem[] = [];

  for (let i = 0; i < drafts.length; i += 1) {
    const draft = drafts[i];
    const trimmedName = draft.name.trim();
    if (!trimmedName) {
      return {
        valid: false,
        error: `Configuração #${i + 1}: o nome não pode ser vazio.`,
      };
    }
    if (trimmedName.length > 100) {
      return {
        valid: false,
        error: `Configuração "${trimmedName}": o nome deve ter no máximo 100 caracteres.`,
      };
    }
    const normalizedName = trimmedName.toLowerCase();
    if (seenNames.has(normalizedName)) {
      return {
        valid: false,
        error: `Nome de configuração duplicado: "${trimmedName}". Os nomes devem ser únicos (sem diferenciar maiúsculas e minúsculas).`,
      };
    }
    seenNames.add(normalizedName);

    if (draft.mode === 'count') {
      const rawCount = draft.chosenCountText.trim();
      if (!/^\d+$/.test(rawCount)) {
        return {
          valid: false,
          error: `Configuração "${trimmedName}": informe uma quantidade inteira de dezenas.`,
        };
      }
      const chosenCount = Number(rawCount);
      if (chosenCount < bounds.minNumbersToChoose || chosenCount > bounds.maxNumbersToChoose) {
        return {
          valid: false,
          error: `Configuração "${trimmedName}": quantidade ${chosenCount} fora dos limites [${bounds.minNumbersToChoose}..${bounds.maxNumbersToChoose}] de ${bounds.lotteryName}.`,
        };
      }
      items.push({ name: trimmedName, chosenCount });
    } else {
      const parsedBet = parseReferenceBetInput(draft.referenceBetText, bounds);
      if (!parsedBet.valid) {
        return {
          valid: false,
          error: `Configuração "${trimmedName}": ${parsedBet.error}`,
        };
      }
      items.push({
        name: trimmedName,
        chosenCount: parsedBet.numbers.length,
        referenceBet: parsedBet.numbers,
      });
    }
  }

  return { valid: true, items };
}

export function resolveTariffPreviewForDate(
  tariffVersions: CatalogTariffVersion[],
  referenceDateStr: string
): CatalogTariffVersion | null {
  if (!tariffVersions || tariffVersions.length === 0) return null;
  let refMs: number;
  if (!referenceDateStr.trim()) {
    refMs = Date.now();
  } else {
    if (!isValidIso8601DateInput(referenceDateStr)) return null;
    const normalized =
      referenceDateStr.trim().length === 10
        ? `${referenceDateStr.trim()}T00:00:00.000Z`
        : referenceDateStr.trim().replace(' ', 'T');
    refMs = Date.parse(normalized);
    if (Number.isNaN(refMs)) return null;
  }

  const effective = tariffVersions.filter((t) => {
    if (!t.isVerified || t.simpleBetPriceCents === null || t.simpleBetPriceCents <= 0) {
      return false;
    }
    const fromMs = Date.parse(t.validFrom);
    if (Number.isNaN(fromMs) || fromMs > refMs) return false;
    if (t.validTo) {
      const toMs = Date.parse(t.validTo);
      if (!Number.isNaN(toMs) && toMs <= refMs) return false;
    }
    return true;
  });

  if (effective.length === 0) return null;
  effective.sort((a, b) => {
    const diff = Date.parse(b.validFrom) - Date.parse(a.validFrom);
    if (diff !== 0) return diff;
    return b.versionNumber - a.versionNumber;
  });
  return effective[0];
}

export function formatIntPtBr(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return Math.round(value).toLocaleString('pt-BR');
}

export function formatDecimalPtBr(value: number | null | undefined, decimals = 4): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toLocaleString('pt-BR', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatPercentagePtBr(value: number | null | undefined, decimals = 4): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${value.toLocaleString('pt-BR', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}%`;
}

export function formatBrlFromCents(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return 'Indisponível';
  return (cents / 100).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) {
    return 'Não rastreado (0 B)';
  }
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatUtcTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return `${parsed.toLocaleString('pt-BR', { timeZone: 'UTC' })} UTC`;
}

export function mapSimulationHttpError(status: number, body: unknown): SimulationApiErrorInfo {
  const rec = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const rawCode = typeof rec.error === 'string' && rec.error.trim() ? rec.error.trim() : `HTTP_${status}`;
  const rawMessage =
    typeof rec.message === 'string' && rec.message.trim()
      ? rec.message.trim()
      : typeof rec.detail === 'string' && rec.detail.trim()
        ? rec.detail.trim()
        : undefined;

  switch (status) {
    case 401:
      return {
        status,
        code: rawCode,
        message: 'Sessão não autenticada ou expirada. Faça login com sua conta Google para executar simulações.',
        detail: rawMessage,
      };
    case 403:
      return {
        status,
        code: rawCode,
        message: rawMessage ?? 'Acesso negado para este recurso ou parâmetro administrativo (ex.: trackMemory).',
      };
    case 409:
      return {
        status,
        code: rawCode,
        message:
          rawMessage ??
          'Esta modalidade está aguardando configuração oficial ou não possui regra verificada vigente para a data informada.',
      };
    case 429:
      return {
        status,
        code: rawCode,
        message:
          rawMessage ??
          'Limite de execuções simultâneas ou taxa de requisições atingido. Aguarde a conclusão da simulação em andamento antes de tentar novamente.',
      };
    case 501:
      return {
        status,
        code: rawCode,
        message:
          rawMessage ??
          'Modelo matemático desta modalidade ainda não está implementado para simulação Monte Carlo no motor Python.',
      };
    case 503:
      return {
        status,
        code: rawCode,
        message:
          rawMessage ??
          'Motor matemático Python (FastAPI) indisponível no momento. Nenhuma simulação foi fabricada ou aproximada localmente.',
      };
    case 504:
      return {
        status,
        code: rawCode,
        message:
          rawMessage ??
          'Tempo limite excedido no motor matemático Python. Reduza o volume de simulações ou divida a análise em execuções menores.',
      };
    case 502:
      return {
        status,
        code: rawCode,
        message:
          rawMessage ??
          'Falha de comunicação ou integridade na resposta do motor matemático Python.',
      };
    case 400:
    case 404:
    case 422:
      return {
        status,
        code: rawCode,
        message: rawMessage ?? 'Parâmetros inválidos rejeitados pelo servidor.',
      };
    default:
      return {
        status,
        code: rawCode,
        message: rawMessage ?? `Erro inesperado ao executar simulação (HTTP ${status}).`,
      };
  }
}

export function buildAuditClipboardText(params: {
  moduleLabel: string;
  executionSource: string;
  executionOrComparisonId: string;
  lotteryCode: string;
  numSimulations: number;
  seedText: string;
  seedAutoGenerated?: boolean;
  signature: string;
  rngAlgorithm: string;
  rngGeneratorId: string;
  engineVersion: string;
  scenarioLabVersion?: string;
  pythonVersion: string;
  executedAtUtc: string;
  extraLines?: string[];
}): string {
  const isLocalEngine = params.executionSource === 'nodejs_local_engine';
  const runtimeLabel = isLocalEngine
    ? `Motor Local Node.js: engine v${params.engineVersion}${params.scenarioLabVersion ? ` | scenario_lab v${params.scenarioLabVersion}` : ''} | ${params.pythonVersion}`
    : `Motor Python: engine v${params.engineVersion}${params.scenarioLabVersion ? ` | scenario_lab v${params.scenarioLabVersion}` : ''} | Python ${params.pythonVersion}`;

  const lines = [
    `LOTUS AI — Registro de Auditoria (${params.moduleLabel})`,
    `Fonte de Execução: ${params.executionSource}`,
    `ID da Execução: ${params.executionOrComparisonId}`,
    `Modalidade: ${params.lotteryCode}`,
    `Simulações: ${params.numSimulations}`,
    `Seed (${params.seedAutoGenerated ? 'gerada automaticamente' : 'informada/base'}): ${params.seedText}`,
    `Assinatura SHA-256: ${params.signature}`,
    `Algoritmo RNG: ${params.rngAlgorithm} (${params.rngGeneratorId})`,
    runtimeLabel,
    `Executado em (UTC): ${params.executedAtUtc}`,
  ];
  if (params.extraLines && params.extraLines.length > 0) {
    lines.push(...params.extraLines);
  }
  lines.push(
    'Nota: A reprodução determinística exata pressupõe mesma seed, mesmos parâmetros, mesma versão do motor e mesmo algoritmo RNG.'
  );
  return lines.join('\n');
}

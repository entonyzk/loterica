/**
 * Motor matemático local de probabilidades exatas para múltiplas apostas da Mega-Sena.
 *
 * Algoritmo:
 *  - Particiona o universo {1..N} nos átomos do diagrama de Venn definidos pela pertinência
 *    a cada aposta distinta (B_1..B_q).
 *  - Executa programação dinâmica inteira exata com `BigInt` sobre chaves compactadas em
 *    bits (sem strings nem alocação de arrays por estado no laço interno), contando o número
 *    exato de sorteios C(N, k) que geram cada tupla de acertos (h_1, ..., h_q).
 *  - É algebricamente equivalente ao princípio da inclusão-exclusão, porém mais rápido,
 *    sem cancelamento numérico e verificável contra a soma total C(N, k).
 *  - Apostas idênticas são aceitas como bilhetes repetidos na carteira e deduplicadas na
 *    união de eventos (A ∪ A = A), expondo separadamente o ajuste por bilhetes duplicados
 *    e o ajuste por sobreposição entre apostas distintas.
 *
 * Axioma fundamental:
 *  - Sorteios são independentes e equiprováveis: P(E_t | H_{t-1}) = P(E_t).
 *  - Probabilidade matemática exata (dedutiva) é estritamente distinta de estimativas
 *    estatísticas ou simulações (empíricas, sujeitas a variância amostral).
 */

export const LOCAL_EXACT_PROB_ENGINE_VERSION = '1.0.0';
export const LOCAL_EXACT_PROB_EXECUTION_SOURCE = 'nodejs_local_bigint' as const;

export const MEGA_SENA_UNIVERSE_SIZE = 60;
export const MEGA_SENA_DRAWN_COUNT = 6;
export const MEGA_SENA_DEFAULT_TIERS: readonly number[] = [6, 5, 4];

export const MAX_SUBMITTED_BETS = 20;
export const MAX_UNIQUE_BETS_FOR_EXACT_DP = 10;
export const MAX_EXACT_DP_STATES = 350_000;

const DEFAULT_TIER_LABELS: Readonly<Record<number, string>> = {
  6: 'Sena (6 acertos)',
  5: 'Quina (5 acertos)',
  4: 'Quadra (4 acertos)',
};

export class LocalExactProbabilityValidationError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.name = 'LocalExactProbabilityValidationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class ExactCalculationLimitError extends LocalExactProbabilityValidationError {
  constructor(message: string) {
    super('EXACT_STATE_LIMIT_EXCEEDED', 422, message);
    this.name = 'ExactCalculationLimitError';
  }
}

export interface ExactProbabilityEntry {
  key: string;
  label: string;
  tier_hits: number | null;
  raw_numerator: string;
  raw_denominator: string;
  exact_numerator: string;
  exact_denominator: string;
  reduced_fraction: string;
  probability: number;
  percentage: string;
  scientific_notation: string;
  odds_one_in: string | null;
  odds_one_in_decimal: string | null;
  single_bet_raw_numerator: string;
  naive_sum_numerator: string;
  unique_naive_sum_numerator: string;
  duplicate_adjustment: string;
  distinct_overlap_adjustment: string;
  overlap_adjustment: string;
  is_exact: true;
  classification: 'exact_mathematical_probability';
  method: 'exact_venn_atom_dp';
  definition: string;
}

export interface DuplicateGroupInfo {
  numbers: number[];
  submitted_indices: number[];
  copies: number;
}

export interface LocalExactMultiBetResponse {
  module: 'exact_multi_bet_probabilities';
  lottery_code: string;
  execution_source: typeof LOCAL_EXACT_PROB_EXECUTION_SOURCE;
  engine_version: string;
  configuration: {
    universe_size: number;
    drawn_count: number;
    total_combinations: string;
    tier_hits_list: number[];
    max_submitted_bets: number;
    max_unique_bets_exact_dp: number;
    max_dp_states: number;
  };
  bets_summary: {
    submitted_bets_count: number;
    unique_bets_count: number;
    duplicate_bets_count: number;
    submitted_bets: number[][];
    unique_bets: number[][];
    duplicate_groups: DuplicateGroupInfo[];
  };
  overlap_matrix: {
    matrix: number[][];
    pair_count: number;
    min_overlap: number;
    max_overlap: number;
    avg_overlap: number;
    disjoint_pairs_count: number;
    identical_pairs_count: number;
    partial_overlap_pairs_count: number;
  };
  probabilities: {
    total_combinations: string;
    total_counted_check: string;
    calculation_method: 'exact_venn_atom_dp';
    is_exact: true;
    dp_peak_states: number;
    at_least_one_bet_by_tier: ExactProbabilityEntry[];
    best_tier_exclusive: ExactProbabilityEntry[];
    any_prize_union: ExactProbabilityEntry;
    no_prize: {
      raw_numerator: string;
      raw_denominator: string;
      exact_numerator: string;
      exact_denominator: string;
      reduced_fraction: string;
      probability: number;
      percentage: string;
      odds_one_in: string | null;
      odds_one_in_decimal: string | null;
    };
    best_tier_sum_equals_space: boolean;
  };
  epistemology: {
    classification: 'exact_mathematical_probability';
    is_statistical_estimate: false;
    is_simulation: false;
    exact_vs_statistical_notice: string;
    independence_axiom: string;
    limitations: string[];
    formulas_used: Array<{ name: string; expression: string }>;
  };
}

export interface ComputeExactMultiBetOptions {
  bets: unknown;
  universeSize?: number;
  drawnCount?: number;
  tierHitsList?: readonly number[];
  lotteryCode?: string;
  maxSubmittedBets?: number;
  maxUniqueBets?: number;
  maxDpStates?: number;
}

function bigintGcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

function bigintComb(n: number, k: number): bigint {
  if (k < 0 || k > n) return 0n;
  const effK = Math.min(k, n - k);
  let result = 1n;
  for (let i = 1; i <= effK; i += 1) {
    result = (result * BigInt(n - effK + i)) / BigInt(i);
  }
  return result;
}

function roundDigitString(str: string, keep: number): { digits: string; carry: boolean } {
  if (str.length <= keep) {
    return { digits: str.padEnd(keep, '0'), carry: false };
  }
  const head = str.slice(0, keep);
  const nextDigit = str.charCodeAt(keep) - 48;
  let val = BigInt(head);
  if (nextDigit >= 5) {
    val += 1n;
  }
  const roundedStr = val.toString();
  if (roundedStr.length > keep) {
    return { digits: roundedStr.slice(0, keep), carry: true };
  }
  return { digits: roundedStr.padStart(keep, '0'), carry: false };
}

/**
 * Converte razão exata BigInt num/den em float IEEE-754 sem overflow de `Number(den)`.
 */
function bigintRatioToFloat(num: bigint, den: bigint): number {
  if (den <= 0n) throw new Error('Denominador deve ser positivo.');
  if (num === 0n) return 0;
  if (num === den) return 1;
  const numBits = num.toString(2).length;
  const denBits = den.toString(2).length;
  const shift = 54 + (denBits - numBits);
  const scaled = shift >= 0 ? (num << BigInt(shift)) / den : num / (den << BigInt(-shift));
  return Number(scaled) * Math.pow(2, -shift);
}

/**
 * Formata razão exata num/den em notação decimal significativa via BigInt (sem float).
 */
function formatExactScientific(num: bigint, den: bigint, sigDigits: number): string {
  if (num === 0n) return '0';
  if (num === den) return '1';
  const extraScale = sigDigits + 18;
  const scaled = (num * 10n ** BigInt(extraScale)) / den;
  const str = scaled.toString();
  const exp = str.length - 1 - extraScale;
  const rounded = roundDigitString(str, sigDigits);
  const adjustedExp = rounded.carry ? exp + 1 : exp;
  const lead = rounded.digits[0];
  const rest = rounded.digits.slice(1);
  return `${lead}.${rest}E${adjustedExp >= 0 ? '+' : ''}${adjustedExp}`;
}

/**
 * Formata percentual exato (6 algarismos significativos) via aritmética inteira BigInt.
 */
function formatExactPercentage(num: bigint, den: bigint, sigDigits = 6): string {
  if (num === 0n) return '0%';
  if (num === den) return '100%';

  const extraScale = sigDigits + 18;
  const scaled = (num * 100n * 10n ** BigInt(extraScale)) / den;
  const str = scaled.toString();
  const exp = str.length - 1 - extraScale;
  const rounded = roundDigitString(str, sigDigits);
  const adjustedExp = rounded.carry ? exp + 1 : exp;
  const digits = rounded.digits;

  if (adjustedExp >= sigDigits - 1) {
    const intStr = digits + '0'.repeat(adjustedExp - (sigDigits - 1));
    return `${intStr}%`;
  }
  if (adjustedExp >= 0) {
    const intPart = digits.slice(0, adjustedExp + 1);
    const fracPart = digits.slice(adjustedExp + 1).replace(/0+$/, '');
    return fracPart ? `${intPart}.${fracPart}%` : `${intPart}%`;
  }
  const zeros = '0'.repeat(-adjustedExp - 1);
  const fracPart = `${zeros}${digits}`.replace(/0+$/, '');
  return `0.${fracPart}%`;
}

function formatRoundedOddsOneIn(num: bigint, den: bigint): string | null {
  if (num <= 0n) return null;
  return ((den + num / 2n) / num).toString();
}

function formatExactOddsOneInDecimal(num: bigint, den: bigint): string | null {
  if (num <= 0n) return null;
  if (den % num === 0n) {
    return (den / num).toString();
  }
  const scaled = (den * 100n + num / 2n) / num;
  const intPart = scaled / 100n;
  const fracPart = (scaled % 100n).toString().padStart(2, '0');
  return `${intPart}.${fracPart}`;
}

function buildEntry(params: {
  key: string;
  label: string;
  tierHits: number | null;
  rawNum: bigint;
  rawDen: bigint;
  singleBetRawNum: bigint;
  submittedBetsCount: number;
  uniqueBetsCount: number;
  definition: string;
}): ExactProbabilityEntry {
  const g = bigintGcd(params.rawNum, params.rawDen);
  const exactNum = params.rawNum / g;
  const exactDen = params.rawDen / g;
  const naiveSumNum = BigInt(params.submittedBetsCount) * params.singleBetRawNum;
  const uniqueNaiveSumNum = BigInt(params.uniqueBetsCount) * params.singleBetRawNum;
  const duplicateAdj = naiveSumNum - uniqueNaiveSumNum;
  const distinctOverlapAdj = uniqueNaiveSumNum - params.rawNum;
  const totalOverlapAdj = naiveSumNum - params.rawNum;

  return {
    key: params.key,
    label: params.label,
    tier_hits: params.tierHits,
    raw_numerator: params.rawNum.toString(),
    raw_denominator: params.rawDen.toString(),
    exact_numerator: exactNum.toString(),
    exact_denominator: exactDen.toString(),
    reduced_fraction: `${exactNum} / ${exactDen}`,
    probability: bigintRatioToFloat(exactNum, exactDen),
    percentage: formatExactPercentage(exactNum, exactDen, 6),
    scientific_notation: formatExactScientific(exactNum, exactDen, 9),
    odds_one_in: formatRoundedOddsOneIn(exactNum, exactDen),
    odds_one_in_decimal: formatExactOddsOneInDecimal(exactNum, exactDen),
    single_bet_raw_numerator: params.singleBetRawNum.toString(),
    naive_sum_numerator: naiveSumNum.toString(),
    unique_naive_sum_numerator: uniqueNaiveSumNum.toString(),
    duplicate_adjustment: duplicateAdj.toString(),
    distinct_overlap_adjustment: distinctOverlapAdj.toString(),
    overlap_adjustment: totalOverlapAdj.toString(),
    is_exact: true,
    classification: 'exact_mathematical_probability',
    method: 'exact_venn_atom_dp',
    definition: params.definition,
  };
}

function validateAndNormalizeBets(params: {
  bets: unknown;
  universeSize: number;
  drawnCount: number;
  maxSubmittedBets: number;
  maxUniqueBets: number;
}): {
  submittedBets: number[][];
  uniqueBets: number[][];
  duplicateGroups: DuplicateGroupInfo[];
} {
  const { bets, universeSize, drawnCount, maxSubmittedBets, maxUniqueBets } = params;

  if (!Number.isInteger(universeSize) || universeSize < 2 || universeSize > 100) {
    throw new LocalExactProbabilityValidationError(
      'INVALID_UNIVERSE_SIZE',
      400,
      'universeSize deve ser um inteiro entre 2 e 100.'
    );
  }
  if (!Number.isInteger(drawnCount) || drawnCount < 1 || drawnCount >= universeSize) {
    throw new LocalExactProbabilityValidationError(
      'INVALID_DRAWN_COUNT',
      400,
      'drawnCount deve ser um inteiro entre 1 e universeSize - 1.'
    );
  }
  if (!Array.isArray(bets)) {
    throw new LocalExactProbabilityValidationError(
      'INVALID_BETS_TYPE',
      400,
      'O campo "bets" deve ser uma lista de apostas.'
    );
  }
  if (bets.length < 1) {
    throw new LocalExactProbabilityValidationError(
      'EMPTY_BETS',
      400,
      'Informe ao menos 1 aposta para calcular probabilidades exatas.'
    );
  }
  if (bets.length > maxSubmittedBets) {
    throw new LocalExactProbabilityValidationError(
      'TOO_MANY_BETS',
      400,
      `Limite de ${maxSubmittedBets} apostas por requisição para garantir cálculo exato sem aproximação.`
    );
  }

  const submittedBets: number[][] = [];
  const uniqueBets: number[][] = [];
  const keyToGroup = new Map<string, { numbers: number[]; indices: number[] }>();

  for (let i = 0; i < bets.length; i += 1) {
    const rawBet = bets[i];
    if (!Array.isArray(rawBet)) {
      throw new LocalExactProbabilityValidationError(
        'INVALID_BET_FORMAT',
        400,
        `Aposta #${i + 1} inválida: cada aposta deve ser uma lista de números inteiros.`
      );
    }
    if (rawBet.length !== drawnCount) {
      throw new LocalExactProbabilityValidationError(
        'INVALID_BET_LENGTH',
        400,
        `Aposta #${i + 1} inválida: este cálculo exato de união opera com apostas simples de exatamente ${drawnCount} dezenas (recebidas: ${rawBet.length}).`
      );
    }

    const seenNums = new Set<number>();
    for (let j = 0; j < rawBet.length; j += 1) {
      const value = rawBet[j];
      if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        !Number.isSafeInteger(value)
      ) {
        throw new LocalExactProbabilityValidationError(
          'INVALID_NUMBER_TYPE',
          400,
          `Aposta #${i + 1} contém valor inválido na posição ${j + 1}: esperado número inteiro.`
        );
      }
      if (value < 1 || value > universeSize) {
        throw new LocalExactProbabilityValidationError(
          'NUMBER_OUT_OF_RANGE',
          400,
          `Dezena ${value} na aposta #${i + 1} está fora do intervalo válido [1..${universeSize}].`
        );
      }
      if (seenNums.has(value)) {
        throw new LocalExactProbabilityValidationError(
          'DUPLICATE_NUMBER_IN_BET',
          400,
          `Aposta #${i + 1} contém a dezena ${String(value).padStart(2, '0')} repetida.`
        );
      }
      seenNums.add(value);
    }

    const sorted = Array.from(seenNums).sort((a, b) => a - b);
    submittedBets.push(sorted);

    const key = sorted.join(',');
    const existing = keyToGroup.get(key);
    if (existing) {
      existing.indices.push(i + 1);
    } else {
      keyToGroup.set(key, { numbers: sorted, indices: [i + 1] });
      uniqueBets.push(sorted);
    }
  }

  if (uniqueBets.length > maxUniqueBets) {
    throw new ExactCalculationLimitError(
      `O cálculo exato via átomos de Venn suporta até ${maxUniqueBets} apostas distintas por execução (recebidas: ${uniqueBets.length}). Nenhuma aproximação foi aplicada como substituto.`
    );
  }

  const duplicateGroups: DuplicateGroupInfo[] = [];
  for (const group of keyToGroup.values()) {
    if (group.indices.length > 1) {
      duplicateGroups.push({
        numbers: group.numbers,
        submitted_indices: group.indices,
        copies: group.indices.length,
      });
    }
  }

  return { submittedBets, uniqueBets, duplicateGroups };
}

function buildSubmittedOverlapMatrix(submittedBets: readonly (readonly number[])[]) {
  const sets = submittedBets.map((bet) => new Set(bet));
  const m = sets.length;
  const matrix: number[][] = [];
  let pairCount = 0;
  let minOverlap = m > 1 ? Infinity : 0;
  let maxOverlap = 0;
  let sumOverlap = 0;
  let disjointPairsCount = 0;
  let identicalPairsCount = 0;
  let partialOverlapPairsCount = 0;

  for (let i = 0; i < m; i += 1) {
    const row: number[] = [];
    for (let j = 0; j < m; j += 1) {
      let common = 0;
      for (const n of sets[i]) {
        if (sets[j].has(n)) common += 1;
      }
      row.push(common);
      if (j > i) {
        pairCount += 1;
        sumOverlap += common;
        if (common < minOverlap) minOverlap = common;
        if (common > maxOverlap) maxOverlap = common;
        if (common === 0) disjointPairsCount += 1;
        else if (common === sets[i].size && common === sets[j].size) identicalPairsCount += 1;
        else partialOverlapPairsCount += 1;
      }
    }
    matrix.push(row);
  }

  return {
    matrix,
    pair_count: pairCount,
    min_overlap: pairCount > 0 ? minOverlap : 0,
    max_overlap: pairCount > 0 ? maxOverlap : 0,
    avg_overlap: pairCount > 0 ? Number((sumOverlap / pairCount).toFixed(4)) : 0,
    disjoint_pairs_count: disjointPairsCount,
    identical_pairs_count: identicalPairsCount,
    partial_overlap_pairs_count: partialOverlapPairsCount,
  };
}

function bitsNeeded(maxValue: number): number {
  let bits = 1;
  while ((1 << bits) <= maxValue) {
    bits += 1;
  }
  return bits;
}

/**
 * Calcula exatamente as probabilidades conjuntas de Sena, Quina e Quadra (ou faixas
 * customizadas) para múltiplas apostas simples usando programação dinâmica BigInt sobre
 * átomos do diagrama de Venn com chaves compactadas em BigInt.
 */
export function computeExactMultiBetProbabilities(
  options: ComputeExactMultiBetOptions
): LocalExactMultiBetResponse {
  const universeSize = options.universeSize ?? MEGA_SENA_UNIVERSE_SIZE;
  const drawnCount = options.drawnCount ?? MEGA_SENA_DRAWN_COUNT;
  const lotteryCode = options.lotteryCode ?? 'mega-sena';
  const maxSubmittedBets = options.maxSubmittedBets ?? MAX_SUBMITTED_BETS;
  const maxUniqueBets = options.maxUniqueBets ?? MAX_UNIQUE_BETS_FOR_EXACT_DP;
  const maxDpStates = options.maxDpStates ?? MAX_EXACT_DP_STATES;

  const { submittedBets, uniqueBets, duplicateGroups } = validateAndNormalizeBets({
    bets: options.bets,
    universeSize,
    drawnCount,
    maxSubmittedBets,
    maxUniqueBets,
  });

  const rawTiers = options.tierHitsList ?? MEGA_SENA_DEFAULT_TIERS;
  const sortedTiers = Array.from(new Set(rawTiers)).sort((a, b) => b - a);
  if (sortedTiers.length === 0) {
    throw new LocalExactProbabilityValidationError(
      'INVALID_TIERS',
      400,
      'A lista de faixas de acerto não pode estar vazia.'
    );
  }
  for (const h of sortedTiers) {
    if (!Number.isInteger(h) || h < 0 || h > drawnCount) {
      throw new LocalExactProbabilityValidationError(
        'INVALID_TIER_VALUE',
        400,
        `Faixa de acerto inválida: ${h}. Deve estar entre 0 e ${drawnCount}.`
      );
    }
  }

  const totalSpace = bigintComb(universeSize, drawnCount);
  const q = uniqueBets.length;
  const uniqueSets = uniqueBets.map((bet) => new Set(bet));

  // Particiona {1..universeSize} em átomos de Venn pela assinatura binária nas apostas distintas.
  const maskCounts = new Map<number, number>();
  for (let x = 1; x <= universeSize; x += 1) {
    let mask = 0;
    for (let i = 0; i < q; i += 1) {
      if (uniqueSets[i].has(x)) {
        mask |= 1 << i;
      }
    }
    maskCounts.set(mask, (maskCounts.get(mask) ?? 0) + 1);
  }

  const outside = maskCounts.get(0) ?? 0;
  maskCounts.delete(0);
  const atoms = Array.from(maskCounts.entries());

  // Empacotamento em bits: [d | h_{q-1} | ... | h_0]
  // Cada campo usa exatamente `fieldBits` bits (ex: 3 bits para 0..6 na Mega-Sena).
  const fieldBits = bitsNeeded(drawnCount);
  const fieldBitsBig = BigInt(fieldBits);
  const fieldMaskBig = (1n << fieldBitsBig) - 1n;
  const dShiftBig = BigInt(q * fieldBits);

  let stateDp = new Map<bigint, bigint>();
  stateDp.set(0n, 1n);
  let peakStates = 1;

  for (const [mask, cnt] of atoms) {
    // Pré-computa delta de bits somado quando take=1 neste átomo.
    let unitDelta = 1n << dShiftBig;
    for (let i = 0; i < q; i += 1) {
      if ((mask & (1 << i)) !== 0) {
        unitDelta += 1n << BigInt(i * fieldBits);
      }
    }

    // Pré-computa C(cnt, take) para take = 0..min(cnt, drawnCount).
    const maxAtomTake = Math.min(cnt, drawnCount);
    const combTable: bigint[] = new Array(maxAtomTake + 1);
    for (let take = 0; take <= maxAtomTake; take += 1) {
      combTable[take] = bigintComb(cnt, take);
    }

    const nextDp = new Map<bigint, bigint>();
    for (const [stateKey, ways] of stateDp.entries()) {
      const drawnInside = Number(stateKey >> dShiftBig);
      const maxTake = Math.min(cnt, drawnCount - drawnInside);
      for (let take = 0; take <= maxTake; take += 1) {
        const nextKey = take === 0 ? stateKey : stateKey + unitDelta * BigInt(take);
        const added = take === 0 ? ways : ways * combTable[take];
        const prev = nextDp.get(nextKey);
        nextDp.set(nextKey, prev === undefined ? added : prev + added);
      }
      if (nextDp.size > maxDpStates) {
        throw new ExactCalculationLimitError(
          `A combinação informada excedeu o orçamento de ${maxDpStates.toLocaleString('pt-BR')} estados exatos na programação dinâmica de Venn. Reduza a quantidade de apostas sobrepostas; nenhuma aproximação foi usada como resultado exato.`
        );
      }
    }

    stateDp = nextDp;
    if (stateDp.size > peakStates) {
      peakStates = stateDp.size;
    }
  }

  const tierSet = new Set(sortedTiers);
  const atLeastOneCounts = new Map<number, bigint>();
  const bestTierCounts = new Map<number, bigint>();
  for (const h of sortedTiers) {
    atLeastOneCounts.set(h, 0n);
    bestTierCounts.set(h, 0n);
  }

  const outsideCombTable: bigint[] = new Array(drawnCount + 1).fill(0n);
  for (let need = 0; need <= Math.min(drawnCount, outside); need += 1) {
    outsideCombTable[need] = bigintComb(outside, need);
  }

  let anyPrizeCount = 0n;
  let noPrizeCount = 0n;
  let totalCounted = 0n;

  for (const [stateKey, ways] of stateDp.entries()) {
    const drawnInside = Number(stateKey >> dShiftBig);
    const needOut = drawnCount - drawnInside;
    if (needOut < 0 || needOut > outside) continue;

    const drawCountForState = ways * outsideCombTable[needOut];
    totalCounted += drawCountForState;

    // Decodifica hits das apostas distintas usando apenas máscaras de bits.
    let bestPrize = -1;
    let remainingTiersMask = 0;
    for (let i = 0; i < q; i += 1) {
      const h = Number((stateKey >> BigInt(i * fieldBits)) & fieldMaskBig);
      if (tierSet.has(h)) {
        remainingTiersMask |= 1 << h;
        if (h > bestPrize) {
          bestPrize = h;
        }
      }
    }

    if (remainingTiersMask !== 0) {
      for (const h of sortedTiers) {
        if ((remainingTiersMask & (1 << h)) !== 0) {
          atLeastOneCounts.set(h, (atLeastOneCounts.get(h) ?? 0n) + drawCountForState);
        }
      }
      bestTierCounts.set(bestPrize, (bestTierCounts.get(bestPrize) ?? 0n) + drawCountForState);
      anyPrizeCount += drawCountForState;
    } else {
      noPrizeCount += drawCountForState;
    }
  }

  if (totalCounted !== totalSpace) {
    throw new Error(
      `Falha de invariante no DP de átomos de Venn: contado=${totalCounted} != esperado=${totalSpace}.`
    );
  }

  let bestTierSum = noPrizeCount;
  for (const count of bestTierCounts.values()) {
    bestTierSum += count;
  }
  const bestTierSumEqualsSpace = bestTierSum === totalSpace;
  if (!bestTierSumEqualsSpace) {
    throw new Error(
      `Falha de invariante de partição exclusiva: soma=${bestTierSum} != espaço=${totalSpace}.`
    );
  }

  const submittedCount = submittedBets.length;
  const duplicateCount = submittedCount - uniqueBets.length;

  const singleBetCounts = new Map<number, bigint>();
  let singleAnyCount = 0n;
  for (const h of sortedTiers) {
    const c = bigintComb(drawnCount, h) * bigintComb(universeSize - drawnCount, drawnCount - h);
    singleBetCounts.set(h, c);
    singleAnyCount += c;
  }

  const atLeastOneEntries: ExactProbabilityEntry[] = [];
  const bestTierEntries: ExactProbabilityEntry[] = [];

  for (const h of sortedTiers) {
    const label = DEFAULT_TIER_LABELS[h] ?? `${h} acertos`;
    const singleRaw = singleBetCounts.get(h) ?? 0n;

    atLeastOneEntries.push(
      buildEntry({
        key: `hits_${h}`,
        label,
        tierHits: h,
        rawNum: atLeastOneCounts.get(h) ?? 0n,
        rawDen: totalSpace,
        singleBetRawNum: singleRaw,
        submittedBetsCount: submittedCount,
        uniqueBetsCount: q,
        definition: `União exata dos sorteios em que ao menos 1 das ${q} aposta(s) distinta(s) (${submittedCount} enviada(s)) faz exatamente ${h} acertos, sem dupla contagem.`,
      })
    );

    bestTierEntries.push(
      buildEntry({
        key: `best_hits_${h}`,
        label,
        tierHits: h,
        rawNum: bestTierCounts.get(h) ?? 0n,
        rawDen: totalSpace,
        singleBetRawNum: singleRaw,
        submittedBetsCount: submittedCount,
        uniqueBetsCount: q,
        definition: `Sorteios em que a melhor faixa premiada entre as apostas informadas é exatamente ${h} acertos (eventos mutuamente exclusivos).`,
      })
    );
  }

  const isMegaStandard =
    universeSize === 60 &&
    drawnCount === 6 &&
    sortedTiers.length === 3 &&
    sortedTiers[0] === 6 &&
    sortedTiers[1] === 5 &&
    sortedTiers[2] === 4;

  const anyPrizeEntry = buildEntry({
    key: 'any_prize',
    label: isMegaStandard
      ? 'Qualquer prêmio (Quadra, Quina ou Sena)'
      : 'Qualquer faixa premiada',
    tierHits: null,
    rawNum: anyPrizeCount,
    rawDen: totalSpace,
    singleBetRawNum: singleAnyCount,
    submittedBetsCount: submittedCount,
    uniqueBetsCount: q,
    definition: `União exata dos sorteios em que ao menos 1 das ${q} aposta(s) distinta(s) (${submittedCount} enviada(s)) atinge alguma faixa premiada.`,
  });

  const noPrizeGcd = bigintGcd(noPrizeCount, totalSpace);
  const noPrizeExactNum = noPrizeCount / noPrizeGcd;
  const noPrizeExactDen = totalSpace / noPrizeGcd;

  const overlapMatrix = buildSubmittedOverlapMatrix(submittedBets);

  return {
    module: 'exact_multi_bet_probabilities',
    lottery_code: lotteryCode,
    execution_source: LOCAL_EXACT_PROB_EXECUTION_SOURCE,
    engine_version: LOCAL_EXACT_PROB_ENGINE_VERSION,
    configuration: {
      universe_size: universeSize,
      drawn_count: drawnCount,
      total_combinations: totalSpace.toString(),
      tier_hits_list: sortedTiers,
      max_submitted_bets: maxSubmittedBets,
      max_unique_bets_exact_dp: maxUniqueBets,
      max_dp_states: maxDpStates,
    },
    bets_summary: {
      submitted_bets_count: submittedCount,
      unique_bets_count: q,
      duplicate_bets_count: duplicateCount,
      submitted_bets: submittedBets,
      unique_bets: uniqueBets,
      duplicate_groups: duplicateGroups,
    },
    overlap_matrix: overlapMatrix,
    probabilities: {
      total_combinations: totalSpace.toString(),
      total_counted_check: totalCounted.toString(),
      calculation_method: 'exact_venn_atom_dp',
      is_exact: true,
      dp_peak_states: peakStates,
      at_least_one_bet_by_tier: atLeastOneEntries,
      best_tier_exclusive: bestTierEntries,
      any_prize_union: anyPrizeEntry,
      no_prize: {
        raw_numerator: noPrizeCount.toString(),
        raw_denominator: totalSpace.toString(),
        exact_numerator: noPrizeExactNum.toString(),
        exact_denominator: noPrizeExactDen.toString(),
        reduced_fraction: `${noPrizeExactNum} / ${noPrizeExactDen}`,
        probability: bigintRatioToFloat(noPrizeExactNum, noPrizeExactDen),
        percentage: formatExactPercentage(noPrizeExactNum, noPrizeExactDen, 6),
        odds_one_in: formatRoundedOddsOneIn(noPrizeExactNum, noPrizeExactDen),
        odds_one_in_decimal: formatExactOddsOneInDecimal(noPrizeExactNum, noPrizeExactDen),
      },
      best_tier_sum_equals_space: bestTierSumEqualsSpace,
    },
    epistemology: {
      classification: 'exact_mathematical_probability',
      is_statistical_estimate: false,
      is_simulation: false,
      exact_vs_statistical_notice:
        'Estes valores são probabilidades matemáticas exatas (dedutivas), obtidas por contagem combinatória integral em BigInt sobre C(N, k). Não são estimativas estatísticas, frequências históricas nem resultados de simulação Monte Carlo (que carregam variância amostral).',
      independence_axiom: 'P(E_t | H_{t-1}) = P(E_t)',
      limitations: [
        'Cada sorteio é estatisticamente independente e equiprovável: resultados históricos nunca tornam uma dezena mais ou menos provável no próximo sorteio.',
        'Simulações, estatísticas descritivas ou análises de sobreposição nunca representam garantia de premiação.',
        'Apostas idênticas não aumentam a probabilidade de acerto — bilhetes repetidos são deduplicados na união exata de eventos (A ∪ A = A).',
        'Não é correto somar probabilidades individuais de apostas com sobreposição; a união exata remove toda dupla contagem via átomos de Venn.',
        `Por exatidão estrita e controle de memória, esta rota aceita até ${maxSubmittedBets} apostas enviadas e ${maxUniqueBets} apostas distintas (máximo de ${maxDpStates.toLocaleString('pt-BR')} estados DP) para apostas simples de ${drawnCount} dezenas.`,
        'O campo "probability" (float) e a razão aproximada "1 em N" são representações de leitura; os valores exatos são os inteiros em "raw_numerator / raw_denominator" e "exact_numerator / exact_denominator".',
        'Este módulo não estima rateio nem retorno financeiro esperado.',
      ],
      formulas_used: [
        {
          name: 'Espaço amostral',
          expression: `C(${universeSize}, ${drawnCount}) = ${totalSpace.toLocaleString('pt-BR')}`,
        },
        {
          name: 'União exata por faixa (sem dupla contagem)',
          expression:
            'P(⋃_{i=1}^{q} E_{i,h}) = |{ D ⊆ {1..N}, |D|=k : ∃i, |D ∩ B_i| = h }| / C(N, k)',
        },
        {
          name: 'Programação dinâmica em átomos de Venn (BigInt)',
          expression:
            'Partição de {1..N} pela assinatura binária nas apostas distintas B_1..B_q e contagem exata de sorteios k.',
        },
        {
          name: 'Partição exclusiva por melhor faixa',
          expression: '∑ P(melhor faixa = h) + P(sem prêmio) = 1',
        },
        {
          name: 'Referência individual (1 aposta simples)',
          expression: `P(|D ∩ B| = h) = C(${drawnCount}, h) × C(${universeSize - drawnCount}, ${drawnCount} − h) / C(${universeSize}, ${drawnCount})`,
        },
      ],
    },
  };
}

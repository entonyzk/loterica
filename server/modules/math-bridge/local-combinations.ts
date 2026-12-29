/**
 * Etapa 5.9 — Motor local de combinações em TypeScript/Node.js (BigInt exato).
 *
 * Portabilidade integral de:
 *  - math_engine/app/combinations/combinatorics_ops.py
 *  - math_engine/app/combinations/coverage.py
 *  - math_engine/app/combinations/generator.py
 *
 * Preserva os contratos de entrada e saída (exceto `execution_source: 'nodejs_local_bigint'`),
 * valida todas as entradas no backend e utiliza `BigInt` para contagens combinatórias,
 * permutações, frações irredutíveis, orçamentos e custos.
 *
 * O motor Python original permanece preservado para paridade e auditoria.
 */

import crypto from 'node:crypto';
import type { GenerationMethod } from './combinations-client.ts';
import {
  ExactCalculationLimitError,
  LocalExactProbabilityValidationError,
  computeExactMultiBetProbabilities,
} from './local-exact-probabilities.ts';
import {
  type PrizeTierConfigItem,
  computeSpecializedModalityAnalysis,
} from '../../../src/modules/probabilities/specialized.ts';

export const LOCAL_COMBINATIONS_EXECUTION_SOURCE = 'nodejs_local_bigint' as const;

export const MAX_EXHAUSTIVE_POOL_ENUM = 250_000;
export const MAX_BET_EXPANSION_OPS = 400_000;
export const MAX_SIMPLE_EXPANSION_NOMINAL = 250_000;
export const MAX_EXHAUSTIVE_SPACE = 5_000;
export const MAX_GENERATED_GAMES = 300;
export const MAX_SUBMITTED_ANALYSIS_BETS = 500;

export const NO_PREDICTION_NOTICE =
  'Análise combinatória exata sob independência dos sorteios. ' +
  'Restrições de fixos/excluídos reduzem o universo de apostas selecionadas pelo usuário, ' +
  'sem tornar nenhuma dezena individual mais provável que outra no sorteio oficial.';

export const COVERAGE_VS_GUARANTEE_NOTICE =
  'Cobertura combinatória de t-subconjuntos mede exclusivamente quantos subconjuntos de tamanho t ' +
  'do grupo ativo P aparecem contidos em ao menos uma aposta do conjunto. ' +
  'Cobertura de subconjuntos NÃO equivale a garantia de premiação: um prêmio só ocorre se as dezenas ' +
  'sorteadas coincidirem com o subgrupo nas condições exigidas, e sorteios futuros permanecem independentes.';

export class LocalCombinationsValidationError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.name = 'LocalCombinationsValidationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface PartitionResult {
  fixed_numbers: number[];
  excluded_numbers: number[];
  explicit_excluded_numbers: number[];
  variable_numbers: number[];
  fixed_count: number;
  excluded_count: number;
  variable_count: number;
  remaining_slots: number;
}

// ============================================================================
// Utilitários exatos BigInt
// ============================================================================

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

function reduceFraction(num: bigint, den: bigint): { num: bigint; den: bigint } {
  if (den <= 0n) {
    throw new LocalCombinationsValidationError(
      'INVALID_DENOMINATOR',
      400,
      'Denominador racional deve ser positivo.'
    );
  }
  if (num === 0n) return { num: 0n, den: 1n };
  const g = bigintGcd(num, den);
  return { num: num / g, den: den / g };
}

function bigintComb(n: number, k: number): bigint {
  if (!Number.isInteger(n) || !Number.isInteger(k) || n < 0 || k < 0 || k > n) return 0n;
  const effK = Math.min(k, n - k);
  let result = 1n;
  for (let i = 1; i <= effK; i += 1) {
    result = (result * BigInt(n - effK + i)) / BigInt(i);
  }
  return result;
}

function bigintPerm(n: number, k: number): bigint {
  if (!Number.isInteger(n) || !Number.isInteger(k) || n < 0 || k < 0 || k > n) return 0n;
  let result = 1n;
  for (let i = 0; i < k; i += 1) {
    result *= BigInt(n - i);
  }
  return result;
}

function bigintFactorial(n: number): bigint {
  let result = 1n;
  for (let i = 2; i <= n; i += 1) {
    result *= BigInt(i);
  }
  return result;
}

function bigintRatioToFloat(num: bigint, den: bigint): number {
  if (den <= 0n) return 0;
  if (num === 0n) return 0;
  if (num === den) return 1;
  const numBits = num.toString(2).length;
  const denBits = den.toString(2).length;
  const shift = 54 + (denBits - numBits);
  const scaled = shift >= 0 ? (num << BigInt(shift)) / den : num / (den << BigInt(-shift));
  return Number(scaled) * Math.pow(2, -shift);
}

function roundDigitString(str: string, keep: number): { digits: string; carry: boolean } {
  if (str.length <= keep) {
    return { digits: str.padEnd(keep, '0'), carry: false };
  }
  const head = str.slice(0, keep);
  const nextDigit = str.charCodeAt(keep) - 48;
  let val = BigInt(head);
  if (nextDigit >= 5) val += 1n;
  const roundedStr = val.toString();
  if (roundedStr.length > keep) {
    return { digits: roundedStr.slice(0, keep), carry: true };
  }
  return { digits: roundedStr.padStart(keep, '0'), carry: false };
}

function formatDecimalPct(num: bigint, den: bigint, sigDigits = 6): string {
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
    return `${digits}${'0'.repeat(adjustedExp - (sigDigits - 1))}%`;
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

function formatDecimalSci(num: bigint, den: bigint, sigDigits = 9): string {
  if (num === 0n) return '0';
  if (num === den) return '1';
  const extraScale = sigDigits + 18;
  const scaled = (num * 10n ** BigInt(extraScale)) / den;
  const str = scaled.toString();
  const exp = str.length - 1 - extraScale;
  const rounded = roundDigitString(str, sigDigits);
  const adjustedExp = rounded.carry ? exp + 1 : exp;
  return `${rounded.digits[0]}.${rounded.digits.slice(1)}E${adjustedExp >= 0 ? '+' : ''}${adjustedExp}`;
}

function roundedOddsOneIn(num: bigint, den: bigint): string | null {
  if (num <= 0n) return null;
  return ((den + num / 2n) / num).toString();
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function assertStrictInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || !Number.isSafeInteger(value)) {
    throw new LocalCombinationsValidationError(
      'INVALID_INTEGER',
      400,
      `${label} deve conter exclusivamente inteiros válidos.`
    );
  }
  return value;
}

function subsetKey(sub: readonly number[]): string {
  return sub.join(',');
}

function* iterCombinations<T>(items: readonly T[], k: number): Generator<T[]> {
  const n = items.length;
  if (k < 0 || k > n) return;
  if (k === 0) {
    yield [];
    return;
  }
  const indices = Array.from({ length: k }, (_, i) => i);
  while (true) {
    yield indices.map((idx) => items[idx]);
    let i = k - 1;
    while (i >= 0 && indices[i] === i + n - k) {
      i -= 1;
    }
    if (i < 0) return;
    indices[i] += 1;
    for (let j = i + 1; j < k; j += 1) {
      indices[j] = indices[j - 1] + 1;
    }
  }
}

function unrankCombinationBigInt(items: readonly number[], r: number, index: bigint): number[] {
  const n = items.length;
  const result: number[] = [];
  let start = 0;
  let rem = index;
  for (let slot = 0; slot < r; slot += 1) {
    const need = r - slot - 1;
    for (let pos = start; pos < n - need; pos += 1) {
      const count = bigintComb(n - pos - 1, need);
      if (rem < count) {
        result.push(items[pos]);
        start = pos + 1;
        break;
      }
      rem -= count;
    }
  }
  return result;
}

// ============================================================================
// PRNG determinístico sem viés (SHA-256 em modo contador)
// ============================================================================

class SeededRng {
  private counter = 0;
  private buffer: Buffer = Buffer.alloc(0);
  private offset = 0;
  private readonly seed: number;

  constructor(seed: number) {
    this.seed = seed;
  }

  private nextUint32(): number {
    if (this.offset + 4 > this.buffer.length) {
      this.buffer = crypto
        .createHash('sha256')
        .update(`lotus-ai:combinations:v1:${this.seed}:${this.counter}`, 'utf8')
        .digest();
      this.counter += 1;
      this.offset = 0;
    }
    const val = this.buffer.readUInt32BE(this.offset);
    this.offset += 4;
    return val;
  }

  public nextFloat(): number {
    // 53 bits uniformes em [0, 1)
    const high = this.nextUint32() >>> 5;
    const low = this.nextUint32() >>> 6;
    return (high * 67_108_864 + low) / 9_007_199_254_740_992;
  }

  public randInt(bound: number): number {
    if (bound <= 1) return 0;
    const maxUint = 0x1_0000_0000;
    const limit = maxUint - (maxUint % bound);
    let candidate = this.nextUint32();
    while (candidate >= limit) {
      candidate = this.nextUint32();
    }
    return candidate % bound;
  }

  public randBigInt(bound: bigint): bigint {
    if (bound <= 1n) return 0n;
    const bitLen = bound.toString(2).length;
    const bytesLen = Math.ceil(bitLen / 8);
    const topMask = (1 << (bitLen % 8 || 8)) - 1;
    while (true) {
      const bytes = Buffer.alloc(bytesLen);
      for (let i = 0; i < bytesLen; i += 4) {
        const chunk = this.nextUint32();
        const remaining = bytesLen - i;
        if (remaining >= 4) bytes.writeUInt32BE(chunk, i);
        else {
          for (let j = 0; j < remaining; j += 1) {
            bytes[i + j] = (chunk >>> ((3 - j) * 8)) & 0xff;
          }
        }
      }
      bytes[0] &= topMask;
      let val = 0n;
      for (const b of bytes) {
        val = (val << 8n) | BigInt(b);
      }
      if (val < bound) return val;
    }
  }

  public sampleWithoutReplacement<T>(items: readonly T[], k: number): T[] {
    const arr = [...items];
    for (let i = 0; i < k; i += 1) {
      const j = i + this.randInt(arr.length - i);
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr.slice(0, k);
  }

  public weightedPick(avail: readonly number[], weights: readonly number[]): number {
    let total = 0;
    for (const w of weights) total += w;
    let target = this.nextFloat() * total;
    for (let i = 0; i < avail.length; i += 1) {
      target -= weights[i];
      if (target <= 0) return i;
    }
    return avail.length - 1;
  }
}

// ============================================================================
// Validação e partição de restrições (paridade com combinatorics_ops.py)
// ============================================================================

export function validateAndPartitionConstraintsLocal(params: {
  universeSize: number;
  drawnCount: number;
  chosenCount: number;
  fixedNumbers: readonly number[];
  excludedNumbers: readonly number[];
  variableNumbers?: readonly number[];
}): PartitionResult {
  const universeSize = assertStrictInt(params.universeSize, 'universe_size');
  const drawnCount = assertStrictInt(params.drawnCount, 'drawn_count');
  const chosenCount = assertStrictInt(params.chosenCount, 'chosen_count');

  if (universeSize < 1 || universeSize > 1000) {
    throw new LocalCombinationsValidationError(
      'INVALID_UNIVERSE_SIZE',
      400,
      'universe_size deve estar entre 1 e 1000.'
    );
  }
  if (drawnCount < 1 || drawnCount > universeSize) {
    throw new LocalCombinationsValidationError(
      'INVALID_DRAWN_COUNT',
      400,
      'drawn_count deve ser <= universe_size e >= 1.'
    );
  }
  if (chosenCount < 1 || chosenCount > universeSize) {
    throw new LocalCombinationsValidationError(
      'INVALID_CHOSEN_COUNT',
      400,
      'chosen_count deve estar entre 1 e universe_size.'
    );
  }

  if (!Array.isArray(params.fixedNumbers) || !Array.isArray(params.excludedNumbers)) {
    throw new LocalCombinationsValidationError(
      'INVALID_CONSTRAINTS',
      400,
      'fixed_numbers e excluded_numbers devem ser listas de inteiros.'
    );
  }

  for (const n of params.fixedNumbers) assertStrictInt(n, 'fixed_numbers');
  for (const n of params.excludedNumbers) assertStrictInt(n, 'excluded_numbers');

  const fixedSet = new Set(params.fixedNumbers);
  const excludedSet = new Set(params.excludedNumbers);

  if (fixedSet.size !== params.fixedNumbers.length) {
    throw new LocalCombinationsValidationError(
      'DUPLICATE_FIXED_NUMBERS',
      400,
      'fixed_numbers contém dezenas duplicadas.'
    );
  }
  if (excludedSet.size !== params.excludedNumbers.length) {
    throw new LocalCombinationsValidationError(
      'DUPLICATE_EXCLUDED_NUMBERS',
      400,
      'excluded_numbers contém dezenas duplicadas.'
    );
  }

  const fixedList = Array.from(fixedSet).sort((a, b) => a - b);
  const explicitExcludedList = Array.from(excludedSet).sort((a, b) => a - b);

  for (const n of fixedList) {
    if (n < 1 || n > universeSize) {
      throw new LocalCombinationsValidationError(
        'FIXED_OUT_OF_RANGE',
        400,
        `Dezena fixa ${n} fora do universo [1..${universeSize}].`
      );
    }
  }
  for (const n of explicitExcludedList) {
    if (n < 1 || n > universeSize) {
      throw new LocalCombinationsValidationError(
        'EXCLUDED_OUT_OF_RANGE',
        400,
        `Dezena excluída ${n} fora do universo [1..${universeSize}].`
      );
    }
  }

  const overlap = fixedList.filter((n) => excludedSet.has(n));
  if (overlap.length > 0) {
    throw new LocalCombinationsValidationError(
      'FIXED_EXCLUDED_CONFLICT',
      400,
      `Conflito entre números fixos e excluídos: dezenas [${overlap.join(', ')}] não podem ser simultaneamente obrigatórias e excluídas.`
    );
  }

  let effectiveExcluded: number[];
  let effectiveVariable: number[];

  if (params.variableNumbers !== undefined) {
    if (!Array.isArray(params.variableNumbers)) {
      throw new LocalCombinationsValidationError(
        'INVALID_VARIABLE_NUMBERS',
        400,
        'variable_numbers deve ser uma lista de inteiros.'
      );
    }
    for (const n of params.variableNumbers) assertStrictInt(n, 'variable_numbers');
    const varSet = new Set(params.variableNumbers);
    if (varSet.size !== params.variableNumbers.length) {
      throw new LocalCombinationsValidationError(
        'DUPLICATE_VARIABLE_NUMBERS',
        400,
        'variable_numbers contém dezenas duplicadas.'
      );
    }
    const varList = Array.from(varSet).sort((a, b) => a - b);
    for (const n of varList) {
      if (n < 1 || n > universeSize) {
        throw new LocalCombinationsValidationError(
          'VARIABLE_OUT_OF_RANGE',
          400,
          `Dezena livre ${n} fora do universo [1..${universeSize}].`
        );
      }
      if (fixedSet.has(n) || excludedSet.has(n)) {
        throw new LocalCombinationsValidationError(
          'VARIABLE_CONFLICT',
          400,
          `Dezena ${n} em variable_numbers conflita com fixed_numbers ou excluded_numbers.`
        );
      }
    }
    effectiveVariable = varList;
    effectiveExcluded = [];
    for (let x = 1; x <= universeSize; x += 1) {
      if (!fixedSet.has(x) && !varSet.has(x)) effectiveExcluded.push(x);
    }
  } else {
    effectiveExcluded = explicitExcludedList;
    effectiveVariable = [];
    for (let x = 1; x <= universeSize; x += 1) {
      if (!fixedSet.has(x) && !excludedSet.has(x)) effectiveVariable.push(x);
    }
  }

  const f = fixedList.length;
  const v = effectiveVariable.length;
  const e = effectiveExcluded.length;

  if (f > chosenCount) {
    throw new LocalCombinationsValidationError(
      'TOO_MANY_FIXED_NUMBERS',
      400,
      `Quantidade de números fixos (${f}) excede o tamanho da aposta (${chosenCount} dezenas).`
    );
  }
  if (f + v < chosenCount) {
    throw new LocalCombinationsValidationError(
      'INSUFFICIENT_AVAILABLE_NUMBERS',
      400,
      `Dezenas disponíveis insuficientes (${f} fixos + ${v} livres = ${f + v}) para formar aposta de ${chosenCount} dezenas.`
    );
  }

  return {
    fixed_numbers: fixedList,
    excluded_numbers: effectiveExcluded,
    explicit_excluded_numbers: explicitExcludedList,
    variable_numbers: effectiveVariable,
    fixed_count: f,
    excluded_count: e,
    variable_count: v,
    remaining_slots: chosenCount - f,
  };
}

// ============================================================================
// 1. Análise do universo restrito e conjunto de apostas
// ============================================================================

export function analyzeBetSetLocal(params: {
  lotteryCode: string;
  universeSize: number;
  drawnCount: number;
  chosenCount: number;
  bets: readonly (readonly number[])[];
  fixedNumbers?: readonly number[];
  excludedNumbers?: readonly number[];
  simpleBetPriceCents?: number | null;
  priceUpdatedAt?: string | null;
  priceSource?: string | null;
  strictConstraints?: boolean;
}) {
  const {
    lotteryCode,
    universeSize,
    drawnCount,
    chosenCount,
    bets,
    fixedNumbers = [],
    excludedNumbers = [],
    simpleBetPriceCents = null,
    priceUpdatedAt = null,
    priceSource = null,
    strictConstraints = true,
  } = params;

  if (!Array.isArray(bets) || bets.length === 0) {
    throw new LocalCombinationsValidationError(
      'EMPTY_BETS',
      400,
      'Informe ao menos 1 aposta para análise combinatória do conjunto.'
    );
  }
  if (bets.length > MAX_SUBMITTED_ANALYSIS_BETS) {
    throw new LocalCombinationsValidationError(
      'TOO_MANY_BETS',
      400,
      `Limite de ${MAX_SUBMITTED_ANALYSIS_BETS} apostas por requisição de análise detalhada.`
    );
  }

  const part = validateAndPartitionConstraintsLocal({
    universeSize,
    drawnCount,
    chosenCount,
    fixedNumbers,
    excludedNumbers,
  });

  const fixedSet = new Set(part.fixed_numbers);
  const excludedSet = new Set(part.excluded_numbers);

  const normalizedBets: number[][] = [];
  const constraintViolations: Array<{
    bet_index: number;
    missing_fixed: number[];
    used_excluded: number[];
  }> = [];

  for (let idx = 0; idx < bets.length; idx += 1) {
    const rawBet = bets[idx];
    if (!Array.isArray(rawBet) || rawBet.length !== chosenCount) {
      throw new LocalCombinationsValidationError(
        'INVALID_BET_LENGTH',
        400,
        `Aposta #${idx + 1} deve conter exatamente ${chosenCount} dezenas (recebidas: ${Array.isArray(rawBet) ? rawBet.length : 0}).`
      );
    }
    const seenNums = new Set<number>();
    for (const rawN of rawBet) {
      const n = assertStrictInt(rawN, `Aposta #${idx + 1}`);
      if (n < 1 || n > universeSize) {
        throw new LocalCombinationsValidationError(
          'NUMBER_OUT_OF_RANGE',
          400,
          `Dezena ${n} na aposta #${idx + 1} fora do universo [1..${universeSize}].`
        );
      }
      seenNums.add(n);
    }
    if (seenNums.size !== chosenCount) {
      throw new LocalCombinationsValidationError(
        'DUPLICATE_NUMBER_IN_BET',
        400,
        `Aposta #${idx + 1} contém dezenas repetidas.`
      );
    }
    const sorted = Array.from(seenNums).sort((a, b) => a - b);
    const missingFixed = part.fixed_numbers.filter((f) => !seenNums.has(f));
    const usedExcluded = sorted.filter((x) => excludedSet.has(x));

    if (missingFixed.length > 0 || usedExcluded.length > 0) {
      if (strictConstraints) {
        const reasons: string[] = [];
        if (missingFixed.length > 0) {
          reasons.push(`ausência de dezenas fixas obrigatórias ([${missingFixed.join(', ')}])`);
        }
        if (usedExcluded.length > 0) {
          reasons.push(`uso de dezenas excluídas ([${usedExcluded.join(', ')}])`);
        }
        throw new LocalCombinationsValidationError(
          'CONSTRAINT_VIOLATION',
          400,
          `Aposta #${idx + 1} rejeitada por violação de restrições: ${reasons.join('; ')}.`
        );
      }
      constraintViolations.push({
        bet_index: idx + 1,
        missing_fixed: missingFixed,
        used_excluded: usedExcluded,
      });
    }
    normalizedBets.push(sorted);
  }

  const submittedCount = normalizedBets.length;
  const betCounts = new Map<string, { bet: number[]; occurrences: number }>();
  for (const b of normalizedBets) {
    const key = subsetKey(b);
    const existing = betCounts.get(key);
    if (existing) existing.occurrences += 1;
    else betCounts.set(key, { bet: b, occurrences: 1 });
  }

  const distinctEntries = Array.from(betCounts.values());
  const distinctBets = distinctEntries.map((e) => e.bet);
  const distinctCount = distinctBets.length;
  const repeatedCount = submittedCount - distinctCount;

  const duplicateGroups = distinctEntries
    .filter((e) => e.occurrences > 1)
    .map((e) => ({ bet: e.bet, occurrences: e.occurrences }));

  // Interseções par-a-par sobre apostas distintas
  const distinctSets = distinctBets.map((b) => new Set(b));
  const overlapHist = new Map<number, number>();
  let pairCount = 0;
  let minOverlap = distinctCount > 1 ? Infinity : 0;
  let maxOverlap = 0;
  let sumOverlap = 0n;
  const topPairs: Array<{ bet_a: number; bet_b: number; overlap: number }> = [];

  for (let i = 0; i < distinctCount; i += 1) {
    for (let j = i + 1; j < distinctCount; j += 1) {
      let common = 0;
      for (const n of distinctSets[i]) {
        if (distinctSets[j].has(n)) common += 1;
      }
      overlapHist.set(common, (overlapHist.get(common) ?? 0) + 1);
      pairCount += 1;
      sumOverlap += BigInt(common);
      if (common < minOverlap) minOverlap = common;
      if (common > maxOverlap) maxOverlap = common;

      if (topPairs.length < 10 || common > topPairs[topPairs.length - 1].overlap) {
        topPairs.push({ bet_a: i + 1, bet_b: j + 1, overlap: common });
        topPairs.sort((a, b) => b.overlap - a.overlap);
        if (topPairs.length > 10) topPairs.length = 10;
      }
    }
  }

  const avgFrac =
    pairCount > 0 ? reduceFraction(sumOverlap, BigInt(pairCount)) : { num: 0n, den: 1n };
  const avgOverlap = pairCount > 0 ? roundTo(bigintRatioToFloat(avgFrac.num, avgFrac.den), 4) : 0;
  const disjointPairs = overlapHist.get(0) ?? 0;

  const overlapHistogramObj: Record<string, number> = {};
  for (const k of Array.from(overlapHist.keys()).sort((a, b) => a - b)) {
    overlapHistogramObj[String(k)] = overlapHist.get(k) ?? 0;
  }

  // Expansão exata em combinações simples de tamanho drawnCount
  const simplePerBet = chosenCount >= drawnCount ? bigintComb(chosenCount, drawnCount) : 0n;
  const nominalSimpleSubmitted = BigInt(submittedCount) * simplePerBet;
  const nominalSimpleDistinct = BigInt(distinctCount) * simplePerBet;
  const totalSimpleSpace = bigintComb(universeSize, drawnCount);

  let exactSimpleComputed = false;
  let distinctSimpleCount: bigint | null = null;
  let redundantSimpleBetweenBets: bigint | null = null;
  let redundancyRatePct: string | null = null;
  let mainPrizeExact: {
    raw_numerator: string;
    raw_denominator: string;
    exact_numerator: string;
    exact_denominator: string;
    probability: number;
    percentage: string;
    scientific_notation: string;
    odds_one_in: string | null;
  } | null = null;

  if (simplePerBet > 0n && nominalSimpleDistinct <= BigInt(MAX_SIMPLE_EXPANSION_NOMINAL)) {
    exactSimpleComputed = true;
    if (chosenCount === drawnCount) {
      distinctSimpleCount = BigInt(distinctCount);
    } else {
      const union = new Set<string>();
      for (const bet of distinctBets) {
        for (const sub of iterCombinations(bet, drawnCount)) {
          union.add(subsetKey(sub));
        }
      }
      distinctSimpleCount = BigInt(union.size);
    }

    redundantSimpleBetweenBets = nominalSimpleSubmitted - distinctSimpleCount;
    const redFrac =
      nominalSimpleSubmitted > 0n
        ? reduceFraction(redundantSimpleBetweenBets, nominalSimpleSubmitted)
        : { num: 0n, den: 1n };
    redundancyRatePct = formatDecimalPct(redFrac.num, redFrac.den);

    const mainFrac = reduceFraction(distinctSimpleCount, totalSimpleSpace);
    mainPrizeExact = {
      raw_numerator: distinctSimpleCount.toString(),
      raw_denominator: totalSimpleSpace.toString(),
      exact_numerator: mainFrac.num.toString(),
      exact_denominator: mainFrac.den.toString(),
      probability: bigintRatioToFloat(mainFrac.num, mainFrac.den),
      percentage: formatDecimalPct(mainFrac.num, mainFrac.den),
      scientific_notation: formatDecimalSci(mainFrac.num, mainFrac.den, 9),
      odds_one_in: roundedOddsOneIn(mainFrac.num, mainFrac.den),
    };
  }

  // Distribuições descritivas (não preditivas)
  const numCounts = new Array<number>(universeSize + 1).fill(0);
  let sumMin = Infinity;
  let sumMax = -Infinity;
  let sumTotal = 0;
  let evenMin = Infinity;
  let evenMax = -Infinity;
  let evenTotal = 0;

  for (const b of normalizedBets) {
    let s = 0;
    let ev = 0;
    for (const n of b) {
      numCounts[n] += 1;
      s += n;
      if (n % 2 === 0) ev += 1;
    }
    if (s < sumMin) sumMin = s;
    if (s > sumMax) sumMax = s;
    sumTotal += s;
    if (ev < evenMin) evenMin = ev;
    if (ev > evenMax) evenMax = ev;
    evenTotal += ev;
  }

  const numberFrequency: Array<{ number: number; count: number; pct_of_bets: number }> = [];
  const unusedNumbers: number[] = [];
  for (let n = 1; n <= universeSize; n += 1) {
    const count = numCounts[n];
    numberFrequency.push({
      number: n,
      count,
      pct_of_bets: roundTo((count / submittedCount) * 100, 2),
    });
    if (count === 0) unusedNumbers.push(n);
  }

  const unitCostCents =
    simpleBetPriceCents !== null ? simplePerBet * BigInt(simpleBetPriceCents) : null;
  const totalCostCents =
    unitCostCents !== null ? BigInt(submittedCount) * unitCostCents : null;
  const distinctCostCents =
    unitCostCents !== null ? BigInt(distinctCount) * unitCostCents : null;

  void fixedSet;

  return {
    lottery_code: lotteryCode,
    universe_size: universeSize,
    drawn_count: drawnCount,
    chosen_count: chosenCount,
    counts: {
      submitted_bets_count: submittedCount,
      distinct_bets_count: distinctCount,
      repeated_bets_count: repeatedCount,
      duplicate_groups: duplicateGroups,
      constraint_violations: constraintViolations,
      all_bets_respect_constraints: constraintViolations.length === 0,
    },
    intersections: {
      distinct_pair_count: pairCount,
      min_overlap: pairCount > 0 ? minOverlap : 0,
      max_overlap: pairCount > 0 ? maxOverlap : 0,
      avg_overlap: avgOverlap,
      avg_overlap_exact: `${avgFrac.num}/${avgFrac.den}`,
      disjoint_pairs_count: disjointPairs,
      overlap_histogram: overlapHistogramObj,
      top_overlapping_pairs: topPairs,
    },
    redundancy: {
      simple_combinations_per_bet: simplePerBet.toString(),
      nominal_simple_combinations: nominalSimpleSubmitted.toString(),
      exact_simple_expansion_computed: exactSimpleComputed,
      distinct_simple_combinations:
        distinctSimpleCount !== null ? distinctSimpleCount.toString() : null,
      redundant_simple_combinations:
        redundantSimpleBetweenBets !== null ? redundantSimpleBetweenBets.toString() : null,
      redundancy_rate_percentage: redundancyRatePct,
      main_prize_exact: mainPrizeExact,
    },
    distribution: {
      used_numbers_count: universeSize - unusedNumbers.length,
      unused_numbers_count: unusedNumbers.length,
      unused_numbers: unusedNumbers,
      number_frequency: numberFrequency,
      sum_min: sumMin,
      sum_max: sumMax,
      sum_avg: roundTo(sumTotal / submittedCount, 2),
      even_min: evenMin,
      even_max: evenMax,
      even_avg: roundTo(evenTotal / submittedCount, 2),
    },
    costs: {
      simple_bet_price_cents: simpleBetPriceCents,
      unit_bet_cost_cents: unitCostCents !== null ? unitCostCents.toString() : null,
      total_submitted_cost_cents: totalCostCents !== null ? totalCostCents.toString() : null,
      distinct_only_cost_cents: distinctCostCents !== null ? distinctCostCents.toString() : null,
      wasted_on_duplicates_cents:
        totalCostCents !== null && distinctCostCents !== null
          ? (totalCostCents - distinctCostCents).toString()
          : null,
      price_updated_at: priceUpdatedAt,
      price_source: priceSource,
    },
    axiom_notice: NO_PREDICTION_NOTICE,
    execution_source: LOCAL_COMBINATIONS_EXECUTION_SOURCE,
  };
}

export function analyzeConstrainedUniverseLocal(params: {
  lotteryCode: string;
  universeSize: number;
  drawnCount: number;
  chosenCount: number;
  fixedNumbers?: readonly number[];
  excludedNumbers?: readonly number[];
  variableNumbers?: readonly number[];
  desiredGamesCount?: number;
  maxBudgetCents?: number | null;
  simpleBetPriceCents?: number | null;
  priceUpdatedAt?: string | null;
  priceSource?: string | null;
  bets?: readonly (readonly number[])[];
}) {
  const {
    lotteryCode,
    universeSize,
    drawnCount,
    chosenCount,
    fixedNumbers = [],
    excludedNumbers = [],
    variableNumbers,
    desiredGamesCount = 1,
    maxBudgetCents = null,
    simpleBetPriceCents = null,
    priceUpdatedAt = null,
    priceSource = null,
    bets,
  } = params;

  const part = validateAndPartitionConstraintsLocal({
    universeSize,
    drawnCount,
    chosenCount,
    fixedNumbers,
    excludedNumbers,
    variableNumbers,
  });

  const f = part.fixed_count;
  const v = part.variable_count;
  const e = part.excluded_count;
  const r = part.remaining_slots;

  const totalUnrestricted = bigintComb(universeSize, chosenCount);
  const totalSimpleSpace = bigintComb(universeSize, drawnCount);
  const restrictedCombinations = bigintComb(v, r);

  const permutationsKFromM =
    chosenCount >= drawnCount ? bigintPerm(chosenCount, drawnCount) : 0n;
  const internalOrderings = chosenCount <= 25 ? bigintFactorial(chosenCount) : null;
  const eqSimplePerBet =
    chosenCount >= drawnCount ? bigintComb(chosenCount, drawnCount) : 0n;
  const unitCostCents =
    simpleBetPriceCents !== null ? eqSimplePerBet * BigInt(simpleBetPriceCents) : null;

  const shareFrac = reduceFraction(restrictedCombinations, totalUnrestricted);
  const reductionFactor =
    restrictedCombinations > 0n
      ? roundTo(bigintRatioToFloat(totalUnrestricted, restrictedCombinations), 4)
      : 0;

  const desiredClamped = Math.max(1, assertStrictInt(desiredGamesCount, 'desired_games_count'));
  const desiredBig = BigInt(desiredClamped);
  const feasibleDesired =
    desiredBig < restrictedCombinations ? desiredBig : restrictedCombinations;

  let affordableGames: bigint | null;
  let plannedGames: bigint;
  let plannedCostCents: bigint | null;
  let remainingBudgetCents: bigint | null;
  let leftOutByBudget: bigint;

  if (unitCostCents !== null && unitCostCents > 0n && maxBudgetCents !== null) {
    const budgetBig = BigInt(assertStrictInt(maxBudgetCents, 'max_budget_cents'));
    if (budgetBig < 0n) {
      throw new LocalCombinationsValidationError(
        'INVALID_BUDGET',
        400,
        'max_budget_cents não pode ser negativo.'
      );
    }
    affordableGames = budgetBig / unitCostCents;
    plannedGames = feasibleDesired < affordableGames ? feasibleDesired : affordableGames;
    plannedCostCents = plannedGames * unitCostCents;
    remainingBudgetCents = budgetBig - plannedCostCents;
    leftOutByBudget = feasibleDesired > plannedGames ? feasibleDesired - plannedGames : 0n;
  } else {
    affordableGames = unitCostCents === null ? feasibleDesired : null;
    plannedGames = feasibleDesired;
    plannedCostCents = unitCostCents !== null ? plannedGames * unitCostCents : null;
    remainingBudgetCents = null;
    leftOutByBudget = 0n;
  }

  const leftOutFromRestricted =
    restrictedCombinations > plannedGames ? restrictedCombinations - plannedGames : 0n;
  const fullClosureCostCents =
    unitCostCents !== null ? restrictedCombinations * unitCostCents : null;

  const plannedVsRestrictedFrac =
    restrictedCombinations > 0n
      ? reduceFraction(plannedGames, restrictedCombinations)
      : { num: 0n, den: 1n };
  const plannedSimpleEquiv = plannedGames * eqSimplePerBet;
  const clampedSimpleEquiv =
    plannedSimpleEquiv < totalSimpleSpace ? plannedSimpleEquiv : totalSimpleSpace;
  const plannedVsSimpleFrac = reduceFraction(clampedSimpleEquiv, totalSimpleSpace);

  const betSetAnalysis =
    bets && bets.length > 0
      ? analyzeBetSetLocal({
          lotteryCode,
          universeSize,
          drawnCount,
          chosenCount,
          bets,
          fixedNumbers: part.fixed_numbers,
          excludedNumbers: part.excluded_numbers,
          simpleBetPriceCents,
          priceUpdatedAt,
          priceSource,
          strictConstraints: true,
        })
      : null;

  return {
    lottery_code: lotteryCode,
    universe_size: universeSize,
    drawn_count: drawnCount,
    chosen_count: chosenCount,
    partition: part,
    combinatorics: {
      total_unrestricted_combinations: totalUnrestricted.toString(),
      total_simple_space_combinations: totalSimpleSpace.toString(),
      restricted_combinations: restrictedCombinations.toString(),
      restricted_share_exact_numerator: shareFrac.num.toString(),
      restricted_share_exact_denominator: shareFrac.den.toString(),
      restricted_share_percentage: formatDecimalPct(shareFrac.num, shareFrac.den),
      reduction_factor: reductionFactor,
      equivalent_simple_bets_per_game: eqSimplePerBet.toString(),
      permutations_k_from_m: permutationsKFromM.toString(),
      internal_bet_permutations_m_factorial:
        internalOrderings !== null ? internalOrderings.toString() : null,
      permutations_applicability_note:
        'Em loterias numéricas sem ordem de extração (como Mega-Sena e Lotofácil), ' +
        'a contagem de apostas distintas usa combinações C(m, k) — a ordem não gera novos bilhetes. ' +
        'Permutações/arranjos P(m, k) aplicam-se apenas a eventos posicionais ou ordenados.',
      formula: '|Ω_restrito| = C(N − |E| − |F|, m − |F|) = C(|V|, m − |F|)',
      substituted_formula: `C(${universeSize} − ${e} − ${f}, ${chosenCount} − ${f}) = C(${v}, ${r}) = ${restrictedCombinations}`,
    },
    budget_and_costs: {
      simple_bet_price_cents: simpleBetPriceCents,
      unit_bet_cost_cents: unitCostCents !== null ? unitCostCents.toString() : null,
      price_updated_at: priceUpdatedAt,
      price_source: priceSource,
      desired_games_count: desiredClamped,
      feasible_desired_games: feasibleDesired.toString(),
      max_budget_cents: maxBudgetCents !== null ? String(maxBudgetCents) : null,
      affordable_games_count: affordableGames !== null ? affordableGames.toString() : null,
      planned_games_count: plannedGames.toString(),
      planned_total_cost_cents: plannedCostCents !== null ? plannedCostCents.toString() : null,
      remaining_budget_cents:
        remainingBudgetCents !== null ? remainingBudgetCents.toString() : null,
      left_out_by_budget: leftOutByBudget.toString(),
      left_out_from_restricted_space: leftOutFromRestricted.toString(),
      full_restricted_closure_cost_cents:
        fullClosureCostCents !== null ? fullClosureCostCents.toString() : null,
      planned_vs_restricted_fraction: `${plannedVsRestrictedFrac.num} / ${plannedVsRestrictedFrac.den}`,
      planned_vs_restricted_percentage: formatDecimalPct(
        plannedVsRestrictedFrac.num,
        plannedVsRestrictedFrac.den
      ),
      planned_nominal_simple_combinations: plannedSimpleEquiv.toString(),
      upper_bound_simple_space_fraction: `${plannedVsSimpleFrac.num} / ${plannedVsSimpleFrac.den}`,
    },
    bet_set_analysis: betSetAnalysis,
    axiom_notice: NO_PREDICTION_NOTICE,
    execution_source: LOCAL_COMBINATIONS_EXECUTION_SOURCE,
  };
}

// ============================================================================
// 2. Cobertura exata de t-subconjuntos (paridade com coverage.py)
// ============================================================================

export function analyzeSubsetCoverageLocal(params: {
  lotteryCode: string;
  universeSize: number;
  drawnCount: number;
  chosenCount: number;
  bets: readonly (readonly number[])[];
  targetSubsetSize: number;
  poolNumbers?: readonly number[];
  fixedNumbers?: readonly number[];
  excludedNumbers?: readonly number[];
}) {
  const {
    lotteryCode,
    universeSize,
    drawnCount,
    chosenCount,
    bets,
    poolNumbers,
    fixedNumbers = [],
    excludedNumbers = [],
  } = params;

  if (!Array.isArray(bets) || bets.length === 0) {
    throw new LocalCombinationsValidationError(
      'EMPTY_BETS',
      400,
      'Informe ao menos 1 aposta para estudar a cobertura.'
    );
  }
  if (bets.length > MAX_SUBMITTED_ANALYSIS_BETS) {
    throw new LocalCombinationsValidationError(
      'TOO_MANY_BETS',
      400,
      `Limite de ${MAX_SUBMITTED_ANALYSIS_BETS} apostas por estudo de cobertura.`
    );
  }

  const targetT = assertStrictInt(params.targetSubsetSize, 'target_subset_size');
  const maxT = Math.min(chosenCount, drawnCount);
  if (targetT < 1 || targetT > maxT) {
    throw new LocalCombinationsValidationError(
      'INVALID_TARGET_SUBSET_SIZE',
      400,
      `target_subset_size=${targetT} deve estar entre 1 e min(chosen_count, drawn_count)=${maxT}.`
    );
  }

  const part = validateAndPartitionConstraintsLocal({
    universeSize,
    drawnCount,
    chosenCount,
    fixedNumbers,
    excludedNumbers,
  });

  const fixedSet = new Set(part.fixed_numbers);
  const excludedSet = new Set(part.excluded_numbers);

  let pool: number[];
  if (poolNumbers !== undefined) {
    if (!Array.isArray(poolNumbers)) {
      throw new LocalCombinationsValidationError(
        'INVALID_POOL',
        400,
        'pool_numbers deve ser uma lista de inteiros.'
      );
    }
    const poolSetCheck = new Set<number>();
    for (const rawN of poolNumbers) {
      const n = assertStrictInt(rawN, 'pool_numbers');
      if (n < 1 || n > universeSize) {
        throw new LocalCombinationsValidationError(
          'POOL_OUT_OF_RANGE',
          400,
          `Dezena ${n} em pool_numbers fora do universo [1..${universeSize}].`
        );
      }
      poolSetCheck.add(n);
    }
    if (poolSetCheck.size !== poolNumbers.length) {
      throw new LocalCombinationsValidationError(
        'DUPLICATE_POOL_NUMBERS',
        400,
        'pool_numbers contém dezenas duplicadas.'
      );
    }
    pool = Array.from(poolSetCheck).sort((a, b) => a - b);
    const excludedInPool = pool.filter((n) => excludedSet.has(n));
    if (excludedInPool.length > 0) {
      throw new LocalCombinationsValidationError(
        'POOL_CONTAINS_EXCLUDED',
        400,
        `pool_numbers contém dezenas excluídas ([${excludedInPool.join(', ')}]). O pool ativo deve ser compatível com U \\ E.`
      );
    }
    const missingFixedInPool = part.fixed_numbers.filter((f) => !poolSetCheck.has(f));
    if (missingFixedInPool.length > 0) {
      throw new LocalCombinationsValidationError(
        'POOL_MISSING_FIXED',
        400,
        `pool_numbers deve conter todas as dezenas fixas obrigatórias (ausentes: [${missingFixedInPool.join(', ')}]).`
      );
    }
  } else {
    pool = [];
    for (let x = 1; x <= universeSize; x += 1) {
      if (!excludedSet.has(x)) pool.push(x);
    }
  }

  const poolSet = new Set(pool);
  if (pool.length < targetT) {
    throw new LocalCombinationsValidationError(
      'POOL_TOO_SMALL',
      400,
      `O pool selecionado (${pool.length} dezenas) é menor que target_subset_size=${targetT}.`
    );
  }

  const normalizedBets: number[][] = [];
  const distinctBetKeys = new Set<string>();
  for (let idx = 0; idx < bets.length; idx += 1) {
    const rawBet = bets[idx];
    if (!Array.isArray(rawBet) || rawBet.length !== chosenCount) {
      throw new LocalCombinationsValidationError(
        'INVALID_BET_LENGTH',
        400,
        `Aposta #${idx + 1} deve ter exatamente ${chosenCount} dezenas (recebidas: ${Array.isArray(rawBet) ? rawBet.length : 0}).`
      );
    }
    const seenNums = new Set<number>();
    for (const rawN of rawBet) {
      const n = assertStrictInt(rawN, `Aposta #${idx + 1}`);
      if (n < 1 || n > universeSize) {
        throw new LocalCombinationsValidationError(
          'NUMBER_OUT_OF_RANGE',
          400,
          `Dezena ${n} na aposta #${idx + 1} fora do universo [1..${universeSize}].`
        );
      }
      seenNums.add(n);
    }
    if (seenNums.size !== chosenCount) {
      throw new LocalCombinationsValidationError(
        'DUPLICATE_NUMBER_IN_BET',
        400,
        `Aposta #${idx + 1} possui dezenas repetidas.`
      );
    }
    const sorted = Array.from(seenNums).sort((a, b) => a - b);
    const usedExcluded = sorted.filter((x) => excludedSet.has(x));
    if (usedExcluded.length > 0) {
      throw new LocalCombinationsValidationError(
        'BET_USES_EXCLUDED',
        400,
        `Aposta #${idx + 1} contém dezenas excluídas ([${usedExcluded.join(', ')}]) e é incompatível com o estudo de cobertura.`
      );
    }
    const missingFixed = part.fixed_numbers.filter((f) => !seenNums.has(f));
    if (missingFixed.length > 0) {
      throw new LocalCombinationsValidationError(
        'BET_MISSING_FIXED',
        400,
        `Aposta #${idx + 1} não contém as dezenas fixas obrigatórias ([${missingFixed.join(', ')}]).`
      );
    }
    const outsidePool = sorted.filter((x) => !poolSet.has(x));
    if (outsidePool.length > 0) {
      throw new LocalCombinationsValidationError(
        'BET_OUTSIDE_POOL',
        400,
        `Aposta #${idx + 1} contém dezenas fora do pool ativo P ([${outsidePool.join(', ')}]).`
      );
    }
    normalizedBets.push(sorted);
    distinctBetKeys.add(subsetKey(sorted));
  }
  void fixedSet;

  const totalPoolSubsets = bigintComb(pool.length, targetT);
  const totalUniverseSubsets = bigintComb(universeSize, targetT);
  const subsetsPerBet = bigintComb(chosenCount, targetT);
  const nominalAppearances = BigInt(normalizedBets.length) * subsetsPerBet;

  if (BigInt(distinctBetKeys.size) * subsetsPerBet > BigInt(MAX_BET_EXPANSION_OPS)) {
    throw new LocalCombinationsValidationError(
      'COVERAGE_EXPANSION_LIMIT',
      422,
      `Expansão combinatória (${distinctBetKeys.size} apostas x C(${chosenCount},${targetT}) = ${BigInt(distinctBetKeys.size) * subsetsPerBet}) excede o limite de processamento exato (${MAX_BET_EXPANSION_OPS}). Reduza a quantidade de apostas ou o tamanho de t.`
    );
  }

  const subsetHits = new Map<string, { subset: number[]; occurrences: number }>();
  let totalHitSum = 0n;
  for (const bet of normalizedBets) {
    for (const sub of iterCombinations(bet, targetT)) {
      const key = subsetKey(sub);
      const existing = subsetHits.get(key);
      if (existing) existing.occurrences += 1;
      else subsetHits.set(key, { subset: sub, occurrences: 1 });
      totalHitSum += 1n;
    }
  }

  const coveredCount = BigInt(subsetHits.size);
  const uncoveredCount = totalPoolSubsets - coveredCount;
  const repeatedAppearances = totalHitSum - coveredCount;

  const covFrac = reduceFraction(coveredCount, totalPoolSubsets);
  const covPct = roundTo(bigintRatioToFloat(covFrac.num, covFrac.den) * 100, 6);
  const univFrac = reduceFraction(coveredCount, totalUniverseSubsets);
  const univPct = roundTo(bigintRatioToFloat(univFrac.num, univFrac.den) * 100, 6);

  const multHist = new Map<string, number>();
  for (const entry of subsetHits.values()) {
    const k = String(entry.occurrences);
    multHist.set(k, (multHist.get(k) ?? 0) + 1);
  }
  if (uncoveredCount > 0n) {
    multHist.set('0', Number(uncoveredCount));
  }
  const sortedMultHist: Record<string, number> = {};
  for (const k of Array.from(multHist.keys()).sort((a, b) => Number(a) - Number(b))) {
    sortedMultHist[k] = multHist.get(k) ?? 0;
  }

  const coveredSample = Array.from(subsetHits.values())
    .sort((a, b) => {
      if (b.occurrences !== a.occurrences) return b.occurrences - a.occurrences;
      for (let i = 0; i < a.subset.length; i += 1) {
        if (a.subset[i] !== b.subset[i]) return a.subset[i] - b.subset[i];
      }
      return 0;
    })
    .slice(0, 30);

  const uncoveredSample: number[][] = [];
  let enumerationMode: 'exhaustive' | 'sampled_missing';

  if (uncoveredCount === 0n) {
    enumerationMode = 'exhaustive';
  } else if (totalPoolSubsets <= BigInt(MAX_EXHAUSTIVE_POOL_ENUM)) {
    enumerationMode = 'exhaustive';
    for (const sub of iterCombinations(pool, targetT)) {
      if (!subsetHits.has(subsetKey(sub))) {
        uncoveredSample.push(sub);
        if (uncoveredSample.length >= 40) break;
      }
    }
  } else {
    enumerationMode = 'sampled_missing';
    const rng = new SeededRng(1337);
    const seenSample = new Set<string>();
    let attempts = 0;
    while (uncoveredSample.length < 30 && attempts < 4000) {
      attempts += 1;
      const cand = rng.sampleWithoutReplacement(pool, targetT).sort((a, b) => a - b);
      const key = subsetKey(cand);
      if (!subsetHits.has(key) && !seenSample.has(key)) {
        seenSample.add(key);
        uncoveredSample.push(cand);
      }
    }
  }

  return {
    lottery_code: lotteryCode,
    universe_size: universeSize,
    drawn_count: drawnCount,
    chosen_count: chosenCount,
    target_subset_size: targetT,
    fixed_numbers: part.fixed_numbers,
    excluded_numbers: part.excluded_numbers,
    pool_size: pool.length,
    pool_numbers: pool,
    submitted_bets_count: normalizedBets.length,
    distinct_bets_count: distinctBetKeys.size,
    coverage: {
      total_pool_subsets: totalPoolSubsets.toString(),
      total_universe_subsets: totalUniverseSubsets.toString(),
      covered_subsets_count: coveredCount.toString(),
      uncovered_subsets_count: uncoveredCount.toString(),
      coverage_fraction: `${covFrac.num} / ${covFrac.den}`,
      coverage_exact_numerator: covFrac.num.toString(),
      coverage_exact_denominator: covFrac.den.toString(),
      coverage_percentage: covPct,
      universe_coverage_percentage: univPct,
      is_full_coverage_proven: uncoveredCount === 0n,
      enumeration_mode: enumerationMode,
    },
    redundancy: {
      subsets_per_bet: subsetsPerBet.toString(),
      nominal_subset_appearances: nominalAppearances.toString(),
      repeated_subset_appearances: repeatedAppearances.toString(),
      multiplicity_histogram: sortedMultHist,
    },
    covered_sample: coveredSample,
    uncovered_sample: uncoveredSample,
    coverage_vs_guarantee_notice: COVERAGE_VS_GUARANTEE_NOTICE,
    execution_source: LOCAL_COMBINATIONS_EXECUTION_SOURCE,
  };
}

// ============================================================================
// 3. Gerador controlado sem duplicatas (paridade com generator.py)
// ============================================================================

function validateComposition(
  bet: readonly number[],
  filters: {
    minEven?: number;
    maxEven?: number;
    minSum?: number;
    maxSum?: number;
    maxConsecutive?: number;
  }
): boolean {
  if (filters.minEven !== undefined || filters.maxEven !== undefined) {
    let evens = 0;
    for (const n of bet) {
      if (n % 2 === 0) evens += 1;
    }
    if (filters.minEven !== undefined && evens < filters.minEven) return false;
    if (filters.maxEven !== undefined && evens > filters.maxEven) return false;
  }
  if (filters.minSum !== undefined || filters.maxSum !== undefined) {
    let total = 0;
    for (const n of bet) total += n;
    if (filters.minSum !== undefined && total < filters.minSum) return false;
    if (filters.maxSum !== undefined && total > filters.maxSum) return false;
  }
  if (filters.maxConsecutive !== undefined) {
    let streak = 1;
    let best = 1;
    for (let i = 1; i < bet.length; i += 1) {
      if (bet[i] === bet[i - 1] + 1) {
        streak += 1;
        if (streak > best) best = streak;
      } else {
        streak = 1;
      }
    }
    if (best > filters.maxConsecutive) return false;
  }
  return true;
}

export function generateControlledBetsLocal(params: {
  lotteryCode: string;
  universeSize: number;
  drawnCount: number;
  chosenCount: number;
  fixedNumbers?: readonly number[];
  excludedNumbers?: readonly number[];
  variableNumbers?: readonly number[];
  desiredGamesCount?: number;
  method?: GenerationMethod;
  coverageTargetT?: number;
  seed?: number;
  maxBudgetCents?: number | null;
  simpleBetPriceCents?: number | null;
  priceUpdatedAt?: string | null;
  priceSource?: string | null;
  minEven?: number;
  maxEven?: number;
  minSum?: number;
  maxSum?: number;
  maxConsecutive?: number;
}) {
  const {
    lotteryCode,
    universeSize,
    drawnCount,
    chosenCount,
    fixedNumbers = [],
    excludedNumbers = [],
    variableNumbers,
    desiredGamesCount = 10,
    method = 'uniform_sampling',
    coverageTargetT,
    seed,
    maxBudgetCents = null,
    simpleBetPriceCents = null,
    priceUpdatedAt = null,
    priceSource = null,
    minEven,
    maxEven,
    minSum,
    maxSum,
    maxConsecutive,
  } = params;

  const part = validateAndPartitionConstraintsLocal({
    universeSize,
    drawnCount,
    chosenCount,
    fixedNumbers,
    excludedNumbers,
    variableNumbers,
  });

  const desired = assertStrictInt(desiredGamesCount, 'desired_games_count');
  if (desired < 1 || desired > MAX_GENERATED_GAMES) {
    throw new LocalCombinationsValidationError(
      'INVALID_DESIRED_GAMES',
      400,
      `desired_games_count deve estar entre 1 e ${MAX_GENERATED_GAMES}.`
    );
  }

  const fixed = part.fixed_numbers;
  const variable = part.variable_numbers;
  const pool = [...fixed, ...variable].sort((a, b) => a - b);
  const r = part.remaining_slots;
  const restrictedSpace = bigintComb(variable.length, r);

  const eqSimplePerBet =
    chosenCount >= drawnCount ? bigintComb(chosenCount, drawnCount) : 0n;
  const unitCostCents =
    simpleBetPriceCents !== null ? eqSimplePerBet * BigInt(simpleBetPriceCents) : null;

  let affordableLimit: bigint | null = null;
  let effectiveTargetBig: bigint;
  if (maxBudgetCents !== null && unitCostCents !== null && unitCostCents > 0n) {
    const budgetBig = BigInt(assertStrictInt(maxBudgetCents, 'max_budget_cents'));
    if (budgetBig < 0n) {
      throw new LocalCombinationsValidationError(
        'INVALID_BUDGET',
        400,
        'max_budget_cents não pode ser negativo.'
      );
    }
    affordableLimit = budgetBig / unitCostCents;
    effectiveTargetBig = BigInt(desired);
    if (affordableLimit < effectiveTargetBig) effectiveTargetBig = affordableLimit;
    if (restrictedSpace < effectiveTargetBig) effectiveTargetBig = restrictedSpace;
  } else {
    effectiveTargetBig = BigInt(desired) < restrictedSpace ? BigInt(desired) : restrictedSpace;
  }

  if (maxBudgetCents !== null && unitCostCents !== null && effectiveTargetBig === 0n) {
    throw new LocalCombinationsValidationError(
      'INSUFFICIENT_BUDGET',
      400,
      `Orçamento informado (${maxBudgetCents} centavos) é insuficiente para 1 aposta (custo unitário: ${unitCostCents} centavos).`
    );
  }

  const effectiveTarget = Number(effectiveTargetBig);
  const tTarget = coverageTargetT ?? Math.min(3, drawnCount, chosenCount);
  const maxT = Math.min(chosenCount, drawnCount);
  if (!Number.isInteger(tTarget) || tTarget < 1 || tTarget > maxT) {
    throw new LocalCombinationsValidationError(
      'INVALID_COVERAGE_TARGET',
      400,
      `coverage_target_t=${tTarget} fora dos limites [1..${maxT}].`
    );
  }

  const effectiveSeed = seed !== undefined ? assertStrictInt(seed, 'seed') : 202603;
  const rng = new SeededRng(effectiveSeed);
  const filters = { minEven, maxEven, minSum, maxSum, maxConsecutive };
  const hasFilters =
    minEven !== undefined ||
    maxEven !== undefined ||
    minSum !== undefined ||
    maxSum !== undefined ||
    maxConsecutive !== undefined;

  let generated: number[][] = [];
  const seen = new Set<string>();
  let rejectedByFilters = 0;
  let isExactExhaustive = false;
  let totalFilteredSpace: bigint | null = null;

  if (method === 'exhaustive') {
    if (restrictedSpace > BigInt(MAX_EXHAUSTIVE_SPACE)) {
      throw new LocalCombinationsValidationError(
        'EXHAUSTIVE_SPACE_EXCEEDED',
        400,
        `Enumeração exaustiva bloqueada: espaço restrito C(${variable.length}, ${r}) = ${restrictedSpace} excede o limite seguro (${MAX_EXHAUSTIVE_SPACE}). Adicione números fixos/excluídos ou escolha outro método.`
      );
    }
    const allValid: number[][] = [];
    for (const tail of iterCombinations(variable, r)) {
      const cand = [...fixed, ...tail].sort((a, b) => a - b);
      if (validateComposition(cand, filters)) {
        allValid.push(cand);
      } else {
        rejectedByFilters += 1;
      }
    }
    totalFilteredSpace = BigInt(allValid.length);
    generated = allValid.slice(0, effectiveTarget);
    isExactExhaustive = BigInt(generated.length) === totalFilteredSpace;
  } else if (method === 'uniform_sampling') {
    if (!hasFilters) {
      const sampledIndices: bigint[] = [];
      if (restrictedSpace <= 50_000n) {
        const spaceNum = Number(restrictedSpace);
        const indices = Array.from({ length: spaceNum }, (_, i) => i);
        for (const idx of rng.sampleWithoutReplacement(indices, effectiveTarget)) {
          sampledIndices.push(BigInt(idx));
        }
      } else {
        const idxSet = new Set<bigint>();
        while (idxSet.size < effectiveTarget) {
          idxSet.add(rng.randBigInt(restrictedSpace));
        }
        sampledIndices.push(...Array.from(idxSet).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
      }
      generated = sampledIndices.map((idx) =>
        [...fixed, ...unrankCombinationBigInt(variable, r, idx)].sort((a, b) => a - b)
      );
    } else {
      let attempts = 0;
      const maxAttempts = Math.max(6000, effectiveTarget * 250);
      while (generated.length < effectiveTarget && attempts < maxAttempts) {
        attempts += 1;
        const tail = rng.sampleWithoutReplacement(variable, r);
        const cand = [...fixed, ...tail].sort((a, b) => a - b);
        const key = subsetKey(cand);
        if (seen.has(key)) continue;
        if (validateComposition(cand, filters)) {
          seen.add(key);
          generated.push(cand);
        } else {
          rejectedByFilters += 1;
        }
      }
    }
  } else if (method === 'coverage_heuristic' || method === 'combinatorial_search') {
    const coveredT = new Set<string>();
    const numFreq = new Array<number>(universeSize + 1).fill(0);
    const canScoreTExact = bigintComb(chosenCount, tTarget) <= 4_000n;
    const candidatePoolSize = method === 'coverage_heuristic' ? 80 : 140;

    for (let step = 0; step < effectiveTarget; step += 1) {
      let bestCand: number[] | null = null;
      let bestNewCov = -1;
      let bestFreqPenalty = -Infinity;

      const localCandidates: number[][] = [];
      let attempts = 0;
      while (localCandidates.length < candidatePoolSize && attempts < candidatePoolSize * 20) {
        attempts += 1;
        let cand: number[];
        if (r === 0) {
          cand = [...fixed];
        } else {
          const avail = [...variable];
          const availW = avail.map((x) => 1 / (1 + numFreq[x]));
          const tail: number[] = [];
          for (let slot = 0; slot < r; slot += 1) {
            const pickIdx = rng.weightedPick(avail, availW);
            tail.push(avail[pickIdx]);
            avail.splice(pickIdx, 1);
            availW.splice(pickIdx, 1);
          }
          cand = [...fixed, ...tail].sort((a, b) => a - b);
        }
        const key = subsetKey(cand);
        if (seen.has(key)) continue;
        if (validateComposition(cand, filters)) {
          localCandidates.push(cand);
        } else {
          rejectedByFilters += 1;
        }
        if (r === 0) break;
      }

      if (localCandidates.length === 0 && restrictedSpace <= 5_000n) {
        for (const tail of iterCombinations(variable, r)) {
          const cand = [...fixed, ...tail].sort((a, b) => a - b);
          if (!seen.has(subsetKey(cand)) && validateComposition(cand, filters)) {
            localCandidates.push(cand);
            if (localCandidates.length >= 20) break;
          }
        }
      }

      for (const cand of localCandidates) {
        let newCov = 0;
        if (canScoreTExact) {
          for (const sub of iterCombinations(cand, tTarget)) {
            if (!coveredT.has(subsetKey(sub))) newCov += 1;
          }
        } else {
          for (const n of cand) {
            if (numFreq[n] === 0) newCov += 1;
          }
        }
        let freqSum = 0;
        for (const n of cand) freqSum += numFreq[n];
        const freqPenalty = -freqSum;
        if (newCov > bestNewCov || (newCov === bestNewCov && freqPenalty > bestFreqPenalty)) {
          bestNewCov = newCov;
          bestFreqPenalty = freqPenalty;
          bestCand = cand;
        }
      }

      if (!bestCand) break;
      seen.add(subsetKey(bestCand));
      generated.push(bestCand);
      for (const n of bestCand) numFreq[n] += 1;
      if (canScoreTExact) {
        for (const sub of iterCombinations(bestCand, tTarget)) {
          coveredT.add(subsetKey(sub));
        }
      }
    }

    // Refinamento local 1-opt no modo combinatorial_search
    if (
      method === 'combinatorial_search' &&
      generated.length >= 2 &&
      canScoreTExact &&
      r >= 1
    ) {
      const rounds = Math.min(25, generated.length * 2);
      for (let round = 0; round < rounds; round += 1) {
        let worstIdx = -1;
        let worstUnique = Infinity;
        for (let i = 0; i < generated.length; i += 1) {
          const othersCov = new Set<string>();
          for (let j = 0; j < generated.length; j += 1) {
            if (i === j) continue;
            for (const sub of iterCombinations(generated[j], tTarget)) {
              othersCov.add(subsetKey(sub));
            }
          }
          let uniqueI = 0;
          for (const sub of iterCombinations(generated[i], tTarget)) {
            if (!othersCov.has(subsetKey(sub))) uniqueI += 1;
          }
          if (uniqueI < worstUnique) {
            worstUnique = uniqueI;
            worstIdx = i;
          }
        }
        if (worstIdx < 0) break;

        const othersCov = new Set<string>();
        for (let j = 0; j < generated.length; j += 1) {
          if (j === worstIdx) continue;
          for (const sub of iterCombinations(generated[j], tTarget)) {
            othersCov.add(subsetKey(sub));
          }
        }

        let bestRep = generated[worstIdx];
        let bestRepUnique = worstUnique;
        for (let t = 0; t < 60; t += 1) {
          const cand = [...fixed, ...rng.sampleWithoutReplacement(variable, r)].sort(
            (a, b) => a - b
          );
          if (seen.has(subsetKey(cand))) continue;
          if (!validateComposition(cand, filters)) continue;
          let uCand = 0;
          for (const sub of iterCombinations(cand, tTarget)) {
            if (!othersCov.has(subsetKey(sub))) uCand += 1;
          }
          if (uCand > bestRepUnique) {
            bestRepUnique = uCand;
            bestRep = cand;
          }
        }

        const prevKey = subsetKey(generated[worstIdx]);
        const nextKey = subsetKey(bestRep);
        if (nextKey !== prevKey) {
          seen.delete(prevKey);
          seen.add(nextKey);
          generated[worstIdx] = bestRep;
        }
      }
    }
  } else {
    throw new LocalCombinationsValidationError(
      'UNKNOWN_GENERATION_METHOD',
      400,
      `Método de geração desconhecido: '${String(method)}'. Valores aceitos: exhaustive, uniform_sampling, coverage_heuristic, combinatorial_search.`
    );
  }

  if (generated.length === 0) {
    throw new LocalCombinationsValidationError(
      'NO_VALID_COMBINATIONS',
      400,
      'Nenhuma combinação satisfez simultaneamente os filtros de composição, fixos/excluídos e orçamento.'
    );
  }

  const coverageReport = analyzeSubsetCoverageLocal({
    lotteryCode,
    universeSize,
    drawnCount,
    chosenCount,
    bets: generated,
    targetSubsetSize: tTarget,
    poolNumbers: pool,
  });

  const betSetAnalysis = analyzeBetSetLocal({
    lotteryCode,
    universeSize,
    drawnCount,
    chosenCount,
    bets: generated,
    fixedNumbers: part.fixed_numbers,
    excludedNumbers: part.excluded_numbers,
    simpleBetPriceCents,
    priceUpdatedAt,
    priceSource,
    strictConstraints: true,
  });

  const isFullCov = coverageReport.coverage.is_full_coverage_proven;
  let nature: string;
  let label: string;
  let isExactSolution: boolean;

  if (method === 'exhaustive') {
    nature = isExactExhaustive ? 'exact_enumeration' : 'exact_partial_enumeration';
    label = isExactExhaustive
      ? 'Enumeração Exaustiva Completa (espaço restrito integral)'
      : 'Enumeração Exaustiva Parcial (limitada por orçamento ou quantidade solicitada)';
    isExactSolution = isExactExhaustive;
  } else if (method === 'uniform_sampling') {
    nature = 'stochastic_uniform_without_replacement';
    label = 'Amostragem Uniforme Sem Reposição (não exaustiva)';
    isExactSolution = false;
  } else if (method === 'coverage_heuristic') {
    nature = 'heuristic';
    label = 'Heurística Gulosa de Cobertura (não garante conjunto mínimo ótimo)';
    isExactSolution = false;
  } else {
    nature = 'heuristic_search';
    label =
      'Busca Combinatória Otimizada com Refinamento Local (heurística — sem prova de otimalidade global)';
    isExactSolution = false;
  }

  const totalCostCents =
    unitCostCents !== null ? BigInt(generated.length) * unitCostCents : null;
  const remainingBudgetCents =
    maxBudgetCents !== null && totalCostCents !== null
      ? BigInt(maxBudgetCents) - totalCostCents
      : null;
  const leftOutFromRestricted =
    restrictedSpace > BigInt(generated.length)
      ? restrictedSpace - BigInt(generated.length)
      : 0n;
  const leftOutFromDesired = desired > generated.length ? BigInt(desired - generated.length) : 0n;

  return {
    lottery_code: lotteryCode,
    universe_size: universeSize,
    drawn_count: drawnCount,
    chosen_count: chosenCount,
    partition: part,
    method,
    seed: method !== 'exhaustive' ? effectiveSeed : null,
    method_classification: {
      method_nature: nature,
      label,
      is_exact_solution: isExactSolution,
      is_proven_optimal_covering: false,
      is_full_t_coverage_proven: isFullCov,
      disclaimer: isExactSolution
        ? 'Enumeração combinatória exata do espaço filtrado.'
        : 'Solução heurística ou amostral: não constitui cobertura mínima ótima comprovada e não prevê sorteios.',
    },
    generation_summary: {
      desired_games_count: desired,
      generated_count: generated.length,
      duplicates_count: 0,
      rejected_by_composition_filters: rejectedByFilters,
      restricted_space_combinations: restrictedSpace.toString(),
      total_filtered_space: totalFilteredSpace !== null ? totalFilteredSpace.toString() : null,
      left_out_from_desired: leftOutFromDesired.toString(),
      left_out_from_restricted_space: leftOutFromRestricted.toString(),
    },
    budget_summary: {
      simple_bet_price_cents: simpleBetPriceCents,
      unit_bet_cost_cents: unitCostCents !== null ? unitCostCents.toString() : null,
      max_budget_cents: maxBudgetCents !== null ? String(maxBudgetCents) : null,
      affordable_games_limit: affordableLimit !== null ? affordableLimit.toString() : null,
      total_cost_cents: totalCostCents !== null ? totalCostCents.toString() : null,
      remaining_budget_cents:
        remainingBudgetCents !== null ? remainingBudgetCents.toString() : null,
      price_updated_at: priceUpdatedAt,
      price_source: priceSource,
    },
    coverage_summary: coverageReport,
    generated_bets: generated,
    bet_set_analysis: betSetAnalysis,
    execution_source: LOCAL_COMBINATIONS_EXECUTION_SOURCE,
  };
}

// ============================================================================
// 4. Comparador de até 5 estratégias combinatórias (paridade com compare_strategies)
// ============================================================================

export interface CompareStrategyInput {
  name: string;
  chosenCount: number;
  fixedNumbers?: readonly number[];
  excludedNumbers?: readonly number[];
  desiredGamesCount?: number;
  method?: GenerationMethod;
  coverageTargetT?: number;
  seed?: number;
  maxBudgetCents?: number | null;
  bets?: readonly (readonly number[])[];
}

export function compareStrategiesLocal(params: {
  lotteryCode: string;
  universeSize: number;
  drawnCount: number;
  minNumbersToChoose: number;
  maxNumbersToChoose: number;
  prizeTiers: readonly PrizeTierConfigItem[];
  simpleBetPriceCents: number | null;
  priceUpdatedAt: string | null;
  priceSource: string | null;
  strategies: readonly CompareStrategyInput[];
}) {
  const {
    lotteryCode,
    universeSize,
    drawnCount,
    minNumbersToChoose,
    maxNumbersToChoose,
    prizeTiers,
    simpleBetPriceCents,
    priceUpdatedAt,
    priceSource,
    strategies,
  } = params;

  if (!Array.isArray(strategies) || strategies.length < 1 || strategies.length > 5) {
    throw new LocalCombinationsValidationError(
      'INVALID_STRATEGIES_COUNT',
      400,
      'O comparador suporta entre 1 e 5 estratégias simultaneamente.'
    );
  }

  let baselineCost: bigint | null = null;
  let baselineCovPct: number | null = null;
  let baselineDistinctSimple: bigint | null = null;
  let baselinePoolKey: string | null = null;
  let baselineTargetT: number | null = null;
  let hasHeterogeneousUniverses = false;

  const evaluated = strategies.map((strat, idx) => {
    const name = (strat.name ?? `Estratégia ${idx + 1}`).trim() || `Estratégia ${idx + 1}`;
    const chosenCount = assertStrictInt(strat.chosenCount, `Estratégia '${name}': chosen_count`);
    if (chosenCount < minNumbersToChoose || chosenCount > maxNumbersToChoose) {
      throw new LocalCombinationsValidationError(
        'STRATEGY_CHOSEN_OUT_OF_RANGE',
        400,
        `Estratégia '${name}': chosen_count=${chosenCount} fora dos limites [${minNumbersToChoose}..${maxNumbersToChoose}].`
      );
    }

    let part: PartitionResult;
    try {
      part = validateAndPartitionConstraintsLocal({
        universeSize,
        drawnCount,
        chosenCount,
        fixedNumbers: strat.fixedNumbers ?? [],
        excludedNumbers: strat.excludedNumbers ?? [],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Restrições inválidas.';
      throw new LocalCombinationsValidationError('STRATEGY_INVALID_CONSTRAINTS', 400, `Estratégia '${name}': ${msg}`);
    }

    const maxT = Math.min(drawnCount, chosenCount);
    const targetT =
      strat.coverageTargetT !== undefined
        ? assertStrictInt(strat.coverageTargetT, `Estratégia '${name}': coverage_target_t`)
        : Math.min(3, drawnCount, chosenCount);
    if (targetT < 1 || targetT > maxT) {
      throw new LocalCombinationsValidationError(
        'STRATEGY_INVALID_TARGET_T',
        400,
        `Estratégia '${name}': coverage_target_t=${targetT} fora dos limites [1..${maxT}].`
      );
    }

    const excludedSet = new Set(part.excluded_numbers);
    const poolNums: number[] = [];
    for (let x = 1; x <= universeSize; x += 1) {
      if (!excludedSet.has(x)) poolNums.push(x);
    }
    if (poolNums.length < targetT) {
      throw new LocalCombinationsValidationError(
        'STRATEGY_POOL_TOO_SMALL',
        400,
        `Estratégia '${name}': pool ativo (${poolNums.length} dezenas após exclusões) é menor que target_subset_size=${targetT}.`
      );
    }

    const maxBudgetCents = strat.maxBudgetCents ?? null;
    if (maxBudgetCents !== null) {
      const b = assertStrictInt(maxBudgetCents, `Estratégia '${name}': max_budget_cents`);
      if (b < 0) {
        throw new LocalCombinationsValidationError(
          'STRATEGY_INVALID_BUDGET',
          400,
          `Estratégia '${name}': max_budget_cents inválido.`
        );
      }
    }

    let betsUsed: number[][];
    let methodUsed: string;
    let isExactMethod: boolean;
    let generationClassification: ReturnType<
      typeof generateControlledBetsLocal
    >['method_classification'] | null = null;

    if (strat.bets !== undefined) {
      if (!Array.isArray(strat.bets) || strat.bets.length === 0) {
        throw new LocalCombinationsValidationError(
          'STRATEGY_EMPTY_BETS',
          400,
          `Estratégia '${name}': lista explícita 'bets' não pode ser vazia.`
        );
      }
      if (strat.bets.length > MAX_GENERATED_GAMES) {
        throw new LocalCombinationsValidationError(
          'STRATEGY_TOO_MANY_BETS',
          400,
          `Estratégia '${name}': limite de ${MAX_GENERATED_GAMES} apostas explícitas por estratégia.`
        );
      }

      const validatedExplicit: number[][] = [];
      for (let bIdx = 0; bIdx < strat.bets.length; bIdx += 1) {
        const rawBet = strat.bets[bIdx];
        if (!Array.isArray(rawBet) || rawBet.length !== chosenCount) {
          throw new LocalCombinationsValidationError(
            'STRATEGY_INVALID_BET_LENGTH',
            400,
            `Estratégia '${name}', aposta #${bIdx + 1}: quantidade incorreta de dezenas (${Array.isArray(rawBet) ? rawBet.length : 0} != ${chosenCount}).`
          );
        }
        const seenNums = new Set<number>();
        for (const rawN of rawBet) {
          const n = assertStrictInt(rawN, `Estratégia '${name}', aposta #${bIdx + 1}`);
          if (n < 1 || n > universeSize) {
            throw new LocalCombinationsValidationError(
              'STRATEGY_NUMBER_OUT_OF_RANGE',
              400,
              `Estratégia '${name}', aposta #${bIdx + 1}: dezena ${n} fora do universo [1..${universeSize}].`
            );
          }
          seenNums.add(n);
        }
        if (seenNums.size !== chosenCount) {
          throw new LocalCombinationsValidationError(
            'STRATEGY_DUPLICATE_NUMBER',
            400,
            `Estratégia '${name}', aposta #${bIdx + 1}: contém dezenas repetidas.`
          );
        }
        const sorted = Array.from(seenNums).sort((a, b) => a - b);
        const missingFixed = part.fixed_numbers.filter((f) => !seenNums.has(f));
        if (missingFixed.length > 0) {
          throw new LocalCombinationsValidationError(
            'STRATEGY_MISSING_FIXED',
            400,
            `Estratégia '${name}', aposta #${bIdx + 1}: não contém os números fixos obrigatórios ([${missingFixed.join(', ')}]).`
          );
        }
        const usedExcluded = sorted.filter((x) => excludedSet.has(x));
        if (usedExcluded.length > 0) {
          throw new LocalCombinationsValidationError(
            'STRATEGY_USES_EXCLUDED',
            400,
            `Estratégia '${name}', aposta #${bIdx + 1}: contém números excluídos ([${usedExcluded.join(', ')}]).`
          );
        }
        validatedExplicit.push(sorted);
      }

      if (maxBudgetCents !== null && simpleBetPriceCents !== null) {
        const eqSimple = chosenCount >= drawnCount ? bigintComb(chosenCount, drawnCount) : 0n;
        const explicitTotalCost = BigInt(validatedExplicit.length) * eqSimple * BigInt(simpleBetPriceCents);
        if (explicitTotalCost > BigInt(maxBudgetCents)) {
          throw new LocalCombinationsValidationError(
            'STRATEGY_BUDGET_EXCEEDED',
            400,
            `Estratégia '${name}': apostas explícitas totalizam ${explicitTotalCost} centavos, excedendo o orçamento máximo informado (${maxBudgetCents} centavos).`
          );
        }
      }

      betsUsed = validatedExplicit;
      methodUsed = 'explicit_bets';
      isExactMethod = true;
    } else {
      methodUsed = strat.method ?? 'coverage_heuristic';
      const genRes = generateControlledBetsLocal({
        lotteryCode,
        universeSize,
        drawnCount,
        chosenCount,
        fixedNumbers: part.fixed_numbers,
        excludedNumbers: part.excluded_numbers,
        desiredGamesCount: strat.desiredGamesCount ?? 5,
        method: methodUsed as GenerationMethod,
        coverageTargetT: targetT,
        seed: strat.seed ?? 2026 + idx,
        maxBudgetCents,
        simpleBetPriceCents,
        priceUpdatedAt,
        priceSource,
      });
      betsUsed = genRes.generated_bets;
      isExactMethod = genRes.method_classification.is_exact_solution;
      generationClassification = genRes.method_classification;
    }

    const setAnalysis = analyzeBetSetLocal({
      lotteryCode,
      universeSize,
      drawnCount,
      chosenCount,
      bets: betsUsed,
      fixedNumbers: part.fixed_numbers,
      excludedNumbers: part.excluded_numbers,
      simpleBetPriceCents,
      priceUpdatedAt,
      priceSource,
      strictConstraints: true,
    });

    const covAnalysis = analyzeSubsetCoverageLocal({
      lotteryCode,
      universeSize,
      drawnCount,
      chosenCount,
      bets: betsUsed,
      targetSubsetSize: targetT,
      poolNumbers: poolNums,
      fixedNumbers: part.fixed_numbers,
      excludedNumbers: part.excluded_numbers,
    });

    // Probabilidade exata de qualquer premiação (Etapa 5.8 Venn-atom DP para simples,
    // ou modelo hipergeométrico exato para volante múltiplo único).
    let exactAnyPrize: {
      raw_numerator: string;
      raw_denominator: string;
      exact_numerator: string;
      exact_denominator: string;
      probability: number;
      scientific_notation: string;
      odds_one_in: string | null;
    } | null = null;
    let exactUnionStatus = 'not_computed_for_large_or_multiple_set';

    if (
      chosenCount === drawnCount &&
      setAnalysis.counts.distinct_bets_count >= 1 &&
      setAnalysis.counts.distinct_bets_count <= 10 &&
      prizeTiers.length > 0
    ) {
      try {
        const unionRes = computeExactMultiBetProbabilities({
          bets: betsUsed,
          universeSize,
          drawnCount,
          tierHitsList: prizeTiers.map((t) => t.hits),
          lotteryCode,
        });
        const any = unionRes.probabilities.any_prize_union;
        exactAnyPrize = {
          raw_numerator: any.raw_numerator,
          raw_denominator: any.raw_denominator,
          exact_numerator: any.exact_numerator,
          exact_denominator: any.exact_denominator,
          probability: any.probability,
          scientific_notation: any.scientific_notation,
          odds_one_in: any.odds_one_in,
        };
        exactUnionStatus = 'exact_union_computed';
      } catch (err) {
        if (
          err instanceof ExactCalculationLimitError ||
          err instanceof LocalExactProbabilityValidationError
        ) {
          exactUnionStatus = 'not_computed_for_large_or_multiple_set';
        } else {
          throw err;
        }
      }
    } else if (
      chosenCount > drawnCount &&
      setAnalysis.counts.distinct_bets_count === 1 &&
      prizeTiers.length > 0
    ) {
      const specSingle = computeSpecializedModalityAnalysis({
        lotteryCode,
        universeSize,
        drawnCount,
        chosenCount,
        minNumbersToChoose,
        maxNumbersToChoose,
        prizeTiers,
        simpleBetPriceCents,
        priceUpdatedAt,
        priceSource,
        simpleGamesCount: 1,
      });
      exactAnyPrize = {
        raw_numerator: specSingle.anyPrize.rawNumerator,
        raw_denominator: specSingle.anyPrize.rawDenominator,
        exact_numerator: specSingle.anyPrize.exactNumerator,
        exact_denominator: specSingle.anyPrize.exactDenominator,
        probability: specSingle.anyPrize.probability,
        scientific_notation: specSingle.anyPrize.scientificNotation,
        odds_one_in: specSingle.anyPrize.oddsOneIn,
      };
      exactUnionStatus = 'exact_single_multiple_bet';
    }

    const totalCostBig =
      setAnalysis.costs.total_submitted_cost_cents !== null
        ? BigInt(setAnalysis.costs.total_submitted_cost_cents)
        : null;
    const covPct = covAnalysis.coverage.coverage_percentage;
    const distinctSimpleBig =
      setAnalysis.redundancy.distinct_simple_combinations !== null
        ? BigInt(setAnalysis.redundancy.distinct_simple_combinations)
        : null;
    const poolKey = subsetKey(poolNums);

    if (idx === 0) {
      baselineCost = totalCostBig;
      baselineCovPct = covPct;
      baselineDistinctSimple = distinctSimpleBig;
      baselinePoolKey = poolKey;
      baselineTargetT = targetT;
    }

    const isCoverageComparable = poolKey === baselinePoolKey && targetT === baselineTargetT;
    if (!isCoverageComparable) {
      hasHeterogeneousUniverses = true;
    }

    const deltaCost =
      totalCostBig !== null && baselineCost !== null ? totalCostBig - baselineCost : null;
    const deltaCovPct =
      isCoverageComparable && baselineCovPct !== null ? roundTo(covPct - baselineCovPct, 6) : null;
    const deltaDistinctSimple =
      distinctSimpleBig !== null && baselineDistinctSimple !== null
        ? distinctSimpleBig - baselineDistinctSimple
        : null;

    const restrictedCombCount = bigintComb(part.variable_count, part.remaining_slots);

    return {
      index: idx + 1,
      name,
      chosen_count: chosenCount,
      method: methodUsed,
      is_exact_method: isExactMethod,
      generation_classification: generationClassification,
      restrictions: {
        fixed_numbers: part.fixed_numbers,
        excluded_numbers: part.explicit_excluded_numbers,
        variable_count: part.variable_count,
        restricted_combinations: restrictedCombCount.toString(),
        pool_size: poolNums.length,
        pool_numbers: poolNums,
      },
      bets_count: setAnalysis.counts.submitted_bets_count,
      distinct_bets_count: setAnalysis.counts.distinct_bets_count,
      repeated_bets_count: setAnalysis.counts.repeated_bets_count,
      total_cost_cents: setAnalysis.costs.total_submitted_cost_cents,
      distinct_simple_combinations: setAnalysis.redundancy.distinct_simple_combinations,
      redundant_simple_combinations: setAnalysis.redundancy.redundant_simple_combinations,
      intersections: {
        min_overlap: setAnalysis.intersections.min_overlap,
        max_overlap: setAnalysis.intersections.max_overlap,
        avg_overlap: setAnalysis.intersections.avg_overlap,
      },
      coverage: {
        target_subset_size: targetT,
        pool_size: covAnalysis.pool_size,
        covered_subsets_count: covAnalysis.coverage.covered_subsets_count,
        total_pool_subsets: covAnalysis.coverage.total_pool_subsets,
        coverage_percentage: covPct,
        coverage_fraction: covAnalysis.coverage.coverage_fraction,
        is_full_coverage_proven: covAnalysis.coverage.is_full_coverage_proven,
      },
      coverage_comparable_with_baseline: isCoverageComparable,
      probabilities: {
        main_prize_exact: setAnalysis.redundancy.main_prize_exact,
        exact_any_prize: exactAnyPrize,
        exact_union_status: exactUnionStatus,
      },
      delta_vs_baseline: {
        cost_cents: deltaCost !== null ? deltaCost.toString() : null,
        coverage_percentage_points: deltaCovPct,
        distinct_simple_combinations:
          deltaDistinctSimple !== null ? deltaDistinctSimple.toString() : null,
      },
      sample_bets: betsUsed.slice(0, 10),
    };
  });

  const universeNotice = hasHeterogeneousUniverses
    ? 'As estratégias comparadas utilizam conjuntos de restrições, pools ativos P = U \\ E ou tamanhos t distintos. ' +
      'Para evitar comparações enganosas, o percentual de cobertura refere-se exclusivamente ao pool ativo de cada estratégia ' +
      'e a diferença em pontos percentuais (Δ Cobertura) é omitida quando os universos divergem da Estratégia #1.'
    : null;

  return {
    lottery_code: lotteryCode,
    universe_size: universeSize,
    drawn_count: drawnCount,
    simple_bet_price_cents: simpleBetPriceCents,
    price_updated_at: priceUpdatedAt,
    price_source: priceSource,
    strategies_count: evaluated.length,
    has_heterogeneous_universes: hasHeterogeneousUniverses,
    universe_comparison_notice: universeNotice,
    strategies: evaluated,
    axiom_notice: NO_PREDICTION_NOTICE,
    execution_source: LOCAL_COMBINATIONS_EXECUTION_SOURCE,
  };
}

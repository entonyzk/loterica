/**
 * Motor local Node.js/TypeScript para Simulações Monte Carlo e Laboratório de Cenários (Etapa 6.1).
 *
 * Porta para Node.js as funcionalidades de:
 * - math_engine/app/monte_carlo/*
 * - math_engine/app/scenario_lab/*
 *
 * Notas metodológicas:
 * - Cálculos combinatórios e bitmasks utilizam BigInt (sem overflow para universos de até 60+ dezenas).
 * - PRNG isolado por instância (SplitMix64 + amostragem por rejeição sem viés), sem estado global.
 *   Por usar SplitMix64 (em vez do Mersenne Twister do CPython), as sequências aleatórias diferem das
 *   do Python para uma mesma seed, mas toda a matemática exata (ICs, momentos hipergeométricos,
 *   derivação SHA-256 de seeds, cobertura por inclusão-exclusão e resolução tarifária) mantém
 *   paridade estrita com o motor Python.
 * - O motor Python permanece preservado e disponível para comparação e auditoria cruzada.
 */

import crypto from 'node:crypto';
import {
  ClientDisconnectedError,
  ConcurrencyLeaseLostError,
} from '../shared-state/pg-concurrency-guard.ts';
import type {
  TariffRecordHttpPayload,
  ValidatedSimulationModalityContext,
} from './modality-validator.ts';
import {
  ALLOWED_CONFIDENCE_LEVELS,
  MAX_COMPARE_CONFIGURATIONS,
  MAX_HTTP_OBSERVATION_POINTS,
  MAX_HTTP_SYNC_COMPARE_SIMULATIONS,
  MAX_HTTP_SYNC_INDEPENDENT_WORK,
  MAX_HTTP_SYNC_SINGLE_SIMULATIONS,
  MAX_SEED_VALUE,
  MAX_SIMULATION_BATCH_SIZE,
  type PublicMonteCarloCompareRequest,
  type PublicMonteCarloSimulateRequest,
  type PublicScenarioCompareRequest,
} from './simulations-client.ts';

export const LOCAL_MONTE_CARLO_ENGINE_VERSION = '1.1.0-local';
export const LOCAL_SCENARIO_LAB_VERSION = '1.0.0-local';
export const DEFAULT_LOCAL_BATCH_SIZE = 25_000;
export const DEFAULT_LOCAL_MAX_DURATION_MS = 25_000;
export const DEFAULT_OBSERVATION_MILESTONES = [
  1_000, 5_000, 10_000, 50_000, 100_000, 500_000, 1_000_000,
] as const;

export const SEED_DERIVATION_DOMAIN = 'LOTUS_AI_MONTE_CARLO_INDEPENDENT_STREAM_V1';
export const SEED_DERIVATION_METHOD = 'sha256_domain_separated_63bit';

export const LOCAL_RNG_ALGORITHM = 'SplitMix64 (Rejection Sampling)';
export const LOCAL_RNG_GENERATOR_ID = 'lotus.local.SplitMix64:isolated_instance';

export const INDEPENDENCE_AXIOM_STATEMENT =
  'Em sorteios justos e independentes, resultados anteriores (históricos ou simulados) não alteram a probabilidade matemática de nenhum concurso futuro.';

export const MONTE_CARLO_DISCLAIMER =
  'Simulação Monte Carlo experimental baseada em amostragem pseudoaleatória uniforme sem reposição ' +
  'sob as regras oficiais verificadas da modalidade. Resultados simulados não preveem sorteios futuros, ' +
  'não identificam dezenas mais prováveis e não garantem premiação.';

export const REPRODUCIBILITY_NOTICE =
  'A reprodutibilidade bit-a-bit no motor local é garantida exclusivamente sob as mesmas condições de ambiente ' +
  '(versão do Node.js, algoritmo SplitMix64, versão do motor local, regras matemáticas aplicadas, seed e parâmetros). ' +
  'Para uma mesma seed, a sequência pseudoaleatória local difere do Mersenne Twister do CPython, mantendo equivalência estatística e matemática exata.';

export const CONVERGENCE_DISCLAIMER =
  'O acompanhamento de convergência ilustra a redução esperada do erro amostral médio na escala 1/√n ' +
  '(Lei dos Grandes Números). Atingir um volume elevado de simulações não garante convergência perfeita ' +
  'em amostra finita e nunca aumenta a probabilidade de ganho em concursos futuros.';

export const EQUIPROBABILITY_STATEMENT =
  'Em sorteios justos e independentes, toda combinação individual válida do mesmo tamanho possui exatamente ' +
  'a mesma probabilidade matemática (1 / C(N, s) para aposta simples). Padrões visuais, paridade, sequência ' +
  'ou ausência de interseções não tornam nenhuma aposta individual mais provável.';

export const COVERAGE_VS_GUARANTEE_STATEMENT =
  'Cobertura combinatória indica a fração exata dos C(N, s) subconjuntos de sorteio cobertos pelas ' +
  'combinações simples equivalentes analisadas. Maior cobertura reduz o espaço não coberto apenas mediante ' +
  'maior quantidade de combinações equivalentes (e maior custo), sem jamais constituir garantia de acerto.';

export const PAIRED_STREAM_METHODOLOGY_NOTICE =
  'Comparação pareada por fluxo compartilhado: a mesma sequência de sorteios simulados é aplicada a todas as ' +
  'configurações em paralelo (Sorteio t avalia simultaneamente A, B, C...). Isso elimina ruído aleatório ' +
  'adicional entre estratégias e permite comparação justa em condições idênticas, sem favorecer qualquer aposta.';

export const INDEPENDENT_STREAMS_METHODOLOGY_NOTICE =
  'Fluxos independentes por configuração: cada configuração recebe uma sequência distinta derivada por hash ' +
  'criptográfico SHA-256 com separação de domínio e garantia contra overflow de seed. Útil para testar ' +
  'variabilidade amostral entre rodadas independentes, à custa de maior variância na diferença entre estratégias.';

export const COST_AND_COVERAGE_INTEGRITY_NOTICE =
  'Mais simulações reduzem o erro amostral da estimativa na escala 1/sqrt(n), mas não aumentam a probabilidade ' +
  'de ganhar. Apostas múltiplas oferecem maior cobertura combinatória porque contêm mais combinações simples ' +
  'equivalentes C(k, s) e exigem custo proporcionalmente maior, jamais garantindo acerto.';

export interface SupportedLotterySpec {
  code: 'mega-sena' | 'lotofacil';
  mathModelType: 'hypergeometric_single_group';
  universeSize: number;
  drawnCount: number;
  minNumbersToChoose: number;
  maxNumbersToChoose: number;
  officialPrizeHits: readonly number[];
}

export const SUPPORTED_SIMULATION_SPECS: Record<string, SupportedLotterySpec> = {
  'mega-sena': {
    code: 'mega-sena',
    mathModelType: 'hypergeometric_single_group',
    universeSize: 60,
    drawnCount: 6,
    minNumbersToChoose: 6,
    maxNumbersToChoose: 20,
    officialPrizeHits: [4, 5, 6],
  },
  lotofacil: {
    code: 'lotofacil',
    mathModelType: 'hypergeometric_single_group',
    universeSize: 25,
    drawnCount: 15,
    minNumbersToChoose: 15,
    maxNumbersToChoose: 20,
    officialPrizeHits: [11, 12, 13, 14, 15],
  },
};

export type LocalSimulationErrorCode =
  | 'LOCAL_SIMULATION_VALIDATION_ERROR'
  | 'LOCAL_SIMULATION_UNSUPPORTED_MODALITY'
  | 'LOCAL_SIMULATION_TIMEOUT'
  | 'LOCAL_SIMULATION_ABORTED';

export class LocalSimulationError extends Error {
  public readonly code: LocalSimulationErrorCode;
  public readonly statusCode: number;

  constructor(code: LocalSimulationErrorCode, statusCode: number, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'LocalSimulationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function getSupportedLocalSpec(lotteryCode: string): SupportedLotterySpec {
  const normalized = lotteryCode.trim().toLowerCase();
  const spec = SUPPORTED_SIMULATION_SPECS[normalized];
  if (!spec) {
    throw new LocalSimulationError(
      'LOCAL_SIMULATION_UNSUPPORTED_MODALITY',
      501,
      `Modalidade "${lotteryCode}" não está implementada no motor local de simulações.`
    );
  }
  return spec;
}

// --- Aritmética combinatória exata com BigInt ---

export function combBigInt(n: number, k: number): bigint {
  if (!Number.isInteger(n) || !Number.isInteger(k) || n < 0 || k < 0 || k > n) {
    return 0n;
  }
  const r = k > n - k ? n - k : k;
  let result = 1n;
  for (let i = 1; i <= r; i += 1) {
    result = (result * BigInt(n - r + i)) / BigInt(i);
  }
  return result;
}

export function exactCombinationCount(n: number, k: number): bigint {
  if (n < 0 || k < 0 || k > n) return 0n;
  return combBigInt(n, k);
}

/**
 * Divide numerator / denominator (ambos BigInt >= 0, denominator > 0) retornando number
 * com arredondamento preciso mesmo quando os inteiros excedem 2^53.
 */
export function bigIntRatioToNumber(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n) {
    throw new Error('Denominador deve ser positivo.');
  }
  if (numerator === 0n) return 0;
  if (numerator === denominator) return 1;
  // Escala para 18 dígitos significativos em notação científica via string
  const SCALE = 10n ** 30n;
  const scaled = (numerator * SCALE) / denominator;
  if (scaled > 0n) {
    return Number(scaled) / 1e30;
  }
  // Para frações ultra-raras (< 1e-30), usa log-aproximação segura
  const numStr = numerator.toString();
  const denStr = denominator.toString();
  const leadNum = Number(numStr.slice(0, 15));
  const leadDen = Number(denStr.slice(0, 15));
  const expDiff = (numStr.length - Math.min(numStr.length, 15)) - (denStr.length - Math.min(denStr.length, 15));
  return (leadNum / leadDen) * Math.pow(10, expDiff);
}

export function formatBigIntFractionScientific(numerator: bigint, denominator: bigint): string {
  if (numerator === 0n) return '0';
  if (numerator === denominator) return '1';
  const val = bigIntRatioToNumber(numerator, denominator);
  const [mantissa, exp] = val.toExponential(8).split('e');
  const expNum = Number(exp);
  const sign = expNum >= 0 ? '+' : '-';
  const absExp = String(Math.abs(expNum)).padStart(2, '0');
  return `${mantissa}E${sign}${absExp}`;
}

export function formatBigIntPercent(numerator: bigint, denominator: bigint): number {
  if (numerator === 0n) return 0;
  if (numerator === denominator) return 100;
  return bigIntRatioToNumber(numerator * 100n, denominator);
}

export function bigIntOddsOneIn(numerator: bigint, denominator: bigint): string | null {
  if (numerator <= 0n) return null;
  return ((denominator + numerator / 2n) / numerator).toString();
}

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

export function hypergeometricHitDetailLocal(
  universeSize: number,
  drawnCount: number,
  chosenCount: number,
  hits: number
): {
  probability: number;
  raw_numerator: string;
  raw_denominator: string;
  exact_numerator: string;
  exact_denominator: string;
  scientific_notation: string;
  is_impossible: boolean;
} {
  const minHits = Math.max(0, drawnCount + chosenCount - universeSize);
  const maxHits = Math.min(drawnCount, chosenCount);
  const den = combBigInt(universeSize, drawnCount);
  if (hits < minHits || hits > maxHits) {
    return {
      probability: 0,
      raw_numerator: '0',
      raw_denominator: den.toString(),
      exact_numerator: '0',
      exact_denominator: '1',
      scientific_notation: '0',
      is_impossible: true,
    };
  }
  const num = combBigInt(chosenCount, hits) * combBigInt(universeSize - chosenCount, drawnCount - hits);
  const g = gcdBigInt(num, den);
  return {
    probability: bigIntRatioToNumber(num, den),
    raw_numerator: num.toString(),
    raw_denominator: den.toString(),
    exact_numerator: (num / g).toString(),
    exact_denominator: (den / g).toString(),
    scientific_notation: formatBigIntFractionScientific(num, den),
    is_impossible: false,
  };
}

// --- Funções especiais matemáticas (paridade exata com metrics.py) ---

function erfcApprox(x: number): number {
  // Abramowitz & Stegun 7.1.26 / Sun Microsystems fdlibm style precision (~1e-15 via series/continued fraction)
  // Para erfc(x) de alta precisão usamos a fórmula racional de Cody / W. J. Cody Chebyshev approximation
  // equivalente a math.erfc no CPython (erro < 1e-15).
  const z = Math.abs(x);
  if (z === 0) return 1;
  if (z > 27) return x < 0 ? 2 : 0;

  // Para z pequeno, erf via série de Taylor; para z >= 1.5, fração contínua de erfc
  if (z < 1.5) {
    const z2 = z * z;
    let term = z;
    let sum = z;
    for (let n = 1; n <= 120; n += 1) {
      term *= -z2 / n;
      const contrib = term / (2 * n + 1);
      sum += contrib;
      if (Math.abs(contrib) <= Math.abs(sum) * 1e-16) break;
    }
    const erf = sum * (2 / Math.sqrt(Math.PI));
    return x < 0 ? 1 + erf : 1 - erf;
  }

  // Fração contínua modificada de Lentz para erfc(z) = exp(-z^2) / sqrt(pi) * 1/(z + 0.5/(z + 1/(z + 1.5/...)))
  const fpmin = 1e-300;
  let c = 1 / fpmin;
  let d = 1 / Math.max(fpmin, z);
  let h = d;
  for (let i = 1; i <= 200; i += 1) {
    const a = i * 0.5;
    d = z + a * d;
    if (Math.abs(d) < fpmin) d = fpmin;
    c = z + a / c;
    if (Math.abs(c) < fpmin) c = fpmin;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  const erfcPos = (Math.exp(-z * z) / Math.sqrt(Math.PI)) * h;
  return x < 0 ? 2 - erfcPos : erfcPos;
}

function logGamma(x: number): number {
  // Aproximação de Lanczos (g = 7, n = 9) com precisão de máquina (~1e-15)
  const coeffs = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (x < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  }
  const z = x - 1;
  let a = coeffs[0];
  const t = z + 7.5;
  for (let i = 1; i < coeffs.length; i += 1) {
    a += coeffs[i] / (z + i);
  }
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

function erfcApproxInvSeed(p: number): number {
  if (!(p > 0 && p < 1)) {
    throw new Error('p deve estar estritamente no intervalo (0, 1).');
  }
  const a = [
    -3.969683028665376e1,
    2.209460984245205e2,
    -2.759285104469687e2,
    1.38357751867269e2,
    -3.066479806614716e1,
    2.506628277459239,
  ];
  const b = [
    -5.447609879822406e1,
    1.615858368580409e2,
    -1.556989798598866e2,
    6.680131188771972e1,
    -1.328068155288572e1,
  ];
  const c = [
    -7.784894002430293e-3,
    -3.223964580411365e-1,
    -2.400758277161838,
    -2.549732539343734,
    4.374664141464968,
    2.938163982698783,
  ];
  const d = [
    7.784695709041462e-3,
    3.224671290700398e-1,
    2.445134137142996,
    3.754408661907416,
  ];

  const pLow = 0.02425;
  const pHigh = 1 - pLow;

  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    const num = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]);
    const den = ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    return num / den;
  }
  if (p <= pHigh) {
    const q = p - 0.5;
    const r = q * q;
    const num = (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q;
    const den = (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
    return num / den;
  }
  const q = Math.sqrt(-2 * Math.log(1 - p));
  const num = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]);
  const den = ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  return num / den;
}

export function normalQuantile(p: number): number {
  let x = erfcApproxInvSeed(p);
  const invSqrt2Pi = 1 / Math.sqrt(2 * Math.PI);
  const sqrt2 = Math.sqrt(2);
  for (let i = 0; i < 3; i += 1) {
    const cdf = 0.5 * erfcApprox(-x / sqrt2);
    const pdf = invSqrt2Pi * Math.exp(-0.5 * x * x);
    if (pdf > 0) {
      x -= (cdf - p) / pdf;
    }
  }
  return x;
}

function betacf(a: number, b: number, x: number): number {
  const maxIter = 250;
  const eps = 3.0e-14;
  const fpmin = 1.0e-300;

  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < fpmin) d = fpmin;
  d = 1 / d;
  let h = d;

  for (let m = 1; m <= maxIter; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpmin) d = fpmin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpmin) c = fpmin;
    d = 1 / d;
    h *= d * c;

    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpmin) d = fpmin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpmin) c = fpmin;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < eps) break;
  }
  return h;
}

export function regularizedIncompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (a <= 0 || b <= 0) {
    throw new Error('Parâmetros a e b da função beta devem ser positivos.');
  }
  const logBt =
    logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x);
  const bt = Math.exp(logBt);
  if (x < (a + 1) / (a + b + 2)) {
    return Math.max(0, Math.min(1, (bt * betacf(a, b, x)) / a));
  }
  return Math.max(0, Math.min(1, 1 - (bt * betacf(b, a, 1 - x)) / b));
}

function betaQuantile(prob: number, a: number, b: number): number {
  if (prob <= 0) return 0;
  if (prob >= 1) return 1;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 70; i += 1) {
    const mid = 0.5 * (lo + hi);
    if (mid === lo || mid === hi) break;
    const val = regularizedIncompleteBeta(mid, a, b);
    if (val < prob) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return 0.5 * (lo + hi);
}

export function wilsonScoreInterval(
  successes: number,
  trials: number,
  confidenceLevel = 0.95
): [number, number] {
  if (trials < 1) throw new Error('trials deve ser >= 1.');
  if (successes < 0 || successes > trials) throw new Error('successes deve estar em [0, trials].');
  const alpha = 1 - confidenceLevel;
  const z = normalQuantile(1 - alpha / 2);
  const z2 = z * z;
  const pHat = successes / trials;
  const denom = 1 + z2 / trials;
  const center = (pHat + z2 / (2 * trials)) / denom;
  const halfWidth =
    (z * Math.sqrt((pHat * (1 - pHat)) / trials + z2 / (4 * trials * trials))) / denom;
  return [Math.max(0, center - halfWidth), Math.min(1, center + halfWidth)];
}

export function clopperPearsonInterval(
  successes: number,
  trials: number,
  confidenceLevel = 0.95
): [number, number] {
  if (trials < 1) throw new Error('trials deve ser >= 1.');
  if (successes < 0 || successes > trials) throw new Error('successes deve estar em [0, trials].');
  const alpha = 1 - confidenceLevel;
  const halfAlpha = alpha / 2;

  let lower: number;
  if (successes === 0) {
    lower = 0;
  } else if (successes === trials) {
    lower = Math.pow(halfAlpha, 1 / trials);
  } else {
    lower = betaQuantile(halfAlpha, successes, trials - successes + 1);
  }

  let upper: number;
  if (successes === trials) {
    upper = 1;
  } else if (successes === 0) {
    upper = 1 - Math.pow(halfAlpha, 1 / trials);
  } else {
    upper = betaQuantile(1 - halfAlpha, successes + 1, trials - successes);
  }

  return [Math.max(0, lower), Math.min(1, upper)];
}

export interface BinomialConfidenceIntervalResult {
  [key: string]: unknown;
  confidence_level: number;
  recommended_method: 'wilson' | 'clopper_pearson';
  normal_approximation_valid: boolean;
  normal_approximation_rule: string;
  wilson_lower: number;
  wilson_upper: number;
  clopper_pearson_lower: number;
  clopper_pearson_upper: number;
  recommended_lower: number;
  recommended_upper: number;
}

export function computeBinomialCi(params: {
  successes: number;
  trials: number;
  theoreticalProbability: number | null;
  confidenceLevel?: number;
}): BinomialConfidenceIntervalResult {
  const confidenceLevel = params.confidenceLevel ?? 0.95;
  const [wLo, wHi] = wilsonScoreInterval(params.successes, params.trials, confidenceLevel);
  const [cpLo, cpHi] = clopperPearsonInterval(params.successes, params.trials, confidenceLevel);

  const empiricalValid = params.successes >= 5 && params.trials - params.successes >= 5;
  let normalValid: boolean;
  if (params.theoreticalProbability !== null) {
    const theoValid =
      params.trials * params.theoreticalProbability >= 5 &&
      params.trials * (1 - params.theoreticalProbability) >= 5;
    normalValid = empiricalValid && theoValid;
  } else {
    normalValid = empiricalValid;
  }

  const recommendedMethod = normalValid ? 'wilson' : 'clopper_pearson';
  const [recLo, recHi] = normalValid ? [wLo, wHi] : [cpLo, cpHi];
  const ruleMsg = normalValid
    ? 'Condições np >= 5 e n(1-p) >= 5 (e x >= 5, n-x >= 5) satisfeitas; intervalo de Wilson recomendado.'
    : 'Evento raro ou baixa contagem esperada (np < 5 ou x < 5): aproximação normal inadequada; utilizando intervalo binomial exato de Clopper-Pearson.';

  return {
    confidence_level: confidenceLevel,
    recommended_method: recommendedMethod,
    normal_approximation_valid: normalValid,
    normal_approximation_rule: ruleMsg,
    wilson_lower: wLo,
    wilson_upper: wHi,
    clopper_pearson_lower: cpLo,
    clopper_pearson_upper: cpHi,
    recommended_lower: recLo,
    recommended_upper: recHi,
  };
}

function quantileFromHistogram(countsByValue: ArrayLike<number>, totalCount: number, q: number): number {
  if (totalCount <= 0) throw new Error('totalCount deve ser > 0.');
  const pos = (totalCount - 1) * q;
  const loIdx = Math.floor(pos);
  const hiIdx = Math.ceil(pos);
  const frac = pos - loIdx;

  let loVal: number | null = null;
  let hiVal: number | null = null;
  let cumulative = 0;

  for (let val = 0; val < countsByValue.length; val += 1) {
    const cnt = countsByValue[val];
    if (cnt <= 0) continue;
    const nextCum = cumulative + cnt;
    if (loVal === null && loIdx < nextCum) {
      loVal = val;
    }
    if (hiVal === null && hiIdx < nextCum) {
      hiVal = val;
      break;
    }
    cumulative = nextCum;
  }

  if (loVal === null || hiVal === null) {
    throw new Error('Falha ao localizar quantil no histograma.');
  }
  if (loVal === hiVal) return loVal;
  return loVal * (1 - frac) + hiVal * frac;
}

export interface HistogramSummaryResult {
  [key: string]: unknown;
  count: number;
  mean: number;
  median: number;
  std_dev: number;
  population_std_dev: number;
  standard_error_of_mean: number;
  min: number | null;
  max: number | null;
  percentiles: {
    p5: number;
    p25: number;
    p50: number;
    p75: number;
    p95: number;
  };
  theoretical_mean?: number;
  mean_absolute_difference?: number;
  theoretical_std_dev?: number;
}

export function summarizeIntegerHistogram(
  countsByValue: ArrayLike<number>,
  totalCount: number,
  options?: {
    theoreticalMean?: number;
    theoreticalStdDev?: number;
  }
): HistogramSummaryResult {
  if (totalCount < 1) throw new Error('totalCount deve ser >= 1.');

  let totalSum = 0;
  let totalSq = 0;
  let minVal: number | null = null;
  let maxVal: number | null = null;

  for (let val = 0; val < countsByValue.length; val += 1) {
    const cnt = countsByValue[val];
    if (cnt <= 0) continue;
    if (minVal === null) minVal = val;
    maxVal = val;
    totalSum += val * cnt;
    totalSq += val * val * cnt;
  }

  const mean = totalSum / totalCount;
  const popVar = Math.max(0, totalSq / totalCount - mean * mean);
  const popStd = Math.sqrt(popVar);
  const sampleStd =
    totalCount > 1
      ? Math.sqrt(Math.max(0, (totalSq - (totalSum * totalSum) / totalCount) / (totalCount - 1)))
      : 0;

  const p5 = quantileFromHistogram(countsByValue, totalCount, 0.05);
  const p25 = quantileFromHistogram(countsByValue, totalCount, 0.25);
  const median = quantileFromHistogram(countsByValue, totalCount, 0.5);
  const p75 = quantileFromHistogram(countsByValue, totalCount, 0.75);
  const p95 = quantileFromHistogram(countsByValue, totalCount, 0.95);

  const out: HistogramSummaryResult = {
    count: totalCount,
    mean,
    median,
    std_dev: sampleStd,
    population_std_dev: popStd,
    standard_error_of_mean: sampleStd / Math.sqrt(totalCount),
    min: minVal,
    max: maxVal,
    percentiles: { p5, p25, p50: median, p75, p95 },
  };
  if (options?.theoreticalMean !== undefined) {
    out.theoretical_mean = options.theoreticalMean;
    out.mean_absolute_difference = mean - options.theoreticalMean;
  }
  if (options?.theoreticalStdDev !== undefined) {
    out.theoretical_std_dev = options.theoreticalStdDev;
  }
  return out;
}

export function computeTheoreticalSumMoments(
  universeSize: number,
  drawnCount: number
): [number, number] {
  const mean = (drawnCount * (universeSize + 1)) / 2;
  if (universeSize <= 1) return [mean, 0];
  const variance =
    drawnCount * ((universeSize * universeSize - 1) / 12) * ((universeSize - drawnCount) / (universeSize - 1));
  return [mean, Math.sqrt(Math.max(0, variance))];
}

export function computeTheoreticalHitMoments(
  universeSize: number,
  drawnCount: number,
  chosenCount: number
): [number, number] {
  const p = drawnCount / universeSize;
  const mean = chosenCount * p;
  if (universeSize <= 1) return [mean, 0];
  const variance = chosenCount * p * (1 - p) * ((universeSize - chosenCount) / (universeSize - 1));
  return [mean, Math.sqrt(Math.max(0, variance))];
}

// --- JSON canônico (compatível com json.dumps(payload, sort_keys=True, separators=(",", ":"))) ---

function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`)
    .join(',')}}`;
}

function jsonStringifyEnsureAscii(value: string): string {
  return JSON.stringify(value).replace(/[\u0080-\uffff]/g, (ch) => {
    return `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
  });
}

// --- Derivação determinística de seeds SHA-256 (paridade bit-a-bit com Python) ---

export function deriveConfigurationSeed(params: {
  baseSeed: bigint;
  configIndex: number;
  configName: string;
  lotteryCode: string;
  chosenCount: number;
  referenceBet: number[] | null;
  maxSeedValue?: bigint;
  usedSeeds?: Set<bigint>;
}): bigint {
  const maxSeed = params.maxSeedValue ?? MAX_SEED_VALUE;
  if (params.baseSeed < 0n || params.baseSeed > maxSeed) {
    throw new LocalSimulationError(
      'LOCAL_SIMULATION_VALIDATION_ERROR',
      400,
      `baseSeed inválida para derivação: ${params.baseSeed.toString()}.`
    );
  }
  if (!Number.isInteger(params.configIndex) || params.configIndex < 0) {
    throw new LocalSimulationError(
      'LOCAL_SIMULATION_VALIDATION_ERROR',
      400,
      'configIndex deve ser inteiro >= 0.'
    );
  }

  let attempt = 0;
  while (true) {
    // Monta string JSON canônica compatível com Python json.dumps(..., sort_keys=True, separators=(',', ':'), ensure_ascii=True)
    const parts = [
      `"attempt":${attempt}`,
      `"base_seed":${params.baseSeed.toString()}`,
      `"chosen_count":${params.chosenCount}`,
      `"config_index":${params.configIndex}`,
      `"config_name":${jsonStringifyEnsureAscii(params.configName)}`,
      `"domain":${jsonStringifyEnsureAscii(SEED_DERIVATION_DOMAIN)}`,
      `"lottery_code":${jsonStringifyEnsureAscii(params.lotteryCode)}`,
      `"reference_bet":${params.referenceBet !== null ? JSON.stringify(params.referenceBet) : 'null'}`,
    ];
    const encoded = `{${parts.join(',')}}`;
    const digest = crypto.createHash('sha256').update(encoded, 'utf8').digest();
    const raw64 = digest.readBigUInt64BE(0);
    const candidate = raw64 & maxSeed;
    if (!params.usedSeeds || !params.usedSeeds.has(candidate)) {
      if (params.usedSeeds) params.usedSeeds.add(candidate);
      return candidate;
    }
    attempt += 1;
  }
}

// --- Bitmasks BigInt (seguros para N >= 32, como Mega-Sena 1..60) ---

export function numbersToBitmask(numbers: readonly number[]): bigint {
  let mask = 0n;
  for (let i = 0; i < numbers.length; i += 1) {
    mask |= 1n << BigInt(numbers[i]);
  }
  return mask;
}

export function bigIntBitCount(value: bigint): number {
  let v = value;
  let count = 0;
  while (v > 0n) {
    v &= v - 1n;
    count += 1;
  }
  return count;
}

// --- PRNG isolado determinístico SplitMix64 com amostragem por rejeição sem viés ---

const UINT64_MASK = 0xffffffffffffffffn;
const UINT32_MASK = 0xffffffffn;

export class SplitMix64Rng {
  private state: bigint;

  constructor(seed: bigint) {
    this.state = seed & UINT64_MASK;
  }

  public nextUint64(): bigint {
    this.state = (this.state + 0x9e3779b97f4a7c15n) & UINT64_MASK;
    let z = this.state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & UINT64_MASK;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & UINT64_MASK;
    return z ^ (z >> 31n);
  }

  /**
   * Inteiro uniforme em [0, bound) sem viés de módulo (rejection sampling).
   */
  public nextInt(bound: number): number {
    if (bound <= 1) return 0;
    const b = BigInt(bound);
    const limit = 0x100000000n - (0x100000000n % b);
    while (true) {
      const r = this.nextUint64() & UINT32_MASK;
      if (r < limit) {
        return Number(r % b);
      }
    }
  }
}

export class LocalDrawSampler {
  private readonly rng: SplitMix64Rng;
  private readonly pool: Int32Array;
  private readonly universeSize: number;
  private readonly drawnCount: number;
  private readonly preserveOrder: boolean;

  constructor(params: {
    universeSize: number;
    drawnCount: number;
    seed: bigint;
    preserveOrder?: boolean;
  }) {
    this.universeSize = params.universeSize;
    this.drawnCount = params.drawnCount;
    this.preserveOrder = Boolean(params.preserveOrder);
    this.rng = new SplitMix64Rng(params.seed);
    this.pool = new Int32Array(params.universeSize);
    for (let i = 0; i < params.universeSize; i += 1) {
      this.pool[i] = i + 1;
    }
  }

  /**
   * Fisher-Yates parcial in-place: escreve `drawnCount` dezenas distintas em `out`.
   */
  public sampleInto(out: Int32Array): void {
    const pool = this.pool;
    const n = this.universeSize;
    const k = this.drawnCount;
    for (let i = 0; i < k; i += 1) {
      const j = i + this.rng.nextInt(n - i);
      const tmp = pool[i];
      pool[i] = pool[j];
      pool[j] = tmp;
      out[i] = pool[i];
    }
    if (!this.preserveOrder) {
      // Insertion sort rápido para k <= 20
      for (let i = 1; i < k; i += 1) {
        const key = out[i];
        let j = i - 1;
        while (j >= 0 && out[j] > key) {
          out[j + 1] = out[j];
          j -= 1;
        }
        out[j + 1] = key;
      }
    }
  }
}

// --- Resolução de seeds e marcos de observação ---

function generateCryptoSeed(): bigint {
  return crypto.randomBytes(8).readBigUInt64BE(0) & MAX_SEED_VALUE;
}

function resolveObservationPoints(
  numSimulations: number,
  requestedPoints?: number[]
): number[] {
  if (requestedPoints && requestedPoints.length > 0) {
    if (requestedPoints.length > MAX_HTTP_OBSERVATION_POINTS) {
      throw new LocalSimulationError(
        'LOCAL_SIMULATION_VALIDATION_ERROR',
        400,
        `observationPoints deve conter no máximo ${MAX_HTTP_OBSERVATION_POINTS} pontos.`
      );
    }
    const unique = new Set<number>();
    for (const pt of requestedPoints) {
      if (!Number.isInteger(pt) || pt < 1 || pt > numSimulations) {
        throw new LocalSimulationError(
          'LOCAL_SIMULATION_VALIDATION_ERROR',
          400,
          `Ponto de observação ${pt} deve estar entre 1 e ${numSimulations}.`
        );
      }
      unique.add(pt);
    }
    return Array.from(unique).sort((a, b) => a - b);
  }

  const pts: number[] = DEFAULT_OBSERVATION_MILESTONES.filter((m) => m <= numSimulations);
  if (pts.length === 0 || pts[pts.length - 1] !== numSimulations) {
    pts.push(numSimulations);
  }
  return Array.from(new Set(pts)).sort((a, b) => a - b);
}

function validateConfidenceLevel(level: number): number {
  if (!ALLOWED_CONFIDENCE_LEVELS.some((allowed) => Math.abs(allowed - level) < 1e-9)) {
    throw new LocalSimulationError(
      'LOCAL_SIMULATION_VALIDATION_ERROR',
      400,
      'confidenceLevel deve ser 0.90, 0.95 ou 0.99.'
    );
  }
  return level;
}

function resolveBatchSize(numSimulations: number, requested?: number): number {
  if (requested !== undefined) {
    if (!Number.isInteger(requested) || requested < 1 || requested > MAX_SIMULATION_BATCH_SIZE) {
      throw new LocalSimulationError(
        'LOCAL_SIMULATION_VALIDATION_ERROR',
        400,
        `batchSize deve estar entre 1 e ${MAX_SIMULATION_BATCH_SIZE}.`
      );
    }
    return Math.min(requested, numSimulations);
  }
  return Math.min(DEFAULT_LOCAL_BATCH_SIZE, numSimulations);
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function checkExecutionGuard(
  signal: AbortSignal | undefined,
  deadlineMs: number,
  maxDurationMs: number
): void {
  if (signal?.aborted) {
    const reason = signal.reason;
    if (reason instanceof ClientDisconnectedError || reason instanceof ConcurrencyLeaseLostError) {
      throw reason;
    }
    throw new LocalSimulationError(
      'LOCAL_SIMULATION_ABORTED',
      499,
      'Simulação local cancelada pelo usuário ou pelo controle de execução.',
      { cause: reason }
    );
  }
  if (Date.now() > deadlineMs) {
    throw new LocalSimulationError(
      'LOCAL_SIMULATION_TIMEOUT',
      504,
      `Simulação local excedeu o tempo limite de ${maxDurationMs}ms. Reduza o volume de simulações ou tente novamente.`
    );
  }
}

// --- Assinatura SHA-256 de reprodutibilidade ---

function computeLocalReproducibilitySignature(params: {
  lotteryCode: string;
  spec: SupportedLotterySpec;
  numSimulations: number;
  batchSize: number;
  seed: bigint;
  chosenCount: number | null;
  referenceBet: number[] | null;
  referenceBetMode: string;
  considerOrder: boolean;
  confidenceLevel: number;
  observationPoints: number[];
}): string {
  const payload = {
    environment: {
      runtime: 'nodejs',
      node_version: process.version,
      rng_algorithm: LOCAL_RNG_ALGORITHM,
      rng_generator_id: LOCAL_RNG_GENERATOR_ID,
    },
    engine_version: LOCAL_MONTE_CARLO_ENGINE_VERSION,
    math_rules: {
      lottery_code: params.spec.code,
      math_model_type: params.spec.mathModelType,
      universe_size: params.spec.universeSize,
      drawn_count: params.spec.drawnCount,
      min_numbers_to_choose: params.spec.minNumbersToChoose,
      max_numbers_to_choose: params.spec.maxNumbersToChoose,
      official_prize_hits: [...params.spec.officialPrizeHits],
      sampling_without_replacement: true,
      hypergeometric_exact: true,
    },
    simulation_parameters: {
      lottery_code: params.lotteryCode,
      universe_size: params.spec.universeSize,
      drawn_count: params.spec.drawnCount,
      num_simulations: params.numSimulations,
      batch_size: params.batchSize,
      seed: params.seed.toString(),
      chosen_count: params.chosenCount,
      reference_bet: params.referenceBet,
      reference_bet_mode: params.referenceBetMode,
      consider_order: params.considerOrder,
      confidence_level: params.confidenceLevel,
      observation_points: params.observationPoints,
    },
  };
  return crypto.createHash('sha256').update(canonicalJsonStringify(payload), 'utf8').digest('hex');
}

// --- Relatórios de frequência, paridade, acertos e convergência ---

function buildNumberFrequencies(params: {
  numberCounts: Int32Array | number[];
  universeSize: number;
  drawnCount: number;
  numSimulations: number;
  confidenceLevel: number;
}) {
  const { numberCounts, universeSize, drawnCount, numSimulations, confidenceLevel } = params;
  const theoProb = drawnCount / universeSize;
  const theoSe = Math.sqrt((theoProb * (1 - theoProb)) / numSimulations);
  const items = [];

  for (let num = 1; num <= universeSize; num += 1) {
    const cnt = Number(numberCounts[num]);
    const simFreq = cnt / numSimulations;
    const absDiff = simFreq - theoProb;
    const relDiffPct = theoProb > 0 ? (absDiff / theoProb) * 100 : null;
    const ci = computeBinomialCi({
      successes: cnt,
      trials: numSimulations,
      theoreticalProbability: theoProb,
      confidenceLevel,
    });
    items.push({
      number: num,
      simulated_count: cnt,
      simulated_frequency: simFreq,
      simulated_percentage: simFreq * 100,
      expected_count: numSimulations * theoProb,
      theoretical_probability: theoProb,
      theoretical_percentage: theoProb * 100,
      absolute_difference: absDiff,
      relative_difference_pct: relDiffPct,
      theoretical_standard_error: theoSe,
      empirical_standard_error: Math.sqrt((simFreq * (1 - simFreq)) / numSimulations),
      confidence_interval: ci,
    });
  }
  return items;
}

function buildPositionalFrequencies(params: {
  positionalCounts: Int32Array[];
  universeSize: number;
  drawnCount: number;
  numSimulations: number;
}) {
  const { positionalCounts, universeSize, drawnCount, numSimulations } = params;
  const theoProb = 1 / universeSize;
  const theoSe = Math.sqrt((theoProb * (1 - theoProb)) / numSimulations);
  const groups = [];
  for (let pos = 0; pos < drawnCount; pos += 1) {
    const counts = positionalCounts[pos];
    const entries = [];
    for (let num = 1; num <= universeSize; num += 1) {
      const cnt = counts[num];
      const simFreq = cnt / numSimulations;
      entries.push({
        number: num,
        simulated_count: cnt,
        simulated_frequency: simFreq,
        theoretical_probability: theoProb,
        absolute_difference: simFreq - theoProb,
        theoretical_standard_error: theoSe,
      });
    }
    groups.push({ position: pos + 1, entries });
  }
  return groups;
}

function buildParityDistribution(params: {
  evenCounts: Int32Array | number[];
  universeSize: number;
  drawnCount: number;
  numSimulations: number;
  confidenceLevel: number;
}) {
  const { evenCounts, universeSize, drawnCount, numSimulations, confidenceLevel } = params;
  const nEven = Math.floor(universeSize / 2);
  const nOdd = universeSize - nEven;
  const totalSpace = combBigInt(universeSize, drawnCount);
  const rows = [];

  for (let e = 0; e <= drawnCount; e += 1) {
    const o = drawnCount - e;
    const cnt = Number(evenCounts[e]);
    const simFreq = cnt / numSimulations;
    const isImpossible = !(e <= nEven && o <= nOdd);
    const theoProb = isImpossible
      ? 0
      : bigIntRatioToNumber(combBigInt(nEven, e) * combBigInt(nOdd, o), totalSpace);
    const absDiff = simFreq - theoProb;
    const relDiffPct = theoProb > 0 ? (absDiff / theoProb) * 100 : null;
    const ci = computeBinomialCi({
      successes: cnt,
      trials: numSimulations,
      theoreticalProbability: isImpossible ? null : theoProb,
      confidenceLevel,
    });
    rows.push({
      even_count: e,
      odd_count: o,
      is_impossible: isImpossible,
      simulated_count: cnt,
      simulated_frequency: simFreq,
      simulated_percentage: simFreq * 100,
      theoretical_probability: theoProb,
      theoretical_percentage: theoProb * 100,
      absolute_difference: absDiff,
      relative_difference_pct: relDiffPct,
      theoretical_standard_error: Math.sqrt((theoProb * (1 - theoProb)) / numSimulations),
      empirical_standard_error: Math.sqrt((simFreq * (1 - simFreq)) / numSimulations),
      confidence_interval: ci,
    });
  }
  return rows;
}

function buildHitDistributionAndComparison(params: {
  spec: SupportedLotterySpec;
  chosenCount: number;
  hitCounts: Int32Array | number[];
  numSimulations: number;
  confidenceLevel: number;
}) {
  const { spec, chosenCount, hitCounts, numSimulations, confidenceLevel } = params;
  const { universeSize, drawnCount, officialPrizeHits } = spec;
  const prizeSet = new Set(officialPrizeHits);
  const isSimpleBet = chosenCount === drawnCount;
  const maxHits = Math.min(drawnCount, chosenCount);

  const rows = [];
  let l1Error = 0;
  let maxAbsDiff = 0;
  let chiSquareStat = 0;
  let validChiBins = 0;
  let cochranOk = true;

  for (let r = 0; r <= maxHits; r += 1) {
    const detail = hypergeometricHitDetailLocal(universeSize, drawnCount, chosenCount, r);
    const theoProb = detail.probability;
    const cnt = Number(hitCounts[r]);
    const simFreq = cnt / numSimulations;
    const absDiff = simFreq - theoProb;
    const relDiffPct = theoProb > 0 ? (absDiff / theoProb) * 100 : null;
    const theoSe = Math.sqrt((theoProb * (1 - theoProb)) / numSimulations);
    const empSe = Math.sqrt((simFreq * (1 - simFreq)) / numSimulations);

    l1Error += Math.abs(absDiff);
    if (Math.abs(absDiff) > maxAbsDiff) maxAbsDiff = Math.abs(absDiff);

    const expectedCount = numSimulations * theoProb;
    if (!detail.is_impossible && theoProb > 0) {
      validChiBins += 1;
      if (expectedCount < 5) cochranOk = false;
      chiSquareStat += ((cnt - expectedCount) ** 2) / expectedCount;
    }

    const ci = computeBinomialCi({
      successes: cnt,
      trials: numSimulations,
      theoreticalProbability: detail.is_impossible ? null : theoProb,
      confidenceLevel,
    });

    rows.push({
      hits: r,
      is_impossible: detail.is_impossible,
      simulated_count: cnt,
      simulated_frequency: simFreq,
      simulated_percentage: simFreq * 100,
      expected_count: expectedCount,
      theoretical_probability: theoProb,
      theoretical_percentage: theoProb * 100,
      theoretical_exact_fraction: `${detail.exact_numerator} / ${detail.exact_denominator}`,
      theoretical_scientific_notation: detail.scientific_notation,
      absolute_difference: absDiff,
      relative_difference_pct: relDiffPct,
      theoretical_standard_error: theoSe,
      empirical_standard_error: empSe,
      confidence_interval: ci,
      is_official_prize_hit_count_for_simple_bet: isSimpleBet ? prizeSet.has(r) : null,
    });
  }

  const clarification =
    'Os valores acima medem exatamente quantas dezenas do sorteio coincidiram com a aposta analisada (X = r acertos). ' +
    (isSimpleBet
      ? 'Para aposta simples, r corresponde diretamente às faixas de acerto da modalidade.'
      : 'Para aposta múltipla (k > s), r representa acertos no volante como um todo, o que gera múltiplas apostas simples embutidas e não deve ser confundido com 1:1 de prêmio.');

  return {
    rows,
    summary: {
      chosen_count: chosenCount,
      drawn_count: drawnCount,
      universe_size: universeSize,
      total_variation_distance: 0.5 * l1Error,
      l1_error: l1Error,
      max_absolute_difference: maxAbsDiff,
      chi_square_goodness_of_fit: validChiBins > 1 ? chiSquareStat : null,
      chi_square_degrees_of_freedom: validChiBins > 1 ? Math.max(0, validChiBins - 1) : null,
      cochran_rule_satisfied: validChiBins > 1 ? cochranOk : false,
      hit_vs_prize_clarification: clarification,
    },
  };
}

interface ConvergenceCheckpointItem {
  [key: string]: unknown;
  simulations_completed: number;
  number_uniformity: {
    theoretical_marginal_probability: number;
    max_absolute_difference: number;
    mean_absolute_difference: number;
  };
  draw_sum: {
    observed_mean: number;
    theoretical_mean: number;
    absolute_difference: number;
  };
  parity: {
    observed_even_proportion: number;
    theoretical_even_proportion: number;
    absolute_difference: number;
  };
  hit_distribution: {
    total_variation_distance: number;
    l1_error: number;
    max_absolute_difference: number;
    by_hits: Array<{
      hits: number;
      simulated_count: number;
      observed_frequency: number;
      theoretical_probability: number;
      absolute_difference: number;
      relative_difference_pct: number | null;
      theoretical_standard_error: number;
      confidence_interval: BinomialConfidenceIntervalResult;
    }>;
  } | null;
}

class LocalConvergenceTracker {
  private readonly spec: SupportedLotterySpec;
  private readonly chosenCount: number | null;
  private readonly confidenceLevel: number;
  private readonly theoNumberProb: number;
  private readonly theoMeanSum: number;
  private readonly theoEvenRatio: number;
  private readonly hitDetails: ReturnType<typeof hypergeometricHitDetailLocal>[];
  public readonly checkpoints: ConvergenceCheckpointItem[] = [];

  constructor(spec: SupportedLotterySpec, chosenCount: number | null, confidenceLevel: number) {
    this.spec = spec;
    this.chosenCount = chosenCount;
    this.confidenceLevel = confidenceLevel;
    this.theoNumberProb = spec.drawnCount / spec.universeSize;
    this.theoMeanSum = (spec.drawnCount * (spec.universeSize + 1)) / 2;
    this.theoEvenRatio = Math.floor(spec.universeSize / 2) / spec.universeSize;
    this.hitDetails = [];
    if (chosenCount !== null) {
      const maxHits = Math.min(spec.drawnCount, chosenCount);
      for (let r = 0; r <= maxHits; r += 1) {
        this.hitDetails.push(
          hypergeometricHitDetailLocal(spec.universeSize, spec.drawnCount, chosenCount, r)
        );
      }
    }
  }

  public record(params: {
    simulationsCompleted: number;
    numberCounts: Int32Array | number[];
    totalSumAcc: number;
    totalEvensAcc: number;
    hitCounts: Int32Array | number[] | null;
  }): void {
    const n = params.simulationsCompleted;
    const u = this.spec.universeSize;
    let maxNumAbsDiff = 0;
    let sumNumAbsDiff = 0;
    for (let num = 1; num <= u; num += 1) {
      const freq = Number(params.numberCounts[num]) / n;
      const diff = Math.abs(freq - this.theoNumberProb);
      sumNumAbsDiff += diff;
      if (diff > maxNumAbsDiff) maxNumAbsDiff = diff;
    }
    const meanNumAbsDiff = sumNumAbsDiff / u;

    const obsMeanSum = params.totalSumAcc / n;
    const obsEvenRatio = params.totalEvensAcc / (n * this.spec.drawnCount);

    let hitMetrics: ConvergenceCheckpointItem['hit_distribution'] = null;
    if (this.chosenCount !== null && params.hitCounts !== null) {
      const maxHits = Math.min(this.spec.drawnCount, this.chosenCount);
      let l1Err = 0;
      let maxHitAbsDiff = 0;
      const trackedTiers = [];
      for (let r = 0; r <= maxHits; r += 1) {
        const det = this.hitDetails[r];
        const theoR = det.probability;
        const cntR = Number(params.hitCounts[r]);
        const simR = cntR / n;
        const diffR = simR - theoR;
        const absDiffR = Math.abs(diffR);
        l1Err += absDiffR;
        if (absDiffR > maxHitAbsDiff) maxHitAbsDiff = absDiffR;
        if (!det.is_impossible) {
          trackedTiers.push({
            hits: r,
            simulated_count: cntR,
            observed_frequency: simR,
            theoretical_probability: theoR,
            absolute_difference: diffR,
            relative_difference_pct: theoR > 0 ? (diffR / theoR) * 100 : null,
            theoretical_standard_error: Math.sqrt((theoR * (1 - theoR)) / n),
            confidence_interval: computeBinomialCi({
              successes: cntR,
              trials: n,
              theoreticalProbability: theoR,
              confidenceLevel: this.confidenceLevel,
            }),
          });
        }
      }
      hitMetrics = {
        total_variation_distance: 0.5 * l1Err,
        l1_error: l1Err,
        max_absolute_difference: maxHitAbsDiff,
        by_hits: trackedTiers,
      };
    }

    this.checkpoints.push({
      simulations_completed: n,
      number_uniformity: {
        theoretical_marginal_probability: this.theoNumberProb,
        max_absolute_difference: maxNumAbsDiff,
        mean_absolute_difference: meanNumAbsDiff,
      },
      draw_sum: {
        observed_mean: obsMeanSum,
        theoretical_mean: this.theoMeanSum,
        absolute_difference: Math.abs(obsMeanSum - this.theoMeanSum),
      },
      parity: {
        observed_even_proportion: obsEvenRatio,
        theoretical_even_proportion: this.theoEvenRatio,
        absolute_difference: Math.abs(obsEvenRatio - this.theoEvenRatio),
      },
      hit_distribution: hitMetrics,
    });
  }

  public buildReport() {
    const summary: Record<string, unknown> = {
      checkpoints_count: this.checkpoints.length,
      observation_points: this.checkpoints.map((cp) => cp.simulations_completed),
      converged_guaranteed: false,
    };
    if (this.checkpoints.length > 0) {
      const first = this.checkpoints[0];
      const last = this.checkpoints[this.checkpoints.length - 1];
      summary.expected_se_scaling_factor = Math.sqrt(
        first.simulations_completed / last.simulations_completed
      );
      summary.initial_mean_number_abs_diff = first.number_uniformity.mean_absolute_difference;
      summary.final_mean_number_abs_diff = last.number_uniformity.mean_absolute_difference;
      summary.initial_max_number_abs_diff = first.number_uniformity.max_absolute_difference;
      summary.final_max_number_abs_diff = last.number_uniformity.max_absolute_difference;
      if (first.hit_distribution && last.hit_distribution) {
        summary.initial_hit_tvd = first.hit_distribution.total_variation_distance;
        summary.final_hit_tvd = last.hit_distribution.total_variation_distance;
        summary.initial_hit_max_abs_diff = first.hit_distribution.max_absolute_difference;
        summary.final_hit_max_abs_diff = last.hit_distribution.max_absolute_difference;
      }
    }
    return {
      summary,
      checkpoints: this.checkpoints,
      convergence_disclaimer: CONVERGENCE_DISCLAIMER,
    };
  }
}

// --- Normalização e validação de apostas ---

function normalizeAndValidateBet(
  rawBet: readonly number[],
  spec: SupportedLotterySpec,
  label: string
): number[] {
  if (rawBet.length < spec.minNumbersToChoose || rawBet.length > spec.maxNumbersToChoose) {
    throw new LocalSimulationError(
      'LOCAL_SIMULATION_VALIDATION_ERROR',
      400,
      `${label}: quantidade de dezenas (${rawBet.length}) fora dos limites [${spec.minNumbersToChoose}..${spec.maxNumbersToChoose}] de ${spec.code}.`
    );
  }
  const seen = new Set<number>();
  for (const num of rawBet) {
    if (!Number.isInteger(num) || num < 1 || num > spec.universeSize) {
      throw new LocalSimulationError(
        'LOCAL_SIMULATION_VALIDATION_ERROR',
        400,
        `${label}: dezena ${num} fora do intervalo [1..${spec.universeSize}].`
      );
    }
    if (seen.has(num)) {
      throw new LocalSimulationError(
        'LOCAL_SIMULATION_VALIDATION_ERROR',
        400,
        `${label}: dezena ${num} repetida.`
      );
    }
    seen.add(num);
  }
  return Array.from(seen).sort((a, b) => a - b);
}

interface NormalizedConfig {
  name: string;
  chosenCount: number;
  referenceBet: number[];
  referenceBetMode: 'explicit_reference_bet' | 'canonical_subset_by_symmetry';
  betLookup: Uint8Array;
  hitCounts: Int32Array;
  maxHits: number;
}

function normalizeConfigurations(
  rawConfigs: ReadonlyArray<{ name: string; chosenCount?: number; referenceBet?: number[] }>,
  spec: SupportedLotterySpec
): NormalizedConfig[] {
  if (rawConfigs.length < 1 || rawConfigs.length > MAX_COMPARE_CONFIGURATIONS) {
    throw new LocalSimulationError(
      'LOCAL_SIMULATION_VALIDATION_ERROR',
      400,
      `Informe entre 1 e ${MAX_COMPARE_CONFIGURATIONS} configurações.`
    );
  }
  const seenNames = new Set<string>();
  return rawConfigs.map((cfg, idx) => {
    const name = cfg.name.trim();
    if (!name) {
      throw new LocalSimulationError(
        'LOCAL_SIMULATION_VALIDATION_ERROR',
        400,
        `Configuração #${idx + 1}: name não pode ser vazio.`
      );
    }
    const normName = name.toLowerCase();
    if (seenNames.has(normName)) {
      throw new LocalSimulationError(
        'LOCAL_SIMULATION_VALIDATION_ERROR',
        400,
        `Nome de configuração duplicado: "${name}".`
      );
    }
    seenNames.add(normName);

    let chosenCount: number;
    let referenceBet: number[];
    let mode: NormalizedConfig['referenceBetMode'];

    if (cfg.referenceBet !== undefined) {
      referenceBet = normalizeAndValidateBet(cfg.referenceBet, spec, `Configuração "${name}"`);
      chosenCount = referenceBet.length;
      if (cfg.chosenCount !== undefined && cfg.chosenCount !== chosenCount) {
        throw new LocalSimulationError(
          'LOCAL_SIMULATION_VALIDATION_ERROR',
          400,
          `Configuração "${name}": chosenCount (${cfg.chosenCount}) diverge de referenceBet (${chosenCount}).`
        );
      }
      mode = 'explicit_reference_bet';
    } else if (cfg.chosenCount !== undefined) {
      if (
        !Number.isInteger(cfg.chosenCount) ||
        cfg.chosenCount < spec.minNumbersToChoose ||
        cfg.chosenCount > spec.maxNumbersToChoose
      ) {
        throw new LocalSimulationError(
          'LOCAL_SIMULATION_VALIDATION_ERROR',
          400,
          `Configuração "${name}": chosenCount (${cfg.chosenCount}) fora de [${spec.minNumbersToChoose}..${spec.maxNumbersToChoose}].`
        );
      }
      chosenCount = cfg.chosenCount;
      referenceBet = Array.from({ length: chosenCount }, (_, i) => i + 1);
      mode = 'canonical_subset_by_symmetry';
    } else {
      throw new LocalSimulationError(
        'LOCAL_SIMULATION_VALIDATION_ERROR',
        400,
        `Configuração "${name}" deve informar chosenCount e/ou referenceBet.`
      );
    }

    const betLookup = new Uint8Array(spec.universeSize + 1);
    for (const num of referenceBet) betLookup[num] = 1;
    const maxHits = Math.min(spec.drawnCount, chosenCount);

    return {
      name,
      chosenCount,
      referenceBet,
      referenceBetMode: mode,
      betLookup,
      hitCounts: new Int32Array(maxHits + 1),
      maxHits,
    };
  });
}

function buildPublicModalityContextSummary(ctx: ValidatedSimulationModalityContext) {
  return {
    lotteryId: ctx.lotteryId,
    lotteryCode: ctx.lotteryCode,
    lotteryName: ctx.lotteryName,
    ruleVersionId: ctx.ruleVersionId,
    ruleVersionNumber: ctx.ruleVersionNumber,
    ruleValidFrom: ctx.ruleValidFrom,
    ruleValidTo: ctx.ruleValidTo,
    referenceDate: ctx.referenceDate,
    universeMin: ctx.universeMin,
    universeMax: ctx.universeMax,
    universeSize: ctx.universeSize,
    drawnCount: ctx.drawnCount,
    minNumbersToChoose: ctx.minNumbersToChoose,
    maxNumbersToChoose: ctx.maxNumbersToChoose,
    mathModelType: ctx.mathModelType,
    simpleBetPriceCents: ctx.simpleBetPriceCents,
    tariffVersionId: ctx.tariffVersionId,
    tariffIsVerified: ctx.tariffIsVerified,
    officialSource: ctx.officialSource,
  };
}

// --- 1. Simulação Monte Carlo Unitária Local ---

export async function runLocalMonteCarloSimulation(params: {
  modality: ValidatedSimulationModalityContext;
  input: PublicMonteCarloSimulateRequest;
  signal?: AbortSignal;
  maxDurationMs?: number;
}) {
  const { modality, input } = params;
  const spec = getSupportedLocalSpec(modality.lotteryCode);

  if (
    !Number.isInteger(input.numSimulations) ||
    input.numSimulations < 1 ||
    input.numSimulations > MAX_HTTP_SYNC_SINGLE_SIMULATIONS
  ) {
    throw new LocalSimulationError(
      'LOCAL_SIMULATION_VALIDATION_ERROR',
      400,
      `numSimulations deve estar entre 1 e ${MAX_HTTP_SYNC_SINGLE_SIMULATIONS}.`
    );
  }

  const confidenceLevel = validateConfidenceLevel(input.confidenceLevel ?? 0.95);
  const batchSize = resolveBatchSize(input.numSimulations, input.batchSize);
  const observationPoints = resolveObservationPoints(input.numSimulations, input.observationPoints);
  const maxDurationMs = params.maxDurationMs ?? DEFAULT_LOCAL_MAX_DURATION_MS;
  const deadlineMs = Date.now() + maxDurationMs;

  const seedAutoGenerated = input.seed === undefined;
  const seedBig = input.seed !== undefined ? BigInt(input.seed) : generateCryptoSeed();
  if (seedBig < 0n || seedBig > MAX_SEED_VALUE) {
    throw new LocalSimulationError(
      'LOCAL_SIMULATION_VALIDATION_ERROR',
      400,
      `seed deve estar entre 0 e ${MAX_SEED_VALUE.toString()}.`
    );
  }

  let chosenCount: number | null = null;
  let referenceBet: number[] | null = null;
  let referenceBetMode = 'none';
  let betLookup: Uint8Array | null = null;
  let hitCounts: Int32Array | null = null;

  if (input.referenceBet !== undefined) {
    referenceBet = normalizeAndValidateBet(input.referenceBet, spec, 'Simulação');
    chosenCount = referenceBet.length;
    if (input.chosenCount !== undefined && input.chosenCount !== chosenCount) {
      throw new LocalSimulationError(
        'LOCAL_SIMULATION_VALIDATION_ERROR',
        400,
        `chosenCount (${input.chosenCount}) diverge do tamanho de referenceBet (${chosenCount}).`
      );
    }
    referenceBetMode = 'explicit_reference_bet';
  } else if (input.chosenCount !== undefined) {
    if (
      !Number.isInteger(input.chosenCount) ||
      input.chosenCount < spec.minNumbersToChoose ||
      input.chosenCount > spec.maxNumbersToChoose
    ) {
      throw new LocalSimulationError(
        'LOCAL_SIMULATION_VALIDATION_ERROR',
        400,
        `chosenCount (${input.chosenCount}) fora dos limites [${spec.minNumbersToChoose}..${spec.maxNumbersToChoose}].`
      );
    }
    chosenCount = input.chosenCount;
    referenceBet = Array.from({ length: chosenCount }, (_, i) => i + 1);
    referenceBetMode = 'canonical_subset_by_symmetry';
  }

  if (referenceBet !== null && chosenCount !== null) {
    betLookup = new Uint8Array(spec.universeSize + 1);
    for (const num of referenceBet) betLookup[num] = 1;
    hitCounts = new Int32Array(Math.min(spec.drawnCount, chosenCount) + 1);
  }

  const executionId = crypto.randomUUID();
  const executedAtUtc = new Date().toISOString();
  const startedNs = process.hrtime.bigint();
  const baselineHeap = input.trackMemory ? process.memoryUsage().heapUsed : 0;
  let peakHeapDelta = 0;

  const sampler = new LocalDrawSampler({
    universeSize: spec.universeSize,
    drawnCount: spec.drawnCount,
    seed: seedBig,
    preserveOrder: input.considerOrder,
  });

  const numberCounts = new Int32Array(spec.universeSize + 1);
  const positionalCounts = input.considerOrder
    ? Array.from({ length: spec.drawnCount }, () => new Int32Array(spec.universeSize + 1))
    : null;
  const evenCounts = new Int32Array(spec.drawnCount + 1);

  let maxPossibleSum = 0;
  for (let x = spec.universeSize - spec.drawnCount + 1; x <= spec.universeSize; x += 1) {
    maxPossibleSum += x;
  }
  const sumCounts = new Int32Array(maxPossibleSum + 1);
  const drawBuf = new Int32Array(spec.drawnCount);

  const tracker = new LocalConvergenceTracker(spec, chosenCount, confidenceLevel);
  let obsIdx = 0;
  let nextMilestone: number | null = observationPoints[0] ?? null;
  let processed = 0;
  let batchesExecuted = 0;
  let totalSumAcc = 0;
  let totalEvensAcc = 0;

  const k = spec.drawnCount;

  while (processed < input.numSimulations) {
    checkExecutionGuard(params.signal, deadlineMs, maxDurationMs);
    batchesExecuted += 1;
    const remaining = input.numSimulations - processed;
    const currentBatchSize = Math.min(batchSize, remaining);
    const batchEnd = processed + currentBatchSize;

    while (processed < batchEnd) {
      const targetEnd =
        nextMilestone !== null && nextMilestone < batchEnd ? nextMilestone : batchEnd;

      if (positionalCounts !== null && betLookup !== null && hitCounts !== null) {
        for (; processed < targetEnd; processed += 1) {
          sampler.sampleInto(drawBuf);
          let dSum = 0;
          let evens = 0;
          let hits = 0;
          for (let pos = 0; pos < k; pos += 1) {
            const x = drawBuf[pos];
            numberCounts[x] += 1;
            positionalCounts[pos][x] += 1;
            dSum += x;
            if ((x & 1) === 0) evens += 1;
            if (betLookup[x]) hits += 1;
          }
          sumCounts[dSum] += 1;
          evenCounts[evens] += 1;
          hitCounts[hits] += 1;
          totalSumAcc += dSum;
          totalEvensAcc += evens;
        }
      } else if (positionalCounts !== null) {
        for (; processed < targetEnd; processed += 1) {
          sampler.sampleInto(drawBuf);
          let dSum = 0;
          let evens = 0;
          for (let pos = 0; pos < k; pos += 1) {
            const x = drawBuf[pos];
            numberCounts[x] += 1;
            positionalCounts[pos][x] += 1;
            dSum += x;
            if ((x & 1) === 0) evens += 1;
          }
          sumCounts[dSum] += 1;
          evenCounts[evens] += 1;
          totalSumAcc += dSum;
          totalEvensAcc += evens;
        }
      } else if (betLookup !== null && hitCounts !== null) {
        for (; processed < targetEnd; processed += 1) {
          sampler.sampleInto(drawBuf);
          let dSum = 0;
          let evens = 0;
          let hits = 0;
          for (let pos = 0; pos < k; pos += 1) {
            const x = drawBuf[pos];
            numberCounts[x] += 1;
            dSum += x;
            if ((x & 1) === 0) evens += 1;
            if (betLookup[x]) hits += 1;
          }
          sumCounts[dSum] += 1;
          evenCounts[evens] += 1;
          hitCounts[hits] += 1;
          totalSumAcc += dSum;
          totalEvensAcc += evens;
        }
      } else {
        for (; processed < targetEnd; processed += 1) {
          sampler.sampleInto(drawBuf);
          let dSum = 0;
          let evens = 0;
          for (let pos = 0; pos < k; pos += 1) {
            const x = drawBuf[pos];
            numberCounts[x] += 1;
            dSum += x;
            if ((x & 1) === 0) evens += 1;
          }
          sumCounts[dSum] += 1;
          evenCounts[evens] += 1;
          totalSumAcc += dSum;
          totalEvensAcc += evens;
        }
      }

      if (nextMilestone !== null && processed === nextMilestone) {
        tracker.record({
          simulationsCompleted: processed,
          numberCounts,
          totalSumAcc,
          totalEvensAcc,
          hitCounts,
        });
        obsIdx += 1;
        nextMilestone = obsIdx < observationPoints.length ? observationPoints[obsIdx] : null;
      }
    }

    if (input.trackMemory) {
      const delta = process.memoryUsage().heapUsed - baselineHeap;
      if (delta > peakHeapDelta) peakHeapDelta = delta;
    }

    if (processed < input.numSimulations) {
      await yieldToEventLoop();
    }
  }

  const elapsedSeconds = Math.max(
    Number(process.hrtime.bigint() - startedNs) / 1e9,
    0.000001
  );

  const [sumTheoMean, sumTheoStd] = computeTheoreticalSumMoments(spec.universeSize, spec.drawnCount);
  const evenTheoMean = spec.drawnCount * (Math.floor(spec.universeSize / 2) / spec.universeSize);
  const evenTheoStd = Math.sqrt(
    spec.drawnCount *
      (Math.floor(spec.universeSize / 2) / spec.universeSize) *
      (1 - Math.floor(spec.universeSize / 2) / spec.universeSize) *
      ((spec.universeSize - spec.drawnCount) / Math.max(1, spec.universeSize - 1))
  );

  const sumStatistics = summarizeIntegerHistogram(sumCounts, input.numSimulations, {
    theoreticalMean: sumTheoMean,
    theoreticalStdDev: sumTheoStd,
  });
  const evenCountStatistics = summarizeIntegerHistogram(evenCounts, input.numSimulations, {
    theoreticalMean: evenTheoMean,
    theoreticalStdDev: evenTheoStd,
  });

  let hitDistribution = null;
  let hitStatistics = null;
  let theoreticalComparison = null;
  if (chosenCount !== null && hitCounts !== null) {
    const builtHits = buildHitDistributionAndComparison({
      spec,
      chosenCount,
      hitCounts,
      numSimulations: input.numSimulations,
      confidenceLevel,
    });
    hitDistribution = builtHits.rows;
    theoreticalComparison = builtHits.summary;
    const [hitTheoMean, hitTheoStd] = computeTheoreticalHitMoments(
      spec.universeSize,
      spec.drawnCount,
      chosenCount
    );
    hitStatistics = summarizeIntegerHistogram(hitCounts, input.numSimulations, {
      theoreticalMean: hitTheoMean,
      theoreticalStdDev: hitTheoStd,
    });
  }

  const totalDrawSpace = exactCombinationCount(spec.universeSize, spec.drawnCount);
  const signature = computeLocalReproducibilitySignature({
    lotteryCode: spec.code,
    spec,
    numSimulations: input.numSimulations,
    batchSize,
    seed: seedBig,
    chosenCount,
    referenceBet: referenceBetMode === 'explicit_reference_bet' ? referenceBet : null,
    referenceBetMode,
    considerOrder: input.considerOrder,
    confidenceLevel,
    observationPoints,
  });

  const seedStr = seedBig.toString();

  return {
    execution_source: 'nodejs_local_engine' as const,
    runtime: 'nodejs',
    seedText: seedStr,
    modalityContext: buildPublicModalityContextSummary(modality),
    metadata: {
      execution_id: executionId,
      lottery_code: spec.code,
      num_simulations: input.numSimulations,
      batch_size: batchSize,
      batches_executed: batchesExecuted,
      seed: seedStr,
      seed_auto_generated: seedAutoGenerated,
      executed_at_utc: executedAtUtc,
      engine_version: LOCAL_MONTE_CARLO_ENGINE_VERSION,
      python_version: `Node.js ${process.version}`,
      python_implementation: 'V8/Node.js',
      rng_algorithm: LOCAL_RNG_ALGORITHM,
      rng_generator_id: LOCAL_RNG_GENERATOR_ID,
      execution_time_seconds: elapsedSeconds,
      simulations_per_second: Math.round(input.numSimulations / elapsedSeconds),
      peak_traced_memory_bytes: input.trackMemory ? Math.max(0, Math.round(peakHeapDelta)) : 0,
      config: {
        lottery_code: spec.code,
        universe_size: spec.universeSize,
        drawn_count: spec.drawnCount,
        num_simulations: input.numSimulations,
        batch_size: batchSize,
        seed: seedStr,
        seed_auto_generated: seedAutoGenerated,
        chosen_count: chosenCount,
        reference_bet: referenceBetMode === 'explicit_reference_bet' ? referenceBet : null,
        reference_bet_mode: referenceBetMode,
        consider_order: input.considerOrder,
        confidence_level: confidenceLevel,
        observation_points: observationPoints,
      },
      mathematical_parameters: {
        lottery_code: spec.code,
        universe_size: spec.universeSize,
        drawn_count: spec.drawnCount,
        total_draw_space_combinations: totalDrawSpace.toString(),
        order_matters: input.considerOrder,
        sampling_without_replacement: true,
      },
      reproducibility_signature: signature,
      reproducibility_notice: REPRODUCIBILITY_NOTICE,
      independence_axiom_notice: INDEPENDENCE_AXIOM_STATEMENT,
      monte_carlo_disclaimer: MONTE_CARLO_DISCLAIMER,
    },
    number_frequencies: buildNumberFrequencies({
      numberCounts,
      universeSize: spec.universeSize,
      drawnCount: spec.drawnCount,
      numSimulations: input.numSimulations,
      confidenceLevel,
    }),
    positional_frequencies: positionalCounts
      ? buildPositionalFrequencies({
          positionalCounts,
          universeSize: spec.universeSize,
          drawnCount: spec.drawnCount,
          numSimulations: input.numSimulations,
        })
      : null,
    parity_distribution: buildParityDistribution({
      evenCounts,
      universeSize: spec.universeSize,
      drawnCount: spec.drawnCount,
      numSimulations: input.numSimulations,
      confidenceLevel,
    }),
    sum_statistics: sumStatistics,
    even_count_statistics: evenCountStatistics,
    hit_distribution: hitDistribution,
    hit_statistics: hitStatistics,
    theoretical_comparison: theoreticalComparison,
    convergence_report: tracker.buildReport(),
  };
}

// --- 2. Comparador de Configurações Monte Carlo Local ---

export async function compareLocalGameConfigurations(params: {
  modality: ValidatedSimulationModalityContext;
  input: PublicMonteCarloCompareRequest;
  signal?: AbortSignal;
  maxDurationMs?: number;
}) {
  const { modality, input } = params;
  const spec = getSupportedLocalSpec(modality.lotteryCode);

  if (
    !Number.isInteger(input.numSimulations) ||
    input.numSimulations < 1 ||
    input.numSimulations > MAX_HTTP_SYNC_COMPARE_SIMULATIONS
  ) {
    throw new LocalSimulationError(
      'LOCAL_SIMULATION_VALIDATION_ERROR',
      400,
      `numSimulations no comparador deve estar entre 1 e ${MAX_HTTP_SYNC_COMPARE_SIMULATIONS}.`
    );
  }

  if (
    input.independentStreams &&
    input.numSimulations * input.configurations.length > MAX_HTTP_SYNC_INDEPENDENT_WORK
  ) {
    throw new LocalSimulationError(
      'LOCAL_SIMULATION_VALIDATION_ERROR',
      400,
      `Para independentStreams=true, numSimulations × configurações não pode exceder ${MAX_HTTP_SYNC_INDEPENDENT_WORK}.`
    );
  }

  const configs = normalizeConfigurations(input.configurations, spec);
  const confidenceLevel = validateConfidenceLevel(input.confidenceLevel ?? 0.95);
  const batchSize = resolveBatchSize(input.numSimulations, input.batchSize);
  const observationPoints = resolveObservationPoints(input.numSimulations, input.observationPoints);
  const maxDurationMs = params.maxDurationMs ?? DEFAULT_LOCAL_MAX_DURATION_MS;
  const deadlineMs = Date.now() + maxDurationMs;

  const seedAutoGenerated = input.seed === undefined;
  const baseSeed = input.seed !== undefined ? BigInt(input.seed) : generateCryptoSeed();
  const baseSeedStr = baseSeed.toString();

  const comparisonId = crypto.randomUUID();
  const executedAtUtc = new Date().toISOString();
  const startedNs = process.hrtime.bigint();
  const baselineHeap = input.trackMemory ? process.memoryUsage().heapUsed : 0;
  let peakHeapDelta = 0;

  const derivedSeeds: Array<{
    config_index: number;
    name: string;
    derived_seed: string;
    derivation_method: string;
    domain: string;
  }> = [];

  const configResults = [];

  if (!input.independentStreams) {
    // Fluxo compartilhado (pareado): um único sorteio avalia todas as configurações simultaneamente
    const sampler = new LocalDrawSampler({
      universeSize: spec.universeSize,
      drawnCount: spec.drawnCount,
      seed: baseSeed,
      preserveOrder: false,
    });
    const drawBuf = new Int32Array(spec.drawnCount);
    const k = spec.drawnCount;

    const perCfgTimers = configs.map(() => 0);
    const trackers = configs.map(
      (c) => new LocalConvergenceTracker(spec, c.chosenCount, confidenceLevel)
    );
    const sharedNumberCounts = new Int32Array(spec.universeSize + 1);
    let totalSumAcc = 0;
    let totalEvensAcc = 0;
    let obsIdx = 0;
    let nextMilestone: number | null = observationPoints[0] ?? null;
    let processed = 0;

    while (processed < input.numSimulations) {
      checkExecutionGuard(params.signal, deadlineMs, maxDurationMs);
      const batchEnd = Math.min(input.numSimulations, processed + batchSize);
      const batchStartNs = process.hrtime.bigint();

      while (processed < batchEnd) {
        const targetEnd =
          nextMilestone !== null && nextMilestone < batchEnd ? nextMilestone : batchEnd;

        for (; processed < targetEnd; processed += 1) {
          sampler.sampleInto(drawBuf);
          let dSum = 0;
          let evens = 0;
          for (let pos = 0; pos < k; pos += 1) {
            const x = drawBuf[pos];
            sharedNumberCounts[x] += 1;
            dSum += x;
            if ((x & 1) === 0) evens += 1;
          }
          totalSumAcc += dSum;
          totalEvensAcc += evens;

          for (let ci = 0; ci < configs.length; ci += 1) {
            const lookup = configs[ci].betLookup;
            let hits = 0;
            for (let pos = 0; pos < k; pos += 1) {
              if (lookup[drawBuf[pos]]) hits += 1;
            }
            configs[ci].hitCounts[hits] += 1;
          }
        }

        if (nextMilestone !== null && processed === nextMilestone) {
          for (let ci = 0; ci < configs.length; ci += 1) {
            trackers[ci].record({
              simulationsCompleted: processed,
              numberCounts: sharedNumberCounts,
              totalSumAcc,
              totalEvensAcc,
              hitCounts: configs[ci].hitCounts,
            });
          }
          obsIdx += 1;
          nextMilestone = obsIdx < observationPoints.length ? observationPoints[obsIdx] : null;
        }
      }

      const batchSec = Number(process.hrtime.bigint() - batchStartNs) / 1e9;
      for (let ci = 0; ci < configs.length; ci += 1) {
        perCfgTimers[ci] += batchSec / configs.length;
      }

      if (input.trackMemory) {
        const delta = process.memoryUsage().heapUsed - baselineHeap;
        if (delta > peakHeapDelta) peakHeapDelta = delta;
      }
      if (processed < input.numSimulations) {
        await yieldToEventLoop();
      }
    }

    for (let ci = 0; ci < configs.length; ci += 1) {
      const cfg = configs[ci];
      const builtHits = buildHitDistributionAndComparison({
        spec,
        chosenCount: cfg.chosenCount,
        hitCounts: cfg.hitCounts,
        numSimulations: input.numSimulations,
        confidenceLevel,
      });
      const [hitTheoMean, hitTheoStd] = computeTheoreticalHitMoments(
        spec.universeSize,
        spec.drawnCount,
        cfg.chosenCount
      );
      const hitStats = summarizeIntegerHistogram(cfg.hitCounts, input.numSimulations, {
        theoreticalMean: hitTheoMean,
        theoreticalStdDev: hitTheoStd,
      });
      const sig = computeLocalReproducibilitySignature({
        lotteryCode: spec.code,
        spec,
        numSimulations: input.numSimulations,
        batchSize,
        seed: baseSeed,
        chosenCount: cfg.chosenCount,
        referenceBet:
          cfg.referenceBetMode === 'explicit_reference_bet' ? cfg.referenceBet : null,
        referenceBetMode: cfg.referenceBetMode,
        considerOrder: false,
        confidenceLevel,
        observationPoints,
      });
      configResults.push({
        configuration: {
          name: cfg.name,
          chosen_count: cfg.chosenCount,
          reference_bet:
            cfg.referenceBetMode === 'explicit_reference_bet' ? cfg.referenceBet : null,
          reference_bet_mode: cfg.referenceBetMode,
        },
        execution_id: crypto.randomUUID(),
        seed_used: baseSeedStr,
        seed_derivation_method: 'shared_base_seed',
        seed_domain: null,
        reproducibility_signature: sig,
        processing_time_seconds: Math.max(perCfgTimers[ci], 0.000001),
        hit_statistics: hitStats,
        hit_distribution: builtHits.rows,
        theoretical_comparison: builtHits.summary,
        convergence_summary: trackers[ci].buildReport().summary,
      });
    }
  } else {
    // Fluxos independentes: cada configuração recebe seed derivada SHA-256 sem colisões
    const usedSeeds = new Set<bigint>();
    for (let ci = 0; ci < configs.length; ci += 1) {
      const cfg = configs[ci];
      const derived = deriveConfigurationSeed({
        baseSeed,
        configIndex: ci,
        configName: cfg.name,
        lotteryCode: spec.code,
        chosenCount: cfg.chosenCount,
        referenceBet:
          cfg.referenceBetMode === 'explicit_reference_bet' ? cfg.referenceBet : null,
        usedSeeds,
      });
      derivedSeeds.push({
        config_index: ci,
        name: cfg.name,
        derived_seed: derived.toString(),
        derivation_method: SEED_DERIVATION_METHOD,
        domain: SEED_DERIVATION_DOMAIN,
      });

      const cfgStartNs = process.hrtime.bigint();
      const sampler = new LocalDrawSampler({
        universeSize: spec.universeSize,
        drawnCount: spec.drawnCount,
        seed: derived,
        preserveOrder: false,
      });
      const drawBuf = new Int32Array(spec.drawnCount);
      const numberCounts = new Int32Array(spec.universeSize + 1);
      const tracker = new LocalConvergenceTracker(spec, cfg.chosenCount, confidenceLevel);
      const k = spec.drawnCount;
      let totalSumAcc = 0;
      let totalEvensAcc = 0;
      let obsIdx = 0;
      let nextMilestone: number | null = observationPoints[0] ?? null;
      let processed = 0;

      while (processed < input.numSimulations) {
        checkExecutionGuard(params.signal, deadlineMs, maxDurationMs);
        const batchEnd = Math.min(input.numSimulations, processed + batchSize);
        while (processed < batchEnd) {
          const targetEnd =
            nextMilestone !== null && nextMilestone < batchEnd ? nextMilestone : batchEnd;
          for (; processed < targetEnd; processed += 1) {
            sampler.sampleInto(drawBuf);
            let dSum = 0;
            let evens = 0;
            let hits = 0;
            for (let pos = 0; pos < k; pos += 1) {
              const x = drawBuf[pos];
              numberCounts[x] += 1;
              dSum += x;
              if ((x & 1) === 0) evens += 1;
              if (cfg.betLookup[x]) hits += 1;
            }
            cfg.hitCounts[hits] += 1;
            totalSumAcc += dSum;
            totalEvensAcc += evens;
          }
          if (nextMilestone !== null && processed === nextMilestone) {
            tracker.record({
              simulationsCompleted: processed,
              numberCounts,
              totalSumAcc,
              totalEvensAcc,
              hitCounts: cfg.hitCounts,
            });
            obsIdx += 1;
            nextMilestone = obsIdx < observationPoints.length ? observationPoints[obsIdx] : null;
          }
        }
        if (input.trackMemory) {
          const delta = process.memoryUsage().heapUsed - baselineHeap;
          if (delta > peakHeapDelta) peakHeapDelta = delta;
        }
        if (processed < input.numSimulations) {
          await yieldToEventLoop();
        }
      }

      const cfgElapsed = Math.max(
        Number(process.hrtime.bigint() - cfgStartNs) / 1e9,
        0.000001
      );
      const builtHits = buildHitDistributionAndComparison({
        spec,
        chosenCount: cfg.chosenCount,
        hitCounts: cfg.hitCounts,
        numSimulations: input.numSimulations,
        confidenceLevel,
      });
      const [hitTheoMean, hitTheoStd] = computeTheoreticalHitMoments(
        spec.universeSize,
        spec.drawnCount,
        cfg.chosenCount
      );
      const hitStats = summarizeIntegerHistogram(cfg.hitCounts, input.numSimulations, {
        theoreticalMean: hitTheoMean,
        theoreticalStdDev: hitTheoStd,
      });
      const sig = computeLocalReproducibilitySignature({
        lotteryCode: spec.code,
        spec,
        numSimulations: input.numSimulations,
        batchSize,
        seed: derived,
        chosenCount: cfg.chosenCount,
        referenceBet:
          cfg.referenceBetMode === 'explicit_reference_bet' ? cfg.referenceBet : null,
        referenceBetMode: cfg.referenceBetMode,
        considerOrder: false,
        confidenceLevel,
        observationPoints,
      });

      configResults.push({
        configuration: {
          name: cfg.name,
          chosen_count: cfg.chosenCount,
          reference_bet:
            cfg.referenceBetMode === 'explicit_reference_bet' ? cfg.referenceBet : null,
          reference_bet_mode: cfg.referenceBetMode,
        },
        execution_id: crypto.randomUUID(),
        seed_used: derived.toString(),
        seed_derivation_method: SEED_DERIVATION_METHOD,
        seed_domain: SEED_DERIVATION_DOMAIN,
        reproducibility_signature: sig,
        processing_time_seconds: cfgElapsed,
        hit_statistics: hitStats,
        hit_distribution: builtHits.rows,
        theoretical_comparison: builtHits.summary,
        convergence_summary: tracker.buildReport().summary,
      });
    }
  }

  const totalElapsed = Math.max(
    Number(process.hrtime.bigint() - startedNs) / 1e9,
    0.000001
  );

  return {
    execution_source: 'nodejs_local_engine' as const,
    runtime: 'nodejs',
    comparison_id: comparisonId,
    lottery_code: spec.code,
    num_simulations: input.numSimulations,
    batch_size: batchSize,
    seed: baseSeedStr,
    seedText: baseSeedStr,
    seed_auto_generated: seedAutoGenerated,
    same_draw_stream_for_comparison: !input.independentStreams,
    comparison_methodology: input.independentStreams
      ? 'independent_cryptographic_streams'
      : 'shared_paired_draw_stream',
    seed_derivation_method: input.independentStreams
      ? SEED_DERIVATION_METHOD
      : 'shared_base_seed',
    derived_seeds: derivedSeeds,
    executed_at_utc: executedAtUtc,
    engine_version: LOCAL_MONTE_CARLO_ENGINE_VERSION,
    python_version: `Node.js ${process.version}`,
    python_implementation: 'V8/Node.js',
    rng_algorithm: LOCAL_RNG_ALGORITHM,
    rng_generator_id: LOCAL_RNG_GENERATOR_ID,
    execution_time_seconds: totalElapsed,
    track_memory_enabled: input.trackMemory,
    peak_traced_memory_bytes: input.trackMemory ? Math.max(0, Math.round(peakHeapDelta)) : 0,
    memory_tracking_scope: input.trackMemory ? 'nodejs_heap_delta' : 'disabled',
    configurations: configResults,
    reproducibility_notice: REPRODUCIBILITY_NOTICE,
    independence_axiom_notice: INDEPENDENCE_AXIOM_STATEMENT,
    monte_carlo_disclaimer: MONTE_CARLO_DISCLAIMER,
    modalityContext: buildPublicModalityContextSummary(modality),
  };
}

// --- 3. Cobertura Combinatória Exata (BigInt bitmasks, sem materialização) ---

export function computeConfigurationCoverage(params: {
  spec: SupportedLotterySpec;
  chosenCount: number;
  name: string;
}) {
  const { spec, chosenCount, name } = params;
  const { universeSize, drawnCount, officialPrizeHits } = spec;
  const eqSimple = chosenCount >= drawnCount ? combBigInt(chosenCount, drawnCount) : 0n;
  const totalDrawSpace = exactCombinationCount(universeSize, drawnCount);

  const covPct = formatBigIntPercent(eqSimple, totalDrawSpace);
  const mainDetail = hypergeometricHitDetailLocal(universeSize, drawnCount, chosenCount, drawnCount);
  const mainNum = BigInt(mainDetail.exact_numerator);
  const mainDen = BigInt(mainDetail.exact_denominator);

  const sortedHits = [...officialPrizeHits].sort((a, b) => a - b);
  let anyPrizeNum = 0n;
  for (const h of sortedHits) {
    const det = hypergeometricHitDetailLocal(universeSize, drawnCount, chosenCount, h);
    if (!det.is_impossible) {
      anyPrizeNum += BigInt(det.exact_numerator);
    }
  }
  const anyPrizeProb = bigIntRatioToNumber(anyPrizeNum, totalDrawSpace);

  return {
    name,
    lottery_code: spec.code,
    universe_size: universeSize,
    drawn_count: drawnCount,
    chosen_count: chosenCount,
    equivalent_simple_combinations: Number(eqSimple),
    covered_drawn_subsets_count: Number(eqSimple),
    covered_drawn_subset_size: drawnCount,
    total_draw_space_combinations: totalDrawSpace.toString(),
    space_coverage_fraction: `${eqSimple.toString()} / ${totalDrawSpace.toString()}`,
    space_coverage_exact_numerator: eqSimple.toString(),
    space_coverage_exact_denominator: totalDrawSpace.toString(),
    space_coverage_percentage: covPct,
    space_coverage_scientific: formatBigIntFractionScientific(eqSimple, totalDrawSpace),
    main_prize_probability: mainDetail.probability,
    main_prize_odds_one_in: bigIntOddsOneIn(mainNum, mainDen),
    any_prize_probability: anyPrizeProb,
    any_prize_odds_one_in: bigIntOddsOneIn(anyPrizeNum, totalDrawSpace),
    official_prize_hit_tiers: sortedHits,
    guarantees_win: false,
    coverage_vs_prize_distinction:
      `Esta configuração de ${chosenCount} dezenas equivale a ${eqSimple.toString()} apostas simples de ${drawnCount} dezenas, ` +
      `cobrindo ${covPct.toPrecision(6)}% dos ${totalDrawSpace.toString()} sorteios possíveis para a faixa principal (${drawnCount} acertos). ` +
      `A probabilidade de acertar ao menos uma faixa premiada ([${sortedHits.join(', ')}]) em um único sorteio é ${(anyPrizeProb * 100).toPrecision(6)}%.`,
  };
}

export function exactUnionDrawnSubsetsViaInclusionExclusion(
  masks: readonly bigint[],
  drawnCount: number
): bigint {
  const m = masks.length;
  if (m === 0) return 0n;
  if (m === 1) {
    const k = bigIntBitCount(masks[0]);
    return k >= drawnCount ? combBigInt(k, drawnCount) : 0n;
  }

  const fullLimit = 1 << m;
  const interMasks = new Array<bigint>(fullLimit).fill(0n);
  const signs = new Int8Array(fullLimit);

  for (let idx = 0; idx < m; idx += 1) {
    const bit = 1 << idx;
    interMasks[bit] = masks[idx];
    signs[bit] = 1;
  }

  let totalUnion = 0n;
  for (let subset = 1; subset < fullLimit; subset += 1) {
    const lsb = subset & -subset;
    const prev = subset ^ lsb;
    if (prev !== 0) {
      interMasks[subset] = interMasks[prev] & interMasks[lsb];
      signs[subset] = -signs[prev];
    }
    const interSize = bigIntBitCount(interMasks[subset]);
    if (interSize >= drawnCount) {
      const c = combBigInt(interSize, drawnCount);
      totalUnion += signs[subset] > 0 ? c : -c;
    }
  }
  return totalUnion;
}

export function analyzeMultiConfigurationCoverageAndOverlap(params: {
  spec: SupportedLotterySpec;
  configEntries: ReadonlyArray<{
    name: string;
    chosen_count: number;
    reference_bet: number[] | null;
    reference_bet_mode?: string;
  }>;
}) {
  const { spec, configEntries } = params;
  const { universeSize, drawnCount } = spec;
  const totalDrawSpace = exactCombinationCount(universeSize, drawnCount);

  const perConfig: Array<Record<string, unknown>> = [];
  const masks: bigint[] = [];
  const modes: string[] = [];
  const names: string[] = [];
  const bets: number[][] = [];

  for (const cfg of configEntries) {
    const mode = cfg.reference_bet_mode ?? (cfg.reference_bet ? 'explicit_reference_bet' : 'canonical_subset_by_symmetry');
    const betList =
      cfg.reference_bet ?? Array.from({ length: cfg.chosen_count }, (_, i) => i + 1);
    const covItem: Record<string, unknown> = computeConfigurationCoverage({
      spec,
      chosenCount: cfg.chosen_count,
      name: cfg.name,
    });
    covItem.reference_bet_mode = mode;
    covItem.reference_bet = mode === 'explicit_reference_bet' ? betList : null;
    perConfig.push(covItem);

    masks.push(numbersToBitmask(betList));
    modes.push(mode);
    names.push(cfg.name);
    bets.push(betList);
  }

  const allExplicit = modes.length > 0 && modes.every((m) => m === 'explicit_reference_bet');
  const canonicalNames = names.filter((_, i) => modes[i] !== 'explicit_reference_bet');
  const nominalSimpleSum = perConfig.reduce(
    (acc, item) => acc + BigInt(item.equivalent_simple_combinations as number),
    0n
  );

  let ensembleCoverage: Record<string, unknown>;
  let pairwiseSubsetIntersections: Array<Record<string, unknown>> = [];
  let canonicalWarning: string | null = null;

  if (allExplicit) {
    const unionCovered = exactUnionDrawnSubsetsViaInclusionExclusion(masks, drawnCount);
    const redundantSimple = nominalSimpleSum - unionCovered;
    const redundancyPct =
      nominalSimpleSum > 0n ? formatBigIntPercent(redundantSimple, nominalSimpleSum) : 0;
    const unionPct = formatBigIntPercent(unionCovered, totalDrawSpace);

    for (let idx = 0; idx < perConfig.length; idx += 1) {
      const otherMasks = masks.filter((_, j) => j !== idx);
      const unionWithoutI = exactUnionDrawnSubsetsViaInclusionExclusion(otherMasks, drawnCount);
      const exclusiveI = Number(unionCovered - unionWithoutI);
      const eqSimple = Number(perConfig[idx].equivalent_simple_combinations);
      perConfig[idx].exclusive_drawn_subsets_count = exclusiveI;
      perConfig[idx].shared_with_other_configs_subsets_count = eqSimple - exclusiveI;
    }

    pairwiseSubsetIntersections = [];
    for (let i = 0; i < masks.length; i += 1) {
      for (let j = i + 1; j < masks.length; j += 1) {
        const sharedCount = bigIntBitCount(masks[i] & masks[j]);
        const sharedDrawn =
          sharedCount >= drawnCount ? Number(combBigInt(sharedCount, drawnCount)) : 0;
        const unionCount = bigIntBitCount(masks[i] | masks[j]);
        const minLen = Math.min(bets[i].length, bets[j].length);
        pairwiseSubsetIntersections.push({
          first_name: names[i],
          second_name: names[j],
          shared_numbers_count: sharedCount,
          shared_drawn_subsets_count: sharedDrawn,
          jaccard_number_similarity: unionCount > 0 ? sharedCount / unionCount : 0,
          overlap_coefficient: minLen > 0 ? sharedCount / minLen : 0,
        });
      }
    }

    ensembleCoverage = {
      is_determined: true,
      determination_status: 'exact_explicit_portfolio',
      undetermined_reason: null,
      nominal_equivalent_simple_combinations: Number(nominalSimpleSum),
      distinct_covered_drawn_subsets_count: Number(unionCovered),
      redundant_drawn_subsets_count: Number(redundantSimple),
      redundancy_percentage: redundancyPct,
      ensemble_space_coverage_fraction: `${unionCovered.toString()} / ${totalDrawSpace.toString()}`,
      ensemble_space_coverage_exact_numerator: unionCovered.toString(),
      ensemble_space_coverage_exact_denominator: totalDrawSpace.toString(),
      ensemble_space_coverage_percentage: unionPct,
      computation_method: 'exact_bitmask_inclusion_exclusion_without_materialization',
      guarantees_win: false,
    };
  } else {
    for (const item of perConfig) {
      item.exclusive_drawn_subsets_count = null;
      item.shared_with_other_configs_subsets_count = null;
    }
    canonicalWarning =
      'Cobertura agregada, redundância e interseções reais da carteira não estão determinadas porque as ' +
      `configurações ${JSON.stringify(canonicalNames)} informaram apenas quantidade de dezenas (representante canônico ` +
      'simétrico [1..k] usado exclusivamente para métricas individuais na simulação). ' +
      'Informe dezenas explícitas em todas as configurações para calcular cobertura conjunta real.';

    ensembleCoverage = {
      is_determined: false,
      determination_status: 'undetermined_canonical_configurations_present',
      undetermined_reason: canonicalWarning,
      canonical_configurations: canonicalNames,
      nominal_equivalent_simple_combinations: Number(nominalSimpleSum),
      distinct_covered_drawn_subsets_count: null,
      redundant_drawn_subsets_count: null,
      redundancy_percentage: null,
      ensemble_space_coverage_fraction: null,
      ensemble_space_coverage_exact_numerator: null,
      ensemble_space_coverage_exact_denominator: null,
      ensemble_space_coverage_percentage: null,
      computation_method: 'not_computed_requires_explicit_bets_for_all_configurations',
      guarantees_win: false,
    };
  }

  return {
    lottery_code: spec.code,
    drawn_subset_size: drawnCount,
    total_draw_space_combinations: totalDrawSpace.toString(),
    configurations_count: perConfig.length,
    is_aggregate_coverage_determined: allExplicit,
    canonical_configurations: canonicalNames,
    per_configuration: perConfig,
    ensemble_coverage: ensembleCoverage,
    pairwise_subset_intersections: pairwiseSubsetIntersections,
    canonical_symmetry_notice: canonicalWarning,
    coverage_vs_guarantee_notice: COVERAGE_VS_GUARANTEE_STATEMENT,
  };
}

export function compareExplicitCombinations(params: {
  lotteryCode: string;
  bets: ReadonlyArray<readonly number[]>;
  names?: readonly string[];
}) {
  const spec = getSupportedLocalSpec(params.lotteryCode);
  if (params.bets.length < 1 || params.bets.length > MAX_COMPARE_CONFIGURATIONS) {
    throw new LocalSimulationError(
      'LOCAL_SIMULATION_VALIDATION_ERROR',
      400,
      `compareExplicitCombinations suporta entre 1 e ${MAX_COMPARE_CONFIGURATIONS} apostas.`
    );
  }
  const resolvedNames =
    params.names && params.names.length === params.bets.length
      ? params.names.map((n, i) => n.trim() || `Aposta ${i + 1}`)
      : params.bets.map((_, i) => `Aposta ${i + 1}`);

  const normalizedBets = params.bets.map((b, i) =>
    normalizeAndValidateBet(b, spec, resolvedNames[i])
  );
  const { universeSize, drawnCount } = spec;
  const totalDrawSpace = exactCombinationCount(universeSize, drawnCount);

  const betSets = normalizedBets.map((b) => new Set(b));
  const masks = normalizedBets.map((b) => numbersToBitmask(b));

  const distinctKeys = new Set(normalizedBets.map((b) => b.join(',')));
  const unionNumbersSet = new Set<number>();
  const numberAppearances = new Map<number, number>();
  for (const bset of betSets) {
    for (const num of bset) {
      unionNumbersSet.add(num);
      numberAppearances.set(num, (numberAppearances.get(num) ?? 0) + 1);
    }
  }
  const unionNumbers = Array.from(unionNumbersSet).sort((a, b) => a - b);
  const sharedAll = unionNumbers.filter((num) => betSets.every((s) => s.has(num)));
  const sharedAtLeastTwo = unionNumbers.filter((num) => (numberAppearances.get(num) ?? 0) >= 2);

  const perBet = betSets.map((_bset, idx) => {
    const others = new Set<number>();
    betSets.forEach((o, j) => {
      if (j !== idx) {
        for (const n of o) others.add(n);
      }
    });
    const exclusive = normalizedBets[idx].filter((n) => !others.has(n));
    const shared = normalizedBets[idx].filter((n) => others.has(n));
    return {
      name: resolvedNames[idx],
      numbers: normalizedBets[idx],
      chosen_count: normalizedBets[idx].length,
      equivalent_simple_combinations: Number(combBigInt(normalizedBets[idx].length, drawnCount)),
      exclusive_numbers: exclusive,
      exclusive_count: exclusive.length,
      shared_with_at_least_one_other: shared,
      shared_count: shared.length,
    };
  });

  const pairwise = [];
  for (let i = 0; i < betSets.length; i += 1) {
    for (let j = i + 1; j < betSets.length; j += 1) {
      const inter = normalizedBets[i].filter((n) => betSets[j].has(n));
      const exclI = normalizedBets[i].filter((n) => !betSets[j].has(n));
      const exclJ = normalizedBets[j].filter((n) => !betSets[i].has(n));
      const uniCount = new Set([...normalizedBets[i], ...normalizedBets[j]]).size;
      const lenI = betSets[i].size;
      const lenJ = betSets[j].size;
      const interLen = inter.length;
      const jaccard = uniCount > 0 ? interLen / uniCount : 0;
      const overlapCoeff = Math.min(lenI, lenJ) > 0 ? interLen / Math.min(lenI, lenJ) : 0;
      const pctI = lenI > 0 ? (interLen / lenI) * 100 : 0;
      const pctJ = lenJ > 0 ? (interLen / lenJ) * 100 : 0;
      const sharedDrawn =
        interLen >= drawnCount ? Number(combBigInt(interLen, drawnCount)) : 0;

      pairwise.push({
        first_name: resolvedNames[i],
        second_name: resolvedNames[j],
        shared_numbers: inter,
        shared_count: interLen,
        exclusive_to_first: exclI,
        exclusive_to_second: exclJ,
        union_count: uniCount,
        jaccard_similarity: jaccard,
        overlap_coefficient: overlapCoeff,
        overlap_pct_of_first: pctI,
        overlap_pct_of_second: pctJ,
        average_overlap_pct: 0.5 * (pctI + pctJ),
        shared_drawn_subsets_count: sharedDrawn,
      });
    }
  }

  const nominalSimple = normalizedBets.reduce((acc, b) => acc + combBigInt(b.length, drawnCount), 0n);
  const distinctSimple = exactUnionDrawnSubsetsViaInclusionExclusion(masks, drawnCount);
  const redundantSimple = nominalSimple - distinctSimple;

  const avgOverlapPct =
    pairwise.length > 0
      ? pairwise.reduce((acc, p) => acc + p.average_overlap_pct, 0) / pairwise.length
      : 0;
  const avgJaccard =
    pairwise.length > 0
      ? pairwise.reduce((acc, p) => acc + p.jaccard_similarity, 0) / pairwise.length
      : 0;

  return {
    lottery_code: spec.code,
    universe_size: universeSize,
    drawn_count: drawnCount,
    submitted_bets_count: normalizedBets.length,
    distinct_bets_count: distinctKeys.size,
    duplicate_bets_count: normalizedBets.length - distinctKeys.size,
    distinct_numbers_union: unionNumbers,
    distinct_numbers_used_count: unionNumbers.length,
    shared_numbers_all: sharedAll,
    shared_numbers_at_least_two_bets: sharedAtLeastTwo,
    number_appearance_counts: Object.fromEntries(
      Array.from(numberAppearances.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([k, v]) => [String(k), v])
    ),
    per_bet: perBet,
    pairwise_intersections: pairwise,
    summary_metrics: {
      average_pairwise_jaccard_similarity: avgJaccard,
      average_pairwise_overlap_percentage: avgOverlapPct,
      nominal_simple_combinations_count: Number(nominalSimple),
      distinct_simple_combinations_count: Number(distinctSimple),
      redundant_simple_combinations_count: Number(redundantSimple),
      redundancy_percentage:
        nominalSimple > 0n ? formatBigIntPercent(redundantSimple, nominalSimple) : 0,
      distinct_space_coverage_percentage: formatBigIntPercent(distinctSimple, totalDrawSpace),
      distinct_space_coverage_fraction: `${distinctSimple.toString()} / ${totalDrawSpace.toString()}`,
    },
    equiprobability_notice: EQUIPROBABILITY_STATEMENT,
    coverage_vs_guarantee_notice: COVERAGE_VS_GUARANTEE_STATEMENT,
  };
}

// --- 4. Resolução de Tarifas Verificadas e Análise de Custos ---

export function formatBrlFromCentsLocal(cents: number): string {
  const isNeg = cents < 0;
  const abs = Math.abs(cents);
  const reaisInt = Math.floor(abs / 100);
  const centavos = String(abs % 100).padStart(2, '0');
  const reaisFormatted = reaisInt.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${isNeg ? '-' : ''}R$ ${reaisFormatted},${centavos}`;
}

function parseUtcDateMs(value: string): number {
  const raw = value.trim();
  const normalized = raw.length === 10 ? `${raw}T00:00:00.000Z` : raw.replace(' ', 'T');
  const ms = Date.parse(normalized);
  if (Number.isNaN(ms)) {
    throw new LocalSimulationError(
      'LOCAL_SIMULATION_VALIDATION_ERROR',
      400,
      `Data de referência tarifária inválida: "${value}".`
    );
  }
  return ms;
}

export function resolveActiveVerifiedTariff(params: {
  lotteryCode: string;
  referenceDate?: string;
  tariffRecords: readonly TariffRecordHttpPayload[];
}): TariffRecordHttpPayload | null {
  const refMs = params.referenceDate ? parseUtcDateMs(params.referenceDate) : Date.now();
  const code = params.lotteryCode.trim().toLowerCase();

  const effective: Array<{ fromMs: number; version: number; record: TariffRecordHttpPayload }> = [];

  for (const item of params.tariffRecords) {
    if (item.lottery_code.trim().toLowerCase() !== code) continue;
    if (item.is_verified !== true) continue;
    if (item.simple_bet_price_cents === null || item.simple_bet_price_cents <= 0) continue;

    const fromMs = parseUtcDateMs(item.valid_from);
    if (fromMs > refMs) continue;
    if (item.valid_to !== null) {
      const toMs = parseUtcDateMs(item.valid_to);
      if (toMs <= refMs) continue;
    }
    effective.push({ fromMs, version: item.version_number, record: item });
  }

  if (effective.length === 0) return null;
  effective.sort((a, b) => {
    if (b.fromMs !== a.fromMs) return b.fromMs - a.fromMs;
    return b.version - a.version;
  });
  return effective[0].record;
}

export function buildConfigurationCostAnalysis(params: {
  name: string;
  lotteryCode: string;
  equivalentSimpleCombinations: number;
  activeTariff: TariffRecordHttpPayload | null;
}) {
  const { name, lotteryCode, equivalentSimpleCombinations, activeTariff } = params;
  if (
    activeTariff &&
    activeTariff.is_verified === true &&
    activeTariff.simple_bet_price_cents !== null &&
    activeTariff.simple_bet_price_cents > 0
  ) {
    const unitCents = activeTariff.simple_bet_price_cents;
    const totalCents = equivalentSimpleCombinations * unitCents;
    return {
      name,
      lottery_code: lotteryCode,
      cost_available: true,
      cost_unavailable_reason: null,
      equivalent_simple_combinations: equivalentSimpleCombinations,
      simple_bet_price_cents: unitCents,
      simple_bet_price_brl: unitCents / 100,
      simple_bet_price_formatted: formatBrlFromCentsLocal(unitCents),
      total_cost_cents: totalCents,
      total_cost_brl: totalCents / 100,
      total_cost_formatted: formatBrlFromCentsLocal(totalCents),
      cost_per_equivalent_simple_combination_cents:
        equivalentSimpleCombinations > 0 ? totalCents / equivalentSimpleCombinations : null,
      tariff_version_number: activeTariff.version_number,
      tariff_valid_from: activeTariff.valid_from,
      tariff_valid_to: activeTariff.valid_to,
      tariff_is_verified: true,
      tariff_official_source: activeTariff.official_source,
      tariff_source_url: activeTariff.source_url,
      cost_validation_note: null,
    };
  }

  return {
    name,
    lottery_code: lotteryCode,
    cost_available: false,
    cost_unavailable_reason:
      `Não há tarifa oficial verificada e vigente cadastrada para '${lotteryCode}' na data de referência. ` +
      'O custo não foi estimado nem inventado.',
    equivalent_simple_combinations: equivalentSimpleCombinations,
    simple_bet_price_cents: null,
    simple_bet_price_brl: null,
    simple_bet_price_formatted: null,
    total_cost_cents: null,
    total_cost_brl: null,
    total_cost_formatted: null,
    cost_per_equivalent_simple_combination_cents: null,
    tariff_version_number: null,
    tariff_valid_from: null,
    tariff_valid_to: null,
    tariff_is_verified: false,
    tariff_official_source: null,
    tariff_source_url: null,
    cost_validation_note: null,
  };
}

export function buildComparativeCostSummary(params: {
  lotteryCode: string;
  referenceDatetimeUtc: string;
  activeTariff: TariffRecordHttpPayload | null;
  perConfigCosts: Array<ReturnType<typeof buildConfigurationCostAnalysis>>;
}) {
  const { lotteryCode, referenceDatetimeUtc, activeTariff, perConfigCosts } = params;
  const availableRows = perConfigCosts.filter((row) => row.cost_available);

  if (availableRows.length === 0 || !activeTariff) {
    return {
      lottery_code: lotteryCode,
      reference_datetime_utc: referenceDatetimeUtc,
      cost_available: false,
      cost_unavailable_reason:
        `Cálculo financeiro indisponível: nenhuma tarifa oficial verificada e vigente encontrada para '${lotteryCode}' em ${referenceDatetimeUtc}.`,
      tariff_applied: null,
      total_all_configurations_cost_cents: null,
      total_all_configurations_cost_formatted: null,
      baseline_configuration: perConfigCosts[0]?.name ?? null,
      strategy_comparisons: perConfigCosts,
    };
  }

  const baseline = availableRows[0];
  const baseCost = baseline.total_cost_cents ?? 0;
  const totalAllCents = availableRows.reduce((acc, r) => acc + (r.total_cost_cents ?? 0), 0);

  const strategyComparisons = perConfigCosts.map((row) => {
    if (row.cost_available && baseCost > 0 && row.total_cost_cents !== null) {
      return {
        ...row,
        cost_delta_vs_baseline_cents: row.total_cost_cents - baseCost,
        cost_ratio_vs_baseline: row.total_cost_cents / baseCost,
      };
    }
    return {
      ...row,
      cost_delta_vs_baseline_cents: null,
      cost_ratio_vs_baseline: null,
    };
  });

  return {
    lottery_code: lotteryCode,
    reference_datetime_utc: referenceDatetimeUtc,
    cost_available: true,
    cost_unavailable_reason: null,
    tariff_applied: { ...activeTariff },
    total_all_configurations_cost_cents: totalAllCents,
    total_all_configurations_cost_brl: totalAllCents / 100,
    total_all_configurations_cost_formatted: formatBrlFromCentsLocal(totalAllCents),
    baseline_configuration: baseline.name,
    strategy_comparisons: strategyComparisons,
  };
}

// --- 5. Laboratório de Cenários Local Completo ---

export async function runLocalScenarioComparison(params: {
  modality: ValidatedSimulationModalityContext;
  input: PublicScenarioCompareRequest;
  tariffRecords?: TariffRecordHttpPayload[];
  signal?: AbortSignal;
  maxDurationMs?: number;
}) {
  const { modality, input } = params;
  const spec = getSupportedLocalSpec(modality.lotteryCode);
  const startedNs = process.hrtime.bigint();
  const tariffRecords = params.tariffRecords ?? modality.tariffRecords;

  const mcComparison = await compareLocalGameConfigurations({
    modality,
    input: {
      lotteryCode: input.lotteryCode,
      configurations: input.configurations,
      numSimulations: input.numSimulations,
      confidenceLevel: input.confidenceLevel,
      independentStreams: input.independentStreams,
      trackMemory: input.trackMemory,
      ...(input.batchSize !== undefined ? { batchSize: input.batchSize } : {}),
      ...(input.seed !== undefined ? { seed: input.seed } : {}),
      ...(input.observationPoints !== undefined
        ? { observationPoints: input.observationPoints }
        : {}),
    },
    signal: params.signal,
    maxDurationMs: params.maxDurationMs,
  });

  const refDatetimeUtc = input.referenceDate
    ? new Date(parseUtcDateMs(input.referenceDate)).toISOString()
    : new Date().toISOString();

  const activeTariff = resolveActiveVerifiedTariff({
    lotteryCode: spec.code,
    referenceDate: input.referenceDate,
    tariffRecords,
  });

  const coverageEntries = mcComparison.configurations.map((entry) => entry.configuration);
  const coverageAnalysis = analyzeMultiConfigurationCoverageAndOverlap({
    spec,
    configEntries: coverageEntries,
  });
  const coverageByName = new Map(
    coverageAnalysis.per_configuration.map((item) => [String(item.name), item])
  );

  const explicitBetsOnly: number[][] = [];
  const explicitNamesOnly: string[] = [];
  for (const entry of mcComparison.configurations) {
    if (
      entry.configuration.reference_bet_mode === 'explicit_reference_bet' &&
      entry.configuration.reference_bet !== null
    ) {
      explicitBetsOnly.push(entry.configuration.reference_bet);
      explicitNamesOnly.push(entry.configuration.name);
    }
  }

  const explicitOverlapDetail =
    explicitBetsOnly.length > 0
      ? compareExplicitCombinations({
          lotteryCode: spec.code,
          bets: explicitBetsOnly,
          names: explicitNamesOnly,
        })
      : null;

  const overlapAnalysis = {
    has_explicit_bets: explicitBetsOnly.length > 0,
    explicit_bets_count: explicitBetsOnly.length,
    all_configurations_have_explicit_bets:
      explicitBetsOnly.length === mcComparison.configurations.length,
    is_portfolio_overlap_determined: coverageAnalysis.is_aggregate_coverage_determined,
    pairwise_subset_intersections: coverageAnalysis.pairwise_subset_intersections,
    ensemble_redundancy: {
      is_determined: coverageAnalysis.ensemble_coverage.is_determined,
      undetermined_reason: coverageAnalysis.ensemble_coverage.undetermined_reason,
      nominal_equivalent_simple_combinations:
        coverageAnalysis.ensemble_coverage.nominal_equivalent_simple_combinations,
      distinct_covered_drawn_subsets_count:
        coverageAnalysis.ensemble_coverage.distinct_covered_drawn_subsets_count,
      redundant_drawn_subsets_count:
        coverageAnalysis.ensemble_coverage.redundant_drawn_subsets_count,
      redundancy_percentage: coverageAnalysis.ensemble_coverage.redundancy_percentage,
    },
    explicit_combinations_analysis: explicitOverlapDetail,
    note:
      explicitBetsOnly.length === mcComparison.configurations.length
        ? 'Análise exata de interseções sobre todas as apostas explícitas informadas.'
        : 'Pelo menos uma configuração utilizou apenas quantidade de dezenas (representante canônico simétrico [1..k]). A redundância conjunta e a sobreposição da carteira não estão determinadas.',
    equiprobability_notice: EQUIPROBABILITY_STATEMENT,
  };

  const perConfigCosts = [];
  const individualResults = [];
  const theoreticalAndSimulatedComparison = [];

  for (const entry of mcComparison.configurations) {
    const cfgName = entry.configuration.name;
    const chosenCount = entry.configuration.chosen_count;
    const eqSimple = Number(combBigInt(chosenCount, spec.drawnCount));

    const costRow = buildConfigurationCostAnalysis({
      name: cfgName,
      lotteryCode: spec.code,
      equivalentSimpleCombinations: eqSimple,
      activeTariff,
    });
    perConfigCosts.push(costRow);

    const covRow = coverageByName.get(cfgName) ?? {};
    individualResults.push({
      name: cfgName,
      lottery_code: spec.code,
      chosen_count: chosenCount,
      reference_bet: entry.configuration.reference_bet,
      reference_bet_mode: entry.configuration.reference_bet_mode,
      equivalent_simple_combinations: eqSimple,
      execution_id: entry.execution_id,
      seed_used: entry.seed_used,
      seed_derivation_method: entry.seed_derivation_method,
      seed_domain: entry.seed_domain,
      reproducibility_signature: entry.reproducibility_signature,
      processing_time_seconds: entry.processing_time_seconds,
      hit_statistics: entry.hit_statistics,
      hit_distribution: entry.hit_distribution,
      theoretical_comparison: entry.theoretical_comparison,
      convergence_summary: entry.convergence_summary,
      combinatorial_coverage: covRow,
      cost_analysis: costRow,
    });

    theoreticalAndSimulatedComparison.push({
      name: cfgName,
      chosen_count: chosenCount,
      equivalent_simple_combinations: eqSimple,
      observed_mean_hits: entry.hit_statistics.mean,
      theoretical_mean_hits: entry.hit_statistics.theoretical_mean ?? 0,
      observed_std_dev: entry.hit_statistics.std_dev,
      theoretical_std_dev: entry.hit_statistics.theoretical_std_dev ?? 0,
      total_variation_distance: entry.theoretical_comparison.total_variation_distance,
      max_absolute_difference: entry.theoretical_comparison.max_absolute_difference,
    });
  }

  const costAnalysis = buildComparativeCostSummary({
    lotteryCode: spec.code,
    referenceDatetimeUtc: refDatetimeUtc,
    activeTariff,
    perConfigCosts,
  });

  const scenarioSignaturePayload = {
    schema: 'lotus-local-scenario-lab-sig-v1',
    scenario_lab_version: LOCAL_SCENARIO_LAB_VERSION,
    engine_version: LOCAL_MONTE_CARLO_ENGINE_VERSION,
    runtime: 'nodejs',
    node_version: process.version,
    lottery_code: spec.code,
    num_simulations: mcComparison.num_simulations,
    batch_size: mcComparison.batch_size,
    base_seed: mcComparison.seed,
    independent_streams: !mcComparison.same_draw_stream_for_comparison,
    derived_seeds: mcComparison.derived_seeds,
    reference_datetime_utc: refDatetimeUtc,
    tariff_applied_version: activeTariff?.version_number ?? null,
    individual_signatures: individualResults.map((r) => r.reproducibility_signature),
  };
  const scenarioSignature = crypto
    .createHash('sha256')
    .update(canonicalJsonStringify(scenarioSignaturePayload), 'utf8')
    .digest('hex');

  const totalElapsed = Math.max(
    Number(process.hrtime.bigint() - startedNs) / 1e9,
    0.000001
  );

  return {
    execution_source: 'nodejs_local_engine' as const,
    runtime: 'nodejs',
    comparison_id: mcComparison.comparison_id,
    lottery_code: spec.code,
    num_simulations: mcComparison.num_simulations,
    batch_size: mcComparison.batch_size,
    base_seed: mcComparison.seed,
    seedText: mcComparison.seed,
    seed_auto_generated: mcComparison.seed_auto_generated,
    derived_seeds: mcComparison.derived_seeds,
    comparison_methodology: mcComparison.comparison_methodology,
    same_draw_stream_for_comparison: mcComparison.same_draw_stream_for_comparison,
    seed_derivation_method: mcComparison.seed_derivation_method,
    engine_version: LOCAL_MONTE_CARLO_ENGINE_VERSION,
    scenario_lab_version: LOCAL_SCENARIO_LAB_VERSION,
    python_version: `Node.js ${process.version}`,
    python_implementation: 'V8/Node.js',
    rng_algorithm: LOCAL_RNG_ALGORITHM,
    rng_generator_id: LOCAL_RNG_GENERATOR_ID,
    executed_at_utc: mcComparison.executed_at_utc,
    execution_time_seconds: totalElapsed,
    track_memory_enabled: mcComparison.track_memory_enabled,
    peak_traced_memory_bytes: mcComparison.peak_traced_memory_bytes,
    memory_tracking_scope: mcComparison.memory_tracking_scope,
    reproducibility_signature: scenarioSignature,
    individual_results: individualResults,
    coverage_analysis: coverageAnalysis,
    overlap_analysis: overlapAnalysis,
    cost_analysis: costAnalysis,
    theoretical_and_simulated_comparison: theoreticalAndSimulatedComparison,
    methodological_notices: {
      comparison_methodology: mcComparison.same_draw_stream_for_comparison
        ? PAIRED_STREAM_METHODOLOGY_NOTICE
        : INDEPENDENT_STREAMS_METHODOLOGY_NOTICE,
      equiprobability: EQUIPROBABILITY_STATEMENT,
      coverage_vs_guarantee: COVERAGE_VS_GUARANTEE_STATEMENT,
      cost_and_coverage_integrity: COST_AND_COVERAGE_INTEGRITY_NOTICE,
      reproducibility: REPRODUCIBILITY_NOTICE,
      independence_axiom: INDEPENDENCE_AXIOM_STATEMENT,
      monte_carlo_disclaimer: MONTE_CARLO_DISCLAIMER,
    },
    modalityContext: buildPublicModalityContextSummary(modality),
  };
}

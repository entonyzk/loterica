/**
 * Motor Local de Estatística Descritiva Histórica — LOTUS AI (Etapa 6.0).
 *
 * Port fiel em TypeScript/Node.js do motor Python
 * (`math_engine/app/statistics/descriptive.py`), mantendo os mesmos contratos
 * de entrada/saída, rigor matemático (aritmética BigInt em combinatória e
 * função gama incompleta regularizada para Qui-Quadrado) e acréscimos de:
 *   - Análise de tendências puramente descritivas por janelas cronológicas.
 *   - Auditoria estruturada de duplicidades, valores inválidos e lacunas.
 *
 * Princípio fundamental:
 *   Estatísticas históricas descrevem apenas o passado observado. Não
 *   constituem previsão nem alteram probabilidades de sorteios independentes.
 */

export const LOCAL_STATISTICS_EXECUTION_SOURCE = 'nodejs_local_engine' as const;

export const INDEPENDENCE_AXIOM_STATEMENT =
  'Em sorteios justos e independentes, P(E_t | H_{t-1}) = P(E_t). ' +
  'Resultados históricos não alteram a probabilidade combinatória dos próximos sorteios.';

export const DESCRIPTIVE_STATISTICS_DISCLAIMER =
  'Estatísticas descritivas retratam exclusivamente o comportamento observado nos concursos ' +
  'históricos analisados. Em sorteios independentes, frequências passadas, atrasos, ' +
  'somas ou coocorrências não alteram a probabilidade futura de nenhuma dezena.';

export const TRENDS_NON_PREDICTIVE_NOTICE =
  'Análises de tendência descritiva resumem variações ocorridas na série histórica analisada ' +
  '(médias móveis por janela, inclinação linear da soma e comparação entre metades temporais). ' +
  'Por independência estatística dos sorteios, tais oscilações NÃO representam previsão nem ' +
  'indicam maior probabilidade futura para nenhuma dezena ou faixa.';

export const ELIGIBLE_VALIDATION_STATUSES = new Set(['valid', 'warning', 'rectified']);

const MAX_TRIPLES_OPS_BUDGET = 2_500_000;
const MAX_AUDIT_ISSUES = 200;

export class LocalStatisticsValidationError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(message: string, code = 'MATH_ENGINE_VALIDATION_ERROR', statusCode = 422) {
    super(message);
    this.name = 'LocalStatisticsValidationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface StatisticsContestInput {
  contest_number: number;
  draw_date?: string | null;
  numbers: number[];
  validation_status?: string;
  source_name?: string | null;
}

interface NormalizedContest {
  contest_number: number;
  draw_date: string | null;
  numbers: number[];
  validation_status: string;
  source_name: string | null;
}

export interface BaseStatisticsOptions {
  lottery_code: string;
  universe_min: number;
  universe_max: number;
  drawn_count: number;
  contests: StatisticsContestInput[];
  period_label?: string;
  total_available_contests?: number | null;
  missing_contests_count?: number;
  dataset_version?: string | null;
  last_updated_at?: string | null;
  source_summary?: Record<string, unknown> | null;
}

/**
 * Coeficiente binomial exato C(n, k) em aritmética BigInt arbitrária.
 */
export function combBigInt(n: number, k: number): bigint {
  if (!Number.isInteger(n) || !Number.isInteger(k) || n < 0 || k < 0 || k > n) {
    return 0n;
  }
  const effectiveK = k > n - k ? n - k : k;
  let result = 1n;
  for (let i = 1; i <= effectiveK; i += 1) {
    result = (result * BigInt(n - effectiveK + i)) / BigInt(i);
  }
  return result;
}

/**
 * Razão exata C(k, r) / C(N, r) convertida para double apenas na divisão final.
 */
function exactCombinationRatio(drawnCount: number, universeSize: number, r: number): number {
  const num = combBigInt(drawnCount, r);
  const den = combBigInt(universeSize, r);
  if (den === 0n || num === 0n) return 0;
  // Escala em 1e18 para preservar ~15 dígitos significativos sem perda de precisão
  const scale = 1_000_000_000_000_000_000n;
  const scaled = (num * scale) / den;
  return Number(scaled) / 1e18;
}

/**
 * Aproximação de Lanczos (g = 7, n = 9) para ln(Gamma(z)), z > 0.
 * Precisão relativa ~1e-15 (equivalente a math.lgamma do Python).
 */
const LANCZOS_COEFFS = [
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

function logGamma(z: number): number {
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const shifted = z - 1;
  let x = LANCZOS_COEFFS[0];
  for (let i = 1; i < LANCZOS_COEFFS.length; i += 1) {
    x += LANCZOS_COEFFS[i] / (shifted + i);
  }
  const t = shifted + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (shifted + 0.5) * Math.log(t) - t + Math.log(x);
}

/**
 * Função de sobrevivência Qui-Quadrado P(X >= x) para X ~ Chi2(df) = Q(df/2, x/2).
 * Port direto da implementação de alta precisão de `descriptive.py`.
 */
export function chi2SurvivalFunction(x: number, df: number): number {
  if (!Number.isInteger(df) || df <= 0) {
    throw new LocalStatisticsValidationError('Graus de liberdade (df) devem ser positivos.');
  }
  if (x <= 0) return 1.0;

  const a = df / 2.0;
  const z = x / 2.0;
  const lgA = logGamma(a);

  if (z < a + 1.0) {
    let ap = a;
    let term = 1.0 / a;
    let total = term;
    for (let i = 1; i < 500; i += 1) {
      ap += 1.0;
      term *= z / ap;
      total += term;
      if (Math.abs(term) <= Math.abs(total) * 1e-14) {
        break;
      }
    }
    const pVal = total * Math.exp(-z + a * Math.log(z) - lgA);
    return Math.max(0.0, Math.min(1.0, 1.0 - pVal));
  }

  // Fração contínua de Lentz modificada para Q(a, z)
  const tiny = 1e-300;
  let b = z + 1.0 - a;
  let c = 1.0 / tiny;
  let d = Math.abs(b) > tiny ? 1.0 / b : 1.0 / tiny;
  let h = d;
  for (let i = 1; i < 500; i += 1) {
    const an = -i * (i - a);
    b += 2.0;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1.0 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1.0) <= 1e-14) {
      break;
    }
  }
  const qVal = Math.exp(-z + a * Math.log(z) - lgA) * h;
  return Math.max(0.0, Math.min(1.0, qVal));
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let total = 0;
  for (let i = 0; i < values.length; i += 1) total += values[i];
  return total / values.length;
}

function medianSorted(sortedValues: readonly number[]): number {
  const n = sortedValues.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  if (n % 2 === 1) return sortedValues[mid];
  return (sortedValues[mid - 1] + sortedValues[mid]) / 2.0;
}

function populationStdDev(values: readonly number[], avg: number): number {
  if (values.length <= 1) return 0;
  let sumSq = 0;
  for (let i = 0; i < values.length; i += 1) {
    const diff = values[i] - avg;
    sumSq += diff * diff;
  }
  return Math.sqrt(sumSq / values.length);
}

function quantileLinear(sortedValues: readonly number[], q: number): number | null {
  if (sortedValues.length === 0) return null;
  if (sortedValues.length === 1) return Number(sortedValues[0]);
  const pos = (sortedValues.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return Number(sortedValues[lo]);
  const frac = pos - lo;
  return Number(sortedValues[lo] * (1.0 - frac) + sortedValues[hi] * frac);
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function validateDomainParams(universeMin: number, universeMax: number, drawnCount: number): void {
  if (!Number.isInteger(universeMin) || !Number.isInteger(universeMax) || !Number.isInteger(drawnCount)) {
    throw new LocalStatisticsValidationError('Parâmetros da modalidade devem ser inteiros válidos.');
  }
  if (universeMax <= universeMin) {
    throw new LocalStatisticsValidationError('universe_max deve ser maior que universe_min.');
  }
  const universeSize = universeMax - universeMin + 1;
  if (universeSize > 1000) {
    throw new LocalStatisticsValidationError('Universo de dezenas excede o limite máximo suportado (1000).');
  }
  if (drawnCount < 1 || drawnCount > universeSize) {
    throw new LocalStatisticsValidationError(
      `drawn_count (${drawnCount}) deve estar entre 1 e ${universeSize}.`
    );
  }
}

function normalizeContests(
  contests: readonly StatisticsContestInput[],
  universeMin: number,
  universeMax: number,
  drawnCount: number
): NormalizedContest[] {
  validateDomainParams(universeMin, universeMax, drawnCount);
  const normalized: NormalizedContest[] = [];
  const seenGlobal = new Set<number>();

  for (const c of contests) {
    const cNum = Number(c.contest_number);
    if (!Number.isInteger(cNum) || cNum < 1) {
      throw new LocalStatisticsValidationError(`Número de concurso inválido: ${String(c.contest_number)}.`);
    }
    if (seenGlobal.has(cNum)) {
      throw new LocalStatisticsValidationError(`Concurso duplicado na amostra estatística: #${cNum}.`);
    }
    seenGlobal.add(cNum);

    const vStatus = String(c.validation_status ?? 'valid').trim();
    if (!ELIGIBLE_VALIDATION_STATUSES.has(vStatus)) {
      throw new LocalStatisticsValidationError(
        `Concurso #${cNum} possui estado de validação inelegível para estatísticas: '${vStatus}'. ` +
          `Estados permitidos: ['rectified', 'valid', 'warning'].`
      );
    }

    if (!Array.isArray(c.numbers)) {
      throw new LocalStatisticsValidationError(`Concurso #${cNum} não possui lista válida de dezenas.`);
    }
    const nums = c.numbers.map((v) => Number(v));
    if (nums.length !== drawnCount) {
      throw new LocalStatisticsValidationError(
        `Concurso #${cNum} possui ${nums.length} dezenas (esperado: ${drawnCount}).`
      );
    }
    const seenInDraw = new Set<number>();
    for (const n of nums) {
      if (!Number.isInteger(n)) {
        throw new LocalStatisticsValidationError(`Dezena não inteira no concurso #${cNum}.`);
      }
      if (seenInDraw.has(n)) {
        throw new LocalStatisticsValidationError(`Concurso #${cNum} contém dezenas repetidas.`);
      }
      seenInDraw.add(n);
      if (n < universeMin || n > universeMax) {
        throw new LocalStatisticsValidationError(
          `Dezena ${n} no concurso #${cNum} está fora do universo [${universeMin}..${universeMax}].`
        );
      }
    }

    nums.sort((a, b) => a - b);
    normalized.push({
      contest_number: cNum,
      draw_date: c.draw_date ?? null,
      numbers: nums,
      validation_status: vStatus,
      source_name: c.source_name ?? null,
    });
  }

  normalized.sort((a, b) => a.contest_number - b.contest_number);
  return normalized;
}

function buildSampleMetadata(params: {
  lotteryCode: string;
  periodLabel: string;
  contests: readonly NormalizedContest[];
  totalAvailableContests: number;
  missingContestsCount: number;
  datasetVersion: string | null;
  lastUpdatedAt: string | null;
  sourceSummary: Record<string, unknown> | null;
}) {
  const count = params.contests.length;
  const firstContest = count > 0 ? params.contests[0].contest_number : null;
  const lastContest = count > 0 ? params.contests[count - 1].contest_number : null;
  const firstDrawDate = count > 0 ? params.contests[0].draw_date : null;
  const lastDrawDate = count > 0 ? params.contests[count - 1].draw_date : null;

  const statusCounts: Record<string, number> = {};
  for (const c of params.contests) {
    statusCounts[c.validation_status] = (statusCounts[c.validation_status] ?? 0) + 1;
  }

  const excludedCount = Number(params.sourceSummary?.excludedCount ?? 0) || 0;
  const isEmpty = count === 0;
  const isPartial =
    params.missingContestsCount > 0 ||
    excludedCount > 0 ||
    (count > 0 &&
      params.totalAvailableContests > count &&
      params.periodLabel === 'Histórico completo') ||
    (count > 0 && count < 10);

  let partialWarning: string | null = null;
  if (isEmpty) {
    partialWarning =
      'Amostra vazia: não há concursos oficiais aprovados no recorte selecionado para cálculo estatístico.';
  } else if (params.missingContestsCount > 0 || excludedCount > 0) {
    const parts: string[] = [];
    if (params.missingContestsCount > 0) {
      parts.push(`${params.missingContestsCount} lacuna(s) de numeração`);
    }
    if (excludedCount > 0) {
      parts.push(
        `${excludedCount} registro(s) excluído(s) por validação pendente, divergente ou rejeitada`
      );
    }
    partialWarning =
      `Histórico parcial: detectadas ${parts.join(' e ')}. ` +
      'As métricas retratam apenas concursos aprovados (valid/warning/rectified).';
  } else if (count < 10) {
    partialWarning =
      `Amostra reduzida (${count} concurso(s)): métricas descritivas e testes de aderência ` +
      'apresentam alta variabilidade amostral com N pequeno.';
  }

  return {
    lottery_code: params.lotteryCode,
    period_label: params.periodLabel,
    analyzed_contests_count: count,
    total_available_contests: params.totalAvailableContests,
    first_contest: firstContest,
    last_contest: lastContest,
    first_draw_date: firstDrawDate,
    last_draw_date: lastDrawDate,
    missing_contests_count: params.missingContestsCount,
    dataset_version: params.datasetVersion,
    last_updated_at: params.lastUpdatedAt,
    source_summary: params.sourceSummary ?? {},
    validation_status_summary: statusCounts,
    is_empty_sample: isEmpty,
    is_partial_sample: isPartial,
    partial_sample_warning: partialWarning,
    execution_source: LOCAL_STATISTICS_EXECUTION_SOURCE,
    sci_stack_active: false,
    axiom_notice: INDEPENDENCE_AXIOM_STATEMENT,
    descriptive_disclaimer: DESCRIPTIVE_STATISTICS_DISCLAIMER,
  };
}

export function computeFrequenciesAndChiSquareLocal(
  opts: BaseStatisticsOptions & { sort_by?: 'number_asc' | 'freq_desc' | 'freq_asc' }
) {
  const periodLabel = opts.period_label ?? 'Histórico completo';
  const normalized = normalizeContests(
    opts.contests,
    opts.universe_min,
    opts.universe_max,
    opts.drawn_count
  );
  const totalAvailable =
    opts.total_available_contests !== undefined && opts.total_available_contests !== null
      ? opts.total_available_contests
      : normalized.length;

  const metadata = buildSampleMetadata({
    lotteryCode: opts.lottery_code,
    periodLabel,
    contests: normalized,
    totalAvailableContests: totalAvailable,
    missingContestsCount: opts.missing_contests_count ?? 0,
    datasetVersion: opts.dataset_version ?? null,
    lastUpdatedAt: opts.last_updated_at ?? null,
    sourceSummary: opts.source_summary ?? null,
  });

  const universeSize = opts.universe_max - opts.universe_min + 1;
  const mContests = normalized.length;
  if (mContests === 0) {
    return {
      metadata,
      items: [],
      frequency_histogram: [],
      most_frequent: [],
      least_frequent: [],
      chi_square_test: null,
    };
  }

  const counts = new Map<number, number>();
  for (let n = opts.universe_min; n <= opts.universe_max; n += 1) {
    counts.set(n, 0);
  }
  for (const c of normalized) {
    for (const n of c.numbers) {
      counts.set(n, (counts.get(n) ?? 0) + 1);
    }
  }

  const expectedPerNumber = (mContests * opts.drawn_count) / universeSize;
  const pSingleDraw = opts.drawn_count / universeSize;
  const denomSd =
    pSingleDraw > 0 && pSingleDraw < 1
      ? Math.sqrt(mContests * pSingleDraw * (1.0 - pSingleDraw))
      : 0;
  const totalBallsDrawn = mContests * opts.drawn_count;

  const items: Array<{
    number: number;
    absolute_frequency: number;
    relative_frequency_per_contest: number;
    percentage_of_contests: number;
    share_of_drawn_balls: number;
    expected_frequency: number;
    deviation_from_expected: number;
    standardized_residual: number;
  }> = [];

  let chi2Raw = 0;
  for (let n = opts.universe_min; n <= opts.universe_max; n += 1) {
    const obs = counts.get(n) ?? 0;
    const relContest = obs / mContests;
    const shareDraws = totalBallsDrawn > 0 ? obs / totalBallsDrawn : 0;
    const diff = obs - expectedPerNumber;
    const zScore = denomSd > 0 ? diff / denomSd : 0;
    if (expectedPerNumber > 0) {
      chi2Raw += (diff * diff) / expectedPerNumber;
    }
    items.push({
      number: n,
      absolute_frequency: obs,
      relative_frequency_per_contest: relContest,
      percentage_of_contests: relContest * 100.0,
      share_of_drawn_balls: shareDraws,
      expected_frequency: expectedPerNumber,
      deviation_from_expected: diff,
      standardized_residual: zScore,
    });
  }

  const sortBy = opts.sort_by ?? 'number_asc';
  const sortedItems =
    sortBy === 'freq_desc'
      ? [...items].sort((a, b) => b.absolute_frequency - a.absolute_frequency || a.number - b.number)
      : sortBy === 'freq_asc'
      ? [...items].sort((a, b) => a.absolute_frequency - b.absolute_frequency || a.number - b.number)
      : items;

  const histMap = new Map<number, number>();
  for (const item of items) {
    histMap.set(item.absolute_frequency, (histMap.get(item.absolute_frequency) ?? 0) + 1);
  }
  const frequencyHistogram = [...histMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([frequency, numbers_count]) => ({ frequency, numbers_count }));

  const rankedDesc = [...items].sort(
    (a, b) => b.absolute_frequency - a.absolute_frequency || a.number - b.number
  );
  const rankedAsc = [...items].sort(
    (a, b) => a.absolute_frequency - b.absolute_frequency || a.number - b.number
  );

  // Correção hipergeométrica de população finita: (N - 1) / (N - m)
  const df = Math.max(1, universeSize - 1);
  const finiteCorrectionFactor =
    universeSize > opts.drawn_count ? (universeSize - 1.0) / (universeSize - opts.drawn_count) : 1.0;
  const chi2Corrected = chi2Raw * finiteCorrectionFactor;
  const pValueCorrected = chi2SurvivalFunction(chi2Corrected, df);
  const pValueRaw = chi2SurvivalFunction(chi2Raw, df);
  const cochranOk = expectedPerNumber >= 5.0;

  const chiSquareTest = {
    test_name: 'Teste Qui-Quadrado de Aderência à Uniformidade Discreta',
    null_hypothesis:
      `Todas as ${universeSize} dezenas possuem igual probabilidade teórica ` +
      `p = ${opts.drawn_count}/${universeSize} (${(pSingleDraw * 100).toFixed(4)}%) de ocorrer por concurso.`,
    degrees_of_freedom: df,
    expected_frequency_per_number: expectedPerNumber,
    cochran_rule_satisfied: cochranOk,
    cochran_note: cochranOk
      ? 'Frequência esperada E >= 5 por dezena satisfeita; aproximação assintótica Qui-Quadrado adequada.'
      : `Atenção amostral: E = ${expectedPerNumber.toFixed(2)} < 5 por dezena (regra de Cochran recomenda E >= 5 para o teste Qui-Quadrado).`,
    pearson_chi_square_raw: chi2Raw,
    p_value_raw: pValueRaw,
    finite_draw_correction_factor: finiteCorrectionFactor,
    chi_square_corrected: chi2Corrected,
    p_value: pValueCorrected,
    significance_level_alpha: 0.05,
    rejects_uniformity_at_alpha_05: Boolean(cochranOk && pValueCorrected < 0.05),
    multiple_comparisons_note:
      `Ao inspecionar individualmente ${universeSize} dezenas, sob H0 espera-se por puro acaso cerca de ` +
      `${(universeSize * 0.05).toFixed(1)} dezenas com |z| > 1,96 (nível marginal 5%). ` +
      `Referência conservadora de Bonferroni: alpha_adj = ${(0.05 / universeSize).toFixed(6)}.`,
    limitations:
      'O teste global avalia apenas desvio agregado da equiprobabilidade na amostra analisada; ' +
      'não detecta padrões sequenciais específicos e nunca deve ser usado como critério preditivo.',
  };

  return {
    metadata,
    items: sortedItems,
    frequency_histogram: frequencyHistogram,
    most_frequent: rankedDesc.slice(0, 10),
    least_frequent: rankedAsc.slice(0, 10),
    chi_square_test: chiSquareTest,
  };
}

export function computeIntervalsAndRecencyLocal(opts: BaseStatisticsOptions) {
  const periodLabel = opts.period_label ?? 'Histórico completo';
  const normalized = normalizeContests(
    opts.contests,
    opts.universe_min,
    opts.universe_max,
    opts.drawn_count
  );
  const totalAvailable =
    opts.total_available_contests !== undefined && opts.total_available_contests !== null
      ? opts.total_available_contests
      : normalized.length;

  const metadata = buildSampleMetadata({
    lotteryCode: opts.lottery_code,
    periodLabel,
    contests: normalized,
    totalAvailableContests: totalAvailable,
    missingContestsCount: opts.missing_contests_count ?? 0,
    datasetVersion: opts.dataset_version ?? null,
    lastUpdatedAt: opts.last_updated_at ?? null,
    sourceSummary: opts.source_summary ?? null,
  });

  const mContests = normalized.length;
  if (mContests === 0) {
    return {
      metadata,
      items: [],
      interval_distribution: [],
      non_predictive_explanation:
        'O atraso/recência mede quantos concursos decorreram desde a última ocorrência na série. ' +
        'Por independência dos sorteios, uma dezena atrasada não possui maior probabilidade futura.',
    };
  }

  const appearancesMap = new Map<number, number[]>();
  for (let n = opts.universe_min; n <= opts.universe_max; n += 1) {
    appearancesMap.set(n, []);
  }
  for (let idx = 0; idx < mContests; idx += 1) {
    for (const n of normalized[idx].numbers) {
      appearancesMap.get(n)?.push(idx);
    }
  }

  const items: Array<{
    number: number;
    appearances_in_period: number;
    never_appeared_in_period: boolean;
    last_contest_number: number | null;
    last_draw_date: string | null;
    contests_since_last_seen: number | null;
    mean_interval: number | null;
    min_interval: number | null;
    max_interval: number | null;
    median_interval: number | null;
  }> = [];

  const gapHistMap = new Map<number, number>();
  for (let n = opts.universe_min; n <= opts.universe_max; n += 1) {
    const idxs = appearancesMap.get(n) ?? [];
    if (idxs.length === 0) {
      items.push({
        number: n,
        appearances_in_period: 0,
        never_appeared_in_period: true,
        last_contest_number: null,
        last_draw_date: null,
        contests_since_last_seen: null,
        mean_interval: null,
        min_interval: null,
        max_interval: null,
        median_interval: null,
      });
      continue;
    }

    const lastIdx = idxs[idxs.length - 1];
    const lastContest = normalized[lastIdx];
    const recencyGap = mContests - 1 - lastIdx;
    const gaps: number[] = [];
    for (let i = 1; i < idxs.length; i += 1) {
      const gap = idxs[i] - idxs[i - 1];
      gaps.push(gap);
      gapHistMap.set(gap, (gapHistMap.get(gap) ?? 0) + 1);
    }

    let minGap: number | null = null;
    let maxGap: number | null = null;
    let meanGap: number | null = null;
    let medGap: number | null = null;
    if (gaps.length > 0) {
      const sortedGaps = [...gaps].sort((a, b) => a - b);
      minGap = sortedGaps[0];
      maxGap = sortedGaps[sortedGaps.length - 1];
      meanGap = mean(gaps);
      medGap = medianSorted(sortedGaps);
    }

    items.push({
      number: n,
      appearances_in_period: idxs.length,
      never_appeared_in_period: false,
      last_contest_number: lastContest.contest_number,
      last_draw_date: lastContest.draw_date,
      contests_since_last_seen: recencyGap,
      mean_interval: meanGap,
      min_interval: minGap,
      max_interval: maxGap,
      median_interval: medGap,
    });
  }

  const intervalDistribution = [...gapHistMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([interval_contests, occurrences]) => ({ interval_contests, occurrences }));

  return {
    metadata,
    items,
    interval_distribution: intervalDistribution,
    non_predictive_explanation:
      "A métrica 'concursos desde a última aparição' descreve apenas a distância temporal observada " +
      "até o último sorteio ingerido. Ela não representa 'atraso acumulando chance': a probabilidade " +
      'teórica no próximo concurso permanece exatamente idêntica para todas as dezenas.',
  };
}

export function computeContestDistributionsLocal(opts: BaseStatisticsOptions) {
  const periodLabel = opts.period_label ?? 'Histórico completo';
  const normalized = normalizeContests(
    opts.contests,
    opts.universe_min,
    opts.universe_max,
    opts.drawn_count
  );
  const totalAvailable =
    opts.total_available_contests !== undefined && opts.total_available_contests !== null
      ? opts.total_available_contests
      : normalized.length;

  const metadata = buildSampleMetadata({
    lotteryCode: opts.lottery_code,
    periodLabel,
    contests: normalized,
    totalAvailableContests: totalAvailable,
    missingContestsCount: opts.missing_contests_count ?? 0,
    datasetVersion: opts.dataset_version ?? null,
    lastUpdatedAt: opts.last_updated_at ?? null,
    sourceSummary: opts.source_summary ?? null,
  });

  const mContests = normalized.length;
  if (mContests === 0) {
    return {
      metadata,
      parity_distribution: [],
      sum_metrics: null,
      amplitude_metrics: null,
      bands_distribution: [],
      consecutives_distribution: [],
      max_consecutive_run_distribution: [],
      endings_distribution: [],
      groups_distribution: [],
    };
  }

  const parityMap = new Map<string, { even: number; odd: number; count: number }>();
  const sums: number[] = [];
  const amplitudes: number[] = [];
  const mins: number[] = [];
  const maxs: number[] = [];
  const consecPairsMap = new Map<number, number>();
  const maxRunMap = new Map<number, number>();
  const endingCounts = new Array<number>(10).fill(0);
  const midpoint = (opts.universe_min + opts.universe_max) / 2.0;
  let lowerHalfTotal = 0;
  let upperHalfTotal = 0;

  const bands: Array<{ min: number; max: number; label: string; hits: number }> = [];
  let start = opts.universe_min;
  while (start <= opts.universe_max) {
    const end = Math.min(opts.universe_max, start + 9);
    bands.push({ min: start, max: end, label: `${pad2(start)}-${pad2(end)}`, hits: 0 });
    start = end + 1;
  }

  for (const c of normalized) {
    const nums = c.numbers;
    let evens = 0;
    let s = 0;
    for (const n of nums) {
      if (n % 2 === 0) evens += 1;
      s += n;
      endingCounts[n % 10] += 1;
      if (n <= midpoint) lowerHalfTotal += 1;
      else upperHalfTotal += 1;
      for (const b of bands) {
        if (n >= b.min && n <= b.max) {
          b.hits += 1;
          break;
        }
      }
    }
    const odds = opts.drawn_count - evens;
    const pKey = `${evens}:${odds}`;
    const existingP = parityMap.get(pKey);
    if (existingP) existingP.count += 1;
    else parityMap.set(pKey, { even: evens, odd: odds, count: 1 });

    sums.push(s);
    mins.push(nums[0]);
    maxs.push(nums[nums.length - 1]);
    amplitudes.push(nums[nums.length - 1] - nums[0]);

    let adjPairs = 0;
    let currentRun = 1;
    let maxRun = 1;
    for (let i = 1; i < nums.length; i += 1) {
      if (nums[i] === nums[i - 1] + 1) {
        adjPairs += 1;
        currentRun += 1;
        if (currentRun > maxRun) maxRun = currentRun;
      } else {
        currentRun = 1;
      }
    }
    consecPairsMap.set(adjPairs, (consecPairsMap.get(adjPairs) ?? 0) + 1);
    maxRunMap.set(maxRun, (maxRunMap.get(maxRun) ?? 0) + 1);
  }

  const sortedSums = [...sums].sort((a, b) => a - b);
  const sumMean = mean(sums);
  const sumStd = populationStdDev(sums, sumMean);
  const sumMin = sortedSums[0];
  const sumMax = sortedSums[sortedSums.length - 1];
  const uniqueSumsCount = new Set(sums).size;

  const binsCount = Math.min(8, Math.max(1, uniqueSumsCount));
  const sumBins: Array<{
    range_label: string;
    min: number;
    max: number;
    count: number;
    percentage: number;
  }> = [];

  if (sumMax === sumMin || binsCount === 1) {
    sumBins.push({
      range_label: `${sumMin}`,
      min: sumMin,
      max: sumMax,
      count: mContests,
      percentage: 100.0,
    });
  } else {
    const step = Math.max(1, Math.ceil((sumMax - sumMin + 1) / binsCount));
    let cur = sumMin;
    while (cur <= sumMax) {
      const hi = Math.min(sumMax, cur + step - 1);
      let cnt = 0;
      for (const val of sums) {
        if (val >= cur && val <= hi) cnt += 1;
      }
      sumBins.push({
        range_label: `${cur}–${hi}`,
        min: cur,
        max: hi,
        count: cnt,
        percentage: (cnt / mContests) * 100.0,
      });
      cur = hi + 1;
    }
  }

  const parityDistribution = [...parityMap.values()]
    .sort((a, b) => b.count - a.count || a.even - b.even)
    .map((entry) => ({
      even_count: entry.even,
      odd_count: entry.odd,
      label: `${entry.even}P / ${entry.odd}I`,
      contests_count: entry.count,
      percentage: (entry.count / mContests) * 100.0,
    }));

  const totalBalls = mContests * opts.drawn_count;
  const universeSize = opts.universe_max - opts.universe_min + 1;

  const endingsDistribution = endingCounts.map((obs, digit) => {
    let universeDigits = 0;
    for (let n = opts.universe_min; n <= opts.universe_max; n += 1) {
      if (n % 10 === digit) universeDigits += 1;
    }
    const expectedShare = universeDigits / universeSize;
    return {
      ending_digit: digit,
      count: obs,
      observed_share: totalBalls > 0 ? obs / totalBalls : 0,
      expected_share: expectedShare,
      percentage: totalBalls > 0 ? (obs / totalBalls) * 100.0 : 0,
    };
  });

  const bandsDistribution = bands.map((b) => {
    const bandSize = b.max - b.min + 1;
    return {
      band_label: b.label,
      range_min: b.min,
      range_max: b.max,
      band_size: bandSize,
      total_hits: b.hits,
      mean_hits_per_contest: b.hits / mContests,
      expected_hits_per_contest: opts.drawn_count * (bandSize / universeSize),
      share_percentage: totalBalls > 0 ? (b.hits / totalBalls) * 100.0 : 0,
    };
  });

  const consecutivesDistribution = [...consecPairsMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([adjacent_pairs_count, contests_count]) => ({
      adjacent_pairs_count,
      contests_count,
      percentage: (contests_count / mContests) * 100.0,
    }));

  const maxConsecutiveRunDistribution = [...maxRunMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([run_length, contests_count]) => ({
      run_length,
      contests_count,
      percentage: (contests_count / mContests) * 100.0,
    }));

  const floorMid = Math.floor(midpoint);
  const groupsDistribution = [
    {
      group_label: `Metade Inferior (${pad2(opts.universe_min)}–${pad2(floorMid)})`,
      total_hits: lowerHalfTotal,
      mean_per_contest: lowerHalfTotal / mContests,
      percentage: totalBalls > 0 ? (lowerHalfTotal / totalBalls) * 100.0 : 0,
    },
    {
      group_label: `Metade Superior (${pad2(floorMid + 1)}–${pad2(opts.universe_max)})`,
      total_hits: upperHalfTotal,
      mean_per_contest: upperHalfTotal / mContests,
      percentage: totalBalls > 0 ? (upperHalfTotal / totalBalls) * 100.0 : 0,
    },
  ];

  const sortedAmps = [...amplitudes].sort((a, b) => a - b);

  return {
    metadata,
    parity_distribution: parityDistribution,
    sum_metrics: {
      mean: sumMean,
      median: medianSorted(sortedSums),
      min: sumMin,
      max: sumMax,
      std_dev: sumStd,
      q25: quantileLinear(sortedSums, 0.25),
      q75: quantileLinear(sortedSums, 0.75),
      bins: sumBins,
    },
    amplitude_metrics: {
      min_number_mean: mean(mins),
      max_number_mean: mean(maxs),
      amplitude_mean: mean(amplitudes),
      amplitude_min: sortedAmps[0],
      amplitude_max: sortedAmps[sortedAmps.length - 1],
    },
    bands_distribution: bandsDistribution,
    consecutives_distribution: consecutivesDistribution,
    max_consecutive_run_distribution: maxConsecutiveRunDistribution,
    endings_distribution: endingsDistribution,
    groups_distribution: groupsDistribution,
  };
}

export function computeCooccurrencesLocal(
  opts: BaseStatisticsOptions & {
    focus_number?: number | null;
    top_limit?: number;
    include_triples?: boolean;
  }
) {
  const periodLabel = opts.period_label ?? 'Histórico completo';
  const normalized = normalizeContests(
    opts.contests,
    opts.universe_min,
    opts.universe_max,
    opts.drawn_count
  );
  const totalAvailable =
    opts.total_available_contests !== undefined && opts.total_available_contests !== null
      ? opts.total_available_contests
      : normalized.length;

  const metadata = buildSampleMetadata({
    lotteryCode: opts.lottery_code,
    periodLabel,
    contests: normalized,
    totalAvailableContests: totalAvailable,
    missingContestsCount: opts.missing_contests_count ?? 0,
    datasetVersion: opts.dataset_version ?? null,
    lastUpdatedAt: opts.last_updated_at ?? null,
    sourceSummary: opts.source_summary ?? null,
  });

  const focusNumber = opts.focus_number ?? null;
  if (
    focusNumber !== null &&
    (!Number.isInteger(focusNumber) ||
      focusNumber < opts.universe_min ||
      focusNumber > opts.universe_max)
  ) {
    throw new LocalStatisticsValidationError(
      `focus_number=${focusNumber} fora do universo [${opts.universe_min}..${opts.universe_max}].`
    );
  }

  const topLimit = Math.max(1, Math.min(100, Math.floor(opts.top_limit ?? 30)));
  const includeTriples = opts.include_triples !== false;
  const mContests = normalized.length;

  if (mContests === 0) {
    return {
      metadata,
      focus_number: focusNumber,
      focus_appearances: null,
      top_pairs: [],
      top_triples: [],
      focus_associations: [],
      triples_computed: false,
      computation_notice: null,
    };
  }

  const universeSize = opts.universe_max - opts.universe_min + 1;
  const pPair =
    opts.drawn_count >= 2 ? exactCombinationRatio(opts.drawn_count, universeSize, 2) : 0;
  const expectedPair = mContests * pPair;

  const pairCounts = new Map<string, { a: number; b: number; count: number }>();
  const focusPairCounts = new Map<number, number>();
  let focusAppearances = 0;

  for (const c of normalized) {
    const nums = c.numbers;
    const len = nums.length;
    let hasFocus = false;
    for (let i = 0; i < len; i += 1) {
      const a = nums[i];
      if (focusNumber !== null && a === focusNumber) hasFocus = true;
      for (let j = i + 1; j < len; j += 1) {
        const b = nums[j];
        const key = `${a}:${b}`;
        const existing = pairCounts.get(key);
        if (existing) existing.count += 1;
        else pairCounts.set(key, { a, b, count: 1 });
      }
    }
    if (hasFocus && focusNumber !== null) {
      focusAppearances += 1;
      for (const n of nums) {
        if (n !== focusNumber) {
          focusPairCounts.set(n, (focusPairCounts.get(n) ?? 0) + 1);
        }
      }
    }
  }

  const topPairs = [...pairCounts.values()]
    .sort((x, y) => y.count - x.count || x.a - y.a || x.b - y.b)
    .slice(0, topLimit)
    .map((p) => ({
      numbers: [p.a, p.b],
      observed_count: p.count,
      observed_rate: p.count / mContests,
      expected_theoretical_count: expectedPair,
      expected_theoretical_rate: pPair,
      difference_from_expected: p.count - expectedPair,
    }));

  const focusAssociations =
    focusNumber !== null
      ? [...focusPairCounts.entries()]
          .sort((a, b) => b[1] - a[1] || a[0] - b[0])
          .slice(0, topLimit)
          .map(([partner_number, observed_count]) => ({
            partner_number,
            observed_count,
            rate_when_focus_appears: focusAppearances > 0 ? observed_count / focusAppearances : 0,
            rate_over_all_contests: observed_count / mContests,
            expected_theoretical_count: expectedPair,
          }))
      : [];

  const triplesPerContestBig = opts.drawn_count >= 3 ? combBigInt(opts.drawn_count, 3) : 0n;
  const triplesOps = BigInt(mContests) * triplesPerContestBig;
  const triplesBudgetOk =
    includeTriples && opts.drawn_count >= 3 && triplesOps <= BigInt(MAX_TRIPLES_OPS_BUDGET);

  let topTriples: Array<{
    numbers: number[];
    observed_count: number;
    observed_rate: number;
    expected_theoretical_count: number;
    expected_theoretical_rate: number;
    difference_from_expected: number;
  }> = [];
  let computationNotice: string | null = null;

  if (triplesBudgetOk) {
    const pTriple = exactCombinationRatio(opts.drawn_count, universeSize, 3);
    const expectedTriple = mContests * pTriple;
    const tripleCounts = new Map<string, { a: number; b: number; d: number; count: number }>();

    for (const c of normalized) {
      const nums = c.numbers;
      const len = nums.length;
      for (let i = 0; i < len; i += 1) {
        const a = nums[i];
        for (let j = i + 1; j < len; j += 1) {
          const b = nums[j];
          for (let k = j + 1; k < len; k += 1) {
            const d = nums[k];
            const key = `${a}:${b}:${d}`;
            const existing = tripleCounts.get(key);
            if (existing) existing.count += 1;
            else tripleCounts.set(key, { a, b, d, count: 1 });
          }
        }
      }
    }

    topTriples = [...tripleCounts.values()]
      .sort((x, y) => y.count - x.count || x.a - y.a || x.b - y.b || x.d - y.d)
      .slice(0, topLimit)
      .map((t) => ({
        numbers: [t.a, t.b, t.d],
        observed_count: t.count,
        observed_rate: t.count / mContests,
        expected_theoretical_count: expectedTriple,
        expected_theoretical_rate: pTriple,
        difference_from_expected: t.count - expectedTriple,
      }));
  } else if (includeTriples && opts.drawn_count >= 3) {
    computationNotice =
      'Cálculo exaustivo de trincas limitado para proteger o orçamento computacional da amostra.';
  }

  return {
    metadata,
    focus_number: focusNumber,
    focus_appearances: focusNumber !== null ? focusAppearances : null,
    top_pairs: topPairs,
    top_triples: topTriples,
    focus_associations: focusAssociations,
    triples_computed: triplesBudgetOk,
    computation_notice: computationNotice,
  };
}

export function compareHistoricalPeriodsLocal(opts: {
  lottery_code: string;
  universe_min: number;
  universe_max: number;
  drawn_count: number;
  dataset_version?: string | null;
  last_updated_at?: string | null;
  periods: Array<{ label: string; contests: StatisticsContestInput[] }>;
}) {
  if (!Array.isArray(opts.periods) || opts.periods.length < 2 || opts.periods.length > 4) {
    throw new LocalStatisticsValidationError(
      'O comparador de períodos exige entre 2 e 4 períodos históricos.'
    );
  }

  const summaries: Array<{
    label: string;
    analyzed_contests_count: number;
    first_contest: number | null;
    last_contest: number | null;
    is_empty_sample: boolean;
    top_5_numbers: ReturnType<typeof computeFrequenciesAndChiSquareLocal>['most_frequent'];
    bottom_5_numbers: ReturnType<typeof computeFrequenciesAndChiSquareLocal>['least_frequent'];
    sum_mean: number | null;
    amplitude_mean: number | null;
    chi_square_p_value: number | null;
  }> = [];

  const freqVectors: number[][] = [];
  for (const period of opts.periods) {
    const label = String(period.label ?? '').trim() || 'Período';
    const freqRes = computeFrequenciesAndChiSquareLocal({
      lottery_code: opts.lottery_code,
      universe_min: opts.universe_min,
      universe_max: opts.universe_max,
      drawn_count: opts.drawn_count,
      contests: period.contests,
      period_label: label,
      dataset_version: opts.dataset_version ?? null,
      last_updated_at: opts.last_updated_at ?? null,
      sort_by: 'number_asc',
    });
    const distRes = computeContestDistributionsLocal({
      lottery_code: opts.lottery_code,
      universe_min: opts.universe_min,
      universe_max: opts.universe_max,
      drawn_count: opts.drawn_count,
      contests: period.contests,
      period_label: label,
      dataset_version: opts.dataset_version ?? null,
      last_updated_at: opts.last_updated_at ?? null,
    });

    const meta = freqRes.metadata;
    freqVectors.push(freqRes.items.map((item) => item.relative_frequency_per_contest));

    summaries.push({
      label,
      analyzed_contests_count: meta.analyzed_contests_count,
      first_contest: meta.first_contest,
      last_contest: meta.last_contest,
      is_empty_sample: meta.is_empty_sample,
      top_5_numbers: freqRes.most_frequent.slice(0, 5),
      bottom_5_numbers: freqRes.least_frequent.slice(0, 5),
      sum_mean: distRes.sum_metrics ? distRes.sum_metrics.mean : null,
      amplitude_mean: distRes.amplitude_metrics ? distRes.amplitude_metrics.amplitude_mean : null,
      chi_square_p_value: freqRes.chi_square_test ? freqRes.chi_square_test.p_value : null,
    });
  }

  const counts = summaries.map((s) => s.analyzed_contests_count);
  const nonZeroCounts = counts.filter((c) => c > 0);
  const heterogeneousSizes = new Set(counts).size > 1;
  let sizeWarning: string | null = null;
  if (nonZeroCounts.length < counts.length) {
    sizeWarning = 'Um ou mais períodos selecionados não possuem concursos ingeridos.';
  } else if (heterogeneousSizes) {
    sizeWarning =
      `Atenção metodológica: os períodos possuem tamanhos amostrais heterogêneos ([${counts.join(', ')}]). ` +
      'Períodos menores apresentam maior variância nas taxas relativas.';
  }

  const baseline = summaries[0];
  const universeNumbers: number[] = [];
  for (let n = opts.universe_min; n <= opts.universe_max; n += 1) {
    universeNumbers.push(n);
  }

  const deltasVsBaseline = summaries.slice(1).map((comp, relIdx) => {
    const idx = relIdx + 1;
    if (baseline.analyzed_contests_count === 0 || comp.analyzed_contests_count === 0) {
      return {
        period_label: comp.label,
        baseline_label: baseline.label,
        comparable: false,
        biggest_relative_increases: [],
        biggest_relative_decreases: [],
      };
    }

    const diffs = universeNumbers.map((num, i) => ({
      number: num,
      baseline_rate: freqVectors[0][i],
      period_rate: freqVectors[idx][i],
      rate_delta: freqVectors[idx][i] - freqVectors[0][i],
    }));

    const increases = [...diffs]
      .sort((a, b) => b.rate_delta - a.rate_delta || a.number - b.number)
      .slice(0, 5);
    const decreases = [...diffs]
      .sort((a, b) => a.rate_delta - b.rate_delta || a.number - b.number)
      .slice(0, 5);

    return {
      period_label: comp.label,
      baseline_label: baseline.label,
      comparable: true,
      biggest_relative_increases: increases,
      biggest_relative_decreases: decreases,
    };
  });

  return {
    lottery_code: opts.lottery_code,
    periods: summaries,
    deltas_vs_baseline: deltasVsBaseline,
    heterogeneous_sizes: heterogeneousSizes,
    sample_size_warning: sizeWarning,
    execution_source: LOCAL_STATISTICS_EXECUTION_SOURCE,
    axiom_notice: INDEPENDENCE_AXIOM_STATEMENT,
    descriptive_disclaimer: DESCRIPTIVE_STATISTICS_DISCLAIMER,
  };
}

/**
 * Análise de tendências puramente descritivas por janelas cronológicas (Etapa 6.0).
 * Não existe no motor Python legado; adicionada para descrever evolução temporal
 * observada (média da soma, paridade, amplitude e inclinação linear amostral)
 * sem qualquer inferência preditiva.
 */
export function computeDescriptiveTrendsLocal(opts: BaseStatisticsOptions) {
  const periodLabel = opts.period_label ?? 'Histórico completo';
  const normalized = normalizeContests(
    opts.contests,
    opts.universe_min,
    opts.universe_max,
    opts.drawn_count
  );
  const totalAvailable =
    opts.total_available_contests !== undefined && opts.total_available_contests !== null
      ? opts.total_available_contests
      : normalized.length;

  const metadata = buildSampleMetadata({
    lotteryCode: opts.lottery_code,
    periodLabel,
    contests: normalized,
    totalAvailableContests: totalAvailable,
    missingContestsCount: opts.missing_contests_count ?? 0,
    datasetVersion: opts.dataset_version ?? null,
    lastUpdatedAt: opts.last_updated_at ?? null,
    sourceSummary: opts.source_summary ?? null,
  });

  const n = normalized.length;
  const universeSize = opts.universe_max - opts.universe_min + 1;
  let evensInUniverse = 0;
  for (let v = opts.universe_min; v <= opts.universe_max; v += 1) {
    if (v % 2 === 0) evensInUniverse += 1;
  }
  const theoreticalExpectedSum = opts.drawn_count * ((opts.universe_min + opts.universe_max) / 2.0);
  const theoreticalExpectedEvens = opts.drawn_count * (evensInUniverse / universeSize);

  if (n === 0) {
    return {
      metadata,
      theoretical_expected_sum: theoreticalExpectedSum,
      theoretical_expected_evens: theoreticalExpectedEvens,
      overall_sum_mean: null,
      overall_even_mean: null,
      overall_amplitude_mean: null,
      sum_linear_slope_per_contest: null,
      sum_first_half_mean: null,
      sum_second_half_mean: null,
      sum_half_delta: null,
      even_first_half_mean: null,
      even_second_half_mean: null,
      even_half_delta: null,
      amplitude_first_half_mean: null,
      amplitude_second_half_mean: null,
      amplitude_half_delta: null,
      trend_classification: 'amostra_insuficiente' as const,
      window_size: 0,
      windows: [],
      non_predictive_notice: TRENDS_NON_PREDICTIVE_NOTICE,
    };
  }

  const sums: number[] = [];
  const evens: number[] = [];
  const amplitudes: number[] = [];
  for (const c of normalized) {
    let s = 0;
    let eCount = 0;
    for (const num of c.numbers) {
      s += num;
      if (num % 2 === 0) eCount += 1;
    }
    sums.push(s);
    evens.push(eCount);
    amplitudes.push(c.numbers[c.numbers.length - 1] - c.numbers[0]);
  }

  const overallSumMean = mean(sums);
  const overallEvenMean = mean(evens);
  const overallAmplitudeMean = mean(amplitudes);

  // Inclinação linear (OLS) da soma em função do índice cronológico 0..n-1
  let sumLinearSlope: number | null = null;
  if (n >= 2) {
    const xMean = (n - 1) / 2.0;
    let numerator = 0;
    let denominator = 0;
    for (let i = 0; i < n; i += 1) {
      const dx = i - xMean;
      numerator += dx * (sums[i] - overallSumMean);
      denominator += dx * dx;
    }
    sumLinearSlope = denominator > 0 ? numerator / denominator : 0;
  }

  const splitIdx = Math.floor(n / 2);
  const sumFirstHalf = splitIdx > 0 ? mean(sums.slice(0, splitIdx)) : null;
  const sumSecondHalf = splitIdx > 0 ? mean(sums.slice(splitIdx)) : null;
  const sumHalfDelta =
    sumFirstHalf !== null && sumSecondHalf !== null ? sumSecondHalf - sumFirstHalf : null;

  const evenFirstHalf = splitIdx > 0 ? mean(evens.slice(0, splitIdx)) : null;
  const evenSecondHalf = splitIdx > 0 ? mean(evens.slice(splitIdx)) : null;
  const evenHalfDelta =
    evenFirstHalf !== null && evenSecondHalf !== null ? evenSecondHalf - evenFirstHalf : null;

  const ampFirstHalf = splitIdx > 0 ? mean(amplitudes.slice(0, splitIdx)) : null;
  const ampSecondHalf = splitIdx > 0 ? mean(amplitudes.slice(splitIdx)) : null;
  const ampHalfDelta =
    ampFirstHalf !== null && ampSecondHalf !== null ? ampSecondHalf - ampFirstHalf : null;

  let trendClassification:
    | 'amostra_insuficiente'
    | 'estavel'
    | 'inclinacao_ascendente_leve'
    | 'inclinacao_descendente_leve' = 'amostra_insuficiente';

  if (n >= 4 && sumLinearSlope !== null && theoreticalExpectedSum > 0) {
    const totalProjectedChange = sumLinearSlope * (n - 1);
    const relativeChange = totalProjectedChange / theoreticalExpectedSum;
    if (Math.abs(relativeChange) < 0.05) {
      trendClassification = 'estavel';
    } else if (relativeChange > 0) {
      trendClassification = 'inclinacao_ascendente_leve';
    } else {
      trendClassification = 'inclinacao_descendente_leve';
    }
  }

  // Até 12 janelas cronológicas contíguas
  const targetWindows = Math.min(12, Math.max(1, n >= 4 ? Math.min(12, Math.ceil(n / 2)) : 1));
  const windowSize = Math.max(1, Math.ceil(n / targetWindows));
  const windows: Array<{
    window_index: number;
    label: string;
    first_contest: number;
    last_contest: number;
    contests_count: number;
    sum_mean: number;
    sum_delta_vs_overall: number;
    expected_sum: number;
    even_mean: number;
    amplitude_mean: number;
    unique_numbers_count: number;
  }> = [];

  for (let start = 0; start < n; start += windowSize) {
    const end = Math.min(n, start + windowSize);
    const slice = normalized.slice(start, end);
    const sSlice = sums.slice(start, end);
    const eSlice = evens.slice(start, end);
    const aSlice = amplitudes.slice(start, end);
    const uniqueNums = new Set<number>();
    for (const c of slice) {
      for (const num of c.numbers) uniqueNums.add(num);
    }
    const wSumMean = mean(sSlice);
    windows.push({
      window_index: windows.length + 1,
      label: `#${slice[0].contest_number}–#${slice[slice.length - 1].contest_number}`,
      first_contest: slice[0].contest_number,
      last_contest: slice[slice.length - 1].contest_number,
      contests_count: slice.length,
      sum_mean: wSumMean,
      sum_delta_vs_overall: wSumMean - overallSumMean,
      expected_sum: theoreticalExpectedSum,
      even_mean: mean(eSlice),
      amplitude_mean: mean(aSlice),
      unique_numbers_count: uniqueNums.size,
    });
  }

  return {
    metadata,
    theoretical_expected_sum: theoreticalExpectedSum,
    theoretical_expected_evens: theoreticalExpectedEvens,
    overall_sum_mean: overallSumMean,
    overall_even_mean: overallEvenMean,
    overall_amplitude_mean: overallAmplitudeMean,
    sum_linear_slope_per_contest: sumLinearSlope,
    sum_first_half_mean: sumFirstHalf,
    sum_second_half_mean: sumSecondHalf,
    sum_half_delta: sumHalfDelta,
    even_first_half_mean: evenFirstHalf,
    even_second_half_mean: evenSecondHalf,
    even_half_delta: evenHalfDelta,
    amplitude_first_half_mean: ampFirstHalf,
    amplitude_second_half_mean: ampSecondHalf,
    amplitude_half_delta: ampHalfDelta,
    trend_classification: trendClassification,
    window_size: windowSize,
    windows,
    non_predictive_notice: TRENDS_NON_PREDICTIVE_NOTICE,
  };
}

/**
 * Auditoria estruturada de integridade de uma série de concursos (Etapa 6.0).
 * Identifica duplicidades, dezenas inválidas/repetidas/fora de faixa, estados
 * inelegíveis e lacunas de numeração sem inventar nem alterar dados oficiais.
 */
export function auditContestsSeriesLocal(opts: {
  universe_min: number;
  universe_max: number;
  drawn_count: number;
  contests: ReadonlyArray<{
    contest_number: unknown;
    draw_date?: string | null;
    numbers?: unknown;
    validation_status?: string;
    source_name?: string | null;
  }>;
}) {
  validateDomainParams(opts.universe_min, opts.universe_max, opts.drawn_count);

  const seenContestNumbers = new Set<number>();
  const duplicateContestNumbers = new Set<number>();
  const validContestNumbers: number[] = [];
  const provenanceSources: Record<string, number> = {};
  const issues: Array<{
    index: number;
    contest_number: number | null;
    issue_type:
      | 'invalid_contest_number'
      | 'duplicate_contest'
      | 'ineligible_status'
      | 'invalid_numbers_count'
      | 'duplicate_number_in_draw'
      | 'number_out_of_range'
      | 'non_integer_number';
    message: string;
  }> = [];

  const pushIssue = (issue: (typeof issues)[number]) => {
    if (issues.length < MAX_AUDIT_ISSUES) issues.push(issue);
  };

  let validCount = 0;
  let duplicateContestsCount = 0;
  let invalidNumbersCount = 0;
  let ineligibleStatusCount = 0;
  let earliestDrawDate: string | null = null;
  let latestDrawDate: string | null = null;

  for (let i = 0; i < opts.contests.length; i += 1) {
    const raw = opts.contests[i];
    const cNum = Number(raw.contest_number);
    const hasValidCNum = Number.isInteger(cNum) && cNum >= 1;

    if (!hasValidCNum) {
      invalidNumbersCount += 1;
      pushIssue({
        index: i,
        contest_number: null,
        issue_type: 'invalid_contest_number',
        message: `Registro no índice ${i} possui número de concurso inválido (${String(raw.contest_number)}).`,
      });
      continue;
    }

    if (seenContestNumbers.has(cNum)) {
      duplicateContestsCount += 1;
      duplicateContestNumbers.add(cNum);
      pushIssue({
        index: i,
        contest_number: cNum,
        issue_type: 'duplicate_contest',
        message: `Concurso #${cNum} duplicado na série enviada (índice ${i}).`,
      });
      continue;
    }
    seenContestNumbers.add(cNum);

    const status = String(raw.validation_status ?? 'valid').trim();
    if (!ELIGIBLE_VALIDATION_STATUSES.has(status)) {
      ineligibleStatusCount += 1;
      pushIssue({
        index: i,
        contest_number: cNum,
        issue_type: 'ineligible_status',
        message: `Concurso #${cNum} possui status inelegível '${status}'.`,
      });
      continue;
    }

    if (!Array.isArray(raw.numbers) || raw.numbers.length !== opts.drawn_count) {
      invalidNumbersCount += 1;
      const got = Array.isArray(raw.numbers) ? raw.numbers.length : 'ausente';
      pushIssue({
        index: i,
        contest_number: cNum,
        issue_type: 'invalid_numbers_count',
        message: `Concurso #${cNum} possui ${got} dezena(s) (esperado: ${opts.drawn_count}).`,
      });
      continue;
    }

    let rowValid = true;
    const seenInDraw = new Set<number>();
    for (const rawNum of raw.numbers) {
      const n = Number(rawNum);
      if (!Number.isInteger(n)) {
        rowValid = false;
        pushIssue({
          index: i,
          contest_number: cNum,
          issue_type: 'non_integer_number',
          message: `Concurso #${cNum} contém valor não inteiro (${String(rawNum)}).`,
        });
        break;
      }
      if (seenInDraw.has(n)) {
        rowValid = false;
        pushIssue({
          index: i,
          contest_number: cNum,
          issue_type: 'duplicate_number_in_draw',
          message: `Concurso #${cNum} contém dezena repetida (${n}).`,
        });
        break;
      }
      seenInDraw.add(n);
      if (n < opts.universe_min || n > opts.universe_max) {
        rowValid = false;
        pushIssue({
          index: i,
          contest_number: cNum,
          issue_type: 'number_out_of_range',
          message: `Dezena ${n} no concurso #${cNum} fora do universo [${opts.universe_min}..${opts.universe_max}].`,
        });
        break;
      }
    }

    if (!rowValid) {
      invalidNumbersCount += 1;
      continue;
    }

    validCount += 1;
    validContestNumbers.push(cNum);
    const sName = raw.source_name?.trim() || 'Não informada';
    provenanceSources[sName] = (provenanceSources[sName] ?? 0) + 1;

    if (raw.draw_date) {
      if (!earliestDrawDate || raw.draw_date < earliestDrawDate) earliestDrawDate = raw.draw_date;
      if (!latestDrawDate || raw.draw_date > latestDrawDate) latestDrawDate = raw.draw_date;
    }
  }

  validContestNumbers.sort((a, b) => a - b);
  const missingGaps: Array<{ fromMissing: number; toMissing: number; missingCount: number }> = [];
  let missingContestsCount = 0;
  for (let i = 1; i < validContestNumbers.length; i += 1) {
    const prev = validContestNumbers[i - 1];
    const curr = validContestNumbers[i];
    if (curr - prev > 1) {
      const gapLen = curr - prev - 1;
      missingContestsCount += gapLen;
      if (missingGaps.length < 100) {
        missingGaps.push({
          fromMissing: prev + 1,
          toMissing: curr - 1,
          missingCount: gapLen,
        });
      }
    }
  }

  return {
    execution_source: LOCAL_STATISTICS_EXECUTION_SOURCE,
    total_submitted: opts.contests.length,
    valid_count: validCount,
    duplicate_contests_count: duplicateContestsCount,
    duplicate_contest_numbers: [...duplicateContestNumbers].sort((a, b) => a - b),
    invalid_numbers_count: invalidNumbersCount,
    ineligible_status_count: ineligibleStatusCount,
    missing_gaps_count: missingGaps.length,
    missing_contests_count: missingContestsCount,
    missing_gaps: missingGaps,
    is_complete_sequence:
      duplicateContestsCount === 0 &&
      invalidNumbersCount === 0 &&
      ineligibleStatusCount === 0 &&
      missingContestsCount === 0,
    earliest_draw_date: earliestDrawDate,
    latest_draw_date: latestDrawDate,
    provenance_sources: provenanceSources,
    issues_truncated: issues.length >= MAX_AUDIT_ISSUES,
    issues,
  };
}

export function computeStatisticsOverviewLocal(opts: BaseStatisticsOptions) {
  const freq = computeFrequenciesAndChiSquareLocal(opts);
  const intervals = computeIntervalsAndRecencyLocal(opts);
  const distributions = computeContestDistributionsLocal(opts);
  const cooccurrences = computeCooccurrencesLocal({
    ...opts,
    top_limit: 20,
    include_triples: true,
  });
  const trends = computeDescriptiveTrendsLocal(opts);

  return {
    metadata: freq.metadata,
    frequencies: {
      items: freq.items,
      frequency_histogram: freq.frequency_histogram,
      most_frequent: freq.most_frequent,
      least_frequent: freq.least_frequent,
      chi_square_test: freq.chi_square_test,
    },
    intervals: {
      items: intervals.items,
      interval_distribution: intervals.interval_distribution,
      non_predictive_explanation: intervals.non_predictive_explanation,
    },
    distributions: {
      parity_distribution: distributions.parity_distribution,
      sum_metrics: distributions.sum_metrics,
      amplitude_metrics: distributions.amplitude_metrics,
      bands_distribution: distributions.bands_distribution,
      consecutives_distribution: distributions.consecutives_distribution,
      max_consecutive_run_distribution: distributions.max_consecutive_run_distribution,
      endings_distribution: distributions.endings_distribution,
      groups_distribution: distributions.groups_distribution,
    },
    cooccurrences: {
      top_pairs: cooccurrences.top_pairs,
      top_triples: cooccurrences.top_triples,
      triples_computed: cooccurrences.triples_computed,
      computation_notice: cooccurrences.computation_notice,
    },
    trends: {
      theoretical_expected_sum: trends.theoretical_expected_sum,
      theoretical_expected_evens: trends.theoretical_expected_evens,
      overall_sum_mean: trends.overall_sum_mean,
      overall_even_mean: trends.overall_even_mean,
      overall_amplitude_mean: trends.overall_amplitude_mean,
      sum_linear_slope_per_contest: trends.sum_linear_slope_per_contest,
      sum_first_half_mean: trends.sum_first_half_mean,
      sum_second_half_mean: trends.sum_second_half_mean,
      sum_half_delta: trends.sum_half_delta,
      even_first_half_mean: trends.even_first_half_mean,
      even_second_half_mean: trends.even_second_half_mean,
      even_half_delta: trends.even_half_delta,
      amplitude_first_half_mean: trends.amplitude_first_half_mean,
      amplitude_second_half_mean: trends.amplitude_second_half_mean,
      amplitude_half_delta: trends.amplitude_half_delta,
      trend_classification: trends.trend_classification,
      window_size: trends.window_size,
      windows: trends.windows,
      non_predictive_notice: trends.non_predictive_notice,
    },
  };
}

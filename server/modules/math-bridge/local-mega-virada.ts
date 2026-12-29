import crypto from 'node:crypto';
import { MATHEMATICAL_INDEPENDENCE_AXIOM } from './client.ts';

/**
 * Motor matemático local em Node.js (BigInt exato) para a Mega da Virada.
 *
 * Princípios obrigatórios:
 * - Gera exatamente 5 apostas simples de 6 dezenas distintas entre 01 e 60.
 * - Garante 30 dezenas distintas entre si nos 5 jogos (pares totalmente disjuntos).
 * - Quando não há semente informada, sorteia semente com CSPRNG (`crypto.randomInt`)
 *   e embaralha [01..60] via Fisher-Yates com fluxo determinístico SHA-256 + amostragem
 *   por rejeição (zero viés de módulo, reprodutível pela semente registrada).
 * - Calcula probabilidades EXATAS em `BigInt` via DP sobre os 5 bilhetes disjuntos
 *   (equivalente à inclusão-exclusão exata, sem aproximações numéricas).
 * - Não utiliza filtros preditivos nem afirma vantagem probabilística individual.
 */

export const MEGA_VIRADA_LOCAL_ENGINE_VERSION = '1.0.0';
export const MEGA_VIRADA_LOTTERY_CODE = 'mega-sena' as const;
export const MEGA_VIRADA_UNIVERSE_SIZE = 60 as const;
export const MEGA_VIRADA_DRAWN_COUNT = 6 as const;
export const MEGA_VIRADA_CHOSEN_COUNT = 6 as const;
export const MEGA_VIRADA_GAMES_COUNT = 5 as const;
export const MEGA_VIRADA_TOTAL_POSITIONS = 30 as const;
export const MEGA_VIRADA_MAX_SEED = 2_147_483_647 as const;
export const MEGA_VIRADA_TOTAL_COMBINATIONS = '50063860' as const;
export const MEGA_VIRADA_EXECUTION_SOURCE = 'nodejs_local_bigint' as const;

const TIER_NAMES: Record<number, string> = {
  6: 'Sena (6 acertos)',
  5: 'Quina (5 acertos)',
  4: 'Quadra (4 acertos)',
};

export const LOCAL_MEGA_VIRADA_LIMITATIONS: string[] = [
  'Cada sorteio da Mega-Sena/Mega da Virada é estatisticamente independente e equiprovável: P(E_t | H_{t-1}) = P(E_t).',
  'Distribuir 30 dezenas distintas entre os 5 jogos elimina sobreposição e maximiza a cobertura de pares e trincas possíveis para 5 bilhetes, mas NÃO aumenta a probabilidade individual de qualquer dezena ser sorteada.',
  'A probabilidade exata da Sena para 5 apostas simples distintas é sempre 5 / 50.063.860 = 1 / 10.012.772, independentemente das dezenas escolhidas.',
  'Paridade, soma das dezenas, faixas numéricas e distribuição de frequência são exibidas exclusivamente para fins descritivos — não constituem vantagem preditiva.',
  'Cobertura de pares e trincas não equivale a garantia de premiação: um prêmio só ocorre se o sorteio oficial coincidir com pelo menos 4 dezenas de uma mesma aposta.',
  'Este módulo não estima valores de rateio nem retorno financeiro esperado, pois o prêmio real depende da arrecadação e do número de ganhadores.',
];

export const LOCAL_MEGA_VIRADA_FORMULAS: Array<{ name: string; expression: string }> = [
  {
    name: 'Espaço amostral da Mega-Sena',
    expression: 'C(60, 6) = 60! / (6! × 54!) = 50.063.860',
  },
  {
    name: 'Probabilidade exata da Sena (5 apostas simples distintas)',
    expression: 'P(⋃_{i=1}^{5} { |D ∩ B_i| = 6 }) = 5 / C(60, 6) = 1 / 10.012.772',
  },
  {
    name: 'União exata por faixa (Quina e Quadra — apostas disjuntas)',
    expression:
      'P(⋃_{i=1}^{5} E_{i,h}) = |{ D ⊆ {1..60}, |D|=6 : ∃i, |D ∩ B_i| = h }| / C(60, 6)',
  },
  {
    name: 'Cálculo exato em BigInt via contagem de átomos disjuntos',
    expression:
      '∑ C(6, h_1)·C(6, h_2)·C(6, h_3)·C(6, h_4)·C(6, h_5)·C(30, 6 − ∑h_i) = C(60, 6)',
  },
  {
    name: 'Cobertura combinatória de pares (t=2) e trincas (t=3)',
    expression: 'Cobertura(t) = |⋃_{i=1}^{5} C(B_i, t)| / C(60, t)',
  },
];

export interface LocalMegaViradaProbabilityEntry {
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
  overlap_adjustment: string;
  is_exact: true;
  method: 'exact_venn_atom_dp';
  definition: string;
}

export interface LocalMegaViradaResult {
  module: 'mega_virada_generator';
  lottery_code: 'mega-sena';
  configuration: {
    universe_size: 60;
    universe_min: 1;
    universe_max: 60;
    drawn_count: 6;
    chosen_count: 6;
    games_count: 5;
    total_positions: 30;
    total_combinations: '50063860';
  };
  games: number[][];
  probabilities: {
    total_combinations: '50063860';
    total_counted_check: '50063860';
    calculation_method: 'exact_venn_atom_dp';
    is_exact: true;
    at_least_one_bet_by_tier: LocalMegaViradaProbabilityEntry[];
    best_tier_exclusive: LocalMegaViradaProbabilityEntry[];
    any_prize_union: LocalMegaViradaProbabilityEntry;
    no_prize: {
      raw_numerator: string;
      raw_denominator: '50063860';
      exact_numerator: string;
      exact_denominator: string;
      probability: number;
      percentage: string;
    };
    best_tier_sum_equals_space: true;
  };
  costs: {
    tariff_status: 'verified' | 'unavailable';
    simple_bet_price_cents: number | null;
    unit_bet_cost_cents: string | null;
    games_count: 5;
    total_cost_cents: string | null;
    price_updated_at: string | null;
    price_source: string | null;
    tariff_notice: string | null;
  };
  audit: {
    seed: string;
    seed_auto_generated: boolean;
    generation_method: 'uniform_disjoint_fisher_yates';
    generation_method_label: string;
    engine_version: string;
    generated_at_utc: string;
    distinct_numbers_count: number;
    unused_numbers_count: number;
    duplicate_combinations_count: number;
    used_numbers: number[];
    number_frequency: Array<{ number: number; count: number; pct_of_bets: number }>;
    overlap_matrix: {
      matrix: number[][];
      pair_count: number;
      min_overlap: number;
      max_overlap: number;
      avg_overlap: number;
      disjoint_pairs_count: number;
      total_overlapping_positions: number;
    };
    coverage: {
      pairs: {
        covered_count: string;
        total_universe_pairs: string;
        max_possible_for_5_bets: string;
        efficiency_vs_max_pct: number;
        universe_coverage_percentage: number;
        coverage_fraction: string;
        repeated_appearances: string;
        is_full_coverage_proven: boolean;
      };
      triples: {
        covered_count: string;
        total_universe_triples: string;
        max_possible_for_5_bets: string;
        efficiency_vs_max_pct: number;
        universe_coverage_percentage: number;
        coverage_fraction: string;
        repeated_appearances: string;
        is_full_coverage_proven: boolean;
      };
      coverage_vs_guarantee_notice: string;
    };
    descriptive_distributions: {
      parity: {
        total_even: number;
        total_odd: number;
        ratio_even_pct: number;
      };
      sums: {
        min: number;
        max: number;
        avg: number;
        per_bet: number[];
      };
      ranges_thirds: Array<{ label: string; count: number; pct_of_positions: number }>;
      ranges_decades: Array<{ label: string; count: number; pct_of_positions: number }>;
      per_bet: Array<{
        game_index: number;
        numbers: number[];
        even_count: number;
        odd_count: number;
        sum: number;
        min_number: number;
        max_number: number;
        amplitude: number;
      }>;
      non_predictive_notice: string;
    };
    formulas_used: Array<{ name: string; expression: string }>;
    methodological_limitations: string[];
    axiom_notice: string;
  };
  execution_source: 'nodejs_local_bigint';
}

export interface GenerateLocalMegaViradaOptions {
  seed?: number;
  simpleBetPriceCents?: number | null;
  priceUpdatedAt?: string | null;
  priceSource?: string | null;
}

export class LocalMegaViradaValidationError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.name = 'LocalMegaViradaValidationError';
    this.code = code;
    this.statusCode = statusCode;
  }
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

function formatSignificantDecimal(num: bigint, den: bigint, sigDigits: number): string {
  if (num === 0n) return '0';
  if (num === den) return '1';
  const scaled = (num * 10n ** BigInt(sigDigits + 16)) / den;
  const str = scaled.toString();
  // `exponent` em notação científica (p.ex. 10^-8 para num/den ~ 9.98e-8)
  const exp = str.length - 1 - (sigDigits + 16);
  const rounded = roundDigitString(str, sigDigits);
  const adjustedExp = rounded.carry ? exp + 1 : exp;
  const digits = rounded.digits;
  const lead = digits[0];
  const rest = digits.slice(1);
  return `${lead}.${rest}E${adjustedExp >= 0 ? '+' : ''}${adjustedExp}`;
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

function formatDecimalPct(num: bigint, den: bigint): string {
  if (num === 0n) return '0%';
  if (num === den) return '100%';
  const pct = (Number(num) * 100) / Number(den);
  return `${Number(pct.toPrecision(6))}%`;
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

function buildProbabilityEntry(params: {
  key: string;
  label: string;
  tierHits: number | null;
  rawNum: bigint;
  rawDen: bigint;
  naiveSumNum: bigint;
  singleBetRawNum: bigint;
  definition: string;
}): LocalMegaViradaProbabilityEntry {
  const g = bigintGcd(params.rawNum, params.rawDen);
  const exactNum = params.rawNum / g;
  const exactDen = params.rawDen / g;
  const probability = Number(exactNum) / Number(exactDen);
  const overlapAdj = params.naiveSumNum - params.rawNum;

  return {
    key: params.key,
    label: params.label,
    tier_hits: params.tierHits,
    raw_numerator: params.rawNum.toString(),
    raw_denominator: params.rawDen.toString(),
    exact_numerator: exactNum.toString(),
    exact_denominator: exactDen.toString(),
    reduced_fraction: `${exactNum} / ${exactDen}`,
    probability,
    percentage: formatDecimalPct(exactNum, exactDen),
    scientific_notation: formatSignificantDecimal(exactNum, exactDen, 9),
    odds_one_in: formatRoundedOddsOneIn(exactNum, exactDen),
    odds_one_in_decimal: formatExactOddsOneInDecimal(exactNum, exactDen),
    single_bet_raw_numerator: params.singleBetRawNum.toString(),
    naive_sum_numerator: params.naiveSumNum.toString(),
    overlap_adjustment: overlapAdj.toString(),
    is_exact: true,
    method: 'exact_venn_atom_dp',
    definition: params.definition,
  };
}

/**
 * Gerador pseudoaleatório determinístico uniforme baseado em SHA-256 em modo contador
 * com amostragem por rejeição (zero viés de módulo).
 */
function createSeededUniformRandomInt(seed: number): (bound: number) => number {
  let counter = 0;
  let buffer = Buffer.alloc(0);
  let offset = 0;

  const nextUint32 = (): number => {
    if (offset + 4 > buffer.length) {
      buffer = crypto
        .createHash('sha256')
        .update(`lotus-ai:mega-virada:v1:${seed}:${counter}`, 'utf8')
        .digest();
      counter += 1;
      offset = 0;
    }
    const val = buffer.readUInt32BE(offset);
    offset += 4;
    return val;
  };

  const UINT32_SPACE = 0x1_0000_0000;
  return (bound: number): number => {
    if (!Number.isInteger(bound) || bound <= 0 || bound > UINT32_SPACE) {
      throw new RangeError(`bound inválido para amostragem uniforme: ${bound}`);
    }
    if (bound === 1) return 0;
    const limit = UINT32_SPACE - (UINT32_SPACE % bound);
    let candidate = nextUint32();
    while (candidate >= limit) {
      candidate = nextUint32();
    }
    return candidate % bound;
  };
}

function generateDisjointFiveGames(seed: number): number[][] {
  const randInt = createSeededUniformRandomInt(seed);
  const pool = Array.from({ length: MEGA_VIRADA_UNIVERSE_SIZE }, (_, idx) => idx + 1);

  // Embaralhamento parcial de Fisher-Yates para selecionar exatamente 30 dezenas distintas
  // com probabilidade perfeitamente uniforme sobre todas as permutações.
  for (let i = 0; i < MEGA_VIRADA_TOTAL_POSITIONS; i += 1) {
    const j = i + randInt(MEGA_VIRADA_UNIVERSE_SIZE - i);
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }

  const games: number[][] = [];
  for (let g = 0; g < MEGA_VIRADA_GAMES_COUNT; g += 1) {
    const start = g * MEGA_VIRADA_CHOSEN_COUNT;
    const bet = pool.slice(start, start + MEGA_VIRADA_CHOSEN_COUNT).sort((a, b) => a - b);
    games.push(bet);
  }
  return games;
}

/**
 * Calcula exatamente em BigInt a distribuição conjunta de acertos sobre 5 apostas
 * simples de 6 dezenas totalmente disjuntas (30 dezenas distintas em {1..60}).
 */
function computeExactDisjointProbabilities(games: number[][]) {
  const q = games.length;
  const k = MEGA_VIRADA_DRAWN_COUNT;
  const n = MEGA_VIRADA_UNIVERSE_SIZE;
  const totalSpace = bigintComb(n, k);

  // Partição do universo em átomos de Venn: para apostas disjuntas, cada aposta forma
  // um átomo independente de tamanho 6 e o complemento possui 30 dezenas.
  const unionSet = new Set(games.flat());
  const outsideCount = n - unionSet.size;
  if (unionSet.size !== q * k || outsideCount !== 30) {
    throw new Error('As 5 apostas devem conter exatamente 30 dezenas distintas entre si.');
  }

  const tiers = [6, 5, 4] as const;
  const atLeastOneCounts = new Map<number, bigint>([
    [6, 0n],
    [5, 0n],
    [4, 0n],
  ]);
  const bestTierCounts = new Map<number, bigint>([
    [6, 0n],
    [5, 0n],
    [4, 0n],
  ]);

  let anyPrizeCount = 0n;
  let noPrizeCount = 0n;
  let totalCounted = 0n;

  const hits = new Array<number>(q).fill(0);
  const walk = (betIdx: number, chosenSoFar: number, ways: bigint): void => {
    if (betIdx === q) {
      const needOutside = k - chosenSoFar;
      if (needOutside < 0 || needOutside > outsideCount) return;
      const drawWays = ways * bigintComb(outsideCount, needOutside);
      totalCounted += drawWays;

      let bestPrize = 0;
      for (let i = 0; i < q; i += 1) {
        const h = hits[i];
        if (h === 6 || h === 5 || h === 4) {
          atLeastOneCounts.set(h, (atLeastOneCounts.get(h) ?? 0n) + drawWays);
          if (h > bestPrize) bestPrize = h;
        }
      }

      if (bestPrize > 0) {
        bestTierCounts.set(bestPrize, (bestTierCounts.get(bestPrize) ?? 0n) + drawWays);
        anyPrizeCount += drawWays;
      } else {
        noPrizeCount += drawWays;
      }
      return;
    }

    const maxTake = Math.min(k, k - chosenSoFar);
    for (let take = 0; take <= maxTake; take += 1) {
      hits[betIdx] = take;
      walk(betIdx + 1, chosenSoFar + take, ways * bigintComb(k, take));
    }
  };

  walk(0, 0, 1n);

  if (totalCounted !== totalSpace) {
    throw new Error(
      `Invariante violada no cálculo exato: contado=${totalCounted} != esperado=${totalSpace}.`
    );
  }

  const singleCounts = new Map<number, bigint>();
  let singleAnyCount = 0n;
  for (const h of tiers) {
    const c = bigintComb(k, h) * bigintComb(n - k, k - h);
    singleCounts.set(h, c);
    singleAnyCount += c;
  }

  const atLeastOneEntries = tiers.map((h) =>
    buildProbabilityEntry({
      key: `hits_${h}`,
      label: TIER_NAMES[h],
      tierHits: h,
      rawNum: atLeastOneCounts.get(h) ?? 0n,
      rawDen: totalSpace,
      naiveSumNum: BigInt(q) * (singleCounts.get(h) ?? 0n),
      singleBetRawNum: singleCounts.get(h) ?? 0n,
      definition: `União exata dos sorteios em que ao menos 1 das ${q} apostas faz exatamente ${h} acertos.`,
    })
  );

  const bestTierEntries = tiers.map((h) =>
    buildProbabilityEntry({
      key: `best_hits_${h}`,
      label: TIER_NAMES[h],
      tierHits: h,
      rawNum: bestTierCounts.get(h) ?? 0n,
      rawDen: totalSpace,
      naiveSumNum: BigInt(q) * (singleCounts.get(h) ?? 0n),
      singleBetRawNum: singleCounts.get(h) ?? 0n,
      definition: `Sorteios em que a melhor faixa atingida entre as ${q} apostas é exatamente ${h} acertos (mutuamente exclusivo).`,
    })
  );

  const anyPrizeEntry = buildProbabilityEntry({
    key: 'any_prize',
    label: 'Qualquer prêmio (Quadra, Quina ou Sena)',
    tierHits: null,
    rawNum: anyPrizeCount,
    rawDen: totalSpace,
    naiveSumNum: BigInt(q) * singleAnyCount,
    singleBetRawNum: singleAnyCount,
    definition: `União exata dos sorteios em que ao menos 1 das ${q} apostas atinge alguma faixa premiada.`,
  });

  const noPrizeGcd = bigintGcd(noPrizeCount, totalSpace);
  const bestSum =
    (bestTierCounts.get(6) ?? 0n) +
    (bestTierCounts.get(5) ?? 0n) +
    (bestTierCounts.get(4) ?? 0n) +
    noPrizeCount;

  if (bestSum !== totalSpace) {
    throw new Error('Soma das faixas exclusivas + sem prêmio diverge de C(60, 6).');
  }

  return {
    total_combinations: '50063860' as const,
    total_counted_check: '50063860' as const,
    calculation_method: 'exact_venn_atom_dp' as const,
    is_exact: true as const,
    at_least_one_bet_by_tier: atLeastOneEntries,
    best_tier_exclusive: bestTierEntries,
    any_prize_union: anyPrizeEntry,
    no_prize: {
      raw_numerator: noPrizeCount.toString(),
      raw_denominator: '50063860' as const,
      exact_numerator: (noPrizeCount / noPrizeGcd).toString(),
      exact_denominator: (totalSpace / noPrizeGcd).toString(),
      probability: Number(noPrizeCount) / Number(totalSpace),
      percentage: formatDecimalPct(noPrizeCount, totalSpace),
    },
    best_tier_sum_equals_space: true as const,
  };
}

function computeSubsetCoverage(games: number[][], subsetSize: 2 | 3) {
  const uniqueSubsets = new Set<string>();
  let totalAppearances = 0;

  for (const game of games) {
    if (subsetSize === 2) {
      for (let i = 0; i < game.length; i += 1) {
        for (let j = i + 1; j < game.length; j += 1) {
          uniqueSubsets.add(`${game[i]}-${game[j]}`);
          totalAppearances += 1;
        }
      }
    } else {
      for (let i = 0; i < game.length; i += 1) {
        for (let j = i + 1; j < game.length; j += 1) {
          for (let k = j + 1; k < game.length; k += 1) {
            uniqueSubsets.add(`${game[i]}-${game[j]}-${game[k]}`);
            totalAppearances += 1;
          }
        }
      }
    }
  }

  const coveredCount = BigInt(uniqueSubsets.size);
  const totalUniverse = bigintComb(MEGA_VIRADA_UNIVERSE_SIZE, subsetSize);
  const maxPossible = BigInt(totalAppearances);
  const repeated = maxPossible - coveredCount;
  const g = bigintGcd(coveredCount, totalUniverse);

  return {
    covered_count: coveredCount.toString(),
    total_universe_key: totalUniverse.toString(),
    max_possible_for_5_bets: maxPossible.toString(),
    efficiency_vs_max_pct: Number(((Number(coveredCount) / Number(maxPossible)) * 100).toFixed(2)),
    universe_coverage_percentage: Number(
      ((Number(coveredCount) / Number(totalUniverse)) * 100).toFixed(6)
    ),
    coverage_fraction: `${coveredCount / g} / ${totalUniverse / g}`,
    repeated_appearances: repeated.toString(),
    is_full_coverage_proven: coveredCount === totalUniverse,
  };
}

function buildOverlapMatrix(games: number[][]) {
  const sets = games.map((g) => new Set(g));
  const matrix: number[][] = [];
  const offDiag: number[] = [];
  for (let i = 0; i < sets.length; i += 1) {
    const row: number[] = [];
    for (let j = 0; j < sets.length; j += 1) {
      let overlap = 0;
      for (const n of sets[i]) {
        if (sets[j].has(n)) overlap += 1;
      }
      row.push(overlap);
      if (j > i) offDiag.push(overlap);
    }
    matrix.push(row);
  }
  const sumOff = offDiag.reduce((a, b) => a + b, 0);
  return {
    matrix,
    pair_count: offDiag.length,
    min_overlap: offDiag.length > 0 ? Math.min(...offDiag) : 0,
    max_overlap: offDiag.length > 0 ? Math.max(...offDiag) : 0,
    avg_overlap: offDiag.length > 0 ? Number((sumOff / offDiag.length).toFixed(4)) : 0,
    disjoint_pairs_count: offDiag.filter((o) => o === 0).length,
    total_overlapping_positions: sumOff,
  };
}

function buildDescriptiveDistributions(games: number[][]) {
  const rangesThirds = [
    { label: '01–20', min: 1, max: 20, count: 0 },
    { label: '21–40', min: 21, max: 40, count: 0 },
    { label: '41–60', min: 41, max: 60, count: 0 },
  ];
  const rangesDecades = [1, 11, 21, 31, 41, 51].map((start) => ({
    label: `${String(start).padStart(2, '0')}–${String(start + 9).padStart(2, '0')}`,
    min: start,
    max: start + 9,
    count: 0,
  }));

  let totalEven = 0;
  let totalOdd = 0;
  const sums: number[] = [];

  const perBet = games.map((game, idx) => {
    const evenCount = game.filter((n) => n % 2 === 0).length;
    const oddCount = game.length - evenCount;
    const sum = game.reduce((acc, n) => acc + n, 0);
    totalEven += evenCount;
    totalOdd += oddCount;
    sums.push(sum);

    for (const n of game) {
      const third = rangesThirds.find((b) => n >= b.min && n <= b.max);
      if (third) third.count += 1;
      const dec = rangesDecades.find((d) => n >= d.min && n <= d.max);
      if (dec) dec.count += 1;
    }

    return {
      game_index: idx + 1,
      numbers: [...game],
      even_count: evenCount,
      odd_count: oddCount,
      sum,
      min_number: game[0],
      max_number: game[game.length - 1],
      amplitude: game[game.length - 1] - game[0],
    };
  });

  const totalPos = MEGA_VIRADA_TOTAL_POSITIONS;
  return {
    parity: {
      total_even: totalEven,
      total_odd: totalOdd,
      ratio_even_pct: Number(((totalEven / totalPos) * 100).toFixed(2)),
    },
    sums: {
      min: Math.min(...sums),
      max: Math.max(...sums),
      avg: Number((sums.reduce((a, b) => a + b, 0) / sums.length).toFixed(2)),
      per_bet: sums,
    },
    ranges_thirds: rangesThirds.map((b) => ({
      label: b.label,
      count: b.count,
      pct_of_positions: Number(((b.count / totalPos) * 100).toFixed(2)),
    })),
    ranges_decades: rangesDecades.map((d) => ({
      label: d.label,
      count: d.count,
      pct_of_positions: Number(((d.count / totalPos) * 100).toFixed(2)),
    })),
    per_bet: perBet,
    non_predictive_notice:
      'Paridade, soma e distribuição por faixas têm função exclusivamente descritiva e NÃO representam vantagem estatística ou capacidade preditiva.',
  };
}

function validateGeneratedBundle(result: LocalMegaViradaResult): void {
  if (result.games.length !== MEGA_VIRADA_GAMES_COUNT) {
    throw new Error(`Saída bloqueada: esperado 5 jogos, obtido ${result.games.length}.`);
  }

  const allNumbers = new Set<number>();
  const seenGames = new Set<string>();
  for (let i = 0; i < result.games.length; i += 1) {
    const game = result.games[i];
    if (game.length !== MEGA_VIRADA_CHOSEN_COUNT) {
      throw new Error(`Saída bloqueada: jogo #${i + 1} não possui exatamente 6 dezenas.`);
    }
    const localSet = new Set<number>();
    for (let j = 0; j < game.length; j += 1) {
      const n = game[j];
      if (!Number.isInteger(n) || n < 1 || n > MEGA_VIRADA_UNIVERSE_SIZE) {
        throw new Error(`Saída bloqueada: dezena inválida (${n}) no jogo #${i + 1}.`);
      }
      if (j > 0 && n <= game[j - 1]) {
        throw new Error(`Saída bloqueada: dezenas fora de ordem ou repetidas no jogo #${i + 1}.`);
      }
      if (allNumbers.has(n)) {
        throw new Error(`Saída bloqueada: dezena ${n} repetida entre jogos distintos.`);
      }
      localSet.add(n);
      allNumbers.add(n);
    }
    if (localSet.size !== MEGA_VIRADA_CHOSEN_COUNT) {
      throw new Error(`Saída bloqueada: jogo #${i + 1} contém dezenas duplicadas.`);
    }
    const key = game.join('-');
    if (seenGames.has(key)) {
      throw new Error('Saída bloqueada: jogos duplicados detectados.');
    }
    seenGames.add(key);
  }

  if (allNumbers.size !== MEGA_VIRADA_TOTAL_POSITIONS) {
    throw new Error(`Saída bloqueada: esperado 30 dezenas distintas, obtido ${allNumbers.size}.`);
  }

  const sena = result.probabilities.at_least_one_bet_by_tier.find((e) => e.tier_hits === 6);
  if (
    !sena ||
    sena.raw_numerator !== '5' ||
    sena.raw_denominator !== '50063860' ||
    sena.exact_numerator !== '1' ||
    sena.exact_denominator !== '10012772'
  ) {
    throw new Error('Saída bloqueada: probabilidade exata da Sena diverge de 5/50.063.860.');
  }
}

export function validateLocalMegaViradaSeed(seed: unknown): number {
  if (
    typeof seed !== 'number' ||
    !Number.isFinite(seed) ||
    !Number.isInteger(seed) ||
    !Number.isSafeInteger(seed) ||
    seed < 0 ||
    seed > MEGA_VIRADA_MAX_SEED
  ) {
    throw new LocalMegaViradaValidationError(
      'INVALID_SEED',
      400,
      `A semente deve ser um número inteiro entre 0 e ${MEGA_VIRADA_MAX_SEED.toLocaleString('pt-BR')}.`
    );
  }
  return seed;
}

export function generateLocalMegaViradaBundle(
  options: GenerateLocalMegaViradaOptions = {}
): LocalMegaViradaResult {
  const seedAutoGenerated = options.seed === undefined;
  const effectiveSeed = seedAutoGenerated
    ? crypto.randomInt(1, MEGA_VIRADA_MAX_SEED + 1)
    : validateLocalMegaViradaSeed(options.seed);

  const simpleBetPriceCents = options.simpleBetPriceCents ?? null;
  if (simpleBetPriceCents !== null) {
    if (
      typeof simpleBetPriceCents !== 'number' ||
      !Number.isInteger(simpleBetPriceCents) ||
      simpleBetPriceCents < 0
    ) {
      throw new LocalMegaViradaValidationError(
        'INVALID_TARIFF',
        400,
        'Valor de tarifa simples inválido.'
      );
    }
  }

  const games = generateDisjointFiveGames(effectiveSeed);
  const usedNumbers = games.flat().sort((a, b) => a - b);
  const freqMap = new Map<number, number>();
  for (const n of usedNumbers) {
    freqMap.set(n, (freqMap.get(n) ?? 0) + 1);
  }

  const numberFrequency = Array.from({ length: MEGA_VIRADA_UNIVERSE_SIZE }, (_, idx) => {
    const number = idx + 1;
    const count = freqMap.get(number) ?? 0;
    return { number, count, pct_of_bets: count * 20 };
  });

  const pairsCov = computeSubsetCoverage(games, 2);
  const triplesCov = computeSubsetCoverage(games, 3);
  const overlapMatrix = buildOverlapMatrix(games);
  const descriptive = buildDescriptiveDistributions(games);
  const probabilities = computeExactDisjointProbabilities(games);

  const tariffVerified = simpleBetPriceCents !== null;
  const totalCostCents = tariffVerified
    ? (BigInt(MEGA_VIRADA_GAMES_COUNT) * BigInt(simpleBetPriceCents)).toString()
    : null;

  const result: LocalMegaViradaResult = {
    module: 'mega_virada_generator',
    lottery_code: MEGA_VIRADA_LOTTERY_CODE,
    configuration: {
      universe_size: MEGA_VIRADA_UNIVERSE_SIZE,
      universe_min: 1,
      universe_max: MEGA_VIRADA_UNIVERSE_SIZE,
      drawn_count: MEGA_VIRADA_DRAWN_COUNT,
      chosen_count: MEGA_VIRADA_CHOSEN_COUNT,
      games_count: MEGA_VIRADA_GAMES_COUNT,
      total_positions: MEGA_VIRADA_TOTAL_POSITIONS,
      total_combinations: MEGA_VIRADA_TOTAL_COMBINATIONS,
    },
    games,
    probabilities,
    costs: {
      tariff_status: tariffVerified ? 'verified' : 'unavailable',
      simple_bet_price_cents: simpleBetPriceCents,
      unit_bet_cost_cents: tariffVerified ? String(simpleBetPriceCents) : null,
      games_count: MEGA_VIRADA_GAMES_COUNT,
      total_cost_cents: totalCostCents,
      price_updated_at: tariffVerified ? (options.priceUpdatedAt ?? null) : null,
      price_source: tariffVerified ? (options.priceSource ?? null) : null,
      tariff_notice: tariffVerified
        ? null
        : 'Tarifa oficial verificada não disponível no catálogo atual do servidor. O custo total não é estimado com valores fictícios.',
    },
    audit: {
      seed: String(effectiveSeed),
      seed_auto_generated: seedAutoGenerated,
      generation_method: 'uniform_disjoint_fisher_yates',
      generation_method_label: 'Amostragem Uniforme Disjunta (Fisher-Yates + SHA-256)',
      engine_version: MEGA_VIRADA_LOCAL_ENGINE_VERSION,
      generated_at_utc: new Date().toISOString(),
      distinct_numbers_count: usedNumbers.length,
      unused_numbers_count: MEGA_VIRADA_UNIVERSE_SIZE - usedNumbers.length,
      duplicate_combinations_count: 0,
      used_numbers: usedNumbers,
      number_frequency: numberFrequency,
      overlap_matrix: overlapMatrix,
      coverage: {
        pairs: {
          covered_count: pairsCov.covered_count,
          total_universe_pairs: pairsCov.total_universe_key,
          max_possible_for_5_bets: pairsCov.max_possible_for_5_bets,
          efficiency_vs_max_pct: pairsCov.efficiency_vs_max_pct,
          universe_coverage_percentage: pairsCov.universe_coverage_percentage,
          coverage_fraction: pairsCov.coverage_fraction,
          repeated_appearances: pairsCov.repeated_appearances,
          is_full_coverage_proven: pairsCov.is_full_coverage_proven,
        },
        triples: {
          covered_count: triplesCov.covered_count,
          total_universe_triples: triplesCov.total_universe_key,
          max_possible_for_5_bets: triplesCov.max_possible_for_5_bets,
          efficiency_vs_max_pct: triplesCov.efficiency_vs_max_pct,
          universe_coverage_percentage: triplesCov.universe_coverage_percentage,
          coverage_fraction: triplesCov.coverage_fraction,
          repeated_appearances: triplesCov.repeated_appearances,
          is_full_coverage_proven: triplesCov.is_full_coverage_proven,
        },
        coverage_vs_guarantee_notice:
          'Cobertura de pares e trincas descreve quantos subconjuntos distintos aparecem nos 5 jogos, mas não equivale a garantia de premiação nem altera a probabilidade individual de cada dezena.',
      },
      descriptive_distributions: descriptive,
      formulas_used: LOCAL_MEGA_VIRADA_FORMULAS,
      methodological_limitations: LOCAL_MEGA_VIRADA_LIMITATIONS,
      axiom_notice: MATHEMATICAL_INDEPENDENCE_AXIOM,
    },
    execution_source: MEGA_VIRADA_EXECUTION_SOURCE,
  };

  validateGeneratedBundle(result);
  return result;
}

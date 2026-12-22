import { z } from 'zod';
import {
  MathEngineError,
  buildPythonServiceAuthHeaders,
  createPythonServiceAuthError,
  getMathEngineSimulationTimeoutMs,
  resolvePythonBaseUrl,
} from './client.ts';
import { isPythonServiceAuthRejection } from './service-auth.ts';
import type {
  TariffRecordHttpPayload,
  ValidatedSimulationModalityContext,
} from './modality-validator.ts';
import {
  ClientDisconnectedError,
  ConcurrencyLeaseLostError,
  createLinkedAbortSignal,
} from '../shared-state/pg-concurrency-guard.ts';

export const MAX_SEED_VALUE = 9_223_372_036_854_775_807n; // 2^63 - 1
export const DECIMAL_SEED_REGEX = /^(0|[1-9][0-9]{0,18})$/;
export const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/;
export const ISO_8601_DATE_OR_DATETIME_REGEX =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

export const MAX_HTTP_SYNC_SINGLE_SIMULATIONS = 1_000_000;
export const MAX_HTTP_SYNC_COMPARE_SIMULATIONS = 500_000;
export const MAX_HTTP_SYNC_INDEPENDENT_WORK = 1_000_000;
export const MAX_SIMULATION_BATCH_SIZE = 250_000;
export const MAX_HTTP_OBSERVATION_POINTS = 12;
export const MAX_COMPARE_CONFIGURATIONS = 10;
export const ALLOWED_CONFIDENCE_LEVELS = [0.9, 0.95, 0.99] as const;

export function isValidIso8601DateOrDateTime(value: string): boolean {
  if (!ISO_8601_DATE_OR_DATETIME_REGEX.test(value)) {
    return false;
  }
  const datePart = value.slice(0, 10);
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
  if (value.length > 10) {
    const hour = Number(value.slice(11, 13));
    const minute = Number(value.slice(14, 16));
    const secMatch = value.slice(17).match(/^(\d{2})/);
    const second = secMatch ? Number(secMatch[1]) : 0;
    if (hour > 23 || minute > 59 || second > 59) {
      return false;
    }
    if (Number.isNaN(Date.parse(value.replace(' ', 'T')))) {
      return false;
    }
  }
  return true;
}

export const decimalSeedSchema = z
  .string()
  .regex(
    DECIMAL_SEED_REGEX,
    'seed deve ser uma string decimal inteira não negativa sem zeros à esquerda.'
  )
  .refine((val) => {
    try {
      const parsed = BigInt(val);
      return parsed >= 0n && parsed <= MAX_SEED_VALUE;
    } catch {
      return false;
    }
  }, `seed deve estar entre 0 e ${MAX_SEED_VALUE.toString()}.`);

export const sha256HexSchema = z
  .string()
  .regex(SHA256_HEX_REGEX, 'Assinatura de reprodutibilidade SHA-256 inválida.');

const confidenceLevelSchema = z
  .number()
  .finite()
  .refine(
    (val) => ALLOWED_CONFIDENCE_LEVELS.some((allowed) => Math.abs(val - allowed) < 1e-9),
    'confidenceLevel deve ser 0.90, 0.95 ou 0.99.'
  );

const positiveIntBetArraySchema = z
  .array(z.number().int().min(1).max(1000))
  .min(1)
  .max(100);

const simulationConfigItemPublicSchema = z
  .object({
    name: z.string().trim().min(1, 'name não pode ser vazio.').max(100),
    chosenCount: z.number().int().min(1).max(1000).optional(),
    referenceBet: positiveIntBetArraySchema.optional(),
  })
  .strict()
  .superRefine((cfg, ctx) => {
    if (cfg.chosenCount === undefined && cfg.referenceBet === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Configuração "${cfg.name}" deve informar chosenCount e/ou referenceBet.`,
      });
    }
    if (
      cfg.chosenCount !== undefined &&
      cfg.referenceBet !== undefined &&
      cfg.chosenCount !== cfg.referenceBet.length
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Configuração "${cfg.name}": chosenCount (${cfg.chosenCount}) diverge de referenceBet (${cfg.referenceBet.length}).`,
      });
    }
    if (cfg.referenceBet && new Set(cfg.referenceBet).size !== cfg.referenceBet.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Configuração "${cfg.name}" contém dezenas repetidas em referenceBet.`,
      });
    }
  });

function validateUniqueConfigNamesAndObsPoints(
  data: {
    configurations?: Array<{ name: string }>;
    numSimulations: number;
    observationPoints?: number[];
  },
  ctx: z.RefinementCtx
) {
  if (data.configurations) {
    const seen = new Set<string>();
    for (const cfg of data.configurations) {
      const norm = cfg.name.trim().toLowerCase();
      if (seen.has(norm)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['configurations'],
          message: `Nome de configuração duplicado: "${cfg.name}".`,
        });
        break;
      }
      seen.add(norm);
    }
  }
  if (data.observationPoints) {
    for (const pt of data.observationPoints) {
      if (pt < 1 || pt > data.numSimulations) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['observationPoints'],
          message: `Ponto de observação ${pt} deve estar entre 1 e numSimulations (${data.numSimulations}).`,
        });
        break;
      }
    }
  }
}

export const publicMonteCarloSimulateRequestSchema = z
  .object({
    lotteryCode: z.string().trim().min(2).max(64),
    numSimulations: z.number().int().min(1).max(MAX_HTTP_SYNC_SINGLE_SIMULATIONS),
    batchSize: z.number().int().min(1).max(MAX_SIMULATION_BATCH_SIZE).optional(),
    seed: decimalSeedSchema.optional(),
    chosenCount: z.number().int().min(1).max(1000).optional(),
    referenceBet: positiveIntBetArraySchema.optional(),
    considerOrder: z.boolean().default(false),
    confidenceLevel: confidenceLevelSchema.default(0.95),
    observationPoints: z
      .array(z.number().int().min(1))
      .min(1)
      .max(MAX_HTTP_OBSERVATION_POINTS)
      .optional(),
    trackMemory: z.boolean().default(false),
  })
  .strict()
  .superRefine((data, ctx) => {
    validateUniqueConfigNamesAndObsPoints(data, ctx);
    if (
      data.chosenCount !== undefined &&
      data.referenceBet !== undefined &&
      data.chosenCount !== data.referenceBet.length
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['chosenCount'],
        message: `chosenCount (${data.chosenCount}) diverge do tamanho de referenceBet (${data.referenceBet.length}).`,
      });
    }
    if (data.referenceBet && new Set(data.referenceBet).size !== data.referenceBet.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['referenceBet'],
        message: 'referenceBet contém dezenas repetidas.',
      });
    }
  });

export const publicMonteCarloCompareRequestSchema = z
  .object({
    lotteryCode: z.string().trim().min(2).max(64),
    configurations: z
      .array(simulationConfigItemPublicSchema)
      .min(1)
      .max(MAX_COMPARE_CONFIGURATIONS),
    numSimulations: z.number().int().min(1).max(MAX_HTTP_SYNC_COMPARE_SIMULATIONS),
    batchSize: z.number().int().min(1).max(MAX_SIMULATION_BATCH_SIZE).optional(),
    seed: decimalSeedSchema.optional(),
    confidenceLevel: confidenceLevelSchema.default(0.95),
    observationPoints: z
      .array(z.number().int().min(1))
      .min(1)
      .max(MAX_HTTP_OBSERVATION_POINTS)
      .optional(),
    independentStreams: z.boolean().default(false),
    trackMemory: z.boolean().default(false),
  })
  .strict()
  .superRefine((data, ctx) => {
    validateUniqueConfigNamesAndObsPoints(data, ctx);
    if (
      data.independentStreams &&
      data.numSimulations * data.configurations.length > MAX_HTTP_SYNC_INDEPENDENT_WORK
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['numSimulations'],
        message: `Para independentStreams=true, numSimulations × configurações não pode exceder ${MAX_HTTP_SYNC_INDEPENDENT_WORK}.`,
      });
    }
  });

export const publicScenarioCompareRequestSchema = z
  .object({
    lotteryCode: z.string().trim().min(2).max(64),
    configurations: z
      .array(simulationConfigItemPublicSchema)
      .min(1)
      .max(MAX_COMPARE_CONFIGURATIONS),
    numSimulations: z.number().int().min(1).max(MAX_HTTP_SYNC_COMPARE_SIMULATIONS),
    batchSize: z.number().int().min(1).max(MAX_SIMULATION_BATCH_SIZE).optional(),
    seed: decimalSeedSchema.optional(),
    confidenceLevel: confidenceLevelSchema.default(0.95),
    observationPoints: z
      .array(z.number().int().min(1))
      .min(1)
      .max(MAX_HTTP_OBSERVATION_POINTS)
      .optional(),
    independentStreams: z.boolean().default(false),
    referenceDate: z
      .string()
      .trim()
      .min(10)
      .max(64)
      .refine(isValidIso8601DateOrDateTime, 'referenceDate deve ser uma data ISO 8601 válida.')
      .optional(),
    trackMemory: z.boolean().default(false),
  })
  .strict()
  .superRefine((data, ctx) => {
    validateUniqueConfigNamesAndObsPoints(data, ctx);
    if (
      data.independentStreams &&
      data.numSimulations * data.configurations.length > MAX_HTTP_SYNC_INDEPENDENT_WORK
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['numSimulations'],
        message: `Para independentStreams=true, numSimulations × configurações não pode exceder ${MAX_HTTP_SYNC_INDEPENDENT_WORK}.`,
      });
    }
  });

export type PublicMonteCarloSimulateRequest = z.infer<
  typeof publicMonteCarloSimulateRequestSchema
>;
export type PublicMonteCarloCompareRequest = z.infer<
  typeof publicMonteCarloCompareRequestSchema
>;
export type PublicScenarioCompareRequest = z.infer<
  typeof publicScenarioCompareRequestSchema
>;

export function validateSimulationBetsAgainstModality(
  ctx: ValidatedSimulationModalityContext,
  options: {
    chosenCount?: number;
    referenceBet?: number[];
    configurations?: Array<{
      name: string;
      chosenCount?: number;
      referenceBet?: number[];
    }>;
  }
): { code: string; message: string } | null {
  const checkSingle = (
    label: string,
    chosenCount?: number,
    referenceBet?: number[]
  ): { code: string; message: string } | null => {
    const effectiveChosen = referenceBet ? referenceBet.length : chosenCount;
    if (effectiveChosen !== undefined) {
      if (
        effectiveChosen < ctx.minNumbersToChoose ||
        effectiveChosen > ctx.maxNumbersToChoose
      ) {
        return {
          code: 'MODALITY_CHOSEN_OUT_OF_RANGE',
          message: `${label}: quantidade de dezenas (${effectiveChosen}) fora dos limites oficiais [${ctx.minNumbersToChoose}..${ctx.maxNumbersToChoose}] de "${ctx.lotteryCode}".`,
        };
      }
    }
    if (referenceBet) {
      for (const num of referenceBet) {
        if (num < ctx.universeMin || num > ctx.universeMax) {
          return {
            code: 'COMBINATORIAL_VALIDATION_ERROR',
            message: `${label}: dezena ${num} fora do universo oficial [${ctx.universeMin}..${ctx.universeMax}] de "${ctx.lotteryCode}".`,
          };
        }
      }
    }
    return null;
  };

  const singleErr = checkSingle(
    'Simulação',
    options.chosenCount,
    options.referenceBet
  );
  if (singleErr) return singleErr;

  if (options.configurations) {
    for (const cfg of options.configurations) {
      const err = checkSingle(
        `Configuração "${cfg.name}"`,
        cfg.chosenCount,
        cfg.referenceBet
      );
      if (err) return err;
    }
  }

  return null;
}

// --- Schemas Zod para Respostas do Motor Matemático Python ---

const pythonNumberFrequencySchema = z
  .object({
    number: z.number().int().min(1),
    simulated_count: z.number().int().min(0),
    simulated_frequency: z.number().finite().min(0).max(1),
    simulated_percentage: z.number().finite().min(0).max(100),
    expected_count: z.number().finite().min(0),
    theoretical_probability: z.number().finite().min(0).max(1),
    theoretical_percentage: z.number().finite().min(0).max(100),
    absolute_difference: z.number().finite(),
    relative_difference_pct: z.number().finite().nullable(),
    theoretical_standard_error: z.number().finite().min(0),
    empirical_standard_error: z.number().finite().min(0),
    confidence_interval: z.record(z.string(), z.unknown()),
  })
  .passthrough();

const pythonParityRowSchema = z
  .object({
    even_count: z.number().int().min(0),
    odd_count: z.number().int().min(0),
    is_impossible: z.boolean(),
    simulated_count: z.number().int().min(0),
    simulated_frequency: z.number().finite().min(0).max(1),
    theoretical_probability: z.number().finite().min(0).max(1),
  })
  .passthrough();

const pythonHitRowSchema = z
  .object({
    hits: z.number().int().min(0),
    is_impossible: z.boolean(),
    simulated_count: z.number().int().min(0),
    simulated_frequency: z.number().finite().min(0).max(1),
    theoretical_probability: z.number().finite().min(0).max(1),
  })
  .passthrough();

const pythonDerivedSeedSchema = z
  .object({
    config_index: z.number().int().min(0),
    name: z.string(),
    derived_seed: decimalSeedSchema,
    derivation_method: z.string(),
    domain: z.string(),
  })
  .passthrough();

const pythonHistogramSummaryStatsSchema = z
  .object({
    mean: z.number().finite().optional(),
    std_dev: z.number().finite().optional(),
    population_std_dev: z.number().finite().optional(),
    theoretical_std_dev: z.number().finite().optional(),
  })
  .passthrough();

export const pythonMonteCarloSimulateResponseSchema = z
  .object({
    execution_source: z.literal('python_fastapi_engine'),
    metadata: z
      .object({
        execution_id: z.string().min(1),
        lottery_code: z.string(),
        num_simulations: z.number().int().min(1),
        batch_size: z.number().int().min(1),
        batches_executed: z.number().int().min(1),
        seed: decimalSeedSchema,
        seed_auto_generated: z.boolean(),
        executed_at_utc: z.string(),
        engine_version: z.string(),
        python_version: z.string(),
        python_implementation: z.string(),
        rng_algorithm: z.string(),
        rng_generator_id: z.string(),
        execution_time_seconds: z.number().finite().positive(),
        simulations_per_second: z.number().finite().nonnegative(),
        peak_traced_memory_bytes: z.number().int().min(0),
        config: z
          .object({
            lottery_code: z.string(),
            universe_size: z.number().int().min(1),
            drawn_count: z.number().int().min(1),
            num_simulations: z.number().int().min(1),
            batch_size: z.number().int().min(1),
            seed: decimalSeedSchema,
            seed_auto_generated: z.boolean(),
            chosen_count: z.number().int().nullable(),
            reference_bet: z.array(z.number().int()).nullable(),
            reference_bet_mode: z.string(),
            consider_order: z.boolean(),
            confidence_level: z.number().finite(),
            observation_points: z.array(z.number().int()),
          })
          .passthrough(),
        mathematical_parameters: z
          .object({
            lottery_code: z.string(),
            universe_size: z.number().int().min(1),
            drawn_count: z.number().int().min(1),
            total_draw_space_combinations: z.string().regex(/^\d+$/),
            order_matters: z.boolean(),
            sampling_without_replacement: z.boolean(),
          })
          .passthrough(),
        reproducibility_signature: sha256HexSchema,
        reproducibility_notice: z.string(),
        independence_axiom_notice: z.string(),
        monte_carlo_disclaimer: z.string(),
      })
      .passthrough(),
    number_frequencies: z.array(pythonNumberFrequencySchema),
    positional_frequencies: z.array(z.record(z.string(), z.unknown())).nullable(),
    parity_distribution: z.array(pythonParityRowSchema),
    sum_statistics: pythonHistogramSummaryStatsSchema,
    even_count_statistics: pythonHistogramSummaryStatsSchema,
    hit_distribution: z.array(pythonHitRowSchema).nullable(),
    hit_statistics: z.record(z.string(), z.unknown()).nullable(),
    theoretical_comparison: z.record(z.string(), z.unknown()).nullable(),
    convergence_report: z
      .object({
        summary: z.record(z.string(), z.unknown()),
        checkpoints: z.array(z.record(z.string(), z.unknown())),
        convergence_disclaimer: z.string(),
      })
      .passthrough(),
  })
  .passthrough();

const pythonCompareEntrySchema = z
  .object({
    configuration: z
      .object({
        name: z.string(),
        chosen_count: z.number().int().min(1),
        reference_bet: z.array(z.number().int()).nullable(),
        reference_bet_mode: z.string(),
      })
      .passthrough(),
    execution_id: z.string().min(1),
    seed_used: decimalSeedSchema,
    seed_derivation_method: z.string(),
    seed_domain: z.string().nullable().optional(),
    reproducibility_signature: sha256HexSchema,
    processing_time_seconds: z.number().finite().nonnegative(),
    hit_statistics: z.record(z.string(), z.unknown()),
    hit_distribution: z.array(pythonHitRowSchema),
    theoretical_comparison: z.record(z.string(), z.unknown()),
    convergence_summary: z.record(z.string(), z.unknown()).nullable().optional(),
  })
  .passthrough();

export const pythonMonteCarloCompareResponseSchema = z
  .object({
    execution_source: z.literal('python_fastapi_engine'),
    comparison_id: z.string().min(1),
    lottery_code: z.string(),
    num_simulations: z.number().int().min(1),
    batch_size: z.number().int().min(1),
    seed: decimalSeedSchema,
    same_draw_stream_for_comparison: z.boolean(),
    comparison_methodology: z.string(),
    seed_derivation_method: z.string(),
    derived_seeds: z.array(pythonDerivedSeedSchema),
    executed_at_utc: z.string(),
    engine_version: z.string(),
    python_version: z.string(),
    python_implementation: z.string(),
    rng_algorithm: z.string(),
    rng_generator_id: z.string(),
    execution_time_seconds: z.number().finite().positive(),
    track_memory_enabled: z.boolean(),
    peak_traced_memory_bytes: z.number().int().min(0),
    memory_tracking_scope: z.string(),
    configurations: z.array(pythonCompareEntrySchema).min(1),
    reproducibility_notice: z.string(),
    independence_axiom_notice: z.string(),
    monte_carlo_disclaimer: z.string(),
  })
  .passthrough();

const pythonScenarioIndividualResultSchema = z
  .object({
    name: z.string(),
    lottery_code: z.string(),
    chosen_count: z.number().int().min(1),
    reference_bet: z.array(z.number().int()).nullable(),
    reference_bet_mode: z.string(),
    equivalent_simple_combinations: z.number().int().min(0),
    execution_id: z.string().min(1),
    seed_used: decimalSeedSchema,
    seed_derivation_method: z.string(),
    seed_domain: z.string().nullable().optional(),
    reproducibility_signature: sha256HexSchema,
    processing_time_seconds: z.number().finite().nonnegative(),
    hit_statistics: z.record(z.string(), z.unknown()),
    hit_distribution: z.array(pythonHitRowSchema),
    theoretical_comparison: z.record(z.string(), z.unknown()),
    combinatorial_coverage: z.record(z.string(), z.unknown()),
    cost_analysis: z.record(z.string(), z.unknown()),
  })
  .passthrough();

export const pythonScenarioCompareResponseSchema = z
  .object({
    execution_source: z.literal('python_fastapi_engine'),
    comparison_id: z.string().min(1),
    lottery_code: z.string(),
    num_simulations: z.number().int().min(1),
    batch_size: z.number().int().min(1),
    base_seed: decimalSeedSchema,
    seed_auto_generated: z.boolean(),
    derived_seeds: z.array(pythonDerivedSeedSchema),
    comparison_methodology: z.string(),
    same_draw_stream_for_comparison: z.boolean(),
    seed_derivation_method: z.string(),
    engine_version: z.string(),
    scenario_lab_version: z.string(),
    python_version: z.string(),
    python_implementation: z.string(),
    rng_algorithm: z.string(),
    rng_generator_id: z.string(),
    executed_at_utc: z.string(),
    execution_time_seconds: z.number().finite().positive(),
    track_memory_enabled: z.boolean(),
    peak_traced_memory_bytes: z.number().int().min(0),
    memory_tracking_scope: z.string(),
    reproducibility_signature: sha256HexSchema,
    individual_results: z.array(pythonScenarioIndividualResultSchema).min(1),
    coverage_analysis: z.record(z.string(), z.unknown()),
    overlap_analysis: z.record(z.string(), z.unknown()),
    cost_analysis: z
      .object({
        lottery_code: z.string(),
        reference_datetime_utc: z.string(),
        cost_available: z.boolean(),
        cost_unavailable_reason: z.string().nullable(),
        tariff_applied: z
          .object({
            version_number: z.number().int(),
            simple_bet_price_cents: z.number().int().nullable(),
            is_verified: z.boolean(),
          })
          .passthrough()
          .nullable(),
      })
      .passthrough(),
    theoretical_and_simulated_comparison: z.array(z.record(z.string(), z.unknown())),
    methodological_notices: z.record(z.string(), z.string()),
  })
  .passthrough();

export type PythonMonteCarloSimulateResponse = z.infer<
  typeof pythonMonteCarloSimulateResponseSchema
>;
export type PythonMonteCarloCompareResponse = z.infer<
  typeof pythonMonteCarloCompareResponseSchema
>;
export type PythonScenarioCompareResponse = z.infer<
  typeof pythonScenarioCompareResponseSchema
>;

// --- Validações de Integridade Semântica (502 MATH_ENGINE_INTEGRITY_ERROR) ---

export function validateMonteCarloSimulateIntegrity(
  params: {
    lotteryCode: string;
    universeSize: number;
    drawnCount: number;
    numSimulations: number;
    seed?: string;
    considerOrder: boolean;
    hasBetEvaluation: boolean;
  },
  data: PythonMonteCarloSimulateResponse
): void {
  if (
    data.metadata.lottery_code !== params.lotteryCode ||
    data.metadata.num_simulations !== params.numSimulations ||
    data.metadata.mathematical_parameters.universe_size !== params.universeSize ||
    data.metadata.mathematical_parameters.drawn_count !== params.drawnCount
  ) {
    throw new MathEngineError(
      'MATH_ENGINE_INTEGRITY_ERROR',
      502,
      'Metadados da simulação Monte Carlo divergem dos parâmetros oficiais enviados.'
    );
  }

  if (params.seed !== undefined && data.metadata.seed !== params.seed) {
    throw new MathEngineError(
      'MATH_ENGINE_INTEGRITY_ERROR',
      502,
      'Seed ecoada pelo motor Monte Carlo diverge da seed solicitada.'
    );
  }

  if (data.number_frequencies.length !== params.universeSize) {
    throw new MathEngineError(
      'MATH_ENGINE_INTEGRITY_ERROR',
      502,
      `Frequências por dezena incompletas: esperadas ${params.universeSize}, recebidas ${data.number_frequencies.length}.`
    );
  }

  const totalNumberHits = data.number_frequencies.reduce(
    (acc, row) => acc + row.simulated_count,
    0
  );
  if (totalNumberHits !== params.numSimulations * params.drawnCount) {
    throw new MathEngineError(
      'MATH_ENGINE_INTEGRITY_ERROR',
      502,
      'Soma das frequências simuladas diverge de num_simulations × drawn_count.'
    );
  }

  const parityTotal = data.parity_distribution.reduce(
    (acc, row) => acc + row.simulated_count,
    0
  );
  if (parityTotal !== params.numSimulations) {
    throw new MathEngineError(
      'MATH_ENGINE_INTEGRITY_ERROR',
      502,
      'Soma da distribuição de paridade diverge de num_simulations.'
    );
  }

  if (params.considerOrder) {
    if (
      !data.positional_frequencies ||
      data.positional_frequencies.length !== params.drawnCount
    ) {
      throw new MathEngineError(
        'MATH_ENGINE_INTEGRITY_ERROR',
        502,
        'Distribuição posicional ausente ou incompleta quando considerOrder=true.'
      );
    }
  }

  if (params.hasBetEvaluation) {
    if (!data.hit_distribution) {
      throw new MathEngineError(
        'MATH_ENGINE_INTEGRITY_ERROR',
        502,
        'hit_distribution ausente apesar da aposta/chosenCount informado.'
      );
    }
    const hitSum = data.hit_distribution.reduce(
      (acc, row) => acc + row.simulated_count,
      0
    );
    if (hitSum !== params.numSimulations) {
      throw new MathEngineError(
        'MATH_ENGINE_INTEGRITY_ERROR',
        502,
        'Soma da distribuição de acertos diverge de num_simulations.'
      );
    }
  }
}

export function validateMonteCarloCompareIntegrity(
  params: {
    lotteryCode: string;
    numSimulations: number;
    configurationsCount: number;
    independentStreams: boolean;
    seed?: string;
  },
  data: PythonMonteCarloCompareResponse
): void {
  if (
    data.lottery_code !== params.lotteryCode ||
    data.num_simulations !== params.numSimulations ||
    data.configurations.length !== params.configurationsCount ||
    data.same_draw_stream_for_comparison !== !params.independentStreams
  ) {
    throw new MathEngineError(
      'MATH_ENGINE_INTEGRITY_ERROR',
      502,
      'Metadados ou quantidade de configurações da comparação Monte Carlo divergem do solicitado.'
    );
  }

  if (params.seed !== undefined && data.seed !== params.seed) {
    throw new MathEngineError(
      'MATH_ENGINE_INTEGRITY_ERROR',
      502,
      'Seed base ecoada na comparação Monte Carlo diverge da seed solicitada.'
    );
  }

  if (params.independentStreams) {
    if (data.derived_seeds.length !== params.configurationsCount) {
      throw new MathEngineError(
        'MATH_ENGINE_INTEGRITY_ERROR',
        502,
        'Quantidade de seeds derivadas diverge do número de configurações em fluxo independente.'
      );
    }
  } else {
    if (data.derived_seeds.length !== 0) {
      throw new MathEngineError(
        'MATH_ENGINE_INTEGRITY_ERROR',
        502,
        'Comparação por fluxo compartilhado não deve retornar derived_seeds.'
      );
    }
    for (const cfg of data.configurations) {
      if (cfg.seed_used !== data.seed) {
        throw new MathEngineError(
          'MATH_ENGINE_INTEGRITY_ERROR',
          502,
          'Configuração em fluxo compartilhado apresentou seed distinta da seed base.'
        );
      }
    }
  }

  for (const cfg of data.configurations) {
    const hitSum = cfg.hit_distribution.reduce(
      (acc, row) => acc + row.simulated_count,
      0
    );
    if (hitSum !== params.numSimulations) {
      throw new MathEngineError(
        'MATH_ENGINE_INTEGRITY_ERROR',
        502,
        `Soma da distribuição de acertos na configuração "${cfg.configuration.name}" diverge de num_simulations.`
      );
    }
  }
}

export function validateScenarioCompareIntegrity(
  params: {
    lotteryCode: string;
    numSimulations: number;
    configurationsCount: number;
    independentStreams: boolean;
    seed?: string;
    tariffRecordsCount: number;
  },
  data: PythonScenarioCompareResponse
): void {
  if (
    data.lottery_code !== params.lotteryCode ||
    data.num_simulations !== params.numSimulations ||
    data.individual_results.length !== params.configurationsCount ||
    data.theoretical_and_simulated_comparison.length !== params.configurationsCount ||
    data.same_draw_stream_for_comparison !== !params.independentStreams
  ) {
    throw new MathEngineError(
      'MATH_ENGINE_INTEGRITY_ERROR',
      502,
      'Relatório do Laboratório de Cenários diverge dos parâmetros solicitados.'
    );
  }

  if (params.seed !== undefined && data.base_seed !== params.seed) {
    throw new MathEngineError(
      'MATH_ENGINE_INTEGRITY_ERROR',
      502,
      'base_seed ecoada pelo Laboratório de Cenários diverge da seed solicitada.'
    );
  }

  if (params.independentStreams) {
    if (data.derived_seeds.length !== params.configurationsCount) {
      throw new MathEngineError(
        'MATH_ENGINE_INTEGRITY_ERROR',
        502,
        'derived_seeds incompleto em fluxo independente no Laboratório de Cenários.'
      );
    }
  } else if (data.derived_seeds.length !== 0) {
    throw new MathEngineError(
      'MATH_ENGINE_INTEGRITY_ERROR',
      502,
      'Comparação pareada no Laboratório de Cenários não deve retornar derived_seeds.'
    );
  }

  for (const item of data.individual_results) {
    const hitSum = item.hit_distribution.reduce(
      (acc, row) => acc + row.simulated_count,
      0
    );
    if (hitSum !== params.numSimulations) {
      throw new MathEngineError(
        'MATH_ENGINE_INTEGRITY_ERROR',
        502,
        `Distribuição de acertos de "${item.name}" diverge de num_simulations.`
      );
    }
  }

  if (params.tariffRecordsCount === 0 && data.cost_analysis.cost_available) {
    throw new MathEngineError(
      'MATH_ENGINE_INTEGRITY_ERROR',
      502,
      'Custo financeiro não pode estar disponível quando nenhuma tarifa foi fornecida pelo PostgreSQL.'
    );
  }

  if (
    data.cost_analysis.cost_available &&
    (!data.cost_analysis.tariff_applied || !data.cost_analysis.tariff_applied.is_verified)
  ) {
    throw new MathEngineError(
      'MATH_ENGINE_INTEGRITY_ERROR',
      502,
      'Custo disponível sem tarifa verificada associada no Laboratório de Cenários.'
    );
  }
}

// --- Chamador HTTP Reutilizável para Simulações ---

async function postPythonSimulationEndpoint<T>(
  path: string,
  body: Record<string, unknown>,
  schema: z.ZodType<T>,
  externalSignal?: AbortSignal
): Promise<T> {
  const baseUrl = resolvePythonBaseUrl();
  const timeoutMs = getMathEngineSimulationTimeoutMs();
  const authHeaders = buildPythonServiceAuthHeaders();
  const linked = createLinkedAbortSignal(timeoutMs, externalSignal);

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify(body),
      signal: linked.signal,
    });
  } catch (error) {
    if (linked.wasExternalAbort()) {
      const reason = externalSignal?.reason;
      if (reason instanceof ClientDisconnectedError || reason instanceof ConcurrencyLeaseLostError) {
        throw reason;
      }
      throw new ConcurrencyLeaseLostError(
        'LEASE_EXPIRED_OR_REMOVED',
        `Simulação ${path} cancelada após perda do lease de concorrência.`,
        { cause: error }
      );
    }
    const isTimeout =
      error instanceof Error &&
      (error.name === 'TimeoutError' || error.name === 'AbortError');
    console.error(`[math-bridge] Python ${path} request failed:`, error);
    throw new MathEngineError(
      isTimeout ? 'MATH_ENGINE_TIMEOUT' : 'MATH_ENGINE_UNAVAILABLE',
      isTimeout ? 504 : 503,
      isTimeout
        ? `Motor matemático Python excedeu o tempo limite de ${timeoutMs}ms.`
        : 'Motor matemático Python indisponível. Nenhuma simulação foi fabricada localmente.',
      { cause: error }
    );
  } finally {
    linked.cleanup();
  }

  if (isPythonServiceAuthRejection(response.status)) {
    throw createPythonServiceAuthError(response.status);
  }

  if (response.status === 404) {
    const errBody = await response.json().catch(() => ({}));
    throw new MathEngineError(
      'LOTTERY_NOT_REGISTERED',
      404,
      typeof errBody.detail === 'string'
        ? errBody.detail
        : 'Modalidade não registrada no motor matemático Python.'
    );
  }

  if (response.status === 422 || response.status === 501) {
    const errBody = await response.json().catch(() => ({}));
    throw new MathEngineError(
      response.status === 501 ? 'MATH_MODEL_NOT_IMPLEMENTED' : 'MATH_ENGINE_VALIDATION_ERROR',
      response.status,
      typeof errBody.detail === 'string'
        ? errBody.detail
        : 'Parâmetros rejeitados pelo motor matemático Python.'
    );
  }

  if (!response.ok) {
    throw new MathEngineError(
      'MATH_ENGINE_UPSTREAM_ERROR',
      502,
      `Motor matemático Python respondeu com erro HTTP ${response.status}.`
    );
  }

  const rawJson = await response.json().catch((err) => {
    throw new MathEngineError(
      'MATH_ENGINE_INVALID_RESPONSE',
      502,
      'Motor matemático Python retornou JSON malformado.',
      { cause: err }
    );
  });

  const parsed = schema.safeParse(rawJson);
  if (!parsed.success) {
    console.error(
      `[math-bridge] Invalid Python simulation response on ${path}:`,
      parsed.error.issues
    );
    throw new MathEngineError(
      'MATH_ENGINE_INVALID_RESPONSE',
      502,
      'Resposta de simulação do motor matemático Python não atende ao contrato validado.'
    );
  }

  return parsed.data;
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

// --- Funções Públicas de Cliente Node -> Python ---

export async function requestPythonMonteCarloSimulate(params: {
  modality: ValidatedSimulationModalityContext;
  input: PublicMonteCarloSimulateRequest;
  signal?: AbortSignal;
}) {
  const { modality, input } = params;
  const pythonPayload: Record<string, unknown> = {
    lottery_code: modality.lotteryCode,
    num_simulations: input.numSimulations,
    consider_order: input.considerOrder,
    confidence_level: input.confidenceLevel,
    track_memory: input.trackMemory,
    ...(input.batchSize !== undefined ? { batch_size: input.batchSize } : {}),
    ...(input.seed !== undefined ? { seed: input.seed } : {}),
    ...(input.chosenCount !== undefined ? { chosen_count: input.chosenCount } : {}),
    ...(input.referenceBet !== undefined ? { reference_bet: input.referenceBet } : {}),
    ...(input.observationPoints !== undefined
      ? { observation_points: input.observationPoints }
      : {}),
  };

  const data = await postPythonSimulationEndpoint(
    '/v1/monte-carlo/simulate',
    pythonPayload,
    pythonMonteCarloSimulateResponseSchema,
    params.signal
  );

  validateMonteCarloSimulateIntegrity(
    {
      lotteryCode: modality.lotteryCode,
      universeSize: modality.universeSize,
      drawnCount: modality.drawnCount,
      numSimulations: input.numSimulations,
      seed: input.seed,
      considerOrder: input.considerOrder,
      hasBetEvaluation:
        input.chosenCount !== undefined || input.referenceBet !== undefined,
    },
    data
  );

  return {
    ...data,
    seedText: data.metadata.seed,
    modalityContext: buildPublicModalityContextSummary(modality),
  };
}

export async function requestPythonMonteCarloCompare(params: {
  modality: ValidatedSimulationModalityContext;
  input: PublicMonteCarloCompareRequest;
  signal?: AbortSignal;
}) {
  const { modality, input } = params;
  const pythonPayload: Record<string, unknown> = {
    lottery_code: modality.lotteryCode,
    configurations: input.configurations.map((c) => ({
      name: c.name,
      ...(c.chosenCount !== undefined ? { chosen_count: c.chosenCount } : {}),
      ...(c.referenceBet !== undefined ? { reference_bet: c.referenceBet } : {}),
    })),
    num_simulations: input.numSimulations,
    confidence_level: input.confidenceLevel,
    independent_streams: input.independentStreams,
    track_memory: input.trackMemory,
    ...(input.batchSize !== undefined ? { batch_size: input.batchSize } : {}),
    ...(input.seed !== undefined ? { seed: input.seed } : {}),
    ...(input.observationPoints !== undefined
      ? { observation_points: input.observationPoints }
      : {}),
  };

  const data = await postPythonSimulationEndpoint(
    '/v1/monte-carlo/compare',
    pythonPayload,
    pythonMonteCarloCompareResponseSchema,
    params.signal
  );

  validateMonteCarloCompareIntegrity(
    {
      lotteryCode: modality.lotteryCode,
      numSimulations: input.numSimulations,
      configurationsCount: input.configurations.length,
      independentStreams: input.independentStreams,
      seed: input.seed,
    },
    data
  );

  return {
    ...data,
    seedText: data.seed,
    modalityContext: buildPublicModalityContextSummary(modality),
  };
}

export async function requestPythonScenarioCompare(params: {
  modality: ValidatedSimulationModalityContext;
  input: PublicScenarioCompareRequest;
  tariffRecords?: TariffRecordHttpPayload[];
  signal?: AbortSignal;
}) {
  const { modality, input } = params;
  const tariffRecords = params.tariffRecords ?? modality.tariffRecords;

  const pythonPayload: Record<string, unknown> = {
    lottery_code: modality.lotteryCode,
    configurations: input.configurations.map((c) => ({
      name: c.name,
      ...(c.chosenCount !== undefined ? { chosen_count: c.chosenCount } : {}),
      ...(c.referenceBet !== undefined ? { reference_bet: c.referenceBet } : {}),
    })),
    num_simulations: input.numSimulations,
    confidence_level: input.confidenceLevel,
    independent_streams: input.independentStreams,
    tariff_records: tariffRecords,
    track_memory: input.trackMemory,
    ...(input.batchSize !== undefined ? { batch_size: input.batchSize } : {}),
    ...(input.seed !== undefined ? { seed: input.seed } : {}),
    ...(input.observationPoints !== undefined
      ? { observation_points: input.observationPoints }
      : {}),
    ...(input.referenceDate !== undefined ? { reference_date: input.referenceDate } : {}),
  };

  const data = await postPythonSimulationEndpoint(
    '/v1/scenarios/compare',
    pythonPayload,
    pythonScenarioCompareResponseSchema,
    params.signal
  );

  validateScenarioCompareIntegrity(
    {
      lotteryCode: modality.lotteryCode,
      numSimulations: input.numSimulations,
      configurationsCount: input.configurations.length,
      independentStreams: input.independentStreams,
      seed: input.seed,
      tariffRecordsCount: tariffRecords.length,
    },
    data
  );

  return {
    ...data,
    seedText: data.base_seed,
    modalityContext: buildPublicModalityContextSummary(modality),
  };
}

import {
  CANONICALIZATION_VERSION,
  SIMULATION_PAYLOAD_MAX_BYTES,
  canonicalizeJson,
  computeCanonicalPayloadDigest,
  isPlainObject,
  sha256Hex,
  validateSummaryResultsSize,
} from './canonical-json.ts';
import {
  type DeterministicSimulationKind,
  computeDeterministicResultDigest,
  resolveProjectionVersionForPayload,
} from './deterministic-projection.ts';
import type { ValidatedSimulationModalityContext } from '../math-bridge/modality-validator.ts';
import type {
  PublicMonteCarloCompareRequest,
  PublicMonteCarloSimulateRequest,
  PublicScenarioCompareRequest,
  PythonMonteCarloCompareResponse,
  PythonMonteCarloSimulateResponse,
  PythonScenarioCompareResponse,
} from '../math-bridge/simulations-client.ts';

type AnyExecutionSource = 'python_fastapi_engine' | 'nodejs_local_engine';
type WithAnyExecutionSource<T> = {
  [K in keyof T]: K extends 'execution_source' ? AnyExecutionSource : T[K];
};
type ReceiptMonteCarloPayload = WithAnyExecutionSource<PythonMonteCarloSimulateResponse>;
type ReceiptComparePayload = WithAnyExecutionSource<PythonMonteCarloCompareResponse>;
type ReceiptScenarioPayload = WithAnyExecutionSource<PythonScenarioCompareResponse>;

export const SIMULATION_CONTRACT_VERSION = '5.3.1';
export const RECEIPT_TTL_MS = 10 * 60 * 1000; // 10 minutos
export const RECEIPT_MAX_ENTRIES = 200;
export const RECEIPT_MAX_TOTAL_BYTES = 32 * 1024 * 1024; // 32 MiB

export interface SimulationExecutionReceipt {
  userId: number;
  uid: string;
  simulationKind: DeterministicSimulationKind;
  engineExecutionId: string;
  lotteryId: number;
  lotteryCode: string;
  ruleVersionId: number;
  ruleVersionNumber: number;
  tariffVersionId: number | null;
  tariffSnapshot: Record<string, unknown> | null;
  costAvailable: boolean;
  referenceDateUtc: Date;
  contractVersion: string;
  method: string;
  iterationsCount: number;
  randomSeed: string;
  derivedSeeds: unknown[] | null;
  rawParameters: Record<string, unknown>;
  normalizedParameters: Record<string, unknown>;
  resultPayload: Record<string, unknown>;
  resultPayloadSha256: string;
  resultPayloadBytes: number;
  canonicalizationVersion: string;
  deterministicResultSha256: string;
  deterministicHashVersion: string;
  summaryResults: Record<string, unknown>;
  engineVersion: string;
  scenarioLabVersion: string | null;
  pythonVersion: string;
  pythonImplementation: string;
  rngAlgorithm: string;
  rngGeneratorId: string;
  reproducibilitySignature: string;
  reproducibilityLevel: 'exact' | 'limited' | 'unavailable';
  durationMs: number;
  executedAtUtc: Date;
  createdAtMs: number;
  expiresAtMs: number;
  estimatedBytes: number;
}

export type ReceiptLookupResult =
  | { status: 'found'; receipt: SimulationExecutionReceipt }
  | { status: 'not_found' }
  | { status: 'expired' }
  | { status: 'owner_mismatch' };

export type ReceiptRecordResult =
  | { stored: true; engineExecutionId: string; estimatedBytes: number }
  | { stored: false; reason: 'RECEIPT_TOO_LARGE' | 'INVALID_PAYLOAD' | 'SUMMARY_TOO_LARGE'; message: string };

export interface ReceiptStoreOptions {
  ttlMs?: number;
  maxEntries?: number;
  maxTotalBytes?: number;
  nowFn?: () => number;
}

function deepCloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function parseExecutedAtUtc(raw: string): Date {
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    return new Date();
  }
  return parsed;
}

function buildCompareReproducibilitySignature(data: ReceiptComparePayload): string {
  const canonicalRecipe = canonicalizeJson({
    schema: 'lotus-compare-recipe-sig-v1',
    lottery_code: data.lottery_code,
    num_simulations: data.num_simulations,
    batch_size: data.batch_size,
    seed: data.seed,
    same_draw_stream_for_comparison: data.same_draw_stream_for_comparison,
    comparison_methodology: data.comparison_methodology,
    seed_derivation_method: data.seed_derivation_method,
    derived_seeds: data.derived_seeds,
    engine_version: data.engine_version,
    python_version: data.python_version,
    python_implementation: data.python_implementation,
    rng_algorithm: data.rng_algorithm,
    rng_generator_id: data.rng_generator_id,
    configuration_signatures: data.configurations.map((c) => c.reproducibility_signature),
  });
  return sha256Hex(canonicalRecipe);
}

function buildTariffSnapshot(
  modality: ValidatedSimulationModalityContext,
  scenarioTariffApplied?: Record<string, unknown> | null
): Record<string, unknown> | null {
  if (scenarioTariffApplied && isPlainObject(scenarioTariffApplied)) {
    return deepCloneJson({
      source: 'postgresql_tariff_version',
      tariffVersionId: modality.tariffVersionId,
      simpleBetPriceCents: modality.simpleBetPriceCents,
      isVerified: modality.tariffIsVerified,
      appliedByEngine: scenarioTariffApplied,
    });
  }
  if (modality.tariffVersionId === null) {
    return null;
  }
  return {
    source: 'postgresql_tariff_version',
    tariffVersionId: modality.tariffVersionId,
    simpleBetPriceCents: modality.simpleBetPriceCents,
    isVerified: modality.tariffIsVerified,
  };
}

function extractFiniteNumberOrNull(value: unknown, fieldName: string): number | null {
  if (value === undefined) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Campo estatístico inválido para resumo: ${fieldName} deve ser um número finito.`);
  }
  return value;
}

function buildSummaryForMonteCarlo(
  data: ReceiptMonteCarloPayload
): Record<string, unknown> {
  return {
    simulationKind: 'monte_carlo',
    lotteryCode: data.metadata.lottery_code,
    numSimulations: data.metadata.num_simulations,
    seed: data.metadata.seed,
    seedAutoGenerated: data.metadata.seed_auto_generated,
    signatureSource:
      data.execution_source === 'nodejs_local_engine' ? 'nodejs_local_reported' : 'python_reported',
    sumMean: extractFiniteNumberOrNull(data.sum_statistics.mean, 'sum_statistics.mean'),
    sumStd: extractFiniteNumberOrNull(data.sum_statistics.std_dev, 'sum_statistics.std_dev'),
    evenCountMean: extractFiniteNumberOrNull(
      data.even_count_statistics.mean,
      'even_count_statistics.mean'
    ),
    hasBetEvaluation: data.hit_distribution !== null,
    chosenCount: data.metadata.config.chosen_count,
    considerOrder: data.metadata.config.consider_order,
    confidenceLevel: data.metadata.config.confidence_level,
    simulationsPerSecond: data.metadata.simulations_per_second,
    executionTimeSeconds: data.metadata.execution_time_seconds,
  };
}

function buildSummaryForCompare(
  data: ReceiptComparePayload
): Record<string, unknown> {
  return {
    simulationKind: 'compare',
    lotteryCode: data.lottery_code,
    numSimulations: data.num_simulations,
    seed: data.seed,
    sameDrawStreamForComparison: data.same_draw_stream_for_comparison,
    comparisonMethodology: data.comparison_methodology,
    signatureSource: 'derived_from_config_signatures',
    configurationsCount: data.configurations.length,
    configurationNames: data.configurations.map((c) => c.configuration.name).slice(0, 10),
    executionTimeSeconds: data.execution_time_seconds,
  };
}

function buildSummaryForScenarioLab(
  data: ReceiptScenarioPayload
): Record<string, unknown> {
  return {
    simulationKind: 'scenario_lab',
    lotteryCode: data.lottery_code,
    numSimulations: data.num_simulations,
    seed: data.base_seed,
    seedAutoGenerated: data.seed_auto_generated,
    sameDrawStreamForComparison: data.same_draw_stream_for_comparison,
    comparisonMethodology: data.comparison_methodology,
    signatureSource:
      data.execution_source === 'nodejs_local_engine' ? 'nodejs_local_reported' : 'python_reported',
    scenarioLabVersion: data.scenario_lab_version,
    configurationsCount: data.individual_results.length,
    configurationNames: data.individual_results.map((c) => c.name).slice(0, 10),
    costAvailable: data.cost_analysis.cost_available,
    tariffVersionNumber: data.cost_analysis.tariff_applied?.version_number ?? null,
    executionTimeSeconds: data.execution_time_seconds,
  };
}

export function buildMonteCarloReceipt(params: {
  userId: number;
  uid: string;
  modality: ValidatedSimulationModalityContext;
  input: PublicMonteCarloSimulateRequest;
  response: ReceiptMonteCarloPayload;
}): SimulationExecutionReceipt {
  const { userId, uid, modality, input, response } = params;
  const cleanPayload = deepCloneJson(response) as unknown as Record<string, unknown>;
  const fullDigest = computeCanonicalPayloadDigest(cleanPayload, SIMULATION_PAYLOAD_MAX_BYTES);
  const detVersion = resolveProjectionVersionForPayload('monte_carlo', cleanPayload);
  const detDigest = computeDeterministicResultDigest('monte_carlo', cleanPayload, detVersion);
  const summaryResults = buildSummaryForMonteCarlo(response);
  validateSummaryResultsSize(summaryResults);

  const normalizedParameters: Record<string, unknown> = {
    lotteryCode: modality.lotteryCode,
    ruleVersionId: modality.ruleVersionId,
    ruleVersionNumber: modality.ruleVersionNumber,
    numSimulations: response.metadata.num_simulations,
    batchSize: response.metadata.batch_size,
    seed: response.metadata.seed,
    chosenCount: response.metadata.config.chosen_count,
    referenceBet: response.metadata.config.reference_bet,
    considerOrder: response.metadata.config.consider_order,
    confidenceLevel: response.metadata.config.confidence_level,
    observationPoints: response.metadata.config.observation_points,
  };

  const nowMs = Date.now();
  const durationMs = Math.max(0, Math.round(response.metadata.execution_time_seconds * 1000));
  const summaryBytes = Buffer.byteLength(canonicalizeJson(summaryResults), 'utf8');
  const paramsBytes = Buffer.byteLength(canonicalizeJson(normalizedParameters), 'utf8');

  return {
    userId,
    uid,
    simulationKind: 'monte_carlo',
    engineExecutionId: response.metadata.execution_id,
    lotteryId: modality.lotteryId,
    lotteryCode: modality.lotteryCode,
    ruleVersionId: modality.ruleVersionId,
    ruleVersionNumber: modality.ruleVersionNumber,
    tariffVersionId: modality.tariffVersionId,
    tariffSnapshot: buildTariffSnapshot(modality),
    costAvailable: false,
    referenceDateUtc: new Date(modality.referenceDate),
    contractVersion: SIMULATION_CONTRACT_VERSION,
    method: 'monte_carlo_simulation',
    iterationsCount: response.metadata.num_simulations,
    randomSeed: response.metadata.seed,
    derivedSeeds: null,
    rawParameters: deepCloneJson(input) as unknown as Record<string, unknown>,
    normalizedParameters,
    resultPayload: cleanPayload,
    resultPayloadSha256: fullDigest.sha256,
    resultPayloadBytes: fullDigest.bytes,
    canonicalizationVersion: CANONICALIZATION_VERSION,
    deterministicResultSha256: detDigest.sha256,
    deterministicHashVersion: detDigest.hashVersion,
    summaryResults,
    engineVersion: response.metadata.engine_version,
    scenarioLabVersion: null,
    pythonVersion: response.metadata.python_version,
    pythonImplementation: response.metadata.python_implementation,
    rngAlgorithm: response.metadata.rng_algorithm,
    rngGeneratorId: response.metadata.rng_generator_id,
    reproducibilitySignature: response.metadata.reproducibility_signature,
    reproducibilityLevel: 'exact',
    durationMs,
    executedAtUtc: parseExecutedAtUtc(response.metadata.executed_at_utc),
    createdAtMs: nowMs,
    expiresAtMs: nowMs + RECEIPT_TTL_MS,
    estimatedBytes: fullDigest.bytes + summaryBytes + paramsBytes + 1024,
  };
}

export function buildCompareReceipt(params: {
  userId: number;
  uid: string;
  modality: ValidatedSimulationModalityContext;
  input: PublicMonteCarloCompareRequest;
  response: ReceiptComparePayload;
}): SimulationExecutionReceipt {
  const { userId, uid, modality, input, response } = params;
  const cleanPayload = deepCloneJson(response) as unknown as Record<string, unknown>;
  const fullDigest = computeCanonicalPayloadDigest(cleanPayload, SIMULATION_PAYLOAD_MAX_BYTES);
  const detVersion = resolveProjectionVersionForPayload('compare', cleanPayload);
  const detDigest = computeDeterministicResultDigest('compare', cleanPayload, detVersion);
  const summaryResults = buildSummaryForCompare(response);
  validateSummaryResultsSize(summaryResults);

  const normalizedParameters: Record<string, unknown> = {
    lotteryCode: modality.lotteryCode,
    ruleVersionId: modality.ruleVersionId,
    ruleVersionNumber: modality.ruleVersionNumber,
    numSimulations: response.num_simulations,
    batchSize: response.batch_size,
    seed: response.seed,
    independentStreams: !response.same_draw_stream_for_comparison,
    confidenceLevel: input.confidenceLevel,
    observationPoints: input.observationPoints ?? [],
    configurations: response.configurations.map((c) => ({
      name: c.configuration.name,
      chosenCount: c.configuration.chosen_count,
      referenceBet: c.configuration.reference_bet,
    })),
  };

  const nowMs = Date.now();
  const durationMs = Math.max(0, Math.round(response.execution_time_seconds * 1000));
  const summaryBytes = Buffer.byteLength(canonicalizeJson(summaryResults), 'utf8');
  const paramsBytes = Buffer.byteLength(canonicalizeJson(normalizedParameters), 'utf8');

  return {
    userId,
    uid,
    simulationKind: 'compare',
    engineExecutionId: response.comparison_id,
    lotteryId: modality.lotteryId,
    lotteryCode: modality.lotteryCode,
    ruleVersionId: modality.ruleVersionId,
    ruleVersionNumber: modality.ruleVersionNumber,
    tariffVersionId: modality.tariffVersionId,
    tariffSnapshot: buildTariffSnapshot(modality),
    costAvailable: false,
    referenceDateUtc: new Date(modality.referenceDate),
    contractVersion: SIMULATION_CONTRACT_VERSION,
    method: 'monte_carlo_compare',
    iterationsCount: response.num_simulations,
    randomSeed: response.seed,
    derivedSeeds: deepCloneJson(response.derived_seeds) as unknown[],
    rawParameters: deepCloneJson(input) as unknown as Record<string, unknown>,
    normalizedParameters,
    resultPayload: cleanPayload,
    resultPayloadSha256: fullDigest.sha256,
    resultPayloadBytes: fullDigest.bytes,
    canonicalizationVersion: CANONICALIZATION_VERSION,
    deterministicResultSha256: detDigest.sha256,
    deterministicHashVersion: detDigest.hashVersion,
    summaryResults,
    engineVersion: response.engine_version,
    scenarioLabVersion: null,
    pythonVersion: response.python_version,
    pythonImplementation: response.python_implementation,
    rngAlgorithm: response.rng_algorithm,
    rngGeneratorId: response.rng_generator_id,
    reproducibilitySignature: buildCompareReproducibilitySignature(response),
    reproducibilityLevel: 'exact',
    durationMs,
    executedAtUtc: parseExecutedAtUtc(response.executed_at_utc),
    createdAtMs: nowMs,
    expiresAtMs: nowMs + RECEIPT_TTL_MS,
    estimatedBytes: fullDigest.bytes + summaryBytes + paramsBytes + 1024,
  };
}

export function buildScenarioLabReceipt(params: {
  userId: number;
  uid: string;
  modality: ValidatedSimulationModalityContext;
  input: PublicScenarioCompareRequest;
  response: ReceiptScenarioPayload;
}): SimulationExecutionReceipt {
  const { userId, uid, modality, input, response } = params;
  const cleanPayload = deepCloneJson(response) as unknown as Record<string, unknown>;
  const fullDigest = computeCanonicalPayloadDigest(cleanPayload, SIMULATION_PAYLOAD_MAX_BYTES);
  const detVersion = resolveProjectionVersionForPayload('scenario_lab', cleanPayload);
  const detDigest = computeDeterministicResultDigest('scenario_lab', cleanPayload, detVersion);
  const summaryResults = buildSummaryForScenarioLab(response);
  validateSummaryResultsSize(summaryResults);

  const normalizedParameters: Record<string, unknown> = {
    lotteryCode: modality.lotteryCode,
    ruleVersionId: modality.ruleVersionId,
    ruleVersionNumber: modality.ruleVersionNumber,
    numSimulations: response.num_simulations,
    batchSize: response.batch_size,
    seed: response.base_seed,
    independentStreams: !response.same_draw_stream_for_comparison,
    confidenceLevel: input.confidenceLevel,
    observationPoints: input.observationPoints ?? [],
    referenceDateUtc: response.cost_analysis.reference_datetime_utc,
    configurations: response.individual_results.map((c) => ({
      name: c.name,
      chosenCount: c.chosen_count,
      referenceBet: c.reference_bet,
    })),
  };

  const costAvailable = Boolean(response.cost_analysis.cost_available);
  const tariffSnapshot = buildTariffSnapshot(
    modality,
    response.cost_analysis.tariff_applied as Record<string, unknown> | null
  );

  const nowMs = Date.now();
  const durationMs = Math.max(0, Math.round(response.execution_time_seconds * 1000));
  const summaryBytes = Buffer.byteLength(canonicalizeJson(summaryResults), 'utf8');
  const paramsBytes = Buffer.byteLength(canonicalizeJson(normalizedParameters), 'utf8');

  return {
    userId,
    uid,
    simulationKind: 'scenario_lab',
    engineExecutionId: response.comparison_id,
    lotteryId: modality.lotteryId,
    lotteryCode: modality.lotteryCode,
    ruleVersionId: modality.ruleVersionId,
    ruleVersionNumber: modality.ruleVersionNumber,
    tariffVersionId: modality.tariffVersionId,
    tariffSnapshot,
    costAvailable,
    referenceDateUtc: parseExecutedAtUtc(response.cost_analysis.reference_datetime_utc),
    contractVersion: SIMULATION_CONTRACT_VERSION,
    method: 'scenario_lab_compare',
    iterationsCount: response.num_simulations,
    randomSeed: response.base_seed,
    derivedSeeds: deepCloneJson(response.derived_seeds) as unknown[],
    rawParameters: deepCloneJson(input) as unknown as Record<string, unknown>,
    normalizedParameters,
    resultPayload: cleanPayload,
    resultPayloadSha256: fullDigest.sha256,
    resultPayloadBytes: fullDigest.bytes,
    canonicalizationVersion: CANONICALIZATION_VERSION,
    deterministicResultSha256: detDigest.sha256,
    deterministicHashVersion: detDigest.hashVersion,
    summaryResults,
    engineVersion: response.engine_version,
    scenarioLabVersion: response.scenario_lab_version,
    pythonVersion: response.python_version,
    pythonImplementation: response.python_implementation,
    rngAlgorithm: response.rng_algorithm,
    rngGeneratorId: response.rng_generator_id,
    reproducibilitySignature: response.reproducibility_signature,
    reproducibilityLevel: 'exact',
    durationMs,
    executedAtUtc: parseExecutedAtUtc(response.executed_at_utc),
    createdAtMs: nowMs,
    expiresAtMs: nowMs + RECEIPT_TTL_MS,
    estimatedBytes: fullDigest.bytes + summaryBytes + paramsBytes + 1024,
  };
}

function buildCompositeReceiptKey(userId: number, engineExecutionId: string): string {
  return `${userId}:${engineExecutionId}`;
}

export class SimulationExecutionReceiptStore {
  private readonly entries = new Map<string, SimulationExecutionReceipt>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly maxTotalBytes: number;
  private readonly nowFn: () => number;
  private totalBytes = 0;

  constructor(options: ReceiptStoreOptions = {}) {
    this.ttlMs = options.ttlMs ?? RECEIPT_TTL_MS;
    this.maxEntries = options.maxEntries ?? RECEIPT_MAX_ENTRIES;
    this.maxTotalBytes = options.maxTotalBytes ?? RECEIPT_MAX_TOTAL_BYTES;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  public purgeExpired(nowMs: number = this.nowFn()): number {
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (nowMs >= entry.expiresAtMs) {
        this.totalBytes = Math.max(0, this.totalBytes - entry.estimatedBytes);
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  public record(receipt: SimulationExecutionReceipt): ReceiptRecordResult {
    const nowMs = this.nowFn();
    this.purgeExpired(nowMs);

    const estimatedBytes = receipt.estimatedBytes;
    if (!Number.isFinite(estimatedBytes) || estimatedBytes <= 0 || estimatedBytes > this.maxTotalBytes) {
      return {
        stored: false,
        reason: 'RECEIPT_TOO_LARGE',
        message: 'Recibo excede o limite de memória do armazenamento efêmero.',
      };
    }

    const compositeKey = buildCompositeReceiptKey(receipt.userId, receipt.engineExecutionId);
    const existing = this.entries.get(compositeKey);
    if (existing) {
      this.totalBytes = Math.max(0, this.totalBytes - existing.estimatedBytes);
      this.entries.delete(compositeKey);
    }

    while (
      this.entries.size >= this.maxEntries ||
      this.totalBytes + estimatedBytes > this.maxTotalBytes
    ) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey);
      if (oldest) {
        this.totalBytes = Math.max(0, this.totalBytes - oldest.estimatedBytes);
      }
      this.entries.delete(oldestKey);
    }

    const storedReceipt: SimulationExecutionReceipt = {
      ...receipt,
      createdAtMs: nowMs,
      expiresAtMs: nowMs + this.ttlMs,
      resultPayload: deepCloneJson(receipt.resultPayload),
      rawParameters: deepCloneJson(receipt.rawParameters),
      normalizedParameters: deepCloneJson(receipt.normalizedParameters),
      summaryResults: deepCloneJson(receipt.summaryResults),
      tariffSnapshot: receipt.tariffSnapshot ? deepCloneJson(receipt.tariffSnapshot) : null,
      derivedSeeds: receipt.derivedSeeds ? deepCloneJson(receipt.derivedSeeds) : null,
    };

    this.entries.set(compositeKey, storedReceipt);
    this.totalBytes += storedReceipt.estimatedBytes;

    return {
      stored: true,
      engineExecutionId: storedReceipt.engineExecutionId,
      estimatedBytes: storedReceipt.estimatedBytes,
    };
  }

  public lookupForUser(
    engineExecutionId: string,
    userId: number,
    uid: string
  ): ReceiptLookupResult {
    const nowMs = this.nowFn();
    const compositeKey = buildCompositeReceiptKey(userId, engineExecutionId);
    const entry = this.entries.get(compositeKey);
    if (!entry) {
      this.purgeExpired(nowMs);
      for (const other of this.entries.values()) {
        if (other.engineExecutionId === engineExecutionId) {
          return { status: 'owner_mismatch' };
        }
      }
      return { status: 'not_found' };
    }

    if (nowMs >= entry.expiresAtMs) {
      this.totalBytes = Math.max(0, this.totalBytes - entry.estimatedBytes);
      this.entries.delete(compositeKey);
      return { status: 'expired' };
    }

    if (entry.userId !== userId || entry.uid !== uid) {
      return { status: 'owner_mismatch' };
    }

    // Refresh insertion order for LRU eviction behavior without extending TTL.
    this.entries.delete(compositeKey);
    this.entries.set(compositeKey, entry);

    return {
      status: 'found',
      receipt: {
        ...entry,
        resultPayload: deepCloneJson(entry.resultPayload),
        rawParameters: deepCloneJson(entry.rawParameters),
        normalizedParameters: deepCloneJson(entry.normalizedParameters),
        summaryResults: deepCloneJson(entry.summaryResults),
        tariffSnapshot: entry.tariffSnapshot ? deepCloneJson(entry.tariffSnapshot) : null,
        derivedSeeds: entry.derivedSeeds ? deepCloneJson(entry.derivedSeeds) : null,
      },
    };
  }

  public deleteForUser(engineExecutionId: string, userId: number, uid: string): boolean {
    const compositeKey = buildCompositeReceiptKey(userId, engineExecutionId);
    const entry = this.entries.get(compositeKey);
    if (!entry) return false;
    if (entry.userId !== userId || entry.uid !== uid) return false;
    this.totalBytes = Math.max(0, this.totalBytes - entry.estimatedBytes);
    this.entries.delete(compositeKey);
    return true;
  }

  public delete(engineExecutionId: string): boolean {
    let removed = false;
    for (const [key, entry] of this.entries) {
      if (entry.engineExecutionId === engineExecutionId) {
        this.totalBytes = Math.max(0, this.totalBytes - entry.estimatedBytes);
        this.entries.delete(key);
        removed = true;
      }
    }
    return removed;
  }

  public clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }

  public getStats(): { count: number; totalBytes: number; maxEntries: number; maxTotalBytes: number; ttlMs: number } {
    this.purgeExpired();
    return {
      count: this.entries.size,
      totalBytes: this.totalBytes,
      maxEntries: this.maxEntries,
      maxTotalBytes: this.maxTotalBytes,
      ttlMs: this.ttlMs,
    };
  }
}

export const defaultSimulationReceiptStore = new SimulationExecutionReceiptStore();

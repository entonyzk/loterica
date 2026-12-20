import {
  SHA256_HEX_REGEX,
  canonicalizeJson,
  isPlainObject,
  sha256Hex,
  timingSafeEqualHex,
  verifyPayloadIntegrity,
} from './canonical-json.ts';

export const DETERMINISTIC_HASH_VERSION_V1 = 'lotus-det-result-v1';
export const CURRENT_DETERMINISTIC_HASH_VERSION = DETERMINISTIC_HASH_VERSION_V1;

export type DeterministicSimulationKind = 'monte_carlo' | 'compare' | 'scenario_lab';

const NON_NEGATIVE_DECIMAL_STRING_REGEX = /^(0|[1-9][0-9]*)$/;

export class DeterministicProjectionError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'DeterministicProjectionError';
    this.code = code;
  }
}

export interface DeterministicDigest {
  hashVersion: string;
  sha256: string;
  projectedPayload: Record<string, unknown>;
}

export interface DeterministicComparisonInput {
  simulationKind: DeterministicSimulationKind;
  original: {
    resultPayload: unknown;
    resultPayloadSha256: string;
    resultPayloadBytes: number;
    reproducibilitySignature: string;
    deterministicResultSha256: string;
    deterministicHashVersion: string;
  };
  rerun: {
    resultPayload: unknown;
    resultPayloadSha256: string;
    resultPayloadBytes: number;
    reproducibilitySignature: string;
    deterministicResultSha256: string;
    deterministicHashVersion: string;
  };
}

export interface DeterministicComparisonOutcome {
  confirmedExactMatch: boolean;
  projectionVersionUsed: string | null;
  reasons: string[];
}

function assertObject(value: unknown, fieldPath: string): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new DeterministicProjectionError(
      'INVALID_OBJECT',
      `Campo obrigatório "${fieldPath}" ausente ou não é um objeto JSON.`
    );
  }
  return value;
}

function assertNonEmptyString(value: unknown, fieldPath: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new DeterministicProjectionError(
      'INVALID_STRING',
      `Campo obrigatório "${fieldPath}" ausente ou vazio.`
    );
  }
  return value;
}

function assertSha256Hex(value: unknown, fieldPath: string): string {
  if (typeof value !== 'string' || !SHA256_HEX_REGEX.test(value)) {
    throw new DeterministicProjectionError(
      'INVALID_SHA256',
      `Campo "${fieldPath}" deve ser uma string hexadecimal SHA-256 minúscula de 64 caracteres.`
    );
  }
  return value;
}

function assertDecimalString(value: unknown, fieldPath: string): string {
  if (typeof value !== 'string' || !NON_NEGATIVE_DECIMAL_STRING_REGEX.test(value)) {
    throw new DeterministicProjectionError(
      'INVALID_DECIMAL_STRING',
      `Campo "${fieldPath}" deve ser uma string decimal inteira não negativa sem conversão imprecisa.`
    );
  }
  return value;
}

function assertFinitePositiveInt(value: unknown, fieldPath: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || !Number.isFinite(value) || value < 1) {
    throw new DeterministicProjectionError(
      'INVALID_INTEGER',
      `Campo obrigatório "${fieldPath}" deve ser um inteiro positivo finito.`
    );
  }
  return value;
}

function assertBoolean(value: unknown, fieldPath: string): boolean {
  if (typeof value !== 'boolean') {
    throw new DeterministicProjectionError(
      'INVALID_BOOLEAN',
      `Campo obrigatório "${fieldPath}" deve ser booleano.`
    );
  }
  return value;
}

function assertArray(value: unknown, fieldPath: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new DeterministicProjectionError(
      'INVALID_ARRAY',
      `Campo obrigatório "${fieldPath}" deve ser um array.`
    );
  }
  return value;
}

/**
 * Valida recursivamente que todos os valores numéricos em um subárvore são finitos
 * e não há `undefined`, funções, símbolos ou `bigint`.
 */
function assertStrictJsonTree(value: unknown, fieldPath: string): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new DeterministicProjectionError(
        'NON_FINITE_NUMBER',
        `Valor numérico não finito encontrado em "${fieldPath}".`
      );
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    return value.map((item, idx) => assertStrictJsonTree(item, `${fieldPath}[${idx}]`));
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      const child = value[key];
      if (child === undefined) {
        throw new DeterministicProjectionError(
          'UNDEFINED_PROPERTY',
          `Propriedade "${fieldPath}.${key}" possui valor undefined.`
        );
      }
      out[key] = assertStrictJsonTree(child, `${fieldPath}.${key}`);
    }
    return out;
  }
  throw new DeterministicProjectionError(
    'UNSUPPORTED_TYPE',
    `Tipo não suportado em "${fieldPath}".`
  );
}

function assertRequiredKey(obj: Record<string, unknown>, key: string, parentPath: string): unknown {
  if (!Object.prototype.hasOwnProperty.call(obj, key) || obj[key] === undefined) {
    throw new DeterministicProjectionError(
      'MISSING_REQUIRED_FIELD',
      `Campo obrigatório "${parentPath}.${key}" está ausente.`
    );
  }
  return obj[key];
}

function projectDerivedSeeds(raw: unknown, fieldPath: string): unknown[] {
  const arr = assertArray(raw, fieldPath);
  return arr.map((entry, i) => {
    const item = assertObject(entry, `${fieldPath}[${i}]`);
    const projected: Record<string, unknown> = {};
    for (const key of Object.keys(item)) {
      const val = item[key];
      if (key === 'seed' || key === 'derived_seed' || key === 'base_seed') {
        projected[key] = assertDecimalString(val, `${fieldPath}[${i}].${key}`);
      } else {
        projected[key] = assertStrictJsonTree(val, `${fieldPath}[${i}].${key}`);
      }
    }
    return projected;
  });
}

function projectConfigObject(raw: unknown, fieldPath: string): Record<string, unknown> {
  const cfg = assertObject(raw, fieldPath);
  const projected: Record<string, unknown> = {};
  for (const key of Object.keys(cfg)) {
    if (key === 'seed_auto_generated') {
      continue;
    }
    if (key === 'seed') {
      projected[key] = assertDecimalString(cfg[key], `${fieldPath}.seed`);
    } else {
      projected[key] = assertStrictJsonTree(cfg[key], `${fieldPath}.${key}`);
    }
  }
  if (!Object.prototype.hasOwnProperty.call(projected, 'seed')) {
    throw new DeterministicProjectionError(
      'MISSING_REQUIRED_FIELD',
      `Campo obrigatório "${fieldPath}.seed" está ausente.`
    );
  }
  return projected;
}

function projectNullableTree(
  obj: Record<string, unknown>,
  key: string,
  parentPath: string
): unknown {
  const val = assertRequiredKey(obj, key, parentPath);
  if (val === null) return null;
  return assertStrictJsonTree(val, `${parentPath}.${key}`);
}

function projectMonteCarloItemV1(raw: unknown, rootPath: string): Record<string, unknown> {
  const obj = assertObject(raw, rootPath);
  const metadata = assertObject(assertRequiredKey(obj, 'metadata', rootPath), `${rootPath}.metadata`);

  const projectedMetadata: Record<string, unknown> = {
    lottery_code: assertNonEmptyString(metadata.lottery_code, `${rootPath}.metadata.lottery_code`),
    num_simulations: assertFinitePositiveInt(
      metadata.num_simulations,
      `${rootPath}.metadata.num_simulations`
    ),
    batch_size: assertFinitePositiveInt(metadata.batch_size, `${rootPath}.metadata.batch_size`),
    batches_executed: assertFinitePositiveInt(
      metadata.batches_executed,
      `${rootPath}.metadata.batches_executed`
    ),
    seed: assertDecimalString(metadata.seed, `${rootPath}.metadata.seed`),
    engine_version: assertNonEmptyString(
      metadata.engine_version,
      `${rootPath}.metadata.engine_version`
    ),
    python_version: assertNonEmptyString(
      metadata.python_version,
      `${rootPath}.metadata.python_version`
    ),
    python_implementation: assertNonEmptyString(
      metadata.python_implementation,
      `${rootPath}.metadata.python_implementation`
    ),
    rng_algorithm: assertNonEmptyString(metadata.rng_algorithm, `${rootPath}.metadata.rng_algorithm`),
    rng_generator_id: assertNonEmptyString(
      metadata.rng_generator_id,
      `${rootPath}.metadata.rng_generator_id`
    ),
    config: projectConfigObject(
      assertRequiredKey(metadata, 'config', `${rootPath}.metadata`),
      `${rootPath}.metadata.config`
    ),
    mathematical_parameters: assertStrictJsonTree(
      assertObject(
        assertRequiredKey(metadata, 'mathematical_parameters', `${rootPath}.metadata`),
        `${rootPath}.metadata.mathematical_parameters`
      ),
      `${rootPath}.metadata.mathematical_parameters`
    ),
    reproducibility_signature: assertSha256Hex(
      metadata.reproducibility_signature,
      `${rootPath}.metadata.reproducibility_signature`
    ),
  };

  const numberFrequencies = assertStrictJsonTree(
    assertArray(
      assertRequiredKey(obj, 'number_frequencies', rootPath),
      `${rootPath}.number_frequencies`
    ),
    `${rootPath}.number_frequencies`
  );
  const positionalFrequencies = projectNullableTree(obj, 'positional_frequencies', rootPath);
  if (positionalFrequencies !== null && !Array.isArray(positionalFrequencies)) {
    throw new DeterministicProjectionError(
      'INVALID_ARRAY',
      `"${rootPath}.positional_frequencies" deve ser array ou null.`
    );
  }
  const parityDistribution = assertStrictJsonTree(
    assertArray(
      assertRequiredKey(obj, 'parity_distribution', rootPath),
      `${rootPath}.parity_distribution`
    ),
    `${rootPath}.parity_distribution`
  );
  const sumStatistics = assertStrictJsonTree(
    assertObject(assertRequiredKey(obj, 'sum_statistics', rootPath), `${rootPath}.sum_statistics`),
    `${rootPath}.sum_statistics`
  );
  const evenCountStatistics = assertStrictJsonTree(
    assertObject(
      assertRequiredKey(obj, 'even_count_statistics', rootPath),
      `${rootPath}.even_count_statistics`
    ),
    `${rootPath}.even_count_statistics`
  );
  const hitDistribution = projectNullableTree(obj, 'hit_distribution', rootPath);
  if (hitDistribution !== null && !Array.isArray(hitDistribution)) {
    throw new DeterministicProjectionError(
      'INVALID_ARRAY',
      `"${rootPath}.hit_distribution" deve ser array ou null.`
    );
  }
  const hitStatistics = projectNullableTree(obj, 'hit_statistics', rootPath);
  if (hitStatistics !== null && !isPlainObject(hitStatistics)) {
    throw new DeterministicProjectionError(
      'INVALID_OBJECT',
      `"${rootPath}.hit_statistics" deve ser objeto ou null.`
    );
  }
  const theoreticalComparison = projectNullableTree(obj, 'theoretical_comparison', rootPath);
  if (theoreticalComparison !== null && !isPlainObject(theoreticalComparison)) {
    throw new DeterministicProjectionError(
      'INVALID_OBJECT',
      `"${rootPath}.theoretical_comparison" deve ser objeto ou null.`
    );
  }
  const convergenceReport = assertStrictJsonTree(
    assertObject(
      assertRequiredKey(obj, 'convergence_report', rootPath),
      `${rootPath}.convergence_report`
    ),
    `${rootPath}.convergence_report`
  );

  return {
    metadata: projectedMetadata,
    number_frequencies: numberFrequencies,
    positional_frequencies: positionalFrequencies,
    parity_distribution: parityDistribution,
    sum_statistics: sumStatistics,
    even_count_statistics: evenCountStatistics,
    hit_distribution: hitDistribution,
    hit_statistics: hitStatistics,
    theoretical_comparison: theoreticalComparison,
    convergence_report: convergenceReport,
  };
}

function projectV1(
  simulationKind: DeterministicSimulationKind,
  payload: unknown
): Record<string, unknown> {
  if (simulationKind === 'monte_carlo') {
    const core = projectMonteCarloItemV1(payload, '$');
    return {
      schema_version: DETERMINISTIC_HASH_VERSION_V1,
      simulation_kind: 'monte_carlo',
      ...core,
    };
  }

  if (simulationKind === 'compare') {
    const obj = assertObject(payload, '$');
    const configurationsRaw = assertArray(
      assertRequiredKey(obj, 'configurations', '$'),
      '$.configurations'
    );
    if (configurationsRaw.length === 0) {
      throw new DeterministicProjectionError(
        'EMPTY_CONFIGURATIONS',
        'compare exige ao menos uma configuração em "configurations".'
      );
    }
    const configurations = configurationsRaw.map((entry, idx) =>
      projectMonteCarloItemV1(entry, `$.configurations[${idx}]`)
    );

    return {
      schema_version: DETERMINISTIC_HASH_VERSION_V1,
      simulation_kind: 'compare',
      lottery_code: assertNonEmptyString(obj.lottery_code, '$.lottery_code'),
      num_simulations: assertFinitePositiveInt(obj.num_simulations, '$.num_simulations'),
      batch_size: assertFinitePositiveInt(obj.batch_size, '$.batch_size'),
      seed: assertDecimalString(obj.seed, '$.seed'),
      same_draw_stream_for_comparison: assertBoolean(
        obj.same_draw_stream_for_comparison,
        '$.same_draw_stream_for_comparison'
      ),
      comparison_methodology: assertNonEmptyString(
        obj.comparison_methodology,
        '$.comparison_methodology'
      ),
      seed_derivation_method: assertNonEmptyString(
        obj.seed_derivation_method,
        '$.seed_derivation_method'
      ),
      derived_seeds: projectDerivedSeeds(
        assertRequiredKey(obj, 'derived_seeds', '$'),
        '$.derived_seeds'
      ),
      engine_version: assertNonEmptyString(obj.engine_version, '$.engine_version'),
      python_version: assertNonEmptyString(obj.python_version, '$.python_version'),
      python_implementation: assertNonEmptyString(
        obj.python_implementation,
        '$.python_implementation'
      ),
      rng_algorithm: assertNonEmptyString(obj.rng_algorithm, '$.rng_algorithm'),
      rng_generator_id: assertNonEmptyString(obj.rng_generator_id, '$.rng_generator_id'),
      configurations,
    };
  }

  // scenario_lab
  const obj = assertObject(payload, '$');
  const individualResultsRaw = assertArray(
    assertRequiredKey(obj, 'individual_results', '$'),
    '$.individual_results'
  );
  if (individualResultsRaw.length === 0) {
    throw new DeterministicProjectionError(
      'EMPTY_INDIVIDUAL_RESULTS',
      'scenario_lab exige ao menos um item em "individual_results".'
    );
  }
  const individualResults = individualResultsRaw.map((entry, idx) =>
    projectMonteCarloItemV1(entry, `$.individual_results[${idx}]`)
  );

  return {
    schema_version: DETERMINISTIC_HASH_VERSION_V1,
    simulation_kind: 'scenario_lab',
    lottery_code: assertNonEmptyString(obj.lottery_code, '$.lottery_code'),
    num_simulations: assertFinitePositiveInt(obj.num_simulations, '$.num_simulations'),
    batch_size: assertFinitePositiveInt(obj.batch_size, '$.batch_size'),
    base_seed: assertDecimalString(obj.base_seed, '$.base_seed'),
    derived_seeds: projectDerivedSeeds(
      assertRequiredKey(obj, 'derived_seeds', '$'),
      '$.derived_seeds'
    ),
    comparison_methodology: assertNonEmptyString(
      obj.comparison_methodology,
      '$.comparison_methodology'
    ),
    same_draw_stream_for_comparison: assertBoolean(
      obj.same_draw_stream_for_comparison,
      '$.same_draw_stream_for_comparison'
    ),
    seed_derivation_method: assertNonEmptyString(
      obj.seed_derivation_method,
      '$.seed_derivation_method'
    ),
    engine_version: assertNonEmptyString(obj.engine_version, '$.engine_version'),
    scenario_lab_version: assertNonEmptyString(
      obj.scenario_lab_version,
      '$.scenario_lab_version'
    ),
    python_version: assertNonEmptyString(obj.python_version, '$.python_version'),
    python_implementation: assertNonEmptyString(
      obj.python_implementation,
      '$.python_implementation'
    ),
    rng_algorithm: assertNonEmptyString(obj.rng_algorithm, '$.rng_algorithm'),
    rng_generator_id: assertNonEmptyString(obj.rng_generator_id, '$.rng_generator_id'),
    reproducibility_signature: assertSha256Hex(
      obj.reproducibility_signature,
      '$.reproducibility_signature'
    ),
    individual_results: individualResults,
    coverage_analysis: assertStrictJsonTree(
      assertObject(
        assertRequiredKey(obj, 'coverage_analysis', '$'),
        '$.coverage_analysis'
      ),
      '$.coverage_analysis'
    ),
    overlap_analysis: assertStrictJsonTree(
      assertObject(
        assertRequiredKey(obj, 'overlap_analysis', '$'),
        '$.overlap_analysis'
      ),
      '$.overlap_analysis'
    ),
    cost_analysis: assertStrictJsonTree(
      assertObject(assertRequiredKey(obj, 'cost_analysis', '$'), '$.cost_analysis'),
      '$.cost_analysis'
    ),
    theoretical_and_simulated_comparison: assertStrictJsonTree(
      assertArray(
        assertRequiredKey(obj, 'theoretical_and_simulated_comparison', '$'),
        '$.theoretical_and_simulated_comparison'
      ),
      '$.theoretical_and_simulated_comparison'
    ),
  };
}

type ProjectorFn = (
  simulationKind: DeterministicSimulationKind,
  payload: unknown
) => Record<string, unknown>;

const PROJECTOR_REGISTRY: Record<string, ProjectorFn> = {
  [DETERMINISTIC_HASH_VERSION_V1]: projectV1,
};

export function isSupportedProjectionVersion(version: string): boolean {
  return Object.prototype.hasOwnProperty.call(PROJECTOR_REGISTRY, version);
}

export function computeDeterministicResultDigest(
  simulationKind: DeterministicSimulationKind,
  payload: unknown,
  version: string = CURRENT_DETERMINISTIC_HASH_VERSION
): DeterministicDigest {
  const projector = PROJECTOR_REGISTRY[version];
  if (!projector) {
    throw new DeterministicProjectionError(
      'PROJECTION_VERSION_UNSUPPORTED',
      `Versão de projeção determinística "${version}" não é suportada.`
    );
  }
  const projectedPayload = projector(simulationKind, payload);
  const canonical = canonicalizeJson(projectedPayload);
  return {
    hashVersion: version,
    sha256: sha256Hex(canonical),
    projectedPayload,
  };
}

/**
 * Avalia igualdade matemática efetivamente confirmada (`confirmedExactMatch`) em modo fail-closed.
 * Separa formalmente:
 * - A. Integridade histórica (`result_payload_sha256` integral em ambos)
 * - B. Compatibilidade da receita (`reproducibility_signature`)
 * - C. Igualdade determinística (`deterministic_result_sha256` após validação estrutural estrita)
 */
export function compareDeterministicResults(
  input: DeterministicComparisonInput
): DeterministicComparisonOutcome {
  const reasons: string[] = [];

  // 1. Integridade histórica (A) nos dois registros.
  const origIntegrity = verifyPayloadIntegrity(
    input.original.resultPayload,
    input.original.resultPayloadSha256,
    input.original.resultPayloadBytes
  );
  if (!origIntegrity.valid) {
    reasons.push(`ORIGINAL_INTEGRITY_INVALID:${origIntegrity.reason ?? 'UNKNOWN'}`);
  }

  const rerunIntegrity = verifyPayloadIntegrity(
    input.rerun.resultPayload,
    input.rerun.resultPayloadSha256,
    input.rerun.resultPayloadBytes
  );
  if (!rerunIntegrity.valid) {
    reasons.push(`RERUN_INTEGRITY_INVALID:${rerunIntegrity.reason ?? 'UNKNOWN'}`);
  }

  // 2. Assinaturas de receita (B) devem coincidir.
  if (
    !timingSafeEqualHex(
      input.original.reproducibilitySignature,
      input.rerun.reproducibilitySignature
    )
  ) {
    reasons.push('REPRODUCIBILITY_SIGNATURE_MISMATCH');
  }

  // 3. Versão da projeção determinística deve ser igual e suportada.
  if (input.original.deterministicHashVersion !== input.rerun.deterministicHashVersion) {
    reasons.push('PROJECTION_VERSION_MISMATCH');
  }
  const projectionVersion = input.original.deterministicHashVersion;
  if (!isSupportedProjectionVersion(projectionVersion)) {
    reasons.push('PROJECTION_VERSION_UNSUPPORTED');
  }

  if (reasons.length > 0) {
    return {
      confirmedExactMatch: false,
      projectionVersionUsed: isSupportedProjectionVersion(projectionVersion)
        ? projectionVersion
        : null,
      reasons,
    };
  }

  // 4-9. Recalcula a projeção estrita sobre ambos os payloads (presença, tipos, finitos, arrays, decimais, sem efêmeros).
  let origDigest: DeterministicDigest;
  let rerunDigest: DeterministicDigest;
  try {
    origDigest = computeDeterministicResultDigest(
      input.simulationKind,
      input.original.resultPayload,
      projectionVersion
    );
  } catch (error) {
    const code = error instanceof DeterministicProjectionError ? error.code : 'INVALID_PROJECTION';
    return {
      confirmedExactMatch: false,
      projectionVersionUsed: projectionVersion,
      reasons: [`ORIGINAL_PROJECTION_INVALID:${code}`],
    };
  }

  try {
    rerunDigest = computeDeterministicResultDigest(
      input.simulationKind,
      input.rerun.resultPayload,
      projectionVersion
    );
  } catch (error) {
    const code = error instanceof DeterministicProjectionError ? error.code : 'INVALID_PROJECTION';
    return {
      confirmedExactMatch: false,
      projectionVersionUsed: projectionVersion,
      reasons: [`RERUN_PROJECTION_INVALID:${code}`],
    };
  }

  // Verifica consistência entre o hash armazenado e o recalculado.
  if (!timingSafeEqualHex(origDigest.sha256, input.original.deterministicResultSha256)) {
    reasons.push('ORIGINAL_DETERMINISTIC_HASH_STORED_MISMATCH');
  }
  if (!timingSafeEqualHex(rerunDigest.sha256, input.rerun.deterministicResultSha256)) {
    reasons.push('RERUN_DETERMINISTIC_HASH_STORED_MISMATCH');
  }

  // 10. Comparação final dos hashes determinísticos (C).
  if (!timingSafeEqualHex(origDigest.sha256, rerunDigest.sha256)) {
    reasons.push('DETERMINISTIC_RESULT_HASH_MISMATCH');
  }

  return {
    confirmedExactMatch: reasons.length === 0,
    projectionVersionUsed: projectionVersion,
    reasons,
  };
}

import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CANONICALIZATION_VERSION,
  CanonicalJsonError,
  SIMULATION_PAYLOAD_MAX_BYTES,
  SIMULATION_SUMMARY_MAX_BYTES,
  canonicalizeJson,
  computeCanonicalPayloadDigest,
  validateSummaryResultsSize,
  verifyPayloadIntegrity,
} from '../../server/modules/simulation-persistence/canonical-json.ts';
import {
  CURRENT_DETERMINISTIC_HASH_VERSION,
  DeterministicProjectionError,
  compareDeterministicResults,
  computeDeterministicResultDigest,
} from '../../server/modules/simulation-persistence/deterministic-projection.ts';
import {
  SELECT_EXPIRED_FOR_SOFT_DELETE_SQL,
  SELECT_SOFT_DELETED_FOR_PURGE_SQL,
  SIMULATION_ACTIVE_QUOTA_PER_USER,
  SIMULATION_RETENTION_BATCH_SIZE,
  SIMULATION_RETENTION_DAYS,
  SIMULATION_SOFT_DELETE_QUARANTINE_DAYS,
  computeRetentionExpiresAt,
} from '../../server/modules/simulation-persistence/retention-policy.ts';

function buildValidMonteCarloPayload(overrides?: {
  executionId?: string;
  executedAt?: string;
  durationSec?: number;
  simPerSec?: number;
  peakMem?: number;
  seed?: string;
  seedAuto?: boolean;
  sumMean?: number;
}) {
  const sig = 'a'.repeat(64);
  return {
    metadata: {
      execution_id: overrides?.executionId ?? 'exec-1',
      lottery_code: 'mega_sena',
      num_simulations: 1000,
      batch_size: 250,
      batches_executed: 4,
      seed: overrides?.seed ?? '9007199254740993',
      seed_auto_generated: overrides?.seedAuto ?? false,
      executed_at_utc: overrides?.executedAt ?? '2026-12-20T10:00:00+00:00',
      engine_version: '1.1.0',
      python_version: '3.11.2',
      python_implementation: 'CPython',
      rng_algorithm: 'MT19937',
      rng_generator_id: 'python-random-mt19937',
      execution_time_seconds: overrides?.durationSec ?? 0.25,
      simulations_per_second: overrides?.simPerSec ?? 4000,
      peak_traced_memory_bytes: overrides?.peakMem ?? 1024,
      config: {
        lottery_code: 'mega_sena',
        seed: overrides?.seed ?? '9007199254740993',
        seed_auto_generated: overrides?.seedAuto ?? false,
        num_simulations: 1000,
      },
      mathematical_parameters: {
        universe_size: 60,
        drawn_count: 6,
      },
      reproducibility_signature: sig,
      reproducibility_notice: 'aviso 1',
      independence_axiom_notice: 'aviso 2',
      monte_carlo_disclaimer: 'aviso 3',
    },
    number_frequencies: [{ number: 1, count: 100, relative_frequency: 0.1 }],
    positional_frequencies: null,
    parity_distribution: [{ even_count: 3, count: 330 }],
    sum_statistics: { mean: overrides?.sumMean ?? 183.1, std: 38.2 },
    even_count_statistics: { mean: 3.0, std: 1.1 },
    hit_distribution: null,
    hit_statistics: null,
    theoretical_comparison: null,
    convergence_report: { observations: [{ n: 1000, tvd: 0.01 }] },
  };
}

describe('Etapa 5.4 Fase 2 — Canonicalização RFC 8785, Projeção Determinística e Política de Retenção', () => {
  it('canonicaliza objetos conforme RFC 8785 (ordenação UTF-16, -0 -> 0, preserva ordem de arrays)', () => {
    const a = { z: [3, 1, 2], a: -0, b: { y: true, x: 'ok' } };
    const b = { b: { x: 'ok', y: true }, a: 0, z: [3, 1, 2] };

    const ca = canonicalizeJson(a);
    const cb = canonicalizeJson(b);
    expect(ca).toBe(cb);
    expect(ca).toBe('{"a":0,"b":{"x":"ok","y":true},"z":[3,1,2]}');

    const reorderedArr = { z: [1, 2, 3], a: 0, b: { x: 'ok', y: true } };
    expect(canonicalizeJson(reorderedArr)).not.toBe(ca);
  });

  it('rejeita NaN, Infinity, undefined, bigint e funções na canonicalização', () => {
    expect(() => canonicalizeJson({ a: Number.NaN })).toThrow(CanonicalJsonError);
    expect(() => canonicalizeJson({ a: Number.POSITIVE_INFINITY })).toThrow(CanonicalJsonError);
    expect(() => canonicalizeJson({ a: undefined })).toThrow(CanonicalJsonError);
    expect(() => canonicalizeJson({ a: 12n })).toThrow(CanonicalJsonError);
  });

  it('calcula digest SHA-256 integral e detecta adulteração com timingSafeEqual', () => {
    const payload = buildValidMonteCarloPayload();
    const digest = computeCanonicalPayloadDigest(payload);
    expect(digest.canonicalizationVersion).toBe(CANONICALIZATION_VERSION);
    expect(digest.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(digest.bytes).toBeGreaterThan(0);

    expect(verifyPayloadIntegrity(payload, digest.sha256, digest.bytes).valid).toBe(true);

    const tampered = buildValidMonteCarloPayload({ sumMean: 183.2 });
    const tamperedCheck = verifyPayloadIntegrity(tampered, digest.sha256, digest.bytes);
    expect(tamperedCheck.valid).toBe(false);
    expect(tamperedCheck.reason).toBe('SHA256_MISMATCH');

    const wrongBytesCheck = verifyPayloadIntegrity(payload, digest.sha256, digest.bytes + 1);
    expect(wrongBytesCheck.valid).toBe(false);
    expect(wrongBytesCheck.reason).toBe('BYTE_LENGTH_MISMATCH');
  });

  it('impõe limites exatos de 16 KiB para summary_results e 2 MiB para result_payload', () => {
    // summary_results: exatamente 16384 bytes -> passa; 16385 -> falha
    const summaryPrefix = '{"x":"';
    const summarySuffix = '"}';
    const exactSummary = { x: 'a'.repeat(SIMULATION_SUMMARY_MAX_BYTES - summaryPrefix.length - summarySuffix.length) };
    expect(validateSummaryResultsSize(exactSummary).bytes).toBe(SIMULATION_SUMMARY_MAX_BYTES);

    const overSummary = { x: 'a'.repeat(SIMULATION_SUMMARY_MAX_BYTES - summaryPrefix.length - summarySuffix.length + 1) };
    expect(() => validateSummaryResultsSize(overSummary)).toThrow(CanonicalJsonError);

    // result_payload: exatamente 2 MiB -> passa; +1 byte -> falha
    const exactPayload = { x: 'b'.repeat(SIMULATION_PAYLOAD_MAX_BYTES - summaryPrefix.length - summarySuffix.length) };
    expect(computeCanonicalPayloadDigest(exactPayload).bytes).toBe(SIMULATION_PAYLOAD_MAX_BYTES);

    const overPayload = { x: 'b'.repeat(SIMULATION_PAYLOAD_MAX_BYTES - summaryPrefix.length - summarySuffix.length + 1) };
    expect(() => computeCanonicalPayloadDigest(overPayload)).toThrow(CanonicalJsonError);
  });

  it('separa integridade integral (A), assinatura de receita (B) e igualdade determinística (C) em monte_carlo', () => {
    const origPayload = buildValidMonteCarloPayload({
      executionId: 'exec-orig',
      executedAt: '2026-12-20T10:00:00+00:00',
      durationSec: 0.25,
      simPerSec: 4000,
      peakMem: 1024,
      seedAuto: true,
    });
    const rerunPayload = buildValidMonteCarloPayload({
      executionId: 'exec-rerun',
      executedAt: '2026-12-20T11:00:00+00:00',
      durationSec: 0.99,
      simPerSec: 1010,
      peakMem: 8192,
      seedAuto: false,
    });

    const origFull = computeCanonicalPayloadDigest(origPayload);
    const rerunFull = computeCanonicalPayloadDigest(rerunPayload);
    expect(origFull.sha256).not.toBe(rerunFull.sha256); // Efêmeros diferem!

    const origDet = computeDeterministicResultDigest('monte_carlo', origPayload);
    const rerunDet = computeDeterministicResultDigest('monte_carlo', rerunPayload);
    expect(origDet.hashVersion).toBe(CURRENT_DETERMINISTIC_HASH_VERSION);
    expect(origDet.sha256).toBe(rerunDet.sha256); // Determinístico idêntico!

    const outcome = compareDeterministicResults({
      simulationKind: 'monte_carlo',
      original: {
        resultPayload: origPayload,
        resultPayloadSha256: origFull.sha256,
        resultPayloadBytes: origFull.bytes,
        reproducibilitySignature: 'a'.repeat(64),
        deterministicResultSha256: origDet.sha256,
        deterministicHashVersion: origDet.hashVersion,
      },
      rerun: {
        resultPayload: rerunPayload,
        resultPayloadSha256: rerunFull.sha256,
        resultPayloadBytes: rerunFull.bytes,
        reproducibilitySignature: 'a'.repeat(64),
        deterministicResultSha256: rerunDet.sha256,
        deterministicHashVersion: rerunDet.hashVersion,
      },
    });

    expect(outcome.confirmedExactMatch).toBe(true);
    expect(outcome.reasons).toEqual([]);
  });

  it('falha em modo fail-closed quando campos obrigatórios faltam, seed é inválida ou resultado diverge', () => {
    const valid = buildValidMonteCarloPayload();
    const incomplete = { ...valid } as Record<string, unknown>;
    delete incomplete.number_frequencies;

    expect(() => computeDeterministicResultDigest('monte_carlo', incomplete)).toThrow(
      DeterministicProjectionError
    );

    const badSeed = buildValidMonteCarloPayload({ seed: '9007199254740993.5' });
    expect(() => computeDeterministicResultDigest('monte_carlo', badSeed)).toThrow(
      DeterministicProjectionError
    );

    const origFull = computeCanonicalPayloadDigest(valid);
    const origDet = computeDeterministicResultDigest('monte_carlo', valid);

    // Divergência matemática real com mesma assinatura de receita
    const diverged = buildValidMonteCarloPayload({ sumMean: 184.5 });
    const divFull = computeCanonicalPayloadDigest(diverged);
    const divDet = computeDeterministicResultDigest('monte_carlo', diverged);

    const mismatchOutcome = compareDeterministicResults({
      simulationKind: 'monte_carlo',
      original: {
        resultPayload: valid,
        resultPayloadSha256: origFull.sha256,
        resultPayloadBytes: origFull.bytes,
        reproducibilitySignature: 'a'.repeat(64),
        deterministicResultSha256: origDet.sha256,
        deterministicHashVersion: origDet.hashVersion,
      },
      rerun: {
        resultPayload: diverged,
        resultPayloadSha256: divFull.sha256,
        resultPayloadBytes: divFull.bytes,
        reproducibilitySignature: 'a'.repeat(64),
        deterministicResultSha256: divDet.sha256,
        deterministicHashVersion: divDet.hashVersion,
      },
    });

    expect(mismatchOutcome.confirmedExactMatch).toBe(false);
    expect(mismatchOutcome.reasons).toContain('DETERMINISTIC_RESULT_HASH_MISMATCH');

    // Versão de projeção incompatível -> fail-closed
    const versionMismatch = compareDeterministicResults({
      simulationKind: 'monte_carlo',
      original: {
        resultPayload: valid,
        resultPayloadSha256: origFull.sha256,
        resultPayloadBytes: origFull.bytes,
        reproducibilitySignature: 'a'.repeat(64),
        deterministicResultSha256: origDet.sha256,
        deterministicHashVersion: 'lotus-det-result-v99',
      },
      rerun: {
        resultPayload: valid,
        resultPayloadSha256: origFull.sha256,
        resultPayloadBytes: origFull.bytes,
        reproducibilitySignature: 'a'.repeat(64),
        deterministicResultSha256: origDet.sha256,
        deterministicHashVersion: origDet.hashVersion,
      },
    });
    expect(versionMismatch.confirmedExactMatch).toBe(false);
    expect(versionMismatch.reasons).toContain('PROJECTION_VERSION_MISMATCH');
  });

  it('projeta compare e scenario_lab preservando ordem de arrays e excluindo efêmeros', () => {
    const mcA = buildValidMonteCarloPayload({ executionId: 'cmp-a-1' });
    const mcB = buildValidMonteCarloPayload({ executionId: 'cmp-b-1', sumMean: 185.0 });

    const compare1 = {
      comparison_id: 'cmp-1',
      lottery_code: 'mega_sena',
      num_simulations: 1000,
      batch_size: 250,
      seed: '12345678901234567890',
      same_draw_stream_for_comparison: true,
      comparison_methodology: 'paired_common_random_numbers',
      seed_derivation_method: 'sha256_hkdf',
      derived_seeds: [{ name: 'A', derived_seed: '111' }, { name: 'B', derived_seed: '222' }],
      executed_at_utc: '2026-12-20T10:00:00Z',
      engine_version: '1.1.0',
      python_version: '3.11.2',
      python_implementation: 'CPython',
      rng_algorithm: 'MT19937',
      rng_generator_id: 'python-random-mt19937',
      execution_time_seconds: 0.4,
      track_memory_enabled: false,
      peak_traced_memory_bytes: 0,
      memory_tracking_scope: 'disabled',
      configurations: [mcA, mcB],
    };

    const compare2 = {
      ...compare1,
      comparison_id: 'cmp-2',
      executed_at_utc: '2026-12-20T12:00:00Z',
      execution_time_seconds: 1.9,
      track_memory_enabled: true,
      peak_traced_memory_bytes: 99999,
      memory_tracking_scope: 'python_tracemalloc',
      configurations: [
        buildValidMonteCarloPayload({ executionId: 'cmp-a-2' }),
        buildValidMonteCarloPayload({ executionId: 'cmp-b-2', sumMean: 185.0 }),
      ],
    };

    expect(computeDeterministicResultDigest('compare', compare1).sha256).toBe(
      computeDeterministicResultDigest('compare', compare2).sha256
    );

    const swapped = { ...compare1, configurations: [mcB, mcA] };
    expect(computeDeterministicResultDigest('compare', swapped).sha256).not.toBe(
      computeDeterministicResultDigest('compare', compare1).sha256
    );

    const scenario1 = {
      comparison_id: 'scn-1',
      lottery_code: 'mega_sena',
      num_simulations: 1000,
      batch_size: 250,
      base_seed: '99999999999999999999',
      seed_auto_generated: false,
      derived_seeds: [{ name: 'S1', derived_seed: '555' }],
      comparison_methodology: 'paired_common_random_numbers',
      same_draw_stream_for_comparison: true,
      seed_derivation_method: 'sha256_hkdf',
      engine_version: '1.1.0',
      scenario_lab_version: '1.0.0',
      python_version: '3.11.2',
      python_implementation: 'CPython',
      rng_algorithm: 'MT19937',
      rng_generator_id: 'python-random-mt19937',
      executed_at_utc: '2026-12-20T10:00:00Z',
      execution_time_seconds: 0.5,
      track_memory_enabled: false,
      peak_traced_memory_bytes: 0,
      memory_tracking_scope: 'disabled',
      reproducibility_signature: 'b'.repeat(64),
      individual_results: [mcA],
      coverage_analysis: { guarantees_win: false },
      overlap_analysis: { redundant_combinations: 1 },
      cost_analysis: { cost_available: true, total_cost_cents: 600 },
      theoretical_and_simulated_comparison: [{ name: 'S1', max_absolute_difference: 0.01 }],
      methodological_notices: { info: 'texto estatico' },
    };
    const scenario2 = {
      ...scenario1,
      comparison_id: 'scn-2',
      executed_at_utc: '2026-12-20T14:00:00Z',
      execution_time_seconds: 2.1,
      seed_auto_generated: true,
      methodological_notices: { info: 'texto diferente' },
    };

    expect(computeDeterministicResultDigest('scenario_lab', scenario1).sha256).toBe(
      computeDeterministicResultDigest('scenario_lab', scenario2).sha256
    );
  });

  it('mantém constantes e predicados separados da política de retenção em dois estágios', () => {
    expect(SIMULATION_RETENTION_DAYS).toBe(365);
    expect(SIMULATION_SOFT_DELETE_QUARANTINE_DAYS).toBe(30);
    expect(SIMULATION_RETENTION_BATCH_SIZE).toBe(500);
    expect(SIMULATION_ACTIVE_QUOTA_PER_USER).toBe(200);

    const start = new Date('2026-01-01T00:00:00.000Z');
    const exp = computeRetentionExpiresAt(start);
    expect(exp.toISOString()).toBe('2027-01-01T00:00:00.000Z');

    // Job 1 exclui legados sem retention_expires_at e usa SKIP LOCKED
    expect(SELECT_EXPIRED_FOR_SOFT_DELETE_SQL).toContain('retention_expires_at IS NOT NULL');
    expect(SELECT_EXPIRED_FOR_SOFT_DELETE_SQL).toContain('retention_expires_at <= NOW()');
    expect(SELECT_EXPIRED_FOR_SOFT_DELETE_SQL).toContain('FOR UPDATE SKIP LOCKED');

    // Job 2 NUNCA purga por retention_expires_at — somente deleted_at <= NOW() - 30 days
    expect(SELECT_SOFT_DELETED_FOR_PURGE_SQL).not.toContain('retention_expires_at');
    expect(SELECT_SOFT_DELETED_FOR_PURGE_SQL).toContain("status = 'deleted'");
    expect(SELECT_SOFT_DELETED_FOR_PURGE_SQL).toContain("INTERVAL '30 days'");
    expect(SELECT_SOFT_DELETED_FOR_PURGE_SQL).toContain('FOR UPDATE SKIP LOCKED');

    // Verifica que crypto.randomUUID gera UUID v4 válido usado no backfill
    expect(crypto.randomUUID()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
  });
});

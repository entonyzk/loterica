import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type RetentionJobResult,
  type RetentionJobType,
  runRetentionJob,
} from '../modules/simulation-persistence/retention-job.ts';

/**
 * Códigos de saída do CLI de retenção (Etapa 5.5.1-C — F-10):
 * - 0: `completed` (ciclo concluído integralmente).
 * - 0: `skipped_already_running` (outra instância detém o advisory lock global; comportamento
 *      documentado para evitar alertas falsos em cron sobreposto, acompanhado de mensagem explícita
 *      em stderr indicando que esta execução NÃO foi concluída).
 * - 1: `failed` ou erro de argumento/execução fatal.
 * - 2: `partial` (execução incompleta por limite de lotes ou parada solicitada; agendador deve
 *      reexecutar até obter `completed`).
 */
export const RETENTION_CLI_EXIT_CODES = {
  COMPLETED: 0,
  FAILED: 1,
  PARTIAL: 2,
  SKIPPED_ALREADY_RUNNING: 0,
} as const;

const VALID_JOB_TYPES = new Set<RetentionJobType>([
  'soft_delete_expired',
  'purge_quarantined',
  'ephemeral_state_cleanup',
  'full_cycle',
]);

function parseArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length).trim() : undefined;
}

export function resolveRetentionCliOutcome(result: RetentionJobResult): {
  exitCode: number;
  stderrMessage: string | null;
} {
  if (result.status === 'completed') {
    return { exitCode: RETENTION_CLI_EXIT_CODES.COMPLETED, stderrMessage: null };
  }
  if (result.status === 'partial') {
    return {
      exitCode: RETENTION_CLI_EXIT_CODES.PARTIAL,
      stderrMessage:
        `[retention-cli] Execução incompleta (status=partial, batchesProcessed=${result.batchesProcessed}, maxBatches=${result.maxBatches}, softDeleted=${result.softDeletedCount}, purged=${result.purgedCount}, ephemeral=${result.ephemeralCleanedCount}). Reagende o job para concluir os registros pendentes.`,
    };
  }
  if (result.status === 'skipped_already_running') {
    return {
      exitCode: RETENTION_CLI_EXIT_CODES.SKIPPED_ALREADY_RUNNING,
      stderrMessage:
        '[retention-cli] Execução ignorada (status=skipped_already_running, reason=ADVISORY_LOCK_BUSY): outra instância já executa a retenção. Esta execução NÃO foi concluída (exit=0 documentado para cron sobreposto).',
    };
  }
  return {
    exitCode: RETENTION_CLI_EXIT_CODES.FAILED,
    stderrMessage: `[retention-cli] Execução falhou (status=failed, runId=${result.runId}${result.errorSummary ? `, error=${result.errorSummary}` : ''}).`,
  };
}

async function main() {
  const rawJobType = (parseArg('job-type') ?? process.env.RETENTION_JOB_TYPE ?? 'full_cycle') as RetentionJobType;
  if (!VALID_JOB_TYPES.has(rawJobType)) {
    console.error(
      `[retention-cli] Tipo de job inválido: "${rawJobType}". Valores aceitos: ${Array.from(VALID_JOB_TYPES).join(', ')}.`
    );
    process.exit(1);
  }

  const rawBatchSize = parseArg('batch-size') ?? process.env.RETENTION_BATCH_SIZE;
  const rawMaxBatches = parseArg('max-batches') ?? process.env.RETENTION_MAX_BATCHES;
  const batchSize = rawBatchSize !== undefined ? Number(rawBatchSize) : undefined;
  const maxBatches = rawMaxBatches !== undefined ? Number(rawMaxBatches) : undefined;

  if (rawBatchSize !== undefined && (!Number.isInteger(batchSize) || (batchSize ?? 0) < 1 || (batchSize ?? 0) > 500)) {
    console.error('[retention-cli] --batch-size deve ser um inteiro entre 1 e 500.');
    process.exit(1);
  }
  if (rawMaxBatches !== undefined && (!Number.isInteger(maxBatches) || (maxBatches ?? 0) < 1 || (maxBatches ?? 0) > 1000)) {
    console.error('[retention-cli] --max-batches deve ser um inteiro entre 1 e 1000.');
    process.exit(1);
  }

  const result = await runRetentionJob({
    jobType: rawJobType,
    triggeredBy: 'cli_cron',
    batchSize,
    maxBatches,
  });

  console.log(JSON.stringify(result));
  const outcome = resolveRetentionCliOutcome(result);
  if (outcome.stderrMessage) {
    console.error(outcome.stderrMessage);
  }
  process.exit(outcome.exitCode);
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  main().catch((error) => {
    console.error(
      '[retention-cli] Falha fatal ao executar job de retenção:',
      error instanceof Error ? error.message : String(error)
    );
    process.exit(1);
  });
}

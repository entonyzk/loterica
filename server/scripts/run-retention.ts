import 'dotenv/config';
import {
  type RetentionJobType,
  runRetentionJob,
} from '../modules/simulation-persistence/retention-job.ts';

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

  if (result.status === 'skipped_already_running') {
    console.log(JSON.stringify(result));
    process.exit(0);
  }

  console.log(JSON.stringify(result));
  if (result.status === 'failed') {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((error) => {
  console.error(
    '[retention-cli] Falha fatal ao executar job de retenção:',
    error instanceof Error ? error.message : String(error)
  );
  process.exit(1);
});

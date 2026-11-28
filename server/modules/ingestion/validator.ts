import { createHash } from 'node:crypto';
import type { ModalityRuleVersionRecord } from '../math-bridge/modality-validator.ts';
import {
  hasCompleteRuleParameters,
  selectActiveVerifiedRuleVersion,
} from '../../../src/modules/probabilities/rule-validity.ts';
import type { NormalizedContestInput, NormalizedPrizeTierInput } from './providers/types.ts';

export const ELIGIBLE_STATISTICS_VALIDATION_STATUSES = [
  'valid',
  'warning',
  'rectified',
] as const;

export type EligibleStatisticsValidationStatus =
  (typeof ELIGIBLE_STATISTICS_VALIDATION_STATUSES)[number];

export function isEligibleStatisticsValidationStatus(
  status: string | null | undefined
): status is EligibleStatisticsValidationStatus {
  return (
    status === 'valid' ||
    status === 'warning' ||
    status === 'rectified'
  );
}

export interface ContestValidationResult {
  valid: boolean;
  validationStatus: 'valid' | 'warning' | 'rejected';
  ruleVersion: ModalityRuleVersionRecord | null;
  sortedNumbers: number[];
  canonicalHash: string;
  errors: Array<{
    issueType:
      | 'invalid_numbers'
      | 'invalid_date'
      | 'rule_mismatch'
      | 'incomplete_prize_tiers';
    message: string;
  }>;
  warnings: Array<{
    issueType: 'incomplete_prize_tiers' | 'rule_mismatch';
    message: string;
  }>;
}

export function computeContestContentHash(params: {
  lotteryCode: string;
  contestNumber: number;
  drawDate: Date | null;
  numbers: number[];
  isPositional?: boolean;
  prizeTiers: NormalizedPrizeTierInput[];
}): string {
  const canonicalNumbers = params.isPositional
    ? params.numbers
    : [...params.numbers].sort((a, b) => a - b);
  const canonicalTiers = [...params.prizeTiers]
    .sort((a, b) => a.tierOrder - b.tierOrder)
    .map((t) => ({
      order: t.tierOrder,
      name: t.tierName.trim(),
      winners: t.winnersCount,
      cents: t.prizeAmountCents,
    }));

  const payload = JSON.stringify({
    lotteryCode: params.lotteryCode,
    contestNumber: params.contestNumber,
    drawDate: params.drawDate ? params.drawDate.toISOString().slice(0, 10) : null,
    numbers: canonicalNumbers,
    prizeTiers: canonicalTiers,
  });
  return createHash('sha256').update(payload).digest('hex');
}

export function detectContestNumberGaps(contestNumbers: number[]): Array<{
  fromMissing: number;
  toMissing: number;
  missingCount: number;
}> {
  if (contestNumbers.length === 0) return [];
  const uniqueSorted = [...new Set(contestNumbers)].sort((a, b) => a - b);
  const gaps: Array<{ fromMissing: number; toMissing: number; missingCount: number }> = [];

  for (let i = 1; i < uniqueSorted.length; i++) {
    const prev = uniqueSorted[i - 1];
    const curr = uniqueSorted[i];
    if (curr - prev > 1) {
      gaps.push({
        fromMissing: prev + 1,
        toMissing: curr - 1,
        missingCount: curr - prev - 1,
      });
    }
  }
  return gaps;
}

export function validateNormalizedContestAgainstRules(params: {
  lotteryCode: string;
  lotteryStatus: string;
  ruleVersions: ModalityRuleVersionRecord[];
  contest: NormalizedContestInput;
  allowHistoricalWithoutRuleFallback?: boolean;
}): ContestValidationResult {
  const { lotteryCode, lotteryStatus, ruleVersions, contest } = params;
  const errors: ContestValidationResult['errors'] = [];
  const warnings: ContestValidationResult['warnings'] = [];

  if (lotteryStatus === 'awaiting_rules') {
    errors.push({
      issueType: 'rule_mismatch',
      message: `Modalidade "${lotteryCode}" encontra-se como awaiting_rules; regras oficiais verificadas são obrigatórias antes da ingestão histórica.`,
    });
  }

  if (!Number.isInteger(contest.contestNumber) || contest.contestNumber < 1) {
    errors.push({
      issueType: 'invalid_numbers',
      message: `Número do concurso inválido: ${String(contest.contestNumber)}.`,
    });
  }

  // Validação da data de sorteio
  const nowLimit = Date.now() + 36 * 60 * 60 * 1000;
  const minEpoch = Date.UTC(1960, 0, 1);
  if (!contest.drawDate || Number.isNaN(contest.drawDate.getTime())) {
    errors.push({
      issueType: 'invalid_date',
      message: `Concurso #${contest.contestNumber}: data de sorteio ausente ou inválida (${contest.drawDateRaw ?? 'vazia'}).`,
    });
  } else if (contest.drawDate.getTime() < minEpoch || contest.drawDate.getTime() > nowLimit) {
    errors.push({
      issueType: 'invalid_date',
      message: `Concurso #${contest.contestNumber}: data de sorteio fora da faixa histórica admissível (${contest.drawDate.toISOString()}).`,
    });
  }

  // Resolução estrita da versão de regras vigente na data do sorteio
  let resolvedRule: ModalityRuleVersionRecord | null = null;
  if (contest.drawDate && !Number.isNaN(contest.drawDate.getTime())) {
    resolvedRule = selectActiveVerifiedRuleVersion(ruleVersions, contest.drawDate);
  }

  if (!resolvedRule) {
    const hasVerified = ruleVersions.some((r) => r.isVerified && hasCompleteRuleParameters(r));
    if (hasVerified && contest.drawDate) {
      errors.push({
        issueType: 'rule_mismatch',
        message:
          `Concurso #${contest.contestNumber} (${contest.drawDate.toISOString().slice(0, 10)}): ` +
          `nenhuma versão de regra oficialmente verificada estava vigente nesta data. Regras futuras ou atuais não são aplicadas retroativamente sem cobertura temporal.`,
      });
    } else if (!hasVerified) {
      errors.push({
        issueType: 'rule_mismatch',
        message: `Modalidade "${lotteryCode}" não possui versão de regra oficialmente verificada.`,
      });
    }
  }

  const isPositional = Boolean(contest.isPositional);
  const rawNums = contest.numbers;
  const sortedNumbers = isPositional ? [...rawNums] : [...rawNums].sort((a, b) => a - b);

  if (resolvedRule) {
    const uMin = resolvedRule.numberUniverseMin!;
    const uMax = resolvedRule.numberUniverseMax!;
    const expectedCount = resolvedRule.drawnNumbersCount!;

    if (rawNums.length !== expectedCount) {
      errors.push({
        issueType: 'invalid_numbers',
        message: `Concurso #${contest.contestNumber}: quantidade de dezenas sorteadas (${rawNums.length}) diverge da regra v${resolvedRule.versionNumber} (${expectedCount}).`,
      });
    }

    for (const num of rawNums) {
      if (!Number.isInteger(num) || num < uMin || num > uMax) {
        errors.push({
          issueType: 'invalid_numbers',
          message: `Concurso #${contest.contestNumber}: dezena ${num} fora do universo oficial [${uMin}..${uMax}].`,
        });
      }
    }

    if (!isPositional && new Set(rawNums).size !== rawNums.length) {
      errors.push({
        issueType: 'invalid_numbers',
        message: `Concurso #${contest.contestNumber}: contém dezenas repetidas (${rawNums.join(', ')}).`,
      });
    }

    // Validação das faixas de premiação informadas
    for (const tier of contest.prizeTiers) {
      if (!tier.tierName || tier.tierName.trim().length === 0) {
        errors.push({
          issueType: 'incomplete_prize_tiers',
          message: `Concurso #${contest.contestNumber}: faixa de premiação com nome vazio.`,
        });
      }
      if (!Number.isInteger(tier.tierOrder) || tier.tierOrder < 1) {
        errors.push({
          issueType: 'incomplete_prize_tiers',
          message: `Concurso #${contest.contestNumber}: ordem da faixa inválida (${tier.tierOrder}).`,
        });
      }
      if (!Number.isInteger(tier.winnersCount) || tier.winnersCount < 0) {
        errors.push({
          issueType: 'incomplete_prize_tiers',
          message: `Concurso #${contest.contestNumber}: quantidade de ganhadores negativa na faixa "${tier.tierName}".`,
        });
      }
      if (!Number.isInteger(tier.prizeAmountCents) || tier.prizeAmountCents < 0) {
        errors.push({
          issueType: 'incomplete_prize_tiers',
          message: `Concurso #${contest.contestNumber}: valor de premiação negativo na faixa "${tier.tierName}".`,
        });
      }
    }

    if (contest.prizeTiers.length === 0) {
      warnings.push({
        issueType: 'incomplete_prize_tiers',
        message: `Concurso #${contest.contestNumber}: arquivo/fonte não trouxe detalhamento das faixas de premiação; dezenas e data válidas.`,
      });
    }
  }

  const canonicalHash = computeContestContentHash({
    lotteryCode,
    contestNumber: contest.contestNumber,
    drawDate: contest.drawDate,
    numbers: rawNums,
    isPositional,
    prizeTiers: contest.prizeTiers,
  });

  if (errors.length > 0) {
    return {
      valid: false,
      validationStatus: 'rejected',
      ruleVersion: resolvedRule,
      sortedNumbers,
      canonicalHash,
      errors,
      warnings,
    };
  }

  return {
    valid: true,
    validationStatus: warnings.length > 0 ? 'warning' : 'valid',
    ruleVersion: resolvedRule,
    sortedNumbers,
    canonicalHash,
    errors: [],
    warnings,
  };
}

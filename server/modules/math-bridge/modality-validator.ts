import { and, asc, desc, eq } from 'drizzle-orm';
import { db } from '../../../src/db/index.ts';
import {
  contests,
  lotteryRuleVersions,
  lotteryTariffVersions,
  lotteryTypes,
} from '../../../src/db/schema.ts';
import {
  classifyRuleTemporalStatus,
  hasCompleteRuleParameters,
  selectActiveTariffVersion,
  selectActiveVerifiedRuleVersion,
} from '../../../src/modules/probabilities/rule-validity.ts';

import type {
  LotteryMathModelType,
  PrizeTierConfigItem,
} from '../../../src/modules/probabilities/specialized.ts';

export interface ModalityRecord {
  id: number;
  code: string;
  name: string;
  status: string;
}

export interface ModalityRuleVersionRecord {
  id: number;
  lotteryTypeId: number;
  versionNumber: number;
  minNumbersToChoose: number | null;
  maxNumbersToChoose: number | null;
  numberUniverseMin: number | null;
  numberUniverseMax: number | null;
  drawnNumbersCount: number | null;
  mathModelType?: string | null;
  prizeTiersConfig?: unknown;
  contestStructure?: unknown;
  specialRules?: unknown;
  officialSource: string;
  isVerified: boolean;
  isLocked: boolean;
  validFrom: Date;
  validTo: Date | null;
}

export interface ModalityTariffVersionRecord {
  id: number;
  lotteryTypeId: number;
  versionNumber: number;
  simpleBetPriceCents: number | null;
  currency: string;
  validFrom: Date;
  validTo: Date | null;
  officialSource: string;
  sourceUrl?: string | null;
  isVerified: boolean;
  notes?: string | null;
}

export interface ContestReferenceRecord {
  id: number;
  lotteryTypeId: number;
  ruleVersionId: number | null;
  contestNumber: number;
  drawDate: Date | null;
  status: string;
}

export interface ModalityRuleRepository {
  findLotteryById(id: number): Promise<ModalityRecord | null>;
  findLotteryByCode(code: string): Promise<ModalityRecord | null>;
  findRuleVersionsByLotteryId(lotteryTypeId: number): Promise<ModalityRuleVersionRecord[]>;
  findTariffVersionsByLotteryId?(lotteryTypeId: number): Promise<ModalityTariffVersionRecord[]>;
  findContestById?(id: number): Promise<ContestReferenceRecord | null>;
  findContestByLotteryAndNumber?(
    lotteryTypeId: number,
    contestNumber: number
  ): Promise<ContestReferenceRecord | null>;
}

export const postgresModalityRuleRepository: ModalityRuleRepository = {
  async findLotteryById(id: number) {
    const rows = await db
      .select({
        id: lotteryTypes.id,
        code: lotteryTypes.code,
        name: lotteryTypes.name,
        status: lotteryTypes.status,
      })
      .from(lotteryTypes)
      .where(eq(lotteryTypes.id, id))
      .limit(1);
    return rows[0] ?? null;
  },

  async findLotteryByCode(code: string) {
    const rows = await db
      .select({
        id: lotteryTypes.id,
        code: lotteryTypes.code,
        name: lotteryTypes.name,
        status: lotteryTypes.status,
      })
      .from(lotteryTypes)
      .where(eq(lotteryTypes.code, code))
      .limit(1);
    return rows[0] ?? null;
  },

  async findRuleVersionsByLotteryId(lotteryTypeId: number) {
    return db
      .select({
        id: lotteryRuleVersions.id,
        lotteryTypeId: lotteryRuleVersions.lotteryTypeId,
        versionNumber: lotteryRuleVersions.versionNumber,
        minNumbersToChoose: lotteryRuleVersions.minNumbersToChoose,
        maxNumbersToChoose: lotteryRuleVersions.maxNumbersToChoose,
        numberUniverseMin: lotteryRuleVersions.numberUniverseMin,
        numberUniverseMax: lotteryRuleVersions.numberUniverseMax,
        drawnNumbersCount: lotteryRuleVersions.drawnNumbersCount,
        mathModelType: lotteryRuleVersions.mathModelType,
        prizeTiersConfig: lotteryRuleVersions.prizeTiersConfig,
        contestStructure: lotteryRuleVersions.contestStructure,
        specialRules: lotteryRuleVersions.specialRules,
        officialSource: lotteryRuleVersions.officialSource,
        isVerified: lotteryRuleVersions.isVerified,
        isLocked: lotteryRuleVersions.isLocked,
        validFrom: lotteryRuleVersions.validFrom,
        validTo: lotteryRuleVersions.validTo,
      })
      .from(lotteryRuleVersions)
      .where(eq(lotteryRuleVersions.lotteryTypeId, lotteryTypeId))
      .orderBy(desc(lotteryRuleVersions.versionNumber), asc(lotteryRuleVersions.id));
  },

  async findTariffVersionsByLotteryId(lotteryTypeId: number) {
    return db
      .select({
        id: lotteryTariffVersions.id,
        lotteryTypeId: lotteryTariffVersions.lotteryTypeId,
        versionNumber: lotteryTariffVersions.versionNumber,
        simpleBetPriceCents: lotteryTariffVersions.simpleBetPriceCents,
        currency: lotteryTariffVersions.currency,
        validFrom: lotteryTariffVersions.validFrom,
        validTo: lotteryTariffVersions.validTo,
        officialSource: lotteryTariffVersions.officialSource,
        sourceUrl: lotteryTariffVersions.sourceUrl,
        isVerified: lotteryTariffVersions.isVerified,
        notes: lotteryTariffVersions.notes,
      })
      .from(lotteryTariffVersions)
      .where(eq(lotteryTariffVersions.lotteryTypeId, lotteryTypeId))
      .orderBy(desc(lotteryTariffVersions.versionNumber), asc(lotteryTariffVersions.id));
  },

  async findContestById(id: number) {
    const rows = await db
      .select({
        id: contests.id,
        lotteryTypeId: contests.lotteryTypeId,
        ruleVersionId: contests.ruleVersionId,
        contestNumber: contests.contestNumber,
        drawDate: contests.drawDate,
        status: contests.status,
      })
      .from(contests)
      .where(eq(contests.id, id))
      .limit(1);
    return rows[0] ?? null;
  },

  async findContestByLotteryAndNumber(lotteryTypeId: number, contestNumber: number) {
    const rows = await db
      .select({
        id: contests.id,
        lotteryTypeId: contests.lotteryTypeId,
        ruleVersionId: contests.ruleVersionId,
        contestNumber: contests.contestNumber,
        drawDate: contests.drawDate,
        status: contests.status,
      })
      .from(contests)
      .where(
        and(
          eq(contests.lotteryTypeId, lotteryTypeId),
          eq(contests.contestNumber, contestNumber)
        )
      )
      .limit(1);
    return rows[0] ?? null;
  },
};

export class ModalityValidationError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.name = 'ModalityValidationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export type ReferenceDateSource =
  | 'current_timestamp'
  | 'explicit_reference_date'
  | 'historical_contest';

export interface TheoreticalInputPayload {
  mode?: 'free' | 'modality';
  lotteryId?: number;
  lotteryCode: string;
  ruleVersionId?: number;
  contestId?: number;
  contestNumber?: number;
  referenceDate?: string;
  universeSize?: number;
  drawnCount?: number;
  chosenCount: number;
}

export interface ValidatedTheoreticalExecution {
  mode: 'free' | 'modality';
  lotteryCode: string;
  universeSize: number;
  drawnCount: number;
  chosenCount: number;
  modalityContext:
    | {
        mode: 'free';
        rulesVerified: false;
        referenceDate: string;
      }
    | {
        mode: 'modality';
        lotteryId: number;
        lotteryCode: string;
        lotteryName: string;
        ruleVersionId: number;
        ruleVersionNumber: number;
        ruleValidFrom: string;
        ruleValidTo: string | null;
        referenceDate: string;
        referenceSource: ReferenceDateSource;
        contestId: number | null;
        contestNumber: number | null;
        universeMin: number;
        universeMax: number;
        universeSize: number;
        drawnCount: number;
        minNumbersToChoose: number;
        maxNumbersToChoose: number;
        chosenCount: number;
        mathModelType: LotteryMathModelType;
        simpleBetPriceCents: number | null;
        priceUpdatedAt: string | null;
        priceSource: string | null;
        tariffVersionId: number | null;
        tariffIsVerified: boolean;
        prizeTiers: PrizeTierConfigItem[];
        officialSource: string;
        isVerified: true;
      };
}

function normalizePrizeTiers(raw: unknown): PrizeTierConfigItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, idx) => ({
      hits: Number(item.hits),
      tierName: String(item.tierName ?? `${item.hits} acertos`),
      tierOrder: Number(item.tierOrder ?? idx + 1),
      isMainPrize: Boolean(item.isMainPrize),
    }))
    .filter((t) => Number.isInteger(t.hits) && t.hits >= 0);
}

function normalizeMathModelType(raw: string | null | undefined): LotteryMathModelType {
  if (
    raw === 'multi_group_combinatorial' ||
    raw === 'positional_columns' ||
    raw === 'multi_extraction' ||
    raw === 'extra_field_combinatorial'
  ) {
    return raw;
  }
  return 'hypergeometric_single_group';
}

function parseExplicitReferenceDate(raw: string): Date {
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new ModalityValidationError(
      'INVALID_REFERENCE_DATE',
      400,
      `Data de referência inválida: "${raw}". Utilize formato ISO-8601 válido.`
    );
  }
  return parsed;
}

export async function resolveAndValidateTheoreticalInput(
  input: TheoreticalInputPayload,
  repository: ModalityRuleRepository = postgresModalityRuleRepository
): Promise<ValidatedTheoreticalExecution> {
  const hasExplicitLotteryCode = input.lotteryCode !== 'generic-reference';
  const hasModalityIdentifiers =
    input.lotteryId !== undefined ||
    input.ruleVersionId !== undefined ||
    input.contestId !== undefined ||
    input.contestNumber !== undefined ||
    hasExplicitLotteryCode;

  if (input.mode === 'free' && hasModalityIdentifiers) {
    throw new ModalityValidationError(
      'MODALITY_MODE_CONFLICT',
      400,
      'O modo Parâmetros Livres não pode ser vinculado a ID, código, concurso ou versão de regra de modalidade.'
    );
  }

  const isModalityMode = input.mode === 'modality' || hasModalityIdentifiers;

  if (!isModalityMode) {
    if (input.universeSize === undefined || input.drawnCount === undefined) {
      throw new ModalityValidationError(
        'VALIDATION_ERROR',
        400,
        'No modo Parâmetros Livres, universeSize, drawnCount e chosenCount são obrigatórios.'
      );
    }
    if (input.drawnCount > input.universeSize || input.chosenCount > input.universeSize) {
      throw new ModalityValidationError(
        'COMBINATORIAL_VALIDATION_ERROR',
        400,
        'drawnCount e chosenCount devem ser menores ou iguais a universeSize.'
      );
    }
    const freeRefDate = input.referenceDate
      ? parseExplicitReferenceDate(input.referenceDate)
      : new Date();

    return {
      mode: 'free',
      lotteryCode: 'generic-reference',
      universeSize: input.universeSize,
      drawnCount: input.drawnCount,
      chosenCount: input.chosenCount,
      modalityContext: {
        mode: 'free',
        rulesVerified: false,
        referenceDate: freeRefDate.toISOString(),
      },
    };
  }

  // Modo Por Modalidade: exige vínculo estrito com o catálogo e versão de regras verificada
  if (input.lotteryId === undefined && !hasExplicitLotteryCode) {
    throw new ModalityValidationError(
      'VALIDATION_ERROR',
      400,
      'Informe lotteryId ou lotteryCode válido da modalidade para cálculo vinculado ao catálogo.'
    );
  }

  const lottery =
    input.lotteryId !== undefined
      ? await repository.findLotteryById(input.lotteryId)
      : await repository.findLotteryByCode(input.lotteryCode);

  if (!lottery) {
    throw new ModalityValidationError(
      'LOTTERY_NOT_FOUND',
      404,
      'Modalidade não encontrada no catálogo oficial.'
    );
  }

  if (input.lotteryId !== undefined && lottery.id !== input.lotteryId) {
    throw new ModalityValidationError(
      'MODALITY_MISMATCH',
      400,
      'ID da modalidade diverge do registro no banco de dados.'
    );
  }

  if (hasExplicitLotteryCode && lottery.code !== input.lotteryCode) {
    throw new ModalityValidationError(
      'MODALITY_MISMATCH',
      400,
      `Código "${input.lotteryCode}" não corresponde à modalidade #${lottery.id} ("${lottery.code}").`
    );
  }

  // Resolução temporal (atual, data explícita ou concurso histórico)
  let effectiveReferenceDate: Date;
  let referenceSource: ReferenceDateSource;
  let targetRuleVersionId = input.ruleVersionId;
  let contestRecord: ContestReferenceRecord | null = null;

  if (input.contestId !== undefined || input.contestNumber !== undefined) {
    if (input.contestId !== undefined) {
      if (!repository.findContestById) {
        throw new ModalityValidationError(
          'CONTEST_LOOKUP_UNAVAILABLE',
          500,
          'Repositório não suporta consulta de concurso histórico por ID.'
        );
      }
      contestRecord = await repository.findContestById(input.contestId);
    } else if (input.contestNumber !== undefined) {
      if (!repository.findContestByLotteryAndNumber) {
        throw new ModalityValidationError(
          'CONTEST_LOOKUP_UNAVAILABLE',
          500,
          'Repositório não suporta consulta de concurso histórico por número.'
        );
      }
      contestRecord = await repository.findContestByLotteryAndNumber(
        lottery.id,
        input.contestNumber
      );
    }

    if (!contestRecord) {
      throw new ModalityValidationError(
        'CONTEST_NOT_FOUND',
        404,
        'Concurso histórico não encontrado para a modalidade informada.'
      );
    }

    if (contestRecord.lotteryTypeId !== lottery.id) {
      throw new ModalityValidationError(
        'CONTEST_MODALITY_MISMATCH',
        400,
        `Concurso #${contestRecord.id} não pertence à modalidade "${lottery.code}".`
      );
    }

    if (
      input.contestNumber !== undefined &&
      contestRecord.contestNumber !== input.contestNumber
    ) {
      throw new ModalityValidationError(
        'CONTEST_MISMATCH',
        400,
        `Número do concurso (${input.contestNumber}) diverge do registro #${contestRecord.id} (${contestRecord.contestNumber}).`
      );
    }

    if (contestRecord.drawDate) {
      if (input.referenceDate !== undefined) {
        const parsedExplicit = parseExplicitReferenceDate(input.referenceDate);
        if (Math.abs(parsedExplicit.getTime() - contestRecord.drawDate.getTime()) > 1000) {
          throw new ModalityValidationError(
            'REFERENCE_DATE_CONFLICT',
            400,
            'A data de referência informada diverge da data oficial do concurso histórico.'
          );
        }
      }
      effectiveReferenceDate = contestRecord.drawDate;
    } else if (input.referenceDate !== undefined) {
      effectiveReferenceDate = parseExplicitReferenceDate(input.referenceDate);
    } else {
      throw new ModalityValidationError(
        'CONTEST_MISSING_DRAW_DATE',
        422,
        `Concurso ${contestRecord.contestNumber} não possui data de sorteio registrada para validar vigência temporal.`
      );
    }

    if (contestRecord.ruleVersionId !== null) {
      if (
        targetRuleVersionId !== undefined &&
        targetRuleVersionId !== contestRecord.ruleVersionId
      ) {
        throw new ModalityValidationError(
          'RULE_VERSION_CONTEST_MISMATCH',
          400,
          `A versão de regra #${targetRuleVersionId} diverge da versão vinculada ao concurso ${contestRecord.contestNumber} (#${contestRecord.ruleVersionId}).`
        );
      }
      targetRuleVersionId = contestRecord.ruleVersionId;
    }

    referenceSource = 'historical_contest';
  } else if (input.referenceDate !== undefined) {
    effectiveReferenceDate = parseExplicitReferenceDate(input.referenceDate);
    referenceSource = 'explicit_reference_date';
  } else {
    effectiveReferenceDate = new Date();
    referenceSource = 'current_timestamp';
  }

  const ruleVersions = await repository.findRuleVersionsByLotteryId(lottery.id);

  let selectedRule: ModalityRuleVersionRecord | undefined;
  if (targetRuleVersionId !== undefined) {
    selectedRule = ruleVersions.find((r) => r.id === targetRuleVersionId);
    if (!selectedRule) {
      throw new ModalityValidationError(
        'RULE_VERSION_NOT_FOUND',
        404,
        `Versão de regra #${targetRuleVersionId} não pertence à modalidade "${lottery.code}".`
      );
    }

    if (!selectedRule.isVerified || !hasCompleteRuleParameters(selectedRule)) {
      throw new ModalityValidationError(
        'MODALITY_AWAITING_CONFIGURATION',
        409,
        `Modalidade "${lottery.name}" aguarda configuração: a versão de regras #${selectedRule.id} ainda não foi oficialmente verificada.`
      );
    }

    const temporalStatus = classifyRuleTemporalStatus(selectedRule, effectiveReferenceDate);
    if (temporalStatus === 'future') {
      throw new ModalityValidationError(
        'RULE_VERSION_FUTURE',
        409,
        `A versão de regra v${selectedRule.versionNumber} (#${selectedRule.id}) possui vigência futura a partir de ${selectedRule.validFrom.toISOString()} (referência: ${effectiveReferenceDate.toISOString()}).`
      );
    }
    if (temporalStatus === 'expired') {
      throw new ModalityValidationError(
        'RULE_VERSION_EXPIRED',
        409,
        `A versão de regra v${selectedRule.versionNumber} (#${selectedRule.id}) expirou em ${selectedRule.validTo?.toISOString()} (referência: ${effectiveReferenceDate.toISOString()}).`
      );
    }
  } else {
    selectedRule =
      selectActiveVerifiedRuleVersion(ruleVersions, effectiveReferenceDate) ?? undefined;

    if (!selectedRule) {
      const hasAnyVerified = ruleVersions.some(
        (r) => r.isVerified && hasCompleteRuleParameters(r)
      );
      if (hasAnyVerified) {
        throw new ModalityValidationError(
          'RULE_NOT_EFFECTIVE_AT_DATE',
          409,
          `Nenhuma versão de regra verificada para "${lottery.name}" está vigente na data de referência ${effectiveReferenceDate.toISOString()}. Regras futuras ou expiradas não são aplicadas.`
        );
      }
      throw new ModalityValidationError(
        'MODALITY_AWAITING_CONFIGURATION',
        409,
        `Modalidade "${lottery.name}" aguarda configuração oficial de regras verificadas (Etapa 2). Parâmetros arbitrários não são aceitos como regras oficiais.`
      );
    }
  }

  const universeMin = selectedRule.numberUniverseMin!;
  const universeMax = selectedRule.numberUniverseMax!;
  const expectedUniverseSize = universeMax - universeMin + 1;
  const expectedDrawnCount = selectedRule.drawnNumbersCount!;
  const minChoose = selectedRule.minNumbersToChoose!;
  const maxChoose = selectedRule.maxNumbersToChoose!;

  if (
    expectedUniverseSize < 1 ||
    expectedUniverseSize > 1000 ||
    expectedDrawnCount < 0 ||
    expectedDrawnCount > expectedUniverseSize ||
    minChoose < 0 ||
    maxChoose < minChoose ||
    maxChoose > expectedUniverseSize
  ) {
    throw new ModalityValidationError(
      'INVALID_RULE_DEFINITION',
      422,
      `A versão de regras v${selectedRule.versionNumber} da modalidade "${lottery.code}" possui definição matemática inconsistente.`
    );
  }

  if (input.universeSize !== undefined && input.universeSize !== expectedUniverseSize) {
    throw new ModalityValidationError(
      'MODALITY_PARAMETER_MISMATCH',
      400,
      `Universo numérico informado (${input.universeSize}) diverge da regra verificada v${selectedRule.versionNumber} de "${lottery.name}" (${expectedUniverseSize}).`
    );
  }

  if (input.drawnCount !== undefined && input.drawnCount !== expectedDrawnCount) {
    throw new ModalityValidationError(
      'MODALITY_PARAMETER_MISMATCH',
      400,
      `Quantidade sorteada informada (${input.drawnCount}) diverge da regra verificada v${selectedRule.versionNumber} de "${lottery.name}" (${expectedDrawnCount}).`
    );
  }

  if (input.chosenCount < minChoose || input.chosenCount > maxChoose) {
    throw new ModalityValidationError(
      'MODALITY_CHOSEN_OUT_OF_RANGE',
      400,
      `Quantidade de dezenas escolhidas (${input.chosenCount}) fora dos limites oficiais [${minChoose}..${maxChoose}] da regra v${selectedRule.versionNumber} de "${lottery.name}".`
    );
  }

  // Tarifa oficial resolvida exclusivamente via lottery_tariff_versions (sem fallback em regras estruturais)
  const tariffVersions = repository.findTariffVersionsByLotteryId
    ? await repository.findTariffVersionsByLotteryId(lottery.id)
    : [];
  const activeTariff =
    tariffVersions.length > 0
      ? selectActiveTariffVersion(tariffVersions, effectiveReferenceDate)
      : null;

  const tariffIsVerified = Boolean(
    activeTariff && activeTariff.isVerified && activeTariff.simpleBetPriceCents !== null
  );
  const resolvedPriceCents = tariffIsVerified ? activeTariff!.simpleBetPriceCents : null;
  const resolvedPriceUpdatedAt = tariffIsVerified ? activeTariff!.validFrom.toISOString() : null;
  const resolvedPriceSource = activeTariff ? activeTariff.officialSource : null;

  return {
    mode: 'modality',
    lotteryCode: lottery.code,
    universeSize: expectedUniverseSize,
    drawnCount: expectedDrawnCount,
    chosenCount: input.chosenCount,
    modalityContext: {
      mode: 'modality',
      lotteryId: lottery.id,
      lotteryCode: lottery.code,
      lotteryName: lottery.name,
      ruleVersionId: selectedRule.id,
      ruleVersionNumber: selectedRule.versionNumber,
      ruleValidFrom: selectedRule.validFrom.toISOString(),
      ruleValidTo: selectedRule.validTo ? selectedRule.validTo.toISOString() : null,
      referenceDate: effectiveReferenceDate.toISOString(),
      referenceSource,
      contestId: contestRecord ? contestRecord.id : null,
      contestNumber: contestRecord ? contestRecord.contestNumber : null,
      universeMin,
      universeMax,
      universeSize: expectedUniverseSize,
      drawnCount: expectedDrawnCount,
      minNumbersToChoose: minChoose,
      maxNumbersToChoose: maxChoose,
      chosenCount: input.chosenCount,
      mathModelType: normalizeMathModelType(selectedRule.mathModelType),
      simpleBetPriceCents: resolvedPriceCents,
      priceUpdatedAt: resolvedPriceUpdatedAt,
      priceSource: resolvedPriceSource,
      tariffVersionId: activeTariff ? activeTariff.id : null,
      tariffIsVerified,
      prizeTiers: normalizePrizeTiers(selectedRule.prizeTiersConfig),
      officialSource: selectedRule.officialSource,
      isVerified: true,
    },
  };
}

export interface RegisteredLotterySpecMirror {
  code: string;
  mathModelType: LotteryMathModelType;
  implemented: boolean;
  universeSize: number | null;
  drawnCount: number | null;
  minNumbersToChoose: number | null;
  maxNumbersToChoose: number | null;
  officialPrizeHits: number[] | null;
}

export const REGISTERED_LOTTERY_SPECS_MIRROR: Record<string, RegisteredLotterySpecMirror> = {
  'mega-sena': {
    code: 'mega-sena',
    mathModelType: 'hypergeometric_single_group',
    implemented: true,
    universeSize: 60,
    drawnCount: 6,
    minNumbersToChoose: 6,
    maxNumbersToChoose: 20,
    officialPrizeHits: [4, 5, 6],
  },
  lotofacil: {
    code: 'lotofacil',
    mathModelType: 'hypergeometric_single_group',
    implemented: true,
    universeSize: 25,
    drawnCount: 15,
    minNumbersToChoose: 15,
    maxNumbersToChoose: 20,
    officialPrizeHits: [11, 12, 13, 14, 15],
  },
  quina: {
    code: 'quina',
    mathModelType: 'hypergeometric_single_group',
    implemented: false,
    universeSize: null,
    drawnCount: null,
    minNumbersToChoose: null,
    maxNumbersToChoose: null,
    officialPrizeHits: null,
  },
  lotomania: {
    code: 'lotomania',
    mathModelType: 'hypergeometric_single_group',
    implemented: false,
    universeSize: null,
    drawnCount: null,
    minNumbersToChoose: null,
    maxNumbersToChoose: null,
    officialPrizeHits: null,
  },
  timemania: {
    code: 'timemania',
    mathModelType: 'extra_field_combinatorial',
    implemented: false,
    universeSize: null,
    drawnCount: null,
    minNumbersToChoose: null,
    maxNumbersToChoose: null,
    officialPrizeHits: null,
  },
  'dupla-sena': {
    code: 'dupla-sena',
    mathModelType: 'multi_extraction',
    implemented: false,
    universeSize: null,
    drawnCount: null,
    minNumbersToChoose: null,
    maxNumbersToChoose: null,
    officialPrizeHits: null,
  },
  'dia-de-sorte': {
    code: 'dia-de-sorte',
    mathModelType: 'extra_field_combinatorial',
    implemented: false,
    universeSize: null,
    drawnCount: null,
    minNumbersToChoose: null,
    maxNumbersToChoose: null,
    officialPrizeHits: null,
  },
  'super-sete': {
    code: 'super-sete',
    mathModelType: 'positional_columns',
    implemented: false,
    universeSize: null,
    drawnCount: null,
    minNumbersToChoose: null,
    maxNumbersToChoose: null,
    officialPrizeHits: null,
  },
  'mais-milionaria': {
    code: 'mais-milionaria',
    mathModelType: 'extra_field_combinatorial',
    implemented: false,
    universeSize: null,
    drawnCount: null,
    minNumbersToChoose: null,
    maxNumbersToChoose: null,
    officialPrizeHits: null,
  },
};

export interface TariffRecordHttpPayload {
  lottery_code: string;
  version_number: number;
  simple_bet_price_cents: number | null;
  valid_from: string;
  valid_to: string | null;
  official_source: string;
  source_url: string | null;
  is_verified: boolean;
  notes: string;
}

export function serializeTariffVersionsForPython(
  lotteryCode: string,
  tariffs: readonly ModalityTariffVersionRecord[]
): TariffRecordHttpPayload[] {
  const normalizedCode = lotteryCode.trim().toLowerCase();
  return tariffs.map((t) => ({
    lottery_code: normalizedCode,
    version_number: t.versionNumber,
    simple_bet_price_cents: t.simpleBetPriceCents,
    valid_from: t.validFrom.toISOString(),
    valid_to: t.validTo ? t.validTo.toISOString() : null,
    official_source: t.officialSource,
    source_url: t.sourceUrl ?? null,
    is_verified: Boolean(t.isVerified),
    notes: t.notes ?? '',
  }));
}

export interface ValidatedSimulationModalityContext {
  lotteryId: number;
  lotteryCode: string;
  lotteryName: string;
  ruleVersionId: number;
  ruleVersionNumber: number;
  ruleValidFrom: string;
  ruleValidTo: string | null;
  referenceDate: string;
  universeMin: number;
  universeMax: number;
  universeSize: number;
  drawnCount: number;
  minNumbersToChoose: number;
  maxNumbersToChoose: number;
  mathModelType: LotteryMathModelType;
  prizeTiers: PrizeTierConfigItem[];
  officialSource: string;
  simpleBetPriceCents: number | null;
  tariffVersionId: number | null;
  tariffIsVerified: boolean;
  tariffRecords: TariffRecordHttpPayload[];
}

export async function validateSimulationModalityCoherence(
  lotteryCode: string,
  repository: ModalityRuleRepository = postgresModalityRuleRepository,
  referenceDate?: string
): Promise<ValidatedSimulationModalityContext> {
  const normalizedCode = lotteryCode.trim().toLowerCase();
  const mirrorSpec = REGISTERED_LOTTERY_SPECS_MIRROR[normalizedCode];
  if (!mirrorSpec) {
    throw new ModalityValidationError(
      'LOTTERY_NOT_SUPPORTED',
      404,
      `Modalidade "${lotteryCode}" não está cadastrada para simulações Monte Carlo.`
    );
  }
  if (!mirrorSpec.implemented) {
    throw new ModalityValidationError(
      'MATH_MODEL_NOT_IMPLEMENTED',
      501,
      `Modalidade "${normalizedCode}" ainda não possui modelo Monte Carlo habilitado.`
    );
  }

  const lottery = await repository.findLotteryByCode(normalizedCode);
  if (!lottery) {
    throw new ModalityValidationError(
      'LOTTERY_NOT_FOUND',
      404,
      `Modalidade "${normalizedCode}" não encontrada no catálogo PostgreSQL.`
    );
  }

  const effectiveReferenceDate = referenceDate
    ? parseExplicitReferenceDate(referenceDate)
    : new Date();

  const ruleVersions = await repository.findRuleVersionsByLotteryId(lottery.id);
  const activeRule = selectActiveVerifiedRuleVersion(ruleVersions, effectiveReferenceDate);
  if (!activeRule) {
    const hasAnyVerified = ruleVersions.some(
      (r) => r.isVerified && hasCompleteRuleParameters(r)
    );
    if (hasAnyVerified) {
      throw new ModalityValidationError(
        'RULE_NOT_EFFECTIVE_AT_DATE',
        409,
        `Nenhuma versão de regra verificada para "${lottery.name}" está vigente em ${effectiveReferenceDate.toISOString()}.`
      );
    }
    throw new ModalityValidationError(
      'MODALITY_AWAITING_CONFIGURATION',
      409,
      `Modalidade "${lottery.name}" aguarda configuração oficial verificada.`
    );
  }

  const universeMin = activeRule.numberUniverseMin!;
  const universeMax = activeRule.numberUniverseMax!;
  const universeSize = universeMax - universeMin + 1;
  const drawnCount = activeRule.drawnNumbersCount!;
  const minChoose = activeRule.minNumbersToChoose!;
  const maxChoose = activeRule.maxNumbersToChoose!;
  const mathModelType = normalizeMathModelType(activeRule.mathModelType);
  const prizeTiers = normalizePrizeTiers(activeRule.prizeTiersConfig);

  if (
    universeMin !== 1 ||
    mirrorSpec.universeSize !== universeSize ||
    mirrorSpec.drawnCount !== drawnCount ||
    mirrorSpec.mathModelType !== mathModelType ||
    (mirrorSpec.minNumbersToChoose !== null && minChoose < mirrorSpec.minNumbersToChoose) ||
    (mirrorSpec.maxNumbersToChoose !== null && maxChoose > mirrorSpec.maxNumbersToChoose) ||
    maxChoose < minChoose
  ) {
    throw new ModalityValidationError(
      'MODALITY_RULE_CONFLICT',
      409,
      `Regra vigente v${activeRule.versionNumber} de "${normalizedCode}" no PostgreSQL diverge da especificação oficial do motor matemático.`
    );
  }

  if (mirrorSpec.officialPrizeHits && prizeTiers.length > 0) {
    const dbHits = [...new Set(prizeTiers.map((t) => t.hits))].sort((a, b) => a - b);
    const specHits = [...mirrorSpec.officialPrizeHits].sort((a, b) => a - b);
    if (
      dbHits.length !== specHits.length ||
      dbHits.some((h, idx) => h !== specHits[idx])
    ) {
      throw new ModalityValidationError(
        'MODALITY_RULE_CONFLICT',
        409,
        `Faixas de premiação da regra v${activeRule.versionNumber} de "${normalizedCode}" no PostgreSQL divergem do motor matemático.`
      );
    }
  }

  const rawTariffs = repository.findTariffVersionsByLotteryId
    ? await repository.findTariffVersionsByLotteryId(lottery.id)
    : [];
  const activeTariff =
    rawTariffs.length > 0
      ? selectActiveTariffVersion(rawTariffs, effectiveReferenceDate)
      : null;
  const tariffIsVerified = Boolean(
    activeTariff && activeTariff.isVerified && activeTariff.simpleBetPriceCents !== null
  );

  return {
    lotteryId: lottery.id,
    lotteryCode: lottery.code,
    lotteryName: lottery.name,
    ruleVersionId: activeRule.id,
    ruleVersionNumber: activeRule.versionNumber,
    ruleValidFrom: activeRule.validFrom.toISOString(),
    ruleValidTo: activeRule.validTo ? activeRule.validTo.toISOString() : null,
    referenceDate: effectiveReferenceDate.toISOString(),
    universeMin,
    universeMax,
    universeSize,
    drawnCount,
    minNumbersToChoose: minChoose,
    maxNumbersToChoose: maxChoose,
    mathModelType,
    prizeTiers,
    officialSource: activeRule.officialSource,
    simpleBetPriceCents: tariffIsVerified ? activeTariff!.simpleBetPriceCents : null,
    tariffVersionId: activeTariff ? activeTariff.id : null,
    tariffIsVerified,
    tariffRecords: serializeTariffVersionsForPython(lottery.code, rawTariffs),
  };
}


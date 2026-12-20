export type SimulationHistoryKind =
  | 'monte_carlo'
  | 'compare'
  | 'scenario_lab'
  | 'legacy_unknown';

export type SimulationHistoryStatus =
  | 'planned'
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'deleted';

export type SimulationReproductionClassification =
  | 'exact_reproduction_confirmed'
  | 'same_recipe_result_diverged'
  | 'different_recipe_historical_comparison'
  | 'unavailable_legacy_or_unsupported';

export interface SimulationHistorySummary {
  publicId: string;
  title: string | null;
  notes: string | null;
  lotteryCode: string;
  lotteryName: string;
  ruleVersionNumber: number | null;
  simulationKind: SimulationHistoryKind | string;
  method: string;
  status: SimulationHistoryStatus | string;
  executionOrigin: 'legacy' | 'receipt' | 'reexecute' | string;
  iterationsCount: number;
  randomSeed: string;
  costAvailable: boolean | null;
  reproducibilityLevel: 'exact' | 'limited' | 'unavailable' | string;
  reproducibilitySignature: string | null;
  deterministicResultSha256: string | null;
  deterministicHashVersion: string | null;
  contractVersion: string | null;
  engineVersion: string | null;
  scenarioLabVersion: string | null;
  durationMs: number | null;
  executedAtUtc: string | null;
  referenceDateUtc: string | null;
  retentionExpiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  summaryResults: Record<string, unknown> | null;
  hasResultPayload: boolean;
}

export interface SimulationHistoryIntegrity {
  verified: boolean;
  status: 'verified' | 'legacy_no_payload';
  resultPayloadSha256: string | null;
  resultPayloadBytes: number | null;
  canonicalizationVersion: string | null;
}

export interface SimulationHistoryDetail extends SimulationHistorySummary {
  parameters: Record<string, unknown>;
  normalizedParameters: Record<string, unknown> | null;
  derivedSeeds: unknown[] | null;
  tariffSnapshot: Record<string, unknown> | null;
  pythonVersion: string | null;
  pythonImplementation: string | null;
  rngAlgorithm: string | null;
  rngGeneratorId: string | null;
  engineExecutionId: string | null;
  resultPayload: Record<string, unknown> | null;
  integrity: SimulationHistoryIntegrity;
}

export interface SaveSimulationHistoryRequest {
  engineExecutionId: string;
  title?: string | null;
  notes?: string | null;
  parentPublicId?: string | null;
}

export interface UpdateSimulationHistoryRequest {
  title?: string | null;
  notes?: string | null;
}

export interface ListSimulationHistoryFilters {
  limit?: number;
  cursor?: string | null;
  lotteryCode?: string;
  simulationKind?: SimulationHistoryKind;
  fromDate?: string;
  toDate?: string;
  search?: string;
}

export interface SimulationHistoryListResponse {
  items: SimulationHistorySummary[];
  nextCursor: string | null;
  hasMore: boolean;
  limit: number;
}

export interface PairwiseHistoricalComparison {
  baselinePublicId: string;
  comparedPublicId: string;
  sameLottery: boolean;
  sameKind: boolean;
  sameRuleVersion: boolean;
  sameIterations: boolean;
  sameSeed: boolean;
  sameEngineVersion: boolean;
  sameRngAlgorithm: boolean;
  sameReproducibilitySignature: boolean;
  reproductionClassification: SimulationReproductionClassification;
  deterministicComparison: {
    confirmedExactMatch: boolean;
    projectionVersionUsed: string | null;
    reasons: string[];
  } | null;
}

export interface SimulationHistoryCompareResponse {
  comparisonMode: 'historical_persisted_only';
  reexecuted: false;
  compatible: boolean;
  incompatibilityReasons: string[];
  overallClassification: SimulationReproductionClassification;
  disclaimer: string;
  items: SimulationHistorySummary[];
  pairwiseComparisons: PairwiseHistoricalComparison[];
}

export interface SimulationHistoryDeleteResponse {
  deleted: {
    publicId: string;
    status: 'deleted';
    deletedAt: string;
  };
}

export interface SimulationHistoryApiErrorInfo {
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

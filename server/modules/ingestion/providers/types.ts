export interface NormalizedPrizeTierInput {
  tierName: string;
  tierOrder: number;
  winnersCount: number;
  prizeAmountCents: number;
}

export interface NormalizedContestInput {
  contestNumber: number;
  drawDate: Date | null;
  drawDateRaw: string | null;
  numbers: number[];
  drawGroup?: number;
  isPositional?: boolean;
  prizeTiers: NormalizedPrizeTierInput[];
  sourceUrl: string | null;
  collectedAt: Date;
  rawContentHash: string;
  extraData?: Record<string, unknown>;
  rawPayload?: Record<string, unknown>;
  rawRowIndex?: number;
}

export interface ProviderSourceInfo {
  adapterKey: string;
  adapterVersion: string;
  sourceName: string;
  sourceType: 'official_portal_endpoint' | 'official_portal' | 'file_import';
  baseUrl: string;
  stabilityNote: string;
}

export interface ContestRangeInterval {
  startContest: number;
  endContest: number;
}

export type ProviderFetchErrorCode =
  | 'NOT_FOUND_404'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'OFFLINE'
  | 'INVALID_PAYLOAD'
  | 'UNSUPPORTED_HOST'
  | 'UNKNOWN';

export interface ProviderFetchResult {
  contests: NormalizedContestInput[];
  warnings: string[];
  errors: Array<{
    contestNumber?: number;
    rowIndex?: number;
    code?: ProviderFetchErrorCode;
    message: string;
  }>;
  rateLimited?: boolean;
  timedOut?: boolean;
  partial?: boolean;
  lastProcessedContestNumber?: number;
  nextContestNumber?: number | null;
  requestedRange?: ContestRangeInterval;
  consultedRange?: ContestRangeInterval | null;
  processedCount?: number;
  missingContests?: number[];
  transientErrorContests?: number[];
}

export interface FetchContestRangeOptions {
  maxBatchSize?: number;
  skipContestNumbers?: Set<number>;
  pauseOnTimeout?: boolean;
  onProgress?: (done: number, total: number) => void;
}

export interface LotteryDataProvider {
  readonly info: ProviderSourceInfo;
  validateSourceResponse(raw: unknown): { valid: boolean; reason?: string };
  normalizeContest(raw: unknown, lotteryCode: string, collectedAt?: Date): NormalizedContestInput;
  fetchLatestContest(lotteryCode: string): Promise<NormalizedContestInput | null>;
  fetchContestByNumber(lotteryCode: string, contestNumber: number): Promise<NormalizedContestInput | null>;
  fetchContestRange(
    lotteryCode: string,
    startContest: number,
    endContest: number,
    options?: FetchContestRangeOptions
  ): Promise<ProviderFetchResult>;
  fetchHistoricalDataset(
    lotteryCode: string,
    options?: {
      maxBatchSize?: number;
      startFromContest?: number;
      skipContestNumbers?: Set<number>;
      pauseOnTimeout?: boolean;
    }
  ): Promise<ProviderFetchResult>;
}

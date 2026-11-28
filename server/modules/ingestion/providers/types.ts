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
  sourceType: 'official_api' | 'official_portal' | 'file_import';
  baseUrl: string;
  stabilityNote: string;
}

export interface ProviderFetchResult {
  contests: NormalizedContestInput[];
  warnings: string[];
  errors: Array<{ contestNumber?: number; rowIndex?: number; message: string }>;
  rateLimited?: boolean;
  partial?: boolean;
  lastProcessedContestNumber?: number;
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
    options?: { maxBatchSize?: number; onProgress?: (done: number, total: number) => void }
  ): Promise<ProviderFetchResult>;
  fetchHistoricalDataset(
    lotteryCode: string,
    options?: { maxBatchSize?: number; startFromContest?: number }
  ): Promise<ProviderFetchResult>;
}

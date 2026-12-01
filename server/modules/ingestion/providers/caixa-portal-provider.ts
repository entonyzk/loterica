import { parseBrazilianOrIsoDate, parseMoneyToCents } from '../parsers/csv-parser.ts';
import { computeContestContentHash } from '../validator.ts';
import type {
  FetchContestRangeOptions,
  LotteryDataProvider,
  NormalizedContestInput,
  NormalizedPrizeTierInput,
  ProviderFetchErrorCode,
  ProviderFetchResult,
  ProviderSourceInfo,
} from './types.ts';

/**
 * Adaptador isolado para o endpoint JSON utilizado pelo portal oficial das Loterias CAIXA.
 *
 * IMPORTANTE (transparência documental):
 * - A CAIXA não publica contrato REST público com SLA oficial documentado; portanto, este adaptador
 *   é classificado internamente como `official_portal_endpoint` e tratado como fonte sujeita a
 *   instabilidade, bloqueios temporários de WAF/CDN ou alteração de formato.
 * - Domínios estritamente permitidos (prevenção SSRF): `servicebus2.caixa.gov.br` e `loterias.caixa.gov.br`.
 */
const ALLOWED_CAIXA_HOSTS = new Set([
  'servicebus2.caixa.gov.br',
  'loterias.caixa.gov.br',
]);

const LOTTERY_CODE_TO_CAIXA_SLUG: Record<string, string> = {
  'mega-sena': 'megasena',
  lotofacil: 'lotofacil',
  quina: 'quina',
  lotomania: 'lotomania',
  timemania: 'timemania',
  'dupla-sena': 'duplasena',
  'dia-de-sorte': 'diadesorte',
  'super-sete': 'supersete',
  'mais-milionaria': 'maismilionaria',
};

export interface CaixaProviderOptions {
  baseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
  rateLimitDelayMs?: number;
  fetcher?: typeof fetch;
}

export class CaixaPortalError extends Error {
  public readonly code: 'OFFLINE' | 'RATE_LIMITED' | 'INVALID_PAYLOAD' | 'TIMEOUT' | 'UNSUPPORTED_HOST';
  public readonly statusCode?: number;

  constructor(
    code: CaixaPortalError['code'],
    message: string,
    statusCode?: number,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'CaixaPortalError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class CaixaPortalLotteryProvider implements LotteryDataProvider {
  public readonly info: ProviderSourceInfo = {
    adapterKey: 'caixa_portal_api',
    adapterVersion: '1.0.0',
    sourceName: 'CAIXA Loterias — Endpoint JSON do Portal (Adaptador Isolado)',
    sourceType: 'official_portal_endpoint',
    baseUrl: 'https://servicebus2.caixa.gov.br/portaldeloterias/api',
    stabilityNote:
      'Endpoint JSON utilizado pelo portal web da CAIXA (sem contrato REST público ou SLA oficial documentado). Isolado neste adaptador com retries, backoff, controle de taxa e alternativa administrativa via CSV/XLSX.',
  };

  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly rateLimitDelayMs: number;
  private readonly fetcher: typeof fetch;

  constructor(options: CaixaProviderOptions = {}) {
    const candidate = (options.baseUrl ?? this.info.baseUrl).replace(/\/+$/, '');
    const parsed = new URL(candidate);
    if (!ALLOWED_CAIXA_HOSTS.has(parsed.hostname) && options.fetcher === undefined) {
      throw new CaixaPortalError(
        'UNSUPPORTED_HOST',
        `Host não autorizado para adaptador CAIXA: ${parsed.hostname}`
      );
    }
    this.baseUrl = candidate;
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.maxRetries = options.maxRetries ?? 2;
    this.rateLimitDelayMs = options.rateLimitDelayMs ?? 150;
    this.fetcher = options.fetcher ?? fetch;
  }

  private resolveCaixaSlug(lotteryCode: string): string {
    const slug = LOTTERY_CODE_TO_CAIXA_SLUG[lotteryCode];
    if (!slug) {
      throw new Error(`Modalidade "${lotteryCode}" não possui mapeamento no adaptador CAIXA.`);
    }
    return slug;
  }

  private async fetchJsonWithRetry(url: string): Promise<{ status: number; data: unknown }> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (attempt > 0) {
        const backoffMs = Math.min(2000, 250 * 2 ** (attempt - 1));
        await new Promise((r) => setTimeout(r, backoffMs));
      }
      try {
        const response = await this.fetcher(url, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'User-Agent': 'LOTUS-AI-Ingestion/1.0',
          },
          signal: AbortSignal.timeout(this.timeoutMs),
        });

        if (response.status === 429 || response.status === 403) {
          throw new CaixaPortalError(
            'RATE_LIMITED',
            `Portal da CAIXA limitou ou bloqueou temporariamente requisições (HTTP ${response.status}).`,
            response.status
          );
        }
        if (response.status === 404) {
          return { status: 404, data: null };
        }
        if (!response.ok) {
          throw new CaixaPortalError(
            'OFFLINE',
            `Resposta HTTP ${response.status} ao consultar ${url}.`,
            response.status
          );
        }

        const data = await response.json().catch((err) => {
          throw new CaixaPortalError(
            'INVALID_PAYLOAD',
            `Resposta JSON inválida retornada pelo portal CAIXA para ${url}.`,
            response.status,
            { cause: err }
          );
        });
        return { status: response.status, data };
      } catch (err) {
        lastError = err;
        if (err instanceof CaixaPortalError && (err.code === 'RATE_LIMITED' || err.code === 'INVALID_PAYLOAD')) {
          throw err;
        }
        const isTimeout =
          err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        if (attempt === this.maxRetries) {
          if (err instanceof CaixaPortalError) throw err;
          throw new CaixaPortalError(
            isTimeout ? 'TIMEOUT' : 'OFFLINE',
            isTimeout
              ? `Tempo limite excedido (${this.timeoutMs}ms) ao consultar portal CAIXA.`
              : `Falha de rede ao consultar portal CAIXA: ${err instanceof Error ? err.message : 'erro desconhecido'}.`,
            undefined,
            { cause: err }
          );
        }
      }
    }
    throw lastError;
  }

  validateSourceResponse(raw: unknown): { valid: boolean; reason?: string } {
    if (!raw || typeof raw !== 'object') {
      return { valid: false, reason: 'Payload CAIXA ausente ou não é objeto JSON.' };
    }
    const obj = raw as Record<string, unknown>;
    if (typeof obj.numero !== 'number' || !Number.isInteger(obj.numero) || obj.numero < 1) {
      return { valid: false, reason: 'Campo `numero` do concurso inválido ou ausente.' };
    }
    if (typeof obj.dataApuracao !== 'string' || obj.dataApuracao.trim().length === 0) {
      return { valid: false, reason: 'Campo `dataApuracao` ausente na resposta.' };
    }
    const list = Array.isArray(obj.listaDezenas)
      ? obj.listaDezenas
      : Array.isArray(obj.dezenasSorteadasOrdemSorteio)
      ? obj.dezenasSorteadasOrdemSorteio
      : null;
    if (!list || list.length === 0) {
      return { valid: false, reason: 'Lista de dezenas sorteadas ausente na resposta CAIXA.' };
    }
    return { valid: true };
  }

  normalizeContest(raw: unknown, lotteryCode: string, collectedAt = new Date()): NormalizedContestInput {
    const check = this.validateSourceResponse(raw);
    if (!check.valid) {
      throw new CaixaPortalError('INVALID_PAYLOAD', check.reason ?? 'Resposta CAIXA inválida.');
    }

    const obj = raw as Record<string, unknown>;
    const contestNumber = Number(obj.numero);
    const drawDateRaw = String(obj.dataApuracao);
    const drawDate = parseBrazilianOrIsoDate(drawDateRaw);

    const rawNums = (
      Array.isArray(obj.listaDezenas)
        ? obj.listaDezenas
        : (obj.dezenasSorteadasOrdemSorteio as unknown[])
    ).map((item) => {
      const s = String(item).trim();
      if (!/^\d+$/.test(s)) {
        throw new CaixaPortalError('INVALID_PAYLOAD', `Dezena inválida na resposta CAIXA: "${s}".`);
      }
      return Number(s);
    });

    const prizeTiers: NormalizedPrizeTierInput[] = [];
    if (Array.isArray(obj.listaRateioPremio)) {
      for (const rawTier of obj.listaRateioPremio) {
        if (!rawTier || typeof rawTier !== 'object') continue;
        const t = rawTier as Record<string, unknown>;
        const tierOrder = Number(t.faixa ?? prizeTiers.length + 1);
        const tierName = String(t.descricaoFaixa ?? `Faixa ${tierOrder}`).trim();
        const winnersCount = Number(t.numeroDeGanhadores ?? 0);
        const prizeAmountCents =
          typeof t.valorPremio === 'number'
            ? Math.round(t.valorPremio * 100)
            : parseMoneyToCents(String(t.valorPremio ?? '0'));

        prizeTiers.push({
          tierName,
          tierOrder: Number.isInteger(tierOrder) && tierOrder >= 1 ? tierOrder : prizeTiers.length + 1,
          winnersCount: Number.isInteger(winnersCount) && winnersCount >= 0 ? winnersCount : 0,
          prizeAmountCents: Number.isFinite(prizeAmountCents) && prizeAmountCents >= 0 ? prizeAmountCents : 0,
        });
      }
    }

    const slug = this.resolveCaixaSlug(lotteryCode);
    const sourceUrl = `${this.baseUrl}/${slug}/${contestNumber}`;
    const rawContentHash = computeContestContentHash({
      lotteryCode,
      contestNumber,
      drawDate,
      numbers: rawNums,
      prizeTiers,
    });

    return {
      contestNumber,
      drawDate,
      drawDateRaw,
      numbers: rawNums,
      prizeTiers,
      sourceUrl,
      collectedAt,
      rawContentHash,
      extraData: {
        acumulado: Boolean(obj.acumulado),
        localSorteio: obj.localSorteio ?? null,
        nomeMunicipioUFSorteio: obj.nomeMunicipioUFSorteio ?? null,
        trevosSorteados: Array.isArray(obj.trevosSorteados) ? obj.trevosSorteados : undefined,
        timeCoracaoMesSorte: obj.nomeTimeCoracaoMesSorte ?? undefined,
      },
      rawPayload: obj,
    };
  }

  async fetchLatestContest(lotteryCode: string): Promise<NormalizedContestInput | null> {
    const slug = this.resolveCaixaSlug(lotteryCode);
    const url = `${this.baseUrl}/${slug}`;
    const { status, data } = await this.fetchJsonWithRetry(url);
    if (status === 404 || !data) return null;
    return this.normalizeContest(data, lotteryCode, new Date());
  }

  async fetchContestByNumber(
    lotteryCode: string,
    contestNumber: number
  ): Promise<NormalizedContestInput | null> {
    const slug = this.resolveCaixaSlug(lotteryCode);
    const url = `${this.baseUrl}/${slug}/${contestNumber}`;
    const { status, data } = await this.fetchJsonWithRetry(url);
    if (status === 404 || !data) return null;
    return this.normalizeContest(data, lotteryCode, new Date());
  }

  async fetchContestRange(
    lotteryCode: string,
    startContest: number,
    endContest: number,
    options?: FetchContestRangeOptions
  ): Promise<ProviderFetchResult> {
    if (startContest < 1 || endContest < startContest) {
      throw new Error('Intervalo de concursos inválido para coleta.');
    }
    const maxBatch = Math.min(Math.max(1, options?.maxBatchSize ?? 200), 500);
    const cappedEnd = Math.min(endContest, startContest + maxBatch - 1);
    const total = cappedEnd - startContest + 1;
    const pauseOnTimeout = options?.pauseOnTimeout ?? true;
    const skipContestNumbers = options?.skipContestNumbers;

    const contests: NormalizedContestInput[] = [];
    const warnings: string[] = [];
    const errors: ProviderFetchResult['errors'] = [];
    const missingContests: number[] = [];
    const transientErrorContests: number[] = [];
    let rateLimited = false;
    let timedOut = false;
    let lastProcessedContestNumber: number | undefined;
    let nextContestNumber: number | null = null;
    let consultedStart: number | null = null;
    let consultedEnd: number | null = null;
    let processedCount = 0;

    if (cappedEnd < endContest) {
      warnings.push(
        `Lote limitado a ${maxBatch} concursos por execução (${startContest}..${cappedEnd} de ${startContest}..${endContest}). Retome o job para continuar até #${endContest}.`
      );
    }

    for (let num = startContest; num <= cappedEnd; num++) {
      if (skipContestNumbers?.has(num)) {
        lastProcessedContestNumber = num;
        processedCount++;
        options?.onProgress?.(num - startContest + 1, total);
        continue;
      }

      if (consultedStart !== null && this.rateLimitDelayMs > 0) {
        await new Promise((r) => setTimeout(r, this.rateLimitDelayMs));
      }

      consultedStart ??= num;
      consultedEnd = num;

      try {
        const item = await this.fetchContestByNumber(lotteryCode, num);
        if (item) {
          contests.push(item);
        } else {
          missingContests.push(num);
          errors.push({
            contestNumber: num,
            code: 'NOT_FOUND_404',
            message: `Concurso #${num} não encontrado na fonte (404). Registrado como lacuna potencial.`,
          });
        }
        lastProcessedContestNumber = num;
        processedCount++;
      } catch (err) {
        if (err instanceof CaixaPortalError && err.code === 'RATE_LIMITED') {
          rateLimited = true;
          nextContestNumber = num;
          warnings.push(
            `Coleta pausada automaticamente no concurso #${num} por controle de taxa (HTTP ${err.statusCode ?? 429}) da fonte CAIXA.`
          );
          errors.push({
            contestNumber: num,
            code: 'RATE_LIMITED',
            message: err.message,
          });
          break;
        }

        if (
          err instanceof CaixaPortalError &&
          (err.code === 'TIMEOUT' || err.code === 'OFFLINE') &&
          pauseOnTimeout
        ) {
          timedOut = err.code === 'TIMEOUT';
          nextContestNumber = num;
          warnings.push(
            `Coleta pausada automaticamente no concurso #${num} por ${err.code === 'TIMEOUT' ? 'timeout' : 'indisponibilidade temporária'} na fonte CAIXA.`
          );
          errors.push({
            contestNumber: num,
            code: err.code,
            message: err.message,
          });
          break;
        }

        const errorCode: ProviderFetchErrorCode =
          err instanceof CaixaPortalError ? err.code : 'UNKNOWN';
        transientErrorContests.push(num);
        errors.push({
          contestNumber: num,
          code: errorCode,
          message: err instanceof Error ? err.message : `Erro ao coletar concurso #${num}.`,
        });
        lastProcessedContestNumber = num;
        processedCount++;
      }
      options?.onProgress?.(num - startContest + 1, total);
    }

    if (!rateLimited && !timedOut && nextContestNumber === null) {
      if (cappedEnd < endContest) {
        nextContestNumber = cappedEnd + 1;
      } else {
        nextContestNumber = null;
      }
    }

    const partial = cappedEnd < endContest || rateLimited || timedOut || nextContestNumber !== null;

    return {
      contests,
      warnings,
      errors,
      rateLimited,
      timedOut,
      partial,
      lastProcessedContestNumber,
      nextContestNumber,
      requestedRange: { startContest, endContest },
      consultedRange:
        consultedStart !== null && consultedEnd !== null
          ? { startContest: consultedStart, endContest: consultedEnd }
          : null,
      processedCount,
      missingContests,
      transientErrorContests,
    };
  }

  async fetchHistoricalDataset(
    lotteryCode: string,
    options?: {
      maxBatchSize?: number;
      startFromContest?: number;
      skipContestNumbers?: Set<number>;
      pauseOnTimeout?: boolean;
    }
  ): Promise<ProviderFetchResult> {
    const latest = await this.fetchLatestContest(lotteryCode);
    if (!latest) {
      throw new CaixaPortalError('OFFLINE', `Não foi possível obter o concurso mais recente de ${lotteryCode}.`);
    }
    const start = Math.max(1, options?.startFromContest ?? 1);
    if (start > latest.contestNumber) {
      return {
        contests: [],
        warnings: ['Base já está atualizada até o último concurso oficial.'],
        errors: [],
        partial: false,
        nextContestNumber: null,
        processedCount: 0,
        missingContests: [],
        transientErrorContests: [],
      };
    }
    return this.fetchContestRange(lotteryCode, start, latest.contestNumber, {
      maxBatchSize: options?.maxBatchSize,
      skipContestNumbers: options?.skipContestNumbers,
      pauseOnTimeout: options?.pauseOnTimeout,
    });
  }
}

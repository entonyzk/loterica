import { describe, expect, it } from 'vitest';
import { lotteryRuleVersions } from '../../src/db/schema';
import {
  autoDetectColumnMapping,
  parseBrazilianOrIsoDate,
  parseCsvContent,
} from '../../server/modules/ingestion/parsers/csv-parser';
import {
  buildMinimalXlsxBuffer,
  parseXlsxBuffer,
} from '../../server/modules/ingestion/parsers/xlsx-parser';
import {
  CaixaPortalError,
  CaixaPortalLotteryProvider,
} from '../../server/modules/ingestion/providers/caixa-portal-provider';
import { TabularFileLotteryProvider } from '../../server/modules/ingestion/providers/tabular-file-provider';
import {
  detectContestNumberGaps,
  validateNormalizedContestAgainstRules,
} from '../../server/modules/ingestion/validator';

import {
  VERIFIED_RULE_VERSIONS_SEED,
  VERIFIED_TARIFF_VERSIONS_SEED,
} from '../../src/db/seed-catalog';
import { selectActiveTariffVersion } from '../../src/modules/probabilities/rule-validity';

const MEGA_RULES: Array<typeof lotteryRuleVersions.$inferSelect> = [
  {
    id: 1,
    lotteryTypeId: 1,
    versionNumber: 1,
    minNumbersToChoose: 6,
    maxNumbersToChoose: 20,
    numberUniverseMin: 1,
    numberUniverseMax: 60,
    drawnNumbersCount: 6,
    mathModelType: 'hypergeometric_single_group',
    ruleScope: 'structural_and_tariff',
    simpleBetPriceCents: 500,
    priceUpdatedAt: new Date('2023-04-30T00:00:00.000Z'),
    priceSource: 'https://loterias.caixa.gov.br',
    prizeTiersConfig: [],
    officialSource: 'Portaria CAIXA 2023',
    specialRules: null,
    extraFieldsConfig: null,
    contestStructure: null,
    isVerified: true,
    isLocked: false,
    validFrom: new Date('2023-04-30T00:00:00.000Z'),
    validTo: new Date('2025-07-09T23:59:59.999Z'),
    createdAt: new Date(),
  },
  {
    id: 2,
    lotteryTypeId: 1,
    versionNumber: 2,
    minNumbersToChoose: 6,
    maxNumbersToChoose: 20,
    numberUniverseMin: 1,
    numberUniverseMax: 60,
    drawnNumbersCount: 6,
    mathModelType: 'hypergeometric_single_group',
    ruleScope: 'structural_and_tariff',
    simpleBetPriceCents: 600,
    priceUpdatedAt: new Date('2025-07-10T00:00:00.000Z'),
    priceSource: 'https://loterias.caixa.gov.br',
    prizeTiersConfig: [],
    officialSource: 'Portaria CAIXA 2025',
    specialRules: null,
    extraFieldsConfig: null,
    contestStructure: null,
    isVerified: true,
    isLocked: false,
    validFrom: new Date('2025-07-10T00:00:00.000Z'),
    validTo: null,
    createdAt: new Date(),
  },
];

describe('Unitários — Ingestão Tabular (CSV/XLSX), Adaptador CAIXA e Validação Histórica', () => {
  it('interpreta CSV com BOM UTF-8, ponto e vírgula, auto-mapeamento e formato brasileiro de data/moeda', () => {
    const csv = [
      '\uFEFFConcurso;Data do Sorteio;Bola1;Bola2;Bola3;Bola4;Bola5;Bola6;Ganhadores 6 acertos;Rateio 6 acertos',
      '2670;31/12/2023;21;24;33;41;48;56;5;"R$ 117.778.204,25"',
      '2671;04/01/2024;04;08;16;22;31;55;0;0,00',
    ].join('\n');

    const parsed = parseCsvContent(csv);
    expect(parsed.delimiter).toBe(';');
    expect(parsed.rows.length).toBe(2);

    const mapping = autoDetectColumnMapping(parsed.headers, 6);
    expect(mapping.contestNumberColumn).toBe('Concurso');
    expect(mapping.drawDateColumn).toBe('Data do Sorteio');
    expect(mapping.numberColumns).toEqual(['Bola1', 'Bola2', 'Bola3', 'Bola4', 'Bola5', 'Bola6']);

    const provider = new TabularFileLotteryProvider();
    const preview = provider.previewImport({
      format: 'csv',
      csvText: csv,
      lotteryCode: 'mega-sena',
      expectedDrawnCount: 6,
    });
    expect(preview.parseErrors).toEqual([]);
    expect(preview.parsedContestsPreview.length).toBe(2);
    expect(preview.parsedContestsPreview[0].contestNumber).toBe(2670);
    expect(preview.parsedContestsPreview[0].numbers).toEqual([21, 24, 33, 41, 48, 56]);
    expect(preview.parsedContestsPreview[0].drawDate?.toISOString().slice(0, 10)).toBe('2023-12-31');
  });

  it('interpreta arquivo XLSX OOXML binário real (zlib) e rejeita payload malformado', () => {
    const xlsxBuffer = buildMinimalXlsxBuffer([
      ['Concurso', 'Data Sorteio', 'Bola1', 'Bola2', 'Bola3', 'Bola4', 'Bola5', 'Bola6'],
      ['2810', '31/12/2024', 1, 17, 19, 29, 50, 57],
      ['2811', '04/01/2025', 8, 27, 36, 37, 39, 45],
    ]);

    const parsed = parseXlsxBuffer(xlsxBuffer);
    expect(parsed.headers).toEqual([
      'Concurso',
      'Data Sorteio',
      'Bola1',
      'Bola2',
      'Bola3',
      'Bola4',
      'Bola5',
      'Bola6',
    ]);
    expect(parsed.rows.length).toBe(2);
    expect(parsed.rows[0].Concurso).toBe('2810');
    expect(parsed.rows[0].Bola6).toBe('57');

    const provider = new TabularFileLotteryProvider();
    const extracted = provider.extractAllNormalized({
      format: 'xlsx',
      xlsxBase64: xlsxBuffer.toString('base64'),
      lotteryCode: 'mega-sena',
      expectedDrawnCount: 6,
      fileName: 'mega-teste.xlsx',
    });
    expect(extracted.errors).toEqual([]);
    expect(extracted.contests.length).toBe(2);
    expect(extracted.contests[1].numbers).toEqual([8, 27, 36, 37, 39, 45]);

    expect(() => parseXlsxBuffer(Buffer.from('nao-eh-um-zip'))).toThrow(/XLSX inválido/i);
  });

  it('valida regras históricas na data do sorteio e rejeita duplicadas, fora do universo, awaiting_rules e regra inexistente na data', () => {
    const d2024 = parseBrazilianOrIsoDate('31/12/2024');
    const valid = validateNormalizedContestAgainstRules({
      lotteryCode: 'mega-sena',
      lotteryStatus: 'active',
      ruleVersions: MEGA_RULES,
      contest: {
        contestNumber: 2810,
        drawDate: d2024,
        drawDateRaw: '31/12/2024',
        numbers: [57, 17, 1, 29, 19, 50],
        prizeTiers: [{ tierName: 'Sena', tierOrder: 1, winnersCount: 8, prizeAmountCents: 7943577667 }],
        sourceUrl: 'local://test',
        collectedAt: new Date(),
        rawContentHash: 'abc',
      },
    });
    expect(valid.valid).toBe(true);
    expect(valid.ruleVersion?.id).toBe(1); // Tarifa de 2024, sem retroatividade da regra 2025
    expect(valid.sortedNumbers).toEqual([1, 17, 19, 29, 50, 57]);

    // Regra anterior à vigência mais antiga cadastrada (ex: concurso de 1996)
    const oldDraw = validateNormalizedContestAgainstRules({
      lotteryCode: 'mega-sena',
      lotteryStatus: 'active',
      ruleVersions: MEGA_RULES,
      contest: {
        contestNumber: 1,
        drawDate: parseBrazilianOrIsoDate('11/03/1996'),
        drawDateRaw: '11/03/1996',
        numbers: [4, 5, 30, 33, 41, 52],
        prizeTiers: [],
        sourceUrl: 'local://test',
        collectedAt: new Date(),
        rawContentHash: 'abc',
      },
    });
    expect(oldDraw.valid).toBe(false);
    expect(oldDraw.errors.some((e) => e.issueType === 'rule_mismatch')).toBe(true);

    // Dezena duplicada + fora do universo + faixa negativa
    const corrupted = validateNormalizedContestAgainstRules({
      lotteryCode: 'mega-sena',
      lotteryStatus: 'active',
      ruleVersions: MEGA_RULES,
      contest: {
        contestNumber: 2812,
        drawDate: d2024,
        drawDateRaw: '31/12/2024',
        numbers: [1, 1, 19, 29, 50, 99],
        prizeTiers: [{ tierName: 'Sena', tierOrder: 1, winnersCount: -1, prizeAmountCents: 0 }],
        sourceUrl: 'local://test',
        collectedAt: new Date(),
        rawContentHash: 'abc',
      },
    });
    expect(corrupted.valid).toBe(false);
    expect(corrupted.errors.some((e) => e.message.includes('repetidas'))).toBe(true);
    expect(corrupted.errors.some((e) => e.message.includes('fora do universo oficial'))).toBe(true);
    expect(corrupted.errors.some((e) => e.message.includes('ganhadores negativa'))).toBe(true);

    // Modalidade awaiting_rules
    const awaiting = validateNormalizedContestAgainstRules({
      lotteryCode: 'mais-milionaria',
      lotteryStatus: 'awaiting_rules',
      ruleVersions: [],
      contest: {
        contestNumber: 1,
        drawDate: d2024,
        drawDateRaw: '31/12/2024',
        numbers: [1, 2, 3, 4, 5, 6],
        prizeTiers: [],
        sourceUrl: 'local://test',
        collectedAt: new Date(),
        rawContentHash: 'abc',
      },
    });
    expect(awaiting.valid).toBe(false);
    expect(awaiting.errors[0].issueType).toBe('rule_mismatch');
  });

  it('detecta lacunas na numeração de concursos', () => {
    const gaps = detectContestNumberGaps([2666, 2667, 2670, 2671, 2673]);
    expect(gaps).toEqual([
      { fromMissing: 2668, toMissing: 2669, missingCount: 2 },
      { fromMissing: 2672, toMissing: 2672, missingCount: 1 },
    ]);
  });

  it('adaptador CAIXA normaliza JSON oficial, trata 404, 429 rate-limit, timeout e bloqueia SSRF', async () => {
    const providerOk = new CaixaPortalLotteryProvider({
      rateLimitDelayMs: 0,
      maxRetries: 1,
      fetcher: async () =>
        new Response(
          JSON.stringify({
            numero: 2670,
            dataApuracao: '31/12/2023',
            listaDezenas: ['21', '24', '33', '41', '48', '56'],
            listaRateioPremio: [
              { descricaoFaixa: '6 acertos', faixa: 1, numeroDeGanhadores: 5, valorPremio: 117778204.25 },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        ),
    });

    const one = await providerOk.fetchContestByNumber('mega-sena', 2670);
    expect(one?.contestNumber).toBe(2670);
    expect(one?.numbers).toEqual([21, 24, 33, 41, 48, 56]);
    expect(one?.prizeTiers[0].prizeAmountCents).toBe(11777820425);

    // 404 retorna null sem quebrar
    const provider404 = new CaixaPortalLotteryProvider({
      rateLimitDelayMs: 0,
      maxRetries: 0,
      fetcher: async () => new Response('Not Found', { status: 404 }),
    });
    expect(await provider404.fetchContestByNumber('mega-sena', 999999)).toBeNull();

    // 429 propaga CaixaPortalError RATE_LIMITED
    const provider429 = new CaixaPortalLotteryProvider({
      rateLimitDelayMs: 0,
      maxRetries: 0,
      fetcher: async () => new Response('Too Many Requests', { status: 429 }),
    });
    await expect(provider429.fetchContestByNumber('mega-sena', 2670)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });

    // Timeout
    const providerTimeout = new CaixaPortalLotteryProvider({
      rateLimitDelayMs: 0,
      maxRetries: 0,
      fetcher: async () => {
        const err = new Error('aborted');
        err.name = 'TimeoutError';
        throw err;
      },
    });
    await expect(providerTimeout.fetchLatestContest('mega-sena')).rejects.toBeInstanceOf(
      CaixaPortalError
    );

    // Host não autorizado (SSRF protection)
    expect(
      () => new CaixaPortalLotteryProvider({ baseUrl: 'https://evil.example.com/api' })
    ).toThrow(/Host não autorizado/i);
  });

  it('cobre regras estruturais desde 1996 (Mega-Sena) e 2003 (Lotofácil), separa tarifas não verificadas e rejeita pré-lançamento', () => {
    const mapSeedRules = (code: 'mega-sena' | 'lotofacil', lotteryTypeId: number) =>
      VERIFIED_RULE_VERSIONS_SEED.filter((r) => r.lotteryCode === code).map((r, idx) => ({
        id: idx + 100,
        lotteryTypeId,
        versionNumber: r.versionNumber,
        minNumbersToChoose: r.minNumbersToChoose,
        maxNumbersToChoose: r.maxNumbersToChoose,
        numberUniverseMin: r.numberUniverseMin,
        numberUniverseMax: r.numberUniverseMax,
        drawnNumbersCount: r.drawnNumbersCount,
        mathModelType: r.mathModelType,
        ruleScope: r.ruleScope,
        simpleBetPriceCents: r.simpleBetPriceCents,
        priceUpdatedAt: r.priceUpdatedAt,
        priceSource: r.priceSource,
        prizeTiersConfig: r.prizeTiersConfig,
        officialSource: r.officialSource,
        specialRules: r.specialRules,
        extraFieldsConfig: null,
        contestStructure: r.contestStructure,
        isVerified: r.isVerified,
        isLocked: r.isLocked,
        validFrom: r.validFrom,
        validTo: r.validTo,
        createdAt: new Date(),
      }));

    const megaSeedRules = mapSeedRules('mega-sena', 1);
    const lotoSeedRules = mapSeedRules('lotofacil', 2);

    // Mega-Sena Concurso #1 (11/03/1996) aceito com regra estrutural v3 (6..15, sem tarifa inventada)
    const mega1996 = validateNormalizedContestAgainstRules({
      lotteryCode: 'mega-sena',
      lotteryStatus: 'active',
      ruleVersions: megaSeedRules,
      contest: {
        contestNumber: 1,
        drawDate: parseBrazilianOrIsoDate('11/03/1996'),
        drawDateRaw: '11/03/1996',
        numbers: [4, 5, 30, 33, 41, 52],
        prizeTiers: [],
        sourceUrl: 'local://seed',
        collectedAt: new Date(),
        rawContentHash: 'h1',
      },
    });
    expect(mega1996.valid).toBe(true);
    expect(mega1996.ruleVersion?.versionNumber).toBe(3);
    expect(mega1996.ruleVersion?.maxNumbersToChoose).toBe(15);
    expect(mega1996.ruleVersion?.simpleBetPriceCents).toBeNull();

    // Mega-Sena 01/11/2022 -> v4 (6..20, R$4,50)
    const mega2022 = validateNormalizedContestAgainstRules({
      lotteryCode: 'mega-sena',
      lotteryStatus: 'active',
      ruleVersions: megaSeedRules,
      contest: {
        contestNumber: 2535,
        drawDate: parseBrazilianOrIsoDate('01/11/2022'),
        drawDateRaw: '01/11/2022',
        numbers: [1, 10, 20, 30, 40, 50],
        prizeTiers: [],
        sourceUrl: 'local://seed',
        collectedAt: new Date(),
        rawContentHash: 'h2',
      },
    });
    expect(mega2022.valid).toBe(true);
    expect(mega2022.ruleVersion?.versionNumber).toBe(4);

    // Pré-lançamento Mega-Sena (10/03/1996) deve falhar
    const megaPreLaunch = validateNormalizedContestAgainstRules({
      lotteryCode: 'mega-sena',
      lotteryStatus: 'active',
      ruleVersions: megaSeedRules,
      contest: {
        contestNumber: 1,
        drawDate: parseBrazilianOrIsoDate('10/03/1996'),
        drawDateRaw: '10/03/1996',
        numbers: [1, 2, 3, 4, 5, 6],
        prizeTiers: [],
        sourceUrl: 'local://seed',
        collectedAt: new Date(),
        rawContentHash: 'h0',
      },
    });
    expect(megaPreLaunch.valid).toBe(false);
    expect(megaPreLaunch.errors.some((e) => e.issueType === 'rule_mismatch')).toBe(true);

    // Lotofácil Concurso #1 (29/09/2003) aceito (v3: 15..18) e pré-lançamento (28/09/2003) rejeitado
    const loto2003 = validateNormalizedContestAgainstRules({
      lotteryCode: 'lotofacil',
      lotteryStatus: 'active',
      ruleVersions: lotoSeedRules,
      contest: {
        contestNumber: 1,
        drawDate: parseBrazilianOrIsoDate('29/09/2003'),
        drawDateRaw: '29/09/2003',
        numbers: [2, 3, 5, 6, 9, 10, 11, 13, 14, 16, 18, 20, 23, 24, 25],
        prizeTiers: [],
        sourceUrl: 'local://seed',
        collectedAt: new Date(),
        rawContentHash: 'l1',
      },
    });
    expect(loto2003.valid).toBe(true);
    expect(loto2003.ruleVersion?.versionNumber).toBe(3);

    const lotoPreLaunch = validateNormalizedContestAgainstRules({
      lotteryCode: 'lotofacil',
      lotteryStatus: 'active',
      ruleVersions: lotoSeedRules,
      contest: {
        contestNumber: 1,
        drawDate: parseBrazilianOrIsoDate('28/09/2003'),
        drawDateRaw: '28/09/2003',
        numbers: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
        prizeTiers: [],
        sourceUrl: 'local://seed',
        collectedAt: new Date(),
        rawContentHash: 'l0',
      },
    });
    expect(lotoPreLaunch.valid).toBe(false);

    // Separação tarifária: tarifa pré-nov/2019 existe sem verificação documental (isVerified=false);
    // selectActiveTariffVersion({ requireVerified: true }) retorna null em 2000 e R$4,50 verificada em 2020
    const megaTariffs = VERIFIED_TARIFF_VERSIONS_SEED.filter((t) => t.lotteryCode === 'mega-sena').map(
      (t, idx) => ({ ...t, id: idx + 1 })
    );
    expect(megaTariffs.some((t) => t.isVerified === false && t.simpleBetPriceCents === null)).toBe(
      true
    );
    expect(
      selectActiveTariffVersion(megaTariffs, new Date('2000-05-01T12:00:00Z'), {
        requireVerified: true,
      })
    ).toBeNull();
    expect(
      selectActiveTariffVersion(megaTariffs, new Date('2020-05-01T12:00:00Z'), {
        requireVerified: true,
      })?.simpleBetPriceCents
    ).toBe(450);
  });

  it('fetchContestRange do adaptador CAIXA controla lotes de 100, registra lacunas 404 e pausa no concurso exato em 429 ou timeout', async () => {
    const providerBatch = new CaixaPortalLotteryProvider({
      rateLimitDelayMs: 0,
      maxRetries: 0,
      fetcher: async (input) => {
        const url = String(input);
        const num = Number(url.split('/').pop());
        if (num === 50) return new Response('Not Found', { status: 404 });
        if (num === 145) return new Response('Too Many Requests', { status: 429 });
        if (num === 260) {
          const err = new Error('aborted');
          err.name = 'TimeoutError';
          throw err;
        }
        return new Response(
          JSON.stringify({
            numero: num,
            dataApuracao: '15/06/2024',
            listaDezenas: ['01', '02', '03', '04', '05', '06'],
            listaRateioPremio: [],
          }),
          { status: 200 }
        );
      },
    });

    // Lote 1: 1..350 com maxBatchSize=100 -> 99 concursos válidos + lacuna #50 (404), pausa em nextContestNumber=101
    const batch1 = await providerBatch.fetchContestRange('mega-sena', 1, 350, { maxBatchSize: 100 });
    expect(batch1.partial).toBe(true);
    expect(batch1.nextContestNumber).toBe(101);
    expect(batch1.missingContests).toEqual([50]);
    expect(batch1.contests.length).toBe(99);
    expect(batch1.rateLimited).toBe(false);

    // Lote 2: 101..350 -> pausa em #145 por HTTP 429 preservando nextContestNumber = 145
    const batch2 = await providerBatch.fetchContestRange('mega-sena', 101, 350, { maxBatchSize: 100 });
    expect(batch2.partial).toBe(true);
    expect(batch2.rateLimited).toBe(true);
    expect(batch2.nextContestNumber).toBe(145);
    expect(batch2.contests.length).toBe(44); // #101..#144

    // Lote 3: 201..350 -> pausa em #260 por Timeout preservando nextContestNumber = 260
    const batch3 = await providerBatch.fetchContestRange('mega-sena', 201, 350, { maxBatchSize: 100 });
    expect(batch3.partial).toBe(true);
    expect(batch3.timedOut).toBe(true);
    expect(batch3.nextContestNumber).toBe(260);
    expect(batch3.contests.length).toBe(59); // #201..#259
  });
});

import {
  autoDetectColumnMapping,
  parseBrazilianOrIsoDate,
  parseCsvContent,
  parseMoneyToCents,
  type ColumnMappingConfig,
  type TabularParseResult,
} from '../parsers/csv-parser.ts';
import { parseXlsxBuffer } from '../parsers/xlsx-parser.ts';
import { computeContestContentHash } from '../validator.ts';
import type {
  LotteryDataProvider,
  NormalizedContestInput,
  NormalizedPrizeTierInput,
  ProviderFetchResult,
  ProviderSourceInfo,
} from './types.ts';

export interface TabularParseInput {
  format: 'csv' | 'xlsx';
  csvText?: string;
  xlsxBase64?: string;
  delimiter?: string;
  sheetName?: string;
  columnMapping?: ColumnMappingConfig;
  expectedDrawnCount?: number;
}

export interface TabularPreviewResult {
  format: 'csv' | 'xlsx';
  headers: string[];
  totalRows: number;
  suggestedMapping: ColumnMappingConfig;
  appliedMapping: ColumnMappingConfig;
  sampleRows: Record<string, string>[];
  parsedContestsPreview: NormalizedContestInput[];
  parseErrors: Array<{ rowIndex: number; message: string }>;
}

function parseCombinedNumbers(raw: string): number[] {
  return raw
    .split(/[\s,;|\-\/]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      if (!/^\d+$/.test(part)) {
        throw new Error(`Token numérico inválido nas dezenas: "${part}".`);
      }
      return Number(part);
    });
}

export class TabularFileLotteryProvider implements LotteryDataProvider {
  public readonly info: ProviderSourceInfo = {
    adapterKey: 'tabular_file_import',
    adapterVersion: '1.0.0',
    sourceName: 'Importação Administrativa CSV/XLSX',
    sourceType: 'file_import',
    baseUrl: 'local://admin/ingestion/import',
    stabilityNote:
      'Adaptador determinístico para arquivos CSV e XLSX oficiais baixados ou preparados administrativamente.',
  };

  validateSourceResponse(raw: unknown): { valid: boolean; reason?: string } {
    if (!raw || typeof raw !== 'object') {
      return { valid: false, reason: 'Linha tabular ausente ou malformada.' };
    }
    return { valid: true };
  }

  parseTabularSource(input: TabularParseInput): {
    parsed: TabularParseResult;
    suggestedMapping: ColumnMappingConfig;
    appliedMapping: ColumnMappingConfig;
  } {
    let parsed: TabularParseResult;
    if (input.format === 'csv') {
      if (!input.csvText) {
        throw new Error('Conteúdo csvText é obrigatório para formato CSV.');
      }
      parsed = parseCsvContent(input.csvText, input.delimiter);
    } else {
      if (!input.xlsxBase64) {
        throw new Error('Conteúdo xlsxBase64 é obrigatório para formato XLSX.');
      }
      const cleaned = input.xlsxBase64.replace(/^data:[^;]+;base64,/, '').trim();
      const buffer = Buffer.from(cleaned, 'base64');
      parsed = parseXlsxBuffer(buffer, input.sheetName);
    }

    const suggestedMapping = autoDetectColumnMapping(parsed.headers, input.expectedDrawnCount);
    const appliedMapping: ColumnMappingConfig = {
      contestNumberColumn:
        input.columnMapping?.contestNumberColumn ?? suggestedMapping.contestNumberColumn,
      drawDateColumn: input.columnMapping?.drawDateColumn ?? suggestedMapping.drawDateColumn,
      numberColumns:
        input.columnMapping?.numberColumns && input.columnMapping.numberColumns.length > 0
          ? input.columnMapping.numberColumns
          : suggestedMapping.numberColumns,
      numbersCombinedColumn:
        input.columnMapping?.numbersCombinedColumn ?? suggestedMapping.numbersCombinedColumn,
      tierColumns:
        input.columnMapping?.tierColumns && input.columnMapping.tierColumns.length > 0
          ? input.columnMapping.tierColumns
          : suggestedMapping.tierColumns,
    };

    return { parsed, suggestedMapping, appliedMapping };
  }

  normalizeTabularRow(
    row: Record<string, string>,
    rowIndex: number,
    lotteryCode: string,
    mapping: ColumnMappingConfig,
    collectedAt = new Date(),
    sourceNameLabel = 'importacao-tabular'
  ): NormalizedContestInput {
    if (!mapping.contestNumberColumn || !(mapping.contestNumberColumn in row)) {
      throw new Error('Coluna do número do concurso não mapeada ou ausente no arquivo.');
    }
    const contestRaw = row[mapping.contestNumberColumn]?.trim();
    if (!contestRaw || !/^\d+$/.test(contestRaw)) {
      throw new Error(`Linha ${rowIndex}: número do concurso inválido ("${contestRaw ?? ''}").`);
    }
    const contestNumber = Number(contestRaw);

    const drawDateRaw = mapping.drawDateColumn ? row[mapping.drawDateColumn]?.trim() ?? null : null;
    const drawDate = parseBrazilianOrIsoDate(drawDateRaw);

    let numbers: number[] = [];
    if (mapping.numberColumns && mapping.numberColumns.length > 0) {
      for (const col of mapping.numberColumns) {
        const cell = row[col]?.trim() ?? '';
        if (!/^\d+$/.test(cell)) {
          throw new Error(`Linha ${rowIndex}: valor inválido na coluna "${col}" ("${cell}").`);
        }
        numbers.push(Number(cell));
      }
    } else if (mapping.numbersCombinedColumn && mapping.numbersCombinedColumn in row) {
      numbers = parseCombinedNumbers(row[mapping.numbersCombinedColumn] ?? '');
    } else {
      throw new Error('Nenhuma coluna de dezenas sorteada mapeada.');
    }

    const prizeTiers: NormalizedPrizeTierInput[] = [];
    if (mapping.tierColumns) {
      for (const tc of mapping.tierColumns) {
        const winnersRaw = tc.winnersColumn ? row[tc.winnersColumn]?.trim() ?? '0' : '0';
        const winnersCount = /^\d+$/.test(winnersRaw.replace(/\./g, ''))
          ? Number(winnersRaw.replace(/\./g, ''))
          : 0;
        const prizeAmountCents = tc.prizeAmountColumn
          ? parseMoneyToCents(row[tc.prizeAmountColumn])
          : 0;
        prizeTiers.push({
          tierName: tc.tierName,
          tierOrder: tc.tierOrder,
          winnersCount,
          prizeAmountCents,
        });
      }
    }

    const sourceUrl = `local://admin/import/${sourceNameLabel}`;
    const rawContentHash = computeContestContentHash({
      lotteryCode,
      contestNumber,
      drawDate,
      numbers,
      prizeTiers,
    });

    return {
      contestNumber,
      drawDate,
      drawDateRaw,
      numbers,
      prizeTiers,
      sourceUrl,
      collectedAt,
      rawContentHash,
      rawPayload: row,
      rawRowIndex: rowIndex,
    };
  }

  previewImport(input: TabularParseInput & { lotteryCode: string }): TabularPreviewResult {
    const { parsed, suggestedMapping, appliedMapping } = this.parseTabularSource(input);
    const sampleRows = parsed.rows.slice(0, 10);
    const parsedContestsPreview: NormalizedContestInput[] = [];
    const parseErrors: Array<{ rowIndex: number; message: string }> = [];
    const now = new Date();

    for (let i = 0; i < Math.min(parsed.rows.length, 25); i++) {
      try {
        parsedContestsPreview.push(
          this.normalizeTabularRow(parsed.rows[i], i + 2, input.lotteryCode, appliedMapping, now)
        );
      } catch (err) {
        parseErrors.push({
          rowIndex: i + 2,
          message: err instanceof Error ? err.message : 'Erro ao interpretar linha.',
        });
      }
    }

    return {
      format: input.format,
      headers: parsed.headers,
      totalRows: parsed.totalRawRows,
      suggestedMapping,
      appliedMapping,
      sampleRows,
      parsedContestsPreview,
      parseErrors,
    };
  }

  extractAllNormalized(
    input: TabularParseInput & { lotteryCode: string; fileName?: string }
  ): ProviderFetchResult & { appliedMapping: ColumnMappingConfig; headers: string[] } {
    const { parsed, appliedMapping } = this.parseTabularSource(input);
    const contests: NormalizedContestInput[] = [];
    const errors: ProviderFetchResult['errors'] = [];
    const collectedAt = new Date();
    const label = input.fileName ? encodeURIComponent(input.fileName) : input.format;

    for (let i = 0; i < parsed.rows.length; i++) {
      const rowIndex = i + 2;
      try {
        contests.push(
          this.normalizeTabularRow(
            parsed.rows[i],
            rowIndex,
            input.lotteryCode,
            appliedMapping,
            collectedAt,
            label
          )
        );
      } catch (err) {
        errors.push({
          rowIndex,
          message: err instanceof Error ? err.message : 'Erro ao processar linha tabular.',
        });
      }
    }

    return {
      contests,
      warnings: [],
      errors,
      appliedMapping,
      headers: parsed.headers,
    };
  }

  normalizeContest(raw: unknown, lotteryCode: string, collectedAt = new Date()): NormalizedContestInput {
    const obj = raw as { row: Record<string, string>; mapping: ColumnMappingConfig; rowIndex?: number };
    return this.normalizeTabularRow(obj.row, obj.rowIndex ?? 1, lotteryCode, obj.mapping, collectedAt);
  }

  async fetchLatestContest(): Promise<NormalizedContestInput | null> {
    throw new Error('Importador tabular opera apenas sobre arquivos CSV/XLSX enviados pelo administrador.');
  }

  async fetchContestByNumber(): Promise<NormalizedContestInput | null> {
    throw new Error('Importador tabular opera apenas sobre arquivos CSV/XLSX enviados pelo administrador.');
  }

  async fetchContestRange(): Promise<ProviderFetchResult> {
    throw new Error('Importador tabular opera apenas sobre arquivos CSV/XLSX enviados pelo administrador.');
  }

  async fetchHistoricalDataset(): Promise<ProviderFetchResult> {
    throw new Error('Importador tabular opera apenas sobre arquivos CSV/XLSX enviados pelo administrador.');
  }
}

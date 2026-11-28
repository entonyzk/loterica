export interface TabularParseResult {
  headers: string[];
  rows: Record<string, string>[];
  delimiter: string;
  totalRawRows: number;
}

export interface ColumnMappingConfig {
  contestNumberColumn?: string;
  drawDateColumn?: string;
  numberColumns?: string[];
  numbersCombinedColumn?: string;
  tierColumns?: Array<{
    tierName: string;
    tierOrder: number;
    winnersColumn?: string;
    prizeAmountColumn?: string;
  }>;
}

export const MAX_TABULAR_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_TABULAR_ROWS = 25_000;

export function detectCsvDelimiter(headerLine: string): string {
  const candidates = [';', ',', '\t'] as const;
  let best = ';';
  let bestCount = -1;
  for (const delim of candidates) {
    let count = 0;
    let inQuotes = false;
    for (let i = 0; i < headerLine.length; i++) {
      const ch = headerLine[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if (ch === delim && !inQuotes) count++;
    }
    if (count > bestCount) {
      bestCount = count;
      best = delim;
    }
  }
  return bestCount > 0 ? best : ',';
}

export function splitDelimitedRecords(input: string, delimiter: string): string[][] {
  const clean = input.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentField.trim());
      currentField = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell.length > 0)) {
        records.push(currentRow);
      }
      currentRow = [];
      currentField = '';
      if (records.length > MAX_TABULAR_ROWS + 1) {
        throw new Error(`Arquivo CSV excede o limite máximo de ${MAX_TABULAR_ROWS} linhas.`);
      }
    } else if (ch === '\n') {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell.length > 0)) {
        records.push(currentRow);
      }
      currentRow = [];
      currentField = '';
      if (records.length > MAX_TABULAR_ROWS + 1) {
        throw new Error(`Arquivo CSV excede o limite máximo de ${MAX_TABULAR_ROWS} linhas.`);
      }
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    if (currentRow.some((cell) => cell.length > 0)) {
      records.push(currentRow);
    }
  }

  return records;
}

export function parseCsvContent(content: string, explicitDelimiter?: string): TabularParseResult {
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new Error('Arquivo CSV vazio.');
  }
  const byteSize = Buffer.byteLength(content, 'utf8');
  if (byteSize > MAX_TABULAR_UPLOAD_BYTES) {
    throw new Error(`Arquivo CSV excede o limite máximo de ${MAX_TABULAR_UPLOAD_BYTES / (1024 * 1024)} MB.`);
  }

  const firstNewline = content.search(/\r?\n/);
  const firstLine = (firstNewline >= 0 ? content.slice(0, firstNewline) : content).replace(/^\uFEFF/, '');
  const delimiter = explicitDelimiter && explicitDelimiter.length === 1
    ? explicitDelimiter
    : detectCsvDelimiter(firstLine);

  const records = splitDelimitedRecords(content, delimiter);
  if (records.length < 2) {
    throw new Error('CSV precisa conter linha de cabeçalho e ao menos uma linha de dados.');
  }

  const rawHeaders = records[0];
  const seenHeaders = new Map<string, number>();
  const headers = rawHeaders.map((h, idx) => {
    const base = h.trim() || `col_${idx + 1}`;
    const count = seenHeaders.get(base) ?? 0;
    seenHeaders.set(base, count + 1);
    return count === 0 ? base : `${base}_${count + 1}`;
  });

  const rows: Record<string, string>[] = [];
  for (let r = 1; r < records.length; r++) {
    const line = records[r];
    if (line.every((cell) => cell.trim() === '')) continue;
    const rowObj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      rowObj[headers[c]] = (line[c] ?? '').trim();
    }
    rows.push(rowObj);
  }

  if (rows.length === 0) {
    throw new Error('Nenhuma linha de dados válida encontrada no CSV.');
  }

  return {
    headers,
    rows,
    delimiter,
    totalRawRows: rows.length,
  };
}

export function normalizeHeaderKey(header: string): string {
  return header
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function autoDetectColumnMapping(
  headers: string[],
  expectedDrawnCount?: number
): ColumnMappingConfig {
  const normPairs = headers.map((h) => ({ raw: h, norm: normalizeHeaderKey(h) }));

  const contestCol =
    normPairs.find((p) => p.norm === 'concurso' || p.norm === 'contest' || p.norm === 'contest_number' || p.norm === 'numero_concurso')
      ?.raw ??
    normPairs.find((p) => p.norm.includes('concurso'))?.raw;

  const dateCol =
    normPairs.find(
      (p) =>
        p.norm === 'data_do_sorteio' ||
        p.norm === 'data_sorteio' ||
        p.norm === 'draw_date' ||
        p.norm === 'data'
    )?.raw ??
    normPairs.find((p) => p.norm.includes('data') && p.norm.includes('sorteio'))?.raw;

  const combinedCol = normPairs.find(
    (p) =>
      p.norm === 'dezenas' ||
      p.norm === 'numeros' ||
      p.norm === 'resultado' ||
      p.norm === 'numbers'
  )?.raw;

  const ballMatches = normPairs
    .map((p) => {
      const m = p.norm.match(/^(?:bola|dezena|numero|n|b)_?(\d+)$/);
      return m ? { raw: p.raw, order: Number(m[1]) } : null;
    })
    .filter((item): item is { raw: string; order: number } => item !== null)
    .sort((a, b) => a.order - b.order);

  const numberColumns =
    expectedDrawnCount && ballMatches.length >= expectedDrawnCount
      ? ballMatches.slice(0, expectedDrawnCount).map((b) => b.raw)
      : ballMatches.map((b) => b.raw);

  // Detecta faixas de premiação comuns nas planilhas da Caixa (ex.: Ganhadores 6 acertos / Rateio 6 acertos)
  const tierColumns: NonNullable<ColumnMappingConfig['tierColumns']> = [];
  const acertosRegex = /(?:ganhadores|vencedores|acertos)_?(\d+)_?(?:acertos)?/;
  const seenHits = new Set<number>();

  for (const pair of normPairs) {
    if (pair.norm.includes('ganhadores') || pair.norm.includes('vencedores')) {
      const numMatch = pair.norm.match(/(\d+)/);
      if (!numMatch) continue;
      const hits = Number(numMatch[1]);
      if (seenHits.has(hits)) continue;
      seenHits.add(hits);
      const rateioCol = normPairs.find(
        (p) =>
          (p.norm.includes('rateio') || p.norm.includes('premio') || p.norm.includes('valor')) &&
          p.norm.includes(String(hits))
      )?.raw;
      tierColumns.push({
        tierName: `${hits} acertos`,
        tierOrder: tierColumns.length + 1,
        winnersColumn: pair.raw,
        prizeAmountColumn: rateioCol,
      });
    } else if (acertosRegex.test(pair.norm) && !pair.norm.includes('rateio')) {
      const m = pair.norm.match(/(\d+)/);
      if (!m) continue;
      const hits = Number(m[1]);
      if (seenHits.has(hits)) continue;
      seenHits.add(hits);
      tierColumns.push({
        tierName: `${hits} acertos`,
        tierOrder: tierColumns.length + 1,
        winnersColumn: pair.raw,
      });
    }
  }

  return {
    contestNumberColumn: contestCol,
    drawDateColumn: dateCol,
    numberColumns: numberColumns.length > 0 ? numberColumns : undefined,
    numbersCombinedColumn: numberColumns.length === 0 ? combinedCol : undefined,
    tierColumns: tierColumns.length > 0 ? tierColumns : undefined,
  };
}

export function parseBrazilianOrIsoDate(raw: string | undefined | null): Date | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // DD/MM/YYYY or DD-MM-YYYY
  const brMatch = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (brMatch) {
    const day = Number(brMatch[1]);
    const month = Number(brMatch[2]);
    const year = Number(brMatch[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const d = new Date(Date.UTC(year, month - 1, day, 20, 0, 0, 0));
    if (
      d.getUTCFullYear() !== year ||
      d.getUTCMonth() !== month - 1 ||
      d.getUTCDate() !== day
    ) {
      return null;
    }
    return d;
  }

  // YYYY-MM-DD or ISO-8601
  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const parsed = trimmed.length === 10
      ? new Date(Date.UTC(year, month - 1, day, 20, 0, 0, 0))
      : new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) return null;
    return parsed;
  }

  return null;
}

export function parseMoneyToCents(raw: string | undefined | null): number {
  if (!raw) return 0;
  let cleaned = raw.trim().replace(/^R\$\s*/i, '').replace(/\s+/g, '');
  if (!cleaned || cleaned === '-') return 0;

  // Se tem vírgula decimal estilo pt-BR (ex: 1.234,56)
  if (cleaned.includes(',')) {
    cleaned = cleaned.replace(/\./g, '').replace(',', '.');
  }
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 100);
}

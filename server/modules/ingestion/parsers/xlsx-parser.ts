import { deflateRawSync, inflateRawSync } from 'node:zlib';
import {
  MAX_TABULAR_ROWS,
  MAX_TABULAR_UPLOAD_BYTES,
  type TabularParseResult,
} from './csv-parser.ts';

/**
 * Leitor OOXML (.xlsx) nativo em Node.js usando `node:zlib`, sem dependências externas
 * vulneráveis (evita CVEs conhecidos da biblioteca legada `xlsx` 0.18.5).
 *
 * Controles de segurança embutidos:
 * - Limite máximo de upload compactado: 5 MB
 * - Limite máximo de entradas ZIP: 200
 * - Limite máximo descomprimido total: 25 MB (proteção anti ZIP-bomb)
 * - Bloqueio de path traversal em nomes de entrada ZIP
 */
const MAX_ZIP_ENTRIES = 200;
const MAX_UNCOMPRESSED_BYTES = 25 * 1024 * 1024;
const MAX_SINGLE_ENTRY_BYTES = 15 * 1024 * 1024;

interface ZipEntryRecord {
  fileName: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&amp;/g, '&');
}

function encodeXmlEntities(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function extractZipEntries(zipBuffer: Buffer): Map<string, Buffer> {
  if (zipBuffer.length > MAX_TABULAR_UPLOAD_BYTES) {
    throw new Error(
      `Arquivo XLSX excede o limite máximo de ${MAX_TABULAR_UPLOAD_BYTES / (1024 * 1024)} MB.`
    );
  }
  if (zipBuffer.length < 22) {
    throw new Error('Arquivo XLSX inválido ou corrompido (assinatura ZIP ausente).');
  }

  // Localiza End of Central Directory (0x06054b50) nos últimos 65KB
  const minOffset = Math.max(0, zipBuffer.length - 65557);
  let eocdOffset = -1;
  for (let i = zipBuffer.length - 22; i >= minOffset; i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Arquivo XLSX inválido: diretório central ZIP não encontrado.');
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const centralDirSize = zipBuffer.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error('Arquivo XLSX rejeitado: quantidade excessiva de entradas internas.');
  }
  if (centralDirOffset + centralDirSize > eocdOffset) {
    throw new Error('Arquivo XLSX corrompido: limites de diretório central inválidos.');
  }

  const records: ZipEntryRecord[] = [];
  let cursor = centralDirOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > zipBuffer.length || zipBuffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('Arquivo XLSX corrompido: entrada de diretório central inválida.');
    }
    const compressionMethod = zipBuffer.readUInt16LE(cursor + 10);
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
    const fileNameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42);
    const fileName = zipBuffer.subarray(cursor + 46, cursor + 46 + fileNameLen).toString('utf8');

    if (fileName.includes('..') || fileName.startsWith('/')) {
      throw new Error('Arquivo XLSX rejeitado por caminho de entrada inseguro.');
    }
    if (uncompressedSize > MAX_SINGLE_ENTRY_BYTES) {
      throw new Error('Arquivo XLSX rejeitado: entrada interna excede limite de tamanho.');
    }

    records.push({
      fileName,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    cursor += 46 + fileNameLen + extraLen + commentLen;
  }

  let totalUncompressed = 0;
  const entries = new Map<string, Buffer>();

  for (const rec of records) {
    const lh = rec.localHeaderOffset;
    if (lh + 30 > zipBuffer.length || zipBuffer.readUInt32LE(lh) !== 0x04034b50) {
      throw new Error(`Cabeçalho ZIP local inválido para ${rec.fileName}.`);
    }
    const lhFileNameLen = zipBuffer.readUInt16LE(lh + 26);
    const lhExtraLen = zipBuffer.readUInt16LE(lh + 28);
    const dataStart = lh + 30 + lhFileNameLen + lhExtraLen;
    const dataEnd = dataStart + rec.compressedSize;
    if (dataEnd > zipBuffer.length) {
      throw new Error(`Dados comprimidos truncados em ${rec.fileName}.`);
    }
    const compressedSlice = zipBuffer.subarray(dataStart, dataEnd);

    let raw: Buffer;
    if (rec.compressionMethod === 0) {
      raw = Buffer.from(compressedSlice);
    } else if (rec.compressionMethod === 8) {
      raw = inflateRawSync(compressedSlice, { maxOutputLength: MAX_SINGLE_ENTRY_BYTES });
    } else {
      throw new Error(`Método de compressão ZIP não suportado (${rec.compressionMethod}) em ${rec.fileName}.`);
    }

    totalUncompressed += raw.length;
    if (totalUncompressed > MAX_UNCOMPRESSED_BYTES) {
      throw new Error('Arquivo XLSX excede o orçamento máximo descomprimido (proteção ZIP-bomb).');
    }
    entries.set(rec.fileName, raw);
  }

  return entries;
}

function parseSharedStrings(xml: string | undefined): string[] {
  if (!xml) return [];
  const result: string[] = [];
  const siRegex = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const inner = siMatch[1];
    const tRegex = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    let combined = '';
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRegex.exec(inner)) !== null) {
      combined += decodeXmlEntities(tMatch[1]);
    }
    result.push(combined);
  }
  return result;
}

function parseDateStyleIndices(stylesXml: string | undefined): Set<number> {
  const dateStyleIndices = new Set<number>();
  if (!stylesXml) return dateStyleIndices;

  const customDateNumFmtIds = new Set<number>();
  const numFmtRegex = /<numFmt\s+[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g;
  let nfMatch: RegExpExecArray | null;
  while ((nfMatch = numFmtRegex.exec(stylesXml)) !== null) {
    const id = Number(nfMatch[1]);
    const code = nfMatch[2].toLowerCase().replace(/"[^"]*"/g, '');
    if (/[dy]/.test(code) && !/h:m/.test(code.replace(/[dmy]/g, ''))) {
      customDateNumFmtIds.add(id);
    } else if (code.includes('dd') && code.includes('mm')) {
      customDateNumFmtIds.add(id);
    }
  }

  const cellXfsMatch = stylesXml.match(/<cellXfs(?:\s[^>]*)?>([\s\S]*?)<\/cellXfs>/);
  if (!cellXfsMatch) return dateStyleIndices;

  const xfRegex = /<xf\b([^>]*)\/?>/g;
  let xfMatch: RegExpExecArray | null;
  let idx = 0;
  while ((xfMatch = xfRegex.exec(cellXfsMatch[1])) !== null) {
    const attrs = xfMatch[1];
    const numFmtIdMatch = attrs.match(/numFmtId="(\d+)"/);
    if (numFmtIdMatch) {
      const numFmtId = Number(numFmtIdMatch[1]);
      if ((numFmtId >= 14 && numFmtId <= 22) || customDateNumFmtIds.has(numFmtId)) {
        dateStyleIndices.add(idx);
      }
    }
    idx++;
  }

  return dateStyleIndices;
}

function excelSerialToIsoDate(serial: number): string {
  // Excel epoch: 1899-12-30 (accounts for Excel 1900 leap year bug)
  const wholeDays = Math.floor(serial);
  const utcMs = Date.UTC(1899, 11, 30) + wholeDays * 86_400_000;
  const d = new Date(utcMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function columnLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function parseAttributes(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z0-9_:]+)="([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = attrRegex.exec(attrStr)) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[2]);
  }
  return attrs;
}

function resolveFirstWorksheetPath(entries: Map<string, Buffer>, sheetName?: string): string {
  const wbXml = entries.get('xl/workbook.xml')?.toString('utf8');
  const relsXml = entries.get('xl/_rels/workbook.xml.rels')?.toString('utf8');

  if (wbXml && relsXml) {
    const sheets: Array<{ name: string; rId: string }> = [];
    const sheetRegex = /<sheet\b([^>]*)\/?>/g;
    let sm: RegExpExecArray | null;
    while ((sm = sheetRegex.exec(wbXml)) !== null) {
      const attrs = parseAttributes(sm[1]);
      if (attrs['r:id']) {
        sheets.push({ name: attrs.name ?? '', rId: attrs['r:id'] });
      }
    }

    const relMap = new Map<string, string>();
    const relRegex = /<Relationship\b([^>]*)\/?>/g;
    let rm: RegExpExecArray | null;
    while ((rm = relRegex.exec(relsXml)) !== null) {
      const attrs = parseAttributes(rm[1]);
      if (attrs.Id && attrs.Target) {
        const target = attrs.Target.replace(/^\/+/, '');
        relMap.set(attrs.Id, target.startsWith('xl/') ? target : `xl/${target}`);
      }
    }

    const chosen = sheetName
      ? sheets.find((s) => s.name.toLowerCase() === sheetName.toLowerCase())
      : sheets[0];
    if (chosen && relMap.has(chosen.rId)) {
      const p = relMap.get(chosen.rId)!;
      if (entries.has(p)) return p;
    }
  }

  for (const key of entries.keys()) {
    if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(key)) {
      return key;
    }
  }

  throw new Error('Planilha (worksheet XML) não encontrada dentro do arquivo XLSX.');
}

export function parseXlsxBuffer(buffer: Buffer, sheetName?: string): TabularParseResult {
  const entries = extractZipEntries(buffer);
  const sharedStrings = parseSharedStrings(entries.get('xl/sharedStrings.xml')?.toString('utf8'));
  const dateStyleIndices = parseDateStyleIndices(entries.get('xl/styles.xml')?.toString('utf8'));
  const sheetPath = resolveFirstWorksheetPath(entries, sheetName);
  const sheetXml = entries.get(sheetPath)?.toString('utf8');

  if (!sheetXml) {
    throw new Error('Conteúdo XML da planilha XLSX está vazio.');
  }

  const rawRows: string[][] = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    if (rawRows.length > MAX_TABULAR_ROWS + 1) {
      throw new Error(`Planilha XLSX excede o limite máximo de ${MAX_TABULAR_ROWS} linhas.`);
    }

    const rowCells: string[] = [];
    const cellRegex = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch: RegExpExecArray | null;
    let fallbackCol = 0;

    while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
      const attrs = parseAttributes(cellMatch[1]);
      const inner = cellMatch[2] ?? '';
      const refMatch = attrs.r?.match(/^([A-Z]+)(\d+)$/i);
      const colIndex = refMatch ? columnLettersToIndex(refMatch[1].toUpperCase()) : fallbackCol;
      fallbackCol = colIndex + 1;

      const cellType = attrs.t ?? '';
      const styleIdx = attrs.s ? Number(attrs.s) : -1;
      let val = '';

      if (cellType === 'inlineStr') {
        const tMatch = inner.match(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/);
        val = tMatch ? decodeXmlEntities(tMatch[1]) : '';
      } else {
        const vMatch = inner.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/);
        const rawV = vMatch ? decodeXmlEntities(vMatch[1]) : '';
        if (cellType === 's') {
          const ssIdx = Number(rawV);
          val = Number.isInteger(ssIdx) && ssIdx >= 0 && ssIdx < sharedStrings.length
            ? sharedStrings[ssIdx]
            : '';
        } else if (cellType === 'str' || cellType === 'e') {
          val = rawV;
        } else if (cellType === 'b') {
          val = rawV === '1' ? 'TRUE' : 'FALSE';
        } else if (rawV !== '' && dateStyleIndices.has(styleIdx)) {
          const serial = Number(rawV);
          val = Number.isFinite(serial) && serial > 0 ? excelSerialToIsoDate(serial) : rawV;
        } else {
          val = rawV;
        }
      }

      while (rowCells.length <= colIndex) rowCells.push('');
      rowCells[colIndex] = val.trim();
    }

    if (rowCells.some((c) => c.length > 0)) {
      rawRows.push(rowCells);
    }
  }

  if (rawRows.length < 2) {
    throw new Error('XLSX precisa conter linha de cabeçalho e ao menos uma linha de dados.');
  }

  const maxCols = rawRows.reduce((max, r) => Math.max(max, r.length), 0);
  const rawHeaders = Array.from({ length: maxCols }, (_v, idx) => rawRows[0][idx] ?? '');
  const seenHeaders = new Map<string, number>();
  const headers = rawHeaders.map((h, idx) => {
    const base = h.trim() || `col_${idx + 1}`;
    const count = seenHeaders.get(base) ?? 0;
    seenHeaders.set(base, count + 1);
    return count === 0 ? base : `${base}_${count + 1}`;
  });

  const rows: Record<string, string>[] = [];
  for (let r = 1; r < rawRows.length; r++) {
    const line = rawRows[r];
    if (line.every((c) => c.trim() === '')) continue;
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = (line[c] ?? '').trim();
    }
    rows.push(obj);
  }

  if (rows.length === 0) {
    throw new Error('Nenhuma linha de dados válida encontrada na planilha XLSX.');
  }

  return {
    headers,
    rows,
    delimiter: 'xlsx',
    totalRawRows: rows.length,
  };
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function colIndexToLetters(idx: number): string {
  let n = idx + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

/**
 * Construtor mínimo de arquivo `.xlsx` válido (OOXML) para templates administrativos e testes automatizados.
 */
export function buildMinimalXlsxBuffer(
  rows: Array<Array<string | number>>,
  sheetName = 'Resultados'
): Buffer {
  const rowXml = rows
    .map((cells, rIdx) => {
      const rNum = rIdx + 1;
      const cellXml = cells
        .map((val, cIdx) => {
          const ref = `${colIndexToLetters(cIdx)}${rNum}`;
          if (typeof val === 'number' && Number.isFinite(val)) {
            return `<c r="${ref}"><v>${val}</v></c>`;
          }
          return `<c r="${ref}" t="inlineStr"><is><t>${encodeXmlEntities(String(val))}</t></is></c>`;
        })
        .join('');
      return `<row r="${rNum}">${cellXml}</row>`;
    })
    .join('');

  const files: Array<{ name: string; content: Buffer }> = [
    {
      name: '[Content_Types].xml',
      content: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
          `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
          `<Default Extension="xml" ContentType="application/xml"/>` +
          `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
          `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
          `</Types>`,
        'utf8'
      ),
    },
    {
      name: '_rels/.rels',
      content: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
          `</Relationships>`,
        'utf8'
      ),
    },
    {
      name: 'xl/workbook.xml',
      content: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
          `<sheets><sheet name="${encodeXmlEntities(sheetName)}" sheetId="1" r:id="rId1"/></sheets>` +
          `</workbook>`,
        'utf8'
      ),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
          `</Relationships>`,
        'utf8'
      ),
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      content: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
          `<sheetData>${rowXml}</sheetData></worksheet>`,
        'utf8'
      ),
    },
  ];

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const compressed = deflateRawSync(file.content);
    const fileCrc = crc32(file.content);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(fileCrc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(file.content.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(fileCrc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(file.content.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

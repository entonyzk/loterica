import crypto from 'node:crypto';

export const CANONICALIZATION_VERSION = 'rfc8785-jcs-v1';
export const SIMULATION_SUMMARY_MAX_BYTES = 16_384; // 16 KiB
export const SIMULATION_PAYLOAD_MAX_BYTES = 2_097_152; // 2 MiB
export const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;

export class CanonicalJsonError extends Error {
  public readonly code:
    | 'INVALID_JSON_VALUE'
    | 'PAYLOAD_NOT_OBJECT'
    | 'PAYLOAD_TOO_LARGE'
    | 'SUMMARY_TOO_LARGE';

  constructor(
    code:
      | 'INVALID_JSON_VALUE'
      | 'PAYLOAD_NOT_OBJECT'
      | 'PAYLOAD_TOO_LARGE'
      | 'SUMMARY_TOO_LARGE',
    message: string
  ) {
    super(message);
    this.name = 'CanonicalJsonError';
    this.code = code;
  }
}

export interface CanonicalDigestResult {
  canonicalJson: string;
  sha256: string;
  bytes: number;
  canonicalizationVersion: string;
}

/**
 * Serialização canônica conforme RFC 8785 (JSON Canonicalization Scheme — JCS):
 * - UTF-8 sem BOM, sem espaços redundantes.
 * - Chaves de objetos ordenadas lexicograficamente por unidades de código UTF-16.
 * - Arrays preservam estritamente sua ordem original.
 * - `-0` normalizado para `0`; `NaN`, `Infinity`, `-Infinity`, `undefined`, `bigint`,
 *   `symbol` e `function` são estritamente rejeitados.
 */
function serializeJcs(value: unknown, path: string): string {
  if (value === null) {
    return 'null';
  }

  const kind = typeof value;

  if (kind === 'boolean') {
    return value ? 'true' : 'false';
  }

  if (kind === 'number') {
    const num = value as number;
    if (!Number.isFinite(num)) {
      throw new CanonicalJsonError(
        'INVALID_JSON_VALUE',
        `Valor numérico não finito em "${path}" não é permitido na canonicalização RFC 8785.`
      );
    }
    return Object.is(num, -0) ? '0' : JSON.stringify(num);
  }

  if (kind === 'string') {
    return JSON.stringify(value);
  }

  if (kind === 'undefined' || kind === 'bigint' || kind === 'symbol' || kind === 'function') {
    throw new CanonicalJsonError(
      'INVALID_JSON_VALUE',
      `Tipo não suportado (${kind}) em "${path}" na canonicalização RFC 8785.`
    );
  }

  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (let i = 0; i < value.length; i += 1) {
      parts.push(serializeJcs(value[i], `${path}[${i}]`));
    }
    return `[${parts.join(',')}]`;
  }

  if (kind === 'object') {
    const record = value as Record<string, unknown>;
    const proto = Object.getPrototypeOf(record);
    if (proto !== Object.prototype && proto !== null) {
      throw new CanonicalJsonError(
        'INVALID_JSON_VALUE',
        `Objeto não plano encontrado em "${path}" na canonicalização RFC 8785.`
      );
    }
    // RFC 8785 Seção 3.2.3: ordenação lexicográfica por unidades de código UTF-16.
    const keys = Object.keys(record).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const entries: string[] = [];
    for (const key of keys) {
      const propValue = record[key];
      if (propValue === undefined) {
        throw new CanonicalJsonError(
          'INVALID_JSON_VALUE',
          `Propriedade "${path}.${key}" possui valor undefined, não permitido na canonicalização RFC 8785.`
        );
      }
      entries.push(`${JSON.stringify(key)}:${serializeJcs(propValue, `${path}.${key}`)}`);
    }
    return `{${entries.join(',')}}`;
  }

  throw new CanonicalJsonError(
    'INVALID_JSON_VALUE',
    `Valor inválido encontrado em "${path}" na canonicalização RFC 8785.`
  );
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function canonicalizeJson(value: unknown): string {
  return serializeJcs(value, '$');
}

export function sha256Hex(canonicalUtf8Text: string): string {
  return crypto.createHash('sha256').update(canonicalUtf8Text, 'utf8').digest('hex');
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (!SHA256_HEX_REGEX.test(a) || !SHA256_HEX_REGEX.test(b)) {
    return false;
  }
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Valida e calcula o digest SHA-256 integral (RFC 8785 JCS) de `result_payload`
 * antes de qualquer gravação no PostgreSQL, aplicando obrigatoriamente o limite
 * de aplicação de 2 MiB (2.097.152 bytes UTF-8 canônicos).
 */
export function computeCanonicalPayloadDigest(
  payload: unknown,
  maxBytes: number = SIMULATION_PAYLOAD_MAX_BYTES
): CanonicalDigestResult {
  if (!isPlainObject(payload)) {
    throw new CanonicalJsonError(
      'PAYLOAD_NOT_OBJECT',
      'result_payload deve ser um objeto JSON válido.'
    );
  }

  const canonicalJson = canonicalizeJson(payload);
  const bytes = Buffer.byteLength(canonicalJson, 'utf8');

  if (bytes <= 0) {
    throw new CanonicalJsonError(
      'INVALID_JSON_VALUE',
      'result_payload canonicalizado não pode ser vazio.'
    );
  }

  if (bytes > maxBytes) {
    throw new CanonicalJsonError(
      'PAYLOAD_TOO_LARGE',
      `result_payload excede o limite de aplicação permitido (${bytes} bytes > ${maxBytes} bytes).`
    );
  }

  return {
    canonicalJson,
    sha256: sha256Hex(canonicalJson),
    bytes,
    canonicalizationVersion: CANONICALIZATION_VERSION,
  };
}

/**
 * Valida obrigatoriamente o tamanho canônico UTF-8 de `summary_results` (máximo 16 KiB)
 * no servidor antes da persistência.
 */
export function validateSummaryResultsSize(
  summary: unknown,
  maxBytes: number = SIMULATION_SUMMARY_MAX_BYTES
): { canonicalJson: string; bytes: number } {
  if (!isPlainObject(summary)) {
    throw new CanonicalJsonError(
      'PAYLOAD_NOT_OBJECT',
      'summary_results deve ser um objeto JSON válido.'
    );
  }

  const canonicalJson = canonicalizeJson(summary);
  const bytes = Buffer.byteLength(canonicalJson, 'utf8');

  if (bytes > maxBytes) {
    throw new CanonicalJsonError(
      'SUMMARY_TOO_LARGE',
      `summary_results excede o limite de aplicação permitido (${bytes} bytes > ${maxBytes} bytes).`
    );
  }

  return { canonicalJson, bytes };
}

/**
 * Verifica integridade histórica de um payload persistido usando comparação em tempo constante.
 */
export function verifyPayloadIntegrity(
  payload: unknown,
  expectedSha256: string,
  expectedBytes: number
): { valid: boolean; reason?: string; actualSha256?: string; actualBytes?: number } {
  if (!SHA256_HEX_REGEX.test(expectedSha256)) {
    return { valid: false, reason: 'EXPECTED_SHA256_INVALID_FORMAT' };
  }
  if (!Number.isInteger(expectedBytes) || expectedBytes <= 0 || expectedBytes > SIMULATION_PAYLOAD_MAX_BYTES) {
    return { valid: false, reason: 'EXPECTED_BYTES_INVALID' };
  }

  try {
    const digest = computeCanonicalPayloadDigest(payload, SIMULATION_PAYLOAD_MAX_BYTES);
    if (digest.bytes !== expectedBytes) {
      return {
        valid: false,
        reason: 'BYTE_LENGTH_MISMATCH',
        actualSha256: digest.sha256,
        actualBytes: digest.bytes,
      };
    }
    if (!timingSafeEqualHex(digest.sha256, expectedSha256)) {
      return {
        valid: false,
        reason: 'SHA256_MISMATCH',
        actualSha256: digest.sha256,
        actualBytes: digest.bytes,
      };
    }
    return {
      valid: true,
      actualSha256: digest.sha256,
      actualBytes: digest.bytes,
    };
  } catch (error) {
    return {
      valid: false,
      reason: error instanceof Error ? error.message : 'CANONICALIZATION_FAILED',
    };
  }
}

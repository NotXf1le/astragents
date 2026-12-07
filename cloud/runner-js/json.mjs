// Small, runtime-neutral JSON and byte helpers shared by the private runner
// pipeline.  This file deliberately has no Node imports: the same module is
// bundled into the Cloudflare replay Worker.

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort((a, b) => compareText(a, b))
      .map((key) => [key, canonical(value[key])]));
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error('JSON_NON_FINITE');
  }
  return value;
}

export function compareText(left, right) {
  const a = Array.from(String(left), (value) => value.codePointAt(0));
  const b = Array.from(String(right), (value) => value.codePointAt(0));
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return a.length - b.length;
}

export function stableJson(value) {
  return JSON.stringify(canonical(value));
}

export function jsonBytes(value, { pretty = true } = {}) {
  return encoder.encode(`${pretty ? JSON.stringify(value, null, 2) : stableJson(value)}\n`);
}

export function utf8(value) {
  return encoder.encode(value);
}

export function decodeUtf8(bytes) {
  return decoder.decode(bytes);
}

export function parseJsonBytes(bytes, label = 'JSON') {
  try {
    return JSON.parse(decodeUtf8(bytes));
  } catch {
    throw new Error(`${label.toUpperCase().replaceAll(/[^A-Z0-9]+/gu, '_')}_INVALID`);
  }
}

export async function sha256Hex(bytesOrText) {
  const bytes = typeof bytesOrText === 'string' ? utf8(bytesOrText) : bytesOrText;
  if (!(bytes instanceof Uint8Array)) throw new Error('SHA256_INPUT_INVALID');
  return hex(await globalThis.crypto.subtle.digest('SHA-256', bytes));
}

export function hex(value) {
  return Array.from(new Uint8Array(value), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function concatBytes(parts) {
  const output = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

export function finite(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const number = typeof value === 'string' && !value.trim() ? NaN : Number(value);
  return Number.isFinite(number) ? number : null;
}

export function integer(value) {
  if (typeof value === 'string' && !/^[+-]?\d+$/u.test(value.trim())) return null;
  const number = finite(value);
  return number === null ? null : Math.trunc(number);
}

export function positiveDifference(value) {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['t', 'true', '1', '+', 'positive'].includes(normalized)) return true;
    if (['f', 'false', '0', '-', 'negative'].includes(normalized)) return false;
  }
  return null;
}

export function safeJsonClone(value) {
  return JSON.parse(stableJson(value));
}

export function csvCell(value) {
  if (value === null || value === undefined) return '';
  // Python's csv.DictWriter stringifies list-valued fields as a structured
  // value.  String(array) would flatten the separators and silently change
  // epoch covariance data into a different CSV field layout.
  const text = Array.isArray(value) ? JSON.stringify(value) : String(value);
  return /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function csvBytes(rows, fields) {
  const lines = [fields.map(csvCell).join(',')];
  for (const row of rows) lines.push(fields.map((field) => csvCell(row[field])).join(','));
  return utf8(`${lines.join('\n')}\n`);
}

export function sortedPathNames(files, { include = () => true } = {}) {
  return [...files.keys()].filter(include).sort((left, right) => {
    const a = String(left).split('/');
    const b = String(right).split('/');
    for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
      const order = compareText(a[index], b[index]);
      if (order) return order;
    }
    return a.length - b.length;
  });
}

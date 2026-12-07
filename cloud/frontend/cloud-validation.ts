

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export const LOWERCASE_UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

export function requireNonNegativeInteger(value: unknown, message: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error(message);
  return value;
}

export function requirePositiveInteger(value: unknown, message: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error(message);
  return value;
}

export function requireHash(value: unknown, message: string): string {
  const result = requireString(value, message);
  if (!/^[a-f0-9]{64}$/u.test(result)) throw new Error(message);
  return result;
}

export function requireFiniteNumber(value: unknown, message: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(message);
  return value;
}

export function requireBoolean(value: unknown, message: string): boolean {
  if (typeof value !== 'boolean') throw new Error(message);
  return value;
}

export function requireDateString(value: unknown, message: string): string {
  const result = requireString(value, message);
  if (!Number.isFinite(Date.parse(result))) throw new Error(message);
  return result;
}

export function requireCanonicalUuid(value: unknown, message: string): string {
  const result = requireString(value, message);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(result)) {
    throw new Error(message);
  }
  return result;
}

export function requireUuid(value: unknown, message: string): string {
  const result = requireString(value, message);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(result)) {
    throw new Error(message);
  }
  return result;
}

export function requireString(value: unknown, message: string): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 256) throw new Error(message);
  return value;
}

export function requireRecord(value: unknown, message: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(message);
  return value;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function parseUuidList(value: unknown, message: string): string[] {
  if (!Array.isArray(value) || value.length > 200) throw new Error(message);
  return value.map((entry) => requireUuid(entry, message));
}

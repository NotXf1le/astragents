import { ApiError } from "../http/errors.js";

export const HASH = /^[a-f0-9]{64}$/u;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export const CANDID = /^(?:0|[1-9][0-9]{0,31})$/u;

const PACKET_ID = /^agpkt_[a-f0-9]{16}$/u;

export const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

export const CANONICAL_UTC_MILLISECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

export const LOWERCASE_UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

export function requireRecord(value: unknown, code: string, message: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ApiError(400, code, message);
  return value as Record<string, unknown>;
}

export function requireHash(value: unknown, code: string, message: string): string {
  if (typeof value !== "string" || !HASH.test(value)) throw new ApiError(400, code, message);
  return value;
}

export function requireUuid(value: unknown, code: string, message: string): string {
  if (typeof value !== "string" || !UUID.test(value)) throw new ApiError(400, code, message);
  return value.toLowerCase();
}

export function requirePacketId(value: unknown): string {
  if (typeof value !== "string" || !PACKET_ID.test(value)) throw new ApiError(400, "PACKET_ID_INVALID", "Packet identifier is invalid");
  return value;
}

export function requireCandid(value: unknown): string {
  if (typeof value !== "string" || !CANDID.test(value)) throw new ApiError(400, "CANDID_INVALID", "Canonical candid is invalid");
  return value;
}

export function requireRunnerId(value: unknown): string {
  const runnerId = requireBoundedString(value, 1, 128, "RUNNER_ID_INVALID");
  if (!/^[A-Za-z0-9._:-]+$/u.test(runnerId)) throw new ApiError(400, "RUNNER_ID_INVALID", "Runner identifier is invalid");
  return runnerId;
}

export function requireMachineCode(value: unknown, code: string): string {
  const result = requireBoundedString(value, 1, 128, code);
  if (!/^[A-Z][A-Z0-9_]*$/u.test(result)) throw new ApiError(400, code, "Machine code is invalid");
  return result;
}

export function requireBoundedString(value: unknown, minimum: number, maximum: number, code: string): string {
  if (typeof value !== "string" || value.length < minimum || value.length > maximum || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new ApiError(400, code, "String value is outside the allowed bound");
  }
  return value;
}

export function requireTimestamp(value: unknown, code: string): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new ApiError(400, code, "Timestamp is invalid");
  return value;
}

export function finiteNumber(value: unknown, code: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new ApiError(400, code, "Number is invalid");
  return value;
}

export function nullableFinite(value: unknown, code: string): number | null {
  return value === null ? null : finiteNumber(value, code);
}

export function safeInteger(value: unknown, minimum: number, maximum: number, code: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < minimum || Number(value) > maximum) {
    throw new ApiError(400, code, "Integer is outside the allowed range");
  }
  return Number(value);
}

export function requireEnum<T extends readonly string[]>(value: unknown, allowed: T, code: string): T[number] {
  if (typeof value !== "string" || !allowed.includes(value)) throw new ApiError(400, code, "Value is outside the allowed enum");
  return value as T[number];
}

export function iso(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

export function isConstraintError(error: unknown): boolean {
  return error instanceof Error && /(?:constraint|unique)/iu.test(error.message);
}

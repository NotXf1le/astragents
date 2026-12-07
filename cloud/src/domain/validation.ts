const USERNAME_PATTERN = /^[a-z0-9_]{3,24}$/;
const PROFILE_COLOR_PATTERN = /^#[0-9a-f]{6}$/;

export function normalizeEmail(value: string): string {
  return value.trim().normalize("NFKC").toLowerCase();
}

export function normalizeUsername(value: string): string {
  return value.trim().normalize("NFKC").toLowerCase();
}

export function validateUsername(value: unknown): string {
  if (typeof value !== "string") {
    throw new ValidationError("USERNAME_INVALID", "Username must be a string");
  }

  const normalized = normalizeUsername(value);
  if (!USERNAME_PATTERN.test(normalized)) {
    throw new ValidationError(
      "USERNAME_INVALID",
      "Username must contain 3–24 lowercase letters, digits, or underscores",
    );
  }

  return normalized;
}

export function validateDisplayName(value: unknown): string {
  if (typeof value !== "string") {
    throw new ValidationError("DISPLAY_NAME_INVALID", "Display name must be a string");
  }
  const normalized = value.trim().normalize("NFKC");
  if (normalized.length < 2 || normalized.length > 32 || /\p{Cc}/u.test(normalized)) {
    throw new ValidationError("DISPLAY_NAME_INVALID", "Display name must contain 2–32 visible characters");
  }
  return normalized;
}

export function validateProfilePalette(value: unknown): [string, string, string] {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new ValidationError("PROFILE_PALETTE_INVALID", "Profile palette must contain exactly three colors");
  }
  const colors = value.map((color) => typeof color === "string" ? color.toLowerCase() : "");
  if (!colors.every((color) => PROFILE_COLOR_PATTERN.test(color))) {
    throw new ValidationError("PROFILE_PALETTE_INVALID", "Profile colors must use six-digit hexadecimal values");
  }
  return [colors[0]!, colors[1]!, colors[2]!];
}

export function requireString(value: unknown, code: string, fieldName: string, maxLength: number): string {
  if (typeof value !== "string") {
    throw new ValidationError(code, `${fieldName} must be a string`);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) {
    throw new ValidationError(code, `${fieldName} is invalid`);
  }
  return trimmed;
}

export class ValidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ValidationError";
    this.code = code;
  }
}

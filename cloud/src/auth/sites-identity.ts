import type { IdentityProvider } from "../domain/models.js";
import type { Env } from "../env.js";
import { normalizeEmail } from "../domain/validation.js";
import { hmacSha256 } from "./crypto.js";

export interface SiteIdentity {
  provider: IdentityProvider;
  email: string;
  fullName: string | null;
  subjectHash: string;
  managedSessionHash?: string;
}

export async function readSiteIdentity(request: Request, env: Env): Promise<SiteIdentity | null> {
  let email = request.headers.get("oai-authenticated-user-email");
  let fullName = request.headers.get("oai-authenticated-user-full-name");

  if (
    !email
    && env.ENVIRONMENT !== "production"
    && env.ALLOW_DEV_AUTH === "true"
    && env.DEV_AUTH_EMAIL
  ) {
    email = env.DEV_AUTH_EMAIL;
    fullName = env.DEV_AUTH_FULL_NAME ?? null;
  }

  if (!email) {
    return null;
  }

  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail || normalizedEmail.length > 320 || !normalizedEmail.includes("@")) {
    return null;
  }

  const normalizedFullName = normalizeSitesFullName(fullName);
  return {
    provider: "CHATGPT_SITES",
    email: normalizedEmail,
    fullName: normalizedFullName && normalizedFullName.length <= 160 ? normalizedFullName : null,
    subjectHash: await hmacSha256(env.AUTH_SUBJECT_PEPPER, `chatgpt-sites:${normalizedEmail}`),
  };
}

function normalizeSitesFullName(value: string | null): string | null {
  if (!value) return null;
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    // Keep the trusted header as-is when Sites sends a malformed escape.
  }
  const normalized = decoded.trim().normalize("NFKC");
  return normalized || null;
}

export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at <= 0) {
    return "***";
  }
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}${"*".repeat(Math.min(6, Math.max(2, local.length - visible.length)))}@${domain}`;
}

import { hmacSha256, randomToken, verifyHmacSha256 } from "./crypto.js";

const COOKIE_NAME = "astragents_csrf";
const CSRF_TTL_SECONDS = 60 * 60;

export interface CsrfIssue {
  token: string;
  setCookie: string;
}

export async function issueCsrfToken(
  secret: string,
  secure: boolean,
  now: number,
  cookieHeader: string | null = null,
): Promise<CsrfIssue> {
  let token = parseCookies(cookieHeader).get(COOKIE_NAME);
  // Other tabs share this cookie; do not invalidate their header tokens on reads.
  if (!token || !await verifyCsrfToken(token, secret, now)) {
    const nonce = randomToken(24);
    const signature = await hmacSha256(secret, `csrf:${now}:${nonce}`);
    token = `${now}.${nonce}.${signature}`;
  }
  const remainingSeconds = Math.min(CSRF_TTL_SECONDS, Number(token.split(".", 1)[0]) + CSRF_TTL_SECONDS - now);
  const attributes = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${remainingSeconds}`,
  ];
  if (secure) {
    attributes.push("Secure");
  }
  return { token, setCookie: attributes.join("; ") };
}

export async function verifyCsrfRequest(request: Request, secret: string, now: number): Promise<boolean> {
  const headerToken = request.headers.get("x-csrf-token");
  if (!headerToken) {
    return false;
  }

  const cookieToken = parseCookies(request.headers.get("cookie")).get(COOKIE_NAME);
  if (!cookieToken || cookieToken !== headerToken) {
    return false;
  }
  return verifyCsrfToken(headerToken, secret, now);
}

async function verifyCsrfToken(token: string, secret: string, now: number): Promise<boolean> {
  const [issuedAtRaw, nonce, signature, ...extra] = token.split(".");
  const issuedAt = Number(issuedAtRaw);
  if (
    !Number.isInteger(issuedAt)
    || !nonce
    || !signature
    || extra.length > 0
    || issuedAt > now + 60
    || now - issuedAt >= CSRF_TTL_SECONDS
  ) {
    return false;
  }
  return verifyHmacSha256(secret, `csrf:${issuedAt}:${nonce}`, signature);
}

function parseCookies(value: string | null): Map<string, string> {
  const result = new Map<string, string>();
  if (!value) {
    return result;
  }
  for (const part of value.split(";")) {
    const separator = part.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const name = part.slice(0, separator).trim();
    const rawValue = part.slice(separator + 1).trim();
    try {
      result.set(name, decodeURIComponent(rawValue));
    } catch {
      // Ignore malformed cookies rather than widening accepted input.
    }
  }
  return result;
}

// Explicit bearer sessions are authenticated independently of browser cookies.
// Bind a short-lived CSRF token to the independently verified provider session;
// ordinary cookie-authenticated sessions retain signed double-submit protection.
export async function issueManagedCsrfToken(secret: string, sessionHash: string, now: number): Promise<string> {
  const nonce = randomToken(24);
  const signature = await hmacSha256(secret, `managed-csrf:${sessionHash}:${now}:${nonce}`);
  return `${now}.${nonce}.${signature}`;
}

export async function verifyManagedCsrfRequest(request: Request, secret: string, sessionHash: string, now: number): Promise<boolean> {
  const token = request.headers.get("x-csrf-token");
  if (!token || token.length > 256) return false;
  const [raw, nonce, signature, ...extra] = token.split(".");
  const issuedAt = Number(raw);
  if (!Number.isInteger(issuedAt) || !nonce || !signature || extra.length || issuedAt > now + 60 || now - issuedAt >= CSRF_TTL_SECONDS) return false;
  return verifyHmacSha256(secret, `managed-csrf:${sessionHash}:${issuedAt}:${nonce}`, signature);
}

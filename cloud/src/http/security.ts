import type { Env } from "../env.js";
import { constantTimeEqual, hmacSha256 } from "../auth/crypto.js";
import { ApiError } from "./errors.js";

export function applySecurityHeaders(response: Response, requestId: string): Response {
  const headers = new Headers(response.headers);
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-frame-options", "DENY");
  headers.set("referrer-policy", "no-referrer");
  headers.set("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=()");
  headers.set("content-security-policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  headers.set(
    "cross-origin-resource-policy",
    headers.get("cross-origin-resource-policy") ?? "same-origin",
  );
  headers.set("x-request-id", requestId);
  headers.set("cache-control", headers.get("cache-control") ?? "no-store");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function requireSameOrigin(request: Request, env: Env): void {
  const origin = request.headers.get("origin");
  if (!origin) {
    throw new ApiError(403, "ORIGIN_REQUIRED", "A same-origin browser request is required");
  }
  const expected = new URL(env.PUBLIC_ORIGIN).origin;
  let received: string;
  try {
    received = new URL(origin).origin;
  } catch {
    throw new ApiError(403, "ORIGIN_INVALID", "Request origin is invalid");
  }
  if (received !== expected) {
    throw new ApiError(403, "ORIGIN_INVALID", "Request origin is not allowed");
  }
}

export function bearerToken(request: Request): string | null {
  const value = request.headers.get("authorization");
  if (!value) {
    return null;
  }
  const match = /^Bearer\s+([^\s]+)$/iu.exec(value);
  return match?.[1] ?? null;
}

export interface AdminPrincipal {
  kind: "ADMIN_SERVICE";
  id: string;
}

export function requireAdmin(request: Request, env: Env): AdminPrincipal {
  requireServiceToken(request, env);
  const token = bearerToken(request);
  if (!token || !constantTimeEqual(token, env.ADMIN_API_TOKEN)) {
    throw new ApiError(401, "ADMIN_AUTH_REQUIRED", "Valid administrator authentication is required");
  }
  return { kind: "ADMIN_SERVICE", id: `cf-access-service:${env.CF_ACCESS_CLIENT_ID}` };
}

// Narrow scheduler identity: no access to admin routes.
export function requireWebResearchScheduler(request: Request, env: Env): void {
  requireServiceToken(request, env);
  const token = bearerToken(request);
  const expected=env.WEB_RESEARCH_SCHEDULER_TOKEN;
  if(!expected || expected.length<32 || !token || !constantTimeEqual(token,expected)) {
    throw new ApiError(401,"SCHEDULER_AUTH_REQUIRED","Valid research scheduler authentication is required");
  }
}

function requireServiceToken(request: Request, env: Env): void {
  const clientId = request.headers.get("cf-access-client-id");
  const clientSecret = request.headers.get("cf-access-client-secret");
  if (
    !clientId
    || !clientSecret
    || !constantTimeEqual(clientId, env.CF_ACCESS_CLIENT_ID)
    || !constantTimeEqual(clientSecret, env.CF_ACCESS_CLIENT_SECRET)
  ) {
    throw new ApiError(
      401,
      "EDGE_SERVICE_AUTH_REQUIRED",
      "Valid edge service-token authentication is required",
    );
  }
}

export async function hashClientIp(request: Request, env: Env): Promise<string | null> {
  const platformIp = request.headers.get("cf-connecting-ip");
  const developmentFallback = env.ENVIRONMENT === "production"
    ? null
    : request.headers.get("x-real-ip")
      ?? request.headers.get("x-forwarded-for")?.split(",", 1)[0]?.trim()
      ?? null;
  const raw = platformIp ?? developmentFallback;
  if (!raw) {
    return null;
  }
  return hmacSha256(env.RATE_LIMIT_PEPPER, `ip:${raw.slice(0, 128)}`);
}

export async function hashUserAgent(request: Request, env: Env): Promise<string | null> {
  const raw = request.headers.get("user-agent");
  if (!raw) {
    return null;
  }
  return hmacSha256(env.RATE_LIMIT_PEPPER, `ua:${raw.slice(0, 512)}`);
}

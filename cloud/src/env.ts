import type { D1Database } from "./db/d1.js";

export interface R2ObjectLike {
  arrayBuffer(): Promise<ArrayBuffer>;
  readonly body?: ReadableStream<Uint8Array>;
  readonly checksums?: { readonly sha256?: ArrayBuffer };
  readonly size?: number;
  readonly httpMetadata?: { contentType?: string };
  readonly customMetadata?: Record<string, string>;
}

export interface R2BucketLike {
  get(key: string): Promise<R2ObjectLike | null>;
  put(key: string, value: ArrayBuffer | Uint8Array | string, options?: {
    httpMetadata?: { contentType?: string };
    customMetadata?: Record<string, string>;
  }): Promise<unknown>;
  delete(key: string): Promise<void>;
}

export interface AssetFetcherLike {
  fetch(request: Request): Promise<Response>;
}

export interface Env {
  DB: D1Database;
  ARTIFACTS: R2BucketLike;
  ASSETS?: AssetFetcherLike;

  ENVIRONMENT: "development" | "test" | "production";
  PUBLIC_ORIGIN: string;
  CURRENT_TERMS_VERSION: string;
  CURRENT_PRIVACY_VERSION: string;
  CURRENT_ANALYSIS_PROTOCOL_VERSION: "cloud-analysis-protocol-v3";
  CURRENT_PROTOCOL_MANIFEST_SHA256: string;
  ASSIGNMENT_ISSUANCE_ENABLED: string;
  WEB_RESEARCH_STAGING_ENABLED?: string;
  WEB_RESEARCH_RELEASE_ENABLED?: string;
  WEB_RESEARCH_RELEASE_PUBLIC_ENABLED?: string;
  WEB_RESEARCH_RELEASE_PILOT_USER_ID?: string;
  WEB_CANDIDATE_REFILL_ENABLED?: string;
  WEB_CANDIDATE_PROBE_ENABLED?: string;
  WEB_MULTI_IDENTITY_STAGING_ENABLED?: string;
  WEB_MANAGED_AUTH_ORIGIN?: string;
  WEB_MANAGED_AUTH_PUBLISHABLE_KEY?: string;
  WEB_MANAGED_AUTH_JWKS?: string;
  WEB_MANAGED_AUTH_GOOGLE_ENABLED?: string;
  WEB_MANAGED_AUTH_EMAIL_ENABLED?: string;
  WEB_RESEARCH_EXECUTION_ENABLED?: string;
  WEB_RESEARCH_MW_STAGING_ENABLED?: string;
  WEB_RESEARCH_PLATFORM_API_KEY?: string;
  WEB_RESEARCH_PLATFORM_PROVIDER?: "OPENAI" | "OPENROUTER_STAGING" | "OPENROUTER_PILOT";
  WEB_RESEARCH_TEMP_PROVIDER_ENABLED?:string;
  WEB_RESEARCH_REQUIRE_BACKGROUND_READY?: string;
  WEB_RESEARCH_TEST_OWNER_ID?: string;
  WEB_RESEARCH_VAULT_KEY?: string;
  WEB_RESEARCH_SCHEDULER_TOKEN?: string;
  WEB_RESEARCH_QSTASH_STAGING_ENABLED?: string;
  WEB_RESEARCH_QSTASH_PUBLISH_ENABLED?: string;
  WEB_RESEARCH_QSTASH_TOKEN?: string;
  WEB_RESEARCH_QSTASH_CURRENT_SIGNING_KEY?: string;
  WEB_RESEARCH_QSTASH_NEXT_SIGNING_KEY?: string;

  AUTH_SUBJECT_PEPPER: string;
  RECOVERY_CODE_PEPPER: string;
  CSRF_SIGNING_KEY: string;
  RATE_LIMIT_PEPPER: string;
  ADMIN_API_TOKEN: string;
  CF_ACCESS_CLIENT_ID: string;
  CF_ACCESS_CLIENT_SECRET: string;

  // Private scientific-runner credentials stay in the Cloudflare Worker. They
  // are optional for ordinary API requests and required only when the runner
  // executes an acquisition/replay turn.
  BABAMUL_API_TOKEN?: string;
  BABAMUL_API_BASE_URL?: string;
  ASTRAGRID_PACKET_SECRET?: string;
  ASTRAGENTS_OBJECT_FINGERPRINT_KEY?: string;

  ALLOW_DEV_AUTH?: string;
  DEV_AUTH_EMAIL?: string;
  DEV_AUTH_FULL_NAME?: string;
}

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException?(): void;
}

const REQUIRED_SECRET_KEYS = [
  "AUTH_SUBJECT_PEPPER",
  "RECOVERY_CODE_PEPPER",
  "CSRF_SIGNING_KEY",
  "RATE_LIMIT_PEPPER",
  "ADMIN_API_TOKEN",
  "CF_ACCESS_CLIENT_ID",
  "CF_ACCESS_CLIENT_SECRET",
] as const;

export function assertEnv(env: Env): void {
  if (!env.DB) {
    throw new Error("Missing D1 binding: DB");
  }
  if (!env.ARTIFACTS) {
    throw new Error("Missing R2 binding: ARTIFACTS");
  }
  if (!["development", "test", "production"].includes(env.ENVIRONMENT)) {
    throw new Error("ENVIRONMENT must be development, test, or production");
  }

  const origin = new URL(env.PUBLIC_ORIGIN);
  if (origin.pathname !== "/" || origin.search || origin.hash) {
    throw new Error("PUBLIC_ORIGIN must contain only scheme, host, and optional port");
  }
  if (env.ENVIRONMENT === "production" && origin.protocol !== "https:") {
    throw new Error("PUBLIC_ORIGIN must use HTTPS in production");
  }

  if (!env.CURRENT_TERMS_VERSION || !env.CURRENT_PRIVACY_VERSION) {
    throw new Error("Current legal document versions must be configured");
  }
  if (env.CURRENT_ANALYSIS_PROTOCOL_VERSION !== "cloud-analysis-protocol-v3") {
    throw new Error("CURRENT_ANALYSIS_PROTOCOL_VERSION is unsupported");
  }
  if (!/^[a-f0-9]{64}$/u.test(env.CURRENT_PROTOCOL_MANIFEST_SHA256)) {
    throw new Error("CURRENT_PROTOCOL_MANIFEST_SHA256 must be a lowercase SHA-256 digest");
  }
  if (!['true', 'false'].includes(env.ASSIGNMENT_ISSUANCE_ENABLED)) {
    throw new Error("ASSIGNMENT_ISSUANCE_ENABLED must be true or false");
  }


  for (const key of REQUIRED_SECRET_KEYS) {
    const value = env[key];
    if (!value || value.length < 32) {
      throw new Error(`${key} must contain at least 32 characters`);
    }
  }

  if (env.ENVIRONMENT === "production" && env.ALLOW_DEV_AUTH === "true") {
    throw new Error("Development authentication cannot be enabled in production");
  }
}

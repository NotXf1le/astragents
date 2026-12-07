import { verifyCsrfRequest, verifyManagedCsrfRequest } from "../auth/csrf.js";
import { readBrowserIdentity, readManagedIdentity } from "../auth/managed-identity.js";
import type { SiteIdentity } from "../auth/sites-identity.js";
import { IdentityRepository } from "../db/identity-repository.js";
import { LegalAcceptanceRepository } from "../db/legal-acceptance-repository.js";
import { AccountRegistrationRepository } from "../db/account-registration-repository.js";
import { AccountProfileRepository } from "../db/account-profile-repository.js";
import { AccountRecoveryRepository } from "../db/account-recovery-repository.js";
import { AccountLifecycleRepository } from "../db/account-lifecycle-repository.js";
import { RateLimitRepository } from "../db/rate-limit-repository.js";
import type { Env } from "../env.js";
import { AccountService } from "../services/account-service.js";
import type { AccountPrincipal } from "../services/account-service.js";
import { RateLimitService } from "../services/rate-limit-service.js";
import { ApiError } from "./errors.js";
import type { RequestContext } from "./router.js";
import { requireSameOrigin } from "./security.js";

export function services(env: Env) {
  const identities = new IdentityRepository(env.DB);
  const rateLimits = new RateLimitService(env, new RateLimitRepository(env.DB));
  const lifecycle = new AccountLifecycleRepository(env.DB, identities);
  const accounts = new AccountService(env, {
    identities,
    legal: new LegalAcceptanceRepository(env.DB),
    registration: new AccountRegistrationRepository(env.DB, identities),
    profile: new AccountProfileRepository(env.DB, identities),
    recovery: new AccountRecoveryRepository(env.DB, identities),
    lifecycle,
  }, rateLimits);
  return { identities, lifecycle, rateLimits, accounts };
}

export async function requireSiteIdentity(context: RequestContext): Promise<SiteIdentity> {
  const identity = await readBrowserIdentity(context.request, context.env);
  if (!identity) {
    throw new ApiError(401, "CHATGPT_SIGN_IN_REQUIRED", "Sign in with ChatGPT is required");
  }
  return identity;
}

export async function requireAccountPrincipal(context: RequestContext): Promise<AccountPrincipal> {
  const siteIdentity = await requireSiteIdentity(context);
  const { accounts } = services(context.env);
  return accounts.requireActive(siteIdentity, context.now);
}

export async function requireBrowserMutation(context: RequestContext): Promise<void> {
  requireSameOrigin(context.request, context.env);
  const managed = context.request.headers.get("x-astragents-auth-provider") === "managed" && context.env.WEB_MANAGED_AUTH_JWKS
    ? await readManagedIdentity(context.request, context.env) : null;
  const valid = managed?.managedSessionHash
    ? await verifyManagedCsrfRequest(context.request, context.env.CSRF_SIGNING_KEY, managed.managedSessionHash, context.now)
    : await verifyCsrfRequest(context.request, context.env.CSRF_SIGNING_KEY, context.now);
  if (!valid) {
    throw new ApiError(403, "CSRF_INVALID", "CSRF token is missing or invalid");
  }
}

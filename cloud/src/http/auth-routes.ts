import { issueCsrfToken, issueManagedCsrfToken } from "../auth/csrf.js";
import { managedIdentityEnabled, readBrowserIdentity } from "../auth/managed-identity.js";
import { maskEmail } from "../auth/sites-identity.js";
import { webResearchModeEnabled } from "../services/web-release-mode.js";
import { jsonResponse } from "./json.js";
import { services } from "./route-support.js";
import type { Router } from "./router.js";

export function registerAuthRoutes(router: Router): void {
  router.get("/api/v1/auth/managed/config", async (context) => {
    const env = context.env;
    const origin = env.WEB_MANAGED_AUTH_ORIGIN;
    const publishableKey = env.WEB_MANAGED_AUTH_PUBLISHABLE_KEY;
    if (!managedIdentityEnabled(env) || !origin || !/^https:\/\/[a-z0-9]{10,40}\.supabase\.co$/.test(origin) || !publishableKey || !publishableKey.startsWith("sb_publishable_") || publishableKey.length > 4096) return jsonResponse({ enabled: false });
    const schema = await env.DB.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='index' AND name='auth_identities_one_active_per_provider'").first<{n:number}>();
    const google = env.WEB_MANAGED_AUTH_GOOGLE_ENABLED === "true";
    const email = env.WEB_MANAGED_AUTH_EMAIL_ENABLED === "true";
    if (schema?.n !== 1 || (!google && !email)) return jsonResponse({ enabled: false });
    return jsonResponse({ enabled: true, origin, publishableKey, google, email }, 200, {"cache-control":"no-store"});
  });

  router.get("/api/v1/auth/context", async (context) => {
    const siteIdentity = await readBrowserIdentity(context.request, context.env);
    const csrf = await issueCsrfToken(
      context.env.CSRF_SIGNING_KEY,
      new URL(context.env.PUBLIC_ORIGIN).protocol === "https:",
      context.now,
      context.request.headers.get("cookie"),
    );

    if (!siteIdentity) {
      return jsonResponse({
        authenticated: false,
        signInPath: "/signin-with-chatgpt",
        csrfToken: csrf.token,
      }, 200, { "set-cookie": csrf.setCookie });
    }

    const { accounts } = services(context.env);
    const registration = await accounts.registrationContext(siteIdentity, context.now);
    return jsonResponse({
      authenticated: true,
      identity: {
        provider: siteIdentity.provider,
        email: maskEmail(siteIdentity.email),
        fullName: siteIdentity.fullName,
      },
      ...registration,
      ...(webResearchModeEnabled(context.env) ? {webResearchEnabled: true} : {}),
      legal: {
        termsVersion: context.env.CURRENT_TERMS_VERSION,
        privacyVersion: context.env.CURRENT_PRIVACY_VERSION,
      },
      csrfToken: siteIdentity.managedSessionHash ? await issueManagedCsrfToken(context.env.CSRF_SIGNING_KEY, siteIdentity.managedSessionHash, context.now) : csrf.token,
    }, 200, { "set-cookie": csrf.setCookie });
  });
}

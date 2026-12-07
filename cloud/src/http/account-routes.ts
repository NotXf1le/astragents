import { webUserResults } from "../services/web-community-service.js";
import { issueCsrfToken, issueManagedCsrfToken } from "../auth/csrf.js";
import { managedIdentityEnabled, readManagedIdentity } from "../auth/managed-identity.js";
import { maskEmail, readSiteIdentity } from "../auth/sites-identity.js";
import { toPublicUser } from "../domain/models.js";
import { ApiError } from "./errors.js";
import { emptyResponse, jsonResponse, readJsonBody } from "./json.js";
import {
  requireAccountPrincipal,
  requireBrowserMutation,
  requireSiteIdentity,
  services,
} from "./route-support.js";
import type { Router } from "./router.js";
import { hashUserAgent } from "./security.js";

export function registerAccountRoutes(router: Router): void {
  router.post("/api/v1/registrations", async (context) => {
    await requireBrowserMutation(context);
    const siteIdentity = await requireSiteIdentity(context);
    const body = await readJsonBody<Record<string, unknown>>(context.request);
    const { accounts } = services(context.env);
    const result = await accounts.register({
      siteIdentity,
      username: body.username,
      displayName: body.displayName,
      palette: body.palette,
      termsVersion: body.termsVersion,
      privacyVersion: body.privacyVersion,
      ipHash: context.ipHash,
      userAgentHash: await hashUserAgent(context.request, context.env),
      now: context.now,
    });
    return jsonResponse({
      user: result.user,
      recoveryCode: result.recoveryCode,
      recoveryCodeNotice: "Store this code now. Astragents stores only a non-reversible hash.",
    }, 201);
  });

  router.post("/api/v1/me/identities/link",async context=>{
    if(!managedIdentityEnabled(context.env))throw new ApiError(404,"NOT_FOUND","Route not found");
    await requireBrowserMutation(context);
    const body=await readJsonBody<Record<string,unknown>>(context.request,1024);
    const attach=body.attach;
    if(Object.keys(body).length!==1||(attach!=="CHATGPT_SITES"&&attach!=="MANAGED_AUTH"))throw new ApiError(400,"IDENTITY_LINK_INVALID","Choose which sign-in to attach");
    const native=await readSiteIdentity(context.request,context.env),managed=await readManagedIdentity(context.request,context.env);
    if(!native||!managed)throw new ApiError(401,"IDENTITY_PROOF_REQUIRED","Sign in with both methods first");
    const {accounts,identities,rateLimits}=services(context.env);
    const existing=attach==="MANAGED_AUTH"?native:managed,other=attach==="MANAGED_AUTH"?managed:native;
    const principal=await accounts.requireActive(existing,context.now);
    await rateLimits.require({scope:"identity-link",subject:principal.user.id,limit:5,windowSeconds:3600,now:context.now});
    const linked=await identities.linkIdentity({userId:principal.user.id,activeIdentityId:principal.identity.id,provider:other.provider,subjectHash:other.subjectHash,now:context.now});
    if(!linked)throw new ApiError(409,"IDENTITY_ALREADY_USED","This sign-in cannot be linked");
    return jsonResponse({linked:true,provider:other.provider});
  });

  router.post("/api/v1/me/identities/unlink",async context=>{
    if(!managedIdentityEnabled(context.env))throw new ApiError(404,"NOT_FOUND","Route not found");
    await requireBrowserMutation(context);
    const principal=await requireAccountPrincipal(context);
    const body=await readJsonBody<Record<string,unknown>>(context.request,1024),provider=body.provider;
    if(Object.keys(body).length!==1||(provider!=="CHATGPT_SITES"&&provider!=="MANAGED_AUTH")||provider===principal.identity.provider)throw new ApiError(400,"IDENTITY_UNLINK_INVALID","Keep the current sign-in method");
    const {identities}=services(context.env);
    if(!await identities.unlinkIdentity({userId:principal.user.id,activeIdentityId:principal.identity.id,provider,now:context.now}))throw new ApiError(409,"IDENTITY_UNLINK_FAILED","Sign-in could not be unlinked");
    return jsonResponse({unlinked:true,provider});
  });

  router.post("/api/v1/account-recoveries", async (context) => {
    await requireBrowserMutation(context);
    const siteIdentity = await requireSiteIdentity(context);
    const body = await readJsonBody<Record<string, unknown>>(context.request);
    const { accounts } = services(context.env);
    const result = await accounts.recover({
      siteIdentity,
      recoveryCode: body.recoveryCode,
      ipHash: context.ipHash,
      now: context.now,
    });
    return jsonResponse({
      user: result.user,
      recoveryCode: result.recoveryCode,
      recoveryCodeNotice: "The previous recovery code was revoked.",
    });
  });

  router.get("/api/v1/me", async (context) => {
    const principal = await requireAccountPrincipal(context);
    const { accounts } = services(context.env);
    const legalAcceptance = await accounts.getLegalAcceptanceState(principal.user.id);
    const csrf = await issueCsrfToken(
      context.env.CSRF_SIGNING_KEY,
      new URL(context.env.PUBLIC_ORIGIN).protocol === "https:",
      context.now,
      context.request.headers.get("cookie"),
    );
    return jsonResponse({
      user: toPublicUser(principal.user),
      identity: {
        provider: principal.siteIdentity.provider,
        email: maskEmail(principal.siteIdentity.email),
      },
      legalAcceptance,
      csrfToken: principal.siteIdentity.managedSessionHash ? await issueManagedCsrfToken(context.env.CSRF_SIGNING_KEY, principal.siteIdentity.managedSessionHash, context.now) : csrf.token,
      links: {
        signOut: "/signout-with-chatgpt",
      },
    }, 200, { "set-cookie": csrf.setCookie });
  });

  router.get("/api/v1/me/results", async (context) => {
    const principal = await requireAccountPrincipal(context);
    const { results, stats } = await webUserResults(context.env, principal.user);
    return jsonResponse({ results, stats });
  });

  router.get("/api/v1/me/saved-results", async (context) => {
    await requireAccountPrincipal(context);
    return jsonResponse({ resultIds: [] });
  });

  router.get("/api/v1/me/activity", async (context) => {
    await requireAccountPrincipal(context);
    return jsonResponse({ events: [], unreadCount: 0 });
  });

  router.post("/api/v1/me/legal-acceptances", async (context) => {
    await requireBrowserMutation(context);
    const principal = await requireAccountPrincipal(context);
    const body = await readJsonBody<Record<string, unknown>>(context.request);
    const { accounts } = services(context.env);
    return jsonResponse({
      legalAcceptance: await accounts.acceptCurrentLegalDocuments({
        principal,
        termsVersion: body.termsVersion,
        privacyVersion: body.privacyVersion,
        ipHash: context.ipHash,
        userAgentHash: await hashUserAgent(context.request, context.env),
        now: context.now,
      }),
    });
  });

  router.patch("/api/v1/me/username", async (context) => {
    await requireBrowserMutation(context);
    const principal = await requireAccountPrincipal(context);
    const body = await readJsonBody<Record<string, unknown>>(context.request);
    const { accounts } = services(context.env);
    return jsonResponse({
      user: await accounts.changeUsername({
        principal,
        username: body.username,
        ipHash: context.ipHash,
        now: context.now,
      }),
    });
  });

  router.patch("/api/v1/me/profile", async (context) => {
    await requireBrowserMutation(context);
    const principal = await requireAccountPrincipal(context);
    const body = await readJsonBody<Record<string, unknown>>(context.request);
    const { accounts } = services(context.env);
    return jsonResponse({
      user: await accounts.updateProfile({
        principal,
        username: body.username,
        displayName: body.displayName,
        palette: body.palette,
        ipHash: context.ipHash,
        now: context.now,
      }),
    });
  });

  router.post("/api/v1/me/recovery-code/rotate", async (context) => {
    await requireBrowserMutation(context);
    const principal = await requireAccountPrincipal(context);
    const { accounts } = services(context.env);
    return jsonResponse({
      recoveryCode: await accounts.rotateRecoveryCode({ principal, ipHash: context.ipHash, now: context.now }),
      recoveryCodeNotice: "The previous recovery code was revoked.",
    });
  });

  router.delete("/api/v1/me", async (context) => {
    await requireBrowserMutation(context);
    const principal = await requireAccountPrincipal(context);
    const body = await readJsonBody<Record<string, unknown>>(context.request);
    const { accounts } = services(context.env);
    await accounts.deleteAccount({
      principal,
      confirmation: body.confirmation,
      ipHash: context.ipHash,
      now: context.now,
    });
    return emptyResponse();
  });
}

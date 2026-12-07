import { RateLimitRepository } from "../db/rate-limit-repository.js";
import { assertEnv } from "../env.js";
import type { Env, ExecutionContextLike } from "../env.js";
import { registerAccountRoutes } from "./account-routes.js";
import { registerAdminRoutes } from "./admin-routes.js";
import { registerAuthRoutes } from "./auth-routes.js";
import { registerCommunityResultRoutes } from "./community-result-routes.js";
import { toApiError } from "./errors.js";
import { jsonResponse } from "./json.js";
import { registerPublicUserRoutes } from "./public-user-routes.js";
import { Router } from "./router.js";
import type { RequestContext } from "./router.js";
import { registerRunnerRoutes } from "./runner-routes.js";
import { applySecurityHeaders, hashClientIp } from "./security.js";
import { registerSystemRoutes } from "./system-routes.js";
import { registerResearchEndpoints } from "./web-research-routes.js";

export interface FetchApp {
  fetch(request: Request, env: Env, executionContext?: ExecutionContextLike): Promise<Response>;
}

export function createApp(): FetchApp {
  const router = new Router();
  registerRoutes(router);

  return {
    async fetch(request, env, executionContext = NOOP_EXECUTION_CONTEXT): Promise<Response> {
      const requestId = crypto.randomUUID();
      try {
        assertEnv(env);
        const url = new URL(request.url);
        const canonicalOrigin = new URL(env.PUBLIC_ORIGIN);
        if (url.hostname === `www.${canonicalOrigin.hostname}`) {
          return applySecurityHeaders(new Response(null, {
            status: 308,
            headers: {
              location: `${canonicalOrigin.origin}${url.pathname}${url.search}`,
            },
          }), requestId);
        }
        const match = router.match(request.method, url.pathname);
        if (!match) {
          if (env.ASSETS && isFrontendRoute(request.method, url.pathname)) {
            return serveFrontendShell(request, env.ASSETS);
          }
          return applySecurityHeaders(
            jsonResponse({ error: { code: "NOT_FOUND", message: "Route not found" } }, 404),
            requestId,
          );
        }

        const context: RequestContext = {
          request,
          env,
          executionContext,
          url,
          params: match.params,
          requestId,
          now: Math.floor(Date.now() / 1000),
          ipHash: await hashClientIp(request, env),
        };

        const response = await match.handler(context);
        maybeScheduleRateLimitCleanup(context);
        return applySecurityHeaders(response, requestId);
      } catch (error) {
        const apiError = toApiError(error);
        if (apiError.status >= 500) {
          console.error("Astragents request failed", {
            requestId,
            code: apiError.code,
            message: error instanceof Error ? error.message : "Unknown error",
          });
        }
        const retryAfter = apiError.details?.retryAfterSeconds;
        const headers = apiError.status === 429 && typeof retryAfter === "number"
          ? { "retry-after": String(retryAfter) }
          : undefined;
        return applySecurityHeaders(jsonResponse({
          error: {
            code: apiError.code,
            message: apiError.message,
            ...(apiError.details ? { details: apiError.details } : {}),
          },
        }, apiError.status, headers), requestId);
      }
    },
  };
}

const FRONTEND_ROUTES = new Set([
  "/",
  "/activity",
  "/feed",
  "/profile",
  "/ranking",
  "/research",
  "/saved",
]);

function isFrontendRoute(method: string, pathname: string): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  if (FRONTEND_ROUTES.has(pathname)) return true;
  if (/^\/@[a-z0-9_]{3,24}$/u.test(pathname)) return true;
  if (/^\/profile\/[a-z0-9_]{3,24}$/u.test(pathname)) return true;
  return false;
}

async function serveFrontendShell(request: Request, assets: NonNullable<Env["ASSETS"]>): Promise<Response> {
  const indexUrl = new URL("/index.html", request.url);
  const response = await assets.fetch(new Request(indexUrl, {
    method: request.method,
    headers: request.headers,
  }));
  if (request.method !== "HEAD") return response;
  return new Response(null, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function maybeScheduleRateLimitCleanup(context: RequestContext): void {
  if (Math.random() >= 0.01) {
    return;
  }
  const repository = new RateLimitRepository(context.env.DB);
  context.executionContext.waitUntil(repository.deleteExpired(context.now));
}

const NOOP_EXECUTION_CONTEXT: ExecutionContextLike = {
  waitUntil() {
    // Local and unit-test fallback.
  },
};

function registerRoutes(router: Router): void {
  registerResearchEndpoints(router);
  registerSystemRoutes(router);
  registerAuthRoutes(router);
  registerCommunityResultRoutes(router);
  registerAccountRoutes(router);
  registerPublicUserRoutes(router);
  registerRunnerRoutes(router);
  registerAdminRoutes(router);
}

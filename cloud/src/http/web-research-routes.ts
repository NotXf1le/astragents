import { requireAccountPrincipal, requireBrowserMutation, services } from "./route-support.js";
import type { Router } from "./router.js";
import { registerWebResearchRoutes } from "./web-research-api.js";
import { registerWebResearchQstash } from "./web-research-qstash.js";

export function registerResearchEndpoints(router: Router): void {
  registerWebResearchQstash(router);

  registerWebResearchRoutes(router, {
    principal: requireAccountPrincipal,
    mutation: requireBrowserMutation,
    legal: (context,userId) => services(context.env).accounts.requireCurrentLegalAcceptance(userId),
    rateLimit: (context,userId) => services(context.env).rateLimits.require({scope:"web-research-mutation",subject:userId,limit:20,windowSeconds:60,now:context.now}),
  });
}

import { webResearchModeEnabled } from "../services/web-release-mode.js";
import { runStagingWebResearch } from "../services/web-research-worker.js";
import { ApiError } from "./errors.js";
import { jsonResponse } from "./json.js";
import type { Router } from "./router.js";
import { requireWebResearchScheduler } from "./security.js";
import { requireWebResearchStaging } from "./web-research-api.js";

export function registerRunnerRoutes(router: Router): void {
  router.post("/api/v1/runner/web-research/tick", async (context) => {
    if (!webResearchModeEnabled(context.env) || context.env.WEB_RESEARCH_EXECUTION_ENABLED !== "true") {
      throw new ApiError(404,"NOT_FOUND","Route not found");
    }
    requireWebResearchScheduler(context.request,context.env);
    await requireWebResearchStaging(context);
    const result=await runStagingWebResearch(context.env);
    return jsonResponse({status:result.status});
  });

}

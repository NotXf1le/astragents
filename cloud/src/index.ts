import type { Env, ExecutionContextLike } from "./env.js";
import { createApp } from "./http/app.js";

import { runStagingWebResearch } from "./services/web-research-worker.js";

const app = createApp();

export default {
  fetch(request: Request, env: Env, context: ExecutionContextLike): Promise<Response> {
    return app.fetch(request, env, context);
  },
  scheduled(_event: { scheduledTime: number }, env: Env): Promise<void> {
    // QStash drives production jobs; idle native schedules never invoke models.
    if (env.ENVIRONMENT !== "production" && env.WEB_RESEARCH_STAGING_ENABLED === "true" && env.WEB_RESEARCH_EXECUTION_ENABLED === "true" && env.ASSIGNMENT_ISSUANCE_ENABLED === "false") return runStagingWebResearch(env).then(() => undefined);
    return Promise.resolve();
  },
};

export const onRequest = (context: {
  request: Request;
  env: Env;
  waitUntil?: (promise: Promise<unknown>) => void;
}): Promise<Response> => app.fetch(context.request, context.env, {
  waitUntil: context.waitUntil ?? (() => undefined),
});

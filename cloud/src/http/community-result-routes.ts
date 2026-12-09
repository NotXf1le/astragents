import { validateUsername } from "../domain/validation.js";
import { webRanking, webUserResults } from "../services/web-community-service.js";
import { ApiError } from "./errors.js";
import { jsonResponse } from "./json.js";
import { services } from "./route-support.js";
import type { Router } from "./router.js";

export function registerCommunityResultRoutes(router: Router): void {
  router.get("/api/v1/community/ranking", async (context) => jsonResponse({ leaderboard: await webRanking(context.env) }));
  router.get("/api/v1/community/profiles/:username", async (context) => {
    const username = validateUsername(context.params.username);
    const { identities } = services(context.env);
    const user = await identities.findUserByUsername(username);
    if (!user || user.status !== "ACTIVE" || !user.username) {
      throw new ApiError(404, "PUBLIC_PROFILE_NOT_FOUND", "This Astragents profile is unavailable");
    }
    return jsonResponse(await webUserResults(context.env, user));
  });
}

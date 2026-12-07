import { toPublicUser } from "../domain/models.js";
import { validateUsername } from "../domain/validation.js";
import { ApiError } from "./errors.js";
import { jsonResponse } from "./json.js";
import { services } from "./route-support.js";
import type { Router } from "./router.js";

export function registerPublicUserRoutes(router: Router): void {
  router.get("/api/v1/users/:userId", async (context) => {
    const { identities } = services(context.env);
    const user = await identities.findUser(context.params.userId ?? "");
    if (!user || user.status !== "ACTIVE" || !user.username) {
      throw new ApiError(404, "USER_NOT_FOUND", "User was not found");
    }
    return jsonResponse({ user: toPublicUser(user) });
  });

  router.get("/api/v1/usernames/:username/availability", async (context) => {
    const username = validateUsername(context.params.username);
    const { identities } = services(context.env);
    return jsonResponse({ username, available: !(await identities.findUserByUsername(username)) });
  });
}

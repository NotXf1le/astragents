import { toPublicUser } from "../domain/models.js";
import { ApiError } from "./errors.js";
import { jsonResponse } from "./json.js";
import { services } from "./route-support.js";
import type { Router } from "./router.js";
import { requireAdmin } from "./security.js";

export function registerAdminRoutes(router: Router): void {
  router.post("/api/v1/admin/users/:userId/block", async (context) => {
    requireAdmin(context.request, context.env);
    const { lifecycle } = services(context.env);
    const user = await lifecycle.setBlocked({
      userId: context.params.userId ?? "",
      blocked: true,
      eventId: crypto.randomUUID(),
      now: context.now,
    });
    if (!user) {
      throw new ApiError(404, "USER_NOT_FOUND", "User was not found");
    }
    return jsonResponse({ user: user.username ? toPublicUser(user) : { id: user.id, status: user.status } });
  });

  router.post("/api/v1/admin/users/:userId/unblock", async (context) => {
    requireAdmin(context.request, context.env);
    const { lifecycle } = services(context.env);
    const user = await lifecycle.setBlocked({
      userId: context.params.userId ?? "",
      blocked: false,
      eventId: crypto.randomUUID(),
      now: context.now,
    });
    if (!user) {
      throw new ApiError(404, "USER_NOT_FOUND", "User was not found");
    }
    return jsonResponse({ user: user.username ? toPublicUser(user) : { id: user.id, status: user.status } });
  });
}

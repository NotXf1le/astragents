import type { AccountPrincipal, AccountPersistence } from "./account-service-contracts.js";
import type { UserRow } from "../domain/models.js";
import { toPublicUser } from "../domain/models.js";
import { validateDisplayName, validateProfilePalette, validateUsername } from "../domain/validation.js";
import { ApiError } from "../http/errors.js";
import type { RateLimitService } from "./rate-limit-service.js";

const USERNAME_CHANGE_INTERVAL_SECONDS = 7 * 24 * 60 * 60;
export class AccountProfileService {
  constructor(private readonly persistence: Pick<AccountPersistence, "identities" | "profile">, private readonly rateLimits: Pick<RateLimitService, "require">) {}
  async changeUsername(input: {
    principal: AccountPrincipal;
    username: unknown;
    ipHash: string | null;
    now: number;
  }): Promise<ReturnType<typeof toPublicUser>> {
    const username = validateUsername(input.username);
    const current = input.principal.user;
    if (current.username_normalized === username) {
      return toPublicUser(current);
    }

    const changedAt = current.username_changed_at ?? current.created_at;
    const nextChangeAt = changedAt + USERNAME_CHANGE_INTERVAL_SECONDS;
    if (input.now < nextChangeAt) {
      throw new ApiError(409, "USERNAME_CHANGE_COOLDOWN", "Username can be changed once every seven days", {
        nextChangeAt: new Date(nextChangeAt * 1000).toISOString(),
      });
    }
    if (await this.persistence.identities.findUserByUsername(username)) {
      throw new ApiError(409, "USERNAME_TAKEN", "This username is already in use");
    }

    try {
      const updated = await this.persistence.profile.changeUsername({
        user: current,
        username,
        securityEventId: crypto.randomUUID(),
        ipHash: input.ipHash,
        now: input.now,
      });
      if (!updated) {
        throw new ApiError(409, "ACCOUNT_CHANGED", "The account changed; reload and retry");
      }
      return toPublicUser(updated);
    } catch (error) {
      if (await this.persistence.identities.findUserByUsername(username)) {
        throw new ApiError(409, "USERNAME_TAKEN", "This username is already in use");
      }
      throw error;
    }
  }

  async updateProfile(input: {
    principal: AccountPrincipal | { user: UserRow; sessionId: string };
    username: unknown;
    displayName: unknown;
    palette: unknown;
    ipHash: string | null;
    now: number;
  }): Promise<ReturnType<typeof toPublicUser>> {
    await this.rateLimits.require({
      scope: "profile-update",
      subject: input.principal.user.id,
      limit: 30,
      windowSeconds: 60 * 60,
      now: input.now,
    });

    const current = input.principal.user;
    const username = validateUsername(input.username);
    const displayName = validateDisplayName(input.displayName);
    const palette = validateProfilePalette(input.palette);
    const usernameChanged = current.username_normalized !== username;

    if (usernameChanged) {
      const changedAt = current.username_changed_at ?? current.created_at;
      const nextChangeAt = changedAt + USERNAME_CHANGE_INTERVAL_SECONDS;
      if (input.now < nextChangeAt) {
        throw new ApiError(409, "USERNAME_CHANGE_COOLDOWN", "Username can be changed once every seven days", {
          nextChangeAt: new Date(nextChangeAt * 1000).toISOString(),
        });
      }
      if (await this.persistence.identities.findUserByUsername(username)) {
        throw new ApiError(409, "USERNAME_TAKEN", "This username is already in use");
      }
    }

    try {
      const updated = await this.persistence.profile.updateProfile({
        user: current,
        username,
        displayName,
        paletteJson: JSON.stringify(palette),
        usernameChanged,
        actorKind: "sessionId" in input.principal ? "NODE_SESSION" : "USER",
        actorId: "sessionId" in input.principal
          ? input.principal.sessionId
          : input.principal.user.id,
        profileEventId: crypto.randomUUID(),
        usernameEventId: crypto.randomUUID(),
        ipHash: input.ipHash,
        now: input.now,
      });
      if (!updated) {
        throw new ApiError(409, "ACCOUNT_CHANGED", "The account changed; reload and retry");
      }
      return toPublicUser(updated);
    } catch (error) {
      if (usernameChanged && await this.persistence.identities.findUserByUsername(username)) {
        throw new ApiError(409, "USERNAME_TAKEN", "This username is already in use");
      }
      throw error;
    }
  }
}

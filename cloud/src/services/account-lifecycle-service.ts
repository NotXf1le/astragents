import type { AccountPrincipal, AccountPersistence } from "./account-service-contracts.js";
import { requireString } from "../domain/validation.js";
import { ApiError } from "../http/errors.js";


export class AccountLifecycleService {
  constructor(private readonly lifecycle: AccountPersistence["lifecycle"]) {}
  async deleteAccount(input: {
    principal: AccountPrincipal;
    confirmation: unknown;
    ipHash: string | null;
    now: number;
  }): Promise<void> {
    const confirmation = requireString(input.confirmation, "CONFIRMATION_INVALID", "Confirmation", 64);
    if (confirmation !== input.principal.user.username) {
      throw new ApiError(400, "CONFIRMATION_MISMATCH", "Enter the current username to delete the account");
    }

    const deleted = await this.lifecycle.deleteAccount({
      user: input.principal.user,
      eventId: crypto.randomUUID(),
      ipHash: input.ipHash,
      now: input.now,
    });
    if (!deleted) {
      throw new ApiError(409, "ACCOUNT_CHANGED", "The account changed; reload and retry");
    }
  }
}

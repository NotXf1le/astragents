import type { AccountPrincipal, AccountPersistence, AccountConfiguration } from "./account-service-contracts.js";
import type { SiteIdentity } from "../auth/sites-identity.js";
import { toPublicUser } from "../domain/models.js";
import { requireString } from "../domain/validation.js";
import { ApiError } from "../http/errors.js";
import type { RateLimitService } from "./rate-limit-service.js";
import { createRecoveryCode, hashRecoveryCode } from "./account-recovery-code.js";


export class AccountRecoveryService {
  constructor(private readonly env: Pick<AccountConfiguration, "RECOVERY_CODE_PEPPER">, private readonly persistence: Pick<AccountPersistence, "identities" | "recovery">, private readonly rateLimits: Pick<RateLimitService, "require">) {}
  async rotateRecoveryCode(input: {
    principal: AccountPrincipal;
    ipHash: string | null;
    now: number;
  }): Promise<string> {
    const recoveryCode = createRecoveryCode();
    await this.persistence.recovery.rotateRecoveryCode({
      userId: input.principal.user.id,
      codeId: crypto.randomUUID(),
      codeHash: await hashRecoveryCode(this.env, recoveryCode),
      eventId: crypto.randomUUID(),
      ipHash: input.ipHash,
      now: input.now,
    });
    return recoveryCode;
  }

  async recover(input: {
    siteIdentity: SiteIdentity;
    recoveryCode: unknown;
    ipHash: string | null;
    now: number;
  }): Promise<{ user: ReturnType<typeof toPublicUser>; recoveryCode: string }> {
    await this.rateLimits.require({
      scope: "account-recovery",
      subject: input.ipHash ?? input.siteIdentity.subjectHash,
      limit: 5,
      windowSeconds: 60 * 60,
      now: input.now,
    });

    const rawCode = requireString(input.recoveryCode, "RECOVERY_CODE_INVALID", "Recovery code", 64);
    const codeRecord = await this.persistence.recovery.findActiveRecoveryCode(
      await hashRecoveryCode(this.env, rawCode),
      input.now,
    );
    if (!codeRecord) {
      throw new ApiError(401, "RECOVERY_CODE_INVALID", "Recovery code is invalid or no longer active");
    }
    if (codeRecord.user.status === "BLOCKED") {
      throw new ApiError(403, "ACCOUNT_BLOCKED", "This Astragents account is blocked");
    }
    if (codeRecord.user.status === "DELETED") {
      throw new ApiError(410, "ACCOUNT_DELETED", "Deleted accounts cannot be recovered");
    }

    const existingIdentity = await this.persistence.identities.findIdentity(input.siteIdentity.subjectHash,input.siteIdentity.provider);
    if (existingIdentity?.status === "ACTIVE") {
      throw new ApiError(409, "IDENTITY_ALREADY_LINKED", "This identity already belongs to an account");
    }
    if (existingIdentity && existingIdentity.user_id !== codeRecord.user.id) {
      throw new ApiError(409, "IDENTITY_ALREADY_USED", "This identity has already been used by another account");
    }
    if (existingIdentity?.status === "DELETED") {
      throw new ApiError(409, "IDENTITY_NOT_RECOVERABLE", "This identity cannot be linked again");
    }

    const replacementCode = createRecoveryCode();
    const identity = await this.persistence.recovery.recoverIdentity({
      user: codeRecord.user,
      recoveryCodeId: codeRecord.codeId,
      existingIdentity,
      identityId: crypto.randomUUID(),
      subjectHash: input.siteIdentity.subjectHash,
        provider: input.siteIdentity.provider,
      newRecoveryCodeId: crypto.randomUUID(),
      newRecoveryCodeHash: await hashRecoveryCode(this.env, replacementCode),
      eventId: crypto.randomUUID(),
      ipHash: input.ipHash,
      now: input.now,
    });
    if (!identity || identity.status !== "ACTIVE") {
      throw new Error("Recovered identity was not activated");
    }

    return { user: toPublicUser(codeRecord.user), recoveryCode: replacementCode };
  }
}

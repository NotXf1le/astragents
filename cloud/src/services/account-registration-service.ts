import type { AccountPersistence, AccountConfiguration } from "./account-service-contracts.js";
import type { SiteIdentity } from "../auth/sites-identity.js";
import { toPublicUser } from "../domain/models.js";
import { requireString, validateDisplayName, validateProfilePalette, validateUsername } from "../domain/validation.js";
import { ApiError } from "../http/errors.js";
import type { RateLimitService } from "./rate-limit-service.js";
import { createRecoveryCode, hashRecoveryCode } from "./account-recovery-code.js";

const DEFAULT_PROFILE_PALETTE: [string, string, string] = ["#ff765c", "#7148db", "#ffd85f"];
export class AccountRegistrationService {
  constructor(private readonly env: AccountConfiguration, private readonly persistence: Pick<AccountPersistence, "identities" | "registration">, private readonly rateLimits: Pick<RateLimitService, "require">) {}
  async register(input: {
    siteIdentity: SiteIdentity;
    username: unknown;
    displayName?: unknown;
    palette?: unknown;
    termsVersion: unknown;
    privacyVersion: unknown;
    ipHash: string | null;
    userAgentHash: string | null;
    now: number;
  }): Promise<{ user: ReturnType<typeof toPublicUser>; recoveryCode: string }> {
    await this.rateLimits.require({
      scope: "registration",
      subject: input.siteIdentity.subjectHash,
      limit: 5,
      windowSeconds: 60 * 60,
      now: input.now,
    });

    if (await this.persistence.identities.findIdentity(input.siteIdentity.subjectHash,input.siteIdentity.provider)) {
      throw new ApiError(409, "ACCOUNT_ALREADY_EXISTS", "An account already exists for this identity");
    }

    const username = validateUsername(input.username);
    const displayName = input.displayName === undefined ? username : validateDisplayName(input.displayName);
    const palette = input.palette === undefined ? DEFAULT_PROFILE_PALETTE : validateProfilePalette(input.palette);
    const termsVersion = requireString(input.termsVersion, "TERMS_VERSION_INVALID", "Terms version", 64);
    const privacyVersion = requireString(input.privacyVersion, "PRIVACY_VERSION_INVALID", "Privacy version", 64);

    if (termsVersion !== this.env.CURRENT_TERMS_VERSION || privacyVersion !== this.env.CURRENT_PRIVACY_VERSION) {
      throw new ApiError(409, "LEGAL_VERSION_MISMATCH", "The current legal documents must be accepted", {
        termsVersion: this.env.CURRENT_TERMS_VERSION,
        privacyVersion: this.env.CURRENT_PRIVACY_VERSION,
      });
    }

    if (await this.persistence.identities.findUserByUsername(username)) {
      throw new ApiError(409, "USERNAME_TAKEN", "This username is already in use");
    }

    const recoveryCode = createRecoveryCode();
    const userId = crypto.randomUUID();
    try {
      const record = await this.persistence.registration.createRegistration({
        userId,
        identityId: crypto.randomUUID(),
        subjectHash: input.siteIdentity.subjectHash,
        provider: input.siteIdentity.provider,
        username,
        displayName,
        paletteJson: JSON.stringify(palette),
        usernameHistoryId: crypto.randomUUID(),
        termsAcceptanceId: crypto.randomUUID(),
        termsVersion,
        privacyAcceptanceId: crypto.randomUUID(),
        privacyVersion,
        recoveryCodeId: crypto.randomUUID(),
        recoveryCodeHash: await hashRecoveryCode(this.env, recoveryCode),
        securityEventId: crypto.randomUUID(),
        ipHash: input.ipHash,
        userAgentHash: input.userAgentHash,
        now: input.now,
      });
      return { user: toPublicUser(record.user), recoveryCode };
    } catch (error) {
      if (await this.persistence.identities.findIdentity(input.siteIdentity.subjectHash,input.siteIdentity.provider)) {
        throw new ApiError(409, "ACCOUNT_ALREADY_EXISTS", "An account already exists for this identity");
      }
      if (await this.persistence.identities.findUserByUsername(username)) {
        throw new ApiError(409, "USERNAME_TAKEN", "This username is already in use");
      }
      throw error;
    }
  }
}

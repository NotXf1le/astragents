import type { AccountPrincipal, AccountPersistence, AccountConfiguration, LegalAcceptanceState } from "./account-service-contracts.js";
import { requireString } from "../domain/validation.js";
import { ApiError } from "../http/errors.js";
import type { RateLimitService } from "./rate-limit-service.js";


export class AccountLegalService {
  constructor(private readonly env: Pick<AccountConfiguration, "CURRENT_TERMS_VERSION" | "CURRENT_PRIVACY_VERSION">, private readonly legal: AccountPersistence["legal"], private readonly rateLimits: Pick<RateLimitService, "require">) {}
  async getLegalAcceptanceState(userId: string): Promise<LegalAcceptanceState> {
    const state = await this.legal.getLegalAcceptanceState(
      userId,
      this.env.CURRENT_TERMS_VERSION,
      this.env.CURRENT_PRIVACY_VERSION,
    );
    return {
      termsVersion: this.env.CURRENT_TERMS_VERSION,
      privacyVersion: this.env.CURRENT_PRIVACY_VERSION,
      ...state,
      acceptanceRequired: !state.termsAccepted || !state.privacyAccepted,
    };
  }

  async requireCurrentLegalAcceptance(userId: string): Promise<void> {
    const state = await this.getLegalAcceptanceState(userId);
    if (state.acceptanceRequired) {
      throw new ApiError(428, "LEGAL_ACCEPTANCE_REQUIRED", "Accept the current legal documents before starting research", {
        termsVersion: state.termsVersion,
        privacyVersion: state.privacyVersion,
      });
    }
  }

  async acceptCurrentLegalDocuments(input: {
    principal: AccountPrincipal;
    termsVersion: unknown;
    privacyVersion: unknown;
    ipHash: string | null;
    userAgentHash: string | null;
    now: number;
  }): Promise<LegalAcceptanceState> {
    await this.rateLimits.require({
      scope: "legal-acceptance",
      subject: input.principal.user.id,
      limit: 10,
      windowSeconds: 60 * 60,
      now: input.now,
    });

    const termsVersion = requireString(input.termsVersion, "TERMS_VERSION_INVALID", "Terms version", 64);
    const privacyVersion = requireString(input.privacyVersion, "PRIVACY_VERSION_INVALID", "Privacy version", 64);
    if (termsVersion !== this.env.CURRENT_TERMS_VERSION || privacyVersion !== this.env.CURRENT_PRIVACY_VERSION) {
      throw new ApiError(409, "LEGAL_VERSION_MISMATCH", "The current legal documents must be accepted", {
        termsVersion: this.env.CURRENT_TERMS_VERSION,
        privacyVersion: this.env.CURRENT_PRIVACY_VERSION,
      });
    }

    const current = await this.getLegalAcceptanceState(input.principal.user.id);
    if (!current.acceptanceRequired) {
      return current;
    }

    await this.legal.acceptLegalDocuments({
      userId: input.principal.user.id,
      identityId: input.principal.identity.id,
      termsAcceptanceId: crypto.randomUUID(),
      termsVersion,
      privacyAcceptanceId: crypto.randomUUID(),
      privacyVersion,
      eventId: crypto.randomUUID(),
      ipHash: input.ipHash,
      userAgentHash: input.userAgentHash,
      now: input.now,
    });
    return this.getLegalAcceptanceState(input.principal.user.id);
  }
}

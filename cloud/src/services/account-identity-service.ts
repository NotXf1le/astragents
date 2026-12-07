import type { AccountPrincipal, AccountPersistence, AccountConfiguration, LegalAcceptanceState } from "./account-service-contracts.js";
import type { SiteIdentity } from "../auth/sites-identity.js";
import { toPublicUser } from "../domain/models.js";
import { ApiError } from "../http/errors.js";
import { randomHumanCode } from "../auth/crypto.js";
import type { AccountLegalService } from "./account-legal-service.js";

function suggestedUsername(identity: SiteIdentity): string {
  const source = identity.fullName || identity.email.split("@", 1)[0] || "agent";
  const base = source
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "")
    .slice(0, 16);
  const prefix = base.length >= 3 ? base : "agent";
  return `${prefix}_${randomHumanCode(4).toLowerCase()}`.slice(0, 24);
}


export class AccountIdentityService {
  constructor(private readonly identities: AccountPersistence["identities"], private readonly legal: Pick<AccountLegalService, "getLegalAcceptanceState">, private readonly env: Pick<AccountConfiguration, "CURRENT_TERMS_VERSION" | "CURRENT_PRIVACY_VERSION">) {}
  async lookup(siteIdentity: SiteIdentity, now: number): Promise<AccountPrincipal | null> {
    const identity = await this.identities.findIdentity(siteIdentity.subjectHash,siteIdentity.provider);
    if (!identity) {
      return null;
    }
    const user = await this.identities.findUser(identity.user_id);
    if (!user) {
      throw new Error(`Identity ${identity.id} references a missing user`);
    }
    if (identity.status === "ACTIVE") {
      await this.identities.touchIdentity(identity.id, now);
    }
    return { identity, user, siteIdentity };
  }

  async requireActive(siteIdentity: SiteIdentity, now: number): Promise<AccountPrincipal> {
    const principal = await this.lookup(siteIdentity, now);
    if (!principal) {
      throw new ApiError(401, "REGISTRATION_REQUIRED", "An Astragents account is required");
    }
    if (principal.identity.status === "REVOKED") {
      throw new ApiError(403, "IDENTITY_REVOKED", "This sign-in identity is no longer linked to the account");
    }
    if (principal.identity.status === "DELETED" || principal.user.status === "DELETED") {
      throw new ApiError(410, "ACCOUNT_DELETED", "This Astragents account has been deleted");
    }
    if (principal.user.status === "BLOCKED") {
      throw new ApiError(403, "ACCOUNT_BLOCKED", "This Astragents account is blocked");
    }
    return principal;
  }

  async registrationContext(siteIdentity: SiteIdentity, now: number): Promise<{
    registrationRequired: boolean;
    accountState: "ACTIVE" | "BLOCKED" | "DELETED" | "IDENTITY_REVOKED" | "UNREGISTERED";
    suggestedUsername: string;
    user: ReturnType<typeof toPublicUser> | null;
    legalAcceptance: LegalAcceptanceState;
  }> {
    const principal = await this.lookup(siteIdentity, now);
    if (!principal) {
      return {
        registrationRequired: true,
        accountState: "UNREGISTERED",
        suggestedUsername: suggestedUsername(siteIdentity),
        user: null,
        legalAcceptance: {
          termsVersion: this.env.CURRENT_TERMS_VERSION,
          privacyVersion: this.env.CURRENT_PRIVACY_VERSION,
          termsAccepted: false,
          privacyAccepted: false,
          acceptanceRequired: true,
        },
      };
    }

    const legalAcceptance = await this.legal.getLegalAcceptanceState(principal.user.id);

    return {
      registrationRequired: false,
      accountState: principal.identity.status === "REVOKED" ? "IDENTITY_REVOKED" : principal.user.status,
      suggestedUsername: principal.user.username ?? suggestedUsername(siteIdentity),
      user: principal.user.username ? toPublicUser(principal.user) : null,
      legalAcceptance,
    };
  }
}

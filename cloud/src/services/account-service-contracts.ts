import type { Env } from "../env.js";
import type { SiteIdentity } from "../auth/sites-identity.js";
import type { AuthIdentityRow, UserRow } from "../domain/models.js";
import type { IdentityRepository } from "../db/identity-repository.js";
import type { LegalAcceptanceRepository } from "../db/legal-acceptance-repository.js";
import type { AccountRegistrationRepository } from "../db/account-registration-repository.js";
import type { AccountProfileRepository } from "../db/account-profile-repository.js";
import type { AccountRecoveryRepository } from "../db/account-recovery-repository.js";
import type { AccountLifecycleRepository } from "../db/account-lifecycle-repository.js";

export interface AccountPrincipal {
  identity: AuthIdentityRow;
  user: UserRow;
  siteIdentity: SiteIdentity;
}

export interface LegalAcceptanceState {
  termsVersion: string;
  privacyVersion: string;
  termsAccepted: boolean;
  privacyAccepted: boolean;
  acceptanceRequired: boolean;
}

export type AccountConfiguration = Pick<Env, "CURRENT_TERMS_VERSION" | "CURRENT_PRIVACY_VERSION" | "RECOVERY_CODE_PEPPER">;
export interface AccountPersistence {
  identities: Pick<IdentityRepository, "findIdentity" | "findUser" | "findUserByUsername" | "touchIdentity">;
  legal: Pick<LegalAcceptanceRepository, "getLegalAcceptanceState" | "acceptLegalDocuments">;
  registration: Pick<AccountRegistrationRepository, "createRegistration">;
  profile: Pick<AccountProfileRepository, "changeUsername" | "updateProfile">;
  recovery: Pick<AccountRecoveryRepository, "rotateRecoveryCode" | "findActiveRecoveryCode" | "recoverIdentity">;
  lifecycle: Pick<AccountLifecycleRepository, "deleteAccount">;
}

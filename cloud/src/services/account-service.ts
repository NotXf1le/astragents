import type { AccountConfiguration, AccountPersistence } from "./account-service-contracts.js";
import type { RateLimitService } from "./rate-limit-service.js";
import { AccountIdentityService } from "./account-identity-service.js";
import { AccountLegalService } from "./account-legal-service.js";
import { AccountRegistrationService } from "./account-registration-service.js";
import { AccountProfileService } from "./account-profile-service.js";
import { AccountRecoveryService } from "./account-recovery-service.js";
import { AccountLifecycleService } from "./account-lifecycle-service.js";
export type { AccountPrincipal, LegalAcceptanceState, AccountPersistence } from "./account-service-contracts.js";

export class AccountService {
  readonly lookup: AccountIdentityService["lookup"];
  readonly requireActive: AccountIdentityService["requireActive"];
  readonly registrationContext: AccountIdentityService["registrationContext"];
  readonly getLegalAcceptanceState: AccountLegalService["getLegalAcceptanceState"];
  readonly requireCurrentLegalAcceptance: AccountLegalService["requireCurrentLegalAcceptance"];
  readonly acceptCurrentLegalDocuments: AccountLegalService["acceptCurrentLegalDocuments"];
  readonly register: AccountRegistrationService["register"];
  readonly changeUsername: AccountProfileService["changeUsername"];
  readonly updateProfile: AccountProfileService["updateProfile"];
  readonly rotateRecoveryCode: AccountRecoveryService["rotateRecoveryCode"];
  readonly recover: AccountRecoveryService["recover"];
  readonly deleteAccount: AccountLifecycleService["deleteAccount"];

  constructor(env: AccountConfiguration, persistence: AccountPersistence, rateLimits: Pick<RateLimitService, "require">) {
    const legal = new AccountLegalService(env, persistence.legal, rateLimits);
    const identity = new AccountIdentityService(persistence.identities, legal, env);
    const registration = new AccountRegistrationService(env, persistence, rateLimits);
    const profile = new AccountProfileService(persistence, rateLimits);
    const recovery = new AccountRecoveryService(env, persistence, rateLimits);
    const lifecycle = new AccountLifecycleService(persistence.lifecycle);
    this.lookup = identity.lookup.bind(identity);
    this.requireActive = identity.requireActive.bind(identity);
    this.registrationContext = identity.registrationContext.bind(identity);
    this.getLegalAcceptanceState = legal.getLegalAcceptanceState.bind(legal);
    this.requireCurrentLegalAcceptance = legal.requireCurrentLegalAcceptance.bind(legal);
    this.acceptCurrentLegalDocuments = legal.acceptCurrentLegalDocuments.bind(legal);
    this.register = registration.register.bind(registration);
    this.changeUsername = profile.changeUsername.bind(profile);
    this.updateProfile = profile.updateProfile.bind(profile);
    this.rotateRecoveryCode = recovery.rotateRecoveryCode.bind(recovery);
    this.recover = recovery.recover.bind(recovery);
    this.deleteAccount = lifecycle.deleteAccount.bind(lifecycle);
  }
}

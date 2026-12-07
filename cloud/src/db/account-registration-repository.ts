import type { AuthIdentityRow, IdentityProvider, UserRow } from "../domain/models.js";
import type { D1Database } from "./d1.js";
import type { IdentityRepository } from "./identity-repository.js";

export interface RegistrationRecord {
  user: UserRow;
  identity: AuthIdentityRow;
}

export interface CreateRegistrationInput {
  userId: string;
  identityId: string;
  subjectHash: string;
  provider?: IdentityProvider;
  username: string;
  displayName: string;
  paletteJson: string;
  usernameHistoryId: string;
  termsAcceptanceId: string;
  termsVersion: string;
  privacyAcceptanceId: string;
  privacyVersion: string;
  recoveryCodeId: string;
  recoveryCodeHash: string;
  securityEventId: string;
  ipHash: string | null;
  userAgentHash: string | null;
  now: number;
}

export class AccountRegistrationRepository {
  constructor(private readonly db: D1Database, private readonly identities: Pick<IdentityRepository, "findUser" | "findIdentity">) {}

  async createRegistration(input: CreateRegistrationInput): Promise<RegistrationRecord> {
    await this.db.batch([
      this.db.prepare(`
        INSERT INTO users (
          id, status, username, username_normalized, username_changed_at,
          calibration_score, completed_count, consensus_contribution_count,
          row_version, created_at, updated_at, deleted_at
        ) VALUES (?, 'ACTIVE', ?, ?, ?, 1.0, 0, 0, 1, ?, ?, NULL)
      `).bind(input.userId, input.username, input.username, input.now, input.now, input.now),
      this.db.prepare(`
        INSERT INTO user_profiles (user_id, display_name, palette_json, updated_at)
        VALUES (?, ?, ?, ?)
      `).bind(input.userId, input.displayName, input.paletteJson, input.now),
      this.db.prepare(`
        INSERT INTO auth_identities (
          id, user_id, provider, subject_hash, status, created_at, last_seen_at, revoked_at
        ) VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, NULL)
      `).bind(input.identityId, input.userId, input.provider ?? "CHATGPT_SITES", input.subjectHash, input.now, input.now),
      this.db.prepare(`
        INSERT INTO user_runtime_state (
          user_id, active_node_session_id, executor_epoch, executor_lease_expires_at, updated_at
        ) VALUES (?, NULL, 0, NULL, ?)
      `).bind(input.userId, input.now),
      this.db.prepare(`
        INSERT INTO username_history (
          id, user_id, username, username_normalized, event_type, reason, created_at
        ) VALUES (?, ?, ?, ?, 'CLAIMED', 'REGISTRATION', ?)
      `).bind(input.usernameHistoryId, input.userId, input.username, input.username, input.now),
      this.db.prepare(`
        INSERT INTO legal_acceptances (
          id, user_id, document_type, document_version, identity_id,
          ip_hash, user_agent_hash, accepted_at
        ) VALUES (?, ?, 'TERMS', ?, ?, ?, ?, ?)
      `).bind(
        input.termsAcceptanceId,
        input.userId,
        input.termsVersion,
        input.identityId,
        input.ipHash,
        input.userAgentHash,
        input.now,
      ),
      this.db.prepare(`
        INSERT INTO legal_acceptances (
          id, user_id, document_type, document_version, identity_id,
          ip_hash, user_agent_hash, accepted_at
        ) VALUES (?, ?, 'PRIVACY', ?, ?, ?, ?, ?)
      `).bind(
        input.privacyAcceptanceId,
        input.userId,
        input.privacyVersion,
        input.identityId,
        input.ipHash,
        input.userAgentHash,
        input.now,
      ),
      this.db.prepare(`
        INSERT INTO account_recovery_codes (
          id, user_id, code_hash, created_at, expires_at, consumed_at, revoked_at
        ) VALUES (?, ?, ?, ?, NULL, NULL, NULL)
      `).bind(input.recoveryCodeId, input.userId, input.recoveryCodeHash, input.now),
      this.db.prepare(`
        INSERT INTO security_events (
          id, actor_kind, actor_id, event_type, target_kind, target_id,
          ip_hash, metadata_json, created_at
        ) VALUES (?, 'USER', ?, 'ACCOUNT_REGISTERED', 'USER', ?, ?, '{}', ?)
      `).bind(input.securityEventId, input.userId, input.userId, input.ipHash, input.now),
    ]);

    const [user, identity] = await Promise.all([
      this.identities.findUser(input.userId),
      this.identities.findIdentity(input.subjectHash,input.provider),
    ]);
    if (!user || !identity) {
      throw new Error("Registration transaction completed without readable records");
    }
    return { user, identity };
  }
}

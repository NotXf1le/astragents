import type { AuthIdentityRow, IdentityProvider, UserRow } from "../domain/models.js";
import type { D1Database } from "./d1.js";
import type { IdentityRepository } from "./identity-repository.js";

export class AccountRecoveryRepository {
  constructor(private readonly db: D1Database, private readonly identities: Pick<IdentityRepository, "findIdentity">) {}

  async rotateRecoveryCode(input: {
    userId: string;
    codeId: string;
    codeHash: string;
    eventId: string;
    ipHash: string | null;
    now: number;
  }): Promise<void> {
    await this.db.batch([
      this.db.prepare(`
        UPDATE account_recovery_codes
        SET revoked_at = ?
        WHERE user_id = ? AND consumed_at IS NULL AND revoked_at IS NULL
      `).bind(input.now, input.userId),
      this.db.prepare(`
        INSERT INTO account_recovery_codes (
          id, user_id, code_hash, created_at, expires_at, consumed_at, revoked_at
        ) VALUES (?, ?, ?, ?, NULL, NULL, NULL)
      `).bind(input.codeId, input.userId, input.codeHash, input.now),
      this.db.prepare(`
        INSERT INTO security_events (
          id, actor_kind, actor_id, event_type, target_kind, target_id,
          ip_hash, metadata_json, created_at
        ) VALUES (?, 'USER', ?, 'RECOVERY_CODE_ROTATED', 'USER', ?, ?, '{}', ?)
      `).bind(input.eventId, input.userId, input.userId, input.ipHash, input.now),
    ]);
  }

  async findActiveRecoveryCode(codeHash: string, now: number): Promise<{ codeId: string; user: UserRow } | null> {
    const row = await this.db.prepare(`
      SELECT
        rc.id AS code_id,
        u.id, u.status, u.username, u.username_normalized, u.username_changed_at,
        p.display_name, p.palette_json,
        u.calibration_score, u.completed_count, u.consensus_contribution_count,
        u.row_version, u.created_at, u.updated_at, u.deleted_at
      FROM account_recovery_codes rc
      JOIN users u ON u.id = rc.user_id
      LEFT JOIN user_profiles p ON p.user_id = u.id
      WHERE rc.code_hash = ?
        AND rc.consumed_at IS NULL
        AND rc.revoked_at IS NULL
        AND (rc.expires_at IS NULL OR rc.expires_at > ?)
    `).bind(codeHash, now).first<RecoveryCodeJoinRow>();

    if (!row) {
      return null;
    }
    return { codeId: row.code_id, user: rowToUser(row) };
  }

  async recoverIdentity(input: {
    user: UserRow;
    recoveryCodeId: string;
    existingIdentity: AuthIdentityRow | null;
    identityId: string;
    subjectHash: string;
    provider?: IdentityProvider;
    newRecoveryCodeId: string;
    newRecoveryCodeHash: string;
    eventId: string;
    ipHash: string | null;
    now: number;
  }): Promise<AuthIdentityRow | null> {
    const identityStatement = input.existingIdentity
      ? this.db.prepare(`
          UPDATE auth_identities
          SET user_id = ?, status = 'ACTIVE', last_seen_at = ?, revoked_at = NULL
          WHERE id = ? AND user_id = ? AND status = 'REVOKED'
        `).bind(input.user.id, input.now, input.existingIdentity.id, input.user.id)
      : this.db.prepare(`
          INSERT INTO auth_identities (
            id, user_id, provider, subject_hash, status, created_at, last_seen_at, revoked_at
          ) VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, NULL)
        `).bind(input.identityId, input.user.id, input.provider ?? "CHATGPT_SITES", input.subjectHash, input.now, input.now);

    await this.db.batch([
      this.db.prepare(`
        UPDATE auth_identities
        SET status = 'REVOKED', revoked_at = ?
        WHERE user_id = ? AND status = 'ACTIVE'
      `).bind(input.now, input.user.id),
      identityStatement,
      this.db.prepare(`
        UPDATE account_recovery_codes
        SET consumed_at = ?
        WHERE id = ? AND consumed_at IS NULL AND revoked_at IS NULL
      `).bind(input.now, input.recoveryCodeId),
      this.db.prepare(`
        INSERT INTO account_recovery_codes (
          id, user_id, code_hash, created_at, expires_at, consumed_at, revoked_at
        ) VALUES (?, ?, ?, ?, NULL, NULL, NULL)
      `).bind(input.newRecoveryCodeId, input.user.id, input.newRecoveryCodeHash, input.now),
      this.db.prepare(`
        UPDATE node_sessions
        SET status = 'REVOKED', token_version = token_version + 1, revoked_at = ?
        WHERE user_id = ? AND status = 'ACTIVE'
      `).bind(input.now, input.user.id),
      this.db.prepare(`
        UPDATE user_runtime_state
        SET active_node_session_id = NULL,
            executor_epoch = executor_epoch + 1,
            executor_lease_expires_at = NULL,
            updated_at = ?
        WHERE user_id = ?
      `).bind(input.now, input.user.id),
      this.db.prepare(`
        UPDATE assignments
        SET state = 'CANCELLED_BY_MIGRATION', closed_at = ?
        WHERE user_id = ? AND state = 'OPEN'
      `).bind(input.now, input.user.id),
      this.db.prepare(`
        INSERT INTO security_events (
          id, actor_kind, actor_id, event_type, target_kind, target_id,
          ip_hash, metadata_json, created_at
        ) VALUES (?, 'USER', ?, 'ACCOUNT_IDENTITY_RECOVERED', 'USER', ?, ?, '{}', ?)
      `).bind(input.eventId, input.user.id, input.user.id, input.ipHash, input.now),
    ]);

    return this.identities.findIdentity(input.subjectHash,input.provider);
  }
}

interface RecoveryCodeJoinRow extends UserRow {
  code_id: string;
}

function rowToUser(row: RecoveryCodeJoinRow): UserRow {
  return {
    id: row.id,
    status: row.status,
    username: row.username,
    username_normalized: row.username_normalized,
    username_changed_at: row.username_changed_at,
    display_name: row.display_name,
    palette_json: row.palette_json,
    calibration_score: Number(row.calibration_score),
    completed_count: Number(row.completed_count),
    consensus_contribution_count: Number(row.consensus_contribution_count),
    row_version: Number(row.row_version),
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
    deleted_at: row.deleted_at,
  };
}

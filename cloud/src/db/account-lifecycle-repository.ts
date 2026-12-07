import type { UserRow } from "../domain/models.js";
import type { D1Database } from "./d1.js";
import type { D1Result } from "./d1.js";
import { changedRows } from "./d1.js";
import type { IdentityRepository } from "./identity-repository.js";

export class AccountLifecycleRepository {
  constructor(private readonly db: D1Database, private readonly identities: Pick<IdentityRepository, "findUser">) {}

  async deleteAccount(input: {
    user: UserRow;
    eventId: string;
    ipHash: string | null;
    now: number;
  }): Promise<boolean> {
    const results = await this.db.batch([
      this.db.prepare(`
        UPDATE users
        SET status = 'DELETED', username = NULL, username_normalized = NULL,
            username_changed_at = NULL, deleted_at = ?, updated_at = ?,
            row_version = row_version + 1
        WHERE id = ? AND row_version = ? AND status = 'ACTIVE'
      `).bind(input.now, input.now, input.user.id, input.user.row_version),
      this.db.prepare(`
        DELETE FROM user_profiles
        WHERE user_id = ?
          AND EXISTS (
            SELECT 1 FROM users
            WHERE id = ? AND status = 'DELETED' AND updated_at = ?
          )
      `).bind(input.user.id, input.user.id, input.now),
      this.db.prepare(`
        UPDATE auth_identities
        SET status = 'DELETED', revoked_at = ?
        WHERE user_id = ? AND status <> 'DELETED'
      `).bind(input.now, input.user.id),
      this.db.prepare(`
        UPDATE account_recovery_codes
        SET revoked_at = ?
        WHERE user_id = ? AND consumed_at IS NULL AND revoked_at IS NULL
      `).bind(input.now, input.user.id),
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
        SET state = 'CANCELLED_BY_ADMIN', closed_at = ?
        WHERE user_id = ? AND state = 'OPEN'
      `).bind(input.now, input.user.id),
      this.db.prepare(`
        INSERT INTO security_events (
          id, actor_kind, actor_id, event_type, target_kind, target_id,
          ip_hash, metadata_json, created_at
        )
        SELECT ?, 'USER', ?, 'ACCOUNT_DELETED', 'USER', ?, ?, '{}', ?
        WHERE EXISTS (
          SELECT 1 FROM users WHERE id = ? AND status = 'DELETED' AND updated_at = ?
        )
      `).bind(
        input.eventId,
        input.user.id,
        input.user.id,
        input.ipHash,
        input.now,
        input.user.id,
        input.now,
      ),
    ]);

    return changedRows(results[0] as D1Result) === 1;
  }

  async setBlocked(input: {
    userId: string;
    blocked: boolean;
    eventId: string;
    now: number;
  }): Promise<UserRow | null> {
    const user = await this.identities.findUser(input.userId);
    if (!user || user.status === "DELETED") {
      return null;
    }

    const targetStatus = input.blocked ? "BLOCKED" : "ACTIVE";
    const statements = [
      this.db.prepare(`
        UPDATE users
        SET status = ?, row_version = row_version + 1, updated_at = ?
        WHERE id = ? AND status <> 'DELETED'
      `).bind(targetStatus, input.now, input.userId),
    ];

    if (input.blocked) {
      statements.push(
        this.db.prepare(`
          UPDATE node_sessions
          SET status = 'REVOKED', token_version = token_version + 1, revoked_at = ?
          WHERE user_id = ? AND status = 'ACTIVE'
        `).bind(input.now, input.userId),
        this.db.prepare(`
          UPDATE user_runtime_state
          SET active_node_session_id = NULL,
              executor_epoch = executor_epoch + 1,
              executor_lease_expires_at = NULL,
              updated_at = ?
          WHERE user_id = ?
        `).bind(input.now, input.userId),
        this.db.prepare(`
          UPDATE assignments
          SET state = 'CANCELLED_BY_ADMIN', closed_at = ?
          WHERE user_id = ? AND state = 'OPEN'
        `).bind(input.now, input.userId),
      );
    }

    statements.push(this.db.prepare(`
      INSERT INTO security_events (
        id, actor_kind, actor_id, event_type, target_kind, target_id,
        ip_hash, metadata_json, created_at
      ) VALUES (?, 'ADMIN', NULL, ?, 'USER', ?, NULL, '{}', ?)
    `).bind(input.eventId, input.blocked ? "ACCOUNT_BLOCKED" : "ACCOUNT_UNBLOCKED", input.userId, input.now));

    await this.db.batch(statements);
    return this.identities.findUser(input.userId);
  }
}

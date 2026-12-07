import type { UserRow } from "../domain/models.js";
import type { D1Database } from "./d1.js";
import type { D1Result } from "./d1.js";
import { changedRows } from "./d1.js";
import type { IdentityRepository } from "./identity-repository.js";

export class AccountProfileRepository {
  constructor(private readonly db: D1Database, private readonly identities: Pick<IdentityRepository, "findUser">) {}

  async changeUsername(input: {
    user: UserRow;
    username: string;
    securityEventId: string;
    ipHash: string | null;
    now: number;
  }): Promise<UserRow | null> {
    const results = await this.db.batch([
      this.db.prepare(`
        UPDATE users
        SET username = ?, username_normalized = ?, username_changed_at = ?,
            row_version = row_version + 1, updated_at = ?
        WHERE id = ? AND row_version = ? AND status = 'ACTIVE'
      `).bind(
        input.username,
        input.username,
        input.now,
        input.now,
        input.user.id,
        input.user.row_version,
      ),
      this.db.prepare(`
        INSERT INTO security_events (
          id, actor_kind, actor_id, event_type, target_kind, target_id,
          ip_hash, metadata_json, created_at
        )
        SELECT ?, 'USER', ?, 'USERNAME_CHANGED', 'USER', ?, ?, ?, ?
        WHERE EXISTS (
          SELECT 1 FROM users
          WHERE id = ? AND row_version = ? AND username_normalized = ? AND updated_at = ?
        )
      `).bind(
        input.securityEventId,
        input.user.id,
        input.user.id,
        input.ipHash,
        JSON.stringify({ previousUsername: input.user.username, username: input.username }),
        input.now,
        input.user.id,
        input.user.row_version + 1,
        input.username,
        input.now,
      ),
    ]);

    if (changedRows(results[0] as D1Result) !== 1) {
      return null;
    }
    return this.identities.findUser(input.user.id);
  }

  async updateProfile(input: {
    user: UserRow;
    username: string;
    displayName: string;
    paletteJson: string;
    usernameChanged: boolean;
    actorKind: "USER" | "NODE_SESSION";
    actorId: string;
    profileEventId: string;
    usernameEventId: string;
    ipHash: string | null;
    now: number;
  }): Promise<UserRow | null> {
    const nextRowVersion = input.user.row_version + 1;
    const statements = [
      this.db.prepare(`
        UPDATE users
        SET username = ?, username_normalized = ?,
            username_changed_at = CASE WHEN ? = 1 THEN ? ELSE username_changed_at END,
            row_version = row_version + 1, updated_at = ?
        WHERE id = ? AND row_version = ? AND status = 'ACTIVE'
      `).bind(
        input.username,
        input.username,
        input.usernameChanged ? 1 : 0,
        input.now,
        input.now,
        input.user.id,
        input.user.row_version,
      ),
      this.db.prepare(`
        INSERT INTO user_profiles (user_id, display_name, palette_json, updated_at)
        SELECT ?, ?, ?, ?
        WHERE EXISTS (
          SELECT 1 FROM users
          WHERE id = ? AND row_version = ? AND username_normalized = ? AND updated_at = ?
        )
        ON CONFLICT(user_id) DO UPDATE SET
          display_name = excluded.display_name,
          palette_json = excluded.palette_json,
          updated_at = excluded.updated_at
      `).bind(
        input.user.id,
        input.displayName,
        input.paletteJson,
        input.now,
        input.user.id,
        nextRowVersion,
        input.username,
        input.now,
      ),
      this.db.prepare(`
        INSERT INTO security_events (
          id, actor_kind, actor_id, event_type, target_kind, target_id,
          ip_hash, metadata_json, created_at
        )
        SELECT ?, ?, ?, 'PROFILE_UPDATED', 'USER', ?, ?, ?, ?
        WHERE EXISTS (
          SELECT 1 FROM users
          WHERE id = ? AND row_version = ? AND username_normalized = ? AND updated_at = ?
        )
      `).bind(
        input.profileEventId,
        input.actorKind,
        input.actorId,
        input.user.id,
        input.ipHash,
        JSON.stringify({ fields: ["displayName", "palette"] }),
        input.now,
        input.user.id,
        nextRowVersion,
        input.username,
        input.now,
      ),
    ];

    if (input.usernameChanged) {
      statements.push(this.db.prepare(`
        INSERT INTO security_events (
          id, actor_kind, actor_id, event_type, target_kind, target_id,
          ip_hash, metadata_json, created_at
        )
        SELECT ?, ?, ?, 'USERNAME_CHANGED', 'USER', ?, ?, ?, ?
        WHERE EXISTS (
          SELECT 1 FROM users
          WHERE id = ? AND row_version = ? AND username_normalized = ? AND updated_at = ?
        )
      `).bind(
        input.usernameEventId,
        input.actorKind,
        input.actorId,
        input.user.id,
        input.ipHash,
        JSON.stringify({ previousUsername: input.user.username, username: input.username }),
        input.now,
        input.user.id,
        nextRowVersion,
        input.username,
        input.now,
      ));
    }

    const results = await this.db.batch(statements);
    if (changedRows(results[0] as D1Result) !== 1) {
      return null;
    }
    return this.identities.findUser(input.user.id);
  }
}

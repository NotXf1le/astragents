import type { AuthIdentityRow, IdentityProvider, UserRow } from "../domain/models.js";
import type { D1Database } from "./d1.js";
import { changedRows } from "./d1.js";

export class IdentityRepository {
  constructor(private readonly db: D1Database) {}

  async findIdentity(subjectHash: string, provider: IdentityProvider = "CHATGPT_SITES"): Promise<AuthIdentityRow | null> {
    return this.db.prepare(`
      SELECT id, user_id, provider, subject_hash, status, created_at, last_seen_at, revoked_at
      FROM auth_identities
      WHERE provider = ? AND subject_hash = ?
    `).bind(provider,subjectHash).first<AuthIdentityRow>();
  }

  async linkIdentity(input:{userId:string;activeIdentityId:string;provider:IdentityProvider;subjectHash:string;now:number}):Promise<AuthIdentityRow|null>{
    const id=crypto.randomUUID();
    // Both provider proofs are resolved server-side; this query also fences
    // against account deletion, blocking, and revocation during linking.
    const result=await this.db.prepare(`INSERT OR IGNORE INTO auth_identities(id,user_id,provider,subject_hash,status,created_at,last_seen_at,revoked_at)
      SELECT ?,u.id,?,?,'ACTIVE',?,?,NULL FROM users u JOIN auth_identities i ON i.user_id=u.id
      WHERE u.id=? AND u.status='ACTIVE' AND i.id=? AND i.status='ACTIVE' AND i.provider<>? RETURNING *`)
      .bind(id,input.provider,input.subjectHash,input.now,input.now,input.userId,input.activeIdentityId,input.provider).first<AuthIdentityRow>();
    if(result)return result;
    const existing=await this.findIdentity(input.subjectHash,input.provider);
    return existing?.user_id===input.userId&&existing.status==='ACTIVE'?existing:null;
  }

  async unlinkIdentity(input:{userId:string;activeIdentityId:string;provider:IdentityProvider;now:number}):Promise<boolean>{
    const result=await this.db.prepare(`UPDATE auth_identities SET status='REVOKED',revoked_at=? WHERE user_id=? AND provider=? AND status='ACTIVE'
      AND EXISTS(SELECT 1 FROM users u JOIN auth_identities i ON i.user_id=u.id WHERE u.id=? AND u.status='ACTIVE' AND i.id=? AND i.status='ACTIVE' AND i.provider<>?)`)
      .bind(input.now,input.userId,input.provider,input.userId,input.activeIdentityId,input.provider).run();
    return changedRows(result)===1;
  }

  async findUser(userId: string): Promise<UserRow | null> {
    return this.db.prepare(`${USER_SELECT} WHERE id = ?`).bind(userId).first<UserRow>();
  }

  async findUserByUsername(usernameNormalized: string): Promise<UserRow | null> {
    return this.db.prepare(`${USER_SELECT} WHERE username_normalized = ?`)
      .bind(usernameNormalized)
      .first<UserRow>();
  }

  async touchIdentity(identityId: string, now: number): Promise<void> {
    await this.db.prepare(`
      UPDATE auth_identities
      SET last_seen_at = ?
      WHERE id = ? AND status = 'ACTIVE' AND last_seen_at <= ?
    `).bind(now, identityId, now - 5 * 60).run();
  }
}

const USER_SELECT = `
  SELECT u.id, u.status, u.username, u.username_normalized, u.username_changed_at,
         p.display_name, p.palette_json,
         u.calibration_score, u.completed_count, u.consensus_contribution_count,
         u.row_version, u.created_at, u.updated_at, u.deleted_at
  FROM users u
  LEFT JOIN user_profiles p ON p.user_id = u.id
`;

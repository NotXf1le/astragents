import type { D1Database } from "./d1.js";

export class LegalAcceptanceRepository {
  constructor(private readonly db: D1Database) {}

  async getLegalAcceptanceState(
    userId: string,
    termsVersion: string,
    privacyVersion: string,
  ): Promise<{ termsAccepted: boolean; privacyAccepted: boolean }> {
    const row = await this.db.prepare(`
      SELECT
        MAX(CASE
          WHEN document_type = 'TERMS' AND document_version = ? THEN 1
          ELSE 0
        END) AS terms_accepted,
        MAX(CASE
          WHEN document_type = 'PRIVACY' AND document_version = ? THEN 1
          ELSE 0
        END) AS privacy_accepted
      FROM legal_acceptances
      WHERE user_id = ?
    `).bind(termsVersion, privacyVersion, userId).first<{
      terms_accepted: number | null;
      privacy_accepted: number | null;
    }>();

    return {
      termsAccepted: Number(row?.terms_accepted ?? 0) === 1,
      privacyAccepted: Number(row?.privacy_accepted ?? 0) === 1,
    };
  }

  async acceptLegalDocuments(input: {
    userId: string;
    identityId: string;
    termsAcceptanceId: string;
    termsVersion: string;
    privacyAcceptanceId: string;
    privacyVersion: string;
    eventId: string;
    ipHash: string | null;
    userAgentHash: string | null;
    now: number;
  }): Promise<void> {
    await this.db.batch([
      this.db.prepare(`
        INSERT OR IGNORE INTO legal_acceptances (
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
        INSERT OR IGNORE INTO legal_acceptances (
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
        INSERT INTO security_events (
          id, actor_kind, actor_id, event_type, target_kind, target_id,
          ip_hash, metadata_json, created_at
        ) VALUES (?, 'USER', ?, 'LEGAL_DOCUMENTS_ACCEPTED', 'USER', ?, ?, ?, ?)
      `).bind(
        input.eventId,
        input.userId,
        input.userId,
        input.ipHash,
        JSON.stringify({
          termsVersion: input.termsVersion,
          privacyVersion: input.privacyVersion,
        }),
        input.now,
      ),
    ]);
  }
}

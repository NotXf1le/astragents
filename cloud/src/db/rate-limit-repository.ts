import type { D1Database } from "./d1.js";

interface BucketRow {
  request_count: number;
  expires_at: number;
}

export class RateLimitRepository {
  constructor(private readonly db: D1Database) {}

  async consume(bucketKey: string, now: number, windowSeconds: number): Promise<BucketRow> {
    const expiresAt = now + windowSeconds;
    const row = await this.db.prepare(`
      INSERT INTO rate_limit_buckets (bucket_key, request_count, expires_at)
      VALUES (?, 1, ?)
      ON CONFLICT(bucket_key) DO UPDATE SET
        request_count = CASE
          WHEN rate_limit_buckets.expires_at <= ? THEN 1
          ELSE rate_limit_buckets.request_count + 1
        END,
        expires_at = CASE
          WHEN rate_limit_buckets.expires_at <= ? THEN excluded.expires_at
          ELSE rate_limit_buckets.expires_at
        END
      RETURNING request_count, expires_at
    `).bind(bucketKey, expiresAt, now, now).first<BucketRow>();

    if (!row) {
      throw new Error("Rate-limit bucket update returned no row");
    }
    return row;
  }

  async deleteExpired(now: number): Promise<void> {
    await this.db.prepare("DELETE FROM rate_limit_buckets WHERE expires_at <= ?").bind(now).run();
  }
}

import type { Env } from "../env.js";
import { hmacSha256 } from "../auth/crypto.js";
import type { RateLimitRepository } from "../db/rate-limit-repository.js";
import { ApiError } from "../http/errors.js";

export class RateLimitService {
  constructor(
    private readonly env: Pick<Env, "RATE_LIMIT_PEPPER">,
    private readonly repository: Pick<RateLimitRepository, "consume">,
  ) {}

  async require(input: {
    scope: string;
    subject: string;
    limit: number;
    windowSeconds: number;
    now: number;
  }): Promise<void> {
    const bucketKey = await hmacSha256(
      this.env.RATE_LIMIT_PEPPER,
      `rate-limit:${input.scope}:${input.subject}`,
    );
    const bucket = await this.repository.consume(bucketKey, input.now, input.windowSeconds);
    if (bucket.request_count > input.limit) {
      throw new ApiError(429, "RATE_LIMITED", "Too many requests", {
        retryAfterSeconds: Math.max(1, bucket.expires_at - input.now),
      });
    }
  }
}

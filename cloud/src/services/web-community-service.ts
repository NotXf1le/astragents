import type { Env } from "../env.js";
import type { UserRow } from "../domain/models.js";
import { toPublicUser } from "../domain/models.js";
import { listWebPublications } from "./web-publications.js";

/** The browser publication scope deliberately excludes retired Windows submissions. */
export async function webUserResults(env: Env, user: UserRow) {
  const publications = await listWebPublications(env.DB, user.username ?? null);
  const stats = {
    completedCount: publications.length,
    consensusContributionCount: 0,
    calibrationScore: 0,
    rank: null,
  };
  // Web publications have a dedicated DTO and endpoint; this account response
  // never presents the retired result schema as if it were a current report.
  return {
    user: { ...toPublicUser(user), ...stats },
    results: [],
    stats,
  };
}

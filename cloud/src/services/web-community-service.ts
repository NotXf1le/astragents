import type { Env } from "../env.js";
import type { UserRow } from "../domain/models.js";
import { toPublicUser } from "../domain/models.js";
import { countRankedPublications } from "./web-publications.js";

/** Rank current verified public reports; independent consensus has not been implemented for browser research. */
export async function webRanking(env: Env) {
  const counts = await countRankedPublications(env.DB);
  const profiles = await env.DB.prepare(`SELECT u.id,u.username,p.display_name,p.palette_json
    FROM users u JOIN user_profiles p ON p.user_id=u.id WHERE u.status='ACTIVE' AND u.username IS NOT NULL`).all<{id:string;username:string;display_name:string;palette_json:string}>();
  if (!profiles.success) throw new Error('RANKING_UNAVAILABLE');
  return (profiles.results??[]).filter(profile=>counts.has(profile.username)).map(profile=>({
    userId:profile.id,username:profile.username,displayName:profile.display_name,palette:JSON.parse(profile.palette_json) as string[],
    completedCount:counts.get(profile.username)!,consensusContributionCount:0,calibrationScore:0,
  })).sort((a,b)=>b.completedCount-a.completedCount||a.username.localeCompare(b.username)).map((profile,index)=>({...profile,rank:index+1}));
}

/** The browser publication scope deliberately excludes retired Windows submissions. */
export async function webUserResults(env: Env, user: UserRow) {
  const leader = (await webRanking(env)).find(row => row.username === user.username);
  const stats = {
    completedCount: leader?.completedCount ?? 0,
    consensusContributionCount: 0,
    calibrationScore: 0,
    rank: leader?.rank ?? null,
  };
  // Web publications have a dedicated DTO and endpoint; this account response
  // never presents the retired result schema as if it were a current report.
  return {
    user: { ...toPublicUser(user), ...stats },
    results: [],
    stats,
  };
}

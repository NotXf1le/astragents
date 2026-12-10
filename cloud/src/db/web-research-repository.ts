import { changedRows, assertD1Success, type D1Database } from "./d1.js";

export type WebResearchPhase = "QUEUED" | "RUNNING" | "COMPLETE" | "PARTIAL" | "FAILED" | "CANCELLED";
export interface WebResearchJob {
 id: string; user_id: string; request_key: string; phase: WebResearchPhase;
 revision: number; snapshot: string; model_calls: number; max_model_calls: number;
 lease_owner: string | null; lease_until: number | null; generation: number;
 created_at: number; updated_at: number;
}
export interface ResearchLease { id: string; owner: string; generation: number; }

// The delay belongs to the checkpointed, hash-bound scientific state, not the lease.
// Missing values keep existing jobs immediately claimable.
export const RESEARCH_RETRY_NOT_BEFORE_SQL = "COALESCE(json_extract(snapshot, '$.state.retryNotBefore'), 0)";

function boundedTime(now: number, ttl: number): void {
 if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(ttl) || ttl < 1 || ttl > 900) throw new Error("INVALID_LEASE");
}

// Durable D1 adapter; no API routes or production scheduler use this until
// migration, account/credit transaction and verified scientific adapters land.
export class WebResearchRepository {
 private readonly db: D1Database; constructor(db: D1Database) { this.db=db; }
 async claim(owner: string, now: number, ttl: number): Promise<WebResearchJob | null> {
  boundedTime(now,ttl);
  if (!owner) throw new Error("INVALID_LEASE");
  return this.db.prepare(`UPDATE web_research_jobs SET phase='RUNNING',lease_owner=?,lease_until=?,generation=generation+1,updated_at=?
   WHERE id=(SELECT id FROM web_research_jobs WHERE phase IN ('QUEUED','RUNNING')
     AND (lease_owner IS NULL OR lease_until<=?) AND ${RESEARCH_RETRY_NOT_BEFORE_SQL}<=? ORDER BY created_at,id LIMIT 1)
   RETURNING *`).bind(owner,now+ttl,now,now,now).first<WebResearchJob>();
 }
 async reserveModelCall(lease: ResearchLease, revision: number, now: number): Promise<WebResearchJob | null> {
  // Reserve before provider I/O; ambiguous failed calls are never refunded.
  // Each reservation advances the CAS revision, preventing duplicate reservations.
  return this.db.prepare(`UPDATE web_research_jobs SET model_calls=model_calls+1,revision=revision+1,updated_at=?
   WHERE id=? AND phase='RUNNING' AND revision=? AND lease_owner=? AND generation=? AND lease_until>?
   AND model_calls<max_model_calls RETURNING *`).bind(now,lease.id,revision,lease.owner,lease.generation,now).first<WebResearchJob>();
 }
 async save(lease: ResearchLease, revision: number, now: number, snapshot: string, phase: WebResearchPhase): Promise<boolean> {
  if (!["RUNNING","COMPLETE","PARTIAL","FAILED"].includes(phase)) throw new Error("INVALID_PHASE");
  // Release after every durable turn so the next scheduled wake can claim immediately.
  const result=await this.db.prepare(`UPDATE web_research_jobs SET snapshot=?, phase=?, revision=revision+1,updated_at=?,
   lease_owner=NULL,lease_until=NULL
   WHERE id=? AND phase='RUNNING' AND revision=? AND lease_owner=? AND generation=? AND lease_until>?`)
   .bind(snapshot,phase,now,lease.id,revision,lease.owner,lease.generation,now).run();
  assertD1Success(result,"save research");
  return changedRows(result)===1;
 }
 async cancel(userId: string,id: string,now: number): Promise<boolean> {
  const result=await this.db.prepare(`UPDATE web_research_jobs SET phase='CANCELLED',revision=revision+1,
   lease_owner=NULL,lease_until=NULL,updated_at=? WHERE user_id=? AND id=? AND phase IN ('QUEUED','RUNNING')`)
   .bind(now,userId,id).run();
  assertD1Success(result,"cancel research");
  return changedRows(result)===1;
 }
}

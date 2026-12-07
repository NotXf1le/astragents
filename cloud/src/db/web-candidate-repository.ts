import type { D1Database } from "./d1.js";
import { changedRows } from "./d1.js";

export interface WebRefillJobRow {
  id: string;
  reserved_for_user_id: string;
  protocol_version: string;
  request_key:string;
  funding:"PLATFORM"|"BYOK";
  credential_id:string|null;
  object_round_id:string|null;
  resolved_at:number|null;
  prefill_only:number;
  model_provider?:string;
  state: "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED" | "CANCELLED";
  runner_id: string|null;
  lease_expires_at: number|null;
}

export class WebCandidateRepository {
  constructor(private readonly db: D1Database) {}

  async findWebRefillJob(id:string):Promise<WebRefillJobRow|null>{
    return this.db.prepare("SELECT * FROM web_candidate_refills WHERE id=?").bind(id).first<WebRefillJobRow>();
  }
  async enqueueWebRefill(userId:string,protocolVersion:string,now:number,requestKey:string,funding:"PLATFORM"|"BYOK",credentialId:string|null,prefillOnly=false,modelProvider:string|null=null):Promise<WebRefillJobRow|null>{
    const result=await this.db.prepare(`INSERT OR IGNORE INTO web_candidate_refills(id,reserved_for_user_id,protocol_version,state,created_at,request_key,funding,credential_id,prefill_only${modelProvider?',model_provider':''})
      SELECT ?,?,?,'QUEUED',?,?,?,?,?${modelProvider?',?':''} WHERE NOT EXISTS(SELECT 1 FROM web_candidate_refills WHERE state IN ('QUEUED','RUNNING') OR (state='SUCCEEDED' AND resolved_at IS NULL))`).bind(crypto.randomUUID(),userId,protocolVersion,now,requestKey,funding,credentialId,prefillOnly?1:0,...(modelProvider?[modelProvider]:[])).run();
    if(!result.success)throw new Error("WEB_REFILL_ENQUEUE_FAILED");
    return this.db.prepare("SELECT * FROM web_candidate_refills WHERE reserved_for_user_id=? AND request_key=?").bind(userId,requestKey).first<WebRefillJobRow>();
  }

  async claimWebRefill(runnerId:string,now:number,leaseExpiresAt:number):Promise<WebRefillJobRow|null>{
    const row=await this.db.prepare("SELECT id FROM web_candidate_refills WHERE state='QUEUED' OR (state='RUNNING' AND lease_expires_at<=?) ORDER BY created_at LIMIT 1").bind(now).first<{id:string}>();
    if(!row)return null;
    const result=await this.db.prepare("UPDATE web_candidate_refills SET state='RUNNING',runner_id=?,claimed_at=?,lease_expires_at=? WHERE id=? AND (state='QUEUED' OR (state='RUNNING' AND lease_expires_at<=?))").bind(runnerId,now,leaseExpiresAt,row.id,now).run();
    return changedRows(result)===1?this.findWebRefillJob(row.id):null;
  }

  async failWebRefill(jobId:string,runnerId:string,code:string,now:number):Promise<boolean>{
    const result=await this.db.prepare("UPDATE web_candidate_refills SET state='FAILED',failure_code=?,completed_at=?,lease_expires_at=NULL WHERE id=? AND state='RUNNING' AND runner_id=? AND lease_expires_at>?").bind(code,now,jobId,runnerId,now).run();
    return changedRows(result)===1;
  }

}

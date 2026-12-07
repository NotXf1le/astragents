import type { D1Database } from './d1.js';
import type { ResearchLease } from './web-research-repository.js';

const domains=['X_RAY','INFRARED','ULTRAVIOLET','RADIO'] as const;
type Domain=typeof domains[number];
type Receipt={job_id:string;domain:Domain;call_id:string;packet_hash:string;generation:number;revision:number;lease_owner:string;reserved_at:number;artifact_sha256:string|null;persisted_at:number|null};
type Context={lease:ResearchLease;revision:number;domain:Domain;callId:string;packetHash:string;now:number};
const hash=(x:string)=>/^[0-9a-f]{64}$/.test(x);
const live=`j.id=? AND j.phase='RUNNING' AND j.lease_owner=? AND j.generation=? AND j.revision=? AND j.lease_until>?
 AND json_extract(j.snapshot,'$.state.pending.id')=? AND json_extract(j.snapshot,'$.state.packetHash')=?
 AND json_extract(j.snapshot,'$.state.pending.tool')='multiwavelength'
 AND json_extract(j.snapshot,'$.state.pending.purpose')=?`;
const purpose=(domain:Domain)=>({X_RAY:'xray',INFRARED:'infrared',ULTRAVIOLET:'ultraviolet',RADIO:'radio'})[domain];
function params(c:Context):unknown[]{return [c.lease.id,c.lease.owner,c.lease.generation,c.revision,c.now,c.callId,c.packetHash,purpose(c.domain)];}
function validate(c:Context){if(!domains.includes(c.domain)||!hash(c.packetHash)||!Number.isSafeInteger(c.now)||c.now<0||!Number.isSafeInteger(c.revision)||c.revision<0||c.callId.length>150)throw new Error('INVALID_MW_RECEIPT_CONTEXT');}
export class WebMwReceiptRepository {
 private readonly db:D1Database; constructor(db:D1Database){this.db=db;}
 async reserve(c:Context):Promise<{status:'ACQUIRED'|'CACHED'|'ABANDONED'|'STALE';receipt?:Receipt}>{
  validate(c);
  const made=await this.db.prepare(`INSERT OR IGNORE INTO web_mw_receipts(job_id,domain,call_id,packet_hash,generation,revision,lease_owner,reserved_at)
   SELECT j.id,?,?,?,?,?,?,? FROM web_research_jobs j WHERE ${live} RETURNING *`)
   .bind(c.domain,c.callId,c.packetHash,c.lease.generation,c.revision,c.lease.owner,c.now,...params(c)).first<Receipt>();
  if(made)return {status:'ACQUIRED',receipt:made};
  const existing=await this.read(c);
  if(!existing)return {status:'STALE'};
  return {status:existing.artifact_sha256?'CACHED':'ABANDONED',receipt:existing};
 }
 async read(c:Context):Promise<Receipt|null>{
  validate(c);
  return this.db.prepare(`SELECT r.* FROM web_mw_receipts r JOIN web_research_jobs j ON j.id=r.job_id WHERE ${live}
   AND r.domain=? AND r.call_id=? AND r.packet_hash=?`).bind(...params(c),c.domain,c.callId,c.packetHash).first<Receipt>();
 }
 async complete(c:Context,artifactSha256:string,persistedAtMs:number=c.now*1000):Promise<Receipt|null>{
  validate(c);if(!Number.isSafeInteger(persistedAtMs)||Math.floor(persistedAtMs/1000)!==c.now)throw new Error('INVALID_MW_PERSISTENCE_TIME');if(!hash(artifactSha256))throw new Error('INVALID_MW_ARTIFACT_HASH');
  return this.db.prepare(`UPDATE web_mw_receipts SET artifact_sha256=?,persisted_at=?
    WHERE job_id=? AND domain=? AND call_id=? AND packet_hash=? AND generation=? AND revision=? AND lease_owner=?
    AND artifact_sha256 IS NULL AND reserved_at<=? AND EXISTS(SELECT 1 FROM web_research_jobs j WHERE ${live}) RETURNING *`)
   .bind(artifactSha256,persistedAtMs,c.lease.id,c.domain,c.callId,c.packetHash,c.lease.generation,c.revision,c.lease.owner,c.now,...params(c)).first<Receipt>();
 }
}

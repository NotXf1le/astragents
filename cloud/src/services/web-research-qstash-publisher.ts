import type { Env } from '../env.js';
import {webResearchModeEnabled} from './web-release-mode.js';
import {RESEARCH_RETRY_NOT_BEFORE_SQL} from '../db/web-research-repository.js';

export const WEB_QSTASH_PATH='/api/v1/runner/web-research/qstash';
export const WEB_QSTASH_BODY='{"kind":"web-research-tick-v1"}';
// A low-frequency, deterministic QStash schedule uses this distinct signed
// payload. It does not publish its own next recovery pulse or invoke a model
// unless durable research is actually claimable.
export const WEB_QSTASH_RECOVERY_BODY='{"kind":"web-research-recovery-v1"}';
const EU_PUBLISH='https://qstash-eu-central-1.upstash.io/v2/publish/';
const DAILY_PUBLICATIONS=250;
type SignalStatus='DISABLED'|'NOOP'|'SENT'|'FAILED'|'CANCELLED';
type Reservation={job_id:string;job_revision:number;message_key:string};
type Options={jobId?:string;fetcher?:typeof fetch;clock?:()=>number};

export async function enqueueWebResearchSignal(env:Env,{jobId,fetcher=globalThis.fetch,clock=()=>Math.floor(Date.now()/1000)}:Options={}):Promise<SignalStatus>{
 if(!webResearchModeEnabled(env)||env.WEB_RESEARCH_EXECUTION_ENABLED!=='true'||env.WEB_RESEARCH_QSTASH_STAGING_ENABLED!=='true'||env.WEB_RESEARCH_QSTASH_PUBLISH_ENABLED!=='true'||env.ASSIGNMENT_ISSUANCE_ENABLED!=='false')return 'DISABLED';
 const token=env.WEB_RESEARCH_QSTASH_TOKEN;
 if(!token||!env.WEB_RESEARCH_QSTASH_CURRENT_SIGNING_KEY||!env.WEB_RESEARCH_QSTASH_NEXT_SIGNING_KEY)return 'DISABLED';
 const callback=new URL(WEB_QSTASH_PATH,env.PUBLIC_ORIGIN);
 if(callback.protocol!=='https:'||callback.username||callback.password||callback.search||callback.hash)return 'DISABLED';
 const db=env.DB;
 const ready=await db.prepare("SELECT (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='web_research_qstash_outbox') AS t,(SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name='web_research_qstash_outbox_immutable') AS g").first<{t:number;g:number}>();
 if(ready?.t!==1||ready?.g!==1)return 'DISABLED';
 const now=clock(),day=Math.floor(now/86400);
 // Atomic reservation, before external I/O. The opaque message key is random
 // and contains neither the internal job ID nor user/candidate information.
 const row=await db.prepare(`INSERT OR IGNORE INTO web_research_qstash_outbox(job_id,job_revision,message_key,reserved_at,utc_day,outcome)
 SELECT j.id,j.revision,?,?,?,'RESERVED' FROM web_research_jobs j
 WHERE (? IS NULL OR j.id=?) AND j.phase IN ('QUEUED','RUNNING')
 AND (j.lease_owner IS NULL OR j.lease_until<=?)
 AND NOT EXISTS(SELECT 1 FROM web_research_qstash_outbox o WHERE o.job_id=j.id AND o.job_revision=j.revision)
 AND (SELECT COUNT(*) FROM web_research_qstash_outbox WHERE utc_day=?)<?
 ORDER BY ${RESEARCH_RETRY_NOT_BEFORE_SQL},j.created_at,j.id LIMIT 1 RETURNING job_id,job_revision,message_key`)
 .bind(crypto.randomUUID(),now,day,jobId??null,jobId??null,now,day,DAILY_PUBLICATIONS).first<Reservation>();
 if(!row)return 'NOOP';
 let outcome:SignalStatus='FAILED';
 try{
  const sendAt=clock();
  const live=await db.prepare(`SELECT ${RESEARCH_RETRY_NOT_BEFORE_SQL} AS retry_not_before FROM web_research_jobs WHERE id=? AND revision=? AND phase IN ('QUEUED','RUNNING') AND (lease_owner IS NULL OR lease_until<=?)`).bind(row.job_id,row.job_revision,sendAt).first<{retry_not_before:number}>();
  if(!live){outcome='CANCELLED';return outcome;}
  const r=await fetcher(EU_PUBLISH+callback.href,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(5000),headers:{authorization:'Bearer '+token,'content-type':'application/json','Upstash-Delay':`${Math.max(2,live.retry_not_before-sendAt)}s`,'Upstash-Retries':'0','Upstash-Deduplication-Id':row.message_key},body:WEB_QSTASH_BODY});
  if(r.ok&&!r.redirected)outcome='SENT';
  await r.body?.cancel().catch(()=>{});
  return outcome;
 }catch{return outcome;}
 finally{
  await db.prepare("UPDATE web_research_qstash_outbox SET outcome=?,completed_at=? WHERE job_id=? AND job_revision=? AND outcome='RESERVED'").bind(outcome,Math.max(now,clock()),row.job_id,row.job_revision).run();
 }
}
// An event publish failure never invalidates an already committed admission or
// completed scientific turn. A separate recovery sweep can resume the job.
export async function bestEffortWebResearchSignal(env:Env,options:Options={}):Promise<void>{
 try{await enqueueWebResearchSignal(env,options);}catch{/* no secret or provider body in logs */}
}

// Same signed generic callback, separate bounded publication before a model job exists.
export async function enqueueWebCandidateSignal(env:Env,id:string,fetcher:typeof fetch=globalThis.fetch,now=Math.floor(Date.now()/1000)):Promise<SignalStatus>{
 if(!webResearchModeEnabled(env)||env.WEB_CANDIDATE_REFILL_ENABLED!=='true'||env.WEB_RESEARCH_EXECUTION_ENABLED!=='true'||env.WEB_RESEARCH_QSTASH_STAGING_ENABLED!=='true'||env.WEB_RESEARCH_QSTASH_PUBLISH_ENABLED!=='true'||env.ASSIGNMENT_ISSUANCE_ENABLED!=='false')return 'DISABLED';
 const token=env.WEB_RESEARCH_QSTASH_TOKEN;
 if(!token||!env.WEB_RESEARCH_QSTASH_CURRENT_SIGNING_KEY||!env.WEB_RESEARCH_QSTASH_NEXT_SIGNING_KEY)return 'DISABLED';
 const callback=new URL(WEB_QSTASH_PATH,env.PUBLIC_ORIGIN);
 if(callback.protocol!=='https:'||callback.username||callback.password||callback.search||callback.hash)return 'DISABLED';
 const db=env.DB,day=Math.floor(now/86400),messageKey=crypto.randomUUID();
 const row=await db.prepare(`INSERT OR IGNORE INTO web_candidate_signals(refill_id,message_key,reserved_at,utc_day,outcome)
 SELECT id,?,?,?,'RESERVED' FROM web_candidate_refills WHERE id=? AND state='QUEUED'
 AND (SELECT COUNT(*) FROM web_candidate_signals WHERE utc_day=?)<20 RETURNING refill_id`).bind(messageKey,now,day,id,day).first();
 if(!row){
  const existing=await db.prepare("SELECT outcome FROM web_candidate_signals WHERE refill_id=?").bind(id).first<{outcome:SignalStatus|"RESERVED"}>();
  if(existing)return existing.outcome==="RESERVED"?"NOOP":existing.outcome;
  await db.prepare("UPDATE web_candidate_refills SET state='FAILED',failure_code='SCHEDULER_CAP',completed_at=? WHERE id=? AND state='QUEUED'").bind(now,id).run();
  return 'FAILED';
 }
 let outcome:SignalStatus='FAILED';
 try{
  const result=await fetcher(EU_PUBLISH+callback.href,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(5000),headers:{authorization:'Bearer '+token,'content-type':'application/json','Upstash-Delay':'2s','Upstash-Retries':'0','Upstash-Deduplication-Id':messageKey},body:WEB_QSTASH_BODY});
  if(result.ok&&!result.redirected)outcome='SENT';
  await result.body?.cancel().catch(()=>{});
  return outcome;
 }catch{return outcome;}
 finally{
  await db.prepare("UPDATE web_candidate_signals SET outcome=?,completed_at=? WHERE refill_id=? AND outcome='RESERVED'").bind(outcome,Math.max(now,Math.floor(Date.now()/1000)),id).run();
  if(outcome==='FAILED')await db.prepare("UPDATE web_candidate_refills SET state='FAILED',failure_code='SCHEDULER_UNAVAILABLE',completed_at=? WHERE id=? AND state='QUEUED'").bind(now,id).run();
 }
}

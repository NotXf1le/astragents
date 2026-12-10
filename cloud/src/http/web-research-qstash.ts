import { Receiver } from '@upstash/qstash';
import type { Router,RequestContext } from './router.js';
import { ApiError } from './errors.js';
import { jsonResponse } from './json.js';
import { requireWebResearchStaging } from './web-research-api.js';
import { sha256Hex } from '../auth/crypto.js';
import {createScientificRunner} from '../services/scientific-runner-factory.js';
import {webResearchModeEnabled} from '../services/web-release-mode.js';
import {runWebCandidateRefill,candidateRefillReady} from '../services/web-candidate-refill.js';
import { runStagingWebResearch } from '../services/web-research-worker.js';
import { RESEARCH_RETRY_NOT_BEFORE_SQL } from '../db/web-research-repository.js';

import { WEB_QSTASH_PATH as PATH, WEB_QSTASH_BODY as BODY,WEB_QSTASH_RECOVERY_BODY as RECOVERY_BODY,bestEffortWebResearchSignal } from '../services/web-research-qstash-publisher.js';
const DAILY_CAP=500; // conservative app cap; provider quota includes transport retries
async function boundedBody(request:Request):Promise<string|null>{
 const reader=request.body?.getReader();if(!reader)return null;
 const chunks:Uint8Array[]=[];let size=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>256){await reader.cancel();return null;}chunks.push(value);}}
 finally{reader.releaseLock();}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
 try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{return null;}
}
async function requireCallback(context:RequestContext):Promise<{id:string;signatureHash:string;recovery:boolean}>{
 const env=context.env;
 if(!webResearchModeEnabled(env)||env.WEB_RESEARCH_QSTASH_STAGING_ENABLED!=='true'||env.WEB_RESEARCH_EXECUTION_ENABLED!=='true')throw new ApiError(404,'NOT_FOUND','Route not found');
 const current=env.WEB_RESEARCH_QSTASH_CURRENT_SIGNING_KEY,next=env.WEB_RESEARCH_QSTASH_NEXT_SIGNING_KEY;
 const url=new URL(PATH,env.PUBLIC_ORIGIN).href;
 if(!current||!next||current.length<24||next.length<24||context.request.url!==url)throw new ApiError(503,'QSTASH_NOT_CONFIGURED','Scheduler unavailable');
 const body=await boundedBody(context.request),signature=context.request.headers.get('upstash-signature'),id=context.request.headers.get('upstash-message-id');
 if((body!==BODY&&body!==RECOVERY_BODY)||!signature||signature.length>4096||!id||!/^[-_A-Za-z0-9]{1,150}$/.test(id))throw new ApiError(401,'QSTASH_SIGNATURE_INVALID','Invalid scheduler signature');
 let verified=false;
 try{verified=await new Receiver({currentSigningKey:current,nextSigningKey:next}).verify({body,signature,url});}catch{}
 if(!verified)throw new ApiError(401,'QSTASH_SIGNATURE_INVALID','Invalid scheduler signature');
 return {id,signatureHash:await sha256Hex(new TextEncoder().encode(signature)),recovery:body===RECOVERY_BODY};
}
// Recovery is intentionally independent of an outbox reservation: an earlier
// publish may have failed before or after the remote server accepted it.
// The usual lease/generation CAS remains the authority on claiming work.
async function recoveryWorkReady(context:RequestContext):Promise<boolean>{
 const db=context.env.DB,now=context.now;
 const job=await db.prepare(`SELECT 1 AS ready FROM web_research_jobs WHERE phase IN ('QUEUED','RUNNING') AND (lease_owner IS NULL OR lease_until<=?) AND ${RESEARCH_RETRY_NOT_BEFORE_SQL}<=? LIMIT 1`).bind(now,now).first();
 if(job)return true;
 if(!candidateRefillReady(context.env))return false;
 return !!await db.prepare("SELECT 1 AS ready FROM web_candidate_refills WHERE state='QUEUED' OR (state='RUNNING' AND lease_expires_at<=?) OR (state='SUCCEEDED' AND resolved_at IS NULL) LIMIT 1").bind(now).first();
}
export function registerWebResearchQstash(router:Router,run=runStagingWebResearch,refillRun=runWebCandidateRefill):void {
 router.post(PATH,async context=>{
  const receipt=await requireCallback(context);
  await requireWebResearchStaging(context);
  const db=context.env.DB;
  const ready=await db.prepare("SELECT (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='web_research_qstash_receipts') AS t,(SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name='web_research_qstash_receipt_immutable') AS g").first<{t:number;g:number}>();
  if(ready?.t!==1||ready?.g!==1)throw new ApiError(503,'QSTASH_SCHEMA_NOT_READY','Scheduler unavailable');
  const now=context.now,day=Math.floor(now/86400);
  // One atomic insert rejects duplicates and caps distinct deliveries. A crash
  // after reservation is not automatically replayed: the next new recovery
  // signal resumes the durable job after its existing lease expires.
  const won=await db.prepare(`INSERT OR IGNORE INTO web_research_qstash_receipts(message_id,signature_hash,received_at,utc_day,outcome)
   SELECT ?,?,?,?,'RESERVED' WHERE (SELECT COUNT(*) FROM web_research_qstash_receipts WHERE utc_day=?)<?
   RETURNING message_id`).bind(receipt.id,receipt.signatureHash,now,day,day,DAILY_CAP).first();
  if(!won)return jsonResponse({status:'NOOP'});
  let outcome='FAILED';
  try{
   if(receipt.recovery&&!await recoveryWorkReady(context)){
    outcome='DONE';return jsonResponse({status:'IDLE'});
   }
   if(!receipt.recovery&&context.env.WEB_CANDIDATE_PROBE_ENABLED==='true'){
    const probe=await db.prepare("INSERT OR IGNORE INTO web_candidate_probe_receipts(id,created_at,state) VALUES('release-live-v1',?,'RUNNING') RETURNING id").bind(now).first();
    if(probe){
     try{
      const result=await createScientificRunner(context.env).probeWebCandidate(now);
      await db.prepare("UPDATE web_candidate_probe_receipts SET state='VERIFIED',completed_at=?,packet_id=?,source_object_id=?,trigger_jd=? WHERE id='release-live-v1' AND state='RUNNING'").bind(Math.floor(Date.now()/1000),result.packetId,result.sourceObjectId,result.triggerJd).run();
      console.info("Web live candidate probe verified",{packetId:result.packetId,objectId:result.sourceObjectId,triggerJd:result.triggerJd});
      outcome='DONE';return jsonResponse(result);
     } catch {
      await db.prepare("UPDATE web_candidate_probe_receipts SET state='FAILED',completed_at=? WHERE id='release-live-v1' AND state='RUNNING'").bind(Math.floor(Date.now()/1000)).run();
      return jsonResponse({status:'PROBE_FAILED'});
     }
    }
   }
   const refill=candidateRefillReady(context.env)?await refillRun(context.env):{status:'DISABLED'};const result=refill.status==='REFILL_ADMITTED'||refill.status==='REFILL_FAILED'||refill.status==='REFILL_READY'?refill:await run(context.env);if(result.status!=='DISABLED'){outcome='DONE';await bestEffortWebResearchSignal(context.env);return jsonResponse({status:result.status});}return jsonResponse({status:'DISABLED'});}
  catch{return jsonResponse({status:'RECOVERY_REQUIRED'});}
  finally{await db.prepare("UPDATE web_research_qstash_receipts SET outcome=?,completed_at=? WHERE message_id=? AND outcome='RESERVED'").bind(outcome,Math.max(now,Math.floor(Date.now()/1000)),receipt.id).run();}
 });
}

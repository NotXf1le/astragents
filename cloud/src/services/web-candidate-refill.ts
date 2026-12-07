import {webResearchModeEnabled,webResearchPilotAllows} from "./web-release-mode.js";
import type {Env} from "../env.js";
import {createScientificRunner} from "./scientific-runner-factory.js";
// @ts-ignore Portable module
import {WebResearchAdmission} from "../../runner-js/web-research-admission.mjs";

export function candidateRefillReady(env:Env):boolean {
 return webResearchModeEnabled(env)&&env.WEB_CANDIDATE_REFILL_ENABLED==="true"&&env.WEB_RESEARCH_EXECUTION_ENABLED==="true"&&env.ASSIGNMENT_ISSUANCE_ENABLED==="false"&&!!env.BABAMUL_API_TOKEN&&!!env.ASTRAGRID_PACKET_SECRET&&!!env.ASTRAGENTS_OBJECT_FINGERPRINT_KEY;
}
export async function runWebCandidateRefill(env:Env,now=Math.floor(Date.now()/1000)):Promise<{status:string}> {
 if(!candidateRefillReady(env))return {status:"DISABLED"};
 const db=env.DB;
 const ready=await db.prepare("SELECT id FROM web_candidate_refills WHERE state='SUCCEEDED' AND resolved_at IS NULL LIMIT 1").first<{id:string}>();
 if(!ready) {
  const result=await createScientificRunner(env).runWebRefill(now,AbortSignal.timeout(25000));
  if(result.status==="IDLE")return result;
 }
 const row=await db.prepare(`SELECT id,reserved_for_user_id,request_key,funding,credential_id,object_round_id,prefill_only${env.ENVIRONMENT==="production"||env.WEB_RESEARCH_PLATFORM_PROVIDER==="OPENROUTER_PILOT"?",model_provider":""} FROM web_candidate_refills WHERE state='SUCCEEDED' AND resolved_at IS NULL LIMIT 1`).first<{id:string;reserved_for_user_id:string;request_key:string;funding:string;credential_id:string|null;object_round_id:string;prefill_only:number;model_provider?:string}>();
 if(!row)return {status:"IDLE"};
 if(!webResearchPilotAllows(env,row.reserved_for_user_id)){await db.prepare("UPDATE web_candidate_refills SET state='FAILED',failure_code='PILOT_OWNER',resolved_at=? WHERE id=? AND state='SUCCEEDED' AND resolved_at IS NULL").bind(now,row.id).run();return {status:"REFILL_FAILED"};}
 if(row.prefill_only===1){
  await db.prepare("UPDATE web_candidate_refills SET resolved_at=? WHERE id=? AND state='SUCCEEDED' AND resolved_at IS NULL").bind(Math.floor(Date.now()/1000),row.id).run();
  return {status:"REFILL_READY"};
 }
 try{
  if(row.funding==="PLATFORM"&&env.ENVIRONMENT==="production"&&row.model_provider!==(env.WEB_RESEARCH_PLATFORM_PROVIDER==="OPENROUTER_PILOT"?"OPENROUTER_PILOT":"OPENAI"))throw new Error("FUNDING_MODE_CHANGED");
  await new WebResearchAdmission(db).start({userId:row.reserved_for_user_id,requestKey:row.request_key,roundId:row.object_round_id,funding:row.funding,credentialId:row.credential_id,now:Math.floor(Date.now()/1000),admissionId:row.id,...(row.model_provider==="OPENROUTER_PILOT"?{modelProvider:row.model_provider,maxModelCalls:5,maxSteps:4}:{})});
  return {status:"REFILL_ADMITTED"};
 }catch{
  await db.prepare("UPDATE web_candidate_refills SET state='FAILED',failure_code='ADMISSION_UNAVAILABLE',resolved_at=? WHERE id=? AND state='SUCCEEDED' AND resolved_at IS NULL").bind(Math.floor(Date.now()/1000),row.id).run();
  return {status:"REFILL_FAILED"};
 }
}

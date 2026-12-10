import type { Router, RequestContext } from "./router.js";
import type { AccountPrincipal } from "../services/account-service.js";
import { ApiError } from "./errors.js";
import { jsonResponse, readJsonBody } from "./json.js";
import {webResearchModeEnabled,webResearchPilotAllows} from "../services/web-release-mode.js";
import { WebCandidateRepository } from "../db/web-candidate-repository.js";
import { candidateRefillReady } from "../services/web-candidate-refill.js";
import {
  bestEffortWebResearchSignal,
  enqueueWebCandidateSignal,
} from "../services/web-research-qstash-publisher.js";
import {listWebPublications,listWebPublicationsPage,findWebPublication,publicWebPublication,projectFollowUpCatalog,webPublicationImage,packetPlaneImage,type PublicationRow} from "../services/web-publications.js";
import { WebResearchRepository } from "../db/web-research-repository.js";
// @ts-ignore Portable Worker module, as in ScientificRunnerService.
import { WebResearchAdmission } from "../../runner-js/web-research-admission.mjs";
// @ts-ignore Runtime-neutral scientific checkpoint.
import { restore,researchRejectionCounts } from "../../runner-js/web-scientific-controller.mjs";
// @ts-ignore Runtime-neutral scientific hash helpers.
import { sha256Hex, stableJson } from "../../runner-js/json.mjs";
// @ts-ignore Runtime-neutral evidence reference projection.
import { projectMeasurementReferences } from "../../runner-js/measurement-reference.mjs";
// @ts-ignore Runtime-neutral typed measurement schema.
import { projectStandardMeasurements } from "../../runner-js/standard-measurements.mjs";
// @ts-ignore Runtime-neutral experimental WATCH observation plan.
import { projectWatchObservationPlan } from "../../runner-js/watch-observation-plan.mjs";
// @ts-ignore Runtime-neutral time boundary projection.
import { researchTimeContext } from "../../runner-js/research-time-context.mjs";
// @ts-ignore Runtime-neutral encrypted credential vault.
import { WebResearchVault, validVaultMaster } from "../../runner-js/web-research-vault.mjs";

interface BrowserGuards {
 principal(context: RequestContext): Promise<AccountPrincipal>;
 mutation(context: RequestContext): Promise<void>;
 legal(context: RequestContext,userId: string): Promise<void>;
 rateLimit(context: RequestContext,userId: string): Promise<void>;
}
type Projection = {id:string;phase:string;model_calls:number;funding:string};
const project = (row:Projection) => ({id:row.id,phase:row.phase,modelCalls:row.model_calls,funding:row.funding});
type HistoryProjection=Projection&{created_at:number;object_label:string|null;stage:string;checks_completed:number;max_model_calls:number|null;credit_state:string;outcome?:string|null};
const OUTCOMES=new Set(['LIKELY_ARTIFACT','KNOWN_OBJECT','WATCH','FOLLOW_UP_CANDIDATE','INSUFFICIENT_EVIDENCE','BUDGET_EXHAUSTED','MODEL_BUDGET_EXHAUSTED']);
const LIVE_FACTS=new Set(['TERMINAL_ARTIFACT','EXPLANATORY_ASSOCIATION','POSITIVE_SIGNAL','TRIGGER_TRIPLET_PRESENT','MOTION_STATIONARY_RELIABLE','SSO_NO_ELIGIBLE_MATCH']);
const CHECK_STATUSES=new Set(['COMPLETE','UNAVAILABLE','INVALID','OUTSIDE_COVERAGE','INDETERMINATE']);
const activePhase=(phase:string)=>phase==="QUEUED"||phase==="RUNNING";
const historyProject=(row:HistoryProjection)=>({...project(row),createdAt:new Date(row.created_at*1000).toISOString(),objectLabel:row.object_label,stage:row.stage,checksCompleted:row.checks_completed,maxModelCalls:row.max_model_calls,creditState:row.credit_state,...(row.outcome&&OUTCOMES.has(row.outcome)?{outcome:row.outcome}:{})});
const validKey=(value:unknown):value is string=>typeof value==="string"&&/^[A-Za-z0-9_-]{16,96}$/u.test(value);
const jobId=(value:string)=>/^[a-f0-9-]{36}$/u.test(value);
function backgroundReady(context:RequestContext,funding?:'PLATFORM'|'BYOK'):boolean{
 const e=context.env;
 if(e.ENVIRONMENT!=='production'&&e.WEB_RESEARCH_REQUIRE_BACKGROUND_READY!=='true')return true;
 if(e.WEB_RESEARCH_EXECUTION_ENABLED!=='true'||e.WEB_RESEARCH_QSTASH_STAGING_ENABLED!=='true'||e.WEB_RESEARCH_QSTASH_PUBLISH_ENABLED!=='true'||!e.WEB_RESEARCH_QSTASH_TOKEN||!e.WEB_RESEARCH_QSTASH_CURRENT_SIGNING_KEY||!e.WEB_RESEARCH_QSTASH_NEXT_SIGNING_KEY)return false;
 if(funding==='BYOK')return validVaultMaster(e.WEB_RESEARCH_VAULT_KEY);
 if(funding==='PLATFORM')return !!e.WEB_RESEARCH_PLATFORM_API_KEY;
 return !!e.WEB_RESEARCH_PLATFORM_API_KEY||validVaultMaster(e.WEB_RESEARCH_VAULT_KEY);
}

function temporaryPlatform(env:RequestContext["env"]):boolean{return env.ENVIRONMENT==="production"&&env.WEB_RESEARCH_PLATFORM_PROVIDER==="OPENROUTER_PILOT"&&env.WEB_RESEARCH_TEMP_PROVIDER_ENABLED==="true";}
async function temporaryAvailable(context:RequestContext):Promise<boolean>{
 if(!temporaryPlatform(context.env))return true;
 const row=await context.env.DB.prepare("SELECT (SELECT COUNT(*) FROM web_research_admissions WHERE model_provider='OPENROUTER_PILOT') AS total, (SELECT COUNT(*) FROM web_research_admissions a JOIN web_research_jobs j ON a.id=j.id WHERE a.model_provider='OPENROUTER_PILOT' AND j.phase IN ('QUEUED','RUNNING'))+(SELECT COUNT(*) FROM web_candidate_refills WHERE model_provider='OPENROUTER_PILOT' AND (state IN ('QUEUED','RUNNING') OR (state='SUCCEEDED' AND resolved_at IS NULL))) AS active").first<{total:number;active:number}>();
 return !!row&&row.total<12&&row.active===0;
}

export async function requireWebResearchStaging(context:RequestContext):Promise<void>{
 const env=context.env;
 if(!webResearchModeEnabled(env)){
  throw new ApiError(404,"NOT_FOUND","Route not found");
 }
 const row=await env.DB.prepare(`SELECT
 (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('web_research_jobs','web_research_admissions','web_research_credits','web_research_credential_refs','web_research_vault')) AS tables,
 (SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name IN ('web_research_staging_round_guard','web_research_starter','web_research_admission_guard','web_research_admission_commit','web_research_admission_immutable','web_research_admission_no_delete','web_research_credits_no_update','web_research_credits_no_delete','web_research_unused_refund','web_research_credential_owner_guard','web_research_credential_identity_immutable','web_research_credential_no_reactivate','web_research_erase_deleted_account_key')) AS triggers`).first<{tables:number;triggers:number}>();
 if(row?.tables!==5||row?.triggers!==13)throw new ApiError(503,"WEB_RESEARCH_SCHEMA_NOT_READY","Research schema not ready");
 if(temporaryPlatform(env)){const budget=await env.DB.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger' AND name='web_temporary_platform_cap'").first<{n:number}>();if(budget?.n!==1)throw new ApiError(503,"TEMPORARY_PLATFORM_SCHEMA_NOT_READY","Temporary model unavailable");}
 if(env.WEB_CANDIDATE_REFILL_ENABLED==="true"){const candidate=await env.DB.prepare("SELECT (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('web_candidate_refills','web_candidate_signals')) AS tables,(SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name IN ('web_candidate_admission_guard','web_candidate_admitted','web_candidate_round_reserved','web_candidate_user_pending','web_candidate_prefill_no_admission')) AS guards").first<{tables:number;guards:number}>();if(candidate?.tables!==2||candidate?.guards!==5)throw new ApiError(503,"WEB_CANDIDATE_SCHEMA_NOT_READY","Candidate acquisition schema not ready");}
}
async function selectRound(context:RequestContext,userId:string):Promise<string|null>{
 const row=await context.env.DB.prepare(`WITH eligible AS (
 SELECT r.id,CASE WHEN f.reserved_for_user_id=? THEN 0 ELSE 1 END AS affinity,
 CASE WHEN r.accepted_submission_count<3 THEN 1.0 ELSE MAX(0.10,3.0/(r.accepted_submission_count+1)) END AS weight,
 o.round_sequence
 FROM object_rounds r JOIN object_round_order o ON o.object_round_id=r.id
 JOIN scientific_bundles b ON b.object_round_id=r.id
 LEFT JOIN refill_jobs f ON f.object_round_id=r.id AND f.state='SUCCEEDED'
 WHERE r.state='ACTIVE' AND r.protocol_version=? AND b.state='READY' AND b.created_at<=?
 AND NOT EXISTS(SELECT 1 FROM assignments a WHERE a.state='OPEN' AND a.expires_at>? AND (a.user_id=? OR a.object_round_id=r.id))
 AND NOT EXISTS(SELECT 1 FROM submissions s WHERE s.user_id=? AND s.object_round_id=r.id AND s.validation_state IN ('PENDING','ACCEPTED','INVALIDATED'))
 AND NOT EXISTS(SELECT 1 FROM web_research_admissions a JOIN web_research_jobs j ON j.id=a.id WHERE ((a.user_id=? OR a.round_id=r.id) AND j.phase IN ('QUEUED','RUNNING')) OR (a.user_id=? AND a.round_id=r.id AND j.phase IN ('COMPLETE','PARTIAL')))
 AND (f.id IS NULL OR f.reserved_for_user_id=? OR f.completed_at<=?)
 ${context.env.WEB_CANDIDATE_REFILL_ENABLED==="true"?"AND NOT EXISTS(SELECT 1 FROM web_candidate_refills wr WHERE wr.object_round_id=r.id AND wr.state='SUCCEEDED' AND wr.resolved_at IS NULL)":""}
 ), preferred AS(SELECT * FROM eligible WHERE affinity=(SELECT MIN(affinity) FROM eligible)),
 weighted AS(SELECT *,SUM(weight) OVER(ORDER BY round_sequence ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cumulative,SUM(weight) OVER() AS total FROM preferred)
 SELECT id FROM weighted WHERE cumulative>total*? ORDER BY round_sequence LIMIT 1`)
 .bind(userId,context.env.CURRENT_ANALYSIS_PROTOCOL_VERSION,context.now,context.now,userId,userId,userId,userId,userId,context.now-1800,crypto.getRandomValues(new Uint32Array(1))[0]!/4294967296).first<{id:string}>();
 return row?.id??null;
}
function admissionError(error:unknown):never{
 const m=error instanceof Error?error.message:"";
 for(const code of ["INSUFFICIENT_CREDITS","IDEMPOTENCY_CONFLICT","ROUND_BUSY","ROUND_ALREADY_PARTICIPATED","ROUND_RESERVED","BUNDLE_NOT_READY","TEMPORARY_PLATFORM_LIMIT"]){
   if(m.includes(code))throw new ApiError(409,code,"Research cannot be started with the current account or candidate state");
 }
 throw error;
}
export function registerWebResearchRoutes(router:Router, guards:BrowserGuards):void{
 router.get("/api/v1/community/web-publications",async context=>{
  const query=new URL(context.request.url).searchParams,author=query.get("author");
  if(author!==null&&!/^[a-z0-9_]{3,24}$/u.test(author))throw new ApiError(400,"INVALID_AUTHOR","Invalid author");
  return jsonResponse(await listWebPublicationsPage(context.env.DB,author,query.get("cursor")));
 });
 router.get("/api/v1/community/web-publications/:publicationId",async context=>{
  const publication=await findWebPublication(context.env.DB,context.params.publicationId??"");
  if(!publication)throw new ApiError(404,"PUBLICATION_NOT_FOUND","Published result is unavailable");
  return jsonResponse({publications:[publication]});
 });
 router.get("/api/v1/community/web-publications/:publicationId/images/:plane",async context=>{
  const query=new URL(context.request.url).searchParams;
  const bytes=await webPublicationImage(context.env,context.params.publicationId??"",query.get("author")??"",query.get("object")??"",context.params.plane??"");
  return new Response(bytes as BodyInit,{headers:{"content-type":"image/png","cache-control":"no-store","x-content-type-options":"nosniff"}});
 });
 router.get("/api/v1/web-research/status",async context=>{
  if(!webResearchModeEnabled(context.env))throw new ApiError(404,"NOT_FOUND","Route not found");
  await requireWebResearchStaging(context);
  if(!temporaryPlatform(context.env))return jsonResponse({temporaryModel:"DISABLED"});
  const job=await context.env.DB.prepare("SELECT j.phase,j.model_calls FROM web_research_admissions a JOIN web_research_jobs j ON j.id=a.id WHERE a.model_provider='OPENROUTER_PILOT' AND j.phase IN ('QUEUED','RUNNING') ORDER BY j.created_at DESC LIMIT 1").first<{phase:string;model_calls:number}>();
  if(job)return jsonResponse({temporaryModel:job.phase,modelCalls:job.model_calls});
  const pending=await context.env.DB.prepare("SELECT state FROM web_candidate_refills WHERE model_provider='OPENROUTER_PILOT' AND (state IN ('QUEUED','RUNNING') OR (state='SUCCEEDED' AND resolved_at IS NULL)) LIMIT 1").first<{state:string}>();
  return jsonResponse({temporaryModel:pending?"PREPARING":await temporaryAvailable(context)?"AVAILABLE":"LIMIT_REACHED",modelCalls:0});
 });
 router.get("/api/v1/me/web-research",async context=>{
  await requireWebResearchStaging(context);const p=await guards.principal(context);
  const balance=await new WebResearchAdmission(context.env.DB).balance(p.user.id);
  const result=await context.env.DB.prepare(`SELECT j.id,j.phase,j.model_calls,a.funding,j.created_at,j.max_model_calls,r.source_object_id AS object_label,
    CASE WHEN j.phase='QUEUED' THEN 'QUEUED' WHEN j.phase<>'RUNNING' THEN 'FINISHED'
      WHEN json_extract(j.snapshot,'$.state.phase')='WAITING_TOOL' THEN 'CHECKING_EVIDENCE' ELSE 'ASSESSING_EVIDENCE' END AS stage,
    COALESCE(json_array_length(j.snapshot,'$.state.evidence'),0) AS checks_completed,
    CASE WHEN j.phase='COMPLETE' THEN json_extract(j.snapshot,'$.state.report.action') WHEN j.phase='PARTIAL' THEN json_extract(j.snapshot,'$.state.report.reason') END AS outcome,
    CASE WHEN a.funding='BYOK' THEN 'BYOK' WHEN EXISTS(SELECT 1 FROM web_research_credits c WHERE c.job_id=j.id AND c.kind='REFUND') THEN 'REFUNDED' ELSE 'CHARGED' END AS credit_state
    FROM web_research_jobs j JOIN web_research_admissions a ON a.id=j.id JOIN object_rounds r ON r.id=a.round_id
    WHERE j.user_id=? ORDER BY (j.phase IN ('QUEUED','RUNNING')) DESC,j.created_at DESC,j.id LIMIT 50`).bind(p.user.id).all<HistoryProjection>();
  if(!result.success)throw new ApiError(503,"WEB_RESEARCH_UNAVAILABLE","Research unavailable");
  const byokAvailable=validVaultMaster(context.env.WEB_RESEARCH_VAULT_KEY);
  const byokConfigured=!!await new WebResearchVault(context.env.DB,context.env.WEB_RESEARCH_VAULT_KEY).status(p.user.id);
  const pending=context.env.WEB_CANDIDATE_REFILL_ENABLED==="true"?await context.env.DB.prepare(`SELECT id,CASE WHEN state='FAILED' THEN 'FAILED' WHEN state='CANCELLED' THEN 'CANCELLED' ELSE 'QUEUED' END AS phase,0 AS model_calls,funding,created_at,NULL AS object_label,
    CASE WHEN state='RUNNING' THEN 'ACQUIRING_CANDIDATE' WHEN state='QUEUED' THEN 'CANDIDATE_QUEUED' WHEN state='SUCCEEDED' THEN 'PREPARING_CANDIDATE' ELSE 'FINISHED' END AS stage,
    0 AS checks_completed,NULL AS max_model_calls,CASE WHEN funding='BYOK' THEN 'BYOK' ELSE 'NOT_CHARGED' END AS credit_state
    FROM web_candidate_refills WHERE reserved_for_user_id=? AND prefill_only=0 AND NOT EXISTS(SELECT 1 FROM web_research_jobs j WHERE j.id=web_candidate_refills.id)
    ORDER BY (state IN ('QUEUED','RUNNING','SUCCEEDED')) DESC,created_at DESC,id LIMIT 50`).bind(p.user.id).all<HistoryProjection>():null;
  if(pending&&!pending.success)throw new ApiError(503,"WEB_RESEARCH_UNAVAILABLE","Research unavailable");
  const jobs=[...(pending?.results??[]),...(result.results??[])].sort((a,b)=>Number(activePhase(b.phase))-Number(activePhase(a.phase))||b.created_at-a.created_at||a.id.localeCompare(b.id)).slice(0,50).map(historyProject);
  const platformConfigured=backgroundReady(context,'PLATFORM'),temporaryReady=await temporaryAvailable(context);
  return jsonResponse({balance,jobs,byokAvailable,byokConfigured,platformReady:platformConfigured&&temporaryReady,platformUnavailableReason:!platformConfigured?"NOT_CONFIGURED":!temporaryReady?"TEMPORARY_LIMIT":null,temporaryModel:temporaryPlatform(context.env),personalReady:backgroundReady(context,'BYOK'),...(context.env.WEB_RESEARCH_TEST_OWNER_ID?{recordedTestOnly:true}: {})});
 });
 router.post("/api/v1/me/web-research",async context=>{
  await requireWebResearchStaging(context);await guards.mutation(context);const p=await guards.principal(context);
  await guards.legal(context,p.user.id);await guards.rateLimit(context,p.user.id);
  const body=await readJsonBody<unknown>(context.request,4096);
  if(!body||typeof body!=="object"||Array.isArray(body))throw new ApiError(400,"INVALID_ADMISSION","Invalid research request");
  const b=body as Record<string,unknown>;
  if(!validKey(b.requestKey)||Object.keys(b).some(k=>!["requestKey","funding","publication"].includes(k))||(b.publication!==undefined&&b.publication!=="PUBLIC")||!(b.funding==="PLATFORM"||b.funding==="BYOK"))throw new ApiError(400,"INVALID_ADMISSION","Invalid research funding method");
  const funding=b.funding;
  if(!webResearchPilotAllows(context.env,p.user.id))throw new ApiError(403,"RELEASE_PILOT_ONLY","Research is currently restricted to the release pilot");
  // Hosted smoke restricts all paid admissions to the existing owner, with
  // one recorded candidate and no public signup/model budget expansion.
  const testOwner=context.env.WEB_RESEARCH_TEST_OWNER_ID;
  if(testOwner&&p.user.id!==testOwner)throw new ApiError(403,"STAGING_OWNER_ONLY","Research testing is restricted to the staging owner");
  const admission=new WebResearchAdmission(context.env.DB);
  const existing=await admission.get(p.user.id,b.requestKey);
  if(existing){if(existing.funding!==funding)throw new ApiError(409,"IDEMPOTENCY_CONFLICT","Request already exists");await bestEffortWebResearchSignal(context.env,{jobId:existing.id});return jsonResponse({job:project(existing),balance:await admission.balance(p.user.id)});}
  if(context.env.WEB_CANDIDATE_REFILL_ENABLED==="true"){
   const pending=await context.env.DB.prepare("SELECT id,state,funding FROM web_candidate_refills WHERE reserved_for_user_id=? AND request_key=?").bind(p.user.id,b.requestKey).first<{id:string;state:string;funding:string}>();
   if(pending){if(pending.funding!==funding)throw new ApiError(409,"IDEMPOTENCY_CONFLICT","Request already exists");return jsonResponse({job:{id:pending.id,phase:pending.state==="FAILED"?"FAILED":pending.state==="CANCELLED"?"CANCELLED":"QUEUED",modelCalls:0,funding},balance:await admission.balance(p.user.id)},202);}
  }
  // A stale client cannot silently create a private report. Existing requests
  // above remain idempotent; only a new public investigation requires consent.
  if(context.env.ENVIRONMENT==="production"&&!testOwner&&b.publication!=="PUBLIC")throw new ApiError(409,"RESEARCH_CLIENT_UPDATE_REQUIRED","Refresh Astragents before starting a new investigation. No credit was charged.");
  if(funding==="PLATFORM"&&!await temporaryAvailable(context))throw new ApiError(409,"TEMPORARY_PLATFORM_LIMIT","The temporary public test has reached its limit");
  if(!backgroundReady(context,funding))throw new ApiError(503,"BACKGROUND_NOT_READY","Cloud research is temporarily unavailable; no credit was charged");
  if(testOwner){
   if(funding!=='PLATFORM')throw new ApiError(409,"STAGING_PLATFORM_ONLY","This recorded staging check uses platform funding");
   const prior=await context.env.DB.prepare("SELECT id FROM web_research_admissions WHERE user_id=? LIMIT 1").bind(p.user.id).first();
   if(prior)throw new ApiError(409,"STAGING_TEST_ALREADY_STARTED","The single recorded staging investigation already exists");
  }
  let credentialId=null;
  if(funding==="BYOK"){
   if(!validVaultMaster(context.env.WEB_RESEARCH_VAULT_KEY))throw new ApiError(503,"BYOK_UNAVAILABLE","Personal API funding is unavailable");
   credentialId=await new WebResearchVault(context.env.DB,context.env.WEB_RESEARCH_VAULT_KEY).status(p.user.id);
   if(!credentialId)throw new ApiError(409,"API_KEY_REQUIRED","Connect a personal API key first");
  }
  if(b.publication==="PUBLIC"){
   const candidateGuard=context.env.WEB_CANDIDATE_REFILL_ENABLED==="true"?" AND NOT EXISTS(SELECT 1 FROM web_candidate_refills WHERE reserved_for_user_id=? AND request_key=?)":"";
   const intentWrite=await context.env.DB.prepare("INSERT OR IGNORE INTO web_research_publication_intents(user_id,request_key,created_at) SELECT ?,?,? WHERE NOT EXISTS(SELECT 1 FROM web_research_admissions WHERE user_id=? AND request_key=?)"+candidateGuard).bind(p.user.id,b.requestKey,context.now,p.user.id,b.requestKey,...(candidateGuard?[p.user.id,b.requestKey]:[])).run();
   if(!intentWrite.success)throw new ApiError(503,"PUBLICATION_NOT_READY","Publication is temporarily unavailable; no credit was charged");
   const intent=await context.env.DB.prepare("SELECT 1 AS ready FROM web_research_publication_intents WHERE user_id=? AND request_key=?").bind(p.user.id,b.requestKey).first();
   if(!intent)throw new ApiError(409,"RESEARCH_CLIENT_UPDATE_REQUIRED","Refresh Astragents before starting a new investigation. No credit was charged.");
  }
  // The single temporary release test must acquire a fresh live candidate.
  const round=funding==="PLATFORM"&&temporaryPlatform(context.env)?null:await selectRound(context,p.user.id);
  if(!round){
   const replay=await admission.get(p.user.id,b.requestKey);if(replay?.funding===funding)return jsonResponse({job:project(replay),balance:await admission.balance(p.user.id)});
   if(candidateRefillReady(context.env)&&!testOwner){
    if(funding==="PLATFORM"&&await admission.balance(p.user.id)<1)throw new ApiError(409,"INSUFFICIENT_CREDITS","No research credit available");
    const pending=await new WebCandidateRepository(context.env.DB).enqueueWebRefill(p.user.id,context.env.CURRENT_ANALYSIS_PROTOCOL_VERSION,context.now,b.requestKey,funding,credentialId,false,funding==="PLATFORM"&&temporaryPlatform(context.env)?"OPENROUTER_PILOT":null);
    if(!pending)throw new ApiError(409,"CANDIDATE_QUEUE_BUSY","Candidate acquisition is busy; no credit charged");
    if(pending.funding!==funding||pending.credential_id!==credentialId)throw new ApiError(409,"IDEMPOTENCY_CONFLICT","Request already exists");
    const status=await enqueueWebCandidateSignal(context.env,pending.id);
    if(status==="FAILED"||status==="DISABLED")throw new ApiError(503,"SCHEDULER_UNAVAILABLE","Candidate acquisition could not start; no credit charged");
    return jsonResponse({job:{id:pending.id,phase:"QUEUED",modelCalls:0,funding},balance:await admission.balance(p.user.id)},202);
   }
   throw new ApiError(409,"NO_ELIGIBLE_CANDIDATE","No eligible research candidate is ready");
  }
  try{
   const row=await admission.start({userId:p.user.id,requestKey:b.requestKey,roundId:round,funding,credentialId,now:context.now,...(funding==="PLATFORM"&&temporaryPlatform(context.env)?{modelProvider:"OPENROUTER_PILOT",maxSteps:4,maxModelCalls:5}:testOwner?{maxSteps:4,maxModelCalls:5}:{})});
   await bestEffortWebResearchSignal(context.env,{jobId:row.id});
   return jsonResponse({job:project(row),balance:await admission.balance(p.user.id)},202);
  }catch(e){
   // Simultaneous idempotent retries may have selected a different candidate;
   // only return the server's already committed job, never charge again.
   const replay=await admission.get(p.user.id,b.requestKey);
   if(replay?.funding===funding)return jsonResponse({job:project(replay),balance:await admission.balance(p.user.id)});
   return admissionError(e);
  }
 });
 // Owner-only production pilot: verify provider acquisition without a model key or credit debit.
 router.post("/api/v1/me/web-research/prepare-candidate",async context=>{
  await requireWebResearchStaging(context);await guards.mutation(context);const p=await guards.principal(context);
  await guards.legal(context,p.user.id);await guards.rateLimit(context,p.user.id);
  if(context.env.ENVIRONMENT!=="production"||context.env.WEB_RESEARCH_RELEASE_PILOT_USER_ID!==p.user.id||!candidateRefillReady(context.env))throw new ApiError(404,"NOT_FOUND","Route not found");
  const key="release-pilot-prefill-v1";
  const row=await new WebCandidateRepository(context.env.DB).enqueueWebRefill(p.user.id,context.env.CURRENT_ANALYSIS_PROTOCOL_VERSION,context.now,key,"PLATFORM",null,true);
  if(!row)throw new ApiError(409,"CANDIDATE_QUEUE_BUSY","Candidate acquisition is busy");
  if(row.state==="QUEUED"){const status=await enqueueWebCandidateSignal(context.env,row.id);if(status==="DISABLED"||status==="FAILED")throw new ApiError(503,"SCHEDULER_UNAVAILABLE","Candidate acquisition could not start");}
  return jsonResponse({id:row.id,state:row.state,ready:row.state==="SUCCEEDED"&&row.resolved_at!==null},202);
 });
 router.post("/api/v1/me/web-research/credential",async context=>{
  await requireWebResearchStaging(context);await guards.mutation(context);const p=await guards.principal(context);
  await guards.legal(context,p.user.id);await guards.rateLimit(context,p.user.id);
  if(!validVaultMaster(context.env.WEB_RESEARCH_VAULT_KEY))throw new ApiError(503,"BYOK_UNAVAILABLE","Personal API funding is unavailable");
  const b=await readJsonBody<unknown>(context.request,2048);
  if(!b||typeof b!=="object"||Array.isArray(b)||Object.keys(b).length!==1||typeof (b as Record<string,unknown>).apiKey!=="string")throw new ApiError(400,"API_KEY_INVALID","Enter a valid OpenAI API key");
  try{await new WebResearchVault(context.env.DB,context.env.WEB_RESEARCH_VAULT_KEY).add(p.user.id,(b as Record<string,unknown>).apiKey,context.now);}
  catch(e){const code=e instanceof Error?e.message:"";if(code==="API_KEY_INVALID")throw new ApiError(400,code,"Enter a valid OpenAI API key");if(code==="API_KEY_ALREADY_CONFIGURED")throw new ApiError(409,code,"Remove the previous API key before connecting another");throw new ApiError(503,"VAULT_WRITE_FAILED","API key could not be saved");}
  return jsonResponse({configured:true},201);
 });
 router.delete("/api/v1/me/web-research/credential",async context=>{
  await requireWebResearchStaging(context);await guards.mutation(context);const p=await guards.principal(context);await guards.rateLimit(context,p.user.id);
  try{await new WebResearchVault(context.env.DB,context.env.WEB_RESEARCH_VAULT_KEY).revoke(p.user.id);}
  catch{throw new ApiError(503,"VAULT_REVOKE_FAILED","API key could not be removed");}
  return jsonResponse({configured:false});
 });
 router.get("/api/v1/me/web-research/:jobId",async context=>{
  await requireWebResearchStaging(context);const p=await guards.principal(context);
  const id=context.params.jobId??"";
  if(!jobId(id))throw new ApiError(404,"RESEARCH_NOT_FOUND","Research not found");
  const row=await context.env.DB.prepare(`SELECT j.id,j.phase,j.model_calls,j.snapshot,a.funding,a.packet_id,a.packet_hash,r.source_object_id AS object_label
    FROM web_research_jobs j JOIN web_research_admissions a ON a.id=j.id JOIN object_rounds r ON r.id=a.round_id
    WHERE j.id=? AND j.user_id=?`).bind(id,p.user.id).first<Projection&{snapshot:string;packet_id:string;packet_hash:string;object_label:string}>();
  if(!row)throw new ApiError(404,"RESEARCH_NOT_FOUND","Research not found");
  if(row.phase!=="COMPLETE"&&row.phase!=="PARTIAL"){
   // Live progress for the owner: typed check dispositions and allowlisted fact codes only.
   let live:unknown[]=[];
   try{const evidence=JSON.parse(row.snapshot)?.state?.evidence;if(Array.isArray(evidence))live=evidence.slice(0,32).filter((e:any)=>e&&typeof e.test?.tool==="string"&&typeof e.test?.purpose==="string"&&CHECK_STATUSES.has(e.status)).map((e:any)=>({tool:String(e.test.tool).slice(0,50),purpose:String(e.test.purpose).slice(0,50),status:e.status,evidenceId:null,facts:Array.isArray(e.verifiedFacts)?e.verifiedFacts.filter((f:unknown)=>typeof f==="string"&&LIVE_FACTS.has(f)):[]}));}catch{live=[];}
   return jsonResponse({job:project(row),objectLabel:row.object_label,report:null,evidence:[],checks:live});
  }
  const state=await restore(JSON.parse(row.snapshot));
  if(state.id!==id||state.objectId!==row.packet_id||state.packetHash!==row.packet_hash||state.phase!==row.phase||!state.report)throw new ApiError(503,"RESEARCH_REPORT_INVALID","Research report could not be verified");
  const evidence:Array<{id:string;sha256:string;availableAt:string;data:unknown}>=[];
  for(const e of state.evidence){
   if(e.status!=="COMPLETE"||!e.data||typeof e.sha256!=="string")continue;
   if(await sha256Hex(stableJson(e.data))!==e.sha256)throw new ApiError(503,"RESEARCH_EVIDENCE_INVALID","Research evidence could not be verified");
   if(e.liveReceipt){
    const r=e.liveReceipt;
    const receipt=await context.env.DB.prepare("SELECT artifact_sha256,persisted_at FROM web_mw_receipts WHERE job_id=? AND domain=? AND call_id=? AND packet_hash=?").bind(id,r.domain,r.callId,row.packet_hash).first<{artifact_sha256:string;persisted_at:number}>();
    if(!receipt||receipt.artifact_sha256!==r.artifactSha256||r.jobId!==id||r.packetHash!==row.packet_hash||new Date(receipt.persisted_at).toISOString()!==e.availableAt||r.persistedAt!==e.availableAt||e.data.sourceSha256!==receipt.artifact_sha256)throw new ApiError(503,"RESEARCH_EVIDENCE_INVALID","Research evidence could not be verified");
   }
   // Evidence summaries only; no raw archive, provider response, or account data.
   evidence.push({id:e.id,sha256:e.sha256,availableAt:e.availableAt,data:e.data});
  }
  const r=state.report;
  const report={action:typeof r.action==="string"?r.action:null,reason:typeof r.reason==="string"?r.reason:null,
   rationale:typeof r.rationale==="string"?r.rationale:null,limitation:typeof r.limitation==="string"?r.limitation:null,
   revisitBy:typeof r.revisitBy==="string"?r.revisitBy:null,flipCondition:typeof r.flipCondition==="string"?r.flipCondition:null,
   evidenceIds:Array.isArray(r.evidenceIds)?r.evidenceIds:[]};
  if(report.evidenceIds.some((e:unknown)=>!evidence.some(x=>x.id===e)))throw new ApiError(503,"RESEARCH_REPORT_INVALID","Research evidence is incomplete");
  const watchObservationPlan=projectWatchObservationPlan(state);
  const catalogAssociation=projectFollowUpCatalog(state);
  let measurements,standardMeasurements;
  try{[measurements,standardMeasurements]=await Promise.all([projectMeasurementReferences(state),projectStandardMeasurements(state)]);}
  catch{throw new ApiError(503,"RESEARCH_EVIDENCE_INVALID","Research evidence could not be verified");}
  // Render only typed tool dispositions. Do not expose model reasoning, event
  // trace, provider payloads or arbitrary tool arguments in the report.
  const checks=state.evidence.map((e:{id:string;status:string;test?:{tool:string;purpose:string};verifiedFacts?:string[]})=>({
    tool:e.test?.tool??"unknown",purpose:e.test?.purpose??"unknown",status:e.status,
    evidenceId:e.status==="COMPLETE"&&evidence.some(x=>x.id===e.id)?e.id:null,
    ...(e.status==="COMPLETE"&&e.test?.tool==="solar_system"&&e.test?.purpose==="known_match"&&evidence.some(x=>x.id===e.id)&&e.verifiedFacts?.includes("SSO_NO_ELIGIBLE_MATCH")?{facts:["SSO_NO_ELIGIBLE_MATCH"]}:{}),
  }));
  const awaitedPublicId=await sha256Hex("public-web-research:"+id);
  const publications=await listWebPublications(context.env.DB,p.user.username??null,id);
  const publication=publications.some(x=>x?.id===awaitedPublicId)?"PUBLIC":"PRIVATE_DRAFT";
  const publicationSchema=await context.env.DB.prepare("SELECT 1 AS ready FROM sqlite_master WHERE type='table' AND name='web_research_publication_intents'").first();
  const intent=publicationSchema?await context.env.DB.prepare("SELECT 1 AS ready FROM web_research_publication_intents i JOIN web_research_admissions a ON a.user_id=i.user_id AND a.request_key=i.request_key WHERE a.id=? AND a.user_id=?").bind(id,p.user.id).first():null;
  const publicationReason=publication==="PUBLIC"?null:row.phase==="PARTIAL"?"INCOMPLETE":intent?"VERIFICATION_FAILED":"NO_CONSENT";
  if(publicationReason)console.info("Research publication withheld",{reason:publicationReason,phase:row.phase,verifiedChecks:evidence.length,modelCalls:row.model_calls,rejectionCounts:researchRejectionCounts(state)});

  return jsonResponse({job:project(row),objectLabel:row.object_label,report:{...report,...(catalogAssociation?{catalogAssociation}:{}),...(measurements?.length?{measurements}:{}),...(standardMeasurements?.length?{standardMeasurements}:{}),...(watchObservationPlan?{watchObservationPlan}:{})},evidence,checks,cutoff:state.cutoff,timeContext:researchTimeContext(state),publication,...(publication==="PUBLIC"?{publicationId:awaitedPublicId}:{}),publicationReason});
 });
 router.get("/api/v1/me/web-research/:jobId/images/:plane",async context=>{
  await requireWebResearchStaging(context);const p=await guards.principal(context);
  const id=context.params.jobId??"",plane=context.params.plane??"";
  if(!jobId(id)||!["science","template","difference"].includes(plane))throw new ApiError(404,"RESEARCH_IMAGE_NOT_FOUND","Research image is unavailable");
  const row=await context.env.DB.prepare(`SELECT a.packet_hash,receipt.trigger_candid FROM web_research_jobs j JOIN web_research_admissions a ON a.id=j.id AND a.user_id=j.user_id
    JOIN object_rounds r ON r.id=a.round_id JOIN source_receipts receipt ON receipt.id=r.source_receipt_id WHERE j.id=? AND j.user_id=?`).bind(id,p.user.id).first<{packet_hash:string;trigger_candid:string}>();
  const bytes=row?await packetPlaneImage(context.env,row.packet_hash,row.trigger_candid,plane):null;
  if(!bytes)throw new ApiError(404,"RESEARCH_IMAGE_NOT_FOUND","Research image is unavailable");
  return new Response(bytes as BodyInit,{headers:{"content-type":"image/png","cache-control":"private, max-age=3600","x-content-type-options":"nosniff"}});
 });
 router.post("/api/v1/me/web-research/:jobId/publish",async context=>{
  await requireWebResearchStaging(context);await guards.mutation(context);const p=await guards.principal(context);
  await guards.legal(context,p.user.id);await guards.rateLimit(context,p.user.id);
  const id=context.params.jobId??"";
  if(!jobId(id))throw new ApiError(404,"RESEARCH_NOT_FOUND","Research not found");
  const body=await readJsonBody<unknown>(context.request,128);
  if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).length!==1||(body as Record<string,unknown>).publication!=="PUBLIC")throw new ApiError(400,"PUBLICATION_CONSENT_REQUIRED","Confirm publication to Feed");
  const row=await context.env.DB.prepare(`SELECT j.id,j.phase,j.snapshot,j.updated_at,a.packet_id,a.packet_hash,a.request_key,r.source_object_id,u.id AS user_id,u.username,p.palette_json
   FROM web_research_jobs j JOIN web_research_admissions a ON a.id=j.id JOIN users u ON u.id=a.user_id AND u.status='ACTIVE'
   JOIN user_profiles p ON p.user_id=u.id JOIN object_rounds r ON r.id=a.round_id
   WHERE j.id=? AND j.user_id=? AND a.user_id=? AND j.phase='COMPLETE'`).bind(id,p.user.id,p.user.id).first<PublicationRow&{request_key:string}>();
  if(!row)throw new ApiError(404,"RESEARCH_NOT_FOUND","Research not found");
  if(!await publicWebPublication(context.env.DB,row))throw new ApiError(409,"RESEARCH_PUBLICATION_INVALID","Report did not pass publication verification");
  await context.env.DB.prepare("INSERT INTO web_research_publication_intents(user_id,request_key,created_at,explicit_existing) VALUES(?,?,?,1) ON CONFLICT(user_id,request_key) DO UPDATE SET explicit_existing=1").bind(p.user.id,row.request_key,context.now).run();
  const publications=await listWebPublications(context.env.DB,p.user.username??null,id);
  if(!publications.length)throw new ApiError(503,"RESEARCH_PUBLICATION_UNAVAILABLE","Publication could not be confirmed");
  return jsonResponse({publication:"PUBLIC"});
 });
 router.post("/api/v1/me/web-research/:jobId/cancel",async context=>{
  await requireWebResearchStaging(context);await guards.mutation(context);const p=await guards.principal(context);
  await guards.rateLimit(context,p.user.id);
  const id=context.params.jobId??"";
  if(!jobId(id))throw new ApiError(404,"RESEARCH_NOT_FOUND","Research not found");
  if(context.env.WEB_CANDIDATE_REFILL_ENABLED==="true"){
   const pending=await context.env.DB.prepare("UPDATE web_candidate_refills SET state='CANCELLED',completed_at=?,lease_expires_at=NULL,resolved_at=? WHERE id=? AND reserved_for_user_id=? AND (state IN ('QUEUED','RUNNING') OR (state='SUCCEEDED' AND resolved_at IS NULL)) RETURNING id,funding").bind(context.now,context.now,id,p.user.id).first<{id:string;funding:string}>();
   if(pending)return jsonResponse({job:{id:pending.id,phase:"CANCELLED",modelCalls:0,funding:pending.funding},cancelled:true,balance:await new WebResearchAdmission(context.env.DB).balance(p.user.id)});
  }
  const row=await context.env.DB.prepare(`SELECT j.id,j.phase,j.model_calls,a.funding FROM web_research_jobs j JOIN web_research_admissions a ON a.id=j.id WHERE j.id=? AND j.user_id=?`).bind(id,p.user.id).first<Projection>();
  if(!row)throw new ApiError(404,"RESEARCH_NOT_FOUND","Research not found");
  const updated=await new WebResearchRepository(context.env.DB).cancel(p.user.id,id,context.now);
  const latest=await context.env.DB.prepare(`SELECT j.id,j.phase,j.model_calls,a.funding FROM web_research_jobs j JOIN web_research_admissions a ON a.id=j.id WHERE j.id=? AND j.user_id=?`).bind(id,p.user.id).first<Projection>();
  return jsonResponse({job:project(latest??row),cancelled:updated,balance:await new WebResearchAdmission(context.env.DB).balance(p.user.id)});
 });
}

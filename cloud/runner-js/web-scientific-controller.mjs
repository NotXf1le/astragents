// Runtime-neutral Astragents 0.5 scientific controller.
// The state transitions are pure and serializable; production persistence,
// verified provider adapters, auth and billing are separate integration gates.
import { sha256Hex, stableJson } from './json.mjs';
const statuses = new Set(['COMPLETE','UNAVAILABLE','INVALID','OUTSIDE_COVERAGE','INDETERMINATE']);
const verifiedFactCodes=new Set(['OTHER','PACKET_POLICY_CHECKED','TERMINAL_ARTIFACT','EXPLANATORY_ASSOCIATION','POSITIVE_SIGNAL','TRIGGER_TRIPLET_PRESENT','MOTION_STATIONARY_RELIABLE','SSO_NO_ELIGIBLE_MATCH']);
const actions = new Set(['LIKELY_ARTIFACT','KNOWN_OBJECT','WATCH','FOLLOW_UP_CANDIDATE']);
const tools = Object.freeze({
  photometry: new Set(['epochs','onset','color']),
  stamps: new Set(['subtraction','morphology']),
  catalog: new Set(['position','association']),
  solar_system: new Set(['motion','known_match']),
  multiwavelength: new Set(['xray','infrared','ultraviolet','radio']),
});
const terminal = new Set(['COMPLETE','PARTIAL','FAILED','CANCELLED']);
const validId = v=>typeof v==='string' && /^[A-Za-z0-9_-]{1,100}$/.test(v);
const nonempty = v=>typeof v==='string' && v.trim().length>0 && v.length<=1500;
const digest = value=>sha256Hex(stableJson(value));
const clone = value=>structuredClone(value);
function check(condition,error){ if(!condition) throw new Error(error); }
function append(state, event){state.events.push({...event, revision:state.revision+1}); state.revision++; return state;}
export function createResearch({id,objectId,cutoff,packetHash,maxSteps=8}){
  check(validId(id)&&validId(objectId),'INVALID_ID');
  check(Number.isFinite(Date.parse(cutoff)),'INVALID_CUTOFF');
  check(/^[0-9a-f]{64}$/.test(packetHash),'INVALID_PACKET_HASH');
  check(Number.isInteger(maxSteps)&&maxSteps>=1&&maxSteps<=32,'INVALID_BUDGET');
  return {id,objectId,cutoff,packetHash,maxSteps,revision:0,phase:'RUNNING',
    stepsUsed:0,pending:null,evidence:[],attempted:[],events:[],report:null};
}
function live(state,rev){check(state.revision===rev,'STALE_REVISION');check(!terminal.has(state.phase),'TERMINAL');}
export function propose(state, rev, decision){
  live(state,rev);check(state.phase==='RUNNING'&&!state.pending,'PENDING_TOOL');
  const s=clone(state);
  check(decision&&typeof decision==='object','INVALID_DECISION');
  if(decision.kind==='insufficient'){
    check(nonempty(decision.limitation)&&s.attempted.length>0,'INSUFFICIENT_REASON_REQUIRED');
    s.phase='PARTIAL';s.report={reason:'INSUFFICIENT_EVIDENCE',limitation:decision.limitation,evidenceIds:s.evidence.filter(x=>x.status==='COMPLETE').map(x=>x.id)};return append(s,{kind:'INSUFFICIENT_EVIDENCE'});
  }
  if(decision.kind==='finish'){
    check(actions.has(decision.action)&&nonempty(decision.rationale)&&nonempty(decision.limitation),'INVALID_REPORT');
    check(Array.isArray(decision.evidenceIds)&&decision.evidenceIds.length>0,'MISSING_EVIDENCE');
    check(new Set(decision.evidenceIds).size===decision.evidenceIds.length,'DUPLICATE_EVIDENCE');
    const available=new Map(s.evidence.filter(x=>x.status==='COMPLETE').map(x=>[x.id,x]));
    check(decision.evidenceIds.every(id=>available.has(id)),'UNVERIFIED_EVIDENCE');
    const hasFact=(fact,items=available.values())=>[...items].some(e=>e.verifiedFacts?.includes(fact));
    const citedItems=decision.evidenceIds.map(id=>available.get(id));
    // A completed multiwavelength lookup does not replace the primary packet
    // assessment. Incomplete jobs may still return an explicit PARTIAL.
    if([...available.values()].some(e=>e.data?.source==='MULTIWAVELENGTH_EVIDENCE'))check(hasFact('PACKET_POLICY_CHECKED'),'PACKET_POLICY_CHECK_REQUIRED');
    // Terminal image defects take precedence over other classifications,
    // even when a model does not cite that evidence in its proposed report.
    if(hasFact('TERMINAL_ARTIFACT'))check(decision.action==='LIKELY_ARTIFACT','TERMINAL_ARTIFACT_PRECEDENCE_REQUIRED');
    else if(hasFact('EXPLANATORY_ASSOCIATION'))check(decision.action==='KNOWN_OBJECT','EXPLANATORY_ASSOCIATION_PRECEDENCE_REQUIRED');
    // Require existing deterministic adjudication for strong labels; a model
    // cannot manufacture "verified artifact" or "known match" as plain text.
    if(decision.action==='LIKELY_ARTIFACT') check(decision.evidenceIds.some(id=>available.get(id).verifiedFacts?.includes('TERMINAL_ARTIFACT')),'ARTIFACT_NOT_VERIFIED');
    if(decision.action==='KNOWN_OBJECT') check(decision.evidenceIds.some(id=>available.get(id).verifiedFacts?.includes('EXPLANATORY_ASSOCIATION')),'ASSOCIATION_NOT_VERIFIED');
    if(decision.action==='FOLLOW_UP_CANDIDATE'){
      const cited=new Set(decision.evidenceIds.map(id=>available.get(id).test).filter(Boolean).map(t=>t.tool+':'+t.purpose));
      check(['photometry:epochs','stamps:morphology','solar_system:motion','solar_system:known_match'].every(t=>cited.has(t))&&nonempty(decision.flipCondition),'FOLLOW_UP_EVIDENCE_REQUIRED');
      // Completing a tool is not positive scientific evidence. Require the
      // deterministic trigger claim, available triplet, reliable stationary
      // fit, and a qualified negative known-SSO catalog result.
      check(['PACKET_POLICY_CHECKED','POSITIVE_SIGNAL','TRIGGER_TRIPLET_PRESENT','MOTION_STATIONARY_RELIABLE','SSO_NO_ELIGIBLE_MATCH'].every(f=>hasFact(f,citedItems)),'FOLLOW_UP_SCIENTIFIC_EVIDENCE_REQUIRED');
    }
    if(decision.action==='WATCH')check(Number.isFinite(Date.parse(decision.revisitBy))&&Date.parse(decision.revisitBy)>Date.parse(s.cutoff)&&nonempty(decision.flipCondition),'WATCH_PLAN_REQUIRED');
    s.phase='COMPLETE';s.report=clone(decision);return append(s,{kind:'COMPLETED'});
  }
  check(decision.kind==='tool','UNKNOWN_DECISION');
  check(Object.hasOwn(tools,decision.tool)&&tools[decision.tool].has(decision.purpose),'TOOL_NOT_ALLOWED');
  check(nonempty(decision.question)&&nonempty(decision.hypothesis)&&nonempty(decision.expectedEvidence),'MISSING_SCIENTIFIC_RATIONALE');
  const key=decision.tool+':'+decision.purpose;
  check(!s.attempted.includes(key),'DUPLICATE_TEST');
  if(s.stepsUsed>=s.maxSteps){s.phase='PARTIAL';s.report={reason:'BUDGET_EXHAUSTED',limitation:'Scientific test budget exhausted before a verified final decision.',evidenceIds:s.evidence.filter(x=>x.status==='COMPLETE').map(x=>x.id)};return append(s,{kind:'BUDGET_EXHAUSTED'});}
  s.stepsUsed++;s.attempted.push(key);s.phase='WAITING_TOOL';
  s.pending={id:s.id+':'+s.stepsUsed,tool:decision.tool,purpose:decision.purpose,question:decision.question,hypothesis:decision.hypothesis,expectedEvidence:decision.expectedEvidence};
  return append(s,{kind:'TOOL_REQUESTED',callId:s.pending.id,tool:s.pending.tool});
}
export function recordTool(state,rev,callId,result,{observedAt}={}){
  live(state,rev);
  check(state.phase==='WAITING_TOOL'&&state.pending?.id===callId,'UNKNOWN_CALL');
  check(result&&statuses.has(result.status),'INVALID_TOOL_STATUS');
  const s=clone(state);
  let artifact=null;
  if(result.status==='COMPLETE'){
    check(result.artifact&&validId(result.artifact.id)&&/^[0-9a-f]{64}$/.test(result.artifact.sha256),'UNVERIFIED_ARTIFACT');
    check(result.artifact.objectId===s.objectId&&result.artifact.packetHash===s.packetHash,'ARTIFACT_BINDING_MISMATCH');
    const available=Date.parse(result.artifact.availableAt);
    check(Number.isFinite(available),'FUTURE_EVIDENCE');
    if(result.liveReceipt){
      const receipt=result.liveReceipt,domain=({xray:'X_RAY',infrared:'INFRARED',ultraviolet:'ULTRAVIOLET',radio:'RADIO'})[s.pending.purpose];
      check(s.pending.tool==='multiwavelength'&&domain&&receipt.domain===domain&&receipt.jobId===s.id&&receipt.callId===callId&&receipt.packetHash===s.packetHash,'LIVE_RECEIPT_BINDING');
      check(/^[0-9a-f]{64}$/.test(receipt.artifactSha256)&&receipt.artifactSha256===result.artifact.data?.sourceSha256&&receipt.persistedAt===result.artifact.availableAt,'LIVE_RECEIPT_BINDING');
      check(result.artifact.data?.source==='MULTIWAVELENGTH_EVIDENCE'&&available>=Date.parse(s.cutoff)&&Number.isFinite(Date.parse(observedAt))&&available<=Date.parse(observedAt),'FUTURE_EVIDENCE');
      check(result.artifact.verifiedFacts?.every(f=>f==='OTHER'),'INVALID_FACTS');
    }else check(available<=Date.parse(s.cutoff),'FUTURE_EVIDENCE');
    check(!s.evidence.some(e=>e.id===result.artifact.id),'DUPLICATE_ARTIFACT');
    check(Array.isArray(result.artifact.verifiedFacts)&&result.artifact.verifiedFacts.every(x=>verifiedFactCodes.has(x)),'INVALID_FACTS');
    check(result.artifact.data===undefined || JSON.stringify(result.artifact.data).length<=12000,'EVIDENCE_TOO_LARGE');
    artifact={id:result.artifact.id,sha256:result.artifact.sha256,verifiedFacts:clone(result.artifact.verifiedFacts),availableAt:result.artifact.availableAt,...(result.artifact.data===undefined?{}:{data:clone(result.artifact.data)}),...(result.liveReceipt?{liveReceipt:clone(result.liveReceipt)}:{})};
  }
  else {check(!result.artifact,'FAILED_RESULT_CANNOT_BE_EVIDENCE');}
  s.evidence.push({...artifact,id:artifact?.id??'unavailable:'+callId,status:result.status,callId,test:{tool:s.pending.tool,purpose:s.pending.purpose,question:s.pending.question,hypothesis:s.pending.hypothesis,expectedEvidence:s.pending.expectedEvidence}});
  s.pending=null;s.phase='RUNNING';return append(s,{kind:'TOOL_FINISHED',callId,status:result.status});
}
export function cancel(state,rev){
  live(state,rev);const s=clone(state);s.phase='CANCELLED';s.pending=null;return append(s,{kind:'CANCELLED'});
}
export async function checkpoint(state){const copy=clone(state);return {state:copy,sha256:await digest(copy)};}
export async function restore(snapshot){check(snapshot.sha256===await digest(snapshot.state),'CHECKPOINT_CORRUPT');return clone(snapshot.state);}
export function exhaust(state,rev){live(state,rev);check(state.phase==='RUNNING','PENDING_TOOL');const s=clone(state);s.phase='PARTIAL';s.report={reason:'MODEL_BUDGET_EXHAUSTED',limitation:'Model-call budget exhausted before a verified final decision.',evidenceIds:s.evidence.filter(x=>x.status==='COMPLETE').map(x=>x.id)};return append(s,{kind:'MODEL_BUDGET_EXHAUSTED'});}

export function fail(state,rev){live(state,rev);const s=clone(state);s.phase='FAILED';s.pending=null;s.report={reason:'EXECUTION_CONTEXT_UNAVAILABLE'};return append(s,{kind:'EXECUTION_CONTEXT_UNAVAILABLE'});}

// Persist only known validation codes, never arbitrary provider error text.
const MODEL_REJECTION_CODES=new Set(['MODEL_TOOL_UNAVAILABLE','MODEL_OUTPUT_TOKEN_LIMIT','MODEL_REQUEST_REJECTED','MODEL_INPUT_TOO_LARGE','MODEL_OUTPUT_INVALID','MODEL_RESPONSE_INCOMPLETE','MODEL_REQUEST_FAILED','MODEL_RATE_LIMITED','MODEL_UPSTREAM_UNAVAILABLE','UNKNOWN_DECISION','TOOL_NOT_ALLOWED','MISSING_SCIENTIFIC_RATIONALE','DUPLICATE_TEST','INSUFFICIENT_REASON_REQUIRED','INVALID_REPORT','MISSING_EVIDENCE','DUPLICATE_EVIDENCE','UNVERIFIED_EVIDENCE','ARTIFACT_NOT_VERIFIED','ASSOCIATION_NOT_VERIFIED','WATCH_PLAN_REQUIRED','FOLLOW_UP_EVIDENCE_REQUIRED','FOLLOW_UP_SCIENTIFIC_EVIDENCE_REQUIRED','PACKET_POLICY_CHECK_REQUIRED','TERMINAL_ARTIFACT_PRECEDENCE_REQUIRED','EXPLANATORY_ASSOCIATION_PRECEDENCE_REQUIRED']);
export function researchRejectionCounts(state){
 const counts={};
 for(const event of state.events??[])if(event.kind==='MODEL_DECISION_REJECTED'&&(MODEL_REJECTION_CODES.has(event.code)||event.code==='MODEL_DECISION_UNAVAILABLE'))counts[event.code]=(counts[event.code]??0)+1;
 return counts;
}
export function rejectModelDecision(state,rev,error){
 live(state,rev);check(state.phase==='RUNNING','PENDING_TOOL');
 const code=error instanceof Error&&MODEL_REJECTION_CODES.has(error.message)?error.message:'MODEL_DECISION_UNAVAILABLE';
 return append(clone(state),{kind:'MODEL_DECISION_REJECTED',code});
}

export function requestRejected(state,rev){live(state,rev);check(state.phase==='RUNNING','PENDING_TOOL');const s=clone(state);s.phase='FAILED';s.report={reason:'MODEL_REQUEST_REJECTED'};return append(s,{kind:'MODEL_REQUEST_REJECTED'});}

export function providerDenied(state,rev){live(state,rev);check(state.phase==='RUNNING','PENDING_TOOL');const s=clone(state);s.phase='FAILED';s.report={reason:'MODEL_PROVIDER_DENIED'};return append(s,{kind:'MODEL_PROVIDER_DENIED'});}

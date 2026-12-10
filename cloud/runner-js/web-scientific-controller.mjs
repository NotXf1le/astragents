// Runtime-neutral Astragents 0.5 scientific controller.
// The state transitions are pure and serializable; production persistence,
// verified provider adapters, auth and billing are separate integration gates.
import { sha256Hex, stableJson } from './json.mjs';
import { isPermanentModelRequestCode } from './web-model-error.mjs';
import { validatedMeasurementReferences } from './measurement-reference.mjs';
import { validatedWatchObservationPlan } from './watch-observation-plan.mjs';
import { validateToolApplicability, unavailableResearchTests } from './web-research-applicability.mjs';
const statuses = new Set(['COMPLETE','UNAVAILABLE','INVALID','OUTSIDE_COVERAGE','INDETERMINATE']);
const verifiedFactCodes=new Set(['OTHER','PACKET_POLICY_CHECKED','TERMINAL_ARTIFACT','EXPLANATORY_ASSOCIATION','POSITIVE_SIGNAL','TRIGGER_TRIPLET_PRESENT','MOTION_STATIONARY_RELIABLE','SSO_NO_ELIGIBLE_MATCH']);
const actions = new Set(['LIKELY_ARTIFACT','KNOWN_OBJECT','WATCH','FOLLOW_UP_CANDIDATE']);
const followUpChecks=Object.freeze(['photometry:epochs','stamps:morphology','solar_system:motion']);
const knownMatch='solar_system:known_match';
const unavailableCatalogStatuses=new Set(['UNAVAILABLE','INDETERMINATE','OUTSIDE_COVERAGE']);
const followUpFacts=Object.freeze(['PACKET_POLICY_CHECKED','POSITIVE_SIGNAL','TRIGGER_TRIPLET_PRESENT','MOTION_STATIONARY_RELIABLE']);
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

// Read-only planning metadata is deliberately separate from attempted checks,
// evidence IDs and verified facts. It grants no right to finish a report.
export function recordToolApplicability(state,rev,applicability){
  live(state,rev);check(state.phase==='RUNNING'&&!state.pending,'PENDING_TOOL');
  check(!Object.hasOwn(state,'toolApplicability'),'TOOL_APPLICABILITY_ALREADY_SET');
  const s=clone(state);
  s.toolApplicability=validateToolApplicability(s,applicability);
  delete s.toolApplicabilityRetries;
  return append(s,{kind:'TOOL_APPLICABILITY_VERIFIED'});
}
export function retryToolApplicability(state,rev){
  live(state,rev);check(state.phase==='RUNNING'&&!state.pending&&!Object.hasOwn(state,'toolApplicability'),'TOOL_APPLICABILITY_ALREADY_SET');
  check((state.toolApplicabilityRetries??0)<1,'TOOL_APPLICABILITY_RETRY_EXHAUSTED');
  const s=clone(state);s.toolApplicabilityRetries=(s.toolApplicabilityRetries??0)+1;
  return append(s,{kind:'TOOL_APPLICABILITY_RETRY'});
}
export function failToolApplicability(state,rev,reason){
  live(state,rev);check(state.phase==='RUNNING'&&!state.pending,'PENDING_TOOL');
  check(['TOOL_APPLICABILITY_INVALID','TOOL_APPLICABILITY_UNAVAILABLE'].includes(reason),'INVALID_APPLICABILITY_FAILURE');
  const s=clone(state);s.phase='FAILED';s.report={reason};
  return append(s,{kind:reason});
}

// A recommendation for independent observations does not establish identity.
// The positive-only catalog acquisition cannot normally qualify a negative.
// It must nevertheless be addressed, without dismissing actual prospective
// associations or interpreting a missing/invalid result as a non-detection.
export function assessFollowUpCatalog(state,evidenceIds){
 const unresolved=(checkStatus,addressed,reason)=>({assessment:'UNRESOLVED',checkStatus,addressed,reason});
 const evidence=state.evidence.find(e=>e.test?.tool+':'+e.test?.purpose===knownMatch);
 if(!evidence){
  const unavailable=unavailableResearchTests(state).some(t=>t.tool+':'+t.purpose===knownMatch);
  return unavailable?unresolved('NOT_APPLICABLE',true,'TRIGGER_NOT_QUERYABLE'):unresolved('UNATTEMPTED',false,'CATALOG_CHECK_REQUIRED');
 }
 if(unavailableCatalogStatuses.has(evidence.status))return unresolved(evidence.status,true,'CATALOG_EVIDENCE_UNAVAILABLE');
 if(evidence.status!=='COMPLETE')return unresolved(evidence.status,false,'CATALOG_EVIDENCE_INVALID');
 if(evidenceIds!==undefined&&!new Set(evidenceIds).has(evidence.id))return unresolved('NOT_CITED',false,'CATALOG_EVIDENCE_NOT_CITED');
 if(evidence.verifiedFacts?.includes('SSO_NO_ELIGIBLE_MATCH'))return {assessment:'QUALIFIED_NO_MATCH',checkStatus:'COMPLETE',addressed:true};
 const data=evidence.data,summary=data?.summary;
 if(data?.source!=='SSO_EVIDENCE'||data.conclusion!=='INDETERMINATE'||summary?.schema_version!=='sso-investigation-summary-v1'||summary.conclusion!==data.conclusion||!Number.isSafeInteger(summary.counts?.candidates_returned)||summary.counts.candidates_returned<0||typeof summary.query_selection?.resolved_compatible_trigger_identity_found!=='boolean')return unresolved('COMPLETE',false,'CATALOG_RESULT_UNRECOGNIZED');
 // NONE by itself can conceal unresolved unnumbered candidates or a single
 // compatible epoch. Only a recorded zero-row result with no resolved trigger
 // identity allows the model to consider a provisional recommendation.
 if(!['NONE','NO_ELIGIBLE_MATCH'].includes(summary.diagnostic_conclusion)||summary.counts.candidates_returned!==0||summary.query_selection.resolved_compatible_trigger_identity_found)return unresolved('COMPLETE',false,'CATALOG_IDENTITY_UNRESOLVED');
 return unresolved('COMPLETE',true,'UNQUALIFIED_CATALOG_RESULT');
}

// A scientific option is eligible if the recorded facts support it. This is
// not a recommendation: the researcher still decides which action to justify
// and must cite the supporting evidence and supply the required report fields.
// Use all completed evidence when offering options, and the actual citations
// when validating a finish. Terminal precedence always uses all evidence.
export function assessResearchEligibility(state,evidenceIds){
  const available=state.evidence.filter(e=>e.status==='COMPLETE');
  const citedIds=evidenceIds===undefined?null:new Set(evidenceIds);
  const cited=citedIds===null?available:available.filter(e=>citedIds.has(e.id));
  const testKey=e=>e.test?.tool+':'+e.test?.purpose;
  const hasFact=(fact,items)=>items.some(e=>e.verifiedFacts?.includes(fact));
  const hasTerminal=hasFact('TERMINAL_ARTIFACT',available);
  const hasAssociation=hasFact('EXPLANATORY_ASSOCIATION',available);
  const precedence=hasTerminal?'LIKELY_ARTIFACT':hasAssociation?'KNOWN_OBJECT':null;
  const citedChecks=new Set(cited.map(testKey));
  const unavailable=new Set(unavailableResearchTests(state).map(t=>t.tool+':'+t.purpose));
  const missingChecks=followUpChecks.filter(test=>!citedChecks.has(test)).map(test=>({
    test,status:available.some(e=>testKey(e)===test)?'NOT_CITED':state.evidence.find(e=>testKey(e)===test)?.status??(unavailable.has(test)?'NOT_APPLICABLE':'UNATTEMPTED'),
  }));
  const catalog=assessFollowUpCatalog(state,evidenceIds);
  if(!catalog.addressed&&catalog.checkStatus!=='COMPLETE')missingChecks.push({test:knownMatch,status:catalog.checkStatus});
  const missingFacts=followUpFacts.filter(f=>!hasFact(f,f==='MOTION_STATIONARY_RELIABLE'?cited.filter(e=>testKey(e)==='solar_system:motion'):cited));
  const blockedActions={};
  for(const action of actions){
    let reason;
    if(!cited.length)reason='MISSING_EVIDENCE';
    else if(available.some(e=>e.data?.source==='MULTIWAVELENGTH_EVIDENCE')&&!hasFact('PACKET_POLICY_CHECKED',available))reason='PACKET_POLICY_CHECK_REQUIRED';
    else if(hasTerminal&&action!==precedence)reason='TERMINAL_ARTIFACT_PRECEDENCE_REQUIRED';
    else if(hasAssociation&&action!==precedence)reason='EXPLANATORY_ASSOCIATION_PRECEDENCE_REQUIRED';
    else if(action==='LIKELY_ARTIFACT'&&!hasFact('TERMINAL_ARTIFACT',cited))reason='ARTIFACT_NOT_VERIFIED';
    else if(action==='KNOWN_OBJECT'&&!hasFact('EXPLANATORY_ASSOCIATION',cited))reason='ASSOCIATION_NOT_VERIFIED';
    else if(action==='FOLLOW_UP_CANDIDATE'&&missingChecks.length)reason='FOLLOW_UP_EVIDENCE_REQUIRED';
    else if(action==='FOLLOW_UP_CANDIDATE'&&(missingFacts.length||!catalog.addressed))reason='FOLLOW_UP_SCIENTIFIC_EVIDENCE_REQUIRED';
    if(reason)blockedActions[action]=reason;
  }
  return {
    eligibleActions:[...actions].filter(action=>!blockedActions[action]),
    blockedActions,precedence,
    precedenceEvidenceIds:precedence?available.filter(e=>e.verifiedFacts?.includes(hasTerminal?'TERMINAL_ARTIFACT':'EXPLANATORY_ASSOCIATION')).map(e=>e.id):[],
    followUp:{requiredChecks:[...followUpChecks],requiredFacts:[...followUpFacts],missingChecks,missingFacts,catalog},
    knownMatchStatus:state.evidence.find(e=>testKey(e)==='solar_system:known_match')?.status??(unavailable.has('solar_system:known_match')?'NOT_APPLICABLE':'UNATTEMPTED'),
    insufficientAllowed:state.attempted.length>0,
  };
}
export function propose(state, rev, decision){
  live(state,rev);check(state.phase==='RUNNING'&&!state.pending,'PENDING_TOOL');
  const s=clone(state);
  check(decision&&typeof decision==='object','INVALID_DECISION');
  if(decision.kind==='insufficient'){
    check(nonempty(decision.limitation)&&assessResearchEligibility(s).insufficientAllowed,'INSUFFICIENT_REASON_REQUIRED');
    // An unfinished investigation does not authorize an automatic model
    // conclusion. Preserve even decisive evidence for subsequent inspection.
    s.phase='PARTIAL';s.report={reason:'INSUFFICIENT_EVIDENCE',limitation:decision.limitation,evidenceIds:s.evidence.filter(x=>x.status==='COMPLETE').map(x=>x.id)};return append(s,{kind:'INSUFFICIENT_EVIDENCE'});
  }
  if(decision.kind==='finish'){
    check(actions.has(decision.action)&&nonempty(decision.rationale)&&nonempty(decision.limitation),'INVALID_REPORT');
    check(Array.isArray(decision.evidenceIds)&&decision.evidenceIds.length>0,'MISSING_EVIDENCE');
    check(new Set(decision.evidenceIds).size===decision.evidenceIds.length,'DUPLICATE_EVIDENCE');
    const available=new Set(s.evidence.filter(x=>x.status==='COMPLETE').map(x=>x.id));
    check(decision.evidenceIds.every(id=>available.has(id)),'UNVERIFIED_EVIDENCE');
    const reason=assessResearchEligibility(s,decision.evidenceIds).blockedActions[decision.action];
    if(decision.action==='FOLLOW_UP_CANDIDATE'&&(!reason||reason==='FOLLOW_UP_SCIENTIFIC_EVIDENCE_REQUIRED'))
      check(nonempty(decision.flipCondition),'FOLLOW_UP_EVIDENCE_REQUIRED');
    check(!reason,reason);
    if(decision.action==='WATCH')check(Number.isFinite(Date.parse(decision.revisitBy))&&Date.parse(decision.revisitBy)>Date.parse(s.cutoff)&&nonempty(decision.flipCondition),'WATCH_PLAN_REQUIRED');
    s.phase='COMPLETE';s.report=clone(decision);
    const refs=validatedMeasurementReferences(s.evidence,decision.evidenceIds,decision.measurementReferences);
    if(refs!==undefined)s.report.measurementReferences=refs;
    else if(Object.hasOwn(s.report,'measurementReferences')){
      delete s.report.measurementReferences;
      append(s,{kind:'MEASUREMENT_REFERENCES_OMITTED',code:'INVALID_MEASUREMENT_REFERENCES'});
    }
    const watchPlan=validatedWatchObservationPlan(s,decision,decision.watchObservationPlan);
    if(watchPlan!==undefined)s.report.watchObservationPlan=watchPlan;
    else if(Object.hasOwn(s.report,'watchObservationPlan')){
      delete s.report.watchObservationPlan;
      append(s,{kind:'WATCH_OBSERVATION_PLAN_OMITTED',code:'INVALID_WATCH_OBSERVATION_PLAN'});
    }
    return append(s,{kind:'COMPLETED'});
  }
  check(decision.kind==='tool','UNKNOWN_DECISION');
  check(Object.hasOwn(tools,decision.tool)&&tools[decision.tool].has(decision.purpose),'TOOL_NOT_ALLOWED');
  check(nonempty(decision.question)&&nonempty(decision.hypothesis)&&nonempty(decision.expectedEvidence),'MISSING_SCIENTIFIC_RATIONALE');
  const key=decision.tool+':'+decision.purpose;
  check(!s.attempted.includes(key),'DUPLICATE_TEST');
  check(!unavailableResearchTests(s).some(t=>t.tool+':'+t.purpose===key),'MODEL_TOOL_UNAVAILABLE');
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
// Retry a technical execution failure without spending a second scientific
// test or assigning a new identity to the pending logical check.
export function retryTechnicalTool(state,rev,callId){
  live(state,rev);
  check(state.phase==='WAITING_TOOL'&&state.pending?.id===callId,'UNKNOWN_CALL');
  check((state.pending.technicalRetries??0)<1,'TOOL_TECHNICAL_RETRY_EXHAUSTED');
  const s=clone(state);
  s.pending.technicalRetries=(s.pending.technicalRetries??0)+1;
  return append(s,{kind:'TOOL_TECHNICAL_RETRY',callId});
}
export function cancel(state,rev){
  live(state,rev);const s=clone(state);s.phase='CANCELLED';s.pending=null;return append(s,{kind:'CANCELLED'});
}
export async function checkpoint(state){const copy=clone(state);return {state:copy,sha256:await digest(copy)};}
export async function restore(snapshot){check(snapshot.sha256===await digest(snapshot.state),'CHECKPOINT_CORRUPT');return clone(snapshot.state);}
export function exhaust(state,rev){live(state,rev);check(state.phase==='RUNNING','PENDING_TOOL');const s=clone(state);s.phase='PARTIAL';s.report={reason:'MODEL_BUDGET_EXHAUSTED',limitation:'Model-call budget exhausted before a verified final decision.',evidenceIds:s.evidence.filter(x=>x.status==='COMPLETE').map(x=>x.id)};return append(s,{kind:'MODEL_BUDGET_EXHAUSTED'});}

export function fail(state,rev){live(state,rev);const s=clone(state);s.phase='FAILED';s.pending=null;s.report={reason:'EXECUTION_CONTEXT_UNAVAILABLE'};return append(s,{kind:'EXECUTION_CONTEXT_UNAVAILABLE'});}

// Persist only known validation codes, never arbitrary provider error text.
const MODEL_REJECTION_CODES=new Set(['MODEL_TOOL_UNAVAILABLE','MODEL_OUTPUT_TOKEN_LIMIT','MODEL_OUTPUT_INVALID','MODEL_RESPONSE_INCOMPLETE','MODEL_REQUEST_FAILED','MODEL_RATE_LIMITED','MODEL_UPSTREAM_UNAVAILABLE','UNKNOWN_DECISION','TOOL_NOT_ALLOWED','MISSING_SCIENTIFIC_RATIONALE','DUPLICATE_TEST','INSUFFICIENT_REASON_REQUIRED','INVALID_REPORT','MISSING_EVIDENCE','DUPLICATE_EVIDENCE','UNVERIFIED_EVIDENCE','ARTIFACT_NOT_VERIFIED','ASSOCIATION_NOT_VERIFIED','WATCH_PLAN_REQUIRED','FOLLOW_UP_EVIDENCE_REQUIRED','FOLLOW_UP_SCIENTIFIC_EVIDENCE_REQUIRED','PACKET_POLICY_CHECK_REQUIRED','TERMINAL_ARTIFACT_PRECEDENCE_REQUIRED','EXPLANATORY_ASSOCIATION_PRECEDENCE_REQUIRED']);
const isRejectionCode=code=>isPermanentModelRequestCode(code)||MODEL_REJECTION_CODES.has(code);
export function researchRejectionCounts(state){
 const counts={};
 for(const event of state.events??[])if(event.kind==='MODEL_DECISION_REJECTED'&&(isRejectionCode(event.code)||event.code==='MODEL_DECISION_UNAVAILABLE'))counts[event.code]=(counts[event.code]??0)+1;
 return counts;
}
export function rejectModelDecision(state,rev,error){
 live(state,rev);check(state.phase==='RUNNING','PENDING_TOOL');
 const code=error instanceof Error&&isRejectionCode(error.message)?error.message:'MODEL_DECISION_UNAVAILABLE';
 return append(clone(state),{kind:'MODEL_DECISION_REJECTED',code});
}

export function requestRejected(state,rev,reason='MODEL_REQUEST_REJECTED'){
  live(state,rev);check(state.phase==='RUNNING','PENDING_TOOL');check(isPermanentModelRequestCode(reason),'INVALID_REQUEST_REJECTION');
  const s=clone(state);s.phase='FAILED';s.report={reason};return append(s,{kind:reason});
}

export function providerDenied(state,rev){live(state,rev);check(state.phase==='RUNNING','PENDING_TOOL');const s=clone(state);s.phase='FAILED';s.report={reason:'MODEL_PROVIDER_DENIED'};return append(s,{kind:'MODEL_PROVIDER_DENIED'});}

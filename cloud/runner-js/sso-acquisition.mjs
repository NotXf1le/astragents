import policy from '../../resources/pipeline/config/sso_matcher.json' with {type:'json'};
import contract from '../../resources/pipeline/config/sso_provider_contract.json' with {type:'json'};
import {buildSkybotRequest,matchSsoCandidates,normalizeSkybotResponse,parseSkybotStatus} from './skybot.mjs';

const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join('');
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const retryableStatus=status=>status===408||status===429||status>=500&&status<=599;
const transportError=error=>error instanceof TypeError||['AbortError','TimeoutError','NetworkError'].includes(error?.name);
const wait=(milliseconds,signal)=>new Promise((resolve,reject)=>{
  if(signal?.aborted){reject(signal.reason);return;}const timer=setTimeout(done,milliseconds);
  function done(){signal?.removeEventListener('abort',cancel);resolve();}
  function cancel(){clearTimeout(timer);signal.removeEventListener('abort',cancel);reject(signal.reason);}
  signal?.addEventListener('abort',cancel,{once:true});
});

export function planSsoQueries(index,triggerCandid){
  const queryable=[],skipped=[];
  for(const epoch of index.epochs){
    if(epoch.association_epoch_eligible!==true)continue;const candid=String(epoch.candid),reasons=[],numeric=value=>typeof value==='number'&&Number.isFinite(value),{jd_start:start,exposure_seconds:exposure,midpoint_jd:midpoint}=epoch;
    if(epoch.time_state!=='midpoint_available'||epoch.time_source!=='full_alert_candidate'||!numeric(start)||!numeric(midpoint))reasons.push('ASSOCIATION_MIDPOINT_UNAVAILABLE');
    if(!numeric(exposure)||exposure<=0)reasons.push('EXPOSURE_DURATION_UNVERIFIED');
    if(!reasons.length&&Math.abs(midpoint-(start+exposure/2/86400))>1e-10)reasons.push('EXPOSURE_MIDPOINT_INCONSISTENT');
    if(epoch.coordinate_frame!=='ztf_j2000')reasons.push('UNVERIFIED_COORDINATE_FRAME');if(epoch.ztf_candidate_schema_version!=='4.02')reasons.push('UNVERIFIED_ZTF_TIME_SCALE');
    if(!numeric(epoch.ra_deg)||epoch.ra_deg<0||epoch.ra_deg>=360||!numeric(epoch.dec_deg)||epoch.dec_deg< -90||epoch.dec_deg>90)reasons.push('UNVERIFIED_EPOCH_ASTROMETRY');
    if(numeric(midpoint)&&(midpoint<contract.cone.epoch_jd_min||midpoint>contract.cone.epoch_jd_max))reasons.push('OUTSIDE_PROVIDER_PERIOD');
    if(reasons.length)skipped.push({candid,reasons:[...new Set(reasons)].sort()});else queryable.push({...epoch,time_scale:contract.ztf_time.time_scale,time_scale_source:contract.ztf_time.source_version});
  }
  const triggerMatches=queryable.filter(epoch=>String(epoch.candid)===triggerCandid);if(triggerMatches.length>1)throw new Error('association epoch index contains duplicate trigger epochs');const trigger=triggerMatches[0]??null;
  const confirmations=trigger?queryable.filter(epoch=>String(epoch.candid)!==triggerCandid).sort((a,b)=>Math.abs(b.midpoint_jd-trigger.midpoint_jd)-Math.abs(a.midpoint_jd-trigger.midpoint_jd)||a.midpoint_jd-b.midpoint_jd||(String(a.candid)<String(b.candid)?-1:String(a.candid)>String(b.candid)?1:0)):[];
  return {strategy_version:policy.query_strategy.version,eligible:index.epochs.filter(epoch=>epoch.association_epoch_eligible===true),all_queryable:queryable,planned:trigger?[trigger,...confirmations]:[],trigger,skipped};
}

export const requiredSsoQuerySet=epochs=>epochs.map(epoch=>({candid:String(epoch.candid),observation_start_jd:epoch.jd_start??null,exposure_seconds:epoch.exposure_seconds??null,observation_midpoint_jd:epoch.midpoint_jd??null,ra_deg:epoch.ra_deg??null,dec_deg:epoch.dec_deg??null,required:true}));

export async function ssoSelectionStopReason(plan,selected,searches,triggerMatch){
  if(!plan.planned.length)return 'TRIGGER_NOT_QUERYABLE';if(!searches.length||searches[0].query_state!=='COMPLETE')return 'TRIGGER_QUERY_NOT_COMPLETE';if(!triggerMatch)return 'NO_RESOLVED_COMPATIBLE_TRIGGER_IDENTITY';if(plan.planned.length===1)return 'NO_INDEPENDENT_CONFIRMATION_AVAILABLE';if(searches.length<2)return 'MORE_CONFIRMATION_REQUIRED';if(searches.at(-1).query_state!=='COMPLETE')return 'CONFIRMATION_QUERY_NOT_COMPLETE';
  const probe=await matchSsoCandidates(selected,searches,{providerStateFence:'unverified'});if(probe.conclusion==='COMPATIBLE')return 'IDENTITY_STABLE_AFTER_INDEPENDENT_CONFIRMATION';if(['AMBIGUOUS','CONFLICTED'].includes(probe.diagnostic_conclusion))return 'IDENTITY_CONFLICT_DETECTED';return selected.length>=plan.planned.length?'QUERYABLE_EPOCHS_EXHAUSTED':'MORE_CONFIRMATION_REQUIRED';
}

const encode=value=>new TextEncoder().encode(JSON.stringify(value,null,2)+'\n');
const suppressedStatus=(attemptId,requestOrder,logicalPath,reason,count)=>{
  const requestArtifact={schema_version:'skybot-status-request-v1',provider:contract.provider,provider_contract_version:contract.provider_contract_version,adapter_version:policy.adapter_version,origin:contract.origin,path:contract.status.path,method:'GET',params:contract.status.params,attempt_id:attemptId,request_order:requestOrder,logical_request:'status',network_suppressed_reason:reason};
  const attemptsArtifact={schema_version:'sso-transport-attempts-v2',attempt_id:attemptId,logical_request:'status',request_order:requestOrder,retry_liveness_seconds:policy.bounds.retry_liveness_seconds,attempts:[],accepted_attempt:null,stop_reason:'NETWORK_SUPPRESSED'};
  const normalized={schema_version:'skybot-status-normalized-v1',available:false,state:'unavailable',reason_code:reason,requested_epoch_count:count,all_requested_epochs_covered:false};return {requestArtifact,attemptsArtifact,normalized,files:new Map([[`${logicalPath}/request.json`,encode(requestArtifact)],[`${logicalPath}/attempts.json`,encode(attemptsArtifact)],[`${logicalPath}/normalized.json`,encode(normalized)]])};
};
const selection=(plan,selected,triggerMatch,stopReason)=>({strategy_version:plan.strategy_version,trigger_candid:plan.trigger?String(plan.trigger.candid):null,planned_query_candids:plan.planned.map(epoch=>String(epoch.candid)),selected_query_candids:selected.map(epoch=>String(epoch.candid)),resolved_compatible_trigger_identity_found:triggerMatch,stop_reason:stopReason,full_queryable_epoch_count:plan.all_queryable.length,unselected_queryable_epoch_count:Math.max(0,plan.all_queryable.length-selected.length)});

export async function acquireSsoEvidence({plan,attemptId,fetch,signal,pause=wait}){
  const files=new Map(),midpoints=plan.planned.map(epoch=>Number(epoch.midpoint_jd)),before=suppressedStatus(attemptId,1,'status/before',plan.planned.length?'POSITIVE_ONLY_QUERY_STRATEGY':'NO_QUERYABLE_EPOCHS',midpoints.length);for(const entry of before.files)files.set(...entry);
  const selected=[],searches=[],records=[],normalizedQueries=[],attemptDocuments=[];let requestOrder=2,remaining=policy.bounds.max_candidates_total,triggerMatch=false,stopReason=plan.planned.length?'TRIGGER_QUERY_NOT_COMPLETE':'TRIGGER_NOT_QUERYABLE';
  for(let position=0;position<plan.planned.length;position++){
    signal?.throwIfAborted();const epoch=plan.planned[position],logicalPath=`epochs/${String(position+1).padStart(3,'0')}_${epoch.candid}`,request=buildSkybotRequest(epoch),result=await acquireSsoLogicalRequest({request,requestOrder,attemptId,logicalPath,requestedEpochs:midpoints,fetch,signal});requestOrder++;
    for(const entry of result.files)files.set(...entry);files.set(`${logicalPath}/request.json`,encode(result.requestArtifact));files.set(`${logicalPath}/attempts.json`,encode(result.attemptsArtifact));
    let normalized=result.normalized;if(normalized.candidates.length>remaining)normalized={schema_version:'skybot-normalized-response-v2',parse_state:'BOUND_EXCEEDED',response_completeness:'partial',row_count:0,candidates:[],query_state:'INCOMPLETE'};else remaining-=normalized.candidates.length;files.set(`${logicalPath}/normalized_candidates.json`,encode(normalized));
    const search={candid:String(epoch.candid),query_state:normalized.query_state,candidates:normalized.candidates};searches.push(search);selected.push(epoch);normalizedQueries.push(normalized);attemptDocuments.push(result.attemptsArtifact);records.push({request_order:result.attemptsArtifact.request_order,candid:String(epoch.candid),query_state:normalized.query_state,response_completeness:normalized.response_completeness,candidate_count:normalized.candidates.length,request_artifact_id:`${logicalPath}/request.json`,attempts_artifact_id:`${logicalPath}/attempts.json`,normalized_artifact_id:`${logicalPath}/normalized_candidates.json`});
    if(position===0){const probe=await matchSsoCandidates([epoch],[search],{providerStateFence:'unverified'});triggerMatch=probe.identities.some(identity=>identity.returned_epoch_count===1&&identity.compatible_epoch_count===1&&identity.conflicting_duplicate_rows===0);}
    stopReason=await ssoSelectionStopReason(plan,selected,searches,triggerMatch);if(stopReason!=='MORE_CONFIRMATION_REQUIRED')break;if(position+1<plan.planned.length){await pause(policy.bounds.minimum_request_interval_milliseconds,signal);}
  }
  const after=suppressedStatus(attemptId,requestOrder,'status/after',plan.planned.length?'POSITIVE_ONLY_QUERY_STRATEGY':'NO_QUERYABLE_EPOCHS',midpoints.length);for(const entry of after.files)files.set(...entry);
  const required=requiredSsoQuerySet(selected),requiredHash=await digest(new TextEncoder().encode(JSON.stringify(canonical(required)))),querySelection=selection(plan,selected,triggerMatch,stopReason),matcher=await matchSsoCandidates(selected,searches,{providerStateFence:'unavailable'});
  Object.assign(matcher,{attempt_id:attemptId,decision_eligibility:'scientist_tool_only',observer_code:contract.observer.code,queries:records,skipped_epochs:plan.skipped,required_query_set_sha256:requiredHash,query_selection:querySelection});files.set('matcher_report.json',encode(matcher));
  return {matcher,selected,records,normalized:normalizedQueries,attempts:attemptDocuments,logical_attempts:[before.attemptsArtifact,...attemptDocuments,after.attemptsArtifact],provider_fence:'unavailable',required_hash:requiredHash,selection:querySelection,files};
}

export async function acquireSsoLogicalRequest({request,requestOrder,attemptId,logicalPath,kind='cone',requestedEpochs=[],fetch,signal,now=()=>new Date().toISOString(),monotonic=()=>performance.now()/1000,sleep=wait}){
  const logicalRequest=kind==='status'?'status':`epoch:${request.candid}`,requestArtifact={...request,attempt_id:attemptId,request_order:requestOrder,logical_request:logicalRequest};
  const attempts=[],files=new Map(),deadline=monotonic()+policy.bounds.retry_liveness_seconds;let backoff=policy.bounds.retry_initial_backoff_milliseconds,accepted=null,acceptedAttempt=null,stopReason='RETRY_LIVENESS_EXHAUSTED';
  for(let attempt=1;attempt===1||monotonic()<deadline;attempt++){
    signal?.throwIfAborted();const started=now(),clock=monotonic();let response,errorType=null;
    try{response=await fetch(request,{signal});}catch(error){signal?.throwIfAborted();errorType=error?.name||'Error';if(!transportError(error)){attempts.push({attempt,started_at_utc:started,completed_at_utc:now(),latency_milliseconds:(monotonic()-clock)*1000,status_code:null,transport_error:errorType,media_type:null,byte_count:0,body_truncated:false,response_artifact_id:null,retryable:false});stopReason='NON_RETRYABLE_TRANSPORT_ERROR';break;}}
    if(!response){attempts.push({attempt,started_at_utc:started,completed_at_utc:now(),latency_milliseconds:(monotonic()-clock)*1000,status_code:null,transport_error:errorType,media_type:null,byte_count:0,body_truncated:false,response_artifact_id:null,retryable:true});}
    else{
      const status=Number(response.status_code),body=response.body,media=String(response.content_type??'');
      if(!Number.isInteger(status)||status<100||status>599||!(body instanceof Uint8Array)||Array.from(media).length>policy.bounds.max_string_characters){attempts.push({attempt,started_at_utc:started,completed_at_utc:now(),latency_milliseconds:(monotonic()-clock)*1000,status_code:null,transport_error:'INVALID_TRANSPORT_RESPONSE',media_type:null,byte_count:0,body_truncated:false,response_artifact_id:null,retryable:false});stopReason='INVALID_TRANSPORT_RESPONSE';break;}
      const maximum=kind==='status'?policy.bounds.max_status_response_bytes:policy.bounds.max_response_bytes,captured=body.subarray(0,maximum+1),truncated=!!response.body_truncated||body.length>maximum,path=`${logicalPath}/responses/attempt_${String(attempt).padStart(3,'0')}.bin`,retryable=retryableStatus(status);files.set(path,captured);
      attempts.push({attempt,started_at_utc:started,completed_at_utc:now(),latency_milliseconds:(monotonic()-clock)*1000,status_code:status,transport_error:null,media_type:media,byte_count:captured.length,body_truncated:truncated,response_artifact_id:path,response_sha256:await digest(captured),retryable});
      if(!retryable){accepted={status_code:status,content_type:media,body:captured,body_truncated:truncated};acceptedAttempt=attempt;stopReason='ACCEPTED_TERMINAL_RESPONSE';break;}
    }
    const remaining=deadline-monotonic();if(remaining<=0)break;await sleep(Math.min(backoff,remaining*1000),signal);backoff=Math.min(policy.bounds.retry_max_backoff_milliseconds,Math.max(policy.bounds.retry_initial_backoff_milliseconds,backoff*2));
  }
  const attemptsArtifact={schema_version:'sso-transport-attempts-v2',attempt_id:attemptId,logical_request:logicalRequest,request_order:requestOrder,retry_liveness_seconds:policy.bounds.retry_liveness_seconds,attempts,accepted_attempt:acceptedAttempt,stop_reason:stopReason};
  let normalized;
  if(kind==='status'){
    if(!accepted)normalized={schema_version:'skybot-status-normalized-v1',available:false,state:'unavailable',reason_code:'TRANSPORT_ATTEMPTS_EXHAUSTED',requested_epoch_count:requestedEpochs.length,all_requested_epochs_covered:false};
    else if(accepted.status_code!==200||accepted.body_truncated)normalized={schema_version:'skybot-status-normalized-v1',available:false,state:'unavailable',reason_code:`HTTP_${accepted.status_code}`,requested_epoch_count:requestedEpochs.length,all_requested_epochs_covered:false};
    else try{normalized=await parseSkybotStatus(accepted.body,accepted.content_type,requestedEpochs);}catch{normalized={schema_version:'skybot-status-normalized-v1',available:false,state:'unavailable',reason_code:'STATUS_PARSE_FAILED',error_type:'ValueError',requested_epoch_count:requestedEpochs.length,all_requested_epochs_covered:false};}
  }else{
    const errors=attempts.filter(item=>item.transport_error).map(item=>({attempt:item.attempt,error_type:item.transport_error})),[result,queryState]=normalizeSkybotResponse(accepted?{statusCode:accepted.status_code,contentType:accepted.content_type,raw:accepted.body,bodyTruncated:accepted.body_truncated,errors,request}:{statusCode:null,errors,request});normalized=result;normalized.query_state=queryState;
  }
  return {requestArtifact,attemptsArtifact,normalized,files};
}

// One durable scientific turn; dependency injection keeps provider selection,
// artifact verification and execution policy outside the model.
import {ModelRequestError,permanentModelRequestReason} from './web-model-error.mjs';
import { checkpoint, restore, propose, recordTool, retryTechnicalTool, recordToolApplicability, retryToolApplicability, failToolApplicability, exhaust, fail, rejectModelDecision, providerDenied, requestRejected } from './web-scientific-controller.mjs';
const mapped = phase => phase==='WAITING_TOOL'?'RUNNING':phase;
// Retry only a thrown, explicitly transient infrastructure failure. Adapter
// dispositions (including scientific UNAVAILABLE/INVALID) remain final.
const retryableToolError=error=>error instanceof Error&&(error.name==='TimeoutError'||error.name==='AbortError'||error.code==='ARTIFACT_UNAVAILABLE'||error.retryable===true);
const invalidToolError=error=>error instanceof Error&&['ARTIFACT_INTEGRITY_FAILURE','ARTIFACT_BINDING_INVALID','ARTIFACT_HASH_INVALID'].includes(error.code);
const transientModelCodes=new Set(['MODEL_RATE_LIMITED','MODEL_UPSTREAM_UNAVAILABLE']);
function modelRetryDelay(state){
 let consecutive=0;
 for(let i=state.events.length-1;i>=0;i--){const event=state.events[i];if(event.kind!=='MODEL_DECISION_REJECTED'||!transientModelCodes.has(event.code))break;consecutive++;}
 return Math.min(60,5*2**Math.min(4,Math.max(0,consecutive-1)));
}
export async function runResearchTurn({ repository, owner, clock, model, tools, authorize=async()=>true, leaseSeconds=120, nowMs=()=>Date.now(), onDiagnostic=()=>{} }) {
 const job=await repository.claim(owner,clock(),leaseSeconds);
 if(!job)return {status:'IDLE'};
 const lease={id:job.id,owner,generation:job.generation};
 let state=await restore(JSON.parse(job.snapshot));
 if(state.id!==job.id)throw new Error('JOB_SNAPSHOT_ID_MISMATCH');
 // The repository only claims eligible jobs. Once due, the delay is consumed;
 // a later transient error must explicitly set a new schedule.
 delete state.retryNotBefore;
 const original=structuredClone(state);
 const save=async (revision,next)=>{
   const ok=await repository.save(lease,revision,clock(),JSON.stringify(await checkpoint(next)),mapped(next.phase));
   return {status:ok?next.phase:'STALE',jobId:job.id};
 };
 if(!await authorize({job,lease,state,revision:job.revision}))return save(job.revision,fail(state,state.revision));
 // Finish outstanding read-only scientific tools before another inference.
 // Adapters must return hash-bound evidence and be idempotent by pending.id.
 if(state.phase==='WAITING_TOOL'){
   const pending=state.pending;
   let result;
   try{result=await tools.execute({state:structuredClone(state),pending:structuredClone(pending),lease,revision:job.revision,signal:AbortSignal.timeout((leaseSeconds-1)*1000)});}
   catch(error){
    const invalid=invalidToolError(error),retryable=!invalid&&retryableToolError(error);
    if(retryable&&(pending.technicalRetries??0)<1){
     state=retryTechnicalTool(state,state.revision,pending.id);
     state.retryNotBefore=clock()+5;
     onDiagnostic({code:'TOOL_TECHNICAL_RETRY',modelCalls:job.model_calls,checks:state.evidence.length});
     if(!await authorize({job,lease,state,revision:job.revision}))return save(job.revision,fail(original,original.revision));
     // Re-use the same pending ID and resume on the next durable turn; the
     // adapter's idempotency/receipt protects already executed work.
     return save(job.revision,state);
    }
    onDiagnostic({code:invalid?'TOOL_RESULT_INVALID':retryable?'TOOL_TECHNICAL_RETRIES_EXHAUSTED':'TOOL_EXECUTION_FAILED',modelCalls:job.model_calls,checks:state.evidence.length});
    result={status:invalid?'INVALID':'UNAVAILABLE'};
   }
   try{state=recordTool(state,state.revision,pending.id,result,{observedAt:new Date(nowMs()).toISOString()});}
   catch{
    onDiagnostic({code:'TOOL_RESULT_INVALID',modelCalls:job.model_calls,checks:state.evidence.length});
    state=recordTool(state,state.revision,pending.id,{status:'INVALID'});
   }
   if(!await authorize({job,lease,state,revision:job.revision}))return save(job.revision,fail(original,original.revision));
   return save(job.revision,state);
 }
 if(state.phase!=='RUNNING')throw new Error('JOB_SNAPSHOT_PHASE_MISMATCH');
 if(job.model_calls>=job.max_model_calls)return save(job.revision,exhaust(state,state.revision));
 // One read-only verified preflight precedes the first reservation of a fresh
 // job. Legacy jobs with attempted work or an existing paid reservation retain
 // their original planning behavior: a new bundle read must not prevent
 // resuming or finalizing against previously verified checkpointed evidence.
 const fresh=job.model_calls===0&&state.stepsUsed===0&&state.attempted.length===0&&state.evidence.length===0;
 if(fresh&&typeof tools.inspectApplicability==='function'&&!Object.hasOwn(state,'toolApplicability')){
  try{
   const applicability=await tools.inspectApplicability({state:structuredClone(state),lease,revision:job.revision,signal:AbortSignal.timeout((leaseSeconds-1)*1000)});
   state=recordToolApplicability(state,state.revision,applicability);
  }catch(error){
   const retryable=!invalidToolError(error)&&retryableToolError(error);
   if(retryable&&(state.toolApplicabilityRetries??0)<1){
    state=retryToolApplicability(state,state.revision);state.retryNotBefore=clock()+5;
    onDiagnostic({code:'TOOL_APPLICABILITY_RETRY',modelCalls:job.model_calls,checks:state.evidence.length});
   }else{
    const reason=retryable?'TOOL_APPLICABILITY_UNAVAILABLE':'TOOL_APPLICABILITY_INVALID';
    state=failToolApplicability(state,state.revision,reason);
    onDiagnostic({code:reason,modelCalls:job.model_calls,checks:state.evidence.length});
   }
  }
  if(!await authorize({job,lease,state,revision:job.revision}))return save(job.revision,fail(original,original.revision));
  return save(job.revision,state);
 }
 // CAS reservation precedes model I/O. A crash consumes the reserved call,
 // even if the caller never received a response; budget survives restarts.
 const reserved=await repository.reserveModelCall(lease,job.revision,clock());
 if(!reserved)return {status:'STALE',jobId:job.id};
 if(!await authorize({job,lease,state,revision:reserved.revision}))return save(reserved.revision,fail(state,state.revision));
 try{
   const finalizationOnly=reserved.model_calls>=reserved.max_model_calls||state.stepsUsed>=state.maxSteps;
   const decision=await model.decide({state:structuredClone(state),finalizationOnly,remainingModelCalls:reserved.max_model_calls-reserved.model_calls,lease,revision:reserved.revision,signal:AbortSignal.timeout((leaseSeconds-1)*1000)});
   if(finalizationOnly&&decision?.kind==='tool')throw new Error('MODEL_TOOL_UNAVAILABLE');
   state=propose(state,state.revision,decision);
 } catch (error) {
   // Invalid decisions and provider failures are bounded by the same budget.
   if(error instanceof Error&&error.message==="MODEL_PROVIDER_DENIED"){
    onDiagnostic({code:error.message,modelCalls:reserved.model_calls,checks:state.evidence.length,...(error instanceof ModelRequestError?error.diagnostic:{})});
    state=providerDenied(state,state.revision);
   }
   else {const permanent=permanentModelRequestReason(error);
    state=rejectModelDecision(state,state.revision,error);
    // Only record the controller's allowlisted code, never provider content.
    onDiagnostic({code:permanent??state.events.at(-1).code,modelCalls:reserved.model_calls,checks:state.evidence.length,...(error instanceof ModelRequestError?error.diagnostic:{})});
    if(permanent)state=requestRejected(state,state.revision,permanent);
    else if(reserved.model_calls>=reserved.max_model_calls)state=exhaust(state,state.revision);
    else if(transientModelCodes.has(state.events.at(-1).code))state.retryNotBefore=clock()+modelRetryDelay(state);}
 }
 if(!await authorize({job,lease,state,revision:reserved.revision})){
  return save(reserved.revision,fail(original,original.revision));
 }
 return save(reserved.revision,state);
}

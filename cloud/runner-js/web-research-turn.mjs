// One durable scientific turn; dependency injection keeps provider selection,
// artifact verification and execution policy outside the model.
import {ModelRequestError} from './web-model-error.mjs';
import { checkpoint, restore, propose, recordTool, exhaust, fail, rejectModelDecision, providerDenied, requestRejected } from './web-scientific-controller.mjs';
const mapped = phase => phase==='WAITING_TOOL'?'RUNNING':phase;
export async function runResearchTurn({ repository, owner, clock, model, tools, authorize=async()=>true, leaseSeconds=120, nowMs=()=>Date.now(), onDiagnostic=()=>{} }) {
 const job=await repository.claim(owner,clock(),leaseSeconds);
 if(!job)return {status:'IDLE'};
 const lease={id:job.id,owner,generation:job.generation};
 let state=await restore(JSON.parse(job.snapshot));
 if(state.id!==job.id)throw new Error('JOB_SNAPSHOT_ID_MISMATCH');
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
   catch{result={status:'UNAVAILABLE'};}
   try{state=recordTool(state,state.revision,pending.id,result,{observedAt:new Date(nowMs()).toISOString()});}
   catch{state=recordTool(state,state.revision,pending.id,{status:'INVALID'});}
   if(!await authorize({job,lease,state,revision:job.revision}))return save(job.revision,fail(original,original.revision));
   return save(job.revision,state);
 }
 if(state.phase!=='RUNNING')throw new Error('JOB_SNAPSHOT_PHASE_MISMATCH');
 if(job.model_calls>=job.max_model_calls)return save(job.revision,exhaust(state,state.revision));
 // CAS reservation precedes model I/O. A crash consumes the reserved call,
 // even if the caller never received a response; budget survives restarts.
 const reserved=await repository.reserveModelCall(lease,job.revision,clock());
 if(!reserved)return {status:'STALE',jobId:job.id};
 if(!await authorize({job,lease,state,revision:reserved.revision}))return save(reserved.revision,fail(state,state.revision));
 try{
   const finalizationOnly=reserved.model_calls>=reserved.max_model_calls||state.stepsUsed>=state.maxSteps;
   const decision=await model.decide({state:structuredClone(state),finalizationOnly,lease,revision:reserved.revision,signal:AbortSignal.timeout((leaseSeconds-1)*1000)});
   if(finalizationOnly&&decision?.kind==='tool')throw new Error('MODEL_TOOL_UNAVAILABLE');
   state=propose(state,state.revision,decision);
 } catch (error) {
   // Invalid decisions and provider failures are bounded by the same budget.
   if(error instanceof Error&&error.message==="MODEL_PROVIDER_DENIED"){
    onDiagnostic({code:error.message,modelCalls:reserved.model_calls,checks:state.evidence.length,...(error instanceof ModelRequestError?error.diagnostic:{})});
    state=providerDenied(state,state.revision);
   }
   else {state=rejectModelDecision(state,state.revision,error);
    // Only record the controller's allowlisted code, never provider content.
    onDiagnostic({code:state.events.at(-1).code,modelCalls:reserved.model_calls,checks:state.evidence.length,...(error instanceof ModelRequestError?error.diagnostic:{})});
    if(error instanceof Error&&error.message==='MODEL_REQUEST_REJECTED')state=requestRejected(state,state.revision);
    else if(reserved.model_calls>=reserved.max_model_calls)state=exhaust(state,state.revision);}
 }
 if(!await authorize({job,lease,state,revision:reserved.revision})){
  return save(reserved.revision,fail(original,original.revision));
 }
 return save(reserved.revision,state);
}

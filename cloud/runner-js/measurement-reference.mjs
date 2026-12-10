// Runtime-neutral scalar evidence references. Models supply only an evidence
// identifier and an RFC 6901 pointer; the value always comes from the payload.
import {sha256Hex,stableJson} from './json.mjs';

export const MEASUREMENT_REFERENCE_LIMIT=32;
export const MEASUREMENT_POINTER_LIMIT=512;
const own=(obj,prop)=>obj!==null&&typeof obj==='object'&&Object.hasOwn(obj,prop);
const scalar=value=>value===null||typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value);
const check=(ok,code)=>{if(!ok)throw Error(code);};

// RFC 6901 string representation. Missing locations differ from recorded null.
export function resolveMeasurementPointer(payload,pointer){
 check(typeof pointer==='string'&&(pointer===''||pointer.startsWith('/')),'INVALID_JSON_POINTER');
 let value=payload;
 for(const raw of pointer===''?[]:pointer.slice(1).split('/')){
  check(!/~(?![01])/u.test(raw),'INVALID_JSON_POINTER_ESCAPE');
  const field=raw.replace(/~1/g,'/').replace(/~0/g,'~');
  check(!Array.isArray(value)||/^(0|[1-9]\d*)$/u.test(field),'INVALID_JSON_POINTER_INDEX');
  check(own(value,field),'JSON_POINTER_NOT_FOUND');
  value=value[field];
 }
 check(scalar(value),'MEASUREMENT_NOT_SCALAR');
 return value;
}

export async function resolveMeasurementReference(state,{evidenceId,pointer}){
 const evidence=state.evidence.find(e=>e.id===evidenceId);
 check(evidence?.status==='COMPLETE','MEASUREMENT_EVIDENCE_NOT_COMPLETE');
 check(typeof evidence.sha256==='string'&&await sha256Hex(stableJson(evidence.data))===evidence.sha256,'MEASUREMENT_EVIDENCE_HASH_MISMATCH');
 const value=resolveMeasurementPointer(evidence.data,pointer);
 return {evidenceId,pointer,value,jsonType:value===null?'null':typeof value,evidenceSha256:evidence.sha256,sourceSha256:evidence.data?.sourceSha256??null};
}

// All-or-nothing optional references. A bad supplementary pointer must not
// turn an otherwise evidence-valid final report into a failed investigation.
// Undefined indicates that the optional projection was not successfully
// supplied; an empty array is an explicitly empty valid selection.
export function validatedMeasurementReferences(evidence,evidenceIds,references){
 if(references===undefined)return undefined;
 if(!Array.isArray(references)||references.length>MEASUREMENT_REFERENCE_LIMIT)return undefined;
 const cited=new Set(evidenceIds),available=new Map(evidence.filter(e=>e.status==='COMPLETE'&&cited.has(e.id)).map(e=>[e.id,e]));
 const seen=new Set(),validated=[];
 for(const ref of references){
  if(!ref||typeof ref!=='object'||Array.isArray(ref)||Object.keys(ref).length!==2||!own(ref,'evidenceId')||!own(ref,'pointer')||typeof ref.evidenceId!=='string'||typeof ref.pointer!=='string'||ref.pointer.length>MEASUREMENT_POINTER_LIMIT)return undefined;
  const evidenceItem=available.get(ref.evidenceId),key=JSON.stringify([ref.evidenceId,ref.pointer]);
  if(!evidenceItem||seen.has(key))return undefined;
  try{
   const value=resolveMeasurementPointer(evidenceItem.data,ref.pointer);
   // A measurement should not duplicate an entire long narrative or grow the
   // private projection without bound.
   if(typeof value==='string'&&value.length>1500)return undefined;
  }catch{return undefined;}
  seen.add(key);validated.push({evidenceId:ref.evidenceId,pointer:ref.pointer});
 }
 return validated;
}

export async function projectMeasurementReferences(state){
 const report=state.report;
 const refs=validatedMeasurementReferences(state.evidence,report?.evidenceIds??[],report?.measurementReferences);
 if(refs===undefined)return undefined;
 return Promise.all(refs.map(ref=>resolveMeasurementReference(state,ref)));
}

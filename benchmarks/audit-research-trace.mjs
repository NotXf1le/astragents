// Offline diagnostics of retained scientific traces. No calls, production
// policy changes or inferred labels. A useful check need not change eligibility.
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {restore,assessResearchEligibility} from '../cloud/runner-js/web-scientific-controller.mjs';
import {sha256Hex,stableJson} from '../cloud/runner-js/json.mjs';

const key=e=>e.test.tool+':'+e.test.purpose;
const own=(obj,prop)=>obj!==null&&typeof obj==='object'&&Object.hasOwn(obj,prop);
const scalar=value=>value===null||typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value);
const same=(a,b)=>stableJson(a)===stableJson(b);
const requireMatch=(ok,code)=>{if(!ok)throw Error(code);};

// RFC 6901 string form: escaped tokens, canonical array positions, own
// properties only. An absent field differs from a recorded null value.
export function resolveMeasurementPointer(payload,pointer){
 if(typeof pointer!=='string'||pointer!==''&&!pointer.startsWith('/'))throw Error('INVALID_JSON_POINTER');
 let value=payload;
 for(const raw of pointer===''?[]:pointer.slice(1).split('/')){
  if(/~(?![01])/u.test(raw))throw Error('INVALID_JSON_POINTER_ESCAPE');
  const field=raw.replace(/~1/g,'/').replace(/~0/g,'~');
  if(Array.isArray(value)&&!/^(0|[1-9]\d*)$/u.test(field))throw Error('INVALID_JSON_POINTER_INDEX');
  if(!own(value,field))throw Error('JSON_POINTER_NOT_FOUND');
  value=value[field];
 }
 if(!scalar(value))throw Error('MEASUREMENT_NOT_SCALAR');
 return value;
}

export async function resolveMeasurementReference(state,{evidenceId,pointer}){
 const evidence=state.evidence.find(e=>e.id===evidenceId);
 requireMatch(evidence?.status==='COMPLETE','MEASUREMENT_EVIDENCE_NOT_COMPLETE');
 requireMatch(typeof evidence.sha256==='string'&&await sha256Hex(stableJson(evidence.data))===evidence.sha256,'MEASUREMENT_EVIDENCE_HASH_MISMATCH');
 const value=resolveMeasurementPointer(evidence.data,pointer);
 return {evidenceId,pointer,value,jsonType:value===null?'null':typeof value,evidenceSha256:evidence.sha256,sourceSha256:evidence.data?.sourceSha256??null};
}

// Named projections of the existing tool schemas, rather than a language
// model or number matcher. Do not calculate derived measurements or invent a
// scalar for an absent field.
function measurementCandidates(e){
 const data=e.data,items=[];
 if(e.status!=='COMPLETE'||!data)return items;
 const add=(label,pointer,unit=null)=>{try{resolveMeasurementPointer(data,pointer);items.push({label,evidenceId:e.id,pointer,unit});}catch(error){if(!['JSON_POINTER_NOT_FOUND','MEASUREMENT_NOT_SCALAR'].includes(error.message))throw error;}};
 switch(key(e)){
  case 'photometry:epochs':{
   add('Selected photometric epochs','/count');
   const triggerJd=data.packetAssessment?.trigger?.jd;
   const matches=Number.isFinite(triggerJd)&&Array.isArray(data.epochs)?data.epochs.map((row,i)=>row.jd===triggerJd?i:-1).filter(i=>i>=0):[];
   // A duplicated timestamp alone does not uniquely identify a trigger.
   if(matches.length===1){const base='/epochs/'+matches[0];
    add('Trigger Julian date',base+'/jd','JD');add('Trigger band',base+'/band');
    add('Trigger difference magnitude',base+'/magpsf','mag');add('Trigger magnitude uncertainty',base+'/sigmapsf','mag');
    add('Trigger subtraction sign',base+'/isdiffpos');add('Trigger PSF signal-to-noise',base+'/snr_psf');
   }
   break;
  }
  case 'photometry:onset':{
   for(const [code,fields] of [
    ['DETECTION_HISTORY_SUMMARY',[['Quality-passing positive detections','quality_positive_detections'],['Negative subtraction detections','negative_subtraction_detections']]],
    ['TEMPORAL_EPISODE_MODEL_COMPARISON',[['Temporal context state','summary_state'],['Onset constraint','onset_state'],['Temporal fit state','temporal_model_state'],['Temporal fit points','temporal_model_point_count'],['Prior same-band quality detections','same_band_quality_detection_count']]],
    ['UPPER_LIMIT_HISTORY_SUMMARY',[['Recorded upper limits','upper_limits']]],
   ]){
    const index=data.history?.findIndex(item=>item.claimCode===code)??-1;
    if(index>=0)for(const [label,field] of fields)add(label,'/history/'+index+'/measurements/'+field);
   }
   break;
  }
  case 'solar_system:motion':
   add('Motion classification','/fit/classification');add('Motion reliability','/fit/reliability');add('Eligible astrometric epochs','/fit/input_summary/epoch_count');
   add('Astrometric baseline','/fit/input_summary/time_baseline_days','day');add('Motion fit reason','/fit/reason');
   break;
  case 'solar_system:known_match':
   add('Known-object result','/conclusion');add('Catalog query scope','/summary/query_scope');add('Eligible association epochs','/summary/counts/association_eligible_epochs');
   add('Planned catalog queries','/summary/counts/planned_query_epochs');add('Executed catalog queries','/summary/counts/queried_epochs');
   add('Complete catalog queries','/summary/counts/complete_queries');add('Catalog stop reason','/summary/query_selection/stop_reason');
   break;
  case 'stamps:morphology':{
   const base='/triggerStampContext';
   add('Numeric stamp context',base+'/state');add('Positive peaks',base+'/positive/count');add('Negative peaks',base+'/negative/count');
   // Null records that this descriptor returned no pair, not a scientifically
   // verified absence of subtraction artifacts.
   if(data.triggerStampContext?.centralOppositeSignPair===null)add('Central opposite-sign pair descriptor',base+'/centralOppositeSignPair');
   else{
    add('Central pair separation',base+'/centralOppositeSignPair/separationPx','px');
    add('Central pair positive relative background scale',base+'/centralOppositeSignPair/positiveScale');
    add('Central pair negative relative background scale',base+'/centralOppositeSignPair/negativeScale');
   }
   if(Array.isArray(data.triggerStampContext?.negative?.peaks)&&data.triggerStampContext.negative.peaks.length){
    const peaks=data.triggerStampContext.negative.peaks;
    const ranked=peaks.map((p,i)=>({scale:p.relativeBackgroundScale,i})).filter(p=>Number.isFinite(p.scale)).sort((a,b)=>b.scale-a.scale);
    if(ranked.length){const p=base+'/negative/peaks/'+ranked[0].i;
     add('Largest recorded negative peak relative scale',p+'/relativeBackgroundScale');
     add('Largest recorded negative peak horizontal offset',p+'/dx','px');add('Largest recorded negative peak vertical offset',p+'/dy','px');
    }
   }
   break;
  }
 }
 return items;
}

function applicability(e,previous){
 const data=e.data;
 if(e.status!=='COMPLETE')return {disposition:'NONCOMPLETE',reason:e.status,foreknowledge:'UNESTABLISHED'};
 if(key(e)==='solar_system:known_match'&&data?.summary?.counts?.planned_query_epochs===0&&data.summary.counts.queried_epochs===0&&data.summary.query_selection?.stop_reason==='TRIGGER_NOT_QUERYABLE')
  return {disposition:'NO_DISCRIMINATING_MEASUREMENT',reason:'FROZEN_CATALOG_LOOKUP_NOT_QUERYABLE',foreknowledge:'FROZEN_VERIFIED_CATALOG_SUMMARY'};
 if(key(e)==='solar_system:motion'&&data?.fit?.classification==='unresolved'&&Number.isSafeInteger(data.fit.input_summary?.epoch_count)&&data.fit.input_summary.epoch_count<=1){
  const epochs=previous.find(item=>key(item)==='photometry:epochs'&&item.status==='COMPLETE');
  const knownPriorBound=Number.isSafeInteger(epochs?.data?.count)&&epochs.data.count<=1;
  return {disposition:'NO_DISCRIMINATING_MEASUREMENT',reason:'NO_INDEPENDENT_ASTROMETRIC_BASELINE',foreknowledge:knownPriorBound?'PREVIOUS_VERIFIED_SELECTED_EPOCH_COUNT':'FROZEN_VERIFIED_MOTION_SUMMARY'};
 }
 // No additional eligibility facts does not mean the recorded check was
 // useless: morphology, history and motion may distinguish live hypotheses.
 return {disposition:'POTENTIALLY_INFORMATIVE',reason:'SCIENCE_CONTEXT_OR_DISCRIMINATION',foreknowledge:'NOT_ASSERTED'};
}

export async function auditResearchTrace({snapshot,baseline,decision}){
 const state=await restore(snapshot);
 requireMatch(state.id===baseline.caseId&&state.packetHash===baseline.packetSha256&&decision.packetSha256===baseline.packetSha256&&decision.sourceHash===baseline.sourceHash,'TRACE_CASE_BINDING_MISMATCH');
 requireMatch(state.phase==='COMPLETE'&&decision.outcome==='COMPLETE'&&state.report.action===decision.action,'TRACE_COMPLETION_MISMATCH');
 requireMatch(state.report.evidenceIds.every(id=>state.evidence.some(e=>e.id===id&&e.status==='COMPLETE')),'TRACE_CITATION_NOT_COMPLETE');
 // The exported citation index is in observed-tool order, not prose order.
 requireMatch(same(state.evidence.map(key),decision.observedTools)&&same(state.report.evidenceIds.map(id=>key(state.evidence.find(e=>e.id===id))).sort(),[...decision.citedTools].sort()),'TRACE_DECISION_TOOLS_MISMATCH');
 for(const field of ['rationale','limitation','revisitBy','flipCondition'])requireMatch(state.report[field]===decision[field],'TRACE_REPORT_MISMATCH');
 const checks=[],references=[],previous=[];
 for(const e of state.evidence){
  const ref=baseline.evidence.find(other=>key(other)===key(e));
  requireMatch(ref&&ref.status===e.status&&ref.sha256===e.sha256&&same(ref.facts??[],e.verifiedFacts??[]),'TRACE_EVIDENCE_BINDING_MISMATCH');
  if(e.status==='COMPLETE')requireMatch(await sha256Hex(stableJson(e.data))===e.sha256&&same(ref.data,e.data),'TRACE_EVIDENCE_HASH_MISMATCH');
  const before=assessResearchEligibility({...state,evidence:previous}),after=assessResearchEligibility({...state,evidence:[...previous,e]});
  const newFacts=(e.verifiedFacts??[]).filter(fact=>!previous.some(p=>p.status==='COMPLETE'&&p.verifiedFacts?.includes(fact)));
  checks.push({test:key(e),...applicability(e,previous),eligibleBefore:before.eligibleActions,eligibleAfter:after.eligibleActions,
   changedEligibility:!same(before.eligibleActions,after.eligibleActions),newFacts});
  if(state.report.evidenceIds.includes(e.id))for(const candidate of measurementCandidates(e))references.push({...candidate,...await resolveMeasurementReference(state,candidate)});
  previous.push(e);
 }
 return {caseId:baseline.caseId,outcome:decision.outcome,action:decision.action,modelCalls:decision.modelCalls,checks,
  reportMeasurementReferences:references,referenceScope:'Deterministically renderable scalar fields from actual cited evidence; current free-text report does not declare structured measurement references, so coverage or scientific interpretation is not automatically graded.'};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [directory,output]=process.argv.slice(2);
 if(!directory)throw Error('USAGE: node benchmarks/audit-research-trace.mjs PILOT_DIRECTORY [OUTPUT.json]');
 const read=async path=>JSON.parse(await readFile(join(directory,path),'utf8'));
 const decisions=await read('decisions.json'),baselines=await read('baselines.json'),cases=[];
 for(const decision of decisions.filter(d=>d.outcome==='COMPLETE')){
  const matches=baselines.filter(b=>b.sourceHash===decision.sourceHash&&b.packetSha256===decision.packetSha256);
  requireMatch(matches.length===1,'TRACE_BASELINE_NOT_UNIQUE');
  const baseline=matches[0];
  cases.push(await auditResearchTrace({snapshot:await read('snapshots/'+baseline.caseId+'.json'),baseline,decision}));
 }
 const checks=cases.flatMap(c=>c.checks);
 const report={schemaVersion:'research-trace-shadow-audit-v1',scope:'Offline, hash-bound report and applicability audit; no inference rerun, model quality score, new scientific data, or production policy change.',
  totals:{cases:cases.length,checks:checks.length,noDiscriminatingMeasurements:checks.filter(c=>c.disposition==='NO_DISCRIMINATING_MEASUREMENT').length,eligibilityChanged:checks.filter(c=>c.changedEligibility).length,deterministicScalarReferences:cases.reduce((sum,c)=>sum+c.reportMeasurementReferences.length,0)},cases};
 if(output)await writeFile(output,JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify(report.totals,null,2));
}

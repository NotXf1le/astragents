// Offline diagnostics of retained scientific traces. No calls, production
// policy changes or inferred labels. A useful check need not change eligibility.
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {restore,assessResearchEligibility} from '../cloud/runner-js/web-scientific-controller.mjs';
import {sha256Hex,stableJson} from '../cloud/runner-js/json.mjs';
import {resolveMeasurementPointer,resolveMeasurementReference} from '../cloud/runner-js/measurement-reference.mjs';
import {measurementCandidates} from '../cloud/runner-js/standard-measurements.mjs';
export {resolveMeasurementPointer,resolveMeasurementReference};

const key=e=>e.test.tool+':'+e.test.purpose;
const same=(a,b)=>stableJson(a)===stableJson(b);
const requireMatch=(ok,code)=>{if(!ok)throw Error(code);};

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

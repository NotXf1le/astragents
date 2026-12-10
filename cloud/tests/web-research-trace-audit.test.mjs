import {test} from 'node:test';
import assert from 'node:assert/strict';
import {auditResearchTrace,resolveMeasurementPointer,resolveMeasurementReference} from '../../benchmarks/audit-research-trace.mjs';
import {createResearch,propose,recordTool,checkpoint} from '../runner-js/web-scientific-controller.mjs';
import {sha256Hex,stableJson} from '../runner-js/json.mjs';

test('RFC6901 scalar references preserve source types, escaped keys, and recorded nulls',()=>{
 const data={'a/b':{'~field':['1',1,true,null]}};
 assert.equal(resolveMeasurementPointer(data,'/a~1b/~0field/0'),'1');
 assert.equal(resolveMeasurementPointer(data,'/a~1b/~0field/1'),1);
 assert.equal(resolveMeasurementPointer(data,'/a~1b/~0field/2'),true);
 assert.equal(resolveMeasurementPointer(data,'/a~1b/~0field/3'),null);
 assert.equal(resolveMeasurementPointer('exact',''),'exact');
 assert.throws(()=>resolveMeasurementPointer(data,'/a~1b/~0field/01'),/INVALID_JSON_POINTER_INDEX/);
 assert.throws(()=>resolveMeasurementPointer(data,'/a~1b/~0field/-'),/INVALID_JSON_POINTER_INDEX/);
 assert.throws(()=>resolveMeasurementPointer(data,'/a~2b'),/INVALID_JSON_POINTER_ESCAPE/);
 assert.throws(()=>resolveMeasurementPointer(data,'/a~1b/~0field/4'),/JSON_POINTER_NOT_FOUND/);
 assert.throws(()=>resolveMeasurementPointer(data,'/constructor/name'),/JSON_POINTER_NOT_FOUND/);
 assert.throws(()=>resolveMeasurementPointer(data,'/a~1b/~0field'),/MEASUREMENT_NOT_SCALAR/);
});

const packetHash='a'.repeat(64),sourceHash='b'.repeat(64);
const initial=()=>createResearch({id:'trace',objectId:'packet',packetHash,cutoff:'2026-12-01T00:00:00Z'});
async function use(state,tool,purpose,data,facts){
 const next=propose(state,state.revision,{kind:'tool',tool,purpose,question:'What was measured?',hypothesis:'Competing explanations',expectedEvidence:'Verified measurement'});
 return recordTool(next,next.revision,next.pending.id,{status:'COMPLETE',artifact:{id:'ev-'+next.stepsUsed,objectId:state.objectId,packetHash,availableAt:state.cutoff,sha256:await sha256Hex(stableJson(data)),verifiedFacts:facts,data}});
}
async function fixture({eligibleEpochs=1,queried=0}={}){
 const count=Math.max(1,eligibleEpochs),epochs=Array.from({length:count},(_,i)=>({jd:2461375.5-i,band:'r',magpsf:18.023759841918945,sigmapsf:0.08279186487197876}));
 let state=await use(initial(),'photometry','epochs',{sourceSha256:packetHash,count,epochs,packetAssessment:{trigger:{jd:2461375.5}}},['PACKET_POLICY_CHECKED','POSITIVE_SIGNAL']);
 state=await use(state,'solar_system','motion',{fit:{classification:eligibleEpochs<=1?'unresolved':'stationary_supported',reliability:eligibleEpochs<=1?'LIMITED':'VALID',input_summary:{epoch_count:eligibleEpochs,time_baseline_days:eligibleEpochs<=1?null:2}}},[]);
 state=await use(state,'solar_system','known_match',{conclusion:'INDETERMINATE',summary:{query_scope:'unavailable',counts:{planned_query_epochs:queried,queried_epochs:queried},query_selection:{stop_reason:queried===0?'TRIGGER_NOT_QUERYABLE':'TRIGGER_QUERY_NOT_COMPLETE'}}},[]);
 const report={kind:'finish',action:'WATCH',rationale:'Monitor the measurement.',limitation:'Limited baseline.',revisitBy:'2026-12-02',flipCondition:'New observation',evidenceIds:state.evidence.map(e=>e.id).reverse()};
 state=propose(state,state.revision,report);
 const testKey=e=>e.test.tool+':'+e.test.purpose;
 const baseline={caseId:state.id,sourceHash,packetSha256:packetHash,evidence:state.evidence.map(e=>({test:e.test,status:e.status,sha256:e.sha256,data:e.data,facts:e.verifiedFacts}))};
 const decision={sourceHash,packetSha256:packetHash,outcome:'COMPLETE',modelCalls:4,observedTools:state.evidence.map(testKey),citedTools:state.evidence.map(testKey),...report};
 return {snapshot:await checkpoint(state),baseline,decision};
}

test('measurement reference requires COMPLETE evidence and verifies its exact payload hash',async()=>{
 const {snapshot}=await fixture(),state=snapshot.state;
 const r=await resolveMeasurementReference(state,{evidenceId:'ev-1',pointer:'/epochs/0/magpsf'});
 assert.equal(r.value,18.023759841918945);
 assert.equal(r.jsonType,'number');
 assert.equal(r.evidenceSha256,state.evidence[0].sha256);
 await assert.rejects(resolveMeasurementReference(state,{evidenceId:'absent',pointer:'/epochs/0/magpsf'}),/MEASUREMENT_EVIDENCE_NOT_COMPLETE/);
 const altered=structuredClone(state);altered.evidence[0].data.epochs[0].magpsf=20;
 await assert.rejects(resolveMeasurementReference(altered,{evidenceId:'ev-1',pointer:'/epochs/0/magpsf'}),/MEASUREMENT_EVIDENCE_HASH_MISMATCH/);
});

test('nonqueryable catalog and inadequate motion baseline are not negative evidence',async()=>{
 const report=await auditResearchTrace(await fixture());
 assert.deepEqual(report.checks.map(check=>check.changedEligibility),[true,false,false]);
 assert.equal(report.checks[1].reason,'NO_INDEPENDENT_ASTROMETRIC_BASELINE');
 assert.equal(report.checks[1].foreknowledge,'PREVIOUS_VERIFIED_SELECTED_EPOCH_COUNT');
 assert.equal(report.checks[2].reason,'FROZEN_CATALOG_LOOKUP_NOT_QUERYABLE');
 assert.deepEqual(report.checks[2].newFacts,[]);
 assert.equal(report.reportMeasurementReferences.find(ref=>ref.label==='Astrometric baseline').value,null);
 assert.match(report.referenceScope,/not automatically graded/);
});

test('no eligibility change alone does not deem motion or catalog results unnecessary',async()=>{
 const report=await auditResearchTrace(await fixture({eligibleEpochs:3,queried:1}));
 assert.equal(report.checks[1].changedEligibility,false);
 assert.equal(report.checks[1].disposition,'POTENTIALLY_INFORMATIVE');
 assert.equal(report.checks[2].disposition,'POTENTIALLY_INFORMATIVE');
});

test('trace and baseline bindings reject a tampered decision or evidence payload',async()=>{
 const input=await fixture();
 await assert.rejects(auditResearchTrace({...input,decision:{...input.decision,rationale:'Other text'}}),/TRACE_REPORT_MISMATCH/);
 const other=structuredClone(input);other.baseline.evidence[0].data.epochs[0].magpsf=20;
 await assert.rejects(auditResearchTrace(other),/TRACE_EVIDENCE_HASH_MISMATCH/);
});

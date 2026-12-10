import {test} from 'node:test';
import assert from 'node:assert/strict';
import {projectStandardMeasurements,STANDARD_MEASUREMENT_LIMIT} from '../runner-js/standard-measurements.mjs';
import {createResearch,propose,recordTool,checkpoint,restore} from '../runner-js/web-scientific-controller.mjs';
import {projectMeasurementReferences} from '../runner-js/measurement-reference.mjs';
import {sha256Hex,stableJson} from '../runner-js/json.mjs';

const packetHash='a'.repeat(64);
const initial=()=>createResearch({id:'fixture',objectId:'object',packetHash,cutoff:'2026-12-04T08:00:00Z'});
async function collect(state,key,data){
 const [tool,purpose]=key.split(':');
 const next=propose(state,state.revision,{kind:'tool',tool,purpose,question:'What can we measure?',hypothesis:'Transient?',expectedEvidence:'Measured values'});
 return recordTool(next,next.revision,next.pending.id,data?{status:'COMPLETE',artifact:{id:'ev-'+next.stepsUsed,objectId:state.objectId,packetHash,sha256:await sha256Hex(stableJson(data)),availableAt:state.cutoff,verifiedFacts:['PACKET_POLICY_CHECKED'],data}}:{status:'UNAVAILABLE'});
}
const finish=(state,extra={})=>propose(state,state.revision,{kind:'finish',action:'WATCH',rationale:'Monitor',limitation:'Limited observations',revisitBy:'2026-12-05T08:00:00Z',flipCondition:'New data',evidenceIds:state.evidence.filter(e=>e.status==='COMPLETE').map(e=>e.id),...extra});
const packetData=fields=>({source:'PACKET_ARCHIVE',sourceSha256:packetHash,...fields});
const sample=({jd=2,magpsf=19.200013}={})=>({jd,band:'r',magpsf,sigmapsf:0.1,isdiffpos:true,snr_psf:8});
const epochs=rows=>packetData({count:rows.length,epochs:rows,packetAssessment:{trigger:{jd:2}}});
const motion=(epoch_count=3,time_baseline_days=6.0534)=>packetData({fit:{classification:epoch_count<2?'unresolved':'stationary_supported',reliability:epoch_count<2?'LIMITED':'VALID',input_summary:{epoch_count,time_baseline_days}}});
const morphology=state=>packetData({triggerStampContext:{state,positive:{count:4},negative:{count:6},centralOppositeSignPair:{separationPx:3.162,positiveScale:48.446,negativeScale:9.131}}});
const lookup=rows=>new Map(rows.map(row=>[row.label,row]));

test('standard projection is available even when the model omitted optional references',async()=>{
 let state=await collect(initial(),'stamps:morphology',morphology('AVAILABLE'));
 state=await collect(state,'photometry:epochs',epochs([sample({jd:0,magpsf:21}),sample({jd:1,magpsf:20}),sample()]));
 state=await collect(state,'solar_system:motion',motion());
 state=await collect(state,'solar_system:known_match',{source:'SSO_EVIDENCE',conclusion:'INDETERMINATE',summary:{counts:{queried_epochs:0},query_selection:{stop_reason:'TRIGGER_NOT_QUERYABLE'}}});
 const complete=await restore(await checkpoint(finish(state)));
 assert.equal(await projectMeasurementReferences(complete),undefined);
 const rows=await projectStandardMeasurements(complete),values=lookup(rows);
 assert.equal(rows[0].label,'Selected photometric epochs');assert(rows.length<=STANDARD_MEASUREMENT_LIMIT);
 assert.deepEqual([values.get('Trigger difference magnitude').value,values.get('Trigger difference magnitude').unit,values.get('Trigger difference magnitude').pointer],[19.200013,'mag','/epochs/2/magpsf']);
 assert.equal(values.get('Astrometric baseline').value,6.0534);
 assert.equal(values.get('Central pair separation').value,3.162);
 assert.equal(values.get('Known-object catalog result').value,'INDETERMINATE');
 assert.equal(values.get('Executed catalog queries').value,0);
 assert(rows.every(row=>row.value!==null&&complete.evidence.some(e=>e.id===row.evidenceId&&e.sha256===row.evidenceSha256)));
 const withRefs=finish(state,{measurementReferences:[{evidenceId:'ev-2',pointer:'/epochs/2/magpsf'}]});
 assert.deepEqual(await projectStandardMeasurements(withRefs),rows);
 assert.equal((await projectMeasurementReferences(withRefs)).length,1);
});

test('missing, ambiguous, non-applicable or type-mismatched measurements are not invented',async()=>{
 let state=await collect(initial(),'photometry:epochs',epochs([sample(),sample({magpsf:20})]));
 state=await collect(state,'solar_system:motion',motion(1,null));
 state=await collect(state,'stamps:morphology',morphology('UNAVAILABLE'));
 const values=lookup(await projectStandardMeasurements(finish(state)));
 assert.equal(values.has('Trigger difference magnitude'),false);
 assert.equal(values.get('Selected photometric epochs').value,2);
 assert.equal(values.get('Eligible astrometric epochs').value,1);
 assert.equal(values.get('Motion fit classification').value,'unresolved');
 assert.equal(values.has('Astrometric baseline'),false);
 assert.equal(values.get('Numeric stamp context').value,'UNAVAILABLE');
 assert.equal(values.has('Positive peaks (descriptive)'),false);
 const legacy=await collect(initial(),'photometry:epochs',epochs([sample({magpsf:'19.2'})]));
 assert(!lookup(await projectStandardMeasurements(finish(legacy))).has('Trigger difference magnitude'));
});

test('only completed, cited recognized sources contribute; partial reports remain unchanged',async()=>{
 let state=await collect(initial(),'photometry:epochs',epochs([sample()]));
 state=await collect(state,'solar_system:motion',motion(1,null));
 state=await collect(state,'stamps:morphology',null);
 state=await collect(state,'photometry:onset',{source:'UNRECOGNIZED',history:[{claimCode:'DETECTION_HISTORY_SUMMARY',measurements:{quality_positive_detections:999}}]});
 const complete=finish(state,{evidenceIds:['ev-1','ev-4']});
 const rows=await projectStandardMeasurements(complete);
 assert(rows.length>0);assert(rows.every(row=>row.evidenceId==='ev-1'));
 const partial=propose(state,state.revision,{kind:'insufficient',limitation:'No final action'});
 assert.deepEqual(await projectStandardMeasurements(partial),[]);
 const corrupt=structuredClone(complete);corrupt.evidence[0].data.epochs[0].magpsf=99;
 await assert.rejects(projectStandardMeasurements(corrupt),/MEASUREMENT_EVIDENCE_HASH_MISMATCH/);
});

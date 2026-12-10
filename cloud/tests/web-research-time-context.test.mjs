import {test} from 'node:test';
import assert from 'node:assert/strict';
import {researchTimeContext,julianCalendarUtc,validateProjectedResearchTimeContext} from '../runner-js/research-time-context.mjs';
import {createResearch,recordToolApplicability,recordTool,propose,checkpoint,restore,assessResearchEligibility} from '../runner-js/web-scientific-controller.mjs';
import {makeResponsesResearchModel,makeOpenRouterResearchModel} from '../runner-js/web-research-model.mjs';
import {sha256Hex,stableJson} from '../runner-js/json.mjs';

const packetHash='a'.repeat(64),cutoff='2000-01-02T00:00:00Z';
const initial=()=>createResearch({id:'job',objectId:'object',packetHash,cutoff});
const metadata=(state,version=2)=>({schemaVersion:'web-research-tool-applicability-v'+version,objectId:state.objectId,availableAt:cutoff,artifactHashes:{PACKET_ARCHIVE:state.packetHash,PACKET_MANIFEST:'b'.repeat(64),SSO_EVIDENCE:'c'.repeat(64),SSO_SUMMARY:'d'.repeat(64),PROTOCOL_MANIFEST:'e'.repeat(64)},eligibleAstrometricEpochs:1,plannedSsoQueries:0,...(version===2?{observationBoundary:{observationCutoffJd:2451545,triggerObservationJd:2451545}}:{})});
const expected={frozenEvidenceAvailabilityCutoffUtc:'2000-01-02T00:00:00.000Z',observationCutoff:{julianDate:2451545,calendarUtcFromJulianDate:'2000-01-01T12:00:00.000Z'},triggerObservation:{julianDate:2451545,calendarUtcFromJulianDate:'2000-01-01T12:00:00.000Z'},observationSource:'VERIFIED_PACKET_PREFLIGHT'};
async function collect(state,purpose='epochs',jd=2451545,sourceSha256=packetHash){
 const pending=propose(state,state.revision,{kind:'tool',tool:'photometry',purpose,question:'What was measured?',hypothesis:'Possible transient',expectedEvidence:'Verified epochs'});
 const data={source:'PACKET_ARCHIVE',sourceSha256,cutoffJd:jd,packetAssessment:{sourceSha256,trigger:{jd}}};
 return recordTool(pending,pending.revision,pending.pending.id,{status:'COMPLETE',artifact:{id:'ev-'+pending.stepsUsed,objectId:state.objectId,packetHash,sha256:await sha256Hex(stableJson(data)),availableAt:cutoff,verifiedFacts:['PACKET_POLICY_CHECKED'],data}});
}

test('verified preflight separates observation JD calendar date from frozen evidence availability date',async()=>{
 const state=initial(),updated=recordToolApplicability(state,state.revision,metadata(state));
 assert.deepEqual(researchTimeContext(await restore(await checkpoint(updated))),expected);
 assert.deepEqual(assessResearchEligibility(updated).eligibleActions,[]);
 assert.equal(updated.evidence.length,0);assert.equal(updated.stepsUsed,0);
 const tampered=metadata(state);tampered.observationBoundary.observationCutoffJd=2451547;
 assert.throws(()=>recordToolApplicability(state,state.revision,tampered),/TOOL_APPLICABILITY_INVALID/);
 assert.equal(julianCalendarUtc(2451545),'2000-01-01T12:00:00.000Z');
 assert.equal(julianCalendarUtc(NaN),null);
});

test('older checkpoints are compatible; no source means unknown, never the availability date',async()=>{
 const legacy=recordToolApplicability(initial(),0,metadata(initial(),1));
 assert.deepEqual(researchTimeContext(legacy),{frozenEvidenceAvailabilityCutoffUtc:expected.frozenEvidenceAvailabilityCutoffUtc,observationCutoff:null,triggerObservation:null,observationSource:'UNAVAILABLE'});
 const observed=await collect(legacy);
 assert.deepEqual(researchTimeContext(observed),{...expected,observationSource:'VERIFIED_PACKET_EVIDENCE'});
 const conflict=await collect(observed,'onset',2451544);
 assert.equal(researchTimeContext(conflict).observationSource,'UNAVAILABLE');
 const foreign=await collect(initial(),'epochs',2451545,'f'.repeat(64));
 assert.equal(researchTimeContext(foreign).triggerObservation,null);
});

test('server projection validation preserves exact calendar conversion and refuses false dates',()=>{
 assert.deepEqual(validateProjectedResearchTimeContext(expected,cutoff),expected);
 assert.equal(validateProjectedResearchTimeContext({...expected,triggerObservation:{...expected.triggerObservation,calendarUtcFromJulianDate:'2000-01-02T00:00:00.000Z'}},cutoff),undefined);
 assert.equal(validateProjectedResearchTimeContext(expected,'2000-01-03T00:00:00Z'),undefined);
});

test('both model adapters receive typed dates and per-evidence availability rather than the ambiguous cutoff',async()=>{
 const state=await collect(recordToolApplicability(initial(),0,metadata(initial())));
 const decision={kind:'finish',action:'WATCH',evidenceIds:['ev-1'],rationale:'Monitor the signal',limitation:'Limited evidence',revisitBy:'2000-01-03',flipCondition:'New data'};
 for(const [create,apiKey,router] of [[makeOpenRouterResearchModel,'sk-or-fixture',true],[makeResponsesResearchModel,'sk-fixture',false]]){
  const model=create({apiKey,fetcher:async(_url,request)=>{
   const body=JSON.parse(request.body),messages=router?body.messages:body.input,payload=JSON.parse(messages[1].content);
   assert.deepEqual(payload.timeContext,expected);assert.equal(Object.hasOwn(payload,'cutoff'),false);
   assert.equal(payload.evidence[0].evidenceAvailableAtUtc,expected.frozenEvidenceAvailabilityCutoffUtc);
   assert.match(messages[0].content,/Use triggerObservation for the trigger date/);
   return Response.json(router?{choices:[{finish_reason:'stop',message:{content:JSON.stringify(decision)}}]}:{status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(decision)}]}]});
  }});
  assert.deepEqual(await model.decide({state}),decision);
 }
});

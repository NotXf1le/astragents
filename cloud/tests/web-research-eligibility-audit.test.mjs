import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createResearch,propose,recordTool,recordToolApplicability,assessResearchEligibility,assessFollowUpCatalog,rejectModelDecision,checkpoint,restore} from '../runner-js/web-scientific-controller.mjs';
import {makeResponsesResearchModel,makeOpenRouterResearchModel} from '../runner-js/web-research-model.mjs';

const packetHash='a'.repeat(64);
const initial=()=>createResearch({id:'audit',objectId:'object',cutoff:'2026-12-01T00:00:00Z',packetHash,maxSteps:4});
function observe(state,key,facts=[],status='COMPLETE',data={}){
 const [tool,purpose]=key.split(':');
 const waiting=propose(state,state.revision,{kind:'tool',tool,purpose,question:'What is supported?',hypothesis:'Competing explanations',expectedEvidence:'Measurements'});
 const artifact={id:'evidence-'+waiting.stepsUsed,objectId:state.objectId,packetHash,sha256:packetHash,availableAt:state.cutoff,verifiedFacts:facts,data};
 return recordTool(waiting,waiting.revision,waiting.pending.id,status==='COMPLETE'?{status,artifact}:{status});
}
function finish(state,action,ids=state.evidence.filter(e=>e.status==='COMPLETE').map(e=>e.id)){
 return {kind:'finish',action,evidenceIds:ids,rationale:'Review the evidence',limitation:'Finite measurements',revisitBy:'2026-12-02T00:00:00Z',flipCondition:'Contradicting new evidence'};
}
function core(state=initial(),motionFacts=['MOTION_STATIONARY_RELIABLE']){
 state=observe(state,'photometry:epochs',['PACKET_POLICY_CHECKED','POSITIVE_SIGNAL']);
 state=observe(state,'stamps:morphology',['TRIGGER_TRIPLET_PRESENT']);
 return observe(state,'solar_system:motion',motionFacts);
}
function corroborated(associationFacts=['SSO_NO_ELIGIBLE_MATCH']){
 return observe(core(),'solar_system:known_match',associationFacts);
}
const unavailableCatalogFixture=(state,planned=0)=>recordToolApplicability(state,state.revision,{schemaVersion:'web-research-tool-applicability-v1',objectId:state.objectId,availableAt:state.cutoff,artifactHashes:{PACKET_ARCHIVE:state.packetHash,PACKET_MANIFEST:'b'.repeat(64),SSO_EVIDENCE:'c'.repeat(64),SSO_SUMMARY:'d'.repeat(64),PROTOCOL_MANIFEST:'e'.repeat(64)},eligibleAstrometricEpochs:3,plannedSsoQueries:planned});
const catalogData=({diagnostic='NONE',candidates=0,triggerMatch=false,conclusion='INDETERMINATE'}={})=>({source:'SSO_EVIDENCE',conclusion,summary:{schema_version:'sso-investigation-summary-v1',conclusion,diagnostic_conclusion:diagnostic,counts:{candidates_returned:candidates},query_selection:{resolved_compatible_trigger_identity_found:triggerMatch}}});
test('legacy qualified negative remains eligible and requires citation of the recorded catalog evidence',()=>{
 const state=corroborated();
 const assessment=assessResearchEligibility(state);
 assert.deepEqual(assessment.eligibleActions,['WATCH','FOLLOW_UP_CANDIDATE']);
 assert.deepEqual(assessment.followUp.missingChecks,[]);
 assert.deepEqual(assessment.followUp.missingFacts,[]);
 assert.deepEqual(assessment.followUp.catalog,{assessment:'QUALIFIED_NO_MATCH',checkStatus:'COMPLETE',addressed:true});
 for(const action of assessment.eligibleActions)assert.equal(propose(state,state.revision,finish(state,action)).report.action,action);
 const omit=state.evidence.slice(0,-1).map(e=>e.id);
 const cited=assessResearchEligibility(state,omit);
 assert.equal(cited.blockedActions.FOLLOW_UP_CANDIDATE,'FOLLOW_UP_EVIDENCE_REQUIRED');
 assert.deepEqual(cited.followUp.missingChecks,[{test:'solar_system:known_match',status:'NOT_CITED'}]);
 assert.throws(()=>propose(state,state.revision,finish(state,'FOLLOW_UP_CANDIDATE',omit)),/FOLLOW_UP_EVIDENCE_REQUIRED/);
 assert.equal(state.phase,'RUNNING');
});

test('catalog unavailability never becomes a negative and cannot replace the core scientific checks',()=>{
 let state=initial();
 assert.deepEqual(assessResearchEligibility(state).eligibleActions,[]);
 assert.equal(assessResearchEligibility(state).insufficientAllowed,false);
 state=observe(state,'photometry:epochs',['PACKET_POLICY_CHECKED','POSITIVE_SIGNAL']);
 state=observe(state,'solar_system:known_match',[],'UNAVAILABLE');
 const assessment=assessResearchEligibility(state);
 assert.deepEqual(assessment.eligibleActions,['WATCH']);
 assert.equal(assessment.knownMatchStatus,'UNAVAILABLE');
 assert.equal(assessment.followUp.catalog.assessment,'UNRESOLVED');
 assert.equal(assessment.followUp.catalog.addressed,true);
 assert(assessment.followUp.missingChecks.some(x=>x.test==='solar_system:motion'));
 assert(assessment.followUp.missingFacts.includes('MOTION_STATIONARY_RELIABLE'));
 assert.equal(assessment.insufficientAllowed,true);
 const insufficientMotion=observe(core(initial(),[]),'solar_system:known_match',[],'UNAVAILABLE');
 assert.throws(()=>propose(insufficientMotion,insufficientMotion.revision,finish(insufficientMotion,'FOLLOW_UP_CANDIDATE')),/FOLLOW_UP_SCIENTIFIC_EVIDENCE_REQUIRED/);
});

test('verified preflight or recorded unavailable catalog result permits a recommendation without claiming identity',async()=>{
 const preflight=core(unavailableCatalogFixture(initial()));
 const cases=[preflight,...['UNAVAILABLE','INDETERMINATE','OUTSIDE_COVERAGE'].map(status=>observe(core(),'solar_system:known_match',[],status))];
 for(const [i,state] of cases.entries()){
  assert.deepEqual(assessResearchEligibility(state).eligibleActions,['WATCH','FOLLOW_UP_CANDIDATE']);
  const assessment=assessFollowUpCatalog(state);assert.equal(assessment.assessment,'UNRESOLVED');assert.equal(assessment.addressed,true);
  assert.equal(assessment.checkStatus,['NOT_APPLICABLE','UNAVAILABLE','INDETERMINATE','OUTSIDE_COVERAGE'][i]);
  const proposal=finish(state,'FOLLOW_UP_CANDIDATE');delete proposal.revisitBy;
  const result=propose(state,state.revision,proposal);
  assert.equal(result.report.action,'FOLLOW_UP_CANDIDATE');
  assert.deepEqual(result.report.evidenceIds,state.evidence.filter(e=>e.status==='COMPLETE').map(e=>e.id));
  assert(!result.evidence.some(e=>e.verifiedFacts?.includes('SSO_NO_ELIGIBLE_MATCH')));
  assert.deepEqual(assessFollowUpCatalog(await restore(await checkpoint(result)),result.report.evidenceIds),assessment);
  assert.throws(()=>propose(state,state.revision,{...proposal,flipCondition:''}),/FOLLOW_UP_EVIDENCE_REQUIRED/);
 }
 assert(!preflight.attempted.includes('solar_system:known_match'));
 assert.equal(preflight.evidence.length,3);
});

test('an available but unattempted, invalid, or uncited catalog check blocks follow-up',()=>{
 for(const state of [core(),core(unavailableCatalogFixture(initial(),2)),observe(core(),'solar_system:known_match',[],'INVALID')]){
  assert.deepEqual(assessResearchEligibility(state).eligibleActions,['WATCH']);
  assert(!assessFollowUpCatalog(state).addressed);
  assert.throws(()=>propose(state,state.revision,finish(state,'FOLLOW_UP_CANDIDATE')),/FOLLOW_UP_EVIDENCE_REQUIRED/);
 }
 const state=observe(core(),'solar_system:known_match',['OTHER'],'COMPLETE',catalogData());
 const ids=state.evidence.slice(0,-1).map(e=>e.id);
 assert.equal(assessFollowUpCatalog(state,ids).checkStatus,'NOT_CITED');
 assert.throws(()=>propose(state,state.revision,finish(state,'FOLLOW_UP_CANDIDATE',ids)),/FOLLOW_UP_EVIDENCE_REQUIRED/);
});

test('only verified zero-row unresolved catalog summaries permit provisional follow-up; plausible or malformed results retain WATCH',()=>{
 for(const diagnostic of ['NONE','NO_ELIGIBLE_MATCH']){
  const state=observe(core(),'solar_system:known_match',['OTHER'],'COMPLETE',catalogData({diagnostic}));
  assert.deepEqual(assessResearchEligibility(state).eligibleActions,['WATCH','FOLLOW_UP_CANDIDATE']);
  assert.deepEqual(assessFollowUpCatalog(state),{assessment:'UNRESOLVED',checkStatus:'COMPLETE',addressed:true,reason:'UNQUALIFIED_CATALOG_RESULT'});
  assert.equal(propose(state,state.revision,finish(state,'FOLLOW_UP_CANDIDATE')).report.action,'FOLLOW_UP_CANDIDATE');
 }
 for(const data of [{},catalogData({diagnostic:'COMPATIBLE'}),catalogData({diagnostic:'AMBIGUOUS'}),catalogData({diagnostic:'CONFLICTED'}),catalogData({diagnostic:'UNKNOWN'}),catalogData({candidates:1}),catalogData({triggerMatch:true}),catalogData({conclusion:'NO_ELIGIBLE_MATCH'}),catalogData({conclusion:'COMPATIBLE'}),{...catalogData(),source:'PACKET_ARCHIVE'}]){
  const state=observe(core(),'solar_system:known_match',['OTHER'],'COMPLETE',data);
  assert.deepEqual(assessResearchEligibility(state).eligibleActions,['WATCH']);
  assert.equal(assessFollowUpCatalog(state).assessment,'UNRESOLVED');
  assert(!assessFollowUpCatalog(state).addressed);
  assert.throws(()=>propose(state,state.revision,finish(state,'FOLLOW_UP_CANDIDATE')),/FOLLOW_UP_SCIENTIFIC_EVIDENCE_REQUIRED/);
 }
});

test('a partial or single-epoch motion check and omitted core evidence cannot authorize follow-up',()=>{
 const preflight=unavailableCatalogFixture(initial());
 let state=observe(preflight,'photometry:epochs',['PACKET_POLICY_CHECKED','POSITIVE_SIGNAL','MOTION_STATIONARY_RELIABLE']);
 state=observe(state,'stamps:morphology',['TRIGGER_TRIPLET_PRESENT']);
 state=observe(state,'solar_system:motion',[],'COMPLETE',{fit:{reliability:'LIMITED',input_summary:{epoch_count:1}}});
 assert.deepEqual(assessResearchEligibility(state).eligibleActions,['WATCH']);
 assert(assessResearchEligibility(state).followUp.missingFacts.includes('MOTION_STATIONARY_RELIABLE'));
 const adequate=core(preflight),ids=adequate.evidence.slice(1).map(e=>e.id);
 assert.throws(()=>propose(adequate,adequate.revision,finish(adequate,'FOLLOW_UP_CANDIDATE',ids)),/FOLLOW_UP_EVIDENCE_REQUIRED/);
});

test('terminal precedence uses all verified evidence, and an honest PARTIAL preserves decisive evidence',()=>{
 let state=observe(initial(),'photometry:epochs',['TERMINAL_ARTIFACT','PACKET_POLICY_CHECKED']);
 state=observe(state,'solar_system:known_match',['EXPLANATORY_ASSOCIATION']);
 const assessment=assessResearchEligibility(state);
 assert.deepEqual(assessment.eligibleActions,['LIKELY_ARTIFACT']);
 assert.deepEqual(assessment.precedenceEvidenceIds,[state.evidence[0].id]);
 assert.throws(()=>propose(state,state.revision,finish(state,'KNOWN_OBJECT',[state.evidence[1].id])),/TERMINAL_ARTIFACT_PRECEDENCE_REQUIRED/);
 assert.throws(()=>propose(state,state.revision,finish(state,'LIKELY_ARTIFACT',[state.evidence[1].id])),/ARTIFACT_NOT_VERIFIED/);
 const partial=propose(state,state.revision,{kind:'insufficient',limitation:'Cannot justify a completed report'});
 assert.equal(partial.phase,'PARTIAL');
 assert.equal(partial.report.action,undefined);
 assert.deepEqual(partial.report.evidenceIds,state.evidence.map(e=>e.id));
 assert.deepEqual(partial.evidence,state.evidence);
});

test('verified association and incomplete primary packet remain distinct policy checks',()=>{
 const known=corroborated(['EXPLANATORY_ASSOCIATION']);
 assert.deepEqual(assessResearchEligibility(known).eligibleActions,['KNOWN_OBJECT']);
 assert.throws(()=>propose(known,known.revision,finish(known,'WATCH')),/EXPLANATORY_ASSOCIATION_PRECEDENCE_REQUIRED/);
 const mw=observe(initial(),'multiwavelength:xray',['OTHER'],'COMPLETE',{source:'MULTIWAVELENGTH_EVIDENCE'});
 assert.deepEqual(assessResearchEligibility(mw).eligibleActions,[]);
 assert.throws(()=>propose(mw,mw.revision,finish(mw,'WATCH')),/PACKET_POLICY_CHECK_REQUIRED/);
});

test('both model adapters receive one authoritative eligibility contract and the future-call budget',async()=>{
 const state=corroborated();
 const decision=finish(state,'WATCH');
 const inputs=[];
 for(const [create,apiKey,openRouter] of [[makeOpenRouterResearchModel,'sk-or-fixture',true],[makeResponsesResearchModel,'sk-fixture',false]]){
  const model=create({apiKey,fetcher:async(_,request)=>{
   const body=JSON.parse(request.body);
   const messages=openRouter?body.messages:body.input;
   inputs.push(JSON.parse(messages[1].content));
   assert.match(messages[0].content,/FINALIZATION ONLY/);
  assert.match(messages[0].content,/QUALIFIED_NO_MATCH/);assert.match(messages[0].content,/identity remains unknown/);assert.match(messages[0].content,/human follow-up/);
   return Response.json(openRouter?{choices:[{finish_reason:'stop',message:{content:JSON.stringify(decision)}}]}:{status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(decision)}]}]});
  }});
  assert.deepEqual(await model.decide({state,remainingModelCalls:0}),decision);
 }
 assert.deepEqual(inputs[0],inputs[1]);
 assert.deepEqual(inputs[0].eligibility,assessResearchEligibility(state));
 assert.equal(inputs[0].remainingModelCalls,0);
 assert.equal(inputs[0].remainingTestSteps,0);
 assert.equal(inputs[0].finalizationOnly,true);
 assert.deepEqual(inputs[0].availableTests,[]);
});

test('OpenRouter increases token limit only after provider-confirmed truncation',async()=>{
 const state=initial(),limits=[];
 const decision={kind:'tool',tool:'photometry',purpose:'epochs',question:'Brightness?',hypothesis:'Transient',expectedEvidence:'Epochs'};
 const model=makeOpenRouterResearchModel({apiKey:'sk-or-fixture',fetcher:async(_,request)=>{
  limits.push(JSON.parse(request.body).max_tokens);
  return Response.json({choices:[limits.length===1?{finish_reason:'length'}:{finish_reason:'stop',message:{content:JSON.stringify(decision)}}]});
 }});
 let rejection;
 await assert.rejects(model.decide({state}),e=>{rejection=e;return e.message==='MODEL_OUTPUT_TOKEN_LIMIT'});
 assert.deepEqual(await model.decide({state:rejectModelDecision(state,state.revision,rejection)}),decision);
 assert.deepEqual(limits,[2048,4096]);
});

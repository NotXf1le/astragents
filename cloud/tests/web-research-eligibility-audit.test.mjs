import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createResearch,propose,recordTool,assessResearchEligibility,rejectModelDecision} from '../runner-js/web-scientific-controller.mjs';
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
function corroborated(associationFacts=['SSO_NO_ELIGIBLE_MATCH']){
 let state=observe(initial(),'photometry:epochs',['PACKET_POLICY_CHECKED','POSITIVE_SIGNAL']);
 state=observe(state,'stamps:morphology',['TRIGGER_TRIPLET_PRESENT']);
 state=observe(state,'solar_system:motion',['MOTION_STATIONARY_RELIABLE']);
 return observe(state,'solar_system:known_match',associationFacts);
}

test('eligibility agrees with strict finish validation and permits either supported triage action',()=>{
 const state=corroborated();
 const assessment=assessResearchEligibility(state);
 assert.deepEqual(assessment.eligibleActions,['WATCH','FOLLOW_UP_CANDIDATE']);
 assert.deepEqual(assessment.followUp.missingChecks,[]);
 assert.deepEqual(assessment.followUp.missingFacts,[]);
 for(const action of assessment.eligibleActions)assert.equal(propose(state,state.revision,finish(state,action)).report.action,action);
 const omit=state.evidence.slice(0,-1).map(e=>e.id);
 const cited=assessResearchEligibility(state,omit);
 assert.equal(cited.blockedActions.FOLLOW_UP_CANDIDATE,'FOLLOW_UP_EVIDENCE_REQUIRED');
 assert.deepEqual(cited.followUp.missingChecks,[{test:'solar_system:known_match',status:'NOT_CITED'}]);
 assert.throws(()=>propose(state,state.revision,finish(state,'FOLLOW_UP_CANDIDATE',omit)),/FOLLOW_UP_EVIDENCE_REQUIRED/);
 assert.equal(state.phase,'RUNNING');
});

test('missing and scientifically inconclusive checks cannot become qualified negatives',()=>{
 let state=initial();
 assert.deepEqual(assessResearchEligibility(state).eligibleActions,[]);
 assert.equal(assessResearchEligibility(state).insufficientAllowed,false);
 state=observe(state,'photometry:epochs',['PACKET_POLICY_CHECKED','POSITIVE_SIGNAL']);
 state=observe(state,'solar_system:known_match',[],'UNAVAILABLE');
 const assessment=assessResearchEligibility(state);
 assert.deepEqual(assessment.eligibleActions,['WATCH']);
 assert.equal(assessment.knownMatchStatus,'UNAVAILABLE');
 assert(assessment.followUp.missingChecks.some(x=>x.test==='solar_system:known_match'&&x.status==='UNAVAILABLE'));
 assert(assessment.followUp.missingFacts.includes('SSO_NO_ELIGIBLE_MATCH'));
 assert.equal(assessment.insufficientAllowed,true);
 const inconclusive=corroborated(['OTHER']);
 const eligibility=assessResearchEligibility(inconclusive);
 assert.deepEqual(eligibility.followUp.missingChecks,[]);
 assert(eligibility.followUp.missingFacts.includes('SSO_NO_ELIGIBLE_MATCH'));
 assert.throws(()=>propose(inconclusive,inconclusive.revision,finish(inconclusive,'FOLLOW_UP_CANDIDATE')),/FOLLOW_UP_SCIENTIFIC_EVIDENCE_REQUIRED/);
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

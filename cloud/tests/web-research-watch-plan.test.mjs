import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createResearch,propose,recordTool,checkpoint,restore} from '../runner-js/web-scientific-controller.mjs';
import {projectWatchObservationPlan,WATCH_OBSERVATION_POLICY} from '../runner-js/watch-observation-plan.mjs';
import {makeResponsesResearchModel,makeOpenRouterResearchModel} from '../runner-js/web-research-model.mjs';
import {sha256Hex,stableJson} from '../runner-js/json.mjs';

const packetHash='a'.repeat(64),cutoff='2026-12-01T00:00:00.000Z';
async function collect(state,id,purpose,facts){
 const pending=propose(state,state.revision,{kind:'tool',tool:'photometry',purpose,question:'How does the signal behave?',hypothesis:'Transient or artifact',expectedEvidence:'Measurement'});
 const data={count:1};
 return recordTool(pending,pending.revision,pending.pending.id,{status:'COMPLETE',artifact:{id,objectId:state.objectId,packetHash,availableAt:cutoff,sha256:await sha256Hex(stableJson(data)),verifiedFacts:facts,data}});
}
async function ready(facts=['PACKET_POLICY_CHECKED','POSITIVE_SIGNAL']){
 let state=createResearch({id:'job',objectId:'object',packetHash,cutoff});
 state=await collect(state,'ev1','epochs',facts);
 return collect(state,'ev2','onset',[]);
}
const plan=()=>({observationType:'REPEAT_PHOTOMETRY_AND_ASTROMETRY',observation:'Repeat same-band imaging with reported position uncertainties.',evidenceIds:['ev1'],alternatives:[{hypothesis:'Stationary transient',expectedOutcome:'Consistent position and an evolving persistent signal.'},{hypothesis:'Moving point source',expectedOutcome:'Coherent position change beyond measured uncertainties.'}]});
const finish=(extra={})=>({kind:'finish',action:'WATCH',evidenceIds:['ev1'],rationale:'Monitor verified signal.',limitation:'Known-object association remains unresolved.',revisitBy:'2026-12-02T00:00:00Z',flipCondition:'Repeat observations distinguish motion from a stationary signal.',...extra});

test('a valid optional WATCH observation suggestion remains private, cited and bounded',async()=>{
 const state=await ready(),decision=finish({watchObservationPlan:plan()});
 const result=await restore(await checkpoint(propose(state,state.revision,decision)));
 assert.equal(result.phase,'COMPLETE');assert.equal(result.report.action,'WATCH');
 const projected=projectWatchObservationPlan(result);
 assert.deepEqual(projected,{policyVersion:WATCH_OBSERVATION_POLICY.version,maxRevisitDays:30,revisitBy:'2026-12-02T00:00:00.000Z',...plan()});
 assert.deepEqual(result.evidence,state.evidence);assert.equal(result.stepsUsed,state.stepsUsed);
 assert.deepEqual(result.events.at(-1),{kind:'COMPLETED',revision:result.revision});
 const tampered=structuredClone(result);tampered.report.watchObservationPlan.revisitBy='2026-12-03T00:00:00.000Z';
 assert.equal(projectWatchObservationPlan(tampered),undefined);
});

test('bound applies only to optional plan; retained ordinary WATCH remains compatible',async()=>{
 const state=await ready(),legacy=propose(state,state.revision,finish({revisitBy:'3026-12-02T00:00:00Z'}));
 assert.equal(legacy.report.action,'WATCH');assert.equal(projectWatchObservationPlan(legacy),undefined);
 const optional=propose(state,state.revision,finish({revisitBy:'3026-12-02T00:00:00Z',watchObservationPlan:plan()}));
 assert.equal(optional.phase,'COMPLETE');assert.equal(projectWatchObservationPlan(optional),undefined);
 assert.equal(optional.report.revisitBy,legacy.report.revisitBy);
 assert.equal(optional.events.at(-2).code,'INVALID_WATCH_OBSERVATION_PLAN');
 const boundary=propose(state,state.revision,finish({revisitBy:'2026-12-31T00:00:00.000Z',watchObservationPlan:plan()}));
 assert(projectWatchObservationPlan(boundary));
 const over=propose(state,state.revision,finish({revisitBy:'2026-12-31T00:00:00.001Z',watchObservationPlan:plan()}));
 assert.equal(projectWatchObservationPlan(over),undefined);
});

test('invalid optional guidance is omitted atomically rather than consuming another model call',async()=>{
 const state=await ready(),valid=plan();
 const invalid=[
  {...valid,evidenceIds:['ev2']},
  {...valid,evidenceIds:['ev1','ev1']},
  {...valid,observationType:'BOOK_TELESCOPE'},
  {...valid,observation:''},
  {...valid,schedule:true},
  {...valid,policyVersion:'unknown'},
  {...valid,alternatives:[valid.alternatives[0],valid.alternatives[0]]},
  {...valid,alternatives:[valid.alternatives[0],{...valid.alternatives[1],expectedOutcome:valid.alternatives[0].expectedOutcome.toUpperCase()}]},
  null,
 ];
 for(const proposal of invalid){
  const result=propose(state,state.revision,finish({watchObservationPlan:proposal}));
  assert.equal(result.phase,'COMPLETE');assert.equal(result.report.action,'WATCH');assert.equal(Object.hasOwn(result.report,'watchObservationPlan'),false);
  assert.deepEqual(result.events.at(-2),{kind:'WATCH_OBSERVATION_PLAN_OMITTED',code:'INVALID_WATCH_OBSERVATION_PLAN',revision:result.revision-1});
 }
});

test('optional observation guidance cannot bypass strict FOLLOW_UP or terminal precedence',async()=>{
 const state=await ready();
 assert.throws(()=>propose(state,state.revision,finish({action:'FOLLOW_UP_CANDIDATE',watchObservationPlan:plan()})),/FOLLOW_UP_EVIDENCE_REQUIRED/);
 const artifact=await ready(['TERMINAL_ARTIFACT']);
 assert.throws(()=>propose(artifact,artifact.revision,finish({watchObservationPlan:plan()})),/TERMINAL_ARTIFACT_PRECEDENCE_REQUIRED/);
 const result=propose(artifact,artifact.revision,finish({action:'LIKELY_ARTIFACT',watchObservationPlan:plan()}));
 assert.equal(result.phase,'COMPLETE');assert.equal(result.report.action,'LIKELY_ARTIFACT');assert.equal(projectWatchObservationPlan(result),undefined);
});

test('both providers receive the same optional experimental contract and no extra action',async()=>{
 const state=await ready(),decision=finish({watchObservationPlan:plan()});
 for(const [create,apiKey,router] of [[makeOpenRouterResearchModel,'sk-or-fixture',true],[makeResponsesResearchModel,'sk-fixture',false]]){
  const model=create({apiKey,fetcher:async(_url,request)=>{
   const body=JSON.parse(request.body),messages=router?body.messages:body.input;
   assert.match(messages[0].content,/watchObservationPlan/);assert.match(messages[0].content,/within 30 days/);assert.match(messages[0].content,/no observation or new research is scheduled/);
   return Response.json(router?{choices:[{finish_reason:'stop',message:{content:JSON.stringify(decision)}}]}:{status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(decision)}]}]});
  }});
  assert.deepEqual(await model.decide({state}),decision);
 }
});

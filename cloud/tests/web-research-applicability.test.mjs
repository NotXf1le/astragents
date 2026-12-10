import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {buildRecordedBundleFixture,FIXTURE_TRIGGER_CANDID,FIXTURE_CREATED_AT,FIXTURE_SNAPSHOT_JD} from './support/runner-fixture.mjs';
import {deriveToolApplicability,unavailableResearchTests} from '../runner-js/web-research-applicability.mjs';
import {buildVerifiedBundleTools} from '../runner-js/web-verified-bundle-tools.mjs';
import {assessResearchEligibility,checkpoint,createResearch,propose,recordTool,recordToolApplicability,restore} from '../runner-js/web-scientific-controller.mjs';
import {makeOpenRouterResearchModel,makeResponsesResearchModel} from '../runner-js/web-research-model.mjs';
import {runResearchTurn} from '../runner-js/web-research-turn.mjs';
import {parseJsonBytes,jsonBytes,sha256Hex,stableJson} from '../runner-js/json.mjs';
import {WebResearchRepository} from '../dist/db/web-research-repository.js';

const cutoff='2026-09-15T00:00:00Z';
const tool=(purpose='epochs',domain='photometry')=>({kind:'tool',tool:domain,purpose,question:'What supports the interpretation?',hypothesis:'Possible transient or artifact',expectedEvidence:'Verified measurements and limitations'});
const artifactKinds=['PACKET_ARCHIVE','PACKET_MANIFEST','SSO_EVIDENCE','SSO_SUMMARY','PROTOCOL_MANIFEST'];
const stubState=()=>createResearch({id:'job',objectId:'object',packetHash:'a'.repeat(64),cutoff});
function stubVerified(state,epochCount=1,planned=0){
 const artifacts=artifactKinds.map((kind,i)=>({kind,sha256:String.fromCharCode(97+i).repeat(64)}));
 return {packet_id:state.objectId,created_at_utc:'2026-09-14T00:00:00Z',artifacts,
  deterministic_verification:{status:'PASS',packet_id:state.objectId,computed:{motion_fit:{input_summary:{epoch_count:epochCount},input_epochs:Array.from({length:epochCount},(_,i)=>'epoch-'+i),reason:epochCount<2?'fewer_than_two_astrometric_epochs':'motion_model_inconclusive',classification:'unresolved',parameters:{reference_jd:epochCount<2?null:1,speed_arcsec_per_day:epochCount<2?null:.2}}}},
  sso_verification:{status:'PASS',base_packet_id:state.objectId,artifact_sha256:artifacts[2].sha256,conclusion:'INDETERMINATE',summary:{counts:{planned_query_epochs:planned,queried_epochs:planned,complete_queries:0},query_scope:'unavailable',query_selection:{stop_reason:planned?'TRIGGER_QUERY_NOT_COMPLETE':'TRIGGER_NOT_QUERYABLE'}}}};
}
const withApp=(state,epochs,planned)=>recordToolApplicability(state,state.revision,deriveToolApplicability(state,stubVerified(state,epochs,planned)));
const excluded=state=>unavailableResearchTests(state).map(t=>t.purpose);

test('zero/one astrometric epochs exclude motion; two remain actionable; zero query plan excludes only known_match',()=>{
 for(const count of [0,1,2,3])for(const planned of [0,1]){
  const before=stubState(),state=withApp(before,count,planned);
  assert.deepEqual(excluded(state),[...(count<2?['motion']:[]),...(planned===0?['known_match']:[])]);
  assert.equal(state.stepsUsed,0);assert.equal(state.attempted.length,0);assert.equal(state.evidence.length,0);
  assert.deepEqual(assessResearchEligibility(state).eligibleActions,[]);
  assert.equal(assessResearchEligibility(state).knownMatchStatus,planned===0?'NOT_APPLICABLE':'UNATTEMPTED');
  if(count<2)assert.throws(()=>propose(state,state.revision,tool('motion','solar_system')),/MODEL_TOOL_UNAVAILABLE/);
  else assert.equal(propose(state,state.revision,tool('motion','solar_system')).phase,'WAITING_TOOL');
  if(planned===0)assert.throws(()=>propose(state,state.revision,tool('known_match','solar_system')),/MODEL_TOOL_UNAVAILABLE/);
  else assert.equal(propose(state,state.revision,tool('known_match','solar_system')).phase,'WAITING_TOOL');
  assert.equal(propose(state,state.revision,tool()).phase,'WAITING_TOOL');
 }
});

test('preflight cannot supply follow-up facts, cite a non-observation, or widen strict eligibility',async()=>{
 let state=withApp(stubState(),3,2);
 state=propose(state,state.revision,tool());const data={count:1};state=recordTool(state,state.revision,state.pending.id,{status:'COMPLETE',artifact:{id:'ev1',sha256:await sha256Hex(stableJson(data)),objectId:state.objectId,packetHash:state.packetHash,availableAt:cutoff,verifiedFacts:['PACKET_POLICY_CHECKED','POSITIVE_SIGNAL'],data}});
 assert.throws(()=>propose(state,state.revision,{kind:'finish',action:'FOLLOW_UP_CANDIDATE',evidenceIds:['ev1'],rationale:'Candidate',limitation:'Missing evidence',flipCondition:'New observation'}),/FOLLOW_UP_EVIDENCE_REQUIRED/);
 assert.throws(()=>propose(state,state.revision,{kind:'finish',action:'KNOWN_OBJECT',evidenceIds:['ev1'],rationale:'Candidate',limitation:'No association'}),/ASSOCIATION_NOT_VERIFIED/);
 assert.throws(()=>propose(state,state.revision,{kind:'finish',action:'WATCH',evidenceIds:['applicability'],rationale:'Candidate',limitation:'No association',flipCondition:'New observation',revisitBy:'2026-09-16T00:00:00Z'}),/UNVERIFIED_EVIDENCE/);
 const snapshot=await checkpoint(state);snapshot.state.toolApplicability.eligibleAstrometricEpochs=1;
 await assert.rejects(restore(snapshot),/CHECKPOINT_CORRUPT/);
});

test('inconsistent, foreign and future verifier metadata fail closed instead of suppressing a tool',()=>{
 const state=stubState();
 for(const modify of [
  v=>{v.deterministic_verification.status='FAIL'},v=>{v.packet_id='foreign'},v=>{v.created_at_utc='2027-01-01T00:00:00Z'},
  v=>{v.artifacts[0].sha256='b'.repeat(64)},v=>{v.sso_verification.artifact_sha256='f'.repeat(64)},
  v=>{v.deterministic_verification.computed.motion_fit.input_epochs=[]},v=>{v.deterministic_verification.computed.motion_fit.classification='stationary_supported'},
  v=>{v.sso_verification.summary.query_selection.stop_reason='TRIGGER_QUERY_NOT_COMPLETE'},v=>{v.sso_verification.summary.counts.complete_queries=1}
 ]){const verified=stubVerified(state);modify(verified);assert.throws(()=>deriveToolApplicability(state,verified),/TOOL_APPLICABILITY_INVALID/);}
});

test('both provider adapters expose exact limitations and reject requests for structurally inapplicable tools',async()=>{
 for(const provider of ['OPENAI','OPENROUTER']){
  const fetcher=async(_url,request)=>{
   const body=JSON.parse(request.body),payload=JSON.parse(provider==='OPENAI'?body.input[1].content:body.messages[1].content);
   assert.deepEqual(payload.unavailableTests.map(t=>t.purpose),['motion','known_match']);
   assert(!payload.availableTests.some(t=>t.tool==='solar_system'));assert.equal(payload.eligibility.knownMatchStatus,'NOT_APPLICABLE');
   assert(payload.eligibility.followUp.missingChecks.some(x=>x.test==='solar_system:motion'&&x.status==='NOT_APPLICABLE'));
   assert.equal(payload.evidence.length,0);assert(!JSON.stringify(payload).includes('artifactHashes'));
   const decision=tool('motion','solar_system');return Response.json(provider==='OPENAI'?{status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(decision)}]}]}:{choices:[{finish_reason:'stop',message:{content:JSON.stringify(decision)}}]});
  };
  const model=provider==='OPENAI'?makeResponsesResearchModel({apiKey:'fixture',fetcher}):makeOpenRouterResearchModel({apiKey:'sk-or-fixture',fetcher});
  await assert.rejects(model.decide({state:withApp(stubState(),1,0)}),/MODEL_TOOL_UNAVAILABLE/);
 }
});

async function actualFixture(){
 const fixture=await buildRecordedBundleFixture(),items=[];
 for(const [kind,bytes] of fixture.artifacts)items.push({kind,sha256:await sha256Hex(bytes),byte_length:bytes.length,media_type:['PACKET_ARCHIVE','SSO_EVIDENCE'].includes(kind)?'application/zip':kind==='PACKET_MANIFEST'?'text/plain':'application/json'});
 const bundle={schema_version:'cloud-scientific-bundle-v2',object_round_id:'11111111-1111-4111-8111-111111111111',packet_id:fixture.packetResult.packetId,packet_content_sha256:fixture.packetResult.contentSha256,protocol_version:'cloud-analysis-protocol-v3',trigger_candid:FIXTURE_TRIGGER_CANDID,created_at_utc:FIXTURE_CREATED_AT,artifacts:items};
 const state=createResearch({id:'job',objectId:bundle.packet_id,packetHash:items.find(a=>a.kind==='PACKET_ARCHIVE').sha256,cutoff});
 return {bundle,artifacts:fixture.artifacts,state};
}

test('real immutable bundle preflight retains limited two-epoch motion and rejects forged scientific summary',async()=>{
 let {bundle,artifacts,state}=await actualFixture();
 const tools=await buildVerifiedBundleTools(async()=>({bundle,artifacts}));
 const applicability=await tools.inspectApplicability({state});assert.equal(applicability.eligibleAstrometricEpochs,2);assert.equal(applicability.plannedSsoQueries,0);
 assert.equal(applicability.schemaVersion,'web-research-tool-applicability-v2');
 assert.deepEqual(applicability.observationBoundary,{observationCutoffJd:FIXTURE_SNAPSHOT_JD,triggerObservationJd:FIXTURE_SNAPSHOT_JD});
 assert.deepEqual(excluded(recordToolApplicability(state,state.revision,applicability)),['known_match']);
 // Rehashing a forged summary is insufficient: verifier recomputes the packet.
 artifacts=new Map(artifacts);const altered=parseJsonBytes(artifacts.get('SSO_SUMMARY'),'summary');
 altered.deterministic_verification.computed.motion_fit.input_summary.epoch_count=1;
 const bytes=jsonBytes(altered);artifacts.set('SSO_SUMMARY',bytes);
 const summaryHash=await sha256Hex(bytes);bundle={...bundle,artifacts:bundle.artifacts.map(a=>a.kind==='SSO_SUMMARY'?{...a,sha256:summaryHash,byte_length:bytes.length}:a)};
 await assert.rejects(tools.inspectApplicability({state}),/DETERMINISTIC_REPLAY_MISMATCH/);
});

function adapter(db){return {prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)??null},async run(){return {success:true,meta:{changes:db.prepare(sql).run(...args).changes}}}}}}}}}
async function durableFixture(t,state=stubState(),modelCalls=0){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u');");
 db.exec(readFileSync(new URL('../migrations/0019_web_research.sql',import.meta.url),'utf8'));
 db.prepare("INSERT INTO web_research_jobs(id,user_id,request_key,phase,snapshot,model_calls,max_model_calls,created_at,updated_at) VALUES('job','u','request','QUEUED',?,?,12,0,0)").run(JSON.stringify(await checkpoint(state)),modelCalls);
 const row=()=>db.prepare("SELECT * FROM web_research_jobs WHERE id='job'").get();let now=1;
 return {repository:new WebResearchRepository(adapter(db)),row,clock:()=>now++,advance:seconds=>{now+=seconds;},current:async()=>restore(JSON.parse(row().snapshot))};
}

test('durable real-bundle preflight is stored once, before reservations, survives a new worker and preserves strict science',async t=>{
 const real=await actualFixture(),{repository,row,clock,current}=await durableFixture(t,real.state);let reads=0,calls=0,inspections=0;
 const packetTools=await buildVerifiedBundleTools(async()=>{reads++;return {bundle:real.bundle,artifacts:real.artifacts}});
 const tools={inspectApplicability:async args=>{inspections++;return packetTools.inspectApplicability(args)},execute:args=>packetTools.execute(args)};
 const model={async decide({state,remainingModelCalls}){
  calls++;assert.deepEqual(excluded(state),['known_match']);assert.equal(remainingModelCalls,12-calls);
  return calls===1?tool():{kind:'finish',action:'LIKELY_ARTIFACT',evidenceIds:[state.evidence[0].id],rationale:'Verified central defect',limitation:'Limited observations'};
 }};
 const args={repository,owner:'first',clock,tools,model};
 assert.equal((await runResearchTurn(args)).status,'RUNNING');assert.equal(row().model_calls,0);assert.equal(calls,0);assert.equal(reads,1);assert.equal(row().lease_owner,null);
 const preflight=await current();assert.equal(preflight.stepsUsed,0);assert.deepEqual(excluded(preflight),['known_match']);assert.equal(preflight.events.at(-1).kind,'TOOL_APPLICABILITY_VERIFIED');
 assert.equal((await runResearchTurn({...args,owner:'second'})).status,'WAITING_TOOL');assert.equal((await runResearchTurn(args)).status,'RUNNING');assert.equal((await runResearchTurn(args)).status,'COMPLETE');
 const ended=await current();assert.equal(row().model_calls,2);assert.equal(calls,2);assert.equal(reads,2);assert.equal(inspections,1);assert.equal(ended.stepsUsed,1);assert.equal(ended.report.action,'LIKELY_ARTIFACT');
});

test('permanent and bounded transient preflight failures consume no model reservation',async t=>{
 for(const transient of [false,true]){
  const {repository,row,clock,advance,current}=await durableFixture(t);let inspections=0;const codes=[];
  const args={repository,owner:'worker',clock,model:{async decide(){assert.fail('Failed preflight must not call model')}},tools:{async inspectApplicability(){inspections++;throw transient?Object.assign(new Error('private storage text'),{code:'ARTIFACT_UNAVAILABLE'}):new Error('private verifier text')}},onDiagnostic:event=>codes.push(event.code)};
  if(transient){assert.equal((await runResearchTurn(args)).status,'RUNNING');assert.equal((await current()).toolApplicabilityRetries,1);assert.equal((await runResearchTurn(args)).status,'IDLE');advance(5);}
  assert.equal((await runResearchTurn(args)).status,'FAILED');assert.equal(row().model_calls,0);assert.equal(inspections,transient?2:1);
  const state=await current(),reason=transient?'TOOL_APPLICABILITY_UNAVAILABLE':'TOOL_APPLICABILITY_INVALID';assert.equal(state.report.reason,reason);assert.equal(state.evidence.length,0);assert(!JSON.stringify(state).includes('private'));assert.equal(codes.at(-1),reason);
 }
});

test('cancellation or lost authorization during preflight cannot commit metadata or call the model',async t=>{
 for(const cancel of [true,false]){
  const {repository,row,clock,current}=await durableFixture(t);let authorized=true;
  const args={repository,owner:'worker',clock,authorize:async()=>authorized,model:{async decide(){assert.fail('Cancelled preflight must not call model')}},tools:{async inspectApplicability({state}){
   if(cancel)await repository.cancel('u','job',clock());else authorized=false;return deriveToolApplicability(state,stubVerified(state));
  }}};
  assert.equal((await runResearchTurn(args)).status,cancel?'STALE':'FAILED');assert.equal(row().model_calls,0);assert.equal(row().phase,cancel?'CANCELLED':'FAILED');assert.equal((await current()).toolApplicability,undefined);
 }
});

test('an in-flight legacy investigation can finalize existing verified evidence without a new bundle read',async t=>{
 let legacy=stubState();
 legacy=propose(legacy,legacy.revision,tool());
 const data={count:1};
 legacy=recordTool(legacy,legacy.revision,legacy.pending.id,{status:'COMPLETE',artifact:{id:'existing-evidence',sha256:await sha256Hex(stableJson(data)),objectId:legacy.objectId,packetHash:legacy.packetHash,availableAt:cutoff,verifiedFacts:['PACKET_POLICY_CHECKED','POSITIVE_SIGNAL'],data}});
 const {repository,row,clock,current}=await durableFixture(t,legacy,11);
 let reads=0,calls=0;
 const inaccessible=async()=>{reads++;throw Object.assign(new Error('Storage temporarily unavailable'),{code:'ARTIFACT_UNAVAILABLE'});};
 const result=await runResearchTurn({repository,owner:'replacement',clock,tools:{inspectApplicability:inaccessible,execute:inaccessible},model:{async decide({state,remainingModelCalls,finalizationOnly}){
  calls++;assert.equal(remainingModelCalls,0);assert.equal(finalizationOnly,true);assert.equal(state.toolApplicability,undefined);
  assert.deepEqual(state.evidence,legacy.evidence);
  return {kind:'finish',action:'WATCH',evidenceIds:['existing-evidence'],rationale:'Monitor verified positive signal',limitation:'Limited observations',revisitBy:'2026-09-16T00:00:00Z',flipCondition:'New observation'};
 }}});
 assert.equal(result.status,'COMPLETE');assert.equal(reads,0);assert.equal(calls,1);assert.equal(row().model_calls,12);
 const state=await current();assert.equal(state.report.action,'WATCH');assert.equal(state.toolApplicability,undefined);assert.deepEqual(state.evidence,legacy.evidence);
});

test('a legacy paid reservation without completed evidence also retains original planning behavior',async t=>{
 const {repository,row,clock,current}=await durableFixture(t,stubState(),1);
 let calls=0;
 const result=await runResearchTurn({repository,owner:'replacement',clock,tools:{async inspectApplicability(){assert.fail('Legacy reservation must not trigger new preflight')}},model:{async decide({remainingModelCalls}){
  calls++;assert.equal(remainingModelCalls,10);return tool();
 }}});
 assert.equal(result.status,'WAITING_TOOL');assert.equal(calls,1);assert.equal(row().model_calls,2);assert.equal((await current()).toolApplicability,undefined);
});

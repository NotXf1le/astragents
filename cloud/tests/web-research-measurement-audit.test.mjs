import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SqliteD1Database} from './support/sqlite-d1.mjs';
import {readFileSync} from 'node:fs';
import {Router} from '../dist/http/router.js';
import {registerWebResearchRoutes} from '../dist/http/web-research-api.js';
import {publicWebPublication} from '../dist/services/web-publications.js';
import {checkpoint,createResearch,propose,recordTool,restore} from '../runner-js/web-scientific-controller.mjs';
import {projectMeasurementReferences,MEASUREMENT_REFERENCE_LIMIT} from '../runner-js/measurement-reference.mjs';
import {makeResponsesResearchModel,makeOpenRouterResearchModel} from '../runner-js/web-research-model.mjs';
import {sha256Hex,stableJson} from '../runner-js/json.mjs';

const packetHash='a'.repeat(64);
const data={source:'PACKET_ARCHIVE',sourceSha256:packetHash,cutoffJd:2461378.5,count:1,packetAssessment:{sourceSha256:packetHash,trigger:{jd:2461378.4}},epochs:[{jd:2461378.4,band:'g',magpsf:19.200013,sigmapsf:0.1,isdiffpos:true}],nested:{value:'19.2',missing:null,'a/b':'exact source value'}};
const initial=()=>createResearch({id:'fixture',objectId:'packet',packetHash,cutoff:'2026-12-04T08:00:00Z'});
async function collect(state,id='evidence1',purpose='epochs'){
 const next=propose(state,state.revision,{kind:'tool',tool:'photometry',purpose,question:'What was measured?',hypothesis:'Transient',expectedEvidence:'Verified measurement'});
 return recordTool(next,next.revision,next.pending.id,{status:'COMPLETE',artifact:{id,sha256:await sha256Hex(stableJson(data)),objectId:state.objectId,packetHash:state.packetHash,availableAt:state.cutoff,verifiedFacts:['PACKET_POLICY_CHECKED'],data}});
}
const ref=pointer=>({evidenceId:'evidence1',pointer});
const finish=extra=>({kind:'finish',action:'WATCH',rationale:'Monitor the observed signal.',limitation:'Limited evidence',revisitBy:'2026-12-05T08:00:00Z',flipCondition:'New data',evidenceIds:['evidence1'],...extra});

test('current and old reports retain the same action; scalar references are exact, hash-bound projections',async()=>{
 const state=await collect(initial()),refs=[ref('/epochs/0/magpsf'),ref('/nested/value'),ref('/nested/missing'),ref('/epochs/0/isdiffpos'),ref('/nested/a~1b')];
 const old=propose(state,state.revision,finish({}));
 assert.equal(old.phase,'COMPLETE');assert.equal(await projectMeasurementReferences(old),undefined);
 const revised=propose(state,state.revision,finish({measurementReferences:refs}));
 assert.equal(revised.report.action,old.report.action);assert.deepEqual(revised.report.measurementReferences,refs);assert.deepEqual(revised.events,old.events);
 const resolved=await projectMeasurementReferences(await restore(await checkpoint(revised)));
 assert.deepEqual(resolved.map(r=>[r.value,r.jsonType]),[[19.200013,'number'],['19.2','string'],[null,'null'],[true,'boolean'],['exact source value','string']]);
 assert(resolved.every(r=>r.evidenceSha256===state.evidence[0].sha256&&r.sourceSha256===packetHash));
 const altered=structuredClone(revised);altered.evidence[0].data.epochs[0].magpsf=1;
 await assert.rejects(projectMeasurementReferences(altered),/MEASUREMENT_EVIDENCE_HASH_MISMATCH/);
});

test('invalid optional references are omitted atomically without rejecting the scientific finish',async()=>{
 let state=await collect(initial());state=await collect(state,'not-cited','onset');
 for(const refs of [
  [ref('/epochs/0/magpsf'),ref('/absent')],
  [ref('/epochs')],
  [ref('/epochs/01/magpsf')],
  [ref('/nested/a~2b')],
  [{evidenceId:'not-cited',pointer:'/epochs/0/magpsf'}],
  [{...ref('/epochs/0/magpsf'),value:999}],
  [ref('/epochs/0/magpsf'),ref('/epochs/0/magpsf')],
  Array.from({length:MEASUREMENT_REFERENCE_LIMIT+1},()=>ref('/nested/value')),
  null,
 ]){
  const result=propose(state,state.revision,finish({measurementReferences:refs}));
  assert.equal(result.phase,'COMPLETE');assert.equal(result.report.action,'WATCH');assert.equal(Object.hasOwn(result.report,'measurementReferences'),false);
  assert.deepEqual(result.events.at(-2),{kind:'MEASUREMENT_REFERENCES_OMITTED',code:'INVALID_MEASUREMENT_REFERENCES',revision:result.revision-1});
  assert.equal(await projectMeasurementReferences(result),undefined);
 }
});

test('both model adapters accept optional pointers while the controller retains old scientific validation',async()=>{
 const state=await collect(initial()),decision=finish({measurementReferences:[ref('/epochs/0/magpsf')]});
 for(const [create,apiKey,router] of [[makeOpenRouterResearchModel,'sk-or-fixture',true],[makeResponsesResearchModel,'sk-fixture',false]]){
  const model=create({apiKey,fetcher:async(_url,request)=>{
   const body=JSON.parse(request.body),messages=router?body.messages:body.input;
   assert.match(messages[0].content,/measurementReferences/);assert.match(messages[0].content,/never supply a value/);
   return Response.json(router?{choices:[{finish_reason:'stop',message:{content:JSON.stringify(decision)}}]}:{status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(decision)}]}]});
  }});
  assert.deepEqual(await model.decide({state}),decision);
 }
 assert.throws(()=>propose(state,state.revision,{...decision,action:'KNOWN_OBJECT'}),/ASSOCIATION_NOT_VERIFIED/);
});

test('only the authenticated private report receives resolved values; public projection stays unchanged',async()=>{
 const db=new SqliteD1Database();
 try{
  for(const f of ['0001_identity_and_node_sessions.sql','0002_scientific_workflow_foundation.sql','0019_web_research.sql','0020_web_research_admission.sql'])db.database.exec(readFileSync(new URL('../migrations/'+f,import.meta.url),'utf8'));
  if(!db.database.prepare("SELECT name FROM pragma_table_info('submissions') WHERE name='validation_state'").get())db.database.exec("ALTER TABLE submissions ADD COLUMN validation_state TEXT");
  db.database.exec("CREATE TABLE object_round_order(object_round_id TEXT PRIMARY KEY,round_sequence INTEGER)");
  db.database.exec(readFileSync(new URL('../migrations/0021_web_research_staging.sql',import.meta.url),'utf8'));
  for(const u of ['u1','u2'])db.database.prepare("INSERT INTO users(id,status,username,username_normalized,created_at,updated_at) VALUES(?,'ACTIVE',?,?,0,0)").run(u,u,u);
  db.database.prepare("INSERT INTO artifacts VALUES(?, 'storage','PACKET_ARCHIVE','application/zip',42,0)").run(packetHash);
  db.database.prepare("INSERT INTO source_receipts(id,source,survey,source_object_id,trigger_candid,trigger_jd,live_filter_version,live_filter_sha256,protocol_version,receipt_artifact_sha256,snapshot_artifact_sha256,fetched_at,created_at) VALUES('receipt','BABAMUL','ZTF','ZTF26abc','1',1,'v','h','cloud-analysis-protocol-v3',?,?,0,0)").run(packetHash,packetHash);
  db.database.exec("INSERT INTO object_rounds(id,source_receipt_id,source,survey,source_object_id,protocol_version,state,created_at) VALUES('r','receipt','BABAMUL','ZTF','ZTF26abc','cloud-analysis-protocol-v3','ACTIVE',0); INSERT INTO object_round_order VALUES('r',1)");
  db.database.prepare("INSERT INTO scientific_bundles(object_round_id,packet_id,packet_content_sha256,packet_archive_sha256,packet_manifest_sha256,sso_evidence_sha256,sso_summary_sha256,protocol_manifest_sha256,state,created_at) VALUES('r','agpkt_1234567890abcdef','content',?,?,?,?,?,'READY',0)").run(...Array(5).fill(packetHash));
  const router=new Router(),env={ENVIRONMENT:'test',WEB_RESEARCH_STAGING_ENABLED:'true',ASSIGNMENT_ISSUANCE_ENABLED:'false',CURRENT_ANALYSIS_PROTOCOL_VERSION:'cloud-analysis-protocol-v3',DB:db};
  let user='u1';
  registerWebResearchRoutes(router,{async principal(){return {user:{id:user}}},async mutation(){},async legal(){},async rateLimit(){}});
  const base='/api/v1/me/web-research';
  const now=Date.parse('2026-12-04T08:00:00Z')/1000;
  const request=async(method,path,body)=>{const match=router.match(method,path);const req=new Request('https://stage.test'+path,{method,...(body?{body:JSON.stringify(body),headers:{'content-type':'application/json'}}:{})});return match.handler({request:req,env,params:match.params,now});};
  const admitted=await (await request('POST',base,{requestKey:'request_measurement_audit',funding:'PLATFORM'})).json();
  const id=admitted.job.id,row=db.database.prepare("SELECT snapshot FROM web_research_jobs WHERE id=?").get(id);
  const state=await collect(await restore(JSON.parse(row.snapshot)));
  const optionalPlan={observationType:'REPEAT_PHOTOMETRY',observation:'Obtain an independent calibrated same-band measurement.',evidenceIds:['evidence1'],alternatives:[{hypothesis:'Coherent signal',expectedOutcome:'Repeat photometry corroborates the change.'},{hypothesis:'Image subtraction residual',expectedOutcome:'Independent imaging does not reproduce the residual.'}]};
  const old=propose(state,state.revision,finish({})),revised=propose(state,state.revision,finish({measurementReferences:[ref('/nested/value')],watchObservationPlan:optionalPlan}));
  const save=async s=>db.database.prepare("UPDATE web_research_jobs SET phase='COMPLETE',snapshot=? WHERE id=?").run(JSON.stringify(await checkpoint(s)),id);
  await save(old);
  const plain=await (await request('GET',base+'/'+id)).json();assert.equal(Object.hasOwn(plain.report,'measurements'),false);
  assert.equal(Object.hasOwn(plain.report,'watchObservationPlan'),false);
  assert.equal(plain.timeContext.frozenEvidenceAvailabilityCutoffUtc,'2026-12-04T08:00:00.000Z');
  assert.equal(plain.timeContext.observationCutoff.julianDate,2461378.5);
  assert.equal(plain.timeContext.triggerObservation.julianDate,2461378.4);
  assert.equal(plain.timeContext.observationSource,'VERIFIED_PACKET_EVIDENCE');
  assert.equal(plain.report.standardMeasurements.find(m=>m.label==='Trigger difference magnitude').value,19.200013);
  await save(revised);
  const detail=await (await request('GET',base+'/'+id)).json();
  assert.deepEqual(detail.report.measurements,[{evidenceId:'evidence1',pointer:'/nested/value',value:'19.2',jsonType:'string',evidenceSha256:state.evidence[0].sha256,sourceSha256:packetHash}]);
  assert.deepEqual(detail.report.standardMeasurements,plain.report.standardMeasurements);
  assert.deepEqual(detail.timeContext,plain.timeContext);
  assert.deepEqual(detail.report.watchObservationPlan,{policyVersion:'watch-observation-plan-v1',maxRevisitDays:30,revisitBy:'2026-12-05T08:00:00.000Z',...optionalPlan});
  user='u2';await assert.rejects(request('GET',base+'/'+id),e=>e.status===404);
  const projectionRow={id,phase:'COMPLETE',packet_id:state.objectId,packet_hash:packetHash,source_object_id:'ZTF26abc',user_id:'u1',username:'owner',palette_json:'["#000000","#ffffff","#abcdef"]',updated_at:now};
  const previous=await publicWebPublication(db,{...projectionRow,snapshot:JSON.stringify(await checkpoint(old))});
  const current=await publicWebPublication(db,{...projectionRow,snapshot:JSON.stringify(await checkpoint(revised))});
  assert(previous);assert.deepEqual(current,previous);assert(!JSON.stringify(current).includes('measurement'));assert(!JSON.stringify(current).includes('watchObservationPlan'));
 }finally{db.close();}
});

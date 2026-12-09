import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createResearch,checkpoint,restore} from '../runner-js/web-scientific-controller.mjs';
import {runResearchTurn} from '../runner-js/web-research-turn.mjs';
import {sha256Hex,stableJson} from '../runner-js/json.mjs';
const dir=mkdtempSync(join(tmpdir(),'turn-'));
import {WebResearchRepository} from '../dist/db/web-research-repository.js';
function adapter(db){return {prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)??null},async run(){return {success:true,meta:{changes:db.prepare(sql).run(...args).changes}}}}}}}}}
const objectId='ZTFfixture',cutoff='2026-01-02T00:00:00Z',packetHash='a'.repeat(64);
const data={epochs:[{jd:2461041,mag:18.1},{jd:2461042,mag:17.8}]};
const decision={kind:'tool',tool:'photometry',purpose:'epochs',question:'Is change significant?',hypothesis:'Possible transient',expectedEvidence:'Epoch measurements'};
async function setup(id,max=3){
 const db=new DatabaseSync(join(dir,id+'.db'));db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u');");db.exec(readFileSync(new URL('../migrations/0019_web_research.sql',import.meta.url),'utf8'));
 const snap=await checkpoint(createResearch({id,objectId,cutoff,packetHash}));
 db.prepare("INSERT INTO web_research_jobs(id,user_id,request_key,phase,snapshot,max_model_calls,created_at,updated_at) VALUES(?,'u',?,'QUEUED',?,?,0,0)").run(id,id,JSON.stringify(snap),max);
 return {db,repo:new WebResearchRepository(adapter(db)),row:()=>db.prepare('SELECT * FROM web_research_jobs WHERE id=?').get(id)};
}
const tools={async execute({state,pending}){assert.equal(pending.tool,'photometry');return {status:'COMPLETE',artifact:{id:'ev1',objectId:state.objectId,packetHash:state.packetHash,sha256:await sha256Hex(stableJson(data)),availableAt:cutoff,verifiedFacts:['OTHER'],data}}}};
test('one turn per worker wake, persisted evidence, final report',async ()=>{
 const {db,repo,row}=await setup('round');let time=1;
 const params={repository:repo,owner:'worker',clock:()=>time++,tools,model:{async decide({state}){if(!state.evidence.length)return decision;assert.deepEqual(state.evidence[0].data,data);return {kind:'finish',action:'WATCH',evidenceIds:['ev1'],rationale:'Measured change',limitation:'Two epochs',revisitBy:'2026-01-03T00:00:00Z',flipCondition:'Third epoch confirms trend'}}}};
 try{
 assert.equal((await runResearchTurn(params)).status,'WAITING_TOOL');assert.equal(row().model_calls,1);assert.equal(row().lease_owner,null);
 assert.equal((await runResearchTurn(params)).status,'RUNNING');assert.equal(row().model_calls,1);
 assert.equal((await runResearchTurn(params)).status,'COMPLETE');assert.equal(row().model_calls,2);
 assert.equal((await restore(JSON.parse(row().snapshot))).report.action,'WATCH');
 assert.equal((await runResearchTurn(params)).status,'IDLE');
 }finally{db.close()}
});
test('invalid responses bounded including crash-reserved model call',async ()=>{
 const {db,repo,row}=await setup('budget',2);let time=20;
 try{
 const claimed=await repo.claim('crashed',1,10);await repo.reserveModelCall({id:'budget',owner:'crashed',generation:claimed.generation},0,2);
 const result=await runResearchTurn({repository:repo,owner:'second',clock:()=>time++,tools,model:{async decide(){return {kind:'invalid'}}}});
 assert.equal(result.status,'PARTIAL');assert.equal(row().model_calls,2);const final=await restore(JSON.parse(row().snapshot));assert.equal(final.report.reason,'MODEL_BUDGET_EXHAUSTED');assert(final.events.some(e=>e.kind==='MODEL_DECISION_REJECTED'&&e.code==='UNKNOWN_DECISION'));
 }finally{db.close()}
});
test('cancellation during provider response blocks stale result',async()=>{
 const {db,repo,row}=await setup('cancel');let time=1;
 try{
 const result=await runResearchTurn({repository:repo,owner:'worker',clock:()=>time++,tools,model:{async decide(){await repo.cancel('u','cancel',time++);return decision}}});
 assert.equal(result.status,'STALE');assert.equal(row().phase,'CANCELLED');assert.equal(row().model_calls,1);
 }finally{db.close()}
});
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}));

import {makeVerifiedBundleTools} from '../runner-js/web-verified-bundle-tools.mjs';
test('verified bundle adapter rejects mismatch and future evidence',async()=>{
 const ssoBytes=new TextEncoder().encode('fixture zip'),ssoHash=await sha256Hex(ssoBytes);
 const bundle={packet_id:objectId,created_at_utc:'2026-01-01T00:00:00Z',artifacts:[{kind:'PACKET_ARCHIVE',sha256:packetHash},{kind:'SSO_EVIDENCE',sha256:ssoHash}]};
 const artifacts=new Map([['SSO_EVIDENCE',ssoBytes]]);
 let final='2026-01-01T00:00:00Z';
 const adapter=makeVerifiedBundleTools({loadBundle:async()=>({bundle,artifacts}),verifyBundle:async()=>({...bundle,sso_verification:{status:'PASS',artifact_sha256:ssoHash,base_packet_id:objectId,conclusion:'INDETERMINATE',summary:{status:'fixture'}}}),readZip:async()=>new Map([['manifest.json',new TextEncoder().encode(JSON.stringify({finalized_at_utc:final}))]])});
 const args={state:{id:'id',objectId,packetHash,cutoff},pending:{tool:'solar_system',purpose:'known_match'}};
 const result=await adapter.execute(args);assert.equal(result.status,'COMPLETE');assert.deepEqual(result.artifact.verifiedFacts,['OTHER']);
 assert.equal((await adapter.execute({...args,state:{...args.state,packetHash:'b'.repeat(64)}})).status,'INVALID');
 final='2026-01-03T00:00:00Z';assert.equal((await adapter.execute(args)).status,'INDETERMINATE');
});
test('scientific hypothesis, expected observation and test identity survive worker checkpoint', async()=>{
 const {db,repo,row}=await setup('history');let time=1;
 const params={repository:repo,owner:'worker',clock:()=>time++,tools,model:{async decide(){return decision}}};
 try{
  await runResearchTurn(params);await runResearchTurn(params);
  const state=await restore(JSON.parse(row().snapshot));
  assert.deepEqual(state.evidence[0].test,{tool:decision.tool,purpose:decision.purpose,question:decision.question,hypothesis:decision.hypothesis,expectedEvidence:decision.expectedEvidence});
 }finally{db.close()}
});

test('one photometry result cannot justify a follow-up candidate',async()=>{
 const {db,repo,row}=await setup('premature');let time=1;
 const params={repository:repo,owner:'worker',clock:()=>time++,tools,model:{async decide({state}){return state.evidence.length?{kind:'finish',action:'FOLLOW_UP_CANDIDATE',evidenceIds:['ev1'],rationale:'Bright',limitation:'Limited',flipCondition:'Next epoch'}:decision}}};
 try{
  await runResearchTurn(params);await runResearchTurn(params);
  assert.equal((await runResearchTurn(params)).status,'RUNNING');
  assert.equal((await restore(JSON.parse(row().snapshot))).events.at(-1).code,'FOLLOW_UP_EVIDENCE_REQUIRED');
 }finally{db.close()}
});

test('last reserved inference is finalization only, no extra tool or false complete',async()=>{
 const {db,repo,row}=await setup('final-reserve',2);let time=1;
 const params={repository:repo,owner:'worker',clock:()=>time++,tools,model:{async decide({state,finalizationOnly}){
  if(!state.evidence.length){assert.equal(finalizationOnly,false);return decision;}
  assert.equal(finalizationOnly,true);return {...decision,purpose:'onset'};
 }}};
 try{
  assert.equal((await runResearchTurn(params)).status,'WAITING_TOOL');
  assert.equal((await runResearchTurn(params)).status,'RUNNING');
  assert.equal((await runResearchTurn(params)).status,'PARTIAL');
  const final=await restore(JSON.parse(row().snapshot));assert.equal(row().model_calls,2);assert.equal(final.attempted.length,1);assert.equal(final.report.reason,'MODEL_BUDGET_EXHAUSTED');
 }finally{db.close()}
});
test('last reserved inference completes a scientifically valid report',async()=>{
 const {db,repo,row}=await setup('final-valid',2);let time=1;
 const params={repository:repo,owner:'worker',clock:()=>time++,tools,model:{async decide({state,finalizationOnly}){
  if(!state.evidence.length)return decision;
  assert.equal(finalizationOnly,true);
  return {kind:'finish',action:'WATCH',evidenceIds:['ev1'],rationale:'Measured change',limitation:'Two epochs',revisitBy:'2026-01-03T00:00:00Z',flipCondition:'Third epoch confirms trend'};
 }}};
 try{
  await runResearchTurn(params);await runResearchTurn(params);assert.equal((await runResearchTurn(params)).status,'COMPLETE');assert.equal(row().model_calls,2);
 }finally{db.close()}
});

test('permanent model request failure stops instead of exhausting all reservations',async()=>{
 const {db,repo,row}=await setup('permanent-reject',12);let time=1;const diagnostics=[];
 try{
 const result=await runResearchTurn({repository:repo,owner:'worker',clock:()=>time++,tools,model:{async decide(){throw new Error('MODEL_REQUEST_REJECTED')}},onDiagnostic:event=>diagnostics.push(event)});
 assert.equal(result.status,'FAILED');assert.equal(row().model_calls,1);
 assert.equal((await restore(JSON.parse(row().snapshot))).report.reason,'MODEL_REQUEST_REJECTED');
 assert.deepEqual(diagnostics,[{code:'MODEL_REQUEST_REJECTED',modelCalls:1,checks:0}]);
 }finally{db.close()}
});

test('truncated reasoning response recovers through persisted turn and verified report',async()=>{
 const {makeResponsesResearchModel}=await import('../runner-js/web-research-model.mjs');
 const {researchRejectionCounts}=await import('../runner-js/web-scientific-controller.mjs');
 const {db,repo,row}=await setup('recover-truncated',12);let time=1;const limits=[];
 const model=makeResponsesResearchModel({apiKey:'sk-fixture',fetcher:async(_url,init)=>{
  const request=JSON.parse(init.body);limits.push(request.max_output_tokens);
  if(limits.length===1)return Response.json({status:'incomplete',incomplete_details:{reason:'max_output_tokens'},output:[]});
  const input=JSON.parse(request.input[1].content);
  const answer=input.evidence.length?{kind:'finish',action:'WATCH',evidenceIds:['ev1'],rationale:'Measured change',limitation:'Two epochs',revisitBy:'2026-01-03T00:00:00Z',flipCondition:'Third epoch confirms trend'}:decision;
  return Response.json({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(answer)}]}]});
 }});
 const params={repository:repo,owner:'worker',clock:()=>time++,tools,model};
 try{
  assert.equal((await runResearchTurn(params)).status,'RUNNING');
  assert.equal((await runResearchTurn(params)).status,'WAITING_TOOL');
  assert.equal((await runResearchTurn(params)).status,'RUNNING');
  assert.equal((await runResearchTurn(params)).status,'COMPLETE');
  const final=await restore(JSON.parse(row().snapshot));
  assert.deepEqual(researchRejectionCounts(final),{MODEL_OUTPUT_TOKEN_LIMIT:1});
  assert.deepEqual(limits,[2048,8192,2048]);assert.equal(row().model_calls,3);assert.equal(final.evidence.length,1);assert.equal(final.report.action,'WATCH');
 }finally{db.close()}
});

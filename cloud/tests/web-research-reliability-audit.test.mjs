import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {checkpoint,createResearch,restore} from '../runner-js/web-scientific-controller.mjs';
import {runResearchTurn} from '../runner-js/web-research-turn.mjs';
import {checkProviderResponse} from '../runner-js/web-model-error.mjs';
import {sha256Hex,stableJson} from '../runner-js/json.mjs';
import {WebResearchRepository} from '../dist/db/web-research-repository.js';

const cutoff='2026-01-02T00:00:00Z';
const decision={kind:'tool',tool:'photometry',purpose:'epochs',question:'Change in brightness?',hypothesis:'Possible transient',expectedEvidence:'Measured epochs'};
function adapter(db){return {prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)??null},async run(){return {success:true,meta:{changes:db.prepare(sql).run(...args).changes}}}}}}}}}
async function setup(t,maxModelCalls=12){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u');");
 db.exec(readFileSync(new URL('../migrations/0019_web_research.sql',import.meta.url),'utf8'));
 const snapshot=await checkpoint(createResearch({id:'job',objectId:'ZTFfixture',packetHash:'a'.repeat(64),cutoff}));
 db.prepare("INSERT INTO web_research_jobs(id,user_id,request_key,phase,snapshot,max_model_calls,created_at,updated_at) VALUES('job','u','request','QUEUED',?,?,0,0)").run(JSON.stringify(snapshot),maxModelCalls);
 let time=0;const clock=()=>++time;const advance=seconds=>{time+=seconds;};
 const row=()=>db.prepare("SELECT * FROM web_research_jobs WHERE id='job'").get();
 return {repository:new WebResearchRepository(adapter(db)),clock,advance,row,state:async()=>restore(JSON.parse(row().snapshot))};
}
const transient=()=>Object.assign(new Error('private storage diagnostic'),{code:'ARTIFACT_UNAVAILABLE'});
const complete=async({state})=>{const data={count:1};return {status:'COMPLETE',artifact:{id:'ev1',sha256:await sha256Hex(stableJson(data)),objectId:state.objectId,packetHash:state.packetHash,availableAt:cutoff,verifiedFacts:['PACKET_POLICY_CHECKED'],data}};};

test('permanent local configuration/oversize failures terminate once, without leaking diagnostic text',async t=>{
 for(const code of ['MODEL_INPUT_TOO_LARGE','FUNDING_KEY_UNAVAILABLE','MODEL_PROVIDER_UNAVAILABLE','PLATFORM_MODEL_NOT_CONFIGURED','STAGING_MODEL_NOT_CONFIGURED','EXECUTION_CONTEXT_UNAVAILABLE','MODEL_REQUEST_REJECTED']){
  const {repository,clock,row,state}=await setup(t);const diagnostics=[];let calls=0;
  const args={repository,clock,owner:'worker',tools:{},model:{async decide({remainingModelCalls}){calls++;assert.equal(remainingModelCalls,11);throw new Error(code)}},onDiagnostic:event=>diagnostics.push(event)};
  assert.equal((await runResearchTurn(args)).status,'FAILED');
  assert.equal((await runResearchTurn(args)).status,'IDLE');
  assert.equal(row().model_calls,1);assert.equal(calls,1);assert.equal((await state()).report.reason,code);
  assert.deepEqual(diagnostics,[{code,modelCalls:1,checks:0}]);
 }
});

test('a redirect is an immediate request rejection, not a repeatable transport failure',async()=>{
 await assert.rejects(checkProviderResponse(new Response(null,{status:302,headers:{location:'https://example.invalid/'}}),'OPENAI'),error=>{
  assert.equal(error.message,'MODEL_REQUEST_REJECTED');assert.deepEqual(error.diagnostic,{provider:'OPENAI',httpStatus:302});return true;
 });
});

test('transient tool retry survives lease release and resumes the same pending call without model debit',async t=>{
 const {repository,clock,advance,row,state}=await setup(t);const diagnostics=[],pendingIds=[],remaining=[];
 const args={repository,clock,owner:'worker',model:{async decide({remainingModelCalls}){remaining.push(remainingModelCalls);return decision}},tools:{async execute(input){pendingIds.push(input.pending.id);if(pendingIds.length===1)throw transient();return complete(input)}},onDiagnostic:event=>diagnostics.push(event)};
 assert.equal((await runResearchTurn(args)).status,'WAITING_TOOL');
 assert.equal((await runResearchTurn(args)).status,'WAITING_TOOL');
 const retry=await state();assert.equal(retry.pending.technicalRetries,1);assert.equal(retry.evidence.length,0);assert.equal(retry.stepsUsed,1);assert.equal(row().lease_owner,null);assert(retry.retryNotBefore>0);
 assert.equal((await runResearchTurn(args)).status,'IDLE');advance(5);
 assert.equal((await runResearchTurn({...args,owner:'replacement'})).status,'RUNNING');
 assert.equal(pendingIds.length,2);assert.equal(pendingIds[0],pendingIds[1]);assert.deepEqual(remaining,[11]);assert.equal(row().model_calls,1);
 const s=await state();assert.equal(s.evidence[0].status,'COMPLETE');assert.equal(s.pending,null);assert.equal(s.attempted.length,1);assert.equal(s.retryNotBefore,undefined);
 assert.deepEqual(diagnostics,[{code:'TOOL_TECHNICAL_RETRY',modelCalls:1,checks:0}]);assert(!JSON.stringify(s).includes('private storage diagnostic'));
});

test('only one durable tool retry is permitted; repeated exceptions remain unavailable, never negative evidence',async t=>{
 const {repository,clock,advance,row,state}=await setup(t);const diagnostics=[];let executions=0;
 const args={repository,clock,owner:'worker',model:{async decide(){return decision}},tools:{async execute(){executions++;throw transient()}},onDiagnostic:event=>diagnostics.push(event.code)};
 await runResearchTurn(args);await runResearchTurn(args);advance(5);
 assert.equal((await runResearchTurn(args)).status,'RUNNING');
 const s=await state();assert.equal(executions,2);assert.equal(row().model_calls,1);assert.equal(s.pending,null);assert.equal(s.evidence.length,1);
 assert.equal(s.evidence[0].status,'UNAVAILABLE');assert.equal(s.evidence[0].verifiedFacts,undefined);assert.equal(s.evidence[0].data,undefined);
 assert.deepEqual(diagnostics,['TOOL_TECHNICAL_RETRY','TOOL_TECHNICAL_RETRIES_EXHAUSTED']);
});

test('consecutive transient model errors schedule bounded backoff without increasing call budget',async t=>{
 const {repository,clock,advance,row,state}=await setup(t,7);let calls=0;
 const args={repository,clock,owner:'worker',tools:{},model:{async decide({remainingModelCalls}){calls++;assert.equal(remainingModelCalls,7-calls);throw new Error(calls%2?'MODEL_RATE_LIMITED':'MODEL_UPSTREAM_UNAVAILABLE')}}};
 for(const delay of [5,10,20,40,60,60]){
  const before=clock();assert.equal((await runResearchTurn(args)).status,'RUNNING');const scheduled=await state();
  assert.equal(scheduled.retryNotBefore-before,delay+3);assert.equal((await runResearchTurn(args)).status,'IDLE');advance(delay);
 }
 assert.equal((await runResearchTurn(args)).status,'PARTIAL');assert.equal(row().model_calls,7);assert.equal(calls,7);assert.equal((await state()).retryNotBefore,undefined);
});

test('explicit scientific unavailable, invalid or indeterminate results are not retried',async t=>{
 for(const status of ['UNAVAILABLE','INVALID','OUTSIDE_COVERAGE','INDETERMINATE']){
  const {repository,clock,row,state}=await setup(t);let executions=0;const diagnostics=[];
  const args={repository,clock,owner:'worker',model:{async decide(){return decision}},tools:{async execute(){executions++;return {status}}},onDiagnostic:event=>diagnostics.push(event.code)};
  await runResearchTurn(args);assert.equal((await runResearchTurn(args)).status,'RUNNING');
  const s=await state();assert.equal(executions,1);assert.equal(row().model_calls,1);assert.equal(s.pending,null);assert.equal(s.evidence[0].status,status);assert.equal(s.evidence[0].verifiedFacts,undefined);assert.deepEqual(diagnostics,[]);
 }
});

test('permanent tool integrity error is not retried or emitted as a positive fact',async t=>{
 const {repository,clock,state}=await setup(t);let executions=0;const diagnostics=[];
 const args={repository,clock,owner:'worker',model:{async decide(){return decision}},tools:{async execute(){executions++;throw Object.assign(new Error('private raw error'),{code:'ARTIFACT_INTEGRITY_FAILURE'})}},onDiagnostic:event=>diagnostics.push(event.code)};
 await runResearchTurn(args);assert.equal((await runResearchTurn(args)).status,'RUNNING');
 const s=await state();assert.equal(executions,1);assert.equal(s.evidence[0].status,'INVALID');assert.equal(s.evidence[0].verifiedFacts,undefined);assert.deepEqual(diagnostics,['TOOL_RESULT_INVALID']);assert(!JSON.stringify(s).includes('private raw error'));
});

test('authorization revoked during a failed tool call prevents scheduling a retry',async t=>{
 const {repository,clock,row,state}=await setup(t);let authorized=true;
 const args={repository,clock,owner:'worker',authorize:async()=>authorized,model:{async decide(){return decision}},tools:{async execute(){authorized=false;throw transient()}}};
 await runResearchTurn(args);assert.equal((await runResearchTurn(args)).status,'FAILED');
 const s=await state();assert.equal(row().model_calls,1);assert.equal(s.pending,null);assert.equal(s.report.reason,'EXECUTION_CONTEXT_UNAVAILABLE');assert.equal(s.evidence.length,0);
});

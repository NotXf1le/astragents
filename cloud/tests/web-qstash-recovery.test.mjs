import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { SignJWT } from 'jose';
import { SqliteD1Database, applyMigrations } from './support/sqlite-d1.mjs';
import { Router } from '../dist/http/router.js';
import { registerWebResearchQstash } from '../dist/http/web-research-qstash.js';
import { WEB_QSTASH_PATH, WEB_QSTASH_BODY, WEB_QSTASH_RECOVERY_BODY } from '../dist/services/web-research-qstash-publisher.js';
import { WebResearchRepository } from '../dist/db/web-research-repository.js';
import { WebCandidateRepository } from '../dist/db/web-candidate-repository.js';

test('fresh signed recovery pulses repair missed delivery, expired lease and unresolved refill without idle inference', async t => {
 const db=new SqliteD1Database();
 t.after(()=>db.close());
 applyMigrations(db,fileURLToPath(new URL('../migrations/',import.meta.url)));
 const env={DB:db,ENVIRONMENT:'test',PUBLIC_ORIGIN:'https://test.example',
  ASSIGNMENT_ISSUANCE_ENABLED:'false',WEB_RESEARCH_STAGING_ENABLED:'true',WEB_RESEARCH_EXECUTION_ENABLED:'true',
  WEB_RESEARCH_QSTASH_STAGING_ENABLED:'true',WEB_RESEARCH_QSTASH_CURRENT_SIGNING_KEY:'fixture-current-signing-key-not-real',
  WEB_RESEARCH_QSTASH_NEXT_SIGNING_KEY:'fixture-next-signing-key-not-real'};
 const uri=env.PUBLIC_ORIGIN+WEB_QSTASH_PATH;
 let now=Math.floor(Date.now()/1000),turns=0,refills=0,sequence=0,crash=false;
 const router=new Router(),research=new WebResearchRepository(db),science=new WebCandidateRepository(db);
 registerWebResearchQstash(router,async()=>{
  const row=await research.claim('recovery-'+(++turns),now,120);
  assert.ok(row,'must only invoke worker for claimable job in isolated fixture');
  if(crash)throw new Error('simulated termination');
  assert.equal(await research.save({id:row.id,owner:row.lease_owner,generation:row.generation},row.revision,now,row.snapshot,'COMPLETE'),true);
  return {status:'COMPLETE'};
 },async()=>{
  refills++;
  const ready=await db.prepare("SELECT id FROM web_candidate_refills WHERE state='SUCCEEDED' AND resolved_at IS NULL").first();
  if(ready){
   await db.prepare("UPDATE web_candidate_refills SET resolved_at=? WHERE id=?").bind(now,ready.id).run();
   return {status:'REFILL_READY'};
  }
  const row=await science.claimWebRefill('recovery-refill',now,now+900);
  if(!row)return {status:'IDLE'};
  // A source outage is simulated, never fetched. Actual repository claims the lease.
  assert.equal(await science.failWebRefill(row.id,'recovery-refill','FIXTURE',now),true);
  return {status:'REFILL_FAILED'};
 });
 const sign=async(body,id)=>new SignJWT({body:createHash('sha256').update(body).digest('base64url')})
 .setProtectedHeader({alg:'HS256'}).setIssuer('Upstash').setSubject(uri).setIssuedAt().setExpirationTime('2m').setJti(id)
 .sign(new TextEncoder().encode(env.WEB_RESEARCH_QSTASH_CURRENT_SIGNING_KEY));
 const call=async({id='pulse-'+(++sequence),body=WEB_QSTASH_RECOVERY_BODY,signature}={})=>{
  const request=new Request(uri,{method:'POST',body,headers:{'upstash-message-id':id,'upstash-signature':signature??await sign(body,id)}});
  const route=router.match('POST',WEB_QSTASH_PATH);
  const response=await route.handler({request,env,now,url:new URL(uri),params:{},requestId:id,ipHash:null,executionContext:{waitUntil(){}}});
  return (await response.json()).status;
 };
 await assert.rejects(call({signature:''}),/Invalid scheduler signature/);
 await assert.rejects(call({signature:await sign(WEB_QSTASH_BODY,'mismatch')}),/Invalid scheduler signature/);
 assert.equal(await call(),'IDLE');
 assert.equal(turns,0,'idle sweep does not call model worker or need API key');
 db.database.exec("INSERT INTO users(id,status,username,username_normalized,created_at,updated_at) VALUES('u','ACTIVE','u','u',0,0)");
 const insertJob=(id)=>db.database.prepare("INSERT INTO web_research_jobs(id,user_id,request_key,phase,snapshot,max_model_calls,created_at,updated_at) VALUES(?,'u',?,'QUEUED','{}',5,?,?)").run(id,id,now,now);
 insertJob('missed');
 db.database.prepare("INSERT INTO web_research_qstash_outbox(job_id,job_revision,message_key,reserved_at,utc_day,outcome,completed_at) VALUES('missed',0,'lost-message',?,?,'FAILED',?)").run(now,Math.floor(now/86400),now);
 assert.equal(await call(),'COMPLETE','failed outbox is not a recovery blocker');
 assert.equal(turns,1);
 assert.equal(await call(),'IDLE');
 for(const outcome of ['RESERVED','SENT']){
  const id='missing-'+outcome;
  insertJob(id);
  db.database.prepare("INSERT INTO web_research_qstash_outbox(job_id,job_revision,message_key,reserved_at,utc_day,outcome,completed_at) VALUES(?,0,?,?,?,?,?)").run(id,id,now,Math.floor(now/86400),outcome,outcome==='RESERVED'?null:now);
  assert.equal(await call(),'COMPLETE','recovery ignores stuck or lost prior '+outcome+' signal');
 }
 assert.equal(turns,3);
 insertJob('crashed');
 crash=true;
 const pulseId='crash-pulse',sig=await sign(WEB_QSTASH_RECOVERY_BODY,pulseId);
 assert.equal(await call({id:pulseId,signature:sig}),'RECOVERY_REQUIRED');
 assert.equal(await call({id:pulseId,signature:sig}),'NOOP');
 assert.equal(turns,4);
 assert.equal(await call(),'IDLE','another pulse cannot steal active lease');
 now+=121;crash=false;
 assert.equal(await call(),'COMPLETE','a new recovery pulse claims expired lease');
 assert.equal(turns,5);
 assert.equal(db.database.prepare("SELECT generation FROM web_research_jobs WHERE id='crashed'").get().generation,2);
 insertJob('cancelled');
 assert.ok(await research.cancel('u','cancelled',now));
 assert.equal(await call(),'IDLE');
 assert.equal(turns,5);
 Object.assign(env,{WEB_CANDIDATE_REFILL_ENABLED:'true',BABAMUL_API_TOKEN:'fixture',ASTRAGRID_PACKET_SECRET:'fixture',ASTRAGENTS_OBJECT_FINGERPRINT_KEY:'fixture'});
 const pending=await science.enqueueWebRefill('u','v',now,'fixture_request_key_01','PLATFORM',null);
 await science.claimWebRefill('lost-worker',now,now+900);
 assert.equal(await call(),'IDLE','active source acquisition cannot be duplicated');
 assert.equal(refills,0);
 now+=901;
 assert.equal(await call(),'REFILL_FAILED','expired source acquisition is actually claimed');
 assert.equal(refills,1);
 assert.equal(db.database.prepare('SELECT state FROM web_candidate_refills WHERE id=?').get(pending.id).state,'FAILED');
 // Refill succeeded in a previous callback but admission/resolution was interrupted.
 const pending2=await science.enqueueWebRefill('u','v',now,'fixture_request_key_02','PLATFORM',null);
 db.database.prepare("UPDATE web_candidate_refills SET state='SUCCEEDED',completed_at=? WHERE id=?").run(now,pending2.id);
 assert.equal(await call(),'REFILL_READY');
 assert.equal(refills,2);
 assert.equal(db.database.prepare('SELECT resolved_at FROM web_candidate_refills WHERE id=?').get(pending2.id).resolved_at,now);
 assert.equal(await call(),'IDLE');
 assert.equal(turns,5);
 assert.equal(refills,2);
 // Recovery pulses share the normal daily hard cap, not an unbounded side channel.
 const day=Math.floor(now/86400);
 const count=db.database.prepare('SELECT count(*) AS n FROM web_research_qstash_receipts WHERE utc_day=?').get(day).n;
 for(let i=count;i<500;i++)db.database.prepare("INSERT INTO web_research_qstash_receipts(message_id,signature_hash,received_at,utc_day,outcome) VALUES(?,?,?,?,'RESERVED')").run('cap-'+i,createHash('sha256').update('cap-'+i).digest('hex'),now,day);
 insertJob('cap-job');
 assert.equal(await call(),'NOOP');
 assert.equal(turns,5);
 assert.equal(db.database.prepare("SELECT phase FROM web_research_jobs WHERE id='cap-job'").get().phase,'QUEUED');
});

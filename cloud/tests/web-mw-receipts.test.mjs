import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WebMwReceiptRepository} from '../dist/db/web-mw-receipt-repository.js';
function adapter(db){return {prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)??null}}}}}}}
test('single domain reservation survives crash, fencing, cancellation and immutable receipt',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'mw-receipt-')),path=join(dir,'db'),a=new DatabaseSync(path),b=new DatabaseSync(path);
 try{
  a.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u');");
  for(const file of ['../migrations/0019_web_research.sql','../migrations/0022_web_mw_receipts.sql'])a.exec(readFileSync(new URL(file,import.meta.url),'utf8'));
  const p='a'.repeat(64),sha='b'.repeat(64);
  function seed(id,purpose){const snapshot=JSON.stringify({state:{pending:{id:id+':1',tool:'multiwavelength',purpose},packetHash:p}});a.prepare("INSERT INTO web_research_jobs(id,user_id,request_key,phase,snapshot,max_model_calls,created_at,updated_at,lease_owner,lease_until,generation) VALUES(?,'u',?,'RUNNING',?,4,0,0,'a',10,1)").run(id,id,snapshot);}
  seed('j','xray');seed('k','infrared');
  const x=new WebMwReceiptRepository(adapter(a)),y=new WebMwReceiptRepository(adapter(b));
  const c={lease:{id:'j',owner:'a',generation:1},revision:0,domain:'X_RAY',callId:'j:1',packetHash:p,now:1};
  assert.equal((await x.reserve(c)).status,'ACQUIRED');
  assert.equal((await y.reserve(c)).status,'ABANDONED');
  assert.equal((await y.reserve({...c,domain:'RADIO'})).status,'STALE');
  assert.equal((await y.reserve({...c,packetHash:'c'.repeat(64)})).status,'STALE');
  a.exec("UPDATE web_research_jobs SET lease_owner='b',generation=2,lease_until=20 WHERE id='j'");
  assert.equal(await x.complete({...c,now:11},sha),null);
  const reclaimed={...c,lease:{id:'j',owner:'b',generation:2},now:11};
  assert.equal((await y.reserve(reclaimed)).status,'ABANDONED');
  assert.equal(await y.complete(reclaimed,sha),null);
  const k={...c,lease:{id:'k',owner:'a',generation:1},domain:'INFRARED',callId:'k:1',now:2};
  assert.equal((await x.reserve(k)).status,'ACQUIRED');
  assert.equal(await x.complete({...k,now:1},sha),null);
  await assert.rejects(x.complete(k,'bad'),/INVALID_MW_ARTIFACT_HASH/);
  const done=await x.complete({...k,now:3},sha);assert.equal(done.artifact_sha256,sha);assert.equal(done.persisted_at,3000);
  assert.equal((await y.reserve({...k,now:4})).status,'CACHED');
  assert.equal(await y.complete({...k,now:4},'d'.repeat(64)),null);
  assert.throws(()=>a.exec("UPDATE web_mw_receipts SET persisted_at=4 WHERE job_id='k'"),/IMMUTABLE_MW_RECEIPT/);
  a.exec("UPDATE web_research_jobs SET phase='CANCELLED',lease_owner=NULL,lease_until=NULL WHERE id='k'");
  assert.equal(await y.read({...k,now:5}),null);assert.equal((await y.reserve({...k,now:5})).status,'STALE');
 }finally{a.close();b.close();rmSync(dir,{recursive:true,force:true});}
});

import {acquireMwProvider} from '../runner-js/mw-acquisition.mjs';
import {assembleMwArtifact} from '../runner-js/mw-artifact.mjs';
import {makeWebMwReceiptTools} from '../runner-js/web-mw-receipt-tools.mjs';
import {createResearch,propose,recordTool,checkpoint} from '../runner-js/web-scientific-controller.mjs';
test('recorded acquisition seals private bytes, replays cached receipt and records truthful live evidence',async()=>{
 const db=new DatabaseSync(':memory:');
 try{
 db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u');");
 for(const f of ['../migrations/0019_web_research.sql','../migrations/0022_web_mw_receipts.sql'])db.exec(readFileSync(new URL(f,import.meta.url),'utf8'));
 const config=JSON.parse(readFileSync(new URL('../../resources/pipeline/config/multiwavelength.json',import.meta.url),'utf8'));
 const cutoff='2026-01-02T00:00:00Z',p='a'.repeat(64),id='job',target={ra_deg:150,dec_deg:20,trigger_mjd:61041,trigger_jd:2461041.5,trigger_candid:'1'},packet={packet_id:'agpkt_test',snapshot:{cutoff_jd:2461041.5}},binding={packet_id:packet.packet_id,decision_attempt_id:id,created_at_utc:cutoff},bindingBytes=Buffer.from(JSON.stringify(binding));
 let s=createResearch({id,objectId:packet.packet_id,packetHash:p,cutoff});
 s=propose(s,s.revision,{kind:'tool',tool:'multiwavelength',purpose:'xray',question:'Xray?',hypothesis:'Counterpart',expectedEvidence:'Observed upper limit'});
 const seconds=Math.floor(Date.parse(cutoff)/1000),lease={id,owner:'a',generation:1};
 db.prepare("INSERT INTO web_research_jobs(id,user_id,request_key,phase,snapshot,max_model_calls,created_at,updated_at,lease_owner,lease_until,generation) VALUES(?,'u',?,'RUNNING',?,4,?,?,'a',?,1)").run(id,id,JSON.stringify(await checkpoint(s)),seconds,seconds,seconds+120);
 const objects=new Map();const bucket={async put(k,b){objects.set(k,new Uint8Array(b))},async get(k){const b=objects.get(k);return b?{size:b.length,arrayBuffer:async()=>b.slice().buffer}:null}};
 const repository=new WebMwReceiptRepository(adapter(db));let acquisitions=0,now=Date.parse(cutoff)+3123;
 const context={packet,verifiedPacketHash:p,binding,bindingBytes,target,trustedConfig:config};
 const tools=makeWebMwReceiptTools({repository,bucket,clock:()=>Math.floor(now/1000),nowMs:()=>now,loadContext:async()=>context,authorize:async()=>true,acquire:async()=>{
   acquisitions++;
   const times=['2026-01-02T00:00:01.100Z','2026-01-02T00:00:01.100Z','2026-01-02T00:00:02.200Z'];
   const a=await acquireMwProvider('SWIFT_LSXPS',{target,config,fetch:async()=>new Response(JSON.stringify({OK:true,ULData:[{ObsID:'before',StartTime:61040,StopTime:61040.1,Total_UpperLimit:0.01}]}),{status:200,headers:{'content-type':'application/json'}}),now:()=>times.shift(),monotonic:()=>0});
   return (await assembleMwArtifact({packet,binding,bindingBytes,target,request:{domains:['X_RAY'],window_before_days:3,window_after_days:4},config,acquisitions:[a],queryStartedAt:'2026-01-02T00:00:01.100Z',queryCompletedAt:'2026-01-02T00:00:02.200Z'})).zipBytes;
 }});
 const args={state:s,pending:s.pending,lease,revision:0};
 const result=await tools.execute(args);assert.equal(result.status,'COMPLETE');assert.equal(result.artifact.availableAt,new Date(now).toISOString());assert.equal(acquisitions,1);
 assert.equal((await tools.execute(args)).artifact.sha256,result.artifact.sha256);assert.equal(acquisitions,1);
 assert.throws(()=>recordTool(s,s.revision,s.pending.id,result,{observedAt:cutoff}),/FUTURE_EVIDENCE/);
 const {liveReceipt:_,...unbound}=result;assert.throws(()=>recordTool(s,s.revision,s.pending.id,unbound,{observedAt:new Date(now).toISOString()}),/FUTURE_EVIDENCE/);
 const next=recordTool(s,s.revision,s.pending.id,result,{observedAt:new Date(now).toISOString()});
 assert.equal(next.evidence[0].liveReceipt.artifactSha256,result.liveReceipt.artifactSha256);
 assert.equal(next.cutoff,cutoff);
 db.exec("UPDATE web_research_jobs SET lease_owner='b',generation=2 WHERE id='job'");
 const renewed=await tools.execute({...args,lease:{id,owner:'b',generation:2}});assert.equal(renewed.artifact.sha256,result.artifact.sha256);assert.equal(acquisitions,1);
 const bytes=objects.values().next().value;bytes[0]^=1;await assert.rejects(tools.execute({...args,lease:{id,owner:'b',generation:2}}),/MW_ARTIFACT_CORRUPT/);
 db.exec("UPDATE web_research_jobs SET phase='CANCELLED',lease_owner=NULL,lease_until=NULL WHERE id='job'");
 assert.equal((await tools.execute({...args,lease:{id,owner:'b',generation:2}})).status,'UNAVAILABLE');
 }finally{db.close();}
});

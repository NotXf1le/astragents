import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {enqueueWebResearchSignal,WEB_QSTASH_BODY,WEB_QSTASH_PATH} from '../dist/services/web-research-qstash-publisher.js';
test('publish once per durable revision, bound attempt count, no external identifying data',async()=>{
 const db=new DatabaseSync(':memory:');try{
 db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('private-owner');");
 for(const f of ['../migrations/0019_web_research.sql','../migrations/0024_web_research_qstash_outbox.sql'])db.exec(readFileSync(new URL(f,import.meta.url),'utf8'));
 const make=(id,phase='QUEUED')=>db.prepare("INSERT INTO web_research_jobs(id,user_id,request_key,phase,snapshot,max_model_calls,created_at,updated_at) VALUES(?,'private-owner',?,?,'{}',4,1,1)").run(id,id,phase);
 make('private-job');make('cancelled-job','CANCELLED');
 const env={DB:{prepare(sql){return{async first(){return db.prepare(sql).get()??null},bind(...args){return{async first(){return db.prepare(sql).get(...args)??null},async run(){return{success:true,meta:{changes:db.prepare(sql).run(...args).changes}}}}}}}},ENVIRONMENT:'test',PUBLIC_ORIGIN:'https://staging.example.test',WEB_RESEARCH_STAGING_ENABLED:'true',WEB_RESEARCH_EXECUTION_ENABLED:'true',WEB_RESEARCH_QSTASH_STAGING_ENABLED:'true',WEB_RESEARCH_QSTASH_PUBLISH_ENABLED:'true',ASSIGNMENT_ISSUANCE_ENABLED:'false',WEB_RESEARCH_QSTASH_TOKEN:'fixture-only',WEB_RESEARCH_QSTASH_CURRENT_SIGNING_KEY:'fixture',WEB_RESEARCH_QSTASH_NEXT_SIGNING_KEY:'fixture'};
 let count=0,failure=false;
 const opts={clock:()=>100,fetcher:async(url,init)=>{count++;assert.equal(url,'https://qstash-eu-central-1.upstash.io/v2/publish/https://staging.example.test'+WEB_QSTASH_PATH);assert.equal(init.body,WEB_QSTASH_BODY);assert.equal(init.redirect,'manual');assert.equal(init.headers['Upstash-Retries'],'0');assert.equal(init.headers['Upstash-Delay'],'2s');assert.match(init.headers['Upstash-Deduplication-Id'],/^[a-f0-9-]{36}$/);assert(!JSON.stringify(init).includes('private-job'));if(failure)throw Error('ambiguous');return new Response('{}',{status:200});}};
 const both=await Promise.all([enqueueWebResearchSignal(env,{...opts,jobId:'private-job'}),enqueueWebResearchSignal(env,{...opts,jobId:'private-job'})]);assert.deepEqual(both.sort(),['NOOP','SENT']);assert.equal(count,1);
 assert.equal(await enqueueWebResearchSignal(env,{...opts,jobId:'cancelled-job'}),'NOOP');
 db.exec("UPDATE web_research_jobs SET revision=1,phase='RUNNING' WHERE id='private-job'");failure=true;
 assert.equal(await enqueueWebResearchSignal(env,opts),'FAILED');assert.equal(await enqueueWebResearchSignal(env,opts),'NOOP');assert.equal(count,2);
 db.exec("UPDATE web_research_jobs SET revision=2 WHERE id='private-job'");
 db.prepare("INSERT INTO web_research_qstash_outbox VALUES('private-job',2,'crashed',100,0,'RESERVED',NULL)").run();
 assert.equal(await enqueueWebResearchSignal(env,opts),'NOOP');assert.equal(count,2);
 db.exec("UPDATE web_research_jobs SET revision=3,phase='COMPLETE' WHERE id='private-job'");assert.equal(await enqueueWebResearchSignal(env,opts),'NOOP');
 make('race-cancel');let checks=0;
 assert.equal(await enqueueWebResearchSignal(env,{...opts,jobId:'race-cancel',clock:()=>{if(++checks===2)db.exec("UPDATE web_research_jobs SET phase='CANCELLED' WHERE id='race-cancel'");return 100;}}),'CANCELLED');
 assert.equal(count,2);
 make('live-job');for(let i=0;i<246;i++){make('quota-'+i,'COMPLETE');db.prepare("INSERT INTO web_research_qstash_outbox VALUES(?,0,?,100,0,'RESERVED',NULL)").run('quota-'+i,'key-'+i)}
 assert.equal(await enqueueWebResearchSignal(env,opts),'NOOP');assert.equal(count,2);
 env.ENVIRONMENT='production';assert.equal(await enqueueWebResearchSignal(env,opts),'DISABLED');
 }finally{db.close()}
});

 test('a delayed retry receives one durable QStash signal scheduled no earlier than its checkpoint deadline',async()=>{
 const db=new DatabaseSync(':memory:');try{
 db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u');");
 for(const f of ['../migrations/0019_web_research.sql','../migrations/0024_web_research_qstash_outbox.sql'])db.exec(readFileSync(new URL(f,import.meta.url),'utf8'));
 db.prepare("INSERT INTO web_research_jobs(id,user_id,request_key,phase,snapshot,max_model_calls,created_at,updated_at) VALUES('delayed','u','r','RUNNING',?,4,1,1)").run(JSON.stringify({state:{retryNotBefore:130}}));
 const env={DB:{prepare(sql){return{async first(){return db.prepare(sql).get()??null},bind(...args){return{async first(){return db.prepare(sql).get(...args)??null},async run(){return{success:true,meta:{changes:db.prepare(sql).run(...args).changes}}}}}}}},ENVIRONMENT:'test',PUBLIC_ORIGIN:'https://staging.example.test',WEB_RESEARCH_STAGING_ENABLED:'true',WEB_RESEARCH_EXECUTION_ENABLED:'true',WEB_RESEARCH_QSTASH_STAGING_ENABLED:'true',WEB_RESEARCH_QSTASH_PUBLISH_ENABLED:'true',ASSIGNMENT_ISSUANCE_ENABLED:'false',WEB_RESEARCH_QSTASH_TOKEN:'fixture-only',WEB_RESEARCH_QSTASH_CURRENT_SIGNING_KEY:'fixture',WEB_RESEARCH_QSTASH_NEXT_SIGNING_KEY:'fixture'};
 let calls=0;const opts={clock:()=>100,fetcher:async(_url,init)=>{calls++;assert.equal(init.headers['Upstash-Delay'],'30s');return new Response('{}',{status:200});}};
 assert.equal(await enqueueWebResearchSignal(env,opts),'SENT');assert.equal(await enqueueWebResearchSignal(env,opts),'NOOP');assert.equal(calls,1);
 }finally{db.close()}
});

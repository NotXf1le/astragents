import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync,  mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// Test actual repository SQL and CAS through a D1-shaped SQLite adapter.
const dir=mkdtempSync(join(tmpdir(),'research-d1-'));
import {WebResearchRepository} from '../dist/db/web-research-repository.js';
function adapter(db){return {prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)??null},async run(){return {success:true,meta:{changes:db.prepare(sql).run(...args).changes}}}}}}}}}
test('D1 lease, budget reservation, restart and cancellation',async ()=>{
 const path=join(dir,'test.db');const a=new DatabaseSync(path),b=new DatabaseSync(path);
 try{
 a.exec('CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES(\'u1\'),(\'u2\');');
 a.exec(readFileSync(new URL('../migrations/0019_web_research.sql',import.meta.url),'utf8'));
 a.exec("INSERT INTO web_research_jobs(id,user_id,request_key,phase,snapshot,max_model_calls,created_at,updated_at) VALUES('j','u1','r','QUEUED','{}',2,0,0)");
 const x=new WebResearchRepository(adapter(a)),y=new WebResearchRepository(adapter(b));
 const first=await x.claim('a',1,10); assert.equal(first.generation,1);
 assert.equal(await y.claim('b',2,10),null);
 const l={id:'j',owner:'a',generation:1};
 const reserved=await x.reserveModelCall(l,0,3); assert.equal(reserved.model_calls,1);
 assert.equal(await x.reserveModelCall(l,0,4),null);
 const reclaimed=await y.claim('b',11,10);assert.equal(reclaimed.model_calls,1);
 assert.equal(await x.save(l,1,12,'{}','COMPLETE'),false);
 const k={id:'j',owner:'b',generation:2};
 const second=await y.reserveModelCall(k,1,12);assert.equal(second.model_calls,2);
 assert.equal(await y.reserveModelCall(k,2,13),null);
 assert.equal(await x.cancel('u2','j',13),false);
 assert.equal(await x.cancel('u1','j',13),true);
 assert.equal(await y.save(k,2,14,'{}','COMPLETE'),false);
 assert.equal(await y.claim('b',22,10),null);
 } finally {a.close();b.close();rmSync(dir,{recursive:true,force:true})}
});

 test('retry deadline survives release and never blocks a different ready job',async()=>{
 const db=new DatabaseSync(':memory:');try{
 db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u');");
 db.exec(readFileSync(new URL('../migrations/0019_web_research.sql',import.meta.url),'utf8'));
 const create=db.prepare("INSERT INTO web_research_jobs(id,user_id,request_key,phase,snapshot,max_model_calls,created_at,updated_at) VALUES(?,'u',?,'QUEUED','{}',4,0,0)");
 create.run('a','a');create.run('b','b');const repo=new WebResearchRepository(adapter(db));
 const first=await repo.claim('worker',10,120);assert.equal(first.id,'a');
 assert.equal(await repo.save({id:'a',owner:'worker',generation:first.generation},first.revision,10,JSON.stringify({state:{retryNotBefore:40}}),'RUNNING'),true);
 const next=await repo.claim('other',11,120);assert.equal(next.id,'b');
 assert.equal(await repo.claim('third',39,120),null);
 const ready=await repo.claim('third',40,120);assert.equal(ready.id,'a');assert.equal(ready.generation,2);
 }finally{db.close()}
});

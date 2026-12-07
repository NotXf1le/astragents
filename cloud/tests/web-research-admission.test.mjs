import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {WebResearchAdmission} from '../runner-js/web-research-admission.mjs';
function adapter(db){return {prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)??null},async run(){return {success:true,meta:{changes:db.prepare(sql).run(...args).changes}}}}}}}}}
const packetHash='a'.repeat(64),key=n=>'req_key_abcdefgh_'+n,now=1000;
test('real account and scientific schema, atomic grants, depletion, BYOK, refund and replay',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'admission-'));const path=join(dir,'db.sqlite');const a=new DatabaseSync(path),b=new DatabaseSync(path);
 try{
 a.exec('PRAGMA foreign_keys=ON');b.exec('PRAGMA foreign_keys=ON');
 for(const f of ['../migrations/0001_identity_and_node_sessions.sql','../migrations/0002_scientific_workflow_foundation.sql','../migrations/0019_web_research.sql'])a.exec(readFileSync(new URL(f,import.meta.url),'utf8'));
 const addUser=(u)=>a.prepare("INSERT INTO users(id,status,username,username_normalized,created_at,updated_at) VALUES(?,'ACTIVE',?,?,0,0)").run(u,u,u);
 addUser('old');
 a.exec(readFileSync(new URL('../migrations/0020_web_research_admission.sql',import.meta.url),'utf8'));
 addUser('u1');addUser('u2');
 const x=new WebResearchAdmission(adapter(a)),y=new WebResearchAdmission(adapter(b));
 assert.equal(await x.balance('old'),4);assert.equal(await x.balance('u1'),4);
 a.prepare("INSERT INTO artifacts VALUES(?, 'storage','PACKET_ARCHIVE','application/zip',42,0)").run(packetHash);
 a.prepare("INSERT INTO source_receipts(id,source,survey,source_object_id,trigger_candid,trigger_jd,live_filter_version,live_filter_sha256,protocol_version,receipt_artifact_sha256,snapshot_artifact_sha256,fetched_at,created_at) VALUES('receipt','BABAMUL','ZTF','ZTFfixture','1',1,'v','h','v3',?,?,0,0)").run(packetHash,packetHash);
 a.exec("INSERT INTO object_rounds(id,source_receipt_id,source,survey,source_object_id,protocol_version,state,created_at) VALUES('r','receipt','BABAMUL','ZTF','ZTFfixture','v3','ACTIVE',0)");
 a.prepare("INSERT INTO scientific_bundles(object_round_id,packet_id,packet_content_sha256,packet_archive_sha256,packet_manifest_sha256,sso_evidence_sha256,sso_summary_sha256,protocol_manifest_sha256,state,created_at) VALUES('r','agpkt_1234567890abcdef','content',?,?,?,?,?,'READY',0)").run(...Array(5).fill(packetHash));
 const start=(n,repo=x,extra={})=>repo.start({userId:'u1',requestKey:key(n),roundId:'r',funding:'PLATFORM',now,...extra});
 const first=await Promise.all([start(1),start(1,y)]);assert.equal(first[0].id,first[1].id);assert.equal(await x.balance('u1'),3);
 for(let n=2;n<=4;n++)await start(n);
 assert.equal(await x.balance('u1'),0);
 await assert.rejects(start(5),/INSUFFICIENT_CREDITS/);
 assert.equal((await start(1)).id,first[0].id);
 assert.equal(a.prepare("SELECT COUNT(*) AS n FROM web_research_jobs").get().n,4);
 a.exec("INSERT INTO web_research_credential_refs VALUES('byok','u1','OPENAI','ACTIVE',0)");
 await assert.rejects(start(6,x,{funding:'BYOK',credentialId:'byok',userId:'u2'}),/CREDENTIAL_UNAVAILABLE/);
 const own=await start(6,x,{funding:'BYOK',credentialId:'byok'});assert.equal(own.funding,'BYOK');assert.equal(await x.balance('u1'),0);
 await assert.rejects(start(6),/IDEMPOTENCY_CONFLICT/);
 a.prepare("UPDATE web_research_jobs SET phase='CANCELLED',updated_at=1001 WHERE id=?").run(first[0].id);
 assert.equal(await x.balance('u1'),1);
 a.prepare("UPDATE web_research_jobs SET phase='CANCELLED',updated_at=1002 WHERE id=?").run(first[0].id);
 assert.equal(await x.balance('u1'),1);
 await start(5);assert.equal(await x.balance('u1'),0);
 assert.equal(await x.balance('u2'),4);
 assert.equal(await x.get('u2',key(1)),null);
 a.exec("UPDATE scientific_bundles SET state='INVALIDATED',invalidated_at=1001");
 await assert.rejects(start(7,x,{funding:'BYOK',credentialId:'byok'}),/BUNDLE_NOT_READY/);
 }finally{a.close();b.close();rmSync(dir,{recursive:true,force:true})}
});
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {registerWebResearchRoutes} from '../dist/http/web-research-api.js';
import {Router} from '../dist/http/router.js';
import {ApiError} from '../dist/http/errors.js';
function adapter(db){return {prepare(sql){return {async first(){return db.prepare(sql).get()??null},bind(...args){return {async first(){return db.prepare(sql).get(...args)??null},async all(){return {success:true,results:db.prepare(sql).all(...args)}},async run(){return {success:true,meta:{changes:db.prepare(sql).run(...args).changes}}}}}}}}}
test('registered staging routes: auth, CSRF, legal, selection, retry and ownership',async()=>{
 const db=new DatabaseSync(':memory:');try{
 for(const f of ['../migrations/0001_identity_and_node_sessions.sql','../migrations/0002_scientific_workflow_foundation.sql','../migrations/0019_web_research.sql','../migrations/0020_web_research_admission.sql'])db.exec(readFileSync(new URL(f,import.meta.url),'utf8'));
 // The later legacy migration fields used by selection are represented here.
 if(!db.prepare("SELECT name FROM pragma_table_info('submissions') WHERE name='validation_state'").get())db.exec("ALTER TABLE submissions ADD COLUMN validation_state TEXT;");
 db.exec("CREATE TABLE object_round_order(object_round_id TEXT PRIMARY KEY,round_sequence INTEGER)");
 db.exec(readFileSync(new URL('../migrations/0021_web_research_staging.sql',import.meta.url),'utf8'));
 for(const u of ['u1','u2'])db.prepare("INSERT INTO users(id,status,username,username_normalized,created_at,updated_at) VALUES(?,'ACTIVE',?,?,0,0)").run(u,u,u);
 const hash='a'.repeat(64);
 db.prepare("INSERT INTO artifacts VALUES(?, 'storage','PACKET_ARCHIVE','application/zip',42,0)").run(hash);
 db.prepare("INSERT INTO source_receipts(id,source,survey,source_object_id,trigger_candid,trigger_jd,live_filter_version,live_filter_sha256,protocol_version,receipt_artifact_sha256,snapshot_artifact_sha256,fetched_at,created_at) VALUES('receipt','BABAMUL','ZTF','ZTFfixture','1',1,'v','h','cloud-analysis-protocol-v3',?,?,0,0)").run(hash,hash);
 db.exec("INSERT INTO object_rounds(id,source_receipt_id,source,survey,source_object_id,protocol_version,state,created_at) VALUES('r','receipt','BABAMUL','ZTF','ZTFfixture','cloud-analysis-protocol-v3','ACTIVE',0); INSERT INTO object_round_order VALUES('r',1)");
 db.prepare("INSERT INTO scientific_bundles(object_round_id,packet_id,packet_content_sha256,packet_archive_sha256,packet_manifest_sha256,sso_evidence_sha256,sso_summary_sha256,protocol_manifest_sha256,state,created_at) VALUES('r','agpkt_1234567890abcdef','content',?,?,?,?,?,'READY',0)").run(...Array(5).fill(hash));
 const router=new Router();
 const env={ENVIRONMENT:'test',WEB_RESEARCH_STAGING_ENABLED:'true',ASSIGNMENT_ISSUANCE_ENABLED:'false',CURRENT_ANALYSIS_PROTOCOL_VERSION:'cloud-analysis-protocol-v3',DB:adapter(db)};
 let user='u1',csrf=true,legal=true;
 registerWebResearchRoutes(router,{async principal(){if(!user)throw new ApiError(401,'AUTH','Auth');return {user:{id:user}}},async mutation(){if(!csrf)throw new ApiError(403,'CSRF','CSRF')},async legal(){if(!legal)throw new ApiError(428,'LEGAL','Legal')},async rateLimit(){}});
 const base='/api/v1/me/web-research';
 const request=async(method,path,body)=>{const match=router.match(method,path);const req=new Request('https://stage.test'+path,{method,...(body?{body:JSON.stringify(body),headers:{'content-type':'application/json'}}:{})});return match.handler({request:req,env,params:match.params,now:1000});};
 const body={requestKey:'request_key_long_123',funding:'PLATFORM'};
 env.ENVIRONMENT='production';await assert.rejects(request('POST',base,body),e=>e.status===404);
 env.ENVIRONMENT='test';env.ASSIGNMENT_ISSUANCE_ENABLED='true';await assert.rejects(request('POST',base,body),e=>e.status===404);env.ASSIGNMENT_ISSUANCE_ENABLED='false';
 csrf=false;await assert.rejects(request('POST',base,body),e=>e.status===403);csrf=true;
 user=null;await assert.rejects(request('POST',base,body),e=>e.status===401);user='u1';
 legal=false;await assert.rejects(request('POST',base,body),e=>e.status===428);legal=true;
 await assert.rejects(request('POST',base,{...body,roundId:'r'}),e=>e.status===400);
 const res=await request('POST',base,body);assert.equal(res.status,202);const first=await res.json();assert.equal(first.balance,3);assert.equal(first.job.phase,'QUEUED');
 const retry=await (await request('POST',base,body)).json();assert.equal(retry.job.id,first.job.id);assert.equal(retry.balance,3);
 user='u2';assert.deepEqual((await (await request('GET',base)).json()).jobs,[]);
 await assert.rejects(request('POST',base+'/'+first.job.id+'/cancel'),e=>e.status===404);
 await assert.rejects(request('POST',base,{...body,requestKey:'request_key_long_456'}),e=>e.code==='NO_ELIGIBLE_CANDIDATE');
 user='u1';const cancelled=await (await request('POST',base+'/'+first.job.id+'/cancel')).json();assert.equal(cancelled.job.phase,'CANCELLED');assert.equal(cancelled.balance,4);
 }finally{db.close()}
});

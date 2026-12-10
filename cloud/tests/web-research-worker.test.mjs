import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WebResearchAdmission} from '../runner-js/web-research-admission.mjs';
import {runResearchTurn} from '../runner-js/web-research-turn.mjs';
import {makeResearchBundleLoader} from '../runner-js/web-research-bundle-loader.mjs';
import {makeResponsesResearchModel,makeFundedResearchModel} from '../runner-js/web-research-model.mjs';
import {makeVerifiedBundleTools} from '../runner-js/web-verified-bundle-tools.mjs';
import {sha256Hex} from '../runner-js/json.mjs';
import {restore} from '../runner-js/web-scientific-controller.mjs';
import {WebResearchVault} from '../runner-js/web-research-vault.mjs';
import {SqliteD1Database} from './support/sqlite-d1.mjs';
const dir=mkdtempSync(join(tmpdir(),'worker-'));
import {WebResearchRepository} from '../dist/db/web-research-repository.js';
function adapter(db){return {prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)??null},async run(){return {success:true,meta:{changes:db.prepare(sql).run(...args).changes}}}}}}}}}
const enc=x=>new TextEncoder().encode(JSON.stringify(x));
test('queued->terminal across wake-ups, owner/legal recheck, real request shape, fixture verifier',async()=>{
 const db=new DatabaseSync(':memory:');try{
 for(const f of ['../migrations/0001_identity_and_node_sessions.sql','../migrations/0002_scientific_workflow_foundation.sql','../migrations/0019_web_research.sql','../migrations/0020_web_research_admission.sql'])db.exec(readFileSync(new URL(f,import.meta.url),'utf8'));
 db.exec("INSERT INTO users(id,status,username,username_normalized,created_at,updated_at) VALUES('u','ACTIVE','user','user',0,0); INSERT INTO auth_identities(id,user_id,provider,subject_hash,status,created_at,last_seen_at) VALUES('i','u','CHATGPT_SITES','hash','ACTIVE',0,0); INSERT INTO legal_acceptances(id,user_id,document_type,document_version,identity_id,accepted_at) VALUES('t','u','TERMS','v','i',0),('p','u','PRIVACY','v','i',0)");
 const kinds=['PACKET_ARCHIVE','PACKET_MANIFEST','SSO_EVIDENCE','SSO_SUMMARY','PROTOCOL_MANIFEST'];const stored=new Map(),hashes=[];
 for(const kind of kinds){const bytes=enc({kind}),sha256=await sha256Hex(bytes);hashes.push(sha256);const row={sha256,artifact_kind:kind,media_type:'application/json',byte_length:bytes.length};stored.set(sha256,{row,bytes});db.prepare("INSERT INTO artifacts VALUES(?,?,?,?,?,0)").run(sha256,'stored:'+sha256,kind,row.media_type,bytes.length)}
 const packetId='agpkt_1234567890abcdef',roundId='round';
 db.prepare("INSERT INTO source_receipts(id,source,survey,source_object_id,trigger_candid,trigger_jd,live_filter_version,live_filter_sha256,protocol_version,receipt_artifact_sha256,snapshot_artifact_sha256,fetched_at,created_at) VALUES('receipt','BABAMUL','ZTF','ZTFfixture','1',1,'v','h','v3',?,?,0,0)").run(hashes[0],hashes[0]);
 db.prepare("INSERT INTO object_rounds(id,source_receipt_id,source,survey,source_object_id,protocol_version,state,created_at) VALUES(?,'receipt','BABAMUL','ZTF','ZTFfixture','v3','ACTIVE',0)").run(roundId);
 db.prepare("INSERT INTO scientific_bundles(object_round_id,packet_id,packet_content_sha256,packet_archive_sha256,packet_manifest_sha256,sso_evidence_sha256,sso_summary_sha256,protocol_manifest_sha256,state,created_at) VALUES(?,?,'content',?,?,?,?,?,'READY',0)").run(roundId,packetId,...hashes);
 const d1=adapter(db),admission=new WebResearchAdmission(d1),repository=new WebResearchRepository(d1);
 const job=await admission.start({userId:'u',requestKey:'request_key_1234567',roundId,funding:'PLATFORM',now:1000});let now=1001;
 const clock=()=>now++,loader=makeResearchBundleLoader({db:d1,readArtifact:async h=>stored.get(h),protocolVersion:'v3',manifestHash:hashes[4],termsVersion:'v',privacyVersion:'v',clock});
 const packetTools=makeVerifiedBundleTools({loadBundle:(_id,args)=>loader.load(args),verifyBundle:async ({bundle,artifacts})=>{assert.equal(artifacts.size,5);return bundle},readZip:async()=>new Map([['packet.json',enc({packet_id:packetId,snapshot:{cutoff_jd:2461042}})],['timeline/epoch_metrics.json',enc({time_basis:'absolute_jd',epochs:[{jd:2461041,band:'g',magpsf:18.1,sigmapsf:0.1,isdiffpos:true,snr_psf:10}]})]])});
 // Minimal fixture intentionally predates scientific summary verification;
 // full verified preflight is exercised with real bundles in its own suite.
 const tools={execute:packetTools.execute};
 let calls=0;
 const model=makeResponsesResearchModel({apiKey:'fixture-only',fetcher:async(url,request)=>{assert.equal(url,'https://api.openai.com/v1/responses');const body=JSON.parse(request.body);assert.equal(body.model,'gpt-6.1-terra');assert.equal(body.reasoning.effort,'medium');assert.equal(body.store,false);assert.equal(body.max_output_tokens,2048);const state=JSON.parse(body.input[1].content);assert(!JSON.stringify(body.input).includes('fixture-only'));calls++;
 let decision;if(calls===1)decision={kind:'tool',tool:'photometry',purpose:'epochs',question:'Brightness history?',hypothesis:'Possible transient',expectedEvidence:'Selected observed epochs'};else{assert.equal(state.evidence[0].data.epochs[0].magpsf,18.1);decision={kind:'finish',action:'WATCH',evidenceIds:[state.evidence[0].id],rationale:'One selected epoch',limitation:'Incomplete light curve',revisitBy:'2027-01-01T00:00:00Z',flipCondition:'Additional epochs establish trend'};}
 return new Response(JSON.stringify({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(decision)}]}]}),{status:200});
 }});
 const args={repository,owner:'worker',clock,model,tools,authorize:loader.authorize};
 assert.equal((await runResearchTurn(args)).status,'WAITING_TOOL');
 assert.equal((await runResearchTurn({...args,owner:'worker2'})).status,'RUNNING');
 assert.equal((await runResearchTurn({...args,owner:'worker3'})).status,'COMPLETE');
 const row=db.prepare("SELECT * FROM web_research_jobs WHERE id=?").get(job.id);
 assert.equal(row.model_calls,2);assert.equal((await restore(JSON.parse(row.snapshot))).report.action,'WATCH');
 const vaultD1=Object.create(SqliteD1Database.prototype);vaultD1.database=db;
 const vault=new WebResearchVault(vaultD1,'aa'.repeat(32));
 const credentialId=await vault.add('u','sk-fixture_'+'x'.repeat(30),1100);
 const priorBalance=await admission.balance('u');
 const byok=await admission.start({userId:'u',requestKey:'request_key_byok_123456',roundId,funding:'BYOK',credentialId,now:1100});
 assert.equal(await admission.balance('u'),priorBalance);
 await vault.revoke('u');
 assert.equal((await runResearchTurn(args)).status,'FAILED');
 assert.equal(calls,2);
 assert.equal(db.prepare('SELECT model_calls FROM web_research_jobs WHERE id=?').get(byok.id).model_calls,0);
 // Exercise the actual BYOK model adapter against the durable admission and vault.
 const replacementKey='sk-fixture_'+ 'b'.repeat(30);
 const replacementCredential=await vault.add('u',replacementKey,1101);
 const funded=await admission.start({userId:'u',requestKey:'request_key_byok_live_adapter',roundId,funding:'BYOK',credentialId:replacementCredential,now:1101});
 let byokCalls=0;
 const fundedModel=makeFundedResearchModel({loader,vault,platformKey:'unused-platform-fixture',platformProvider:'OPENAI',fetcher:async(url,req)=>{
   assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(req.headers.authorization,'Bearer '+replacementKey);
   const body=JSON.parse(req.body);assert(!JSON.stringify(body.input).includes(replacementKey));assert(!JSON.stringify(body.input).includes('unused-platform-fixture'));assert.equal(body.store,false);
   byokCalls++;const state=JSON.parse(body.input[1].content);
   const decision=byokCalls===1?{kind:'tool',tool:'photometry',purpose:'epochs',question:'Brightness?',hypothesis:'Possible transient',expectedEvidence:'Epochs'}:{kind:'finish',action:'WATCH',evidenceIds:[state.evidence[0].id],rationale:'One selected epoch',limitation:'Incomplete light curve',revisitBy:'2027-01-01T00:00:00Z',flipCondition:'Additional epochs establish trend'};
   return Response.json({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(decision)}]}]});
 }});
 now=1102;
 const fundedArgs={...args,model:fundedModel};
 assert.equal((await runResearchTurn(fundedArgs)).status,'WAITING_TOOL');
 assert.equal((await runResearchTurn({...fundedArgs,owner:'byok2'})).status,'RUNNING');
 assert.equal((await runResearchTurn({...fundedArgs,owner:'byok3'})).status,'COMPLETE');
 assert.equal(byokCalls,2);assert.equal(await admission.balance('u'),priorBalance);
 assert.equal(db.prepare('SELECT model_calls FROM web_research_jobs WHERE id=?').get(funded.id).model_calls,2);
 const next=await admission.start({userId:'u',requestKey:'request_key_7654321',roundId,funding:'PLATFORM',now:1100});
 db.exec("UPDATE users SET status='BLOCKED' WHERE id='u'");
 assert.equal((await runResearchTurn(args)).status,'FAILED');assert.equal(calls,2);
 assert.equal(db.prepare('SELECT phase FROM web_research_jobs WHERE id=?').get(next.id).phase,'FAILED');
 }finally{db.close()}
});
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}));

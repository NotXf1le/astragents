// Isolated local preview only. No external provider calls, no production data.
import {randomUUID,randomBytes} from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {startLocalDevServer} from './local-dev-server.mjs';
import {buildRecordedBundleFixture,FIXTURE_CREATED_AT,FIXTURE_TRIGGER_CANDID,FIXTURE_SNAPSHOT_JD} from '../tests/support/runner-fixture.mjs';
import {sha256Hex} from '../runner-js/json.mjs';
import {makeResearchBundleLoader} from '../runner-js/web-research-bundle-loader.mjs';
import {buildVerifiedBundleTools} from '../runner-js/web-verified-bundle-tools.mjs';
import {runResearchTurn} from '../runner-js/web-research-turn.mjs';
import {WebResearchRepository} from '../dist/db/web-research-repository.js';
import {ArtifactService} from '../dist/services/artifact-service.js';
import {ScientificRepository} from '../dist/db/scientific-repository.js';
const root=fileURLToPath(new URL('../../',import.meta.url));
const fixture=await buildRecordedBundleFixture();
const manifestHash=await sha256Hex(fixture.artifacts.get('PROTOCOL_MANIFEST'));
const values={ENVIRONMENT:'development',CURRENT_TERMS_VERSION:'fixture-v1',CURRENT_PRIVACY_VERSION:'fixture-v1',CURRENT_ANALYSIS_PROTOCOL_VERSION:'cloud-analysis-protocol-v3',CURRENT_PROTOCOL_MANIFEST_SHA256:manifestHash,MINIMUM_WINDOWS_VERSION:'0.4.0-alpha.1',WEB_RESEARCH_STAGING_ENABLED:'true',DEV_AUTH_EMAIL:'web-preview@example.test',DEV_AUTH_FULL_NAME:'Preview Astronomer'};
for(const key of ['AUTH_SUBJECT_PEPPER','NODE_REFRESH_PEPPER','NODE_ACCESS_TOKEN_SECRET','RECOVERY_CODE_PEPPER','CSRF_SIGNING_KEY','RATE_LIMIT_PEPPER','ADMIN_API_TOKEN','RUNNER_API_TOKEN','CF_ACCESS_CLIENT_ID','CF_ACCESS_CLIENT_SECRET'])values[key]=randomBytes(32).toString('hex');
const stateDirectory=await mkdtemp(join(tmpdir(),'astragents-web-preview-'));
const runtime=await startLocalDevServer({host:'127.0.0.1',port:Number(process.env.ASTRAGENTS_PREVIEW_PORT??8790),stateDirectory,envValues:values});
const db=runtime.db.database;
const now=Math.floor(Date.now()/1000);
const repo=new ScientificRepository(runtime.db);
const artifactService=new ArtifactService({ARTIFACTS:runtime.artifacts},repo);
const put=async(kind,bytes)=>artifactService.putBytes({kind,bytes,now,mediaType:['PACKET_ARCHIVE','SSO_EVIDENCE','SOURCE_SNAPSHOT'].includes(kind)?'application/zip':kind==='PACKET_MANIFEST'?'text/plain':'application/json'});
const hashes={};
for(const [kind,bytes] of fixture.artifacts)hashes[kind]=(await put(kind,bytes)).sha256;
const receipt=(await put('SOURCE_RECEIPT',new TextEncoder().encode(JSON.stringify({fixture:true})))).sha256;
const snapshot=(await put('SOURCE_SNAPSHOT',fixture.snapshot.zipBytes)).sha256;
const source= randomUUID(), round=randomUUID(), createdAt=Math.floor(Date.parse(FIXTURE_CREATED_AT)/1000);
db.prepare(`INSERT INTO source_receipts(id,source,survey,source_object_id,object_fingerprint,trigger_candid,trigger_jd,live_filter_version,live_filter_sha256,protocol_version,receipt_artifact_sha256,snapshot_artifact_sha256,fetched_at,created_at) VALUES(?,'BABAMUL','ZTF',?,?,?,?, 'fixture',?,'cloud-analysis-protocol-v3',?,?,?,?)`).run(source,fixture.full.objectId,fixture.objectFingerprint,FIXTURE_TRIGGER_CANDID,FIXTURE_SNAPSHOT_JD,'a'.repeat(64),receipt,snapshot,createdAt,createdAt);
db.prepare(`INSERT INTO object_rounds(id,source_receipt_id,source,survey,source_object_id,object_fingerprint,protocol_version,state,created_at) SELECT ?,id,source,survey,source_object_id,object_fingerprint,protocol_version,'ACTIVE',? FROM source_receipts WHERE id=?`).run(round,createdAt,source);
db.prepare('INSERT INTO object_round_order(object_round_id) VALUES(?)').run(round);
db.prepare(`INSERT INTO scientific_bundles(object_round_id,packet_id,packet_content_sha256,packet_archive_sha256,packet_manifest_sha256,sso_evidence_sha256,sso_summary_sha256,protocol_manifest_sha256,state,created_at) VALUES(?,?,?,?,?,?,?,?,'READY',?)`).run(round,fixture.packetResult.packetId,fixture.packetResult.contentSha256,hashes.PACKET_ARCHIVE,hashes.PACKET_MANIFEST,hashes.SSO_EVIDENCE,hashes.SSO_SUMMARY,hashes.PROTOCOL_MANIFEST,createdAt);
const auth=await fetch(runtime.origin+'/api/v1/auth/context');
const context=await auth.json();
const cookie=auth.headers.get('set-cookie').split(';')[0];
const registered=await fetch(runtime.origin+'/api/v1/registrations',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':context.csrfToken,cookie,origin:runtime.origin},body:JSON.stringify({username:'preview_agent',displayName:'Preview Astronomer',termsVersion:values.CURRENT_TERMS_VERSION,privacyVersion:values.CURRENT_PRIVACY_VERSION})});
if(!registered.ok)throw new Error('PREVIEW_REGISTRATION_FAILED');
const clock=()=>Math.floor(Date.now()/1000);
const loader=makeResearchBundleLoader({db:runtime.db,readArtifact:async hash=>{const row=await repo.findArtifact(hash);return {row,bytes:await artifactService.read(row)}},protocolVersion:values.CURRENT_ANALYSIS_PROTOCOL_VERSION,manifestHash,termsVersion:values.CURRENT_TERMS_VERSION,privacyVersion:values.CURRENT_PRIVACY_VERSION,clock});
const tools=await buildVerifiedBundleTools((_id,args)=>loader.load(args));
const model={async decide({state}){
 if(!state.attempted.includes('photometry:epochs'))return {kind:'tool',tool:'photometry',purpose:'epochs',question:'What is the observed brightness history?',hypothesis:'Possible changing transient',expectedEvidence:'Selected alert epochs'};
 // The recorded fixture has no queryable SkyBoT epochs. Inspect the actual
 // trigger morphology instead of repeatedly requesting an inapplicable check.
 if(!state.attempted.includes('stamps:morphology'))return {kind:'tool',tool:'stamps',purpose:'morphology',question:'Can measured trigger morphology corroborate the artifact?',hypothesis:'Subtraction artifact',expectedEvidence:'Verified numeric stamp measurements and limitations'};
 const complete=state.evidence.filter(e=>e.status==='COMPLETE');
 if(!complete.length)return {kind:'insufficient',limitation:'No verified evidence in recorded fixture.'};
 return {kind:'finish',action:'LIKELY_ARTIFACT',rationale:'Recorded fixture contains verified terminal image-artifact indicators.',limitation:'This is a deterministic demonstration, not a live model result.',evidenceIds:complete.map(e=>e.id)};
}};
let busy=false;
const timer=setInterval(async()=>{
 if(busy)return;busy=true;
 try{const result=await runResearchTurn({repository:new WebResearchRepository(runtime.db),owner:'local-preview:'+randomUUID(),clock,model,tools,authorize:loader.authorize,onDiagnostic:event=>console.log('preview diagnostic',event.code)});if(result.status!=='IDLE')console.log('preview turn',result.status);}
 catch(error){console.error('preview turn failed',error instanceof Error?error.message:'unknown');}finally{busy=false;}
},Number(process.env.ASTRAGENTS_PREVIEW_TICK_MS??8000));
console.log('RECORDED FIXTURE PREVIEW '+runtime.origin+'/research');
async function close(){clearInterval(timer);while(busy)await new Promise(resolve=>setTimeout(resolve,50));await runtime.close();await rm(stateDirectory,{recursive:true,force:true});process.exit(0)}
process.on('SIGTERM',close);process.on('SIGINT',close);

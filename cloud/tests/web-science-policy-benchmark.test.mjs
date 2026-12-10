// Offline paired policy benchmark: one synthetic recorded alert packet, no provider calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildRecordedBundleFixture,FIXTURE_CREATED_AT,FIXTURE_TRIGGER_CANDID,FIXTURE_SNAPSHOT_JD } from './support/runner-fixture.mjs';
import { buildLiveEvidenceArtifacts } from '../runner-js/live-evidence.mjs';
import { scientificResources } from '../runner-js/scientific-resources.generated.mjs';
import { verifyCloudScientistSessionBytes } from '../runner-js/scientist-replay.mjs';
import { buildVerifiedBundleTools,WEB_RESEARCH_TESTS } from '../runner-js/web-verified-bundle-tools.mjs';
import { createResearch,propose,recordTool,checkpoint,restore,exhaust } from '../runner-js/web-scientific-controller.mjs';
import { readBoundedZip } from '../runner-js/zip.mjs';
import { parseJsonBytes,sha256Hex,stableJson } from '../runner-js/json.mjs';

const setup=async()=>{
 const fixture=await buildRecordedBundleFixture({historyNormalization:'legacy-history-v0'}),items=[];
 for(const [kind,bytes] of fixture.artifacts)items.push({kind,sha256:await sha256Hex(bytes),byte_length:bytes.length,media_type:['PACKET_ARCHIVE','SSO_EVIDENCE'].includes(kind)?'application/zip':kind==='PACKET_MANIFEST'?'text/plain':'application/json'});
 const bundle={schema_version:'cloud-scientific-bundle-v2',object_round_id:'11111111-1111-4111-8111-111111111111',packet_id:fixture.packetResult.packetId,packet_content_sha256:fixture.packetResult.contentSha256,protocol_version:'cloud-analysis-protocol-v3',trigger_candid:FIXTURE_TRIGGER_CANDID,created_at_utc:FIXTURE_CREATED_AT,artifacts:items};
 const state=createResearch({id:'recorded-policy-benchmark',objectId:bundle.packet_id,packetHash:items.find(a=>a.kind==='PACKET_ARCHIVE').sha256,cutoff:'2026-09-15T00:00:00Z',maxSteps:WEB_RESEARCH_TESTS.length+1});
 return {fixture,bundle,state,tools:await buildVerifiedBundleTools(async()=>({bundle,artifacts:fixture.artifacts}))};
};
const toolDecision=key=>{const [tool,purpose]=key.split(':');return {kind:'tool',tool,purpose,question:'Can the candidate be distinguished from an artifact?',hypothesis:'Possible subtraction artifact',expectedEvidence:'Test outcome and limitations'};};
async function useTool(state,key,execute){
 state=propose(state,state.revision,toolDecision(key));
 const result=await execute({state,pending:state.pending});
 state=recordTool(state,state.revision,state.pending.id,result);
 return restore(await checkpoint(state));
}
const report=(action,evidenceIds)=>({kind:'finish',action,evidenceIds,rationale:'Review the recorded candidate measurements and policy findings.',limitation:'Recorded fixture only; no independent astrophysical ground truth.',revisitBy:'2026-09-16T00:00:00Z',flipCondition:'Additional clean, independent observations'});

test('0.4 archived result and deterministic claims agree on the recorded trigger',async t=>{
 const {fixture,state}=await setup();
 const legacy=await buildLiveEvidenceArtifacts({packet:fixture.packetResult.packet,packetFiles:fixture.packetResult.files,verification:fixture.deterministic,policy:scientificResources.liveEvidence});
 assert.equal(legacy.preflight.status,'READY');
 const terminals=legacy.evidence.evidence_items.filter(item=>scientificResources.liveScientist.terminal_artifact_claim_codes.includes(item.claim_code)&&item.origin==='ASTRAGENTS_DETERMINISTIC'&&item.reliability==='VALID'&&item.conclusion==='SUPPORTS').map(x=>x.claim_code).sort();
 assert.deepEqual(terminals,['TRIGGER_CENTRAL_BAD_PIXELS_PRESENT','TRIGGER_CENTRAL_MASK_CONTAMINATION']);
 const saved=JSON.parse(await readFile(new URL('./fixtures/scientist-session-v3.json',import.meta.url),'utf8'));
 const bytes=Buffer.from(saved.sessionBase64,'base64');assert.equal(await sha256Hex(bytes),saved.sessionSha256);
 const members=await readBoundedZip(bytes,{maxEntries:128,maxBytes:128*1024*1024,maxEntryBytes:64*1024*1024});
 const archived=parseJsonBytes(members.get('scientist-report.json'),'archived decision');
 assert.equal(archived.result,'LIKELY_ARTIFACT');assert.equal(saved.assignment.packetId,state.objectId);assert.equal(saved.assignment.triggerCandid,FIXTURE_TRIGGER_CANDID);
 if(saved.assignment.packetArchiveSha256===state.packetHash){
  const replay=await verifyCloudScientistSessionBytes({members,assignment:saved.assignment,resources:scientificResources,ssoVerification:fixture.ssoVerification,packetContext:{packet:fixture.packetResult.packet,packetFiles:fixture.packetResult.files}});
  assert.equal(replay.report.result,'LIKELY_ARTIFACT');t.diagnostic('0.4 full archived session replay: PASS');
 }else {
  await assert.rejects(verifyCloudScientistSessionBytes({members,assignment:{...saved.assignment,packetArchiveSha256:state.packetHash},resources:scientificResources,ssoVerification:fixture.ssoVerification,packetContext:{packet:fixture.packetResult.packet,packetFiles:fixture.packetResult.files}}),/CLOUD_REPLAY_REPORT_BINDING_INVALID/);
  t.diagnostic('0.4 historical report intact, original packet archive hash mismatch rejected.');
 }
 const current=JSON.parse(await readFile(new URL('./fixtures/scientist-session-v3-current.json',import.meta.url),'utf8'));
 const currentBytes=Buffer.from(current.sessionBase64,'base64');assert.equal(await sha256Hex(currentBytes),current.sessionSha256);assert.equal(current.assignment.packetArchiveSha256,state.packetHash);
 const currentMembers=await readBoundedZip(currentBytes,{maxEntries:128,maxBytes:128*1024*1024,maxEntryBytes:64*1024*1024});
 const currentReplay=await verifyCloudScientistSessionBytes({members:currentMembers,assignment:current.assignment,resources:scientificResources,ssoVerification:fixture.ssoVerification,packetContext:{packet:fixture.packetResult.packet,packetFiles:fixture.packetResult.files}});
 assert.equal(currentReplay.report.result,'LIKELY_ARTIFACT');
 t.diagnostic('0.4 separately regenerated scripted session on exact current packet: full verified replay PASS.');
 t.diagnostic(`0.4 preflight=${legacy.preflight.status}, deterministic evidence=${legacy.evidence.evidence_items.length}, terminal claims=${terminals.join(', ')}, archived scripted result=${archived.result}`);
});

test('0.5 preserves both legacy terminal claims regardless of selected first packet tool',async t=>{
 const {state,tools}=await setup();
 for(const key of WEB_RESEARCH_TESTS){
  const s=await useTool(state,key,tools.execute),e=s.evidence[0];
  assert.equal(e.status,'COMPLETE');assert(e.verifiedFacts.includes('PACKET_POLICY_CHECKED'));assert(e.verifiedFacts.includes('TERMINAL_ARTIFACT'));
  assert.equal(await sha256Hex(stableJson(e.data)), e.sha256);
  assert.deepEqual(e.data.packetAssessment.claims.filter(x=>x.claimCode.startsWith('TRIGGER_CENTRAL')).map(x=>x.claimCode).sort(),['TRIGGER_CENTRAL_BAD_PIXELS_PRESENT','TRIGGER_CENTRAL_MASK_CONTAMINATION']);
  assert.equal(e.data.packetAssessment.sourceSha256,state.packetHash);assert.equal(e.data.packetAssessment.trigger.jd,FIXTURE_SNAPSHOT_JD);
  assert(e.data.packetAssessment.claims.every(x=>x.provenance.source_ids.length>0));
  assert.equal(propose(s,s.revision,report('LIKELY_ARTIFACT',[e.id])).report.action,'LIKELY_ARTIFACT');
  assert.throws(()=>propose(s,s.revision,report('WATCH',[e.id])),/TERMINAL_ARTIFACT_PRECEDENCE_REQUIRED/);
  assert.throws(()=>propose(s,s.revision,report('KNOWN_OBJECT',[e.id])),/TERMINAL_ARTIFACT_PRECEDENCE_REQUIRED/);
  t.diagnostic(`${key}: terminal policy present, hashed, accepted LIKELY_ARTIFACT; conflicting report rejected`);
 }
});

test('all recorded COMPLETE accesses do not imply astronomical follow-up eligibility',async t=>{
 const {state,tools}=await setup();let s=state;
 for(const key of WEB_RESEARCH_TESTS)s=await useTool(s,key,tools.execute);
 const motion=s.evidence.find(x=>x.test.purpose==='motion'),sso=s.evidence.find(x=>x.test.purpose==='known_match'),photometry=s.evidence.find(x=>x.test.purpose==='epochs');
 assert.equal(s.evidence.every(e=>e.status==='COMPLETE'),true);
 assert.equal(motion.data.fit.reliability,'LIMITED');assert(!motion.verifiedFacts.includes('MOTION_STATIONARY_RELIABLE'));
 assert.equal(sso.data.conclusion,'INDETERMINATE');assert(!sso.verifiedFacts.includes('SSO_NO_ELIGIBLE_MATCH'));
 const history=s.evidence.find(x=>x.test.purpose==='onset');
 assert.equal(history.data.cutoffJd,FIXTURE_SNAPSHOT_JD);
 assert.equal(history.data.history.length,4);
 assert(history.data.history.every(x=>x.provenance.source_ids.length>0));
 assert(history.data.history.some(x=>x.claimCode==='TEMPORAL_EPISODE_MODEL_COMPARISON'));
 assert.equal(photometry.data.epochs.length,2);assert(photometry.data.epochs.every(x=>x.jd<=FIXTURE_SNAPSHOT_JD));
 assert.throws(()=>propose(s,s.revision,report('FOLLOW_UP_CANDIDATE',s.evidence.map(x=>x.id))),/TERMINAL_ARTIFACT_PRECEDENCE_REQUIRED/);
 const partial=propose(s,s.revision,{kind:'insufficient',limitation:'The packet is contaminated and external association is unresolved.'});
 assert.equal(partial.phase,'PARTIAL');assert.equal(partial.report.evidenceIds.length,WEB_RESEARCH_TESTS.length);assert.equal(partial.report.action,undefined);
 assert.match(exhaust(s,s.revision).report.limitation,/budget exhausted/);
 t.diagnostic('All retrievals COMPLETE; motion LIMITED; SkyBoT INDETERMINATE; no FOLLOW_UP; PARTIAL remains available.');
});

test('neutral synthetic controller test: completion count alone never licenses FOLLOW_UP',async()=>{
 const state=createResearch({id:'neutral-stub',objectId:'neutral',packetHash:'b'.repeat(64),cutoff:'2026-09-15T00:00:00Z',maxSteps:WEB_RESEARCH_TESTS.length+1});
 let s=state;
 for(const key of WEB_RESEARCH_TESTS)s=await useTool(s,key,async({state,pending})=>{
  const data={stub:true,test:pending.tool+':'+pending.purpose};return {status:'COMPLETE',artifact:{id:'neutral-'+state.stepsUsed,objectId:state.objectId,packetHash:state.packetHash,availableAt:state.cutoff,verifiedFacts:['OTHER'],sha256:await sha256Hex(stableJson(data)),data}};
 });
 assert.throws(()=>propose(s,s.revision,report('FOLLOW_UP_CANDIDATE',s.evidence.map(x=>x.id))),/FOLLOW_UP_SCIENTIFIC_EVIDENCE_REQUIRED/);
 assert.equal(propose(s,s.revision,report('WATCH',[s.evidence[0].id])).phase,'COMPLETE');
});

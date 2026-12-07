import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {buildRecordedBundleFixture,FIXTURE_TRIGGER_CANDID,FIXTURE_CREATED_AT,FIXTURE_SNAPSHOT_JD} from './support/runner-fixture.mjs';
import {buildVerifiedBundleTools} from '../runner-js/web-verified-bundle-tools.mjs';
import {createResearch,propose,recordTool} from '../runner-js/web-scientific-controller.mjs';
import {sha256Hex,stableJson} from '../runner-js/json.mjs';

test('web scientific tools reuse the real packet and SkyBoT replay verifier',async()=>{
 const fixture=await buildRecordedBundleFixture();
 const items=[];
 for(const [kind,bytes] of fixture.artifacts)items.push({kind,sha256:await sha256Hex(bytes),byte_length:bytes.length,media_type:['PACKET_ARCHIVE','SSO_EVIDENCE'].includes(kind)?'application/zip':kind==='PACKET_MANIFEST'?'text/plain':'application/json'});
 const bundle={schema_version:'cloud-scientific-bundle-v2',object_round_id:randomUUID(),packet_id:fixture.packetResult.packetId,packet_content_sha256:fixture.packetResult.contentSha256,protocol_version:'cloud-analysis-protocol-v3',trigger_candid:FIXTURE_TRIGGER_CANDID,created_at_utc:FIXTURE_CREATED_AT,artifacts:items};
 const packetHash=items.find(a=>a.kind==='PACKET_ARCHIVE').sha256;
 const state={id:randomUUID(),objectId:bundle.packet_id,packetHash,cutoff:'2026-09-15T00:00:00Z'};
 let artifacts=fixture.artifacts;
 const tools=await buildVerifiedBundleTools(async()=>({bundle,artifacts}));
 const photometry=await tools.execute({state,pending:{tool:'photometry',purpose:'epochs'}});
 assert.equal(photometry.status,'COMPLETE');
 assert.equal(photometry.artifact.data.epochs.length,2);
 assert(photometry.artifact.data.epochs.every(e=>e.jd<=FIXTURE_SNAPSHOT_JD));
 const sso=await tools.execute({state,pending:{tool:'solar_system',purpose:'known_match'}});
 assert.equal(sso.status,'COMPLETE');
 assert(sso.artifact.verifiedFacts.includes('TERMINAL_ARTIFACT'));
 assert(!sso.artifact.verifiedFacts.includes('SSO_NO_ELIGIBLE_MATCH'));
 assert(!sso.artifact.verifiedFacts.includes('EXPLANATORY_ASSOCIATION'));
 assert.notEqual(sso.artifact.id,photometry.artifact.id);
 const motion=await tools.execute({state,pending:{tool:'solar_system',purpose:'motion'}});
 assert.equal(motion.status,'COMPLETE');
 assert.equal(motion.artifact.data.pointer,'timeline/motion_fit.json#');
 assert(motion.artifact.data.fit.limitations.includes('FEWER_THAN_THREE_ASTROMETRIC_EPOCHS'));
 const morphology=await tools.execute({state,pending:{tool:'stamps',purpose:'morphology'}});
 assert.equal(morphology.status,'COMPLETE');
 assert.equal(morphology.artifact.data.epochs.length,2);
 assert(morphology.artifact.data.epochs.every(e=>e.jd<=FIXTURE_SNAPSHOT_JD&&Object.hasOwn(e,'dipole_score')));
 for(const a of [motion.artifact,morphology.artifact]) {
  assert.equal(await sha256Hex(stableJson(a.data)),a.sha256);
  assert(a.verifiedFacts.includes('TERMINAL_ARTIFACT'));
  assert(a.verifiedFacts.includes('PACKET_POLICY_CHECKED'));
 }
 assert.notEqual(motion.artifact.id,morphology.artifact.id);
 for(const pending of [{tool:'solar_system',purpose:'motion'},{tool:'stamps',purpose:'morphology'}]){
  assert.equal((await tools.execute({state:{...state,cutoff:'2020-01-01T00:00:00Z'},pending})).status,'INVALID');
 }
 assert.equal((await tools.execute({state,pending:{tool:'catalog',purpose:'association'}})).status,'UNAVAILABLE');
 let research=createResearch(state);
 const decision={kind:'tool',tool:'solar_system',purpose:'motion',question:'Motion?',hypothesis:'Moving source',expectedEvidence:'Motion fit'};
 research=propose(research,research.revision,decision);
 research=recordTool(research,research.revision,research.pending.id,motion);
 assert.throws(()=>propose(research,research.revision,decision),/DUPLICATE_TEST/);
 assert.throws(()=>propose(research,research.revision,{kind:'finish',action:'KNOWN_OBJECT',evidenceIds:[motion.artifact.id],rationale:'Moving',limitation:'Sparse observations'}),/TERMINAL_ARTIFACT_PRECEDENCE_REQUIRED/);
 artifacts=new Map(fixture.artifacts);const changed=new Uint8Array(artifacts.get('PACKET_ARCHIVE'));changed[20]^=1;artifacts.set('PACKET_ARCHIVE',changed);
 await assert.rejects(tools.execute({state,pending:{tool:'photometry',purpose:'epochs'}}),/ARTIFACT_HASH_MISMATCH/);
});

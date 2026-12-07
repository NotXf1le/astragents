import test from 'node:test';
import assert from 'node:assert/strict';
import {makeRunnerFixture,FIXTURE_SECRET} from './support/runner-fixture.mjs';
import {buildPacket} from '../runner-js/packet.mjs';
import {verifySciencePacket} from '../runner-js/verifier.mjs';
import {planSsoQueries} from '../runner-js/sso-acquisition.mjs';
import {parseJsonBytes} from '../runner-js/json.mjs';
test('offline archival benchmark has no verified Babamul provider provenance or queryable SSO coordinates',async()=>{
 const f=makeRunnerFixture(),p=f.packetParameters;
 const built=await buildPacket({objectId:p.object_id,snapshotJd:p.snapshot_jd,triggerCandid:p.trigger_candid,providerClient:f.provider,secret:FIXTURE_SECRET,archiveSource:true,knownHistoryPartialReasons:['ARCHIVE_PRESELECTED_ALERTS_ONLY'],decisionStartedAtUtc:p.decision_started_at_utc});
 const assoc=parseJsonBytes(built.files.get('timeline/association_epoch_index.json'));
 const matrix=parseJsonBytes(built.files.get('context/embedded_field_availability.json'));
 assert.equal(assoc.source.api,'offline_alerce_avro_preselected_alerts');assert.equal(assoc.source.client_version,null);
 assert.equal(matrix.client_distribution,'archival_alerce_avro');assert.equal(matrix.ztf_candidate_schema_version,null);
 assert(assoc.epochs.every(e=>e.coordinate_frame==='unverified'&&e.ztf_candidate_schema_version===null));
 assert.equal(planSsoQueries(assoc,p.trigger_candid).planned.length,0);
 assert.equal((await verifySciencePacket(built.files)).status,'PASS');
});

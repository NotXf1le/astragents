import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPacket, photometryRow, HISTORY_NORMALIZATION_VERSION, LEGACY_HISTORY_NORMALIZATION } from '../runner-js/packet.mjs';
import { dedupePhotometryRows } from '../runner-js/timeline.mjs';
import { forcedContext } from '../runner-js/episode-context.mjs';
import { verifySciencePacket } from '../runner-js/verifier.mjs';
import { parseJsonBytes } from '../runner-js/json.mjs';
import { makeRunnerFixture, FIXTURE_SECRET } from './support/runner-fixture.mjs';

test('native ZTF v4.02 fields retain band and explicit DN units without legacy aliasing', () => {
  const point = {jd:99,fid:3,rcid:0,forcediffimflux:-484.95,forcediffimfluxunc:75.65,magzpsci:25.4,magzpsciunc:0.02,rfid:7,procstatus:'0'};
  const row = photometryRow(point,{source:'forced'});
  assert.equal(row.band,'i');
  assert.equal(row.rcid,0);
  assert.equal(row.forcediffimflux_dn,-484.95);
  assert.equal(row.forcediffimfluxunc_dn,75.65);
  assert.equal(row.psfFlux,null);
  assert.equal(row.psfFluxErr,null);
  assert.equal(row.procstatus,'0');
  assert.equal(row.magzpsci,25.4);
  assert.equal(photometryRow({...point,forcediffimflux:0,forcediffimfluxunc:0},{source:'forced'}).forcediffimflux_dn,0);
  assert.equal(photometryRow({...point,forcediffimflux:0,forcediffimfluxunc:0},{source:'forced'}).forcediffimfluxunc_dn,null);
  assert.equal(photometryRow({...point,forcediffimflux:NaN,forcediffimfluxunc:-999},{source:'forced'}).forcediffimflux_dn,null);
  assert.equal(photometryRow({...point,forcediffimflux:NaN,forcediffimfluxunc:-999},{source:'forced'}).forcediffimfluxunc_dn,null);
  assert.equal(photometryRow({...point,band:'g'}).band,null);
  assert.equal(photometryRow({jd:99,fid:9}).band,null);
  assert.equal(photometryRow({...point}).forcediffimflux_dn,null);
  assert.deepEqual([1,2,3].map(fid=>photometryRow({jd:99,fid}).band),['g','r','i']);
  const old = photometryRow({...point,band:'i',psfFlux:7,psfFluxErr:2},{source:'forced',historyNormalization:LEGACY_HISTORY_NORMALIZATION});
  assert.equal(old.psfFlux,7);
  assert.equal(old.psfFluxErr,2);
  assert(!Object.hasOwn(old,'forcediffimflux_dn'));
  assert.equal(photometryRow(point,{historyNormalization:LEGACY_HISTORY_NORMALIZATION}).band,null);
  const rows = dedupePhotometryRows([row,{...row},{...row,forcediffimflux_dn:1}]);
  assert.equal(rows.length,2);
  const context = forcedContext(rows,{band:'i',triggerJd:100});
  assert.equal(context.native_dn_flux_pair_count,2);
  assert.equal(context.signed_flux_measurement_count,0);
  assert.equal(context.scientific_use,'CONTEXT_ONLY_UNTIL_REFERENCE_AND_QUALITY_QUALIFIED');
});

test('native history reaches verified packet and bounds nominal onset; explicit legacy stays replayable',async()=>{
 const f=makeRunnerFixture(), p=f.packetParameters, prior=p.snapshot_jd-0.8302199;
 // Current fixture's trigger is r. Use matching fid=2, one prior wrong-band,
 // and one future record to exercise native semantics and the cutoff.
 f.full.prv_nondetections=[{jd:prior,fid:2,diffmaglim:21},{jd:p.snapshot_jd-0.1,fid:1,diffmaglim:23},{jd:p.snapshot_jd+0.1,fid:2,diffmaglim:25}];
 f.full.fp_hists=[{jd:prior,fid:2,forcediffimflux:-30,forcediffimfluxunc:3,rcid:3,rfid:10,field:12,magzpsci:25.1,procstatus:'0'},{jd:p.snapshot_jd+0.01,fid:2,forcediffimflux:500,forcediffimfluxunc:2}];
 const args={objectId:p.object_id,snapshotJd:p.snapshot_jd,triggerCandid:p.trigger_candid,providerClient:f.provider,secret:FIXTURE_SECRET,archiveSource:true,knownHistoryPartialReasons:['ARCHIVE_PRESELECTED_ALERTS_ONLY'],decisionStartedAtUtc:p.decision_started_at_utc};
 const normalized=await buildPacket(args), legacy=await buildPacket({...args,historyNormalization:LEGACY_HISTORY_NORMALIZATION});
 const episode=packet=>parseJsonBytes(packet.files.get('timeline/episode_summary.json'));
 assert.equal(normalized.packet.policy.history_normalization,HISTORY_NORMALIZATION_VERSION);
 assert(!Object.hasOwn(legacy.packet.policy,'history_normalization'));
 assert.equal((await verifySciencePacket(normalized.files)).status,'PASS');
 assert.equal((await verifySciencePacket(legacy.files)).status,'PASS');
 assert.equal(normalized.packet.counts.upper_limits,2);
 assert.equal(normalized.packet.counts.forced_photometry_measurements,1);
 assert.equal(episode(normalized).onset_constraint.state,'BOUNDED_BY_LAST_SAME_BAND_UPPER_LIMIT');
 assert.equal(episode(normalized).onset_constraint.last_upper_limit_jd,prior);
 assert.equal(episode(normalized).forced_photometry_context.native_dn_flux_pair_count,1);
 assert.equal(episode(normalized).forced_photometry_context.signed_flux_measurement_count,0);
 assert.equal(episode(legacy).onset_constraint.state,'UNBOUNDED');
 assert.equal(episode(legacy).forced_photometry_context.same_band_measurement_count,0);
 const csv=new TextDecoder().decode(normalized.files.get('timeline/forced_photometry.csv'));
 assert.match(csv,/forcediffimflux_dn,forcediffimfluxunc_dn/);
 assert(!new TextDecoder().decode(legacy.files.get('timeline/forced_photometry.csv')).includes('forcediffimflux_dn'));
 assert.notEqual(normalized.contentSha256,legacy.contentSha256);
});

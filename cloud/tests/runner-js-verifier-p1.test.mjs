import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRecordedRunnerFixture } from './support/runner-fixture.mjs';
import { buildSha256Sums } from '../runner-js/packet-integrity.mjs';
import { parseJsonBytes, jsonBytes, utf8 } from '../runner-js/json.mjs';
import { verifySciencePacket } from '../runner-js/verifier.mjs';
import { scientificResources } from '../runner-js/scientific-resources.generated.mjs';

async function packetWithMember(files, name, value) {
  const updated = new Map(files);
  updated.set(name, value);
  updated.set('SHA256SUMS', utf8(await buildSha256Sums(updated)));
  return updated;
}

test('rejects a detection ledger whose selected source is not canonical', async () => {
  const fixture = await buildRecordedRunnerFixture();
  const ledgerName = 'verification/detection_source_ledger.json';
  const ledger = parseJsonBytes(fixture.packetResult.files.get(ledgerName), 'detection ledger');
  const event = ledger.events.find((candidate) => candidate.source_record_ids.length > 1);
  assert.ok(event, 'fixture must contain a merged detection event');

  const selectedId = event.selected_source_record_id;
  const selected = ledger.records.find((record) => record.source_record_id === selectedId);
  const merged = ledger.records.find((record) => record.canonical_event_id === event.canonical_event_id
    && record.source_record_id !== selectedId);
  assert.equal(selected?.disposition, 'CANONICAL');
  assert.equal(merged?.disposition, 'MERGED_ECHO');

  const tamperedLedger = structuredClone(ledger);
  const tamperedSelected = tamperedLedger.records.find((record) => record.source_record_id === selectedId);
  const tamperedMerged = tamperedLedger.records.find((record) => record.source_record_id === merged.source_record_id);
  [tamperedSelected.disposition, tamperedMerged.disposition] = [tamperedMerged.disposition, tamperedSelected.disposition];

  const tamperedPacket = await packetWithMember(fixture.packetResult.files, ledgerName, jsonBytes(tamperedLedger));
  const result = await verifySciencePacket(tamperedPacket, scientificResources.quorum);
  assert.equal(result.status, 'FAIL');
  assert.equal(result.reproduction_pass, false);
  assert.ok(result.hard_blocks.includes('DETECTION_RECONCILIATION'));
  assert.ok(result.discrepancies.some((item) => item.code === 'DETECTION_LEDGER_INVALID'));
});

test('rejects AVAILABLE native astrometry without measurement or product evidence', async () => {
  const fixture = await buildRecordedRunnerFixture();
  const nativeName = [...fixture.packetResult.files.keys()].find((name) => name.endsWith('/native_astrometry.json'));
  assert.ok(nativeName, 'fixture must contain native astrometry evidence');
  const native = parseJsonBytes(fixture.packetResult.files.get(nativeName), 'native astrometry');
  assert.equal(native.status, 'UNAVAILABLE');

  const malformedNative = {
    ...native,
    status: 'AVAILABLE',
    limitation_codes: [],
    metadata: null,
    products: [],
    measurement: null,
    diagnostics: null,
  };
  const tamperedPacket = await packetWithMember(fixture.packetResult.files, nativeName, jsonBytes(malformedNative));
  const result = await verifySciencePacket(tamperedPacket, scientificResources.quorum);
  assert.equal(result.status, 'FAIL');
  assert.equal(result.reproduction_pass, false);
  assert.ok(result.hard_blocks.includes('NATIVE_ASTROMETRY'));
  assert.ok(result.discrepancies.some((item) => item.code === 'NATIVE_ASTROMETRY_INVALID'));
});

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  buildRecordedRunnerFixture,
  FIXTURE_OBJECT_ID,
  FIXTURE_SECRET,
} from './support/runner-fixture.mjs';
import { assembleMwArtifact, replayMwArtifact } from '../runner-js/mw-artifact.mjs';
import { acquireMwProvider } from '../runner-js/mw-acquisition.mjs';
import { scientificResources } from '../runner-js/scientific-resources.generated.mjs';
import { verifySciencePacket } from '../runner-js/verifier.mjs';
import { loadPacketSourceSnapshotBytes, replayPacketSourceSnapshot } from '../runner-js/source-snapshot.mjs';
import { readBoundedZip, writeStoredZip } from '../runner-js/zip.mjs';
import { utf8 } from '../runner-js/json.mjs';

function packetTarget(packet) {
  return {
    ra_deg: Number(packet.coordinates.ra_deg),
    dec_deg: Number(packet.coordinates.dec_deg),
    trigger_mjd: Number(packet.snapshot.cutoff_jd) - 2400000.5,
    trigger_jd: Number(packet.snapshot.cutoff_jd),
    trigger_candid: String(packet.snapshot.trigger_candid),
  };
}

function unavailable(providerId, domain) {
  return {
    providerState: {
      provider_id: providerId,
      domain,
      state: 'UNAVAILABLE',
      request_count: 1,
      response_artifacts: [],
      error_codes: ['PROVIDER_ATTEMPTS_EXHAUSTED'],
      limitation_codes: ['PROVIDER_FAILURE_IS_NEUTRAL_NOT_A_SCIENTIFIC_NEGATIVE'],
    },
    entries: [],
    files: new Map(),
  };
}

test('private JS packet vertical path records, replays, verifies, and rejects tampering', async () => {
  const fixture = await buildRecordedRunnerFixture({ secret: FIXTURE_SECRET });
  const verification = await verifySciencePacket(fixture.packetResult.files, scientificResources.quorum);
  assert.equal(verification.status, 'PASS');
  assert.equal(fixture.replayResult.packetId, fixture.packetResult.packetId);
  assert.deepEqual(fixture.replayResult.counts, fixture.packetResult.counts);

  const tamperedPacket = new Map(fixture.packetResult.files);
  const motion = tamperedPacket.get('timeline/motion_fit.json');
  tamperedPacket.set('timeline/motion_fit.json', new Uint8Array([...motion, 0x20]));
  const rejectedPacket = await verifySciencePacket(tamperedPacket, scientificResources.quorum);
  assert.equal(rejectedPacket.status, 'FAIL');
  assert.ok(rejectedPacket.hard_blocks.includes('PACKET_INTEGRITY'));

  const snapshotMembers = await readBoundedZip(fixture.snapshot.zipBytes, {
    maxEntries: 64,
    maxBytes: 64 * 1024 * 1024,
    maxEntryBytes: 16 * 1024 * 1024,
  });
  const tamperedSnapshot = new Map(snapshotMembers);
  const source = tamperedSnapshot.get('source.json');
  tamperedSnapshot.set('source.json', new Uint8Array([...source, 0x20]));
  await assert.rejects(
    loadPacketSourceSnapshotBytes(writeStoredZip(tamperedSnapshot)),
    /SOURCE_SNAPSHOT_ENTRY_HASH_MISMATCH/,
  );

  const replayedAgain = await replayPacketSourceSnapshot(fixture.snapshot.zipBytes, { secret: FIXTURE_SECRET });
  assert.equal(replayedAgain.contentSha256, fixture.packetResult.contentSha256);
  assert.equal(FIXTURE_OBJECT_ID, fixture.full.objectId);
});

test('all four MW domains remain neutral on unavailable providers and cancellation is retryable', async () => {
  const fixture = await buildRecordedRunnerFixture();
  const packet = fixture.packetResult.packet;
  const target = packetTarget(packet);
  const binding = {
    packet_id: packet.packet_id,
    decision_attempt_id: '11111111-1111-4111-8111-111111111111',
    created_at_utc: '2026-09-14T00:00:01.000Z',
  };
  const bindingBytes = utf8(JSON.stringify(binding, null, 2) + '\n');
  const domains = [
    ['X_RAY', 'SWIFT_LSXPS'],
    ['INFRARED', 'IRSA_ALLWISE'],
    ['ULTRAVIOLET', 'MAST_CAOM'],
    ['RADIO', 'RADIO_LOCAL_RMS'],
  ];
  for (const [domain, providerId] of domains) {
    const request = { domains: [domain], window_before_days: 3, window_after_days: 4 };
    const artifact = await assembleMwArtifact({
      packet,
      binding,
      bindingBytes,
      target,
      request,
      config: scientificResources.multiwavelength,
      acquisitions: [unavailable(providerId, domain)],
      queryStartedAt: '2026-09-14T00:00:02.000Z',
      queryCompletedAt: '2026-09-14T00:00:03.000Z',
    });
    const replay = await replayMwArtifact(artifact.zipBytes, {
      packet,
      binding,
      bindingBytes,
      target,
      trustedConfig: scientificResources.multiwavelength,
    });
    assert.equal(replay.status, 'PASS');
    assert.equal(replay.modelPayload.provider_states[providerId], 'UNAVAILABLE');
    assert.ok(replay.modelPayload.limitation_codes.includes('PROVIDER_FAILURE_IS_NEUTRAL_NOT_A_SCIENTIFIC_NEGATIVE'));

    const tampered = new Map(artifact.files);
    const configBytes = tampered.get('configuration.json');
    tampered.set('configuration.json', new Uint8Array([...configBytes, 0x20]));
    await assert.rejects(
      replayMwArtifact(writeStoredZip(tampered), {
        packet,
        binding,
        bindingBytes,
        target,
        trustedConfig: scientificResources.multiwavelength,
      }),
      /MW_CHECKSUM_MISMATCH/,
    );
  }

  const config = JSON.parse(await readFile(new URL('../../resources/pipeline/config/multiwavelength.json', import.meta.url), 'utf8'));
  const controller = new AbortController();
  const pending = acquireMwProvider('SWIFT_LSXPS', {
    target,
    config,
    signal: controller.signal,
    fetch: async () => new Promise((_resolve, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
    }),
    monotonic: () => 0,
    pause: async (_milliseconds, signal) => signal.throwIfAborted(),
  });
  controller.abort(new DOMException('cancelled', 'AbortError'));
  await assert.rejects(pending, (error) => error?.name === 'AbortError');
});

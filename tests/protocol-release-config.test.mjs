import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();

async function text(relative) {
  return readFile(path.join(root, ...relative.split('/')), 'utf8');
}

function capture(source, pattern, label) {
  const match = source.match(pattern);
  assert.ok(match, `${label} must declare the released protocol value`);
  return match[1];
}

test('Cloud release configuration pins the exact packaged protocol manifest', async () => {
  const protocolBytes = await readFile(
    path.join(root, 'resources', 'pipeline', 'config', 'protocol_manifest.json'),
  );
  const protocol = JSON.parse(protocolBytes.toString('utf8'));
  const digest = crypto.createHash('sha256').update(protocolBytes).digest('hex');
  const packageManifest = JSON.parse(await text('resources/pipeline/PACKAGE_MANIFEST.json'));

  assert.deepEqual(
    packageManifest.files['config/protocol_manifest.json'],
    { bytes: protocolBytes.byteLength, sha256: digest },
  );

  const sources = [
    ['cloud/.env.example', /^CURRENT_ANALYSIS_PROTOCOL_VERSION=(\S+)$/mu,
      /^CURRENT_PROTOCOL_MANIFEST_SHA256=([a-f0-9]{64})$/mu],
    ['cloud/.dev.vars.example', /^CURRENT_ANALYSIS_PROTOCOL_VERSION=(\S+)$/mu,
      /^CURRENT_PROTOCOL_MANIFEST_SHA256=([a-f0-9]{64})$/mu],
    ['cloud/wrangler.jsonc', /"CURRENT_ANALYSIS_PROTOCOL_VERSION"\s*:\s*"([^"]+)"/u,
      /"CURRENT_PROTOCOL_MANIFEST_SHA256"\s*:\s*"([a-f0-9]{64})"/u],
    ['cloud/scripts/generate-dev-vars.mjs', /CURRENT_ANALYSIS_PROTOCOL_VERSION=([^"\\]+)"/u,
      /CURRENT_PROTOCOL_MANIFEST_SHA256=([a-f0-9]{64})"/u],
  ];

  for (const [relative, versionPattern, digestPattern] of sources) {
    const source = await text(relative);
    assert.equal(
      capture(source, versionPattern, `${relative} protocol version`),
      protocol.analysis_protocol_version,
    );
    assert.equal(capture(source, digestPattern, `${relative} protocol digest`), digest);
  }
});

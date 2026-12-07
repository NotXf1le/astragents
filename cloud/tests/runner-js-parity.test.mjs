import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { objectFingerprint, requireObjectFingerprint } from '../runner-js/object-identity.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
test('JavaScript object identity matches the Python reference, including rejection boundaries', async () => {
  const valid = { key: 'test-key-'.repeat(8), source: 'BABAMUL', survey: 'ZTF', sourceObjectId: 'ZTF21abyrxnn' };
  const cases = [valid, { ...valid, key: 'short' }, ...[
    '', ' x', 'x ', 'x\n', '\u0085x', '\u001cx', '\ufeffx', 'x\0y', 'x'.repeat(256), 'x'.repeat(257), '🛰'.repeat(256), null,
  ].map(sourceObjectId => ({ ...valid, sourceObjectId }))];
  const program = `import json,sys\nfrom astragents_cloud_runner.object_identity import object_fingerprint\nout=[]\nfor case in json.load(sys.stdin):\n try: out.append({'value':object_fingerprint(case['key'],source=case['source'],survey=case['survey'],source_object_id=case['sourceObjectId'])})\n except RuntimeError as error: out.append({'error':str(error)})\nprint(json.dumps(out))`;
  const python = process.env.ASTRAGENTS_PARITY_PYTHON ?? (process.platform === 'win32' ? 'py' : 'python3');
  const args = python === 'py' ? ['-3.12', '-c', program] : ['-c', program];
  const reference = spawnSync(python, args, { input: JSON.stringify(cases), encoding: 'utf8', timeout: 10000,
    env: { ...process.env, PYTHONUTF8: '1', PYTHONPATH: path.join(root, 'cloud/runner/src') } });
  assert.equal(reference.status, 0, reference.stderr || reference.error?.message);
  const actual = [];
  for (const value of cases) {
    try { actual.push({ value: await objectFingerprint(value.key, value) }); }
    catch (error) { actual.push({ error: error.message }); }
  }
  assert.deepEqual(actual, JSON.parse(reference.stdout));
  assert.equal(requireObjectFingerprint(actual[0].value), actual[0].value);
  assert.throws(() => requireObjectFingerprint(actual[0].value + '\n'));
});

import assert from 'node:assert/strict';

if (!process.argv[2]) throw new Error('Pass the origin of your own deployed instance explicitly.');
const origin = new URL(process.argv[2]).origin;
const request = async (path, method = 'GET') => fetch(new URL(path, origin), {
  method, redirect: 'manual', signal: AbortSignal.timeout(15_000),
});
const json = async path => {
  const response = await request(path);
  assert.equal(response.status, 200, path);
  return response.json();
};

assert.equal((await json('/healthz')).status, 'ok');
const ready = await json('/readyz');
assert.equal(ready.databaseSchemaVersion, 36);
assert.equal(ready.status, 'ready');
assert.equal((await json('/api/v1')).researchMode, 'browser');
assert.ok(Array.isArray((await json('/api/v1/community/web-publications')).publications));

for (const [path, method] of [
  ['/download/windows','GET'],
  ['/api/v1/me/node-sessions','GET'],
  ['/api/v1/node/pairings','POST'],
  ['/api/v1/runner/jobs/run-once','POST'],
  ['/api/v1/community','GET'],
  ['/api/v1/community/results/retired','GET'],
]) assert.equal((await request(path, method)).status, 404, path);

console.log('Browser publication and readiness verified; retired routes absent.');

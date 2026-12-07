import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

function excluded(relative) {
  const segments = relative.split('/');
  return relative === 'PACKAGE_MANIFEST.json'
    || segments.includes('build')
    || segments.includes('tests')
    || segments.includes('__pycache__')
    || segments.includes('.pytest_cache')
    || segments.some((segment) => segment.endsWith('.egg-info'))
    || relative.endsWith('.pyc')
    || relative === 'examples/sample_private_mapping.json';
}

async function listFiles(directory, relative = '') {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
    if (excluded(childRelative)) continue;
    const child = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(child, childRelative));
    else if (entry.isFile()) files.push(childRelative);
  }
  return files;
}

const binaryExtensions = new Set([
  '.fits', '.gz', '.ico', '.jpg', '.jpeg', '.png', '.webp', '.zip',
]);

test('pipeline package manifest matches every declared resource', async () => {
  const root = path.join(process.cwd(), 'resources', 'pipeline');
  const manifest = JSON.parse(await readFile(path.join(root, 'PACKAGE_MANIFEST.json'), 'utf8'));
  const mismatches = [];
  for (const [relative, expected] of Object.entries(manifest.files)) {
    const file = path.join(root, ...relative.split('/'));
    try {
      const [metadata, bytes] = await Promise.all([stat(file), readFile(file)]);
      const digest = crypto.createHash('sha256').update(bytes).digest('hex');
      if (metadata.size !== expected.bytes || digest !== expected.sha256) {
        mismatches.push(`${relative}: expected ${expected.bytes}/${expected.sha256}, received ${metadata.size}/${digest}`);
      }
    } catch (error) {
      mismatches.push(`${relative}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  assert.deepEqual(mismatches, []);
  assert.deepEqual(
    Object.keys(manifest.files).sort(),
    (await listFiles(root)).sort(),
    'Every distributable pipeline resource must be declared.',
  );
});

test('hashed pipeline text resources use reproducible LF line endings', async () => {
  const root = path.join(process.cwd(), 'resources', 'pipeline');
  const crlfFiles = [];
  for (const relative of await listFiles(root)) {
    if (binaryExtensions.has(path.extname(relative).toLowerCase())) continue;
    const bytes = await readFile(path.join(root, ...relative.split('/')));
    if (bytes.includes(Buffer.from('\r\n'))) crlfFiles.push(relative);
  }
  assert.deepEqual(
    crlfFiles,
    [],
    'Hashed scientific resources must not depend on the checkout platform.',
  );
});

test('Scientific reference package excludes server-only implementation', async () => {
  const root = path.join(process.cwd(), 'resources', 'pipeline');
  const manifest = JSON.parse(await readFile(path.join(root, 'PACKAGE_MANIFEST.json'), 'utf8'));
  const distributed = Object.keys(manifest.files);
  assert.equal(distributed.some((relative) => /(?:cloud_runner|cloud_finalizer|source_snapshot)\.py$/.test(relative)), false);
  const cli = await readFile(path.join(root, 'src', 'astragrid_ztf', 'cli.py'), 'utf8');
  assert.doesNotMatch(cli, /cloud-runner|cloud_runner/, 'Reference CLI must not expose the server runner');
});

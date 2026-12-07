import crypto from 'node:crypto';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.join(process.cwd(), 'resources', 'pipeline');
const manifestPath = path.join(root, 'PACKAGE_MANIFEST.json');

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

const files = {};
for (const relative of (await listFiles(root)).sort()) {
  const file = path.join(root, ...relative.split('/'));
  const [metadata, bytes] = await Promise.all([stat(file), readFile(file)]);
  files[relative] = {
    bytes: metadata.size,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
  };
}

await writeFile(manifestPath, `${JSON.stringify({ schema_version: '2.0', brand: 'Astragents', files }, null, 2)}\n`, 'utf8');
console.log(`Recorded ${Object.keys(files).length} pipeline resources.`);

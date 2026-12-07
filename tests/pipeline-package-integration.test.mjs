import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();

test('bundled schema identifiers are unique and Scientist references resolve by filename', async () => {
  const schemaRoot = path.join(root, 'resources', 'pipeline', 'schemas');
  const names = (await readdir(schemaRoot)).filter((name) => name.endsWith('.schema.json')).sort();
  const documents = new Map();
  const identifiers = new Map();
  for (const name of names) {
    const document = JSON.parse(await readFile(path.join(schemaRoot, name), 'utf8'));
    documents.set(name, document);
    if (typeof document.$id !== 'string') continue;
    assert.equal(identifiers.has(document.$id), false, `duplicate schema identifier ${document.$id}`);
    identifiers.set(document.$id, name);
  }

  const expected = new Map([
    ['live_scientist_decision.schema.json', []],
    ['live_scientist_report.schema.json', ['live_scientist_decision.schema.json']],
    ['live_scientist_outcome.schema.json', ['live_scientist_report.schema.json']],
  ]);
  for (const [name, references] of expected) {
    const document = documents.get(name);
    assert.equal(document.$id, `https://astragents.local/schemas/${name}`);
    for (const reference of references) {
      assert.equal(documents.get(reference).$id, new URL(reference, document.$id).href);
      assert.match(JSON.stringify(document), new RegExp(`"\\$ref":"${reference.replaceAll('.', '\\.')}`));
    }
  }
});

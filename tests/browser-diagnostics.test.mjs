import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

async function loadBrowserProjections() {
  const source=await readFile(new URL('../web-frontend/src/lib/renderer-projections.ts',import.meta.url),'utf8');
  const output=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(output).toString('base64')}`);
}

test('browser diagnostics replace provider HTML with a bounded user-facing message', async () => {
  const {errorMessage}=await loadBrowserProjections();
  const message=errorMessage(new Error(`HTTP 403: <html><style>${'x'.repeat(4000)}</style></html>`));
  assert.equal(message,'Astragents returned an unreadable error response.');
  assert.ok(message.length<=220);
  assert.doesNotMatch(message,/html|style|xxxx/i);
});

test('browser diagnostics retain safe actionable errors and bound arbitrary text',async()=>{
  const {errorMessage}=await loadBrowserProjections();
  assert.equal(errorMessage(new Error('Cloud returned invalid JSON')),'Astragents returned an invalid response. Research is paused.');
  assert.match(errorMessage(new Error('LEGAL_ACCEPTANCE_REQUIRED')),/accept the current terms/);
  const message=errorMessage(new Error('x'.repeat(500)));
  assert.equal(message.length,220);
  assert.ok(message.endsWith('...'));
});

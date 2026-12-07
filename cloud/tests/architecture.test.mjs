import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../', import.meta.url));
const boundaries = ['web-frontend/src', 'cloud/frontend', 'cloud/src/http', 'cloud/src/services'];

// Keep the independently extracted responsibilities acyclic. Pure type
// contracts are intentionally excluded from the runtime dependency graph.
test('presentation, HTTP and scientific service modules have no local runtime cycles', async () => {
  for (const boundary of boundaries) {
    const directory = path.join(root, boundary);
    const filenames = (await readdir(directory)).filter(name => /\.tsx?$/u.test(name));
    const graph = new Map();
    for (const name of filenames) {
      const source = ts.createSourceFile(name, await readFile(path.join(directory, name), 'utf8'), ts.ScriptTarget.Latest, true);
      const dependencies = [];
      for (const statement of source.statements) {
        if (!(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement))) continue;
        if (ts.isImportDeclaration(statement) && statement.importClause?.isTypeOnly) continue;
        if (ts.isExportDeclaration(statement) && statement.isTypeOnly) continue;
        const specifier = statement.moduleSpecifier;
        if (!specifier || !ts.isStringLiteral(specifier) || !specifier.text.startsWith('./')) continue;
        const stem = specifier.text.slice(2).replace(/\.js$/u, '');
        const target = filenames.find(file => file === stem + '.ts' || file === stem + '.tsx');
        if (target) dependencies.push(target);
      }
      graph.set(name, dependencies);
    }
    const visited = new Set();
    const active = new Set();
    function visit(name) {
      assert.ok(!active.has(name), `${boundary}: circular dependency through ${[...active, name].join(' -> ')}`);
      if (visited.has(name)) return;
      active.add(name);
      for (const dependency of graph.get(name) ?? []) visit(dependency);
      active.delete(name);
      visited.add(name);
    }
    for (const name of filenames) visit(name);
  }
});

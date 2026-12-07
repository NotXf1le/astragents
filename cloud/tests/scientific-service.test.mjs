import assert from "node:assert/strict";
import test from "node:test";

import { createScientificRunner } from "../dist/services/scientific-runner-factory.js";
import { ScientificRepository } from "../dist/db/scientific-repository.js";
import { SqliteD1Database, applyMigrations } from "./support/sqlite-d1.mjs";
import { fileURLToPath } from "node:url";

test("Luna v3 registers alongside immutable Sol v2", async () => {
  const db = new SqliteD1Database();
  try {
    applyMigrations(db, fileURLToPath(new URL('../migrations', import.meta.url)), 18);
    const repository = new ScientificRepository(db);
    const previous = { protocolVersion: 'cloud-analysis-protocol-v2', protocolManifestSha256: 'a'.repeat(64), pipelinePackageVersion: '0.4.0', requiredModel: 'gpt-5.6-sol', reasoningEffort: 'xhigh', now: 1 };
    const current = { ...previous, protocolVersion: 'cloud-analysis-protocol-v3', protocolManifestSha256: 'b'.repeat(64), requiredModel: 'gpt-5.6-luna', reasoningEffort: 'max', now: 2 };
    for (const release of [previous, current]) {
      db.database.prepare("INSERT INTO artifacts (sha256, storage_key, artifact_kind, media_type, byte_length, created_at) VALUES (?, ?, 'PROTOCOL_MANIFEST', 'application/json', 0, ?)").run(release.protocolManifestSha256, release.protocolManifestSha256, release.now);
    }
    await repository.registerProtocolRelease(previous);
    await repository.registerProtocolRelease(current);
    await repository.registerProtocolRelease(current);
    await assert.rejects(repository.registerProtocolRelease({ ...current, protocolVersion: previous.protocolVersion }), /immutable content/);
    assert.deepEqual(db.database.prepare('SELECT analysis_protocol_version, required_model FROM protocol_releases ORDER BY created_at').all().map(row => [row.analysis_protocol_version, row.required_model]), [
      ['cloud-analysis-protocol-v2', 'gpt-5.6-sol'],
      ['cloud-analysis-protocol-v3', 'gpt-5.6-luna'],
    ]);
  } finally { db.close(); }
});

test("web candidate provider outage closes only the candidate lease and keeps private provider text out of logs", async t => {
  const { WebCandidateRepository } = await import("../dist/db/web-candidate-repository.js");
  const db=new SqliteD1Database();
  t.after(()=>db.close());
  applyMigrations(db,fileURLToPath(new URL('../migrations',import.meta.url)));
  db.database.exec("INSERT INTO users(id,status,username,username_normalized,created_at,updated_at) VALUES('u','ACTIVE','web_fixture','web_fixture',0,0)");
  const candidates=new WebCandidateRepository(db),now=Math.floor(Date.now()/1000);
  await candidates.enqueueWebRefill('u','cloud-analysis-protocol-v3',now,'fixture_request_key','PLATFORM',null);
  const hosts=[],logs=[];
  t.mock.method(console,"error",(...args)=>logs.push(args));
  t.mock.method(globalThis,"fetch",async url=>{hosts.push(new URL(url).hostname);return new Response("private provider response",{status:502});});
  const env={DB:db,CURRENT_ANALYSIS_PROTOCOL_VERSION:'cloud-analysis-protocol-v3',BABAMUL_API_TOKEN:'fixture-only',BABAMUL_API_BASE_URL:'https://babamul.umn.edu/api/babamul',ASTRAGRID_PACKET_SECRET:'p'.repeat(32),ASTRAGENTS_OBJECT_FINGERPRINT_KEY:'f'.repeat(32)};
  await assert.rejects(createScientificRunner(env).runWebRefill(now),{message:'BABAMUL_UNAVAILABLE'});
  assert.deepEqual(hosts,[...Array(3).fill('babamul.umn.edu'),...Array(3).fill('babamul.caltech.edu')]);
  assert.equal(db.database.prepare("SELECT state FROM web_candidate_refills").get().state,'FAILED');
  assert.equal(db.database.prepare("SELECT COUNT(*) AS n FROM web_research_jobs").get().n,0);
  assert.equal(db.database.prepare("SELECT SUM(amount) AS n FROM web_research_credits").get().n,4);
  assert.doesNotMatch(JSON.stringify(logs),/private provider response|fixture-only/);
});

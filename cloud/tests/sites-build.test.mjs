import assert from "node:assert/strict";
import { access, cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import test from "node:test";
import path from "node:path";
import { pathToFileURL } from "node:url";

const cloudRoot = path.resolve(import.meta.dirname, "..");

test("Sites build contains the Worker, shared frontend, and authoritative migrations", async (t) => {
  const workerPath = path.join(cloudRoot, "dist", "server", "index.js");
  const clientIndexPath = path.join(cloudRoot, "dist", "client", "index.html");
  const sourceMigrationsPath = path.join(cloudRoot, "migrations");
  const packagedMigrationsPath = path.join(cloudRoot, "dist", ".openai", "drizzle");

  await access(workerPath);
  await access(clientIndexPath);

  const standaloneRoot = await mkdtemp(path.join(tmpdir(), "astragents-worker-"));
  t.after(() => rm(standaloneRoot, { recursive: true, force: true }));
  await cp(path.dirname(workerPath), standaloneRoot, { recursive: true });
  const worker = await import(pathToFileURL(path.join(standaloneRoot, "index.js")).href);
  assert.equal(typeof worker.default?.fetch, "function");

  const assetRequests = [];
  const frontendResponse = await worker.default.fetch(
    new Request("https://astragents.test/@public_agent"),
    {
      DB: {},
      ARTIFACTS: {},
      ASSETS: {
        async fetch(request) {
          assetRequests.push(new URL(request.url).pathname);
          return new Response("<!doctype html><title>Astragents Cloud</title>", {
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        },
      },
      ENVIRONMENT: "test",
      PUBLIC_ORIGIN: "https://astragents.test",
      CURRENT_TERMS_VERSION: "2026-07-21",
      CURRENT_PRIVACY_VERSION: "2026-07-21",
      CURRENT_ANALYSIS_PROTOCOL_VERSION: "cloud-analysis-protocol-v3",
      CURRENT_PROTOCOL_MANIFEST_SHA256: "0".repeat(64),
      ASSIGNMENT_ISSUANCE_ENABLED: "false",
      MINIMUM_WINDOWS_VERSION: "0.2.0-alpha.1",
      AUTH_SUBJECT_PEPPER: "a".repeat(64),
      NODE_REFRESH_PEPPER: "b".repeat(64),
      NODE_ACCESS_TOKEN_SECRET: "c".repeat(64),
      RECOVERY_CODE_PEPPER: "d".repeat(64),
      CSRF_SIGNING_KEY: "e".repeat(64),
      RATE_LIMIT_PEPPER: "f".repeat(64),
      ADMIN_API_TOKEN: "g".repeat(64),
      RUNNER_API_TOKEN: "h".repeat(64),
      CF_ACCESS_CLIENT_ID: "i".repeat(64),
      CF_ACCESS_CLIENT_SECRET: "j".repeat(64),
    },
  );
  assert.equal(frontendResponse.status, 200);
  assert.match(await frontendResponse.text(), /Astragents Cloud/u);
  assert.deepEqual(assetRequests, ["/index.html"]);

  const clientIndex = await readFile(clientIndexPath, "utf8");
  assert.match(clientIndex, /<div id="root"><main class="startup-loading" role="status" aria-live="polite">Loading Astragents…<\/main><\/div>/u);

  const sourceMigrations = (await readdir(sourceMigrationsPath)).sort();
  const packagedMigrations = (await readdir(packagedMigrationsPath)).sort();
  assert.deepEqual(packagedMigrations, sourceMigrations);

  for (const migration of sourceMigrations) {
    const source = (await readFile(path.join(sourceMigrationsPath, migration), "utf8"))
      .replace(/\r\n/gu, "\n")
      .replace(/\n+$/u, "");
    const packaged = await readFile(path.join(packagedMigrationsPath, migration), "utf8");
    const restored = packaged
      .split("\n")
      .filter((line) => line !== "--> statement-breakpoint")
      .join("\n")
      .replace(/\n+$/u, "");

    assert.equal(
      restored,
      source,
    );
    assert.match(packaged, /--> statement-breakpoint/u);
    assert.doesNotMatch(packaged, /BEGIN\s*\n--> statement-breakpoint/iu);
  }
});

test("production Worker does not ship retired Windows routes", async () => {
  const worker = await readFile(path.join(cloudRoot,"dist","server","index.js"),"utf8");
  for(const endpoint of ["/api/v1/node/pairings","/api/v1/me/node-sessions","/api/v1/me/runner/control","/api/v1/runner/jobs/run-once","/download/windows","/api/v1/community/results/:resultId"]){
    assert.ok(!worker.includes(endpoint),`Retired route remains in production bundle: ${endpoint}`);
  }
  for(const endpoint of ["/api/v1/me/web-research","/api/v1/community/web-publications","/api/v1/runner/web-research/qstash"]){
    assert.ok(worker.includes(endpoint),`Current browser route is missing: ${endpoint}`);
  }
});

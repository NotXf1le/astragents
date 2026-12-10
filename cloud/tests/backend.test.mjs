import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createApp } from "../dist/http/app.js";
import { ScientificRepository } from "../dist/db/scientific-repository.js";
import { assertEnv } from "../dist/env.js";
import { issueCsrfToken, verifyCsrfRequest } from "../dist/auth/csrf.js";
import { SqliteD1Database, applyMigrations } from "./support/sqlite-d1.mjs";
import { buildRecordedBundleFixture } from "./support/runner-fixture.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = path.resolve(HERE, "../migrations");
const ORIGIN = "https://astragents.test";
const SITE_EMAIL_HEADER = "oai-authenticated-user-email";
const SITE_NAME_HEADER = "oai-authenticated-user-full-name";

function setup(appOptions) {
  const db = new SqliteD1Database();
  applyMigrations(db, MIGRATIONS, 18);
  const artifacts = new Map();
  const env = {
    DB: db,
    ARTIFACTS: {
      async get(key) {
        const item = artifacts.get(key);
        return item ? {
          size: item.bytes.byteLength,
          httpMetadata: { contentType: item.contentType },
          async arrayBuffer() { return item.bytes.slice().buffer; },
        } : null;
      },
      async put(key, value, options) {
        const bytes = typeof value === "string"
          ? new TextEncoder().encode(value)
          : value instanceof Uint8Array ? value.slice() : new Uint8Array(value.slice(0));
        artifacts.set(key, { bytes, contentType: options?.httpMetadata?.contentType });
      },
      async delete(key) { artifacts.delete(key); },
    },
    ENVIRONMENT: "test",
    PUBLIC_ORIGIN: ORIGIN,
    CURRENT_TERMS_VERSION: "2026-07-21",
    CURRENT_PRIVACY_VERSION: "2026-07-21",
    CURRENT_ANALYSIS_PROTOCOL_VERSION: "cloud-analysis-protocol-v3",
    CURRENT_PROTOCOL_MANIFEST_SHA256: "0".repeat(64),
    ASSIGNMENT_ISSUANCE_ENABLED: "true",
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
  };
  return { db, env, artifacts, app: createApp() };
}

function siteHeaders(email, fullName = "Test Agent") {
  return {
    [SITE_EMAIL_HEADER]: email,
    [SITE_NAME_HEADER]: fullName,
  };
}


async function assertStatus(response, expected) {
  const diagnostic = await response.clone().text();
  assert.equal(response.status, expected, diagnostic);
}

async function json(response) {
  const body = await response.json();
  return { response, body };
}

function cookieFrom(response) {
  const value = response.headers.get("set-cookie");
  assert.ok(value, "expected a Set-Cookie header");
  return value.split(";", 1)[0];
}

test("Sites serves the shared frontend shell for canonical browser routes", async () => {
  const { app, env } = setup();
  const requestedAssets = [];
  env.ASSETS = {
    async fetch(request) {
      requestedAssets.push({
        method: request.method,
        pathname: new URL(request.url).pathname,
      });
      return new Response("<!doctype html><title>Astragents Cloud</title>", {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  };

  for (const pathname of [
    "/@public_agent",
    "/profile/public_agent",
  ]) {
    const response = await app.fetch(new Request(`${ORIGIN}${pathname}`), env);
    await assertStatus(response, 200);
    assert.match(await response.text(), /Astragents Cloud/u);
  }

  const head = await app.fetch(new Request(`${ORIGIN}/@public_agent`, { method: "HEAD" }), env);
  await assertStatus(head, 200);
  assert.equal(await head.text(), "");

  const unknown = await app.fetch(new Request(`${ORIGIN}/not-a-client-route`), env);
  await assertStatus(unknown, 404);
  assert.equal((await unknown.json()).error.code, "NOT_FOUND");

  const wwwRedirect = await app.fetch(new Request(
    "https://www.astragents.test/__astragents-edge-check__/www-redirect?probe=www-redirect&encoded=%2F",
  ), env);
  await assertStatus(wwwRedirect, 308);
  assert.equal(
    wwwRedirect.headers.get("location"),
    `${ORIGIN}/__astragents-edge-check__/www-redirect?probe=www-redirect&encoded=%2F`,
  );

  assert.deepEqual(requestedAssets, [
    { method: "GET", pathname: "/index.html" },
    { method: "GET", pathname: "/index.html" },
    { method: "HEAD", pathname: "/index.html" },
  ]);
});

async function authContext(app, env, email) {
  const response = await app.fetch(new Request(`${ORIGIN}/api/v1/auth/context`, {
    headers: siteHeaders(email),
  }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  return { body, cookie: cookieFrom(response), csrfToken: body.csrfToken };
}

async function browserJson(app, env, email, method, pathname, body, csrf) {
  return app.fetch(new Request(`${ORIGIN}${pathname}`, {
    method,
    headers: {
      ...siteHeaders(email),
      origin: ORIGIN,
      cookie: csrf.cookie,
      "x-csrf-token": csrf.csrfToken,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  }), env);
}

async function register(app, env, email, username, profile = {}) {
  const context = await authContext(app, env, email);
  assert.equal(context.body.registrationRequired, true);
  const response = await browserJson(app, env, email, "POST", "/api/v1/registrations", {
    username,
    ...profile,
    termsVersion: env.CURRENT_TERMS_VERSION,
    privacyVersion: env.CURRENT_PRIVACY_VERSION,
  }, context);
  await assertStatus(response, 201);
  return { ...(await response.json()), csrf: context };
}

async function createPairing(
  app,
  env,
  deviceLabel = "Research PC",
  clientVersion = "0.3.0",
  clientIp = "203.0.113.10",
) {
  const response = await app.fetch(new Request(`${ORIGIN}/api/v1/node/pairings`, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": clientIp },
    body: JSON.stringify({ deviceLabel, clientVersion, platform: "WINDOWS" }),
  }), env);
  await assertStatus(response, 201);
  return response.json();
}

async function approveAndPoll(app, env, email, pairing, csrf) {
  const approval = await browserJson(
    app,
    env,
    email,
    "POST",
    `/api/v1/me/node-pairings/${encodeURIComponent(pairing.userCode)}/approve`,
    {},
    csrf,
  );
  await assertStatus(approval, 200);

  const poll = await app.fetch(new Request(`${ORIGIN}/api/v1/node/pairings/${pairing.pairingId}/poll`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ deviceCode: pairing.deviceCode }),
  }), env);
  await assertStatus(poll, 200);
  const tokens = await poll.json();
  assert.equal(tokens.status, "APPROVED");
  return tokens;
}

function nodeRequest(pathname, accessToken, method = "GET", body) {
  return new Request(`${ORIGIN}${pathname}`, {
    method,
    headers: {
      authorization: `Bearer ${accessToken}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function serviceTokenHeaders(env) {
  return {
    "cf-access-client-id": env.CF_ACCESS_CLIENT_ID,
    "cf-access-client-secret": env.CF_ACCESS_CLIENT_SECRET,
  };
}

function runnerRequest(env, pathname, method = "POST", body, headers = {}) {
  return new Request(`${ORIGIN}${pathname}`, {
    method,
    headers: {
      authorization: `Bearer ${env.RUNNER_API_TOKEN}`,
      ...serviceTokenHeaders(env),
      "x-runner-id": "runner-test-1",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body) }),
  });
}
function adminRequest(env, pathname, body) {
  return new Request(`${ORIGIN}${pathname}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.ADMIN_API_TOKEN}`,
      ...serviceTokenHeaders(env),
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}


async function uploadRunnerArtifact(app, env, kind, value, mediaType = "application/json") {
  const bytes = value instanceof Uint8Array
    ? value
    : new TextEncoder().encode(typeof value === "string" ? value : `${JSON.stringify(value)}\n`);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const response = await app.fetch(runnerRequest(
    env,
    `/api/v1/runner/artifacts/${sha256}`,
    "PUT",
    bytes,
    { "content-type": mediaType, "x-artifact-kind": kind },
  ), env);
  await assertStatus(response, 201);
  return { sha256, bytes };
}

async function pairedExecutor(app, env, email, username, deviceLabel, clientIp) {
  const account = await register(app, env, email, username);
  const pairing = await createPairing(app, env, deviceLabel, "0.3.0", clientIp);
  const tokens = await approveAndPoll(app, env, email, pairing, account.csrf);
  const claim = await app.fetch(nodeRequest(
    "/api/v1/node/executor/claim",
    tokens.accessToken,
    "POST",
    { clientVersion: "0.3.0" },
  ), env);
  await assertStatus(claim, 200);
  return { account, tokens };
}
function insertReadyClaimRound(db, env, suffix) {
  const hashes = Object.fromEntries([
    "receipt", "snapshot", "archive", "manifest", "ssoEvidence", "ssoSummary", "protocol",
  ].map((name) => [name, createHash("sha256").update(`${suffix}:${name}`).digest("hex")]));
  const kinds = {
    receipt: "SOURCE_RECEIPT",
    snapshot: "SOURCE_SNAPSHOT",
    archive: "PACKET_ARCHIVE",
    manifest: "PACKET_MANIFEST",
    ssoEvidence: "SSO_EVIDENCE",
    ssoSummary: "SSO_SUMMARY",
    protocol: "PROTOCOL_MANIFEST",
  };
  for (const [name, sha256] of Object.entries(hashes)) {
    db.database.prepare(`
      INSERT INTO artifacts (
        sha256, storage_key, artifact_kind, media_type, byte_length, created_at
      ) VALUES (?, ?, ?, 'application/octet-stream', 1, ?)
    `).run(sha256, `artifacts/${sha256}`, kinds[name], Math.floor(Date.now() / 1000));
  }
  const now = Math.floor(Date.now() / 1000);
  const sourceReceiptId = randomUUID();
  const objectRoundId = randomUUID();
  db.database.prepare(`
    INSERT INTO source_receipts (
      id, source, survey, source_object_id, object_fingerprint,
      trigger_candid, trigger_jd, query_window_start_jd, query_window_end_jd,
      live_filter_version, live_filter_sha256, protocol_version,
      receipt_artifact_sha256, snapshot_artifact_sha256, fetched_at, created_at
    ) VALUES (?, 'BABAMUL', 'ZTF', ?, ?, ?, 2460000.5, NULL, NULL,
              'live-v1', ?, ?, ?, ?, ?, ?)
  `).run(
    sourceReceiptId,
    `ZTF-${suffix}`,
    createHash("sha256").update(`${suffix}:object`).digest("hex"),
    String(9_000_000_000_000_000 + suffix.length),
    createHash("sha256").update(`${suffix}:filter`).digest("hex"),
    env.CURRENT_ANALYSIS_PROTOCOL_VERSION,
    hashes.receipt,
    hashes.snapshot,
    now,
    now,
  );
  db.database.prepare(`
    INSERT INTO object_rounds (
      id, source_receipt_id, source, survey, source_object_id, object_fingerprint,
      protocol_version, state, introduced_by_user_id, first_valid_analysis_by_user_id,
      accepted_submission_count, created_at, closed_at, invalidation_reason
    ) SELECT ?, id, source, survey, source_object_id, object_fingerprint,
             protocol_version, 'ACTIVE', NULL, NULL, 0, ?, NULL, NULL
      FROM source_receipts WHERE id = ?
  `).run(objectRoundId, now, sourceReceiptId);
  db.database.prepare("INSERT INTO object_round_order (object_round_id) VALUES (?)").run(objectRoundId);
  db.database.prepare(`
    INSERT INTO scientific_bundles (
      object_round_id, packet_id, packet_content_sha256, packet_archive_sha256,
      packet_manifest_sha256, sso_evidence_sha256, sso_summary_sha256,
      protocol_manifest_sha256, state, created_at, invalidated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'READY', ?, NULL)
  `).run(
    objectRoundId,
    `agpkt_${createHash("sha256").update(suffix).digest("hex").slice(0, 16)}`,
    createHash("sha256").update(`${suffix}:content`).digest("hex"),
    hashes.archive,
    hashes.manifest,
    hashes.ssoEvidence,
    hashes.ssoSummary,
    hashes.protocol,
    now,
  );
  return objectRoundId;
}

test("readiness proves current browser schema and retired-publication guards", async t => {
  const {db,env,app}=setup(); t.after(()=>db.close());
  const ready=async()=>json(await app.fetch(new Request(ORIGIN+"/readyz"),env));
  assert.equal((await ready()).response.status,503);
  const { readdir }=await import("node:fs/promises");
  for (const file of (await readdir(MIGRATIONS)).filter(name=>name.slice(0,4)>="0019").sort()) {
    db.database.exec(readFileSync(path.resolve(MIGRATIONS,file),"utf8"));
  }
  const status=await ready();
  assert.equal(status.response.status,200,JSON.stringify(status.body));
  assert.equal(status.body.databaseSchemaVersion,36);
  assert.equal(status.body.readyTableCount,status.body.requiredTableCount);
  assert.equal(status.body.readyTriggerCount,status.body.requiredTriggerCount);
  assert.equal(status.body.readyColumnCount,status.body.requiredColumnCount);
  db.database.exec("DROP TRIGGER retired_windows_posts_no_republish");
  assert.equal((await ready()).response.status,503);
  const api=await json(await app.fetch(new Request(ORIGIN+"/api/v1"),env));
  assert.equal(api.body.researchMode,"browser");
  assert.equal(api.body.databaseSchemaVersion,null);
});

test("readiness avoids compound PRAGMA queries rejected by production D1", async t => {
  const {db,env,app}=setup(); t.after(()=>db.close());
  const { readdir }=await import("node:fs/promises");
  for(const file of (await readdir(MIGRATIONS)).filter(name=>name.slice(0,4)>="0019").sort())db.database.exec(readFileSync(path.resolve(MIGRATIONS,file),"utf8"));
  const delegate=env.DB;
  env.DB={prepare(query){assert.doesNotMatch(query,/\bUNION\s+ALL\b/iu);return delegate.prepare(query);}};
  const ready=await json(await app.fetch(new Request(ORIGIN+"/readyz"),env));
  assert.equal(ready.response.status,200);
  assert.equal(ready.body.databaseSchemaVersion,36);
});

test("runtime environment rejects unknown deployment modes", (t) => {
  const { db, env } = setup();
  t.after(() => db.close());
  assert.throws(
    () => assertEnv({ ...env, ENVIRONMENT: "prod", ALLOW_DEV_AUTH: "true" }),
    /ENVIRONMENT must be development, test, or production/u,
  );
});

test("registration trusts Site headers, stores a public profile, and returns one recovery code", async (t) => {
  const { db, env, app } = setup();
  t.after(() => db.close());

  const palette = ["#59c8b4", "#f6d44f", "#1c746b"];
  const result = await register(app, env, "alice@example.com", "alice_agent", {
    displayName: "Alice Agent",
    palette,
  });
  assert.equal(result.user.username, "alice_agent");
  assert.equal(result.user.displayName, "Alice Agent");
  assert.deepEqual(result.user.palette, palette);
  assert.match(result.recoveryCode, /^ASR-(?:[A-Z2-9]{4}-){4}[A-Z2-9]{4}$/u);

  const row = db.database.prepare(`
    SELECT u.id, u.username, ai.subject_hash, p.display_name, p.palette_json
    FROM users u
    JOIN auth_identities ai ON ai.user_id = u.id
    JOIN user_profiles p ON p.user_id = u.id
  `).get();
  assert.equal(row.username, "alice_agent");
  assert.equal(row.display_name, "Alice Agent");
  assert.deepEqual(JSON.parse(row.palette_json), palette);
  assert.notEqual(row.subject_hash, "alice@example.com");
  assert.equal(db.database.prepare("SELECT COUNT(*) AS count FROM legal_acceptances").get().count, 2);
  assert.equal(db.database.prepare("SELECT COUNT(*) AS count FROM account_recovery_codes").get().count, 1);
});

test("every active profile has a public username lookup without exposing private identity data", async (t) => {
  const { db, env, app } = setup();
  t.after(() => db.close());

  const account = await register(app, env, "public-profile@example.com", "public_agent", {
    displayName: "Public Agent",
    palette: ["#59c8b4", "#f6d44f", "#1c746b"],
  });
  const response = await app.fetch(new Request(
    `${ORIGIN}/api/v1/community/profiles/PUBLIC_AGENT`,
  ), env);
  await assertStatus(response, 200);
  const body = await response.json();
  assert.equal(body.user.username, "public_agent");
  assert.equal(body.user.displayName, "Public Agent");
  assert.equal(body.user.completedCount, 0);
  assert.deepEqual(body.results, []);
  assert.deepEqual(body.stats, {
    completedCount: 0,
    consensusContributionCount: 0,
    calibrationScore: 0,
    rank: null,
  });
  assert.equal(JSON.stringify(body).includes("public-profile@example.com"), false);

  db.database.prepare("UPDATE users SET status = 'BLOCKED' WHERE id = ?").run(account.user.id);
  const blocked = await app.fetch(new Request(
    `${ORIGIN}/api/v1/community/profiles/public_agent`,
  ), env);
  await assertStatus(blocked, 404);
});

test("profile updates persist display identity and reject Node-only browser actions", async (t) => {
  const { db, env, app } = setup();
  t.after(() => db.close());

  const account = await register(app, env, "profile@example.com", "profile_agent");
  const palette = ["#c5a8ff", "#5b63d8", "#ff8768"];
  const updated = await browserJson(app, env, "profile@example.com", "PATCH", "/api/v1/me/profile", {
    username: "profile_agent",
    displayName: "Profile Agent",
    palette,
  }, account.csrf);
  await assertStatus(updated, 200);
  const updatedBody = await updated.json();
  assert.equal(updatedBody.user.displayName, "Profile Agent");
  assert.deepEqual(updatedBody.user.palette, palette);

  const stored = db.database.prepare(
    "SELECT display_name, palette_json FROM user_profiles WHERE user_id = ?",
  ).get(account.user.id);
  assert.equal(stored.display_name, "Profile Agent");
  assert.deepEqual(JSON.parse(stored.palette_json), palette);

  for (const path of ["/api/v1/me/research", "/api/v1/me/codex", "/api/v1/me/limits"]) {
    const response = await app.fetch(new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: {
        ...siteHeaders("profile@example.com"),
        origin: ORIGIN,
        cookie: account.csrf.cookie,
        "x-csrf-token": account.csrf.csrfToken,
        "content-type": "application/json",
      },
      body: "{}",
    }), env);
    await assertStatus(response, 404);
  }
});

test("browser mutations require both same-origin and a valid CSRF double-submit token", async (t) => {
  const { db, env, app } = setup();
  t.after(() => db.close());

  const context = await authContext(app, env, "csrf@example.com");
  const response = await app.fetch(new Request(`${ORIGIN}/api/v1/registrations`, {
    method: "POST",
    headers: {
      ...siteHeaders("csrf@example.com"),
      origin: "https://attacker.example",
      cookie: context.cookie,
      "x-csrf-token": context.csrfToken,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      username: "csrf_agent",
      termsVersion: env.CURRENT_TERMS_VERSION,
      privacyVersion: env.CURRENT_PRIVACY_VERSION,
    }),
  }), env);
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, "ORIGIN_INVALID");
});

test("CSRF tokens are signed and expire after one hour", async () => {
  const now = 1_800_000_000;
  const issued = await issueCsrfToken("s".repeat(64), true, now);
  const cookie = issued.setCookie.split(";", 1)[0];
  const request = new Request(`${ORIGIN}/api/v1/me`, {
    headers: { cookie, "x-csrf-token": issued.token },
  });

  assert.equal(await verifyCsrfRequest(request, "s".repeat(64), now + 3_599), true);
  const reused = await issueCsrfToken("s".repeat(64), true, now + 3_599, cookie);
  assert.equal(reused.token, issued.token);
  assert.equal(await verifyCsrfRequest(request, "s".repeat(64), now + 3_600), false);
  assert.equal(await verifyCsrfRequest(request, "s".repeat(64), now + 3_601), false);

  for (const [cookieHeader, issuedAt] of [
    [cookie, now + 3_600],
    [cookie.replace(".", ".tampered"), now + 1],
  ]) {
    const replacement = await issueCsrfToken("s".repeat(64), true, issuedAt, cookieHeader);
    assert.notEqual(replacement.token, issued.token);
    assert.equal(await verifyCsrfRequest(new Request(`${ORIGIN}/api/v1/me`, {
      headers: { cookie: replacement.setCookie.split(";", 1)[0], "x-csrf-token": replacement.token },
    }), "s".repeat(64), issuedAt), true);
  }
});

test("JSON routes stop reading bodies after the configured byte limit", async (t) => {
  const { db, env, app } = setup();
  t.after(() => db.close());

  const email="oversized@example.test";
  const csrf=await authContext(app,env,email);
  const response=await browserJson(app,env,email,"POST","/api/v1/registrations",{padding:"x".repeat(70*1024)},csrf);
  assert.equal(response.status, 413);
  assert.equal((await response.json()).error.code, "PAYLOAD_TOO_LARGE");
});

test("username changes are weekly, old names are released, and deletion preserves an anonymized user row", async (t) => {
  const { db, env, app } = setup();
  t.after(() => db.close());

  const account = await register(app, env, "rename@example.com", "first_name");
  const tooSoon = await browserJson(app, env, "rename@example.com", "PATCH", "/api/v1/me/username", {
    username: "second_name",
  }, account.csrf);
  assert.equal(tooSoon.status, 409);
  assert.equal((await tooSoon.json()).error.code, "USERNAME_CHANGE_COOLDOWN");

  db.database.prepare("UPDATE users SET username_changed_at = username_changed_at - 700000 WHERE id = ?")
    .run(account.user.id);
  const changed = await browserJson(app, env, "rename@example.com", "PATCH", "/api/v1/me/username", {
    username: "second_name",
  }, account.csrf);
  await assertStatus(changed, 200);

  const oldAvailability = await (await app.fetch(new Request(`${ORIGIN}/api/v1/usernames/first_name/availability`), env)).json();
  assert.equal(oldAvailability.available, true);

  const deleted = await browserJson(app, env, "rename@example.com", "DELETE", "/api/v1/me", {
    confirmation: "second_name",
  }, account.csrf);
  assert.equal(deleted.status, 204);

  const row = db.database.prepare("SELECT status, username, deleted_at FROM users WHERE id = ?").get(account.user.id);
  assert.equal(row.status, "DELETED");
  assert.equal(row.username, null);
  assert.ok(row.deleted_at);
  assert.equal(
    db.database.prepare("SELECT COUNT(*) AS count FROM user_profiles WHERE user_id = ?").get(account.user.id).count,
    0,
  );
  const released = await (await app.fetch(new Request(`${ORIGIN}/api/v1/usernames/second_name/availability`), env)).json();
  assert.equal(released.available, true);
});
function readyRunnerStatus(overrides = {}) {
  return {
    state: "IDLE",
    readiness: {
      codexAuthenticated: true,
      codexAvailable: true,
      pythonAvailable: true,
      pipelineReady: true,
    },
    runnerVersion: "0.4.0-alpha.1",
    clientVersion: "0.3.0",
    usageSharePercent: 10,
    progress: {
      phase: "READY",
      processedCount: 0,
      startedAt: null,
      updatedAt: new Date().toISOString(),
    },
    safeErrorCode: null,
    ...overrides,
  };
}

async function runnerSync(app, env, accessToken, status, acknowledgement) {
  return app.fetch(nodeRequest(
    "/api/v1/node/runner-sync",
    accessToken,
    "POST",
    {
      status,
      ...(acknowledgement === undefined ? {} : { acknowledgement }),
    },
  ), env);
}

test("web staging uses full migrations and browser identity without Node", async (t) => {
  const { db, env, app } = setup();
  t.after(() => db.close());
  env.ASSIGNMENT_ISSUANCE_ENABLED = "false";
  env.WEB_RESEARCH_STAGING_ENABLED = "true";
  const email = "web-stage@example.com";
  const account = await register(app, env, email, "web_staging");
  const base = "/api/v1/me/web-research";
  const before = await app.fetch(new Request(ORIGIN+base,{headers:siteHeaders(email)}),env);
  await assertStatus(before,503);
  db.database.exec("BEGIN IMMEDIATE");
  try {
    for(const sql of ["0019_web_research.sql","0020_web_research_admission.sql","0021_web_research_staging.sql"]) db.database.exec(readFileSync(path.resolve(HERE,"../migrations",sql),"utf8"));
    db.database.exec("COMMIT");
  } catch(error){ db.database.exec("ROLLBACK"); throw error; }
  insertReadyClaimRound(db,env,"web-ready-stage");
  const state=await app.fetch(new Request(ORIGIN+base,{headers:siteHeaders(email)}),env);
  await assertStatus(state,200);assert.equal((await state.json()).balance,4);
  const payload={requestKey:randomUUID(),funding:"PLATFORM"};
  const noCsrf=await app.fetch(new Request(ORIGIN+base,{method:"POST",headers:{...siteHeaders(email),"content-type":"application/json",origin:ORIGIN},body:JSON.stringify(payload)}),env);
  await assertStatus(noCsrf,403);
  env.WEB_RESEARCH_REQUIRE_BACKGROUND_READY="true";
  const notReady=await browserJson(app,env,email,"POST",base,payload,account.csrf);
  await assertStatus(notReady,503);assert.equal((await notReady.json()).error.code,"BACKGROUND_NOT_READY");
  assert.equal(db.database.prepare("SELECT SUM(amount) AS n FROM web_research_credits WHERE user_id=?").get(account.user.id).n,4);
  env.WEB_RESEARCH_REQUIRE_BACKGROUND_READY="false";
  env.WEB_RESEARCH_TEST_OWNER_ID=randomUUID();
  const ownerOnly=await browserJson(app,env,email,"POST",base,payload,account.csrf);
  await assertStatus(ownerOnly,403);assert.equal((await ownerOnly.json()).error.code,"STAGING_OWNER_ONLY");
  assert.equal(db.database.prepare("SELECT SUM(amount) AS n FROM web_research_credits WHERE user_id=?").get(account.user.id).n,4);
  delete env.WEB_RESEARCH_TEST_OWNER_ID;
  const started=await browserJson(app,env,email,"POST",base,payload,account.csrf);
  await assertStatus(started,202);const first=await started.json();
  assert.equal(first.balance,3);assert.equal(first.job.phase,"QUEUED");
  assert.equal(db.database.prepare("SELECT COUNT(*) AS n FROM node_sessions").get().n,0);
  const replay=await browserJson(app,env,email,"POST",base,payload,account.csrf);
  await assertStatus(replay,200);assert.equal((await replay.json()).job.id,first.job.id);
  const other=await register(app,env,"web-other@example.com","web_other");
  const wrong=await browserJson(app,env,"web-other@example.com","POST",base+"/"+first.job.id+"/cancel",{},other.csrf);
  await assertStatus(wrong,404);
  const otherDetail=await app.fetch(new Request(ORIGIN+base+"/"+first.job.id,{headers:siteHeaders("web-other@example.com")}),env);
  await assertStatus(otherDetail,404);
  const ownDetail=await app.fetch(new Request(ORIGIN+base+"/"+first.job.id,{headers:siteHeaders(email)}),env);
  await assertStatus(ownDetail,200);assert.equal((await ownDetail.json()).report,null);
  const stopped=await browserJson(app,env,email,"POST",base+"/"+first.job.id+"/cancel",{},account.csrf);
  await assertStatus(stopped,200);assert.equal((await stopped.json()).balance,4);
  env.WEB_RESEARCH_VAULT_KEY="a".repeat(64);
  const fakeKey="sk-fixture_"+"x".repeat(30);
  const connect=await browserJson(app,env,email,"POST",base+"/credential",{apiKey:fakeKey},account.csrf);
  await assertStatus(connect,201);assert.deepEqual(await connect.json(),{configured:true});
  const configured=await app.fetch(new Request(ORIGIN+base,{headers:siteHeaders(email)}),env);
  const configuredBody=await configured.json();assert.equal(configuredBody.byokConfigured,true);assert(!JSON.stringify(configuredBody).includes(fakeKey));
  assert(!JSON.stringify(db.database.prepare("SELECT * FROM web_research_vault").all()).includes(fakeKey));
  const otherConfig=await app.fetch(new Request(ORIGIN+base,{headers:siteHeaders("web-other@example.com")}),env);
  assert.equal((await otherConfig.json()).byokConfigured,false);
  const ownFunding=await browserJson(app,env,email,"POST",base,{requestKey:randomUUID(),funding:"BYOK"},account.csrf);
  await assertStatus(ownFunding,202);const own=await ownFunding.json();assert.equal(own.balance,4);assert.equal(own.job.funding,"BYOK");
  const revoke=await browserJson(app,env,email,"DELETE",base+"/credential",{},account.csrf);
  await assertStatus(revoke,200);assert.equal(db.database.prepare("SELECT COUNT(*) AS n FROM web_research_vault").get().n,0);
  const cancelledOwn=await browserJson(app,env,email,"POST",base+"/"+own.job.id+"/cancel",{},account.csrf);
  await assertStatus(cancelledOwn,200);assert.equal((await cancelledOwn.json()).balance,4);
  const feed=await app.fetch(new Request(ORIGIN+"/api/v1/community"),env);
  await assertStatus(feed,404);
  await assertStatus(await app.fetch(new Request(ORIGIN+"/api/v1/community/web-publications"),env),200);
});

test("staging web scheduler requires a dedicated service identity and never runs in production", async (t) => {
  const { db, env, app }=setup();
  t.after(()=>db.close());
  env.ASSIGNMENT_ISSUANCE_ENABLED="false";
  env.WEB_RESEARCH_STAGING_ENABLED="true";
  env.WEB_RESEARCH_EXECUTION_ENABLED="true";
  env.WEB_RESEARCH_SCHEDULER_TOKEN="z".repeat(64);
  env.WEB_RESEARCH_PLATFORM_API_KEY="fixture-not-a-real-key";
  const tick="/api/v1/runner/web-research/tick";
  const request=(pathname,headers)=>app.fetch(new Request(ORIGIN+pathname,{method:"POST",headers}),env);
  const edge=serviceTokenHeaders(env),auth={...edge,authorization:"Bearer "+env.WEB_RESEARCH_SCHEDULER_TOKEN};
  await assertStatus(await request(tick,{}),401);
  await assertStatus(await request(tick,{...edge,authorization:"Bearer "+env.RUNNER_API_TOKEN}),401);
  await assertStatus(await request(tick,{authorization:auth.authorization}),401);
  const missing=await request(tick,auth);await assertStatus(missing,503);
  for(const sql of ["0019_web_research.sql","0020_web_research_admission.sql","0021_web_research_staging.sql"])db.database.exec(readFileSync(path.resolve(HERE,"../migrations",sql),"utf8"));
  const idle=await request(tick,auth);await assertStatus(idle,200);assert.deepEqual(await idle.json(),{status:"IDLE"});
  await assertStatus(await request("/api/v1/runner/jobs/run-once",auth),404);
  env.WEB_RESEARCH_EXECUTION_ENABLED="false";await assertStatus(await request(tick,auth),404);
  env.WEB_RESEARCH_EXECUTION_ENABLED="true";env.ENVIRONMENT="production";await assertStatus(await request(tick,auth),404);
});

test("signed QStash staging callback is bounded, deduplicated, and isolated",async t=>{
 const {db,env,app}=setup();t.after(()=>db.close());
 const {SignJWT}=await import('jose');
 const {createHash}=await import('node:crypto');
 env.ASSIGNMENT_ISSUANCE_ENABLED='false';env.WEB_RESEARCH_STAGING_ENABLED='true';env.WEB_RESEARCH_EXECUTION_ENABLED='true';env.WEB_RESEARCH_QSTASH_STAGING_ENABLED='true';
 env.WEB_RESEARCH_PLATFORM_API_KEY='synthetic-only';env.WEB_RESEARCH_QSTASH_CURRENT_SIGNING_KEY='fixture-current-signing-key-not-real';env.WEB_RESEARCH_QSTASH_NEXT_SIGNING_KEY='fixture-next-signing-key-not-real';
 const uri=ORIGIN+'/api/v1/runner/web-research/qstash',body='{"kind":"web-research-tick-v1"}';
 const sign=async (jti,key=env.WEB_RESEARCH_QSTASH_CURRENT_SIGNING_KEY)=>new SignJWT({body:createHash('sha256').update(body).digest('base64url')}).setProtectedHeader({alg:'HS256'}).setIssuer('Upstash').setSubject(uri).setIssuedAt().setExpirationTime('2m').setJti(jti).sign(new TextEncoder().encode(key));
 const call=(signature,id,payload=body)=>app.fetch(new Request(uri,{method:'POST',headers:{'upstash-signature':signature,'upstash-message-id':id},body:payload}),env);
 const a=await sign('a');await assertStatus(await call('', 'm1'),401);
 await assertStatus(await call(a,'m1'),503);
 for(const sql of ['0019_web_research.sql','0020_web_research_admission.sql','0021_web_research_staging.sql','0023_web_research_qstash.sql'])db.database.exec(readFileSync(path.resolve(HERE,'../migrations',sql),'utf8'));
 await assertStatus(await call(a,'m1','{}'),401);
 await assertStatus(await call(await sign('wrong','unexpected-fixture-signing-key'),'m1'),401);
 const first=await call(a,'m1');await assertStatus(first,200);assert.deepEqual(await first.json(),{status:'IDLE'});
 assert.deepEqual(await(await call(a,'m1')).json(),{status:'NOOP'});
 assert.deepEqual(await(await call(a,'other')).json(),{status:'NOOP'});
 const second=await call(await sign('b',env.WEB_RESEARCH_QSTASH_NEXT_SIGNING_KEY),'m2');await assertStatus(second,200);assert.deepEqual(await second.json(),{status:'IDLE'});
 const rows=db.database.prepare('SELECT outcome FROM web_research_qstash_receipts').all();assert.deepEqual(rows.map(r=>r.outcome),['DONE','DONE']);
 env.WEB_RESEARCH_PLATFORM_API_KEY='';
 const failed=await sign('failure');
 assert.deepEqual(await(await call(failed,'failed')).json(),{status:'RECOVERY_REQUIRED'});
 assert.deepEqual(await(await call(failed,'failed')).json(),{status:'NOOP'});
 assert.equal(db.database.prepare("SELECT outcome FROM web_research_qstash_receipts WHERE message_id='failed'").get().outcome,'FAILED');
 env.WEB_RESEARCH_PLATFORM_API_KEY='synthetic-only';
 const now=Math.floor(Date.now()/1000),day=Math.floor(now/86400);
 for(let n=0;n<497;n++)db.database.prepare("INSERT INTO web_research_qstash_receipts(message_id,signature_hash,received_at,utc_day,outcome) VALUES(?,?,?,?,'RESERVED')").run('fixture-'+n,createHash('sha256').update('fixture-'+n).digest('hex'),now,day);
 const capped=await call(await sign('c'),'m3');assert.deepEqual(await capped.json(),{status:'NOOP'});
 assert.equal(db.database.prepare('SELECT COUNT(*) AS n FROM web_research_qstash_receipts').get().n,500);
 env.WEB_RESEARCH_QSTASH_STAGING_ENABLED='false';await assertStatus(await call(await sign('d'),'m4'),404);
 env.WEB_RESEARCH_QSTASH_STAGING_ENABLED='true';env.ENVIRONMENT='production';await assertStatus(await call(await sign('e'),'m5'),404);
});

test("signed QStash callbacks advance a recorded science job through real D1 routes",async t=>{
 const {db,env,app}=setup();t.after(()=>db.close());
 const {SignJWT}=await import('jose');
 const {ArtifactService}=await import('../dist/services/artifact-service.js');
 const {FIXTURE_CREATED_AT,FIXTURE_TRIGGER_CANDID,FIXTURE_SNAPSHOT_JD}=await import('./support/runner-fixture.mjs');
 env.ASSIGNMENT_ISSUANCE_ENABLED='false';env.WEB_RESEARCH_STAGING_ENABLED='true';env.WEB_RESEARCH_EXECUTION_ENABLED='true';env.WEB_RESEARCH_QSTASH_STAGING_ENABLED='true';
 env.WEB_RESEARCH_QSTASH_PUBLISH_ENABLED='true';env.WEB_RESEARCH_QSTASH_TOKEN='fixture-qstash-only';env.WEB_RESEARCH_PLATFORM_API_KEY='synthetic-only';env.WEB_RESEARCH_QSTASH_CURRENT_SIGNING_KEY='fixture-current-signing-key-not-real';env.WEB_RESEARCH_QSTASH_NEXT_SIGNING_KEY='fixture-next-signing-key-not-real';
 for(const sql of ['0019_web_research.sql','0020_web_research_admission.sql','0021_web_research_staging.sql','0023_web_research_qstash.sql','0024_web_research_qstash_outbox.sql'])db.database.exec(readFileSync(path.resolve(HERE,'../migrations',sql),'utf8'));
 for(const sql of ['0033_web_publication_intent.sql','0034_web_publication_existing_consent.sql'])db.database.exec(readFileSync(path.resolve(HERE,'../migrations',sql),'utf8'));
 const f=await buildRecordedBundleFixture({fixtureObjectId:'ZTF26fixture'}),now=Math.floor(Date.now()/1000),createdAt=Math.floor(Date.parse(FIXTURE_CREATED_AT)/1000);
 const service=new ArtifactService(env,new ScientificRepository(db));
 const put=async(kind,bytes)=>service.putBytes({kind,bytes,now,mediaType:['PACKET_ARCHIVE','SSO_EVIDENCE','SOURCE_SNAPSHOT'].includes(kind)?'application/zip':kind==='PACKET_MANIFEST'?'text/plain':'application/json'});
 const hashes={};for(const [kind,bytes] of f.artifacts)hashes[kind]=(await put(kind,bytes)).sha256;
 env.CURRENT_PROTOCOL_MANIFEST_SHA256=hashes.PROTOCOL_MANIFEST;
 const receipt=(await put('SOURCE_RECEIPT',new TextEncoder().encode('{"fixture":true}'))).sha256,snapshot=(await put('SOURCE_SNAPSHOT',f.snapshot.zipBytes)).sha256;
 const source=randomUUID(),round=randomUUID();
 db.database.prepare(`INSERT INTO source_receipts(id,source,survey,source_object_id,object_fingerprint,trigger_candid,trigger_jd,live_filter_version,live_filter_sha256,protocol_version,receipt_artifact_sha256,snapshot_artifact_sha256,fetched_at,created_at) VALUES(?,'BABAMUL','ZTF',?,?,?,?, 'fixture',?,'cloud-analysis-protocol-v3',?,?,?,?)`).run(source,f.full.objectId,f.objectFingerprint,FIXTURE_TRIGGER_CANDID,FIXTURE_SNAPSHOT_JD,'a'.repeat(64),receipt,snapshot,createdAt,createdAt);
 db.database.prepare(`INSERT INTO object_rounds(id,source_receipt_id,source,survey,source_object_id,object_fingerprint,protocol_version,state,created_at) SELECT ?,id,source,survey,source_object_id,object_fingerprint,protocol_version,'ACTIVE',? FROM source_receipts WHERE id=?`).run(round,createdAt,source);
 db.database.prepare('INSERT INTO object_round_order(object_round_id) VALUES(?)').run(round);
 db.database.prepare(`INSERT INTO scientific_bundles(object_round_id,packet_id,packet_content_sha256,packet_archive_sha256,packet_manifest_sha256,sso_evidence_sha256,sso_summary_sha256,protocol_manifest_sha256,state,created_at) VALUES(?,?,?,?,?,?,?,?,'READY',?)`).run(round,f.packetResult.packetId,f.packetResult.contentSha256,hashes.PACKET_ARCHIVE,hashes.PACKET_MANIFEST,hashes.SSO_EVIDENCE,hashes.SSO_SUMMARY,hashes.PROTOCOL_MANIFEST,createdAt);
 const originalFetch=globalThis.fetch;let modelCalls=0,published=[];
 globalThis.fetch=async(url,options)=>{
  if(String(url).startsWith('https://qstash-eu-central-1.upstash.io/v2/publish/')){
   assert.equal(url,'https://qstash-eu-central-1.upstash.io/v2/publish/'+ORIGIN+'/api/v1/runner/web-research/qstash');
   assert.equal(options.body,'{"kind":"web-research-tick-v1"}');assert.equal(options.headers['Upstash-Retries'],'0');
   published.push(options.headers['Upstash-Deduplication-Id']);return new Response('{}');
  }
  assert.equal(String(url),'https://api.openai.com/v1/responses');
  assert.equal(options.headers.authorization,'Bearer synthetic-only');
  const req=JSON.parse(options.body),state=JSON.parse(req.input[1].content);modelCalls++;
  assert.equal(state.eligibility.knownMatchStatus,'NOT_APPLICABLE');assert(!state.availableTests.some(t=>t.tool==='solar_system'&&t.purpose==='known_match'));
  const decision=state.attempted.length?{kind:'finish',action:'LIKELY_ARTIFACT',evidenceIds:state.evidence.filter(e=>e.status==='COMPLETE').map(e=>e.id),rationale:'Recorded trigger stamp has deterministic central mask contamination',limitation:'Synthetic model and recorded fixture'}:{kind:'tool',tool:'photometry',purpose:'epochs',question:'Brightness?',hypothesis:'Variation',expectedEvidence:'Epochs'};
  return new Response(JSON.stringify({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(decision)}]}]}));
 };
 t.after(()=>{globalThis.fetch=originalFetch});
 const email='qstash-fixture@example.com',account=await register(app,env,email,'qstash_fixture'),base='/api/v1/me/web-research';
 const started=await browserJson(app,env,email,'POST',base,{requestKey:randomUUID(),funding:'PLATFORM',publication:'PUBLIC'},account.csrf);await assertStatus(started,202);
 const job=(await started.json()).job;
 async function history(){const r=await app.fetch(new Request(ORIGIN+base,{headers:siteHeaders(email)}),env);await assertStatus(r,200);return (await r.json()).jobs.find(x=>x.id===job.id);}
 const queued=await history();assert.equal(queued.stage,'QUEUED');assert.equal(queued.objectLabel,f.full.objectId);assert.equal(queued.creditState,'CHARGED');assert.equal(queued.checksCompleted,0);assert(queued.maxModelCalls>=1);
 assert.equal(published.length,1);
 const uri=ORIGIN+'/api/v1/runner/web-research/qstash',body='{"kind":"web-research-tick-v1"}';
 async function send(id){
  const signature=await new SignJWT({body:createHash('sha256').update(body).digest('base64url')}).setProtectedHeader({alg:'HS256'}).setIssuer('Upstash').setSubject(uri).setIssuedAt().setExpirationTime('2m').setJti(id).sign(new TextEncoder().encode(env.WEB_RESEARCH_QSTASH_CURRENT_SIGNING_KEY));
  const resp=await app.fetch(new Request(uri,{method:'POST',headers:{'upstash-signature':signature,'upstash-message-id':id},body}),env);await assertStatus(resp,200);return (await resp.json()).status;
 }
 // First callback verifies bundle applicability without reserving a model
 // call or fabricating a completed check. The next callback has a fresh lease.
 assert.equal(await send('fixture-1'),'RUNNING');assert.equal(published.length,2);assert.equal(modelCalls,0);
 const preflight=await history();assert.equal(preflight.checksCompleted,0);assert.equal(preflight.modelCalls,0);
 const verifiedSnapshot=JSON.parse(db.database.prepare('SELECT snapshot FROM web_research_jobs WHERE id=?').get(job.id).snapshot).state;
 assert.equal(verifiedSnapshot.toolApplicability.plannedSsoQueries,0);assert.equal(verifiedSnapshot.events.at(-1).kind,'TOOL_APPLICABILITY_VERIFIED');assert.equal(verifiedSnapshot.evidence.length,0);
 assert.equal(await send('fixture-1'),'NOOP');assert.equal(modelCalls,0);assert.equal(published.length,2);
 assert.equal(await send('fixture-2'),'WAITING_TOOL');assert.equal(published.length,3);
 assert.equal((await history()).stage,'CHECKING_EVIDENCE');
 assert.equal(await send('fixture-2'),'NOOP');assert.equal(modelCalls,1);
 assert.equal(await send('fixture-3'),'RUNNING');assert.equal(published.length,4);
 const assessed=await history();assert.equal(assessed.stage,'ASSESSING_EVIDENCE');assert.equal(assessed.checksCompleted,1);
 assert.equal(await send('fixture-4'),'COMPLETE');assert.equal(modelCalls,2);assert.equal(published.length,4);assert.equal(new Set(published).size,4);
 const detail=await app.fetch(new Request(ORIGIN+base+'/'+job.id,{headers:siteHeaders(email)}),env);await assertStatus(detail,200);
 const dossier=await detail.json();assert.equal(dossier.report.action,'LIKELY_ARTIFACT');assert.equal(dossier.evidence.length,1);assert(dossier.evidence[0].data.packetAssessment.claims.some(e=>e.claimCode==='TRIGGER_CENTRAL_MASK_CONTAMINATION'));assert.equal(dossier.publication,'PUBLIC');
 const publicFeed=await app.fetch(new Request(ORIGIN+'/api/v1/community/web-publications'),env);await assertStatus(publicFeed,200);const webPosts=(await publicFeed.json()).publications;assert.equal(webPosts.length,1);assert.equal(webPosts[0].author,'qstash_fixture');assert.equal(webPosts[0].outcome,'LIKELY_ARTIFACT');assert.equal(dossier.publicationId,webPosts[0].id);
 const direct=await app.fetch(new Request(ORIGIN+'/api/v1/community/web-publications/'+webPosts[0].id),env);await assertStatus(direct,200);assert.deepEqual((await direct.json()).publications,webPosts);
 const missing=await app.fetch(new Request(ORIGIN+'/api/v1/community/web-publications/'+'0'.repeat(64)),env);await assertStatus(missing,404);
 for(const plane of ['science','template','difference']){
 const image=await app.fetch(new Request(ORIGIN+'/api/v1/community/web-publications/'+webPosts[0].id+'/images/'+plane+'?author=qstash_fixture&object=ZTF26fixture'),env);
 await assertStatus(image,200);assert.equal(image.headers.get('content-type'),'image/png');assert.deepEqual([...new Uint8Array(await image.arrayBuffer()).subarray(0,8)],[137,80,78,71,13,10,26,10]);
 }
 const wrong=await app.fetch(new Request(ORIGIN+'/api/v1/community/web-publications/'+webPosts[0].id+'/images/science?author=other_user&object=ZTF26fixture'),env);await assertStatus(wrong,404);

 assert.equal(dossier.objectLabel,f.full.objectId);assert.deepEqual(dossier.checks,[{tool:'photometry',purpose:'epochs',status:'COMPLETE',evidenceId:dossier.evidence[0].id}]);assert.equal((await history()).stage,'FINISHED');
 assert.equal(await send('fixture-5'),'IDLE');
});

test("staged managed identity preserves legacy account and requires explicit linking",async t=>{
 const {db,env,app}=setup();t.after(()=>db.close());
 const legacyEmail='legacy@example.com',legacy=await register(app,env,legacyEmail,'legacy_account');
 const other=await register(app,env,'other@example.com','other_account');
 env.ASSIGNMENT_ISSUANCE_ENABLED='false';env.WEB_RESEARCH_STAGING_ENABLED='true';
 for(const sql of ['0019_web_research.sql','0020_web_research_admission.sql','0021_web_research_staging.sql'])db.database.exec(readFileSync(path.resolve(HERE,'../migrations',sql),'utf8'));
 const before=db.database.prepare('SELECT id,user_id,provider,subject_hash FROM auth_identities ORDER BY id').all();
 const legal=db.database.prepare('SELECT id,identity_id FROM legal_acceptances ORDER BY id').all();
 db.database.exec('BEGIN IMMEDIATE');
 try{db.database.exec(readFileSync(path.resolve(HERE,'../migrations/0025_web_multi_identity.sql'),'utf8'));db.database.exec('COMMIT');}catch(e){db.database.exec('ROLLBACK');throw e;}
 assert.deepEqual(db.database.prepare('SELECT id,user_id,provider,subject_hash FROM auth_identities ORDER BY id').all(),before);
 assert.deepEqual(db.database.prepare('SELECT id,identity_id FROM legal_acceptances ORDER BY id').all(),legal);
 assert.deepEqual(db.database.prepare('PRAGMA foreign_key_check').all(),[]);
 env.WEB_MULTI_IDENTITY_STAGING_ENABLED='true';env.WEB_MANAGED_AUTH_ORIGIN='https://fixtureprojectref.supabase.co';env.WEB_MANAGED_AUTH_PUBLISHABLE_KEY='sb_publishable_fixture_test';
 const config=async()=>{const r=await app.fetch(new Request(ORIGIN+'/api/v1/auth/managed/config'),env);await assertStatus(r,200);return r.json()};
 assert.deepEqual(await config(),{enabled:false});
 env.WEB_MANAGED_AUTH_GOOGLE_ENABLED='true';env.WEB_MANAGED_AUTH_EMAIL_ENABLED='true';
 assert.deepEqual(await config(),{enabled:true,origin:env.WEB_MANAGED_AUTH_ORIGIN,publishableKey:env.WEB_MANAGED_AUTH_PUBLISHABLE_KEY,google:true,email:true});
 env.WEB_MANAGED_AUTH_PUBLISHABLE_KEY='sb_secret_fixture';assert.deepEqual(await config(),{enabled:false});env.WEB_MANAGED_AUTH_PUBLISHABLE_KEY='sb_publishable_fixture_test';
 const originalFetch=globalThis.fetch,managed1=randomUUID(),managed2=randomUUID();t.after(()=>{globalThis.fetch=originalFetch;});
 const users=new Map([['fixture.one.token',managed1],['fixture.two.token',managed2]]);
 globalThis.fetch=async(url,init)=>{
  assert.equal(url,env.WEB_MANAGED_AUTH_ORIGIN+'/auth/v1/user');assert.equal(init.headers.apikey,env.WEB_MANAGED_AUTH_PUBLISHABLE_KEY);
  const id=users.get(init.headers.authorization.slice(7));if(!id)return new Response('{}',{status:401});
  return new Response(JSON.stringify({id,email:legacyEmail,email_confirmed_at:'2026-01-01T00:00:00Z',is_anonymous:false,app_metadata:{providers:['google','email']}}));
 };
 const managedHeaders=(token='fixture.one.token')=>({'x-astragents-auth-provider':'managed',authorization:'Bearer '+token});
 const ctx=async(headers)=>{const r=await app.fetch(new Request(ORIGIN+'/api/v1/auth/context',{headers}),env);await assertStatus(r,200);const body=await r.json();return{body,cookie:cookieFrom(r),csrfToken:body.csrfToken}};
 const mutate=(headers,csrf,path,body)=>app.fetch(new Request(ORIGIN+path,{method:'POST',headers:{...headers,origin:ORIGIN,cookie:csrf.cookie,'x-csrf-token':csrf.csrfToken,'content-type':'application/json'},body:JSON.stringify(body)}),env);
 const unknown=await ctx(managedHeaders());assert.equal(unknown.body.registrationRequired,true);assert.equal(unknown.body.identity.provider,'MANAGED_AUTH');
 assert.equal((await ctx(managedHeaders('bad.token.value'))).body.authenticated,false);
 const creditsBefore=db.database.prepare('SELECT COALESCE(SUM(amount),0) AS n FROM web_research_credits WHERE user_id=?').get(legacy.user.id).n;
 const linkPath='/api/v1/me/identities/link';
 await assertStatus(await mutate(managedHeaders(),unknown,linkPath,{attach:'MANAGED_AUTH'}),401);
 const both={...siteHeaders(legacyEmail),...managedHeaders()};
 await assertStatus(await mutate(both,legacy.csrf,linkPath,{attach:'MANAGED_AUTH'}),200);
 const existing=await ctx(managedHeaders());assert.equal(existing.body.registrationRequired,false);assert.equal(existing.body.user.id,legacy.user.id);
 assert.equal(db.database.prepare('SELECT COALESCE(SUM(amount),0) AS n FROM web_research_credits WHERE user_id=?').get(legacy.user.id).n,creditsBefore);
 const otherBoth={...siteHeaders('other@example.com'),...managedHeaders()};
 await assertStatus(await mutate(otherBoth,other.csrf,linkPath,{attach:'MANAGED_AUTH'}),409);
 // An independent verified managed subject with the same email must register separately.
 const second=await ctx(managedHeaders('fixture.two.token'));assert.equal(second.body.registrationRequired,true);
 const created=await mutate(managedHeaders('fixture.two.token'),second,'/api/v1/registrations',{username:'managed_account',termsVersion:env.CURRENT_TERMS_VERSION,privacyVersion:env.CURRENT_PRIVACY_VERSION});
 await assertStatus(created,201);const managedAccount=(await created.json()).user;assert.notEqual(managedAccount.id,legacy.user.id);
 assert.equal(db.database.prepare('SELECT COALESCE(SUM(amount),0) AS n FROM web_research_credits WHERE user_id=?').get(managedAccount.id).n,4);
 await assertStatus(await mutate(siteHeaders(legacyEmail),legacy.csrf,'/api/v1/me/identities/unlink',{provider:'MANAGED_AUTH'}),200);
 assert.equal((await ctx(managedHeaders())).body.accountState,'IDENTITY_REVOKED');
 assert.equal((await ctx(siteHeaders(legacyEmail))).body.user.id,legacy.user.id);
 const managedCsrf=await ctx(managedHeaders('fixture.two.token'));
 const deleted=await app.fetch(new Request(ORIGIN+'/api/v1/me',{method:'DELETE',headers:{...managedHeaders('fixture.two.token'),origin:ORIGIN,cookie:managedCsrf.cookie,'x-csrf-token':managedCsrf.csrfToken,'content-type':'application/json'},body:JSON.stringify({confirmation:'managed_account'})}),env);
 await assertStatus(deleted,204);
 assert.equal((await ctx(managedHeaders('fixture.two.token'))).body.accountState,'DELETED');
 assert.equal(db.database.prepare("SELECT COUNT(*) AS n FROM legal_acceptances WHERE user_id=?").get(managedAccount.id).n,2);
 env.ENVIRONMENT='production';assert.equal((await ctx(managedHeaders('fixture.two.token'))).body.authenticated,false);assert.deepEqual(await config(),{enabled:false});
});

test("staged managed identity verifies pinned public asymmetric claims locally",async t=>{
 const {db,env,app}=setup();t.after(()=>db.close());
 env.ASSIGNMENT_ISSUANCE_ENABLED='false';env.WEB_RESEARCH_STAGING_ENABLED='true';env.WEB_MULTI_IDENTITY_STAGING_ENABLED='true';
 env.WEB_MANAGED_AUTH_ORIGIN='https://fixtureprojectref.supabase.co';env.WEB_MANAGED_AUTH_PUBLISHABLE_KEY='sb_publishable_fixture_test';
 for(const sql of ['0019_web_research.sql','0020_web_research_admission.sql','0021_web_research_staging.sql','0025_web_multi_identity.sql'])db.database.exec(readFileSync(path.resolve(HERE,'../migrations',sql),'utf8'));
 const {generateKeyPair,exportJWK,SignJWT}=await import('jose');
 const {publicKey,privateKey}=await generateKeyPair('ES256');
 env.WEB_MANAGED_AUTH_JWKS=JSON.stringify({keys:[{...await exportJWK(publicKey),kid:'fixture-ec-1',alg:'ES256'}]});
 const id=randomUUID();
 const token=await new SignJWT({email:'fixture@example.test',role:'authenticated',session_id:randomUUID(),is_anonymous:false,app_metadata:{providers:['email']}}).setProtectedHeader({alg:'ES256',kid:'fixture-ec-1'}).setIssuer(env.WEB_MANAGED_AUTH_ORIGIN+'/auth/v1').setAudience('authenticated').setSubject(id).setIssuedAt().setExpirationTime('20m').sign(privateKey);
 const res=await app.fetch(new Request(ORIGIN+'/api/v1/auth/context',{headers:{'x-astragents-auth-provider':'managed',authorization:'Bearer '+token}}),env);
 await assertStatus(res,200);const ctx=await res.json();assert.equal(ctx.authenticated,true);assert.equal(ctx.identity.provider,'MANAGED_AUTH');assert.equal(ctx.registrationRequired,true);
 const registered=await app.fetch(new Request(ORIGIN+'/api/v1/registrations',{method:'POST',headers:{'x-astragents-auth-provider':'managed',authorization:'Bearer '+token,origin:ORIGIN,'x-csrf-token':ctx.csrfToken,'content-type':'application/json'},body:JSON.stringify({username:'signed_managed',termsVersion:env.CURRENT_TERMS_VERSION,privacyVersion:env.CURRENT_PRIVACY_VERSION})}),env);
 await assertStatus(registered,201);
 const registeredUser=(await registered.json()).user;
 assert.equal(db.database.prepare('SELECT COALESCE(SUM(amount),0) AS n FROM web_research_credits WHERE user_id=?').get(registeredUser.id).n,4);
 // A correctly signed fixture is still rejected when it lacks the expected application claims.
 const incomplete=await new SignJWT({role:'authenticated'}).setProtectedHeader({alg:'ES256',kid:'fixture-ec-1'}).setIssuer(env.WEB_MANAGED_AUTH_ORIGIN+'/auth/v1').setAudience('authenticated').setSubject(id).setIssuedAt().setExpirationTime('20m').sign(privateKey);
 const bad=await app.fetch(new Request(ORIGIN+'/api/v1/auth/context',{headers:{'x-astragents-auth-provider':'managed',authorization:'Bearer '+incomplete}}),env);
 await assertStatus(bad,200);assert.equal((await bad.json()).authenticated,false);
});

test("browser empty pool creates a pending candidate without debiting credits; cancellation is owner scoped",async t=>{
 const {db,env,app}=setup();t.after(()=>db.close());
 Object.assign(env,{ASSIGNMENT_ISSUANCE_ENABLED:'false',WEB_RESEARCH_STAGING_ENABLED:'true',WEB_RESEARCH_EXECUTION_ENABLED:'true',WEB_CANDIDATE_REFILL_ENABLED:'true',WEB_RESEARCH_QSTASH_STAGING_ENABLED:'true',WEB_RESEARCH_QSTASH_PUBLISH_ENABLED:'true',WEB_RESEARCH_QSTASH_TOKEN:'fixture',WEB_RESEARCH_QSTASH_CURRENT_SIGNING_KEY:'fixture-signing-key',WEB_RESEARCH_QSTASH_NEXT_SIGNING_KEY:'fixture-signing-key-next',WEB_RESEARCH_PLATFORM_API_KEY:'fixture',BABAMUL_API_TOKEN:'fixture',ASTRAGRID_PACKET_SECRET:'p'.repeat(32),ASTRAGENTS_OBJECT_FINGERPRINT_KEY:'f'.repeat(32)});
 for(const sql of ['0019_web_research.sql','0020_web_research_admission.sql','0021_web_research_staging.sql','0023_web_research_qstash.sql','0024_web_research_qstash_outbox.sql','0027_web_candidate_refills.sql'])db.database.exec(readFileSync(path.resolve(HERE,'../migrations',sql),'utf8'));
 db.database.exec(readFileSync(path.resolve(HERE,'../migrations/0029_web_candidate_prefill.sql'),'utf8'));
 let publications=0;
 t.mock.method(globalThis,'fetch',async(url,opts)=>{assert.match(String(url),/^https:\/\/qstash-eu-central-1\.upstash\.io\/v2\/publish\//);assert.equal(opts.body,'{"kind":"web-research-tick-v1"}');publications++;return new Response('{}')});
 const email='pending-fixture@example.com',account=await register(app,env,email,'pending_fixture'),base='/api/v1/me/web-research',requestKey=randomUUID();
 const otherEmail='other-pending@example.com',other=await register(app,env,otherEmail,'other_pending');
 const started=await browserJson(app,env,email,'POST',base,{requestKey,funding:'PLATFORM'},account.csrf);await assertStatus(started,202);
 const first=await started.json();assert.equal(first.balance,4);assert.equal(first.job.phase,'QUEUED');assert.equal(publications,1);
 const replay=await browserJson(app,env,email,'POST',base,{requestKey,funding:'PLATFORM'},account.csrf);await assertStatus(replay,202);assert.equal((await replay.json()).job.id,first.job.id);assert.equal(publications,1);
 await assertStatus(await browserJson(app,env,otherEmail,'POST',base+'/'+first.job.id+'/cancel',{},other.csrf),404);
 const cancelled=await browserJson(app,env,email,'POST',base+'/'+first.job.id+'/cancel',{},account.csrf);await assertStatus(cancelled,200);assert.equal((await cancelled.json()).balance,4);
 assert.equal(db.database.prepare("SELECT COUNT(*) AS n FROM web_research_jobs").get().n,0);
 assert.equal(db.database.prepare("SELECT COUNT(*) AS n FROM web_research_credits WHERE kind='DEBIT'").get().n,0);
});

test("signed live probe is one shot and does not create research credits or jobs",async t=>{
 const {db,env,app}=setup();t.after(()=>db.close());
 const {SignJWT}=await import("jose");
 Object.assign(env,{ASSIGNMENT_ISSUANCE_ENABLED:"false",WEB_RESEARCH_STAGING_ENABLED:"true",WEB_RESEARCH_EXECUTION_ENABLED:"true",WEB_RESEARCH_QSTASH_STAGING_ENABLED:"true",WEB_RESEARCH_QSTASH_CURRENT_SIGNING_KEY:"fixture-current-signing-key-not-real",WEB_RESEARCH_QSTASH_NEXT_SIGNING_KEY:"fixture-next-signing-key-not-real",WEB_CANDIDATE_PROBE_ENABLED:"true"});
 for(const sql of ["0019_web_research.sql","0020_web_research_admission.sql","0021_web_research_staging.sql","0023_web_research_qstash.sql"])db.database.exec(readFileSync(path.resolve(HERE,"../migrations",sql),"utf8"));
 db.database.exec(readFileSync(path.resolve(HERE,"../migrations/0030_web_candidate_probe.sql"),"utf8"));
 // Missing provider config deliberately fails before any external request.
 delete env.BABAMUL_API_TOKEN;let outbound=0;t.mock.method(globalThis,"fetch",async()=>{outbound++;throw new Error("unexpected fetch")});
 const uri=ORIGIN+"/api/v1/runner/web-research/qstash",body='{"kind":"web-research-tick-v1"}';
 const signature=await new SignJWT({body:createHash("sha256").update(body).digest("base64url")}).setProtectedHeader({alg:"HS256"}).setIssuer("Upstash").setSubject(uri).setIssuedAt().setExpirationTime("2m").sign(new TextEncoder().encode(env.WEB_RESEARCH_QSTASH_CURRENT_SIGNING_KEY));
 const response=await app.fetch(new Request(uri,{method:"POST",headers:{"upstash-signature":signature,"upstash-message-id":"probe-fixture"},body}),env);
 await assertStatus(response,200);assert.equal((await response.json()).status,"PROBE_FAILED");
 assert.equal(db.database.prepare("SELECT state FROM web_candidate_probe_receipts").get().state,"FAILED");
 assert.equal(db.database.prepare("SELECT COUNT(*) AS n FROM web_research_jobs").get().n,0);
 assert.equal(db.database.prepare("SELECT COUNT(*) AS n FROM web_research_credits").get().n,0);
 assert.equal(outbound,0);
});

test("public production temporary model pilot exposes one global fresh candidate slot without charging pending users",async t=>{
 const {db,env,app}=setup();t.after(()=>db.close());
 Object.assign(env,{ENVIRONMENT:'production',ASSIGNMENT_ISSUANCE_ENABLED:'false',WEB_RESEARCH_RELEASE_ENABLED:'true',WEB_RESEARCH_RELEASE_PUBLIC_ENABLED:'true',WEB_RESEARCH_EXECUTION_ENABLED:'true',WEB_CANDIDATE_REFILL_ENABLED:'true',WEB_RESEARCH_QSTASH_STAGING_ENABLED:'true',WEB_RESEARCH_QSTASH_PUBLISH_ENABLED:'true',WEB_RESEARCH_QSTASH_TOKEN:'fixture',WEB_RESEARCH_QSTASH_CURRENT_SIGNING_KEY:'fixture-signing-key',WEB_RESEARCH_QSTASH_NEXT_SIGNING_KEY:'fixture-signing-key-next',WEB_RESEARCH_PLATFORM_API_KEY:'sk-or-fixture',WEB_RESEARCH_PLATFORM_PROVIDER:'OPENROUTER_PILOT',WEB_RESEARCH_TEMP_PROVIDER_ENABLED:'true',BABAMUL_API_TOKEN:'fixture',ASTRAGRID_PACKET_SECRET:'p'.repeat(32),ASTRAGENTS_OBJECT_FINGERPRINT_KEY:'f'.repeat(32)});
 for(const sql of ['0019_web_research.sql','0020_web_research_admission.sql','0021_web_research_staging.sql','0023_web_research_qstash.sql','0024_web_research_qstash_outbox.sql','0027_web_candidate_refills.sql'])db.database.exec(readFileSync(path.resolve(HERE,'../migrations',sql),'utf8'));
 for(const sql of ['0029_web_candidate_prefill.sql','0031_web_temporary_platform_cap.sql','0032_web_temporary_platform_budget.sql','0033_web_publication_intent.sql','0034_web_publication_existing_consent.sql'])db.database.exec(readFileSync(path.resolve(HERE,'../migrations',sql),'utf8'));
 let publications=0;t.mock.method(globalThis,'fetch',async(url,opts)=>{assert.match(String(url),/^https:\/\/qstash-eu-central-1\.upstash\.io\/v2\/publish\//);publications++;return new Response('{}')});
 const email='pilot-fixture@example.com',account=await register(app,env,email,'pilot_fixture');
 const otherEmail='pilot-other@example.com',other=await register(app,env,otherEmail,'pilot_other');
 const base='/api/v1/me/web-research';
 const status=async()=>{const res=await app.fetch(new Request(ORIGIN+'/api/v1/web-research/status'),env);await assertStatus(res,200);return(await res.json()).temporaryModel};
 assert.equal(await status(),'AVAILABLE');
 const stale=await browserJson(app,env,email,'POST',base,{requestKey:randomUUID(),funding:'PLATFORM'},account.csrf);await assertStatus(stale,409);
 assert.equal((await stale.json()).error.code,'RESEARCH_CLIENT_UPDATE_REQUIRED');
 assert.equal(db.database.prepare("SELECT COUNT(*) AS n FROM web_candidate_refills").get().n,0);
 insertReadyClaimRound(db,env,'old-ready-must-not-be-used');
 const consentedRequest=randomUUID();const started=await browserJson(app,env,email,'POST',base,{requestKey:consentedRequest,funding:'PLATFORM',publication:'PUBLIC'},account.csrf);await assertStatus(started,202);
 assert.equal(db.database.prepare('SELECT COUNT(*) AS n FROM web_research_publication_intents WHERE request_key=?').get(consentedRequest).n,1);
 const first=await started.json();assert.equal(first.balance,4);assert.equal(await status(),'PREPARING');assert.equal(publications,1);
 const projected=await app.fetch(new Request(ORIGIN+base,{headers:siteHeaders(email)}),env);await assertStatus(projected,200);
 const projection=await projected.json();assert.equal(projection.platformUnavailableReason,'TEMPORARY_LIMIT');assert.equal(projection.platformReady,false);assert.equal(projection.jobs[0].stage,'CANDIDATE_QUEUED');assert.equal(projection.jobs[0].creditState,'NOT_CHARGED');
 const denied=await browserJson(app,env,otherEmail,'POST',base,{requestKey:randomUUID(),funding:'PLATFORM',publication:'PUBLIC'},other.csrf);await assertStatus(denied,409);assert.equal((await denied.json()).error.code,'TEMPORARY_PLATFORM_LIMIT');
 const otherProjection=await app.fetch(new Request(ORIGIN+base,{headers:siteHeaders(otherEmail)}),env);await assertStatus(otherProjection,200);const otherHistory=await otherProjection.json();assert.deepEqual(otherHistory.jobs,[]);assert.equal(otherHistory.platformUnavailableReason,'TEMPORARY_LIMIT');
 assert.equal(db.database.prepare("SELECT COUNT(*) AS n FROM web_research_admissions").get().n,0);
 const cancelled=await browserJson(app,env,email,'POST',base+'/'+first.job.id+'/cancel',{},account.csrf);await assertStatus(cancelled,200);assert.equal(await status(),'AVAILABLE');
});

test("retired Windows routes and historical report URLs are absent; browser identity still works", async t => {
  const { db, env, app } = setup();
  t.after(() => db.close());
  const email = "browser-retirement@example.test";
  const account = await register(app, env, email, "browser_retirement");
  for (const [method, resource] of [
    ["GET", "/api/v1/me/node-sessions"],
    ["GET", "/api/v1/me/runner"],
    ["POST", "/api/v1/node/pairings"],
    ["POST", "/api/v1/runner/jobs/run-once"],
    ["GET", "/download/windows"],
    ["GET", "/api/v1/community/results/old-result"],
    ["GET", "/api/v1/community/results/old-result/images/old-image"],
    ["POST", "/api/v1/community/results/bulk"],
  ]) {
    const res = await app.fetch(new Request(ORIGIN+resource,{method,headers:siteHeaders(email)}),env);
    await assertStatus(res,404);
  }
  const profile = await app.fetch(new Request(ORIGIN+"/api/v1/me",{headers:siteHeaders(email)}),env);
  await assertStatus(profile,200);
  const body=await profile.json();
  assert.equal(body.user.id,account.user.id);
  assert.equal(body.node,undefined);
  const feed=await app.fetch(new Request(ORIGIN+"/api/v1/community"),env);
  await assertStatus(feed,404);
  await assertStatus(await app.fetch(new Request(ORIGIN+"/api/v1/community/web-publications"),env),200);
});

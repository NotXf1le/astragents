import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createLocalEnvironment,
  startLocalDevServer,
} from "../scripts/local-dev-server.mjs";

const LOCAL_ENV = {
  CURRENT_TERMS_VERSION: "2026-07-21",
  CURRENT_PRIVACY_VERSION: "2026-07-21",
  CURRENT_ANALYSIS_PROTOCOL_VERSION: "cloud-analysis-protocol-v3",
  CURRENT_PROTOCOL_MANIFEST_SHA256: "0".repeat(64),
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
  DEV_AUTH_EMAIL: "local@example.com",
  DEV_AUTH_FULL_NAME: "Local Agent",
};

test("local assignment issuance requires a separate explicit opt-in", () => {
  const disabled = createLocalEnvironment({
    ...LOCAL_ENV,
    ASSIGNMENT_ISSUANCE_ENABLED: "true",
  });
  assert.equal(disabled.ASSIGNMENT_ISSUANCE_ENABLED, "false");

  const enabled = createLocalEnvironment(LOCAL_ENV, {
    assignmentIssuanceEnabled: true,
  });
  assert.equal(enabled.ASSIGNMENT_ISSUANCE_ENABLED, "true");
  assert.equal(enabled.ALLOW_DEV_AUTH, "true");
});

test("local dev server persists D1 state and serves the shared Cloud frontend", async (t) => {
  const stateDirectory = await mkdtemp(path.join(os.tmpdir(), "astragents-cloud-local-"));
  let first;
  let second;
  t.after(async () => {
    await second?.close();
    await first?.close();
    await rm(stateDirectory, { recursive: true, force: true });
  });

  first = await startLocalDevServer({
    port: 0,
    stateDirectory,
    envValues: LOCAL_ENV,
  });

  const ready = await fetch(`${first.origin}/readyz`);
  assert.equal(ready.status, 200);

  const home = await fetch(`${first.origin}/@local_agent`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /<div id="root"><main class="startup-loading" role="status" aria-live="polite">Loading Astragents…<\/main><\/div>/u);

  const retired=await fetch(`${first.origin}/api/v1/me/node-sessions`);
  assert.equal(retired.status,404);

  const signIn = await fetch(`${first.origin}/signin-with-chatgpt`, { redirect: "manual" });
  assert.equal(signIn.status, 302);
  assert.equal(signIn.headers.get("location"), "/");

  const contextResponse = await fetch(`${first.origin}/api/v1/auth/context`);
  assert.equal(contextResponse.status, 200);
  const context = await contextResponse.json();
  assert.equal(context.authenticated, true);
  assert.equal(context.registrationRequired, true);
  const cookie = contextResponse.headers.get("set-cookie")?.split(";", 1)[0];
  assert.ok(cookie);

  const registration = await fetch(`${first.origin}/api/v1/registrations`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie,
      origin: first.origin,
      "x-csrf-token": context.csrfToken,
    },
    body: JSON.stringify({
      username: "local_agent",
      displayName: "Local Agent",
      palette: ["#ff765c", "#7148db", "#ffd85f"],
      termsVersion: LOCAL_ENV.CURRENT_TERMS_VERSION,
      privacyVersion: LOCAL_ENV.CURRENT_PRIVACY_VERSION,
    }),
  });
  assert.equal(registration.status, 201, await registration.clone().text());
  const registered = await registration.json();

  const me=await fetch(`${first.origin}/api/v1/me`,{headers:{cookie}});
  assert.equal(me.status,200);
  assert.equal((await me.json()).user.id,registered.user.id);
  assert.equal((await fetch(`${first.origin}/api/v1/node/pairings`,{method:"POST"})).status,404);
  await first.close();

  second = await startLocalDevServer({
    port: 0,
    stateDirectory,
    envValues: LOCAL_ENV,
  });
  const restored = await fetch(`${second.origin}/api/v1/auth/context`);
  assert.equal(restored.status, 200);
  const restoredContext = await restored.json();
  assert.equal(restoredContext.registrationRequired, false);
  assert.equal(restoredContext.user.username, "local_agent");
});

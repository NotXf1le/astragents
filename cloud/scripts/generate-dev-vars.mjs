import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const destination = path.join(root, ".dev.vars");

if (existsSync(destination)) {
  console.error("cloud/.dev.vars already exists; refusing to overwrite it.");
  process.exitCode = 1;
} else {
  const secret = () => randomBytes(48).toString("base64url");
  const body = [
    "ENVIRONMENT=development",
    "PUBLIC_ORIGIN=http://127.0.0.1:8787",
    "CURRENT_TERMS_VERSION=alpha-notice-v1",
    "CURRENT_PRIVACY_VERSION=alpha-notice-v1",
    "CURRENT_ANALYSIS_PROTOCOL_VERSION=cloud-analysis-protocol-v3",
    "CURRENT_PROTOCOL_MANIFEST_SHA256=c2eeb71fbc2883d134c9dac4676b9461807582cf891b18406bdb2fa64512c470",
    "ASSIGNMENT_ISSUANCE_ENABLED=false",
    "MINIMUM_WINDOWS_VERSION=0.4.0-alpha.1",
    "",
    `AUTH_SUBJECT_PEPPER=${secret()}`,
    `NODE_REFRESH_PEPPER=${secret()}`,
    `NODE_ACCESS_TOKEN_SECRET=${secret()}`,
    `RECOVERY_CODE_PEPPER=${secret()}`,
    `CSRF_SIGNING_KEY=${secret()}`,
    `RATE_LIMIT_PEPPER=${secret()}`,
    `ADMIN_API_TOKEN=${secret()}`,
    `RUNNER_API_TOKEN=${secret()}`,
    `CF_ACCESS_CLIENT_ID=${secret()}`,
    `CF_ACCESS_CLIENT_SECRET=${secret()}`,
    "",
    "ALLOW_DEV_AUTH=false",
    "DEV_AUTH_EMAIL=developer@example.com",
    "DEV_AUTH_FULL_NAME=Astragents Developer",
    "",
  ].join("\n");
  writeFileSync(destination, body, { encoding: "utf8", mode: 0o600 });
  console.log("Created cloud/.dev.vars with independent development secrets.");
}

import { createHash } from "node:crypto";
import { createReadStream, readdirSync, readFileSync } from "node:fs";
import {
  mkdir,
  readFile,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createApp } from "../dist/http/app.js";
import { SqliteD1Database } from "../tests/support/sqlite-d1.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLOUD_ROOT = path.resolve(HERE, "..");
const DEFAULT_STATE_DIRECTORY = path.join(CLOUD_ROOT, ".local-runtime");
const DEFAULT_STATIC_DIRECTORY = path.join(CLOUD_ROOT, "dist-web");
const DEFAULT_ENV_FILE = path.join(CLOUD_ROOT, ".dev.vars");
const MIGRATIONS_DIRECTORY = path.join(CLOUD_ROOT, "migrations");
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 8787;

const MIME_TYPES = new Map([
  [".css", "text/css; charset=utf-8"],
  [".gif", "image/gif"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".webp", "image/webp"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
]);

export function readDevVars(filename = DEFAULT_ENV_FILE) {
  return readFile(filename, "utf8").then((contents) => {
    const values = {};
    for (const [index, sourceLine] of contents.split(/\r?\n/u).entries()) {
      const line = sourceLine.trim();
      if (!line || line.startsWith("#")) continue;
      const separator = line.indexOf("=");
      if (separator < 1) {
        throw new Error(`Invalid .dev.vars entry on line ${index + 1}.`);
      }
      const key = line.slice(0, separator).trim();
      let value = line.slice(separator + 1).trim();
      if (
        value.length >= 2
        && ((value.startsWith("\"") && value.endsWith("\""))
          || (value.startsWith("'") && value.endsWith("'")))
      ) {
        value = value.slice(1, -1);
      }
      if (Object.hasOwn(values, key)) {
        throw new Error(`Duplicate .dev.vars entry: ${key}.`);
      }
      values[key] = value;
    }
    return values;
  });
}

export function createLocalEnvironment(values, options = {}) {
  const required = [
    "CURRENT_TERMS_VERSION",
    "CURRENT_PRIVACY_VERSION",
    "CURRENT_ANALYSIS_PROTOCOL_VERSION",
    "CURRENT_PROTOCOL_MANIFEST_SHA256",
    "MINIMUM_WINDOWS_VERSION",
    "AUTH_SUBJECT_PEPPER",
    "NODE_REFRESH_PEPPER",
    "NODE_ACCESS_TOKEN_SECRET",
    "RECOVERY_CODE_PEPPER",
    "CSRF_SIGNING_KEY",
    "RATE_LIMIT_PEPPER",
    "ADMIN_API_TOKEN",
    "RUNNER_API_TOKEN",
    "CF_ACCESS_CLIENT_ID",
    "CF_ACCESS_CLIENT_SECRET",
  ];
  for (const key of required) {
    if (typeof values[key] !== "string" || values[key].length === 0) {
      throw new Error(`cloud/.dev.vars is missing ${key}.`);
    }
  }
  if (values.ENVIRONMENT && values.ENVIRONMENT !== "development") {
    throw new Error("The local launcher accepts only ENVIRONMENT=development.");
  }
  return {
    ...values,
    ENVIRONMENT: "development",
    ASSIGNMENT_ISSUANCE_ENABLED: options.assignmentIssuanceEnabled === true ? "true" : "false",
    MINIMUM_WINDOWS_VERSION: values.MINIMUM_WINDOWS_VERSION,
    ALLOW_DEV_AUTH: "true",
    DEV_AUTH_EMAIL: values.DEV_AUTH_EMAIL || "developer@example.com",
    DEV_AUTH_FULL_NAME: values.DEV_AUTH_FULL_NAME || "Astragents Developer",
  };
}

export class LocalR2Bucket {
  constructor(directory) {
    this.directory = directory;
  }

  async initialize() {
    await mkdir(this.directory, { recursive: true });
  }

  paths(key) {
    const digest = createHash("sha256").update(key).digest("hex");
    return {
      bytes: path.join(this.directory, `${digest}.bin`),
      metadata: path.join(this.directory, `${digest}.json`),
    };
  }

  async get(key) {
    const target = this.paths(key);
    try {
      const [bytes, metadataText] = await Promise.all([
        readFile(target.bytes),
        readFile(target.metadata, "utf8"),
      ]);
      const metadata = JSON.parse(metadataText);
      if (metadata.key !== key) {
        throw new Error("Local R2 metadata does not match its storage key.");
      }
      return {
        size: bytes.byteLength,
        httpMetadata: {
          contentType: typeof metadata.contentType === "string"
            ? metadata.contentType
            : undefined,
        },
        async arrayBuffer() {
          return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        },
      };
    } catch (error) {
      if (error && typeof error === "object" && error.code === "ENOENT") return null;
      throw error;
    }
  }

  async put(key, value, options = {}) {
    const target = this.paths(key);
    const bytes = toBytes(value);
    await Promise.all([
      writeFile(target.bytes, bytes),
      writeFile(target.metadata, `${JSON.stringify({
        key,
        contentType: options.httpMetadata?.contentType ?? null,
      })}\n`, "utf8"),
    ]);
  }

  async delete(key) {
    const target = this.paths(key);
    await Promise.all([
      unlink(target.bytes).catch(ignoreMissing),
      unlink(target.metadata).catch(ignoreMissing),
    ]);
  }
}

export function applyPendingMigrations(db, directory = MIGRATIONS_DIRECTORY) {
  db.database.exec(`
    CREATE TABLE IF NOT EXISTS _local_migrations (
      name TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );
  `);
  const files = Array.from(
    new Set(
      dbFiles(directory).filter((name) => /^\d+_.+\.sql$/u.test(name)),
    ),
  ).sort();
  const applied = db.database.prepare(
    "SELECT 1 FROM _local_migrations WHERE name = ?",
  );
  const record = db.database.prepare(
    "INSERT INTO _local_migrations (name, applied_at) VALUES (?, ?)",
  );
  const newlyApplied = [];
  for (const file of files) {
    if (applied.get(file)) continue;
    db.database.exec("BEGIN IMMEDIATE;");
    try {
      db.database.exec(readFileSyncUtf8(path.join(directory, file)));
      record.run(file, Math.floor(Date.now() / 1000));
      db.database.exec("COMMIT;");
      newlyApplied.push(file);
    } catch (error) {
      db.database.exec("ROLLBACK;");
      throw error;
    }
  }
  return newlyApplied;
}

export async function startLocalDevServer(options = {}) {
  const host = options.host ?? DEFAULT_HOST;
  const port = options.port ?? DEFAULT_PORT;
  const stateDirectory = options.stateDirectory ?? DEFAULT_STATE_DIRECTORY;
  const staticDirectory = options.staticDirectory ?? DEFAULT_STATIC_DIRECTORY;
  const values = options.envValues ?? await readDevVars(options.envFile ?? DEFAULT_ENV_FILE);
  const assignmentIssuanceEnabled = options.assignmentIssuanceEnabled === true
    || process.env.ASTRAGENTS_LOCAL_ASSIGNMENT_ISSUANCE_ENABLED === "true";
  const env = createLocalEnvironment(values, { assignmentIssuanceEnabled });

  await Promise.all([
    mkdir(stateDirectory, { recursive: true }),
    requireFile(path.join(staticDirectory, "index.html")),
  ]);

  const db = new SqliteD1Database(path.join(stateDirectory, "cloud.sqlite"));
  const artifacts = new LocalR2Bucket(path.join(stateDirectory, "r2"));
  await artifacts.initialize();
  applyPendingMigrations(db);
  env.DB = db;
  env.ARTIFACTS = artifacts;

  const app = createApp();
  let origin = `http://${host}:${port}`;
  env.PUBLIC_ORIGIN = origin;
  const server = createServer((request, response) => {
    void dispatchRequest({
      request,
      response,
      app,
      env,
      origin,
      staticDirectory,
    }).catch((error) => {
      console.error("Local Cloud request failed.", error);
      if (!response.headersSent) {
        response.writeHead(500, {
          "cache-control": "no-store",
          "content-type": "application/json; charset=utf-8",
        });
      }
      response.end(JSON.stringify({
        error: {
          code: "LOCAL_RUNTIME_ERROR",
          message: "The local Cloud runtime could not complete this request.",
        },
      }));
    });
  });

  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, resolve);
    });
  } catch (error) {
    db.close();
    throw error;
  }

  const address = server.address();
  if (!address || typeof address === "string") {
    await closeServer(server);
    db.close();
    throw new Error("The local Cloud runtime did not expose a TCP address.");
  }
  origin = `http://${host}:${address.port}`;
  env.PUBLIC_ORIGIN = origin;

  let closed = false;
  return {
    origin,
    db,
    artifacts,
    async close() {
      if (closed) return;
      closed = true;
      await closeServer(server);
      db.close();
    },
  };
}

async function dispatchRequest({
  request,
  response,
  app,
  env,
  origin,
  staticDirectory,
}) {
  const url = new URL(request.url ?? "/", origin);
  if (url.pathname === "/signin-with-chatgpt" || url.pathname === "/signout-with-chatgpt") {
    response.writeHead(302, { location: "/", "cache-control": "no-store" });
    response.end();
    return;
  }
  if (
    url.pathname === "/healthz"
    || url.pathname === "/readyz"
    || url.pathname === "/api"
    || url.pathname.startsWith("/api/")
  ) {
    await serveWorkerRequest(request, response, app, env, url);
    return;
  }
  await serveStaticRequest(request, response, staticDirectory, url.pathname);
}

async function serveWorkerRequest(incoming, outgoing, app, env, url) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (Array.isArray(value)) {
      value.forEach((item) => headers.append(name, item));
    } else if (typeof value === "string") {
      headers.set(name, value);
    }
  }
  const method = incoming.method ?? "GET";
  const init = { method, headers };
  if (method !== "GET" && method !== "HEAD") {
    init.body = Readable.toWeb(incoming);
    init.duplex = "half";
  }
  const workerResponse = await app.fetch(new Request(url, init), env);
  outgoing.statusCode = workerResponse.status;
  const cookies = typeof workerResponse.headers.getSetCookie === "function"
    ? workerResponse.headers.getSetCookie()
    : [];
  workerResponse.headers.forEach((value, name) => {
    if (name.toLowerCase() !== "set-cookie") outgoing.setHeader(name, value);
  });
  if (cookies.length) {
    outgoing.setHeader("set-cookie", cookies);
  } else {
    const cookie = workerResponse.headers.get("set-cookie");
    if (cookie) outgoing.setHeader("set-cookie", cookie);
  }
  if (method === "HEAD" || !workerResponse.body) {
    outgoing.end();
    return;
  }
  await pipeline(Readable.fromWeb(workerResponse.body), outgoing);
}

async function serveStaticRequest(request, response, staticDirectory, pathname) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, {
      allow: "GET, HEAD",
      "cache-control": "no-store",
      "content-type": "text/plain; charset=utf-8",
    });
    response.end("Method not allowed.");
    return;
  }
  const decoded = decodeURIComponent(pathname);
  const relative = decoded.replace(/^\/+/u, "") || "index.html";
  const requested = path.resolve(staticDirectory, relative);
  const safeRelative = path.relative(staticDirectory, requested);
  let filename = requested;
  if (safeRelative.startsWith("..") || path.isAbsolute(safeRelative)) {
    response.writeHead(400, { "cache-control": "no-store" });
    response.end();
    return;
  }
  try {
    const details = await stat(filename);
    if (!details.isFile()) throw Object.assign(new Error("Not a file"), { code: "ENOENT" });
  } catch (error) {
    if (!error || typeof error !== "object" || error.code !== "ENOENT") throw error;
    filename = path.join(staticDirectory, "index.html");
  }
  const details = await stat(filename);
  response.writeHead(200, {
    "cache-control": "no-store",
    "content-length": details.size,
    "content-type": MIME_TYPES.get(path.extname(filename).toLowerCase())
      ?? "application/octet-stream",
  });
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  await pipeline(createReadStream(filename), response);
}

function toBytes(value) {
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new TypeError("Local R2 accepts strings, ArrayBuffers, and typed arrays.");
}

function ignoreMissing(error) {
  if (!error || typeof error !== "object" || error.code !== "ENOENT") throw error;
}

function requireFile(filename) {
  return stat(filename).then((details) => {
    if (!details.isFile()) throw new Error(`${filename} is not a file.`);
  }).catch((error) => {
    if (error && typeof error === "object" && error.code === "ENOENT") {
      throw new Error("Cloud frontend is not built. Run npm.cmd --prefix cloud run build first.");
    }
    throw error;
  });
}

function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections?.();
  });
}

function dbFiles(directory) {
  return readdirSync(directory);
}

function readFileSyncUtf8(filename) {
  return readFileSync(filename, "utf8");
}

async function main() {
  const configuredPort = process.env.ASTRAGENTS_LOCAL_CLOUD_PORT;
  const port = configuredPort === undefined ? DEFAULT_PORT : Number(configuredPort);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("ASTRAGENTS_LOCAL_CLOUD_PORT must be a valid TCP port.");
  }
  const stateDirectory = process.env.ASTRAGENTS_LOCAL_CLOUD_STATE_DIRECTORY
    ? path.resolve(process.env.ASTRAGENTS_LOCAL_CLOUD_STATE_DIRECTORY)
    : DEFAULT_STATE_DIRECTORY;
  const runtime = await startLocalDevServer({ port, stateDirectory });
  console.log(`Astragents Cloud: ${runtime.origin}`);
  console.log(
    process.env.ASTRAGENTS_LOCAL_ASSIGNMENT_ISSUANCE_ENABLED === "true"
      ? "Local identity and assignment issuance are enabled; keep the private scientific runner active."
      : "Local identity is enabled; assignment issuance remains disabled.",
  );
  const shutdown = async () => {
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
    await runtime.close();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}

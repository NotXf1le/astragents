import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const cloudRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distRoot = path.join(cloudRoot, "dist");
const serverRoot = path.join(distRoot, "server");
const clientRoot = path.join(distRoot, "client");
const drizzleRoot = path.join(distRoot, ".openai", "drizzle");
const statementBreakpoint = "--> statement-breakpoint";

function formatSitesMigration(sql) {
  const output = [];
  let insideTrigger = false;

  for (const line of sql.replace(/\r\n/gu, "\n").split("\n")) {
    const trimmed = line.trim();
    if (/^CREATE\s+TRIGGER\b/iu.test(trimmed)) {
      insideTrigger = true;
    }

    output.push(line);

    if (insideTrigger && /^END;\s*$/iu.test(trimmed)) {
      insideTrigger = false;
      output.push(statementBreakpoint);
    } else if (!insideTrigger && /;\s*$/u.test(trimmed)) {
      output.push(statementBreakpoint);
    }
  }

  return `${output.join("\n").replace(/\n+$/u, "")}\n`;
}

await rm(serverRoot, { recursive: true, force: true });
await build({
  configFile: false,
  logLevel: "info",
  ssr: { target: "webworker", noExternal: true },
  build: {
    ssr: path.join(cloudRoot, "src", "index.ts"),
    outDir: serverRoot,
    emptyOutDir: true,
    sourcemap: true,
    rollupOptions: {
      output: {
        format: "es",
        entryFileNames: "index.js",
        chunkFileNames: "chunks/[name]-[hash].js",
      },
    },
  },
});

await rm(clientRoot, { recursive: true, force: true });
await cp(path.join(cloudRoot, "dist-web"), clientRoot, { recursive: true });

await rm(drizzleRoot, { recursive: true, force: true });
await mkdir(drizzleRoot, { recursive: true });
const migrationsRoot = path.join(cloudRoot, "migrations");
for (const migration of (await readdir(migrationsRoot)).sort()) {
  const source = await readFile(path.join(migrationsRoot, migration), "utf8");
  await writeFile(path.join(drizzleRoot, migration), formatSitesMigration(source), "utf8");
}

// The Sites source repository is rooted at the umbrella workspace.
const deploymentRoot = path.join(cloudRoot, "..", "dist");
await rm(deploymentRoot, { recursive: true, force: true });
await cp(distRoot, deploymentRoot, { recursive: true });

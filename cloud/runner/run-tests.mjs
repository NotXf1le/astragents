import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const runnerRoot = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(runnerRoot, "..", "..");
const pipelineSource = path.join(repositoryRoot, "resources", "pipeline", "src");
const runnerSource = path.join(runnerRoot, "src");
const runnerTests = path.join(runnerRoot, "tests");

if (!existsSync(pipelineSource) || !existsSync(runnerSource) || !existsSync(runnerTests)) {
  throw new Error("Cloud runner tests require the private runner and public pipeline source roots.");
}

const candidates = [];
if (process.env.ASTRAGENTS_TEST_PYTHON) {
  candidates.push({ command: process.env.ASTRAGENTS_TEST_PYTHON, prefix: [] });
}
if (process.platform === "win32") {
  const appData = process.env.APPDATA;
  if (appData) {
    candidates.push({
      command: path.join(appData, "Astragents", "runtime", "python", "Scripts", "python.exe"),
      prefix: [],
    });
  }
  candidates.push(
    { command: "py.exe", prefix: ["-3.13"] },
    { command: "py.exe", prefix: ["-3.12"] },
    { command: "py.exe", prefix: ["-3.11"] },
    { command: "python.exe", prefix: [] },
  );
} else {
  candidates.push(
    { command: "python3", prefix: [] },
    { command: "python", prefix: [] },
  );
}

const python = candidates.find((candidate) => {
  if (path.isAbsolute(candidate.command) && !existsSync(candidate.command)) return false;
  const probe = spawnSync(
    candidate.command,
    [...candidate.prefix, "-c", "import sys; raise SystemExit(0 if (3, 11) <= sys.version_info[:2] <= (3, 13) else 2)"],
    { encoding: "utf8", windowsHide: true },
  );
  return probe.status === 0;
});

if (!python) {
  throw new Error("Python 3.11-3.13 is required to run the private Cloud runner tests.");
}

const pythonPath = [
  pipelineSource,
  runnerSource,
  process.env.ASTRAGENTS_TEST_PYTHONPATH,
]
  .filter(Boolean)
  .join(path.delimiter);
const result = spawnSync(
  python.command,
  [...python.prefix, "-m", "unittest", "discover", "-s", runnerTests],
  {
    cwd: repositoryRoot,
    env: { ...process.env, PYTHONPATH: pythonPath },
    stdio: "inherit",
    windowsHide: true,
  },
);

if (result.error) throw result.error;
process.exitCode = result.status ?? 1;

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { createMarionLogger } from "@marion/logging";

const logger = createMarionLogger("process-launcher-e2e");
const OUTPUT = resolve(".marion-build/process-launcher-e2e");
const BUNDLE = join(OUTPUT, "bundle");
const REPORT = join(OUTPUT, "report.json");
const ELECTRON = String(createRequire(import.meta.url)("electron"));

async function bundle(entry: string, name: string): Promise<void> {
  const result = await Bun.build({
    entrypoints: [resolve(entry)],
    outdir: BUNDLE,
    naming: `${name}.cjs`,
    target: "node",
    format: "cjs",
    external: ["electron"],
  });
  if (!result.success) throw new Error(result.logs.map(String).join("\n"));
}

function runElectron(): Promise<number | null> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PROCESS_LAUNCHER_E2E_REPORT: REPORT,
    PROCESS_LAUNCHER_E2E_HOST: join(BUNDLE, "process-launcher-host.cjs"),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  return new Promise((resolveExit, reject) => {
    const child = spawn(
      ELECTRON,
      [...(process.platform === "linux" ? ["--no-sandbox"] : []), `--user-data-dir=${join(OUTPUT, "profile")}`, BUNDLE],
      {
        env,
        stdio: ["ignore", "inherit", "inherit"],
      },
    );
    const deadline = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.once("error", reject);
    child.once("exit", (code) => {
      clearTimeout(deadline);
      resolveExit(code);
    });
  });
}

interface Outcome {
  stdout: string;
  stdoutBytes: number;
  stderr: string;
  exit: { code: number | null; signal: string | null } | null;
  error: { message: string; code: string | null } | null;
  exitAfterError: boolean;
}

interface Timing {
  mainThreadBlockingMs: { p50: number; p95: number; max: number };
  firstOutputMs: { p50: number; p95: number; max: number };
}

interface Report {
  failure?: string;
  hostStarts: number;
  echo: Outcome;
  kill: Outcome & { killAccepted: boolean; killedFlag: boolean };
  missing: Outcome;
  large: Outcome & { expectedBytes: number };
  bounded: { queued: number[]; bytes: number[]; expected: number };
  afterKill: number[];
  afterDispose: number[];
  pending: { commands: string[]; waitedForExit: boolean; spawned: boolean; errors: string[] };
  hostLoss: Outcome;
  afterHostLoss: Outcome;
  fallback: Outcome;
  timing: { launcher: Timing; direct: Timing };
}

rmSync(OUTPUT, { recursive: true, force: true });
mkdirSync(BUNDLE, { recursive: true });
writeFileSync(join(BUNDLE, "package.json"), JSON.stringify({ name: "process-launcher-e2e", main: "main.cjs" }));
await bundle("src/main/process-launcher-host.ts", "process-launcher-host");
await bundle("scripts/process-launcher-e2e-main.ts", "main");
const exitCode = await runElectron();
const report: Report = JSON.parse(readFileSync(REPORT, "utf8"));
if (report.failure) throw new Error(report.failure);

const checks: Array<[string, boolean]> = [
  ["Electron exited cleanly", exitCode === 0],
  ["stdin reaches the program and stdout comes back", report.echo.stdout === "HELLO LAUNCHER"],
  ["stderr comes back", report.echo.stderr === "stderr:14"],
  ["exit code comes back", report.echo.exit?.code === 7],
  [
    "kill ends the program",
    report.kill.killAccepted && report.kill.killedFlag && report.kill.exit?.signal === "SIGTERM",
  ],
  ["a missing program gives an error", report.missing.error?.code === "ENOENT"],
  ["a missing program gives no exit event", report.missing.exit === null],
  ["5 MB of output arrives complete", report.large.stdoutBytes === report.large.expectedBytes],
  [
    "a paused reader limits both pipes to one small buffer",
    report.bounded.queued.every((size) => size > 0 && size <= 512 * 1024),
  ],
  ["resuming reads every byte from both pipes", report.bounded.bytes.every((size) => size === report.bounded.expected)],
  ["no children or grandchildren survive loss of the host", report.afterKill.length === 0],
  ["no hosted or fallback processes survive disposal", report.afterDispose.length === 0],
  ["teardown waits for the launcher to exit", report.pending.waitedForExit],
  [
    "disposal sends shutdown and rejects queued and later launches",
    report.pending.commands.join() === "shutdown" &&
      !report.pending.spawned &&
      report.pending.errors.join() === "ECANCELED,ECANCELED",
  ],
  ["a lost host ends its programs", report.hostLoss.exit?.signal === "SIGKILL"],
  ["the next launch starts a new host", report.afterHostLoss.exit?.code === 3 && report.hostStarts === 2],
  ["a host that cannot start falls back to a direct start", report.fallback.stdout === "FALLBACK"],
];

for (const [name, passed] of checks) logger.info(`${passed ? "pass" : "FAIL"}  ${name}`);
logger.info("Timing", report.timing);
logger.info(`Report: ${REPORT}`);
if (checks.some(([, passed]) => !passed)) process.exit(1);

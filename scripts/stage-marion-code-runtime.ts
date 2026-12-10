import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const MARION_CODE_ROOT = join(ROOT, "marion-code");
const SERVER_DIST = join(MARION_CODE_ROOT, "apps", "server", "dist");
const STAGE_ROOT = join(ROOT, ".marion-build", "marion-code");
const STAGE_DIST = join(STAGE_ROOT, "dist");

function runPnpm(args: readonly string[]): void {
  const result = spawnSync("pnpm", args, {
    cwd: MARION_CODE_ROOT,
    stdio: "inherit",
    env: process.env,
  });
  if (result.status !== 0) {
    throw new Error(`pnpm ${args.join(" ")} failed with status ${String(result.status ?? 1)}.`);
  }
}

function stripSourceMaps(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      stripSourceMaps(full);
    } else if (entry.name.endsWith(".map")) {
      rmSync(full, { force: true });
    }
  }
}

function main(): void {
  const rebuild = process.argv.includes("--rebuild");
  if (!existsSync(join(MARION_CODE_ROOT, "node_modules"))) {
    runPnpm(["install", "--frozen-lockfile"]);
  }
  if (rebuild || !existsSync(join(SERVER_DIST, "bin.mjs")) || !existsSync(join(SERVER_DIST, "client"))) {
    runPnpm(["run", "build"]);
  }
  rmSync(STAGE_ROOT, { recursive: true, force: true });
  mkdirSync(STAGE_ROOT, { recursive: true });
  runPnpm(["--filter", "t3", "--prod", "deploy", "--legacy", STAGE_ROOT]);
  rmSync(STAGE_DIST, { recursive: true, force: true });
  cpSync(SERVER_DIST, STAGE_DIST, { recursive: true });
  stripSourceMaps(STAGE_DIST);
  writeFileSync(
    join(STAGE_ROOT, "package.json"),
    `${JSON.stringify({ name: "marion-code-runtime", private: true, type: "module" }, null, 2)}\n`,
    "utf8",
  );
}

main();

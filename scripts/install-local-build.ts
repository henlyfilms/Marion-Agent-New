import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { createMarionLogger } from "@marion/logging";
import {
  type BundleSignatureReport,
  describeBundleSignature,
  LOCAL_SIGNER_NAME,
  runCommand,
} from "../src/main/local-signing";
import { QUIT_WAIT_MS, releaseNotesStep, swapInstalledApp } from "./local-build-install";

const logger = createMarionLogger("install-local-build");

const APP_ID = "app.marion.agent.next";
const APP_NAME = "Marion Agent.app";
const INSTALLED_APP = join("/Applications", APP_NAME);
const STAGED_APP = join("/Applications", `.${APP_NAME}.installing`);
const BUILT_APP = join("dist", "mac-arm64", APP_NAME);
const QUIT_POLL_MS = 250;

function run(command: string, args: readonly string[]): void {
  logger.info(`$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed with exit code ${result.status}.`);
}

function output(command: string, args: readonly string[]): string {
  const result = spawnSync(command, args, { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "";
}

function parseVersion(value: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(value.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function compare(a: [number, number, number], b: [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function packageVersion(source: ReturnType<typeof JSON.parse>): string {
  return isDynamicRecord(source) && typeof source.version === "string" ? source.version : "";
}

function nextVersion(): string {
  const base = parseVersion(packageVersion(JSON.parse(readFileSync("package.json", "utf8"))));
  if (!base) throw new Error("package.json has no valid version.");
  const installed = existsSync(INSTALLED_APP)
    ? parseVersion(
        output("/usr/libexec/PlistBuddy", [
          "-c",
          "Print CFBundleShortVersionString",
          join(INSTALLED_APP, "Contents", "Info.plist"),
        ]),
      )
    : null;
  if (!installed || compare(installed, base) < 0) return base.join(".");
  return [installed[0], installed[1], installed[2] + 1].join(".");
}

function appRunning(): boolean {
  return output("osascript", ["-e", `application id "${APP_ID}" is running`]) === "true";
}

async function quitInstalledApp(): Promise<void> {
  if (!appRunning()) return;
  logger.info("Quitting Marion Agent.");
  spawnSync("osascript", ["-e", `tell application id "${APP_ID}" to quit`]);
  const deadline = Date.now() + QUIT_WAIT_MS;
  while (appRunning()) {
    if (Date.now() > deadline) throw new Error("Marion Agent did not quit. Quit it and run the command again.");
    await new Promise((resolve) => setTimeout(resolve, QUIT_POLL_MS));
  }
}

if (process.platform !== "darwin" || process.arch !== "arm64") {
  throw new Error("The local build installs the Apple silicon macOS app only.");
}

function prepareReleaseNotes(version: string): void {
  const changelog = () => readFileSync("CHANGELOG.md", "utf8");
  if (releaseNotesStep(version, readdirSync("changelog.d"), changelog()) === "prepare") {
    run("bun", ["scripts/prepare-release.ts", `--version=${version}`]);
    releaseNotesStep(version, readdirSync("changelog.d"), changelog());
  }
  run("bun", ["scripts/sync-whats-new.ts", `--version=${version}`]);
}

function signatureWarnings(report: BundleSignatureReport): string[] {
  if (report.kind === "local-signer" || report.kind === "developer-id") return [];
  const found = report.authorities[0] ?? report.kind;
  return [
    "WARNING: the new app is not signed by a stable identity.",
    `WARNING: it is signed by "${found}", not by "${LOCAL_SIGNER_NAME}" or a Developer ID.`,
    "WARNING: macOS can remove Accessibility, Screen Recording, Automation, Full Disk Access and external drive access after this install.",
    "WARNING: run scripts/setup-local-signing.sh once, then build again.",
  ];
}

async function verifyBuiltSignature(): Promise<void> {
  const report = await describeBundleSignature(runCommand, BUILT_APP);
  if (!report.verified) {
    throw new Error(
      `codesign --verify --deep --strict failed for ${BUILT_APP}: ${report.verifyMessage}. The installed app was not changed.`,
    );
  }
  if (!report.requirement)
    throw new Error(`${BUILT_APP} has no designated requirement. The installed app was not changed.`);
  logger.info(`Signature verified. Authority: ${report.authorities[0] ?? report.kind}.`);
  logger.info(`Designated requirement: ${report.requirement}`);
  for (const line of signatureWarnings(report)) logger.warn(line);
}

const version = nextVersion();
const skipBuild = process.argv.includes("--install-only");
logger.info(`Building Marion Agent ${version} on this Mac.`);
if (!skipBuild) {
  prepareReleaseNotes(version);
  run("bun", ["run", "voice:prepare-runtime"]);
  run("bun", ["run", "prepare:cua-driver"]);
  run("bun", ["run", "prepare:teach-monitor"]);
  run("bun", ["run", "marion-code:stage", "--rebuild"]);
  run("bun", ["run", "test:marion-code:staged"]);
  run("bun", ["run", "test:marion-code:installed-helpers"]);
  run("bun", ["run", "build"]);
  run("bun", [
    "x",
    "electron-builder",
    "--dir",
    "--mac",
    "--arm64",
    "--publish",
    "never",
    `-c.extraMetadata.version=${version}`,
  ]);
  run("bun", ["run", "verify:package"]);
}
if (!existsSync(BUILT_APP)) throw new Error(`${BUILT_APP} is missing. Run the command without --install-only.`);

await verifyBuiltSignature();
await quitInstalledApp();
const trashedApp = join(homedir(), ".Trash", `Marion Agent ${Date.now()}.app`);
const { trashed } = swapInstalledApp({
  builtApp: BUILT_APP,
  installedApp: INSTALLED_APP,
  stagedApp: STAGED_APP,
  trashedApp,
  copy: (from, to) => run("ditto", [from, to]),
});
if (trashed) logger.info(`Moved the old app to the Trash: ${trashedApp}`);
run("open", ["-g", INSTALLED_APP]);
logger.info(`Installed Marion Agent ${version} in /Applications and opened it.`);
if (!skipBuild) logger.info("Commit package.json, CHANGELOG.md, changelog.d and the What's New file.");

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { constants, existsSync } from "node:fs";
import { access, lstat, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { FuseV1Options, getCurrentFuseWire } from "@electron/fuses";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { createMarionLogger } from "@marion/logging";
import { isMissingFileError } from "../src/backend/file-errors";
import { BACKGROUND_SERVICE_PLIST, backgroundServicePlist } from "../src/main/background-service";

const logger = createMarionLogger("verify-macos-package");

const FUSE_DISABLED = 48;
const FUSE_ENABLED = 49;

const launchStepLimitMs = 5 * 60_000;

const EXPECTED_MACOS_ICON_FILES = [
  "icon_16x16.png",
  "icon_16x16@2x.png",
  "icon_32x32.png",
  "icon_32x32@2x.png",
  "icon_128x128.png",
  "icon_128x128@2x.png",
  "icon_256x256.png",
  "icon_256x256@2x.png",
  "icon_512x512.png",
  "icon_512x512@2x.png",
] as const;

const architecture = process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "x64" : null;
if (!architecture) throw new Error(`Marion Agent does not ship for macOS ${process.arch}.`);
const machOArchitecture = architecture === "arm64" ? "arm64" : "x86_64";
const appPath = resolve(
  process.argv[2] ?? (architecture === "arm64" ? "dist/mac-arm64/Marion Agent.app" : "dist/mac/Marion Agent.app"),
);
const contentsPath = resolve(appPath, "Contents");
const executablePath = resolve(contentsPath, "MacOS/Marion Agent");
const resourcesPath = resolve(contentsPath, "Resources");
const packagedIconPath = resolve(resourcesPath, "icon.icns");
const sourceIconPath = resolve("build/icon-production.icns");
const plistPath = resolve(contentsPath, "Info.plist");
const voiceRuntimePath = resolve(resourcesPath, "voice/runtime");
const voiceRuntimeLibraries = ["sherpa-onnx.node", "libsherpa-onnx-c-api.dylib", "libonnxruntime.dylib"];
const voiceSessionSettingsPath = resolve(voiceRuntimePath, "no-arena.cfg");
const cuaDriverPath = resolve(resourcesPath, "cua-driver/darwin", architecture);
const teachMonitorPath = resolve(resourcesPath, "teach-monitor/darwin", architecture, "marion-teach-monitor");
const databaseHostPath = resolve(resourcesPath, "app.asar.unpacked/out/main/agent-database-host.js");
const voiceHostPath = resolve(resourcesPath, "app.asar.unpacked/out/main/voice-transcription-host.js");
const speechHostPath = resolve(resourcesPath, "app.asar.unpacked/out/main/voice-speech-host.js");

await Promise.all([
  access(executablePath),
  access(resolve(resourcesPath, "app.asar.unpacked/node_modules/effect/package.json")),
  access(resolve(resourcesPath, "app.asar.unpacked/node_modules/effect/dist/index.js")),
  access(
    resolve(
      resourcesPath,
      `app.asar.unpacked/node_modules/@koromix/koffi-darwin-${architecture}/darwin_${architecture}/koffi.node`,
    ),
  ),
  access(resolve(resourcesPath, "app.asar")),
  access(packagedIconPath),
  access(sourceIconPath),
  access(resolve(resourcesPath, "licenses/Electron-LICENSE")),
  access(resolve(resourcesPath, "licenses/LICENSES.chromium.html")),
  access(resolve(resourcesPath, "licenses/sherpa-onnx-LICENSE")),
  access(resolve(resourcesPath, "licenses/onnxruntime-LICENSE")),
  access(resolve(resourcesPath, "licenses/NVIDIA-Parakeet-TDT-0.6B-v3-LICENSE")),
  access(resolve(resourcesPath, "licenses/NVIDIA-Parakeet-Unified-EN-0.6B-LICENSE")),
  access(resolve(resourcesPath, "licenses/Underdog-Bark-3.0-Plus-LICENSE")),
  access(resolve(resourcesPath, "licenses/OpenAI-Whisper-LICENSE")),
  access(resolve(resourcesPath, "licenses/Cohere-Transcribe-LICENSE")),
  access(resolve(resourcesPath, "licenses/Supertone-Supertonic-3-LICENSE")),
  ...voiceRuntimeLibraries.map((name) => access(resolve(voiceRuntimePath, name))),
  access(voiceSessionSettingsPath),
  access(resolve(voiceRuntimePath, "silero_vad_v5.onnx")),
  access(databaseHostPath),
  access(voiceHostPath),
  access(speechHostPath),
  access(resolve(cuaDriverPath, "cua-driver")),
  access(resolve(cuaDriverPath, "LICENSE.md")),
  access(resolve(resourcesPath, "marion-code/dist/bin.mjs")),
  access(resolve(resourcesPath, "marion-code/dist/client/index.html")),
  access(resolve(resourcesPath, "marion-code/node_modules/@ff-labs/fff-node/package.json")),
  access(resolve(resourcesPath, "marion-code/node_modules/node-pty/package.json")),
  access(resolve(resourcesPath, "marion-code/node_modules/commander/package.json")),
  access(resolve(resourcesPath, "marion-code/node_modules/undici/package.json")),
]);
await Promise.all(["win32", "linux"].map((name) => assertAbsent(resolve(resourcesPath, "cua-driver", name))));
const otherArchitecture = architecture === "arm64" ? "x64" : "arm64";
await assertAbsent(resolve(resourcesPath, "cua-driver", "darwin", otherArchitecture));
assertCuaDriverSignature(resolve(cuaDriverPath, "cua-driver"));
await verifyTeachMonitor(teachMonitorPath);
await assertAbsent(resolve(resourcesPath, "teach-monitor", "darwin", otherArchitecture));
await verifyPackagedIcon(packagedIconPath, sourceIconPath);
await Promise.all(["codex", "claude", "grok"].map((name) => assertAbsent(resolve(resourcesPath, name))));
await assertAbsent(resolve(resourcesPath, "cloudflared"));
await assertAbsent(resolve(resourcesPath, "remote-desktop-runtime"));
await assertAbsent(
  resolve(resourcesPath, `app.asar.unpacked/node_modules/@anthropic-ai/claude-agent-sdk-darwin-${architecture}`),
);

const plist = JSON.parse(run("plutil", ["-convert", "json", "-o", "-", plistPath]));
if (!isDynamicRecord(plist)) throw new Error("Info.plist is not a JSON object.");
expectEqual(plist.CFBundleDisplayName, "Marion Agent", "display name");
expectEqual(plist.CFBundleExecutable, "Marion Agent", "executable name");
expectEqual(plist.CFBundleIdentifier, "app.marion.agent.next", "bundle identifier");
expectEqual(plist.CFBundleIconFile, "icon.icns", "application icon");
expectEqual(plist.LSMinimumSystemVersion, "13.0", "minimum macOS version");
if (!Array.isArray(plist.NSUserActivityTypes) || !plist.NSUserActivityTypes.includes("NSUserActivityTypeBrowsingWeb")) {
  throw new Error("The Universal Links activity type is missing.");
}
if (!plist.ElectronAsarIntegrity) throw new Error("ASAR integrity metadata is missing.");
expectEqual(
  plist.NSMicrophoneUsageDescription,
  "Marion Agent uses the microphone to transcribe voice prompts locally on this Mac.",
  "microphone usage description",
);
for (const key of ["NSLocationUsageDescription", "NSLocationWhenInUseUsageDescription"] as const) {
  expectEqual(
    plist[key],
    "Marion Agent shares the location of this Mac with a page in the Marion Agent browser only when you allow it.",
    "location usage description",
  );
}
for (const key of ["NSRemovableVolumesUsageDescription", "NSNetworkVolumesUsageDescription"] as const) {
  if (typeof plist[key] !== "string" || plist[key].length === 0) {
    throw new Error(`The ${key} text for external and network drives is missing.`);
  }
}
const helperEntitlements = run("codesign", [
  "-d",
  "--entitlements",
  "-",
  "--xml",
  resolve(appPath, "Contents/Frameworks/Marion Agent Helper.app"),
]);
if (!helperEntitlements.includes("com.apple.security.automation.apple-events")) {
  throw new Error(
    "The helper app has no Automation entitlement, so commands that agents run cannot control other apps.",
  );
}

const launchAgentPath = resolve(appPath, "Contents/Library/LaunchAgents", BACKGROUND_SERVICE_PLIST);
expectEqual(
  await readFile(launchAgentPath, "utf8"),
  backgroundServicePlist({ executableName: "Marion Agent", bundleId: "app.marion.agent.next" }),
  "background service plist",
);

const packageJson = JSON.parse(await readFile("package.json", "utf8"));
if (!isDynamicRecord(packageJson)) throw new Error("package.json is not a JSON object.");
expectEqual(plist.CFBundleShortVersionString, packageJson.version, "application version");

const databaseHost = await readFile(databaseHostPath, "utf8");
if (/from "(?!node:|effect["/])/.test(databaseHost)) {
  throw new Error("The database host must import nothing but node: builtins and effect.");
}
for (const [path, name] of [
  [voiceHostPath, "voice transcription"],
  [speechHostPath, "speech"],
] as const) {
  if (/from "(?!node:)/.test(await readFile(path, "utf8"))) {
    throw new Error(`The ${name} host must import nothing but node: builtins.`);
  }
}

const executableArchitecture = run("file", [executablePath]);
if (!executableArchitecture.includes(machOArchitecture)) {
  throw new Error(`Expected a ${machOArchitecture} executable: ${executableArchitecture}`);
}
for (const name of voiceRuntimeLibraries) {
  const path = resolve(voiceRuntimePath, name);
  const voiceArchitecture = run("file", [path]);
  if (!voiceArchitecture.includes(machOArchitecture)) {
    throw new Error(`Expected a ${machOArchitecture} voice runtime library: ${voiceArchitecture}`);
  }
}
if (
  [
    "voice/model",
    "voice/parakeet-unified-en-0.6b-int8",
    "voice/bark-3.0-plus-int8",
    "voice/whisper-turbo-int8",
    "voice/cohere-transcribe-14-lang-int8",
    "voice/supertonic-3-int8",
  ].some((path) => existsSync(resolve(resourcesPath, path))) ||
  ["encoder.int8.onnx", "turbo-encoder.int8.onnx", "vocoder.int8.onnx"].some((name) =>
    existsSync(resolve(voiceRuntimePath, name)),
  )
) {
  throw new Error("The on-demand voice models must not be in the application.");
}

const fuses = await getCurrentFuseWire(executablePath);
const expectedFuses: Array<[FuseV1Options, number]> = [
  [FuseV1Options.RunAsNode, FUSE_DISABLED],
  [FuseV1Options.EnableCookieEncryption, FUSE_DISABLED],
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable, FUSE_DISABLED],
  [FuseV1Options.EnableNodeCliInspectArguments, FUSE_DISABLED],
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation, FUSE_ENABLED],
  [FuseV1Options.OnlyLoadAppFromAsar, FUSE_ENABLED],
  [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot, FUSE_DISABLED],
  [FuseV1Options.GrantFileProtocolExtraPrivileges, FUSE_DISABLED],
];
for (const [fuse, expected] of expectedFuses) {
  if (fuses[fuse] !== expected) {
    throw new Error(`Unexpected Electron fuse ${FuseV1Options[fuse]}: ${String(fuses[fuse])}`);
  }
}

await verifyLaunch();

logger.info(`Verified ${appPath}`);
logger.info(
  `Marion Agent ${String(packageJson.version)} · ${machOArchitecture} · icon · ASAR integrity · hardened fuses · launch`,
);

function expectEqual(actual: unknown, expected: unknown, label: string): void {
  if (actual !== expected) {
    throw new Error(`Unexpected ${label}: ${String(actual)} (expected ${String(expected)})`);
  }
}

async function assertAbsent(path: string): Promise<void> {
  try {
    await access(path);
  } catch {
    return;
  }
  throw new Error(`Provider runtime must not be packaged: ${path}`);
}

async function verifyPackagedIcon(packagedPath: string, sourcePath: string): Promise<void> {
  const [packagedIcon, sourceIcon] = await Promise.all([readFile(packagedPath), readFile(sourcePath)]);
  if (!packagedIcon.equals(sourceIcon)) {
    throw new Error("The packaged macOS icon does not match build/icon-production.icns.");
  }

  const iconRoot = await mkdtemp(join(tmpdir(), "marion-icon-"));
  const iconSetPath = join(iconRoot, "Marion Agent.iconset");
  try {
    run("iconutil", ["--convert", "iconset", packagedPath, "--output", iconSetPath]);
    await Promise.all(EXPECTED_MACOS_ICON_FILES.map((name) => access(join(iconSetPath, name))));
  } finally {
    await rm(iconRoot, { recursive: true, force: true });
  }
}

async function verifyTeachMonitor(binary: string): Promise<void> {
  await access(binary, constants.X_OK);
  const kind = run("file", [binary]);
  if (!kind.includes(machOArchitecture)) {
    throw new Error(`Expected a ${machOArchitecture} Mac recording helper: ${kind}`);
  }
  run("codesign", ["--verify", "--strict", binary], true);
  const team = (path: string) => /^TeamIdentifier=(.+)$/mu.exec(run("codesign", ["-dvvv", path], true))?.[1] ?? "";
  const appTeam = team(appPath);
  if (team(binary) !== appTeam) {
    throw new Error(`The Mac recording helper is not signed like the app (team ${appTeam}).`);
  }
  const lines = execFileSync(binary, ["--self-test"], { encoding: "utf8", timeout: 10_000 }).trim().split("\n");
  if (lines[0] !== '{"key":"Enter","type":"key"}' || !lines.some((line) => line.includes('"type":"click"'))) {
    throw new Error("The Mac recording helper did not answer its self-test.");
  }
}

function assertCuaDriverSignature(binary: string): void {
  const description = run("codesign", ["-dvvv", binary], true);
  if (!description.includes("Authority=Developer ID Application: Cua AI, Inc. (YCK386LBJ7)")) {
    throw new Error("The Computer Use driver no longer carries the Cua AI Developer ID signature.");
  }
  if (!description.includes("flags=0x10000(runtime)")) {
    throw new Error("The Computer Use driver is not signed with the hardened runtime.");
  }
}

function run(command: string, args: string[], includeStderr = false): string {
  if (includeStderr) {
    const result = spawnSync(command, args, { encoding: "utf8", stdio: "pipe" });
    if (result.status !== 0) {
      throw new Error(`${command} failed: ${result.stderr.trim()}`);
    }
    return `${result.stdout}${result.stderr}`.trim();
  }
  return execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}

function hiddenCopy(folder: string): string {
  const copy = join(folder, "Marion Agent Check.app");
  run("cp", ["-cR", appPath, copy]);
  const plist = join(copy, "Contents", "Info.plist");
  run("plutil", ["-replace", "LSUIElement", "-bool", "true", plist]);
  run("plutil", ["-replace", "CFBundleIdentifier", "-string", "app.marion.agent.package-check", plist]);
  run("codesign", ["--force", "--deep", "--sign", "-", copy], true);
  return join(copy, "Contents", "MacOS", "Marion Agent");
}

async function verifyLaunch(): Promise<void> {
  const copyFolder = await mkdtemp(join(tmpdir(), "marion-package-copy-"));
  try {
    await verifyLaunchOf(process.env.CI ? executablePath : hiddenCopy(copyFolder));
  } finally {
    if (!process.env.CI) spawnSync("pkill", ["-KILL", "-f", copyFolder]);
    await rm(copyFolder, { recursive: true, force: true });
  }
}

async function verifyLaunchOf(executable: string): Promise<void> {
  const userDataPath = await mkdtemp(join(tmpdir(), "marion-package-smoke-"));
  await mkdir(join(userDataPath, "home"));
  const child = spawn(executable, [`--user-data-dir=${userDataPath}`, "--use-mock-keychain"], {
    env: {
      ...process.env,
      MARION_PACKAGE_CHECK: process.env.CI ? "" : "1",
      HOME: join(userDataPath, "home"),
      CODEX_HOME: join(userDataPath, "codex-home"),
      CLAUDE_CONFIG_DIR: join(userDataPath, "claude-home"),
      MARION_CODEX_PATH: join(userDataPath, "missing-codex"),
      MARION_CLAUDE_PATH: join(userDataPath, "missing-claude"),
      MARION_GROK_PATH: join(userDataPath, "missing-grok"),
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr = `${stderr}${chunk}`.slice(-4_000);
  });

  const launchExit = new Promise<never>((_, reject) => {
    child.once("exit", (code, signal) => {
      reject(
        new Error(`Packaged Marion Agent exited during launch (${signal ?? `code ${String(code)}`}): ${stderr.trim()}`),
      );
    });
  });

  try {
    await waitForFirstInstance(
      launchExit,
      () => pathExists(join(userDataPath, "SingletonLock")),
      "take its lock",
      () => stderr,
    );
    await waitForFirstInstance(
      launchExit,
      () => rendererCalledMain(userDataPath),
      "load its window",
      () => stderr,
    );
    await verifySecondInstanceExits(executable, userDataPath, launchExit);
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `Packaged Marion Agent exited when a second instance started (${child.signalCode ?? `code ${String(child.exitCode)}`}): ${stderr.trim()}`,
      );
    }
  } finally {
    child.kill("SIGTERM");
    await Promise.race([
      new Promise<void>((resolveExit) => child.once("exit", () => resolveExit())),
      new Promise<void>((resolveDelay) =>
        setTimeout(() => {
          child.kill("SIGKILL");
          resolveDelay();
        }, 2_000),
      ),
    ]);
    child.stderr.destroy();
    child.unref();
    await rm(userDataPath, { recursive: true, force: true });
  }
}

async function waitForFirstInstance(
  launchExit: Promise<never>,
  reached: () => Promise<boolean>,
  step: string,
  stderr: () => string,
): Promise<void> {
  const stop = new AbortController();
  const waitForState = async () => {
    const limit = Date.now() + launchStepLimitMs;
    while (!(await reached())) {
      if (Date.now() > limit) {
        throw new Error(`Packaged Marion Agent did not ${step} in 5 minutes: ${stderr().trim()}`);
      }
      await delay(200, undefined, { signal: stop.signal });
    }
  };
  try {
    await Promise.race([launchExit, waitForState()]);
  } finally {
    stop.abort();
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isMissingFileError(error)) return false;
    throw error;
  }
}

async function rendererCalledMain(userDataPath: string): Promise<boolean> {
  try {
    return (await readFile(join(userDataPath, "logs", "trace.ndjson"), "utf8")).includes('"kind":"ipc"');
  } catch (error) {
    if (isMissingFileError(error)) return false;
    throw error;
  }
}

async function verifySecondInstanceExits(
  executable: string,
  userDataPath: string,
  launchExit: Promise<never>,
): Promise<void> {
  const second = spawn(executable, [`--user-data-dir=${userDataPath}`, "--use-mock-keychain"], {
    env: {
      ...process.env,
      MARION_PACKAGE_CHECK: process.env.CI ? "" : "1",
      HOME: join(userDataPath, "home"),
      CODEX_HOME: join(userDataPath, "codex-home"),
      CLAUDE_CONFIG_DIR: join(userDataPath, "claude-home"),
      MARION_CODEX_PATH: join(userDataPath, "missing-codex"),
      MARION_CLAUDE_PATH: join(userDataPath, "missing-claude"),
      MARION_GROK_PATH: join(userDataPath, "missing-grok"),
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  second.stderr.setEncoding("utf8");
  second.stderr.on("data", (chunk: string) => {
    stderr = `${stderr}${chunk}`.slice(-4_000);
  });
  const stop = new AbortController();
  try {
    const result = await Promise.race([
      new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => {
        second.once("exit", (code, signal) => resolveExit({ code, signal }));
      }),
      launchExit,
      delay(launchStepLimitMs, null, { signal: stop.signal }),
    ]);
    if (!result) {
      throw new Error(`A second Marion Agent instance did not exit in 5 minutes: ${stderr.trim()}`);
    }
    if (result.code !== 0 || result.signal) {
      throw new Error(
        `A second Marion Agent instance exited unexpectedly (${result.signal ?? `code ${String(result.code)}`}): ${stderr.trim()}`,
      );
    }
  } finally {
    stop.abort();
    if (second.exitCode === null && second.signalCode === null) second.kill("SIGKILL");
    second.stderr.destroy();
    second.unref();
  }
}

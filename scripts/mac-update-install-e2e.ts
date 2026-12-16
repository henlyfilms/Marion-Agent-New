import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { MarionDesktopApi, UpdateStatus } from "@marion/contracts/ipc";
import { createMarionLogger } from "@marion/logging";
import { type Browser, chromium, type Page } from "playwright-core";
import { stringify } from "yaml";
import { z } from "zod";
import { requireFreeMac } from "./require-free-mac";

requireFreeMac("The macOS update install test");

declare global {
  interface Window {
    marion: MarionDesktopApi;
  }
}

const logger = createMarionLogger("mac-update-install-e2e");
const OUT = resolve(import.meta.dirname, "../.marion-build/mac-update-install-e2e");
const MAIN_PAGE_URL = "marion-app://app/index.html";
const STEP_LIMIT_MS = 5 * 60_000;
const POLL_MS = 250;
const UPDATE_VERSION = "99.0.0";
const UPDATE_ZIP = `Marion-Agent-${UPDATE_VERSION}-arm64.zip`;
const UPDATE_REQUIREMENT = 'identifier "app.marion.agent.next"';
const REPOSITORY = "henlyfilms/Marion-Agent-New";
const RESTART_LIMIT_MS = 90_000;

if (process.platform !== "darwin") throw new Error("The macOS update install test runs only on macOS.");

const fromRelease = process.argv.find((argument) => argument.startsWith("--from-release="))?.slice(15) ?? null;
const builtApp = resolve(
  process.argv.slice(2).find((argument) => !argument.startsWith("--")) ?? "dist/mac-arm64/Marion Agent.app",
);
const root = await realpath(await mkdtemp(join(tmpdir(), "marion-update-install-")));
const installedApp = fromRelease ? "/Applications/Marion Agent.app" : join(root, "Applications", "Marion Agent.app");
const installedExecutable = join(installedApp, "Contents", "MacOS", "Marion Agent");
const homePath = join(root, "home");
const userDataPath = join(root, "user-data");
const feedPath = join(root, "feed");

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function run(command: string, args: readonly string[]): string {
  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function plistValue(app: string, key: string): string {
  return run("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, join(app, "Contents", "Info.plist")]).trim();
}

function sign(app: string): void {
  run("codesign", [
    "--force",
    "--sign",
    "-",
    "--preserve-metadata=entitlements,flags",
    "--requirements",
    `=designated => ${UPDATE_REQUIREMENT}`,
    app,
  ]);
  run("codesign", ["--verify", "--strict", app]);
}

function designatedRequirement(app: string): string {
  const output = execFileSync("codesign", ["-d", "-r-", app], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const line = output.split("\n").find((entry) => entry.startsWith("designated => "));
  check(line, `codesign printed no designated requirement for ${app}.`);
  return line.slice("designated => ".length).trim();
}

async function sha512(path: string): Promise<string> {
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("base64");
}

async function startFeed(): Promise<{ server: Server; url: string }> {
  const served = new Set(["latest-mac.yml", UPDATE_ZIP]);
  const server = createServer((request, response) => {
    const name = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname.slice(1));
    if (!served.has(name)) {
      response.writeHead(404).end();
      return;
    }
    const path = join(feedPath, name);
    void stat(path).then(
      (info) => {
        response.writeHead(200, { "content-length": String(info.size) });
        if (request.method === "HEAD") {
          response.end();
          return;
        }
        createReadStream(path).pipe(response);
      },
      () => response.writeHead(404).end(),
    );
  });
  await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
  const address = server.address();
  check(address !== null && typeof address === "object", "The update feed has no port.");
  return { server, url: `http://127.0.0.1:${address.port}/` };
}

async function prepareInstalledApp(feedUrl: string): Promise<void> {
  await mkdir(join(root, "Applications"), { recursive: true });
  run("ditto", [builtApp, installedApp]);
  await writeFile(
    join(installedApp, "Contents", "Resources", "app-update.yml"),
    stringify({ provider: "generic", url: feedUrl, updaterCacheDirName: "marion-updater-e2e" }),
  );
  sign(installedApp);
}

async function installRelease(tag: string): Promise<void> {
  check(process.env.CI === "true", "The release mode replaces /Applications/Marion Agent.app. Run it only in CI.");
  check(!existsSync(installedApp), `${installedApp} already exists. Use a computer with no Marion Agent.`);
  const dmg = join(root, "release.dmg");
  const mountPoint = join(root, "release-volume");
  run("curl", [
    "-fsSL",
    "-o",
    dmg,
    `https://github.com/${REPOSITORY}/releases/download/${tag}/Marion-Agent-${tag.replace(/^v/u, "")}-arm64.dmg`,
  ]);
  await mkdir(mountPoint, { recursive: true });
  run("hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", mountPoint, dmg]);
  try {
    run("ditto", [join(mountPoint, "Marion Agent.app"), installedApp]);
  } finally {
    run("hdiutil", ["detach", mountPoint, "-force"]);
  }
}

async function latestReleaseVersion(): Promise<string> {
  const response = await fetch(`https://api.github.com/repos/${REPOSITORY}/releases/latest`, {
    headers: {
      accept: "application/vnd.github+json",
      ...(process.env.GH_TOKEN ? { authorization: `Bearer ${process.env.GH_TOKEN}` } : {}),
    },
  });
  check(response.ok, `GitHub answered ${response.status} for the latest release.`);
  const { tag_name: tag } = z.object({ tag_name: z.string() }).parse(await response.json());
  return tag.replace(/^v/u, "");
}

async function prepareUpdate(): Promise<void> {
  const staging = join(root, "staging");
  const stagedApp = join(staging, "Marion Agent.app");
  await mkdir(staging, { recursive: true });
  await mkdir(feedPath, { recursive: true });
  run("ditto", [builtApp, stagedApp]);
  const plist = join(stagedApp, "Contents", "Info.plist");
  run("/usr/libexec/PlistBuddy", ["-c", `Set :CFBundleShortVersionString ${UPDATE_VERSION}`, plist]);
  run("/usr/libexec/PlistBuddy", ["-c", `Set :CFBundleVersion ${UPDATE_VERSION}`, plist]);
  sign(stagedApp);
  const zip = join(feedPath, UPDATE_ZIP);
  run("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", stagedApp, zip]);
  const digest = await sha512(zip);
  const { size } = await stat(zip);
  await writeFile(
    join(feedPath, "latest-mac.yml"),
    stringify({
      version: UPDATE_VERSION,
      files: [{ url: UPDATE_ZIP, sha512: digest, size }],
      path: UPDATE_ZIP,
      sha512: digest,
      releaseDate: new Date().toISOString(),
    }),
  );
}

async function waitFor<T>(
  description: string,
  read: () => Promise<T | null | undefined>,
  exited?: Promise<unknown>,
): Promise<T> {
  let stopped = false;
  void exited?.then(() => {
    stopped = true;
  });
  const deadline = Date.now() + STEP_LIMIT_MS;
  for (;;) {
    const value = await read();
    if (value !== null && value !== undefined) return value;
    if (stopped) throw new Error(`Marion Agent exited before ${description}.`);
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}.`);
    await sleep(POLL_MS);
  }
}

async function readDevToolsPort(): Promise<number | null> {
  try {
    const port = Number((await readFile(join(userDataPath, "DevToolsActivePort"), "utf8")).split("\n")[0]);
    return Number.isInteger(port) && port > 0 ? port : null;
  } catch {
    return null;
  }
}

interface RunningApp {
  child: ChildProcess;
  exited: Promise<number | null>;
  browser: Browser;
  page: Page;
  stderr: () => string;
}

async function launch(): Promise<RunningApp> {
  await mkdir(homePath, { recursive: true });
  const child = spawn(
    installedExecutable,
    [`--user-data-dir=${userDataPath}`, "--remote-debugging-port=0", "--use-mock-keychain"],
    {
      env: {
        ...process.env,
        HOME: homePath,
        CODEX_HOME: join(userDataPath, "codex-home"),
        CLAUDE_CONFIG_DIR: join(userDataPath, "claude-home"),
        MARION_CODEX_PATH: join(userDataPath, "missing-codex"),
        MARION_CLAUDE_PATH: join(userDataPath, "missing-claude"),
        MARION_GROK_PATH: join(userDataPath, "missing-grok"),
      },
      stdio: ["ignore", "ignore", "pipe"],
      detached: true,
    },
  );
  let stderr = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    stderr = `${stderr}${chunk}`.slice(-8_000);
  });
  const exited = new Promise<number | null>((resolvePromise) => {
    child.once("exit", (code) => resolvePromise(code));
    child.once("error", () => resolvePromise(null));
  });
  const port = await waitFor("the DevTools port", readDevToolsPort, exited);
  await waitFor(
    "the main window target",
    async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`);
        const entries = z.array(z.object({ url: z.string() })).parse(await response.json());
        return entries.some((entry) => entry.url.startsWith(MAIN_PAGE_URL)) ? true : null;
      } catch {
        return null;
      }
    },
    exited,
  );
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const page = await waitFor(
    "the main window",
    async () =>
      browser
        .contexts()
        .flatMap((context) => context.pages())
        .find((candidate) => candidate.url().startsWith(MAIN_PAGE_URL)),
    exited,
  );
  await waitFor(
    "the preload bridge",
    async () => {
      try {
        return await page.evaluate(async () => {
          if (typeof window.marion === "undefined") return null;
          await window.marion.update.getStatus();
          return true;
        });
      } catch {
        return null;
      }
    },
    exited,
  );
  return { child, exited, browser, page, stderr: () => stderr };
}

async function updateStatus(page: Page): Promise<UpdateStatus> {
  return page.evaluate(() => window.marion.update.getStatus());
}

async function waitForPhase(
  app: RunningApp,
  phases: readonly UpdateStatus["phase"][],
  description: string,
): Promise<UpdateStatus> {
  return waitFor(
    description,
    async () => {
      const status = await updateStatus(app.page);
      if (status.phase === "error" || status.phase === "unsupported") {
        throw new Error(`The update ${status.phase}: ${status.errorCode ?? "no code"} ${status.message ?? ""}`.trim());
      }
      return phases.includes(status.phase) ? status : null;
    },
    app.exited,
  );
}

function relaunchedPids(): number[] {
  const lines = run("ps", ["-axo", "pid=,args="]).split("\n");
  return lines.flatMap((line) => {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!match?.[1] || !match[2]?.startsWith(installedExecutable)) return [];
    return [Number(match[1])];
  });
}

function stopRelaunchedApp(): void {
  for (const pid of relaunchedPids()) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      logger.warn(`Process ${pid} had already stopped.`);
    }
  }
}

async function printLogs(): Promise<void> {
  const directories = [
    join(userDataPath, "logs", "update"),
    join(homedir(), "Library", "Caches", "app.marion.agent.next.ShipIt"),
    join(homePath, "Library", "Caches", "app.marion.agent.next.ShipIt"),
  ];
  for (const directory of directories) {
    const names = await readdir(directory).catch(() => []);
    for (const name of names) {
      const path = join(directory, name);
      const text = await readFile(path, "utf8").catch(() => null);
      if (text) logger.info(`--- ${path}\n${text.slice(-6_000)}`);
    }
  }
}

const startedAt = new Date().toISOString();
const steps: string[] = [];
let feed: Server | null = null;
let app: RunningApp | null = null;
try {
  let expectedVersion = UPDATE_VERSION;
  if (fromRelease) {
    await installRelease(fromRelease);
    expectedVersion = await latestReleaseVersion();
    check(
      expectedVersion !== fromRelease.replace(/^v/u, ""),
      `${fromRelease} is the latest release. Nothing to update.`,
    );
    steps.push(`Installed ${fromRelease} from its DMG in /Applications. The latest release is ${expectedVersion}.`);
  } else {
    check(existsSync(builtApp), `${builtApp} does not exist. Build the app first.`);
    const builtRequirement = designatedRequirement(builtApp);
    check(
      builtRequirement === UPDATE_REQUIREMENT,
      `The build requirement is ${builtRequirement}, not ${UPDATE_REQUIREMENT}. A later build could not update it.`,
    );
    steps.push(`The build has the stable requirement: ${builtRequirement}`);
    const started = await startFeed();
    feed = started.server;
    await prepareInstalledApp(started.url);
    await prepareUpdate();
    const installedRequirement = designatedRequirement(installedApp);
    check(
      installedRequirement === builtRequirement,
      `Re-signing changed the requirement: ${installedRequirement} is not ${builtRequirement}.`,
    );
    run("codesign", ["--verify", "--strict", `-R=${installedRequirement}`, join(root, "staging", "Marion Agent.app")]);
    steps.push("The update satisfies the designated requirement of the installed app.");
  }
  const installedVersion = plistValue(installedApp, "CFBundleShortVersionString");

  app = await launch();
  const running = app;
  steps.push(`Marion Agent ${installedVersion} started.`);
  await running.page.evaluate(() => window.marion.update.check());
  const found = await waitForPhase(running, ["available", "downloading", "ready"], "the update check");
  check(found.availableVersion === expectedVersion, `The check found ${found.availableVersion ?? "no version"}.`);
  steps.push(`Check for updates found ${expectedVersion}.`);
  if (found.phase === "available") await running.page.evaluate(() => window.marion.update.download());
  await waitForPhase(running, ["ready"], "the update download");
  steps.push("The update downloaded.");

  const restartStartedAt = Date.now();
  const installAnswer = await running.page
    .evaluate(async () => {
      try {
        await window.marion.update.install();
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    })
    .catch(() => null);
  check(installAnswer === null, `Restart to update failed: ${installAnswer}`);
  let quit = false;
  void running.exited.then(() => {
    quit = true;
  });
  await waitFor("the old app to quit", async () => (quit ? true : null));
  await running.browser.close().catch(() => undefined);
  app = null;
  steps.push("The app quit to install the update.");

  await waitFor("the update to replace the app", async () => {
    try {
      return plistValue(installedApp, "CFBundleShortVersionString") === expectedVersion ? true : null;
    } catch {
      return null;
    }
  });
  run("codesign", ["--verify", "--deep", "--strict", installedApp]);
  steps.push(`The installed app is now ${expectedVersion} and its signature is valid.`);
  await waitFor("the updated app to start again", async () => (relaunchedPids().length > 0 ? true : null));
  const restartSeconds = Math.round((Date.now() - restartStartedAt) / 1000);
  check(
    Date.now() - restartStartedAt <= RESTART_LIMIT_MS,
    `Restart to update took ${restartSeconds} s. The limit is ${RESTART_LIMIT_MS / 1000} s.`,
  );
  steps.push(`The updated app started again ${restartSeconds} s after Restart to update.`);

  await mkdir(OUT, { recursive: true });
  await writeFile(
    join(OUT, "report.json"),
    `${JSON.stringify({ result: "passed", startedAt, finishedAt: new Date().toISOString(), steps }, null, 2)}\n`,
  );
  for (const step of steps) logger.info(step);
  logger.info(`Passed. Report: ${join(OUT, "report.json")}`);
} catch (error) {
  for (const step of steps) logger.info(step);
  if (app) logger.error(`App stderr:\n${app.stderr()}`);
  await printLogs();
  await mkdir(OUT, { recursive: true });
  await writeFile(
    join(OUT, "report.json"),
    `${JSON.stringify({ result: "failed", startedAt, steps, error: error instanceof Error ? error.message : String(error) }, null, 2)}\n`,
  );
  throw error;
} finally {
  await app?.browser.close().catch(() => undefined);
  if (app && app.child.exitCode === null) app.child.kill("SIGTERM");
  stopRelaunchedApp();
  feed?.close();
  if (fromRelease && process.env.CI === "true")
    await rm(installedApp, { recursive: true, force: true }).catch(() => undefined);
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
  logger.info(`Removed ${basename(root)}.`);
}

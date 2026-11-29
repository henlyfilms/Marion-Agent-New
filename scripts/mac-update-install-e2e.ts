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
const ENTITLEMENTS = resolve(import.meta.dirname, "../build/entitlements.mac.plist");

if (process.platform !== "darwin") throw new Error("The macOS update install test runs only on macOS.");

const builtApp = resolve(process.argv[2] ?? "dist/mac-arm64/Marion Agent.app");
const identity = process.env.MARION_SIGNING_IDENTITY?.trim() || "Marion Agent Local";
const root = await realpath(await mkdtemp(join(tmpdir(), "marion-update-install-")));
const installedApp = join(root, "Applications", "Marion Agent.app");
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
    identity,
    "--options",
    "runtime",
    "--entitlements",
    ENTITLEMENTS,
    "--timestamp=none",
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
  check(existsSync(builtApp), `${builtApp} does not exist. Build the app first.`);
  const builtRequirement = designatedRequirement(builtApp);
  check(!builtRequirement.includes("cdhash"), `The build has an ad-hoc signature: ${builtRequirement}`);
  check(builtRequirement.includes("certificate leaf"), `The build has no certificate requirement: ${builtRequirement}`);
  steps.push(`The build is signed by a stable certificate: ${builtRequirement}`);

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
  const installedVersion = plistValue(installedApp, "CFBundleShortVersionString");

  app = await launch();
  const running = app;
  steps.push(`Marion Agent ${installedVersion} started.`);
  await running.page.evaluate(() => window.marion.update.check());
  const found = await waitForPhase(running, ["available", "downloading", "ready"], "the update check");
  check(found.availableVersion === UPDATE_VERSION, `The check found ${found.availableVersion ?? "no version"}.`);
  steps.push(`Check for updates found ${UPDATE_VERSION}.`);
  if (found.phase === "available") await running.page.evaluate(() => window.marion.update.download());
  await waitForPhase(running, ["ready"], "the update download");
  steps.push("The update downloaded.");

  await running.page.evaluate(() => window.marion.update.install()).catch(() => undefined);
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
      return plistValue(installedApp, "CFBundleShortVersionString") === UPDATE_VERSION ? true : null;
    } catch {
      return null;
    }
  });
  run("codesign", ["--verify", "--deep", "--strict", installedApp]);
  steps.push(`The installed app is now ${UPDATE_VERSION} and its signature is valid.`);
  await waitFor("the updated app to start again", async () => (relaunchedPids().length > 0 ? true : null));
  steps.push("The updated app started again.");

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
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
  logger.info(`Removed ${basename(root)}.`);
}

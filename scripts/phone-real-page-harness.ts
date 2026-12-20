import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { type AgentModelId, PHONE_ACCESS_HTTPS_PORT, PHONE_MARION_CODE_HTTPS_PORT } from "@marion/contracts/ipc";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { type Browser, type BrowserContext, chromium, type Page, webkit } from "playwright-core";
import { BACKGROUND_LAUNCH_SWITCH, BACKGROUND_SERVICE_TEST_FILE_ENV } from "../src/main/background-service";
import { MARION_CODE_DEV_HOME_VARIABLE } from "../src/main/marion-code/marion-code-dev-home";
import { PHONE_ACCESS_SETTINGS_FILE } from "../src/main/phone-access/phone-access";
import { writeFakeCodex } from "./dev-automation/bench-fake-codex";
import { findAvailablePort } from "./dev-services";
import { withoutElectronRuntimeFlags } from "./electron-spawn-env";
import { seedDevelopmentState } from "./seed-dev-state";

const PROJECT_ROOT = resolve(import.meta.dirname, "..");
const WEBKIT_EXECUTABLE = join(homedir(), "Library/Caches/ms-playwright/webkit-2359/pw_run.sh");
const IPHONE_USER_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";

const INSTANCE_ID = "phone-real-page";
export const FAKE_DNS_NAME = "marion-harness.example.ts.net";
const READY_TIMEOUT_MS = 90_000;
const POLL_MS = 250;

const CARD_CODEX = `#!/usr/bin/env node
const { spawn } = require("node:child_process");
const readline = require("node:readline");
const inner = spawn(process.env.MARION_CARD_CODEX_INNER, process.argv.slice(2), { stdio: ["pipe", "pipe", "inherit"], env: process.env });
inner.on("exit", (code) => process.exit(code ?? 0));
process.stdout.on("error", (error) => { if (error.code === "EPIPE") process.exit(0); throw error; });
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
readline.createInterface({ input: inner.stdout }).on("line", (line) => process.stdout.write(line + "\\n"));
const pending = new Map();
let count = 0;
const finish = (turn) => {
  write({ method: "item/completed", params: { threadId: turn.threadId, turnId: turn.turnId, item: { type: "agentMessage", id: "message-" + turn.turnId, text: "Done. I have your answer.", phase: "final_answer" } } });
  write({ method: "turn/completed", params: { threadId: turn.threadId, turn: { id: turn.turnId, status: "completed" } } });
};
const start = (message, script, agentId) => {
  count += 1;
  const threadId = message.params.threadId;
  const turnId = "card-turn-" + process.pid + "-" + count;
  const id = "card-" + process.pid + "-" + count;
  write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
  write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
  pending.set(id, { threadId, turnId });
  if (script === "approve") return write({ id, method: "item/commandExecution/requestApproval", params: { threadId, turnId, itemId: "command-" + id, command: "rm -rf dist", cwd: process.cwd(), reason: "Clean the build folder before the release build." } });
  if (script === "wait") return write({ id, method: "item/tool/call", params: { threadId, turnId, callId: "call-" + id, namespace: "marion", tool: "send_message", arguments: { recipientAgentIds: [agentId], text: "Please check the launch notes and reply to me.", expectsReply: true } } });
  return write({ id, method: "item/tool/call", params: { threadId, turnId, callId: "call-" + id, namespace: "marion", tool: "ask_user", arguments: { questions: [{ id: "ship", header: "Release", question: "Ship the release tonight?", options: [{ label: "Yes", description: "Ship it tonight." }, { label: "No", description: "Wait for QA." }] }] } } });
};
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  let message = null;
  try { message = JSON.parse(line); } catch { message = null; }
  if (message && message.method === "turn/start") {
    const text = (message.params.input || []).map((item) => item.text || "").join("\\n");
    const match = /CARD:(ask|approve|wait)(?: AGENT:([A-Za-z0-9_-]+))?/.exec(text);
    if (match) return start(message, match[1], match[2]);
  }
  if (message && message.id !== undefined && !message.method && pending.has(message.id)) {
    const turn = pending.get(message.id);
    pending.delete(message.id);
    return setTimeout(() => finish(turn), 30);
  }
  inner.stdin.write(line + "\\n");
});
process.stdin.on("end", () => inner.stdin.end());
`;

async function writeCardCodex(directory: string, inner: Record<string, string>): Promise<Record<string, string>> {
  const innerPath = inner.MARION_CODEX_PATH;
  if (innerPath === undefined) throw new Error("The fake Codex has no path.");
  const path = join(directory, "card-codex");
  await writeFile(path, CARD_CODEX);
  await chmod(path, 0o755);
  return { ...inner, MARION_CODEX_PATH: path, MARION_CARD_CODEX_INNER: innerPath };
}

type FakeTailscaleMode = "online" | "signed-out" | "missing" | "slow";

const FAKE_TAILSCALE = `#!/usr/bin/env node
const fs = require("node:fs");
const statePath = process.env.MARION_FAKE_TAILSCALE_STATE;
const read = () => JSON.parse(fs.readFileSync(statePath, "utf8"));
const write = (state) => fs.writeFileSync(statePath, JSON.stringify(state));
const state = read();
const args = process.argv.slice(2);
state.calls.push(args.join(" "));
write(state);
const finish = (text) => { process.stdout.write(text); process.exit(0); };
const wait = state.mode === "slow" ? 4000 : 0;
setTimeout(() => {
  if (args[0] === "status") {
    if (state.mode === "signed-out") return finish(JSON.stringify({ BackendState: "NeedsLogin", Self: {} }));
    return finish(JSON.stringify({ BackendState: "Running", Self: { DNSName: state.dnsName + "." } }));
  }
  if (args[0] === "serve" && args[1] === "status") {
    const web = {};
    for (const [port, target] of Object.entries(state.served)) web[state.dnsName + ":" + port] = { Handlers: { "/": { Proxy: target } } };
    return finish(JSON.stringify({ Web: web }));
  }
  if (args[0] === "serve") {
    const https = args.find((arg) => arg.startsWith("--https="));
    if (!https) { process.stderr.write("no port\\n"); process.exit(2); }
    const port = https.slice("--https=".length);
    const next = read();
    if (args[args.length - 1] === "off") delete next.served[port];
    else next.served[port] = args[args.length - 1];
    write(next);
    return finish("");
  }
  process.stderr.write("unknown command\\n");
  process.exit(2);
}, wait);
`;

interface FakeTailscaleState {
  mode: FakeTailscaleMode;
  dnsName: string;
  served: Record<string, string>;
  calls: string[];
}

interface FakeTailscale {
  cli: string;
  statePath: string;
  setMode: (mode: FakeTailscaleMode) => Promise<void>;
  read: () => Promise<FakeTailscaleState>;
}

async function readState(path: string): Promise<FakeTailscaleState> {
  return decodeState(JSON.parse(await readFile(path, "utf8")));
}

function decodeState(parsed: unknown): FakeTailscaleState {
  if (!isDynamicRecord(parsed) || !isString(parsed.mode) || !isDynamicRecord(parsed.served))
    throw new Error("The fake Tailscale state is not valid.");
  const served: Record<string, string> = {};
  for (const [port, target] of Object.entries(parsed.served)) if (isString(target)) served[port] = target;
  const mode = parsed.mode;
  if (mode !== "online" && mode !== "signed-out" && mode !== "missing" && mode !== "slow")
    throw new Error("The fake Tailscale mode is not valid.");
  return {
    mode,
    dnsName: isString(parsed.dnsName) ? parsed.dnsName : FAKE_DNS_NAME,
    served,
    calls: Array.isArray(parsed.calls) ? parsed.calls.filter(isString) : [],
  };
}

export async function writeFakeTailscale(directory: string): Promise<FakeTailscale> {
  await mkdir(directory, { recursive: true });
  const cli = join(directory, "tailscale");
  const hidden = join(directory, "tailscale.hidden");
  const statePath = join(directory, "state.json");
  await writeFile(cli, FAKE_TAILSCALE);
  await writeFile(join(directory, "package.json"), '{ "type": "commonjs" }\n');
  await chmod(cli, 0o755);
  const initial: FakeTailscaleState = { mode: "online", dnsName: FAKE_DNS_NAME, served: {}, calls: [] };
  await writeFile(statePath, JSON.stringify(initial));
  return {
    cli,
    statePath,
    read: () => readState(statePath),
    setMode: async (mode) => {
      const state = await readState(statePath);
      await writeFile(statePath, JSON.stringify({ ...state, mode: mode === "missing" ? "online" : mode }));
      if (mode === "missing" && existsSync(cli)) await rename(cli, hidden);
      if (mode !== "missing" && existsSync(hidden)) await rename(hidden, cli);
    },
  };
}

function electronExecutable(): string {
  const resolved = createRequire(join(PROJECT_ROOT, "package.json"))("electron");
  if (!isString(resolved) || !existsSync(resolved)) throw new Error("The electron package has no installed binary.");
  return resolved;
}

async function waitFor<T>(what: string, probe: () => Promise<T | null>, timeoutMs = READY_TIMEOUT_MS): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown = null;
  for (;;) {
    try {
      const value = await probe();
      if (value !== null) return value;
    } catch (error) {
      last = error;
    }
    if (Date.now() > deadline)
      throw new Error(`Timed out waiting for ${what}.${last instanceof Error ? ` Last error: ${last.message}` : ""}`);
    await new Promise((done) => setTimeout(done, POLL_MS));
  }
}

function isAppWindowUrl(url: string): boolean {
  return url.startsWith("marion-app://app/index.html") && !url.includes("surface=");
}

async function findAppPage(browser: Browser): Promise<Page | null> {
  for (const page of browser.contexts().flatMap((context) => context.pages())) {
    if (!isAppWindowUrl(page.url())) continue;
    if ((await page.evaluate("typeof window.marion").catch(() => "")) === "object") return page;
  }
  return null;
}

const DEV_PHONE_HTTPS_PORT = String(PHONE_ACCESS_HTTPS_PORT + 1);
export const DEV_CODE_HTTPS_PORT = String(PHONE_MARION_CODE_HTTPS_PORT + 1);

export interface PhoneRealPage {
  root: string;
  profile: string;
  base: string;
  tailscale: FakeTailscale;
  desktop: Page;
  desktopBrowser: Browser;
  webkitBrowser: Browser;
  appPid: number;
  logPath: string;
  newPhone: (width: number, height: number, colorScheme?: "light" | "dark") => Promise<BrowserContext>;
  restartWithoutWindow: () => Promise<string>;
  stop: () => Promise<void>;
}

export interface StartPhoneRealPageOptions {
  root: string;
  environment?: Readonly<Record<string, string>>;
}

function stopProcess(child: ChildProcess): Promise<void> {
  return new Promise((done) => {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return done();
    const timer = setTimeout(() => {
      if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      done();
    }, 15_000);
    child.once("exit", () => {
      clearTimeout(timer);
      done();
    });
    process.kill(-child.pid, "SIGTERM");
  });
}

function stopLeftoverHelpers(root: string): void {
  let listed = "";
  try {
    listed = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
  } catch {
    return;
  }
  for (const line of listed.split("\n")) {
    if (!line.includes(root)) continue;
    const pid = Number.parseInt(line, 10);
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) process.kill(pid, "SIGTERM");
  }
}

export async function phoneCodeTestHome(root: string) {
  const home = join(root, "code-home");
  const logPath = join(root, "fake-codex.jsonl");
  const fake = join(PROJECT_ROOT, "scripts/phone-marion-code-fake-codex.cjs");
  await mkdir(join(home, "bin"), { recursive: true });
  await writeFile(
    join(home, "bin", "codex"),
    `#!/bin/sh\nPHONE_CODE_FAKE_LOG="${logPath}" exec "${process.execPath}" "${fake}" "$@"\n`,
    { mode: 0o755 },
  );
  return { home, logPath, environment: { [MARION_CODE_DEV_HOME_VARIABLE]: home } };
}

export async function startPhoneRealPage(options: StartPhoneRealPageOptions): Promise<PhoneRealPage> {
  if (!existsSync(join(PROJECT_ROOT, "out", "main", "index.js")) || !existsSync(join(PROJECT_ROOT, "out", "renderer")))
    throw new Error("No built app in out/. Run `bun run build` first.");
  if (!existsSync(WEBKIT_EXECUTABLE)) throw new Error(`No Playwright WebKit at ${WEBKIT_EXECUTABLE}.`);
  const appDataRoot = join(options.root, "app-data");
  await mkdir(appDataRoot, { recursive: true });
  const seeded = await seedDevelopmentState({
    appDataRoot,
    homeDirectory: options.root,
    instanceId: INSTANCE_ID,
    agentModel: { provider: "codex", model: "gpt-5.5" satisfies AgentModelId, reasoningEffort: "low" },
  });
  const profile = seeded.targetProfile;
  await writeFile(join(profile, PHONE_ACCESS_SETTINGS_FILE), JSON.stringify({ version: 1, enabled: true }));
  const tailscale = await writeFakeTailscale(join(options.root, "tailscale"));
  const codex = await writeFakeCodex(join(options.root, "codex"), {
    deltaMs: 40,
    deltas: 60,
    corpus: "markdown",
    reasoning: true,
    commands: true,
  });
  const codexEnvironment = await writeCardCodex(join(options.root, "codex"), codex.environment);
  const debugPort = await findAvailablePort(9_533, new Set(), new Set());
  const logPath = join(options.root, "app.log");
  const launch = (args: readonly string[], environment: Readonly<Record<string, string>>) => {
    const logFile = openSync(logPath, "a", 0o600);
    const launched = spawn(electronExecutable(), [PROJECT_ROOT, `--user-data-dir=${profile}`, ...args], {
      cwd: PROJECT_ROOT,
      detached: true,
      stdio: ["ignore", logFile, logFile],
      env: {
        ...withoutElectronRuntimeFlags(process.env),
        MARION_APP_VARIANT: "preview",
        MARION_DEV_WINDOW_FOCUS: "background",
        MARION_DEV_REMOTE_DEBUGGING_PORT: String(debugPort),
        MARION_DEV_TAILSCALE_CLI: tailscale.cli,
        MARION_FAKE_TAILSCALE_STATE: tailscale.statePath,
        ...codexEnvironment,
        ...options.environment,
        ...environment,
      },
    });
    closeSync(logFile);
    if (launched.pid === undefined) throw new Error("Electron did not start.");
    return launched;
  };
  let child = launch([], {});
  const appPid = child.pid ?? 0;
  let webkitBrowser: Browser | null = null;
  let desktopBrowser: Browser | null = null;
  const stop = async () => {
    await webkitBrowser?.close();
    await desktopBrowser?.close();
    await stopProcess(child);
    stopLeftoverHelpers(options.root);
  };
  try {
    const base = await waitFor("the phone server", async () => {
      const state = await tailscale.read();
      return state.served[DEV_PHONE_HTTPS_PORT] ?? null;
    });
    desktopBrowser = await waitFor("the desktop window", async () => {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
      return response.ok ? chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`) : null;
    });
    const connected = desktopBrowser;
    const desktop = await waitFor("the app page", () => findAppPage(connected));
    webkitBrowser = await webkit.launch({ executablePath: WEBKIT_EXECUTABLE });
    const phoneBrowser = webkitBrowser;
    return {
      root: options.root,
      profile,
      base,
      tailscale,
      desktop,
      desktopBrowser: connected,
      webkitBrowser: phoneBrowser,
      appPid,
      logPath,
      newPhone: (width, height, colorScheme = "dark") =>
        phoneBrowser.newContext({
          viewport: { width, height },
          colorScheme,
          deviceScaleFactor: 2,
          hasTouch: true,
          userAgent: IPHONE_USER_AGENT,
        }),
      restartWithoutWindow: async () => {
        await desktopBrowser?.close();
        desktopBrowser = null;
        await stopProcess(child);
        const state = await tailscale.read();
        await writeFile(tailscale.statePath, JSON.stringify({ ...state, served: {} }));
        child = launch([`--${BACKGROUND_LAUNCH_SWITCH}`], {
          [BACKGROUND_SERVICE_TEST_FILE_ENV]: join(options.root, "background-service.json"),
        });
        return waitFor("the phone server with no window", async () => {
          const served = await tailscale.read();
          return served.served[DEV_PHONE_HTTPS_PORT] ?? null;
        });
      },
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

const usedCodes = new Set<string>();

export async function openDesktopPhoneSettings(desktop: Page): Promise<void> {
  const tab = desktop.getByRole("tab", { name: "Phone", exact: true });
  if (!(await tab.isVisible().catch(() => false))) await desktop.keyboard.press("Meta+Comma");
  await tab.click();
}

export async function dismissDesktopToasts(desktop: Page): Promise<void> {
  for (const toast of await desktop.locator("[data-sonner-toast]").all()) {
    await toast.hover().catch(() => undefined);
    const close = toast.locator("[data-close-button], button[aria-label*='lose']").first();
    if (await close.isVisible().catch(() => false)) await close.click().catch(() => undefined);
  }
  await desktop.evaluate(() => {
    for (const toast of document.querySelectorAll<HTMLElement>("[data-sonner-toaster]")) toast.style.display = "none";
  });
}

export async function closeDesktopSettings(desktop: Page): Promise<void> {
  await desktop.keyboard.press("Escape");
}

export async function readShortCode(desktop: Page, previous: string | null = null): Promise<string> {
  await openDesktopPhoneSettings(desktop);
  const digits = desktop.locator(".phone-access-code-digits");
  return waitFor("a new short code on the Mac", async () => {
    const text = (await digits.textContent({ timeout: 1_000 }))?.replace(/\s/gu, "") ?? "";
    return /^\d{8}$/u.test(text) && !usedCodes.has(text) && text !== previous ? text : null;
  });
}

export async function pairPhone(run: PhoneRealPage, page: Page): Promise<string> {
  const code = await readShortCode(run.desktop);
  await page.goto(`${run.base}/`);
  await page.locator("#code").fill(code);
  usedCodes.add(code);
  await page.waitForURL(`${run.base}/`);
  await page.waitForFunction(() => document.documentElement.dataset.marionPhoneConnection === "online", null, {
    timeout: 30_000,
  });
  return code;
}

export function makeHeicPhoto(directory: string): string {
  const png = resolve(PROJECT_ROOT, "src/renderer/src/assets/marion-logo-dev.png");
  const heic = join(directory, "phone-photo.heic");
  execFileSync("sips", ["-s", "format", "heic", png, "--out", heic], { stdio: "ignore" });
  return heic;
}

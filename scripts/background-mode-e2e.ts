import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type AgentModelId, PAGE_BUSY_GLOBAL } from "@marion/contracts/ipc";
import {
  decodePhoneServerMessage,
  encodePhoneMessage,
  PHONE_SOCKET_PATH,
  type PhoneValue,
} from "@marion/contracts/phone-wire";
import { type DynamicRecord, isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { translateFor } from "@marion/i18n";
import { createMarionLogger } from "@marion/logging";
import { type Browser, chromium, type Frame, type Page } from "playwright-core";
import WebSocket from "ws";
import { startBunWebhookRelay } from "../relay/src/bun-server";
import { BACKGROUND_PARK_DELAY_ENV } from "../src/main/background-park";
import { BACKGROUND_LAUNCH_SWITCH, BACKGROUND_SERVICE_TEST_FILE_ENV } from "../src/main/background-service";
import { PHONE_ACCESS_SETTINGS_FILE } from "../src/main/phone-access/phone-access";
import { START_ATTEMPTS_FILE } from "../src/main/start-attempts";
import { signWebhookBody } from "../src/main/webhook-security";
import { writeFakeCodex } from "./dev-automation/bench-fake-codex";
import { InspectorClient } from "./dev-automation/inspector-client";
import { findAvailablePort } from "./dev-services";
import { withoutElectronRuntimeFlags } from "./electron-spawn-env";
import { FakeTelegram } from "./messaging-gateway-fakes";
import { writeFakeTailscale } from "./phone-real-page-harness";
import { seedDevelopmentState } from "./seed-dev-state";

const logger = createMarionLogger("background-mode-e2e");
const text = translateFor("en");
const PROJECT_ROOT = resolve(import.meta.dirname, "..");
const OUT = join(PROJECT_ROOT, ".marion-build", "background-mode-e2e");
const APP_BEHAVIOR_FILE = "marion-app-behavior-preference-v1.json";
const START_TIMEOUT_MS = 90_000;
const PROCESS_BREAKDOWN = `(() => { const { app, webContents } = require("electron"); const owners = new Map(webContents.getAllWebContents().map((contents) => [contents.getOSProcessId(), contents.getURL().replace(/^marion-app:\\/\\/app\\//, "").slice(0, 60)])); return app.getAppMetrics().map((metric) => metric.type + " " + Math.round(metric.memory.workingSetSize / 1024) + " MB" + (owners.has(metric.pid) ? " " + owners.get(metric.pid) : "")); })()`;
const ROUTINE_TIMEOUT_MS = 150_000;
const PARK_DELAY_MS = 8_000;
const CHAT_DRAFT_ONE = "Draft before the close";
const CHAT_DRAFT_TWO = " and more";
const CODE_DRAFT = "Code draft before the close";
const TELEGRAM_TOKEN = `123456789:${"T".repeat(20)}backgroundTelegram`;
const QUIT_ACCELERATOR = "Command+Q";
const QUIT_COMPLETELY_ACCELERATOR = "Command+Alt+Q";
const MAIN_WINDOW = `require("electron").BrowserWindow.getAllWindows().find((candidate) => { const url = candidate.webContents.getURL(); return candidate.isFocusable() && !url.includes("surface="); })`;
const CLOSE_MAIN_WINDOW = `(() => { const window = ${MAIN_WINDOW}; if (!window) return false; window.close(); return true; })()`;
const FAKE_VOICE_START = `(async () => { MediaDevices.prototype.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream; window.__fakeVoice = await navigator.mediaDevices.getUserMedia({ audio: true }); return window.__fakeVoice.getTracks().map((track) => track.readyState); })()`;
const FAKE_VOICE_STOP = `(() => { for (const track of window.__fakeVoice?.getTracks() ?? []) track.stop(); return true; })()`;

interface Check {
  name: string;
  passed: boolean;
  detail?: string;
}

interface ProcessRow {
  pid: number;
  ppid: number;
  rssKb: number;
  command: string;
}

function parseProcessTable(table: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of table.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
    if (!match?.[1] || !match[2] || !match[3] || match[4] === undefined) continue;
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      rssKb: Number(match[3]),
      command: match[4],
    });
  }
  return rows;
}

function processTree(rows: readonly ProcessRow[], root: number): ProcessRow[] {
  const tree: ProcessRow[] = [];
  const parents = new Set([root]);
  let grown = true;
  while (grown) {
    grown = false;
    for (const row of rows) {
      if ((row.pid === root || parents.has(row.ppid)) && !tree.includes(row)) {
        tree.push(row);
        parents.add(row.pid);
        grown = true;
      }
    }
  }
  return tree;
}

function rendererProcesses(tree: readonly ProcessRow[]): ProcessRow[] {
  return tree.filter((row) => row.command.includes("--type=renderer"));
}

function readTree(root: number): ProcessRow[] {
  return processTree(
    parseProcessTable(execFileSync("ps", ["-axo", "pid=,ppid=,rss=,command="], { encoding: "utf8" })),
    root,
  );
}

function treeRssMb(tree: readonly ProcessRow[]): number {
  return Math.round(tree.reduce((sum, row) => sum + row.rssKb, 0) / 1024);
}

function checkDatabases(profile: string): { name: string; integrity: string; walBytes: number }[] {
  return readdirSync(profile)
    .filter((name) => name.endsWith(".db"))
    .map((name) => {
      const path = join(profile, name);
      const wal = `${path}-wal`;
      const walBytes = existsSync(wal) ? statSync(wal).size : 0;
      const database = new DatabaseSync(path);
      const row = database.prepare("PRAGMA integrity_check").get();
      database.close();
      return {
        name,
        integrity: isDynamicRecord(row) && isString(row.integrity_check) ? row.integrity_check : "unknown",
        walBytes,
      };
    });
}

function electronExecutable(): string {
  const resolved = createRequire(join(PROJECT_ROOT, "package.json"))("electron");
  if (!isString(resolved) || !existsSync(resolved)) throw new Error("The electron package has no installed binary.");
  return resolved;
}

async function waitFor<T>(what: string, probe: () => Promise<T | null> | T | null, timeoutMs = START_TIMEOUT_MS) {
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
    await new Promise((done) => setTimeout(done, 250));
  }
}

async function mainWindowState(main: InspectorClient): Promise<{ visible: boolean; page: string }> {
  const value = await main.evaluate(
    `(() => { const window = ${MAIN_WINDOW}; return window ? { visible: window.isVisible(), page: window.webContents.getURL() } : { visible: false, page: "" }; })()`,
  );
  return isDynamicRecord(value) && typeof value.visible === "boolean" && isString(value.page)
    ? { visible: value.visible, page: value.page }
    : { visible: false, page: "" };
}

async function menuLabels(main: InspectorClient): Promise<{ quit: string | null; quitCompletely: string | null }> {
  const value = await main.evaluate(
    `(() => { const found = {}; const walk = (menu) => { for (const item of menu.items) { if (item.submenu) walk(item.submenu); if (item.accelerator) found[item.accelerator] = item.label || item.role || ""; } }; const menu = require("electron").Menu.getApplicationMenu(); if (menu) walk(menu); return found; })()`,
  );
  const labels = isDynamicRecord(value) ? value : {};
  const quit = labels[QUIT_ACCELERATOR];
  const quitCompletely = labels[QUIT_COMPLETELY_ACCELERATOR];
  return { quit: isString(quit) ? quit : null, quitCompletely: isString(quitCompletely) ? quitCompletely : null };
}

async function clickMenu(main: InspectorClient, accelerator: string, byKey: boolean): Promise<string | null> {
  const label = await main.evaluate(
    `(() => { let found = null; const walk = (menu) => { for (const item of menu.items) { if (item.submenu) walk(item.submenu); if (item.accelerator === ${JSON.stringify(accelerator)}) found = item; } }; const menu = require("electron").Menu.getApplicationMenu(); if (menu) walk(menu); if (!found) return null; const window = ${MAIN_WINDOW}; found.click({ triggeredByAccelerator: ${byKey} }, window ?? undefined, window?.webContents); return found.label; })()`,
  );
  return isString(label) ? label : null;
}

async function findAppPage(browser: Browser): Promise<Page | null> {
  for (const candidate of browser.contexts().flatMap((context) => context.pages())) {
    if (!candidate.url().startsWith("marion-app://app/index.html") || candidate.url().includes("surface=")) continue;
    if ((await candidate.evaluate("typeof window.marion").catch(() => "")) === "object") return candidate;
  }
  return null;
}

const marionCodeOpen = (page: Page) =>
  page.evaluate(() => document.querySelector(".app-window-marion-code-open") !== null);

async function openMarionCode(page: Page): Promise<Frame> {
  await page
    .getByRole("button", { name: text("app.rail.switchToMarionCode") })
    .first()
    .click();
  await waitFor("Marion Code to open", async () => ((await marionCodeOpen(page)) ? true : null), 15_000);
  return waitFor(
    "the Marion Code page",
    async () => {
      const ready = await page.evaluate(
        () => document.querySelector(".marion-code-frame")?.getAttribute("data-ready") === "true",
      );
      if (!ready) return null;
      const element = await page.$(".marion-code-frame");
      return (await element?.contentFrame()) ?? null;
    },
    90_000,
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

class PhoneClient {
  readonly #socket: WebSocket;
  readonly #pending = new Map<number, { done: (value: unknown) => void; failed: (error: Error) => void }>();
  #next = 1;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.on("message", (data) => {
      const message = decodePhoneServerMessage(data.toString());
      if (message?.t !== "result") return;
      const waiting = this.#pending.get(message.id);
      if (!waiting) return;
      this.#pending.delete(message.id);
      if (message.ok) waiting.done(message.value);
      else waiting.failed(new Error(`${message.error?.name ?? "Error"}: ${message.error?.message ?? ""}`));
    });
  }

  static connect(base: string, cookie: string): Promise<PhoneClient> {
    const url = new URL(PHONE_SOCKET_PATH, base);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url, { headers: { Cookie: cookie, Origin: base } });
    return new Promise((done, failed) => {
      socket.once("open", () => done(new PhoneClient(socket)));
      socket.on("error", (error) => failed(error));
    });
  }

  call(channel: string, payload: PhoneValue): Promise<unknown> {
    const id = this.#next++;
    return new Promise((done, failed) => {
      this.#pending.set(id, { done, failed });
      this.#socket.send(encodePhoneMessage({ t: "call", id, channel, payload }));
      setTimeout(() => {
        if (!this.#pending.delete(id)) return;
        failed(new Error(`The phone call ${channel} got no answer.`));
      }, 20_000).unref();
    });
  }

  scoped(channel: string, payload: PhoneValue): Promise<unknown> {
    return this.call(channel, { serverId: "local", payload });
  }

  close(): void {
    this.#socket.close();
  }
}

interface RunningApp {
  child: ChildProcess;
  pid: number;
  exited: Promise<number | null>;
}

function startApp(input: {
  profile: string;
  logPath: string;
  environment: Record<string, string>;
  args: string[];
}): RunningApp {
  const logFile = openSync(input.logPath, "a", 0o600);
  const child = spawn(electronExecutable(), [PROJECT_ROOT, `--user-data-dir=${input.profile}`, ...input.args], {
    cwd: PROJECT_ROOT,
    detached: true,
    stdio: ["ignore", logFile, logFile],
    env: { ...withoutElectronRuntimeFlags(process.env), ...input.environment },
  });
  closeSync(logFile);
  if (child.pid === undefined) throw new Error("Electron did not start.");
  const exited = new Promise<number | null>((done) => child.once("exit", (code) => done(code)));
  return { child, pid: child.pid, exited };
}

async function stopApp(running: RunningApp, signal: NodeJS.Signals = "SIGTERM"): Promise<number | null> {
  if (running.child.exitCode !== null || running.child.signalCode !== null) return running.child.exitCode;
  try {
    process.kill(running.pid, signal);
  } catch {
    return running.child.exitCode;
  }
  const timer = setTimeout(() => {
    try {
      process.kill(-running.pid, "SIGKILL");
    } catch {}
  }, 30_000);
  const code = await running.exited;
  clearTimeout(timer);
  return code;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function cdpPages(port: number): Promise<{ type: string; url: string }[]> {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  return records(await response.json()).flatMap((entry) =>
    isString(entry.type) && isString(entry.type) && isString(entry.url) ? [{ type: entry.type, url: entry.url }] : [],
  );
}

function appPageOpen(pages: readonly { type: string; url: string }[]): boolean {
  return pages.some(
    (page) =>
      page.type === "page" && page.url.startsWith("marion-app://app/index.html") && !page.url.includes("surface="),
  );
}

function logText(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

function marionHeaders(secret: string, body: string): Record<string, string> {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const deliveryId = randomUUID();
  return {
    "content-type": "application/json",
    "x-marion-timestamp": timestamp,
    "x-marion-delivery-id": deliveryId,
    "x-marion-signature": signWebhookBody(secret, timestamp, deliveryId, new TextEncoder().encode(body)),
  };
}

function nextOnceSlot(now: Date): { date: string; time: string; timezone: string } {
  const at = new Date(now.getTime() + 75_000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return {
    date: `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`,
    time: `${pad(at.getHours())}:${pad(at.getMinutes())}`,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

function parseRecord(text: string): DynamicRecord | null {
  const parsed = JSON.parse(text);
  return isDynamicRecord(parsed) ? parsed : null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(isString) : [];
}

function records(value: unknown): DynamicRecord[] {
  return Array.isArray(value) ? value.filter(isDynamicRecord) : [];
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const checks: Check[] = [];
  const memory: Record<string, number> = {};
  const breakdown: Record<string, string[]> = {};
  const check = (name: string, passed: boolean, detail?: string) => {
    checks.push(detail === undefined ? { name, passed } : { name, passed, detail });
    const line = `${passed ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`;
    if (passed) logger.info(line);
    else logger.error(line);
  };
  const root = await mkdtemp(join(tmpdir(), "marion-background-mode-"));
  const logPath = join(root, "app.log");
  const watcherLog = join(root, "focus-watch.log");
  const running: RunningApp[] = [];
  let watcher: ChildProcess | null = null;
  const relayToken = randomBytes(32).toString("hex");
  const relayPort = await findAvailablePort(9_741, new Set(), new Set());
  const relay = startBunWebhookRelay({ token: relayToken, port: relayPort, hostname: "127.0.0.1" });
  const relayBase = `http://127.0.0.1:${relayPort}`;
  const telegram = new FakeTelegram(TELEGRAM_TOKEN);
  await telegram.start();
  let failure: string | null = null;
  try {
    const watcherFile = openSync(watcherLog, "a", 0o600);
    watcher = spawn("swift", [join(PROJECT_ROOT, "scripts/watch-frontmost-app.swift")], {
      stdio: ["ignore", watcherFile, watcherFile],
    });
    closeSync(watcherFile);
    const appDataRoot = join(root, "app-data");
    mkdirSync(appDataRoot, { recursive: true });
    const seeded = await seedDevelopmentState({
      appDataRoot,
      homeDirectory: root,
      instanceId: "background-mode",
      agentModel: { provider: "codex", model: "gpt-5.5" satisfies AgentModelId, reasoningEffort: "low" },
    });
    const profile = seeded.targetProfile;
    writeFileSync(join(profile, PHONE_ACCESS_SETTINGS_FILE), JSON.stringify({ version: 1, enabled: true }));
    const serviceFile = join(root, "background-service.json");
    writeFileSync(serviceFile, JSON.stringify({ version: 1, status: "enabled", approval: false, calls: [] }));
    writeFileSync(
      join(profile, APP_BEHAVIOR_FILE),
      JSON.stringify({ version: 1, menuBar: true, runInBackground: true, quitGuard: "never" }),
    );
    const tailscale = await writeFakeTailscale(join(root, "tailscale"));
    const codex = await writeFakeCodex(join(root, "codex"), { deltaMs: 5, deltas: 4 });
    const codexHome = join(root, "codex", "codex-home");
    mkdirSync(codexHome, { recursive: true });
    writeFileSync(join(codexHome, "auth.json"), '{"auth_mode":"apikey","OPENAI_API_KEY":"fake-e2e"}', { mode: 0o600 });
    writeFileSync(join(codexHome, "auth.lock"), "");
    const debugPort = await findAvailablePort(9_633, new Set(), new Set([relayPort]));
    const environment = {
      MARION_APP_VARIANT: "preview",
      MARION_DEV_WINDOW_FOCUS: "background",
      MARION_DEV_REMOTE_DEBUGGING_PORT: String(debugPort),
      MARION_DEV_TAILSCALE_CLI: tailscale.cli,
      MARION_FAKE_TAILSCALE_STATE: tailscale.statePath,
      [BACKGROUND_SERVICE_TEST_FILE_ENV]: serviceFile,
      [BACKGROUND_PARK_DELAY_ENV]: String(PARK_DELAY_MS),
      MARION_DEV_GATEWAY_TELEGRAM_BASE: telegram.base,
      ...codex.environment,
    };
    const phoneBase = async () => {
      const served = Object.values((await tailscale.read()).served)[0];
      return served ?? null;
    };

    const first = startApp({ profile, logPath, environment, args: [] });
    running.push(first);
    const base = await waitFor("the phone server", phoneBase);
    const desktop = await waitFor("the remote debugging port", async () => {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
      return response.ok ? chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`) : null;
    });
    const page = await waitFor("the app page", async () => {
      for (const candidate of desktop.contexts().flatMap((context) => context.pages())) {
        if (!candidate.url().startsWith("marion-app://app/index.html") || candidate.url().includes("surface="))
          continue;
        if ((await candidate.evaluate("typeof window.marion").catch(() => "")) === "object") return candidate;
      }
      return null;
    });
    let lastStatus = "";
    const shortCode = await waitFor("a pairing code", async () => {
      const status = await page.evaluate<unknown>("window.marion.phoneAccess.getStatus()");
      lastStatus = JSON.stringify(status);
      const short = isDynamicRecord(status) && isDynamicRecord(status.shortCode) ? status.shortCode.code : null;
      return isString(short) ? short : null;
    }).catch((error: unknown) => {
      throw new Error(`${error instanceof Error ? error.message : String(error)} Last status: ${lastStatus}`);
    });
    const behavior = await page.evaluate<unknown>("window.marion.getAppBehaviorPreference()");
    check(
      "Settings shows the background service as on",
      isDynamicRecord(behavior) && behavior.backgroundService === "on",
      JSON.stringify(isDynamicRecord(behavior) ? behavior.backgroundService : null),
    );
    const paired = await fetch(new URL("/pair", base), {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded", Origin: base },
      body: new URLSearchParams({ code: shortCode }).toString(),
    });
    const cookie = (paired.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    check("The phone pairs with the app", paired.status === 303 && cookie.startsWith("marion_phone="));
    await sleep(4_000);
    memory.withWindowMb = treeRssMb(readTree(first.pid));
    writeFileSync(serviceFile, JSON.stringify({ version: 1, status: "requires-approval", approval: true, calls: [] }));
    await page.keyboard.press("Meta+Comma");
    await page.getByRole("tab", { name: text("settings.appBehavior.title"), exact: true }).click();
    const row = page.locator('[data-settings-row="settings.backgroundService.title"]');
    await row.waitFor({ timeout: 15_000 });
    const status = page.locator('[data-settings-row="settings.backgroundService.status"]');
    const statusShown = await status.waitFor({ timeout: 15_000 }).then(
      () => true,
      () => false,
    );
    const button = status.getByRole("button", { name: text("settings.backgroundService.openLoginItems") });
    check(
      "Settings shows the approval state and the Login Items button",
      statusShown &&
        (await button.isVisible()) &&
        (await status.innerText()).includes(text("settings.backgroundService.needsApproval")),
    );
    const sizes = await page.evaluate(() => {
      const smallest = Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--marion-text-sm"),
      );
      const rows = [...document.querySelectorAll('[data-settings-row^="settings.backgroundService"]')].map(
        (element) => element.closest(".ui-switch-field") ?? element,
      );
      const texts = rows
        .flatMap((element) => [...element.querySelectorAll("*")])
        .filter(
          (element) =>
            element.childNodes.length > 0 &&
            [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent?.trim()),
        );
      return { smallest, sizes: texts.map((element) => Number.parseFloat(getComputedStyle(element).fontSize)) };
    });
    check(
      "The background service rows use no text smaller than --marion-text-sm",
      sizes.sizes.length > 0 && sizes.sizes.every((size) => Number.isNaN(sizes.smallest) || size >= sizes.smallest),
      `${JSON.stringify(sizes)} ${(await row.evaluate((element) => element.outerHTML)).slice(0, 700)}`,
    );
    for (const appearance of ["dark", "soft", "light"] as const) {
      await page.evaluate((value) => window.marion.setAppAppearancePreference({ appearance: value }), appearance);
      await sleep(700);
      await page
        .locator(".settings-modal-card")
        .filter({ has: row })
        .screenshot({ path: join(OUT, `settings-${appearance}.png`) });
    }
    await page.keyboard.press("Escape");
    writeFileSync(serviceFile, JSON.stringify({ version: 1, status: "enabled", approval: false, calls: [] }));
    await desktop.close();
    check("A normal start quits on SIGTERM", (await stopApp(first)) === 0);
    running.pop();

    const served = parseRecord(readFileSync(tailscale.statePath, "utf8"));
    writeFileSync(tailscale.statePath, JSON.stringify({ ...served, served: {} }));
    const backgroundLogStart = logText(logPath).length;
    const inspectorPort = await findAvailablePort(9_833, new Set(), new Set([relayPort, debugPort]));
    const second = startApp({
      profile,
      logPath,
      environment,
      args: [`--inspect=127.0.0.1:${inspectorPort}`, `--${BACKGROUND_LAUNCH_SWITCH}`],
    });
    running.push(second);
    const secondBase = await waitFor("the phone server in background mode", phoneBase);
    await waitFor("the debugging port in background mode", async () =>
      (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).ok ? true : null,
    );
    const backgroundLog = () => logText(logPath).slice(backgroundLogStart);
    await waitFor("the background start log line", () =>
      backgroundLog().includes("Background mode: Marion Agent started with no window") ? true : null,
    );
    const phone = await waitFor("the phone socket", () => PhoneClient.connect(secondBase, cookie));
    const agents = records(await phone.scoped("agent:list", null));
    const agentId = agents.map((agent) => agent.id).find(isString);
    check("The phone lists agents with no window", agentId !== undefined, `${agents.length} agents`);
    if (!agentId) throw new Error("No agent to test with.");
    const pageResponse = await fetch(new URL("/", secondBase), { headers: { Cookie: cookie } });
    check("The phone page answers with no window", pageResponse.status === 200, String(pageResponse.status));
    await phone.call("messaging-gateways:save", {
      platform: "telegram",
      secrets: { botToken: TELEGRAM_TOKEN },
      agentId,
      enabled: true,
    });
    await phone.call("messaging-gateways:allow", {
      platform: "telegram",
      id: "501",
      kind: "contact",
      name: "Ada",
      mode: "reply",
    });

    const slot = nextOnceSlot(new Date());
    const routine = await phone.scoped("agent:create-routine", {
      agentId,
      name: "Background check",
      instruction: "Check the background routine and report.",
      active: true,
      timezone: slot.timezone,
      schedule: { kind: "once", date: slot.date, time: slot.time },
    });
    const routineId = isDynamicRecord(routine) && isString(routine.id) ? routine.id : null;
    check("A routine is made with no window", routineId !== null);

    const mission = await phone.call("missions:create", {
      agentId,
      objective: "Write a short status note for the background test.",
      criteria: ["The note exists."],
      deadline: new Date(Date.now() + 3_600_000).toISOString(),
      budget: { kind: "tokens", limit: 200_000 },
    });
    const missionId = isDynamicRecord(mission) && isString(mission.id) ? mission.id : null;
    if (missionId) await phone.call("missions:act", { missionId, action: "start" });
    const missionStep = missionId
      ? await waitFor(
          "a mission step",
          async () => {
            const list = records(await phone.call("missions:list", agentId));
            const current = list.find((entry) => entry.id === missionId);
            return current && typeof current.turns === "number" && current.turns >= 1 ? current : null;
          },
          60_000,
        ).catch(() => null)
      : null;
    check(
      "A mission takes a step with no window",
      missionStep !== null,
      missionStep ? `${String(missionStep.turns)} turns, state ${String(missionStep.state)}` : "no step",
    );

    await phone.call("webhook-relay:save", { url: relayBase, token: relayToken });
    const relayConnected = await waitFor(
      "the webhook relay connection",
      async () => {
        const status = await phone.call("webhook-relay:get-status", null);
        return isDynamicRecord(status) && status.connection === "connected" ? status : null;
      },
      30_000,
    ).catch(() => null);
    check("The webhook relay client connects with no window", relayConnected !== null);
    const saved = await phone.scoped("events:save-routine", {
      owner: { kind: "agent", id: agentId },
      name: "Background webhook",
      instruction: "Read the build event and report.",
      active: true,
      timezone: slot.timezone,
      trigger: { kind: "webhook", eventType: null, filters: [] },
    });
    const savedRoutine = isDynamicRecord(saved) && isDynamicRecord(saved.routine) ? saved.routine : null;
    const trigger = savedRoutine && isDynamicRecord(savedRoutine.trigger) ? savedRoutine.trigger : null;
    const webhookUrl = trigger && isString(trigger.url) ? trigger.url : null;
    const secret = isDynamicRecord(saved) && isString(saved.secret) ? saved.secret : null;
    const webhookRoutineId = savedRoutine && isString(savedRoutine.id) ? savedRoutine.id : null;
    if (webhookUrl && secret) {
      const body = JSON.stringify({ type: "build.failed", branch: "main" });
      const delivered = await fetch(webhookUrl, { method: "POST", headers: marionHeaders(secret, body), body });
      check(
        "The relay accepts a webhook event",
        delivered.status === 202 || delivered.status === 200,
        String(delivered.status),
      );
      const webhookRun = webhookRoutineId
        ? await waitFor(
            "a webhook run",
            async () => {
              const runs = records(
                await phone.scoped("agent:list-routine-runs", { agentId, routineId: webhookRoutineId }),
              );
              return runs.length > 0 ? runs : null;
            },
            30_000,
          ).catch(() => null)
        : null;
      check("The webhook event starts a run with no window", webhookRun !== null);
    } else check("A webhook routine is made with no window", false, JSON.stringify(saved).slice(0, 200));

    const routineRun = routineId
      ? await waitFor(
          "the once routine run",
          async () => {
            const runs = records(await phone.scoped("agent:list-routine-runs", { agentId, routineId }));
            return runs.find((run) => run.status === "succeeded" || run.status === "failed") ?? null;
          },
          ROUTINE_TIMEOUT_MS,
        ).catch(() => null)
      : null;
    check(
      "A due routine runs with no window",
      routineRun?.status === "succeeded",
      routineRun ? String(routineRun.status) : "no run",
    );

    const pagesBefore = await cdpPages(debugPort);
    const tree = readTree(second.pid);
    check(
      "No page was made in background mode",
      pagesBefore.every((entry) => entry.type !== "page"),
      JSON.stringify(pagesBefore),
    );
    const main = await waitFor("the main-process inspector", () => InspectorClient.connect(inspectorPort), 15_000);
    const windowsInMain = await main.evaluate(
      `(() => { const { BrowserWindow, BaseWindow, webContents, app } = require("electron"); return { browserWindows: BrowserWindow.getAllWindows().length, baseWindows: BaseWindow.getAllWindows().length, webContents: webContents.getAllWebContents().map((contents) => contents.getType() + " " + contents.getURL()), processes: app.getAppMetrics().map((metric) => metric.type + " " + metric.pid) }; })()`,
    );
    check(
      "No BrowserWindow exists in background mode",
      isDynamicRecord(windowsInMain) && windowsInMain.browserWindows === 0,
      JSON.stringify(windowsInMain),
    );
    const renderers = rendererProcesses(tree);
    const noPages =
      isDynamicRecord(windowsInMain) &&
      Array.isArray(windowsInMain.webContents) &&
      windowsInMain.webContents.length === 0;
    memory.idleRendererMb = treeRssMb(renderers);
    check(
      "No app page or app renderer runs in background mode",
      noPages && renderers.length <= 1 && memory.idleRendererMb < 100,
      `${renderers.length} idle Chromium renderer with no web contents, ${memory.idleRendererMb} MB`,
    );
    memory.backgroundMb = treeRssMb(tree);
    breakdown.background = strings(await main.evaluate(PROCESS_BREAKDOWN));

    const opener = startApp({ profile, logPath, environment, args: [] });
    const openerCode = await opener.exited;
    check("A second start hands over and exits", openerCode === 0, String(openerCode));
    await waitFor("the window from the second start", async () =>
      appPageOpen(await cdpPages(debugPort)) ? true : null,
    );
    check(
      "The window opens in the same process",
      alive(second.pid) && rendererProcesses(readTree(second.pid)).length > 0,
    );
    const dockShown = await waitFor(
      "the Dock icon log line",
      () => (backgroundLog().includes("Background mode: the window opens. The Dock icon shows") ? true : null),
      15_000,
    ).catch(() => false);
    check("The Dock icon shows when the window opens", dockShown);
    await sleep(4_000);
    memory.backgroundThenWindowMb = treeRssMb(readTree(second.pid));
    breakdown.withWindow = strings(await main.evaluate(PROCESS_BREAKDOWN));

    const desktopAgain = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
    let appWindow = await waitFor("the opened app page", () => findAppPage(desktopAgain));
    const composer = () => appWindow.locator(".app-window [role=textbox][contenteditable=true]").first();
    await composer().waitFor({ timeout: 60_000 });
    await appWindow.evaluate("window.__backgroundKeep = 'same page'");
    await composer().click();
    await appWindow.keyboard.press("Meta+KeyA");
    await appWindow.keyboard.press("Backspace");
    await appWindow.keyboard.type(CHAT_DRAFT_ONE);
    await main.evaluate(CLOSE_MAIN_WINDOW);
    await waitFor("the window to close to the background", () =>
      backgroundLog().includes("Marion Agent runs on with no Dock icon") ? true : null,
    );
    check("Closing the window goes back to the background and hides the Dock icon", alive(second.pid));
    await sleep(1_000);
    check(
      "The closed window keeps its page for a while",
      (await mainWindowState(main)).page.includes("app/index.html") && !backgroundLog().includes("to free memory"),
      JSON.stringify(await mainWindowState(main)),
    );
    const quickOpener = startApp({ profile, logPath, environment, args: [] });
    check("A quick reopen hands over and exits", (await quickOpener.exited) === 0);
    await waitFor("the quick reopen", async () => ((await mainWindowState(main)).visible ? true : null), 30_000);
    const sameDocument = await appWindow.evaluate("window.__backgroundKeep").catch(() => null);
    check(
      "A quick reopen shows the same page with the draft, so nothing is lost",
      sameDocument === "same page" && (await composer().innerText()).includes(CHAT_DRAFT_ONE),
      `${String(sameDocument)} ${JSON.stringify(await composer().innerText())}`,
    );

    let codeUrl: string | null = null;
    let codeTyped = false;
    try {
      const codeFrame = await openMarionCode(appWindow);
      if (!(await codeFrame.evaluate(() => document.querySelector("[contenteditable=true]") !== null)))
        await codeFrame.getByRole("button", { name: "Start without a project" }).click();
      await waitFor(
        "a Marion Code draft",
        async () =>
          (await codeFrame.evaluate(() => document.querySelector("[contenteditable=true]") !== null)) ? true : null,
        30_000,
      );
      await codeFrame.evaluate(() => document.querySelector<HTMLElement>("[contenteditable=true]")?.focus());
      await sleep(300);
      await appWindow.keyboard.type(CODE_DRAFT);
      codeUrl = await codeFrame.evaluate(() => location.href);
      codeTyped = (
        await codeFrame.evaluate(() => document.querySelector("[contenteditable=true]")?.textContent ?? "")
      ).includes(CODE_DRAFT);
      await appWindow.keyboard.press("Meta+Shift+KeyM");
      await waitFor("Marion Code to close", async () => ((await marionCodeOpen(appWindow)) ? null : true), 10_000);
    } catch (error) {
      logger.warn("Marion Code could not take a draft.", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    check("Marion Code takes a draft before the close", codeTyped, codeUrl ?? "no Marion Code page");
    await composer().click();
    await appWindow.keyboard.press("End");
    await appWindow.keyboard.type(CHAT_DRAFT_TWO);
    await appWindow.evaluate(FAKE_VOICE_START);
    const voiceLive = await appWindow.evaluate(`globalThis.${PAGE_BUSY_GLOBAL}()`);
    await main.evaluate(CLOSE_MAIN_WINDOW);
    const parkLogStart = backgroundLog().length;
    await sleep(PARK_DELAY_MS + 3_000);
    const heldState = await mainWindowState(main);
    check(
      "A voice session keeps the hidden page loaded",
      heldState.page.includes("app/index.html") &&
        backgroundLog().slice(parkLogStart).includes("it is busy: microphone"),
      `${JSON.stringify(voiceLive)} ${JSON.stringify(heldState)}`,
    );
    await appWindow.evaluate(FAKE_VOICE_STOP);
    const parked = await waitFor(
      "the page to unload after the voice session",
      () => (backgroundLog().slice(parkLogStart).includes("The main window was closed to free memory") ? true : null),
      PARK_DELAY_MS * 2 + 15_000,
    ).catch(() => false);
    check("The page unloads after the voice session ends", parked, JSON.stringify(await mainWindowState(main)));
    const afterClose = await phone.scoped("agent:list", null).then(
      () => true,
      () => false,
    );
    check("Work goes on after the window closes", afterClose);
    await sleep(5_000);
    memory.afterCloseMb = treeRssMb(readTree(second.pid));
    breakdown.afterClose = strings(await main.evaluate(PROCESS_BREAKDOWN));

    const linker = startApp({
      profile,
      logPath,
      environment,
      args: ["marion-agent://mcp-auth?code=test&state=unknown"],
    });
    check("A deep link start hands over and exits", (await linker.exited) === 0);
    const reopened = await waitFor(
      "the window from the deep link",
      async () => (appPageOpen(await cdpPages(debugPort)) ? true : null),
      30_000,
    ).catch(() => false);
    check("The deep link opens the window in the same process", reopened && alive(second.pid));
    appWindow = await waitFor("the new app page", () => findAppPage(desktopAgain));
    await composer().waitFor({ timeout: 60_000 });
    const restored = await waitFor(
      "the restored chat draft",
      async () => {
        const value = await composer().innerText();
        return value.includes(CHAT_DRAFT_ONE) && value.includes(CHAT_DRAFT_TWO) ? value : null;
      },
      20_000,
    ).catch(async () => null);
    check(
      "The chat draft typed before the close is there after the page unloads and the window opens",
      restored !== null,
      JSON.stringify(await composer().innerText()),
    );
    let codeRestored = "";
    try {
      const codeFrame = await openMarionCode(appWindow);
      const readCode = () =>
        codeFrame.evaluate(() => document.querySelector("[contenteditable=true]")?.textContent ?? "");
      const found = await waitFor(
        "the Marion Code draft",
        async () => ((await readCode()).includes(CODE_DRAFT) ? true : null),
        10_000,
      ).catch(() => false);
      if (!found && codeUrl) await codeFrame.goto(codeUrl);
      codeRestored = await waitFor(
        "the Marion Code draft after the page unload",
        async () => {
          const value = await readCode();
          return value.includes(CODE_DRAFT) ? value : null;
        },
        30_000,
      ).catch(async () => readCode());
      await appWindow.keyboard.press("Meta+Shift+KeyM");
    } catch (error) {
      codeRestored = error instanceof Error ? error.message : String(error);
    }
    check(
      "The Marion Code draft is there after the page unloads and the window opens",
      codeRestored.includes(CODE_DRAFT),
      JSON.stringify(codeRestored.slice(0, 200)),
    );

    const labelsOn = await menuLabels(main);
    check(
      "With background mode on, Cmd+Q closes to the background and Option-Cmd+Q quits completely",
      labelsOn.quit === text("menu.closeToBackground") && labelsOn.quitCompletely === text("menu.quitCompletely"),
      JSON.stringify(labelsOn),
    );
    const cmdQLogStart = backgroundLog().length;
    await clickMenu(main, QUIT_ACCELERATOR, true);
    const closedByCmdQ = await waitFor(
      "Cmd+Q to close to the background",
      async () =>
        !(await mainWindowState(main)).visible &&
        backgroundLog().slice(cmdQLogStart).includes("Marion Agent runs on with no Dock icon")
          ? true
          : null,
      15_000,
    ).catch(() => false);
    check("Cmd+Q from the menu closes to the background", closedByCmdQ && alive(second.pid));

    const telegramMessage = telegram.push({ fromId: 501, fromName: "Ada", chatId: 501, text: "Status, please." });
    const telegramAnswer = await waitFor(
      "the Telegram answer",
      () => telegram.sent.find((entry) => entry.chat_id === "501" || entry.chat_id === 501) ?? null,
      60_000,
    ).catch(() => null);
    check(
      "A Telegram message gets an answer with no window",
      telegramAnswer !== null,
      telegramAnswer ? JSON.stringify(telegramAnswer).slice(0, 160) : `update ${telegramMessage} has no answer`,
    );

    await main.evaluate(`(() => { require("electron").powerMonitor.emit("suspend"); return true; })()`);
    await sleep(2_000);
    const sentBeforeWake = telegram.sent.length;
    telegram.push({ fromId: 501, fromName: "Ada", chatId: 501, text: "Are you awake?" });
    await main.evaluate(`(() => { require("electron").powerMonitor.emit("resume"); return true; })()`);
    const wokeAnswer = await waitFor(
      "the Telegram answer after the wake",
      () => (telegram.sent.length > sentBeforeWake ? true : null),
      60_000,
    ).catch(() => false);
    const relayAfterWake = await waitFor(
      "the relay after the wake",
      async () => {
        const status = await phone.call("webhook-relay:get-status", null);
        return isDynamicRecord(status) && status.connection === "connected" ? true : null;
      },
      30_000,
    ).catch(() => false);
    check("After a sleep and wake, messages and the relay work again", wokeAnswer && relayAfterWake);

    const workingMission = missionId
      ? records(await phone.call("missions:list", agentId)).find((entry) => entry.id === missionId)
      : undefined;
    const quitAskStart = backgroundLog().length;
    await clickMenu(main, QUIT_COMPLETELY_ACCELERATOR, false);
    const asked = await waitFor(
      "the quit question",
      () => (backgroundLog().slice(quitAskStart).includes("Quit completely was cancelled") ? true : null),
      15_000,
    ).catch(() => false);
    const askedText = backgroundLog().slice(quitAskStart);
    check(
      "Quit completely asks first when a bot works, and Cancel keeps it running",
      asked && alive(second.pid) && askedText.includes(text("menu.quitWorkingTitle", { count: 1 })),
      `mission ${String(workingMission?.state)}; ${askedText.slice(0, 300)}`,
    );

    const offResult = await phone.call("app:set-behavior-preference", { backgroundService: false }).then(
      (value) => value,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    const service = parseRecord(readFileSync(serviceFile, "utf8"));
    check(
      "The off switch removes the background service",
      isDynamicRecord(service) &&
        service.status === "not-registered" &&
        Array.isArray(service.calls) &&
        service.calls.includes("unregister"),
      typeof offResult === "string" ? offResult : JSON.stringify(service),
    );
    const labelsOff = await waitFor(
      "the menu with the mode off",
      async () => {
        const labels = await menuLabels(main);
        return labels.quitCompletely === null ? labels : null;
      },
      10_000,
    ).catch(async () => menuLabels(main));
    check(
      "With background mode off, Cmd+Q is Quit and there is no Quit Completely",
      labelsOff.quit === text("menu.quit") && labelsOff.quitCompletely === null,
      JSON.stringify(labelsOff),
    );
    const offOpener = startApp({ profile, logPath, environment, args: [] });
    await offOpener.exited;
    await waitFor(
      "the window with the mode off",
      async () => ((await mainWindowState(main)).visible ? true : null),
      30_000,
    );
    const offLogStart = backgroundLog().length;
    await main.evaluate(CLOSE_MAIN_WINDOW);
    await sleep(PARK_DELAY_MS + 3_000);
    const offState = await mainWindowState(main);
    const offLog = backgroundLog().slice(offLogStart);
    check(
      "With background mode off, a close hides the window and keeps the page as before",
      !offState.visible &&
        offState.page.includes("app/index.html") &&
        !offLog.includes("Marion Agent runs on with no Dock icon") &&
        !offLog.includes("to free memory"),
      JSON.stringify(offState),
    );

    await phone.call("app:set-behavior-preference", { backgroundService: true });
    if (missionId) await phone.call("missions:act", { missionId, action: "stop" }).catch(() => null);
    await waitFor(
      "no working bot",
      async () => {
        const list = missionId ? records(await phone.call("missions:list", agentId)) : [];
        return list.every((entry) => entry.state !== "running") ? true : null;
      },
      30_000,
    ).catch(() => null);
    await sleep(2_000);
    phone.close();
    await desktopAgain.close().catch(() => undefined);
    const quitLogStart = backgroundLog().length;
    await clickMenu(main, QUIT_COMPLETELY_ACCELERATOR, false).catch(() => null);
    main.close();
    const quitCode = await Promise.race([second.exited, sleep(45_000).then(() => "timeout" as const)]);
    if (quitCode === "timeout") await stopApp(second, "SIGKILL");
    running.pop();
    check(
      "Quit completely with no work quits at once",
      quitCode === 0 &&
        !alive(second.pid) &&
        !backgroundLog().slice(quitLogStart).includes("Quit completely asks first"),
      String(quitCode),
    );
    check("The single instance lock is free", !existsSync(join(profile, "SingletonLock")));
    const databases = checkDatabases(profile);
    check(
      "Every database passes its integrity check",
      databases.length > 0 && databases.every((database) => database.integrity === "ok"),
      JSON.stringify(databases),
    );
    check(
      "No database keeps a write-ahead log after quit",
      databases.every((database) => database.walBytes === 0),
    );

    writeFileSync(
      join(profile, APP_BEHAVIOR_FILE),
      JSON.stringify({ version: 1, menuBar: true, runInBackground: false, quitGuard: "never" }),
    );
    const offServed = parseRecord(readFileSync(tailscale.statePath, "utf8"));
    writeFileSync(tailscale.statePath, JSON.stringify({ ...offServed, served: {} }));
    const offInspectorPort = await findAvailablePort(9_933, new Set(), new Set([relayPort, debugPort, inspectorPort]));
    const offLogStartAll = logText(logPath).length;
    const offApp = startApp({ profile, logPath, environment, args: [`--inspect=127.0.0.1:${offInspectorPort}`] });
    running.push(offApp);
    const offMain = await waitFor("the inspector with the mode off", () => InspectorClient.connect(offInspectorPort));
    await waitFor("the window with the mode off", async () => ((await mainWindowState(offMain)).visible ? true : null));
    const offLabels = await menuLabels(offMain);
    await clickMenu(offMain, QUIT_ACCELERATOR, true).catch(() => null);
    offMain.close();
    const offQuit = await Promise.race([offApp.exited, sleep(45_000).then(() => "timeout" as const)]);
    if (offQuit === "timeout") await stopApp(offApp, "SIGKILL");
    running.pop();
    check(
      "With background mode off, Cmd+Q quits as before",
      offQuit === 0 &&
        offLabels.quit === text("menu.quit") &&
        offLabels.quitCompletely === null &&
        !logText(logPath).slice(offLogStartAll).includes("Marion Agent runs on with no Dock icon"),
      `${String(offQuit)} ${JSON.stringify(offLabels)}`,
    );

    writeFileSync(
      join(profile, APP_BEHAVIOR_FILE),
      JSON.stringify({ version: 1, menuBar: true, runInBackground: true, quitGuard: "never" }),
    );
    const loopLogStart = logText(logPath).length;
    const packageJson = parseRecord(readFileSync(join(PROJECT_ROOT, "package.json"), "utf8"));
    writeFileSync(
      join(profile, START_ATTEMPTS_FILE),
      JSON.stringify({
        version: 1,
        appVersion: packageJson?.version,
        consecutiveFailures: 3,
        lastFailure: "crash",
        lastGoodVersion: null,
        lastGoodSchemaVersion: null,
        loopVersion: null,
        attempt: null,
      }),
    );
    const looped = startApp({ profile, logPath, environment, args: [`--${BACKGROUND_LAUNCH_SWITCH}`] });
    running.push(looped);
    const loopCode = await Promise.race([looped.exited, sleep(60_000).then(() => "timeout" as const)]);
    if (loopCode === "timeout") await stopApp(looped, "SIGKILL");
    running.pop();
    check(
      "A background start loop stops with a clean exit",
      loopCode === 0 && logText(logPath).slice(loopLogStart).includes("The background start stops with a clean exit"),
      String(loopCode),
    );
  } catch (error) {
    failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    logger.error(failure);
  } finally {
    for (const app of running.splice(0)) await stopApp(app, "SIGKILL");
    await sleep(2_000);
    for (const row of parseProcessTable(execFileSync("ps", ["-axo", "pid=,ppid=,rss=,command="], { encoding: "utf8" })))
      if (row.command.includes(root)) process.kill(row.pid, "SIGTERM");
    await relay.stop();
    await telegram.stop();
    if (watcher?.pid !== undefined) {
      process.kill(watcher.pid, "SIGTERM");
      await new Promise((done) => watcher?.once("exit", done));
    }
  }
  const watch = logText(watcherLog);
  const faults = watch.split("\n").filter((line) => line.includes("\tFAULT"));
  check(
    "The focus watcher found no fault",
    watch.includes("\tend\t") && faults.length === 0,
    faults.slice(0, 3).join(" | "),
  );
  const passed = failure === null && checks.every((entry) => entry.passed);
  const report = { passed, failure, checks, memory, breakdown, log: logPath, watcher: watcherLog };
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  execFileSync("cp", [logPath, join(OUT, "app.log")]);
  execFileSync("cp", [watcherLog, join(OUT, "focus-watch.log")]);
  await rm(root, { recursive: true, force: true });
  logger.info(`Memory (MB): ${JSON.stringify(memory)}`);
  if (passed) logger.info("Background mode e2e passed.");
  else logger.error("Background mode e2e failed.");
  process.exit(passed ? 0 : 1);
}

if (import.meta.main) await main();

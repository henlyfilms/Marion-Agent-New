import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import { translateFor } from "@openbot/i18n";
import { createOpenBotLogger } from "@openbot/logging";
import { plugin } from "bun";
import { Effect } from "effect";
import { chromium, devices, type Page } from "playwright-core";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { TeamApiBrowser } from "../src/main/team-api/dependencies";

declare global {
  interface Window {
    __said?: string[];
  }
}

const NAME = "personal-web-e2e";
const OUT = resolve(import.meta.dirname, `../.openbot-build/${NAME}`);
const EXTENSION = resolve(import.meta.dirname, "../apps/browser-extension");
const HOST_VERSION = "0.0.0-e2e";
const OWNER = { username: "owner-user", password: "owner-password-123" };
const STEP_DEADLINE_MS = 45_000;
const AGENT_NAME = "Marion";
const REPLY = "The road ahead is clear and the meeting moved to four.";
const TYPED = "Hello from the car.";
const SPOKEN = "What is on my calendar today?";
const english = translateFor("en");
const argument = (name: string) =>
  process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const browserExecutable = argument("browser-executable") ?? process.env.OPENBOT_E2E_CHROMIUM ?? null;

const root = await mkdtemp(join(tmpdir(), "openbot-personal-web-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
mkdirSync(home, { recursive: true });
mkdirSync(OUT, { recursive: true });

const FAKE_CODEX = `#!/usr/bin/env node
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const REPLY = ${JSON.stringify(REPLY)};
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-6-luna", displayName: "GPT-6 Luna" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: "thread-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = "turn-" + process.pid + "-" + (++turns);
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      return setTimeout(() => {
        const item = { type: "agentMessage", id: "message-" + turnId, text: REPLY, phase: "final_answer" };
        write({ method: "item/completed", params: { threadId: params.threadId, turnId, item } });
        write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "completed" } } });
      }, 300);
    }
    case "turn/interrupt": {
      write({ id: message.id, result: {} });
      return write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } } });
    }
    default:
      return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
  }
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method && message.id !== undefined) answer(message);
    }
    newline = buffer.indexOf("\\n");
  }
});
`;
await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });

plugin({
  name: "personal-web-electron-boundary",
  setup(build) {
    class Inert {}
    build.module("electron", () => ({
      loader: "object",
      exports: {
        app: { getPath: () => tmpdir(), getVersion: () => HOST_VERSION, isPackaged: false, on: () => undefined },
        BrowserWindow: Object.assign(class extends Inert {}, { getAllWindows: () => [] }),
        MessageChannelMain: class extends Inert {},
        Notification: Object.assign(class extends Inert {}, { isSupported: () => false }),
        clipboard: {},
        dialog: {},
        ipcMain: { handle: () => undefined, removeHandler: () => undefined, on: () => undefined },
        nativeImage: {},
        net: {},
        powerMonitor: { on: () => undefined },
        safeStorage: { isEncryptionAvailable: () => false },
        screen: {},
        session: {},
        shell: { openExternal: async () => undefined },
        systemPreferences: {},
        webContents: { getAllWebContents: () => [] },
      },
    }));
  },
});

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");
const { SidebarLayoutStore } = await import("../src/backend/sidebar-layout-store");
const { TeamApiServer } = await import("../src/main/team-api-server");
const { TeamStore } = await import("../src/main/team-store");
const { PersonalWebGateway } = await import("../src/main/personal-web-gateway");
const { PersonalWebDevices } = await import("../src/main/personal-web-devices");

interface Step {
  name: string;
  passed: boolean;
  detail?: unknown;
  error?: string;
}

const report: {
  createdAt: string;
  passed: boolean;
  steps: Step[];
  pairingCodes: { shownOnPhone: string | null; askedOnComputer: string | null };
  spoken: string[];
  pageErrors: string[];
  screenshots: string[];
  unverified: string[];
} = {
  createdAt: new Date().toISOString(),
  passed: false,
  steps: [],
  pairingCodes: { shownOnPhone: null, askedOnComputer: null },
  spoken: [],
  pageErrors: [],
  screenshots: [],
  unverified: [
    "Real iOS Safari. Chromium emulates an iPhone 15 viewport and touch.",
    "Real speech recognition and speech output. A scripted recognizer hears a fixed sentence, and the test records what the page asks the synthesizer to say.",
    "Tailscale. The browser opens the gateway on 127.0.0.1; tailscale serve only adds HTTPS in front of it.",
    "A real provider. A fake Codex app-server answers each turn.",
  ],
};

let currentPage: Page | null = null;

async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  process.stdout.write(`- ${name}\n`);
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    const value = await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(new Error(`No result within ${STEP_DEADLINE_MS} ms.`)), STEP_DEADLINE_MS);
      }),
    ]);
    report.steps.push({ name, passed: true, detail: value });
    return value;
  } catch (error) {
    const screen = currentPage
      ? await currentPage
          .locator("body")
          .innerText()
          .catch(() => null)
      : null;
    if (currentPage) await screenshot(currentPage, "failure").catch(() => undefined);
    const said = currentPage
      ? await currentPage.evaluate(() => JSON.stringify(window.__said ?? [])).catch((cause) => String(cause))
      : null;
    report.steps.push({
      name,
      passed: false,
      error: error instanceof Error ? error.message : String(error),
      detail: { screen, said },
    });
    throw error;
  } finally {
    clearTimeout(deadline);
  }
}

const unused = () => Effect.die(new Error("Not used by this check."));
const agentBrowser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  beginTakeover: unused,
  endTakeover: () => {},
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
  onChanged: () => () => {},
  onControlChanged: () => () => {},
  onDocumentChanged: () => () => {},
  clearControls: () => {},
  endControl: () => {},
  close: () => Effect.void,
  clearAgentSession: () => Effect.void,
  shareTab: () => undefined,
  unshareThread: () => undefined,
  agentTab: () => null,
};
const teamBrowser: TeamApiBrowser = {
  listTabs: () => [],
  getControlState: () => ({ sessions: [] }),
  open: unused,
  activate: unused,
  navigate: unused,
  reload: unused,
  stop: unused,
  answerPermission: unused,
  takeUserControl: unused,
  startTeach: unused,
  stopTeach: () => [],
  releaseUserControl: () => {},
  releaseUserControlHeldBy: () => {},
  releaseUserControlRefused: () => {},
  close: unused,
  capturePreview: unused,
  setVisible: unused,
  getDisplayState: () => ({ tabs: [], activeTabId: null }),
  loadUrl: unused,
  isPrivate: () => false,
  startView: unused,
  dispatchViewInput: unused,
  copyViewSelection: unused,
  answerViewDialog: unused,
  importSignIn: unused,
  answerHttpSignIn: unused,
};

const database = new OpenBotDatabase(userData);
const agentStore = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, agentStore.sharedRoot, agentStore.database);
const sidebar = new SidebarLayoutStore(join(userData, "sidebar-layout.json"));
const team = new TeamStore(join(userData, "openbot-team-server-v2.json"));
await runCauseEffect(sidebar.initialize());
await runCauseEffect(team.initialize());
await runCauseEffect(team.configure("Studio Mac", OWNER.username, OWNER.password));
const agents = new AgentService({
  store: agentStore,
  mailbox,
  browser: agentBrowser,
  sidebarLayout: sidebar,
  preferredProvider: "codex",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
  timezone: () => "UTC",
});
await runCauseEffect(agents.initialize());
const server = new TeamApiServer({
  store: team,
  agents,
  mailbox,
  browser: teamBrowser,
  sidebarLayout: sidebar,
  appVersion: HOST_VERSION,
  hiddenAgents: agents,
});
await Effect.runPromise(server.start());
const teamApi = server.watchTeamApi();
const pairingAnswers: { deviceName: string; code: string }[] = [];
const gateway = new PersonalWebGateway({
  port: 0,
  staticRoot: join(EXTENSION, "dist-phone"),
  devices: new PersonalWebDevices(join(userData, "personal-web-devices.json")),
  teamApi: {
    port: teamApi.port,
    appVersion: () => HOST_VERSION,
    serverName: teamApi.serverName,
    owner: () => {
      const membershipId = team.getOwnerMemberId();
      const member = membershipId ? team.getMember(membershipId) : null;
      return membershipId && member ? { membershipId, userId: member.username } : null;
    },
    openSession: teamApi.openSession,
    closeSession: teamApi.closeSession,
  },
  approvePairing: async (request) => {
    pairingAnswers.push(request);
    report.pairingCodes.askedOnComputer = request.code;
    return true;
  },
  logger: createOpenBotLogger(NAME),
});
const gatewayPort = await Effect.runPromise(gateway.start());
const base = `http://127.0.0.1:${gatewayPort}`;
const browser = await chromium.launch(browserExecutable ? { executablePath: browserExecutable } : {});

async function screenshot(page: Page, name: string): Promise<void> {
  const path = join(OUT, `${name}.png`);
  await page.screenshot({ path });
  report.screenshots.push(path);
}

try {
  if (!process.argv.includes("--skip-build"))
    await step("build: the phone app builds", async () => {
      const build = spawnSync("bun", ["run", "build:phone"], { cwd: EXTENSION, stdio: "inherit" });
      assert.equal(build.status, 0, "The phone build failed.");
      return { outDir: join(EXTENSION, "dist-phone") };
    });

  const agent = await step("setup: the computer has one agent", async () => {
    const created = await runCauseEffect(
      agents.createAgentProfile({ name: AGENT_NAME, description: "Drives with me.", avatarSeed: "m", avatarHue: null }),
    );
    return { id: created.id, name: created.name };
  });

  await step("gateway: refuses unknown hosts, other origins and unpaired calls", async () => {
    const unpaired = await fetch(`${base}/v1/agents`);
    assert.equal(unpaired.status, 401);
    const wrongHost = await fetch(`${base}/`, { headers: { Host: "attacker.example" } });
    assert.equal(wrongHost.status, 421);
    const crossOrigin = await fetch(`${base}/personal/status`, { headers: { Origin: "https://attacker.example" } });
    assert.equal(crossOrigin.status, 403);
    const proxied = await fetch(`${base}/personal/status`, {
      headers: { Origin: "https://studio-mac.tail1234.ts.net", "X-Forwarded-Host": "studio-mac.tail1234.ts.net" },
    });
    assert.equal(proxied.status, 200, "A request through tailscale serve was refused.");
    const forged = await fetch(`${base}/v1/agents`, { headers: { Authorization: "Bearer forged-token" } });
    assert.equal(forged.status, 401);
    const shell = await fetch(`${base}/`);
    assert.equal(shell.status, 200);
    assert.match(shell.headers.get("content-security-policy") ?? "", /default-src 'self'/u);
    const traversal = await fetch(`${base}/..%2F..%2Fetc%2Fpasswd`);
    assert.notEqual(traversal.status, 200);
    return { unpaired: 401, wrongHost: 421, crossOrigin: 403, proxied: 200, forged: 401, traversal: traversal.status };
  });

  const context = await browser.newContext({ ...devices["iPhone 15"] });
  await context.addInitScript(
    ({ spoken }) => {
      const said: string[] = [];
      window.__said = said;
      let pending = [spoken];
      class ScriptedRecognition extends EventTarget {
        lang = "en-US";
        continuous = false;
        interimResults = true;
        maxAlternatives = 1;
        onresult: ((event: unknown) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onend: (() => void) | null = null;
        #timer = 0;
        start() {
          const next = pending.shift();
          this.#timer = window.setTimeout(
            () => {
              if (next) {
                const result = Object.assign([{ transcript: next }], { isFinal: true });
                this.onresult?.({ resultIndex: 0, results: [result] });
              }
              this.onend?.();
            },
            next ? 400 : 60_000,
          );
        }
        stop() {
          window.clearTimeout(this.#timer);
          this.onend?.();
        }
        abort() {
          this.stop();
        }
      }
      for (const name of ["SpeechRecognition", "webkitSpeechRecognition"])
        Object.defineProperty(window, name, { value: ScriptedRecognition, configurable: true, writable: true });
      Object.defineProperty(window, "__hear", {
        value: (text: string) => {
          pending = [text];
        },
      });
      const synth = {
        speaking: false,
        cancel() {},
        speak(utterance: SpeechSynthesisUtterance) {
          if (utterance.text.trim()) said.push(utterance.text);
          window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent("end", { utterance })), 30);
        },
      };
      Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
    },
    { spoken: SPOKEN },
  );
  const page = await context.newPage();
  currentPage = page;
  page.on("console", (message) => {
    if (message.type() === "error") report.pageErrors.push(message.text());
  });
  page.on("pageerror", (error) => report.pageErrors.push(`${error.message}\n${error.stack ?? ""}`));

  await step("pair: the phone asks the computer, shows the same code, and opens the agent list", async () => {
    await page.goto(base);
    await page.getByRole("heading", { name: english("extension.phone.pairTitle") }).waitFor();
    await screenshot(page, "1-pair");
    await page.getByRole("button", { name: english("extension.phone.pairStart") }).click();
    const code = (await page.locator(".pp-code strong").textContent())?.trim() ?? "";
    report.pairingCodes.shownOnPhone = code;
    await page
      .getByRole("button", { name: new RegExp(AGENT_NAME) })
      .first()
      .waitFor();
    assert.equal(pairingAnswers.length, 1);
    assert.equal(pairingAnswers[0]?.code, code, "The computer asked about another code.");
    assert.equal(pairingAnswers[0]?.deviceName, "iPhone");
    await screenshot(page, "2-home");
    return { code, deviceName: pairingAnswers[0]?.deviceName };
  });

  await step("chat: a typed message reaches the agent and the reply streams back", async () => {
    await page
      .getByRole("button", { name: new RegExp(AGENT_NAME) })
      .first()
      .click();
    const field = page.getByRole("textbox", { name: english("extension.chat.ask", { name: AGENT_NAME }) });
    await field.fill(TYPED);
    await field.press("Enter");
    await page.locator(".ch-user", { hasText: TYPED }).waitFor();
    await page.locator(".ch-agent", { hasText: REPLY }).first().waitFor();
    await screenshot(page, "3-chat");
    const page1 = await runCauseEffect(agents.readConversation(agent.id));
    const texts = page1.messages.map((message) => message.text);
    assert.ok(
      texts.some((text) => text.includes(TYPED)),
      "The computer did not store the typed message.",
    );
    return { stored: texts.length };
  });

  await step("voice: a spoken question is sent and the reply is read aloud", async () => {
    await page.getByRole("button", { name: english("extension.phone.voice.start") }).click();
    await page.locator(".pv-voice").waitFor();
    await page.waitForFunction(
      (reply) => (window.__said ?? []).some((text) => text.includes(reply.slice(0, 20))),
      REPLY,
    );
    report.spoken = await page.evaluate(() => [...(window.__said ?? [])]);
    await screenshot(page, "4-voice");
    await page.getByRole("button", { name: english("extension.phone.voice.stop"), exact: true }).click();
    await page.locator(".pv-voice").waitFor({ state: "detached" });
    const conversation = await runCauseEffect(agents.readConversation(agent.id));
    assert.ok(
      conversation.messages.some((message) => message.author === "user" && message.text.includes(SPOKEN)),
      "The computer did not receive the spoken question.",
    );
    return { spoken: report.spoken };
  });

  await step("reload: the phone stays paired after a reload", async () => {
    await page.reload();
    await page
      .getByRole("button", { name: new RegExp(AGENT_NAME) })
      .first()
      .waitFor();
    assert.equal(pairingAnswers.length, 1, "The phone asked to pair again.");
    return { pairings: pairingAnswers.length };
  });

  await step("disconnect: the phone forgets its token and the computer refuses it", async () => {
    const token = await page.evaluate(() => window.localStorage.getItem("marion.personal.token.v1"));
    assert.ok(token);
    await page.getByRole("button", { name: english("extension.home.serverMenu") }).click();
    await page.getByRole("menuitem", { name: english("extension.home.signOut") }).click();
    await page.getByRole("heading", { name: english("extension.phone.pairTitle") }).waitFor();
    const refused = await fetch(`${base}/v1/agents`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(refused.status, 401);
    return { refused: refused.status };
  });

  assert.deepEqual(report.pageErrors, [], "The page threw errors.");
  report.passed = true;
} finally {
  await browser.close().catch(() => undefined);
  await Effect.runPromise(gateway.stop()).catch(() => undefined);
  await Effect.runPromise(server.stop()).catch(() => undefined);
  await runCauseEffect(agents.stop()).catch(() => undefined);
  database.close();
  await rm(root, { recursive: true, force: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`Report: ${join(OUT, "report.json")}\n`);
}
process.exit(report.passed ? 0 : 1);

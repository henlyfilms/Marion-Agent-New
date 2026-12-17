import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import type { AgentSummary, TaskTeachRunProgress } from "@marion/contracts/ipc";
import type { DynamicRecord } from "@marion/contracts/runtime-values";
import { redactText } from "@marion/logging";
import { Effect } from "effect";
import { app, BrowserWindow, webContents } from "electron";
import { BrowserHost } from "../src/backend/browser-host";
import { makeFakeComputerRuntime } from "../src/backend/linux-computer/fake-computer-runtime";
import { MarionDatabase } from "../src/backend/marion-database";
import { cuaMacTeachPort, macTeachMonitor } from "../src/backend/task-teach/teach-mac-monitor";
import { taskTeachMacroRunner } from "../src/backend/task-teach/teach-macro-runner";
import { TaskTeachRecorder } from "../src/backend/task-teach/teach-recorder";
import { WorkflowGitHubStore } from "../src/backend/workflows/workflow-github-store";
import { WorkflowRunStore } from "../src/backend/workflows/workflow-run-store";
import { WorkflowStore } from "../src/backend/workflows/workflow-store";
import { workflowScheduleDueAt } from "../src/backend/workflows/workflow-triggers";
import { createWorkflows, type WorkflowsHandle } from "../src/backend/workflows/workflows";
import { keepInBackground } from "../src/main/background-windows";
import { localSkillLearner } from "../src/main/local-skill-learner";
import { LocalSkillLibrary } from "../src/main/local-skill-library";
import { SkillMarketplaceService } from "../src/main/skill-marketplace-service";
import { TaskTeachService } from "../src/main/task-teach-service";
import {
  runTeachTaskChecks,
  TEACH_AGENT,
  TEACH_CANARY,
  TEACH_URL_CANARY,
  type TeachTaskFixture,
} from "./teach-task-checks";

keepInBackground();

const argument = (name: string) => {
  const value = process.argv.find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3);
  if (!value) throw new Error(`Missing ${name}.`);
  return value;
};
const fixtureRoot = argument("fixture-root");
const reportPath = argument("report-path");
const runId = argument("run-id");
const BROWSER_TABS_FILE = "tabs.json";
const cases: string[] = [];
const logLines: string[] = [];
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream);
  stream.write = (chunk: string | Uint8Array, ...rest: never[]) => {
    logLines.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return write(chunk, ...rest);
  };
}

let pageMode: "normal" | "drift" | "moved" | "swapped" | "submit" = "normal";
const hits = new Map<string, number>();
const formPage = () => {
  const testId = pageMode === "drift" ? "" : ' data-testid="name-field"';
  const next =
    pageMode === "moved"
      ? `<button id="go-on" type="button" style="top:520px" onclick="location.href='/send'">Continue</button>`
      : pageMode === "swapped"
        ? `<button id="next" type="button" style="top:520px" onclick="location.href='/deleted'">Delete</button>`
        : pageMode === "submit"
          ? `<form onsubmit="location.href='/send';return false"><button id="next" type="submit" style="top:520px">Next</button></form>`
          : `<button id="next" type="button" style="top:520px" onclick="location.href='/send'">Next</button>`;
  return `<!doctype html><meta charset="utf-8"><title>Contact owner@example.com</title>
<style>body{margin:0;height:2400px}input,textarea,select,button,a,label{position:absolute;left:20px;width:260px;height:30px;margin:0}</style>
<input id="name"${testId} aria-label="Name" style="top:20px">
<input id="email" type="email" aria-label="Email" style="top:70px">
<input id="password" type="password" aria-label="Password" style="top:120px">
<input id="otp" autocomplete="one-time-code" aria-label="Code" style="top:170px">
<input id="card" autocomplete="cc-number" aria-label="Card number" style="top:220px">
<textarea id="notes" aria-label="Notes" style="top:270px"></textarea>
<select id="size" aria-label="Size" style="top:320px"><option>Small</option><option>Large</option></select>
<label style="top:370px"><input id="remember" type="checkbox" style="position:static;width:auto;height:auto"> Remember me</label>
<a id="help" href="/help" target="_blank" style="top:420px">Help</a>
<button id="help-local" type="button" style="top:470px">Show tips</button>
${next}`;
};
const sendPage = `<!doctype html><meta charset="utf-8"><title>Send</title>
<style>body{margin:0}button{position:absolute;left:20px;top:20px;width:260px;height:30px}</style>
<button id="send" type="button" onclick="document.title='Sent'">Send message</button>`;
const helpPage = `<!doctype html><meta charset="utf-8"><title>Help</title><p>Help text.</p>`;

const server = createServer((request, response) => {
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  hits.set(path, (hits.get(path) ?? 0) + 1);
  if (path === "/form") return response.end(formPage());
  if (path === "/send") return response.end(sendPage);
  if (path === "/help") return response.end(helpPage);
  response.end('<!doctype html><meta charset="utf-8"><title>Fixture</title>');
});

void main().catch(async (error) => {
  process.stderr.write(`${redactText(String(error instanceof Error ? (error.stack ?? error.message) : error))}\n`);
  await writeReport("failed").catch(() => undefined);
  app.exit(1);
});

function agent(id: string, workspacePath: string): AgentSummary {
  return {
    id,
    name: "Fixture agent",
    title: "",
    description: "",
    notifications: false,
    provider: "codex",
    model: "gpt-6.2-sol",
    reasoningEffort: "medium",
    threadId: null,
    workspacePath,
    preview: "",
    updatedAt: null,
    avatarSeed: id,
    avatarHue: null,
    avatarUrl: null,
  };
}

async function main(): Promise<void> {
  app.setPath("userData", join(fixtureRoot, "profile"));
  app.setPath("sessionData", join(fixtureRoot, "session"));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  await app.whenReady();
  const window = new BrowserWindow({
    show: false,
    width: 1024,
    height: 768,
    focusable: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const dataRoot = join(fixtureRoot, "data");
  await mkdir(join(dataRoot, "workspace"), { recursive: true });
  const recorder = new TaskTeachRecorder();
  const host = new BrowserHost(window, join(dataRoot, "downloads"), join(dataRoot, "tabs.json"), {
    teachRecorder: recorder,
    agentChat: (threadId) => (threadId.startsWith("fixture") ? { agentId: TEACH_AGENT, sideThread: null } : null),
  });
  const database = new MarionDatabase(join(dataRoot, "db"));
  await Effect.runPromise(database.initialize());
  const counts = { handoffs: 0, models: 0 };
  const agentHook: TeachTaskFixture["agent"] = { act: null };
  const deliveries = new Map<string, { status: "running" | "completed"; answer: string }>();
  const progress: TaskTeachRunProgress[] = [];
  const computer = makeFakeComputerRuntime();
  const workflows: WorkflowsHandle = await Effect.runPromise(
    createWorkflows({
      store: new WorkflowStore({ database, nextDueAt: workflowScheduleDueAt(() => "UTC") }),
      runs: new WorkflowRunStore({ database }),
      github: new WorkflowGitHubStore({ database }),
      githubApp: () => null,
      delivery: (deliveryId) => {
        const found = deliveries.get(deliveryId);
        return found ? { status: found.status, turnId: deliveryId, error: null } : null;
      },
      turnAnswer: (_agentId, turnId) => deliveries.get(turnId)?.answer ?? null,
      sendHandoff: (input) =>
        Effect.sync(() => {
          counts.handoffs += 1;
          const id = `delivery-${counts.handoffs}`;
          deliveries.set(id, { status: "running", answer: "" });
          const act = agentHook.act;
          void (act ? act(input.text) : Promise.resolve(false)).then(
            (done) => deliveries.set(id, { status: "completed", answer: done ? "DONE" : "FAILED" }),
            () => deliveries.set(id, { status: "completed", answer: "FAILED" }),
          );
          return id;
        }),
      filePath: () => Effect.succeed(null),
      stopDelivery: () => Effect.void,
      generateText: () =>
        Effect.sync(() => {
          counts.models += 1;
          return "Done.";
        }),
      runMacro: taskTeachMacroRunner({
        browser: () => host,
        computer: () => computer,
        mac: () => (macComputerUse ? macPort : "off"),
        progress: (entry) => progress.push(entry),
      }),
      generateMedia: () => Effect.succeed("file-media"),
      mediaProviders: () => ({ sunra: false, higgsfield: false, accounts: null }),
      notify: () => {},
      channelPost: () => Effect.succeed("posted" as const),
      changed: () => {},
      rearm: () => {},
      timezone: () => "UTC",
    }),
  );
  const agents = [agent(TEACH_AGENT, join(dataRoot, "workspace"))];
  const library = new LocalSkillLibrary(join(dataRoot, "skills"), () => agents);
  const learner = localSkillLearner(
    new SkillMarketplaceService(
      () => agents,
      () => Effect.void,
      library,
    ),
  );
  let macHelper: PassThrough | null = null;
  const macActions: Array<{ name: string; args: DynamicRecord }> = [];
  let macName = "New note";
  let macComputerUse = true;
  const macPort = cuaMacTeachPort((name, args) => {
    if (name === "list_windows")
      return Effect.succeed({
        windows: [
          { pid: 11, window_id: 101, app_name: "Mail", title: "Inbox" },
          { pid: 22, window_id: 202, app_name: "Notes", title: "Notes" },
        ],
      });
    if (name === "get_window_state")
      return Effect.succeed({ elements: [{ element_token: "s00000001:1", label: macName, role: "AXButton" }] });
    macActions.push({ name, args });
    return Effect.succeed({ effect: "done" });
  });
  const macSource = macTeachMonitor({
    helperPath: () => "/fake/marion-teach-monitor",
    trusted: () => true,
    missingAccess: () => {},
    spawn: () => {
      const stdout = new PassThrough();
      const events = new EventEmitter();
      macHelper = stdout;
      setImmediate(() => stdout.write('{"type":"ready"}\n'));
      return {
        stdout,
        stdin: new PassThrough(),
        kill: () => {
          macHelper = null;
          events.emit("exit");
          return true;
        },
        once: (event, listener) => events.once(event, listener),
      };
    },
  });
  const teach = new TaskTeachService({
    recorder,
    browser: host,
    linux: { viewerOpen: (agentId) => agentId === TEACH_AGENT },
    mac: macSource,
    macAllowed: () => macComputerUse,
    workflows,
    skills: learner,
    agentName: (agentId) => (agentId === TEACH_AGENT ? "Fixture agent" : null),
    state: () => {},
  });

  const ipc: unknown[] = [];
  const fixture: TeachTaskFixture = {
    origin,
    host,
    teach,
    workflows,
    skills: library,
    learner,
    computer,
    mac: {
      line: (line) => macHelper?.write(`${line}\n`),
      actions: macActions,
      rename: (name) => {
        macName = name;
      },
      computerUse: (on) => {
        macComputerUse = on;
      },
    },
    counts,
    agent: agentHook,
    setPage: (mode) => {
      pageMode = mode;
    },
    hits: (path) => hits.get(path) ?? 0,
    contentsOf: (tabId) => {
      const url = host.listTabs().find((tab) => tab.id === tabId)?.url;
      const contents = webContents.getAllWebContents().find((item) => item.getURL() === url);
      assert(contents, `Missing contents for ${tabId}.`);
      return contents;
    },
    ipc,
    progress,
    searchCanary: async () => {
      const found: string[] = [];
      for (const file of await filesUnder(dataRoot)) {
        const bytes = await readFile(file);
        const canaries = basename(file) === BROWSER_TABS_FILE ? [TEACH_CANARY] : [TEACH_CANARY, TEACH_URL_CANARY];
        if (canaries.some((canary) => bytes.includes(canary) || bytes.includes(Buffer.from(canary, "utf16le"))))
          found.push(file);
      }
      if ([TEACH_CANARY, TEACH_URL_CANARY].some((canary) => logLines.join("").includes(canary)))
        found.push("log output");
      return found;
    },
  };
  await runTeachTaskChecks(fixture, (...names) => {
    for (const name of names) {
      cases.push(name);
      process.stdout.write(`${JSON.stringify({ runId, case: name, status: "passed" })}\n`);
    }
  });
  teach.dispose();
  await Effect.runPromise(workflows.close());
  database.close();
  await writeReport("passed");
  server.close();
  app.exit(0);
}

async function filesUnder(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true, recursive: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
}

async function writeReport(status: "passed" | "failed"): Promise<void> {
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(
    reportPath,
    `${JSON.stringify({ status, passed: status === "passed", runId, sourceSha: argument("source-sha"), cases }, null, 2)}\n`,
  );
}

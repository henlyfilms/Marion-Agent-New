import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { readDevInstanceRecords } from "../dev-automation/instance-registry";
import {
  booleanAt,
  expect,
  numberAt,
  OUT,
  REPOSITORY,
  type Room,
  type RoomContext,
  recordAt,
  recordsAt,
  requireChecks,
  requireReport,
  requireTests,
  type ScriptRun,
  stringAt,
} from "./harness";

const DEV_APP_WAIT_MS = 180_000;
const SETTINGS_LABEL = "test-room";
const FRAME_FAULTS = [
  "flashFrames",
  "doubleFrames",
  "noneFrames",
  "dimFrames",
  "emptyFrames",
  "viewTransitionFrames",
  "lateContentFrames",
  "gliderJumps",
] as const;

const TEACH_CASES = [
  "fields-become-parameters",
  "secret-fields-marked",
  "replay-zero-provider-calls",
  "wrong-target-goes-to-agent",
  "live-approval-before-press",
  "resume-after-approval",
  "linux-records-and-replays",
  "mac-enter-after-approval-goes-to-recorded-app",
  "canary-not-stored",
] as const;

const USAGE_GATE_TESTS = "src/backend/agent/usage-limit-gate.test.ts";
const USAGE_PRICING_TESTS = "src/backend/agent/usage-pricing.test.ts";
const MARION_CODE_SERVICE_TESTS = "src/main/marion-code/marion-code-service.test.ts";

const standard = (name: string) => (room: RoomContext) =>
  room.script(name, { report: `.marion-build/${name}/report.json` });
const providerVisibility = standard("provider-visibility-e2e");
const usageSpend = standard("usage-spend-e2e");
const usageSpendAccounts = standard("usage-spend-accounts-e2e");
const usagePanels = standard("usage-panels-e2e");
const ollamaOrchestration = standard("ollama-orchestration-e2e");
const builderOllamaMemory = standard("builder-ollama-memory-e2e");
const builderThreads = standard("builder-marion-code-thread-e2e");
const mission = standard("mission-e2e");
const sleepWake = standard("sleep-wake-e2e");
const teachTask = standard("teach-task-e2e");
const semanticMemory = standard("semantic-memory-e2e");
const messagingGateways = standard("messaging-gateways-e2e");
const workflowChannelOutput = standard("workflow-channel-output-e2e");
const phoneMarionCode = standard("phone-marion-code-e2e");
const backgroundMode = standard("background-mode-e2e");

function ownDevApp() {
  return readDevInstanceRecords().find(
    (record) => record.service === "app" && resolve(record.projectRoot) === REPOSITORY,
  );
}

async function appAnswers(): Promise<boolean> {
  const app = ownDevApp();
  if (!app) return false;
  try {
    const answer = await fetch(`http://127.0.0.1:${app.remoteDebuggingPort}/json/list`);
    const targets = await answer.json();
    return (
      Array.isArray(targets) &&
      targets.filter(isDynamicRecord).some((target) => target.url === `http://localhost:${app.rendererPort}/`)
    );
  } catch {
    return false;
  }
}

async function withDevApp<Result>(use: () => Promise<Result>, room: RoomContext): Promise<Result> {
  expect(ownDevApp() === undefined, "Stop the development app of this folder first with `bun run dev:stop`.");
  mkdirSync(join(OUT, "logs"), { recursive: true });
  const log = openSync(join(OUT, "logs", "dev-app.log"), "w", 0o600);
  const child = spawn(process.execPath, ["run", "dev"], { cwd: REPOSITORY, stdio: ["ignore", log, log] });
  closeSync(log);
  try {
    const deadline = Date.now() + DEV_APP_WAIT_MS;
    while (!(await appAnswers())) {
      expect(child.exitCode === null, "The development app stopped during its start. Read logs/dev-app.log.");
      expect(Date.now() < deadline, "The development app did not start in time. Read logs/dev-app.log.");
      await new Promise((done) => setTimeout(done, 500));
    }
    return await use();
  } finally {
    await room.command("dev-stop", process.execPath, ["run", "dev:stop"]);
  }
}

const settingsTabs = (room: RoomContext): Promise<ScriptRun> =>
  withDevApp(
    () =>
      room.script("settings-tab-switch-e2e", {
        report: `.marion-build/settings-tabs/report-${SETTINGS_LABEL}.json`,
        args: ["--allow-mutations", `--label=${SETTINGS_LABEL}`],
      }),
    room,
  );

async function proveSettings(room: RoomContext): Promise<string> {
  const report = requireReport(await settingsTabs(room));
  const totals = recordAt(report, "totals");
  for (const fault of FRAME_FAULTS)
    expect(numberAt(totals, fault) === 0, `Settings tab switches have ${numberAt(totals, fault)} ${fault}.`);
  const modes = recordsAt(report, "reports");
  expect(modes.length === 4, `Expected 4 runs (two modes, with and without reduced motion), found ${modes.length}.`);
  for (const glide of recordsAt(report, "firstSwitchGlides"))
    if (booleanAt(glide, "reducedMotion") === false)
      expect((numberAt(glide, "gliderFrames") ?? 0) > 0, `The first click in ${stringAt(glide, "mode")} has no glide.`);
  let switches = 0;
  for (const mode of modes) {
    const name = stringAt(mode, "mode");
    expect(
      Array.isArray(mode.repress) && mode.repress.length === 0,
      `A press on the open tab started a change in ${name} mode.`,
    );
    switches += recordsAt(mode, "switches").length + recordsAt(mode, "serverSwitches").length + 1;
    if (name === "simple")
      expect(booleanAt(mode, "simpleDialog", "escapeClosed") === true, "Escape did not close Simple Settings.");
  }
  return `${switches} tab switches in 2 modes: 0 frame faults of ${FRAME_FAULTS.length} kinds, first click glides, Escape closes Simple Settings`;
}

export const room6: Room = {
  number: 6,
  title: "Marion Agent 3.0: Settings, usage, local models, overnight work and new functions",
  requirements: [
    {
      id: "6.1",
      text: "Settings tab switches have no flash, no missing glide, no blank frame and no extra change, and Escape closes Simple Settings",
      prove: proveSettings,
    },
    {
      id: "6.2",
      text: "OpenCode or Ollama off leaves Usage, Plan Limits, Stats and the embedded Marion Code Usage, filter and consent",
      prove: async (room) =>
        requireChecks(
          await providerVisibility(room),
          [
            /^OpenCode off leaves every surface and Marion Code at once$/u,
            /^OpenCode hidden as well stays hidden and off$/u,
            /^Ollama off and hidden leaves every surface and Marion Code$/u,
            /^Marion Code keeps the switches after its restart$/u,
            /^Marion Agent keeps off and hidden after its restart$/u,
            /^Plan limits, Stats and Usage hide the providers of each backend stage$/u,
          ],
          "steps",
        ),
    },
    {
      id: "6.3",
      text: "The Usage panels separate API spend from subscription value, price OpenRouter, DeepSeek and custom models, and never go blank",
      prove: async (room) => {
        const report = requireReport(await usageSpend(room));
        requireReport(await usageSpendAccounts(room));
        const cases = recordsAt(report, "cases");
        for (const name of ["subscription", "api-key", "openrouter", "free", "custom-endpoint", "native-ollama"])
          expect(
            cases.some((entry) => entry.name === name && entry.passed === true),
            `usage-spend-e2e has no passed case "${name}".`,
          );
        const panels = requireChecks(await usagePanels(room), [
          /^both panels show the same API spend, subscription value and token figures/u,
          /^free and unknown use are visible and never counted as spend; unpriced use has a share$/u,
          /^a profile with no use shows the empty state with \$0\.00$/u,
          /^no No cost estimate box in either panel$/u,
        ]);
        const pricing = requireTests(await room.vitest([USAGE_PRICING_TESTS]), USAGE_PRICING_TESTS, [
          /shared catalog pricing.*deepseek/iu,
          /puts the owner's price ahead of the catalog and the curated list/u,
          /keeps a model with no known price unpriced, never zero/u,
        ]);
        return `${cases.length} billing cases passed; ${panels}; ${pricing}`;
      },
    },
    {
      id: "6.4",
      text: "A loaded local model never blocks cloud turns, idle models are unloaded, and an Ollama Builder runs with OpenCode off",
      prove: async (room) => {
        const guard = requireChecks(await ollamaOrchestration(room), [
          /^a running Ollama is found with no saved endpoint$/u,
          /^a cloud turn runs while a local model is loaded above the ceiling$/u,
          /^the idle model is unloaded once$/u,
          /^the local turn starts after the unload$/u,
          /^no model is unloaded while Marion streams$/u,
        ]);
        const memory = requireChecks(await builderOllamaMemory(room), [
          /^\(a\) the idle model is unloaded$/u,
          /^\(a\) the run completes$/u,
          /^\(f\) a cloud Builder in the same folder starts while an Ollama Builder waits$/u,
        ]);
        const builder = requireChecks(
          await builderThreads(room),
          [/^An Ollama Builder edits a file and runs a command in a worktree with no OpenCode$/u],
          "steps",
        );
        return `${guard}; ${memory}; ${builder}`;
      },
    },
    {
      id: "6.5",
      text: "A mission survives provider failures and sleep, the usage limit gate leaves its recheck loop, and a crashed Marion Code server starts again",
      prove: async (room) => {
        const missions = requireChecks(await mission(room), [
          /^A mission survives 3 network failures and a restart in the middle of a turn, and then finishes$/u,
          /^After 3 turns without progress the mission asks for a reason and blocks with it$/u,
        ]);
        const sleep = requireChecks(await sleepWake(room), [
          /^After a 6 hour sleep the mission, the usage limit and each routine start one time at the wake$/u,
        ]);
        const gate = requireTests(await room.vitest([USAGE_GATE_TESTS]), USAGE_GATE_TESTS, [
          /lets one waiting bot try the provider after three reads without a verified reset/u,
          /releases a limit after three reads without a verified reset when no work waits for it/u,
        ]);
        const server = requireTests(await room.vitest([MARION_CODE_SERVICE_TESTS]), MARION_CODE_SERVICE_TESTS, [
          /starts a crashed server again after a short wait and gives waiting callers the new server/u,
        ]);
        const run = requireChecks(
          await builderThreads(room),
          [/^A Builder run continues in its thread after the server is killed$/u],
          "steps",
        );
        return `${missions}; ${sleep}; ${gate}; ${server}; ${run}`;
      },
    },
    {
      id: "6.6",
      text: "A taught task keeps inputs and repeats its steps, search finds meaning and other chats, a workflow posts to outside chats, and Marion Code loads on the iPhone, also with no window",
      prove: async (room) => {
        const teach = requireReport(await teachTask(room));
        const cases = Array.isArray(teach.cases) ? teach.cases : [];
        for (const name of TEACH_CASES) expect(cases.includes(name), `teach-task-e2e has no passed case "${name}".`);
        const search = requireChecks(await semanticMemory(room), [
          /^meaning search finds an own chat message that the word search cannot find$/u,
          /^channel search is off at first, and then finds only channels the agent is a member of$/u,
          /^other agents' direct chats show only when the owner turns that on, never private chats$/u,
          /^without Ollama, or with a slow Ollama, search falls back to words at once and without an error$/u,
        ]);
        const gateways = requireChecks(await messagingGateways(room), [
          /^workflow posts go to each running gateway, and an off gateway says so$/u,
          /^Telegram: an unknown sender gets no answer, starts no turn, and shows as blocked$/u,
          /^"yes, approve" from an outside chat approves nothing, also with Full access$/u,
          /^tokens and the mail password stay out of the database, logs, views and files$/u,
        ]);
        requireReport(await workflowChannelOutput(room));
        const phone = requireChecks(await phoneMarionCode(room), [
          /^phone opens Marion Code and sees Builder threads$/u,
          /^unpaired phone: HTTP is refused$/u,
          /^phone reads a project file and nothing outside the project$/u,
          /^phone approves a command$/u,
          /^no Marion Code token, cookie or port in any byte the phone got$/u,
          /^Marion Code works on the phone with no main window$/u,
        ]);
        const background = requireChecks(await backgroundMode(room), [
          /^A due routine runs with no window$/u,
          /^A mission takes a step with no window$/u,
          /^The webhook event starts a run with no window$/u,
          /^Closing the window goes back to the background and hides the Dock icon$/u,
          /^The focus watcher found no fault$/u,
        ]);
        return `teach-task-e2e: ${cases.length} cases passed; ${search}; ${gateways}; workflow channel output passed; ${phone}; ${background}`;
      },
    },
  ],
};

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_ROLE_MODES, type AgentRoleMode } from "@marion/contracts/ipc";
import { translateFor } from "@marion/i18n";
import { Effect } from "effect";
import type { MarionCodeClient } from "../../src/main/marion-code/marion-code-client";
import { runBuilder } from "../builder-thread-fakes/harness";
import {
  expect,
  ProofFailed,
  type Room,
  type RoomContext,
  recordsAt,
  requireChecks,
  requireReport,
  requireTests,
} from "./harness";

const t = translateFor("en");

const roleMode = (room: RoomContext) =>
  room.script("agent-role-mode-e2e", { report: ".marion-build/agent-role-mode-e2e/report.json" });
const roleGuard = (room: RoomContext) =>
  room.script("role-guard-e2e", { report: ".marion-build/role-guard-e2e/report.json" });
const builderThread = (room: RoomContext) =>
  room.script("builder-marion-code-thread-e2e", {
    report: ".marion-build/builder-marion-code-thread-e2e/report.json",
  });
const builderBotThread = (room: RoomContext) =>
  room.script("builder-bot-thread-e2e", { report: ".marion-build/builder-bot-thread-e2e/report.json" });

const HOST_FRAME_TESTS = "src/renderer/src/features/marion-code/marion-code-frame.test.ts";
const MARION_CODE_BRIDGE_TESTS = "marion-code/apps/web/src/lib/marionAgentHostBridge.test.ts";

const ROLE_LABEL: Record<AgentRoleMode, string> = {
  builder: t("agent.role.builder"),
  reporter: t("agent.role.reporter"),
  builder_reporter: t("agent.role.builderReporter"),
};

const GLYPHS: Record<AgentRoleMode, number> = { builder: 1, reporter: 1, builder_reporter: 2 };

interface ThreadFacts {
  readonly runtimeMode: string | null;
  readonly worktreePath: string | null;
  readonly branch: string | null;
}

function threadFacts(client: MarionCodeClient, threadId: string): Promise<ThreadFacts> {
  return new Promise((resolveFacts, reject) => {
    const timer = setTimeout(() => {
      subscription.close();
      reject(new Error(`No snapshot of thread ${threadId}.`));
    }, 20_000);
    const subscription = client.subscribeThread(threadId, {
      item: (item) => {
        if (item.kind !== "snapshot") return;
        clearTimeout(timer);
        subscription.close();
        resolveFacts({
          runtimeMode: item.snapshot.thread.runtimeMode ?? null,
          worktreePath: item.snapshot.thread.worktreePath ?? null,
          branch: item.snapshot.thread.branch ?? null,
        });
      },
    });
  });
}

function git(folder: string, ...args: string[]): string {
  return execFileSync(
    "/usr/bin/git",
    ["-C", folder, "-c", "user.name=Test Room", "-c", "user.email=test-room@example.com", ...args],
    { encoding: "utf8" },
  ).trim();
}

async function writableThreads(room: RoomContext): Promise<string> {
  const builders = await room.builders();
  const relay = builders.relay({ fullAccess: () => true });
  await Effect.runPromise(relay.load());
  const proofs: string[] = [];
  const claudeFolder = builders.repository("room-1-claude");
  const claude = await runBuilder(
    relay,
    builders.run(claudeFolder, { provider: "claude", model: "claude-opus-5-5", prompt: "FAKE:ACTIVITY fix the tests" }),
  );
  expect(claude.report.status === "completed", `The Claude run ended ${claude.report.status}: ${claude.report.error}`);
  const claudeThread = claude.report.usage?.marionCodeThreadId ?? "";
  expect(claudeThread !== "", "The Claude run names no Marion Code thread.");
  expect(
    await Effect.runPromise(builders.client.threadExists(claudeThread)),
    "The Claude thread is not in Marion Code.",
  );
  const claudeFacts = await threadFacts(builders.client, claudeThread);
  expect(claudeFacts.runtimeMode === "full-access", `The Claude thread runs in ${claudeFacts.runtimeMode} mode.`);
  const written = join(claudeFolder, "notes.md");
  expect(
    existsSync(written) && readFileSync(written, "utf8") === "fixed\n",
    "The Claude thread did not write the repo.",
  );
  expect(git(claudeFolder, "status", "--porcelain").includes("notes.md"), "git does not see the Claude change.");
  proofs.push(`Claude thread ${claudeThread} (${claudeFacts.runtimeMode}) wrote notes.md`);

  const agyFolder = builders.repository("room-1-antigravity");
  const agy = await runBuilder(
    relay,
    builders.run(agyFolder, { provider: "antigravity", model: "gemini-4-neon", prompt: "Check the project" }),
  );
  expect(agy.report.status === "completed", `The Antigravity run ended ${agy.report.status}: ${agy.report.error}`);
  const agyThread = agy.report.usage?.marionCodeThreadId ?? "";
  expect(agyThread !== "", "The Antigravity run names no Marion Code thread.");
  const agyFacts = await threadFacts(builders.client, agyThread);
  expect(agyFacts.runtimeMode === "full-access", `The Antigravity thread runs in ${agyFacts.runtimeMode} mode.`);
  expect(!builders.geminiSpawned(), "A process named gemini was spawned.");
  proofs.push(`Antigravity thread ${agyThread} (${agyFacts.runtimeMode}); no gemini process`);
  return proofs.join("; ");
}

async function worktreeDiffMerge(room: RoomContext): Promise<string> {
  const builders = await room.builders();
  const relay = builders.relay({ fullAccess: () => true });
  await Effect.runPromise(relay.load());
  const folder = builders.repository("room-1-worktree");
  const base = git(folder, "rev-parse", "HEAD");
  const { report } = await runBuilder(
    relay,
    builders.run(folder, {
      provider: "claude",
      model: "claude-opus-5-5",
      worktree: true,
      prompt: "FAKE:ACTIVITY fix it in a copy",
    }),
  );
  expect(report.status === "completed", `The worktree run ended ${report.status}: ${report.error}`);
  const threadId = report.usage?.marionCodeThreadId ?? "";
  expect(threadId !== "", "The worktree run names no thread.");
  const facts = await threadFacts(builders.client, threadId);
  const worktree = facts.worktreePath;
  const branch = facts.branch;
  expect(worktree !== null && worktree !== folder, `The thread worktree is ${worktree}.`);
  expect(branch !== null && branch !== "main", `The thread branch is ${branch}.`);
  expect(!existsSync(join(folder, "notes.md")), "The worktree run changed the main folder.");
  expect(existsSync(join(worktree, "notes.md")), "The worktree has no change.");
  const listed = git(folder, "worktree", "list", "--porcelain");
  expect(listed.includes(worktree), "git does not list the thread worktree.");
  expect(git(worktree, "rev-parse", "--abbrev-ref", "HEAD") === branch, "The worktree is not on the thread branch.");
  git(worktree, "add", "notes.md");
  git(worktree, "commit", "-q", "-m", "Builder change");
  const diff = git(folder, "diff", "--name-only", `main...${branch}`);
  expect(diff === "notes.md", `The branch diff is "${diff}".`);
  git(folder, "merge", "-q", "--no-ff", "-m", "Merge the Builder branch", branch);
  expect(readFileSync(join(folder, "notes.md"), "utf8") === "fixed\n", "The merge did not bring the change.");
  expect(git(folder, "rev-parse", "HEAD^1") === base, "The merge is not on top of the start commit.");
  return `thread ${threadId} worked in ${worktree} on ${branch}; diff main...${branch} = notes.md; merge into main brought it`;
}

interface ClickedThread {
  readonly cardThread: string;
  readonly frameThread: string;
  readonly frameUrl: string;
}

async function openInMarionCodeClick(room: RoomContext): Promise<ClickedThread> {
  const app = await room.app();
  const page = app.desktop;
  const holder = await room.temporaryFolder("open-thread");
  const repository = join(holder, "repository");
  mkdirSync(join(repository, "src"), { recursive: true });
  writeFileSync(join(repository, "src", "app.txt"), "a\n");
  git(repository, "init", "-q", "-b", "main");
  git(repository, "add", ".");
  git(repository, "commit", "-q", "-m", "Start");
  const folder = realpathSync(repository);
  const name = "Room open thread";
  const input = {
    name,
    description: "Test Room Open in Marion Code check.",
    avatarSeed: "room-open-thread",
    avatarHue: null,
    initialMessage: "Hello.",
    roleMode: "builder",
  };
  const agentId = await page.evaluate(
    `window.marion.agent.createAgent(${JSON.stringify(input)}).then((agent) => agent.id)`,
  );
  expect(typeof agentId === "string", "The app did not create the Builder agent.");
  const row = page.getByRole("button", { name: new RegExp(`^${name}[.,]`, "u") }).first();
  await row.waitFor({ timeout: 30_000 });
  await row.click();
  const target = join(folder, "src", "app.txt");
  await page.evaluate(
    `window.marion.agent.sendMessage(${JSON.stringify({ agentId, text: `Fix the app EDIT:${target}` })}).then(() => true)`,
  );
  const deadline = Date.now() + 60_000;
  let cardThread: string | null = null;
  while (cardThread === null) {
    expect(Date.now() < deadline, "The Builder run made no work card with a Marion Code thread.");
    const thread = await page.evaluate(
      `window.marion.agent.readConversation(${JSON.stringify(agentId)}).then((conversation) => conversation.messages.flatMap((message) => message.workRun && message.workRun.folder === ${JSON.stringify(folder)} && message.workRun.status !== "running" ? [message.workRun.marionCodeThreadId ?? ""] : [])[0] ?? null)`,
    );
    if (typeof thread === "string" && thread !== "") cardThread = thread;
    else await page.waitForTimeout(250);
  }
  expect(readFileSync(target, "utf8").includes("Test Room bot"), "The fake Codex did not edit the repository.");
  const button = page.getByRole("button", { name: t("chat.workCard.openInMarionCodeLabel") }).last();
  await button.waitFor({ timeout: 30_000 });
  await button.click();
  const frameDeadline = Date.now() + 60_000;
  for (;;) {
    const segmentsOf = (url: string) =>
      (URL.canParse(url) ? new URL(url).pathname : "")
        .split("/")
        .filter((segment) => segment !== "")
        .map((segment) => decodeURIComponent(segment));
    const frame = page.frames().find((candidate) => segmentsOf(candidate.url()).includes(cardThread ?? ""));
    if (frame) {
      const segments = segmentsOf(frame.url());
      const frameThread = segments.at(-1) ?? "";
      const frameUrl = `${new URL(frame.url()).origin}/${segments.join("/")}`;
      await page
        .getByRole("button", { name: t("app.rail.switchToMarionAgent") })
        .or(page.getByRole("button", { name: t("app.rail.agents"), exact: true }))
        .first()
        .click();
      await page
        .getByRole("button", { name: new RegExp(`^${name}[.,]`, "u") })
        .first()
        .click();
      const composer = page.getByRole("textbox", { name: `Message ${name}` });
      const focusDeadline = Date.now() + 30_000;
      for (;;) {
        await composer.click();
        await page.waitForTimeout(1_000);
        if ((await page.evaluate(() => document.activeElement?.tagName)) !== "IFRAME") break;
        expect(
          Date.now() < focusDeadline,
          "The Marion Code frame keeps the keyboard focus after the chat is open again.",
        );
      }
      return { cardThread, frameThread, frameUrl };
    }
    if (Date.now() > frameDeadline) {
      const seen = page
        .frames()
        .map((candidate) => candidate.url())
        .join(", ");
      throw new ProofFailed(`No Marion Code frame shows the thread ${cardThread}. Frames: ${seen}`);
    }
    await page.waitForTimeout(250);
  }
}

async function roleIcons(room: RoomContext): Promise<string> {
  const app = await room.app();
  const page = app.desktop;
  const created: Record<string, string> = {};
  for (const mode of AGENT_ROLE_MODES) {
    const name = `Room ${mode.replace("_", " ")}`;
    const input = {
      name,
      description: "Test Room role icon check.",
      avatarSeed: `room-${mode.replace("_", "-")}`,
      avatarHue: null,
      initialMessage: "Hello.",
      roleMode: mode,
    };
    const id = await page.evaluate(
      `window.marion.agent.createAgent(${JSON.stringify(input)}).then((agent) => agent.id)`,
    );
    expect(typeof id === "string", `The app did not create the ${mode} agent.`);
    created[mode] = id;
  }
  const shown: string[] = [];
  const read = async (mode: AgentRoleMode, name: string) => {
    const row = page.getByRole("button", { name: new RegExp(`^${name}[.,]`, "u") }).first();
    await row.waitFor({ timeout: 30_000 });
    const label = (await row.getAttribute("aria-label")) ?? "";
    const mark = row.locator(`[title="${ROLE_LABEL[mode]}"]`);
    await mark.waitFor({ state: "attached", timeout: 15_000 });
    const glyphs = await mark.locator("svg").count();
    return { label, glyphs };
  };
  for (const mode of AGENT_ROLE_MODES) {
    const name = `Room ${mode.replace("_", " ")}`;
    const seen = await read(mode, name);
    expect(seen.label.includes(`. ${ROLE_LABEL[mode]}`), `The ${name} row reads "${seen.label}".`);
    expect(seen.glyphs === GLYPHS[mode], `The ${name} row shows ${seen.glyphs} role icons, not ${GLYPHS[mode]}.`);
    shown.push(`${mode}: "${ROLE_LABEL[mode]}" with ${seen.glyphs} icon${seen.glyphs === 1 ? "" : "s"}`);
  }
  const switched = created.builder ?? "";
  await page.evaluate(
    `window.marion.agent.updateAgent(${JSON.stringify({ agentId: switched, roleMode: "reporter" })}).then(() => true)`,
  );
  const after = await read("reporter", "Room builder");
  expect(after.label.includes(`. ${ROLE_LABEL.reporter}`), `After the switch the row reads "${after.label}".`);
  shown.push("a switch from Builder to Reporter updates the row at once");
  return `real window: ${shown.join("; ")}`;
}

export const room1: Room = {
  number: 1,
  title: "Unified Marion Code and the three roles",
  requirements: [
    {
      id: "1.1",
      text: "Builder, Reporter and Builder+Reporter agents are created, saved and kept across a restart",
      prove: async (room) =>
        requireChecks(await roleMode(room), [
          /^A new agent is Builder and Reporter$/u,
          /^A role change is saved, an unknown role is refused, and a copy keeps the role$/u,
          /^Each role survives a restart, and the owner's choice wins over the name rule$/u,
          /^IPC accepts only the three roles$/u,
          /^The prompt gives each role its own rule and the correct Builder location$/u,
        ]),
    },
    {
      id: "1.2",
      text: "The role icons show in the real app window and follow a role change",
      prove: roleIcons,
    },
    {
      id: "1.3",
      text: "A Builder edits a git repo directly, with no reporterBuildGuard, for every provider",
      prove: async (room) =>
        requireChecks(await roleGuard(room), [
          /^(claude|codex|antigravity|opencode), Full access (on|off): a (builder|builder_reporter) changes the file in the project repository$/u,
          /^(claude|codex|antigravity|opencode), Full access (on|off): a Reporter cannot change a file in a project repository$/u,
          /^(claude|codex|antigravity|opencode): a role change applies at the next turn, in both directions$/u,
        ]),
    },
    {
      id: "1.4",
      text: "A Reporter hands off to a Builder in a real writable Marion Code thread for Claude and Antigravity, with no gemini spawn",
      prove: async (room) => {
        const guard = requireChecks(await roleGuard(room), [
          /^(claude|codex|antigravity|opencode), Full access (on|off): the Reporter gets the reason with the Builder hand-off$/u,
        ]);
        const threads = requireChecks(
          await builderThread(room),
          [
            /^An Antigravity run asked as gemini creates a thread$/u,
            /^A Claude run creates a thread$/u,
            /^No process named gemini was spawned$/u,
          ],
          "steps",
        );
        const bot = requireReport(await builderBotThread(room));
        expect(bot.reporterCards === 0, "A Reporter bot made its own Builder card.");
        return `${guard}; ${threads}; ${await writableThreads(room)}`;
      },
    },
    {
      id: "1.5",
      text: "Open in Marion Code opens the exact threadId",
      prove: async (room) => {
        const host = requireTests(await room.vitest([HOST_FRAME_TESTS]), HOST_FRAME_TESTS, [
          /opens the exact thread when the request has a thread/u,
          /carries the folder and the thread when the request has a thread/u,
        ]);
        const web = requireTests(await room.vitest([MARION_CODE_BRIDGE_TESTS]), MARION_CODE_BRIDGE_TESTS, [
          /accepts a deep link to one thread/u,
          /reads a thread deep link from the embed URL/u,
        ]);
        const clicked = await openInMarionCodeClick(room);
        expect(
          clicked.frameThread === clicked.cardThread,
          `The card names ${clicked.cardThread} but the Marion Code frame shows ${clicked.frameThread}.`,
        );
        const bot = requireReport(await builderBotThread(room));
        const cases = recordsAt(bot, "cases");
        for (const record of cases) {
          expect(
            record.threadInServer === true && typeof record.threadId === "string",
            `The ${String(record.provider)} card does not name a thread that Marion Code has.`,
          );
        }
        return `real click in the app: the Builder card names ${clicked.cardThread} and the Marion Code frame shows ${clicked.frameUrl}; ${host}; ${web}; builder-bot-thread-e2e: ${cases.length} provider cards name a thread that exists in Marion Code`;
      },
    },
    {
      id: "1.6",
      text: "Steering and resuming from Marion Code reach the Builder run",
      prove: async (room) => {
        const steps = requireChecks(
          await builderThread(room),
          [
            /^A follow-up resumes the same thread$/u,
            /^A steer from a second Marion Code client reaches the host run$/u,
            /^A request for the owner shows on the card and an answer from Marion Code continues the run$/u,
            /^A run that the owner starts in Marion Code reaches the parent once$/u,
          ],
          "steps",
        );
        const bot = requireReport(await builderBotThread(room));
        const cases = recordsAt(bot, "cases");
        expect(cases.length >= 3, "builder-bot-thread-e2e has fewer than three provider cases.");
        for (const record of cases) {
          expect(
            typeof record.ownerReply === "string" && record.afterOwnerTranscript === true,
            `The ${String(record.provider)} owner follow-up from Marion Code did not get its reply.`,
          );
        }
        return `${steps}; owner follow-ups from Marion Code answered for ${cases.map((record) => String(record.provider)).join(", ")}`;
      },
    },
    {
      id: "1.7",
      text: "An isolated worktree run gives a branch diff that merges back end to end",
      prove: async (room) => {
        const steps = requireChecks(
          await builderThread(room),
          [
            /^A worktree run works in its own copy$/u,
            /^Parallel worktree runs get their own threads and a follow-up continues the newest finished$/u,
          ],
          "steps",
        );
        return `${steps}; ${await worktreeDiffMerge(room)}`;
      },
    },
  ],
};

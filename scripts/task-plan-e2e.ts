import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { translateFor } from "@marion/i18n";
import { chromium, type Page } from "playwright-core";

const OUT = resolve(import.meta.dirname, "../.marion-build/task-plan-e2e");
const t = translateFor("en");
const storybook = process.argv.find((arg) => arg.startsWith("--storybook="))?.slice("--storybook=".length);
assert.ok(storybook, "Pass --storybook=<url> with the URL that `bun run storybook` reports.");

interface Report {
  waitingForReplies?: {
    planSteps: number;
    waitingRows: number;
    agentReplyInQueue: boolean;
    waitingAboveQueue: boolean;
  };
  planUpdates?: { grewTo: number; finished: boolean };
  workerPill?: { count: number; rows: number };
  planInProgress?: { done: number; total: number };
  awaitingStates?: string[];
  stacks?: Record<string, ComposerStack>;
  passed: boolean;
}

const UI_WAIT_MS = 15_000;
const report: Report = { passed: false };

async function openStory(page: Page, id: string) {
  await page.goto(`${storybook}/iframe.html?id=${id}&viewMode=story`);
  await page.locator("#storybook-root").waitFor();
}

interface StackSeam {
  pair: string;
  overlap: number;
  lowerPaintsOver: boolean;
  upperTopVisible: boolean;
}

interface CardSeam {
  pair: string;
  overlap: number;
}

interface ComposerStack {
  seams: StackSeam[];
  cards: CardSeam[];
  cardsFillStack: boolean;
}

async function composerStack(page: Page): Promise<ComposerStack> {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((animation) => animation.playState !== "running" || animation.effect?.getTiming().iterations === Infinity),
  );
  return page.evaluate(() => {
    const wrap = document.querySelector(".composer-wrap");
    if (!wrap) return { seams: [], cards: [], cardsFillStack: false };
    const visible = (node: Element) => node.getBoundingClientRect().height > 0;
    const label = (node: Element) => [...node.classList].find((name) => !name.startsWith("task-list")) ?? node.tagName;
    const panels = [...wrap.children].filter(visible);
    const stack = wrap.querySelector(":scope > .composer-stack");
    const cards = stack
      ? [...stack.querySelectorAll(":scope > *, :scope > .agent-queue-slot > .agent-queue-slot-inner > *")].filter(
          (node) => !node.classList.contains("agent-queue-slot") && visible(node),
        )
      : [];
    const frame = stack?.getBoundingClientRect();
    const border = stack ? Number.parseFloat(getComputedStyle(stack).borderLeftWidth) : 0;
    const cardsFillStack =
      frame !== undefined &&
      cards.every((card) => {
        const box = card.getBoundingClientRect();
        return (
          Math.round(box.left) === Math.round(frame.left + border) &&
          Math.round(box.right) === Math.round(frame.right - border)
        );
      });
    const cardSeams = cards.slice(1).flatMap((lower, index) => {
      const upper = cards[index];
      if (!upper) return [];
      return [
        {
          pair: `${label(upper)} > ${label(lower)}`,
          overlap: Math.round(upper.getBoundingClientRect().bottom - lower.getBoundingClientRect().top),
        },
      ];
    });
    const seams = panels.slice(1).flatMap((lower, index) => {
      const upper = panels[index];
      if (!upper) return [];
      const top = upper.getBoundingClientRect();
      const bottom = lower.getBoundingClientRect();
      const overlap = Math.round(top.bottom - bottom.top);
      const seam = document.elementFromPoint(bottom.left + 60, (top.bottom + bottom.top) / 2);
      const head = document.elementFromPoint(top.left + 40, top.top + 8);
      return [
        {
          pair: `${label(upper)} > ${label(lower)}`,
          overlap,
          lowerPaintsOver: overlap <= 0 || Boolean(seam && lower.contains(seam)),
          upperTopVisible: Boolean(head && upper.contains(head)),
        },
      ];
    });
    return { seams, cards: cardSeams, cardsFillStack };
  });
}

function header(page: Page, title: string) {
  return page.getByRole("button", { name: new RegExp(`^${title}`) });
}

function planCard(page: Page, done: number, count: number) {
  return page.getByRole("region", { name: t("chat.liveWork.planLabel", { done, count }), exact: true });
}

async function stepStates(card: ReturnType<typeof planCard>): Promise<[string, string][]> {
  const labels: Record<string, string> = {
    [t("chat.taskList.state.done")]: "done",
    [t("chat.taskList.state.active")]: "active",
    [t("chat.taskList.state.pending")]: "pending",
  };
  return card
    .getByRole("listitem")
    .evaluateAll(
      (items, map) =>
        items.map((item): [string, string] => [
          map[item.querySelector("[role=img]")?.getAttribute("aria-label") ?? ""] ?? "unknown",
          item.querySelector(".live-plan-step-text")?.textContent?.trim() ?? "",
        ]),
      labels,
    );
}

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 860 } });

  await openStory(page, "conversation-conversation--waiting-for-replies");
  const plan = planCard(page, 4, 4);
  await plan.waitFor();
  assert.equal(await page.locator(".live-plan-card").count(), 1, "One plan turn gives one plan card.");
  assert.equal(await page.locator(".live-plan-summary").textContent(), t("chat.taskList.title"));
  assert.equal(
    (await page.locator(".live-activity-ended").textContent())?.trim(),
    t("chat.taskList.summary", { done: 4, total: 4 }),
  );
  assert.deepEqual(await stepStates(plan), [
    ["done", "Read the latest release notes"],
    ["done", "Group the changes by launch milestone"],
    ["done", "Ask Research to check the sources"],
    ["done", "Write the draft plan"],
  ]);
  assert.equal(await plan.getByRole("img", { name: t("chat.taskList.state.active") }).count(), 0);
  assert.equal(
    await page.locator('.live-activity[data-state="live"]').count(),
    0,
    "A plan of an earlier turn is not shown as running.",
  );
  assert.equal(
    await page
      .locator(".live-activity-row")
      .filter({ has: page.locator(".live-dots") })
      .count(),
    0,
  );
  assert.equal(await page.locator(".parallel-work-pill").count(), 0, "No workers run, so there is no pill.");

  const waiting = header(page, t("chat.awaiting.title"));
  await waiting.waitFor();
  assert.match((await waiting.textContent()) ?? "", /1 of 2 replies in/u);
  const waitingBlock = page.locator("section").filter({ has: waiting });
  const research = waitingBlock.getByRole("listitem").filter({ hasText: "Research" });
  assert.match((await research.textContent()) ?? "", new RegExp(t("chat.awaiting.state.replied")));
  assert.match((await research.textContent()) ?? "", /All four sources check out/u);
  assert.doesNotMatch(
    (await research.textContent()) ?? "",
    new RegExp(t("chat.awaiting.readsNext", { name: "Chief" })),
  );
  const sales = waitingBlock.getByRole("listitem").filter({ hasText: "Sales Outbound" });
  assert.match((await sales.textContent()) ?? "", new RegExp(t("chat.awaiting.state.working")));

  const queue = page.getByRole("region", { name: t("queue.label") });
  await queue.waitFor();
  assert.equal(await queue.getByText("All four sources check out", { exact: false }).count(), 0);
  const waitingAboveQueue = await waitingBlock.evaluate(
    (block, queueNode) =>
      Boolean(queueNode && block.compareDocumentPosition(queueNode) & Node.DOCUMENT_POSITION_FOLLOWING),
    await queue.elementHandle(),
  );
  assert.equal(waitingAboveQueue, true, "The waiting block is above the queue.");
  await page.screenshot({ path: resolve(OUT, "conversation-waiting.png") });
  report.waitingForReplies = { planSteps: 4, waitingRows: 2, agentReplyInQueue: false, waitingAboveQueue };

  await openStory(page, "conversation-conversation--plan-in-progress");
  const live = planCard(page, 1, 3);
  await live.waitFor();
  assert.equal(await page.locator(".live-plan-summary").textContent(), t("chat.taskList.title"));
  assert.deepEqual(await stepStates(live), [
    ["done", "Read the migration notes"],
    ["active", "Adding the column for the saved provider"],
    ["pending", "Run the migration tests"],
  ]);
  await page.screenshot({ path: resolve(OUT, "conversation-plan-live.png") });
  report.planInProgress = { done: 1, total: 3 };

  await openStory(page, "conversation-livework--live-plan");
  const liveRow = page.locator(".live-activity-row").first();
  await liveRow.waitFor();
  assert.equal(await liveRow.getAttribute("aria-expanded"), "false", "The activity row starts closed.");
  assert.match((await liveRow.textContent()) ?? "", /pytest/u);
  await liveRow.click();
  assert.equal(await liveRow.getAttribute("aria-expanded"), "true", "The activity row opens.");
  assert.match((await page.locator(".live-activity-command").textContent()) ?? "", /pytest tests\/ -q --maxfail=1/u);
  await liveRow.click();
  assert.equal(await liveRow.getAttribute("aria-expanded"), "false", "The activity row closes again.");

  await openStory(page, "conversation-livework--live-plan-growing");
  const growing = planCard(page, 1, 4);
  await growing.waitFor();
  assert.equal(await growing.getByRole("listitem").count(), 4);
  const grown = planCard(page, 1, 5);
  await grown.waitFor({ timeout: UI_WAIT_MS });
  assert.deepEqual(await stepStates(grown), [
    ["done", "Check uncommitted changes are all mine"],
    ["active", "Run every test layer"],
    ["pending", "Commit v1.6"],
    ["pending", "Install and confirm Sift runs"],
    ["pending", "Write the release notes"],
  ]);
  const finished = planCard(page, 5, 5);
  await finished.waitFor({ timeout: UI_WAIT_MS });
  assert.equal(
    (await stepStates(finished)).every(([state]) => state === "done"),
    true,
    "Every step ends done.",
  );
  const ended = page.locator(".live-activity-ended");
  await ended.waitFor({ timeout: UI_WAIT_MS });
  assert.equal((await ended.textContent())?.trim(), "5 of 5 tasks done");
  assert.equal(
    await page.locator('.live-activity[data-state="live"]').count(),
    0,
    "The live row is gone when the work ends.",
  );
  report.planUpdates = { grewTo: 5, finished: true };

  await openStory(page, "conversation-livework--ended-plan");
  const stopped = planCard(page, 2, 4);
  await stopped.waitFor();
  assert.deepEqual(
    (await stepStates(stopped)).map(([state]) => state),
    ["done", "done", "pending", "pending"],
  );
  assert.equal((await page.locator(".live-activity-ended").textContent())?.trim(), "Stopped \u00b7 2 of 4 tasks done");
  assert.equal(
    await page.locator('.live-activity[data-state="live"]').count(),
    0,
    "A stopped plan is not shown as running.",
  );

  await openStory(page, "conversation-liveworkinchat--plan-with-live-activity");
  const chatPill = page.getByRole("button", { name: t("chat.liveWork.workersRunning", { count: 2 }), exact: true });
  await chatPill.waitFor({ timeout: UI_WAIT_MS });
  assert.equal(await chatPill.getAttribute("aria-expanded"), "false");
  await chatPill.click();
  assert.equal(await chatPill.getAttribute("aria-expanded"), "true");
  const workerList = page.getByRole("list", { name: t("chat.liveWork.workersLabel") });
  const workerRows = await workerList.locator(".parallel-work-row").evaluateAll((rows) =>
    rows.map((row) => ({
      title: row.querySelector(".parallel-work-title")?.textContent ?? "",
      detail: row.querySelector(".parallel-work-detail")?.textContent ?? "",
      label: row.getAttribute("aria-label") ?? "",
    })),
  );
  assert.deepEqual(workerRows, [
    {
      title: "Draft release notes",
      detail: "git log v1.5..HEAD --oneline",
      label: t("chat.liveWork.openWorker", { title: "Draft release notes", kind: t("chat.liveWork.kind.subagent") }),
    },
    {
      title: "Fix the phone reconnect",
      detail: "bun run test:desktop -- src/phone/transport.test.ts",
      label: t("chat.liveWork.openWorker", { title: "Fix the phone reconnect", kind: t("chat.liveWork.kind.builder") }),
    },
  ]);
  await page.keyboard.press("Escape");
  await workerList.waitFor({ state: "detached" });
  report.workerPill = { count: 2, rows: workerRows.length };

  await openStory(page, "conversation-livework--subagents-running");
  const subagentPill = page.getByRole("button", {
    name: t("chat.liveWork.subagentsRunning", { count: 3 }),
    exact: true,
  });
  await subagentPill.waitFor();
  await subagentPill.click();
  const subagentTitles = await page.locator(".parallel-work-title").allTextContents();
  assert.deepEqual(subagentTitles, ["Compare plan limits", "Find competitor prices", "Draft release notes"]);
  assert.equal(await page.locator(".parallel-work-detail").count(), 3);

  await openStory(page, "conversation-liveworkinchat--workers-ended");
  await page.locator(".live-plan-card").waitFor({ timeout: UI_WAIT_MS });
  assert.equal(await page.locator(".parallel-work-pill").count(), 0, "The pill is gone when every worker has ended.");
  assert.equal(await page.locator('.live-activity[data-state="live"]').count(), 0);

  await openStory(page, "conversation-awaiting-replies--waiting");
  const rows = page.getByRole("listitem");
  assert.equal(await rows.count(), 3);
  for (const [name, state] of [
    ["Research", "chat.awaiting.state.replied"],
    ["Sales Outbound", "chat.awaiting.state.working"],
    ["Support", "chat.awaiting.state.asked"],
  ] as const) {
    assert.match((await rows.filter({ hasText: name }).textContent()) ?? "", new RegExp(t(state)));
  }
  const opened = header(page, t("chat.awaiting.title"));
  const block = page.locator(`[aria-controls="${await opened.getAttribute("aria-controls")}"]`);
  await block.click();
  assert.equal(await block.getAttribute("aria-expanded"), "false");
  await page.getByText(t("chat.awaiting.working", { name: "Sales Outbound" })).waitFor();
  await openStory(page, "conversation-awaiting-replies--one-failed");
  assert.match(
    (await page.getByRole("listitem").first().textContent()) ?? "",
    new RegExp(t("chat.awaiting.state.failed")),
  );
  report.awaitingStates = ["replied", "working", "asked", "failed"];

  report.stacks = {};
  for (const id of [
    "conversation-conversation--waiting-for-replies",
    "conversation-conversation--waiting-for-replies-with-usage-limit",
    "conversation-conversation--plan-in-progress",
    "conversation-conversation--provider-sign-in-required",
    "conversation-channel--waiting-subtasks-above-stopped-task",
  ]) {
    await openStory(page, id);
    await page.locator(".composer-wrap .awaiting-replies").waitFor();
    const stack = await composerStack(page);
    const { seams } = stack;
    assert.ok(seams.length > 0, `${id}: no panel above the input.`);
    for (const seam of seams) {
      if (seam.pair.includes("simple-composer-runtime-bar"))
        assert.ok(
          seam.overlap <= 0 && seam.overlap >= -16,
          `${id}: ${seam.pair} must leave a small gap to the runtime bar, got ${seam.overlap}px.`,
        );
      else assert.ok(seam.overlap > 0, `${id}: ${seam.pair} does not go under the next panel.`);
      assert.ok(seam.lowerPaintsOver, `${id}: ${seam.pair} covers the next panel.`);
      assert.ok(seam.upperTopVisible, `${id}: the top of ${seam.pair} is hidden.`);
    }
    for (const card of stack.cards) {
      assert.equal(card.overlap, 1, `${id}: ${card.pair} does not sit flush on the card above.`);
    }
    assert.ok(stack.cardsFillStack, `${id}: a card in the stack does not fill its width.`);
    await page.locator(".composer-wrap").screenshot({ path: resolve(OUT, `stack-${id.split("--")[1]}.png`) });
    report.stacks[id] = stack;
  }

  report.passed = true;
  writeFileSync(resolve(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report)}\n`);
} finally {
  await browser.close();
}

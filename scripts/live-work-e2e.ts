import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { translateFor } from "@marion/i18n";
import { type Browser, chromium, type Page } from "playwright-core";

const OUT = resolve(import.meta.dirname, "../.marion-build/live-work-e2e");
const t = translateFor("en");

function option(name: string): string | undefined {
  return process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
}

const storybook = option("storybook");
assert.ok(storybook, "Pass --storybook=<url> with the URL that `bun run storybook` reports.");
const browserExecutable = option("browser-executable");

const THEMES = [
  { name: "dark", scheme: "dark", tone: null },
  { name: "light", scheme: "light", tone: null },
  { name: "soft", scheme: "light", tone: "soft" },
] as const;

type Theme = (typeof THEMES)[number];

interface Report {
  livePlan?: { steps: number; text: string; elapsedSeconds: number };
  planEnd?: { rowBefore: number; rowAfter: number; cardBefore: number; cardAfter: number };
  reducedMotion?: Record<string, string[]>;
  workers?: { label: string; rows: number; threadButtons: number; closedByEscape: boolean };
  chat?: Record<string, { liveRow: string | null; ring: string | null; pill: string | null; rows: number }>;
  toolOutput?: {
    command: string;
    outputLines: number;
    noOutput: string;
    textOffset: number;
    spinnerDots: number;
    pendingDashes: string;
  };
  builderPlan?: { ring: string | null; steps: number; closedAgain: boolean };
  phoneCard?: Record<string, { titleLines: number; titleClipped: boolean; badgesBelow: boolean }>;
  toolChat?: Record<string, { row: string; timerGap: number; output: boolean }>;
  screenshots: string[];
  passed: boolean;
}

const report: Report = { screenshots: [], passed: false };

async function openStory(page: Page, id: string, theme: Theme = THEMES[0]) {
  await page.goto(`${storybook}/iframe.html?id=${id}&viewMode=story&globals=colorScheme:${theme.scheme}`);
  await page.locator("#storybook-root > *").first().waitFor();
  await page.evaluate((tone) => {
    if (tone) document.documentElement.dataset.marionTone = tone;
    else delete document.documentElement.dataset.marionTone;
  }, theme.tone);
}

async function shot(page: Page, name: string) {
  const path = resolve(OUT, `${name}.png`);
  await page.screenshot({ path });
  report.screenshots.push(path);
}

function seconds(text: string): number {
  const match = /^(?:(\d+)m )?(\d+)s$/u.exec(text.trim());
  assert.ok(match, `The timer must read like "57s" or "1m 04s", not "${text}".`);
  return Number(match[1] ?? 0) * 60 + Number(match[2]);
}

async function runningAnimations(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    document
      .getAnimations()
      .filter((animation) => animation.playState === "running")
      .map((animation) => (animation instanceof CSSAnimation ? animation.animationName : "transition")),
  );
}

async function checkLivePlan(browser: Browser) {
  const page = await browser.newPage({ viewport: { width: 640, height: 520 } });
  await openStory(page, "conversation-livework--live-plan");
  const steps = await page.locator(".live-plan-step").count();
  assert.equal(steps, 4, "The card must show the 4 steps of the plan.");
  const text = (await page.locator(".live-activity-row .live-activity-text").textContent()) ?? "";
  assert.match(text, /^Running helper\/\.venv\/bin\/python/u, "The live row must show the running command.");
  const elapsed = seconds((await page.locator(".live-activity-elapsed [aria-hidden]").textContent()) ?? "");
  assert.ok(elapsed >= 57 && elapsed < 120, "The timer must count from the real start time of the step.");
  await page.locator(".live-activity-row").click();
  assert.ok(await page.locator(".live-activity-detail").isVisible(), "A click on the row must open the full step.");
  assert.equal(await page.locator(".live-activity-line").count(), 4, "The open row must list the steps so far.");
  report.livePlan = { steps, text, elapsedSeconds: elapsed };
  await page.close();
}

async function checkPlanEnd(browser: Browser) {
  const page = await browser.newPage({ viewport: { width: 640, height: 520 } });
  await openStory(page, "conversation-livework--live-plan-growing");
  await page.locator(".live-plan-step").nth(4).waitFor();
  const rowBefore = (await page.locator(".live-activity").boundingBox())?.height ?? 0;
  const cardBefore = (await page.locator(".live-plan-card").boundingBox())?.height ?? 0;
  await page.locator(".live-activity-ended").waitFor();
  const rowAfter = (await page.locator(".live-activity").boundingBox())?.height ?? 0;
  const cardAfter = (await page.locator(".live-plan-card").boundingBox())?.height ?? 0;
  assert.ok(Math.abs(rowAfter - rowBefore) <= 0.5, "The live row must keep its height when the work ends.");
  assert.ok(Math.abs(cardAfter - cardBefore) <= 0.5, "The card must keep its height when the work ends.");
  report.planEnd = { rowBefore, rowAfter, cardBefore, cardAfter };
  await page.close();
}

async function checkReducedMotion(browser: Browser) {
  const context = await browser.newContext({ viewport: { width: 640, height: 520 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  const result: Record<string, string[]> = {};
  for (const id of [
    "conversation-livework--live-plan",
    "conversation-livework--steps-pill",
    "conversation-livework--subagents-running",
    "conversation-livework--tool-output",
    "conversation-livework--builder-plan",
  ]) {
    await openStory(page, id);
    if (id.endsWith("running")) await page.locator(".parallel-work-pill").click();
    await page.waitForTimeout(400);
    result[id] = await runningAnimations(page);
    assert.deepEqual(result[id], [], `Nothing may move in ${id} when the system asks for less motion.`);
  }
  report.reducedMotion = result;
  await context.close();
}

async function checkWorkers(browser: Browser) {
  const page = await browser.newPage({ viewport: { width: 640, height: 520 } });
  await openStory(page, "conversation-livework--builders-and-subagents");
  const label = t("chat.liveWork.workersRunning", { count: 3 });
  assert.equal(
    await page.getByRole("button", { name: label, exact: true }).count(),
    1,
    "The pill must count every worker.",
  );
  await page.locator(".parallel-work-pill").click();
  const rows = await page.locator(".parallel-work-row").count();
  assert.equal(rows, 3, "The open pill must list every worker.");
  const threadButtons = await page.locator(".parallel-work-thread").count();
  assert.equal(threadButtons, 2, "Each Builder must link to its Marion Code thread.");
  await page.locator(".parallel-work-row").first().focus();
  await page.keyboard.press("Escape");
  const closedByEscape = (await page.locator(".parallel-work-list").count()) === 0;
  assert.ok(closedByEscape, "Escape must close the list.");
  report.workers = { label, rows, threadButtons, closedByEscape };
  await page.close();
}

async function checkChat(browser: Browser) {
  const result: NonNullable<Report["chat"]> = {};
  for (const theme of THEMES) {
    for (const size of [
      { name: "desktop", width: 1100, height: 820, phone: false },
      { name: "phone", width: 390, height: 844, phone: true },
    ]) {
      const page = await browser.newPage({ viewport: { width: size.width, height: size.height } });
      await openStory(page, "conversation-liveworkinchat--plan-with-live-activity", theme);
      if (size.phone) await page.evaluate(() => (document.documentElement.dataset.marionPhone = ""));
      await page.locator(".live-plan-card").waitFor({ timeout: 20_000 });
      const facts = await page.evaluate(() => ({
        liveRow: document.querySelector(".live-activity-row .live-activity-text")?.textContent ?? null,
        ring: document.querySelector(".agent-activity-steps")?.getAttribute("aria-label") ?? null,
      }));
      const pillName = t("chat.liveWork.workersRunning", { count: 2 });
      const pill = (await page.getByRole("button", { name: pillName, exact: true }).count()) === 1 ? pillName : null;
      assert.equal(facts.liveRow, "Running helper/.venv/bin/python -m pytest tests/ -q");
      assert.equal(facts.ring, t("chat.liveWork.stepsLabel", { done: 1, count: 4 }));
      assert.equal(pill, pillName, "The pill must count the running subagent and Builder.");
      await shot(page, `chat-${size.name}-${theme.name}`);
      await page.locator(".parallel-work-pill").click();
      const rows = await page.locator(".parallel-work-row").count();
      assert.equal(rows, 2, "The pill must list the running subagent and the running Builder.");
      await shot(page, `chat-${size.name}-${theme.name}-workers`);
      result[`${size.name}-${theme.name}`] = { ...facts, pill, rows };
      await page.close();
    }
  }
  report.chat = result;
}

async function checkToolOutput(browser: Browser) {
  const page = await browser.newPage({ viewport: { width: 640, height: 640 } });
  await openStory(page, "conversation-livework--tool-output");
  const rows = page.locator(".live-activity-row");
  await rows.first().click();
  const command = (await page.locator(".live-activity-command").first().textContent()) ?? "";
  assert.equal(command.trim(), "bun run test:desktop -- src/phone", "The open row must show the full command.");
  const output = (await page.locator(".live-activity-output").first().textContent()) ?? "";
  assert.match(output, /pairs again after the phone sleeps/u, "The open row must show the output of the command.");
  await rows.nth(1).click();
  const noOutput = (await page.locator(".live-activity-no-output").textContent()) ?? "";
  assert.equal(noOutput, t("chat.liveWork.noOutput"), "A command without output must say so.");
  const textOffset = await page.evaluate(() => {
    const step = document.querySelector(".live-plan-step-text")?.getBoundingClientRect().left ?? 0;
    const row = document.querySelector(".live-plan .live-activity-text")?.getBoundingClientRect().left ?? 0;
    return Math.round((row - step) * 10) / 10;
  });
  assert.ok(
    Math.abs(textOffset) <= 1,
    `The row text must start at the x of the checklist text, not ${textOffset}px off.`,
  );
  const spinnerDots = await page.locator(".live-dots").first().locator("circle").count();
  assert.equal(spinnerDots, 4, "The spinner must be a 2x2 matrix of four dots.");
  await openStory(page, "conversation-livework--live-plan");
  const pendingDashes = await page
    .locator(".live-plan .task-list-mark-pending")
    .first()
    .evaluate((mark) => getComputedStyle(mark).strokeDasharray);
  const dash = pendingDashes.split(/[ ,]+/u).map((value) => Number.parseFloat(value));
  const radius = await page
    .locator(".live-plan .task-list-mark-pending")
    .first()
    .evaluate((mark) => Number(mark.getAttribute("r") ?? 0));
  const dashes = (2 * Math.PI * radius) / ((dash[0] ?? 0) + (dash[1] ?? 0));
  assert.ok(dashes >= 7 && dashes <= 9.5, `The pending circle must have about 8 dashes, not ${dashes.toFixed(1)}.`);
  report.toolOutput = {
    command: command.trim(),
    outputLines: output.split("\n").length,
    noOutput,
    textOffset,
    spinnerDots,
    pendingDashes,
  };
  await shot(page, "live-plan-pending-dashes");
  await page.close();
}

async function checkBuilderPlan(browser: Browser) {
  const page = await browser.newPage({ viewport: { width: 640, height: 640 } });
  await openStory(page, "conversation-livework--builder-plan");
  const toggle = page.locator(".work-run-plan-toggle");
  assert.equal(await toggle.getAttribute("aria-expanded"), "false", "The Builder plan starts closed.");
  const ring = await toggle.locator(".steps-ring-pill").getAttribute("aria-label");
  assert.equal(ring, t("chat.liveWork.stepsLabel", { done: 2, count: 4 }));
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  const panel = page.locator(`[id="${await toggle.getAttribute("aria-controls")}"]`);
  await panel.locator(".live-plan-step").first().waitFor();
  const steps = await panel.locator(".live-plan-step").count();
  assert.equal(steps, 4, "The open Builder plan must list every step.");
  await page.waitForTimeout(400);
  await shot(page, "builder-plan-open");
  await toggle.click();
  const closedAgain = (await toggle.getAttribute("aria-expanded")) === "false";
  assert.ok(closedAgain);
  report.builderPlan = { ring, steps, closedAgain };
  await page.close();
}

async function checkPhoneCard(browser: Browser) {
  const result: NonNullable<Report["phoneCard"]> = {};
  for (const theme of THEMES) {
    const page = await browser.newPage({ viewport: { width: 390, height: 640 } });
    await openStory(page, "conversation-livework--builder-plan-phone", theme);
    const facts = await page.evaluate(() => {
      const title = document.querySelector(".work-run-title");
      const badge = document.querySelector(".work-card-role, .work-run-location");
      if (!title || !badge) return null;
      const box = title.getBoundingClientRect();
      const lineHeight = Number.parseFloat(getComputedStyle(title).lineHeight);
      return {
        titleLines: Math.round(box.height / lineHeight),
        titleClipped: title.scrollHeight > title.clientHeight + 1,
        badgesBelow: badge.getBoundingClientRect().top >= box.bottom - 1,
      };
    });
    assert.ok(facts, "The phone card must show a title and its badges.");
    assert.equal(facts.titleLines, 2, "The title must use two lines on the phone.");
    assert.ok(facts.badgesBelow, "The badges must sit on the line below the title on the phone.");
    await shot(page, `builder-card-phone-${theme.name}`);
    result[theme.name] = facts;
    await page.close();
  }
  report.phoneCard = result;
}

async function checkToolChat(browser: Browser) {
  const result: NonNullable<Report["toolChat"]> = {};
  for (const theme of THEMES) {
    for (const size of [
      { name: "desktop", width: 1100, height: 820, phone: false },
      { name: "phone", width: 390, height: 844, phone: true },
    ]) {
      const page = await browser.newPage({ viewport: { width: size.width, height: size.height } });
      await openStory(page, "conversation-liveworkinchat--tool-without-plan", theme);
      if (size.phone) await page.evaluate(() => (document.documentElement.dataset.marionPhone = ""));
      const row = page.locator(".agent-live-activity .live-activity-row");
      await row.waitFor({ timeout: 20_000 });
      const text = (await row.locator(".live-activity-text").textContent()) ?? "";
      assert.equal(text, t("chat.liveWork.runningCommand", { command: "bun run test:desktop -- src/phone" }));
      const timerGap = await row.evaluate((node) => {
        const label = node.querySelector(".live-activity-text")?.getBoundingClientRect();
        const timer = node.querySelector(".live-activity-elapsed")?.getBoundingClientRect();
        return label && timer ? Math.round(timer.left - label.right) : -1;
      });
      assert.ok(timerGap >= 0 && timerGap <= 8, `The timer must sit right after the text, not ${timerGap}px away.`);
      await page.waitForFunction(() => document.querySelectorAll(".agent-live-activity").length === 1);
      await page.waitForTimeout(800);
      await row.click();
      await page.locator(".agent-live-activity .live-activity-output").waitFor();
      await page.waitForTimeout(400);
      await shot(page, `tool-chat-${size.name}-${theme.name}`);
      const output = await page.locator(".agent-live-activity[data-open] .live-activity-output").isVisible();
      assert.ok(output, "The open row must stay open and show the output.");
      result[`${size.name}-${theme.name}`] = { row: text, timerGap, output };
      await page.close();
    }
  }
  report.toolChat = result;
}

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch(browserExecutable ? { executablePath: resolve(browserExecutable) } : {});
try {
  await checkLivePlan(browser);
  await checkPlanEnd(browser);
  await checkReducedMotion(browser);
  await checkWorkers(browser);
  await checkChat(browser);
  await checkToolOutput(browser);
  await checkBuilderPlan(browser);
  await checkPhoneCard(browser);
  await checkToolChat(browser);
  report.passed = true;
} finally {
  await browser.close();
  writeFileSync(resolve(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
}
